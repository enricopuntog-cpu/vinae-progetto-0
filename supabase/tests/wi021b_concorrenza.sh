#!/usr/bin/env bash
# WI-PARTNER-RELEASE-01 [B] — concorrenza VERA delle consegne dei produttori: sessioni psql distinte, ruoli reali, transazioni tenute aperte.
#   S1  due fonti Partner diverse chiudono insieme con lo STESSO produttore nuovo: il lock di dominio le serializza, ne passa una sola
#   S2  due tentativi sulla stessa fonte: il secondo si ferma, un solo tentativo `running`
#   S3  revoca dell'autorizzazione tecnica mentre una chiusura è in corso: la chiusura già decisa resta valida, il tentativo successivo è rifiutato
# Dati SINTETICI. SOLO stack locale/effimero (loopback). Fixture rimosse nel trap, anche in caso di errore; residui contati alla fine.
set -euo pipefail

die() { echo "ERRORE: $*" >&2; exit "${2:-1}"; }
[ -n "${E2E_DB_URL:-}" ] || die "E2E_DB_URL mancante." 2
# l'host si estrae dopo l'ultima «@» dell'autorità e deve essere esattamente loopback; nessun parametro di connessione nell'URL
case "$E2E_DB_URL" in *\?*) die "l'URL non deve avere parametri." 2 ;; esac
_auth="${E2E_DB_URL#*://}"; _auth="${_auth%%/*}"; _host="${_auth##*@}"; _host="${_host%%:*}"
case "$_host" in 127.0.0.1|localhost) ;; *) die "solo destinazioni loopback." 2 ;; esac
PSQL=(psql "$E2E_DB_URL" -X -q -v ON_ERROR_STOP=1 --no-psqlrc)
sql() { "${PSQL[@]}" -At -c "$1"; }

[ "$(sql "select count(*) from auth.users where email is null or email not like '%.test'")" = "0" ] \
  || die "il database contiene utenti reali." 2
[ "$(sql "select count(*) from catalog.sources where code like 'PARTNER-%'")" = "0" ] \
  || die "esistono già fonti Partner: prova rifiutata." 2
[ "$(sql "select count(*) from catalog.wines")" = "0" ] || die "catalogo canonico non vuoto: prova rifiutata." 2

eventi_cat="$(sql 'select coalesce(max(id), 0) from catalog.canonical_events')"
OUT="$(mktemp -d)"
pulizia() {
  local stato=$?
  "${PSQL[@]}" >/dev/null <<SQL || stato=1
begin;
set local session_replication_role = replica;
delete from catalog.import_stage where run_id in (select id from catalog.import_runs where source_id in (select id from catalog.sources where code like 'PARTNER-CC%'));
delete from catalog.source_record_events where source_record_id in (select id from catalog.source_records where source_id in (select id from catalog.sources where code like 'PARTNER-CC%'));
delete from catalog.source_records where source_id in (select id from catalog.sources where code like 'PARTNER-CC%');
delete from catalog.import_runs where source_id in (select id from catalog.sources where code like 'PARTNER-CC%');
delete from catalog.sources where code like 'PARTNER-CC%';
delete from catalog.canonical_events where id > ${eventi_cat};
commit;
SQL
  local residui
  residui="$(sql "select (select count(*) from catalog.sources where code like 'PARTNER-CC%') + (select count(*) from catalog.canonical_events where id > ${eventi_cat})" 2>/dev/null || echo '?')"
  rm -rf "$OUT"
  [ "$residui" = "0" ] || { echo "RESIDUI: $residui" >&2; stato=1; }
  exit "$stato"
}
trap pulizia EXIT

fail=0; pass=0
ok() { pass=$((pass + 1)); echo "PASS $1"; }
ko() { fail=$((fail + 1)); echo "FAIL $1 :: ${2:-}"; }
check() { if [ "$2" = "true" ]; then ok "$1"; else ko "$1" "${3:-}"; fi; }

H() { echo "md5('$1') || md5('$1' || 'x')"; }
# una riga di staging con produttore e contenuto
row() { echo "jsonb_build_object('external_id', '$1', 'status', 'active', 'scope', 'wine', 'country', 'Italy', 'payload', jsonb_build_object('external_id', '$1', 'producer', jsonb_build_object('name', '$2'), 'wine', jsonb_build_object('name', 'Vino $1')), 'raw', '{}'::jsonb, 'content_hash', $(H "$1"))"; }

