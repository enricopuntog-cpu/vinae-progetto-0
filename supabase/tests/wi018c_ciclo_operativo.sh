#!/usr/bin/env bash
# WI-EXECUTION-18 [C] — il ciclo operativo del Company Brain con processi e PostgreSQL veri, dall'evidenza alla chiusura:
# contesto → analisi reale (worker deterministico, nessuna AI) → proposta in approvazione → decisione di un admin di prova
# → applicazione con la porta del dominio da parte del curatore → riconciliazione → chiusura del task → Data Quality successivo
# → anomalie persistenti. In più, con la credenziale VERA dell'agente: nulla di non autorizzato passa.
# SOLO stack locale/effimero (loopback). Fixture rimosse nel trap. Password casuali, mai scritte né stampate.
set -euo pipefail

die() { echo "ERRORE: $*" >&2; exit "${2:-1}"; }
[ -n "${E2E_DB_URL:-}" ] || die "E2E_DB_URL mancante." 2
case "$E2E_DB_URL" in
  *@127.0.0.1:*|*@localhost:*) ;;
  *) die "solo destinazioni loopback." 2 ;;
esac
command -v bun >/dev/null || die "bun non disponibile." 2
command -v node >/dev/null || die "node non disponibile." 2
cd "$(dirname "$0")/../.."
export PGOPTIONS="-c statement_timeout=30000 -c lock_timeout=10000"
PSQL=(psql "$E2E_DB_URL" -X -q -v ON_ERROR_STOP=1 -v VERBOSITY=verbose --no-psqlrc)
sql() { "${PSQL[@]}" -At -c "$1"; }

[ "$(sql "select count(*) from auth.users where email is null or email not like '%.test'")" = "0" ] \
  || die "il database contiene utenti reali." 2
[ "$(sql "select (select count(*) from catalog.wines) + (select count(*) from catalog.producers) + (select count(*) from catalog.contributions) + (select count(*) from brain.agents) + (select count(*) from brain.tasks) + (select count(*) from brain.anomalies)")" = "0" ] \
  || die "catalogo, proposte, agenti, task o anomalie non vuoti: prova rifiutata." 2

HOSTPART="${E2E_DB_URL#*@}"
RUOLO_CAT=vinea_e2e_c_cat
RUOLO_DQ=vinea_e2e_c_dq
ADMIN=18c00000-0000-4000-8000-0000000000ad
PW_CAT="$(sql "select replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')")"
PW_DQ="$(sql "select replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')")"
URL_CAT="postgresql://$RUOLO_CAT:$PW_CAT@$HOSTPART"
URL_DQ="postgresql://$RUOLO_DQ:$PW_DQ@$HOSTPART"
eventi_brain="$(sql 'select coalesce(max(id), 0) from brain.events')"
eventi_cat="$(sql 'select coalesce(max(id), 0) from catalog.canonical_events')"

pulizia() {
  local stato=$?
  sql "select count(pg_terminate_backend(pid)) from pg_stat_activity where usename in ('$RUOLO_CAT', '$RUOLO_DQ')" >/dev/null 2>&1 || true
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
delete from catalog.wine_vintages;
delete from catalog.wines;
delete from catalog.producers;
delete from public.user_roles where user_id = '${ADMIN}';
delete from public.profiles where id = '${ADMIN}';
delete from auth.users where id = '${ADMIN}';
commit;
drop role if exists $RUOLO_CAT;
drop role if exists $RUOLO_DQ;
SQL
  local residui
  residui="$(sql "select (select count(*) from brain.agents) + (select count(*) from brain.tasks) + (select count(*) from brain.anomalies) + (select count(*) from catalog.contributions) + (select count(*) from catalog.wines) + (select count(*) from catalog.producers) + (select count(*) from auth.users where id = '${ADMIN}') + (select count(*) from pg_roles where rolname in ('$RUOLO_CAT', '$RUOLO_DQ'))")"
  [ "$residui" = "0" ] || { echo "ERRORE: residui wi018c ciclo = $residui" >&2; stato=1; }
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
lavora() { # url, tentativi massimi
  VINEA_WORKER_ENABLED=true VINEA_AGENT_DATABASE_URL="$1" bun tools/company-brain/worker.mjs --max "${2:-1}" | tail -n 1 || true
}
# l'admin di prova: il token è del database locale, la porta del dominio ne verifica il ruolo come in produzione
admin() { # risponde con l'ultima riga del risultato o, se la porta rifiuta, «SQLSTATE:messaggio»
  local out
  out="$("${PSQL[@]}" -At 2>&1 <<SQL || true
begin;
select set_config('request.jwt.claims', '{"sub":"$ADMIN","role":"authenticated"}', true) is not null and set_config('request.jwt.claim.sub', '$ADMIN', true) is not null;
set local role authenticated;
$1;
commit;
SQL
)"
  if printf '%s\n' "$out" | grep -q '^ERROR:'; then
    printf '%s\n' "$out" | sed -n 's/^ERROR:  \([0-9A-Z]\{5\}\): \(.*\)$/\1:\2/p' | head -n 1
  else
    printf '%s\n' "$out" | grep -v '^$' | tail -n 1
  fi
}
stato_task() { sql "select status from brain.tasks where id = '$1'"; }

