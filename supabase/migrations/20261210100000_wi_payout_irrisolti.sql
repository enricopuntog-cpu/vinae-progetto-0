-- WI-EXECUTION-06, fase D: payout d'ordine irrisolti. Nessun pagamento attivato, nessun ritentativo automatico.
--
-- Difetti corretti (provati dalla griglia wipay01):
--   1. `payout_prepara` riprendeva un ordine `in_corso`: due esecutori ottenevano entrambi le coordinate del Transfer,
--      il secondo riceveva un conflitto dal fornitore e registrava `fallito`;
--   2. un esito senza prova di rifiuto (timeout, 5xx, risposta persa) diventava `fallito`, che ammette la
--      contestazione: l'ordine si poteva bloccare mentre il Transfer poteva essere già partito;
--   3. un esito tardivo cancellava un blocco;
--   4. nessun controllo contava i payout `fallito` o `in_corso` rimasti fermi, e il job restava verde.
--
-- Un esito incerto resta `in_corso`: non entra in coda, non si contesta, non si riprende e si conta. Chiuderlo richiede
-- una verifica presso il fornitore; la procedura di recupero è una decisione non ancora presa.

-- Stesso ordine di lock ovunque: prima l'ordine, poi la riga di payout.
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

  select * into v_payment from public.payments where order_id = v_order.id;
  if not found or v_payment.stato <> 'paid' or v_payment.amount_refunded_cents > 0 then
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

revoke execute on function public.payout_prepara(uuid) from public, anon, authenticated;
grant execute on function public.payout_prepara(uuid) to service_role;

-- Una firma sola: con due, la chiamata a quattro argomenti sarebbe ambigua. Un esecutore precedente che chiama senza
-- `p_rifiutato` ottiene il comportamento prudente (incerto).
drop function public.payout_registra_esito(uuid, boolean, text, text);

create function public.payout_registra_esito(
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
  if v_payout.stato = 'trasferito' then return 'duplicate'; end if;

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

  -- Senza prova di rifiuto il Transfer può essere partito: resta `in_corso`.
  if not coalesce(p_rifiutato, false) then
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

revoke execute on function public.payout_registra_esito(uuid, boolean, text, text, boolean)
  from public, anon, authenticated;
grant execute on function public.payout_registra_esito(uuid, boolean, text, text, boolean) to service_role;

-- Stock di ciò che nessuna esecuzione chiuderà da sola. Solo conteggi, nessuna scrittura.
create index orders_payout_irrisolti_idx on public.orders (payout_stato)
  where payout_stato in ('in_corso', 'fallito') or (payout_stato = 'trasferito' and stato = 'rimborsato');

create function public.payout_sanita()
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
    -- Rimborso arrivato mentre il Transfer era in volo o dopo: denaro uscito due volte, da verificare a mano.
    'ordini_rimborsati_con_transfer',
      (select count(*) from public.orders o where o.payout_stato = 'trasferito' and o.stato = 'rimborsato'),
    -- Fermo: esito incerto registrato, oppure reclamo più vecchio di qualunque esecuzione viva.
    'ordini_payout_fermi',
      (select count(*) from public.orders o
         left join public.payouts p on p.order_id = o.id
        where o.payout_stato = 'in_corso'
          and (p.id is null or p.ultimo_errore is not null or p.updated_at < now() - interval '15 minutes')),
    -- La stessa soglia con cui `accessori_rimborso_prepara` smette di ritentare.
    'rimborsi_accessori_da_riconciliare',
      (select count(*) from private.accessori_rimborsi r
        where r.stato in ('in_invio', 'fallito') and r.primo_invio_ambiguo_at < now() - interval '23 hours')
  );
$$;

revoke execute on function public.payout_sanita() from public, anon, authenticated;
grant execute on function public.payout_sanita() to service_role;
