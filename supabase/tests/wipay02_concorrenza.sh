#!/usr/bin/env bash
# WI-EXECUTION-07 (wipay02) — sessioni PostgreSQL separate: reclamo contro un evento di rimborso in applicazione,
# rimborso arrivato durante un reclamo, due riconciliazioni insieme, stesso Transfer a un ordine e a un prelievo.
# Nessuna chiamata a un fornitore. SOLO stack locale/effimero (loopback). Le fixture sono committate e rimosse nel
# trap; residui verificati a zero.
set -euo pipefail

die() { echo "ERRORE: $*" >&2; exit "${2:-1}"; }
[ -n "${E2E_DB_URL:-}" ] || die "E2E_DB_URL mancante." 2
case "$E2E_DB_URL" in
  *@127.0.0.1:*|*@localhost:*) ;;
  *) die "solo destinazioni loopback." 2 ;;
esac
PSQL=(psql "$E2E_DB_URL" -X -q -v ON_ERROR_STOP=1 --no-psqlrc)
sql() { "${PSQL[@]}" -At -c "$1"; }

[ "$(sql "select count(*) from auth.users where email is null or email not like '%.test'")" = "0" ] \
  || die "il database contiene utenti reali." 2

COMPRATORE='d7c00000-0000-4000-a000-000000000001'
VENDITORE='d7c00000-0000-4000-9000-000000000001'
PRELIEVO='d7c00000-0000-4000-d000-000000000001'
ordine() { echo "d7c00000-0000-4000-8000-00000000000$1"; }
ORDINI="'$(ordine 1)','$(ordine 2)','$(ordine 3)','$(ordine 4)','$(ordine 5)'"
OUT="$(mktemp -d)"
conta_residui="select (select count(*) from public.orders where id in (${ORDINI})) + (select count(*) from public.payouts where order_id in (${ORDINI})) + (select count(*) from public.profiles where id in ('${COMPRATORE}', '${VENDITORE}')) + (select count(*) from public.balance_withdrawals where id = '${PRELIEVO}') + (select count(*) from public.payment_provider_events where event_id like 'evt_wipay02c%')"
[ "$(sql "$conta_residui")" = "0" ] || die "fixture wipay02 gia presenti: prova rifiutata." 2

pulizia() {
  local stato=$?
  wait 2>/dev/null || true
  "${PSQL[@]}" >/dev/null <<SQL || stato=1
begin;
set local session_replication_role = replica;
delete from public.order_events where order_id in (${ORDINI});
delete from public.payouts where order_id in (${ORDINI});
delete from public.payments where order_id in (${ORDINI});
delete from public.payment_provider_events where event_id like 'evt_wipay02c%';
delete from public.balance_withdrawals where id = '${PRELIEVO}';
delete from public.balance_reservations where id = '${PRELIEVO}';
delete from public.orders where id in (${ORDINI});
delete from public.listings where seller_id = '${VENDITORE}';
delete from public.bottle_units where owner_id = '${VENDITORE}';
delete from public.seller_payout_accounts where seller_id = '${VENDITORE}';
delete from public.profiles where id in ('${COMPRATORE}', '${VENDITORE}');
commit;
SQL
  rm -rf "$OUT"
  [ "$(sql "$conta_residui")" = "0" ] || { echo "ERRORE: residui wipay02" >&2; stato=1; }
  exit "$stato"
}
trap pulizia EXIT

