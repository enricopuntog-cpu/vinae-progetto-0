# WI-018 — Sicurezza e protezione dagli abusi

## Rilascio del 30 novembre 2026

PR #333 mergiata in squash in `5e4aad5` alle 00:03:36 UTC dalla testa `699acc2` (sei check obbligatori, CodeQL,
Gitleaks, E2E e anteprima Supabase verdi; thread di review risolto; unico blocco la review Code Owner). L'albero di
`main` è identico a quello della testa verificata.

**Review mirata e indipendente** dell'ultima migration `20261202160000` (`vinea-security-auditor`, sola lettura,
analisi statica): **PASS, nessun difetto confermato** sui nove punti (prova di permesso, righe non confermabili,
vincolo differito, validazione, manifest, autorizzazione, revoca e fencing, media storici, assenza di bypass). Il file
applicato in Preview ha lo stesso blob di quello rilasciato. Osservazioni teoriche: mancavano in griglia `size` JSON
null, `size` vuota e `metadata` assente (aggiunte come caso 25); un cambio di forma dello Storage ospitato farebbe
fallire le pubblicazioni in modo chiuso fino al breaker, quindi il collaudo ospitato va ripetuto quando Storage cambia
versione; la guardia lega MIME e dimensione, non un hash (chi ha la chiave di servizio resta fidato).

**Verifica di Production dopo il merge** (sola lettura):

- ledger 159, ultima `20261202160000`; deploy Netlify `6b0cbd5a3f536c93f149fb33` `ready` alle 00:04:40 UTC;
- 28 corpi di funzione su 28 identici ai file di `main`; cinque trigger su `storage.objects` attivi, due differiti;
  tre policy restrittive nuove (36 → 39); manifest e limiti con RLS e senza privilegi per `anon`, `authenticated`
  e `service_role`; nessuna funzione dei media eseguibile dai ruoli client; nessun `SECURITY DEFINER` senza
  `search_path`;
- soglie nel database: 120 file e 300 MiB (Annunci), 24 e 24 MiB (Partner);
- media storici: sei oggetti in `annunci` (cinque immagini e un segnaposto) con la stessa impronta di identità,
  percorso, versione, dimensione ed eTag di prima del merge; le cinque immagini rispondono 200;
- richieste PostgREST successive al deploy nei registri: tutte 200; l'unico errore Postgres della finestra è una query
  di verifica sbagliata di questa sessione (`42725`);
- `/esplora` mostra zero risultati perché gli otto annunci `attivo` sono scaduti il 26 settembre 2026, prima di
  questo rilascio;
- Edge Function: stesse versioni e stessi hash di prima del merge;
- agenti 0, lavori e fonti accesi 0, Sentinel non schedulato, chiamate AI 0, promozione e proiezione OFF, impronta
  `64e03852…`, nessun `pg_cron`.

**Chiave server in Netlify:** controllata per nome, segretezza, ambiti e contesti, senza leggere il valore. È presente
nel contesto Production del sito, marcata segreta. È definita anche per `deploy-preview`, `branch-deploy`, `dev`
e `dev-server`: **più ampia del necessario**, perché le Deploy Preview puntano al database di Production. Il sito ha
`untrusted_flow=review`, che richiede approvazione per le build di autori non fidati. La restrizione al solo contesto
Production è una modifica di configurazione che spetta al founder.

**Ancora da provare:** un upload autenticato nel runtime Netlify di Production (prova anche la correttezza del valore
della chiave, che non è stato letto). Finché non è eseguito non si dichiara superato.

## Collaudo ospitato del 29 novembre 2026, PR #333

**[SUPERSEDED il 30 novembre 2026: chiave inserita e PR rilasciata]** Condizione di rilascio aperta al momento di quella scrittura: al controllo per nome, ambito e contesto
`SUPABASE_SERVICE_ROLE_KEY` non esiste fra le variabili Netlify del sito né fra quelle condivise del team (nessun
valore letto o mostrato). Senza, il merge fermerebbe ogni nuovo upload pubblico. La chiave la inserisce il founder,
nel solo contesto Production. Lo stato effettivo del rilascio si legge dal ledger di Production e dalla PR.

Il founder ha autorizzato una Preview Micro (60 minuti, 0,10 USD), le soglie iniziali Beta (coincidono con quelle
nel database) e una breve finestra di cutover. PR dal ramo `claude/wi-018-release`: prima testa uguale a `main` più
due righe di commento (Preview a 152 migration), poi l'albero del candidato, applicato in modo incrementale.

### Difetti trovati in questa fase, corretti con prova rossa

| Difetto | Prova rossa | Correzione |
| --- | --- | --- |
| **Bloccante, solo sullo Storage ospitato:** ogni pubblicazione autorizzata era respinta. Prima dei byte Storage inserisce una riga di prova, poi annullata, con versione vera e soli `mimetype` e `contentLength`; la guardia confrontava solo `size`. Il banco locale usa per la prova la versione `1` | Preview: `Pubblicazione senza validazione` sulla pubblicazione del server; forma letta da un trigger; griglia casi 23-24 | Migration additiva `20261202160000`: la prova è confrontata su `contentLength`; un vincolo differito impedisce di confermare qualsiasi riga senza `size` |
| Safari non codifica WebP da canvas: le foto Annunci fra 4 e 5 MiB, accettate prima, venivano respinte | unit test sul contratto di `toBlob` | Ripiego in JPEG su fondo bianco; caso browser che riproduce il contratto di Safari |

La diagnostica usata sulla Preview (un trigger temporaneo e, per una sola corsa, una variante provvisoria della
guardia) è stata rimossa prima di applicare la migration, che ridefinisce la funzione.

### Evidenze ospitate: `supabase/tests/wi018_collaudo_ospitato.ts`

Eseguito da una funzione temporanea sulla Preview, con le chiavi rimaste nel suo ambiente, solo dati sintetici.
Ledger 152, poi 158, poi 159. Storage ospitato a 82 migration interne (banco locale: 68). **33 controlli verdi:**

- prima del cutover 3: firme spendibili, upload diretto del client precedente, vetrina con media storici;
- cutover 9: firme ancora valide respinte dalla guardia nei due bucket; upload, nuova firma, sostituzione e
  rimozione del client in cache rifiutati; quattro media storici con stesso URL, byte, identità e versione;
  pubblicazione dal percorso server; vetrina storica ancora salvabile;
