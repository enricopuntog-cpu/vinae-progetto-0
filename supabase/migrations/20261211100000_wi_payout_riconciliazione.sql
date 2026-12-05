-- WI-EXECUTION-07: riconciliazione dei payout d'ordine e protezioni fra rimborso e Transfer.
-- Nessun pagamento attivato, nessun ritentativo automatico, nessuna chiamata a un fornitore.
--
-- Il Transfer diretto d'ordine è il percorso precedente al saldo Vinea: un ordine pagato dopo la D1 viene rilasciato
-- nel saldo (`balance_released_at`) e `payout_coda` lo esclude. Qui lo si chiude in sicurezza, senza estenderlo.
--
-- Corretto (provato da wipay02 e wipay02_concorrenza.sh):
--   1. nessuna porta chiudeva un payout irrisolto con la prova di un Transfer esistente;
--   2. un rifiuto successivo, o arrivato su un reclamo fermo, trasformava un esito incerto in `fallito`;
--   3. un secondo Transfer riuscito sullo stesso ordine spariva come `duplicate`;
--   4. il reclamo partiva anche mentre un evento di rimborso aveva già preso la riga di pagamento;
--   5. un rimborso parziale con Transfer riuscito non risultava in nessun conteggio;
--   6. due scritture concorrenti potevano attribuire lo stesso Transfer a un ordine e a un prelievo;
--   7. risolvendo una contestazione si poteva riportare indietro lo stato di un denaro già uscito.
--
-- La verifica NEGATIVA ("nessun Transfer esiste") resta deliberatamente assente: dopo un `fallito` la chiave di
-- idempotenza può essere scaduta e una prova sbagliata pagherebbe due volte. È una politica finanziaria da approvare.

-- ---------------------------------------------------------------------------
-- 1. Traccia della riconciliazione. Le colonne non entrano nel GRANT a colonne di `payouts`: restano private.
-- ---------------------------------------------------------------------------

alter table public.payouts
  add column riconciliato_at timestamptz,
  add column riconciliazione_nota text,
  add column transfer_in_conflitto text[] not null default '{}',
  add constraint payouts_nota_lunghezza_check
    check (riconciliazione_nota is null or length(riconciliazione_nota) between 1 and 500);

comment on column public.payouts.riconciliato_at is
  'Quando un operatore ha registrato un Transfer verificato presso il fornitore.';
comment on column public.payouts.riconciliazione_nota is
  'Dove e come è stato verificato il Transfer (senza dati personali).';
comment on column public.payouts.transfer_in_conflitto is
  'Altri Transfer riusciti riferiti dal fornitore per un ordine già trasferito: denaro uscito più di una volta.';

-- ---------------------------------------------------------------------------
-- 2. Un Transfer, un solo libro. Lega ogni scrittore, anche chi aggiorna le tabelle direttamente.
-- ---------------------------------------------------------------------------

create function private.transfer_unico_tra_libri()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.provider_transfer_id is null then return new; end if;
  if tg_op = 'UPDATE' and new.provider_transfer_id is not distinct from old.provider_transfer_id then return new; end if;
  -- Il lock serializza i due libri: senza, due transazioni aperte non si vedono e passano entrambe.
  perform pg_advisory_xact_lock(hashtextextended('vinea:transfer:' || new.provider_transfer_id, 0));
  if (tg_table_name = 'payouts' and exists (
        select 1 from public.balance_withdrawals w where w.provider_transfer_id = new.provider_transfer_id))
     or (tg_table_name = 'balance_withdrawals' and exists (
        select 1 from public.payouts p where p.provider_transfer_id = new.provider_transfer_id)) then
    raise exception 'Questo Transfer è già associato a un''altra uscita di denaro.' using errcode = '23505';
  end if;
  return new;
end;
$$;

revoke execute on function private.transfer_unico_tra_libri() from public, anon, authenticated, service_role;

create trigger payouts_transfer_unico_tra_libri
  before insert or update of provider_transfer_id on public.payouts
  for each row execute function private.transfer_unico_tra_libri();

create trigger balance_withdrawals_transfer_unico_tra_libri
  before insert or update of provider_transfer_id on public.balance_withdrawals
  for each row execute function private.transfer_unico_tra_libri();

