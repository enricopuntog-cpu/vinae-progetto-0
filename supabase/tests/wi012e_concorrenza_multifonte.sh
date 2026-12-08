#!/usr/bin/env bash
# WI-EXECUTION-12 / Fase E (concorrenza reale dell'identita multi-fonte): DUE connessioni PostgreSQL vere, SOLO gate CI su stack effimero.
# NON eseguire su produzione o su uno stack condiviso.
# E2E_DB_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres E2E_STACK_NONCE=<nonce> bash "$0"
#
# Dimostra che le garanzie di `catalog.source_wine_resolve` / `source_revoke` valgono fra transazioni concorrenti VERE
# (non solo dentro una transazione):
#   1. due record della STESSA fonte che descrivono lo stesso vino: una sola identita, il secondo va alla curatela;
#   2. due fonti diverse, identificativi diversi, stesso vino: una sola identita, il secondo va alla curatela;
#   3. due record che si collegano nello stesso istante alla stessa identita esistente: entrambi collegati, nessun errore,
#      nessun doppione;
#   4. un collegamento in corso e una revoca concorrente della fonte: la revoca attende e poi revoca ANCHE il collegamento
#      appena scritto (nessun identificativo attivo di una fonte revocata);
#   5. una revoca in corso e un collegamento concorrente: il collegamento attende e poi e rifiutato (fonte non autorizzata);
#   6. la registrazione di un GTIN in corso e una revoca concorrente della fonte: la revoca attende e revoca anche il GTIN.
#
# A differenza di wi012c, qui le sessioni fanno COMMIT (senza commit il secondo non puo vedere il primo): la pulizia e quindi
# una procedura esplicita, in trap EXIT, che rimuove SOLO le righe marcate da questa esecuzione, e lo stato di ogni tabella
# del catalogo (conteggio righe) deve tornare identico a prima.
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
  || { echo 'E2E_STACK_NONCE mancante: identita dello stack effimero non dimostrata.' >&2; exit 3; }
[ "$(sql "select coalesce(shobj_description((select oid from pg_database where datname = current_database()), 'pg_database'), '')")" = "vinea-ephemeral-stack:$NONCE" ] \
  || { echo 'Marcatore dello stack effimero assente o diverso: rifiutato.' >&2; exit 3; }
[ "$(sql "select coalesce(inet_server_addr() <<= any (array['127.0.0.0/8','172.16.0.0/12','::1/128']::inet[]), false)")" = t ] \
  || { echo 'Server ne loopback ne su rete Docker locale.' >&2; exit 3; }
[ "$(sql "select count(*) from auth.users where email is null or email not like '%.test'")" = 0 ] \
  || { echo 'Il database contiene utenti non sintetici: rifiutato.' >&2; exit 3; }

R="$(sql "select substr(md5(gen_random_uuid()::text), 1, 8)")"
ACT="wi012e-conc-$R"
TMP="$(mktemp -d)"
passed=0; total=0; pa=''; pb=''
esito() {
  total=$((total + 1))
  if [ "$2" = t ]; then passed=$((passed + 1)); echo "PASS $total $1"
  else echo "FAIL $total $1"; fi
}

# Conteggio righe di OGNI tabella del catalogo (stato di confronto prima/dopo).
stato() {
  sql "select coalesce(string_agg(t || '=' || n, ',' order by t), '') from (
         select c.relname as t, (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from catalog.%I', c.relname), false, true, '')))[1]::text as n
           from pg_class c where c.relnamespace = 'catalog'::regnamespace and c.relkind = 'r') x" | md5sum | cut -c1-12
}
PRIMA="$(stato)"

