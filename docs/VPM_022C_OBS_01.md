# VPM-022C-OBS-01 — monitoraggio tecnico pre-lancio

Data: 6 novembre 2026. Perimetro: sola osservabilità; nessun VPM-023.

## Inventario mirato e baseline

- Repository pubblico `enricopuntog-cpu/vinae-progetto-0`; main verificato
  `d2cb03fad618558c539e1cc1701048f440338cb0`. Worktree iniziale sul branch
  `codex/vpm-022b-r-db-01`, HEAD `8236431`, con modifiche preesistenti a
  `CHANGES.log`, `docs/VPM_022A_R_RL_01.md` e file VPM-020/021 non tracciati:
  preservati. Implementazione in `.obs-01`, branch da main. La migration della
  PR #286 NON è inclusa: PR aperta e merge riservato al founder. Altre PR aperte:
  #274–277 Dependabot, escluse. Nessun intervento negli altri worktree.
- Netlify: sito `0d920715-e5d5-4643-be5d-1c4e1d004e87`, team Personal;
  deploy pubblicato `6aecced3e3f6be94800e1016`, READY su `f38b40e`.
  Una Function e una Edge Function generate dall'adapter Next già distribuite.
  Conteggi nativi dell'ultima ora letti: 3 risposte 200 e 3 redirect 301,
  nessun 5xx in quel campione. Non equivale a una misura di disponibilità.
- Supabase: `pijnmcllmfgjmgsvtcej`, ACTIVE_HEALTHY, organizzazione Pro. Query
  aggregata delle ultime 24 ore eseguita senza colonne di payload o identità:
  presenti `auth_logs` (30), `auth_audit_logs` (3), `function_logs` (8),
  `function_edge_logs` (4), `edge_logs` (472) e log Postgres/PostgREST.
  Nessuna scrittura o fixture Production, nessun segreto letto.
- GAP-006 dell'audit VPM-018 richiedeva almeno evidenza di un errore forzato e
  monitoraggio dei guasti webhook/job; GAP-005 è già coperto da error boundary.
  Nessun nuovo audit generale o analytics.

| Superficie | Già disponibile | Lacuna / uso operativo |
|---|---|---|
| Next.js browser | Boundary di pagina/root; console con digest; `codiceErrore` nei servizi | Console locale non centralizzata; ora tre eventi di sola categoria nei log Netlify |
| API, render, Server Action, proxy Next | Log runtime Netlify; risposte HTTP | Hook nativo `onRequestError` aggiunge codice fisso e tipo di esecuzione |
| Netlify Functions/Edge | Log deploy e runtime, Observability per stato/funzione | Diagnosi nativa; nessun drain, account o SDK aggiunto |
| Supabase Edge | Log invocazioni/runtime già presenti | Lettura dashboard; nessun cambiamento alle funzioni o alle loro credenziali |
| Stripe webhook | Firma/deduplica, fail-closed `PAYMENTS_ENABLED`, errori 500 e log RPC | Predisposto, pagamenti spenti. Nessun evento reale o richiesta di prova a Stripe |
| Payout e rimborsi | Job ogni 6h; gate separati scheduler/pagamenti; sanità trattenuti >24h | Il monitor osserva run/freschezza, non invoca il job |
| Auth | Log Supabase Auth/audit; codici applicativi; rate limit esistente | Lettura manuale di picchi 401/403/429/5xx; nessun export di email, sessioni o IP |
| Errori critici | Boundary globale, log nativi crash/timeout | Aggiunti eventi JS `error`/`unhandledrejection`. Processo terminato/OOM prima dell'hook richiede log infrastruttura |
| Backup | Backup cifrato B2 e freshness watch con issue deduplicata | Riutilizzato, non duplicato; ultimo run freshness `42195738124` verde |

Il job payout è **già attivo** (`PAYOUTS_SCHEDULER_ENABLED=true`), non abilitato
da OBS-01. Run `42225974570` verde: `enabled=false batch=50 auto=0
trasferiti=0 gia=0 bloccati=0`. Sono due gate diversi: pagamenti spenti anche
con scheduler acceso. Non è stato avviato manualmente né modificato.

