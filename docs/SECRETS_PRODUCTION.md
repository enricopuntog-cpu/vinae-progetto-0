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
il formato (l'unica decodifica JWT riguarda il token dell'utente). `pg_net` compare solo in un esempio commentato.

**Chiave `anon` legacy** (conta quando si disattivano le legacy, perché cadono insieme): `NEXT_PUBLIC_SUPABASE_ANON_KEY`
del sito, e il secret `SUPABASE_ANON_KEY` di `production-payouts`, che `payouts-release-job.mjs` invia anche come
`Bearer` a una funzione con `verify_jwt = true`.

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

**Non provato:** il gateway **ospitato** (la guida avverte che una chiave nuova in `Authorization` è ammessa solo se
identica ad `apikey`, e descrive un rifiuto a valle: il banco, che emula il gateway, non lo riproduce), le Edge
Function, Realtime, il backup completo.

| Consumer | Che cosa serve |
|---|---|
| Next (media, webhook) e backup | nessuna modifica di codice attesa; cambia il valore. Da confermare sul gateway ospitato |
| 6 Edge Function | **codice**: leggere `SUPABASE_SECRET_KEYS['default']`; finché le legacy sono attive, ripiego su `SUPABASE_SERVICE_ROLE_KEY` |
| `payouts-release` e il suo workflow | **codice**: `verify_jwt = false` (il job token precede già ogni accesso) e invio della publishable nel solo `apikey` |
| Altre Edge Function | `verify_jwt` riceve il token dell'utente: resta valido finché firma il segreto legacy; con i signing keys va spento. Tutte verificano già con `auth.getUser` |
| Browser | cambia il valore di `NEXT_PUBLIC_SUPABASE_ANON_KEY` (il nome può restare) e serve un nuovo build |

### 5.2 Sequenza coordinata

| # | Chi | Passo | Controllo senza leggere la chiave | Ritorno |
|---|---|---|---|---|
| A | founder | creare publishable e secret key, una secret per componente (sito, backup; le Edge usano `default`) | le legacy restano attive | eliminare le nuove |
| B | agente | PR di codice del §5.1, con test sintetici | CI; nessun valore necessario | revert |
| C | founder | inserire i valori: Netlify **solo Production** (secret e publishable) e rideploy; environment `production-backup` e `production-payouts` | vedi D | rimettere i valori precedenti |
| D | founder e agente | upload autenticato Cantina → Vendi → foto; backup e rilascio payout dai loro workflow | prenotazione e oggetto nuovi (sola lettura, soli conteggi); run verdi | come C |
| E | founder | controllare «last used» e **disattivare** le chiavi legacy | upload, backup e payout ancora verdi | riattivabili |
| F | founder, decisione separata | signing keys: spegnere `verify_jwt` dove serve, ruotare, attendere la scadenza dei token più 15 minuti, **revocare** il segreto legacy | accesso, upload, funzioni | stato «previously used» prima della revoca |

Con AI e pagamenti spenti, le funzioni AI, checkout, onboarding e il webhook rispondono **prima** di usare la chiave:
il loro 503 non prova la sostituzione. La prova ospitata passa da `payouts-release`, dai media e dal backup.

Dopo la sola fase E la vecchia credenziale non è ancora revocata a tutti gli effetti: il contenimento si chiude con F.
