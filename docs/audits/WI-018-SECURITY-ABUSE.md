# WI-018 — Sicurezza e protezione dagli abusi

## Esito del 28 novembre 2026

**Candidato parziale, attivazioni spente, rilascio sospeso.** Base verificata
`29ecc6c5dfc0600ac6c86357d753b3afa6b67e6a`, PR #331 e #332 mergiate.
Ramo `codex/wi-018-security-abuse`, delta funzionale
`586f415e55052e2ba13d81ef116e8532385ef8c8`. Il checkout VPM-022B e gli stash
preesistenti sono stati preservati.

| Superficie | Stato del candidato | Evidenza e lavoro aperto |
| --- | --- | --- |
| Ricerca | Correzione locale verificata | La porta `lettura_consenti` mantiene le firme, le identità, le finestre e i due pool. Un'identità attestata procede alla volta, così le altre identità conservano accesso al pool. I posti già esauriti cedono il lock e la divisione con resto applica la quota esatta. Il rifiuto usa i codici già gestiti dalla UI. |
| Origine REST e RPC pubbliche | Inventario in sola lettura | L'hook PostgREST è effettivo e il ruolo authenticator ha statement e lock timeout di 8 s. `wines` espone colonne esplicite, con `creato_da` esclusa per anon e authenticated. `public_listings` resta leggibile anon e la tabella base è chiusa alla lettura anon. GET, HEAD e RPC STABLE pubbliche rimangono fuori dai contatori scriventi. La ricerca protetta, la scheda vino, Esplora, profilo pubblico e catalogo Partner hanno esigenze differenti sullo stesso insieme di dati pubblici. |
| Auth | Adattatore predisposto, verifica nativa provata con chiavi di test | La chiave pubblica opzionale abilita il widget per signup, login, invio OTP, recupero e conferma dell'identità con password. Un token nuovo va direttamente nel contratto Supabase Auth. I link a token hash conservano il percorso esistente. In hosted il CAPTCHA risulta spento. Restano la challenge nel browser con provider configurato, l'indisponibilità del provider e i limiti sotto traffico. |
| Foto riusata da Cantina | Validazione locale prima dell'upload | Il server legge la foto dell'utente tramite la RLS esistente, verifica la struttura e il MIME, decodifica, applica l'orientamento e pubblica i byte ricodificati privi di EXIF. Nome nuovo, upload senza upsert. Percorsi assoluti già ammessi, riferimenti in essere e bucket rimangono compatibili. |
| Storage | Gate aperto | I normali upload firmati e il client Partner accedono ancora direttamente a Storage. Manca la quota atomica per utente/bucket e manca un vincolo DB/Storage che imponga la validazione prima di ogni associazione o pubblicazione. Non è dimostrata l'immutabilità della versione pubblicata contro upload firmati preesistenti o sostituzioni. |
| Brain | Correzione locale verificata | `enqueue_task` e `spawn_task_core` serializzano l'ammissione per tipo. Derivazione e revoca condividono il lock dell'operazione, preso prima della riga lease. Il registro eventi rende riconoscibile una revoca già eseguita. Firme, privilegi, deduplica, approvazioni e lease invariati. |
| Legacy AI | Configurazione diretta rimossa dal candidato | Il backend FastAPI costruisce soltanto il provider disabilitato. La dipendenza OpenAI, le opzioni e la lettura della chiave sono rimosse. Il banco conferma anche il comportamento con variabili storiche impostate a valori sintetici. Runtime e assenza di credenziali operative restano da attestare. Il gate AI resta bloccato. |

## Evidenze

- **Ricerca.** PostgreSQL 17.6 locale, Supabase CLI 2.117.0. Griglia
  `wi016f_protezione_letture.sql` RED 23/25 e GREEN 25/25. La quota di cinque
  richieste su tre posti e la quota di due su sei distinguevano il difetto.
  Le sessioni separate ai default hanno poi mostrato rifiuto immediato per la
  stessa origine, capacità residua per un'altra origine e ripresa dopo il
  rilascio. La modifica passa da 3 posti configurati a una singola ammissione
  simultanea effettiva per identità attestata nella ricerca vini. Il
  contatore relazionale precedente già serializzava il lavoro. Va misurato
  l'impatto dei rifiuti per account condivisi e utenti dietro lo stesso NAT.