-- ---------------------------------------------------------------------------
-- 3. Un Transfer confermato non si disfa dallo stato dell'ordine
-- ---------------------------------------------------------------------------
--
-- `ordine_contestazione_risolvi` riporta `payout_stato` a `trattenuto` o `in_attesa`. Se il Transfer esiste, l'ordine
-- resta `trasferito`: non rientra in coda e non fa nascere un accredito nel saldo. Contestazione, motivo e stato
-- dell'ordine non vengono toccati.

create function private.orders_payout_trasferito_definitivo()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.payouts p where p.order_id = new.id and p.stato = 'trasferito') then
    new.payout_stato := 'trasferito';
  end if;
  return new;
end;
$$;

revoke execute on function private.orders_payout_trasferito_definitivo()
  from public, anon, authenticated, service_role;

create trigger orders_payout_trasferito_definitivo
  before update of payout_stato on public.orders
  for each row
  when (new.payout_stato is distinct from old.payout_stato and new.payout_stato <> 'trasferito')
  execute function private.orders_payout_trasferito_definitivo();

-- ---------------------------------------------------------------------------
-- 4. Reclamo: non mentre un evento sta cambiando l'incasso
-- ---------------------------------------------------------------------------
--
-- `payment_apply_provider_event` prende prima il pagamento e poi l'ordine. Qui l'ordine è già nostro: aspettare il
-- pagamento sarebbe un deadlock, leggerlo senza lock vede la versione precedente al rimborso. `skip locked` non aspetta
-- e non autorizza; il giro successivo rilegge. Il resto è identico a 20261210100000.

