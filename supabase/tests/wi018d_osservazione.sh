#!/usr/bin/env bash
# WI-EXECUTION-18 [D] — osservazione coordinata del Company Brain con processi e PostgreSQL veri:
# scheduler, worker, Sentinel e osservatore indipendente, prima MAI PARTITI e poi FERMATI uno alla volta; il Founder
# Control Center (porte admin) come lo vedrebbe il founder; anomalie, escalation e notifiche SIMULATE (nessun canale).
# Domanda a cui risponde: chi si accorge di cosa, e che cosa NON si accorge di nulla.
# SOLO stack locale/effimero (loopback). Fixture rimosse nel trap (anche stato di scheduler, lavori e fonti ripristinati).
# Password casuali, mai scritte né stampate. Nessuna rete, nessun fornitore, nessun segreto.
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
[ "$(sql "select (select count(*) from brain.agents) + (select count(*) from brain.tasks) + (select count(*) from brain.anomalies) + (select count(*) from brain.notifiche_recapiti) + (select count(*) from brain.monitor_signals)")" = "0" ] \
  || die "agenti, task, anomalie, recapiti o segnali non vuoti: prova rifiutata." 2
[ "$(sql "select count(*) from brain.jobs where enabled")" = "0" ] || die "lavori già accesi: prova rifiutata." 2

HOSTPART="${E2E_DB_URL#*@}"
RUOLO_WK=vinea_e2e_d_wk
RUOLO_OSS=vinea_e2e_d_oss
RUOLO_ING=vinea_e2e_d_ing
RUOLO_NFY=vinea_e2e_d_nfy
ADMIN=18d00000-0000-4000-8000-0000000000ad
declare -A PW
for r in $RUOLO_WK $RUOLO_OSS $RUOLO_ING $RUOLO_NFY; do PW[$r]="$(sql "select replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')")"; done
url_di() { printf 'postgresql://%s:%s@%s' "$1" "${PW[$1]}" "$HOSTPART"; }
eventi_brain="$(sql 'select coalesce(max(id), 0) from brain.events')"
run_prima="$(sql 'select coalesce(max(id), 0) from brain.sentinel_runs')"
# stato da ripristinare: la prova lo piega (scheduler, fonte dell'osservatore) e lo lascia com'era
sched() { sql "select coalesce($1, '') from brain.scheduler_state"; }
lt="$(sched 'last_tick_at::text')"; lb="$(sched 'last_tick_by')"; tk="$(sched 'ticks::text')"; ls="$(sched 'last_scheduled_tick_at::text')"
fonte_oss_prima="$(sql "select enabled::text from brain.monitor_sources where source_key = 'osservatore_esterno'")"
OUT="$(mktemp -d)"

