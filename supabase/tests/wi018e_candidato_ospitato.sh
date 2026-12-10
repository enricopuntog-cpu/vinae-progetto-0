#!/usr/bin/env bash
# WI-EXECUTION-18 [E] — il candidato del primo worker ospitato (Data Quality, piano Railway di docs/COMPANY_BRAIN.md §3.2) provato come
# lo avvierebbe un ospite: immagine costruita da zero su Linux, avviata con SOLE variabili d'ambiente e senza flag di sicurezza
# (Railway non li offre), contro un PostgreSQL di prova. Niente Railway, niente credenziali reali, niente cron, nessuna rete esterna.
# La prova di SIGTERM e di `docker stop` è già in `wi019_runtime.sh`: qui non si riscrive. SOLO loopback; fixture rimosse nel trap.
#
# Per ospiti Docker non Linux (prova locale): E2E_DOCKER_NET=container:<db> e E2E_DOCKER_HOSTPART=127.0.0.1:5432 (il contenitore
# condivide la rete del database di prova). In CI (Linux) valgono --network host e la porta di E2E_DB_URL.
set -euo pipefail

die() { echo "ERRORE: $*" >&2; exit "${2:-1}"; }
[ -n "${E2E_DB_URL:-}" ] || die "E2E_DB_URL mancante." 2
case "$E2E_DB_URL" in
  *@127.0.0.1:*|*@localhost:*) ;;
  *) die "solo destinazioni loopback." 2 ;;
esac
if ! command -v docker >/dev/null; then
  [ "${CI:-}" != true ] || die "in CI serve Docker." 2
  echo "SALTATO candidato ospitato: Docker non disponibile"
  exit 0
fi
command -v node >/dev/null || die "node non disponibile." 2
cd "$(dirname "$0")/../.."
export PGOPTIONS="-c statement_timeout=30000 -c lock_timeout=10000"
PSQL=(psql "$E2E_DB_URL" -X -q -v ON_ERROR_STOP=1 -v VERBOSITY=verbose --no-psqlrc)
sql() { "${PSQL[@]}" -At -c "$1"; }

[ "$(sql "select count(*) from auth.users where email is null or email not like '%.test'")" = "0" ] \
  || die "il database contiene utenti reali." 2
[ "$(sql "select (select count(*) from catalog.wines) + (select count(*) from catalog.contributions) + (select count(*) from brain.agents) + (select count(*) from brain.tasks) + (select count(*) from brain.anomalies)")" = "0" ] \
  || die "catalogo, proposte, agenti, task o anomalie non vuoti: prova rifiutata." 2

HOSTPART="${E2E_DOCKER_HOSTPART:-${E2E_DB_URL#*@}}"
RETE="${E2E_DOCKER_NET:-host}"
RUOLO=vinea_e2e_e_dq
IMMAGINE=vinea-brain-worker-candidato
PASSWORD="$(sql "select replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')")"
URL_AGENTE="postgresql://$RUOLO:$PASSWORD@$HOSTPART"
eventi_brain="$(sql 'select coalesce(max(id), 0) from brain.events')"
eventi_cat="$(sql 'select coalesce(max(id), 0) from catalog.canonical_events')"
OUT="$(mktemp -d)"

pulizia() {
  local stato=$?
  for c in $(docker ps -aq --filter "name=wi018e-" 2>/dev/null); do docker rm -f "$c" >/dev/null 2>&1 || true; done
  docker rmi -f "$IMMAGINE" >/dev/null 2>&1 || true
  sql "select count(pg_terminate_backend(pid)) from pg_stat_activity where usename = '$RUOLO'" >/dev/null 2>&1 || true
  "${PSQL[@]}" >/dev/null <<SQL || stato=1
begin;
set local session_replication_role = replica;
delete from brain.task_evidence;
delete from brain.task_dependencies;
delete from brain.tasks;
delete from brain.anomalies;
delete from brain.suspensions where target_key = 'data_quality';
delete from brain.events where id > ${eventi_brain};
delete from brain.agents;
delete from catalog.canonical_events where id > ${eventi_cat};
delete from catalog.contribution_submissions;
delete from catalog.contributions;
commit;
drop role if exists $RUOLO;
SQL
  local residui
  residui="$(sql "select (select count(*) from brain.agents) + (select count(*) from brain.tasks) + (select count(*) from brain.anomalies) + (select count(*) from catalog.contributions) + (select count(*) from brain.suspensions where target_key = 'data_quality') + (select count(*) from pg_roles where rolname = '$RUOLO')")"
  [ "$residui" = "0" ] || { echo "ERRORE: residui wi018e candidato = $residui" >&2; stato=1; }
  rm -rf "$OUT"
  exit "$stato"
}
trap pulizia EXIT