## Soluzione minima implementata

1. `src/instrumentation.ts`: hook Next 16.4.3, codice `server_error` e un tipo
   nell'elenco chiuso render/route/action/proxy/unknown. Non legge errore,
   request, header, URL, messaggio, stack, digest o sessione. Nessun SDK.
2. `instrumentation-client.ts` e boundary esistente: solo `client_error`,
   `client_rejection`, `client_boundary`. POST a `/api/technical-events`,
   `credentials: omit`, `referrerPolicy: no-referrer`. Una segnalazione per
   categoria/minuto/tab, nessun identificatore persistente, nessun retry.
   Il trasporto che fallisce viene assorbito, evitando cicli di errori.
3. Collector stesso origin: elenco chiuso, corpo letto a flusso max 32 byte,
   media type controllato, rifiuto cross-site/origin estraneo, 30 tentativi/minuto
   per istanza calda, risposte no-store. Testo arbitrario rifiutato senza log.
   Il limite non è distribuito e non costituisce protezione DDoS/autenticazione.
   I report browser sono segnalazioni **non fidate**, anche se formalmente validi.
4. `/api/health`: liveness dinamica e no-store, risponde solo
   `{"status":"ok","service":"vinea-next"}`. Nessuna dipendenza, database,
   sessione o credenziale; non certifica DB/Auth/pagamenti.
5. Workflow `Vinea - technical heartbeat`, solo main, ogni 30 minuti (UTC
   `17,47`), timeout 3 minuti. GET al solo health pubblico, controlla in sola
   lettura stato e ultimi run main del payout se il gate scheduler è `true`.
   Allarme sul più recente completato fallito o nessun successo da 12h
   (cadenza 6h + tolleranza 6h: i run osservati mostrano ritardi GitHub).
   Non legge log/payload del payout e non chiama Supabase o Stripe.
