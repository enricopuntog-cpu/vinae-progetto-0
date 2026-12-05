-- WI-EXECUTION-07 (griglia wipay02): un payout d'ordine irrisolto si chiude solo con la prova di un Transfer esistente,
-- una volta sola; un rimborso o una contestazione non vengono cancellati; ciò che è in conflitto resta contato.
--
-- Dati sintetici in `session_replication_role = replica`, tutto in ROLLBACK. Nessuna chiamata a un fornitore.
-- Le corse fra sessioni vere stanno in `wipay02_concorrenza.sh`.

begin;

create temporary table casi (n int, caso text, descrizione text, ok boolean, dettaglio text) on commit drop;

-- Un ordine pagato e in attesa di Transfer (percorso precedente al saldo Vinea: `balance_released_at` nullo).
create function pg_temp.ordine(p_n int) returns uuid language plpgsql as $$
declare
  v_id uuid := ('d7000000-0000-4000-8000-' || lpad(p_n::text, 12, '0'))::uuid;
  v_venditore uuid := ('d7000000-0000-4000-9000-' || lpad(p_n::text, 12, '0'))::uuid;
  v_unita uuid := ('d7000000-0000-4000-b000-' || lpad(p_n::text, 12, '0'))::uuid;
  v_annuncio uuid := ('d7000000-0000-4000-c000-' || lpad(p_n::text, 12, '0'))::uuid;
begin
  set local session_replication_role = replica;
  insert into public.profiles (id, username) values (v_venditore, 'wipay02_v' || p_n);
  insert into public.profiles (id, username)
  values ('d7000000-0000-4000-a000-000000000001', 'wipay02_compratore') on conflict (id) do nothing;
  -- Un vino vero: completare l'ordine risolvendo una contestazione registra un'osservazione di prezzo.
  insert into public.wines (id, slug, produttore, nome, annata, regione, tipo)
  values (v_unita, 'wipay02-vino-' || p_n, 'Prova', 'wipay02-' || p_n, 2020, 'Prova', 'Rosso');
  insert into public.bottle_units (id, wine_id, formato, owner_id)
  values (v_unita, v_unita, '0,75 L', v_venditore);
  insert into public.listings (id, seller_id, bottle_unit_id, slug, prezzo_cents)
  values (v_annuncio, v_venditore, v_unita, 'wipay02-' || p_n, 4500);
  insert into public.orders (id, listing_id, buyer_id, seller_id, seller_bottle_unit_id, stato, payout_stato,
    delivery_mode, prezzo_cents, prezzo_unitario_cents, venditore_classe, idempotency_key, reservation_expires_at,
    paid_at, consegnato_at)
  values (v_id, v_annuncio, 'd7000000-0000-4000-a000-000000000001', v_venditore, v_unita, 'completato',
    'in_attesa', 'spedizione', 4500, 4500, 'privato', 'wipay02-' || p_n, now(), now(), now());
  insert into public.payments (order_id, provider, provider_session_id, provider_intent_id, stato, amount_cents, currency)
  values (v_id, 'stripe', 'cs_wipay02_' || p_n, 'pi_wipay02_' || p_n, 'paid', 4500, 'eur');
  insert into public.seller_payout_accounts (seller_id, provider, provider_account_id, charges_enabled, payouts_enabled)
  values (v_venditore, 'stripe', 'acct_wipay02_' || p_n, true, true);
  set local session_replication_role = origin;
  return v_id;
end;
$$;

-- Reclamo e, se richiesto, esito: 'incerto' o 'rifiutato'.
create function pg_temp.reclama(p_n int, p_esito text default null) returns uuid language plpgsql as $$
declare v_ordine uuid := pg_temp.ordine(p_n); a jsonb;
begin
  a := public.payout_prepara(v_ordine);
  if p_esito is not null then
    perform public.payout_registra_esito((a->>'payout_id')::uuid, false, null,
      case when p_esito = 'incerto' then 'stripe_timeout' else 'stripe_transfer_failed_x' end, p_esito = 'rifiutato');
  end if;
  return v_ordine;
end;
$$;

create function pg_temp.stati(p_ordine uuid) returns text language sql as $$
  select o.payout_stato::text || '/' || coalesce(p.stato::text, '-') from public.orders o
    left join public.payouts p on p.order_id = o.id where o.id = p_ordine;
$$;

create function pg_temp.sanita(p_campo text) returns int language sql as $$
  select (public.payout_sanita()->>p_campo)::int;
$$;

