# Configurazione degli ambienti

## Monitoraggio tecnico OBS-01

Log Next/browser sullo stesso origin e `/api/health` non richiedono variabili
o credenziali nuove. Il workflow `technical-heartbeat.yml` usa il token Actions
effimero con `issues: write` e legge il gate `PAYOUTS_SCHEDULER_ENABLED` già
esistente; non lo abilita e non invoca funzioni finanziarie. Soglie, privacy,
retention e interventi in [VPM_022C_OBS_01.md](VPM_022C_OBS_01.md).

## Regole generali

- Copiare gli esempi locali, senza modificarli con valori reali nel repository.
- Non versionare mai `.env`, token, chiavi private o segreti webhook.
- Usare ambienti e credenziali separati per sviluppo, staging e produzione.
- In produzione usare solo HTTPS e origini esplicite.
- Dopo l’aggiunta di una variabile aggiornare anche questo documento.

## Hosting del sito: Netlify oggi, Railway in preparazione

Il dominio è ancora servito da Netlify. Le variabili del servizio Railway (quali servono in build, quali sono segrete e
Sealed) sono in [`RAILWAY_CLOUDFLARE.md`](RAILWAY_CLOUDFLARE.md) §3. Fuori da Netlify `AUTH_REDIRECT_ORIGIN` è
obbligatoria e fa anche da base delle anteprime social quando `URL` manca.

## Frontend

File di esempio: `frontend/.env.example`.

| Variabile | Obbligatoria | Descrizione |
|---|---:|---|
| `VITE_API_BASE_URL` | No | Base URL del backend. Vuota usa lo stesso origin; in locale può essere `http://localhost:8001`. |

Tutte le variabili `VITE_*` vengono incluse nel bundle client: non devono mai
contenere segreti.

Esempio locale:

```env
VITE_API_BASE_URL=http://localhost:8001
```

Se frontend e API sono esposti dallo stesso dominio o da un reverse proxy, lasciare
il valore vuoto è la scelta consigliata.

## Stack di destinazione (`frontend-next/` + Supabase)

File di esempio: `frontend-next/.env.example`. `PAYMENTS_ENABLED=false` è il
default obbligatorio finché migrazione, Edge Function, endpoint webhook e
configurazione Stripe di test non sono stati verificati nell'ambiente scelto.

