#!/usr/bin/env bash
# WI-EXECUTION-14 / D (caso residuo): DUE connessioni PostgreSQL vere, SOLO gate CI su stack effimero. NON eseguire su produzione.
# E2E_DB_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres E2E_STACK_NONCE=<nonce> bash "$0"
#
# Che cosa dimostra. La scelta PERSONALE di una scheda del catalogo (`public.cellar_catalogo_scegli`, la stessa porta usata dalla
# ricerca per nome, dall'etichetta, dal codice a barre e dalla ricerca per caratteristiche) non è un collegamento canonico: i
# collegamenti canonici e la revoca multi-fonte sono già provati fra sessioni vere da wi012e (casi 4, 5, 6). Resta un caso:
#   A. una revoca della fonte in corso (transazione aperta) e una scelta concorrente della scheda: la scelta NON si blocca (non c'è
#      lock fra le due, legge lo stato già committato) e salva la preferenza; DOPO il commit della revoca la scheda non è più
#      visibile a nessuno (ricerca, scheda canonica) e una nuova scelta è rifiutata. La preferenza rimasta è inerte: non crea
#      collegamenti canonici (`catalog.wine_links` resta vuota), non rende visibile nulla;
#   B. la revoca già committata e poi la scelta: rifiutata («La scheda del catalogo non è disponibile.»), nessuna preferenza salvata.
# Le sessioni fanno COMMIT: la pulizia è una procedura esplicita in trap EXIT che rimuove SOLO le righe di questa esecuzione; lo
# stato delle tabelle del catalogo (conteggi) e l'interruttore di proiezione devono tornare identici a prima.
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
# Catalogo vuoto e proiezione spenta prima di cominciare: la prova non deve mescolarsi con altri dati.
[ "$(sql "select (select count(*) from catalog.wines) + (select count(*) from catalog.producers)")" = 0 ] \
  || { echo 'Il catalogo canonico non e vuoto: rifiutato.' >&2; exit 3; }
[ "$(sql "select enabled from catalog.public_projection_settings")" = f ] \
  || { echo 'La proiezione e gia accesa: rifiutato.' >&2; exit 3; }

R="$(sql "select substr(md5(gen_random_uuid()::text), 1, 8)")"
ACT="wi014c-conc-$R"
SLUG="wi014c-$R"
TMP="$(mktemp -d)"
passed=0; total=0; pa=''; pb=''
UA='' ; WA='' ; WB=''
esito() {
  total=$((total + 1))
  if [ "$2" = t ]; then passed=$((passed + 1)); echo "PASS $total $1"
  else echo "FAIL $total $1"; fi
}

stato() {
  sql "select coalesce(string_agg(t || '=' || n, ',' order by t), '') from (
         select c.relname as t, (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from catalog.%I', c.relname), false, true, '')))[1]::text as n
           from pg_class c where c.relnamespace = 'catalog'::regnamespace and c.relkind = 'r') x" | md5sum | cut -c1-12
}
PRIMA="$(stato)"

pulizia() {
  sql "begin; set local session_replication_role = replica;
       update catalog.public_projection_settings set enabled = false;
       delete from public.wine_catalog_selections where owner_id in (select id from auth.users where email like '%@wi014c-$R.test');
       delete from public.bottle_units where owner_id in (select id from auth.users where email like '%@wi014c-$R.test');
       delete from public.wines where slug like 'wi014c-$R%';
       delete from private.rate_limit_buckets where subject in (select 'user:' || id::text from auth.users where email like '%@wi014c-$R.test');
       delete from catalog.external_identifiers where source_id in (select id from catalog.sources where code like 'C14-$R-%');
       delete from catalog.attribute_claims where source_id in (select id from catalog.sources where code like 'C14-$R-%');
       delete from catalog.wines where source_id in (select id from catalog.sources where code like 'C14-$R-%');
       delete from catalog.producers where source_id in (select id from catalog.sources where code like 'C14-$R-%');
       delete from catalog.territories where natural_key like 'wi014c-$R%';
       delete from catalog.source_records where source_id in (select id from catalog.sources where code like 'C14-$R-%');
       delete from catalog.source_ingest_rules where source_id in (select id from catalog.sources where code like 'C14-$R-%');
       delete from catalog.sources where code like 'C14-$R-%';
       delete from catalog.canonical_events where actor = '$ACT';
       delete from auth.users where email like '%@wi014c-$R.test';
       commit;" >/dev/null
}
finale() {
  local status=$? r='?'
  trap - EXIT INT TERM
  sql "select pg_terminate_backend(pid) from pg_stat_activity
       where application_name like 'wi014c-$R-%' and pid <> pg_backend_pid()" >/dev/null 2>&1 || true
  [ -n "$pa" ] && { wait "$pa" 2>/dev/null || true; }
  [ -n "$pb" ] && { wait "$pb" 2>/dev/null || true; }
  pulizia || status=1
  r="$(stato)" || status=1
  local acceso; acceso="$(sql "select enabled from catalog.public_projection_settings")" || status=1
  [ "$r" = "$PRIMA" ] && [ "$acceso" = f ] && [ "$total" = 9 ] && [ "$passed" = "$total" ] || status=1
  rm -rf -- "$TMP"
  echo "wi014c scelta personale e revoca concorrente: $passed/$total; stato tabelle prima/dopo: $PRIMA / $r; proiezione spenta: $acceso"
  exit "$status"
}
trap finale EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# ---- impianto: utente, vino e bottiglia dell'utente, due fonti con una scheda promossa ciascuna -------------------------------
sql "insert into auth.users (id, instance_id, aud, role, email)
     values (gen_random_uuid(), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'a@wi014c-$R.test')" >/dev/null