-- Riconciliazione con le coordinate vere del payout; ogni argomento si può falsare. Restituisce l'esito o lo SQLSTATE.
create function pg_temp.riconcilia(p_ordine uuid, p_transfer text, p_importo int default null, p_valuta text default null,
  p_destinazione text default null, p_provider text default null, p_nota text default 'verificato in dashboard, prova sintetica')
returns text language plpgsql as $$
declare v text; p record;
begin
  select * into p from public.payouts where order_id = p_ordine;
  execute 'select public.payout_riconcilia($1,$2,$3,$4,$5,$6,$7)' into v using p_ordine,
    coalesce(p_provider, p.provider, 'stripe'), p_transfer, coalesce(p_importo, p.amount_cents, 4500),
    coalesce(p_valuta, p.currency, 'eur'), coalesce(p_destinazione, p.destination_account_id, 'acct_nessuno'), p_nota;
  return v;
exception when others then
  return 'errore:' || sqlstate;
end;
$$;

create function pg_temp.registra(p_ordine uuid, p_ok boolean, p_transfer text, p_rifiutato boolean default false)
returns text language plpgsql as $$
declare v text;
begin
  select public.payout_registra_esito(p.id, p_ok, p_transfer, case when p_ok then null else 'x' end, p_rifiutato)
    into v from public.payouts p where p.order_id = p_ordine;
  return v;
exception when others then
  return 'errore:' || sqlstate;
end;
$$;

create function pg_temp.rimborsa(p_n int, p_importo int) returns text language sql as $$
  select public.payment_apply_provider_event('stripe', 'evt_wipay02_' || p_n || '_' || p_importo, 'refunded',
    extract(epoch from now())::bigint, jsonb_build_object('intent_id', 'pi_wipay02_' || p_n,
      'provider_event_type', 'charge.refunded', 'amount_cents', 4500, 'amount_refunded', p_importo,
      'refunded', p_importo >= 4500, 'currency', 'eur'));
$$;

create function pg_temp.contesta(p_ordine uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims',
    '{"sub":"d7000000-0000-4000-a000-000000000001","role":"authenticated"}', true);
  perform public.ordine_contesta(p_ordine, 'prova sintetica');
  perform set_config('request.jwt.claims', '', true);
end;
$$;

-- ---------------------------------------------------------------------------
-- A. La prova positiva
-- ---------------------------------------------------------------------------
do $$
declare o uuid; r text; r2 text; eventi int; payload jsonb; p record; fermi int;
begin
  o := pg_temp.reclama(1, 'incerto');
  fermi := pg_temp.sanita('ordini_payout_fermi');
  r := pg_temp.riconcilia(o, 'tr_wipay02_1');
  select * into p from public.payouts where order_id = o;
  insert into casi values (1, 'wipay02-1', 'un incerto con Transfer provato diventa trasferito',
    r = 'transferred' and pg_temp.stati(o) = 'trasferito/trasferito'
      and to_jsonb(p)->>'provider_transfer_id' = 'tr_wipay02_1' and to_jsonb(p)->>'riconciliato_at' is not null
      and to_jsonb(p)->>'riconciliazione_nota' is not null, r || ' ' || pg_temp.stati(o));
  insert into casi values (2, 'wipay02-2', 'riconciliato non è più contato fra i fermi',
    pg_temp.sanita('ordini_payout_fermi') = fermi - 1, pg_temp.sanita('ordini_payout_fermi')::text);
  r2 := pg_temp.riconcilia(o, 'tr_wipay02_1');
  select count(*) into eventi from public.order_events where order_id = o and tipo = 'payout_trasferito';
  select e.payload into payload from public.order_events e where e.order_id = o and e.tipo = 'payout_trasferito';
  insert into casi values (3, 'wipay02-3', 'ripetere la stessa riconciliazione non scrive nulla di nuovo',
    r2 = 'duplicate' and eventi = 1, r2 || ' eventi=' || eventi);
  insert into casi values (4, 'wipay02-4', 'l''evento visibile alle parti non porta identificativi, destinazione o nota',
    payload is not null and payload::text !~ '(tr_|acct_|verificato)', coalesce(payload::text, 'assente'));
  insert into casi values (5, 'wipay02-5', 'un successo tardivo con lo stesso identificativo è un duplicato',
    pg_temp.registra(o, true, 'tr_wipay02_1') = 'duplicate', '');
  r := pg_temp.riconcilia(o, 'tr_wipay02_1b');
  r2 := pg_temp.riconcilia(o, 'tr_wipay02_1b');
  select * into p from public.payouts where order_id = o;
  insert into casi values (6, 'wipay02-6', 'un secondo Transfer trovato dall''operatore si registra come conflitto, una volta',
    r = 'conflict' and r2 = 'conflict' and p.provider_transfer_id = 'tr_wipay02_1'
      and to_jsonb(p)->'transfer_in_conflitto' = '["tr_wipay02_1b"]'::jsonb,
    r || ',' || r2 || ' ' || coalesce((to_jsonb(p)->'transfer_in_conflitto')::text, 'assente'));
  o := pg_temp.reclama(12, 'incerto');
  r := pg_temp.riconcilia(o, 'tr_wipay02_1b');
  insert into casi values (27, 'wipay02-27', 'anche un Transfer in conflitto non si attribuisce a un altro ordine',
    r = 'errore:P0001' and pg_temp.stati(o) = 'in_corso/in_corso', r);
