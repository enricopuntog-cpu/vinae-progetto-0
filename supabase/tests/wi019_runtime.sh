#!/usr/bin/env bash
# WI-019 — runtime del worker con processi e PostgreSQL veri: cancellazione effettiva alla scadenza, SIGTERM durante
# l'I/O, crash e riavvio, lease scaduto, recupero idempotente, task non autorizzato, revoca, privilegi minimi e, dove
# c'è Docker (CI), la stessa immagine con limiti di risorse fermata da `docker stop`.
# SOLO stack locale/effimero (loopback). Fixture rimosse nel trap. Password casuali, mai scritte ne stampate.
set -euo pipefail

die() { echo "ERRORE: $*" >&2; exit "${2:-1}"; }
[ -n "${E2E_DB_URL:-}" ] || die "E2E_DB_URL mancante." 2
case "$E2E_DB_URL" in
  *@127.0.0.1:*|*@localhost:*) ;;
  *) die "solo destinazioni loopback." 2 ;;
esac
command -v bun >/dev/null || die "bun non disponibile." 2
cd "$(dirname "$0")/../.."
export PGOPTIONS="-c statement_timeout=20000 -c lock_timeout=10000"
PSQL=(psql "$E2E_DB_URL" -X -q -v ON_ERROR_STOP=1 --no-psqlrc)
sql() { "${PSQL[@]}" -At -c "$1"; }

[ "$(sql "select count(*) from auth.users where email is null or email not like '%.test'")" = "0" ] \
  || die "il database contiene utenti reali." 2
[ "$(sql "select (select count(*) from catalog.wines) + (select count(*) from catalog.contributions) + (select count(*) from brain.agents) + (select count(*) from brain.tasks)")" = "0" ] \
  || die "catalogo, proposte, agenti o task non vuoti: prova rifiutata." 2

# I segnali POSIX si provano su Linux. Altrove un `kill -TERM` termina il processo senza passare dal gestore.
segnali=1
if [ "$(uname -s)" != Linux ]; then
  [ "${CI:-}" != true ] || die "in CI la prova dei segnali richiede Linux." 2
  segnali=0
fi

HOSTPART="${E2E_DB_URL#*@}"
OUT="$(mktemp -d)"
RUOLO=vinea_e2e_rt
CONTENITORE=wi019-worker-prova
IMMAGINE=vinea-brain-worker-prova
PASSWORD="$(sql "select replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')")"
URL_AGENTE="postgresql://$RUOLO:$PASSWORD@$HOSTPART"
eventi_brain="$(sql 'select coalesce(max(id), 0) from brain.events')"
eventi_cat="$(sql 'select coalesce(max(id), 0) from catalog.canonical_events')"

pulizia() {
  local stato=$?
  sql "select count(pg_terminate_backend(pid)) from pg_stat_activity where application_name = 'wi019_blocco' or usename = '$RUOLO'" >/dev/null 2>&1 || true
  if command -v docker >/dev/null; then docker rm -f "$CONTENITORE" >/dev/null 2>&1 || true; fi
  wait 2>/dev/null || true
  "${PSQL[@]}" >/dev/null <<SQL || stato=1
begin;
set local session_replication_role = replica;
delete from brain.task_evidence;
delete from brain.task_dependencies;
delete from brain.tasks;
delete from brain.anomalies;
delete from brain.events where id > ${eventi_brain};
delete from brain.agents;
delete from catalog.canonical_events where id > ${eventi_cat};
delete from catalog.contribution_submissions;
delete from catalog.contributions;
commit;
drop role if exists $RUOLO;
SQL
  rm -rf "$OUT"
  local residui
  residui="$(sql "select (select count(*) from brain.agents) + (select count(*) from brain.tasks) + (select count(*) from catalog.contributions) + (select count(*) from pg_roles where rolname = '$RUOLO')")"
  [ "$residui" = "0" ] || { echo "ERRORE: residui wi019 runtime = $residui" >&2; stato=1; }
  exit "$stato"
}
trap pulizia EXIT