pulizia() {
  # Solo le righe di questa esecuzione (fonti CONC-<R>-*, produttori 'Conc <R> *', attore ACT). I trigger append-only sono
  # esclusi per questa transazione di manutenzione dello stack effimero (ruolo di replica), mai altrove.
  sql "begin; set local session_replication_role = replica;
       delete from catalog.external_identifiers where source_id in (select id from catalog.sources where code like 'CONC-$R-%');
       delete from catalog.import_findings where source_id in (select id from catalog.sources where code like 'CONC-$R-%');
       delete from catalog.source_ingest_rules where source_id in (select id from catalog.sources where code like 'CONC-$R-%');
       delete from catalog.wines where producer_id in (select id from catalog.producers where name like 'Conc $R %');
       delete from catalog.producers where name like 'Conc $R %';
       delete from catalog.source_records where source_id in (select id from catalog.sources where code like 'CONC-$R-%');
       delete from catalog.import_runs where source_id in (select id from catalog.sources where code like 'CONC-$R-%');
       delete from catalog.import_snapshots where source_id in (select id from catalog.sources where code like 'CONC-$R-%');
       delete from catalog.sources where code like 'CONC-$R-%';
       delete from catalog.canonical_events where actor = '$ACT';
       commit;" >/dev/null
}
finale() {
  local status=$? r='?'
  trap - EXIT INT TERM
  sql "select pg_terminate_backend(pid) from pg_stat_activity
       where application_name like 'wi012e-$R-%' and pid <> pg_backend_pid()" >/dev/null 2>&1 || true
  [ -n "$pa" ] && { wait "$pa" 2>/dev/null || true; }
  [ -n "$pb" ] && { wait "$pb" 2>/dev/null || true; }
  pulizia || status=1
  r="$(stato)" || status=1
  [ "$r" = "$PRIMA" ] && [ "$total" = 14 ] && [ "$passed" = "$total" ] || status=1
  rm -rf -- "$TMP"
  echo "wi012e concorrenza multifonte: $passed/$total; stato tabelle prima/dopo: $PRIMA / $r"
  exit "$status"
}
trap finale EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# ---- impianto: fonti, regole, record, produttori (tutto con marcatore) ---------------------------------------------------------
mkfonte() { # codice record...
  local code="CONC-$R-$1"; shift
  local recs='' id
  for id in "$@"; do
    recs="$recs${recs:+,}jsonb_build_object('external_id','$id','status','Live','scope','wine','payload','{}'::jsonb,'raw','{}'::jsonb,'content_hash',md5('$R$id')||md5('$R${id}x'))"
  done
  local run n=$#
  sql "insert into catalog.sources (code, name, authorization_status, trust_tier) values ('$code', 'Fonte concorrenza $R', 'authorized', 3)" >/dev/null
  run="$(sql "select (catalog.begin_import_run('$code', repeat('f', 64), 'conc.csv', $n, '$ACT') ->> 'run_id')")"
  # istruzioni separate: la chiusura dell'import legge i record scritti dalla preparazione, che deve essere gia visibile
  sql "select catalog.stage_source_records('$run'::uuid, jsonb_build_array($recs))" >/dev/null
  sql "select catalog.finish_import_run('$run'::uuid, $n, '{\"test\":true,\"data_rows\":$n}')" >/dev/null
  sql "select catalog.source_rule_register('$code', 'v1', 'regola concorrenza', '$ACT')" >/dev/null
  sql "select catalog.source_rule_approve('$code', 'v1', '$ACT')" >/dev/null
}
mkprod() { sql "select catalog.add_manual_producer('Conc $R $1', null, 'wi012e conc', '$ACT')"; }
mkwine() { sql "select catalog.add_manual_wine('$1'::uuid, '$2', null, null, null, null, null, null, 'wi012e conc', '$ACT')"; }
resolve() { # fonte id decisione produttore nome wine
  echo "select catalog.source_wine_resolve('CONC-$R-$1', '$2', '$3', ${4:-null}, ${5:-null}, null, null, null, null, null, null, ${6:-null}, 'wi012e conc', '$ACT')"
}

# Avvia A (tiene la transazione aperta in pg_sleep, poi COMMIT) e attende che sia dentro lo sleep: barriera su pg_stat_activity.
avvia_a() { # sql...
  PGAPPNAME="wi012e-$R-a" "${PSQL[@]}" -c "begin; $1; select pg_sleep(4); commit;" >"$TMP/a.out" 2>&1 &
  pa=$!
  local dentro=f
  for _ in $(seq 1 100); do
    dentro="$(sql "select exists (select 1 from pg_stat_activity where application_name = 'wi012e-$R-a' and wait_event = 'PgSleep')")"
    [ "$dentro" = t ] && break
    sleep 0.1
  done
  [ "$dentro" = t ]
}
# Avvia B in autocommit e verifica che si accodi (attesa su un lock) mentre A tiene la transazione.
avvia_b() { # sql
  PGAPPNAME="wi012e-$R-b" "${PSQL[@]}" -c "$1" >"$TMP/b.out" 2>&1 &
  pb=$!
  local attesa=f
  for _ in $(seq 1 60); do
    attesa="$(sql "select exists (select 1 from pg_stat_activity where application_name = 'wi012e-$R-b' and wait_event_type = 'Lock')")"
    [ "$attesa" = t ] && break
    sleep 0.1
  done
  echo "$attesa"
}
# B parte in una sostituzione di comando (`$(avvia_b ...)`): il suo PID non arriva a questa shell e `wait` non lo aspetta.
# Senza questa attesa la lettura di b.out corre contro la fine di B (rosso a intermittenza nel gate, verde sul banco locale).
# Si aspetta quindi che la sessione di B sparisca da pg_stat_activity.
fine() {
  wait "$pa" 2>/dev/null || true; pa=''
  local _
  for _ in $(seq 1 300); do
    [ "$(sql "select count(*) from pg_stat_activity where application_name = 'wi012e-$R-b'")" = 0 ] && break
    sleep 0.1
  done
  pb=''
}