end;
$$;

-- B. Prove incoerenti: rifiutate, senza toccare nulla.
do $$
declare o uuid; o_altro uuid; esiti text[]; v_wd uuid := 'd7000000-0000-4000-d000-000000000001';
begin
  o := pg_temp.reclama(2, 'incerto');
  esiti := array[
    pg_temp.riconcilia(o, 'tr_wipay02_2', 4400),
    pg_temp.riconcilia(o, 'tr_wipay02_2', null, 'usd'),
    pg_temp.riconcilia(o, 'tr_wipay02_2', null, null, 'acct_di_altri'),
    pg_temp.riconcilia(o, 'tr_wipay02_2', null, null, null, 'altro'),
    pg_temp.riconcilia(o, 'po_wipay02_2'),
    pg_temp.riconcilia(o, 'tr_wipay02_2', null, null, null, null, '  '),
    pg_temp.riconcilia(o, null)
  ];
  insert into casi values (7, 'wipay02-7', 'importo, valuta, destinazione, provider, formato, nota e id mancante sono rifiutati',
    esiti = array['errore:P0001','errore:P0001','errore:P0001','errore:P0001','errore:P0001','errore:22023','errore:22023']
      and pg_temp.stati(o) = 'in_corso/in_corso', array_to_string(esiti, ',') || ' ' || pg_temp.stati(o));

  insert into casi values (8, 'wipay02-8', 'il Transfer di un altro ordine non si attribuisce due volte',
    pg_temp.riconcilia(o, 'tr_wipay02_1') = 'errore:P0001' and pg_temp.stati(o) = 'in_corso/in_corso', pg_temp.stati(o));

  set local session_replication_role = replica;
  -- Righe referenziate vere: Postgres ricontrolla le FK aggiornando una riga inserita nella stessa transazione.
  insert into public.balance_reservations (id, owner_id, amount_cents, scopo, idempotency_key)
  values (v_wd, 'd7000000-0000-4000-9000-000000000002', 4500, 'prelievo', 'wipay02-riserva-1'),
    ('d7000000-0000-4000-d000-000000000002', 'd7000000-0000-4000-9000-000000000002', 4500, 'prelievo',
     'wipay02-riserva-2');
  insert into public.balance_withdrawals (id, owner_id, amount_cents, stato, reservation_id, provider,
    provider_transfer_id, destination_account_id, idempotency_key)
  values (v_wd, 'd7000000-0000-4000-9000-000000000002', 4500, 'trasferito', v_wd, 'stripe',
    'tr_wipay02_prelievo', 'acct_wipay02_2', 'wipay02-prelievo-1'),
    ('d7000000-0000-4000-d000-000000000002', 'd7000000-0000-4000-9000-000000000002', 4500, 'in_corso',
    'd7000000-0000-4000-d000-000000000002', 'stripe', null, 'acct_wipay02_2', 'wipay02-prelievo-2');
  set local session_replication_role = origin;
  insert into casi values (9, 'wipay02-9', 'il Transfer di un prelievo non chiude un ordine',
    pg_temp.riconcilia(o, 'tr_wipay02_prelievo') = 'errore:P0001' and pg_temp.stati(o) = 'in_corso/in_corso',
    pg_temp.stati(o));

  -- 10. Il vincolo incrociato lega anche chi scrive la tabella direttamente.
  begin
    update public.balance_withdrawals set provider_transfer_id = 'tr_wipay02_1'
    where id = 'd7000000-0000-4000-d000-000000000002';
    insert into casi values (10, 'wipay02-10', 'un prelievo non può prendere il Transfer di un ordine', false, 'accettato');
  exception when unique_violation then
    insert into casi values (10, 'wipay02-10', 'un prelievo non può prendere il Transfer di un ordine', true, '');
  end;

  o_altro := pg_temp.ordine(3);
  insert into casi values (11, 'wipay02-11', 'senza un tentativo non c''è nulla da riconciliare',
    pg_temp.riconcilia(o_altro, 'tr_wipay02_3') = 'errore:P0001' and pg_temp.stati(o_altro) = 'in_attesa/-',
    pg_temp.stati(o_altro));
