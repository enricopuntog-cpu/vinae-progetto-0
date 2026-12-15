#!/usr/bin/env bash
# Gate DB (12e-12zn) su uno stack Supabase locale ed effimero, costruito dalle
# migrazioni del checkout; include Club/contestazioni e le matrici successive.
#
# Pensato per il job CI `supabase-db-regression.yml`, ma eseguibile a mano su
# uno stack `supabase start` locale:
#
#   E2E_SUPABASE_URL=http://127.0.0.1:54321 \
#   E2E_ANON_KEY=<anon key dello stack locale> \
#   E2E_DB_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres \
#   bash supabase/tests/12g_ci_run.sh
#
# Guardie, tutte fail-closed e prima di qualunque scrittura:
#   1. URL API e URL database devono puntare a loopback; nessun host remoto,
#      nessun fallback. Il ref di produzione e rifiutato anche se comparisse.
#   2. Il ledger delle migrazioni deve coincidere versione per versione con i
#      file di `supabase/migrations/` del checkout (lo stack e pronto ed e
#      proprio quello costruito da questo commit).
#   3. Il database non deve contenere utenti Auth estranei alla fixture: la
#      stessa guardia e ripetuta dentro fixture e pulizia SQL.
#
# La password della fixture nasce qui, a runtime, e non viene scritta su file
# ne stampata. Pulizia e conteggio residui girano in trap EXIT, anche se un
# passo fallisce.

set -euo pipefail

readonly PRODUCTION_REF="pijnmcllmfgjmgsvtcej"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
readonly ROOT
readonly TESTS="$ROOT/supabase/tests"
readonly MIGRATIONS="$ROOT/supabase/migrations"

die() {
  echo "::error title=12g gate::$1"
  exit "${2:-1}"
}

summary() {
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
    printf '%s\n' "$1" >> "$GITHUB_STEP_SUMMARY"
  fi
}

# --- 1. guardia sul target --------------------------------------------------

E2E_SUPABASE_URL="${E2E_SUPABASE_URL:-}"
E2E_ANON_KEY="${E2E_ANON_KEY:-}"
E2E_DB_URL="${E2E_DB_URL:-}"

[ -n "$E2E_SUPABASE_URL" ] || die "E2E_SUPABASE_URL mancante: target non identificabile." 2
[ -n "$E2E_ANON_KEY" ] || die "E2E_ANON_KEY mancante." 2
[ -n "$E2E_DB_URL" ] || die "E2E_DB_URL mancante: target non identificabile." 2

# Host di un URL senza schema, credenziali, porta e percorso.
host_of() {
  local rest authority host
  rest="${1#*://}"
  [ "$rest" != "$1" ] || { printf ''; return; }
  authority="${rest%%[/?#]*}"
  authority="${authority##*@}"
  if [[ "$authority" == \[* ]]; then
    host="${authority#[}"
    host="${host%%]*}"
  else
    host="${authority%%:*}"
  fi
  printf '%s' "$host"
}

is_loopback() {
  case "$1" in
    127.0.0.1 | localhost | ::1) return 0 ;;
    *) return 1 ;;
  esac
}

for target in "$E2E_SUPABASE_URL" "$E2E_DB_URL"; do
  case "$target" in
    *"$PRODUCTION_REF"*) die "Rifiutato: il target contiene il ref di produzione." 3 ;;
  esac
done
api_host="$(host_of "$E2E_SUPABASE_URL")"
db_host="$(host_of "$E2E_DB_URL")"
is_loopback "$api_host" || die "Rifiutato: l'API non e su loopback (host '${api_host:-?}')." 3
is_loopback "$db_host" || die "Rifiutato: il database non e su loopback." 3
echo "Target: stack locale su loopback (API $api_host, database $db_host)."

command -v psql >/dev/null || die "psql non disponibile." 2
command -v node >/dev/null || die "node non disponibile." 2

PSQL=(psql "$E2E_DB_URL" -X -q -v ON_ERROR_STOP=1 --no-psqlrc)
sql() { "${PSQL[@]}" -At -c "$1"; }

# --- 2. prontezza: servizi e ledger delle migrazioni ------------------------

wait_http() {
  local name=$1 url=$2 tries=30
  while [ "$tries" -gt 0 ]; do
    if curl -fsS -o /dev/null -H "apikey: $E2E_ANON_KEY" -H "Authorization: Bearer $E2E_ANON_KEY" "$url" 2>/dev/null; then
      echo "Pronto: $name."
      return 0
    fi
    tries=$((tries - 1))
    sleep 2
  done
  die "$name non risponde: stack non pronto." 4
}
wait_http "Auth" "$E2E_SUPABASE_URL/auth/v1/health"
wait_http "PostgREST" "$E2E_SUPABASE_URL/rest/v1/public_clubs?select=slug&limit=1"
wait_http "Storage" "$E2E_SUPABASE_URL/storage/v1/bucket"

expected_versions="$(find "$MIGRATIONS" -maxdepth 1 -name '*.sql' -printf '%f\n' \
  | sed -E 's/^([0-9]+)_.*/\1/' | sort)"
applied_versions="$(sql "select version from supabase_migrations.schema_migrations order by version")" \
  || die "Ledger delle migrazioni non leggibile: stack non pronto." 4
[ -n "$expected_versions" ] || die "Nessuna migrazione nel checkout." 4
if [ "$expected_versions" != "$applied_versions" ]; then
  diff <(printf '%s\n' "$expected_versions") <(printf '%s\n' "$applied_versions") || true
  die "Ledger delle migrazioni diverso dal checkout: stack non pronto o non costruito da questo commit." 4
fi
migrations_count="$(printf '%s\n' "$expected_versions" | wc -l | tr -d ' ')"
echo "Ledger allineato al checkout: $migrations_count migrazioni."

# --- 3. guardia sui dati -----------------------------------------------------

foreign_users="$(sql "select count(*) from auth.users where email not like '%@e2e-12g.test'")"
[ "$foreign_users" = "0" ] || die "Rifiutato: il database contiene $foreign_users utenti estranei alla fixture." 3

# Prova di identità dello stack (VPM-015C). Superati i controlli sopra (loopback,
# ledger = file di questo commit, nessun utente estraneo) il runner scrive nel
# database un nonce casuale: le prove di concorrenza con sessioni reali e
# distruttive (oggi 12zp) lo pretendono uguale a quello ricevuto in
# E2E_STACK_NONCE. Un indirizzo privato, CI=true o l'assenza di utenti reali non
# provano che il database sia questo stack effimero; il nonce sì, perché esiste
# solo dove questo runner lo ha scritto, e viene tolto in uscita.
stack_marca() { # $1 = set | reset: commento del database = nonce del runner
  if [ "$1" = set ]; then
    sql "do \$n\$ begin execute format('comment on database %I is %L', current_database(), 'vinea-ephemeral-stack:$E2E_STACK_NONCE'); end \$n\$"
  else
    sql "do \$n\$ begin execute format('comment on database %I is null', current_database()); end \$n\$"
  fi
}
E2E_STACK_NONCE="$(sql "select replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')")"
[ "${#E2E_STACK_NONCE}" -ge 32 ] || die "Nonce dello stack non generato." 4
stack_marca set >/dev/null
export E2E_STACK_NONCE

# --- pulizia garantita --------------------------------------------------------

cleanup_done=0
cleanup() {
  local status=$?
  if [ "$cleanup_done" = "0" ]; then
    cleanup_done=1
    stack_marca reset >/dev/null 2>&1 || status=1
    # Uscita anticipata durante la prova MFA 12h: i suoi utenti vanno rimossi
    # prima, altrimenti il guard della pulizia 12g la rifiuta.
    if [ "$(sql "select count(*) from auth.users where email like '%@mfa-12h.test'" 2>/dev/null)" != "0" ]; then
      echo "Pulizia fixture 12h MFA."
      "${PSQL[@]}" -At -f "$TESTS/12h_delegate_mfa_cleanup.sql" >/dev/null || status=1
    fi
    if [ "$(sql "select count(*) from auth.users where email like '%@e2e-12zk.test'" 2>/dev/null)" != "0" ]; then
      echo "Pulizia fixture 12zk Accessori E2E."
      "${PSQL[@]}" -At -f "$TESTS/12zk_vpm_015b3_e2e_cleanup.sql" >/dev/null || status=1
    fi
    echo "Pulizia fixture 12g."
    local residui
    if residui="$("${PSQL[@]}" -At -F ' ' -f "$TESTS/12g_club_dispute_e2e_cleanup.sql" | tail -n 1)"; then
      echo "Residui (utenti profili club ordini pratiche decisioni_orfane prove notifiche): $residui"
      if [ "$residui" != "0 0 0 0 0 0 0 0" ]; then
        echo "::error title=12g gate::Residui dopo la pulizia: $residui"
        summary "- Pulizia: **residui** \`$residui\`"
        status=1
      else
        summary "- Pulizia: zero residui (\`$residui\`)"
      fi
    else
      echo "::error title=12g gate::Pulizia fallita."
      status=1
    fi
  fi
  exit "$status"
}
trap cleanup EXIT

# Retry idempotente: una fixture rimasta da un tentativo precedente sullo
# stesso stack viene rimossa prima di ricrearla.
fixture_users="$(sql "select count(*) from auth.users where email like '%@e2e-12g.test'")"
if [ "$fixture_users" != "0" ]; then
  echo "Fixture precedente trovata ($fixture_users utenti): pulizia preliminare."
  "${PSQL[@]}" -At -f "$TESTS/12g_club_dispute_e2e_cleanup.sql" >/dev/null
fi

summary "### Gate 12g — Club/contestazioni"
summary ""
summary "- Target: stack Supabase locale effimero, $migrations_count migrazioni del checkout"

# --- griglie SQL -------------------------------------------------------------

# Griglie a una riga per invariante: la colonna `passed` deve essere sempre t.
run_grid() {
  local label=$1 file=$2 col=$3 out total ok
  out="$("${PSQL[@]}" -At -F $'\x1f' -f "$TESTS/$file")"
  total="$(printf '%s\n' "$out" | grep -c . || true)"
  ok="$(printf '%s\n' "$out" | awk -F $'\x1f' -v c="$col" '$c == "t"' | grep -c . || true)"
  # Un caso fallito stampa anche la colonna successiva, quando la griglia la
  # produce: e il dettaglio che dice perche, e senza di esso il log costringe a
  # indovinare. I casi superati restano una riga sola.
  #
  # Una riga vuota non e un caso: la produce ogni `select` su una funzione di
  # registrazione che torna void, e `total` gia la scarta con `grep -c .`.
  # Stamparla come FAIL senza numero ne descrizione contraddiceva il conteggio
  # e sommergeva i fallimenti veri; qui il tabulato segue la stessa regola.
  printf '%s\n' "$out" | awk -F $'\x1f' -v c="$col" '
    $0 == "" { next }
    $c == "t" { printf "PASS %s %s\n", $1, $2; next }
    { printf "FAIL %s %s%s\n", $1, $2, (NF > c ? " :: " $(c + 1) : "") }'
  echo "$label: $ok/$total"
  summary "- $label: $ok/$total"
  [ "$total" -gt 0 ] && [ "$ok" = "$total" ] || die "$label: $ok/$total."
}