| Variabile | Destinazione | Descrizione |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | client/server | URL progetto Supabase. |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | client/server | Chiave publishable/anon soggetta a RLS. |
| `NEXT_PUBLIC_AUTH_TURNSTILE_SITE_KEY` | client/server | Chiave pubblica del widget Auth. Vuota per default. Configurarla sul frontend prima di autorizzare la verifica nativa in Supabase Auth. Il segreto Turnstile risiede soltanto in Supabase Auth. |
| `SUPABASE_SERVICE_ROLE_KEY` | solo server | Consumer, isolamento e sostituzione in `SECRETS_PRODUCTION.md`; in Netlify va definita nel solo contesto Production. Bypassa RLS. WI-018 la usa dal backend Next per prenotare, pubblicare e riconciliare i media ricodificati. La sua assenza ferma i nuovi upload pubblici. Mai nel browser o nei log. Sul collaudo hosted deve appartenere al solo ramo Supabase isolato ed essere coerente con URL e chiave pubblica della Preview. |
| `MEDIA_MAINTENANCE_ENABLED` | solo server | WI-019. Solo il valore esatto `true` apre `POST /api/manutenzione/media`; altrimenti la route risponde 404. Spenta. |
| `MEDIA_MAINTENANCE_TOKEN` | solo server e ospite della manutenzione | WI-019. Token casuale di almeno 32 caratteri, confrontato a tempo costante. Permette soltanto di chiedere il recupero di un lotto di foto non associate: non è la chiave di servizio. |
| `VINEA_MAINTENANCE_URL`, `VINEA_MAINTENANCE_TOKEN` | `tools/company-brain/manutenzione-media.mjs` (WI-019) | Indirizzo HTTPS della route (HTTP solo su loopback) e lo stesso token. Senza entrambi il processo esce con «non_configurato». |
| `VINEA_NOTIFY_DATABASE_URL` | `tools/company-brain/notifiche.mjs` (WI-019) | Login membro **solo** di `brain_notify`. Nessun canale è scelto: esiste la sola stampa di prova (`--prova`), che non registra recapiti. |
| `VINEA_WORKER_GRACE_SECONDS` | `worker.mjs`, `esecutore.mjs` (WI-019) | Secondi concessi al task in corso dopo SIGTERM prima di annullarne la query, da 0 a 300; 6 per difetto. Il tempo di arresto dell'ospite deve superare questo valore di almeno 3 secondi. |
| `PAYMENTS_ENABLED` | solo server | Kill switch del checkout e del webhook. |
| `NEXT_PUBLIC_PHASE_7_PAYMENTS_ENABLED` | client | Visibilità UI soltanto; non autorizza operazioni. |
| `NEXT_PUBLIC_PAYMENT_ACTIONS_ENABLED` | client | Permette alla UI di tentare il comando finale; soltanto `true` esatto. Non sostituisce `PAYMENTS_ENABLED`. |
| `PAYMENT_ALLOWED_ORIGINS` | Edge Function | Allowlist CORS esatta, separata da virgole. |
| `PAYMENT_REDIRECT_ALLOWED_ORIGINS` | Edge Function | Allowlist server-side dei ritorni Stripe. |
| `PAYMENT_REDIRECT_ORIGIN` | Edge Function | Origin scelta dal server, appartenente all'allowlist. |
| `STRIPE_SECRET_KEY` | Edge Function | Chiave segreta Stripe dell'ambiente. |
| `STRIPE_WEBHOOK_SECRET` | Route Handler | Segreto firma dell'endpoint webhook. |
| `PAYMENTS_WEBHOOK_RATE_LIMIT` | Route Handler | Limite per bucket, default `600`. |
| `PAYMENTS_WEBHOOK_RATE_WINDOW_SECONDS` | Route Handler | Finestra del bucket, default `60`. |
| `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` | client | Chiave publishable del Payment Element. Solo `pk_test_…` fuori produzione. |
| `CONNECT_ACCOUNT_COUNTRY` | Edge Function | Paese degli account Connect Express aperti per i venditori. Default `IT`. |
| `PAYOUTS_SCHEDULER_ENABLED` | variabile GitHub Actions | Autorizza lo scheduler a **invocare** `payouts-release`. **Fallisce chiusa**: soltanto la stringa esatta `true`. Non autorizza nessun payout: quello resta `PAYMENTS_ENABLED`. |
| `PAYOUTS_JOB_TOKEN` | Edge Function | Secondo fattore di `payouts-release`. Indipendente dalla service role key e revocabile da solo. |
| `VINEA_PRESENZA_URL` | avviatore dei payout e `tools/company-brain/osservatore.mjs` (issue #322) | Indirizzo `https` di un controllo di assenza esterno. Il processo lo chiama con una GET senza corpo **solo a esito sano**; assente = nessun segnale. Vale come un segreto: sull'ospite, mai nel repository o in chat. Un controllo per servizio. **Non va impostato nel workflow GitHub.** L'avviatore esterno dei payout e il workflow GitHub non devono essere abilitati insieme (`VPM_022C_OBS_01.md`). |
| `PAYOUTS_BATCH_LIMIT` | Edge Function | Ordini rilasciati per esecuzione, default `50`, massimo `500`. |
| `PACKAGING_ENABLED` | solo server | Gate della selezione imballaggio (Fase 7c). Indipendente da `PAYMENTS_ENABLED`. |
| `NEXT_PUBLIC_PACKAGING_ENABLED` | client | Visibilità UI dell'imballaggio soltanto; non autorizza operazioni. |
| `NEXT_PUBLIC_AI_UI_ENABLED` | client | Visibilità delle tre superfici IA della Fase 10. **Fallisce chiusa**: soltanto la stringa esatta `true` monta la UI; non autorizza chiamate. |
| `NEXT_PUBLIC_AI_ACTIONS_ENABLED` | client | Permette alla UI di tentare le chiamate IA; soltanto `true` esatto. Non sostituisce `AI_ENABLED`. |
| `NEXT_PUBLIC_DEMO_UI_ENABLED` | client | Mostra soltanto il selettore locale Guest/User/Admin; non abilita fallback di dati mock. Assente o diverso da `true` usa sessione e ruolo reali. |
| `NEXT_PUBLIC_CLUBS_ENABLED` | client | Mostra la navigazione Club soltanto con `true` esatto. Non autorizza le route. |
| `CLUBS_ENABLED` | solo server | Gate autoritativo delle route Club. Si aprono soltanto quando anche `NEXT_PUBLIC_CLUBS_ENABLED` e `true`; assente o diverso da `true` risponde 404. |
| `NEXT_PUBLIC_ACCESSORI_ENABLED` | client | Mostra la voce di navigazione Accessori soltanto con `true` esatto. Non autorizza le route. |
| `ACCESSORI_ENABLED` | solo server | Gate delle route pubbliche `/accessori`. Si aprono soltanto quando anche `NEXT_PUBLIC_ACCESSORI_ENABLED` e `true` **e** l'interruttore `visibilita_pubblica` nel database e acceso (spento di default; si accende solo con `public.accessori_admin_visibilita_imposta` chiamata da un admin con il ruolo `accessori_release`, cioe con l'approvazione del titolare: vedi `docs/VPM_015A_ACCESSORI.md`); assente o diverso da `true` risponde 404. L'anteprima per un admin reale (`user_roles`) e le pagine `/admin/accessori` non dipendono da questa variabile. Non attiva vendite: gli Accessori non hanno prezzo, checkout, ordini o pagamenti. |
| `NEXT_PUBLIC_ACCESSORI_NAV_MOBILE` | client | Sostituisce Home con Accessori nella barra mobile soltanto con `true` esatto **e** `NEXT_PUBLIC_ACCESSORI_ENABLED` `true`; da sola non fa nulla. Spenta di default: da accendere solo dopo l'autorizzazione del catalogo. Il marchio nell'header resta il collegamento alla Home. |
| `ACCESSORI_LOGISTICA_ENABLED` | solo server | Mostra la stima di spedizione sulla scheda `/accessori/annunci/[id]` soltanto con `true` esatto (spenta di default). Sotto di essa l'interruttore `logistica_attiva` nel database (si accende solo con `accessori_logistica_admin_imposta` e il ruolo `accessori_release`) e le tariffe `active` con fonte commerciale: senza di esse la stima risponde «non disponibile». Non attiva ordini, pagamenti, vettori ne etichette: vedi `docs/VPM_015B4_LOGISTICA_ACCESSORI.md`. |
| `ACCESSORI_ORDINI_ENABLED` | solo server | Mostra la prenotazione sulla scheda `/accessori/annunci/[id]` e le pagine `/ordini-accessori` soltanto con `true` esatto (spenta di default). Sotto di essa l'interruttore `checkout_attivo` nel database (si accende solo con `accessori_checkout_admin_imposta` e il ruolo `accessori_release`) e la logistica aperta con tariffe `active`: senza di esse nessun ordine nasce. Non attiva pagamenti, Stripe, vettori ne etichette; il pagamento e una funzione privata simulata: vedi `docs/VPM_015B5A_CHECKOUT_ACCESSORI.md`. |
| `NEXT_PUBLIC_MARKET_VALIDATION_ENABLED` | client/server | Visibilità della porta `/beta-test` soltanto; non autorizza scritture. Solo `true` esatto abilita. |
| `MARKET_VALIDATION_ENABLED` | solo server | Gate autoritativo della route e delle azioni Market Validation. Assente o diverso da `true` fallisce chiuso. |
| `MARKET_VALIDATION_QUESTIONNAIRE_V2_ENABLED` | solo server | Rollout del questionario digitale QV2; default `false`, solo `true` esatto abilita il nuovo flusso e le sue azioni. Se OFF resta la guida Beta precedente. In produzione si attiva solo dopo aver verificato la migrazione `20261008220000` (procedura in `docs/market-validation/README.md`); letto a runtime, richiede un nuovo deploy. |
| `MARKET_VALIDATION_SHIPPING_FEE_CENTS` | solo server | Costo demo esclusivo MV, default `1290`. Non legge né modifica tariffe WP6, contributi o commissioni. |
| `AI_ENABLED` | Edge Function | Kill switch delle funzioni AI (Fase 10). **Fallisce chiuso**: assente o diverso da `true` significa spento. |
| `SUPABASE_ANON_KEY` | Edge Function `ai-sommelier` | Iniettata dalla piattaforma, **nessuna variabile nuova**. WI-EXECUTION-18 F la usa insieme al token dell'utente per leggere i riferimenti economici con la sua identità (porte concesse a `authenticated`). Assente o non valida: il Sommelier risponde senza blocco economico, senza errore. |
| `AI_ALLOWED_ORIGINS` | Edge Function | Allowlist CORS delle sole function AI, origini complete separate da virgole. **Non sostituisce `PAYMENT_ALLOWED_ORIGINS`**: le due convivono. |
| `OPENAI_API_KEY` | Edge Function | Chiave del fornitore di prova. Assente, il provider è quello disabilitato e ogni chiamata dà 503. |
| `AI_MODEL_DEFAULT` | Edge Function | Modello usato quando quello del compito non è impostato. Richiede uno snapshot supportato, tariffa standard versionata e tetto monetario. Nessun modello implicito. |
| `AI_MODEL_CHAT` | Edge Function | Modello della chat Sommelier. La decisione 7.1 vuole un modello **per compito**. |
| `AI_MODEL_PAIRING` | Edge Function | Modello dell'abbinamento cibo-vino. |
| `VINEA_WORKER_ENABLED` | worker Company Brain (WI-015) | **Fallisce chiusa**: soltanto `true` esatto avvia `tools/company-brain/worker.mjs`. |
| `VINEA_AGENT_DATABASE_URL` | worker Company Brain (WI-015) | Connessione con il login **dedicato** dell'agente (mai proprietario o `service_role`; fuori da loopback `sslmode=verify-full`). Segreto: non va nel repository. |
| `VINEA_INGEST_ENABLED` | variabile GitHub Actions (WI-015) | Soltanto `true` esatto attiva il passo che invia il segnale al Company Brain in `offsite-backup-freshness`. |
| `VINEA_INGEST_DATABASE_URL` | secret GitHub Actions (WI-015) | Environment `production-backup`. Login membro **solo** di `brain_ingest`; senza, `segnale.mjs` risponde `non_configurato`. |
| `VINEA_WORKER_INTERVAL_MINUTES` | `tools/company-brain/esecutore.mjs` (WI-016) | Minuti fra due lotti, da 5 a 1440. Senza un valore valido l’esecutore periodico non parte. |
| `VINEA_RESEARCH_ENABLED` | `tools/company-brain/acquisizione.mjs` (WI-016) | **Fallisce chiusa**: soltanto `true` esatto invia al database. `--prova` valida il file senza connettersi. |
| `VINEA_RESEARCH_DATABASE_URL` | `tools/company-brain/acquisizione.mjs` (WI-016) | Login membro **solo** di `research_ingest`, registrato con `agente/registra-adattatore.sql` e legato a una fonte autorizzata. Segreto: non va nel repository. |
| `VINEA_OBSERVER_ENABLED` | variabile GitHub Actions (WI-016) | Soltanto `true` esatto avvia l’osservatore nel job `brain-signals` di `technical-heartbeat` (che richiede anche `VINEA_INGEST_ENABLED`). |
| `VINEA_INGEST_DATABASE_URL`, `VINEA_DB_CA_PEM`, `VINEA_OBSERVER_DATABASE_URL` | secret dell’environment `company-brain-ingest` (WI-016) | Environment da creare ristretto al branch `main` **prima** di accendere le variabili. Usati dal job `brain-signals` (heartbeat, salute, CI, osservatore). Il passo di freschezza backup richiede `VINEA_DB_CA_PEM` anche in `production-backup`. |
| `VINEA_DB_CA_PEM` | worker, mittente e osservatore Company Brain (WI-016) | Certificato **pubblico** della CA del progetto. Obbligatorio fuori da loopback: verifica di catena e nome del server, con un solo `sslmode=verify-full` nell’URL. Senza, il processo si ferma; non esiste un ripiego non verificato. Una chiave privata è rifiutata. |
| `VINEA_OBSERVER_DATABASE_URL` | `tools/company-brain/osservatore.mjs` (WI-016) | Login membro **solo** di `brain_monitor_read`. Uscita 0 verde, 1 rosso (fermo, in ritardo o illeggibile), 2 non configurato: l’assenza non è un verde. |
| `VINEA_WORKER_ENABLED` (variabile di repository) | `.github/workflows/company-brain-worker.yml` (WI-016) | Il workflow parte solo a mano, solo da `main` e solo con `true` esatto; non ha pianificazione. Secret `VINEA_AGENT_DATABASE_URL` e `VINEA_DB_CA_PEM` negli environment `company-brain-<agente>`, da creare ristretti a `main` prima di accendere. |
| `AI_MODEL_CATALOGO` | Edge Function | Modello del suggerimento di catalogazione. |
| `AI_MAX_OUTPUT_TOKENS` | Edge Function | Tetto dei token in uscita per chiamata, inclusi quelli di ragionamento, default `800`. |
| `AI_TIMEOUT_SECONDS` | Edge Function | Scadenza unica per connessione, lettura e tutti i tentativi, default `30`, tetto `120`. |
| `AUTH_REDIRECT_ORIGIN` | solo server | Origine dei redirect della callback Auth. Override esplicito per gli ambienti che non sono Netlify; su Netlify si lascia vuota. Non è `NEXT_PUBLIC_*`: il dato serve al solo server. |
| `URL` | solo server | **Riservata Netlify, non si imposta a mano.** Dominio pubblico stabile del sito, dal 14 settembre 2026 `https://vineawineclub.com`; è l'origine dei redirect Auth in produzione ed è già la base canonica di `metadataBase`. Dopo un cambio del dominio principale serve una build nuova: una funzione già distribuita può conservare il valore precedente. |
| `DEPLOY_PRIME_URL` | solo server | **Riservata Netlify, non si imposta a mano.** Dominio della Deploy Preview o del branch deploy corrente. |
| `CONTEXT` | solo server | **Riservata Netlify, non si imposta a mano.** `production`, `deploy-preview`, `branch-deploy` o `dev`; sceglie fra le due precedenti. |
| `VINEA_USE_NEW_SUPABASE_KEYS` | secret delle Edge Function (INFRA-01) | **Fallisce sulla chiave di prima**: solo il valore esatto `true` fa usare `SUPABASE_SECRET_KEYS['default']` (popolata da Supabase) al posto di `SUPABASE_SERVICE_ROLE_KEY`; acceso e senza una `sb_secret_` valida le function falliscono chiuse. Il ritorno è togliere il secret. Sequenza in `SECRETS_PRODUCTION.md` §5. |
| `VINEA_BUILD_STANDALONE` | sola build dell'immagine Docker (INFRA-01) | La imposta il `Dockerfile`; solo il valore esatto `true` produce il server autonomo di Next. Non si imposta nelle piattaforme, in CI o in Netlify. |
| `VINEA_NETLIFY_ANTEPRIME` | build Netlify, solo contesti **non** Production (WI-020) | **Fallisce chiusa**: fuori da Production il comando `ignore` (`frontend-next/scripts/netlify-ignore.sh`) annulla il build, salvo il valore esatto `consentite`; anche allora lo annulla se `SUPABASE_SERVICE_ROLE_KEY` è visibile al build. Un'anteprima usa l'URL Supabase di Production: impostarla solo dopo aver ristretto la chiave a Production e puntato le anteprime a dati non reali. È difesa in profondità, non il confine: un ramo che non contiene il comando, o una chiave limitata alle sole funzioni, lo aggira; il confine resta la configurazione delle variabili e delle Deploy Preview nel pannello Netlify. |