# ------------------------------------------------------------------------------------------ fixture: agenti spenti, poi accesi
sql "insert into auth.users (id, instance_id, aud, role, email, created_at) values ('$ADMIN', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'admin@wi018c.test', now() - interval '60 days')" >/dev/null
sql "insert into public.user_roles (user_id, role) values ('$ADMIN', 'admin') on conflict do nothing" >/dev/null
"${PSQL[@]}" -v agente=catalog_manager -v ruolo="$RUOLO_CAT" -v tipi=catalogo.proposta <tools/company-brain/agente/registra.sql >/dev/null
"${PSQL[@]}" -v agente=data_quality -v ruolo="$RUOLO_DQ" -v tipi=qualita.scansione <tools/company-brain/agente/registra.sql >/dev/null
sql "alter role $RUOLO_CAT password '$PW_CAT'" >/dev/null
sql "alter role $RUOLO_DQ password '$PW_DQ'" >/dev/null
r="$(lavora "$URL_CAT" 1)"
verifica "agenti nati spenti: il worker non prende nulla finché non vengono accesi" "$(campo "$r" codice) $(sql "select count(*) from brain.tasks")" "42501 0"
sql "update brain.agents set enabled = true" >/dev/null

# ------------------------------------------------------------------------------------------ 1. contesto e analisi reale
sql "select * from catalog.contribution_register('annuncio', jsonb_build_object('produttore','Cantina Ciclo','nome','Vino Ciclo','annata',2020), null, null, 'annuncio:wi018c-ciclo')" >/dev/null
verifica "il Catalog Manager non è ancora intervenuto: nessun task, nessuna evidenza" "$(sql "select count(*) from brain.tasks")" "0"
sql "select brain.enqueue_catalog_work(100, 'e2e')" >/dev/null
contributo="$(sql "select id from catalog.contributions order by id desc limit 1")"
task="$(sql "select id from brain.tasks where task_type = 'catalogo.proposta'")"
verifica "il ciclo accoda il lavoro per la proposta (un task, in attesa, da approvare)" "$(sql "select status || ' ' || requires_approval from brain.tasks where id = '$task'")" "in_attesa true"
r="$(lavora "$URL_CAT" 1)"
verifica "il worker analizza e consegna in approvazione, senza eseguire nulla" "$(campo "$r" giri.0.esito) $(stato_task "$task")" "in_approvazione in_approvazione"
verifica "la consegna ha evidenze e una proposta strutturata dell'agente" \
  "$(sql "select (select count(*) > 0 from brain.task_evidence where task_id = '$task')::text || ' ' || (proposta ->> 'azione') from brain.tasks where id = '$task'")" "true crea"
verifica "nulla è cambiato nel catalogo: la proposta è ancora aperta, nessun vino, nessun produttore" \
  "$(sql "select (select status from catalog.contributions where id = $contributo) || ' ' || (select count(*) from catalog.wines) || ' ' || (select count(*) from catalog.producers)")" "aperta 0 0"

# ------------------------------------------------------------------------------------------ 2. l'agente non può fare altro
negati="$(VINEA_AGENT_DATABASE_URL="$URL_CAT" bun supabase/tests/wi018c_negativi.mjs "$task" "$contributo" | tail -n 1)"
verifica "con la credenziale vera dell'agente: approvare, confermare, scrivere su task e catalogo, disabilitare agenti è negato (42501) in ogni forma" \
  "$negati" "42501 42501 42501 42501 42501 42501 42501 42501 42501 42501"
verifica "dopo i tentativi nulla è cambiato: task ancora in approvazione, proposta aperta, nessun vino" \
  "$(stato_task "$task") $(sql "select (select status from catalog.contributions where id = $contributo) || ' ' || (select count(*) from catalog.wines)")" "in_approvazione aperta 0"

# ------------------------------------------------------------------------------------------ 3. decisione, applicazione, riconciliazione
r="$(admin "select public.azienda_admin_task_decidi('$task', 'conferma_eseguito', 'prima di approvare')")"
verifica "non si conferma un lavoro non ancora approvato" "${r%%:*}" "P0002"
r="$(admin "select public.azienda_admin_task_decidi('$task', 'approva', 'proposta ragionevole, da applicare con la porta del catalogo')")"
verifica "l'admin approva: il task passa ad «approvato»" "$r $(stato_task "$task")" "approvato approvato"
verifica "l'approvazione da sola non applica nulla al catalogo" \
  "$(sql "select (select status from catalog.contributions where id = $contributo) || ' ' || (select count(*) from catalog.wines)")" "aperta 0"