run_grid "12e completamento Club/contestazioni" 12e_club_dispute_completion.sql 3
run_grid "12g regressioni audit #141" 12g_club_dispute_e2e_regressions.sql 3
# Matrice del ruolo emergency_delegate: transazione chiusa da ROLLBACK, senza
# residui; gira prima delle fixture 12g perche il suo guard vuole solo utenti
# `.test`.
run_grid "12h matrice delegato di emergenza" 12h_emergency_delegate_matrix.sql 3
# Cantina pubblica del profilo: stessa forma, stessa transazione chiusa da
# ROLLBACK, stesso guard sugli utenti `.test`. Anche questa prima delle fixture
# 12g, che pretendono un database senza altri utenti.
run_grid "12i Cantina pubblica del profilo" 12i_cantina_pubblica_profilo.sql 3
# Valore opzionale della Cantina pubblica: setting owner-only, aggregati D3 e
# storico as-of. Transazione/guard identici, sempre prima delle fixture 12g.
run_grid "12j valore della Cantina pubblica" 12j_cantina_pubblica_valore.sql 3
# Segui una Cantina: grafo privato, pagina «Le mie Cantine» e fanout delle
# notifiche all'ingresso di una bottiglia nella Cantina pubblica. Transazione e
# guard identici, sempre prima delle fixture 12g.
run_grid "12k segui una Cantina pubblica" 12k_cantina_follow.sql 3
# Confezione originale del prodotto e consegna del venditore alla rete
# logistica: porta owner-only, cancello di pubblicazione, proiezione pubblica e
# confini economici. Transazione e guard identici, sempre prima delle fixture
# 12g.
run_grid "12l metadati logistici dell'annuncio" 12l_listing_logistics_metadata.sql 3
# Prove fotografiche di spedizione e cancello di preparazione: archivio privato,
# sostituzione, immutabilita dopo la spedizione e chiusura del salto
# `pagato -> spedito`. Transazione e guard identici, sempre prima delle fixture
# 12g.
run_grid "12m prove di spedizione e cancello di preparazione" 12m_shipping_evidence_gate.sql 3
# Fascicolo amministrativo della contestazione: proiezioni chiuse per annuncio,
# prove pre-spedizione e tracking, con matrice anon/parti/estraneo/admin. La
# transazione e il guard restano quelli delle altre griglie, prima delle fixture
# 12g e della griglia 7c che committa.
run_grid "12n fascicolo prove della contestazione" 12n_dispute_evidence_dossier.sql 3
# Fondazione economica della logistica WP6A: catalogo imballaggi, tariffe,
# costi di fulfillment, motore di preventivo, snapshot immutabile e porte admin.
# Prova anche che il dominio 7c e l'autorita della commissione di marketplace
# restano intatti. Transazione e guard identici, sempre prima delle fixture 12g.
run_grid "12o fondazione economica della logistica" 12o_logistics_economic_foundation.sql 3
# Instradamento logistico della Beta WP6B: superficie delle tabelle private,
# fail closed del motore di compatibilita e servibilita dei punti, le tre porte
# della rotta, il prezzo del Vinea Pack e il congelamento della spedizione.
# Prova anche la Sezione S: la preparazione non conferma piu senza una rotta
# pronta, che e la regressione che la 12m e la 7c non vedrebbero da sole.
# Transazione e guard identici, sempre prima delle fixture 12g.
run_grid "12p instradamento logistico della Beta" 12p_logistics_beta_routing.sql 3
# Configurazione commerciale della Beta WP6C: capability approvate, venti
# tariffe Umbria Hub con arrotondamento HALF-UP unico e nessuna seconda IVA,
# contributi di imballaggio, soglia di unit economics, catalogo e prezzi del
# Vinea Pack. La prova che conta non e che i dati siano caricati: e che con i
# dati caricati il motore continui a non assegnare nessuna rotta, perche
# mancano reti, punti e limiti reali. Prova anche che il buffer di WP6A resta a
# zero, che la commissione dell'8% e intatta e che il listino del fornitore non
# e stato sovrascritto dai contributi. Sola lettura, ma transazione e guard
# identici alle altre, sempre prima delle fixture 12g.
run_grid "12q configurazione commerciale della Beta" 12q_logistics_beta_commercial_config.sql 3
# Market Validation MV1: sessioni pseudonime, capability anonime, tassonomia
# chiusa, metadata senza PII e assenza di side effect commerciali. La griglia
# scrive solo fixture private dentro una transazione chiusa da ROLLBACK.
run_grid "12r fondazione Market Validation" 12r_market_validation_foundation.sql 3
# Market Validation MV3: porte admin read-only, aggregazione one-row-per-code,
# KPI/funnel distinct-code, paginazione e assenza di capability/PII.
run_grid "12t QV2 questionnaire" 12t_market_validation_questionnaire_qv2.sql 3
run_grid "12s analytics admin Market Validation" 12s_market_validation_admin_analytics.sql 3
# Market Validation QV2 admin: quattro porte read-only (KPI della coorte QV2
# separata dai legacy, tester, dettaglio, distribuzioni), nessun incrocio tra
# sessioni, paginazione stabile, assenza di capability/UUID/PII e di scritture.
# Fixture private in una transazione chiusa da ROLLBACK, prima delle fixture 12g.
run_grid "12u QV2 admin questionario" 12u_market_validation_questionnaire_admin.sql 3
# Market Validation QV2: opzione «Altro» di Q7/Q19 (migrazione 20261008220000),
# percorso completo fino a validation_completed, resume dopo la chiusura e
# lettura admin delle specifiche. Fixture private, ROLLBACK, prima delle 12g.
run_grid "12v QV2 Altro Q7/Q19" 12v_market_validation_qv2_other_options.sql 3
# Market Validation QV2: cinque aree obbligatorie (migrazione 20261008230000).
# cellar_viewed, experience_completed derivato dal server, beta_completed e
# finish_post rifiutati sotto 5/5, MV1 invariata, admin con Cantina ed
# esperienza 5/5. Fixture private, ROLLBACK, prima delle 12g.
run_grid "12w QV2 cinque aree" 12w_market_validation_qv2_five_areas.sql 3
# VPM-018-DB-GRID-01: ogni porta anonima di scrittura portata oltre soglia, capability
# errata su ogni porta di sessione, elenco chiuso delle porte. ROLLBACK, bucket compresi.
run_grid "12zu superfici anonime" 12zu_vpm_018_superfici_anonime.sql 3
# R-RL-01: la griglia SQL non dimostra il percorso ricevuto via PostgREST.
# Stack gia verificato e marcato; la sonda usa fixture QV2 e pulisce in EXIT.
E2E_DB_URL="$E2E_DB_URL" E2E_SUPABASE_URL="$E2E_SUPABASE_URL" E2E_ANON_KEY="$E2E_ANON_KEY" \
  bash "$TESTS/12zw_vpm_022a_rpc_rate_limit.sh"
# VPM-018-DB-GRID-02: ogni SECURITY DEFINER con search_path fissato, elenchi chiusi dei ruoli
# client, controlli negativi. ROLLBACK.
run_grid "12zv SECURITY DEFINER globale" 12zv_vpm_018_definer_globale.sql 3
# VPM-FIN-001 (G-12, migrazioni 20261115100000/20261115100100): un Transfer dall'esito incerto
# non libera mai i fondi. Prelievo con timeout, 5xx o risposta illeggibile = `esito_incerto`
# (non annullabile, non rilasciato), ritentativo con la stessa chiave solo entro la finestra di
# idempotenza, riconciliazione positiva/negativa verificata, orfani `in_corso`, titolare
# sospeso/rimosso, altro utente, privilegi e ledger invariato nei rifiuti. Nessun provider:
# l'esito lo registra la griglia. Fixture `@fin001.test`, ROLLBACK, prima delle fixture 12g.
run_grid "12zx prelievi: esito incerto" 12zx_fin_001_prelievi_esito_incerto.sql 3

# WI-004: la lettura della Cantina del Sommelier contestuale come service_role (che aggira l'RLS):
# colonne e privilegi dell'elenco chiuso, isolamento fra utenti, consumate/eliminate escluse e prova
# che il filtro esplicito sul proprietario è l'unica barriera. Fixture `@wi004.test`, ROLLBACK.
run_grid "wi004 Sommelier: lettura Cantina" wi004_sommelier_cantina_lettura.sql 3
# WI-004: la stessa lettura attraverso PostgREST, Auth e la vera Edge Function (fornitore AI finto),
# con due utenti reali: consenso, isolamento, storico, AI spenta. Richiede la chiave di servizio
# dello stack effimero (E2E_SERVICE_KEY); fail-closed se manca. Fixture `@wi004-e2e.test`, trap.
[ -n "${E2E_SERVICE_KEY:-}" ] || die "E2E_SERVICE_KEY mancante: la prova wi004 a due utenti non puo girare." 2
wi004_pg="$(E2E_DB_URL="$E2E_DB_URL" E2E_SUPABASE_URL="$E2E_SUPABASE_URL" E2E_ANON_KEY="$E2E_ANON_KEY" \
  E2E_SERVICE_KEY="$E2E_SERVICE_KEY" bash "$TESTS/wi004_sommelier_postgrest.sh")" \
  || { printf '%s\n' "$wi004_pg" | tail -n 40; die "wi004 PostgREST a due utenti: fallita."; }
printf '%s\n' "$wi004_pg"
summary "- $(printf '%s\n' "$wi004_pg" | grep 'due utenti:' | tail -n 1)"

# WI-005B: annotazioni personali sui vini. Griglia SQL (isolamento fra utenti, scritture dirette
# negate, catalogo intatto) e prova a due utenti su PostgREST e Auth reali (token veri, nessun
# provider AI). Fixture `@wi005b.test` (ROLLBACK) e `@wi005b-e2e.test` (trap, residui = 0).
run_grid "wi005b note personali: isolamento" wi005b_note_vino_isolamento.sql 3
wi005b_pg="$(E2E_DB_URL="$E2E_DB_URL" E2E_SUPABASE_URL="$E2E_SUPABASE_URL" E2E_ANON_KEY="$E2E_ANON_KEY" \
  E2E_SERVICE_KEY="$E2E_SERVICE_KEY" bash "$TESTS/wi005b_note_vino_postgrest.sh")" \
  || { printf '%s\n' "$wi005b_pg" | tail -n 40; die "wi005b PostgREST a due utenti: fallita."; }
printf '%s\n' "$wi005b_pg"
summary "- $(printf '%s\n' "$wi005b_pg" | grep 'due utenti:' | tail -n 1)"