I segreti della Edge Function vanno impostati nell'ambiente Supabase; quelli del
Route Handler nell'ambiente server Next.js. Non copiare la `service_role` in un
file `.env` versionato.

Le variabili e i secret dell'automazione B2 sono elencati nel runbook
[`CONTINUITY_AND_BACKUP_RUNBOOK.md`](CONTINUITY_AND_BACKUP_RUNBOOK.md). Non
appartengono all'ambiente del frontend e non devono essere copiati su Netlify.
Tra queste, la variabile GitHub Actions facoltativa
`BACKUP_ALERT_EXTRA_MENTIONS` elenca i login GitHub aggiuntivi (massimo 3) da
menzionare nell'issue di allarme del freshness watch, per esempio il delegato
di emergenza dopo la nomina; vuota o assente, l'allarme menziona solo l'owner.
Non esiste in nessun `.env`: vive solo nelle variabili del repository.

Dal 23 settembre 2026 i job GitHub Actions che usano secret dichiarano un
environment con *deployment branches* limitati a `main`:
`production-backup` (backup offsite e freshness watch: `SUPABASE_DB_URL`,
`SUPABASE_SERVICE_ROLE_KEY`, `B2_KEY_ID`, `B2_APPLICATION_KEY`) e
`production-payouts` (scheduler dei payout: `SUPABASE_ANON_KEY`,
`PAYOUTS_JOB_TOKEN`). La destinazione dei valori è l'environment, non il
repository: un workflow modificato su un altro branch non deve poterli
leggere (prova negativa superata, anche con `deployment: false`). Dal
23–24 settembre 2026 i valori esistono solo negli environment: a livello di
repository non resta alcun secret, e un secret nuovo va creato nell'environment
del job che lo usa. Le variabili non segrete restano variabili di repository.

### Origine dei redirect della callback Auth

Dal 14 settembre 2026 il dominio principale della beta è
`https://vineawineclub.com`. Dopo un cambio del dominio principale Netlify
serve una nuova build: una funzione già distribuita può conservare il vecchio
`URL`, anche quando il dominio nuovo mostra correttamente la homepage.
Verificare `/auth/callback?next=%2Faccount` e il suo `Location` dopo il deploy.
`next.config.ts` reindirizza solo il vecchio host pubblico
`timely-lokum-43a12e.netlify.app` al dominio acquistato, conservando percorso
e parametri. Nessun redirect generale degli host di anteprima.

Supabase Auth è stato aggiornato sul progetto `pijnmcllmfgjmgsvtcej`:
Site URL `https://vineawineclub.com`; aggiunti i Redirect URLs
`https://vineawineclub.com/auth/callback` e
`https://vineawineclub.com/auth/callback?**` per i parametri `superficie`/`next`.
Le voci preesistenti restano conservate. Verifica con token deliberatamente
non valido: il redirect mantiene dominio, callback e destinazione Account;
nessun account creato e nessuna email inviata. Questa prova non sostituisce
un accesso Google completo con sessione reale.

`frontend-next/src/app/auth/callback/route.ts` costruiva ogni `Location` da
`request.nextUrl.origin`, cioè da un dato che arriva **con la richiesta**. I
cookie di sessione scritti da `exchangeCodeForSession` sono legati
all'hostname: rispondere su un dominio diverso da quello su cui l'utente resta
significa scriverli dove nessuno andrà a rileggerli, e la sessione si perde in
silenzio subito dopo essere stata creata.

L'origine è ora decisa dal server in `frontend-next/src/lib/auth/origine-redirect.ts`,
in ordine di fiducia decrescente:

1. `AUTH_REDIRECT_ORIGIN`, se è un URL assoluto `http`/`https`;
2. `DEPLOY_PRIME_URL`, quando `CONTEXT` dice `deploy-preview` o `branch-deploy`,
   oppure — se `CONTEXT` manca — quando differisce da `URL`;
3. un **alias Netlify dello stesso sito** (`<qualcosa>--<nome-sito>.netlify.app`,
   con `<nome-sito>` ricavato da `URL`), cercato prima nell'host annunciato dal
   bordo e poi nell'origine della richiesta;
4. `URL`, il dominio pubblico stabile — è il caso della produzione Netlify;
5. l'origine della richiesta, **solo** se l'hostname è `localhost`, `127.0.0.1`
   o `::1`, confrontati per intero e mai per suffisso;
6. altrimenti l'origine della richiesta, che è il comportamento precedente alla
   correzione: nessuna regressione, e su Netlify irraggiungibile perché `URL`
   esiste sempre.

### Che cosa esiste davvero a runtime, misurato e non dedotto

Sulla Deploy Preview della PR #45 la risposta di `/auth/callback` ha elencato
le variabili presenti nella Next runtime di Netlify: **c'è soltanto `URL`**.
`CONTEXT`, `DEPLOY_PRIME_URL` e `AUTH_REDIRECT_ORIGIN` **non sono leggibili a
runtime** — sono variabili di *build*. Conseguenze che vincolano il codice:

