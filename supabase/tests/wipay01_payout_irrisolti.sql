-- WI-EXECUTION-06, fase D (griglia wipay01): un payout d'ordine non si reclama due volte, un esito incerto non diventa
-- `fallito`, un esito tardivo non cancella un blocco, e ciò che resta irrisolto si conta.
--
-- Dati sintetici in `session_replication_role = replica` (niente annunci né bottiglie veri), tutto in ROLLBACK.
-- Nessuna chiamata a un fornitore. La corsa fra due sessioni vere sta in `wipay01_concorrenza.sh`.

begin;

create temporary table casi (n int, caso text, descrizione text, ok boolean, dettaglio text) on commit drop;
create temporary table base_sanita on commit drop as select null::jsonb as j;

-- Un ordine pagato e in attesa di Transfer (percorso precedente al saldo Vinea: `balance_released_at` nullo).
create function pg_temp.ordine_wipay(p_n int, p_payout public.payout_stato default 'in_attesa')
returns uuid language plpgsql as $$
declare
  v_id uuid := ('d6000000-0000-4000-8000-' || lpad(p_n::text, 12, '0'))::uuid;
  v_venditore uuid := ('d6000000-0000-4000-9000-' || lpad(p_n::text, 12, '0'))::uuid;
  v_unita uuid := ('d6000000-0000-4000-b000-' || lpad(p_n::text, 12, '0'))::uuid;
  v_annuncio uuid := ('d6000000-0000-4000-c000-' || lpad(p_n::text, 12, '0'))::uuid;
begin
  set local session_replication_role = replica;
  insert into public.profiles (id, username) values (v_venditore, 'wipay01_v' || p_n);
  insert into public.profiles (id, username)
  values ('d6000000-0000-4000-a000-000000000001', 'wipay01_compratore') on conflict (id) do nothing;
  -- Righe referenziate vere: aggiornando nella stessa transazione l'ordine appena inserito, Postgres ricontrolla le FK.
  insert into public.bottle_units (id, wine_id, formato, owner_id)
  values (v_unita, gen_random_uuid(), '0,75 L', v_venditore);
  insert into public.listings (id, seller_id, bottle_unit_id, slug, prezzo_cents)
  values (v_annuncio, v_venditore, v_unita, 'wipay01-' || p_n, 4500);
  insert into public.orders (id, listing_id, buyer_id, seller_id, seller_bottle_unit_id, stato, payout_stato,
    delivery_mode, prezzo_cents, prezzo_unitario_cents, venditore_classe, idempotency_key, reservation_expires_at,
    paid_at, consegnato_at)
  values (v_id, v_annuncio, 'd6000000-0000-4000-a000-000000000001', v_venditore, v_unita, 'completato',
    p_payout, 'spedizione', 4500, 4500, 'privato', 'wipay01-' || p_n, now(), now(), now());
  insert into public.payments (order_id, provider, provider_session_id, provider_intent_id, stato, amount_cents, currency)
  values (v_id, 'stripe', 'cs_wipay01_' || p_n, 'pi_wipay01_' || p_n, 'paid', 4500, 'eur');
  insert into public.seller_payout_accounts (seller_id, provider, provider_account_id, charges_enabled, payouts_enabled)
  values (v_venditore, 'stripe', 'acct_wipay01_' || p_n, true, true);
  set local session_replication_role = origin;
  return v_id;
end;
$$;

create function pg_temp.stati(p_ordine uuid) returns text language sql as $$
  select o.payout_stato::text || '/' || coalesce(p.stato::text, '-') from public.orders o
    left join public.payouts p on p.order_id = o.id where o.id = p_ordine;
$$;

create function pg_temp.sanita() returns jsonb language plpgsql as $$
declare v jsonb;
begin
  if to_regprocedure('public.payout_sanita()') is null then return null; end if;
  execute 'select public.payout_sanita()' into v;
  return v;
end;
$$;

-- La nuova registrazione ha un quinto argomento; prima della correzione si prova quella a quattro.
create function pg_temp.registra(p_payout uuid, p_ok boolean, p_tr text, p_err text, p_rifiutato boolean default null)
returns text language plpgsql as $$
declare v text;
begin
  if p_rifiutato is null or to_regprocedure('public.payout_registra_esito(uuid,boolean,text,text,boolean)') is null then
    execute 'select public.payout_registra_esito($1,$2,$3,$4)' into v using p_payout, p_ok, p_tr, p_err;
  else
    execute 'select public.payout_registra_esito($1,$2,$3,$4,$5)' into v using p_payout, p_ok, p_tr, p_err, p_rifiutato;
  end if;
  return v;
end;
$$;

do $$
declare
  o1 uuid; o2 uuid; o3 uuid; o4 uuid; o5 uuid; o6 uuid;
  a jsonb; b jsonb; r text; prima jsonb; dopo jsonb; tentativi int; errore text;