# WI-006A: ricerca dei vini a due utenti su PostgREST e Auth reali (token veri, mai service_role
# nella ricerca, nessun provider AI), con dataset sintetico di 20000 vini e EXPLAIN come authenticated.
# Fixture `@wi006a-e2e.test` e `wi006a-e2e-%` rimosse in trap, residui = 0.
wi006a_pg="$(E2E_DB_URL="$E2E_DB_URL" E2E_SUPABASE_URL="$E2E_SUPABASE_URL" E2E_ANON_KEY="$E2E_ANON_KEY" \
  E2E_SERVICE_KEY="$E2E_SERVICE_KEY" bash "$TESTS/wi006a_ricerca_vini_postgrest.sh")" \
  || { printf '%s\n' "$wi006a_pg" | tail -n 60; die "wi006a PostgREST ricerca vini a due utenti: fallita."; }
printf '%s\n' "$wi006a_pg"
summary "- $(printf '%s\n' "$wi006a_pg" | grep 'due utenti:' | tail -n 1)"

# WI-006B: motore di ricerca `vini_cerca` (SECURITY DEFINER con visibilita esplicita). La griglia prova
# privilegi, livelli, refusi, ranking prima del limite e l'EQUIVALENZA con la RLS (anon, A, B); la prova
# a due utenti usa PostgREST e Auth veri e controlla i piani (indici usati) e i tempi su 20000 vini.
# Fixture `@wi006b.test` (ROLLBACK) e `@wi006b-e2e.test` / `wi006b-e2e-%` (trap, residui = 0).
run_grid "wi006b motore di ricerca dei vini" wi006b_ricerca_vini.sql 3
wi006b_pg="$(E2E_DB_URL="$E2E_DB_URL" E2E_SUPABASE_URL="$E2E_SUPABASE_URL" E2E_ANON_KEY="$E2E_ANON_KEY" \
  E2E_SERVICE_KEY="$E2E_SERVICE_KEY" bash "$TESTS/wi006b_ricerca_motore_postgrest.sh")" \
  || { printf '%s\n' "$wi006b_pg" | tail -n 60; die "wi006b PostgREST motore di ricerca a due utenti: fallita."; }
printf '%s\n' "$wi006b_pg"
summary "- $(printf '%s\n' "$wi006b_pg" | grep 'due utenti:' | tail -n 1)"

# WI-007 (wi007b): promozione REALE con tutti i trigger attivi (regola approvata e interruttori accesi solo dentro la
# transazione, fixture sintetiche), poi ricerca canonica sul risultato; ROLLBACK. Gira PRIMA della wi007, la cui guardia
# (catalogo vuoto, regola in bozza) verifica l'assenza di residui.
run_grid "wi007b promozione con trigger attivi e ricerca canonica" wi007b_promozione_trigger_attivi.sql 3
# WI-007: proiezione pubblica del catalogo canonico (`vini_canonici_cerca`, spenta di default) e
# simulazione della promozione. Transazione chiusa da ROLLBACK; il catalogo deve essere vuoto (guardia
# nella griglia). Nessun import LWIN, nessuna regola approvata.
run_grid "wi007 catalogo canonico: proiezione pubblica e simulazione" wi007_catalogo_canonico.sql 3
# WI-008 (wi008a): l'impronta della logica di promozione copre le dipendenze di WI-007, le guardie e i trigger. La regola
# viene approvata solo dentro la transazione (ROLLBACK); stessa guardia del catalogo vuoto e della regola in bozza.
run_grid "wi008a impronta della promozione: dipendenze, guardie e trigger" wi008a_fingerprint_dipendenze.sql 3
# WI-008 (wi008b): ranking esatto della ricerca canonica oltre 2.000 corrispondenze e limite per identità (40/min).
# Proiezione accesa solo dentro la transazione (ROLLBACK); stessa guardia del catalogo vuoto.
run_grid "wi008b ricerca canonica: ranking oltre 2.000 candidati e limite per identità" wi008b_ricerca_canonica_ranking_limite.sql 3
# WI-PROJECTION-01 (wiprj01): la ricerca canonica legge solo le righe che servono (contatori di transazione, non tempi);
# ROLLBACK, catalogo vuoto prima e dopo.
run_grid "wiprj01 ricerca canonica: righe lette per identificativo e testo" wiprj01_ricerca_canonica_righe_lette.sql 3
# Porte amministrative a catalogo pieno (wiporte01): tetto di tempo proprio e indice delle righe di fonte; sola lettura
# del catalogo di sistema.
run_grid "wiporte01 porte amministrative: tetto di tempo e indice" wiporte01_porte_admin_catalogo.sql 3
# WI-EXECUTION-06 (wipay01): payout d'ordine — un reclamo solo, l'esito incerto non è fallito, gli irrisolti si contano;
# la griglia fa ROLLBACK, la corsa fra due sessioni committa fixture sintetiche e le rimuove.
run_grid "wipay01 payout irrisolti" wipay01_payout_irrisolti.sql 3
wipay01_conc="$(E2E_DB_URL="$E2E_DB_URL" bash "$TESTS/wipay01_concorrenza.sh")" \
  || { printf '%s\n' "$wipay01_conc"; die "wipay01 concorrenza: fallita."; }
printf '%s\n' "$wipay01_conc"
summary "- $(printf '%s\n' "$wipay01_conc" | grep 'wipay01 concorrenza:' | tail -n 1)"
# WI-EXECUTION-07 (wipay02): riconciliazione solo con la prova di un Transfer esistente; rimborso, contestazione e
# secondo Transfer restano visibili; la griglia fa ROLLBACK, le sessioni vere committano fixture sintetiche e le rimuovono.
run_grid "wipay02 riconciliazione payout" wipay02_riconciliazione.sql 3
wipay02_conc="$(E2E_DB_URL="$E2E_DB_URL" bash "$TESTS/wipay02_concorrenza.sh")" \
  || { printf '%s\n' "$wipay02_conc"; die "wipay02 concorrenza: fallita."; }
printf '%s\n' "$wipay02_conc"
summary "- $(printf '%s\n' "$wipay02_conc" | grep 'wipay02 concorrenza:' | tail -n 1)"
# WI-008 (wi008c): simulazione, anteprima e lotto valutano il rapporto dei candidati una sola volta, con risultati
# identici ai corpi precedenti (oracoli nella griglia); ROLLBACK.
run_grid "wi008c promozione: una valutazione per chiamata, equivalenza con la logica precedente" wi008c_promozione_una_valutazione.sql 3
# WI-008 (wi008e): scelta PERSONALE di una scheda del catalogo per un vino della propria Cantina (privata, reversibile,
# verificata dal database; wine_links intatta). ROLLBACK, catalogo vuoto prima e dopo.
run_grid "wi008e selezione personale della scheda del catalogo" wi008e_selezione_catalogo_personale.sql 3
# WI-010 (wi010): budget globale AI chiuso per difetto, tetti, interruttore sui guasti, consuntivo senza dati utente.
run_grid "wi010 budget globale delle funzioni AI" wi010_budget_ai.sql 3
# WI-011/WI-012 (wi011): ciclo di vita del catalogo (identita senza LWIN, proposte, porte admin, LWIN assegnato dopo,
# acquisizione dagli annunci). Transazione chiusa da ROLLBACK, catalogo vuoto; interruttori accesi solo al suo interno.
run_grid "wi011 ciclo di vita del catalogo e porte di amministrazione" wi011_ciclo_vita_catalogo.sql 3
# WI-011: sessioni separate sulla stessa identita e sulla stessa decisione. Fixture committate e rimosse in trap.
wi011_conc="$(E2E_DB_URL="$E2E_DB_URL" bash "$TESTS/wi011_concorrenza.sh")" \
  || { printf '%s\n' "$wi011_conc"; die "wi011 concorrenza: fallita."; }
printf '%s\n' "$wi011_conc"
summary "- $(printf '%s\n' "$wi011_conc" | grep 'wi011 concorrenza:' | tail -n 1)"
# WI-013: contratto del Company Brain (eventi, task, lease, approvazioni) e registro Sentinel. ROLLBACK.
run_grid "wi013 company brain e sentinel" wi013_company_brain.sql 3
# WI-015: finding dell'audit indipendente WI-009→014 (identita degli agenti, omonimie coi nativi, proposte, Sentinel).
run_grid "wi015a finding dell'audit" wi015a_finding_audit.sql 3
wi015_conc="$(E2E_DB_URL="$E2E_DB_URL" bash "$TESTS/wi015_identita_concorrenza.sh")" \
  || { printf '%s\n' "$wi015_conc"; die "wi015 identita e concorrenza: fallita."; }
printf '%s\n' "$wi015_conc"
summary "- $(printf '%s\n' "$wi015_conc" | grep 'wi015 identita e concorrenza:' | tail -n 1)"
# WI-015B: operazioni autonome (acquisizione, worker, segnali, scheduler, costi AI) e prova end-to-end con processi
# veri e pg_cron vero (installato e rimosso dalla prova stessa).
run_grid "wi015b operazioni autonome" wi015b_operazioni.sql 3
wi015_ops="$(E2E_DB_URL="$E2E_DB_URL" bash "$TESTS/wi015_operazioni.sh")" \
  || { printf '%s\n' "$wi015_ops" | tail -n 40; die "wi015 operazioni end-to-end: fallita."; }
printf '%s\n' "$wi015_ops"
summary "- $(printf '%s\n' "$wi015_ops" | grep 'wi015 operazioni end-to-end:' | tail -n 1)"
# WI-019: runtime del worker con processi veri — cancellazione effettiva, SIGTERM durante l'I/O, crash, lease scaduto,
# recupero idempotente, revoca e, con Docker, la stessa immagine con limiti di risorse. Parte da brain vuoto e pulisce.
wi019_runtime="$(E2E_DB_URL="$E2E_DB_URL" bash "$TESTS/wi019_runtime.sh")" \
  || { printf '%s\n' "$wi019_runtime" | tail -n 40; die "wi019 runtime del worker: fallito."; }
printf '%s\n' "$wi019_runtime"
summary "- $(printf '%s\n' "$wi019_runtime" | grep 'wi019 runtime del worker:' | tail -n 1)"
# WI-EXECUTION-18 / Fase C (wi018c): il ciclo operativo del Company Brain con processi veri, dalla proposta dell'agente all'approvazione dell'admin,
# all'applicazione con la porta del catalogo, alla riconciliazione e alla chiusura, fino alle anomalie persistenti del Data Quality; con la
# credenziale vera dell'agente nulla di non autorizzato passa. Parte da brain e catalogo vuoti e pulisce. La riconciliazione ha anche la sua griglia.
run_grid "wi018c riconciliazione dell'esecuzione (WI-EXECUTION-18)" wi018c_riconciliazione.sql 3
wi018c_ciclo="$(E2E_DB_URL="$E2E_DB_URL" bash "$TESTS/wi018c_ciclo_operativo.sh")" \
  || { printf '%s\n' "$wi018c_ciclo" | tail -n 40; die "wi018c ciclo operativo: fallito."; }