passati=0
totale=0
verifica() {
  totale=$((totale + 1))
  if [ "$2" = "$3" ]; then passati=$((passati + 1)); echo "PASS $1"; else echo "FAIL $1 :: atteso '$3', ottenuto '$2'"; fi
}
campo() { node -e 'const v=JSON.parse(process.argv[1]);const x=process.argv[2].split(".").reduce((o,k)=>o?.[k],v);console.log(Array.isArray(x)?x.join(","):String(x))' "$1" "$2"; }
# come un ospite: SOLE variabili d'ambiente e comando di default dell'immagine (o quello indicato); stampa «codice|ultima riga»
contenitore() { # nome, url (o vuoto), [argomenti dell'immagine…]
  local nome="wi018e-$1" url="$2"; shift 2
  local rc=0
  if [ -n "$url" ]; then
    VINEA_AGENT_DATABASE_URL="$url" docker run --name "$nome" --network "$RETE" -e VINEA_WORKER_ENABLED=true -e VINEA_AGENT_DATABASE_URL "$IMMAGINE" "$@" >"$OUT/$nome.log" 2>&1 || rc=$?
  else
    docker run --name "$nome" --network "$RETE" "$IMMAGINE" "$@" >"$OUT/$nome.log" 2>&1 || rc=$?
  fi
  echo "$rc|$(tail -n 1 "$OUT/$nome.log")"
}
rc_di() { echo "${1%%|*}"; }
json_di() { echo "${1#*|}"; }
# la verifica dell'ambiente nel contenitore (senza interruttore): ultima riga
ambiente() { # nome, url
  VINEA_AGENT_DATABASE_URL="$2" docker run --name "wi018e-$1" --network "$RETE" -e VINEA_AGENT_DATABASE_URL --entrypoint bun "$IMMAGINE" tools/company-brain/verifica-ambiente.mjs 2>&1 | tail -n 1 || true
}
# una proposta incoerente (nessun invio registrato): il ciclo di qualità la vede e accoda il lavoro del Data Quality
incoerente() { # etichetta
  "${PSQL[@]}" >/dev/null <<SQL
select count(*) from catalog.contribution_register('annuncio', jsonb_build_object('produttore','Cantina $1','nome','Vino $1','annata',2020), null, null, 'annuncio:wi018e-$1');
begin;
set local session_replication_role = replica;
delete from catalog.contribution_submissions;
commit;
SQL
  sql "select brain.enqueue_quality_scan('e2e')" >/dev/null
}

# ------------------------------------------------------------------------------------------ immagine: Linux, non root, contenuto chiuso
docker build -q -f tools/company-brain/Dockerfile -t "$IMMAGINE" . >/dev/null
verifica "l'immagine è Linux, gira come utente non root e con Bun 1.3.14" \
  "$(docker run --rm --entrypoint sh "$IMMAGINE" -c 'echo "$(uname -s) $(id -un) $(id -u | grep -vc "^0$") $(bun --version)"')" "Linux bun 1 1.3.14"
verifica "contenuto chiuso: solo i moduli del worker, nessun .env, certificato, chiave, SQL, log o JSON" \
  "$(docker run --rm --entrypoint sh "$IMMAGINE" -c 'find /app -type f | grep -Ec "(^|/)\.env|\.(pem|key|sql|log|json)$|secret|password|credential" || true')" "0"
verifica "le variabili d'ambiente dell'immagine non portano alcun valore dell'applicazione" \
  "$(docker image inspect "$IMMAGINE" --format '{{range .Config.Env}}{{println .}}{{end}}' | grep -Ec '^(VINEA_|SUPABASE_|DATABASE_)|(KEY|SECRET|TOKEN|PASSWORD)=' || true)" "0"
verifica "il comando di default è un solo lotto limitato, compatibile con un cron" \
  "$(docker image inspect "$IMMAGINE" --format '{{join .Config.Entrypoint " "}} {{join .Config.Cmd " "}}')" "bun tools/company-brain/worker.mjs --max 5"

# ------------------------------------------------------------------------------------------ spento di default, rifiuti prima di connettersi
r="$(contenitore spento "")"
verifica "senza l'interruttore il contenitore esce con 2 «disattivato» (nessuna connessione)" "$(rc_di "$r") $(campo "$(json_di "$r")" esito)" "2 disattivato"
r="$(contenitore senzaca 'postgresql://vinea_agent:x@db.example.invalid:5432/postgres?sslmode=verify-full')"
verifica "fuori da loopback senza la CA del progetto il worker rifiuta (2), senza provare a connettersi" "$(rc_di "$r") $(campo "$(json_di "$r")" esito) $(echo "$r" | grep -c 'CA del progetto')" "2 rifiutato 1"
r="$(contenitore pooler 'postgresql://vinea_agent:x@db.example.invalid:6543/postgres?sslmode=verify-full')"
verifica "il pooler a transazione (6543) è rifiutato: serve la modalità sessione" "$(rc_di "$r") $(echo "$r" | grep -c 'modalità sessione')" "2 1"
r="$(contenitore tlsdebole 'postgresql://vinea_agent:x@db.example.invalid:5432/postgres?sslmode=require')"
verifica "fuori da loopback sslmode diverso da verify-full è rifiutato" "$(rc_di "$r") $(echo "$r" | grep -c 'verify-full')" "2 1"