# --- fixture: tre fonti Partner autorizzate sul piano legale e tecnico (porta del curatore) ---------------------------------------
"${PSQL[@]}" <<'SQL'
insert into catalog.sources (code, name, authorization_status, trust_tier, license, attribution_text) values
  ('PARTNER-CC1', 'Casa CC1 sintetica', 'authorized', 3, 'licenza di prova', 'attribuzione'),
  ('PARTNER-CC2', 'Casa CC2 sintetica', 'authorized', 3, 'licenza di prova', 'attribuzione'),
  ('PARTNER-CC3', 'Casa CC3 sintetica', 'authorized', 3, 'licenza di prova', 'attribuzione');
set role catalog_curator;
select catalog.partner_import_authorize(c, now() + interval '2 days', 'prova di concorrenza', 'e2e') from unnest(array['PARTNER-CC1', 'PARTNER-CC2', 'PARTNER-CC3']) c;
SQL

# apre un tentativo e ci mette un record: il tentativo resta `running` (autocommit, ruolo caricatore)
prepara() { # codice, identificativo record, produttore -> stampa l'id del tentativo
  "${PSQL[@]}" -At <<SQL
set role catalog_loader;
select catalog.begin_import_run('$1', md5('$1' || clock_timestamp()::text) || md5('$2'), 'f', 1, 'e2e', false, interval '10 minutes', false) ->> 'run_id' as id \gset run_
select catalog.stage_source_records(:'run_id'::uuid, jsonb_build_array($(row "$2" "$3"))) as x \gset ignora_
select :'run_id';
SQL
}

# =============== S1: identità del produttore tra fonti diverse, chiusure simultanee ============================================
run2="$(prepara PARTNER-CC2 CC2-1 'Casa Concorrente')"
run3="$(prepara PARTNER-CC3 CC3-1 'Casa Concorrente')"
( "${PSQL[@]}" -At >"$OUT/s1a.out" 2>"$OUT/s1a.err" <<SQL
begin;
set local role catalog_loader;
select catalog.partner_import_finish('$run2'::uuid, 1, '{"data_rows":1}'::jsonb) is not null;
select pg_sleep(4);
commit;
SQL
) &
pidA=$!
sleep 1.5
inizio=$(date +%s)
( "${PSQL[@]}" -At >"$OUT/s1b.out" 2>"$OUT/s1b.err" <<SQL
set role catalog_loader;
select catalog.partner_import_finish('$run3'::uuid, 1, '{"data_rows":1}'::jsonb) is not null;
SQL
) &
pidB=$!
wait "$pidA" || true
wait "$pidB" || true
attesa=$(( $(date +%s) - inizio ))
ok_a="$(grep -c '^t$' "$OUT/s1a.out" || true)"
rifiutata_b="$(grep -c 'identità del produttore' "$OUT/s1b.err" || true)"
check "S1 la prima chiusura riesce" "$([ "$ok_a" = "1" ] && echo true || echo false)" "$(cat "$OUT/s1a.err")"
check "S1 la seconda aspetta la prima (lock di dominio) e poi è rifiutata per identità del produttore (non derogabile)" "$([ "$rifiutata_b" -ge 1 ] && [ "$attesa" -ge 2 ] && echo true || echo false)" "attesa=${attesa}s err=$(tr '\n' ' ' <"$OUT/s1b.err" | cut -c1-200)"
n_ok="$(sql "select count(*) from catalog.import_runs r join catalog.sources s on s.id = r.source_id where s.code in ('PARTNER-CC2', 'PARTNER-CC3') and r.status = 'succeeded'")"
check "S1 una sola delle due consegne è stata applicata" "$([ "$n_ok" = "1" ] && echo true || echo false)" "applicate=$n_ok"
n_rec="$(sql "select count(distinct s.id) from catalog.source_records r join catalog.sources s on s.id = r.source_id where s.code in ('PARTNER-CC2', 'PARTNER-CC3')")"
check "S1 solo la fonte della consegna applicata ha record" "$([ "$n_rec" = "1" ] && echo true || echo false)" "fonti con record=$n_rec"