6. Un'issue GitHub del bot con titolo `[OBS-01] Technical heartbeat`, marker
   riconoscibile e soli codici chiusi, menzione dell'owner. Si aggiorna solo se
   cambiano le cause. **Al recupero NON si chiude da sola** (WI-015, issue #322): riceve una nota una volta sola e la
   chiude una persona dopo aver verificato causa e risoluzione. Usa il `github.token` effimero già
   fornito da Actions, con contents/actions read e issues write; nessun nuovo
   secret. Test eseguiti nel gate esistente `Continuity scripts`.

## Privacy e retention

I nuovi record applicativi non contengono PII o identificatori collegabili agli
utenti. Non vengono raccolti stack, breadcrumb, schermate, replay, messaggi,
URL, query, body, cookie, token o credenziali. Il formato è
`[VINEA_OBS] {"event":"…"}` (server: anche `kind`). Tempo e request ID sono
metadati del registro della piattaforma, non campi inviati dal client.

Questo non riscrive i log infrastrutturali già prodotti da Netlify/Supabase:
possono contenere IP, URL, metadati Auth e messaggi del framework. Next può
stampare autonomamente un'eccezione prima/dopo il nostro hook. I log storici
Stripe/payout contengono anche identificativi di evento/ordine/rimborso e codici
RPC. Nessuno di questi viene copiato in issue, artefatti o nuovi servizi.
Non dichiarare che l'intera infrastruttura sia priva di dati personali.

- Netlify Personal: Observability ultime 24h; function/edge log almeno 24h,
  fino a 7 giorni su alcuni piani. Usare **24h come finestra operativa**; la
  retention effettiva dei singoli log del piano non è stata modificata.
  Fonti: [Observability](https://docs.netlify.com/manage/monitoring/observability/overview/),
  [Function logs](https://docs.netlify.com/build/functions/logs/),
  [Edge logs](https://docs.netlify.com/build/edge-functions/get-started/).
- Supabase Pro già sottoscritto: 7 giorni di log secondo
  [listino corrente](https://supabase.com/pricing). Nessun drain attivato;
  non confondere retention log con persistenza delle tabelle di audit del DB.
- Actions: impostazione letta via API, log/artefatti 90 giorni (massimo 90).
  Nessun nuovo artefatto di telemetria caricato; le issue di allarme restano
  nello storico pubblico con soli codici. La loro chiusura non le cancella.
- Contatori client/collector solo in memoria, eliminati con tab/istanza; finestra
  un minuto. Nessun database di osservabilità o politica di retention aggiuntiva.

## Alert e responsabilità

Responsabile primario: **Enrico**, owner `enricopuntog-cpu`. Il delegato di
emergenza resta non nominato secondo il contesto corrente: nessun nuovo accesso
o destinatario introdotto. Canale: issue con menzione + workflow fallito nelle
notifiche Actions. Consegna email/push dipende dalle preferenze personali GitHub
e non è stata certificata; l'issue è il registro verificabile.

| Segnale | Soglia / canale | Intervento |
|---|---|---|
| Health non 200, risposta diversa, timeout/rete | Primo controllo fallito → issue; ripetizione 30 minuti, ritardi GitHub possibili | Enrico apre Netlify deploy/functions, verifica stato provider e ultimo SHA; ripristino secondo runbook incidenti esistente |
| Payout scheduler disattivo con gate acceso, ultimo job fallito | Issue; freshness successo 12h | Leggere run e log riservati Supabase, distinguere `payments_enabled=false`; nessun retry o movimento automatico dall'osservatore |
| Backup vecchio/incompleto | Freshness watch esistente, soglia 20h | Seguire runbook backup, senza duplicare issue nel nuovo monitor |
| `[VINEA_OBS]`, 5xx, Auth 401/403/429 anomali | **Revisione manuale almeno quotidiana in beta**, entro le finestre dei log | Correlare timestamp/deploy/request ID nel dashboard; non copiare dati utente in issue pubbliche |
| Webhook 5xx, prelievi/rimborsi falliti | Checklist pre-Stripe sotto; oggi log e job esistenti | Gestione operativa e notifiche Stripe da confermare prima dell'attivazione commerciale |

Il monitor stesso dipende da GitHub: se schedule viene disattivato o non parte,
non può segnalare la propria assenza. Enrico verifica quotidianamente l'ultimo
run verde; un osservatore indipendente 24/7 richiederebbe una scelta separata.
Non viene promesso un SLA o una reperibilità mai concordata.

## Pronto ora, predisposto e proposte non attivate

**Utilizzabile ora dopo deploy:** log tecnici Next/browser, dashboard nativi,
health e heartbeat, allarmi sui run payout e backup. Nessuna nuova dipendenza,
credenziale, migration o configurazione commerciale.

**Predisposto ma non chiuso fino a Stripe:** verificare notifiche native Stripe
sulle consegne webhook fallite e responsabilità; la 503 intenzionale del gate
spento non va usata come probe di guasto. Non simulare webhook in Production.
Il runner esistente rileva `falliti` e trattenuti >24h, ma **non controlla**
`prelievi_falliti` e `rimborsi_accessori_falliti` già restituiti dalla function:
un job può quindi risultare verde nonostante questi contatori. Nessuna modifica
Stripe/payout qui. Prima dell'attivazione serve intervento autorizzato sul
solo osservatore dei contatori e prova con fake, più monitoraggio dell'età delle
code; freschezza del job non prova che una coda sia vuota o avanzi.

**Decisioni opzionali, nessuna attivazione:** mantenere gli strumenti esistenti
è la proposta raccomandata. Costo fisso aggiuntivo del codice: nessun abbonamento.
Actions standard su repository pubblico e nessun runner a pagamento introdotto;
circa 1.440 GET health/mese, entro l'uso del piano hosting corrente. I report
browser consumano normali invocazioni/crediti Netlify: volume non garantibile,
nessun upgrade o acquisto automatico autorizzato da questo task.

Per notifica su ogni evento, raggruppamento stack, storico lungo e monitoraggio
indipendente servirebbero credenziali di lettura per automazione o un provider
esterno e una revisione privacy. Non necessari alla predisposizione minima.
Un drain Supabase Pro costa pubblicamente **60 USD/mese per drain/progetto**,
oltre destinazione/uso; Netlify Log Drains è Enterprise, prezzo da preventivo.
Beneficio: export/ricerca centralizzata; limiti: costo e trasferimento di log
con dati da filtrare. Nessuno dei due proposto per attivazione ora.
Fonti: [Supabase](https://supabase.com/pricing),
[Netlify logs](https://docs.netlify.com/build/functions/logs/).

## Prove e consegna

Prove mirate: 13 test frontend (9 nuovi + 4 protezione log esistente)
e 42 test Node (8 heartbeat + 34 governance workflow), tutti verdi.
Coprono corpo/volume/origine, PII sintetica scartata, invio senza credenziali,
deduplica/recupero alert, guasto e assenza del job, nessuna chiamata finanziaria.
Typecheck e lint dei file modificati verdi. Soglia frontend 3484 → 3493.

Totale frontend mirato: 61/61 (9 nuovi, 4 protezione log, 34 contratti, 14 pagine errore). Ulteriori test mirati: 34 di contratto beta/admin e 14 pagine di errore verdi; typecheck, lint mirato e build di produzione verdi. Prova runtime reale Next 16.4.3 su loopback, browser Chromium tramite Edge headless (gia installato), credenziali fittizie e rete browser esterna bloccata: errore API e render, JS globale, Promise non gestita e boundary registrati in 20.926 ms (21 secondi); record senza dati sensibili, POST privi di cookie/Authorization/referrer. Evidenza locale ignorata: frontend-next/e2e/artifacts/obs-01-runtime.json. Runner riproducibile: `cd frontend-next` e `node scripts/observability-smoke.mjs`, solo worktree senza file .env. Crea due route effimere e le elimina in finally, termina esclusivamente il processo locale di cui ha ottenuto il PID.

Il primo giro reale ha rilevato 403 per report legittimi: Next normalizza request.url a localhost, mentre Origin conserva l host reale. Corretto il confronto con Host e aggiunto test di regressione, incluso Origin null. Nessuna modifica alle origini fidate per auth/pagamenti. Review manuale su diff, privacy, limiti del collector, privilegi workflow e pulizia delle fixture: nessun rilievo bloccante; limiti operativi sopra restano espliciti. Non e una review indipendente di un secondo agente.

Implementazione e review tecnica completate. Il task autorizza PR dedicata, CI e merge/deploy del solo codice senza nuove dipendenze o migrazioni: esiti sulla testa finale e identificativi di distribuzione nella PR e nella consegna. La PR #286 resta esclusa. Prova finale con fixtureRemoved=true; albero processi locale terminato. Il primo tentativo di arresto era stato negato dalla sandbox Windows: pulizia dei soli PID della prova verificata e runner ripetuto con il permesso necessario, exit 0.

## Residui e criterio di chiusura

La predisposizione tecnica non certifica un servizio operativo 24/7. Restano:
consegna delle notifiche all'owner, monitor indipendente del monitor, alert
automatici sui singoli eventi/5xx/Auth e controlli su code rimborsi/prelievi da
chiudere prima di Stripe. Non dichiarare GAP-006 integralmente chiuso solo
perché esistono console/health. Nessuna decisione commerciale, migrazione
Production, modifica Stripe/logistica o avanzamento VPM-023 effettuati.

## Verifica operativa del 7 novembre 2026

I run schedulati hanno risposto healthy. I tre run osservati (`42299588588`, `42326856727` e `42357293970`) presentano due intervalli di 4h11 e 6h54. Il cron ogni 30 minuti non garantisce quel tempo di rilevazione. Deduplica, apertura e chiusura sono coperte da un'API finta. Consegna email o push all'owner non verificata.

Il runner adesso valida e segnala `prelievi_falliti` e `rimborsi_accessori_falliti`. Con pagamenti disattivati entrambi devono valere zero. Confermato il contratto nel sorgente della Edge Function distribuita. Prove Node con fetch finta, 63/63 tra runner, heartbeat e controlli workflow. La prima categoria di errore determina il messaggio del run.

L'età delle code di prelievo e rimborso richiede un segnale separato e una soglia concordata. I log 5xx e Auth restano in revisione manuale. Prima di Stripe servono anche la prova test mode, la verifica della consegna degli alert e le notifiche webhook lato provider.

## Diagnosi di `payout_heartbeat_stale` (3 dicembre 2026, issue #322 e #314)

**Causa: lo scheduler di GitHub Actions esegue molte meno corse di quelle pianificate.** Non è un guasto del job, della
Edge Function o delle credenziali. Solo metadati e righe di esito, nessuna invocazione manuale.

- Workflow `payouts-auto-release.yml` `active`, `PAYOUTS_SCHEDULER_ENABLED=true`, cron `0 */6 * * *` (4 al giorno).
- Tutte le corse pianificate lette sono `success`; le ultime tre riportano `enabled=false`, zero trasferimenti.
- Corse effettive al giorno: 2-3 fino al 30/11, **una sola** il 1, 2 e 3/12. Intervalli: 14,3 h, 25,6 h, 28,4 h,
  oltre la soglia di 12 h.
- Anche l'heartbeat (cron `17,47 * * * *`) il 1, 2 e 3/12 ha girato una volta al giorno, con il solo codice
  `payout_heartbeat_stale`. Come sorveglianza di disponibilità oggi non è efficace.
- #314 fu chiusa il 25/11 dopo un ritorno al verde; #322 resta aperta, con lo stesso codice.

**Non modificati:** soglia, cron, controlli, issue. Alzare la soglia nasconderebbe il segnale; spostare il minuto non è
una correzione dimostrata, perché anche l'heartbeat, che non parte al minuto zero, è rallentato allo stesso modo.

**Prima di attivare i pagamenti** serve uno scheduler affidabile per il rilascio (decisione del founder): con un giro
al giorno un rilascio può tardare oltre 24 ore. Con i pagamenti spenti non ci sono fondi in attesa di quel giro.
La #322 si chiude solo con la risoluzione, non con un singolo controllo verde.

## Intervalli persi dal monitor e che cosa distingue (5 dicembre 2026, issue #322)

**Lacuna corretta.** Il monitor valutava solo l'età dell'ultimo successo nel momento in cui girava. È pianificato dallo
stesso GitHub che ritarda i payout, quindi un buco oltre soglia aperto e richiuso fra due sue corse non risultava mai:
dal 6/11 al 4/12 sono otto (da 13,0 a 14,6 ore). Ora `payout_interval_exceeded` segnala ogni intervallo oltre 12 ore
fra due successi, richiuso nelle ultime 36 ore. La soglia di 12 ore non è cambiata. Con la frequenza osservata il
controllo può restare rosso a lungo: è lo stato reale della pianificazione, non un nuovo guasto.

| Stato | Che cosa si vede | Limite |
|---|---|---|
| 1. job non partito | `payout_heartbeat_stale` in corso, `payout_interval_exceeded` dopo | solo quando il monitor gira |
| 2. job fallito | `payout_job_failed` (l'ultima corsa conclusa) | un rosso seguito da un verde prima del controllo non resta |
| 3. job verde ma invocazione saltata | `payout_invocation_skipped` (step «Esito: invocazione saltata», vedi sotto) | può accadere solo se il valore visto dal job differisce da quello del monitor, per esempio una variabile dell'environment `production-payouts` (nessuna il 5/12) |
| 4. function invocata, pagamenti spenti | job verde, step «Esito: function invocata, pagamenti spenti»; riga del monitor `payout_ultima_riuscita=pagamenti_spenti`; atteso, non è un allarme | l'esito è quello dichiarato dalla function, non una prova indipendente dell'interruttore |
| 5. monitor non eseguito | nulla mentre è fermo; al ritorno restano i buchi dei payout delle ultime 36 ore | la sua assenza non è segnalata da nessuno |

**Non risolto, #322 resta aperta.** La causa è l'avviatore. Servono, con autorizzazione, uno scheduler puntuale per il
rilascio (o una frequenza dichiarata più bassa) e un controllo di mancata esecuzione su un fornitore diverso da GitHub.
Nessun cron, soglia, variabile o interruttore è stato modificato e nessuna function è stata invocata.

## Attestazione dell'invocazione (5 dicembre 2026, issue #322)

Il job dei payout dichiara l'esito in un output chiuso (`saltata`, `pagamenti_spenti`, `pagamenti_accesi`) e tre step
di sola attestazione lo rendono leggibile come **nome e conclusione di uno step**: metadati coperti da `actions: read`,
senza log, annotazioni, payload o identificativi. Un'invocazione fallita non dichiara nulla: il job è rosso e resta
`payout_job_failed`.

Il monitor legge l'ultima corsa riuscita di `main` e quelle riuscite nelle ultime 36 ore, al massimo 8. Il suffisso
`payout_ultima_riuscita=` della sua riga descrive l'ultima corsa **riuscita**, non l'ultima in assoluto. Dopo una
riaccensione di `PAYOUTS_SCHEDULER_ENABLED` le corse saltate mentre era spento restano in finestra:
`payout_invocation_skipped` può comparire fino a 36 ore pur essendo legittimo.

| Codice | Significato | Che cosa fare |
|---|---|---|
| `payout_invocation_skipped` | un job verde non ha invocato la function | confrontare `PAYOUTS_SCHEDULER_ENABLED` del repository con le variabili dell'environment `production-payouts` |
| `payout_invocation_unattested` | l'ultima corsa riuscita non ha alcuno step di esito | atteso fino alla prima corsa pianificata dopo il rilascio; oltre, controllare che gli step del workflow non siano stati rinominati |

Dei cinque stati: pianificazione ferma (`payout_heartbeat_stale`/`payout_interval_exceeded`), job fallito
(`payout_job_failed`), invocazione saltata, invocazione effettiva (pagamenti spenti o accesi). **Sentinel incompleta e
worker fermo** restano dell'osservatore del Company Brain (`COMPANY_BRAIN.md` §10.4), spento. **Osservatore fermo** non
è coperto da nulla: monitor e osservatore girano sullo stesso scheduler che ritarda.

## Mancata esecuzione del monitor: decisione richiesta (non attivata)

Serve un controllo di assenza su un fornitore diverso da GitHub: il monitor chiama un indirizzo a ogni giro e il
servizio avvisa se il segnale non arriva entro la finestra. Opzione più piccola: Healthchecks.io, piano «Hobbyist»,
0 USD al mese per 20 controlli (pagina dei prezzi letta il 5/12; uso commerciale e canali di avviso del piano non
dichiarati in quella pagina: da confermare prima di scegliere). Richiede dal founder: creare l'account, accettare i
termini, inserire l'indirizzo del controllo come secret GitHub. Il segnale non contiene dati. Non copre il ritardo dei
payout, che richiede un avviatore puntuale (decisione separata, prima dei pagamenti). Nessun account, servizio o secret
è stato creato.

**Superato dal capitolo seguente** (stesso giorno): le condizioni del piano sono state verificate e il segnale parte
dall'avviatore puntuale e dall'osservatore, non dal monitor GitHub, che gira troppo di rado per fare da riferimento.

## Avviatore puntuale e controllo di assenza (5 dicembre 2026, issue #322): predisposto, non attivato

**Perché non basta toccare GitHub.** Il monitor è pianificato 48 volte al giorno e gira circa una o due volte: la
frequenza dichiarata non è una garanzia, e un cron più fitto non è una correzione.

**Disegno.** Lo stesso runner (`.github/scripts/payouts-release-job.mjs`) passa a un ospite con un cron proprio, fuori
da GitHub e da Supabase. **Un solo avviatore alla volta:** quando l'ospite è attivo, la variabile GitHub
`PAYOUTS_SCHEDULER_ENABLED` non deve valere `true`; il workflow resta nel repository come ritorno, spento. Chi esegue il
lavoro segnala la propria presenza (`VINEA_PRESENZA_URL`) **solo a esito sano**; un controllo di assenza esterno avvisa
quando il segnale non arriva. Stessa cosa per l'osservatore di Sentinel.

| Che cosa si guasta | Chi se ne accorge |
|---|---|
| l'ospite non avvia, l'invocazione fallisce, restano prelievi incerti o trattenuti oltre 24 ore | controllo di assenza (nessun segnale) |
| Supabase fermo | controllo di assenza: l'invocazione fallisce |
| Sentinel o i worker fermi | osservatore rosso, quindi nessun segnale |
| l'osservatore stesso non gira | controllo di assenza |
| il controllo di assenza fermo | nessuno: nessuno SLA, un solo fornitore |

**Un avviatore alla volta resta la regola.** Un secondo Transfer è escluso dalla chiave di idempotenza e i prelievi
hanno un solo esecutore. Dalla migration `20261210100000` anche lo stato dei payout degli ordini è protetto
(`payout_prepara` dà un reclamo solo, provato da `wipay01` con due sessioni vere), ma il resto del giro non è stato
collaudato con due invocazioni sovrapposte. In Production il 5/12 gli ordini sono zero.

**Payout d'ordine irrisolti** (WI-EXECUTION-06). Esiti dopo il Transfer:

| Esito | Stato | Chi lo ripropone |
|---|---|---|
| successo accertato | `trasferito` | nessuno |
| rifiuto provato dal fornitore | `fallito` | nessuno |
| senza prova (timeout, 5xx, risposta persa o non registrata) | `in_corso` | nessuno; non si contesta e non si riprende |
| fallimento arrivato su un payout già bloccato | resta `bloccato` | nessuno; il giro lo conta fra i falliti |

`payout_sanita()` (solo `service_role`) conta: gli ordini `fallito` non rimborsati per intero; gli `in_corso` incerti o
fermi da oltre 15 minuti; gli ordini rimborsati per intero con Transfer riuscito; i rimborsi Accessori ambigui o falliti
oltre la finestra di 23 ore. Finché un conteggio non è zero il job è rosso, **anche a pagamenti spenti**, e il segnale di
presenza non parte. Il rosso resta finché qualcuno non risolve: un guasto nuovo va letto dai conteggi, non dal colore.

**Non chiamare `payout_prepara` a mano.** La funzione accetta ancora un `fallito`, ma lo porta in `in_corso` e nessun
esecutore consuma quel reclamo: nessun Transfer parte e l'ordine non è più contestabile.

**WI-EXECUTION-07** (migration `20261211100000`): `payout_riconcilia` registra un Transfer d'ordine esistente e
verificato (`docs/PAYOUT_ORDINI_RICONCILIAZIONE_RUNBOOK.md`); un incerto non diventa `fallito` per un rifiuto
successivo; un secondo Transfer non sparisce; il reclamo non parte mentre un evento cambia l'incasso; sono contati
anche i rimborsi parziali con Transfer e i conflitti (`ordini_payout_in_conflitto`, `payout_in_conflitto` nel job).
Dopo la revisione (`20261211110000`): un payout già tentato non rientra in coda passando da una contestazione
(`tentativo_precedente`), l'operatore può registrare un secondo Transfer, e il job elenca tutti i conteggi aperti.

**Ancora aperto, prima di accendere i pagamenti:**

1. nessuna verifica **negativa** né recupero di un `fallito`: quale prova basta, dopo quanto e se ritentare è una
   decisione del founder;
2. un rimborso del vino eseguito presso il fornitore mentre il Transfer è in volo non si può fermare dal database: si
   conta. Serve una regola operativa (runbook) o una politica di reversal;
3. la chiusura di un rimborso Accessori dipende da `charge.refunded` con l'elenco `refunds` nel corpo: da provare con la
   versione dell'API Stripe effettivamente configurata (non verificata);
4. i rimborsi Accessori ambigui non hanno una porta di recupero e quelli `inviato` e mai confermati non sono contati;
5. un ordine già tentato e rientrato in attesa, o respinta la contestazione dopo il Transfer, non ha una porta che lo
   chiuda: resta contato.

**Ordine di rilascio:** le quattro migration (`20261210100000`, `20261211100000`, `20261211110000`, `20261211120000`)
prima o insieme alla Edge Function, con i pagamenti spenti. Con la Edge nuova e il database vecchio il giro risponde 502; con la Edge vecchia e il database nuovo
il job non vede i conflitti.

**Fornitore del controllo, verificato il 5/12 su pagine ufficiali.** Healthchecks.io «Hobbyist»: 20 controlli, la FAQ
ammette il monitoraggio dell'infrastruttura aziendale, avvisi per email, server in Germania, periodo e tolleranza da
60 secondi; **non firma DPA**, conserva IP e user agent del segnale, nessuno SLA
([prezzi](https://healthchecks.io/pricing/), [FAQ](https://healthchecks.io/faq/),
[privacy](https://healthchecks.io/privacy/)). Alternative: Sentry Crons (DPA pubblico, un solo controllo gratuito);
UptimeRobot esclude gli heartbeat dal piano gratuito; Better Stack e Cronitor presentano il gratuito per progetti
personali. Raccomandazione: Healthchecks.io, due controlli (payout: periodo 6 ore, tolleranza 1 ora; osservatore:
periodo 30 minuti, tolleranza 30 minuti).

**Ospite.** Cron di Railway nel progetto esistente: può slittare di alcuni minuti, intervallo minimo 5 minuti, salta il
giro se il precedente è ancora attivo, compreso nel consumo del piano Hobby
([documentazione](https://docs.railway.com/reference/cron-jobs)). `pg_cron` è stato scartato: la risposta di `pg_net`
è asincrona e conservata 6 ore, i controlli del runner andrebbero riscritti in SQL e starebbe sullo stesso fornitore
della cosa sorvegliata.

| Servizio | Impostazioni | Variabili (le inserisce il founder) |
|---|---|---|
| avviatore payout | `RAILWAY_DOCKERFILE_PATH=tools/infra/payouts-release.Dockerfile`, radice del repository, cron `30 */6 * * *`; watch paths: il Dockerfile, il runner, `tools/company-brain/lib/presenza.mjs` | `SUPABASE_URL`, `SUPABASE_ANON_KEY` (publishable), `PAYOUTS_JOB_TOKEN`, `VINEA_PRESENZA_URL`, `PAYOUTS_SCHEDULER_ENABLED=true` per ultima |
| osservatore | immagine di `tools/company-brain/Dockerfile`, comando `bun tools/company-brain/osservatore.mjs` al posto del worker, cron `*/30 * * * *` | `VINEA_OBSERVER_DATABASE_URL` (login solo `brain_monitor_read`), `VINEA_DB_CA_PEM`, `VINEA_PRESENZA_URL` |

**Accensione, in quest'ordine:** (1) variabile GitHub `PAYOUTS_SCHEDULER_ENABLED` diversa da `true` e nessuna corsa del
workflow in volo; (2) sull'ospite `PAYOUTS_SCHEDULER_ENABLED=true`. Prova: un giro con `payouts-release … ok
enabled=false` e `presenza=consegnato`, controllo verde; poi si toglie il cron per una finestra e si verifica che
l'avviso arrivi davvero per email. **Ritorno, in ordine inverso:** prima l'ospite spento (variabile e cron rimossi), poi
la variabile GitHub di nuovo `true`.

**Effetto sul monitor.** Con la variabile GitHub spenta il monitor esistente non controlla più le corse dei payout
(`technical-heartbeat.mjs` le legge solo a variabile `true`): per i payout resta il solo controllo di assenza. Nessun
codice del monitor cambia.

**Decisioni richieste al founder:** servizio Railway (spesa a consumo), account del controllo di assenza e accettazione
dei termini (senza DPA), dove vive il job token (oggi GitHub ed Edge Function: diventa anche Railway).

**La #322 resta aperta.** Finché il founder non decide, nulla cambia. Si chiude solo dopo l'accensione, con le evidenze
della puntualità dell'ospite e dell'avviso di assenza ricevuto.