- una regola che dipende dal solo `CONTEXT` **non scatta mai** su Netlify. La
  prima versione di questo modulo faceva così e rispondeva `netlify-produzione`
  sulla preview, cioè rimandava in produzione chi stava provando la preview:
  la regressione opposta a quella che la PR correggeva;
- **`request.nextUrl.origin` vale il dominio immutabile del deploy**
  (`6a81e37c…--timely-lokum-43a12e.netlify.app`) mentre `Host` e
  `x-forwarded-host` portano quello giusto (`deploy-preview-45--…`). È il
  difetto segnalato all'origine della PR, riprodotto: il dominio buono
  sopravvive **solo nell'intestazione**. Per questo la regola 3 guarda prima
  l'host annunciato e poi `nextUrl`, e non il contrario;
- l'host annunciato **non è creduto sulla parola**: passa solo se è un alias di
  questo sito, quindi un valore falsificato vale al massimo un altro deploy
  nostro e mai un dominio di terzi. Non è un redirect aperto;
- dalle sole variabili di Netlify una preview è **indistinguibile** dalla
  produzione, perché `URL` vale il dominio pubblico in entrambi i casi. È la
  ragione della regola 3;
- la regola 3 **non è fiducia indiscriminata nell'`Host`**: il nome del sito
  viene da `URL`, cioè da un valore del server, e la forma accettata è un
  elenco chiuso. `evil.example`, `x--altro-sito.netlify.app` e
  `timely-lokum-43a12e.netlify.app.evil.example` non passano; i sottodomini
  `<qualcosa>--<sito>.netlify.app` sono riservati da Netlify ai deploy di quel
  sito e non sono rivendicabili da terzi;
- il **dominio immutabile del deploy** (`<24 cifre esadecimali>--<sito>`) è
  escluso esplicitamente: ha la forma di un alias, ma è l'indirizzo di *quel*
  deploy e non del sito;
- con un **dominio personalizzato** nessun alias `.netlify.app` è riconosciuto e
  vince il canonico, che è il comportamento voluto.

`Host` e `X-Forwarded-Host` non vengono mai consultati direttamente. La
risposta porta `X-Vinea-Origine-Sorgente` con il nome della regola che ha
deciso — mai un valore di ambiente — perché su Netlify l'origine del server e
quella della richiesta coincidono e dal solo `Location` non si distinguerebbe
una risoluzione corretta da una coincidenza. È l'header che ha reso visibile
la regressione descritta sopra: il `Location` da solo la faceva passare per
corretta, perché il dominio pubblico è un valore plausibile.

È la stessa forma già usata dai pagamenti, dove `PAYMENT_REDIRECT_ORIGIN` è
scelta dal server e deve appartenere a `PAYMENT_REDIRECT_ALLOWED_ORIGINS`.

### Redirect URLs del progetto Supabase — stato misurato e proposta

> **Lo stato corrente è più in basso.** Le due tabelle di questa sezione sono
> misure del 17 e del 18 agosto 2026, quando il dominio pubblico era l'host
> assegnato da Netlify. Per la configurazione in vigore vedi
> «Stato misurato il 15 settembre 2026».

Il modulo qui sopra decide dove il **nostro server** risponde. Chi decide dove
Supabase **rimanda** è un'altra cosa, e vive nella dashboard del progetto
(Authentication → URL Configuration). Le due si incontrano così: qualunque
valore l'app chieda come `emailRedirectTo`/`redirectTo` viene confrontato con
l'elenco «Redirect URLs», e **se non corrisponde Supabase non rifiuta la
richiesta — ricade in silenzio sul Site URL**. Un errore di configurazione qui
non produce nessun messaggio: produce un utente su un dominio sbagliato.

**Stato misurato il 17 agosto 2026, PRIMA della modifica** — interrogando
`/auth/v1/verify` con un token non valido, una `GET` che non crea utenti, non
scrive e non invia email:

| `redirect_to` chiesto | risolto da Supabase |
| --- | --- |
| `https://timely-lokum-43a12e.netlify.app/auth/callback` | sé stesso — **ammesso** |
| `https://timely-lokum-43a12e.netlify.app` | `http://localhost:3000` |
| `https://timely-lokum-43a12e.netlify.app/qualsiasi` | `http://localhost:3000` |
| `https://timely-lokum-43a12e.netlify.app/auth/callback?next=/home` | `http://localhost:3000` |
| `https://timely-lokum-43a12e.netlify.app/auth/callback/` | `http://localhost:3000` |
| `https://deploy-preview-50--timely-lokum-43a12e.netlify.app/auth/callback` | `http://localhost:3000` |
| `http://localhost:3000/sonda-percorso` | sé stesso (wildcard `/**`) |
| `https://evil.example.com` | `http://localhost:3000` |

Se ne leggono tre fatti. Il **Site URL è `http://localhost:3000`**, ed è lui il
ripiego di ogni valore non riconosciuto. La voce del dominio beta è **esatta e
senza wildcard**: tollera `…/auth/callback` e nient'altro, nemmeno una query o
una barra finale. Le **Deploy Preview non sono coperte**.

**APPLICATA il 18 agosto 2026**, dopo l'autorizzazione esplicita registrata in
sessione secondo la policy allora vigente. È un fatto storico: la policy
corrente di `CLAUDE.md` non richiede un gate separato per la normale modifica
tecnica richiesta dal task, ma impone sempre la verifica preventiva di progetto,
ref, ambiente e stato remoto:

| Campo | Prima | Adesso |
| --- | --- | --- |
| Site URL | `http://localhost:3000` | `https://timely-lokum-43a12e.netlify.app` |
| Redirect URLs | `http://localhost:3000/**`, `https://timely-lokum-43a12e.netlify.app/auth/callback` | le due di prima **+** `https://timely-lokum-43a12e.netlify.app/**` |

La voce esatta `…/auth/callback` è stata **lasciata in elenco** benché il `/**`
ora la copra: toglierla era una cancellazione che nessuno aveva chiesto, ed è
la voce che oggi fa funzionare OAuth.

Il **Site URL** è la voce che conta di più e non era cosmetica: è il ripiego di
ogni valore non riconosciuto, quindi finché restava `localhost:3000` **ogni**
errore futuro di configurazione avrebbe mandato gli utenti su una pagina
irraggiungibile invece che sulla home del sito. È anche il valore che compare
nelle email quando un template usa `{{ .SiteURL }}`.

**Stato misurato il 18 agosto 2026, DOPO la modifica**, con la stessa sonda:

| `redirect_to` chiesto | risolto da Supabase |
| --- | --- |
| `https://timely-lokum-43a12e.netlify.app/auth/callback` | sé stesso — ammesso |
| `https://timely-lokum-43a12e.netlify.app` | sé stesso — **ora ammesso** |
| `https://timely-lokum-43a12e.netlify.app/qualsiasi-percorso` | sé stesso — **ora ammesso** |
| `https://deploy-preview-44--timely-lokum-43a12e.netlify.app/auth/callback` | `https://timely-lokum-43a12e.netlify.app` |
| `https://evil.example.com` | `https://timely-lokum-43a12e.netlify.app` |
| `http://localhost:3000/sonda-locale` | sé stesso (wildcard `/**`, invariato) |

Tre cose che si leggono solo da questa seconda tabella. Il ripiego **non è più
`localhost:3000`**: un valore non riconosciuto adesso finisce sulla home della
beta, ed è esattamente ciò che le righe della preview e di `evil.example.com`
dimostrano. Le **Deploy Preview restano fuori**, come deciso. E il jolly `/**`
**copre anche l'origine nuda**, senza barra finale: era una domanda aperta che
la sola lettura del carattere jolly non chiudeva, e adesso è misurata.

Sulle **Deploy Preview** la scelta era fra due strade con un compromesso reale,
e non andava presa per inerzia:

- **niente wildcard**: si aggiunge a mano
  `https://deploy-preview-<numero>--timely-lokum-43a12e.netlify.app/auth/callback`
  quando serve provare un giro Auth su una PR, e lo si toglie dopo. È la
  procedura già registrata per la #45. Costa un passaggio manuale per PR, non
  allarga nulla in permanenza;