begin
  update base_sanita set j = pg_temp.sanita();
  select j into prima from base_sanita;

  -- 1-2. Un solo reclamo: il secondo esecutore non ottiene le coordinate del Transfer.
  o1 := pg_temp.ordine_wipay(1);
  a := public.payout_prepara(o1);
  insert into casi values (1, 'wipay01-1', 'il primo reclamo autorizza il Transfer e porta in_corso',
    a->>'esito' = 'da_trasferire' and pg_temp.stati(o1) = 'in_corso/in_corso', a::text);
  b := public.payout_prepara(o1);
  select p.tentativi into tentativi from public.payouts p where p.order_id = o1;
  insert into casi values (2, 'wipay01-2', 'un secondo esecutore sullo stesso ordine è bloccato senza toccare nulla',
    b->>'esito' = 'bloccato' and b->>'motivo' = 'esecuzione_in_corso' and tentativi = 0, b::text || ' tentativi=' || tentativi);

  -- 3. Esito incerto (nessuna prova di rifiuto): mai `fallito`.
  r := pg_temp.registra((a->>'payout_id')::uuid, false, null, 'stripe_timeout');
  insert into casi values (3, 'wipay01-3', 'un esito senza prova di rifiuto resta in_corso, non fallito',
    r = 'uncertain' and pg_temp.stati(o1) = 'in_corso/in_corso', r || ' ' || pg_temp.stati(o1));

  dopo := pg_temp.sanita();
  insert into casi values (12, 'wipay01-12', 'un esito incerto è contato subito, senza aspettare i 15 minuti',
    (dopo->>'ordini_payout_fermi')::int - (prima->>'ordini_payout_fermi')::int = 1, coalesce(dopo::text, 'assente'));

  -- 4. Con l'esito incerto il compratore non può bloccare un Transfer che può essere partito.
  perform set_config('request.jwt.claims',
    '{"sub":"d6000000-0000-4000-a000-000000000001","role":"authenticated"}', true);
  begin
    perform public.ordine_contesta(o1, 'prova sintetica');
    errore := 'accettata';
  exception when others then
    errore := sqlstate;
  end;
  perform set_config('request.jwt.claims', '', true);
  insert into casi values (4, 'wipay01-4', 'la contestazione è rifiutata mentre l''esito è incerto',
    errore = 'P0001' and pg_temp.stati(o1) = 'in_corso/in_corso', errore || ' ' || pg_temp.stati(o1));

  -- 5. La prova arriva dopo: il successo si registra.
  r := pg_temp.registra((a->>'payout_id')::uuid, true, 'tr_wipay01_1', null);
  insert into casi values (5, 'wipay01-5', 'un successo accertato chiude il payout incerto',
    r = 'transferred' and pg_temp.stati(o1) = 'trasferito/trasferito', r || ' ' || pg_temp.stati(o1));

  -- 6. Rifiuto provato: `fallito`, come prima.
  o2 := pg_temp.ordine_wipay(2);
  a := public.payout_prepara(o2);
  r := pg_temp.registra((a->>'payout_id')::uuid, false, null, 'stripe_transfer_failed_balance_insufficient', true);
  insert into casi values (6, 'wipay01-6', 'un rifiuto provato dal fornitore è fallito',
    r = 'failed' and pg_temp.stati(o2) = 'fallito/fallito', r || ' ' || pg_temp.stati(o2));

  -- 7. Un esito negativo tardivo non cancella un blocco.
  o3 := pg_temp.ordine_wipay(3);
  a := public.payout_prepara(o3);
  set local session_replication_role = replica;
  update public.payouts set stato = 'bloccato' where order_id = o3;
  update public.orders set payout_stato = 'bloccato', stato = 'contestato', contestato_at = now() where id = o3;
  set local session_replication_role = origin;
  r := pg_temp.registra((a->>'payout_id')::uuid, false, null, 'stripe_transfer_failed_idempotency', true);
  insert into casi values (7, 'wipay01-7', 'un fallimento arrivato su un payout bloccato è ignorato',
    r = 'ignored' and pg_temp.stati(o3) = 'bloccato/bloccato', r || ' ' || pg_temp.stati(o3));

  -- 8. La sanità conta i falliti e gli in_corso fermi da oltre 15 minuti, non quelli appena reclamati.
  o4 := pg_temp.ordine_wipay(4);
  perform public.payout_prepara(o4);
  dopo := pg_temp.sanita();
  insert into casi values (8, 'wipay01-8', 'un fallito è contato subito; un in_corso recente no',
    (dopo->>'ordini_payout_falliti')::int - (prima->>'ordini_payout_falliti')::int = 1
      and (dopo->>'ordini_payout_fermi')::int - (prima->>'ordini_payout_fermi')::int = 0, coalesce(dopo::text, 'assente'));
  set local session_replication_role = replica;
  update public.payouts set updated_at = now() - interval '16 minutes' where order_id = o4;
  set local session_replication_role = origin;
  dopo := pg_temp.sanita();
  insert into casi values (9, 'wipay01-9', 'un in_corso fermo da oltre 15 minuti è contato',
    (dopo->>'ordini_payout_fermi')::int - (prima->>'ordini_payout_fermi')::int = 1, coalesce(dopo::text, 'assente'));

  -- 10. Rimborsi Accessori con la finestra di idempotenza scaduta: da riconciliare.
  set local session_replication_role = replica;
  insert into private.accessori_rimborsi (ordine_id, pagamento_id, origine, importo_cents, stato, tentativi,
    primo_invio_ambiguo_at)
  values (gen_random_uuid(), gen_random_uuid(), 'contestazione', 500, 'fallito', 1, now() - interval '24 hours'),
         (gen_random_uuid(), gen_random_uuid(), 'contestazione', 500, 'in_invio', 1, now() - interval '1 hour'),
         (gen_random_uuid(), gen_random_uuid(), 'contestazione', 500, 'inviato', 1, now() - interval '48 hours');
  set local session_replication_role = origin;
  dopo := pg_temp.sanita();
  insert into casi values (10, 'wipay01-10', 'conta il solo rimborso non confermato oltre la finestra di 23 ore',
    (dopo->>'rimborsi_accessori_da_riconciliare')::int - (prima->>'rimborsi_accessori_da_riconciliare')::int = 1,
    coalesce(dopo::text, 'assente'));

  -- 13. Nessun ritentativo automatico di un `fallito`; la porta manuale resta e riparte pulita.
  insert into casi values (13, 'wipay01-13', 'nessuna coda ripropone un fallito o un in_corso',
    not exists (select 1 from public.payout_coda(500) q(id) where q.id in (o2, o4)), '');
  a := public.payout_prepara(o2);
  select p.ultimo_errore into errore from public.payouts p where p.order_id = o2;
  insert into casi values (14, 'wipay01-14', 'su un rifiuto provato payout_prepara riparte pulito, con la stessa chiave',
    a->>'esito' = 'da_trasferire' and errore is null
      and a->>'idempotency_key' = 'vinea-payout-' || replace(o2::text, '-', ''), a::text);

  -- 15. Rifiuto provato e poi rimborso intero: non c'è più nulla da risolvere.
  prima := pg_temp.sanita();
  o5 := pg_temp.ordine_wipay(5);
  a := public.payout_prepara(o5);
  perform pg_temp.registra((a->>'payout_id')::uuid, false, null, 'stripe_transfer_failed_x', true);
  update public.orders set stato = 'rimborsato' where id = o5;
  dopo := pg_temp.sanita();
  insert into casi values (15, 'wipay01-15', 'un fallito poi rimborsato per intero non resta contato per sempre',
    (dopo->>'ordini_payout_falliti')::int - (prima->>'ordini_payout_falliti')::int = 0, coalesce(dopo::text, 'assente'));

  -- 16. Rimborso arrivato mentre il Transfer era in volo, poi il successo: denaro uscito due volte, va visto.
  prima := pg_temp.sanita();
  o6 := pg_temp.ordine_wipay(6);
  a := public.payout_prepara(o6);
  update public.orders set stato = 'rimborsato' where id = o6;
  perform pg_temp.registra((a->>'payout_id')::uuid, true, 'tr_wipay01_6', null);
  dopo := pg_temp.sanita();
  insert into casi values (16, 'wipay01-16', 'un ordine rimborsato con Transfer riuscito è contato',
    (dopo->>'ordini_rimborsati_con_transfer')::int - (prima->>'ordini_rimborsati_con_transfer')::int = 1,
    coalesce(dopo::text, 'assente'));