passati=0
totale=0
verifica() {
  totale=$((totale + 1))
  if [ "$2" = "$3" ]; then passati=$((passati + 1)); echo "PASS $1"; else echo "FAIL $1 :: atteso '$3', ottenuto '$2'"; fi
}
campo() { node -e 'const v=JSON.parse(process.argv[1]);console.log(JSON.stringify(process.argv[2].split(".").reduce((o,k)=>o?.[k],v)))' "$1" "$2" | tr -d '"'; }
worker() {
  VINEA_WORKER_ENABLED=true VINEA_AGENT_DATABASE_URL="$URL_AGENTE" bun tools/company-brain/worker.mjs --max "${1:-1}" | tail -n 1 || true
}
attive() { sql "select count(*) from pg_stat_activity where usename = '$RUOLO' and state = 'active'"; }
aspetta() { # comando SQL, valore atteso, tentativi da 100 ms
  for _ in $(seq 1 "${3:-100}"); do
    [ "$(sql "$1")" = "$2" ] && return 0
    sleep 0.1
  done
  return 1
}
# Un blocco del proprietario rende «lungo» l'inserimento di un'evidenza: è l'I/O in corso da interrompere.
blocca() {
  PGAPPNAME=wi019_blocco sql "begin; lock table brain.task_evidence in exclusive mode; select pg_sleep(60); rollback;" >/dev/null 2>&1 &
  aspetta "select count(*) from pg_locks l join pg_stat_activity a on a.pid = l.pid where a.application_name = 'wi019_blocco' and l.mode = 'ExclusiveLock' and l.relation = 'brain.task_evidence'::regclass and l.granted" 1 \
    || die "blocco di prova non acquisito"
}
sblocca() {
  sql "select count(pg_cancel_backend(pid)) from pg_stat_activity where application_name = 'wi019_blocco'" >/dev/null
  aspetta "select count(*) from pg_stat_activity where application_name = 'wi019_blocco' and state = 'active'" 0 || die "blocco non rilasciato"
}
stato_task() { sql "select status || ' ' || attempts || ' ' || (lease_token is null) from brain.tasks where id = '$1'"; }
ripresentabile() { sql "update brain.tasks set not_before = null where id = '$1'" >/dev/null; }
nuovo_task() { # etichetta -> id del solo task catalogo in attesa
  sql "select * from catalog.contribution_register('annuncio', jsonb_build_object('produttore','Wi019 Runtime','nome','$1','annata',2019), null, null, 'annuncio:wi019-$1')" >/dev/null
  sql "select brain.enqueue_catalog_work(100, 'e2e')" >/dev/null
  sql "select id from brain.tasks where task_type = 'catalogo.proposta' and status = 'in_attesa' order by created_at desc, id desc limit 1"
}

# ------------------------------------------------------------------------------------------ identità e privilegi
"${PSQL[@]}" -v agente=catalog_manager -v ruolo="$RUOLO" -v tipi=catalogo.proposta <tools/company-brain/agente/registra.sql >/dev/null
sql "alter role $RUOLO password '$PASSWORD'" >/dev/null
sql "update brain.agents set enabled = true" >/dev/null
verifica "login minimo: nessun attributo amministrativo, due connessioni, scadenze di ruolo" \
  "$(sql "select (rolsuper or rolbypassrls or rolcreaterole or rolcreatedb or rolreplication)::text || ' ' || rolconnlimit || ' ' || (rolconfig::text like '%statement_timeout=30s%')::text from pg_roles where rolname = '$RUOLO'")" \
  "false 2 true"
negato="$(PGPASSWORD="$PASSWORD" bun -e 'const s=new Bun.SQL({url:process.argv[1],max:1});const e=[];for(const q of ["select 1 from public.profiles","select 1 from brain.tasks","select 1 from private.media_pubblici_upload","select brain.scheduler_tick($$x$$,1)"]){try{await s.unsafe(q);e.push("ammessa")}catch(x){e.push(x.errno??x.code)}}console.log(e.join(" "));await s.end()' "$URL_AGENTE")"
verifica "il login dell'agente non legge i domini né le tabelle del brain e non guida lo scheduler" \
  "$negato" "42501 42501 42501 42501"

# ------------------------------------------------------------------------------------------ task non autorizzato
# WI-EXECUTION-11 B: senza rilievi il ciclo non accoda piu nulla; il task per il tipo non concesso si crea direttamente.
sql "select brain.enqueue_task('qualita.scansione', 'Scansione di qualita e2e', 3, '{}'::jsonb, 'qualita:e2e:wi019', true, null)" >/dev/null
r="$(worker 3)"
verifica "un tipo di task non concesso non viene preso" \
  "$(campo "$r" giri.length) $(sql "select status from brain.tasks where task_type = 'qualita.scansione'")" "0 in_attesa"