- **wildcard** `https://deploy-preview-*--timely-lokum-43a12e.netlify.app/**`:
  comodo, ma il carattere jolly di Supabase copre un segmento arbitrario, e
  ogni Deploy Preview di **qualunque** PR — anche di un contributo esterno, se
  un giorno ce ne fossero — diventa una destinazione valida per un token di
  sessione. Un dominio nostro, ma con dentro codice che nessuno ha ancora
  rivisto.

**Deciso il 18 agosto 2026: nessun wildcard sulle preview**, ed è la strada
applicata. Il vantaggio sarebbe stato la comodità di chi prova; il costo è che
la superficie si allarga in permanenza per un bisogno occasionale. Per provare
un giro Auth su una PR si aggiunge a mano la voce di quella preview e la si
toglie dopo, come già fatto per la #45.

Due conseguenze da non perdere di vista. Con `…netlify.app/**` in elenco, il
vincolo «nessuna query string» di `lib/auth/ritorno-auth.ts` **è decaduto**:
quel modulo continua a rispettarlo — non produce query né barra finale — ma per
scelta, non più per necessità, e il suo commento dice ora quale delle due cose
è. Descriveva uno stato misurato, non una legge di natura, ed è cambiato lo
stato. E poiché le preview restano fuori, **un giro di conferma email va
provato sul dominio di produzione**: sulla Deploy Preview di una PR fallirebbe
per configurazione, non per un difetto del codice, e leggerlo al contrario
manderebbe a caccia del bug sbagliato.

`NEXT_PUBLIC_AI_UI_ENABLED`, `NEXT_PUBLIC_AI_ACTIONS_ENABLED` e `AI_ENABLED`
non sono intercambiabili. Le prime due sono leggibili e modificabili nel
browser e controllano soltanto il montaggio di Sommelier, assistente di
catalogazione e abbinamenti e il tentativo locale di azione. L'ultima resta
privata
nell'ambiente delle Edge Function ed è il gate autoritativo: rendere visibile
la UI non abilita il provider, non aggira autenticazione, stato utente o rate
limit e non rende pubblica alcuna chiave.

### Stato misurato il 15 settembre 2026 — dominio proprio `vineawineclub.com`

La beta ha un dominio di proprietà, `https://vineawineclub.com`, e la
configurazione Auth è stata spostata su di esso. Le due tabelle precedenti
restano vere **alle loro date** e non vanno lette come stato corrente.

Rimisurato con la stessa sonda di sola lettura — `GET /auth/v1/verify` con un
token deliberatamente non valido, che non crea utenti, non scrive e non invia
email — sul progetto `pijnmcllmfgjmgsvtcej`:

| `redirect_to` chiesto | risolto da Supabase |
| --- | --- |
| `https://vineawineclub.com/auth/callback` | sé stesso — ammesso |
| `https://vineawineclub.com/auth/callback?superficie=accedi` | sé stesso, query conservata — ammesso |
| `https://vineawineclub.com/qualsiasi-percorso` | sé stesso — ammesso |
| `https://vineawineclub.com/a/b/c/d` | sé stesso — ammesso |
| `https://vineawineclub.com` senza percorso | `https://vineawineclub.com/` |
| `https://timely-lokum-43a12e.netlify.app/auth/callback` | sé stesso — ancora ammesso |
| `https://timely-lokum-43a12e.netlify.app/qualsiasi` | sé stesso — ancora ammesso |
| `https://timely-lokum-43a12e.netlify.app` senza percorso | `https://vineawineclub.com/` |
| `https://www.vineawineclub.com/auth/callback` | `https://vineawineclub.com/` |
| `https://sub.vineawineclub.com/auth/callback` | `https://vineawineclub.com/` |
| `http://vineawineclub.com/auth/callback` (schema `http`) | `https://vineawineclub.com/` |
| `https://vineawineclub.com.evil.example/qualsiasi` | `https://vineawineclub.com/` |
| `https://deploy-preview-99--timely-lokum-43a12e.netlify.app/auth/callback` | `https://vineawineclub.com/` |
| `https://evil.example.com` | `https://vineawineclub.com/` |
| `http://localhost:3000/a/b` | sé stesso (wildcard `/**`, invariato) |
| `http://localhost:9999/sonda` | `https://vineawineclub.com/` |
| `http://127.0.0.1:9999/sonda` | sé stesso |
| `http://[::1]:3000/sonda` | sé stesso |

Quello che si legge, distinguendo il misurato dal supposto:

- **il Site URL è `https://vineawineclub.com`**, ed è il ripiego di ogni valore
  non riconosciuto. Non è più né `localhost:3000` né l'host Netlify;
- il comportamento effettivo del dominio proprio è quello di una voce
  `https://vineawineclub.com/**`. Questa sessione ha misurato il
  **comportamento**, non ha letto l'elenco della dashboard: sono due cose
  diverse e la seconda non è accessibile da qui;
- l'host Netlify **non è stato rimosso** dall'elenco: `…netlify.app/auth/callback`
  e `…netlify.app/qualsiasi` sono ancora destinazioni valide. Non è un difetto —
  quell'host oggi risponde `308` verso il dominio proprio conservando il
  percorso — ma è superficie che resta aperta e va tolta deliberatamente, non
  per inerzia;
- `www`, un sottodominio qualunque, lo schema `http` e un suffisso ostile
  **non** passano: il confronto è per URL intero e non per prefisso;
- le **Deploy Preview restano fuori**, come deciso il 18 agosto 2026.

**Una riga della tabella del 18 agosto 2026 va corretta.** Quella misura
concludeva che «il jolly `/**` copre anche l'origine nuda, senza barra finale».
Non era misurabile allora: l'origine nuda dell'host Netlify coincideva con il
Site URL di quel momento, quindi «ammessa» e «ricaduta sul ripiego» producevano
lo stesso `Location` e la sonda non poteva distinguerle. Oggi che il Site URL è
un altro dominio la distinzione si vede: `https://timely-lokum-43a12e.netlify.app`
**senza percorso** ricade sul ripiego, mentre lo stesso host con `/` o con un
percorso qualunque è ammesso. **Il jolly `/**` non copre l'origine priva di
percorso**; quando sembra coprirla è perché quell'origine è il Site URL.

Un fatto laterale, misurato e non configurato da noi: gli indirizzi di loopback
`127.0.0.1` e `[::1]` sono accettati **su qualunque porta**, mentre il nome
`localhost` passa solo sulla porta `3000`, che è la voce in elenco. È il
comportamento di GoTrue verso il loopback, e vale la pena saperlo prima di
interpretarlo come una voce di configurazione che qualcuno avrebbe aggiunto.

**Le email di Auth passano da un SMTP proprio.** Dal 14 settembre 2026 il
progetto Supabase usa il custom SMTP di Resend con mittente
`Vinea Wine Club <noreply@vineawineclub.com>`. Non è una variabile di questo
repository e non va aggiunta a `frontend-next`: vive nella configurazione del
progetto Supabase. `RESEND_API_KEY` in `frontend/docs/BACKEND_CONTRACTS.md`
riguarda le email transazionali del backend legacy, che restano non
configurate. Il mailer di prova incorporato, con il suo
`over_email_send_rate_limit`, non è più la strada in uso.

### Conferma email di registrazione — `token_hash` su `/auth/confirm` (9 ottobre 2026)

**Causa misurata.** Il template «Confirm signup» standard usa
`{{ .ConfirmationURL }}`: `/auth/v1/verify` conferma l'indirizzo e rimanda a
`/auth/callback?code=…`, il cui scambio PKCE richiede il `code_verifier` che
`signUp` ha scritto nei cookie del **browser che ha registrato**. Il 9 ottobre
2026 (progetto `pijnmcllmfgjmgsvtcej`) una registrazione da Chrome iOS è stata
confermata da Safari iOS: nei log Auth `/signup` 17:42:26, `/verify` riuscito
17:42:56 (`user_signedup`), seconda apertura 17:43:11 «One-time token not
found», login con password 17:44:08, e **nessuna** `POST /token?grant_type=pkce`
dopo la conferma — auth-js fallisce prima della rete. Lo stesso esito è stato
riprodotto sullo stack locale (CLI 2.117.0, tutte le migrazioni) con il link
vecchio aperto senza i cookie del verifier: `/registrati?errore=scambio-non-riuscito`
e nel log del server `PKCE code verifier not found in storage`.