- comportamento corrente 8, compresa la risposta persa riconciliata dal manifest e 61 chiamate di servizio;
- revoca concorrente 4: sospensione utente o Partner confermata mentre il commit attende (circa 1,55 s): nessun
  oggetto; salvataggio del proprio profilo in corso: pubblicazione riuscita;
- esiti incerti 4: 2 per titolare e 16 globali fermano le scritture; scrittura ritardata respinta; l'attestazione
  operativa riapre; inventario leggibile dalla vista riservata;
- rimozione 3: DELETE senza impegno rifiutato anche al server; DELETE fisico confermato (download autenticato
  fallito, URL pubblico 400); copia abbandonata recuperata dal percorso ordinario;
- recupero dei lease 1, **misurato**: lease preso a 23,5 s, nuova validazione ammessa a **70,2 s** (tentativi ogni
  2 s più latenza; in locale 69,3 s); il lease scaduto non valida e non pubblica;
- fine corsa 1: media storici invariati, zero impegni incerti e zero rimozioni pendenti.

**Indipendenza da WI-019:** riserve e lease scaduti si riusano alla prima ammissione successiva; le copie
abbandonate si recuperano col traffico dello stesso titolare, anche quando la richiesta è rifiutata per quota. La
manutenzione WI-019 aggiunge il recupero senza traffico, che non è un requisito di sicurezza o disponibilità. Gli
impegni incerti richiedono per disegno l'attestazione dell'operatore.

### Runtime Netlify, Deploy Preview della PR, richieste anonime con byte casuali

| Corpo | Risponde | Esito |
| --- | --- | --- |
| fino a 4 MiB, con o senza lunghezza dichiarata | rotta | 401 prima della lettura: il corpo ha raggiunto la funzione |
| da 4 MiB + 1 a 4.509.716 byte | rotta | 413 con il messaggio dell'app |
| da 4.718.592 byte | piattaforma | 413 senza corpo |
| origine estranea | rotta | 403 |

Client in cache: una scheda aperta sul bundle precedente, dopo il nuovo deploy, trova 404 su 3 dei suoi 19 file
statici; navigando ha caricato un documento nuovo, senza errori applicativi.

### Limiti non verificati

- Lettura completa e ricodifica di un corpo autenticato **nel runtime Netlify**: la Deploy Preview punta a
  Production e non ha, di proposito, una chiave di servizio. Dopo il rilascio va fatto un upload reale di controllo.
- Safari reale. La WebKit di Playwright codifica WebP, Safari no. **Preesistente (da VP-B):** l'editor vetrina
  Partner richiede WebP e il bucket accetta solo WebP, quindi da Safari il caricamento della vetrina non può
  riuscire. Editor verificato su Chromium e WebKit di Playwright.
- Byte parziali interni del fornitore e tempi della loro bonifica.

## Chiusura tecnica del 29 novembre 2026 (Claude Code)

**NON rilasciata. Merge fermo su decisioni del founder (spesa Preview, soglie, finestra di cutover).** Nessuna PR,
nessun merge, nessuna Preview, nessuna scrittura in Production, attivazioni OFF. Ramo `claude/wi-018-closeout`,
testa tecnica `71bbae9`. Il candidato Codex `ca25dffe` è conservato anche nel tag `wi-018-final-20261129`; il
worktree `.wi-018` non è stato modificato.

### Difetti del candidato FINAL, riprodotti prima della correzione

Migration additiva `20261202150000_wi_018_recupero_e_autorizzazione.sql` (le cinque precedenti invariate).

| Difetto | Prova RED | Correzione |
| --- | --- | --- |
| L'hook PostgREST contava le RPC dei media chiamate con la chiave di servizio per indirizzo del server: 60 al minuto per porta **per tutti gli utenti**, quindi due account fermavano gli upload | PostgREST locale: 65 chiamate, 60 con 200 e 5 con 429, titolari diversi | Esenzione per le sole `media_pubblici_*` con `role = service_role` del JWT verificato. Restano i limiti per titolare e globali; nuovo tetto di 60 rimozioni esplicite al minuto per titolare |
| Il lotto di 12 del recupero si applicava prima di scartare i media associati: dodici associati in testa affamavano per sempre le copie abbandonate | griglia, caso 18 | filtro nel `WHERE`; il ricontrollo dopo il lock resta |
| `FOR SHARE NOWAIT`: il salvataggio del proprio profilo durante il commit respingeva la pubblicazione e lasciava un impegno incerto permanente (2 fermano il titolare, 16 tutti) | concorrenza, due casi | `FOR SHARE` con `lock_timeout` 2 s: dopo l'attesa si rilegge la riga confermata, una sospensione continua a vincere |
| (introdotto dalla correzione precedente, trovato dalla review) un lease scaduto durante l'attesa poteva completare | concorrenza, un caso | scadenza ricontrollata dopo l'autorizzazione |
| Una vetrina Partner con media storici non si poteva più salvare (il `BEFORE INSERT` dell'upsert non vedeva i percorsi precedenti) | griglia, caso 22; torna rosso con il trigger di `20261202110000` | in `INSERT` i precedenti si leggono dalla riga esistente |
| Prenotazione lasciata in vita con decoder occupato; chiusura persa dopo un DELETE confermato senza ritentativo | due test Bun | rilascio immediato; un solo nuovo tentativo della sola chiusura |
| La suite browser non avrebbe potuto passare: il server di prova non aveva la chiave di servizio, e nessun caso attraversava `/api/media-pubblici` | assente dal `webServer`; ricerca nei casi | chiave locale con le guardie anti-progetto ospitato; nuovo `e2e/media-pubblici.e2e.ts`; pulizia estesa agli oggetti senza proprietario (la guardia residui li aveva rilevati) |

### Evidenze

Sul banco locale ricostruito dalle migration (ledger 158): ricezione 22/22, concorrenza 13/13, HTTP Storage 8/8,
Partner 33/33, logistica 49/49, Cantina 21/21, SECURITY DEFINER 34/34, superfici anonime 34/34. Impronta della
promozione invariata `64e038526a78f44070a54498fd0ff607`. Il caso 12 di `12zu` fallisce se la tabella dei contatori
contiene residui degli harness: in CI la griglia li precede.

In CI, avviata a mano sul ramo **senza PR** (il check Supabase Preview risulta `skipped`; solo il ramo `main`):

- gate database completo su `5f50be5` (run 46283106188): firme pre-cutover 2/2, FIX-01 e RED allo schema
  intermedio, route Next 3/3, HTTP 8/8, 177/177 controlli E2E finali;
- Security scan su `5f50be5` (run 46283111774): verde;
- suite browser completa su `71bbae9` (run 46286310827): **332 passati, 0 instabili, 4 saltati**, pulizia a zero
  residui. Il wizard carica una foto piccola e una fra 4 e 5 MiB su Chromium desktop, Chromium 375 px e **WebKit**,
  con manifest confermato e oggetto pubblico leggibile.

Da `5f50be5` a `71bbae9` cambiano solo file della suite browser. Sulla testa `71bbae9`, in locale: `frontend-next`
lint (0 errori), typecheck, 4.228 test e build; `backend` compileall, Ruff e 37/37. `frontend/` invariato.

### Review indipendente

Una sola, in sola lettura, sul delta ad alto rischio (agente `vinea-security-auditor`, Sonnet, effort alto).
Confermate: nessuna nuova capacità client, nessuna foto non validata, incertezze addebitate, revoca vincente nei
due ordini, URL storici conservati; nessun deadlock né cancellazione di media in associazione. Findings F1, F3, F4 e
il difetto sul decoder corretti qui. **F2 aperto:** una copia pubblicata e abbandonata si recupera solo con nuovo
traffico dello stesso titolare; il recupero senza traffico è in WI-019. Restano come rischi non dimostrati un
`bio` enorme che tenga il lock oltre 2 s e la saturazione dei 4 posti di decodifica con più account.

### Non verificato: serve l'ambiente ospitato

- payload nel runtime Netlify effettivo (misurati solo Next locale e CI);
- scheda con bundle precedente in cache contro il deploy reale (verificate solo le risposte delle vecchie porte);
- Storage ospitato: pubblicazione, revoca concorrente, riconciliazione degli esiti incerti, DELETE fisico,
  immagini storiche. Le prove usano Storage 1.72.1 su backend file;
- interfaccia WebKit dell'editor vetrina Partner (coperti il wizard Annunci in tutti i browser e la route Partner
  via HTTP);