end;
$$;

-- C. Contestazione già presente: il fatto si registra, la contestazione resta.
do $$
declare o uuid; r text; conflitti int; ord record; v_ammesso text;
begin
  o := pg_temp.reclama(4, 'rifiutato');
  perform pg_temp.contesta(o);
  conflitti := pg_temp.sanita('ordini_payout_in_conflitto');
  r := pg_temp.riconcilia(o, 'tr_wipay02_4');
  select * into ord from public.orders where id = o;
  insert into casi values (12, 'wipay02-12', 'su un ordine contestato registra il Transfer e segnala il conflitto',
    r = 'transferred_conflict' and pg_temp.stati(o) = 'trasferito/trasferito', r || ' ' || pg_temp.stati(o));
  insert into casi values (13, 'wipay02-13', 'la contestazione non viene cancellata',
    ord.contestato_at is not null and ord.stato = 'contestato', ord.stato::text);
  insert into casi values (14, 'wipay02-14', 'il conflitto è contato finché la contestazione è aperta',
    pg_temp.sanita('ordini_payout_in_conflitto') = conflitti + 1,
    coalesce(pg_temp.sanita('ordini_payout_in_conflitto')::text, 'campo assente'));

  -- 15. La risoluzione della contestazione non può "riportare indietro" denaro già uscito.
  set local session_replication_role = replica;
  insert into public.disputes (order_id, aperta_da, motivo, descrizione, venditore_scadenza_at)
  values (o, 'd7000000-0000-4000-a000-000000000001', 'prova', 'prova sintetica', now() + interval '3 days');
  set local session_replication_role = origin;
  perform public.ordine_contestazione_risolvi(o, 'respinta', 'prova sintetica');
  insert into casi values (15, 'wipay02-15', 'respinta la contestazione, il payout resta trasferito e fuori coda',
    pg_temp.stati(o) = 'trasferito/trasferito' and not exists (select 1 from public.payout_coda(500) q(id) where q.id = o),
    pg_temp.stati(o));
  insert into casi values (28, 'wipay02-28', 'respinta la contestazione l''ordine non è completato: il conflitto resta contato',
    pg_temp.sanita('ordini_payout_in_conflitto') = conflitti + 1
      and (select stato <> 'completato' from public.orders where id = o),
    coalesce(pg_temp.sanita('ordini_payout_in_conflitto')::text, 'campo assente'));
end;
$$;

-- C-bis. Un rifiuto provato non torna in coda passando da una contestazione; risolta a favore del venditore.
do $$
declare o uuid; o2 uuid; a jsonb; falliti int; conflitti int; r text;
begin
  falliti := pg_temp.sanita('ordini_payout_falliti');
  o := pg_temp.reclama(13, 'rifiutato');
  perform pg_temp.contesta(o);
  set local session_replication_role = replica;
  insert into public.disputes (order_id, aperta_da, motivo, descrizione, venditore_scadenza_at)
  values (o, 'd7000000-0000-4000-a000-000000000001', 'prova', 'prova sintetica', now() + interval '3 days');
  set local session_replication_role = origin;
  perform public.ordine_contestazione_risolvi(o, 'risolta', 'prova sintetica');
  a := public.payout_prepara(o);
  insert into casi values (29, 'wipay02-29', 'dopo contestazione risolta un payout già tentato non si riprende né si riaccoda',
    a->>'esito' = 'bloccato' and a->>'motivo' = 'tentativo_precedente'
      and not exists (select 1 from public.payout_coda(500) q(id) where q.id = o),
    a::text || ' ' || pg_temp.stati(o));
  insert into casi values (30, 'wipay02-30', 'e resta contato: nessun fondo fermo in silenzio',
    pg_temp.sanita('ordini_payout_falliti') = falliti + 1, pg_temp.sanita('ordini_payout_falliti')::text);

  -- Contestazione risolta dopo la riconciliazione: l'ordine è completato e il conflitto esce dal conteggio.
  o2 := pg_temp.reclama(14, 'rifiutato');
  perform pg_temp.contesta(o2);
  conflitti := pg_temp.sanita('ordini_payout_in_conflitto');
  r := pg_temp.riconcilia(o2, 'tr_wipay02_14');
  set local session_replication_role = replica;
  insert into public.disputes (order_id, aperta_da, motivo, descrizione, venditore_scadenza_at)
  values (o2, 'd7000000-0000-4000-a000-000000000001', 'prova', 'prova sintetica', now() + interval '3 days');
  set local session_replication_role = origin;
  perform public.ordine_contestazione_risolvi(o2, 'risolta', 'prova sintetica');
  insert into casi values (31, 'wipay02-31', 'risolta la contestazione di un Transfer riconciliato, il conflitto si chiude',
    r = 'transferred_conflict' and pg_temp.sanita('ordini_payout_in_conflitto') = conflitti
      and pg_temp.stati(o2) = 'trasferito/trasferito', r || ' ' || pg_temp.stati(o2));