# ---- 1. due record della STESSA fonte, stesso vino ----------------------------------------------------------------------------
mkfonte S1 R-1 R-2
P1="$(mkprod uno)"
avvia_a "$(resolve S1 R-1 create "'$P1'" "'Vino Concorrente Uno'")" && ok=t || ok=f
w="$(avvia_b "$(resolve S1 R-2 create "'$P1'" "'Vino Concorrente Uno'")")"
fine
esito "1a. due record della stessa fonte: il secondo si accoda mentre il primo e in corso (attesa su lock)" "$([ "$ok" = t ] && [ "$w" = t ] && echo t || echo f)"
esito "1b. ...e dopo il commit del primo NON crea un secondo vino: va alla curatela (possible_duplicate)" \
  "$(n1b="$(sql "select count(*) from catalog.wines where producer_id = '$P1'")"
     if grep -q 'possible_duplicate' "$TMP/b.out" && [ "$n1b" = 1 ]; then echo t; else
       echo "diagnostica 1b: vini=$n1b; uscita di B: $(tr '\n' ' ' <"$TMP/b.out" | cut -c1-400)" >&2; echo f; fi)"
esito "1c. una sola segnalazione di possibile doppione per quel record" \
  "$([ "$(sql "select count(*) from catalog.import_findings f join catalog.sources s on s.id = f.source_id where s.code = 'CONC-$R-S1' and f.kind = 'possible_duplicate'")" = 1 ] && echo t || echo f)"

# ---- 2. due fonti diverse, identificativi diversi, stesso vino ------------------------------------------------------------------
mkfonte S2A X-1
mkfonte S2B Y-1
P2="$(mkprod due)"
avvia_a "$(resolve S2A X-1 create "'$P2'" "'Vino Concorrente Due'")" && ok=t || ok=f
w="$(avvia_b "$(resolve S2B Y-1 create "'$P2'" "'Vino  Concorrente  Due'")")"
fine
esito "2a. due fonti, identificativi diversi, stesso vino: il secondo si accoda sul vino (non sul record)" "$([ "$ok" = t ] && [ "$w" = t ] && echo t || echo f)"
esito "2b. ...una sola identita e il secondo record alla curatela, nessuna fusione automatica per nome" \
  "$(grep -q 'possible_duplicate' "$TMP/b.out" && [ "$(sql "select count(*) from catalog.wines where producer_id = '$P2'")" = 1 ] \
     && [ "$(sql "select count(*) from catalog.external_identifiers e join catalog.sources s on s.id = e.source_id where s.code like 'CONC-$R-S2%'")" = 1 ] && echo t || echo f)"

# ---- 3. due collegamenti concorrenti alla stessa identita esistente -------------------------------------------------------------
mkfonte S3 L-1 L-2
P3="$(mkprod tre)"
W3="$(mkwine "$P3" 'Vino Esistente Tre')"
avvia_a "$(resolve S3 L-1 link null null "'$W3'")" && ok=t || ok=f
w="$(avvia_b "$(resolve S3 L-2 link null null "'$W3'")")"
fine
esito "3a. due collegamenti concorrenti alla stessa identita non si bloccano a vicenda (blocco condiviso)" "$([ "$ok" = t ] && [ "$w" = f ] && echo t || echo f)"
esito "3b. ...entrambi collegati, due identificativi attivi, nessun vino in piu" \
  "$(grep -q '"linked"\|linked' "$TMP/b.out" && [ "$(sql "select count(*) from catalog.external_identifiers where wine_id = '$W3' and status = 'active'")" = 2 ] \
     && [ "$(sql "select count(*) from catalog.wines where producer_id = '$P3'")" = 1 ] && echo t || echo f)"