- **Brain.** RED 1/4, GREEN 5/5 nella griglia con sessioni distinte
  `wi018_concorrenza.sh`. Due radici hanno occupato entrambi l'ultimo posto
  prima del delta. La revoca ha lasciato un figlio eseguibile prima del delta.
  Claim concorrente e revoca hanno invalidato il lease sia prima sia dopo.
  La prova verifica l'ordine osservato in queste transazioni. Non misura
  cicli di lock fra transazioni che accodano più tipi, né cambia la
  semantica di rientro in coda per lease scaduti o retry. Integrare con
  la suite esistente dei ruoli e dei worker prima del merge.
- **Frontend.** Bun 1.3.14, typecheck e build riusciti, lint con zero errori e
  cinque avvisi preesistenti, suite 4.208/4.208.
  Soglia CI 4.179 → 4.192 con le due asserzioni di governance allineate.
  Smoke Chromium loopback sui due bundle locali, 6/6 su `/accedi`,
  `/registrati` e `/api/health` con CAPTCHA spento. L'albero frontend del
  precedente checkout corrisponde al deploy WI-017. Nessuna prova sui POST
  di upload da bundle cached, su Partner, Cantina o amministrazione.
- **Backend.** Python 3.12, compileall e Ruff riusciti, pytest 37/37 con
  un avviso Starlette preesistente. L'adattatore finto resta iniettabile
  nei test. Nessun traffico verso un fornitore.
- **Auth hosted.** Config diff CLI in sola lettura, proiezione dei campi
  autorizzati. CAPTCHA abilitato = false. Limiti letti dalla risposta
  hosted, non dal file locale. `sign_in_sign_ups` 30,
  `token_verifications` 30, `anonymous_users` 30, `sms_sent` 30,
  `token_refresh` 150, `web3` 30. Provider e quota di invio email
  non attestati. Test applicativi per token fresco, stato spento, scadenza,
  errore e annullamento da tastiera. GoTrue isolato con Turnstile attivo e
  chiavi ufficiali di test ha restituito 400 `captcha_failed` su signup
  senza token, e su signup/recupero con gli scenari `invalid-input-response`
  e `timeout-or-duplicate`. Un token di test nello scenario positivo ha
  creato un account confermato. La chiave «always passes» ha accettato
  anche una stringa sintetica: la prova di rifiuto usa la chiave che simula
  esplicitamente gli esiti negativi. Da verificare il widget in un browser con
  challenge, i guasti di rete del provider e il rate limiting sotto traffico.
  L'adattatore tiene il token durante l'invio, senza un campo di risposta nel
  DOM né log applicativi.
- **Storage.** Otto unit test incluse le prove JPEG, PNG, WebP e AVIF,
  incompatibilità MIME, byte oltre soglia, lato > 12.000 e decodifica
  corrotta di una fixture contenuta. Tetto proposto per il riuso della foto,
  40 MP e 5 MiB, con timeout lavoro Sharp di 5 s e un solo frame. Il tetto
  in byte rispetta i bucket esistenti. Le soglie lato e pixel riusano
  quelle dell'analisi immagini. Le prove non coprono la quota globale di
  decodifiche né il percorso Storage a livello di ACL. Nessuna fixture o
  cancellazione Production.

## Compatibilità e ripristino

- **Ricerca.** Nessuna modifica a motore, ranking, ricerca esatta, firme,
  annullamento client o fallback WI-017. Una correzione forward sullo stesso
  helper deve preservare il tetto, gli errori strutturati e la capacità del
  pool. Il ritorno al corpo WI-016 riaprirebbe i difetti.
