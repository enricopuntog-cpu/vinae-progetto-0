#!/usr/bin/env bash
# WI-EXECUTION-18 [A] — concorrenza reale (sessioni PostgreSQL separate) sul ciclo delle revisioni delle proposte da fonte:
#   1. un aggiornamento del record durante l'approvazione ATTENDE la fine della decisione (lock fonte → record → proposta): la
#      decisione vale per la revisione che il curatore ha visto, l'aggiornamento segue;
#   2. una revoca della fonte durante l'approvazione ATTENDE: o precede o segue, mai in mezzo; nessuno stallo;
#   3. due generatori simultanei sulla stessa revisione nuova producono UNA proposta, senza errori.
# La prima sessione tiene la transazione aperta con pg_sleep, quindi le altre si sovrappongono davvero.
# SOLO stack locale/effimero (loopback). Fixture sintetiche committate e rimosse nel trap; residui verificati su ogni tabella `catalog`.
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
[ "$(sql "select count(*) from catalog.contributions")" = "0" ] || die "proposte gia presenti: prova rifiutata." 2
[ "$(sql "select count(*) from catalog.wines")" = "0" ] || die "catalogo canonico non vuoto: prova rifiutata." 2

ADMIN='18a00000-0000-4000-8000-0000000c0ad1'
SRC='SINT-CONC'
OUT="$(mktemp -d)"
eventi_prima="$(sql 'select coalesce(max(id), 0) from catalog.canonical_events')"
inizio="$(sql 'select clock_timestamp()')"
conteggi_prima="$(sql "select string_agg(c.relname || '=' || (xpath('/row/n/text()', query_to_xml(format('select count(*) as n from catalog.%I', c.relname), false, true, '')))[1]::text, ',' order by c.relname) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'catalog' and c.relkind = 'r' and c.relname not in ('canonical_events')")"

pulizia() {
  local stato=$?
  wait 2>/dev/null || true
  "${PSQL[@]}" >/dev/null <<SQL || stato=1
begin;
set local session_replication_role = replica;
do \$\$
declare v_src uuid := (select id from catalog.sources where code = '${SRC}'); v_t record;
begin
  delete from catalog.canonical_events where id > ${eventi_prima};
  delete from catalog.source_proposal_revisions where source_record_id in (select id from catalog.source_records where source_id = v_src);
  delete from catalog.source_record_events where source_record_id in (select id from catalog.source_records where source_id = v_src);
  delete from catalog.territory_edges where created_at >= '${inizio}';
  delete from catalog.contribution_submissions where contribution_id in (select contribution_id from catalog.source_proposal_evidence where source_id = v_src);
  delete from catalog.contributions where id in (select contribution_id from catalog.source_proposal_evidence where source_id = v_src);
  delete from catalog.wine_formats where vintage_id in (select id from catalog.wine_vintages where wine_id in (select id from catalog.wines where name like 'Conc%'));
  delete from catalog.wine_vintages where wine_id in (select id from catalog.wines where name like 'Conc%');
  for v_t in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
              join pg_attribute a on a.attrelid = c.oid and a.attname = 'source_id' and not a.attisdropped
             where n.nspname = 'catalog' and c.relkind = 'r' and c.relname not in ('sources') loop
    execute format('delete from catalog.%I where source_id = %L', v_t.relname, v_src);
  end loop;
  delete from catalog.wines where name like 'Conc%';
  delete from catalog.producers where name like 'Conc%';
  delete from catalog.source_ingest_rules where source_id = v_src;
  delete from catalog.import_runs where source_id = v_src;
  delete from catalog.sources where id = v_src;
  delete from public.user_roles where user_id = '${ADMIN}';
  delete from auth.users where id = '${ADMIN}';
end \$\$;
commit;
SQL
  rm -rf "$OUT"
  local dopo
  dopo="$(sql "select string_agg(c.relname || '=' || (xpath('/row/n/text()', query_to_xml(format('select count(*) as n from catalog.%I', c.relname), false, true, '')))[1]::text, ',' order by c.relname) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'catalog' and c.relkind = 'r' and c.relname not in ('canonical_events')")"
  [ "$dopo" = "$conteggi_prima" ] || { echo "ERRORE: residui wi018a in catalog: prima/dopo diversi" >&2; echo "$conteggi_prima" | tr ',' '\n' > "$OUT.a" 2>/dev/null || true; diff <(echo "$conteggi_prima" | tr ',' '\n') <(echo "$dopo" | tr ',' '\n') >&2 || true; stato=1; }
  [ "$(sql "select count(*) from auth.users where id = '${ADMIN}'")" = "0" ] || { echo "ERRORE: utente di prova residuo" >&2; stato=1; }
  exit "$stato"
}
trap pulizia EXIT

