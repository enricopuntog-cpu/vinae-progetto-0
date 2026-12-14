# Router del contesto durevole Vinea

Ultimo aggiornamento del router: **5 dicembre 2026**.

Questa cartella conserva memoria strutturale e storia datata. Non è il bootstrap
obbligatorio e non sostituisce le fonti vive.

## Lettura obbligatoria a inizio sessione

Fuori da questa cartella:

1. [`../CLAUDE.md`](../CLAUDE.md) — costituzione operativa corrente;
2. [`../CHANGES.log`](../CHANGES.log) — stato e handoff corrente;
3. stato Git del branch/worktree.

[`../AGENTS.md`](../AGENTS.md) è solo il router minimo che porta a quei file.
Non contiene una seconda costituzione.

## Lettura su richiesta

Aprire soltanto ciò che serve al task:

- **Wine Intelligence, WI-EXECUTION-01 (5 dicembre 2026)**: popolamento non eseguito (passi del founder mancanti); ricerca canonica corretta sul ramo `claude/wi-execution-01`, non distribuita ([`PROMOZIONE_CANONICA_RUNBOOK.md`](../docs/wine-intelligence/PROMOZIONE_CANONICA_RUNBOOK.md) §6); candidato Railway per il worker in [`COMPANY_BRAIN.md`](../docs/COMPANY_BRAIN.md) §3.2. Lezioni durevoli: oltre `join_collapse_limit` un `in (sottoquery)` non raggiunge più la tabella di base; un banco che riporta i tempi senza asserirli non ferma una regressione (si asseriscono le righe lette, con controllo positivo); con draining 0 un host manda SIGKILL e il lease resta occupato.
- **WI-EXECUTION-09 (6 dicembre 2026)**: geografia internazionale Paese → Regione vinicola e bottiglia sconosciuta, sul ramo `claude/wi-execution-09-geografia` (non mergiato; ledger atteso 173). Modello, copertura, alias e residui in [`WI_EXECUTION_09_GEOGRAFIA.md`](../docs/wine-intelligence/WI_EXECUTION_09_GEOGRAFIA.md). Lezioni: una regola di coerenza tra due colonne come CHECK rompe le fixture a replica role, meglio un trigger; un conteggio Playwright subito dopo una tendina Radix vede la pagina `aria-hidden` (si aspetta il pulsante); una scheda a tripletta unica "occupata" da un record incompleto va completata NULL→valore, non lasciata; un `$` in una stringa di sostituzione JS diventa `# Router del contesto durevole Vinea

Ultimo aggiornamento del router: **5 dicembre 2026**.

Questa cartella conserva memoria strutturale e storia datata. Non è il bootstrap
obbligatorio e non sostituisce le fonti vive.

## Lettura obbligatoria a inizio sessione

Fuori da questa cartella:

1. [`../CLAUDE.md`](../CLAUDE.md) — costituzione operativa corrente;
2. [`../CHANGES.log`](../CHANGES.log) — stato e handoff corrente;
3. stato Git del branch/worktree.

[`../AGENTS.md`](../AGENTS.md) è solo il router minimo che porta a quei file.
Non contiene una seconda costituzione.

## Lettura su richiesta

Aprire soltanto ciò che serve al task:

- **Wine Intelligence, WI-EXECUTION-01 (5 dicembre 2026)**: popolamento non eseguito (passi del founder mancanti); ricerca canonica corretta sul ramo `claude/wi-execution-01`, non distribuita ([`PROMOZIONE_CANONICA_RUNBOOK.md`](../docs/wine-intelligence/PROMOZIONE_CANONICA_RUNBOOK.md) §6); candidato Railway per il worker in [`COMPANY_BRAIN.md`](../docs/COMPANY_BRAIN.md) §3.2. Lezioni durevoli: oltre `join_collapse_limit` un `in (sottoquery)` non raggiunge più la tabella di base; un banco che riporta i tempi senza asserirli non ferma una regressione (si asseriscono le righe lette, con controllo positivo); con draining 0 un host manda SIGKILL e il lease resta occupato.
.
- **WI-EXECUTION-17 (9 dicembre 2026)**: catalogo vivo — copertura degli snapshot (uno snapshot parziale non ritira mai per assenza), matching internazionale attendibile (la conferma LWIN richiede produttore, nome del vino e paese coerenti), arricchimento dalla fonte al canonico con evidenza legata alla revisione, riconoscimento dei prodotti commerciali (solo candidati per il curatore), ricerca per caratteristiche con annata, non millesimato, formato e denominazione sullo stesso motore di WI-14, ciclo locale del Company Brain con il worker reale e piano di campionamento delle fonti; sul ramo `feat/wi-execution-17-living-catalog`; **nessuna fonte registrata e nessun dato in Production**; stato in `CHANGES.log`, verdetti per fase, misure e limiti in `docs/wine-intelligence/WI_EXECUTION_17_LIVING_CATALOG.md`. Lezioni durevoli: l'assenza di un record in uno snapshot non è un documento di ritiro se lo snapshot non è dichiarato completo; una «conferma» che controlla solo il produttore è una conferma sbagliata (156 su 958 lo erano); un nome di prodotto commerciale non è un'identità; un vitigno non si deduce dal nome (manca il campo e la decodifica del titolare); `GRANT … TO CURRENT_USER` manda in crash il PostgreSQL locale di prova.
- **WI-DATA-03 (14 dicembre 2026), canale di acquisizione dei produttori**: CSV (virgola o `;`) e XLSX di una cantina nel percorso ordinario di acquisizione, con profilo, liberatoria e fonte autorizzata; fino al banco locale, nessuna migration, nessun percorso verso Production; ordine delle consegne protetto, correzione locale della gradazione da portare in migration prima di dati reali ([`WI_DATA_03_CANALE_PRODUTTORI.md`](../docs/wine-intelligence/WI_DATA_03_CANALE_PRODUTTORI.md))
- **WI-DATA-02 (11 dicembre 2026), rivalidazione indipendente e prova del ciclo di arricchimento**: la promozione LWIN è rivalidata da un revisore Opus indipendente (PASS su `154c8cb`, CI 112/0; F-06/F-08b/F-08c e DATA READY non superati); pilota reale a 0 fonti ammesse per diritti non verificabili, con il canale CSV del produttore pronto (`tools/wine-catalog/acquisition/adapters/partner-csv.mjs`); ciclo Living Catalog dimostrato sul banco con fonte sintetica (SIMULATO); analisi delle 12.708 coppie duplicate con regole proposte e campione riletto. Dettaglio e numeri: `docs/wine-intelligence/WI_DATA_02_ARRICCHIMENTO_E_RIVALIDAZIONE.md`. L'handoff LEG/MKT e le richieste a Liv-ex/ELID sono in un documento riservato non versionato.
- **WI-DATA-01 (11 dicembre 2026), popolamento locale con il file LWIN reale e qualificazione delle fonti**: la procedura di promozione `00`–`05` rieseguita a ledger 199 sul file reale (hash identico a quello importato in Production), esito identico allo storico (159.614 vini, 27.410 produttori, 4.206 alias, 0 divergenze); completezza misurata del catalogo (vitigni, annate, formati, GTIN, schede, prezzi a zero), Data Quality locale, contributo incrementale di ELID e BC e scenari di espansione. Production invariata. Misure e limiti in `docs/wine-intelligence/WI_DATA_01_POPOLAMENTO_E_FONTI.md`; la variante «file reale» di `banco.sh` (`LWIN_FILE`) è solo locale. Valutazioni per fonte e scenari completi: cartella riservata `docs/wine-intelligence/data-acquisition/` (esclusa da Git).
- **WI-ACTIVATION-02 (10 dicembre 2026), completamento operativo**: scheduler, Sentinel e osservatore attivi; prova di assenza superata (down 20:10, ripresa 20:31 ora italiana); primo giro Data Quality `--max 1` completato e agente subito richiuso; correzioni Railway del CTO registrate; catalogo reale ancora vuoto, DATA READY sospesa. Esito in [`WI_ACTIVATION_02_ESITO.md`](../docs/wine-intelligence/WI_ACTIVATION_02_ESITO.md); lezione durevole: il vincolo `tasks_requires_approval` impone `requires_approval = true` a ogni task (riguarda l'esito, non la presa in carico) e, con catalogo senza rilievi, `enqueue_quality_scan` non accoda nulla.
- **WI-ACTIVATION-01 (10 dicembre 2026), preflight di attivazione**: sequenza unica BUILD → OPERATIONAL READY/DATA READY in `docs/wine-intelligence/WI_ACTIVATION_01_SEQUENZA.md` (decisioni D1–D6, operazioni delegabili e riservate, costi, gate DATA READY, dipendenze circolari, QA browser residua); corregge `WI_EXECUTION_19_FIRST_WORKER_ACTIVATION.md` e `WI_EXECUTION_19_ABSENCE_CONTROL.md`. Nulla acceso né speso.
- **WI-EXECUTION-19 (10 dicembre 2026), chiusura della fase BUILD**: ultimi gate di integrità del Living Catalog (sostegno delle varianti dal contenuto corrente del record, arricchimenti dopo la decisione, composizioni discordanti, scritture su `attribute_claims` solo da porte validate), vitigni nel frontend (dizionario unico lato server, `p_vitigno`, scheda e contesto del Sommelier), Sommelier economia-v1 con due interruttori spenti per difetto e consenso al costo che non torna al modello, filtro per vitigno misurato e corretto (51 s → 54 ms a 200.000 vini sintetici), controllo di assenza esterno raccomandato e sequenza del primo worker. Quattro migration additive (`20261224100000`–`20261224130000`, ledger atteso 199), impronta LWIN e digest invariati, tutto spento. Dettagli, misure, residui e matrice BUILD/DATA/OPERATIONAL READY in [`WI_EXECUTION_19_FINAL_ACTIVATION_GATES.md`](../docs/wine-intelligence/WI_EXECUTION_19_FINAL_ACTIVATION_GATES.md); lezioni durevoli: una funzione con blocco `exception` apre una sotto-transazione a chiamata (0,3 ms, memoria che cresce in una transazione lunga) e va valutata per riga fino al tetto, mai per tutte le rivendicazioni; un filtro costoso va dietro una sotto-interrogazione ordinata con `OFFSET 0`, altrimenti il pianificatore lo spinge sotto l'ordinamento.
- **WI-EXECUTION-18 (10 dicembre 2026), Fase F**: Sommelier `economia-v1` lato server — la Edge Function `ai-sommelier` include il contesto economico solo su richiesta esplicita del client (`economia`, `consenso_costo`), calcolato dal server con le porte dei riferimenti di prezzo lette con l'identità dell'utente e con copie esatte dei moduli frontend (test di parità); costo personale solo con consenso e solo se uniforme sul gruppo; AI spenta, nessuna migration, frontend non collegato. Dettagli in `docs/wine-intelligence/WI_EXECUTION_18_OPERATIONAL_READINESS.md` (Fase F).
- **WI-EXECUTION-18 (9 dicembre 2026), Fase E**: candidato del primo worker ospitato (Data Quality) — `verifica-ambiente.mjs` (ambiente verificato prima dell'interruttore, solo vero/falso) e `wi018e_candidato_ospitato.sh` (immagine Linux avviata come su Railway, giro da cron, sovrapposizione, limiti, scala dello spegnimento); non provato: servizio e login reali; decisioni riservate al founder elencate in `docs/wine-intelligence/WI_EXECUTION_18_OPERATIONAL_READINESS.md` (Fase E).
- **WI-EXECUTION-18 (9 dicembre 2026), Fase D**: osservazione coordinata di scheduler, worker, Sentinel e osservatore indipendente con processi veri (`wi018d_osservazione.sh`): matrice misurata di chi vede quale arresto, Founder Control Center letto a ogni passo, escalation e notifiche simulate; lacuna dichiarata: scheduler e osservatore fermi insieme non li vede nessuno in modo attivo (serve un controllo di assenza esterno, scelta del founder) — vedi la sezione «Fase D» di `docs/wine-intelligence/WI_EXECUTION_18_OPERATIONAL_READINESS.md`.
- **WI-EXECUTION-18 (9 dicembre 2026), Fase C**: Company Brain operativo sul banco — ciclo completo con processi veri (analisi, approvazione dell'admin, applicazione con la porta del catalogo, riconciliazione, chiusura, Data Quality successivo, anomalie persistenti), dieci tentativi non autorizzati dell'agente negati, conferma dell'esecuzione verificata dal server (`brain.task_reconcile`) — vedi la sezione «Fase C» di `docs/wine-intelligence/WI_EXECUTION_18_OPERATIONAL_READINESS.md` e `docs/COMPANY_BRAIN.md` §12.
- **WI-EXECUTION-18 (9 dicembre 2026), Fase B**: vitigni sul modello delle rivendicazioni (`grapes`/`grapes_vintage`, dizionario chiuso con sinonimi, contratto `grapes_scope`, ricerca a 10 argomenti, chiave `vitigni` nel contesto) — vedi la sezione «Fase B» di `docs/wine-intelligence/WI_EXECUTION_18_OPERATIONAL_READINESS.md`; pilota complementare non eseguito (licenze non verificate).
- **WI-EXECUTION-18 (9 dicembre 2026), Fase A**: ciclo delle revisioni delle proposte da fonte — una revisione nuova di un record fa nascere una proposta nuova e supera le aperte precedenti (registro `source_proposal_revisions`), riesame a cursore, lock fonte → record → proposta, annate e formati nati da una proposta di fonte presentati come verificati solo finché una fonte autorizzata con record vivo (o il curatore) li sostiene (letto dal vivo, la riga non si cancella), revisioni ripristinate; ledger atteso 193; stato in `CHANGES.log`, verdetti, limiti noti in `docs/wine-intelligence/WI_EXECUTION_18_OPERATIONAL_READINESS.md`. Lezioni durevoli: una pulizia di test con `session_replication_role = replica` sospende anche le chiavi esterne a cascata (profilo orfano alla corsa successiva); una proposta condivisa fra fonti non va ritirata se un altro record vivo la dichiara ancora; un generatore non attende i record tenuti da un import (`FOR SHARE SKIP LOCKED`).
- **WI-EXECUTION-16 (9 dicembre 2026)**: acquisizione dati vino (ELID via API ufficiale, BC Liquor da file CSV aperto), Data Acquisition Core riutilizzabile, matching internazionale e proposte da fonte sul banco locale, preparazione del cancello economico; sul ramo `feature/wi-execution-16-data-acquisition`; **nessuna fonte registrata e nessun dato in Production**; stato in `CHANGES.log`, misure, licenze, limiti e piano di espansione in `docs/wine-intelligence/WI_EXECUTION_16_DATA_ACQUISITION.md`, schede delle fonti in `docs/wine-intelligence/SOURCE_REGISTRY.md`. Lezioni durevoli: un record di fonte senza nome del vino può comunque confermare un LWIN con produttore coerente; «variante di produttore» (Bertani / Cantine Bertani) non è mai conferma automatica; il codice a barre è prova di prodotto, mai identità, annata o formato; un catalogo non va dichiarato di 300k/1M vini prima della misura e le categorie distinte non si sommano.
- **WI-EXECUTION-15 (9 dicembre 2026)**: Price Intelligence, valore della Cantina dalle vendite concluse e osservazioni economiche multi-fonte (finalità di prezzo per fonte, append-only, porte a lotti da 25), sul ramo `claude/wi-execution-15-price-intelligence`; non operativa con dati reali; stato in `CHANGES.log`, regole, limiti e residui di revisione in `docs/wine-intelligence/WI_EXECUTION_15_PRICE_INTELLIGENCE.md`.
- **WI-EXECUTION-14 (9 dicembre 2026)**: riconoscimento unificato (codice a barre → scelta personale canonica) e ricerca per caratteristiche strutturata, non vettoriale, sul ramo `claude/wi-execution-14-frontend-riconoscimento`; non operativa con dati reali; stato in `CHANGES.log`, limiti, misure e benchmark in `docs/wine-intelligence/WI_EXECUTION_14_RICONOSCIMENTO_RICERCA.md`.
- **WI-EXECUTION-12B / 13 (8 dicembre 2026)**: i due candidati sono **mergiati e distribuiti** (#358 `fab78da`, #359 `af80d85`, ledger Production 181), non operativi con dati reali; stato in `CHANGES.log`, modello e revoca in `docs/wine-intelligence/WI_EXECUTION_12_CATALOGO_MULTIFONTE_BARCODE.md`, evidenze e readiness di DATA READY in `docs/wine-intelligence/WI_EXECUTION_13_RELEASE_EVIDENZE.md`.
- **WI-EXECUTION-08 (6 dicembre 2026)**: DATA READY ancora sul founder; ricerca di 88 fonti, compatibilità del catalogo e matrice del prodotto, **solo in locale** (repository pubblico: non inviata). Stato e difetti non corretti in `CHANGES.log`. Lezioni: una fonte con licenza aperta non è una fonte di identità (le denominazioni non aggiungono vini; i registri di etichette sono a livello di etichetta); una tassonomia chiusa nel prodotto (Regione) decide quali vini si possono inserire, e va controllata prima di popolare il catalogo.
- **WI-EXECUTION-07 (5 dicembre 2026)**: rilasciata con #355 (`7f031e9`, ledger 170, pagamenti spenti); esito in `CHANGES.log`, regole durevoli dei payout in `03_ARCHITETTURA_REGOLE_DEBITI.md`, runbook [`PAYOUT_ORDINI_RICONCILIAZIONE_RUNBOOK.md`](../docs/PAYOUT_ORDINI_RICONCILIAZIONE_RUNBOOK.md) (su `main`). Lezioni: una porta che registra un fatto irreversibile deve rifiutare quando può appartenere a un'altra operazione aperta; chiudere un ritentativo automatico vale anche per i percorsi indiretti (qui la contestazione risolta); un campo di risposta facoltativo non prova quale versione della function giri (qui: prima chiamata `service_role` a una RPC nata con la release, letta da `pg_stat_statements`).
- **WI-EXECUTION-06 (5 dicembre 2026)**: rami da rilasciare in `CHANGES.log`. Lezioni: un payout d'ordine ha un reclamo solo e un esito non provato resta `in_corso` (supera la nota di WI-EXECUTION-05 sulle due invocazioni, valida finché il ramo non è mergiato); un conteggio di sanità deve avere anche l'uscita dei casi già risolti, altrimenti il job resta rosso per sempre.
- **WI-EXECUTION-05 (5 dicembre 2026)**: quattro rami da mergiare dopo la finestra, elencati in `CHANGES.log`. Lezioni: il runner di CI non rivela i costi di I/O di Production (si asseriscono blocchi e scansioni, non tempi); PostgREST applica lo `statement_timeout` dichiarato sulla funzione; due invocazioni concorrenti di `payouts-release` non proteggono lo stato dei payout degli ordini.
- **WI-EXECUTION-04 (5 dicembre 2026)**: ricerca canonica rilasciata (ledger 165), candidato DATA READY e passi aperti in `CHANGES.log`. Lezioni: un job verde non prova l'invocazione (si attesta con step condizionali, leggibili come metadati); `generic-api-key` di Gitleaks scarta valori che contengono una stopword anche senza vocali, quindi un valore sintetico casuale non deve avere lettere adiacenti; con «Automatic branching» spento una PR con migration non crea Preview.
- **WI-EXECUTION-03 (5 dicembre 2026)**: stato corrente in `CHANGES.log`; hosting in [`RAILWAY_CLOUDFLARE.md`](../docs/RAILWAY_CLOUDFLARE.md) §0, monitor dei payout in [`VPM_022C_OBS_01.md`](../docs/VPM_022C_OBS_01.md), costo del primo worker in [`COMPANY_BRAIN.md`](../docs/COMPANY_BRAIN.md) §3.2. Lezioni: una sonda d'origine senza `Sec-Fetch-Site` dà un 403 falso; un monitor che legge solo l'età dell'ultima corsa perde i buchi richiusi fra due sue esecuzioni.
- **WI-EXECUTION-02, ritorno dopo l'accesso su `/vendi` e primo worker ospitato (5 dicembre 2026)**: candidato e decisione in [`COMPANY_BRAIN.md`](../docs/COMPANY_BRAIN.md) §3.2 e §10.4. Lezione durevole: quando l'URL decide il percorso (qui `bottiglia=` sceglie l'archivio delle foto), il ritorno dall'accesso deve conservarlo, con la pagina scritta nel codice e i parametri a lista chiusa.
- **Hosting e chiavi, stato al 4 dicembre 2026**: informativa con Railway, Cloudflare e Backblaze mergiata (#343,
  ancora bozza, non ancora sul deploy Railway); Edge Function pronte per le secret key nuove e distribuite col flag
  spento (#345). Operazioni residue del founder e upload pubblico di prova in `SECRETS_PRODUCTION.md` §6. Lezioni
  durevoli: il gateway ospitato accetta una `sb_secret_` in `apikey` e `Bearer` identici ma non nel solo `Bearer`; un
  upload in Cantina non prova la chiave del server; una function temporanea sulla Preview prova le chiavi senza che
  nessuno le legga. La voce seguente è la storia del 3 dicembre.
- **Hosting, stato al 3 dicembre 2026 (INFRA-01-FINAL)**: Railway e tunnel attivi su `nuovo.`, delega DNS su
  Cloudflare, apice ancora su Netlify. Condizioni di cutover in `RAILWAY_CLOUDFLARE.md` §0; checklist unica delle
  credenziali (legacy valide fino a fine 2026) in `SECRETS_PRODUCTION.md` §6; heartbeat in
  [`../docs/VPM_022C_OBS_01.md`](../docs/VPM_022C_OBS_01.md). Lezione: «collaudo funzionale» non prova una chiave se
  nessun percorso l'ha usata (zero upload registrati). La voce seguente è la storia del 30 novembre.
- **Hosting (INFRA-01)**: migrazione da Netlify a Railway + Cloudflare, preparata e non eseguita al 30 novembre 2026
  (il dominio è ancora su Netlify): architettura, variabili, zona DNS e posta, cutover, ritorno, costi e dismissione in
  [`../docs/RAILWAY_CLOUDFLARE.md`](../docs/RAILWAY_CLOUDFLARE.md); chiavi in
  [`../docs/SECRETS_PRODUCTION.md`](../docs/SECRETS_PRODUCTION.md). Lezioni durevoli: una regola che vive solo nella
  configurazione dell'host (`/brand/*`) si perde cambiando host, e un limite garantito dalla piattaforma (corpo delle
  richieste) va rimesso nel codice.
- Catalogo vini (WI-001A, fonti, licenza LWIN, handoff WI-001B):
  [`../docs/wine-intelligence/HANDOFF_WI_001B.md`](../docs/wine-intelligence/HANDOFF_WI_001B.md),
  [`SOURCE_REGISTRY.md`](../docs/wine-intelligence/SOURCE_REGISTRY.md) e
  [`IMPORT_MANIFEST.json`](../docs/wine-intelligence/IMPORT_MANIFEST.json).
- Catalogo canonico WI-001C e import cloud (predisposti, spenti):
  [`../docs/wine-intelligence/HANDOFF_WI_001C_BUILD.md`](../docs/wine-intelligence/HANDOFF_WI_001C_BUILD.md) e
  [`CLOUD_IMPORT_RUNBOOK.md`](../docs/wine-intelligence/CLOUD_IMPORT_RUNBOOK.md).
  Correzioni FIX-01 (QA Opus): [`../docs/wine-intelligence/HANDOFF_WI_001C_FIX01.md`](../docs/wine-intelligence/HANDOFF_WI_001C_FIX01.md);
  rilascio in due tempi (runner / migration): [`../docs/wine-intelligence/RELEASE_STRATEGY_WI_001C.md`](../docs/wine-intelligence/RELEASE_STRATEGY_WI_001C.md).
- Proiezione pubblica, simulazione della promozione e ricerca canonica WI-007 (spente, non applicate a Production):
  [`../docs/wine-intelligence/WI_007_CATALOGO_CANONICO_RICERCA.md`](../docs/wine-intelligence/WI_007_CATALOGO_CANONICO_RICERCA.md)
  (prove, revisione indipendente, identità canoniche non attribuite per chiave descrittiva e prova PostgREST/browser FIX-03,
  limite del ranking oltre 2.000 candidati, protezione della porta, condizioni di attivazione).
  Integrazione, prestazioni della promozione, scelta personale in Cantina e scheda autonoma (WI-008):
  [`../docs/wine-intelligence/WI_008_INTEGRAZIONE_CATALOGO.md`](../docs/wine-intelligence/WI_008_INTEGRAZIONE_CATALOGO.md).
  Popolamento del catalogo canonico (procedura, misure, arresti, prontezza della proiezione):
  [`../docs/wine-intelligence/PROMOZIONE_CANONICA_RUNBOOK.md`](../docs/wine-intelligence/PROMOZIONE_CANONICA_RUNBOOK.md).
  Correzioni dell'audit della promozione, ricerca, schede vino e budget AI (WI-009/WI-010, delta da rivalidare):
  [`../docs/wine-intelligence/WI_009_PROCEDURA_FAIL_CLOSED.md`](../docs/wine-intelligence/WI_009_PROCEDURA_FAIL_CLOSED.md).
  **Living Catalog** (identità senza LWIN, proposte dal sito, pannello admin, aggiornamento periodico LWIN, WI-011/012):
  [`../docs/wine-intelligence/WI_011_LIVING_CATALOG.md`](../docs/wine-intelligence/WI_011_LIVING_CATALOG.md).
- **Infrastruttura AI condivisa (WI-016, attivazione spenta)**: consenso persistente al catalogo, gateway AI e protezione
  dagli abusi, sospensioni, orchestrazione, agenti Wine Research e Authenticity, Marketplace Monitor, Sentinel a 28
  controlli, Founder Control Center, esecuzione cloud predisposta; interruttori, attivazione/revoca, limiti e delta per
  la revisione indipendente: [`../docs/AI_INFRASTRUCTURE.md`](../docs/AI_INFRASTRUCTURE.md). Il §12 raccoglie il
  completamento (uscita AI verificata prima della trasmissione, protezione delle ricerche, acquisizione autorizzata,
  segnali, conservazione) e la mappa del perimetro anti-scraping con i limiti rimasti.
- **WI-017 e Programmazione AI 4.0**. [PR #331](https://github.com/enricopuntog-cpu/vinae-progetto-0/pull/331)
  mergiata, distribuita e verificata il 28 novembre 2026. Squash `2c060cf0d53e1dce74366bc6a819a43bd74672af`,
  testa `fdcff2f` con soli documenti dopo il candidato `89de438`. In PR, sei check obbligatori verdi,
  Gitleaks e CodeQL verdi, [browser 117/117](https://github.com/enricopuntog-cpu/vinae-progetto-0/actions/runs/46141303098)
  con residui zero e [gate DB](https://github.com/enricopuntog-cpu/vinae-progetto-0/actions/runs/46141303104)
  con infrastruttura 64/64, concorrenza 41/41, letture 23/23 e controllo/conservazione 21/21.
  Run sullo squash: [CI](https://github.com/enricopuntog-cpu/vinae-progetto-0/actions/runs/46141963711),
  [DB](https://github.com/enricopuntog-cpu/vinae-progetto-0/actions/runs/46141963702),
  [browser](https://github.com/enricopuntog-cpu/vinae-progetto-0/actions/runs/46141963788) e
  [sicurezza](https://github.com/enricopuntog-cpu/vinae-progetto-0/actions/runs/46141963705). Primo avvio del gate DB su main interrotto per la porta Docker 54322 occupata. Ripetuto il solo gate DB sullo stesso SHA.

  In Production, 152/152 migration coincidenti per versione e nome con lo squash. I corpi e i grant di
  11 firme SQL e RLS, ACL e vincoli di `brain.monitor_sender_sources` e `catalog.research_provenance` coincidono
  con la Preview. Tre bundle Edge AI identici alla Preview, JWT richiesto. Digest degli interruttori
  `AI_ENABLED` e `PAYMENTS_ENABLED` verificati contro SHA256 di `false` nella dashboard. Le risposte di blocco
  applicativo 503 sono state provate sulla Preview. Netlify [deploy 6b0ac0a2b233b94bb8a98f29](https://app.netlify.com/projects/timely-lokum-43a12e/deploys/6b0ac0a2b233b94bb8a98f29)
  ready sullo squash, home e health 200. Ricerca protetta con hook attivo. Budget e tariffe AI assenti, zero
  chiamate, agenti, job, fonti di monitoraggio e adattatori attivi, nessun pg_cron e Sentinel non pianificato.
  Promozione, proiezione, proposte, acquisizione, autenticità, stima prezzi e pagamenti spenti. 212.894 record
  LWIN, 12 vini applicativi, zero canonici, regola draft, impronta e digest invariati.

  Una sola Preview `gbaciuzqylvrijpswrul`, senza copia Production, zero utenti Auth e zero LWIN, rimossa al
  merge dopo circa 10 minuti. Solo il ramo `main` verificato. Stima prudenziale per la prima ora di compute
  **0,01344 USD** su 0,50 autorizzati, dato di fatturazione da confermare.
  Skill usate per il rilascio: vinea-task, vinea-test, Supabase, supabase-postgres-best-practices,
  verification-before-completion, systematic-debugging per il runner e Computer Use per la dashboard in sola lettura.

  Dall'[audit WI-016](../docs/audits/WI-016-CONSOLIDATED-REVIEW.md) restano questi blocchi.
  Il [report WI-018](../docs/audits/WI-018-SECURITY-ABUSE.md) (chiusura tecnica del 29 novembre 2026 in testa)
  contiene le correzioni di concorrenza, il percorso Storage validato e la matrice dei gate
  ancora aperti. FINAL riceve i byte in memoria nel backend Next e ottiene
  un impegno Storage solo alla pubblicazione, con autorizzazione atomica e
  gate firme causale. Il recupero delle prenotazioni effimere è in WI-018.
  Il recovery degli orfani già pubblicati in assenza di traffico e la
  pulizia schedulata a lotti dei temporanei AI restano in WI-019.
  L'efficienza della prenotazione economica è trattata in WI-020.

  **WI-018 e WI-019 sono rilasciate** (30 novembre 2026: #333 `5e4aad5`, ledger 159; #334 `17454b2`, ledger 160),
  con tutte le attivazioni spente. WI-019 non è operativa: host, fonti, canale, scheduler e osservatore indipendente
  mancano; stato e accensione in [`COMPANY_BRAIN.md`](../docs/COMPANY_BRAIN.md) §10.

  **WI-020** (30 novembre 2026) completa i consumer della Wine Intelligence e li collauda: browser, dimostrazione a
  65 passi con il Sommelier attraverso la sua Edge Function, review consolidata, runtime OCR verificato; quattro
  migration (l'ultima rende deterministico il limite dei lotti di WI-019), tutto spento. Stato del rilascio dalla PR e dal ledger; collegamenti, limiti, gate e collaudo in
  [`WI_020_COLLEGAMENTI.md`](../docs/wine-intelligence/WI_020_COLLEGAMENTI.md). Due lezioni durevoli: i test con
  client finto non vedono la RLS (il blocco dati dell'annuncio non compariva a chi compra), e una sostituzione di
  testo per prima occorrenza ha agganciato la porta sbagliata finché il browser non l'ha mostrata.

  **Rischi residui da conservare (29 e 30 novembre 2026).** Nessuno blocca lo sviluppo; ognuno precede la propria
  attivazione o va chiuso in un blocco dedicato.
  - Pagamenti: verificare il limite PostgREST sulle RPC chiamate con la chiave di servizio (l'esenzione WI-018
    copre solo i media). Non misurato sulle RPC di pagamento.
  - Legacy AI: attestazione del runtime effettivo. Turnstile: configurazione e attivazione. Protezioni di rete.
  - F-06 e F-08; gate di promozione, popolamento e proiezione.
  - Autonomia: host, osservatore indipendente (issue #322 aperta), credenziali e canali Sentinel, scheduler e
    cadenza della manutenzione.
  - Media: da Safari l'editor vetrina Partner non carica immagini (preesistente, richiede WebP); upload
    autenticato nel runtime Netlify da controllare dopo il rilascio; byte parziali del fornitore non verificabili;
    impegni incerti chiusi solo con attestazione dell'operatore; non dimostrati il lock di un profilo oltre 2 s e
    la saturazione dei posti di decodifica con più account.

  - WI-020: foto reali spente nel codice (diritti, procedura umana, decisione legale, conservazione, taratura);
    esecuzione dell'OCR su Netlify non osservata; nessuna fonte di ricerca reale; licenza solo a livello di fonte;
    riserva AI sull'intera finestra; valutazione prezzi spenta; Cantina 3D con caratteri da CDN bloccato dalla CSP
    (preesistente). La chiave server in Netlify va ristretta a Production: il comando `ignore` è solo difesa in
    profondità.

  **Collaudo consolidato eseguito il 30 novembre 2026**
  ([`WI_FINAL_QA_READINESS.md`](../docs/wine-intelligence/WI_FINAL_QA_READINESS.md): percorsi, piano DATA READY e
  OPERATIONAL READY). Credenziali Production: regola P0 in `CLAUDE.md`, inventario e sostituzione in
  [`SECRETS_PRODUCTION.md`](../docs/SECRETS_PRODUCTION.md). Lezione durevole: una prova che ammette «un solo errore
  preesistente» può coprire un difetto di Production (la Cantina 3D era nera). Restano gate
  separati F-06, F-08, Legacy AI (attestare il runtime e l'assenza di accesso diretto al fornitore), promozione LWIN,
  popolamento privato e ogni attivazione.

  [SUPERSEDED il 30 novembre 2026: WI-018 e WI-019 rilasciate, WI-020 costruita] I tre punti seguenti erano il
  passaggio di consegne precedente.

  1. Per il rilascio WI-018, verificare la transizione dei client cached, concordare le soglie Storage e stimare il rischio residuo delle proiezioni pubbliche origine. Configurazione Turnstile e attivazione restano gate distinti.
  2. Rivedere il delta delle prove concorrenti di ricerca e Brain. Misurare l'efficienza economica della prenotazione AI conservativa. Verificare la pulizia dei temporanei AI a lotti e con lo scheduler. Attestare la disattivazione effettiva del legacy AI e l'assenza di credenziali operative prima di aprire il gateway.
  3. Verificare runtime cloud, log, Sentinel e allarme esterno per silenzio simultaneo. Wine Research richiede fonti autorizzate, Authenticity Assistant il flusso immagini/OCR, Price Intelligence un campione reale di vendite idonee. Prima del popolamento restano i prerequisiti F-06 e F-08 del gate WI-015, incluso rischio F-08(c) o prova di restore, insieme alla finestra, al lotto, all'impronta e al digest.

- **Company Brain e Sentinel** (WI-013 e WI-015: identità per credenziale, worker deterministici, scheduler unico non
  installato, ingestione dei segnali, costi AI, cruscotto; WI-015 mergiata e distribuita il 26/11/2026 (`6602fbb`,
  ledger 138), **nulla attivato**, non attivo 24/7, ambiente dei worker mancante (§3.1); procedura unica di attivazione
  e revoca al §8):
  [`../docs/COMPANY_BRAIN.md`](../docs/COMPANY_BRAIN.md). Delta per l'audit indipendente:
  [`../docs/audits/WI-015-DELTA-AUDIT.md`](../docs/audits/WI-015-DELTA-AUDIT.md). Limiti aperti delle proposte dal
  sito e stato di Price Intelligence: `WI_011_LIVING_CATALOG.md` §12 e §13.
- Monitoraggio pre-lancio OBS-01: [`../docs/VPM_022C_OBS_01.md`](../docs/VPM_022C_OBS_01.md)
  contiene strumenti nativi, log minimizzati, heartbeat, responsabilità e residui
  pre-Stripe; non equivale a un servizio di allarme su ogni evento.

- [`01_STATO_ATTUALE.md`](01_STATO_ATTUALE.md) — dossier cronologico di misure e
  stati verificati; l'apertura è una fotografia del 9 agosto 2026, non lo stato
  corrente. L'ultima voce è del 23 settembre 2026: backup B2 attivo, readback
  cifrato e checksum verificati, decrypt e restore Supabase isolato confermati,
  branch e file temporanei eliminati, e primo run schedulato con il gate attivo
  `35833711496` riuscito con pipeline completa e Object Lock.
  Residui e checklist in
  `../docs/SECURITY_FOLLOWUP_PR120.md` e `../docs/PRELAUNCH_TASK_RECONCILIATION.md`.
- La regola delle porte che fanno uscire denaro — riautenticazione recente
  dopo il ramo di replay — è in `03_ARCHITETTURA_REGOLE_DEBITI.md`.
- L'eccezione accettata sulle viste `SECURITY DEFINER` (lint 0010) e i grant
  correnti di `public.profiles` sono in `03_ARCHITETTURA_REGOLE_DEBITI.md`.
- La Cantina pubblica del profilo, la regola «l'annuncio pubblico lo dichiara
  `public.public_listings` e nessun altro» e la decisione del 25 settembre 2026
  sulla visibilità per bottiglia o per vino sono in
  `03_ARCHITETTURA_REGOLE_DEBITI.md`.
- Il valore di riferimento della Cantina pubblica (opt-in, default OFF, solo
  aggregati D3 della collezione esposta, storico della collezione attuale) è in
  `03_ARCHITETTURA_REGOLE_DEBITI.md`.
- «Segui una Cantina» — si segue la Cantina e non l'utente, grafo privato del
  follower, nessun conteggio di follower, notifiche dalla Fase 8 con
  destinazione `cellar`, deduplica per pubblicazione e nessun recupero del
  passato — è in `03_ARCHITETTURA_REGOLE_DEBITI.md`.
- La fondazione economica della logistica — tabelle autoritative in `private`,
  `public.packaging_options` che resta il dominio 7c, una sola autorità sull'8%
  con la commissione come componente separata, rotte generiche `pudo`/`domicilio`
  e preventivo immutabile — è in `03_ARCHITETTURA_REGOLE_DEBITI.md`.
- L'instradamento logistico della Beta — né acquirente né venditore scelgono il
  corriere, Vinea assegna provider e servizio, capability come dati e mai come
  ramo, destinazione sempre a punto di ritiro, messaggistica non autorevole,
  due prove obbligatorie congelate alla conferma,
  `private.logistics_label_ready` come unica autorità, `ShipmentProvider`
  distinto da `PackagingProvider`, adattatore solo finto, etichetta del
  fornitore stampata com'è e checkout rinviato a WP7 — è in
  `03_ARCHITETTURA_REGOLE_DEBITI.md`. Lì c'è anche la lettura del prezzo «a una
  data» e la trappola che ne deriva nelle griglie SQL, dove una riga appena
  versionata non si applica alla transazione che l'ha scritta: da leggere prima
  di toccare un lettore versionato o un caso di griglia che passa da una porta
  di versionamento.
- L'approvvigionamento dell'imballaggio — tre prezzi diversi in tre domini
  separati (costo d'acquisto, contributo della transazione, economia della
  spedizione), nome del fornitore come dato in un unico blocco di seme e mai
  come ramo, metadati d'acquisto (pallet, MOQ, scorta pianificata, riordino)
  fuori da ogni decisione di rotta, scorta pianificata distinta dalla giacenza
  reale e nessuna stima inventata dove il dato manca — è in
  `03_ARCHITETTURA_REGOLE_DEBITI.md`.
- La separazione Market Validation — codice partecipante pseudonimo e non
  account, capability anonima in forma hash, niente fingerprinting o identità
  IP, dataset `mv_demo_*` fuori dal marketplace, costo shipping solo demo; MV2
  single-route con buyer+seller obbligatori, foto seller solo locale e preview
  statiche AI/Club facoltative; MV3 admin read-only sui ruoli esistenti, CSV a
  una riga per codice senza capability/PII, URL e QR deterministici, doppia flag
  di attivazione e kill switch server; questionario QV1 dietro il flag server
  `MARKET_VALIDATION_QUESTIONNAIRE_V2_ENABLED` con guida legacy a flag spento — è in
  `03_ARCHITETTURA_REGOLE_DEBITI.md`.
- Vinea Partner VP-A (11 ottobre 2026) — classe commerciale separata dalle
  qualifiche personali e mai ruolo in `user_roles`, marcatore dedicato
  `vinea.partner_porta` legato alla riga, inviti monouso legati all'email
  confermata con token solo nel frammento, porte admin con anti-autoapprovazione,
  audit append-only, gate che blocca gli ordini con venditore Partner finché il
  checkout professionale non esiste, e verifica dei 13 rilievi della bozza
  Codex — è in `03_ARCHITETTURA_REGOLE_DEBITI.md`.
- Vinea Partner VP-B (11-12 ottobre 2026) — vetrina come profilo pubblico con
  proiezione chiusa a 14 chiavi, contenuti in `private.partner_vetrine`, bucket
  `partner-vetrine` solo WebP nella cartella del titolare, gate anche sulle
  proposte, classe dell'interfaccia a tre esiti (privato/commerciale/errore),
  catalogo vuoto e contatto diretto differiti fino ai prodotti di VP-C — è in
  `03_ARCHITETTURA_REGOLE_DEBITI.md`.
- Quantità multiple VP-C (12 ottobre 2026) — una quantità è un conteggio di
  righe di `bottle_units`, formato per unità, lotti idempotenti, un solo
  motore per patrimonio personale e inventario commerciale del Partner mai
  convertiti, interruttori `ordini_multi_unita`/`vendita_partner` spenti — è
  in `03_ARCHITETTURA_REGOLE_DEBITI.md`; contratto completo in
  `../docs/VP_C_QUANTITA_MULTIPLE.md`.
- Classi economiche VP-D (12 ottobre 2026) — una riga di `marketplace_config`
  per classe (privati 800 bps, Partner 1500 bps), stessa formula, classe
  decisa e congelata dal database, preventivi autorevoli per le superfici,
  nessun ripiego all'8% — è in `03_ARCHITETTURA_REGOLE_DEBITI.md`; contratto
  completo in `../docs/VP_D_CLASSI_ECONOMICHE.md`.
- Logistica multi-collo VP-E (12 ottobre 2026) — più bottiglie spedite esigono
  il preventivo logistico (fail-closed con i motivi), colli pieni con un
  servizio per ordine, `logistica_cents` congelata nell'addebito e fuori dalla
  commissione, piano WP6B che conosce i colli, domicilio preventivabile ma non
  ordinabile — è in `03_ARCHITETTURA_REGOLE_DEBITI.md`; contratto completo in
  `../docs/VP_E_LOGISTICA_MULTI_COLLO.md`.
- Accessori Vinea VPM-015A (20 ottobre 2026) — catalogo e bozze in `private`,
  nessun campo economico né percorso di transazione, tre chiavi di visibilità
  (flag pubblica, flag server, interruttore nel database spento di default),
  anteprima solo per l'admin reale, letture pubbliche a 8 chiavi, Partner non
  creatori — è in `03_ARCHITETTURA_REGOLE_DEBITI.md`; contratto completo in
  `../docs/VPM_015A_ACCESSORI.md`.
- Cantina Accessori personale VPM-015B1 (21 ottobre 2026) — accessori posseduti
  dagli utenti in `private.cantina_accessori` (privati alla nascita, esposti solo
  per scelta, categoria dalla tassonomia Vinea), due interruttori nel database
  spenti di default (funzione ed esposti, distinti dal catalogo 015A), proiezione
  pubblica a 10 chiavi, bucket Storage privato per proprietario, nessuna vendita —
  è in `03_ARCHITETTURA_REGOLE_DEBITI.md`; contratto completo in
  `../docs/VPM_015B1_CANTINA_ACCESSORI.md`.
- Annunci Accessori VPM-015B2 (21 ottobre 2026) — margini per dominio e classe
  (accessori privato 10%, Partner 15%, vino invariato 8%/15%) con una sola formula e
  i parametri di pagamento letti da `marketplace_config`, annunci in sole bozze
  (nessuno stato acquistabile, pubblicazione chiusa anche via RPC), quantità offerta
  sempre sotto lock dell'accessorio, Partner esclusi dal percorso personale,
  categorie fail-closed, spedizione indisponibile senza tariffa reale — è in
  `03_ARCHITETTURA_REGOLE_DEBITI.md`; contratto completo in
  `../docs/VPM_015B2_ANNUNCI_ACCESSORI.md`.
- Pubblicazione automatica e moderazione degli annunci Accessori VPM-015B3 (22
  ottobre 2026) — pubblicazione senza approvazione preventiva e moderazione
  successiva sul sistema esistente (`reports`, `audit_log`), interruttore di
  pubblicazione spento con accensione solo dal ruolo `accessori_release`, categorie
  pubblicabili separate da `vendibile` (nessun backfill), snapshot pubblico e foto nel
  bucket privato, oscuramento immediato, nessuna ripubblicazione autonoma, nessun
  acquisto — è in `03_ARCHITETTURA_REGOLE_DEBITI.md`; contratto completo in
  `../docs/VPM_015B3_PUBBLICAZIONE_ACCESSORI.md`.
- Logistica completa degli Accessori VPM-015B4 (1 novembre 2026) — tariffe per collo
  versionate (nessuna seminata) sopra i servizi logistici esistenti, pianificatore
  multi-collo fail-closed, assicurazione solo se contrattuale, voci separate di
  prezzo, commissione, pagamento e logistica, preventivo congelato a uso unico per il
  checkout B5, interruttore spento con accensione dal ruolo `accessori_release`;
  contratto, limiti e configurazione mancante in
  `../docs/VPM_015B4_LOGISTICA_ACCESSORI.md`.
- Checkout Accessori privati e inventario transazionale VPM-015B5A (2 novembre 2026) —
  ordini in tabella separata (nessuna modifica a `orders` del vino), prenotazione
  derivata (annuncio − ordini in attesa non scaduti) senza sottrazioni anticipate,
  vendita applicata una sola volta dal pagamento simulato privato, preventivo B4
  consumato dal checkout, interruttore `checkout_attivo` spento con accensione dal
  ruolo `accessori_release`, nessun pagamento reale; modello esatto, prove e
  integrazioni mancanti in `../docs/VPM_015B5A_CHECKOUT_ACCESSORI.md`.
- Ambiente Claude Code di progetto VPM-LAB-002 (29 ottobre 2026) — 6 agenti e 6
  skill versionati in `.claude/`, solo due agenti con shell in worktree isolato
  dietro una guardia a lista bianca con canarino, guardia dei segreti, plugin
  `frontend-design` fissato da un lock con hash, bootstrap solo locale e verifica
  statica in CI — è in `../docs/CLAUDE_CODE_SETUP.md`.
- [`02_STORIA_FASI.md`](02_STORIA_FASI.md) — cronologia delle fasi e delle PR.
- [`03_ARCHITETTURA_REGOLE_DEBITI.md`](03_ARCHITETTURA_REGOLE_DEBITI.md) —
  architettura durevole, invarianti e debiti. Le regole operative correnti sono
  comunque in `CLAUDE.md`.
- [`04_HANDOFF_NUOVA_IA.md`](04_HANDOFF_NUOVA_IA.md) — procedure non ovvie per
  ricerca, Supabase e fixture tecniche.
- [`05_INDICE_PR_E_FONTI.md`](05_INDICE_PR_E_FONTI.md) — indice PR e fonti
  storiche.
- [`06_PROMPT_CHAT_OPERATIVE.md`](06_PROMPT_CHAT_OPERATIVE.md) — prompt storici,
  conservati come record e non come policy corrente.
- Delegato di emergenza (PREPARATO, persona non nominata; MFA `aal2` imposta,
  `main` protetto, secret solo negli environment, disaster recovery modello A):
  `../docs/EMERGENCY_DELEGATE_ONBOARDING.md`,
  `../docs/EMERGENCY_DELEGATE_ACCESS_MATRIX.md` e
  `../docs/EMERGENCY_DELEGATE_INCIDENT_CARD.md`; la regola del ruolo di sola
  continuità è in `03_ARCHITETTURA_REGOLE_DEBITI.md`, la cronaca del 23–24
  settembre 2026 in `01_STATO_ATTUALE.md`.
- [`07_BACKUP_DR_HANDOFF.md`](07_BACKUP_DR_HANDOFF.md) — handoff finale del
  capitolo Backup/Disaster Recovery B2 chiuso il 23 settembre 2026.
- [`context-manifest.json`](context-manifest.json) — snapshot machine-readable
  ricostruito il 13 agosto 2026; è datato e non autorevole.

## Gerarchia delle fonti

In caso di contrasto:

1. istruzioni correnti dell'utente e perimetro del task;
2. `CLAUDE.md`;
3. `CHANGES.log`;
4. codice, migrazioni, Git/CI e fatti runtime misurati;
5. ADR, roadmap e documenti correnti di sicurezza/ambiente;
6. questa cartella, specifiche datate, verbali, report e prompt archiviati.

Un verbale storico resta vero come record della sua data, ma non può imporre
oggi un vecchio gate di conferma contraddetto dalla costituzione corrente. Non
va riscritto come se la decisione precedente non fosse mai esistita.

## Coordinate correnti essenziali

- `frontend/` + `backend/` restano la versione servita.
- La beta pubblica `frontend-next` è separata e non è il cutover.
- Fase 11: estensioni AI ammesse per eccezione; implementazione non aperta finché
  non sono soddisfatti i prerequisiti della specifica.
- Vetrina a successo e aliquota per classe di venditore: ammesse per eccezione e
  per nome il 14 settembre 2026. La vetrina è progettata e non implementata
  (`docs/VETRINA_A_SUCCESSO_SPEC.md`); l'aliquota per classe è implementata da
  VP-D con la strada A e il margine Partner a 1500 bps: il 16% di
  `docs/ALIQUOTA_PER_CLASSE_VENDITORE_SPEC.md` è superato e quel documento
  resta storico. L'elenco completo delle eccezioni è in `docs/ROADMAP_V1.md`.
- Fase 12: Club/Community; checkpoint 12a/12b/12c mersi e in produzione.
- `public.clubs` contiene `circolo-vinea` dal 19 agosto 2026; il seed dei sette
  club non è stato eseguito.
- Fase 13: cutover; non iniziata e soggetta a decisione separata.
- Dominio pubblico della beta: **`https://vineawineclub.com`**, di proprietà,
  dal 14 settembre 2026. L'host `timely-lokum-43a12e.netlify.app` non è più
  l'indirizzo pubblico: risponde `308` verso il dominio proprio conservando il
  percorso, ed è ancora una destinazione ammessa nei Redirect URLs di Supabase.
  Il nome del sito Netlify è invariato, quindi le Deploy Preview conservano la
  vecchia forma.
- Email di Auth: **SMTP proprio Resend**, mittente
  `Vinea Wine Club <noreply@vineawineclub.com>`, in uso dal 14 settembre 2026.
  Il mailer di prova incorporato in Supabase e il suo `over_email_send_rate_limit`
  non sono più la strada in uso. La chiave vive nel progetto Supabase, non nel
  repository.
- Conferma email di registrazione: dal 9 ottobre 2026 il link è un
  `token_hash` verificato dal server su `/auth/confirm`, non il `code` PKCE di
  `/auth/callback`, che dipendeva dal browser della registrazione. Causa,
  template versionato (`supabase/templates/confirm-signup.html`), ordine di
  attivazione e rollback in `../docs/ENVIRONMENT.md`. Gli asset di `/brand/*`
  sono serviti con `Cross-Origin-Resource-Policy: cross-origin` perché il logo
  si carica dentro i client di posta; stato DMARC/BIMI del mittente nello
  stesso documento.
- Recupero password e magic link: dal 19 ottobre 2026 (VPM-001, PR #231) usano
  route `token_hash` proprie, `/auth/recupero` e `/auth/accesso`, valide in
  qualunque browser; template «Reset password» e «Magic link» pubblicati a mano
  nel dashboard e provati dal titolare (conferma in chat). Policy password
  unica (6 caratteri, minuscola, maiuscola, numero, simbolo) in
  `frontend-next/src/lib/auth/requisiti-password.ts`. Dettagli e limiti in
  `../docs/EMAIL_AUTH_TEMPLATES.md`.
- Ledger di produzione: **60 migrazioni verificate** al 22 settembre 2026.
  Il restore isolato del 22 settembre dal backup B2 ha confermato le 60
  migrazioni correnti, le policy, le funzioni e i dati delle 91 tabelle del dump.
  L'elenco esatto è in [`01_STATO_ATTUALE.md`](01_STATO_ATTUALE.md).
  Un merge non prova che una nuova migrazione sia stata applicata, e un merge
  senza migrazioni può averne distribuite di altrui: rileggere sempre il ledger.
- Chiusura tecnica pre-lancio del 19 settembre 2026: restore isolato concluso
  ed eliminato, backup Storage verificato fuori Git/OneDrive, CSP script con
  nonce in produzione, allowlist Edge verificata 10/10 e scheduler provato con
  due invocazioni reali. `AI_ENABLED` e `PAYMENTS_ENABLED` restano `false`.
  Stato operativo in `../docs/PRELAUNCH_TASK_RECONCILIATION.md` e runbook in
  `../docs/CONTINUITY_AND_BACKUP_RUNBOOK.md`.
- Decisioni operative aggiornate al 22 settembre: fondamenta per backup B2,
  banner incidente/delegato, governance Club e contestazioni fino alla decisione
  logica sono in `../docs/OPERATIONAL_DECISIONS_STATUS.md`. I residui esterni
  restano elencati lì. Club pubblici approvati sono attivi; pagamenti e IA
  restano chiusi dietro i rispettivi gate.
- Rilascio Netlify: il sito è collegato al repository e costruisce una Deploy
  Preview per ogni PR, ma **un merge su `main` non ha ricostruito la produzione**
  — misurato il 15 settembre 2026 sui merge `aca86ac` e `344ad45`. Il motivo è
  un dato della dashboard Netlify e resta una domanda aperta. Fino al 15
  settembre 2026 l'artefatto pubblicato conteneva codice assente da
  `origin/main`; la PR di recupero lo riporta in Git.
- L'integrazione `Supabase Preview` parte a **ogni** push su `main`, anche senza
  file sotto `supabase/migrations/`. Sulle PR con migrazioni può creare un ramo
  temporaneo ed eseguire la suite; sulle PR senza migrazioni può risultare
  `skipped`. Verificare sempre la testa esatta e il ledger dopo il merge.
- Il capitolo Backup/Disaster Recovery B2 è chiuso: gate `true`, run automatico
  `35833711496` verificato, restore reale isolato riuscito e runbook per un
  progetto nuovo completato. Run, oggetti, retention e fonti di ripristino sono
  in `../docs/CONTINUITY_AND_BACKUP_RUNBOOK.md`. Resta solo la rotazione least
  privilege della Application Key come hardening non bloccante; non riaprire il
  capitolo senza una nuova evidenza di guasto, incidente o requisito.

Per ogni fatto più volatile, rileggere `CHANGES.log` e misurare di nuovo.