# ---- 4. collegamento in corso, revoca concorrente -------------------------------------------------------------------------------
mkfonte S4 D-1
P4="$(mkprod quattro)"
W4="$(mkwine "$P4" 'Vino Esistente Quattro')"
avvia_a "$(resolve S4 D-1 link null null "'$W4'")" && ok=t || ok=f
w="$(avvia_b "select catalog.source_revoke('CONC-$R-S4', 'revoca concorrente', '$ACT')")"
fine
esito "4a. la revoca attende il collegamento in corso (riga della fonte: condivisa dal collegamento, esclusiva dalla revoca)" "$([ "$ok" = t ] && [ "$w" = t ] && echo t || echo f)"
esito "4b. ...e poi revoca ANCHE l'identificativo appena scritto: nessun identificativo attivo di una fonte revocata" \
  "$([ "$(sql "select count(*) from catalog.external_identifiers e join catalog.sources s on s.id = e.source_id where s.code = 'CONC-$R-S4' and e.status = 'active'")" = 0 ] \
     && [ "$(sql "select count(*) from catalog.external_identifiers e join catalog.sources s on s.id = e.source_id where s.code = 'CONC-$R-S4' and e.status = 'revoked'")" = 1 ] && echo t || echo f)"

# ---- 5. revoca in corso, collegamento concorrente -------------------------------------------------------------------------------
mkfonte S5 E-1
P5="$(mkprod cinque)"
W5="$(mkwine "$P5" 'Vino Esistente Cinque')"
avvia_a "select catalog.source_revoke('CONC-$R-S5', 'revoca in corso', '$ACT')" && ok=t || ok=f
w="$(avvia_b "$(resolve S5 E-1 link null null "'$W5'")")"
fine
esito "5a. il collegamento attende la revoca in corso" "$([ "$ok" = t ] && [ "$w" = t ] && echo t || echo f)"
esito "5b. ...e dopo la revoca e rifiutato (fonte non autorizzata): nessun identificativo creato" \
  "$(grep -q 'source_not_authorized' "$TMP/b.out" && [ "$(sql "select count(*) from catalog.external_identifiers e join catalog.sources s on s.id = e.source_id where s.code = 'CONC-$R-S5'")" = 0 ] && echo t || echo f)"

# ---- 6. associazione di un codice a barre in corso, revoca concorrente della fonte -----------------------------------------------
mkfonte S6 G-1
P6="$(mkprod sei)"
W6="$(mkwine "$P6" 'Vino Esistente Sei')"
avvia_a "select catalog.gtin_link('4006381333931', '$W6'::uuid, null, null, 'CONC-$R-S6', null, 'vino', 'verified', null, 'concorrenza', '$ACT')" && ok=t || ok=f
w="$(avvia_b "select catalog.source_revoke('CONC-$R-S6', 'revoca concorrente al codice', '$ACT')")"
fine
esito "6a. la revoca attende la registrazione del GTIN in corso" "$([ "$ok" = t ] && [ "$w" = t ] && echo t || echo f)"
esito "6b. ...e poi revoca ANCHE l'associazione GTIN appena scritta (nessuna associazione attiva di una fonte revocata)"   "$([ "$(sql "select count(*) from catalog.external_identifiers e join catalog.sources s on s.id = e.source_id where s.code = 'CONC-$R-S6' and e.scheme = 'gtin' and e.status = 'active'")" = 0 ]      && [ "$(sql "select count(*) from catalog.external_identifiers e join catalog.sources s on s.id = e.source_id where s.code = 'CONC-$R-S6' and e.scheme = 'gtin' and e.status = 'revoked'")" = 1 ] && echo t || echo f)"

# ---- 7. nessun lock rimasto ------------------------------------------------------------------------------------------------------
esito "7. nessuna sessione di prova rimasta aperta, nessun lock di scrittura pendente" \
  "$([ "$(sql "select count(*) from pg_stat_activity where application_name like 'wi012e-$R-%' and pid <> pg_backend_pid()")" = 0 ] && echo t || echo f)"