UA="$(sql "select id from auth.users where email = 'a@wi014c-$R.test'")"
sql "insert into public.wines (slug, produttore, nome, annata, regione, denominazione, tipo, formato, provenienza)
       values ('$SLUG', 'Wi014c Estate', 'Vino Concorrente', 2016, 'Piemonte', 'DOCG', 'Rosso', '0,75 L', 'staff');
     insert into public.bottle_units (owner_id, wine_id, stato, visibilita)
       select '$UA', id, 'chiusa', 'privata' from public.wines where slug = '$SLUG'" >/dev/null

mkscheda() { # sigla lwin7 → stampa l'UUID della scheda promossa (fonte autorizzata, regola non necessaria: solo la visibilità)
  sql "begin; set local session_replication_role = replica;
    insert into catalog.sources (code, name, authorization_status, trust_tier) values ('C14-$R-$1', 'Fonte wi014c $R', 'authorized', 3);
    do \$f\$
    declare
      v_src uuid := (select id from catalog.sources where code = 'C14-$R-$1');
      v_run uuid := gen_random_uuid(); v_it bigint; v_rec bigint; v_prod uuid;
    begin
      insert into catalog.territories (source_id, kind, name, name_key, natural_key)
        values (v_src, 'country', 'Italia', 'italia', 'wi014c-$R-$1') returning id into v_it;
      insert into catalog.source_records (source_id, external_id, status, scope, payload, raw, content_hash, first_seen_run, changed_in_run)
        values (v_src, '$2', 'Live', 'wine', '{}'::jsonb, '{}'::jsonb, repeat('c', 64), v_run, v_run) returning id into v_rec;
      insert into catalog.producers (name, name_key, country_territory_id, natural_key, origin, status, source_id, source_record_id)
        values ('Wi014c $1 Estate', 'wi014c $R $1 estate', v_it, 'wi014c $R $1 estate' || chr(31) || 'italia', 'promotion', 'active', v_src, v_rec)
        returning id into v_prod;
      insert into catalog.wines (lwin7, producer_id, name, name_key, origin, status, source_id, source_record_id, search_key)
        values ('$2', v_prod, 'Qvintessa $1', 'qvintessa $1', 'promotion', 'active', v_src, v_rec, public.vini_normalizza('Wi014c $1 Estate Qvintessa $1'));
    end \$f\$;
    commit;" >/dev/null
  sql "select id from catalog.wines where lwin7 = '$2'"
}
WA="$(mkscheda A 1198101)"
WB="$(mkscheda B 1198102)"
sql "update catalog.public_projection_settings set enabled = true" >/dev/null

# come utente autenticato (come PostgREST): ruolo e claims locali alla transazione
come_utente() { # sql
  echo "begin; set local role authenticated; select set_config('request.jwt.claims', json_build_object('sub', '$UA', 'role', 'authenticated')::text, true); $1; commit;"
}
visibili() { sql "$(come_utente "select count(*) from public.vini_canonici_cerca('', '', 1, '$1') where livello = 'identificativo'")" | grep -E '^[0-9]+$' | tail -n 1; }
selezioni() { sql "select count(*) from public.wine_catalog_selections where owner_id = '$UA' and catalog_wine_id = '$1'"; }