printf '%s\n' "$wi018c_ciclo"
summary "- $(printf '%s\n' "$wi018c_ciclo" | grep 'wi018c ciclo operativo del Company Brain:' | tail -n 1)"
# WI-EXECUTION-18 / Fase D (wi018d): osservazione coordinata con processi veri — scheduler, worker, Sentinel e osservatore indipendente prima MAI
# PARTITI e poi FERMATI uno alla volta (chi se ne accorge e chi no, lacuna dichiarata compresa), Founder Control Center, anomalie, escalation e
# notifiche SIMULATE (nessun canale). Parte da brain vuoto e lavori spenti; ripristina scheduler, fonte e ruoli.
wi018d_oss="$(E2E_DB_URL="$E2E_DB_URL" bash "$TESTS/wi018d_osservazione.sh")" \
  || { printf '%s\n' "$wi018d_oss" | tail -n 60; die "wi018d osservazione coordinata: fallita."; }
printf '%s\n' "$wi018d_oss"
summary "- $(printf '%s\n' "$wi018d_oss" | grep 'wi018d osservazione coordinata:' | tail -n 1)"
# WI-EXECUTION-18 / Fase E (wi018e): il candidato del primo worker ospitato (Data Quality) come lo avvierebbe un ospite: immagine Linux costruita da zero,
# sole variabili d'ambiente e comando di default (nessun flag di sicurezza, come su Railway), verifica dell'ambiente senza prendere lavoro, giro da cron,
# sovrapposizione, limiti, scala dello spegnimento. Il SIGTERM resta in wi019_runtime.sh. Richiede Docker (in CI c'è).
wi018e_cand="$(E2E_DB_URL="$E2E_DB_URL" bash "$TESTS/wi018e_candidato_ospitato.sh")" \
  || { printf '%s\n' "$wi018e_cand" | tail -n 60; die "wi018e candidato del worker ospitato: fallito."; }
printf '%s\n' "$wi018e_cand"
summary "- $(printf '%s\n' "$wi018e_cand" | grep 'wi018e candidato del worker ospitato:' | tail -n 1)"
# WI-016 (wi016): infrastruttura AI — consenso persistente, percorso completo fino ai consumer, quarantena, orchestrazione
# senza cicli, sospensioni, porta AI, ricerca, autenticità, mercato, Sentinel e Control Center. La prova di concorrenza usa
# sessioni parallele vere, i worker Wine Research e Authenticity con login propri e l'osservatore indipendente.
run_grid "wi016a proposte da fonte (WI-EXECUTION-16)" wi016a_proposte_da_fonte.sql 3
run_grid "wi017a copertura degli snapshot (WI-EXECUTION-17)" wi017a_copertura_snapshot.sql 3
run_grid "wi017b matching attendibile (WI-EXECUTION-17)" wi017b_matching_attendibile.sql 3
run_grid "wi017c arricchimento da fonte (WI-EXECUTION-17)" wi017c_arricchimento_da_fonte.sql 3
# WI-EXECUTION-17 / Fase E (wi017e): ricerca per caratteristiche con annata, non millesimato, formato e denominazione (stesso motore di WI-14)
run_grid "wi017e ricerca per annata, formato e denominazione (WI-EXECUTION-17)" wi017e_ricerca_annata_formato.sql 3
# WI-EXECUTION-18 / Fase A (wi018a): ciclo delle revisioni delle proposte da fonte (revisione nuova = proposta nuova, superata la precedente, riesame
# a cursore, lock fonte→record→proposta, legame controllato, attributi incrementali) e A.2/A.3 (wi018a2): annate e formati sostenuti da evidenze
# ritirate non sono presentati come verificati (ricerca, scheda, barcode, contesto), revisione ripristinata dopo un rifiuto, task riconciliato.
run_grid "wi018a ciclo delle revisioni delle proposte da fonte (WI-EXECUTION-18)" wi018a_ciclo_revisioni.sql 3
run_grid "wi018a2 sostegno di annate e formati, revisioni ripristinate (WI-EXECUTION-18)" wi018a2_sostegno_varianti.sql 3
# Sessioni PostgreSQL separate: aggiornamento del record e revoca della fonte durante l'approvazione, due generatori simultanei. Fixture committate,
# pulizia idempotente e circoscritta (anche dopo una corsa interrotta), residui verificati.
wi018a_conc="$(E2E_DB_URL="$E2E_DB_URL" bash "$TESTS/wi018a_concorrenza.sh")" \
  || { printf '%s\n' "$wi018a_conc"; die "wi018a concorrenza: fallita."; }
printf '%s\n' "$wi018a_conc"
summary "- $(printf '%s\n' "$wi018a_conc" | grep 'wi018a concorrenza:' | tail -n 1)"
# WI-EXECUTION-18 / Fase B (wi018b): vitigni sul modello delle rivendicazioni (scopo della composizione, sinonimi, miscele, percentuale solo se
# documentata, annata, approvazione e revoca, ricerca per vitigno, scheda e contesto, validazione, nessun trigger nuovo su attribute_claims)
run_grid "wi018b vitigni (WI-EXECUTION-18)" wi018b_vitigni.sql 3
# WI-EXECUTION-19 / Fase A (wi019a): ultimi gate di integrità — sostegno delle varianti dal contenuto corrente del record, comparabili economici, arricchimenti dopo la
# decisione, composizioni discordanti, porta generica delle rivendicazioni
run_grid "wi019a integrità del Living Catalog (WI-EXECUTION-19)" wi019a_integrita.sql 3
# WI-EXECUTION-19 / Fase B (wi019b): porta del dizionario dei vitigni per l'interprete (stesso dizionario del server), vino collegato con composizione
run_grid "wi019b dizionario dei vitigni (WI-EXECUTION-19)" wi019b_dizionario.sql 3
run_grid "wi019c cronologia Sommelier e costo personale (WI-EXECUTION-19)" wi019c_storico_costo.sql 3
# WI-PARTNER-RELEASE-01 / A (wi021a): sostegno corrente della gradazione su tutte le superfici; B (wi021b): protezione delle consegne dei produttori nel database
# (autorizzazione tecnica, ordine, ripristino intenzionale legato alla consegna corrente e a quella da applicare, nessun bypass del ruolo caricatore)
run_grid "wi021a sostegno corrente della gradazione (WI-PARTNER-RELEASE-01)" wi021a_sostegno_gradazione.sql 3
run_grid "wi021b protezione delle consegne dei produttori (WI-PARTNER-RELEASE-01)" wi021b_consegne_partner.sql 3
# concorrenza vera: sessioni psql distinte (chiusure simultanee con lo stesso produttore, due tentativi sulla stessa fonte, revoca durante la chiusura)
wi021b_conc="$(E2E_DB_URL="$E2E_DB_URL" bash "$TESTS/wi021b_concorrenza.sh")" \
  || { printf '%s\n' "$wi021b_conc" | tail -n 40; die "wi021b concorrenza delle consegne dei produttori: fallita."; }
printf '%s\n' "$wi021b_conc" | tail -n 12
summary "- wi021b concorrenza delle consegne dei produttori: ok"
run_grid "wi016 infrastruttura AI" wi016_infrastruttura.sql 3
wi016_conc="$(E2E_DB_URL="$E2E_DB_URL" bash "$TESTS/wi016_concorrenza.sh")" \
  || { printf '%s\n' "$wi016_conc" | tail -n 40; die "wi016 concorrenza e processi veri: fallita."; }
printf '%s\n' "$wi016_conc"
summary "- $(printf '%s\n' "$wi016_conc" | grep 'wi016 concorrenza e processi veri:' | tail -n 1)"
# WI-016 F/G: protezione delle letture (identita attestata, isolamento, tetti) e completamento (porte admin, kill
# switch, prezzi utente spenti, conservazione su sole fixture, superficie dell'acquisizione). ROLLBACK.
run_grid "wi016f protezione delle letture" wi016f_protezione_letture.sql 3
run_grid "wi018 final ricezione e impegni Storage" wi018_ricezione_server.sql 3
media_wi018="$(E2E_SUPABASE_URL="$E2E_SUPABASE_URL" E2E_ANON_KEY="$E2E_ANON_KEY" \
  E2E_SERVICE_KEY="$E2E_SERVICE_KEY" node "$TESTS/wi018_media_pubblici_e2e.mjs")" \
  || { printf '%s\n' "$media_wi018"; die "WI-018 HTTP Storage: fallita."; }
printf '%s\n' "$media_wi018"
summary "- $(printf '%s\n' "$media_wi018" | tail -n 1)"

wi018_conc="$(E2E_DB_URL="$E2E_DB_URL" bash "$TESTS/wi018_concorrenza.sh")" \
  || { printf '%s\n' "$wi018_conc"; die "wi018 concorrenza ricerca e Brain: fallita."; }
printf '%s\n' "$wi018_conc"
summary "- $(printf '%s\n' "$wi018_conc" | tail -n 1)"
run_grid "wi016g controllo e conservazione" wi016g_controllo_conservazione.sql 3
# WI-019: recupero media senza traffico, temporanei a lotti, Sentinel su Storage e battito, heartbeat e casi di
# notifica. ROLLBACK.
run_grid "wi019 operazioni autonome" wi019_operazioni.sql 3
# WI-020 (wi020): collegamenti della Wine Intelligence — dati approvati fino a scheda, vino collegato e Sommelier,
# provenienza, chiusura dei task decisi, foto di autenticita consensata ed evidenze, invarianti Sentinel.
run_grid "wi020 collegamenti Wine Intelligence" wi020_intelligence.sql 3
# WI-EXECUTION-11 B (wi011b): ciclo di qualita separato dalla decisione sul task (anomalie nuove/persistenti/aggravate/risolte, scan non bloccato, guasto dichiarato).
run_grid "wi011b ciclo di qualita dei dati" wi011b_ciclo_qualita.sql 3
# WI-EXECUTION-12 / Fase C (wi012c): residui del ciclo di qualita (rilievo nuovo/peggiorato durante uno scan assegnato, conteggio invariato con elementi nuovi, ignoranza scaduta, evidenza precedente) e concorrenza reale a due connessioni.
run_grid "wi012c residui del ciclo di qualita dei dati" wi012c_qualita_residui.sql 3
conc_wi012c="$(E2E_DB_URL="$E2E_DB_URL" bash "$TESTS/wi012c_concorrenza_qualita.sh")" \
  || { printf '%s\n' "$conc_wi012c"; die "wi012c concorrenza del ciclo di qualita: fallita."; }