end;
$$;

-- 11. Porte: solo service_role, e una sola firma di registrazione (due firme renderebbero ambigua la chiamata).
insert into casi
select 11, 'wipay01-11', 'sanità e registrazione sono solo di service_role, con una sola firma',
  coalesce(
    to_regprocedure('public.payout_sanita()') is not null
    and has_function_privilege('service_role', to_regprocedure('public.payout_sanita()'), 'execute')
    and not has_function_privilege('anon', to_regprocedure('public.payout_sanita()'), 'execute')
    and not has_function_privilege('authenticated', to_regprocedure('public.payout_sanita()'), 'execute')
    and (select count(*) = 1 from pg_proc where pronamespace = 'public'::regnamespace and proname = 'payout_registra_esito')
    and (select bool_and(has_function_privilege('service_role', p.oid, 'execute')
                         and not has_function_privilege('anon', p.oid, 'execute')
                         and not has_function_privilege('authenticated', p.oid, 'execute')
                         and p.prosecdef and p.proconfig @> array['search_path=""'])
           from pg_proc p where p.pronamespace = 'public'::regnamespace
            and p.proname in ('payout_registra_esito', 'payout_sanita', 'payout_prepara')), false),
  'grant';

select caso, descrizione, coalesce(ok, false), dettaglio from casi order by n;

rollback;