- **API.** Mantenere la proiezione chiusa e la compatibilità GET/HEAD di
  marketplace e SEO. Un limite di rete sull'origine richiede una verifica
  distinta. Il pre-request hook di Supabase si applica unicamente alla Data
  API e questa implementazione esce sulle transazioni in sola lettura.
  Il catalogo Partner usa `vetrina_partner_catalogo(uuid)`, STABLE e con
  risultato aggregato. La scheda vino legge `wines` per slug. Una revoca
  globale romperebbe consumer che usano letture legittime.
  [Documentazione Supabase Data API](https://supabase.com/docs/guides/api/securing-your-api)
- **Auth.** Preparare prima il frontend e verificare login, signup e
  recupero con il candidato. Un bundle cached senza token sarà soggetto al
  rifiuto nativo quando si attiverà il CAPTCHA. Decidere come far
  aggiornare le schede aperte prima della configurazione hosted. In caso
  di disservizio usare una correzione forward del widget o una sospensione
  controllata dei flussi interessati, con decisione esplicita su eventuali
  cambi al gate provider. [Supabase CAPTCHA](https://supabase.com/docs/guides/auth/auth-captcha)
  [Matrice Cloudflare](https://developers.cloudflare.com/turnstile/troubleshooting/testing/)
- **Storage.** Il bundle precedente chiama direttamente Storage per
  Partner e completa gli upload firmati senza una fase di accettazione
  server. Bloccare oggi quegli ingressi interromperebbe nuovi upload del
  bundle cached. Lasciarli scrivere nel bucket pubblico manterrebbe aperto
  l'invariante. Serve una transizione concordata del client e un test con
  finestre e token già emessi. Il percorso candidato deve ricevere i file
  in area privata o nel server, prenotare autonomamente quota, pubblicare
  soltanto i byte ricodificati a chiave immutabile e collegare l'associazione
  alla stessa versione. Approvare soglie per oggetti e byte dopo aver
  misurato gli utenti reali e il budget di memoria. Mitigazione sicura,
  sospendere nuovi upload del flusso interessato lasciando in lettura i
  contenuti legittimi esistenti. [Controllo Storage](https://supabase.com/docs/guides/storage/security/access-control)
- **Brain e legacy.** Correzione forward mantenendo lock, lease e controlli
  di identità. Tenere i worker spenti in caso di regressione. Ripristinare
  l'adattatore diretto AI riaprirebbe un percorso fuori dal gateway. Il
  backend legacy deve restare disabilitato anche quando il gate Edge viene
  valutato.

## Rilascio, review e roadmap

Production osservata in sola lettura. Ledger 152, ultima
`20261201151000`. 212.894 record sorgente, 12 vini applicativi, zero vini e
produttori canonici, agenti/job/fonti attivi zero, chiamate e tariffe AI zero,
regola LWIN draft, promozione, proiezione, contributi e harvest spenti,
`pg_cron` assente. Netlify READY
`6b0ac0a2b233b94bb8a98f29` sul merge #331. Solo ramo Supabase `main`.
Nessuna attivazione o scrittura Production. Nessuna nuova spesa autorizzata,
nessuna risorsa cloud creata, fatturazione non interrogata.
Banco locale arrestato e verificato con zero container e volumi WI-018.
Directory temporanee del banco e del venv rimosse. Worktree, cache di build
e bundle Git del checkpoint conservati per il seguito.

Review indipendente richiesta sul solo delta funzionale, in particolare lock
e limiti, ruolo delle porte DB, widget e policy CSP, uso delle foto e contratto
legacy. Evidenze versionate nelle griglie e nei test collegati dal gate 12g.
ACL e RLS Production sono rimaste come misurate. La dashboard Supabase,
letta via Computer Use, mostra deploy Production su `main`, automatic
branching attivo e filtro «Supabase changes only» attivo. Una PR con
questo delta è quindi idonea a creare una Preview. La documentazione
include anche la creazione di un ramo GitHub nel comportamento automatico.
Il checkpoint GitHub usa il solo tag `wi-018-checkpoint-20261128`, soggetto
alle regole Git verificate per i tag. Le workflow di deploy e CI del
repository rispondono a `main` o a pull request, e le integrazioni di deploy
sono collegate a rami o PR. Il tag è un riferimento Git di revisione.
Ramo remoto, PR, CI remota, merge e deploy WI-018 restano pendenti.
[Changelog Supabase](https://supabase.com/changelog.md)
[Integrazione GitHub](https://supabase.com/docs/guides/deployment/branching/github-integration)
[Contesti Netlify](https://docs.netlify.com/deploy/deploy-overview/)

Skill impiegate nel perimetro disponibile, Supabase, Supabase Postgres Best
Practices, Computer Use e checklist Vinea di sicurezza, test e review. Usati il preflight di
`vinea-task`, il profilo `vinea-architecture-mapper` e le regole di isolamento
di `vinea-browser-qa` come riferimenti. I playbook esterni richiesti per
test-driven development, debugging e verifica finale non erano presenti nelle
posizioni di skill controllate. Metodo equivalente con prove RED/GREEN e
verifica del diff. Codex basato su GPT-6. Variante ed effort effettivi
non attestati dalla sessione.

Prossime decisioni del founder raggruppate, dopo il completamento delle prove
tecniche. Turnstile, domini, finestra di compatibilità Auth e attivazione.
Finestra di transizione upload per client cached, soglie Storage e trattamento
dell'origine pubblica. Autorizzazione a un'eventuale Preview soltanto se
indispensabile dopo la review. Attestazione del runtime legacy prima di
qualsiasi decisione sul provider AI.

- **WI-019 Autonomous Operations.** Verificare esecuzione reale della pulizia
  temporanei AI a lotti, retention, recupero e funzionamento senza traffico.
- **WI-020 Intelligence Completion.** Misurare l'eccesso di riserva economica
  AI senza indebolire il tetto, la contabilizzazione o il fail-closed.