printf '%s\n' "$conc_wi012c"
summary "- $(printf '%s\n' "$conc_wi012c" | tail -n 1)"
# WI-EXECUTION-12 / Fase E (wi012e): identita canonica multi-fonte (fonti sintetiche, regola approvata, anteprima senza scritture, identita nativa senza LWIN, collegamento a un LWIN, doppione alla curatela, fusione, revoca della fonte) e impronta LWIN identica al candidato storico.
run_grid "wi012e identita canonica multi-fonte" wi012e_catalogo_multifonte.sql 3
conc_wi012e="$(E2E_DB_URL="$E2E_DB_URL" E2E_STACK_NONCE="${E2E_STACK_NONCE:-}" bash "$TESTS/wi012e_concorrenza_multifonte.sh")" \
  || { printf '%s\n' "$conc_wi012e"; die "wi012e concorrenza multifonte: fallita."; }
printf '%s\n' "$conc_wi012e"
summary "- $(printf '%s\n' "$conc_wi012e" | tail -n 1)"
# WI-EXECUTION-12 / Fase F (wi012f): codici a barre sul catalogo canonico unico (normalizzazione, associazioni multiple, non verificata, fonte e associazione ritirate, identita non pubblicata o fusa, interruttore spento, privilegi, limite di frequenza).
run_grid "wi012f codici a barre sul catalogo canonico" wi012f_codici_a_barre.sql 3
# WI-EXECUTION-14 / Fase C (wi014a): ricerca per caratteristiche strutturate sul catalogo canonico (vincoli espliciti, sinonimi di luogo,
# discesa nei territori, parole del nome, spento di default, privilegi, limite di frequenza). Transazione chiusa da ROLLBACK, catalogo vuoto.
# La misura su 200.000 vini sintetici (wi014b) resta manuale: non e una prova di correttezza ne di prestazioni del catalogo reale.
run_grid "wi014a ricerca per caratteristiche del catalogo canonico" wi014a_ricerca_caratteristiche.sql 3
# WI-EXECUTION-14 / Fase D (wi014c): scelta personale di una scheda (stessa porta di ricerca per nome, etichetta, codice a barre e caratteristiche)
# contro revoca concorrente della fonte, su due sessioni PostgreSQL vere. Fixture committate sul catalogo VUOTO e rimosse in trap; proiezione di nuovo spenta.
wi014c_conc="$(E2E_DB_URL="$E2E_DB_URL" E2E_STACK_NONCE="${E2E_STACK_NONCE:-}" bash "$TESTS/wi014c_concorrenza_scelta_revoca.sh")" \
  || { printf '%s\n' "$wi014c_conc"; die "wi014c concorrenza scelta e revoca: fallita."; }
printf '%s\n' "$wi014c_conc"
summary "- $(printf '%s\n' "$wi014c_conc" | tail -n 1)"
# WI-EXECUTION-15 / Fase A (wi015a): la proposta con consenso porta l'identita canonica interna (UUID) con o senza LWIN, rivalidata dal
# database (non visibile, fonte revocata, altro vino, fusa, LWIN incoerente), client precedente compatibile, scelta personale indipendente.
run_grid "wi015a proposta con identita canonica per UUID" wi015a_proposta_identita_canonica.sql 3
# WI-EXECUTION-15 / Fase C (wi015c): osservazioni economiche multi-fonte sull'identita canonica: finalita di prezzo per fonte (anagrafica non basta),
# elenco chiuso di campi, idempotenza/conflitto, revoca di osservazione/finalita/fonte, fusione e ritiro, attribuzione SOLO per collegamento approvato,
# annata esatta e formato, interruttori spenti, porte di lettura (scheda e Cantina in batch), privilegi, nessun dato di persone.
run_grid "wi015c osservazioni economiche multi-fonte" wi015c_osservazioni_economiche.sql 3
# WI-008 (wi008d): ricerca canonica con PostgREST e Auth veri (429 al minuto, raffica parallela, serializzazione per
# identita, isolamento, porta di sola lettura del Sommelier, fonte revocata, ripristino dopo la finestra: attende il
# minuto successivo). Fixture committate sul catalogo VUOTO e rimosse in trap, interruttore di nuovo spento.
wi008d_pg="$(E2E_DB_URL="$E2E_DB_URL" E2E_SUPABASE_URL="$E2E_SUPABASE_URL" E2E_ANON_KEY="$E2E_ANON_KEY" \
  E2E_SERVICE_KEY="$E2E_SERVICE_KEY" bash "$TESTS/wi008d_ricerca_canonica_postgrest.sh")" \
  || { printf '%s\n' "$wi008d_pg" | tail -n 60; die "wi008d PostgREST ricerca canonica: fallita."; }
printf '%s\n' "$wi008d_pg"
summary "- $(printf '%s\n' "$wi008d_pg" | grep 'ricerca canonica:' | tail -n 1)"

# Stessa famiglia su sessioni PostgreSQL realmente separate: due esecutori sullo stesso
# prelievo (uno solo riceve il Transfer), annullamento del titolare contro presa in carico e
# contro un esito incerto (mai liberati i fondi), stessa chiave in parallelo, doppio esito
# positivo, quadratura del libro. Stessa guardia di identita di 12zp (nonce gia esportato),
# fixture `@conc-12zx.test` rimosse in trap EXIT, residui = 0. Nessun provider chiamato.
conc_12zx="$(E2E_DB_URL="$E2E_DB_URL" bash "$TESTS/12zx_fin_001_concorrenza.sh")" \
  || { printf '%s\n' "$conc_12zx"; die "12zx concorrenza: fallita."; }
printf '%s\n' "$conc_12zx"
summary "- $(printf '%s\n' "$conc_12zx" | tail -n 1)"
# VPM-022B: le helper private restano raggiunte dai wrapper service_role.
# La griglia esistente verifica ownership, TTL e cap; fallisce in SQL se non 32/32.
sommelier_log="$(mktemp)"
if ! "${PSQL[@]}" -At -F '|' -f "$TESTS/10b_sommelier_storico.sql" > "$sommelier_log" 2>&1; then
  cat "$sommelier_log"
  rm -f "$sommelier_log"
  die "10b storico Sommelier: regressione fallita."
fi
cat "$sommelier_log"
rm -f "$sommelier_log"
summary "- 10b storico Sommelier: 32/32"

# Vinea Partner Blocco A (migrazione 20261011150000): inviti monouso legati
# all'email (validi, scaduti, revocati, usati, replay), consegna dei dati,
# esiti admin con anti-autoapprovazione, marcatore dedicato legato alla riga,
# audit append-only, gate sul checkout dei Partner e invarianza di ruoli e
# margine privato. Fixture `.test`, ROLLBACK, prima delle 12g.
run_grid "12x Partner Blocco A" 12x_partner_program_blocco_a.sql 3

# Vinea Partner Blocco B (migrazione 20261011200000): vetrina pubblica solo per
# Partner attivi e a colonne chiuse, salvataggio solo dal titolare negli stati
# ammessi, media WebP nella propria cartella con policy di Storage provate a
# privilegi del chiamante, audit senza valori, specchio del gate e gate sulle
# proposte. Fixture `.test`, ROLLBACK.
run_grid "12y Partner Blocco B vetrina" 12y_partner_program_blocco_b_vetrina.sql 3

# Vinea Partner Blocco C, parte 1 (migrazione 20261012090000): N bottiglie
# identiche come N unita in una sola operazione atomica e idempotente, annate
# e formati non confusi, apertura/posizione/visibilita/analitica per unita,
# inventario commerciale del Partner separato e mai convertito, interruttori
# del filone spenti. Fixture `.test`, ROLLBACK.
run_grid "12z VP-C inventario e lotti" 12z_vp_c_inventario_lotti.sql 3

# Parte 2 (migrazione 20261012150000): annunci da piu bottiglie, vendite
# parziali, prenotazione, rilascio, scadenza, pagamento fallito, idempotenza,
# overselling, quantita con prenotazioni attive, proposte con quantita,
# cessione per unita, analitica senza duplicati, prodotti Partner che non si
# vendono. Fixture `.test`, ROLLBACK; l'interruttore multi-unita si accende
# solo dentro la transazione.
run_grid "12za VP-C annunci, prenotazioni e ordini" 12za_vp_c_annunci_allocazioni_ordini.sql 3

# Stessa famiglia, su sessioni PostgreSQL realmente separate: stessa chiave
# d'idempotenza da due connessioni (un solo lotto, un solo ordine), ultima
# bottiglia contesa da due compratori, due bottiglie contese da tre, riduzione
# della quantita durante un acquisto. Fixture committate `@conc-12z.test`,
# rimosse in trap anche in errore, residui 0.
conc_12z="$(E2E_DB_URL="$E2E_DB_URL" bash "$TESTS/12z_vp_c_concorrenza.sh")" \
  || { printf '%s\n' "$conc_12z"; die "12z concorrenza: fallita."; }
printf '%s\n' "$conc_12z"
summary "- $(printf '%s\n' "$conc_12z" | tail -n 1)"

# Blocco D (migrazione 20261012200000): configurazione per classe (privati 800
# bps, Partner 1500 bps), una formula, classe decisa dal database, preventivi
# autorevoli, fail-closed senza configurazione, gate di checkout, proposte e
# pubblicazione, congelamento e immutabilita delle condizioni economiche,
# sospensione, riattivazione e revoca. Fixture `.test`, ROLLBACK; gli
# interruttori si accendono solo dentro la transazione.
run_grid "12zb VP-D classi economiche" 12zb_vp_d_classi_economiche.sql 3

# Stessa famiglia su sessioni separate: sospensione e approvazione del Partner
# durante un acquisto, ultima bottiglia commerciale contesa. Fixture
# `@conc-12zb.test` committate e rimosse in trap, residui 0; vendita_partner
# acceso per la durata dello script, ripristinato e verificato in trap.
conc_12zb="$(E2E_DB_URL="$E2E_DB_URL" bash "$TESTS/12zb_vp_d_concorrenza.sh")" \
  || { printf '%s\n' "$conc_12zb"; die "12zb concorrenza: fallita."; }
printf '%s\n' "$conc_12zb"
summary "- $(printf '%s\n' "$conc_12zb" | tail -n 1)"

# Blocco E (migrazione 20261012230000): compatibilita formato-imballaggio,
# colli pieni di costo minimo, diagnosi delle configurazioni mancanti
# (fail-closed nello stato della produzione), preventivo unico per le quattro
# modalita, checkout con logistica congelata e addebitata fuori dalla
# commissione, vincolo differito, immutabilita, piano WP6B che conosce i
# colli, ordini da una bottiglia invariati. Configurazione logistica di prova
# (`12zc_vp_e_fixture_logistica.sql`, provider fittizi) solo nella
# transazione; ROLLBACK.
run_grid "12zc VP-E logistica multi-collo" 12zc_vp_e_logistica_multi_collo.sql 3

# Stessa famiglia su sessioni separate: ultime bottiglie contese con piu
# colli, stessa chiave da due sessioni, due acquisti che esauriscono
# l'annuncio, tariffa ritirata durante un acquisto. Configurazione di prova e
# fixture `@conc-12zc.test` committate e rimosse in trap, residui 0;
# ordini_multi_unita acceso per la durata dello script, ripristinato e
# verificato in trap.
conc_12zc="$(E2E_DB_URL="$E2E_DB_URL" bash "$TESTS/12zc_vp_e_concorrenza.sh")" \
  || { printf '%s\n' "$conc_12zc"; die "12zc concorrenza: fallita."; }