passati=0
totale=0
verifica() {
  totale=$((totale + 1))
  if [ "$2" = "$3" ]; then passati=$((passati + 1)); echo "PASS $1"; else echo "FAIL $1 :: atteso '$3', ottenuto '$2'"; fi
}
ora_ms() { date +%s%N | cut -b1-13; }

# payload nel formato del contratto vinea-source-record/v1 (annata variabile)
rec() { # $1 = id esterno, $2 = annata
  printf "jsonb_build_object('external_id','%s','status','active','scope','wine','country','Italy','region','Veneto','raw','{}'::jsonb,'content_hash',md5('%s'||'%s')||md5('x%s%s'),'payload',jsonb_build_object('contract','vinea-source-record/v1','source_code','%s','external_id','%s','record_kind','wine_identity','producer',jsonb_build_object('external_id',null,'name','Conc Cantina %s'),'wine',jsonb_build_object('name','Conc Vino %s','display_name',null,'lwin7',null,'lwin_aliases','[]'::jsonb),'geography',jsonb_build_object('country','Italy','region','Veneto'),'classification',jsonb_build_object('designation',null,'type','Red'),'vintage',jsonb_build_object('year',%s,'non_vintage',null,'basis','explicit_field'),'format',jsonb_build_object('volume_ml',750,'units_per_pack',null),'barcodes','[]'::jsonb))" \
    "$1" "$1" "$2" "$1" "$2" "$SRC" "$1" "$1" "$1" "$2"
}
snapshot() { # $1 = annata K1, $2 = annata K2, $3 = annata K3 → nuova acquisizione completa
  "${PSQL[@]}" -At >/dev/null <<SQL
select (catalog.begin_import_run('${SRC}', md5(random()::text) || md5(clock_timestamp()::text), 'conc-' || clock_timestamp()::text, 3, 'wi018a-conc') ->> 'run_id') as run \gset
select catalog.stage_source_records(:'run'::uuid, jsonb_build_array($(rec K1 "$1"), $(rec K2 "$2"), $(rec K3 "$3")));
select catalog.finish_import_run(:'run'::uuid, 3, '{"test":true,"data_rows":3,"allow_mass_removal":true}'::jsonb);
SQL
}
cid() { sql "select max(e.contribution_id) from catalog.source_proposal_evidence e where e.external_id = '$1'"; }
come_admin() { printf "select set_config('request.jwt.claims', '{\"sub\":\"%s\",\"role\":\"authenticated\"}', true);\nselect set_config('request.jwt.claim.sub','%s', true);\nset local role authenticated;\n" "$ADMIN" "$ADMIN"; }

# fixture committate ----------------------------------------------------------------------------------------------------------------
"${PSQL[@]}" >/dev/null <<SQL
insert into auth.users (id, instance_id, aud, role, email, created_at)
values ('${ADMIN}', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'admin@wi018a-conc.test', now() - interval '60 days');
insert into public.user_roles (user_id, role) values ('${ADMIN}', 'admin') on conflict do nothing;
insert into catalog.sources (code, name, authorization_status, trust_tier) values ('${SRC}', 'Fonte sintetica concorrenza', 'authorized', 3);
SQL
snapshot 2019 2019 2019
"${PSQL[@]}" >/dev/null <<SQL
select catalog.source_rule_register('${SRC}', 'v1', 'regola sintetica di prova', 'wi018a-conc');
select catalog.source_rule_approve('${SRC}', 'v1', 'wi018a-conc');
select catalog.source_proposals_generate('${SRC}', 100, 0, 'wi018a-conc');
SQL
verifica "fixture: tre proposte aperte, tre evidenze «current»" "$(sql "select count(*) from catalog.source_proposal_evidence e join catalog.contributions c on c.id = e.contribution_id where e.source_id = (select id from catalog.sources where code = '${SRC}') and c.status = 'aperta' and e.state = 'current'")" "3"