{
  cat <<SQL
begin;
set local session_replication_role = replica;
insert into public.profiles (id, username) values ('${COMPRATORE}', 'wipay02c_compratore'), ('${VENDITORE}', 'wipay02c_venditore');
insert into public.seller_payout_accounts (seller_id, provider, provider_account_id, charges_enabled, payouts_enabled)
values ('${VENDITORE}', 'stripe', 'acct_wipay02c', true, true);
insert into public.balance_reservations (id, owner_id, amount_cents, scopo, idempotency_key)
values ('${PRELIEVO}', '${VENDITORE}', 4500, 'prelievo', 'wipay02c-riserva');
insert into public.balance_withdrawals (id, owner_id, amount_cents, stato, reservation_id, provider,
  destination_account_id, idempotency_key)
values ('${PRELIEVO}', '${VENDITORE}', 4500, 'in_corso', '${PRELIEVO}', 'stripe', 'acct_wipay02c', 'wipay02c-prelievo');
SQL
  for n in 1 2 3 4 5; do
    cat <<SQL
insert into public.bottle_units (id, wine_id, formato, owner_id)
values ('d7c00000-0000-4000-b000-00000000000${n}', gen_random_uuid(), '0,75 L', '${VENDITORE}');
insert into public.listings (id, seller_id, bottle_unit_id, slug, prezzo_cents)
values ('d7c00000-0000-4000-c000-00000000000${n}', '${VENDITORE}', 'd7c00000-0000-4000-b000-00000000000${n}', 'wipay02c-${n}', 4500);
insert into public.orders (id, listing_id, buyer_id, seller_id, seller_bottle_unit_id, stato, payout_stato, delivery_mode,
  prezzo_cents, prezzo_unitario_cents, venditore_classe, idempotency_key, reservation_expires_at, paid_at, consegnato_at)
values ('$(ordine $n)', 'd7c00000-0000-4000-c000-00000000000${n}', '${COMPRATORE}', '${VENDITORE}',
  'd7c00000-0000-4000-b000-00000000000${n}', 'completato', 'in_attesa', 'spedizione', 4500, 4500, 'privato',
  'wipay02c-${n}', now(), now(), now());
insert into public.payments (order_id, provider, provider_session_id, provider_intent_id, stato, amount_cents, currency)
values ('$(ordine $n)', 'stripe', 'cs_wipay02c_${n}', 'pi_wipay02c_${n}', 'paid', 4500, 'eur');
SQL
  done
  echo "commit;"
} | "${PSQL[@]}" >/dev/null

passati=0
totale=0
verifica() {
  totale=$((totale + 1))
  if [ "$2" = "$3" ]; then passati=$((passati + 1)); echo "PASS $1"; else echo "FAIL $1 :: atteso '$3', ottenuto '$2'"; fi
}
reclama() { echo "select coalesce(x->>'motivo', x->>'esito') from (select public.payout_prepara('$(ordine "$1")') x) q;"; }
riconcilia() {
  echo "select public.payout_riconcilia('$(ordine "$1")', 'stripe', '$2', 4500, 'eur', 'acct_wipay02c', 'prova sintetica');"
}

# 1. Un evento di rimborso ha preso la riga di pagamento (primo passo di payment_apply_provider_event) e sta per
#    prendere l'ordine: il reclamo non deve partire, né aspettare, né finire in deadlock.
"${PSQL[@]}" -At >"$OUT/a" 2>&1 <<SQL &
begin;
select 'pagamento' from public.payments where order_id = '$(ordine 1)' for update;
select pg_sleep(3);
select 'ordine' from public.orders where id = '$(ordine 1)' for update;
commit;
SQL
sleep 1
inizio=$(date +%s)
sql "$(reclama 1)" >"$OUT/b" 2>&1 || true
attesa=$(($(date +%s) - inizio))
wait || true
verifica "con un rimborso in applicazione il Transfer non viene autorizzato" "$(cat "$OUT/b")" "incasso_in_aggiornamento"
verifica "il reclamo non aspetta il lock del pagamento" "$([ "$attesa" -le 1 ] && echo si || echo no)" "si"
verifica "nessun deadlock: l'evento arriva fino all'ordine" "$(grep -c '^ordine$' "$OUT/a" || true)" "1"