end;
$$;

-- D. Le guardie sulla registrazione dell'esecutore.
do $$
declare o uuid; r text; n int; conflitti int;
begin
  o := pg_temp.reclama(5, 'incerto');
  r := pg_temp.registra(o, false, null, true);
  insert into casi values (16, 'wipay02-16', 'un rifiuto successivo non chiude un''incertezza aperta',
    r = 'uncertain' and pg_temp.stati(o) = 'in_corso/in_corso', r || ' ' || pg_temp.stati(o));

  o := pg_temp.reclama(6);
  set local session_replication_role = replica;
  update public.payouts set updated_at = now() - interval '16 minutes' where order_id = o;
  set local session_replication_role = origin;
  r := pg_temp.registra(o, false, null, true);
  insert into casi values (17, 'wipay02-17', 'un reclamo fermo da oltre 15 minuti non diventa fallito per un rifiuto tardivo',
    r = 'uncertain' and pg_temp.stati(o) = 'in_corso/in_corso', r || ' ' || pg_temp.stati(o));

  o := pg_temp.reclama(7);
  perform pg_temp.registra(o, true, 'tr_wipay02_7');
  conflitti := pg_temp.sanita('ordini_payout_in_conflitto');
  r := pg_temp.registra(o, true, 'tr_wipay02_7b');
  perform pg_temp.registra(o, true, 'tr_wipay02_7b');
  select cardinality(array(select jsonb_array_elements_text(to_jsonb(p)->'transfer_in_conflitto'))) into n
    from public.payouts p where p.order_id = o;
  insert into casi values (18, 'wipay02-18', 'un secondo Transfer riuscito sullo stesso ordine non sparisce come duplicato',
    r = 'conflict' and n = 1, r || ' registrati=' || coalesce(n::text, 'assente'));
  insert into casi values (19, 'wipay02-19', 'il secondo Transfer è contato come conflitto, una volta',
    pg_temp.sanita('ordini_payout_in_conflitto') = conflitti + 1,
    coalesce(pg_temp.sanita('ordini_payout_in_conflitto')::text, 'campo assente'));
end;
$$;

-- D-bis. Un "secondo Transfer" che può essere di un'altra uscita ancora aperta (stessa destinazione e importo: un
-- ordine scambiato) non si registra: bloccherebbe per sempre l'uscita vera.
do $$
declare a_ordine uuid; b_ordine uuid; r text; r_b text; p record; v_wd uuid := 'd7000000-0000-4000-d000-000000000003';
begin
  a_ordine := pg_temp.reclama(15, 'incerto');
  perform pg_temp.riconcilia(a_ordine, 'tr_wipay02_15');
  b_ordine := pg_temp.reclama(16, 'incerto');
  set local session_replication_role = replica;
  update public.payouts set destination_account_id = 'acct_wipay02_15' where order_id = b_ordine;
  set local session_replication_role = origin;
  r := pg_temp.riconcilia(a_ordine, 'tr_wipay02_16');
  select * into p from public.payouts where order_id = a_ordine;
  r_b := pg_temp.riconcilia(b_ordine, 'tr_wipay02_16');
  insert into casi values (32, 'wipay02-32', 'con un altro ordine aperto verso la stessa destinazione e importo il secondo Transfer è rifiutato',
    r = 'errore:P0001' and cardinality(p.transfer_in_conflitto) = 0 and r_b = 'transferred', r || ' poi ' || r_b);

  -- Lo stesso con un prelievo ancora da chiarire.
  set local session_replication_role = replica;
  insert into public.balance_reservations (id, owner_id, amount_cents, scopo, idempotency_key)
  values (v_wd, 'd7000000-0000-4000-9000-000000000015', 4500, 'prelievo', 'wipay02-riserva-3');
  insert into public.balance_withdrawals (id, owner_id, amount_cents, stato, reservation_id, provider,
    destination_account_id, idempotency_key)
  values (v_wd, 'd7000000-0000-4000-9000-000000000015', 4500, 'in_corso', v_wd, 'stripe', 'acct_wipay02_15',
    'wipay02-prelievo-3');
  set local session_replication_role = origin;
  r := pg_temp.riconcilia(a_ordine, 'tr_wipay02_15b');
  insert into casi values (33, 'wipay02-33', 'e così con un prelievo aperto verso la stessa destinazione e importo',
    r = 'errore:P0001', r);