# 1. aggiornamento del record durante l'approvazione -------------------------------------------------------------------------------
K1="$(cid K1)"
{ echo "begin;"; come_admin; echo "select public.catalogo_admin_proposta_decidi(${K1}, 'crea', '{}', 'concorrenza 1');"; echo "select pg_sleep(3);"; echo "commit;"; } | "${PSQL[@]}" >"$OUT/a1" 2>"$OUT/a1.err" &
sleep 1.2
t0="$(ora_ms)"
snapshot 2020 2019 2019 2>"$OUT/b1.err" || true
t1="$(ora_ms)"
wait
verifica "1. l'approvazione passa (nessun errore)" "$(grep -c ERROR "$OUT/a1.err" || true)" "0"
verifica "1. l'aggiornamento ha ATTESO la fine della decisione (>= 1,2 s)" "$([ $((t1 - t0)) -ge 1200 ] && echo si || echo "no:$((t1 - t0))ms")" "si"
verifica "1. la decisione vale per la revisione 1 che il curatore ha visto" "$(sql "select (i.evidence ->> 'revision') from catalog.external_identifiers i where i.scheme = 'source_record' and i.value = 'K1' and i.status = 'active'")" "1"
verifica "1. il record è poi passato alla revisione 2" "$(sql "select r.revision from catalog.source_records r where r.external_id = 'K1' and r.source_id = (select id from catalog.sources where code = '${SRC}')")" "2"
verifica "1. nessun errore dell'aggiornamento" "$(grep -c ERROR "$OUT/b1.err" || true)" "0"

# 2. revoca durante l'approvazione ----------------------------------------------------------------------------------------------------
K2="$(cid K2)"
{ echo "begin;"; come_admin; echo "select public.catalogo_admin_proposta_decidi(${K2}, 'crea', '{}', 'concorrenza 2');"; echo "select pg_sleep(3);"; echo "commit;"; } | "${PSQL[@]}" >"$OUT/a2" 2>"$OUT/a2.err" &
sleep 1.2
t0="$(ora_ms)"
"${PSQL[@]}" -At -c "select catalog.source_revoke('${SRC}', 'prova di concorrenza', 'wi018a-conc')" >"$OUT/b2" 2>"$OUT/b2.err" || true
t1="$(ora_ms)"
wait
verifica "2. l'approvazione passa (nessun errore, nessuno stallo)" "$(cat "$OUT/a2.err" "$OUT/b2.err" | grep -c -E "ERROR|deadlock" || true)" "0"
verifica "2. la revoca ha ATTESO la fine della decisione (>= 1,2 s)" "$([ $((t1 - t0)) -ge 1200 ] && echo si || echo "no:$((t1 - t0))ms")" "si"
verifica "2. dopo la revoca l'identificativo di K2 è revocato, la fonte revocata" "$(sql "select i.status || '/' || s.authorization_status from catalog.external_identifiers i join catalog.sources s on s.id = i.source_id where i.scheme = 'source_record' and i.value = 'K2'")" "revoked/revoked"

# 3. due generatori simultanei (fonte riautorizzata per la prova) --------------------------------------------------------------------
"${PSQL[@]}" >/dev/null <<SQL
set session_replication_role = replica;
update catalog.sources set authorization_status = 'authorized' where code = '${SRC}';
update catalog.source_ingest_rules set status = 'approved' where source_id = (select id from catalog.sources where code = '${SRC}') and status = 'retired';
SQL
snapshot 2020 2019 2021
{ echo "begin;"; echo "select catalog.source_proposals_generate('${SRC}', 100, 0, 'wi018a-conc-1');"; echo "select pg_sleep(2.5);"; echo "commit;"; } | "${PSQL[@]}" >"$OUT/a3" 2>"$OUT/a3.err" &
sleep 0.6
"${PSQL[@]}" -At -c "select catalog.source_proposals_generate('${SRC}', 100, 0, 'wi018a-conc-2')" >"$OUT/b3" 2>"$OUT/b3.err" || true
wait
verifica "3. due generatori simultanei: nessun errore" "$(cat "$OUT/a3.err" "$OUT/b3.err" | grep -c -E "ERROR|deadlock" || true)" "0"
verifica "3. K3 ha esattamente due proposte (revisione 1 superata, revisione 2 nuova), nessun doppione" "$(sql "select count(*) from catalog.source_proposal_evidence where external_id = 'K3'")" "2"
verifica "3. una sola proposta aperta per K3" "$(sql "select count(*) from catalog.source_proposal_evidence e join catalog.contributions c on c.id = e.contribution_id where e.external_id = 'K3' and c.status = 'aperta'")" "1"

echo "wi018a concorrenza: ${passati}/${totale}"
[ "$passati" = "$totale" ] || exit 1