- i 70 secondi restano il limite derivato dai due lease; osservata la sola riammissione dopo 25,1 s;
- operabilità dell'attestazione manuale quando il circuit breaker si apre nel servizio ospitato;
- i sei check obbligatori sulla testa di una PR (aprire la PR crea la Preview).

### Decisioni del founder per il rilascio

1. **Preview Supabase.** Una sola Micro, dati sintetici, al massimo 60 minuti e 0,10 USD complessivi. La crea
   l'apertura della PR, quindi serve anche per i sei check. Include il collaudo Netlify legato **solo** a quella
   Preview. Nessun budget precedente è stato riusato.
2. **Soglie nuove.** Annunci 120 oggetti e 300 MiB per titolare; vetrina 24 oggetti e 24 MiB; ricezione 4 MiB
   (5 MiB dopo conversione nel browser); 40 ammissioni al minuto per titolare e 320 globali; 60 rimozioni
   esplicite al minuto; 16 impegni incerti globali.
3. **Cutover.** Il merge applica sei migration tramite l'integrazione Supabase e avvia il deploy Netlify: i due non
   sono atomici e nell'intervallo i nuovi upload pubblici possono essere rifiutati (le letture restano). Prima va
   confermata **per nome** la presenza di `SUPABASE_SERVICE_ROLE_KEY` nel contesto Production di Netlify: senza,
   ogni nuovo upload pubblico si ferma. I valori non sono stati letti.

Skill e modello: sessione `claude-sonnet-5-5`; il profilo OmniRoute `vinea-coding` e l'effort effettivo non sono
attestabili dal runtime. Le skill di progetto risultavano disponibili ma non sono state caricate con lo strumento
Skill: seguite le procedure di `CLAUDE.md`, metodo RED/GREEN, tre subagenti in sola lettura (due review e un
controllo del changelog Supabase, senza voci pertinenti dal 1° settembre 2026). Spesa: nessuna risorsa a
pagamento creata. Banco locale `wi018close` rimosso a fine sessione; il banco `vpm018_audit` non è stato toccato.

## FINAL del 29 novembre 2026

Il candidato riceve una foto per POST nello stesso sito, sulla route Node
`/api/media-pubblici`. Il corpo è binario e viene letto in memoria con conteggio
dei byte effettivi, cancellazione e scadenza di 15 secondi. Next autentica
la sessione con il client SSR esistente. Il database ammette il titolare attivo
e, per la vetrina, il Partner di cui è titolare. La ricodifica Sharp conserva
il formato accettato sul server, applica l'orientamento e rimuove i metadati.
La pubblicazione usa la service role sul server e la guardia definitiva
`private.media_pubblici_autorizza_commit()` di FIX-01 mantiene i lock fino al
commit della versione. I controlli di associazione e immutabilità continuano
a usare il manifest della stessa transazione Storage.

