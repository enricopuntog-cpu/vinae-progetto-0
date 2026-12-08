#!/usr/bin/env bash
# WI-EXECUTION-12 / Fase C (concorrenza reale del ciclo di qualita): DUE connessioni PostgreSQL vere, SOLO gate CI su stack effimero.
# NON eseguire su produzione o su uno stack condiviso.
# E2E_DB_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres E2E_STACK_NONCE=<nonce> bash "$0"
#
# Nessun dato viene committato: il ciclo di qualita gira dentro transazioni chiuse da ROLLBACK, su un catalogo canonico vuoto.
#   1. la sessione A esegue brain.quality_cycle e tiene il lock del ciclo (advisory, barriera su pg_locks: nessuna attesa fissa
#      per sincronizzare) fino al rollback;
#   2. la sessione B esegue brain.quality_cycle nello stesso istante: NON si accoda ne procede in parallelo, risponde gia_in_corso;
#   3. la sessione C esegue brain.enqueue_quality_scan: non crea nessun task (il ciclo e in corso) e non resta bloccata;
#   4. rilasciato il lock da A, una nuova esecuzione completa regolarmente;
#   5. dopo la fine di tutte nessuna anomalia, nessun task e nessun evento in piu rispetto a prima.
set -euo pipefail

DB_URL="${E2E_DB_URL:-}"
[ -n "$DB_URL" ] || { echo 'E2E_DB_URL mancante.' >&2; exit 2; }
case "$DB_URL" in
  postgresql://* | postgres://*) ;;
  *) echo 'Richiesta URL PostgreSQL esplicita.' >&2; exit 3 ;;
esac
case "$DB_URL" in *pijnmcllmfgjmgsvtcej* | *\?* | *\#* | *,*) echo 'URL non ammessa.' >&2; exit 3 ;; esac
rest="${DB_URL#*://}"; authority="${rest%%/*}"; authority="${authority##*@}"
case "$authority" in
  localhost:[0-9]* | 127.0.0.1:[0-9]* | '[::1]:'[0-9]*) ;;
  *) echo 'Richiesto database loopback con porta esplicita.' >&2; exit 3 ;;
esac
unset PGHOST PGHOSTADDR PGPORT PGDATABASE PGUSER PGSERVICE PGSERVICEFILE PGOPTIONS \
  PGPASSFILE PGSSLMODE PGSSLROOTCERT PGSSLCERT PGSSLKEY PGTARGETSESSIONATTRS
export PGCONNECT_TIMEOUT=5
PSQL=(psql "$DB_URL" -X -qAt -v ON_ERROR_STOP=1 --no-psqlrc)
sql() { "${PSQL[@]}" -c "$1"; }
NONCE="${E2E_STACK_NONCE:-}"
[ -n "$NONCE" ] && [ "${#NONCE}" -ge 16 ] \
  || { echo 'E2E_STACK_NONCE mancante: identità dello stack effimero non dimostrata.' >&2; exit 3; }
[ "$(sql "select coalesce(shobj_description((select oid from pg_database where datname = current_database()), 'pg_database'), '')")" = "vinea-ephemeral-stack:$NONCE" ] \
  || { echo 'Marcatore dello stack effimero assente o diverso: rifiutato.' >&2; exit 3; }
[ "$(sql "select coalesce(inet_server_addr() <<= any (array['127.0.0.0/8','172.16.0.0/12','::1/128']::inet[]), false)")" = t ] \
  || { echo 'Server né loopback né su rete Docker locale.' >&2; exit 3; }

RUN="$(sql 'select gen_random_uuid()')"
PREFIX="wi012c-$RUN"
TMP="$(mktemp -d)"
passed=0; total=0; pa=''
esito() {
  total=$((total + 1))
  if [ "$2" = t ]; then passed=$((passed + 1)); echo "PASS $total $1"
  else echo "FAIL $total $1"; fi
}
stato() { sql "select (select count(*) from brain.anomalies) || '/' || (select count(*) from brain.tasks) || '/' || (select count(*) from brain.events)"; }
PRIMA="$(stato)"
finale() {
  local status=$? r='?'
  trap - EXIT INT TERM
  sql "select pg_terminate_backend(pid) from pg_stat_activity
       where application_name = '$PREFIX-a' and pid <> pg_backend_pid()" >/dev/null 2>&1 || status=1
  if [ -n "$pa" ]; then wait "$pa" 2>/dev/null || true; fi
  r="$(stato)" || status=1
  [ "$r" = "$PRIMA" ] && [ "$total" = 5 ] && [ "$passed" = "$total" ] || status=1
  rm -rf -- "$TMP"
  echo "wi012c concorrenza qualita: $passed/$total; stato prima/dopo: $PRIMA / $r"
  exit "$status"
}
trap finale EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# La sessione A: tiene il lock del ciclo per qualche secondo, poi ROLLBACK (nulla di committato).
PGAPPNAME="$PREFIX-a" "${PSQL[@]}" -c "begin; select brain.quality_cycle('wi012c-a'); select pg_sleep(8); rollback;" >"$TMP/a.out" 2>&1 &
pa=$!

# Barriera: il lock del ciclo e tenuto da A (chiave a 64 bit spezzata in classid/objid).
tenuto=f
for _ in $(seq 1 100); do
  tenuto="$(sql "select exists (select 1 from pg_locks where locktype = 'advisory' and granted
                   and ((classid::bigint << 32) | objid::bigint) = hashtextextended('brain.quality_cycle', 0))")"
  [ "$tenuto" = t ] && break
  sleep 0.1
done
esito "A tiene il lock del ciclo" "$tenuto"

rb="$(sql "begin; select brain.quality_cycle('wi012c-b') ->> 'esito'; rollback;" | head -n 1)"
esito "B non procede in parallelo: gia_in_corso (ottenuto: $rb)" "$([ "$rb" = gia_in_corso ] && echo t || echo f)"

rc="$(timeout 5 "${PSQL[@]}" -c "begin; select brain.enqueue_quality_scan('wi012c-c'); rollback;" 2>&1 | head -n 1)"
esito "C: enqueue durante il ciclo in corso non crea task e non si blocca (ottenuto: $rc)" "$([ "$rc" = 0 ] && echo t || echo f)"

wait "$pa" 2>/dev/null || true; pa=''
sql "select count(*) from pg_stat_activity where application_name = '$PREFIX-a'" >/dev/null
rd="$(sql "begin; select brain.quality_cycle('wi012c-d') ->> 'esito'; rollback;" | head -n 1)"
esito "rilasciato il lock, una nuova esecuzione completa (ottenuto: $rd)" "$([ "$rd" = completato ] && echo t || echo f)"

# Nessun lock advisory residuo dopo la fine di tutte le sessioni.
re="$(sql "select count(*) from pg_locks where locktype = 'advisory' and granted
             and ((classid::bigint << 32) | objid::bigint) = hashtextextended('brain.quality_cycle', 0)")"
esito "nessun lock del ciclo rimasto acceso" "$([ "$re" = 0 ] && echo t || echo f)"