# ------------------------------------------------------------------------------------------ cancellazione alla scadenza
t1="$(nuovo_task scadenza)"
blocca
r="$(VINEA_AGENT_DATABASE_URL="$URL_AGENTE" bun supabase/tests/wi019_scadenza.mjs --vecchio | tail -n 1)"
verifica "controllo causale: smettere di aspettare lascia la query in corso nel database" "$(campo "$r" attive)" "1"
aspetta "select count(*) from pg_stat_activity where usename = '$RUOLO' and state = 'active'" 0 120 || die "sessione del controllo ancora attiva"
sblocca
sql "update brain.tasks set status = 'in_attesa', lease_agent = null, lease_token = null, lease_started_at = null, lease_expires_at = null, attempts = 0, not_before = null where id = '$t1'" >/dev/null
blocca
r="$(VINEA_AGENT_DATABASE_URL="$URL_AGENTE" bun supabase/tests/wi019_scadenza.mjs | tail -n 1)"
verifica "alla scadenza la query viene annullata nel database" "$(campo "$r" giri) $(campo "$r" attive)" "[interrotto] 0"
verifica "il task interrotto torna in coda con un solo tentativo e senza lease" "$(stato_task "$t1")" "in_attesa 1 true"
sblocca
ripresentabile "$t1"
r="$(worker 1)"
verifica "alla ripresa il task si completa una volta" "$(campo "$r" giri.0.esito) $(stato_task "$t1")" "in_approvazione in_approvazione 2 true"
evidenze_normali="$(sql "select count(*) from brain.task_evidence where task_id = '$t1'")"

# ------------------------------------------------------------------------------------------ crash, lease scaduto, ripresa
t2="$(nuovo_task crash)"
blocca
VINEA_WORKER_ENABLED=true VINEA_AGENT_DATABASE_URL="$URL_AGENTE" bun tools/company-brain/worker.mjs --max 1 >"$OUT/crash.log" 2>&1 &
pid=$!
aspetta "select count(*) from pg_stat_activity where usename = '$RUOLO' and state = 'active' and wait_event_type = 'Lock'" 1 \
  || die "il worker non ha raggiunto l'I/O bloccato"
kill -9 "$pid" 2>/dev/null || true
wait "$pid" 2>/dev/null || true
# senza nessuno che annulli, il limite è lo statement/lock timeout del ruolo
aspetta "select count(*) from pg_stat_activity where usename = '$RUOLO' and state = 'active'" 0 150 || die "sessione orfana oltre le scadenze del ruolo"
sblocca
verifica "dopo un crash il lease resta al task finché non scade" "$(stato_task "$t2")" "assegnato 1 false"
sql "update brain.tasks set lease_expires_at = clock_timestamp() - interval '1 second' where id = '$t2'" >/dev/null
r="$(worker 1)"
ripresentabile "$t2"
if [ "$(campo "$r" giri.length)" = "0" ]; then r="$(worker 1)"; fi
verifica "lease scaduto: un nuovo processo recupera il task e lo completa" \
  "$(campo "$r" giri.0.esito) $(sql "select status from brain.tasks where id = '$t2'")" "in_approvazione in_approvazione"
verifica "il recupero non duplica evidenze né proposte" \
  "$(sql "select count(*) from brain.task_evidence where task_id = '$t2'") $(sql "select count(*) from brain.tasks where task_type = 'catalogo.proposta'")" \
  "$evidenze_normali 2"

# Il crash più esigente arriva dopo evidenze già confermate: la ripresa le ripete e il database non le raddoppia.
t6="$(nuovo_task dopo-evidenze)"
uscita=0
VINEA_AGENT_DATABASE_URL="$URL_AGENTE" bun supabase/tests/wi019_scadenza.mjs --muori-prima-della-consegna >/dev/null 2>&1 || uscita=$?
verifica "crash dopo le evidenze: restano confermate e il lease non è restituito" \
  "$uscita $(sql "select count(*) from brain.task_evidence where task_id = '$t6'") $(stato_task "$t6")" "137 $evidenze_normali assegnato 1 false"
sql "update brain.tasks set lease_expires_at = clock_timestamp() - interval '1 second' where id = '$t6'" >/dev/null
r="$(worker 1)"
ripresentabile "$t6"
if [ "$(campo "$r" giri.length)" = "0" ]; then r="$(worker 1)"; fi
verifica "la ripresa dopo evidenze confermate consegna una volta senza duplicarle" \
  "$(sql "select status from brain.tasks where id = '$t6'") $(sql "select count(*) from brain.task_evidence where task_id = '$t6'")" \
  "in_approvazione $evidenze_normali"

