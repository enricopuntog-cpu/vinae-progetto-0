-- WI-EXECUTION-07, secondo rilievo della revisione (20261211110000 è pubblicata, quindi congelata).
--
-- Un "secondo Transfer" registrato su un ordine già trasferito si attribuisce per sempre. Se l'operatore scambia due
-- ordini con la stessa destinazione e lo stesso importo, il Transfer dell'ordine ancora aperto finisce sull'altro e
-- l'uscita vera non si può più chiudere (wipay02-32/33). Ora si registra solo quando non esiste un'altra uscita aperta
-- che potrebbe essere la sua. Il resto del corpo è identico a 20261211110000; l'ACL resta quella della funzione.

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

  -- Un secondo Transfer con le stesse coordinate è un fatto: denaro uscito due volte. Si registra e resta contato,
  -- ma solo se non può essere di un'uscita ancora aperta: prima si chiude quella.
  if v_payout.stato = 'trasferito' then
    if v_transfer = any (v_payout.transfer_in_conflitto) then return 'conflict'; end if;
    if exists (select 1 from public.payouts y where y.id <> v_payout.id and y.stato <> 'trasferito'
                and y.destination_account_id = v_payout.destination_account_id
                and y.amount_cents = v_payout.amount_cents)
       or exists (select 1 from public.balance_withdrawals w
                   where w.stato in ('in_corso', 'esito_incerto', 'fallito')
                     and w.destination_account_id = v_payout.destination_account_id
                     and w.amount_cents = v_payout.amount_cents) then
      raise exception
        'Un''altra uscita aperta ha la stessa destinazione e lo stesso importo: verifica a quale appartiene il Transfer.'
        using errcode = 'P0001';
    end if;
    update public.payouts set transfer_in_conflitto = transfer_in_conflitto || v_transfer where id = v_payout.id;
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
