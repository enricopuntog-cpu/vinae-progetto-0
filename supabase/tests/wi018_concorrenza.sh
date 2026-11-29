#!/usr/bin/env bash
# Due sessioni PostgreSQL, solo su uno stack di test con code vuote.
set -euo pipefail

case "${E2E_DB_URL:-}" in
  *@127.0.0.1:*|*@localhost:*) ;;
  *) echo "WI-018: serve un database locale isolato." >&2; exit 2 ;;
esac
export PGOPTIONS="-c statement_timeout=8000 -c lock_timeout=6000"
PSQL=(psql "$E2E_DB_URL" -X -qAt --no-psqlrc -v ON_ERROR_STOP=1)
sql() { "${PSQL[@]}" -c "$1"; }
[ "$(sql "select (select count(*) from brain.tasks) + (select count(*) from brain.agents)
    + (select count(*) from auth.users where email is null or email not like '%.test')")" = "0" ] ||
  { echo "WI-018: sono presenti utenti o task estranei al banco." >&2; exit 2; }

limite="$(sql 'select max_pending_per_type from brain.orchestration_settings')"
out="$(mktemp -d)"
root_a=18000000-0000-4000-8000-000000000001
root_b=18000000-0000-4000-8000-000000000002
root_c=18000000-0000-4000-8000-000000000003
root_d=18000000-0000-4000-8000-000000000004
lease=18000000-0000-4000-8000-000000000005
roots="'$root_a','$root_b','$root_c','$root_d'"
pass=0
fail=0
media_fixture=false
media_key=
media_scadenza=
media_attore=18000000-0000-4000-8000-000000000010
media_titolare=18000000-0000-4000-8000-000000000011

pulizia() {
  local status=$?
  wait || true
  "${PSQL[@]}" >/dev/null <<SQL || status=1
begin;
set local session_replication_role = replica;
delete from brain.task_dependencies where task_id in
  (select id from brain.tasks where id in ($roots) or root_task_id in ($roots));
delete from brain.tasks where id in ($roots) or root_task_id in ($roots);
delete from brain.events where correlation_id in ($roots);
delete from brain.agents where agent_key in ('wi018_a','wi018_b','wi018_c');
update brain.orchestration_settings set max_pending_per_type = $limite;
drop role if exists wi018_a, wi018_b, wi018_c;
commit;
SQL
  if [ "$media_fixture" = true ]; then
    for chiave in "$media_key" "$media_scadenza"; do
      [ -n "$chiave" ] || continue
      sql "select public.media_pubblici_esito('annunci', '$chiave');
        select private.media_pubblici_attesta_rimozione('annunci', '$chiave', false, 'fixture-solo-transazione');" \
        >/dev/null || status=1
    done
    sql "delete from auth.users where id in ('$media_attore', '$media_titolare')
      and email like 'wi018-lock-%@grid.test'" >/dev/null || status=1
  fi
  rm -f -- "$out"/prima "$out"/seconda "$out"/barriera
  rmdir -- "$out"
  exit "$status"
}
trap pulizia EXIT

verifica() {
  if [ "$2" = "$3" ]; then printf 'PASS %s\n' "$1"; pass=$((pass + 1))
  else printf 'FAIL %s (atteso %s, ottenuto %s)\n' "$1" "$3" "$2"; fail=$((fail + 1)); fi
}

attendi_sessione() {
  local nome=$1 evento=${2:-PgSleep}
  for _ in $(seq 1 40); do
    if [ "$(sql "select count(*) from pg_stat_activity where application_name='$nome' and wait_event='$evento'")" = "1" ]; then return; fi
    sleep 0.05
  done
  echo "WI-018: sincronizzazione della sessione $nome fallita." >&2
  exit 1
}

"${PSQL[@]}" >/dev/null <<SQL
update brain.orchestration_settings set max_pending_per_type = 1;
create role wi018_a login inherit;
create role wi018_b login inherit;
create role wi018_c login inherit;
grant brain_worker to wi018_a, wi018_b, wi018_c;
insert into brain.agents (agent_key, descrizione, db_role, enabled, task_types, spawn_types) values
  ('wi018_a', 'WI-018 A', 'wi018_a', true, array['fixture.radice'], array['fixture.figlio']),
  ('wi018_b', 'WI-018 B', 'wi018_b', true, array['fixture.radice'], array['fixture.figlio']),
  ('wi018_c', 'WI-018 C', 'wi018_c', true, array['fixture.presa'], array['fixture.figlio']);
insert into brain.tasks (id, correlation_id, task_type, titolo, status, lease_agent, lease_token, lease_started_at, lease_expires_at)
  select id, id, 'fixture.radice', 'Radice WI-018', 'assegnato', agente, '$lease', now(), now() + interval '5 minutes'
  from (values ('$root_a'::uuid, 'wi018_a'), ('$root_b'::uuid, 'wi018_b'), ('$root_c'::uuid, 'wi018_c')) f(id, agente);