# ------------------------------------------------------------------------------------------ SIGTERM
if [ "$segnali" = 1 ]; then
  t3="$(nuovo_task sigterm)"
  blocca
  VINEA_WORKER_ENABLED=true VINEA_AGENT_DATABASE_URL="$URL_AGENTE" VINEA_WORKER_INTERVAL_MINUTES=5 VINEA_WORKER_GRACE_SECONDS=1 \
    bun tools/company-brain/esecutore.mjs >"$OUT/sigterm.log" 2>&1 &
  pid=$!
  aspetta "select count(*) from pg_stat_activity where usename = '$RUOLO' and state = 'active' and wait_event_type = 'Lock'" 1 \
    || die "l'esecutore non ha raggiunto l'I/O bloccato"
  inizio=$(date +%s%N)
  kill -TERM "$pid"
  uscita=0
  wait "$pid" || uscita=$?
  ms=$(( ($(date +%s%N) - inizio) / 1000000 ))
  # sotto il lock_timeout del ruolo (5 s): a fermare la query è stato l'annullamento, non la scadenza del database
  verifica "SIGTERM durante l'I/O: uscita pulita entro grazia e annullamento" "$uscita $([ "$ms" -lt 4000 ] && echo rapido || echo "lento_${ms}ms")" "0 rapido"
  verifica "SIGTERM durante l'I/O: nessuna query residua e task restituito" "$(attive) $(stato_task "$t3")" "0 in_attesa 1 true"
  sblocca

  ripresentabile "$t3"
  blocca
  VINEA_WORKER_ENABLED=true VINEA_AGENT_DATABASE_URL="$URL_AGENTE" VINEA_WORKER_INTERVAL_MINUTES=5 VINEA_WORKER_GRACE_SECONDS=4 \
    bun tools/company-brain/esecutore.mjs >"$OUT/grazia.log" 2>&1 &
  pid=$!
  aspetta "select count(*) from pg_stat_activity where usename = '$RUOLO' and state = 'active' and wait_event_type = 'Lock'" 1 \
    || die "l'esecutore non ha raggiunto l'I/O bloccato"
  kill -TERM "$pid"
  sleep 0.5
  sblocca
  uscita=0
  wait "$pid" || uscita=$?
  verifica "SIGTERM con I/O che si sblocca nella grazia: il task finisce e l'esecutore si ferma" \
    "$uscita $(sql "select status from brain.tasks where id = '$t3'")" "0 in_approvazione"

  if command -v docker >/dev/null; then
    docker build -q -f tools/company-brain/Dockerfile -t "$IMMAGINE" . >/dev/null
    LIMITI=(--read-only --memory 256m --cpus 0.5 --pids-limit 128 --cap-drop ALL --security-opt no-new-privileges)
    r="$(docker run --rm "${LIMITI[@]}" "$IMMAGINE" 2>/dev/null | tail -n 1 || true)"
    verifica "immagine del worker: spenta per difetto anche con i limiti di risorse" "$(campo "$r" esito)" "disattivato"
    t4="$(nuovo_task contenitore)"
    blocca
    VINEA_AGENT_DATABASE_URL="$URL_AGENTE" docker run -d --name "$CONTENITORE" --network host --stop-timeout 15 "${LIMITI[@]}" \
      -e VINEA_WORKER_ENABLED=true -e VINEA_AGENT_DATABASE_URL -e VINEA_WORKER_INTERVAL_MINUTES=5 -e VINEA_WORKER_GRACE_SECONDS=1 \
      --entrypoint bun "$IMMAGINE" tools/company-brain/esecutore.mjs >/dev/null
    aspetta "select count(*) from pg_stat_activity where usename = '$RUOLO' and state = 'active' and wait_event_type = 'Lock'" 1 150 \
      || die "il contenitore non ha raggiunto l'I/O bloccato"
    docker stop "$CONTENITORE" >/dev/null
    verifica "docker stop durante l'I/O: uscita 0, nessuna query residua, task restituito" \
      "$(docker inspect -f '{{.State.ExitCode}} {{.State.OOMKilled}}' "$CONTENITORE") $(attive) $(stato_task "$t4")" \
      "0 false 0 in_attesa 1 true"
    verifica "il contenitore ha girato con i limiti dichiarati" \
      "$(docker inspect -f '{{.HostConfig.Memory}} {{.HostConfig.NanoCpus}} {{.HostConfig.PidsLimit}} {{.HostConfig.ReadonlyRootfs}} {{.Config.User}}' "$CONTENITORE")" \
      "268435456 500000000 128 true bun"
    sblocca
    docker rm -f "$CONTENITORE" >/dev/null
    docker rmi -f "$IMMAGINE" >/dev/null 2>&1 || true
  else
    [ "${CI:-}" != true ] || die "in CI serve Docker per la prova del contenitore." 2
    echo "SALTATO contenitore: Docker non disponibile"
  fi
else
  echo "SALTATO SIGTERM e contenitore: i segnali si provano su Linux (CI)"
fi

# ------------------------------------------------------------------------------------------ revoca
t5="$(nuovo_task revoca)"
sql "select brain.disable_agent('catalog_manager', 'prova WI-019', 'e2e')" >/dev/null
r="$(worker 1)"
verifica "agente revocato: nessuna presa, il task resta in coda" "$(campo "$r" codice) $(sql "select status from brain.tasks where id = '$t5'")" "42501 in_attesa"

echo "wi019 runtime del worker: $passati/$totale"
[ "$passati" = "$totale" ]
