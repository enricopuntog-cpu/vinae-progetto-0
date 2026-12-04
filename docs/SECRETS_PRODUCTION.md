# Credenziali Production: inventario, isolamento, sostituzione

La regola vincolante è in `CLAUDE.md`, «Secrets — binding, operational P0». Questo documento non la ripete: dice dove
la credenziale è usata, come si contiene e come si sostituisce. Stato al 30 novembre 2026. **Nessun valore è stato
letto**: le verifiche usano analisi statica del codice, nomi dei secret GitHub e metadati dei deploy Netlify.

Non è accertata alcuna divulgazione. La configurazione precedente si tratta comunque come **potenziale esposizione da
contenere**.

## 1. Chi usa la `service_role`

| Consumer | Dove gira, da dove prende la chiave | Uso |
|---|---|---|
| Media pubblici (`lib/images/media-pubblici-server.ts`): `/api/media-pubblici`, `/api/manutenzione/media`, azioni di `/vendi`, analisi delle foto di autenticità | funzione Netlify, variabile `SUPABASE_SERVICE_ROLE_KEY` | RPC riservate, upload Storage, `DELETE` diretto con `apikey` e `Authorization` |
| Webhook Stripe (`app/api/public/webhooks/stripe/route.ts`) | stessa variabile; con `PAYMENTS_ENABLED` spento risponde 503 prima di leggerla | RPC di pagamento |
| Edge `ai-pairing`, `ai-catalogo`, `ai-sommelier` (via `_shared/ai-gate.ts`) | iniettata da Supabase | client amministrativo dopo `auth.getUser` |
| Edge `payments-checkout`, `connect-onboarding` | iniettata da Supabase | come sopra |
| Edge `payouts-release` | iniettata da Supabase | dopo il confronto del job token |
| Backup offsite (`offsite-backup.yml`, `offsite-backup.sh`, `export-supabase-storage.mjs`) | secret dell'environment GitHub `production-backup` | export Storage con `apikey` e `Authorization` |

`disaster-recovery-preflight.sh` controlla il solo nome della variabile. Le suite CI ed E2E usano le chiavi dello stack
locale effimero. `frontend/` e `backend/` non nominano chiavi Supabase. Nessun codice decodifica la chiave o ne presume
il formato (l'unica decodifica JWT riguarda il token dell'utente). Unica eccezione da INFRA-01: la build dell'immagine
si ferma se una variabile **pubblica** inizia come una chiave server o è un JWT `service_role`, e ne stampa il solo
nome. `pg_net` compare solo in un esempio commentato.

**Chiave `anon` legacy** (conta quando si disattivano le legacy, perché cadono insieme): `NEXT_PUBLIC_SUPABASE_ANON_KEY`
del sito, e il secret `SUPABASE_ANON_KEY` di `production-payouts`: `payouts-release-job.mjs` invia come `Bearer` solo
una chiave legacy. Con il ramo Edge di INFRA-01, `payouts-release` ha `verify_jwt = false`.

## 2. Automatismi verificati

- **GitHub:** zero secret di repository e zero secret Dependabot. I secret stanno in `production-backup` e
  `production-payouts`, entrambi ristretti a `main`; `catalog-cloud-import` richiede anche un revisore. Nessun
  `pull_request_target`; i workflow con secret partono da schedule, esecuzione manuale o fine di un altro workflow.
- **Netlify, dichiarato dalla cabina di regia il 30/11 e non riletto:** `SUPABASE_SERVICE_ROLE_KEY` è marcata secret e
  disponibile in Production, Deploy Preview, Branch deploy, Development e Dev server. Non è stata riletta perché per il
  contesto `dev` Netlify restituisce anche i valori segreti, quindi uno strumento di lettura delle variabili non può
  garantire di non restituirne uno.
- **`netlify-ignore.sh`:** è su `main` dal 30/11 (`da7d92a`). Non è sul ramo delle PR #335, #297, #295, #275 e #274,
  e un ramo può modificarlo: **non è il confine**.

## 3. Anteprime potenzialmente esposte

La chiave **non esisteva** in Netlify al collaudo ospitato del 29/11 (controllo per nome, `docs/audits/WI-018-SECURITY-ABUSE.md`)
e le anteprime di quella PR erano di proposito senza chiave. È stata inserita prima del merge di #333
(30/11 00:03:36 UTC). La finestra è quindi ricostruita, non letta dalla data di modifica della variabile.