insert into brain.tasks (id, correlation_id, task_type, titolo)
  values ('$root_d', '$root_d', 'fixture.presa', 'Presa WI-018');
SQL

spawn() {
  printf "select brain.spawn_task_core('%s','%s','%s','fixture.figlio','Figlio WI-018','{}','fixture-wi018',false)" "$1" "$2" "$lease"
}

PGAPPNAME=wi018_prima_coda sql "begin; $(spawn wi018_a "$root_a"); select pg_sleep(2); commit;" >"$out/prima" 2>&1 &
prima=$!
attendi_sessione wi018_prima_coda
esito_seconda=ok
sql "$(spawn wi018_b "$root_b")" >"$out/seconda" 2>&1 || esito_seconda=coda_piena
wait "$prima"
if [ "$esito_seconda" = coda_piena ] && ! grep -q 'coda satura per questo tipo' "$out/seconda"; then
  cat "$out/seconda" >&2; exit 1
fi
verifica "due radici condividono l'ultimo posto per tipo" \
  "$esito_seconda $(sql "select count(*) from brain.tasks where task_type='fixture.figlio' and status='in_attesa'")" "coda_piena 1"

sql "update brain.orchestration_settings set max_pending_per_type=3" >/dev/null
PGAPPNAME=wi018_prima_derivazione sql "begin; $(spawn wi018_c "$root_c"); select pg_sleep(2); commit;" >"$out/prima" 2>&1 &
prima=$!
attendi_sessione wi018_prima_derivazione
revocati="$(sql "select brain.cancel_operation('$root_c','Prova WI-018','fixture')")"
wait "$prima"
verifica "la revoca include il figlio derivato in una transazione concorrente" \
  "$revocati $(sql "select count(*) from brain.tasks where root_task_id='$root_c' and status in ('in_attesa','assegnato','in_approvazione','approvato')")" "2 0"

PGAPPNAME=wi018_prima_presa sql "begin; select task_id from brain.claim_task_core('wi018_c',300); select pg_sleep(2); commit;" >"$out/prima" 2>&1 &
prima=$!
attendi_sessione wi018_prima_presa
sql "select brain.cancel_operation('$root_d','Prova WI-018','fixture')" >"$out/seconda"
wait "$prima"
verifica "la revoca concorrente alla presa invalida il lease e impedisce una nuova presa" \
  "$(head -n 1 "$out/prima") $(sql "select status || ' ' || (lease_token is null) from brain.tasks where id='$root_d'") $(sql "select count(*) from brain.claim_task_core('wi018_c',300)")" \
  "$root_d annullato true 0"

# Entrambe le sessioni accodano più tipi. La prima tiene aperta la
# transazione dopo il primo accodamento, la seconda procede in ordine inverso.
PGAPPNAME=wi018_primo_tipo sql "begin;
  select brain.enqueue_task('fixture.primo','Primo');
  select pg_sleep(2);
  select brain.enqueue_task('fixture.secondo','Secondo');
  rollback;" >"$out/prima" 2>&1 &
prima=$!
attendi_sessione wi018_primo_tipo
esito_seconda=ok
sql "begin;
  select brain.enqueue_task('fixture.secondo','Secondo');
  select brain.enqueue_task('fixture.primo','Primo');
  rollback;" >"$out/seconda" 2>&1 || esito_seconda=bloccata
esito_prima=ok
wait "$prima" || esito_prima=bloccata
verifica "due transazioni multi-tipo in ordine opposto completano senza deadlock" "$esito_prima/$esito_seconda" "ok/ok"
if [ "$esito_prima/$esito_seconda" != "ok/ok" ]; then
  cat "$out/prima" "$out/seconda" >&2
fi

ricerca() {
  sql "begin;
    set local request.method='POST';
    set local request.jwt.claims='{\"role\":\"anon\"}';
    set local request.headers='{\"cf-connecting-ip\":\"$1\"}';
    select count(*) from public.vini_cerca('', 'Barolo');
    ${2:-select 1}; rollback;"
}
# La prima ricerca mantiene il posto fino a un segnale esplicito. Il proxy o
# il runner possono impiegare più tempo senza invalidare il confronto.
barriera="pg_advisory_xact_lock(hashtextextended('wi018:test:sincronizzazione', 0))"
PGAPPNAME=wi018_fermo_ricerca sql "begin; set local statement_timeout='30s';
  select $barriera; select pg_sleep(20); rollback;" >"$out/barriera" 2>&1 &