create or replace function public.payout_prepara(p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.orders%rowtype;
  v_payout public.payouts%rowtype;
  v_account public.seller_payout_accounts%rowtype;
  v_payment public.payments%rowtype;
begin
  select * into v_order from public.orders where id = p_order_id for update;
  if not found then raise exception 'Ordine non trovato.' using errcode = 'P0001'; end if;

  select * into v_payout from public.payouts where order_id = v_order.id for update;
  if found and v_payout.stato = 'trasferito' then
    return jsonb_build_object('esito', 'gia_trasferito', 'payout_id', v_payout.id);
  end if;

  -- Il cancello vero, non solo il filtro della coda: i proventi già accreditati
  -- nel saldo Vinea non hanno un bonifico da fare.
  if v_order.balance_released_at is not null then
    return jsonb_build_object('esito', 'non_dovuto', 'motivo', 'saldo_vinea');
  end if;

  if v_order.contestato_at is not null or v_order.payout_stato = 'bloccato' then
    return jsonb_build_object('esito', 'bloccato', 'motivo', 'ordine_contestato');
  end if;
  -- Un reclamo solo. Chi arriva secondo non ottiene le coordinate del Transfer.
  if v_order.payout_stato = 'in_corso' or v_payout.stato = 'in_corso' then
    return jsonb_build_object('esito', 'bloccato', 'motivo', 'esecuzione_in_corso');
  end if;
  -- `fallito` (rifiuto provato) resta ammesso come prima, ma nessuna coda lo ripropone: chiamata a mano, questa
  -- funzione lascerebbe un `in_corso` che nessuno esegue. Il recupero richiede un esecutore, non ancora deciso.
  if v_order.payout_stato not in ('in_attesa', 'fallito') then
    return jsonb_build_object('esito', 'non_dovuto', 'motivo', v_order.payout_stato::text);
  end if;

  select * into v_payment from public.payments where order_id = v_order.id for share skip locked;
  if not found and exists (select 1 from public.payments where order_id = v_order.id) then
    return jsonb_build_object('esito', 'bloccato', 'motivo', 'incasso_in_aggiornamento');
  end if;
  if v_payment.id is null or v_payment.stato <> 'paid' or v_payment.amount_refunded_cents > 0 then
    return jsonb_build_object('esito', 'bloccato', 'motivo', 'incasso_non_valido');
  end if;

  select * into v_account from public.seller_payout_accounts
  where seller_id = v_order.seller_id and provider = v_payment.provider;
  if not found or not v_account.charges_enabled or not v_account.payouts_enabled then
    return jsonb_build_object('esito', 'bloccato', 'motivo', 'venditore_non_abilitato');
  end if;

  insert into public.payouts (
    order_id, seller_id, provider, destination_account_id, amount_cents, currency,
    stato, idempotency_key
  ) values (
    v_order.id, v_order.seller_id, v_payment.provider, v_account.provider_account_id,
    v_order.prezzo_cents, v_order.currency, 'in_corso',
    'vinea-payout-' || replace(v_order.id::text, '-', '')
  )
  on conflict (order_id) do update set
    stato = 'in_corso',
    tentativi = payouts.tentativi + 1,
    destination_account_id = excluded.destination_account_id,
    provider = excluded.provider,
    ultimo_errore = null
  returning * into v_payout;

  update public.orders set payout_stato = 'in_corso' where id = v_order.id;

  return jsonb_build_object(
    'esito', 'da_trasferire',
    'payout_id', v_payout.id,
    'order_id', v_order.id,
    'provider', v_payout.provider,
    'destination_account_id', v_payout.destination_account_id,
    'amount_cents', v_payout.amount_cents,
    'currency', v_payout.currency,
    'idempotency_key', v_payout.idempotency_key,
    'tentativi', v_payout.tentativi
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Registrazione: un'incertezza non si chiude con un rifiuto, un secondo Transfer non sparisce
-- ---------------------------------------------------------------------------

create or replace function public.payout_registra_esito(
  p_payout_id uuid,
  p_ok boolean,
  p_provider_transfer_id text,
  p_errore text,
  p_rifiutato boolean default false
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order_id uuid;
  v_payout public.payouts%rowtype;
begin
  select order_id into v_order_id from public.payouts where id = p_payout_id;
  if not found then raise exception 'Payout non trovato.' using errcode = 'P0001'; end if;
  perform 1 from public.orders where id = v_order_id for update;
  select * into v_payout from public.payouts where id = p_payout_id for update;

  if v_payout.stato = 'trasferito' then
    if coalesce(p_ok, false) and length(coalesce(p_provider_transfer_id, '')) >= 4
       and p_provider_transfer_id is distinct from v_payout.provider_transfer_id then
      if not (p_provider_transfer_id = any (v_payout.transfer_in_conflitto)) then
        update public.payouts set transfer_in_conflitto = transfer_in_conflitto || p_provider_transfer_id
        where id = v_payout.id;
      end if;
      return 'conflict';
    end if;
    return 'duplicate';
  end if;

  -- Un successo è un fatto: il denaro si è mosso, qualunque cosa sia successa nel frattempo.
  if coalesce(p_ok, false) then
    if length(coalesce(p_provider_transfer_id, '')) < 4 then
      raise exception 'Identificativo del trasferimento mancante.' using errcode = '22023';
    end if;
    update public.payouts set
      stato = 'trasferito',
      provider_transfer_id = p_provider_transfer_id,
      transferred_at = now(),
      ultimo_errore = null
    where id = v_payout.id;
    update public.orders set payout_stato = 'trasferito' where id = v_payout.order_id;
    insert into public.order_events (order_id, tipo, payload)
    values (v_payout.order_id, 'payout_trasferito', jsonb_build_object(
      'amount_cents', v_payout.amount_cents,
      'stato_precedente', v_payout.stato::text
    ));
    return 'transferred';
  end if;

  -- Un fallimento vale solo per il reclamo in corso: non toglie un blocco e non riapre nulla.
  if v_payout.stato <> 'in_corso' then return 'ignored'; end if;

  -- Un'incertezza aperta non si chiude con un rifiuto: quel rifiuto non dice nulla sul tentativo originale.
  if v_payout.ultimo_errore is not null then return 'uncertain'; end if;

  -- Senza prova di rifiuto, o oltre il tempo di qualunque esecuzione viva (la stessa soglia di `payout_sanita`),
  -- il Transfer può essere partito: resta `in_corso`.
  if not coalesce(p_rifiutato, false) or v_payout.updated_at < now() - interval '15 minutes' then
    update public.payouts set ultimo_errore = left(coalesce(p_errore, 'errore sconosciuto'), 500)
    where id = v_payout.id;
    insert into public.order_events (order_id, tipo, payload)
    values (v_payout.order_id, 'payout_esito_incerto', jsonb_build_object('tentativi', v_payout.tentativi));
    return 'uncertain';
  end if;

  update public.payouts set
    stato = 'fallito',
    ultimo_errore = left(coalesce(p_errore, 'errore sconosciuto'), 500)
  where id = v_payout.id;
  update public.orders set payout_stato = 'fallito' where id = v_payout.order_id;
  insert into public.order_events (order_id, tipo, payload)
  values (v_payout.order_id, 'payout_fallito', jsonb_build_object(
    'tentativi', v_payout.tentativi
  ));
  return 'failed';
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Riconciliazione: registra un Transfer ESISTENTE, verificato da un operatore presso il fornitore
-- ---------------------------------------------------------------------------
--
-- Solo service_role, sul modello di `prelievo_riconcilia`. Non chiama il fornitore e non muove denaro. Gli argomenti
-- sono ciò che l'operatore LEGGE sul Transfer (l'ordine dai suoi metadata): devono combaciare tutti con il payout.
-- Contestazione, rimborso e stato dell'ordine restano come sono; `transferred_conflict` dice che vanno gestiti.
-- Runbook: docs/PAYOUT_ORDINI_RICONCILIAZIONE_RUNBOOK.md.

create function public.payout_riconcilia(
  p_order_id uuid,
  p_provider text,
  p_provider_transfer_id text,
  p_importo_cents integer,
  p_valuta text,
  p_destinazione text,
  p_nota text
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.orders%rowtype;
  v_payout public.payouts%rowtype;
  v_nota text := nullif(trim(coalesce(p_nota, '')), '');
  v_transfer text := nullif(trim(coalesce(p_provider_transfer_id, '')), '');
begin
  if v_nota is null or length(v_nota) > 500 then
    raise exception 'Serve una nota di prova (1-500 caratteri) che dica dove è stato verificato il Transfer.'
      using errcode = '22023';
  end if;
  if v_transfer is null then
    raise exception 'Serve l''identificativo del Transfer.' using errcode = '22023';
  end if;

  -- Stesso ordine di lock di reclamo e registrazione: prima l'ordine, poi la riga di payout.
  select * into v_order from public.orders where id = p_order_id for update;
  if not found then raise exception 'Ordine non trovato.' using errcode = 'P0001'; end if;
  select * into v_payout from public.payouts where order_id = v_order.id for update;
  if not found or v_payout.stato = 'in_attesa' or v_payout.provider is null
     or v_payout.destination_account_id is null then
    raise exception 'Nessun tentativo di trasferimento da riconciliare.' using errcode = 'P0001';
  end if;

  if p_provider is distinct from v_payout.provider then
    raise exception 'Il fornitore non coincide con quello del payout.' using errcode = 'P0001';
  end if;
  if v_payout.provider = 'stripe' and left(v_transfer, 3) <> 'tr_' then
    raise exception 'L''identificativo non è quello di un Transfer Stripe.' using errcode = 'P0001';
  end if;
  if p_importo_cents is distinct from v_payout.amount_cents then
    raise exception 'L''importo del Transfer non coincide con quello del payout.' using errcode = 'P0001';
  end if;
  if lower(p_valuta) is distinct from v_payout.currency then
    raise exception 'La valuta del Transfer non coincide con quella del payout.' using errcode = 'P0001';
  end if;
  if p_destinazione is distinct from v_payout.destination_account_id then
    raise exception 'La destinazione del Transfer non coincide con quella del payout.' using errcode = 'P0001';
  end if;

  if v_payout.stato = 'trasferito' then
    if v_payout.provider_transfer_id = v_transfer then return 'duplicate'; end if;
    raise exception 'Questo ordine risulta già trasferito con un altro identificativo: fermarsi e indagare.'
      using errcode = 'P0001';
  end if;
  if exists (select 1 from public.payouts y where y.provider_transfer_id = v_transfer and y.id <> v_payout.id)
     or exists (select 1 from public.balance_withdrawals w where w.provider_transfer_id = v_transfer) then
    raise exception 'Questo Transfer è già associato a un''altra uscita di denaro.' using errcode = 'P0001';
  end if;

  update public.payouts set
    stato = 'trasferito',
    provider_transfer_id = v_transfer,
    transferred_at = now(),
    ultimo_errore = null,
    riconciliato_at = now(),
    riconciliazione_nota = v_nota
  where id = v_payout.id;
  update public.orders set payout_stato = 'trasferito' where id = v_order.id;
  -- `order_events` è leggibile dalle parti: niente identificativi, destinazione o nota.
  insert into public.order_events (order_id, tipo, payload)
  values (v_order.id, 'payout_trasferito', jsonb_build_object(
    'amount_cents', v_payout.amount_cents,
    'stato_precedente', v_payout.stato::text,
    'origine', 'riconciliazione'
  ));

  if v_order.contestato_at is not null or v_order.stato in ('contestato', 'rimborsato')
     or v_order.balance_released_at is not null
     or exists (select 1 from public.payments y where y.order_id = v_order.id and y.amount_refunded_cents > 0) then
    return 'transferred_conflict';
  end if;
  return 'transferred';
end;
$$;

revoke execute on function public.payout_riconcilia(uuid, text, text, integer, text, text, text)
  from public, anon, authenticated;
grant execute on function public.payout_riconcilia(uuid, text, text, integer, text, text, text)
  to service_role;

comment on function public.payout_riconcilia(uuid, text, text, integer, text, text, text) is
  'Registra un Transfer d''ordine esistente, verificato presso il fornitore. Solo service_role. Non muove denaro, '
  'non chiama il fornitore e non rimuove contestazioni o rimborsi.';

-- ---------------------------------------------------------------------------
-- 7. Sanità: anche rimborsi parziali e conflitti
-- ---------------------------------------------------------------------------

create index payments_rimborsati_idx on public.payments (order_id) where amount_refunded_cents > 0;
create index payouts_transfer_in_conflitto_idx on public.payouts (order_id)
  where cardinality(transfer_in_conflitto) > 0;

create or replace function public.payout_sanita()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    -- Rifiuto provato e ordine rimborsato per intero: il denaro non è uscito ed è tornato al compratore.
    'ordini_payout_falliti',
      (select count(*) from public.orders o where o.payout_stato = 'fallito' and o.stato <> 'rimborsato'),
    -- Rimborso, intero o parziale, e Transfer riuscito: denaro uscito due volte, da verificare a mano.
    'ordini_rimborsati_con_transfer',
      (select count(*) from (
         select o.id from public.orders o where o.payout_stato = 'trasferito' and o.stato = 'rimborsato'
         union
         select o.id from public.payments y join public.orders o on o.id = y.order_id
          where y.amount_refunded_cents > 0 and o.payout_stato = 'trasferito'
       ) doppie),
    -- Fermo: esito incerto, reclamo più vecchio di qualunque esecuzione viva, o rimborso arrivato a reclamo aperto.
    'ordini_payout_fermi',
      (select count(*) from public.orders o
         left join public.payouts p on p.order_id = o.id
        where o.payout_stato = 'in_corso'
          and (p.id is null or p.ultimo_errore is not null or p.updated_at < now() - interval '15 minutes'
               or exists (select 1 from public.payments y
                           where y.order_id = o.id and y.amount_refunded_cents > 0))),
    -- Più Transfer per un ordine, o Transfer su un ordine contestato o già accreditato nel saldo.
    'ordini_payout_in_conflitto',
      (select count(*) from public.payouts p join public.orders o on o.id = p.order_id
        where cardinality(p.transfer_in_conflitto) > 0
           or (p.stato = 'trasferito' and (o.contestato_at is not null or o.balance_released_at is not null))),
    -- La stessa soglia con cui `accessori_rimborso_prepara` smette di ritentare.
    'rimborsi_accessori_da_riconciliare',
      (select count(*) from private.accessori_rimborsi r
        where r.stato in ('in_invio', 'fallito') and r.primo_invio_ambiguo_at < now() - interval '23 hours')
  );
$$;