printf '%s\n' "$conc_12zc"
summary "- $(printf '%s\n' "$conc_12zc" | tail -n 1)"

# Blocco F (migrazione 20261012233000): registri di Paesi e valute con la
# serratura IT/EUR, Paese dell'utente separato dalla sede del venditore,
# origine e destinazione decise dal database e immutabili, gate su ordini,
# proposte, annunci, Partner e punti PUDO per qualunque scrittore, flusso
# italiano invariato. Fixture `.test` e configurazione logistica di prova;
# ROLLBACK.
run_grid "12zd VP-F predisposizione internazionale" 12zd_vp_f_predisposizione_internazionale.sql 3

# Fix economico (migrazione 20261012234500): copertura della fee di pagamento
# di riferimento su logistica e imballaggio 7c (formula unica estesa, un solo
# ceil, una sola quota fissa), congelata e coerente per ogni writer,
# preventivo uguale al checkout, metrica logistica per transazione separata
# dalla soglia storica, riconciliazione sull'intero addebito. Fixture `.test`
# e configurazione logistica di prova; ROLLBACK.
run_grid "12ze Fee di pagamento sulla logistica" 12ze_logistica_fee_pagamento.sql 3

# Sicurezza Partner (migrazione 20261013120000): attivo -> sospeso ->
# revocato, nessuna nuova vendita anche privata del revocato fino a
# riabilitazione admin o nuovo Partner approvato, sospensione amministrativa
# degli annunci e spegnimento di emergenza che non ferma gli ordini esistenti.
# Fixture `.test`; ROLLBACK.
run_grid "12zf Sicurezza Partner" 12zf_partner_sicurezza_revoca.sql 3

# Indirizzi e logistica pronta per API (migrazione 20261013160000): rubrica
# solo Italia e riservata, destinazione scelta prima del checkout, domicilio
# ordinabile, ritiro a domicilio e in sede (SEDE_*), congelamento immutabile,
# piano WP6B coerente, coda idempotente per gli adattatori senza chiamate.
# Fixture `.test` e configurazione logistica di prova; ROLLBACK.
run_grid "12zg Indirizzi e logistica API" 12zg_logistica_indirizzi_api.sql 3

# VPM-015A Accessori, fondazione Beta (migrazione 20261020120000): categorie
# a due livelli, schede dedicate separate dal vino, interruttore di visibilita
# nel database spento di default, bozze mai pubbliche, anteprima e porte
# riservate all'admin reale, Storage solo admin, nessuna colonna ne porta di
# transazione, catalogo non cancellabile. Fixture `.test` sintetiche; ROLLBACK.
run_grid "12zh Accessori fondazione Beta" 12zh_vpm_015a_accessori.sql 3

# VPM-015B1 Cantina Accessori personale (migrazione 20261021090000): inventario
# privato per utente, due interruttori nel database spenti di default con
# accensione riservata al rilascio, tassonomia leggibile con il catalogo spento,
# esposizione solo per scelta esplicita, proiezione pubblica a campi chiusi,
# bucket Storage privato per proprietario. Fixture `.test` sintetiche; ROLLBACK.
run_grid "12zi Cantina Accessori personale" 12zi_vpm_015b1_cantina_accessori.sql 3

# VPM-015B2 Annunci Accessori (migrazione 20261021150000): margini versionati
# per dominio e classe (accessori privato 10%, Partner 15%, vino invariato 8%/15%),
# formula e parametri di pagamento unici, nessuna vendita (stati bozza /
# in_revisione / ritirato, pubblicazione chiusa anche via RPC), quantita offerta
# <= posseduta per ogni writer, un annuncio aperto per accessorio, Partner
# attivo/sospeso/revocato esclusi dal percorso personale, categorie fail-closed,
# interruttore nel database spento di default. Fixture `.test` sintetiche; ROLLBACK.
run_grid "12zj Annunci Accessori" 12zj_vpm_015b2_annunci_accessori.sql 3

# Stessa famiglia su sessioni separate: annuncio vs riduzione della quantita,
# riduzione vs annuncio, due annunci sullo stesso accessorio, retry con lo stesso
# id, archiviazione vs annuncio (e viceversa). Fixture `@conc-12zj.test`
# committate e rimosse in trap, residui 0; gli interruttori si accendono solo per
# la durata dello script e il trap li ripristina e li verifica.
conc_12zj="$(E2E_DB_URL="$E2E_DB_URL" bash "$TESTS/12zj_vpm_015b2_concorrenza.sh")" \
  || { printf '%s\n' "$conc_12zj"; die "12zj concorrenza: fallita."; }
printf '%s\n' "$conc_12zj"
summary "- $(printf '%s\n' "$conc_12zj" | tail -n 1)"

# VPM-015B3 Pubblicazione automatica e moderazione degli annunci Accessori
# (migrazione 20261022091000): interruttore di pubblicazione spento di default con
# accensione riservata al ruolo accessori_release (anche per i writer
# privilegiati), categorie pubblicabili separate da `vendibile` (nessun backfill,
# fail-closed), pubblicazione senza approvazione preventiva con tutti i requisiti
# nella guardia, snapshot pubblico separato dalla Cantina, letture e firme Storage
# solo per annunci visibili, segnalazioni e provvedimenti sul sistema di
# moderazione esistente, nessuna ripubblicazione autonoma dopo un oscuramento,
# nessun percorso d'acquisto. Fixture `.test` sintetiche; ROLLBACK.
run_grid "12zk Pubblicazione Accessori e moderazione" 12zk_vpm_015b3_pubblicazione_accessori.sql 3

# VPM-015QA/M1: l'accessorio il cui annuncio e oscurato o rimosso non resta nella
# Cantina pubblica ne con le foto firmabili. Transazione chiusa da ROLLBACK.
run_grid "12zl Cantina pubblica e annuncio oscurato" 12zl_vpm_015qa_m1_cantina_moderazione.sql 3

# Stessa famiglia su sessioni separate: due pubblicazioni dello stesso annuncio,
# oscuramento vs pubblicazione, aggiornamento vs oscuramento, doppio oscuramento,
# archiviazione e riduzione di quantita vs pubblicazione. Fixture
# `@conc-12zk.test` committate e rimosse in trap, residui 0; interruttori e
# approvazioni di categoria valgono solo per la durata dello script.
conc_12zk="$(E2E_DB_URL="$E2E_DB_URL" bash "$TESTS/12zk_vpm_015b3_concorrenza.sh")" \
  || { printf '%s\n' "$conc_12zk"; die "12zk concorrenza: fallita."; }
printf '%s\n' "$conc_12zk"
summary "- $(printf '%s\n' "$conc_12zk" | tail -n 1)"

# VPM-015B4 — logistica Accessori: interruttore spento e riservato al rilascio,
# fail-closed su servizio, tariffa, peso, misure, fragilita, rotta e colli,
# accessorio singolo, quantita multiple, multi-collo, assicurazione solo se
# contrattualmente prevista, separazione di prezzo, commissione, pagamento e
# logistica, preventivo congelato (scadenza, impronta, uso unico, immutabilita),
# manipolazioni, privilegi, versionamento, nessun ordine ne tariffa delle
# bottiglie toccata. Fixture .test e servizi di prova sintetici; ROLLBACK.
run_grid "12zm Logistica Accessori" 12zm_vpm_015b4_logistica_accessori.sql 3

# Stessa logistica su sessioni separate: due congelamenti dello stesso acquirente,
# due consumi dello stesso preventivo, aggiornamento del prezzo durante un
# congelamento. Fixture `@conc-12zm.test`, servizio e tariffa di PROVA (provider
# `conc_b4`) committati e rimossi in trap, residui 0; interruttori ripristinati.
conc_12zm="$(E2E_DB_URL="$E2E_DB_URL" bash "$TESTS/12zm_vpm_015b4_concorrenza.sh")" \
  || { printf '%s\n' "$conc_12zm"; die "12zm concorrenza: fallita."; }
printf '%s\n' "$conc_12zm"
summary "- $(printf '%s\n' "$conc_12zm" | tail -n 1)"

# VPM-015B5A — checkout Accessori e inventario transazionale: interruttore
# spento e riservato al rilascio, prenotazione derivata (nessuna sottrazione
# anticipata), vendita applicata una sola volta, scadenza e annullamento,
# retry e doppio click, ultima unita, venditore sospeso, annuncio oscurato,
# preventivo non disponibile, alterazioni, RLS e ruoli, nessuna quantita
# negativa ne ordine duplicato, vino invariato. Fixture .test sintetiche; ROLLBACK.
run_grid "12zn Checkout Accessori" 12zn_vpm_015b5a_checkout_accessori.sql 3

# Lo stesso checkout su sessioni separate con barriera: ultima unita contesa,
# doppio click, due preventivi dello stesso acquirente, overbooking, pagamento
# contro annullamento e contro riduzione del venditore. Fixture
# `@conc-12zn.test`, servizio e tariffa di PROVA (provider `conc_b5a`)
# committati e rimossi in trap, residui 0; interruttori ripristinati.
conc_12zn="$(E2E_DB_URL="$E2E_DB_URL" bash "$TESTS/12zn_vpm_015b5a_concorrenza.sh")" \
  || { printf '%s\n' "$conc_12zn"; die "12zn concorrenza: fallita."; }
printf '%s\n' "$conc_12zn"
summary "- $(printf '%s\n' "$conc_12zn" | tail -n 1)"

# VPM-015B5B — pagamenti Accessori sul sistema pagamenti esistente: apertura
# idempotente e riserva rinnovata una volta, un solo intento, eventi firmati
# deduplicati/fuori ordine/divergenti, dominio vino scambiato, pagamento fallito,
# scaduto, dopo oscuramento o annullo (rimborso dovuto), vendita applicata una
# volta, gate, privilegi, nessun payout, vino invariato. Eventi di PROVA; ROLLBACK.
run_grid "12zo Pagamenti Accessori" 12zo_vpm_015b5b_pagamenti_accessori.sql 3

# Gli stessi pagamenti su sessioni separate con barriera: stesso evento due
# volte, due eventi diversi, incasso contro annullamento, due aperture. Fixture
# `@conc-12zo.test`, servizio e tariffa di PROVA (provider `conc_b5b`)
# committati e rimossi in trap, residui 0; interruttori ripristinati.
conc_12zo="$(E2E_DB_URL="$E2E_DB_URL" bash "$TESTS/12zo_vpm_015b5b_concorrenza.sh")" \
  || { printf '%s\n' "$conc_12zo"; die "12zo concorrenza: fallita."; }
printf '%s\n' "$conc_12zo"
summary "- $(printf '%s\n' "$conc_12zo" | tail -n 1)"