**Correzione.** Flusso Supabase SSR documentato: il template punta a
`{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=email&redirect_to={{ .RedirectTo }}`
e la route `frontend-next/src/app/auth/confirm/route.ts` esegue `verifyOtp`
dal server, scrivendo la sessione nei cookie del browser che apre il link.
Ammessi solo i tipi `email` e `signup`; da `redirect_to` si legge solo `next`
(validato come percorso relativo), mai l'origine; gli errori tornano su
`/accedi` come `conferma-link-non-valido` (scaduto o già usato — GoTrue non li
distingue) o `conferma-non-riuscita`; il `token_hash` non entra in nessun
`Location` né log. Nessuna protezione `HEAD`, ed è una misura: sulla Deploy
Preview della PR #202 una `HEAD` ha raggiunto il gestore `GET` ed è arrivata a
Supabase come `POST /verify`, come la `GET`. Uno scanner di posta che apre il
link consuma quindi il token, esattamente come con il link standard di
Supabase: l'indirizzo risulta già confermato e l'utente atterra sul messaggio
che lo manda ad accedere. Magic link, recupero password e OAuth restano su
`/auth/callback`, invariati.

**Template.** Copia versionata in `supabase/templates/confirm-signup.html`,
collegata a `[auth.email.template.confirmation]` di `supabase/config.toml` per
gli stack locali e CI. Oggetto «Conferma la tua email | Vinea Wine Club», logo
`https://vineawineclub.com/brand/vinea-email-logo-240-v1.png` (ritaglio del
logo approvato generato da `scripts/generate-brand-icons.mjs`). GoTrue rende il
template con `html/template`: i commenti condizionali per Outlook vengono
rimossi (il pulsante resta un link) e `{{ .RedirectTo }}` arriva
percent-encoded. Resend resta il provider SMTP.