fermo=$!
attendi_sessione wi018_fermo_ricerca
PGAPPNAME=wi018_prima_ricerca ricerca 203.0.113.181   "set local lock_timeout='20s'; set local statement_timeout='25s'; select $barriera" >"$out/prima" 2>&1 &
prima=$!
attendi_sessione wi018_prima_ricerca advisory
esito_seconda=ok
ricerca 203.0.113.181 >"$out/seconda" 2>&1 || esito_seconda=rifiutata
if [ "$esito_seconda" = rifiutata ] && ! grep -q 'troppe_ricerche_in_corso' "$out/seconda"; then
  cat "$out/seconda" >&2; exit 1
fi
ricerca 203.0.113.182 >/dev/null
verifica "un'altra origine usa il pool mentre il posto della prima è ancora occupato" \
  "$(sql "select count(*) from pg_stat_activity where application_name='wi018_prima_ricerca' and wait_event='advisory'")" "1"
sql "select pg_cancel_backend(pid) from pg_stat_activity where application_name='wi018_fermo_ricerca'" >/dev/null
wait "$fermo" || grep -q 'canceling statement due to user request' "$out/barriera"
wait "$prima"
ricerca 203.0.113.181 >/dev/null
verifica "ai default la stessa origine viene rifiutata durante la contesa e riparte dopo il rilascio" \
  "$esito_seconda" "rifiutata"

sql "insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data)
  values ('$media_attore', 'wi018-lock-attore@grid.test', now(), '{\"username\":\"wi018-lock-attore\",\"dob\":\"1980-01-01\"}'),
         ('$media_titolare', 'wi018-lock-titolare@grid.test', now(), '{\"username\":\"wi018-lock-titolare\",\"dob\":\"1980-01-01\"}');" >/dev/null
media_fixture=true
sql "insert into public.profiles (id, username, dob)
  values ('$media_attore', 'wi018-lock-attore', '1980-01-01'),
         ('$media_titolare', 'wi018-lock-titolare', '1980-01-01')
  on conflict (id) do nothing;" >/dev/null

autorizza="select private.media_pubblici_autorizza_commit('$media_titolare', null)"
revoca="select private.moderazione_utente_provvedimento('$media_attore', '$media_titolare', 'fixture WI-018')"
ferma_media() {
  sql "select pg_cancel_backend(pid) from pg_stat_activity where application_name='$1'" >/dev/null
  wait "$2" || grep -q 'canceling statement due to user request' "$out/prima"
}

PGAPPNAME=wi018_revoca_prima sql "begin; set local statement_timeout='25s';
  $revoca; select pg_sleep(20); rollback;" >"$out/prima" 2>&1 &
prima=$!
attendi_sessione wi018_revoca_prima
esito_seconda=ammessa
"${PSQL[@]}" -v VERBOSITY=verbose -c "$autorizza" >"$out/seconda" 2>&1 || esito_seconda=rifiutata
verifica "una decisione di moderazione ancora aperta chiude il commit dopo un'attesa limitata" \
  "$esito_seconda/$(grep -c '55P03' "$out/seconda" || true)" "rifiutata/1"
ferma_media wi018_revoca_prima "$prima"

PGAPPNAME=wi018_pubblica_prima sql "begin; set local statement_timeout='25s';
  $autorizza; select pg_sleep(20); rollback;" >"$out/prima" 2>&1 &
prima=$!
attendi_sessione wi018_pubblica_prima
PGAPPNAME=wi018_revoca_dopo sql "begin; $revoca; rollback;" >"$out/seconda" 2>&1 &
seconda=$!
attendi_sessione wi018_revoca_dopo transactionid
ferma_media wi018_pubblica_prima "$prima"
wait "$seconda"
verifica "una pubblicazione autorizzata mantiene il lock fino alla fine della transazione" \
  "$(head -n 1 "$out/seconda")" "sospeso"

# Il titolare può salvare il profilo in qualsiasi momento. Un rifiuto qui
# lascerebbe un impegno Storage incerto che solo l'operatore può chiudere.
PGAPPNAME=wi018_profilo_proprio sql "begin; set local role authenticated;
  set local request.jwt.claims='{\"sub\":\"$media_titolare\",\"role\":\"authenticated\"}';
  update public.profiles set bio='fixture WI-018' where id='$media_titolare';
  select pg_sleep(1.5); commit;" >"$out/prima" 2>&1 &
prima=$!
attendi_sessione wi018_profilo_proprio
esito_seconda=ammessa
"${PSQL[@]}" -v VERBOSITY=verbose -c "$autorizza" >"$out/seconda" 2>&1 || esito_seconda=rifiutata
wait "$prima"
verifica "un salvataggio del proprio profilo in corso non perde la pubblicazione" \
  "$esito_seconda" "ammessa"