r="$(admin "select public.azienda_admin_task_decidi('$task', 'conferma_eseguito', 'confermo ma non ho ancora applicato')")"
verifica "conferma prematura rifiutata: la proposta non risulta ancora decisa nel catalogo (55000)" "${r%%:*} $(stato_task "$task")" "55000 approvato"
r="$(admin "select (public.catalogo_admin_proposta_decidi($contributo, 'crea', '{}'::jsonb, 'applicata dal curatore'))->>'stato';")"
verifica "il curatore applica con la porta del dominio: identità creata nel catalogo" "$r $(sql "select (select count(*) from catalog.wines) || ' ' || (select count(*) from catalog.producers)")" "creata 1 1"
r="$(admin "select public.azienda_admin_task_decidi('$task', 'conferma_eseguito', 'applicata e verificata nel catalogo')")"
verifica "conferma dopo l'applicazione: il task è «completato»" "$r $(stato_task "$task")" "completato completato"
verifica "la riconciliazione è registrata nel bus degli eventi come «conforme»" \
  "$(sql "select string_agg(payload ->> 'esito', ',') from brain.events where event_type = 'task.riconciliazione' and subject_ref = '$task'")" "conforme"
verifica "la catena è completa: eventi di decisione (approva e conferma) e di riconciliazione" \
  "$(sql "select count(*) from brain.events where subject_ref = '$task' and event_type in ('task.decisione', 'task.riconciliazione')")" "3"

# ------------------------------------------------------------------------------------------ 4. Data Quality successivo e anomalie persistenti
verifica "prima della scansione di qualità non ci sono anomalie" "$(sql "select count(*) from brain.anomalies")" "0"
sql "select brain.enqueue_quality_scan('e2e')" >/dev/null
verifica "la scansione vede il produttore appena creato senza paese: anomalia P3 aperta e task di qualità accodato" \
  "$(sql "select (select count(*) from brain.anomalies where fingerprint = 'qualita_produttori_senza_paese' and status = 'aperta' and severity = 'P3' and occurrences = 1) || ' ' || (select count(*) from brain.tasks where task_type = 'qualita.scansione' and status = 'in_attesa')")" "1 1"
r="$(lavora "$URL_DQ" 1)"
tq="$(sql "select id from brain.tasks where task_type = 'qualita.scansione'")"
verifica "il Data Quality analizza e consegna in approvazione (la sua credenziale non vede il catalogo)" "$(campo "$r" giri.0.esito) $(stato_task "$tq")" "in_approvazione in_approvazione"
sql "select brain.enqueue_quality_scan('e2e')" >/dev/null
verifica "una seconda scansione non duplica: l'anomalia persiste (occorrenze 2), un solo record, nessun task nuovo" \
  "$(sql "select (select occurrences from brain.anomalies where fingerprint = 'qualita_produttori_senza_paese') || ' ' || (select count(*) from brain.anomalies) || ' ' || (select count(*) from brain.tasks where task_type = 'qualita.scansione')")" "2 1 1"
aid="$(sql "select id from brain.anomalies where fingerprint = 'qualita_produttori_senza_paese'")"
r="$(admin "select public.azienda_admin_anomalia_aggiorna($aid, 'prendi_in_carico', 'la verifico io')")"
verifica "l'admin prende in carico l'anomalia persistente" "$r" "presa_in_carico"
sql "select brain.enqueue_quality_scan('e2e')" >/dev/null
verifica "con l'anomalia in carico il ciclo la conta come in revisione e non la riapre" \
  "$(sql "select status || ' ' || occurrences from brain.anomalies where id = $aid")" "presa_in_carico 3"
r="$(admin "select public.azienda_admin_anomalia_aggiorna($aid, 'ignora', 'accettato fino alla prossima rassegna', 24)")"
verifica "l'anomalia si ignora solo con un motivo e per un tempo limitato" "$r $(sql "select (ignored_until > now() and ignored_until <= now() + interval '25 hours')::text from brain.anomalies where id = $aid")" "ignorata true"

# ------------------------------------------------------------------------------------------ 5. nulla di reale e nulla acceso
verifica "nessun dato reale, nessuna proiezione pubblica accesa, impronta della promozione invariata" \
  "$(sql "select (select count(*) from auth.users where email not like '%.test') || ' ' || (select count(*) from catalog.public_projection_settings where enabled) || ' ' || (catalog.promotion_logic_fingerprint('lwin-conservative-v1') = '64e038526a78f44070a54498fd0ff607')")" "0 0 true"

echo "wi018c ciclo operativo del Company Brain: $passati/$totale"
[ "$passati" = "$totale" ]