# VPM-015B5C — rimborsi riconciliati, contestazioni, ricavi e resi.
# Solo payload sintetici nella transazione con ROLLBACK: nessun fornitore reale.
run_grid "12zp Postvendita Accessori" 12zp_vpm_015b5c_postvendita_accessori.sql 3

# Prova NEGATIVA della guardia di identità (VPM-015C): senza nonce, con un nonce
# sbagliato e con il nonce giusto ma marcatore assente nel database, 12zp deve
# rifiutarsi (uscita 3) prima di toccare qualunque dato. Una guardia che non
# rifiuta qui è rotta: il gate fallisce.
guard_rc() { local rc=0; "$@" >/dev/null 2>&1 || rc=$?; printf '%s' "$rc"; }
neg_senza="$(guard_rc env -u E2E_STACK_NONCE E2E_DB_URL="$E2E_DB_URL" bash "$TESTS/12zp_vpm_015b5c_concorrenza.sh")"
neg_errato="$(guard_rc env E2E_STACK_NONCE=00000000000000000000000000000000 E2E_DB_URL="$E2E_DB_URL" bash "$TESTS/12zp_vpm_015b5c_concorrenza.sh")"
stack_marca reset
neg_assente="$(guard_rc env E2E_STACK_NONCE="$E2E_STACK_NONCE" E2E_DB_URL="$E2E_DB_URL" bash "$TESTS/12zp_vpm_015b5c_concorrenza.sh")"
stack_marca set >/dev/null
neg_query="$(guard_rc env E2E_STACK_NONCE="$E2E_STACK_NONCE" E2E_DB_URL="${E2E_DB_URL}?host=db.example.invalid" bash "$TESTS/12zp_vpm_015b5c_concorrenza.sh")"
[ "$neg_senza$neg_errato$neg_assente$neg_query" = "3333" ] \
  || die "Guardia 12zp: la prova negativa non rifiuta (uscite: $neg_senza $neg_errato $neg_assente $neg_query)." 5
summary "- Guardia 12zp (identità dello stack): prova negativa 4/4 (senza nonce, nonce errato, marcatore assente, URL con ?host=)"

# Otto contese su sessioni reali: rimborsi, webhook contro rilascio,
# contestazioni ai due lati della finestra, retry e storno dopo accredito.
# Fixture isolate rimosse in trap; nessun flag modificato, nessun provider.
conc_12zp="$(E2E_DB_URL="$E2E_DB_URL" bash "$TESTS/12zp_vpm_015b5c_concorrenza.sh")" \
  || { printf '%s\n' "$conc_12zp"; die "12zp concorrenza: fallita."; }
printf '%s\n' "$conc_12zp"
summary "- $(printf '%s\n' "$conc_12zp" | tail -n 1)"
# Recovery regressions: signed per-refund evidence and bounded retry/release.
# NON VERIFICATO until this ephemeral loopback gate executes successfully.
run_grid "12zq Riconciliazione e code Accessori" 12zq_vpm_015b5c_riconciliazione_code.sql 3

# VPM-015C — Accessori nuovi dei Partner: scorte commerciali, classe per
# articolo, margine 15%, checkout, sospensione e revoca. Transazione con ROLLBACK.
run_grid "12zr Accessori Partner" 12zr_vpm_015c_accessori_partner.sql 3
# WI-001B: staging privato del catalogo enologico (schema catalog). Transazione chiusa da ROLLBACK,
# dati sintetici, nessun accesso a database remoti.
run_grid "12zs Catalogo enologico staging" 12zs_wi_001b_catalog_staging.sql 3
# WI-001C: catalogo canonico (produttori, vini LWIN-7, annate, formati, alias, claim, duplicati, collegamenti).
# Transazione chiusa da ROLLBACK, dati sintetici; promozione LWIN disattivata di default.
run_grid "12zy Catalogo enologico canonico" 12zy_wi_001c_canonical_catalog.sql 3
# WI-001C-FIX-01: audit del login dell'importatore (grafo transitivo delle appartenenze, grant diretti, proprieta) su ruoli reali
# creati nella transazione; il testo della query e identico a LOGIN_AUDIT_SQL (tools/wine-catalog/lib/cloud-guards.mjs).
run_grid "12zz Audit del login dell'importatore" 12zz_wi_001c_fix01_login_audit.sql 3
# WI-EXECUTION-09: geografia internazionale (paese+regione, alias, chiave composita) e bottiglia sconosciuta nella Cantina personale.
# Transazione chiusa da ROLLBACK, utenti `.test` e dati sintetici; nessun accesso a database remoti.
run_grid "12zzza Geografia internazionale e bottiglia sconosciuta" 12zzza_wi_execution_09_geografia.sql 3
# WI-EXECUTION-12 / Fase B (12zzzb): curatela della provenienza delle schede utente condivise (porta admin, traccia, consenso, annunci intatti).
run_grid "12zzzb Curatela della provenienza delle schede utente" 12zzzb_wi_execution_12_curatela_provenienza.sql 3
# WI-001C-FIX-01 (D-3): serializzazione delle fusioni su DUE sessioni reali (barriera su pg_locks, nessuna fixture committata).
conc_12zzf="$(E2E_DB_URL="$E2E_DB_URL" bash "$TESTS/12zz_wi_001c_fix01_concorrenza.sh")" \
  || { printf '%s\n' "$conc_12zzf"; die "12zz concorrenza fusioni: fallita."; }
printf '%s\n' "$conc_12zzf"
summary "- $(printf '%s\n' "$conc_12zzf" | tail -n 1)"