# ------------------------------------------------------------------------------------------ login e verifica dell'ambiente (senza prendere lavoro)
"${PSQL[@]}" -v agente=data_quality -v ruolo="$RUOLO" -v tipi=qualita.scansione <tools/company-brain/agente/registra.sql >/dev/null
sql "alter role $RUOLO password '$PASSWORD'" >/dev/null
r="$(ambiente verifica "$URL_AGENTE")"
verifica "verifica dell'ambiente nel contenitore (interruttore non acceso, agente ancora spento): pronto" "$(campo "$r" esito)" "pronto"
verifica "…login ristretto, due connessioni, timeout di ruolo, nessun accesso alle tabelle, annullamento da una seconda sessione" \
  "$(campo "$r" controlli.login_ristretto) $(campo "$r" controlli.limite_due_connessioni) $(campo "$r" controlli.timeout_di_ruolo) $(campo "$r" controlli.nessun_accesso_al_catalogo) $(campo "$r" controlli.nessun_accesso_ai_task) $(campo "$r" controlli.annullamento_da_seconda_sessione)" \
  "true true true true true true"
verifica "la verifica non stampa nomi, host o valori (solo vero/falso)" \
  "$(echo "$r" | grep -Ec "$RUOLO|$PASSWORD|127\.0\.0\.1|localhost" || true)" "0"
verifica "la verifica non ha preso lavoro né toccato il battito: nessun task, nessuna richiesta registrata" \
  "$(sql "select (select count(*) from brain.tasks) || ' ' || (select count(*) from brain.agents where last_poll_at is not null)")" "0 0"
r="$(ambiente owner "postgresql://postgres:postgres@$HOSTPART")"
verifica "la verifica rifiuta il proprietario del database come credenziale di worker" "$(campo "$r" esito)" "rifiutato"
sql "alter role $RUOLO createrole" >/dev/null
r="$(ambiente createrole "$URL_AGENTE")"
verifica "un login con un attributo elevato (CREATEROLE) non è pronto" "$(campo "$r" esito) $(campo "$r" controlli.login_ristretto)" "non_pronto false"
sql "alter role $RUOLO nocreaterole" >/dev/null
sql "alter role $RUOLO connection limit 5" >/dev/null
r="$(ambiente limite "$URL_AGENTE")"
verifica "un limite di connessioni diverso da due non è pronto" "$(campo "$r" esito) $(campo "$r" controlli.limite_due_connessioni)" "non_pronto false"
sql "alter role $RUOLO connection limit 2" >/dev/null

# ------------------------------------------------------------------------------------------ l'agente è spento nel database: nulla parte
incoerente uno
t="$(sql "select id from brain.tasks where task_type = 'qualita.scansione'")"
r="$(contenitore agente-spento "$URL_AGENTE")"
verifica "agente SPENTO nel database anche con l'interruttore del contenitore acceso: rifiutato (42501), il task resta in coda" \
  "$(rc_di "$r") $(campo "$(json_di "$r")" codice) $(sql "select status from brain.tasks where id = '$t'")" "1 42501 in_attesa"

# ------------------------------------------------------------------------------------------ un lotto come lo lancerebbe un cron
sql "update brain.agents set enabled = true" >/dev/null
inizio=$(date +%s)
r="$(contenitore lotto "$URL_AGENTE")"
durata=$(( $(date +%s) - inizio ))
verifica "un giro come da cron (sole variabili, comando di default): esce da solo con 0 e consegna il Data Quality in approvazione" \
  "$(rc_di "$r") $(campo "$(json_di "$r")" esito) $(campo "$(json_di "$r")" giri.0.esito) $(sql "select status from brain.tasks where id = '$t'")" \
  "0 completato in_approvazione in_approvazione"
verifica "il giro dura pochi secondi (molto sotto i 15 minuti dell'intervallo e le soglie del battito)" "$([ "$durata" -lt 60 ] && echo breve || echo "lungo_${durata}s")" "breve"
verifica "evidenze e battito registrati; nessuna scrittura sul catalogo (la credenziale non lo vede)" \
  "$(sql "select (select count(*) > 0 from brain.task_evidence where task_id = '$t') || ' ' || (select (last_poll_at is not null and last_claim_at is not null) from brain.agents) || ' ' || (select count(*) from catalog.wines)")" "true true 0"