Annunci riceve fino a 4 MiB. Le foto fra 4 e 5 MiB possono essere convertite
in WebP nel browser riusando l'encoder della vetrina, senza ritaglio o
ridimensionamento. Una foto che resta oltre soglia richiede un file più
leggero. Il tetto Storage e la ricodifica Annunci restano a 5 MiB. Partner
riceve WebP fino a 2 MiB come prima. Il limite documentato della funzione
Netlify è 6 MB per il payload bufferizzato, circa 4,5 MB binari dopo la
codifica Base64. Il buffering della piattaforma precede i controlli della
route. La misura dei limiti e dei tempi sull'adattatore hosted è un gate
separato. Riferimenti [Next.js su Netlify](https://docs.netlify.com/build/frameworks/framework-setup-guides/nextjs/overview/)
e [limiti delle funzioni](https://docs.netlify.com/build/functions/configuration/).

Il wizard Vendi, la modifica di Annunci, le foto della confezione e la
vetrina Partner chiamano lo stesso client di upload. Nel riuso da Cantina,
aprire il wizard legge disponibilità e prezzo. Il comando esplicito per
il riuso crea le copie pubbliche e il wizard attende l'esito prima di
salvare o proseguire. La copia usa la lettura della bottiglia e delle foto
private con la sessione del titolare. Gli originali seguono il percorso
privato esistente. Le action FIX-01 che emettevano firme restituiscono
un messaggio di aggiornamento. Una nuova migration additiva
`20261202140000_wi_018_ricezione_server.sql` chiude le scritture sul vecchio
bucket e conserva l'inventario per eventuale riconciliazione. Le quattro
migration pubblicate sono conservate.

### Quote, recupero e intervento operativo

| Stato | Limite e transizione |
| --- | --- |
| Prenotazione effimera | 2 per titolare, 64 globali, 25 secondi per prendere il lease. Al massimo 1 lease di ricezione e validazione per titolare, 4 globali, 45 secondi. Sharp elabora una foto per istanza. Il limite superiore dalla prenotazione è 70 secondi se il lease parte al limite dei primi 25. La prima nuova ammissione dopo la scadenza riusa la capacità e pota a lotti. |
| Media pubblicato | Quote cumulative preesistenti di 120 oggetti e 300 MiB per Annunci e 24 oggetti e 24 MiB per Partner, per titolare. Le copie pubblicate prive di associazione diventano eleggibili alla rimozione dopo 24 ore, con un lotto opportunistico sul traffico di quel titolare e bucket. |
| Scrittura verso Storage | Transizione atomica unica prima dell'invio. Un commit accertato registra la versione e chiude l'impegno. Una risposta persa si riconcilia col manifest. Scritture incerte o precedenti ingressi ancora aperti fermano le nuove scritture a 2 per titolare o 16 globali. |
| Rimozione pubblica | 12 impegni per titolare, 64 globali. Fino a tre tentativi distanziati di un minuto, con controllo delle associazioni al claim. Solo un DELETE singolo confermato seguito dall'assenza dell'oggetto consente la chiusura automatica. I percorsi immutabili evitano che un retry cancelli una nuova versione. |

L'ammissione riusa il rate limiter del progetto con 40 richieste al minuto
per titolare e 320 globali, soggette anche ai limiti PostgREST preesistenti.

Un timeout, un 404 e l'assenza di metadati conservano l'addebito incerto.
La vista riservata `private.media_pubblici_impegni` espone conteggi e byte
per bucket al solo operatore DB e l'applicazione registra codici senza
contenuti, token o percorsi. In caso di blocco, l'operatore individua
le righe pendenti nel manifest e verifica la chiusura delle operazioni in
volo e la rimozione fisica con il provider. Usa poi
`private.media_pubblici_attesta_rimozione` con un riferimento operativo,
solo dopo un riscontro positivo indipendente. Per un worker terminato
durante la chiamata Storage, la prima ammissione successiva alla scadenza
chiude il percorso e conserva il relativo impegno. Il breaker si riapre
sotto soglia a commit confermato o ad attestazione accettata.

La pulizia dei file parziali interni è del provider. Il piano dati verifica
oggetti, manifest e versione. Il limite applicativo degli impegni non stima
i byte temporanei interni o un tempo di bonifica del provider.
[Accesso Storage](https://supabase.com/docs/guides/storage/security/access-control),
[DELETE di oggetti](https://supabase.com/docs/guides/storage/management/delete-objects)
e [file parziali](https://supabase.com/kb/troubleshooting/storage-clean-up-partial-files-from-failed-or-aborted-uploads).

### Evidenze e gate di rilascio

- Il commit applicativo `07745ea` è sul ramo locale `codex/wi-018-security-abuse`. La baseline GitHub era `29ecc6c5dfc0600ac6c86357d753b3afa6b67e6a`. Nessuna PR o run CI WI-018 è stata aperta in questa sessione. Il ruleset richiede sei controlli sulla testa della PR. Per la precedente PR #331 è visibile il check Supabase Preview su un progetto separato.
- Il caso RED sul ledger FIX-01 riproduce il blocco dopo due ingressi abbandonati prima dei byte. La griglia FIX-01 resta obbligatoria alla sua tappa del ledger. La griglia finale misura il recupero reale dopo 25 secondi, verifica la scadenza di 64 riserve sintetiche, il fencing, il breaker e le rimozioni a esito incerto.
- Il gate firme emette due capacità equivalenti per ciascun bucket con titolare e Partner reali di prova. Carica la prima, verifica hash e versione, conserva la seconda ancora valida e la presenta dopo le migration. Il rifiuto richiede il messaggio della guardia WI-018 e l'assenza dell'oggetto. Il test tenta anche una sostituzione con bytes diversi, confronta hash e versione storici e pubblica dal nuovo percorso autorizzato. Lo stesso harness verifica la route Next con Auth, ricodifica e commit reali.
- La review indipendente ha rilevato e fatto correggere la pulizia opportunistica, l'origine delle Deploy Preview, gli esiti differiti, l'idempotenza dopo una risposta interrotta e la concorrenza Sharp. Ha preservato l'autorizzazione definitiva al commit. La griglia concorrente prova entrambi gli ordini di moderazione e il fencing fra recovery e pubblicazione.
- Nel banco locale, PostgreSQL 17 e Storage 1.72.1, ledger finale 157. FIX-01 14/14, caso RED 1/1, griglia FINAL 17/17, firme 2/2, Storage HTTP 7/7, route Next 3/3 e concorrenza 10/10. Le griglie Cantina 21/21, logistica Annunci 49/49, Partner 33/33, privilegi SECURITY DEFINER 34/34 e ciclo vita catalogo 57/57 sono verdi. La scadenza per ammettere un nuovo upload è stata osservata dopo 25,1 secondi per le prenotazioni. Per i lease di ricezione la prova ha verificato la durata impostata e il fencing dopo scadenza. I 70 secondi totali sono il limite derivato dai due lease.
- Next 16.4.5 ha accettato un PNG binario da 4 MiB e un WebP da 2 MiB alle soglie esatte. Il POST autenticato è riuscito da Chrome desktop e da Chrome con profilo Pixel 5 emulato. La prova copre il trasporto della route e i cookie. Il collaudo hosted e il percorso completo dell'interfaccia in WebKit sono ancora da eseguire. Bun 1.3.14 ha eseguito 4.225 unit test verdi. Lint mirato, typecheck e build sono verdi.
- Il ramo Production era al ledger 152, ultima `20261201151000`. Erano presenti solo `main` e il deploy Netlify READY WI-017 `6b0ac0a2b233b94bb8a98f29`. Le letture hanno restituito zero agenti e job attivi, zero righe di consuntivo AI, promozione e proiezione spente, Sentinel schedulato spento e zero bucket di ingresso WI-018.
- Il banco di questa sessione è stato rimosso. Verificati zero container, volumi, reti e porte WI-018 e assenza dei file temporanei. Il banco VPM-018 risultava ancora disponibile. Le prove hanno usato risorse locali e fixture sintetiche, con sole letture dei servizi remoti.
- Il merge richiede CI verde sulla testa effettiva e la matrice hosted Storage. Serve una Supabase Preview Micro con dati sintetici se manca un ambiente equivalente. L'integrazione automatica Supabase può consumare risorse già al push del ramo o all'apertura della PR. Il budget proposto è una Preview fino a 60 minuti e 0,10 USD complessivi, con cancellazione e verifica del residuo. [Integrazione GitHub](https://supabase.com/docs/guides/deployment/branching/github-integration) e [costo Branching](https://supabase.com/docs/guides/platform/manage-your-usage/branching).

Il checkpoint `f99047a` fornisce la baseline hosted precedente alle guardie
Storage. Organizzare il collaudo sullo stesso ramo da questa baseline al
commit finale, con la configurazione Netlify legata esclusivamente alla
Preview. Verificare le chiavi per nome e ambito. Usare la stessa coppia di
canarini per bucket e confrontare versioni e hash a ogni passaggio. Provare
payload al limite, richieste interrotte, Revoca/Storage, perdita della
risposta di pubblicazione e DELETE, bundle cached, desktop e mobile.
Il gate richiede conferma sul runtime Storage effettivo e coordinamento
del cutover fra schema e bundle prima del merge.

Sessione Codex su GPT-6 con variante e livello di reasoning non attestabili
nel runtime disponibile. Applicate le skill locali Supabase, Supabase
Postgres Best Practices, Netlify Functions e Deploy e le procedure di
progetto `vinea-task`, `vinea-security`, `vinea-review`, `vinea-test` e
`vinea-browser-qa`. La mappatura è stata eseguita sui consumer e sulle
migration effettive. Per le skill esterne non invocabili nella sessione si
sono usati il caso RED nello schema precedente, la diagnosi mirata e la
verifica del candidato prima della consegna.

### Handoff Claude Code e OmniRoute

Profilo `vinea-coding`. Per WI-019 Autonomous Operations, conservare worker
cloud indipendente dal PC, scheduler, lease e retry, cancellazione reale,
idempotenza, heartbeat indipendente, Sentinel, anomalie, recovery degli
orfani Storage in assenza di traffico, pulizia a lotti dei temporanei AI,
retention, limiti e kill switch. Il rilascio automatico degli slot effimeri
appartiene a WI-018. Per WI-020 Intelligence Completion restano fonti
autorizzate Wine Research, provenienza, autenticità fotografica, valutazione
e comparabili, gateway AI, efficienza economica delle prenotazioni e
integrazione con catalogo, marketplace, Cantina e Sommelier. I gate Legacy AI,
F-06, F-08, Turnstile e promozione si attestano prima delle relative
attivazioni. Il nuovo mandato decide l'avvio di WI-019.

## FIX-01 del 29 novembre 2026

**Pronto per re-review del delta. RELEASE e attivazioni restano sospese.** Perimetro della
re-review: P1-01, P1-02, firme pre-cutover e regressioni direttamente introdotte.
Base `ea0509042e62d7c5442811d01ce2f18b94d8c5a6`. Le tre migration pubblicate
sono congelate. La correzione è nella migration additiva
`20261202130000_wi_018_fix_01_storage.sql`.
Commit funzionale e test `d3e7ab13def3ba86c00069c8e0c922de3f6fddfe`.
Il checkpoint è destinato al solo tag `wi-018-fix-01-20261129`.

### Quota e recovery

La prenotazione conserva lo stato logico che autorizza ricezione e validazione.
Registra separatamente l'impegno per la copia privata e l'esito incerto della
pubblicazione. Gli impegni irrisolti concorrono al limite di ammissione
per titolare e al limite globale anche dopo la scadenza. Nel budget
utente/bucket contano oggetti e byte delle due copie finché coesistono.
La riserva privata impegna 5 MiB anche per Partner, perché il bucket privato
può ricevere fino a 5 MiB prima che il trigger applichi il limite Partner
di 2 MiB. Il riuso da Cantina impegna la sola destinazione.

La guardia collega la ricezione alla versione effettiva e impedisce nuove
scritture quando la riserva è scaduta, chiusa o ha già una versione. Il
recupero prende al massimo 12 righe con un identificativo e un minuto
fra tentativi. Può operare mentre il servizio riceve traffico. Prima del
DELETE chiude la riserva scaduta con lock sulla stessa riga usata da
Storage. Un upload in corso che arriva alla transazione dei metadati dopo
la chiusura non può committare. Per ogni oggetto noto usa il DELETE
singolo che attende il backend fisico. Solo una risposta positiva
per quell'oggetto, un claim corrispondente e l'assenza dei metadati
sbloccano l'ingresso automaticamente.

Un timeout, un 404, un upload mai registrato e una pubblicazione ad esito
incerto mantengono l'addebito. Il responsabile DB può riconciliare una
copia singola con evidenza del provider che il trasferimento è terminato
e i byte fisici sono assenti. La porta privata
`media_pubblici_attesta_rimozione` verifica stato e assenza dal catalogo
e registra il riferimento alla verifica. Un secondo tentativo non libera
nuovamente la quota. La service role applicativa non ha questo privilegio.
La soluzione favorisce il limite di risorse in caso di incertezza.
Due ingressi abbandonati o con esito incerto possono sospendere le nuove
ammissioni del titolare finché il provider non fornisce un esito verificabile.
Prima del rilascio serve verificare che quel percorso di recupero sia
operabile nel servizio hosted e con una latenza accettabile.

Il piano dati di Supabase non inventaria i file parziali del backend. La
garanzia sulle versioni provvisorie in volo rimane una proprietà del
provider. Il limite applicativo riguarda gli oggetti e le capacità
registrate, non il numero di trasferimenti che il provider può ricevere
per una capacità prima della prima finalizzazione. La prova hosted deve
attestare il drenaggio e la pulizia delle versioni rifiutate e confermare
il DELETE fisico singolo su bucket senza versioning. Nessun SQL cancella
righe di metadati Storage per simulare la pulizia.
[Cancellazione oggetti](https://supabase.com/docs/guides/storage/management/delete-objects)
· [File parziali Supabase](https://supabase.com/kb/troubleshooting/storage-clean-up-partial-files-from-failed-or-aborted-uploads)
· [Storage 1.72.1, delete singolo](https://github.com/supabase/storage/blob/v1.72.1/src/storage/object.ts#L135)

### Pubblicazione e revoca

La guardia finale rilegge `private.partners` per le vetrine e
`public.profiles` per la moderazione. Usa `FOR SHARE NOWAIT` sulle righe
che autorizzano la pubblicazione. Un cambio in corso chiude il commit
Storage senza un'attesa inversa. Se il commit precede il provvedimento,
il provvedimento può proseguire alla fine della transazione. Valgono le
regole esistenti sui contenuti già pubblicati e sull'associazione. Restano
in uso il manifesto, le ACL di servizio, la ricodifica Sharp, il controllo
del MIME, la firma privata e le versioni immutabili.

### Gate firme, hosted e decisioni

Il check DB obbligatorio emette le firme nel banco CI prima delle
protezioni Storage WI-018, applica le migration mancanti e verifica
rifiuto, assenza di lettura pubblica, GET storico e immutabilità.
Una fixture mancante fa fallire il passo pre-cutover. Il canarino Annunci
usa la sessione del titolare. La prova Partner usa una firma Storage
autentica di servizio e un percorso di vetrina valido. Il test Storage
corrente di 12g resta distinto e non può sostituire questo passo.

### Evidenze FIX-01

| Controllo | Esito locale |
| --- | --- |
| Firme pre-cutover | 2/2. Emissione con Storage 1.72.1 al ledger 153. Dopo le tre migration rimanenti, ledger 156, entrambe le firme respinte, nessun nuovo oggetto nei metadati e GET storico preservati. |
| HTTP Storage corrente | 7/7. Include upload privato firmato, versione immutabile, DELETE singolo confermato, replay della chiusura e impossibilità di riaprire l'ingresso con una firma ancora nominalmente valida. Il primo giro ha rilevato un 400 dovuto all'header JSON sul DELETE senza corpo nell'harness. Corretto l'header delle fixture e rieseguito il giro. |
| Quota, recupero e revoca | 14/14. Include ingressi scaduti, utilizzo di entrambe le copie, limite globale con obblighi scaduti, claim esclusivo, conto mantenuto quando manca una conferma, sospensione dopo riserva e rifiuto sul trigger definitivo. |
| Logistica e Partner | 49/49 logistica e 33/33 Partner. La griglia Partner include revoca dopo validazione, assenza di pubblicazione e titolarità verificata. |
| Concorrenza PostgreSQL | 8/8, di cui 2 nuovi. Con la moderazione in corso l'autorizzazione respinge immediatamente con `55P03`. Con il lock di pubblicazione acquisito, la moderazione attende la fine della transazione e poi procede. Le sessioni concorrenti verificano i lock dell'autorizzazione. Il rifiuto del trigger finale è verificato nelle griglie. |
| Next.js | 110/110 su sette file mirati, typecheck e build Bun 1.3.14 riusciti. Il test di rimozione incerta verifica che l'applicazione non invochi la chiusura della quota. Soglia CI 4.197 → 4.198. Controlli sintattici Node, Bash, YAML e diff passati. |

Il banco era locale e isolato, con PostgreSQL 17.6, Auth 2.196.0,
PostgREST 16.2 e Storage 1.72.1 su backend file. La matrice applicativa
partiva dallo schema del banco VPM-018 al ledger 108, senza dati Auth o Vault,
e ha riapplicato le migration rimanenti. Una differenza di proprietà del
trigger DDL `ensure_rls` è stata risolta nel solo ripristino effimero. Le
prove distinguono il comportamento applicativo dall'equivalenza hosted.
Il RED eseguibile sullo SHA originario non è stato acquisito. Le cause
sono documentate dalla review indipendente e confrontate nel delta.
La CI remota completa sullo SHA candidato rimane obbligatoria prima del merge.

Supabase Production riconfermato in sola lettura al ledger 152, ultima
`20261201151000`, nessun bucket WI-018 e solo ramo `main`. Promozione e
proiezione OFF, zero agenti o job attivi e cron assente. Netlify pubblica
ancora WI-017, deploy READY `6b0ac0a2b233b94bb8a98f29`. Nessuna
Preview, spesa, scrittura Production o attivazione effettuata. Rimossi
i quattro container effimeri con i loro volumi e fixture. Il banco
VPM-018 preesistente è rimasto disponibile. L'inventario di deploy
frontend e il codice FastAPI confermano livelli distinti. L'attestazione
del runtime Legacy AI effettivo e delle credenziali operative è tuttora aperta.

Usate le checklist `vinea-task`, `vinea-security`, `vinea-review`,
`vinea-test` e le skill Supabase e Supabase Postgres Best Practices.
`test-driven-development` e `verification-before-completion` non
risultavano disponibili. Sessione Codex basata su GPT-6. Variante esatta ed
effort effettivo non esposti. Nessun subagente o cambio modello.

Per il rilascio serve una prova hosted o un banco di equivalenza attestata.
Riutilizzare la stessa fixture sintetica e verificare su Annunci e Partner
guardie, transazioni, identità delle versioni, rifiuto dopo la chiusura,
revoca in volo e DELETE singolo. Per gli esiti incerti serve riscontro
del provider sulla rimozione fisica e sull'assenza di upload ancora in
corso. Verificare i due ordini di commit, il rilascio effettivo delle quote
e i client cached. Se l'equivalenza non è attestabile, chiedere una sola
Preview Micro di massimo un'ora. Riferimento compute 0,01344 USD più
disco, egress e Storage applicabili. Concordare un tetto unico prima di
creare il ramo, usare utenti e foto sintetici, rimuovere le fixture via
API e il ramo a fine prova, e verificare l'inventario finale. Nessuna
Preview o spesa autorizzata da FIX-01.
[Supabase Branching e costi](https://supabase.com/docs/guides/platform/manage-your-usage/branching)

Restano distinti l'approvazione delle soglie, il cutover cached, il
collaudo hosted e le protezioni di rete. Il gate Turnstile richiede
configurazione e attivazione separate. Legacy AI rimane OFF fino a
evidenza del runtime effettivo e dell'assenza di accesso diretto al
provider. WI-019 conserva il recovery Storage in assenza di traffico e
la pulizia schedulata a lotti dei temporanei AI. WI-020 conserva la misura
dell'efficienza della prenotazione economica AI.

## Continuazione BUILD del 28 novembre 2026

**BUILD verificato in locale. Candidato per review indipendente. Attivazioni OFF.**

Delta funzionale del secondo BUILD su `codex/wi-018-security-abuse`:
`b9cc18e` per Brain, `b2a2921` per Storage e `5c9cc13` per Auth. SHA di codice e test `438f84b0a38294aff3207ab98b5903e856536af8`. Base del lavoro
`f99047a510149e62f54c0aed2dcf39e1981ce354`. La migration del primo checkpoint
`20261202100000` è rimasta congelata. Le due migration additive sono
`20261202110000_wi_018_media_pubblici.sql` e
`20261202120000_wi_018_brain_ordine_lock.sql`.

| Superficie | Enforcement e consumer | Evidenza e limite |
| --- | --- | --- |
| Ricezione Annunci e Partner | Le Server Actions risolvono il titolare con `auth.getUser`. Solo il server firma una chiave nel bucket privato `media-pubblici-ingresso`. Il database consente la scrittura solo durante la prenotazione. Il client usa la stessa API Storage firmata, con destinazione privata e conferma server successiva. | HTTP Storage locale 8/8 con token emesso prima del cutover. Inclusi upload diretti, nuova firma pubblica, download firmato e accesso cross-user al privato, replay, sostituzione e rilascio. |
| Decodifica e quota | Limite per titolare/bucket in transazione, un claim di decodifica per titolare, quattro globali e uno per processo. Il server riusa Sharp e il validatore strutturale, controlla i byte, mantiene i formati e ricodifica senza EXIF. | Quattro test del servizio con Sharp effettivo. Il caso di ultimo posto concorrente ammette una richiesta. Prova SQL sui limiti cumulativi per bucket 2/2. |
| Pubblicazione, associazione e rimozione | Policy restrittive per anon e authenticated più guardia sui metadati Storage per le capacità già emesse. Solo i byte ricodificati vengono inviati alla destinazione pubblica e la stessa transazione Storage registra ID e versione. I trigger delle tabelle rifiutano le nuove associazioni senza corrispondenza di proprietà, bucket, oggetto e versione. La rimozione passa dalla stessa riga bloccata e richiede assenza di riferimenti. | Logistica 49/49, Partner 31/31, incluso WebP storico non associabile. Annunci, foto confezione, editor venditore, riuso da Cantina e servizio Partner riusano la stessa porta. La prova di pubblicazione incerta riconcilia l'esito dal database. |
| Media storici e client cached | Visibilità e URL pubblici storici conservati. I riferimenti già presenti restano nella loro riga come dati storici. La Cantina privata conserva la firma esistente e riusa il percorso validato soltanto per la copia pubblica. | Il GET di un oggetto anteriore resta 200. La sostituzione è respinta. Le altre superfici pubbliche sono `avatar-profili` e `club-covers`, con scritture proprie e fuori dalle nuove associazioni Annunci/Partner. Zero oggetti in entrambi al momento della lettura. |
| Origine Data API e ricerca | `public_listings`, viste SEO e letture STABLE Partner restano pubbliche. Tabelle private e colonne riservate restano protette da grant/RLS. `vini_cerca` usa la porta protetta POST. | GET/HEAD loopback rispettivamente 200 su proiezione pubblica, 401 su `wines.creato_da` e 405 sulla RPC di ricerca. Production conferma gli ACL della colonna e la volatilità delle firme. Le letture pubbliche legittime restano fuori dal contatore scrivente. Due sessioni con origine attestata comune condividono una sola ammissione e la UI gestisce il 429. La frequenza di rifiuto per utenti dietro un NAT reale resta da misurare. |
| Brain | Lock dell'ammissione comune prima dell'operazione e della riga lease. Il conteggio rimane per tipo. Firme, ruoli, retry e deduplica invariati. | RED `deadlock detected` con due transazioni multi-tipo in ordine opposto. La stessa prova termina dopo il delta. Griglia WI-018 6/6 con sessioni sincronizzate. Il delta serializza ammissione e revoca anche per tipi diversi. |
| Auth | Turnstile predisposto nel primo checkpoint e spento nel servizio hosted. Policy CSP enforcing del candidato con nonce, script e frame del provider consentiti. | Chromium conferma annullamento con Escape, callback di scadenza e blocco rete. Nessuna chiamata Auth nei tre casi. I test ufficiali hanno rilevato il rifiuto di ready() con lo script dinamico. Dopo il fix, Chromium ha osservato due frame e il passaggio di un token sintetico alla richiesta Auth intercettata. Sul servizio Auth isolato, verifica OTP 30 richieste poi 429, identità distinta 403. Configurazione hosted invariata. |
| Legacy FastAPI | Il candidato usa soltanto il provider disabilitato. | Nessun deployment FastAPI identificato nell'inventario GitHub. Il deploy Netlify verificato è del frontend Next.js. Manca un'attestazione del runtime legacy, o della disattivazione del suo accesso al fornitore. Gate AI chiuso. |

### Verifiche locali del delta

- Gate database 12g coperto in due segmenti sullo stack di 155 migration.
  Il prefisso Windows è passato fino al test del worker a eccezione
  dell'arresto SIGTERM, uscito 143 nel runner Windows. Ripresa Linux dallo
  stesso controllo, 41/41 per processi e concorrenza WI-016, senza rieseguire
  il prefisso. Dalla ripresa alla fine, green, 177/177 controlli E2E finali
  e zero residui nella griglia. Log per review nel riepilogo
  `WI-018-completion-verifiche.txt`. Il repository mantiene intatte le
  asserzioni del gate. La prova WI-018 di ricerca usa una barriera fra
  sessioni per tenere occupato il posto durante la verifica.

- Frontend Next.js, 4.213/4.213 test, TypeScript e build verdi, lint con
  cinque avvisi preesistenti e zero errori. Soglia CI portata a 4.197.
  Regressione Auth 5/6 RED e 6/6 GREEN. Il bundle usa una sitekey pubblica
  di test esclusivamente nel banco. Il test browser ha controllato la
  presenza del token, senza registrarne il valore. Il servizio nativo
  aveva già accettato e rifiutato i casi sintetici nel primo checkpoint.
- Chromium ha navigato Accedi, Registrati, Vendi, Cantina e Partner sui
  due bundle, 10/10. Nel candidato, un JPEG caricato da Vendi ha
  attraversato l'ingresso privato. Sul bundle precedente ricostruito
  dalla base WI-017 tramite Webpack, con la stessa API locale, la Cantina dell'utente è
  rimasta leggibile e il vecchio upload pubblico ha dato un rifiuto
  visibile. Il test Partner autenticato ha verificato il rifiuto della
  scrittura precedente e, nel candidato, ingresso privato, WebP pubblicato
  e vetrina salvata. Per una scheda con asset cached sul deploy resta da misurare
  la finestra di aggiornamento effettiva.
- Il test Auth di rate limit ha usato un'identità fissa nel proxy
  locale di prova, come richiesto dal middleware di GoTrue 2.196.0.
  Un conteggio con quella porta senza header non misurava il limite.
  Il test non attesta il comportamento della rete hosted.
- Backend FastAPI invariato rispetto all'albero verificato del primo
  checkpoint, 37 test erano verdi con Ruff e compileall.
  [Integrazione widget Cloudflare](https://developers.cloudflare.com/turnstile/get-started/client-side-rendering/)
  [GoTrue rate limit middleware](https://github.com/supabase/auth/blob/v2.196.0/internal/api/middleware.go)

### Soglie da approvare prima del rilascio

- Annunci, 5 MiB a file JPEG/PNG/WebP/AVIF, 120 oggetti e 300 MiB per
  titolare. Vetrina, WebP 2 MiB, 24 oggetti e 24 MiB per titolare. I limiti
  per file conservano quelli dei bucket; quelli cumulativi sono nuovi.
- Due prenotazioni in corso per titolare, 64 globali, cinque minuti di
  ricezione. Una convalida per titolare, quattro globali, 90 secondi di lease e
  timeout Sharp di 5 secondi. Restano il limite di 40 MP, lato 12.000 e un
  frame del validatore del primo checkpoint. Le quote cumulative sono
  configurabili nella tabella privata. Il tempo di upload può richiedere
  un nuovo invio su connessioni inferiori a circa 140 kbit/s a 5 MiB.
- Recovery su richiesta in lotti di 12. Rilascio della prenotazione alla
  scadenza e smaltimento degli ingressi a nuove richieste. Gli oggetti nuovi
  pubblicati senza associazione diventano candidati alla rimozione dopo
  24 ore. Con traffico assente serve avviare il recupero controllato.
- Il bucket privato aggiunge una copia temporanea. A quota piena, 64
  prenotazioni da 5 MiB possono impegnare fino a 320 MiB simultanei di ingresso
  utile. Un caricamento tipico usa due richieste applicative e trasferimenti
  Storage per ricezione, lettura server, pubblicazione e pulizia. La
  ricezione diretta rispetta 5 MiB con il limite binario delle richieste
  buffered Netlify. Impatto su traffico e costi reali ancora da misurare.
  [Limiti Netlify Functions](https://docs.netlify.com/build/functions/configuration/)
  [Signed upload Supabase](https://supabase.com/docs/reference/javascript/file-buckets-createsigneduploadurl)

### Cutover e ripristino

1. Prima della finestra verificare che la chiave server già prevista dal
   progetto sia configurata per il frontend di destinazione, senza leggere o
   esporre il valore. Provare il percorso sicuro e il comportamento delle
   capacità storiche sullo Storage equivalente alla release hosted.
2. Coordinare il passaggio dello schema e del bundle. Se non sono attivabili
   insieme, mantenere sospesi i nuovi upload pubblici per la durata del
   passaggio. Lasciare disponibili le letture e gli URL storici. Far
   aggiornare le pagine cached. Gli upload del bundle precedente verso i due
   bucket pubblici vengono respinti e i loro token non ottengono una finestra
   speciale. Storage documenta una validità nominale di due ore delle firme.
3. In caso di regressione, mantenere le policy restrittive e sospendere le
   nuove scritture interessate. Le porte di prenotazione e di inizio verifica
   possono essere sospese con una revoca circoscritta a `service_role`.
   Riparare in avanti i metadati o il server,
   preservando gli oggetti e i manifest esistenti. L'enforcement dei
   metadati è stato provato con Storage 1.72.1 locale, compreso il test
   transazionale del provider con versione provvisoria. Una versione
   hosted differente deve superare la stessa prova prima del cutover.
   [Storage RLS](https://supabase.com/docs/guides/storage/security/access-control)
   [Codice Storage v1.72.1](https://github.com/supabase/storage/blob/v1.72.1/src/storage/uploader.ts)

### Review e rilascio

Review indipendente sul solo delta ad alto rischio. Verificare la frontiera
fra signer e pubblicatore, la chiave server, le condizioni della guardia
Storage, il lock di associazione e rimozione, il nuovo ordine Brain e i limiti
riportati per i bundle. Sono disponibili le due migration additive, le
griglie, l'harness HTTP e i commit. Le verifiche BUILD sono evidenze di
implementazione. Il mandato mantiene obbligatoria la review indipendente.

Production in sola lettura. Ledger 152 e ultima migration `20261201151000`,
solo ramo `main`. Netlify READY `6b0ac0a2b233b94bb8a98f29` sul merge WI-017.
Nessuna nuova Preview, deploy o spesa attribuibile al BUILD. Nessuna
attivazione. Banco e runner locali rimossi, zero container e volumi WI-018 e nessun server Next di test in ascolto. Le evidenze sono conservate insieme al checkpoint. Soglie e cutover Storage, policy di rete sull'origine,
configurazione Turnstile e relativo gate di attivazione, eventuale Preview
e attestazione del runtime legacy restano decisioni da coordinare. WI-019
mantiene la verifica della pulizia a lotti dei temporanei AI. WI-020 mantiene
la verifica dell'efficienza della riserva economica.

Il percorso di pubblicazione usa il tag `wi-018-completion-20261128`, senza
aprire branch remoto o PR che possano avviare la Preview. Il tag storico
rimane immutato. Per le verifiche hosted, l'alternativa a consumo zero
rimane un ambiente isolato equivalente già autorizzato. Se la review
richiede una nuova Preview, chiedere autorizzazione per un solo ramo
Micro con fixture sintetiche, spegnimento e verifica entro un'ora.
Stima compute 0,01344 USD per un'ora, più eventuale uso di disco,
traffico e Storage. Il limite di spesa complessivo resta da concordare.
[Costi Supabase Branching](https://supabase.com/docs/guides/platform/manage-your-usage/branching)

Skill utilizzate come istruzioni o checklist: Supabase, Supabase Postgres
Best Practices, vinea-task per il preflight, profilo
vinea-architecture-mapper, vinea-security, vinea-test, vinea-browser-qa e
vinea-review. I playbook esterni TDD, systematic-debugging e
verification-before-completion non erano disponibili nel worktree; applicate
prove RED/GREEN e diagnosi delimitate. Runtime Codex basato su GPT-6;
variante ed effort effettivi non esposti. Nessun cambio modello o subagente.


## Primo checkpoint del 28 novembre 2026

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