# =============== S2: due tentativi sulla stessa fonte ==============================================================================
( "${PSQL[@]}" -At >"$OUT/s2a.out" 2>"$OUT/s2a.err" <<SQL
begin;
set local role catalog_loader;
select catalog.begin_import_run('PARTNER-CC1', md5('a' || clock_timestamp()::text) || md5('a'), 'f', 1, 'e2e', false, interval '10 minutes', false) ->> 'mode';
select pg_sleep(4);
commit;
SQL
) &
pidA=$!
sleep 1.5
( "${PSQL[@]}" -At >"$OUT/s2b.out" 2>"$OUT/s2b.err" <<SQL
set role catalog_loader;
select catalog.begin_import_run('PARTNER-CC1', md5('b' || clock_timestamp()::text) || md5('b'), 'f', 1, 'e2e', false, interval '10 minutes', false) ->> 'mode';
SQL
) &
pidB=$!
wait "$pidA" || true
wait "$pidB" || true
n_run="$(sql "select count(*) from catalog.import_runs r join catalog.sources s on s.id = r.source_id where s.code = 'PARTNER-CC1' and r.status = 'running'")"
check "S2 un solo tentativo in corso per la fonte" "$([ "$n_run" = "1" ] && echo true || echo false)" "running=$n_run"
check "S2 il secondo tentativo è fermo (nessun esito di avvio)" "$([ ! -s "$OUT/s2b.out" ] && [ -s "$OUT/s2b.err" ] && echo true || echo false)" "$(tr '\n' ' ' <"$OUT/s2b.out") $(tr '\n' ' ' <"$OUT/s2b.err" | cut -c1-160)"
run1="$(sql "select r.id from catalog.import_runs r join catalog.sources s on s.id = r.source_id where s.code = 'PARTNER-CC1' and r.status = 'running'")"

# =============== S3: revoca mentre una chiusura è in corso ==========================================================================
"${PSQL[@]}" -At >/dev/null <<SQL
set role catalog_loader;
select catalog.stage_source_records('$run1'::uuid, jsonb_build_array($(row CC1-1 'Casa Uno'))) is not null;
SQL
( "${PSQL[@]}" -At >"$OUT/s3a.out" 2>"$OUT/s3a.err" <<SQL
begin;
set local role catalog_loader;
select catalog.partner_import_finish('$run1'::uuid, 1, '{"data_rows":1}'::jsonb) is not null;
select pg_sleep(4);
commit;
SQL
) &
pidA=$!
sleep 1.5
"${PSQL[@]}" -At >"$OUT/s3b.out" 2>"$OUT/s3b.err" <<'SQL' || true
set role catalog_curator;
select catalog.partner_import_revoke('PARTNER-CC1', 'prova di concorrenza: revoca durante la chiusura', 'e2e') is not null;
SQL
wait "$pidA" || true
check "S3 la revoca viene registrata anche con una chiusura in corso" "$(grep -c '^t$' "$OUT/s3b.out" | grep -q '^1$' && echo true || echo false)" "$(cat "$OUT/s3b.err")"
check "S3 la chiusura già decisa prima della revoca resta valida (nessun dato a metà)" "$([ "$(grep -c '^t$' "$OUT/s3a.out")" = "1" ] && [ "$(sql "select status from catalog.import_runs where id = '$run1'")" = "succeeded" ] && echo true || echo false)" "$(cat "$OUT/s3a.err")"
rif="$("${PSQL[@]}" -At 2>&1 <<'SQL' || true
set role catalog_loader;
select catalog.begin_import_run('PARTNER-CC1', md5('c' || clock_timestamp()::text) || md5('c'), 'f', 1, 'e2e', false, interval '10 minutes', false);
SQL
)"
check "S3 dopo la revoca nessun nuovo tentativo si apre" "$(echo "$rif" | grep -qi 'autorizz' && echo true || echo false)" "$(echo "$rif" | head -c 200)"

# =============== S4: la porta non si fida di un'istantanea più vecchia dell'attesa sul lock ===============================
run_rr="$(prepara PARTNER-CC2 CC2-9 'Casa Isolamento')"
rr="$("${PSQL[@]}" -At 2>&1 <<SQL || true
begin isolation level repeatable read;
set local role catalog_loader;
select catalog.partner_import_finish('$run_rr'::uuid, 1, '{"data_rows":1}'::jsonb);
rollback;
SQL
)"
check "S4 la chiusura in isolamento REPEATABLE READ è rifiutata (le letture sulle altre fonti sarebbero vecchie)" "$(echo "$rr" | grep -qi 'isolamento' && echo true || echo false)" "$(echo "$rr" | head -c 200)"

echo "wi021b concorrenza: $pass superati, $fail falliti"
[ "$fail" = "0" ] || exit 1