**Logo nei client di posta (PR #203).** Il primo invio reale (Outlook iOS)
mostrava il segnaposto di immagine non caricata. Il file era pubblicato e
integro (200, `image/png`, impronta del repository); la causa era l'header
`Cross-Origin-Resource-Policy: same-origin` che `netlify.toml` applica a ogni
file statico: un client che apre l'email in una WebView e carica l'immagine
direttamente (Outlook iOS, Apple Mail senza proxy) la rifiuta
(`net::ERR_BLOCKED_BY_RESPONSE.NotSameOrigin`, riprodotto in Chromium da
un'altra origine). Gmail non è colpito perché scarica dal proprio proxy. Ora
`/brand/*` ha una regola propria (`cross-origin`, `public, max-age=86400`) ed è
escluso dal Proxy Next.js, che gli dava `private, no-store`; il resto del sito
resta `same-origin` (Deploy Preview della PR #203: su `/brand/*` Netlify serve
il solo valore `cross-origin`, non una combinazione delle due regole). Il
template mostra il logo a 80px con `alt=""` e, subito
sotto, «VINEA WINE CLUB» come testo HTML: con le immagini bloccate per privacy
resta un riquadro piccolo e il nome del club. Niente immagini base64, CID o
allegati: GoTrue invia un solo corpo HTML.

**Avatar del mittente.** Il cerchio con le iniziali «VW» è l'avatar generato
dal client per un mittente senza logo. DNS misurato il 9 ottobre 2026: DKIM
Resend (`resend._domainkey`) e SPF del dominio di ritorno `send.` presenti;
DMARC `p=none`; nessun record BIMI. BIMI richiede DMARC in applicazione
(`p=quarantine` o `p=reject`), un logo SVG Tiny PS e, per Gmail e Apple Mail,
un certificato VMC (marchio registrato) o, solo per Gmail, CMC; Outlook (iOS,
Outlook.com, Microsoft 365) non mostra BIMI. Nessun record DNS è stato
modificato e nessun certificato acquistato: sono decisioni del titolare.

**Ordine di attivazione in produzione.** Prima il deploy di `/auth/confirm` e
del logo e la loro verifica (`GET` con token non valido → 303 su
`/accedi?errore=conferma-link-non-valido`, logo 200), **poi** il template nel
progetto Supabase: mai email che puntano a una route assente. Le email già
inviate con il link vecchio continuano a funzionare nello stesso browser.
Rollback: ripristinare nel progetto il template precedente
(`{{ .ConfirmationURL }}`); la route può restare distribuita senza effetti.

### Altri template Auth e notifiche di sicurezza (13 ottobre 2026)

Invito, magic link, cambio email, recupero password e riautenticazione, più le
sette notifiche di sicurezza, hanno template italiani versionati in
`supabase/templates/` con lo scheletro di «Confirm signup». I flussi a link
restano sul link standard `{{ .ConfirmationURL }}` (`/auth/confirm` accetta solo
`email`/`signup`); la riautenticazione mostra solo `{{ .Token }}`. In
`supabase/config.toml` valgono per gli stack locali e CI, notifiche spente.
**Nel progetto di produzione vanno pubblicati a mano**: oggetti, file,
variabili, procedura, rollback e limiti in `docs/EMAIL_AUTH_TEMPLATES.md`.
Nessuna variabile d'ambiente nuova.

### Matrice della beta Netlify

I default versionati in `.env.example` restano tutti `false`. Il Deploy Preview
della PR #44 applica invece la matrice seguente nell'ambiente Netlify; i valori
pubblici Supabase non sono riportati in documentazione.

| Capacità | Flag UI futura | Flag azione futura | Gate server futuro | Esito beta |
|---|---:|---:|---:|---|
| IA | `NEXT_PUBLIC_AI_UI_ENABLED=true` | `NEXT_PUBLIC_AI_ACTIONS_ENABLED=false` | `AI_ENABLED=false` | Superfici visibili, comando bloccato prima del client IA. |
| Checkout/pagamento | `NEXT_PUBLIC_PHASE_7_PAYMENTS_ENABLED=true` | `NEXT_PUBLIC_PAYMENT_ACTIONS_ENABLED=false` | `PAYMENTS_ENABLED=false` | Checkout completo fino al metodo, nessun ordine o addebito. |
| Packaging/spedizione | `NEXT_PUBLIC_PACKAGING_ENABLED=true` | n/a | `PACKAGING_ENABLED=false` | Preferenze locali interattive, nessuna prenotazione provider. |
| Ruolo demo | `NEXT_PUBLIC_DEMO_UI_ENABLED=false` | n/a | RLS e `user_roles` | Guest/User/Admin derivano dalla sessione reale. |

La configurazione operativa del Deploy Preview è stata applicata il 16 agosto
2026 con autorizzazioni distinte: callback Auth temporaneo, gate Edge Function
`AI_ENABLED=false` e `PAYMENTS_ENABLED=false`, nessun service role e nessuna
chiave IA o Stripe su Netlify. La procedura e gli identificativi non sensibili
sono in `docs/BETA_NETLIFY.md`.

### Dati visibili nella beta

Le route pubbliche non ripiegano su store demo quando Supabase manca: messaggi,
notifiche, moderazione, profilo e catalogo mostrano uno stato vuoto o un errore
esplicito. Proposte e richiesta foto usano rispettivamente le RPC Phase 7 e i
servizi Phase 8. Preferiti, follow, Club, promemoria, profilo dimostrativo,
personalizzazioni della cantina non persistite e punti logistici inventati non
sono montati. `NEXT_PUBLIC_DEMO_UI_ENABLED` non cambia questo confine.

### Fase 10 — perché `AI_ENABLED` è diverso dagli altri flag

Le corse d'integrazione misurate l'11 agosto 2026 distribuirono **tutte** le Edge
Function insieme entro un minuto, con l'ambiente presente in quel momento; la
misura è registrata nella decisione 7.10 di `PHASE_10_AI_SERVICE_SPEC.md`. Non è
una garanzia che ogni merge avvii o completi la distribuzione: dopo il merge si
verificano corsa e stato remoto. Poiché però anche un merge che non tocca una
function può ridistribuirla, il suo ambiente si configura e si verifica **prima**
del merge che può attivarla, mai dopo. Il flag non è una comodità operativa ma
la protezione che rende sicura una distribuzione senza chiavi.

`AI_ENABLED` è quindi **fail-closed per costruzione**: la function controlla
`!== "true"` e risponde 503. Non c'è nessun default permissivo, e nessun ramo in
cui l'assenza della variabile significhi «accesa». La decisione 7.11 assegna a
Enrico la configurazione di chiavi e budget entro il **18 agosto 2026**; il flag
esiste perché la fase resti innocua anche se quella data non viene rispettata.

Il timeout applicativo va tenuto **un ordine di grandezza sotto** il limite di
piattaforma: Supabase chiude una richiesta ferma da 150 s con un 504 di gateway,
che non ha corpo, non porta il nostro messaggio generico e non è distinguibile da
un guasto nostro. Alzare `AI_TIMEOUT_SECONDS` verso quel limite significa
scambiare un fallimento descrivibile con uno che non lo è.

Il tetto di spesa **non** sta in queste variabili: sta sul conto del fornitore
(decisione 7.11). Un tetto applicato da noi ferma i nostri utenti; un limite di
spesa configurato sul provider ferma anche una chiave che è uscita, che è il caso
in cui il denaro si perde davvero.

`PACKAGING_ENABLED` è **scollegata** da `PAYMENTS_ENABLED`, ed è un requisito
della Fase 7c e non una svista: l'imballaggio deve poter restare visibile con i
pagamenti spenti, e i pagamenti devono poter essere accesi senza che
l'imballaggio compaia. In Fase 7c il fornitore di imballaggio è **finto** —
nessuna chiamata esterna, nessun endpoint, nessuna credenziale — quindi non
esiste alcuna variabile con un URL o un segreto di fornitore, e la sua comparsa
in futuro sarà il segnale che il provider ha smesso di essere finto.

Con `PACKAGING_ENABLED=true` e `PAYMENTS_ENABLED=false` un ordine nasce con
`addebito_totale_cents` più alto di `totale_cents` e nessun addebito reale
dietro. È coerente, perché nessun addebito reale esiste comunque, ma è uno stato
da conoscere in anticipo.

`PAYMENTS_ENABLED` è il kill switch di **tutta** la verticale pagamenti, non del
solo checkout. `payments-checkout`, `connect-onboarding` e il Route Handler del
webhook rispondono `503` quando non è `true`. `payouts-release` fa una sola
eccezione sicura: dopo aver verificato anon JWT e job token risponde `200` con il
controllo read-only degli ordini trattenuti oltre 24 ore, ma non reclama ordini e
non chiama Stripe. L'onboarding resta bloccato perché apre account veri presso il
fornitore, anche in test mode.

Il workflow `.github/workflows/payouts-auto-release.yml` è governato dalla
variabile GitHub Actions `PAYOUTS_SCHEDULER_ENABLED`, che **fallisce chiusa**:
assente, vuota o diversa dalla stringa esatta `true`, il runner non legge nessun
secret, non emette nessuna richiesta HTTP e termina con successo registrando una
notice `Payouts scheduler disabilitato`. Uno scheduler mai autorizzato smette
così di produrre fallimenti schedulati indistinguibili da uno scheduler rotto.

Con la variabile a `true` il workflow richiede anche la variabile `SUPABASE_URL`
e i secret `SUPABASE_ANON_KEY` e `PAYOUTS_JOB_TOKEN`: la configurazione mancante
diventa un fallimento, non un silenzio.

I due gate sono indipendenti. `PAYOUTS_SCHEDULER_ENABLED` autorizza lo scheduler
a **chiamare** la Edge Function; `PAYMENTS_ENABLED` autorizza la function a
**pagare**. La combinazione `PAYOUTS_SCHEDULER_ENABLED=true` con
`PAYMENTS_ENABLED=false` è quella prevista per verificare invocazione,
autenticazione e sanità della coda in produzione con zero trasferimenti reali.

`SUPABASE_ANON_KEY` ammette la anon legacy (inviata come `apikey` e `Bearer`) o la
publishable key (nel solo `apikey`); una secret key in quello slot ferma il job. Per
`payouts-release`, e per questa sola function, `verify_jwt` è `false` (INFRA-01): il
gateway capisce soltanto le chiavi JWT legacy e l'autorizzazione è il job token,
confrontato prima di leggere chiavi, corpo e database. La service role key non entra
mai in GitHub Actions; resta nell'ambiente server della Edge Function.

Lo stesso valore di `PAYOUTS_JOB_TOKEN` deve essere configurato separatamente
nella Edge Function e nei secret GitHub. Responsabile: Enrico / account
`enricopuntog-cpu`; rotazione ogni 90 giorni e immediata in caso di esposizione
sospetta. La Fase 7g documenta questi requisiti ma non crea né ruota secret.

### Suite browser E2E (solo prova, mai produzione)

Variabili lette soltanto da `frontend-next/playwright.config.ts`, da
`frontend-next/e2e/` e da `frontend-next/scripts/e2e-*`. Non sono variabili
dell'applicazione, non vanno nel bundle e non vanno impostate in Netlify.
Procedura in [`E2E_BROWSER.md`](E2E_BROWSER.md).

| Variabile | Ruolo | Note |
|---|---|---|
| `E2E_SUPABASE_URL`, `E2E_ANON_KEY` | URL e chiave dello stack E2E dedicato | se assenti, da `supabase status` del progetto riservato `vinea_e2e`; l'URL deve essere loopback sulla porta `55321` (VPM-018-FIX-E2E-01), quindi lo stack di sviluppo è rifiutato |
| `E2E_DB_CONTAINER` | container Docker del database | ammesso solo `supabase_db_vinea_e2e`; qualunque altro valore è rifiutato |
| `E2E_APP_PORT` | porta dell'app di prova | predefinita `3100` |
| `E2E_SKIP_BUILD` | iterazione locale | solo il valore `1`; mai in CI. Riusa `.next` solo se l'impronta `.next/e2e-bersaglio.json` (BUILD_ID + URL Supabase) coincide, altrimenti ricostruisce. `E2E_REUSE_SERVER` è stato rimosso (un server riusato può puntare a un altro stack) |
| `E2E_PASSWORD` | password degli utenti di fixture | **generata dalla corsa**, in memoria; non impostarla |
| `E2E_CORSA` | token di possesso della corsa | **generato dal setup**, che scarta un valore ereditato dalla shell; non impostarlo |
| `E2E_CONTENITORE` | serve l'app dall'immagine Docker (INFRA-01) | solo il valore `1`: la suite usa `scripts/e2e-serve-container.mjs` invece di `next start`, con le stesse guardie sullo stack dedicato. A fine corsa `docker rm -f vinea-e2e-app vinea-e2e-rete` se restano |
| `VITE_BASELINE` | sola acquisizione visuale E2E | `1` nelle spec `design-vite` e `ux-final` disattiva le sole asserzioni della correzione per raccogliere il prima; non è una verifica di conformità e non ha effetto nell'app. Il workflow lo imposta soltanto con `suite=ux-prima` |

L'identità dello stack dedicato non è una variabile: è il file
`frontend-next/e2e/.stack-e2e.json` (ignorato da Git) scritto da
`bun run e2e:stack up`, con un nonce che lo stesso comando registra nel database
dello stack.

Nel processo di prova le flag Accessori sono accese (`NEXT_PUBLIC_ACCESSORI_ENABLED`,
`ACCESSORI_ENABLED`), mentre pagamenti e IA restano spenti; il valore di queste
flag in produzione non cambia.

### Catalogo enologico WI-001B (strumenti locali, nessuna variabile di runtime)

Lo staging del catalogo LWIN (`tools/wine-catalog/`, schema `catalog`) non ha variabili per frontend, Edge Function o backend e non è raggiungibile dalla Data API. Gli strumenti da riga di comando leggono:

| Variabile | Dove | Significato |
|---|---|---|
| `CATALOG_DATABASE_URL` | shell locale (loopback) oppure, con `--cloud`, segreto dell'environment protetto (mai da riga di comando) | URL del PostgreSQL **locale** (loopback) per `lwin-load.mjs`, `test/pg-integration.mjs`, `test/pg-crash.mjs`, `bench/measure.mjs`. Gli strumenti rifiutano qualunque host non loopback. L'import completo di Production richiede un'autorizzazione separata. |
| `CATALOG_CLOUD_IMPORT` | environment GitHub `catalog-cloud-import` (mai di default) | Interruttore dell'import cloud (WI-001C): vale solo `enabled`. Senza, `lwin-load.mjs --cloud` rifiuta. Il workflow `wine-catalog-cloud-import.yml` è inoltre spento finché la variabile di repository `CATALOG_CLOUD_IMPORT_ENABLED` non vale `true`. |
| `CATALOG_INPUT_URL` | segreto dell'environment `catalog-cloud-import` | URL firmato a breve scadenza da cui il runner scarica il file LWIN (verificato per SHA-256 prima dell'uso). Mai in repo. |
| `CATALOG_DB_CA_PEM` | segreto dell'environment `catalog-cloud-import` (o shell locale per prove) | Certificato CA **pubblico** del progetto Supabase (PEM) con cui `lwin-load.mjs --cloud` verifica catena e hostname (`sslmode=verify-full`). Alternativa: `--ca-file` (mai entrambe). Obbligatoria in cloud: senza, l'import non parte; un PEM con chiave privata è rifiutato. Nessun file su disco nel workflow. |
| `CATALOG_PRODUCTION_APPROVAL` | NON impostare | `approved:<ref>:<riferimento>`: unica via per un import verso il ref di Production. Nessuna approvazione esiste; richiede una decisione scritta del founder. |
| `VINEA_CRASH_CONTAINER` / `VINEA_CRASH_CONFIRM` | solo shell locale | Il test di crash reale esegue `docker kill` sul contenitore indicato: serve il nome `supabase_db_vinea_wi001b_*` e `VINEA_CRASH_CONFIRM=distruggi-questo-database-locale`. |

Il file `LWINdatabase.xlsx` (CC BY 4.0, `docs/wine-intelligence/SOURCE_REGISTRY.md`) non entra mai nel repository; si passa con `--input`. Test con fixture piccole: non attivare `auto_explain` con `log_min_duration = 0` né generare dataset sintetici da 200.000 righe sul PC (log e WAL riempiono il disco).

## Backend

File di esempio: `backend/.env.example`.

### Runtime e database

| Variabile | Default esempio | Descrizione |
|---|---|---|
| `APP_ENV` | `development` | Ambiente: usare `production` per attivare le validazioni più rigide. |
| `MONGO_URL` | `mongodb://localhost:27017` | URI del database MongoDB. In produzione deve provenire dal secret manager. |
| `DB_NAME` | `vinea_demo` | Nome del database. Usare nomi separati per ambiente. |

Il backend usa Motor e repository asincroni. All’avvio crea gli indici necessari,
inclusi TTL per storico Sommelier e rate limiting.

### CORS

| Variabile | Esempio | Descrizione |
|---|---|---|
| `CORS_ALLOWED_ORIGINS` | `http://localhost:3000,http://localhost:5173` | Lista di origin complete, separate da virgola. |

`*` è rifiutato in produzione. Ogni valore deve contenere solo schema, host ed
eventuale porta, senza percorso. HTTP è ammesso soltanto per host locali quando
`ALLOW_HTTP_LOCAL_REDIRECTS=true`.

### Stripe e redirect

| Variabile | Obbligatoria in produzione | Descrizione |
|---|---:|---|
| `PAYMENT_REDIRECT_ALLOWED_ORIGINS` | Sì | Allowlist delle origin che possono ricevere il ritorno da Stripe. |
| `PAYMENT_REDIRECT_ORIGIN` | Sì | Origin scelta dal server; deve appartenere all’allowlist. |
| `ALLOW_HTTP_LOCAL_REDIRECTS` | No | `true` solo per sviluppo locale; impostare `false` negli ambienti condivisi. |
| `STRIPE_SECRET_KEY` | Sì | Chiave segreta Stripe. Usare `sk_test_…` fuori produzione. |
| `STRIPE_WEBHOOK_SECRET` | Sì | Segreto firma del webhook, specifico dell’endpoint e dell’ambiente. |
| `STRIPE_MODE` | Sì | Etichetta operativa (`test` o `live`) esposta dall’health check. |

Esempio locale:

```env
PAYMENT_REDIRECT_ALLOWED_ORIGINS=http://localhost:3000
PAYMENT_REDIRECT_ORIGIN=http://localhost:3000
ALLOW_HTTP_LOCAL_REDIRECTS=true
STRIPE_SECRET_KEY=sk_test_replace_me
STRIPE_WEBHOOK_SECRET=whsec_replace_me
STRIPE_MODE=test
```

Il client non sceglie l’origin finale. Non inserire URL di preview temporanee.

### Autenticazione

| Variabile | Obbligatoria | Descrizione |
|---|---:|---|
| `AUTH_JWT_ALGORITHM` | Sì | Algoritmo JWT consentito, per esempio `HS256` o `RS256`. |
| `AUTH_JWT_SIGNING_KEY` | Sì in produzione | Segreto HMAC o chiave pubblica PEM usata per verificare il token. |
| `AUTH_JWT_ISSUER` | Consigliata | Issuer atteso (`iss`). |
| `AUTH_JWT_AUDIENCE` | Consigliata | Audience attesa (`aud`). |
| `AUTH_ROLES_CLAIM` | Sì | Nome del claim contenente i ruoli, default `roles`. |

Con algoritmi HMAC, la chiave di produzione deve avere almeno 32 byte. Per un
provider esterno è preferibile verificare firme asimmetriche e impostare sempre
issuer e audience. Il token deve includere almeno `sub` ed `exp`.

L’interfaccia `TokenVerifier` è indipendente dal provider. Il verifier JWT incluso
è una base sostituibile: prima della produzione deve essere configurato e provato
con il provider di identità scelto.

### Provider AI

Il backend legacy costruisce sempre il provider disabilitato. La suite
automatica usa un provider fake iniettato. L'unico percorso previsto per
traffico verso un fornitore è il gateway delle Edge Function.

### Storico Sommelier

| Variabile | Default | Descrizione |
|---|---:|---|
| `SOMMELIER_HISTORY_TTL_DAYS` | `30` | Giorni prima della scadenza automatica. |
| `SOMMELIER_MAX_MESSAGES` | `100` | Numero massimo di messaggi conservati per conversazione. |
| `SOMMELIER_CONTEXT_MESSAGES` | `12` | Messaggi recenti inviati al provider AI. |
| `SOMMELIER_MAX_RESPONSE_CHARS` | `8000` | Limite massimo dei caratteri trasmessi e salvati per risposta. |

Il valore del contesto non può superare il limite massimo. Tutti i valori devono
essere maggiori di zero.

### Rate limiting

| Variabile | Default | Descrizione |
|---|---:|---|
| `PAYMENTS_RATE_LIMIT` | `20` | Richieste pagamento per finestra. |
| `PAYMENTS_RATE_WINDOW_SECONDS` | `60` | Durata finestra pagamenti. |
| `WEBHOOK_RATE_LIMIT` | `600` | Richieste webhook per finestra. |
| `WEBHOOK_RATE_WINDOW_SECONDS` | `60` | Durata finestra webhook. |
| `AI_RATE_LIMIT` | `20` | Richieste AI per finestra. |
| `AI_RATE_WINDOW_SECONDS` | `60` | Durata finestra AI. |

In esecuzione normale il limiter MongoDB è condiviso tra istanze e usa bucket con
TTL. Nei test viene iniettato un limiter in memoria.

## Configurazione minima di produzione

Esempio illustrativo; i valori reali devono provenire da un secret manager:

```env
APP_ENV=production
MONGO_URL=mongodb+srv://REDACTED
DB_NAME=vinea_production

CORS_ALLOWED_ORIGINS=https://app.example.it
PAYMENT_REDIRECT_ALLOWED_ORIGINS=https://app.example.it
PAYMENT_REDIRECT_ORIGIN=https://app.example.it
ALLOW_HTTP_LOCAL_REDIRECTS=false

STRIPE_SECRET_KEY=REDACTED
STRIPE_WEBHOOK_SECRET=REDACTED
STRIPE_MODE=live

AUTH_JWT_ALGORITHM=RS256
AUTH_JWT_SIGNING_KEY=REDACTED_PUBLIC_KEY
AUTH_JWT_ISSUER=https://identity.example.it/
AUTH_JWT_AUDIENCE=vinea-api
AUTH_ROLES_CLAIM=roles

```

Questo esempio non rende l’applicazione production-ready: restano necessarie le
verifiche elencate in `PRE_RELEASE_AUDIT_RESOLVED.md`.
