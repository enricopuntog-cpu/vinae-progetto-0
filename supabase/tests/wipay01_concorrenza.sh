#!/usr/bin/env bash
# WI-EXECUTION-06 (wipay01) — due esecutori veri sullo stesso ordine (sessioni PostgreSQL separate):
# il primo reclama e tiene aperta la transazione; il secondo si sovrappone, aspetta il lock e NON ottiene le coordinate
# del Transfer. Nessuna chiamata a un fornitore.
# SOLO stack locale/effimero (loopback). Le fixture sono committate e rimosse nel trap; residui verificati a zero.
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

COMPRATORE='d6c00000-0000-4000-a000-000000000001'
VENDITORE='d6c00000-0000-4000-9000-000000000001'
UNITA='d6c00000-0000-4000-b000-000000000001'
ANNUNCIO='d6c00000-0000-4000-c000-000000000001'
ORDINE='d6c00000-0000-4000-8000-000000000001'
OUT="$(mktemp -d)"
conta_residui="select (select count(*) from public.orders where id = '${ORDINE}') + (select count(*) from public.payouts where order_id = '${ORDINE}') + (select count(*) from public.profiles where id in ('${COMPRATORE}', '${VENDITORE}'))"
[ "$(sql "$conta_residui")" = "0" ] || die "fixture wipay01 gia presenti: prova rifiutata." 2

pulizia() {
  local stato=$?
  wait 2>/dev/null || true
  "${PSQL[@]}" >/dev/null <<SQL || stato=1
begin;
set local session_replication_role = replica;
delete from public.order_events where order_id = '${ORDINE}';
delete from public.payouts where order_id = '${ORDINE}';
delete from public.payments where order_id = '${ORDINE}';
delete from public.orders where id = '${ORDINE}';
delete from public.listings where id = '${ANNUNCIO}';
delete from public.bottle_units where id = '${UNITA}';
delete from public.seller_payout_accounts where seller_id = '${VENDITORE}';
delete from public.profiles where id in ('${COMPRATORE}', '${VENDITORE}');
commit;
SQL
  rm -rf "$OUT"
  [ "$(sql "$conta_residui")" = "0" ] || { echo "ERRORE: residui wipay01" >&2; stato=1; }
  exit "$stato"
}
trap pulizia EXIT

"${PSQL[@]}" >/dev/null <<SQL
begin;
set local session_replication_role = replica;
insert into public.profiles (id, username) values ('${COMPRATORE}', 'wipay01c_compratore'), ('${VENDITORE}', 'wipay01c_venditore');
insert into public.bottle_units (id, wine_id, formato, owner_id) values ('${UNITA}', gen_random_uuid(), '0,75 L', '${VENDITORE}');
insert into public.listings (id, seller_id, bottle_unit_id, slug, prezzo_cents)
values ('${ANNUNCIO}', '${VENDITORE}', '${UNITA}', 'wipay01c', 4500);
insert into public.orders (id, listing_id, buyer_id, seller_id, seller_bottle_unit_id, stato, payout_stato, delivery_mode,
  prezzo_cents, prezzo_unitario_cents, venditore_classe, idempotency_key, reservation_expires_at, paid_at, consegnato_at)
values ('${ORDINE}', '${ANNUNCIO}', '${COMPRATORE}', '${VENDITORE}', '${UNITA}', 'completato', 'in_attesa', 'spedizione',
  4500, 4500, 'privato', 'wipay01c-1', now(), now(), now());
insert into public.payments (order_id, provider, provider_session_id, provider_intent_id, stato, amount_cents, currency)
values ('${ORDINE}', 'stripe', 'cs_wipay01c', 'pi_wipay01c', 'paid', 4500, 'eur');
insert into public.seller_payout_accounts (seller_id, provider, provider_account_id, charges_enabled, payouts_enabled)
values ('${VENDITORE}', 'stripe', 'acct_wipay01c', true, true);
commit;
SQL

passati=0
totale=0
verifica() {
  totale=$((totale + 1))
  if [ "$2" = "$3" ]; then passati=$((passati + 1)); echo "PASS $1"; else echo "FAIL $1 :: atteso '$3', ottenuto '$2'"; fi
}

reclama="select coalesce(x->>'motivo', x->>'esito') from (select public.payout_prepara('${ORDINE}') x) q;"

# A reclama e tiene la transazione aperta; B parte mentre A è ancora dentro.
"${PSQL[@]}" -At >"$OUT/a" <<SQL &
begin;
${reclama}
select pg_sleep(3);
commit;
SQL
sleep 1
inizio=$(date +%s)
sql "$reclama" >"$OUT/b"
attesa=$(($(date +%s) - inizio))
wait

verifica "il primo esecutore ottiene il Transfer" "$(grep -c '^da_trasferire$' "$OUT/a")" "1"
verifica "il secondo, sovrapposto, resta fuori" "$(cat "$OUT/b")" "esecuzione_in_corso"
verifica "il secondo ha davvero aspettato il lock del primo" "$([ "$attesa" -ge 1 ] && echo si || echo no)" "si"
verifica "un solo payout e nessun tentativo in piu" \
  "$(sql "select count(*) || '/' || max(tentativi) from public.payouts where order_id = '${ORDINE}'")" "1/0"

echo "wipay01 concorrenza: ${passati}/${totale}"
[ "$passati" = "$totale" ] || die "wipay01 concorrenza: ${passati}/${totale}"