avvia_a() { # sql
  PGAPPNAME="wi014c-$R-a" "${PSQL[@]}" -c "begin; $1; select pg_sleep(4); commit;" >"$TMP/a.out" 2>&1 &
  pa=$!
  local dentro=f
  for _ in $(seq 1 100); do
    dentro="$(sql "select exists (select 1 from pg_stat_activity where application_name = 'wi014c-$R-a' and wait_event = 'PgSleep')")"
    [ "$dentro" = t ] && break
    sleep 0.1
  done
  [ "$dentro" = t ]
}
# B in autocommit: si misura se resta in attesa di un lock mentre A tiene la transazione (qui NON deve).
avvia_b() { # sql → stampa t se B si è accodata su un lock
  PGAPPNAME="wi014c-$R-b" "${PSQL[@]}" -c "$1" >"$TMP/b.out" 2>&1 &
  pb=$!
  local attesa=f i
  for i in $(seq 1 15); do
    attesa="$(sql "select exists (select 1 from pg_stat_activity where application_name = 'wi014c-$R-b' and wait_event_type = 'Lock')")"
    [ "$attesa" = t ] && break
    kill -0 "$pb" 2>/dev/null || break
    sleep 0.1
  done
  echo "$attesa"
}
fine() {
  wait "$pa" 2>/dev/null || true; pa=''
  wait "$pb" 2>/dev/null || true
  local _
  for _ in $(seq 1 300); do
    [ "$(sql "select count(*) from pg_stat_activity where application_name = 'wi014c-$R-b'")" = 0 ] && break
    sleep 0.1
  done
  pb=''
}

esito "0. impianto: la scheda A è visibile all'utente prima della revoca" "$([ "$(visibili "$WA")" = 1 ] && echo t || echo f)"

# ---- A. revoca in corso, scelta concorrente ------------------------------------------------------------------------------------
avvia_a "select catalog.source_revoke('C14-$R-A', 'revoca concorrente alla scelta', '$ACT')" && ok=t || ok=f
w="$(avvia_b "$(come_utente "select public.cellar_catalogo_scegli('$SLUG', '$WA')")")"
fine
esito "A1. la scelta personale NON attende la revoca in corso (nessun lock fra le due)" "$([ "$ok" = t ] && [ "$w" = f ] && echo t || echo f)"
esito "A2. ...la preferenza è salvata (decisa sullo stato già committato, prima della revoca)" "$([ "$(selezioni "$WA")" = 1 ] && echo t || echo f)"
esito "A3. DOPO il commit della revoca la scheda non è più visibile all'utente (nessuna ricerca la restituisce)" "$([ "$(visibili "$WA")" = 0 ] && echo t || echo f)"
scegli() { sql "$(come_utente "select public.cellar_catalogo_scegli('$SLUG', '$1')")" 2>&1 || true; }
OUT_A4="$(scegli "$WA")"
esito "A4. ...e una nuova scelta della stessa scheda è rifiutata"   "$(case "$OUT_A4" in *"scheda del catalogo non"*) echo t ;; *) echo "diagnostica A4: $OUT_A4" >&2; echo f ;; esac)"
esito "A5. la preferenza rimasta è inerte: nessun collegamento canonico creato (catalog.wine_links vuota)" \
  "$([ "$(sql "select count(*) from catalog.wine_links")" = 0 ] && echo t || echo f)"

# ---- B. revoca già committata, poi scelta --------------------------------------------------------------------------------------
sql "select catalog.source_revoke('C14-$R-B', 'revoca prima della scelta', '$ACT')" >/dev/null
OUT_B1="$(scegli "$WB")"
esito "B1. a revoca committata la scelta è rifiutata"   "$(case "$OUT_B1" in *"scheda del catalogo non"*) echo t ;; *) echo "diagnostica B1: $OUT_B1" >&2; echo f ;; esac)"
esito "B2. ...e nessuna preferenza per quella scheda è stata salvata" "$([ "$(selezioni "$WB")" = 0 ] && echo t || echo f)"

# ---- nessun lock rimasto ---------------------------------------------------------------------------------------------------------
esito "C. nessuna sessione di prova rimasta aperta" \
  "$([ "$(sql "select count(*) from pg_stat_activity where application_name like 'wi014c-$R-%' and pid <> pg_backend_pid()")" = 0 ] && echo t || echo f)"
