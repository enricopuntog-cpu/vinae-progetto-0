-- WI-EXECUTION-07, rilievi della revisione finanziaria su 20261210100000/20261211100000 (migration già pubblicate,
-- quindi congelate). Provati da wipay02 e wipay02_concorrenza.sh. Nessun pagamento attivato.
--
--   1. un payout già tentato tornava in coda da solo passando da una contestazione risolta: `payout_prepara` lo
--      riprendeva con la stessa chiave anche dopo che il fornitore poteva averla dimenticata;
--   2. `payout_riconcilia` poteva rispondere `transferred` mentre un rimborso era in applicazione;
--   3. un secondo Transfer trovato dall'operatore non veniva registrato, e un identificativo in conflitto restava
--      attribuibile altrove;
--   4. respinta una contestazione, un ordine già trasferito restava non completato e nessun conteggio lo mostrava.

-- Stesso corpo di 20261211100000 con un cancello in più. Le righe di `payouts` nascono solo da un reclamo: una riga
-- su un ordine `in_attesa` significa che un tentativo c'è già stato. Non si riprende finché il recupero non è deciso.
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
  -- Rientrato in attesa dopo un tentativo (contestazione risolta): nessun secondo reclamo automatico.
  if v_order.payout_stato = 'in_attesa' and v_payout.id is not null then
    return jsonb_build_object('esito', 'bloccato', 'motivo', 'tentativo_precedente');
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

-- La coda non ripropone ciò che il cancello rifiuterebbe.
create or replace function public.payout_coda(p_limit integer default 50)
returns setof uuid
language sql
security definer
set search_path = ''
stable
as $$
  select o.id
  from public.orders o
  where o.payout_stato = 'in_attesa'
    and o.contestato_at is null
    and o.balance_released_at is null
    and not exists (select 1 from public.payouts p where p.order_id = o.id)
  order by o.updated_at
  limit least(greatest(coalesce(p_limit, 50), 1), 500);
$$;

-- Un identificativo registrato come conflitto appartiene a quell'ordine quanto quello principale.
create or replace function private.transfer_unico_tra_libri()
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
  if (tg_table_name = 'payouts' and (
        exists (select 1 from public.balance_withdrawals w where w.provider_transfer_id = new.provider_transfer_id)
        or exists (select 1 from public.payouts p where cardinality(p.transfer_in_conflitto) > 0
                    and new.provider_transfer_id = any (p.transfer_in_conflitto) and p.id <> new.id)))
     or (tg_table_name = 'balance_withdrawals' and exists (
        select 1 from public.payouts p where p.provider_transfer_id = new.provider_transfer_id
           or (cardinality(p.transfer_in_conflitto) > 0
               and new.provider_transfer_id = any (p.transfer_in_conflitto)))) then
    raise exception 'Questo Transfer è già associato a un''altra uscita di denaro.' using errcode = '23505';
  end if;
  return new;
end;
$$;

create or replace function public.payout_riconcilia(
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
  v_payment public.payments%rowtype;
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
  if v_payout.stato = 'trasferito' and v_payout.provider_transfer_id = v_transfer then return 'duplicate'; end if;

  -- Stesso lock del trigger: anche un identificativo che finisce fra i conflitti si attribuisce una volta sola.
  perform pg_advisory_xact_lock(hashtextextended('vinea:transfer:' || v_transfer, 0));
  if exists (select 1 from public.payouts y where y.id <> v_payout.id
              and (y.provider_transfer_id = v_transfer or v_transfer = any (y.transfer_in_conflitto)))
     or exists (select 1 from public.balance_withdrawals w where w.provider_transfer_id = v_transfer) then
    raise exception 'Questo Transfer è già associato a un''altra uscita di denaro.' using errcode = 'P0001';
  end if;

  -- Un secondo Transfer con le stesse coordinate è un fatto: denaro uscito due volte. Si registra e resta contato.
  if v_payout.stato = 'trasferito' then
    if not (v_transfer = any (v_payout.transfer_in_conflitto)) then
      update public.payouts set transfer_in_conflitto = transfer_in_conflitto || v_transfer where id = v_payout.id;
    end if;
    return 'conflict';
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

  -- Senza aspettare (l'evento del fornitore tiene il pagamento e attende l'ordine, che è nostro): se la riga sta
  -- cambiando non si può dire che sia pulita.
  select * into v_payment from public.payments where order_id = v_order.id for share skip locked;
  if (not found and exists (select 1 from public.payments where order_id = v_order.id))
     or v_payment.amount_refunded_cents > 0
     or v_order.contestato_at is not null or v_order.stato in ('contestato', 'rimborsato')
     or v_order.balance_released_at is not null then
    return 'transferred_conflict';
  end if;
  return 'transferred';
end;
$$;

-- `create or replace` conserva l'ACL; ripetuta perché sia leggibile qui.
revoke execute on function public.payout_prepara(uuid) from public, anon, authenticated;
revoke execute on function public.payout_coda(integer) from public, anon, authenticated;
revoke execute on function public.payout_riconcilia(uuid, text, text, integer, text, text, text)
  from public, anon, authenticated;
grant execute on function public.payout_prepara(uuid) to service_role;
grant execute on function public.payout_coda(integer) to service_role;
grant execute on function public.payout_riconcilia(uuid, text, text, integer, text, text, text) to service_role;

create or replace function public.payout_sanita()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    -- Rifiuto provato, o già tentato e rientrato in attesa: nessuno lo riprende. Un ordine rimborsato per intero no.
    'ordini_payout_falliti',
      (select count(*) from public.orders o
        where o.stato <> 'rimborsato'
          and (o.payout_stato = 'fallito'
               or (o.payout_stato in ('in_attesa', 'trattenuto') and o.balance_released_at is null
                   and exists (select 1 from public.payouts p where p.order_id = o.id)))),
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
    -- Più Transfer per un ordine, o Transfer su un ordine contestato, non completato o già accreditato nel saldo.
    'ordini_payout_in_conflitto',
      (select count(*) from public.payouts p join public.orders o on o.id = p.order_id
        where cardinality(p.transfer_in_conflitto) > 0
           or (p.stato = 'trasferito'
               and (o.contestato_at is not null or o.balance_released_at is not null
                    or o.stato not in ('completato', 'rimborsato')))),
    -- La stessa soglia con cui `accessori_rimborso_prepara` smette di ritentare.
    'rimborsi_accessori_da_riconciliare',
      (select count(*) from private.accessori_rimborsi r
        where r.stato in ('in_invio', 'fallito') and r.primo_invio_ambiguo_at < now() - interval '23 hours')
  );
$$;