pulizia() {
  local stato=$?
  sql "select count(pg_terminate_backend(pid)) from pg_stat_activity where usename in ('$RUOLO_WK', '$RUOLO_OSS', '$RUOLO_ING', '$RUOLO_NFY')" >/dev/null 2>&1 || true
  "${PSQL[@]}" >/dev/null <<SQL || stato=1
begin;
set local session_replication_role = replica;
delete from brain.notifiche_recapiti;
delete from brain.task_evidence;
delete from brain.task_dependencies;
delete from brain.tasks;
delete from brain.anomalies;
delete from brain.monitor_signals;
delete from brain.monitor_sender_sources where db_role = '$RUOLO_ING';
delete from brain.sentinel_runs where id > ${run_prima};
delete from brain.events where id > ${eventi_brain};
delete from brain.agents;
update brain.jobs set enabled = false, next_due_at = null, consecutive_failures = 0;
update brain.monitor_sources set enabled = ${fonte_oss_prima} where source_key = 'osservatore_esterno';
update brain.scheduler_state set last_tick_at = nullif('$lt', '')::timestamptz, last_tick_by = nullif('$lb', ''),
  ticks = ${tk}, last_scheduled_tick_at = nullif('$ls', '')::timestamptz;
delete from public.user_roles where user_id = '${ADMIN}';
delete from public.profiles where id = '${ADMIN}';
delete from auth.users where id = '${ADMIN}';
commit;
drop role if exists $RUOLO_WK;
drop role if exists $RUOLO_OSS;
drop role if exists $RUOLO_ING;
drop role if exists $RUOLO_NFY;
SQL
  local residui
  residui="$(sql "select (select count(*) from brain.agents) + (select count(*) from brain.tasks) + (select count(*) from brain.anomalies) + (select count(*) from brain.notifiche_recapiti) + (select count(*) from brain.monitor_signals) + (select count(*) from brain.jobs where enabled) + (select count(*) from brain.sentinel_runs where id > ${run_prima}) + (select count(*) from auth.users where id = '${ADMIN}') + (select count(*) from pg_roles where rolname in ('$RUOLO_WK', '$RUOLO_OSS', '$RUOLO_ING', '$RUOLO_NFY'))")"
  [ "$residui" = "0" ] || { echo "ERRORE: residui wi018d osservazione = $residui" >&2; stato=1; }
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
# l'osservatore VERO: processo bun con il solo login `brain_monitor_read`; stampa «codice esito motivi»
osserva() {
  set +e
  VINEA_OBSERVER_DATABASE_URL="$(url_di $RUOLO_OSS)" "$@" bun tools/company-brain/osservatore.mjs >"$OUT/oss"
  local codice=$?
  set -e
  local riga
  riga="$(tail -n 1 "$OUT/oss")"
  echo "$codice $(campo "$riga" esito) $(campo "$riga" motivi)"
}
# SQLSTATE di un'istruzione con la credenziale VERA di un login (bun, non psql): «ok» se passa
sqlstate_di() { U_URL="$1" U_Q="$2" bun -e 'const s=new Bun.SQL({url:process.env.U_URL,max:1,connectionTimeout:15});try{await s.unsafe(process.env.U_Q);console.log("ok")}catch(e){console.log(String(e?.errno??e?.code))}finally{await s.end()}'; }
lavora() { # un solo giro del worker vero
  VINEA_WORKER_ENABLED=true VINEA_AGENT_DATABASE_URL="$(url_di $RUOLO_WK)" bun tools/company-brain/worker.mjs --max 1 | tail -n 1 || true
}
admin() { # come l'admin di prova dal Founder Control Center: «risultato» oppure «SQLSTATE:messaggio»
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
# lettura del cruscotto: un campo di `azienda_admin_riepilogo()`
cruscotto() { admin "select jsonb_path_query_first(public.azienda_admin_riepilogo(), '$1')#>>'{}'"; }
anomalia() { sql "select coalesce(string_agg(code || ':' || severity || ':' || status, ' ' order by code), '-') from brain.anomalies where code = '$1'"; }
invecchia_worker() { sql "update brain.agents set last_poll_at = now() - interval '$1'"; }

# ------------------------------------------------------------------------------------------ fixture
sql "insert into auth.users (id, instance_id, aud, role, email, created_at) values ('$ADMIN', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'admin@wi018d.test', now() - interval '60 days')" >/dev/null
sql "insert into public.user_roles (user_id, role) values ('$ADMIN', 'admin') on conflict do nothing" >/dev/null
"${PSQL[@]}" >/dev/null <<SQL
create role $RUOLO_OSS login inherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls connection limit 2 password '${PW[$RUOLO_OSS]}';
alter role $RUOLO_OSS set statement_timeout = '15s';
grant brain_monitor_read to $RUOLO_OSS;
create role $RUOLO_ING login inherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls connection limit 2 password '${PW[$RUOLO_ING]}';
alter role $RUOLO_ING set statement_timeout = '15s';
grant brain_ingest to $RUOLO_ING;
insert into brain.monitor_sender_sources (db_role, source_key) values ('$RUOLO_ING', 'osservatore_esterno');
create role $RUOLO_NFY login inherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls connection limit 2 password '${PW[$RUOLO_NFY]}';
alter role $RUOLO_NFY set statement_timeout = '15s';
grant brain_notify to $RUOLO_NFY;
update brain.scheduler_state set last_tick_at = null, last_tick_by = null, last_scheduled_tick_at = null;
SQL
"${PSQL[@]}" -v agente=data_quality -v ruolo="$RUOLO_WK" -v tipi=qualita.scansione <tools/company-brain/agente/registra.sql >/dev/null
sql "alter role $RUOLO_WK password '${PW[$RUOLO_WK]}'" >/dev/null

# ============================================================================================ A. TUTTO MAI PARTITO
verifica "osservatore non configurato: non è un verde (uscita 2, «non_configurato»)" \
  "$(set +e; r="$(bun tools/company-brain/osservatore.mjs)"; echo "$? $(campo "$r" esito)")" "2 non_configurato"
verifica "banco vergine: scheduler e Sentinel mai eseguiti, nessun agente: l'osservatore è rosso per entrambi" \
  "$(osserva)" "1 rosso scheduler_mai_eseguito,sentinel_mai_eseguita"

sql "update brain.agents set enabled = true" >/dev/null
verifica "agente ACCESO ma mai partito: l'osservatore aggiunge il worker muto, e dice quanti agenti sono accesi" \
  "$(osserva) $(campo "$(tail -n 1 "$OUT/oss")" agenti_accesi)" "1 rosso scheduler_mai_eseguito,sentinel_mai_eseguita,worker_senza_battito 1"
verifica "Control Center: scheduler «mai_eseguito», Sentinel «mai_eseguito» e non pianificata" \
  "$(cruscotto '$.scheduler.stato') $(cruscotto '$.sentinel.stato') $(cruscotto '$.sentinel.pianificato')" "mai_eseguito mai_eseguito false"
verifica "Control Center: l'agente configurato e acceso NON è dichiarato operativo (acceso_senza_attivita, 0 operativi)" \
  "$(cruscotto '$.agenti.elenco[0].stato') $(cruscotto '$.agenti.operativi')" "acceso_senza_attivita 0"
verifica "Control Center: l'agente non ha mai chiesto lavoro (nessuna richiesta, nessuna presa registrate)" \
  "$(admin "select (public.azienda_admin_controllo()->'esecutori'->0->>'ultima_richiesta') is null and (public.azienda_admin_controllo()->'esecutori'->0->>'ultima_presa') is null")" "t"

# Sentinel a mano: vede il worker mai partito, ma una prova a mano non è «pianificata» e non rende verde l'osservatore
sql "select brain.sentinel_run('e2e-manuale')" >/dev/null
verifica "Sentinel (a mano) vede il worker mai partito: anomalia P2 agente_senza_battito aperta" "$(anomalia agente_senza_battito)" "agente_senza_battito:P2:aperta"
verifica "una Sentinel a mano non è «pianificata» e l'osservatore resta rosso per lo scheduler" \
  "$(cruscotto '$.sentinel.pianificato') $(osserva)" "false 1 rosso scheduler_mai_eseguito,worker_senza_battito"

# ============================================================================================ B. IL WORKER PARTE
r="$(lavora)"
verifica "il worker (processo vero) parte, chiede lavoro, trova la coda vuota: battito registrato" \
  "$(campo "$r" codice) $(sql "select last_poll_at is not null from brain.agents")" "undefined t"
verifica "dopo il battito l'osservatore non vede più il worker muto, ma resta rosso per lo scheduler" \
  "$(osserva)" "1 rosso scheduler_mai_eseguito"
verifica "un battito non è lavoro: per il Control Center l'agente resta «acceso_senza_attivita», non operativo" \
  "$(cruscotto '$.agenti.elenco[0].stato') $(cruscotto '$.agenti.operativi')" "acceso_senza_attivita 0"
sql "select brain.sentinel_run('e2e-manuale')" >/dev/null
verifica "il problema sparito si chiude da solo alla Sentinel successiva (anomalia risolta)" "$(anomalia agente_senza_battito)" "agente_senza_battito:P2:risolta"

# ============================================================================================ C. LO SCHEDULER PARTE
sql "update brain.jobs set enabled = true, next_due_at = null where job_key = 'sentinel'" >/dev/null
verifica "giro MANUALE: nulla di pianificato, l'osservatore resta rosso (un tick a mano non conta come scheduler)" \
  "$(sql "select brain.scheduler_tick('e2e-manuale') ->> 'esito'") $(osserva)" "completato 1 rosso scheduler_mai_eseguito"
verifica "Control Center dopo il giro manuale: Sentinel eseguita ma NON pianificata" \
  "$(cruscotto '$.sentinel.stato') $(cruscotto '$.sentinel.pianificato')" "recente false"
sql "update brain.jobs set next_due_at = null where job_key = 'sentinel'" >/dev/null
verifica "giro da pg_cron (attore pianificato) con Sentinel accesa: la Sentinel completa gira e l'osservatore è verde" \
  "$(sql "select brain.scheduler_tick('pg_cron:e2e') ->> 'esito'") $(osserva)" "completato 0 verde "
verifica "Control Center: ora Sentinel «pianificata» perché un giro è arrivato davvero da pg_cron" \
  "$(cruscotto '$.sentinel.pianificato') $(cruscotto '$.scheduler.stato')" "true recente"
verifica "il verde dell'osservatore non dichiara operativo nessun agente (1 acceso, 0 operativi)" \
  "$(campo "$(tail -n 1 "$OUT/oss")" agenti_accesi) $(cruscotto '$.agenti.operativi')" "1 0"

# ============================================================================================ D. UN COMPONENTE SI FERMA ALLA VOLTA
# D1 — il worker si ferma: lo vedono due controlli indipendenti (osservatore e Sentinel), non uno solo
invecchia_worker "90 minutes"
verifica "D1 worker fermo da 90 minuti: l'osservatore lo vede (solo lui, il resto è vivo)" "$(osserva)" "1 rosso worker_senza_battito"
sql "select brain.sentinel_run('e2e-manuale')" >/dev/null
verifica "D1 …e lo vede anche Sentinel, per una strada diversa (anomalia P2 riaperta)" "$(anomalia agente_senza_battito)" "agente_senza_battito:P2:aperta"
lavora >/dev/null
verifica "D1 il worker riparte: l'osservatore torna verde" "$(osserva)" "0 verde "

# D2 — lo scheduler si ferma: lo vede l'osservatore; Sentinel, che dipende dallo scheduler, non può vederlo
sql "update brain.scheduler_state set last_tick_at = now() - interval '2 hours', last_scheduled_tick_at = now() - interval '2 hours'" >/dev/null
anomalie_prima="$(sql 'select count(*) from brain.anomalies')"
verifica "D2 scheduler fermo da 2 ore: l'osservatore indipendente lo vede" "$(osserva)" "1 rosso scheduler_in_ritardo"
verifica "D2 il Control Center lo mostra «in_ritardo» e Sentinel non più pianificata" \
  "$(cruscotto '$.scheduler.stato') $(cruscotto '$.sentinel.pianificato')" "in_ritardo false"
verifica "D2 lo scheduler fermo non produce NESSUNA anomalia da sé: non può segnalare il proprio arresto" \
  "$(sql 'select count(*) from brain.anomalies') $anomalie_prima" "$anomalie_prima $anomalie_prima"
verifica "D2 un tick a mano non ripara la sorveglianza: il giudizio resta rosso" \
  "$(sql "select brain.scheduler_tick('e2e-manuale') ->> 'esito'") $(osserva)" "completato 1 rosso scheduler_in_ritardo"
sql "select brain.scheduler_tick('pg_cron:e2e')" >/dev/null

# D3 — Sentinel si ferma mentre lo scheduler vive: lo vede l'osservatore
"${PSQL[@]}" >/dev/null <<SQL
begin;
set local session_replication_role = replica;
update brain.sentinel_runs set finished_at = now() - interval '3 hours' where id > ${run_prima};
commit;
SQL
verifica "D3 Sentinel ferma da 3 ore (scheduler vivo): l'osservatore indipendente se ne accorge" "$(osserva)" "1 rosso sentinel_in_ritardo"
verifica "D3 il Control Center la mostra «in_ritardo»" "$(cruscotto '$.sentinel.stato')" "in_ritardo"
sql "update brain.jobs set next_due_at = null where job_key = 'sentinel'; select brain.scheduler_tick('pg_cron:e2e')" >/dev/null
verifica "D3 il giro successivo da pg_cron esegue Sentinel: verde" "$(osserva)" "0 verde "

# D4 — l'osservatore si ferma: lo vede Sentinel (a fonte accesa), anche se non ha mai mandato un solo battito
sql "update brain.monitor_sources set enabled = true where source_key = 'osservatore_esterno'" >/dev/null
sql "select brain.sentinel_run('e2e-manuale')" >/dev/null
verifica "D4 osservatore mai partito (fonte accesa, nessun battito): Sentinel lo segnala (P2 sorgente_monitor_ferma)" \
  "$(anomalia sorgente_monitor_ferma)" "sorgente_monitor_ferma:P2:aperta"
set +e
VINEA_OBSERVER_DATABASE_URL="$(url_di $RUOLO_OSS)" VINEA_INGEST_DATABASE_URL="$(url_di $RUOLO_ING)" bun tools/company-brain/osservatore.mjs >"$OUT/oss2"
codice_oss=$?
set -e
verifica "D4 l'osservatore parte e lascia il battito verde (consegnato)" \
  "$codice_oss $(campo "$(tail -n 1 "$OUT/oss2")" esito) $(campo "$(tail -n 1 "$OUT/oss2")" battito)" "0 verde consegnato"
sql "select brain.sentinel_run('e2e-manuale')" >/dev/null
verifica "D4 col battito arrivato la Sentinel successiva chiude l'anomalia" "$(anomalia sorgente_monitor_ferma)" "sorgente_monitor_ferma:P2:risolta"
"${PSQL[@]}" >/dev/null <<SQL
begin;
set local session_replication_role = replica;
update brain.monitor_signals set received_at = now() - interval '3 hours', observed_at = now() - interval '3 hours' where source_key = 'osservatore_esterno';
commit;
SQL
sql "select brain.sentinel_run('e2e-manuale')" >/dev/null
verifica "D4 l'osservatore smette di girare: dopo il doppio dell'intervallo Sentinel lo segnala di nuovo (riapre)" \
  "$(anomalia sorgente_monitor_ferma)" "sorgente_monitor_ferma:P2:aperta"

# D5 — il caso NON coperto, dichiarato: scheduler E osservatore fermi insieme. Nessuno dei due può dirlo.
sql "update brain.scheduler_state set last_tick_at = now() - interval '4 hours', last_scheduled_tick_at = now() - interval '4 hours'" >/dev/null
sql "select count(*) from brain.anomalies" >/dev/null
n_anom="$(sql "select count(*) from brain.anomalies")"
sleep 1
verifica "D5 scheduler e osservatore fermi insieme: nessuna nuova anomalia, nessun avviso (lacuna dichiarata: serve un controllo di assenza esterno)" \
  "$(sql 'select count(*) from brain.anomalies')" "$n_anom"
verifica "D5 solo chi apre il Control Center lo vede (passivo): scheduler «in_ritardo»" "$(cruscotto '$.scheduler.stato')" "in_ritardo"
sql "update brain.scheduler_state set last_tick_at = now(), last_scheduled_tick_at = now()" >/dev/null

# ============================================================================================ E. ANOMALIE, ESCALATION, NOTIFICHE SIMULATE
# P0 e P1 da fixture (nessun controllo di Sentinel nasce P0): sono segnalazioni vere dello stesso registro.
sql "select brain.report_anomaly('e2e_p0', null, 'e2e', 'sicurezza', 'P0', 'Prova P0', '{\"conteggio\":1}'::jsonb, 'Azione di prova')" >/dev/null
sql "select brain.report_anomaly('e2e_p1', null, 'e2e', 'operativo', 'P1', 'Prova P1', '{\"conteggio\":2}'::jsonb, 'Azione di prova')" >/dev/null
sql "select brain.report_anomaly('e2e_p3', null, 'e2e', 'operativo', 'P3', 'Prova P3', '{\"conteggio\":3}'::jsonb, 'Azione di prova')" >/dev/null
set +e
VINEA_NOTIFY_DATABASE_URL="$(url_di $RUOLO_NFY)" bun tools/company-brain/notifiche.mjs --prova >"$OUT/n1"
cn=$?
set -e
piano_tipi() { node -e 'const v=JSON.parse(process.argv[1]);console.log(v.piano.map(m=>m.tipo+":"+m.severita).join(" "))' "$1"; }
verifica "notifiche --prova (processo vero): P0 subito, P1 una notifica, P2 in riepilogo, P3 nessuna; nulla recapitato" \
  "$cn $(piano_tipi "$(tail -n 1 "$OUT/n1")") $(campo "$(tail -n 1 "$OUT/n1")" recapitate) $(sql 'select count(*) from brain.notifiche_recapiti')" \
  "0 immediata:P0 notifica:P1 riepilogo:P2 0 0"
verifica "senza canale scelto la prova non registra nulla e il canale non scelto non è un verde (uscita 2)" \
  "$(set +e; VINEA_NOTIFY_DATABASE_URL="$(url_di $RUOLO_NFY)" bun tools/company-brain/notifiche.mjs >/dev/null; echo $?)" "2"

set +e
VINEA_NOTIFY_DATABASE_URL="$(url_di $RUOLO_NFY)" bun supabase/tests/wi018d_canale_simulato.mjs fallisce >"$OUT/c1"
set -e
verifica "canale simulato che NON conferma: nessun recapito registrato (il giro successivo ritenta)" \
  "$(campo "$(tail -n 1 "$OUT/c1")" consegna.consegnate) $(campo "$(tail -n 1 "$OUT/c1")" consegna.non_consegnate) $(sql 'select count(*) from brain.notifiche_recapiti')" "0 3 0"
VINEA_NOTIFY_DATABASE_URL="$(url_di $RUOLO_NFY)" bun supabase/tests/wi018d_canale_simulato.mjs ok >"$OUT/c2"
verifica "canale simulato che conferma: tre messaggi consegnati e registrati, canale «simulato»" \
  "$(campo "$(tail -n 1 "$OUT/c2")" consegna.consegnate) $(sql "select count(*) from brain.notifiche_recapiti where canale = 'simulato'") $(sql "select count(distinct canale) from brain.notifiche_recapiti")" "3 3 1"
VINEA_NOTIFY_DATABASE_URL="$(url_di $RUOLO_NFY)" bun supabase/tests/wi018d_canale_simulato.mjs ok >"$OUT/c3"
verifica "subito dopo: niente di nuovo da dire (nessuna ripetizione, nessuna escalation prima di 30 minuti)" \
  "$(campo "$(tail -n 1 "$OUT/c3")" piano) $(sql 'select count(*) from brain.notifiche_recapiti')" " 3"

"${PSQL[@]}" >/dev/null <<SQL
begin;
set local session_replication_role = replica;
update brain.notifiche_recapiti set recapitata_il = recapitata_il - interval '31 minutes';
-- il tempo passa anche per le anomalie: i recapiti contano dall'inizio dell'episodio in corso
update brain.anomalies set aperta_dal = aperta_dal - interval '31 minutes', first_seen_at = first_seen_at - interval '31 minutes', last_seen_at = last_seen_at - interval '31 minutes';
commit;
SQL
VINEA_NOTIFY_DATABASE_URL="$(url_di $RUOLO_NFY)" bun supabase/tests/wi018d_canale_simulato.mjs fallisce >"$OUT/c4"
verifica "passati 30 minuti senza presa in carico: il P0 sale in escalation; P1 e P2 non si ripetono" \
  "$(campo "$(tail -n 1 "$OUT/c4")" piano)" "escalation:P0"
id_p0="$(sql "select id from brain.anomalies where code = 'e2e_p0'")"
verifica "il founder prende in carico il P0 dal Control Center (porta admin)" \
  "$(admin "select public.azienda_admin_anomalia_aggiorna($id_p0, 'prendi_in_carico', 'visto')")" "presa_in_carico"
VINEA_NOTIFY_DATABASE_URL="$(url_di $RUOLO_NFY)" bun supabase/tests/wi018d_canale_simulato.mjs fallisce >"$OUT/c5"
verifica "presa in carico: l'escalation si ferma" "$(campo "$(tail -n 1 "$OUT/c5")" piano)" ""
verifica "Control Center: anomalie aperte P0=1 P1=1 (P2/P3 secondo i controlli e i fixture)" \
  "$(cruscotto '$.anomalie.p0') $(cruscotto '$.anomalie.p1')" "1 1"
verifica "il login di notifica non legge le anomalie né i task: solo le due porte (42501)"   "$(sqlstate_di "$(url_di $RUOLO_NFY)" 'select count(*) from brain.anomalies') $(sqlstate_di "$(url_di $RUOLO_NFY)" 'select count(*) from brain.tasks')" "42501 42501"
verifica "il login dell'osservatore non legge le tabelle del brain e non può registrare recapiti (42501)"   "$(sqlstate_di "$(url_di $RUOLO_OSS)" 'select count(*) from brain.tasks') $(sqlstate_di "$(url_di $RUOLO_OSS)" "select brain.notifica_recapitata(gen_random_uuid(), 'P1', 'notifica', 'x', 'y')")" "42501 42501"

# ============================================================================================ F. NIENTE DI REALE
verifica "nessun dato reale toccato: catalogo vuoto, promozione e proiezione spente, impronta LWIN invariata" \
  "$(sql "select (select count(*) from catalog.wines) || ' ' || (select enabled from catalog.promotion_settings) || ' ' || (select enabled from catalog.public_projection_settings) || ' ' || catalog.promotion_logic_fingerprint('lwin-conservative-v1')")" \
  "0 false false 64e038526a78f44070a54498fd0ff607"

echo "wi018d osservazione coordinata: $passati/$totale"
[ "$passati" = "$totale" ] || exit 1