| Deploy | PR e commit | Creato (UTC) | Valutazione |
|---|---|---|---|
| `6b0cc11bae33973bf32286e9` | #334, `959ff75` | 30/11 00:19:39 | `ready`, una funzione server: **da rimuovere** |
| `6b0d479ee136b427283abdfe` | #335, `ba49969` | 30/11 09:53:34 | `ready`, ramo senza blocco, build con 50 dipendenze aggiornate: **da rimuovere** |
| `6b0c99f5…`, `6b0c9aa5…` | `ee1a28a`, `cc560b3` | 29/11 21:32 e 21:35 | documentate senza chiave; rimuovere anche queste solo se la variabile risulta inserita prima |

Le altre anteprime dal 29/11 risultano annullate. I due deploy letti riportano zero corrispondenze nella scansione dei
segreti di Netlify. Questo non esclude il rischio principale: l'**esecuzione** di codice del ramo con la chiave
disponibile, in build o nella funzione pubblicata.

Secondo la documentazione Netlify, una modifica alle variabili vale **solo per i deploy nuovi**: restringere la chiave
non bonifica un deploy già costruito. Un deploy si elimina dall'interfaccia; quello pubblicato non è eliminabile.
Fonti: [gestione dei deploy](https://docs.netlify.com/deploy/manage-deploys/manage-deploys-overview/),
[variabili nelle funzioni](https://docs.netlify.com/build/functions/environment-variables/),
[Secrets Controller](https://docs.netlify.com/build/environment-variables/secrets-controller/).

## 4. Contenimento (founder, in quest'ordine)

1. Netlify → progetto `timely-lokum-43a12e` → variabili d'ambiente → `SUPABASE_SERVICE_ROLE_KEY`: lasciare il valore
   nel **solo** contesto Production, togliendo Deploy Preview, Branch deploy, Development e Dev server. **Non eliminare
   la variabile**: il successivo deploy Production fermerebbe i nuovi upload.
2. Fino a quando le anteprime non avranno dati e chiavi non Production: disattivare le Deploy Preview e non impostare
   `VINEA_NETLIFY_ANTEPRIME`. La politica «Untrusted deploys» da sola non basta: la build di #335, di Dependabot, è
   partita.
3. Deploys → aprire `6b0d479ee136b427283abdfe` → *Options* → *Delete deploy*; ripetere per `6b0cc11bae33973bf32286e9`.
   Controllare l'elenco per altri deploy di anteprima o di ramo creati dal 29/11 sera. **Mai** il deploy pubblicato
   (oggi `6b0d5431ba20c8ad5e032bd5`).
4. PR #335: non farla ricostruire prima dei punti 1 e 2. Chiuderla o ribasarla è una scelta del founder.

Dopo il punto 3 un agente può controllare, con richieste anonime, che i permalink dei deploy rispondano 404 e che il
sito risponda 200.

**Controllo del 30/11 (INFRA-01, richieste anonime al solo `/api/health`):** `6b0d479e…`, `6b0cc11b…` e l'alias
`deploy-preview-335` rispondono ancora **200**; il contenimento non risulta eseguito. Su #336 e #337 Netlify ha
registrato «Deploy Preview canceled», su #335 «ready». La procedura aggiornata, che comincia fermando tutte le build
(«Stopped builds»), è in [`RAILWAY_CLOUDFLARE.md`](RAILWAY_CLOUDFLARE.md) §7.

## 5. Migrazione a `sb_secret_` / `sb_publishable_`

**Scadenza da verificare nel pannello:** la
[guida Supabase](https://supabase.com/docs/guides/getting-started/migrating-to-new-api-keys) letta il 30/11 dice che
`anon` e `service_role` legacy funzionano **fino alla fine del 2026**.

**Disattivarle non basta a invalidare la vecchia `service_role`.** È un JWT firmato con il segreto legacy; la revoca
completa richiede la migrazione ai
[JWT signing keys](https://supabase.com/docs/guides/auth/signing-keys), con `anon` e `service_role` disattivate prima
di revocare il segreto. Che nel frattempo resti accettabile come `Bearer` è un'inferenza da quella pagina, non provata.
Ruotare il segreto legacy invaliderebbe insieme `anon`, `service_role` e le sessioni: non è la strada proposta.

### 5.1 Compatibilità

Banco `vinea_e2e` del 30/11, CLI 2.117.0, chiavi sintetiche tenute in memoria, **12/12**: RPC riservate (media e
limite del webhook), tabella riservata, controprova con la publishable (`42501`), lettura pubblica, Auth admin, Storage
(creazione bucket, upload SDK, elenco e `DELETE` con `apikey` e `Bearer` identici, solo `apikey`, pulizia).

La [guida alla migrazione](https://supabase.com/docs/guides/getting-started/migrating-to-new-api-keys), riletta il
30/11, dice: le chiavi nuove si inviano nel solo `apikey`; verso le Edge Function un `Authorization` con una chiave
nuova viene rifiutato come JWT non valido; `verify_jwt` capisce **solo** le chiavi legacy; le function ricevono
`SUPABASE_SECRET_KEYS`, un oggetto JSON per nome.

**Non provato:** il gateway **ospitato**, le Edge Function ospitate, Realtime, il backup completo.

| Consumer | Che cosa serve | Stato |
|---|---|---|
| Sito su Railway (media, webhook) | nessun codice: in `SUPABASE_SERVICE_ROLE_KEY` va una secret key **dedicata**; in `NEXT_PUBLIC_SUPABASE_ANON_KEY` la publishable | pronto; da provare sul gateway ospitato |
| Backup offsite | nessun codice: una secret key **distinta**, solo nell'environment `production-backup` | pronto; da provare con il workflow |
| Rilascio payout (job) | la publishable nel solo `apikey`; con la anon legacy la richiesta resta quella di prima; una secret key in quello slot ferma il job | **fatto** (INFRA-01), testato |
| 6 Edge Function | leggere `SUPABASE_SECRET_KEYS['default']` **solo** con il secret `VINEA_USE_NEW_SUPABASE_KEYS` esattamente `true`: un merge non cambia da solo la chiave in uso. Acceso e senza chiave valida, le function falliscono chiuse | preparato sul ramo `claude/infra-01-edge-keys`, **non mergiato** (vedi sotto) |
| `payouts-release` | `verify_jwt = false` per **questa sola** function: la publishable non è un JWT, e il job token precede già ogni accesso | nello stesso ramo |
| Altre 5 Edge Function | restano con `verify_jwt = true`: ricevono il token dell'utente, valido finché firma il segreto legacy. Con i signing keys (fase F) va rivisto; tutte verificano già con `auth.getUser` | nessuna modifica |

Il ramo delle Edge Function tocca `supabase/`: aprirne la PR crea una **Supabase Preview a pagamento** e il merge
ridistribuisce le sei function in Production. La PR si apre solo con l'autorizzazione di spesa del founder.

### 5.2 Sequenza coordinata

| # | Chi | Passo | Controllo senza leggere la chiave | Ritorno |
|---|---|---|---|---|
| A | founder | creare la publishable e **due** secret key: `vinea-web-railway` e `vinea-backup` (le Edge usano `default`) | le legacy restano attive | eliminare le nuove |
| B | agente, con autorizzazione alla Preview | PR del ramo Edge, merge a flag assente | CI, gate DB; le function si comportano come prima | revert |
| C | founder | digitare i valori **nelle piattaforme di destinazione**: Railway (publishable; secret del sito come Sealed), GitHub `production-backup` (secret del backup), `production-payouts` (publishable in `SUPABASE_ANON_KEY`, solo dopo B), Supabase Edge (`VINEA_USE_NEW_SUPABASE_KEYS=true`, solo dopo B). **Netlify non si modifica** e nessun valore passa da Netlify | vedi D | rimettere i valori precedenti, togliere il flag |
| D | founder e agente | upload autenticato dal nuovo runtime; backup e rilascio payout dai loro workflow | prenotazione e oggetto nuovi (sola lettura, soli conteggi); run verdi | come C |
| E | founder, **dopo** il cutover e l'osservazione | controllare «last used», verificare che nessun consumer usi le legacy (anche il deploy Netlify) e **disattivarle** | upload, backup e payout ancora verdi | riattivabili |
| F | founder, decisione separata | signing keys: rivedere `verify_jwt`, ruotare, attendere la scadenza dei token più 15 minuti, **revocare** il segreto legacy | accesso, upload, funzioni | stato «previously used» prima della revoca |

La fase E spegne anche il sito Netlify ancora pubblicato, che usa le chiavi legacy: da lì il ritorno a Netlify non è
più possibile. Per questo viene dopo il cutover.

Con AI e pagamenti spenti, le funzioni AI, checkout, onboarding e il webhook rispondono **prima** di usare la chiave:
il loro 503 non prova la sostituzione. La prova ospitata passa da `payouts-release`, dai media e dal backup.

Dopo la sola fase E la vecchia credenziale non è ancora revocata a tutti gli effetti: il contenimento si chiude con F.

## 6. Checklist unica del founder (stato al 3 dicembre 2026)

**Scadenza.** La [guida Supabase](https://supabase.com/docs/guides/getting-started/migrating-to-new-api-keys), riletta
il 3/12, dice che `anon` e `service_role` legacy funzionano **fino alla fine del 2026**. Al 3/12 le usano ancora: il
sito Netlify che serve l'apice, le sei Edge Function, il backup offsite e il job dei payout. I passi 1–8 e il cutover
vanno chiusi **prima del 31/12**. La data esatta di spegnimento e l'eventuale avviso nel pannello non sono verificati.

**Verificato il 3/12, senza leggere valori.** I secret GitHub `SUPABASE_SERVICE_ROLE_KEY` (`production-backup`) e
`SUPABASE_ANON_KEY` (`production-payouts`) hanno ancora data 23/09: non sostituiti. Le sei function in Production hanno
`verify_jwt = true`. Il bundle di `nuovo.` contiene una publishable e nessun JWT legacy o secret key. Railway
`vinea-web` ha 23 nomi di variabile, senza `STRIPE_WEBHOOK_SECRET` né token di manutenzione. **La secret key di Railway
non è ancora stata esercitata**: zero prenotazioni di upload e nessun oggetto nuovo dal 20/08.

| # | Quando | Azione del founder | Controllo (agente, sola lettura) |
|---|---|---|---|
| 1 | subito | contenimento Netlify del §4: i due deploy rispondono ancora 200 | permalink 404, sito 200 |
| 2 | subito | un upload autenticato su `nuovo.` (Cantina → Vendi → foto) | una prenotazione e un oggetto nuovi |
| 3 | subito | Supabase → API Keys: esistono la publishable, la secret `default` e la secret `vinea-backup`; Railway: `SUPABASE_SERVICE_ROLE_KEY` risulta Sealed | non verificabile da un agente |
| 4 | subito, non dipende dal ramo Edge | GitHub `production-backup` → `SUPABASE_SERVICE_ROLE_KEY` = secret `vinea-backup` (il nome non cambia) | data del secret nuova; run di backup verde |
| 5 | subito | autorizzare la Supabase Preview a pagamento per la PR di `claude/infra-01-edge-keys` | l'agente apre la PR, CI, merge a flag assente |
| 6 | dopo il merge di 5 | GitHub `production-payouts` → `SUPABASE_ANON_KEY` = **publishable** (prima di 5 il job fallirebbe) | run payout verde con `enabled=false` |
| 7 | dopo il merge di 5 | Supabase → Edge Functions → Secrets: `VINEA_USE_NEW_SUPABASE_KEYS=true` | run payout verde: è l'unica function che arriva al database a pagamenti spenti |
| 8 | dopo 4, 6, 7 e il cutover | controllare «last used» delle legacy | upload, backup e payout verdi |
| 9 | dopo l'osservazione, entro il 31/12 | disattivare le legacy (chiude il ritorno a Netlify) | stessi controlli di 8 |
| 10 | decisione separata | JWT signing keys e revoca del segreto legacy (§5.2 F); prima si rivede `verify_jwt` delle altre cinque function | accesso, upload, funzioni |

Fino al passo 9 il ritorno di 4, 6 e 7 è rimettere il valore precedente (dal pannello Supabase) o togliere il flag.
Nessun valore passa da chat, repository o Netlify.