# 2. Il rimborso arriva mentre il reclamo è aperto: aspetta, si registra, il reclamo resta e viene contato.
fermi_prima="$(sql "select public.payout_sanita()->>'ordini_payout_fermi'")"
"${PSQL[@]}" -At >"$OUT/a" 2>&1 <<SQL &
begin;
$(reclama 2)
select pg_sleep(3);
commit;
SQL
sleep 1
sql "select public.payment_apply_provider_event('stripe', 'evt_wipay02c_2', 'refunded', extract(epoch from now())::bigint,
  jsonb_build_object('intent_id', 'pi_wipay02c_2', 'provider_event_type', 'charge.refunded', 'amount_cents', 4500,
    'amount_refunded', 1000, 'refunded', false, 'currency', 'eur'));" >"$OUT/b" 2>&1 || true
wait || true
verifica "il rimborso concorrente viene applicato, non perso" "$(cat "$OUT/b")" "processed"
verifica "il reclamo resta in corso accanto al rimborso" \
  "$(sql "select o.payout_stato::text || '/' || p.amount_refunded_cents from public.orders o join public.payments p on p.order_id = o.id where o.id = '$(ordine 2)'")" "in_corso/1000"
verifica "il conflitto è contato subito" \
  "$(($(sql "select public.payout_sanita()->>'ordini_payout_fermi'") - fermi_prima))" "1"

# 3. Due riconciliazioni sovrapposte dello stesso ordine con la stessa prova.
sql "$(reclama 3)" >/dev/null
"${PSQL[@]}" -At >"$OUT/a" 2>&1 <<SQL &
begin;
$(riconcilia 3 tr_wipay02c_3)
select pg_sleep(3);
commit;
SQL
sleep 1
sql "$(riconcilia 3 tr_wipay02c_3)" >"$OUT/b" 2>&1 || true
wait || true
verifica "la prima riconciliazione registra" "$(grep -c '^transferred$' "$OUT/a" || true)" "1"
verifica "la seconda è un duplicato" "$(cat "$OUT/b")" "duplicate"
verifica "un solo evento di trasferimento" \
  "$(sql "select count(*) from public.order_events where order_id = '$(ordine 3)' and tipo = 'payout_trasferito'")" "1"

# 4. Lo stesso Transfer attribuito insieme a un ordine e a un prelievo: deve vincerne uno solo.
sql "$(reclama 4)" >/dev/null
"${PSQL[@]}" -At >"$OUT/a" 2>&1 <<SQL &
begin;
$(riconcilia 4 tr_wipay02c_4)
select pg_sleep(3);
commit;
SQL
sleep 1
if sql "update public.balance_withdrawals set provider_transfer_id = 'tr_wipay02c_4' where id = '${PRELIEVO}';" >"$OUT/b" 2>&1; then
  prelievo=accettato
else
  prelievo=rifiutato
fi
wait || true
verifica "il prelievo sovrapposto non prende il Transfer dell'ordine" "$prelievo" "rifiutato"
verifica "il Transfer risulta attribuito una volta sola" \
  "$(sql "select (select count(*) from public.payouts where provider_transfer_id = 'tr_wipay02c_4') + (select count(*) from public.balance_withdrawals where provider_transfer_id = 'tr_wipay02c_4')")" "1"

# 5. Riconciliazione mentre un evento di rimborso ha già la riga di pagamento: non aspetta e non dice "pulito".
sql "$(reclama 5)" >/dev/null
"${PSQL[@]}" -At >"$OUT/a" 2>&1 <<SQL &
begin;
select 'pagamento' from public.payments where order_id = '$(ordine 5)' for update;
select pg_sleep(3);
select 'ordine' from public.orders where id = '$(ordine 5)' for update;
commit;
SQL
sleep 1
sql "$(riconcilia 5 tr_wipay02c_5)" >"$OUT/b" 2>&1 || true
wait || true
verifica "con l'incasso in aggiornamento la riconciliazione segnala il conflitto" "$(cat "$OUT/b")" "transferred_conflict"
verifica "e l'evento arriva fino all'ordine senza deadlock" "$(grep -c '^ordine$' "$OUT/a" || true)" "1"

echo "wipay02 concorrenza: ${passati}/${totale}"
[ "$passati" = "$totale" ] || die "wipay02 concorrenza: ${passati}/${totale}"