# VPM-015QA-FINAL-A — annullamento contro pagamento aperto (apertura, processing,
# failed/expired, incasso tardivo, replay) e ULTIMA unita del Partner contesa da
# due acquirenti su sessioni PostgreSQL reali; sospensione/revoca durante la
# vendita, aliquote e vino invariati. Stessa guardia di identita di 12zp (nonce
# gia esportato), fixture `@conc-12zs.test` rimosse in trap EXIT, residui = 0.
conc_12zs="$(E2E_DB_URL="$E2E_DB_URL" bash "$TESTS/12zs_vpm_qa_final_a_concorrenza.sh")"   || { printf '%s
' "$conc_12zs"; die "12zs concorrenza: fallita."; }
printf '%s
' "$conc_12zs"
summary "- $(printf '%s
' "$conc_12zs" | tail -n 1)"

# VPM-015QA-FINAL-B1 — PaymentIntent orfani: annullo tra apertura e collegamento, decisione
# collegato/aperto/orfano sotto lock, esito dell'annullo (anche incerto), incasso su intento
# registrato o mai registrato (webhook firmato), importo/valuta/ordine divergenti, checkout
# spento, privilegi. Stessa guardia di identita di 12zs, fixture `@conc-12zt.test`, residui = 0.
conc_12zt="$(E2E_DB_URL="$E2E_DB_URL" bash "$TESTS/12zt_vpm_qa_final_b1_intenti_orfani.sh")"   || { printf '%s
' "$conc_12zt"; die "12zt concorrenza: fallita."; }
printf '%s
' "$conc_12zt"
summary "- $(printf '%s
' "$conc_12zt" | tail -n 1)"

# Fase 7c — ciclo post-pagamento, contestazione, recensione e imballaggio. E la
# griglia che la WP3 ha dovuto riscrivere: da adesso la spedizione passa dal
# cancello di preparazione, quindi il suo caso 9 registra una prova reale. Una
# regressione qui non la vedrebbe la 12m, che prova il cancello e non il ciclo
# attorno, ed e il motivo per cui smette di essere una prova solo manuale.
#
# Forma diversa dalle altre: la colonna dell'esito e testuale ('PASSA') e il
# verdetto in coda solleva da se, quindi non passa da run_grid. I casi hanno
# cinque colonne, il riepilogo finale tre: e cosi che si distinguono i due
# insiemi di risultati. Dopo le griglie in ROLLBACK perche questa committa, e
# prima delle fixture 12g perche i suoi utenti `@example.invalid` nascono e
# muoiono dentro il blocco, in entrambi i rami.
#
# La coda della griglia solleva da se quando un caso non passa, e con
# ON_ERROR_STOP `psql` esce 3: l'uscita va raccolta comunque, altrimenti
# `set -e` chiude qui e l'elenco dei casi — stampato prima del verdetto — non
# arriva mai al log. Un caso fallito porta con se atteso e dettaglio.
rc_7c=0
esiti_7c="$("${PSQL[@]}" -At -F $'\x1f' -f "$TESTS/7c_consegna_imballaggio.sql")" || rc_7c=$?
printf '%s\n' "$esiti_7c" \
  | awk -F $'\x1f' '
      NF < 5 { next }
      $2 == "PASSA" { printf "PASS %s %s\n", $1, $3; next }
      { printf "FAIL %s %s :: atteso %s :: %s\n", $1, $3, $4, $5 }'
riepilogo_7c="$(printf '%s\n' "$esiti_7c" | awk -F $'\x1f' 'NF == 3 { r = $0 } END { print r }')"
passa_7c="$(printf '%s' "$riepilogo_7c" | cut -d $'\x1f' -f1)"
totale_7c="$(printf '%s' "$riepilogo_7c" | cut -d $'\x1f' -f3)"
echo "7c consegna e imballaggio: $passa_7c/$totale_7c"
summary "- 7c consegna e imballaggio: $passa_7c/$totale_7c"
[ -n "$totale_7c" ] && [ "$passa_7c" = "$totale_7c" ] \
  || die "7c consegna e imballaggio: $passa_7c/$totale_7c."
[ "$rc_7c" = "0" ] || die "7c consegna e imballaggio: psql uscito $rc_7c."

# Price Intelligence 1A: come la 7c committa e si ripulisce da se, quindi prima delle fixture 12g. I casi hanno quattro
# colonne, il riepilogo tre e i contatori dei residui sei: cosi si distinguono i tre insiemi di risultati.
esiti_pi1a="$("${PSQL[@]}" -At -F $'\x1f' -f "$TESTS/price_intelligence_1a.sql")" \
  || die "price_intelligence_1a: psql non riuscito."
printf '%s\n' "$esiti_pi1a" \
  | awk -F $'\x1f' '
      NF != 4 { next }
      $3 == "PASSA" { printf "PASS %s %s\n", $1, $2; next }
      { printf "FAIL %s %s :: %s\n", $1, $2, $4 }'
riepilogo_pi1a="$(printf '%s\n' "$esiti_pi1a" | awk -F $'\x1f' 'NF == 3 { print $1 "/" $3 }')"
residui_pi1a="$(printf '%s\n' "$esiti_pi1a" | awk -F $'\x1f' 'NF == 6 { print $1 + $2 + $3 + $4 + $5 + $6 }')"
echo "price_intelligence_1a: $riepilogo_pi1a, residui $residui_pi1a"
summary "- price_intelligence_1a: $riepilogo_pi1a, residui $residui_pi1a"
[ "$riepilogo_pi1a" = "32/32" ] || die "price_intelligence_1a: $riepilogo_pi1a."
[ "$residui_pi1a" = "0" ] || die "price_intelligence_1a: residui $residui_pi1a."

# 12f solleva un'eccezione al primo diniego mancato; l'ultima riga e il
# controllo sul limite della nota di decisione.
denials="$("${PSQL[@]}" -At -f "$TESTS/12f_club_dispute_role_denials.sql" | tail -n 1)" \
  || die "12f dinieghi di ruolo: un diniego atteso non e avvenuto."
[ "$denials" = "t" ] || die "12f dinieghi di ruolo: controllo finale '$denials'."
echo "12f dinieghi di ruolo: PASS"
summary "- 12f dinieghi di ruolo: PASS"

# --- prova REST MFA del delegato (12h) ---------------------------------------
# Token reali di GoTrue (aal1 dopo la password, aal2 dopo TOTP) attraverso
# PostgREST. Utenti propri `@mfa-12h.test`, rimossi subito dopo: la fixture
# 12g richiede un database senza altri utenti.

MFA_PASSWORD="$(openssl rand -hex 24)"
if [ -n "${GITHUB_ACTIONS:-}" ]; then
  echo "::add-mask::$MFA_PASSWORD"
fi
readonly MFA_DELEGATE="12ab1000-0000-4000-8000-000000000001"

sed "s/'__E2E_PASSWORD__'/:'e2e_password'/" "$TESTS/12h_delegate_mfa_fixture.sql" \
  | "${PSQL[@]}" -At -F ' ' -v e2e_password="$MFA_PASSWORD" -f - \
  | tail -n 1 | { read -r utenti ruoli
      echo "Fixture MFA: utenti=$utenti ruoli=$ruoli"
      [ "$utenti $ruoli" = "2 1" ] || exit 1; } \
  || die "Fixture 12h MFA non creata come atteso."

mfa_log="$(mktemp)"
set +e
E2E_SUPABASE_URL="$E2E_SUPABASE_URL" E2E_ANON_KEY="$E2E_ANON_KEY" E2E_PASSWORD="$MFA_PASSWORD" \
  node "$TESTS/12h_delegate_mfa_e2e.mjs" | tee "$mfa_log"
mfa_rc=${PIPESTATUS[0]}
set -e
mfa_last="$(tail -n 1 "$mfa_log")"
rm -f "$mfa_log"
mfa_passed="$(printf '%s' "$mfa_last" | sed -nE 's/.*"passed":([0-9]+).*/\1/p')"
mfa_total="$(printf '%s' "$mfa_last" | sed -nE 's/.*"total":([0-9]+).*/\1/p')"

# Audit: esattamente publish, edit e withdraw del delegato in aal2; nessuna
# riga dai tentativi aal1.
mfa_audit="$(sql "select count(*) || ' ' || count(*) filter (where not active)
  from public.incident_notice_events where actor_id = '$MFA_DELEGATE'")"
mfa_residui="$("${PSQL[@]}" -At -F ' ' -f "$TESTS/12h_delegate_mfa_cleanup.sql" | tail -n 1)" \
  || die "Pulizia 12h MFA fallita."
echo "12h MFA REST: ${mfa_passed:-?}/${mfa_total:-?}; audit delegato (eventi ritiri): $mfa_audit; residui: $mfa_residui"
summary "- 12h MFA REST (GoTrue + PostgREST): ${mfa_passed:-?}/${mfa_total:-?}, audit \`$mfa_audit\`, residui \`$mfa_residui\`"
[ "$mfa_rc" = "0" ] && [ -n "$mfa_total" ] && [ "$mfa_passed" = "$mfa_total" ] \
  || die "12h MFA REST: ${mfa_passed:-?}/${mfa_total:-?} (uscita $mfa_rc)."
[ "$mfa_audit" = "3 1" ] || die "12h MFA: audit del delegato '$mfa_audit', atteso '3 1'."
[ "$mfa_residui" = "0 0 0 0 0 0" ] || die "12h MFA: residui dopo la pulizia '$mfa_residui'."

# --- prova REST e Storage della pubblicazione Accessori (12zk) -----------------
# Token reali di GoTrue, porte reali di PostgREST e firme reali di Storage:
# pubblicazione automatica, vetrina anonima, segnalazione, oscuramento
# immediato sulle nuove letture e firme, ripristino, interruttore. Misura anche
# il limite di revoca documentato (una URL gia firmata vale fino a scadenza).
# Utenti propri `@e2e-12zk.test`, interruttori e approvazioni riportati allo
# stato iniziale subito dopo: la fixture 12g richiede un database senza altri
# utenti.

ACC_PASSWORD="$(openssl rand -hex 24)"
if [ -n "${GITHUB_ACTIONS:-}" ]; then
  echo "::add-mask::$ACC_PASSWORD"
fi

sed "s/'__E2E_PASSWORD__'/:'e2e_password'/" "$TESTS/12zk_vpm_015b3_e2e_fixture.sql" \
  | "${PSQL[@]}" -At -F ' ' -v e2e_password="$ACC_PASSWORD" -f - \
  | tail -n 1 | { read -r utenti profili ruoli
      echo "Fixture Accessori E2E: utenti=$utenti profili=$profili ruoli=$ruoli"
      [ "$utenti $profili $ruoli" = "5 5 3" ] || exit 1; } \
  || die "Fixture 12zk E2E non creata come atteso."

acc_log="$(mktemp)"
set +e
E2E_SUPABASE_URL="$E2E_SUPABASE_URL" E2E_ANON_KEY="$E2E_ANON_KEY" E2E_PASSWORD="$ACC_PASSWORD" \
  node "$TESTS/12zk_vpm_015b3_e2e.mjs" | tee "$acc_log"
acc_rc=${PIPESTATUS[0]}
set -e
acc_last="$(tail -n 1 "$acc_log")"
rm -f "$acc_log"
acc_passed="$(printf '%s' "$acc_last" | sed -nE 's/.*"passed":([0-9]+).*/\1/p')"
acc_total="$(printf '%s' "$acc_last" | sed -nE 's/.*"total":([0-9]+).*/\1/p')"

acc_residui="$("${PSQL[@]}" -At -F ' ' -f "$TESTS/12zk_vpm_015b3_e2e_cleanup.sql" | tail -n 1)" \
  || die "Pulizia 12zk E2E fallita."
echo "12zk Accessori REST/Storage: ${acc_passed:-?}/${acc_total:-?}; residui e interruttori: $acc_residui"
summary "- 12zk Accessori REST/Storage (GoTrue + PostgREST + Storage): ${acc_passed:-?}/${acc_total:-?}, residui \`$acc_residui\`"
[ "$acc_rc" = "0" ] && [ -n "$acc_total" ] && [ "$acc_passed" = "$acc_total" ] \
  || die "12zk Accessori REST/Storage: ${acc_passed:-?}/${acc_total:-?} (uscita $acc_rc)."
[ "$acc_residui" = "0 0 0 0 0 0 0 0 0 false false false" ] \
  || die "12zk Accessori E2E: residui o interruttori dopo la pulizia '$acc_residui'."

# --- fixture e E2E completo --------------------------------------------------

E2E_PASSWORD="$(openssl rand -hex 24)"
if [ -n "${GITHUB_ACTIONS:-}" ]; then
  echo "::add-mask::$E2E_PASSWORD"
fi

# Il segnaposto diventa una variabile psql: la password non tocca il disco.
sed "s/'__E2E_PASSWORD__'/:'e2e_password'/" "$TESTS/12g_club_dispute_e2e_fixtures.sql" \
  | "${PSQL[@]}" -At -F ' ' -v e2e_password="$E2E_PASSWORD" -f - \
  | tail -n 1 | { read -r utenti profili ordini pratiche
      echo "Fixture: utenti=$utenti profili=$profili ordini=$ordini pratiche=$pratiche"
      [ "$utenti $profili $ordini $pratiche" = "10 10 4 1" ] || exit 1; } \
  || die "Fixture 12g non creata come atteso."

readonly MONEY_TABLES="payments payouts balance_accounts balance_movimenti balance_reservations balance_withdrawals payment_provider_events"
money_rows() {
  local t q=""
  for t in $MONEY_TABLES; do
    q="${q:+$q || ' ' || }(select count(*) from public.$t)::text"
  done
  sql "select $q"
}
amounts_hash() {
  sql "select md5(string_agg(concat_ws(':', id, prezzo_cents, commissione_cents), ',' order by id))
       from public.orders where id::text like '12ee4000-%'"
}
state_hash() {
  sql "select md5(string_agg(concat_ws(':', id, stato, payout_stato, prezzo_cents, commissione_cents), ',' order by id))
       from public.orders where id::text like '12ee4000-%'"
}

money_before="$(money_rows)"
amounts_before="$(amounts_hash)"

total_checks=0
run_phase() {
  local phase=$1 log last passed total
  log="$(mktemp)"
  set +e
  E2E_SUPABASE_URL="$E2E_SUPABASE_URL" E2E_ANON_KEY="$E2E_ANON_KEY" E2E_PASSWORD="$E2E_PASSWORD" \
    E2E_PHASE="$phase" E2E_REQUIRE_LOOPBACK=true \
    node "$TESTS/12g_club_dispute_e2e.mjs" | tee "$log"
  local rc=${PIPESTATUS[0]}
  set -e
  last="$(tail -n 1 "$log")"
  rm -f "$log"
  passed="$(printf '%s' "$last" | sed -nE 's/.*"passed":([0-9]+).*/\1/p')"
  total="$(printf '%s' "$last" | sed -nE 's/.*"total":([0-9]+).*/\1/p')"
  summary "- E2E fase \`$phase\`: ${passed:-?}/${total:-?}"
  [ "$rc" = "0" ] && [ -n "$total" ] && [ "$passed" = "$total" ] || die "E2E fase $phase: ${passed:-?}/${total:-?} (uscita $rc)."
  total_checks=$((total_checks + total))
}

run_phase club
run_phase dispute-open
state_before_decisions="$(state_hash)"
run_phase dispute-decide
state_after_decisions="$(state_hash)"

# --- nessun movimento economico ---------------------------------------------

money_after="$(money_rows)"
amounts_after="$(amounts_hash)"
[ "$amounts_before" = "$amounts_after" ] || die "Importi degli ordini fixture cambiati."
[ "$state_before_decisions" = "$state_after_decisions" ] || die "Le decisioni hanno cambiato stato o importi degli ordini."
[ "$money_before" = "$money_after" ] || die "Righe economiche cambiate: prima '$money_before', dopo '$money_after'."
for n in $money_after; do
  [ "$n" = "0" ] || die "Righe economiche presenti: '$money_after' ($MONEY_TABLES)."
done
echo "Movimenti economici: nessuno (importi e stato ordini invariati, zero righe in $MONEY_TABLES)."
summary "- Movimenti economici: nessuno"
summary "- E2E totale: $total_checks controlli superati"
echo "Gate 12g: PASS ($total_checks controlli E2E)."