end;
$$;

-- E. Rimborso mentre il Transfer è in corso o incerto.
do $$
declare o uuid; fermi int; doppie int; r text; a jsonb;
begin
  o := pg_temp.reclama(8);
  fermi := pg_temp.sanita('ordini_payout_fermi');
  perform pg_temp.rimborsa(8, 1000);
  insert into casi values (20, 'wipay02-20', 'un rimborso parziale durante il Transfer non libera il reclamo ed è contato subito',
    pg_temp.stati(o) = 'in_corso/in_corso' and pg_temp.sanita('ordini_payout_fermi') = fermi + 1,
    pg_temp.stati(o) || ' fermi=' || pg_temp.sanita('ordini_payout_fermi'));
  doppie := pg_temp.sanita('ordini_rimborsati_con_transfer');
  r := pg_temp.registra(o, true, 'tr_wipay02_8');
  insert into casi values (21, 'wipay02-21', 'rimborso parziale e Transfer riuscito: doppia uscita contata',
    r = 'transferred' and pg_temp.sanita('ordini_rimborsati_con_transfer') = doppie + 1,
    r || ' doppie=' || pg_temp.sanita('ordini_rimborsati_con_transfer'));

  o := pg_temp.reclama(9, 'incerto');
  perform pg_temp.rimborsa(9, 4500);
  a := public.payout_prepara(o);
  insert into casi values (22, 'wipay02-22', 'rimborso intero su un incerto: resta in corso, non si riaccoda né si riprende',
    pg_temp.stati(o) = 'in_corso/in_corso' and a->>'esito' <> 'da_trasferire'
      and not exists (select 1 from public.payout_coda(500) q(id) where q.id = o), pg_temp.stati(o) || ' ' || a::text);
  doppie := pg_temp.sanita('ordini_rimborsati_con_transfer');
  r := pg_temp.riconcilia(o, 'tr_wipay02_9');
  insert into casi values (23, 'wipay02-23', 'riconciliando un ordine rimborsato il Transfer si registra e il conflitto resta visibile',
    r = 'transferred_conflict' and pg_temp.sanita('ordini_rimborsati_con_transfer') = doppie + 1
      and (select stato = 'rimborsato' from public.orders where id = o), r);

  o := pg_temp.ordine(10);
  perform pg_temp.rimborsa(10, 1000);
  a := public.payout_prepara(o);
  insert into casi values (24, 'wipay02-24', 'un rimborso già registrato impedisce il reclamo',
    a->>'esito' = 'bloccato', a::text);
end;
$$;

-- F. Porte e colonne.
insert into casi
select 25, 'wipay02-25', 'la riconciliazione è solo di service_role, SECURITY DEFINER e search_path vuoto',
  coalesce((select count(*) = 1 and bool_and(p.prosecdef and p.proconfig @> array['search_path=""']
      and has_function_privilege('service_role', p.oid, 'execute')
      and not has_function_privilege('anon', p.oid, 'execute')
      and not has_function_privilege('authenticated', p.oid, 'execute'))
    from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'payout_riconcilia'), false), 'grant';

insert into casi
select 26, 'wipay02-26', 'nota, momento e identificativi in conflitto non sono leggibili dal client',
  (select count(*) = 3 and bool_and(not has_column_privilege('authenticated', 'public.payouts', a.attname, 'select')
      and not has_column_privilege('anon', 'public.payouts', a.attname, 'select'))
    from pg_attribute a where a.attrelid = 'public.payouts'::regclass
      and a.attname in ('riconciliato_at', 'riconciliazione_nota', 'transfer_in_conflitto')), 'colonne';

select caso, descrizione, coalesce(ok, false), dettaglio from casi order by n;

rollback;