verifica "il contenitore non resta in esecuzione e il database non ha sessioni residue del login" \
  "$(docker inspect -f '{{.State.Running}}' wi018e-lotto) $(sql "select count(*) from pg_stat_activity where usename = '$RUOLO'")" "false 0"
r="$(contenitore lotto-vuoto "$URL_AGENTE")"
verifica "con la coda vuota il giro successivo esce con 0 senza fare nulla (un cron ogni 15 minuti è sicuro)" \
  "$(rc_di "$r") $(campo "$(json_di "$r")" esito) $(campo "$(json_di "$r")" giri)" "0 completato "

# ------------------------------------------------------------------------------------------ sovrapposizione: due giri insieme non prendono lo stesso task
incoerente due
incoerente tre
n_attesa="$(sql "select count(*) from brain.tasks where task_type = 'qualita.scansione' and status = 'in_attesa'")"
( contenitore sovr-a "$URL_AGENTE" >"$OUT/sa" ) &
( contenitore sovr-b "$URL_AGENTE" >"$OUT/sb" ) &
wait
verifica "due giri sovrapposti (cron in ritardo) con un solo task in attesa: entrambi escono con 0 e il task è preso una volta sola" \
  "$n_attesa $(cat "$OUT/sa" "$OUT/sb" | grep -c '^0|') $(cat "$OUT/sa" "$OUT/sb" | grep -c '"esito":"in_approvazione"') $(sql "select count(*) from brain.tasks where task_type = 'qualita.scansione' and status = 'in_attesa'")" "1 2 1 0"

# ------------------------------------------------------------------------------------------ limiti dichiarati, anche senza i flag di Railway
incoerente quattro
docker run -d --name wi018e-limiti --network "$RETE" --read-only --memory 256m --cpus 0.5 --pids-limit 128 --cap-drop ALL --security-opt no-new-privileges \
  -e VINEA_WORKER_ENABLED=true -e VINEA_AGENT_DATABASE_URL="$URL_AGENTE" "$IMMAGINE" >/dev/null
verifica "con limiti di risorse, file system in sola lettura e senza privilegi il giro riesce comunque (nessuna scrittura su disco, nessun OOM)" \
  "$(docker wait wi018e-limiti) $(docker inspect -f '{{.State.OOMKilled}} {{.HostConfig.ReadonlyRootfs}}' wi018e-limiti)" "0 false true"

# ------------------------------------------------------------------------------------------ scala dello spegnimento del solo Data Quality
incoerente cinque
t="$(sql "select id from brain.tasks where task_type = 'qualita.scansione' and status = 'in_attesa'")"
sql "select brain.suspend('agente', 'data_quality', 'prova dell''arresto dal Control Center', 'e2e')" >/dev/null
r="$(contenitore sospeso "$URL_AGENTE")"
verifica "1. sospensione dal Control Center: il contenitore del giro dopo è rifiutato (42501) e il task resta in coda" \
  "$(rc_di "$r") $(campo "$(json_di "$r")" codice) $(sql "select status from brain.tasks where id = '$t'")" "1 42501 in_attesa"
sql "select brain.lift_suspension('agente', 'data_quality', 'prova: ripristino', 'e2e')" >/dev/null
sql "select brain.disable_agent('data_quality', 'prova', 'e2e')" >/dev/null
r="$(contenitore disabilitato "$URL_AGENTE")"
verifica "2. agente disabilitato (brain.disable_agent): rifiutato (42501), il task resta in coda" \
  "$(rc_di "$r") $(campo "$(json_di "$r")" codice) $(sql "select status from brain.tasks where id = '$t'")" "1 42501 in_attesa"
sql "alter role $RUOLO nologin" >/dev/null
r="$(contenitore nologin "$URL_AGENTE")"
verifica "3. login revocato (nologin): il contenitore non si connette più e il task resta in coda" \
  "$(rc_di "$r") $(sql "select status from brain.tasks where id = '$t'")" "1 in_attesa"

verifica "nessun dato reale toccato: impronta LWIN invariata, promozione e proiezione spente" \
  "$(sql "select catalog.promotion_logic_fingerprint('lwin-conservative-v1') || ' ' || (select enabled from catalog.promotion_settings) || ' ' || (select enabled from catalog.public_projection_settings)")" \
  "64e038526a78f44070a54498fd0ff607 false false"

echo "wi018e candidato del worker ospitato: $passati/$totale"
[ "$passati" = "$totale" ]