# L'attesa rilegge la riga confermata: una sospensione che si conclude nel
# frattempo vince sempre sulla pubblicazione.
PGAPPNAME=wi018_sospensione_in_corso sql "begin;
  update public.profiles set stato_utente='sospeso' where id='$media_titolare';
  select pg_sleep(1.5); commit;" >"$out/prima" 2>&1 &
prima=$!
attendi_sessione wi018_sospensione_in_corso
esito_seconda=ammessa
"${PSQL[@]}" -v VERBOSITY=verbose -c "$autorizza" >"$out/seconda" 2>&1 || esito_seconda=rifiutata
wait "$prima"
sql "update public.profiles set stato_utente='attivo' where id='$media_titolare'" >/dev/null
verifica "una sospensione confermata durante l'attesa respinge il commit" \
  "$esito_seconda/$(grep -c '42501.*Pubblicazione non autorizzata' "$out/seconda" || true)" "rifiutata/1"

media_key="$(sql "select public.media_pubblici_prenota('$media_titolare','annunci',null,gen_random_uuid(),'image/png')->>'percorso'")"
[ -n "$media_key" ]
sql "select public.media_pubblici_inizia('$media_titolare','annunci','$media_key',false);
     select public.media_pubblici_valida('annunci','$media_key',42);" >/dev/null
scrivi="insert into storage.objects (bucket_id, name, version, metadata)
  values ('annunci', '$media_key', gen_random_uuid()::text, '{\"mimetype\":\"image/png\",\"size\":42}')"
recupera="select public.media_pubblici_esito('annunci','$media_key')"

# Nessun byte è inviato a Storage. La scrittura di metadati è la stessa
# transazione della guardia, tenuta aperta e poi annullata nel banco.
PGAPPNAME=wi018_commit_conteso sql "begin; set local statement_timeout='25s';
  $scrivi; select pg_sleep(20); rollback;" >"$out/prima" 2>&1 &
prima=$!
attendi_sessione wi018_commit_conteso
PGAPPNAME=wi018_recupero_conteso sql "$recupera" >"$out/seconda" 2>&1 &
seconda=$!
attendi_sessione wi018_recupero_conteso transactionid
ferma_media wi018_commit_conteso "$prima"
wait "$seconda"
verifica "il recupero attende il commit concorrente e conserva l'impegno dopo rollback" \
  "$(head -n 1 "$out/seconda")/$(sql "select stato || '/' || uscita_incerta from private.media_pubblici_upload where percorso='$media_key'")" \
  "f/scaduto/true"

# L'esito chiuso non può essere riaperto da una scrittura ritardata.
esito_seconda=ammessa
"${PSQL[@]}" -v VERBOSITY=verbose -c "$scrivi" >"$out/seconda" 2>&1 || esito_seconda=rifiutata
verifica "il commit ritardato dopo il recovery è respinto dalla guardia Storage" \
  "$esito_seconda/$(grep -c '42501.*Pubblicazione senza validazione' "$out/seconda" || true)" "rifiutata/1"

# L'attesa sull'autorizzazione non prolunga il lease: se scade mentre il commit
# attende un salvataggio del profilo, la pubblicazione non si completa.
media_scadenza="$(sql "select public.media_pubblici_prenota('$media_titolare','annunci',null,gen_random_uuid(),'image/png')->>'percorso'")"
[ -n "$media_scadenza" ]
sql "select public.media_pubblici_inizia('$media_titolare','annunci','$media_scadenza',false);
     select public.media_pubblici_valida('annunci','$media_scadenza',42);" >/dev/null
PGAPPNAME=wi018_profilo_durante_commit sql "begin;
  update public.profiles set bio='fixture WI-018 scadenza' where id='$media_titolare';
  select pg_sleep(1.5); commit;" >"$out/prima" 2>&1 &
prima=$!
attendi_sessione wi018_profilo_durante_commit
esito_seconda=ammessa
"${PSQL[@]}" -v VERBOSITY=verbose -c "begin;
  update private.media_pubblici_upload set scadenza = clock_timestamp() + interval '400 milliseconds'
    where percorso='$media_scadenza';
  insert into storage.objects (bucket_id, name, version, metadata)
    values ('annunci', '$media_scadenza', gen_random_uuid()::text, '{\"mimetype\":\"image/png\",\"size\":42}');
  rollback;" >"$out/seconda" 2>&1 || esito_seconda=rifiutata
wait "$prima"
verifica "un lease scaduto durante l'attesa non completa la pubblicazione" \
  "$esito_seconda/$(grep -c '42501.*Pubblicazione senza validazione' "$out/seconda" || true)" "rifiutata/1"

echo "wi018 concorrenza ricerca, Brain, autorizzazione e recovery media: $pass/$((pass + fail))"
[ "$fail" = 0 ]
