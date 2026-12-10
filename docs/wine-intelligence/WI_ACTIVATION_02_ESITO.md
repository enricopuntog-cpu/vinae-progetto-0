# WI-ACTIVATION-02 — esito operativo (10 dicembre 2026)

Stato: **supervisione attiva, primo giro Data Quality eseguito e richiuso.** DATA READY resta sospesa; il catalogo reale è vuoto (0 vini canonici, 212.894 record di fonte).
Sequenza e ruoli: [`WI_ACTIVATION_01_SEQUENZA.md`](WI_ACTIVATION_01_SEQUENZA.md). Nessun valore di variabile, credenziale o URL privato è stato letto, stampato o salvato.

## Correzioni Railway eseguite direttamente dal CTO (registrate, non ripetute)

- `vinea-observer` (`69df647b…`): Dockerfile corretto (`tools/company-brain/Dockerfile`, builder DOCKERFILE al posto di Railpack: due redeploy 18:07 e 18:08 UTC erano falliti in `BUILD_IMAGE` con Railpack), comando `bun tools/company-brain/osservatore.mjs`, regione `europe-west4`, restart «Never», 0,5 vCPU / 500 MB, draining 10 s. Deployment `74b92571…` SUCCESS.
- `vinea-worker-dq` (`2c39aab7…`): stessa immagine, comando `verifica-ambiente.mjs`, nessun cron, restart «Never», draining 15 s, `VINEA_WORKER_ENABLED` assente. Deployment `b710569d…` SUCCESS, 10/10 controlli.
- Ambedue su `main` `977155e`. `vinea-web` e `vinea-tunnel` non toccati.

## Supervisione: prova di assenza e ripresa

| Istante (ora italiana) | Fatto | Evidenza |
|---|---|---|
| 19:10:01 | primo segnale reale dell'osservatore (verde, presenza consegnata); cron sospeso per la prova | log del deployment `74b92571…` |
| 20:10:00 | **avviso di assenza**: controllo «Vinea-observer» in **DOWN** («success signal did not arrive on time, grace time passed») | testo dell'email ricevuta dal founder nella casella dedicata, riportato in chat |
| 20:16 (19:16 UTC) | cron `*/30 * * * *` ripristinato dall'agente (≈ 66 minuti dopo il primo segnale) | `describe-service`: `cronSchedule` presente |
| 20:31:30 | giro reale dell'osservatore: `esito: verde`, `motivi: []`, `agenti_accesi: 0`, `presenza: consegnato` (`battito: non_configurato`, nessun battito interno opzionale) | log del deployment |
| 20:31:30 | **email di ripresa**: «is UP», inattività 21 min 30 s, «all checks up» | testo dell'email, riportato in chat |

**Gate notifiche: superato** per avviso e ripresa. Limite: l'evidenza è il testo delle email incollato dal founder (l'agente non ha accesso alla casella né al pannello). Nessun ping artificiale è stato inviato. Il contatore del fornitore mostrava 2 segnali all'avviso e 3 alla ripresa.
Il consumo del fornitore (nessun SLA, nessun DPA) resta il rischio dichiarato in D3/D6.

## Primo giro Data Quality (supervisionato, `--max 1`)

1. 19:36 UTC: `brain.agents.data_quality.enabled = true` e un solo task `qualita.scansione` (`313d062f…`, dedup `wi-activation-02:giro-supervisionato-1`). Il catalogo non ha rilievi, quindi `brain.enqueue_quality_scan` non crea alcun task; si è usata `brain.enqueue_task` direttamente. Il vincolo `tasks_requires_approval` impone `requires_approval = true` per ogni task (riguarda l'esito proposto, non la presa in carico): un primo tentativo con `false` è stato rifiutato e annullato per intero (0 task, agente rimasto spento).
2. Sul solo servizio: comando `worker.mjs --max 1`, `VINEA_WORKER_ENABLED=true`, nessun cron, restart «Never»; ridistribuzione `458840b5…`.
3. 19:37:17–20 UTC: **esito `completato`, un solo giro `chiuso_per_regola`** («Nessun rilievo: nulla da decidere», `decided_by: regola:chiusura_consentita`), uscita 0 in ≈ 3 s, nessun errore. Presa in carico: `claims_in_window = 1`, `last_claim_at 19:37:20`. Battito: `last_poll_at 19:37:20`.
4. Subito dopo: `brain.disable_agent` (agente `enabled = false`, motivo registrato), `VINEA_WORKER_ENABLED` portata a `false` (con gli strumenti disponibili non si può cancellare; solo la stringa esatta `true` abilita), comando riportato a `verifica-ambiente.mjs`, nessuna ridistribuzione, nessun cron.

Verifiche dopo il giro: 212.894 record di fonte, 0 vini, ledger 199, `agenti_accesi 0`, `agenti_senza_battito 0`, `sentinel_non_eseguiti 0`, 1 task totale (annullato dalla regola, 0 lavoro residuo), anomalie aperte invariate (1, preesistente). Nessuna scrittura sui domini applicativi, nessun dato sintetico, nessun fixture da ripulire.
Limite: **il consumo del worker non è leggibile** (nessuno strumento sicuro lo espone; il pannello Railway → Usage resta del founder, Fase 4). Il giro ha avuto un task banale su catalogo vuoto: prova il percorso (presa in carico, regola di chiusura, battito, spegnimento), non un lavoro reale.

## Stato dei cron e dei servizi (a fine sessione)

| Elemento | Stato |
|---|---|
| `pg_cron` `vinea-brain-tick` | `*/15 * * * *`, attivo |
| Lavori interni | `sentinel`, `lease_scaduti`, `attivita_ferme` accesi, ok; gli altri spenti |
| `vinea-observer` | cron `*/30 * * * *`, comando osservatore, restart «Never», deployment `74b92571…` |
| `vinea-worker-dq` | nessun cron, comando `verifica-ambiente`, agente disabilitato, `VINEA_WORKER_ENABLED=false` |
| Promozione, proiezione, AI, Catalog Manager, Wine Research, fonti, prezzi, pagamenti | spenti, non toccati |

## Costi e anomalie

- Nessun servizio, account o costo nuovo. Stima prudenziale invariata (≈ 2,7 USD/mese di consumo contro 5 USD di credito); consumo reale non leggibile dall'agente.
- Anomalie: due redeploy falliti dell'osservatore con Railpack prima della correzione del CTO (cause nei log di build, non lette); il contatore del fornitore non coincide con i segnali attesi (2 all'avviso) e non è stato indagato; `VINEA_WORKER_ENABLED=false` rimasta come variabile; `minuti_dall_ultima_sentinel` sale fino a ~60 fra i giri orari, normale.

## Gate realmente aperti

OPERATIONAL READY è raggiunta per scheduler, Sentinel, osservatore e controllo di assenza; Data Quality è provato e spento (niente cron finché DATA READY è sospesa). **Aperti:** D4–D6 e tutti i gate del §7 di `WI_ACTIVATION_01_SEQUENZA.md` (backup con prova di decifratura F-08b, restore F-08c, F-06, disco, approvazione scritta, finestra, fonti); lettura del consumo dopo una settimana (Fase 4); prerequisito dell'AI (cronologia con costo abbandonata). Il catalogo reale resta vuoto: **il progetto non è interamente operativo**.
