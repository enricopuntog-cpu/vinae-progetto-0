# WI-EXECUTION-18 — Operational readiness (mandato CTO, 9 dicembre 2026)

Documento per fasi. Ogni fase si consolida in una release autonoma; questo file riporta solo ciò che è stato **verificato**.
Dati sintetici; nessuna fonte, prezzo o dato reale in Production; DATA READY resta sospesa.

## Fase A — ciclo delle revisioni delle proposte da fonte

Migration additive `20261221100000_wi_execution_18_a_ciclo_revisioni.sql` e `20261221110000_wi_execution_18_a2_sostegno_varianti.sql`
(ledger atteso 193). Griglie `wi018a` (17), `wi018a2` (17), concorrenza `wi018a_concorrenza.sh` (14, sessioni PostgreSQL separate).

### A — difetti corretti (RED sul banco prima, GREEN dopo)

1. Una proposta si bloccava bene quando il record cambiava, ma **non nasceva mai** una proposta per la revisione aggiornata: la
   deduplicazione usava il riferimento stabile del record. Ora esiste il registro `source_proposal_revisions` (una riga per impronta
   vista di un record): una revisione identica non produce doppioni, una che cambia ciò che si propone fa nascere una proposta nuova e
   **supera** le precedenti aperte (ritirate, storico conservato, non più approvabili, task chiuso dalla regola esistente).
2. Il riesame non aveva cursore: oltre il limite le proposte non venivano viste. Ora `next_after`.
3. L'approvazione leggeva l'attualità senza lock: un aggiornamento o una revoca concorrenti potevano concludersi tra controllo e
   scrittura. Ordine dei lock ovunque: **fonte → record → proposta**.
4. «Crea» o «collega altrove» su un record già legato a un'altra identità finiva in una violazione di unicità incomprensibile: ora
   errore `55000` con il nome dell'identità; collegare alla stessa identità resta consentito.
5. Un record con soli attributi incrementali (denominazione, tipologia, formato, vitigni) non produceva proposta; l'approvazione non
   inventa mai un'annata. Gli attributi diventano rivendicazioni **proposte** (mai accettate) solo con la decisione del curatore.

### A.3 — revisioni ripristinate

- Il record torna a un'impronta **ancora valida**: la proposta si riapre (le altre aperte sono superate), nessuna nuova.
- Il record torna a un'impronta **già decisa** (respinta compresa): la decisione resta, nulla si riapre né nasce; le proposte aperte
  intermedie sono superate. Un rifiuto non si riapre senza evidenza nuova (`wi018a2` 31).
- Task: chiuso dalla regola mentre la proposta è superata; riaperta la proposta, torna in coda **una volta** e la seconda esecuzione non
  duplica (`wi018a2` 32).

### A.2 — annate, formati ed evidenze ritirate

Difetto: annata e formato creati dalla decisione del curatore restavano presentati (ricerca per annata/formato, scheda, barcode,
contesto del Sommelier) come verificati dopo il ritiro del record o la revoca della fonte.

Modello (nessun registro nuovo): il sostegno di una fonte è l'evidenza esistente — la proposta approvata (`resolved_vintage_id`,
`resolved_format_id`), `source_proposal_evidence` e le sottomissioni `src:<fonte>:<record>` delle altre fonti che hanno proposto la
stessa identità (le proposte con la stessa impronta d'identità sono **condivise** fra le fonti). La conferma indipendente del curatore è
un'unica rivendicazione accettata `vintage_documented`/`format_documented` (l'indice `attribute_claims_one_accepted` ne ammette una per
soggetto). Regola, letta dal vivo (nessun lavoro in blocco):

| variante | presentata come verificata |
|---|---|
| nata per altra via (curatore, LWIN), senza proposte di fonte alle spalle | sì, sempre |
| confermata dal curatore (prima, o dopo la fonte con `catalogo_admin_azione`) | sì |
| sostenuta da ≥ 1 proposta approvata con fonte autorizzata e record vivo (evidenza o sottomissione) | sì |
| solo evidenze ritirate o revocate | **no**; la riga resta, riappare se il record torna |

Lettori che usano `catalog.variant_documented` / `catalog.format_documented`: ricerca per caratteristiche (annata/formato),
`vini_canonici_scheda`, `vini_per_codice` (un codice ancorato a una variante non sostenuta non risponde), contesto
`vino_canonico_documentazione`, `vino_collegato_documentazione`; la vista del curatore (`catalogo_admin_vino`) mostra `sostenuta` /
`sostenuto` invece di nasconderla. Nulla si cancella: identità, annate, formati, collegamenti a vini pubblici (`wine_links`) e
bottiglie degli utenti restano.

Casi provati (`wi018a2`): unica fonte ritirata · seconda fonte valida · conferma indipendente del curatore (annata sì, formato no) ·
variante preesistente del curatore (conferma di base registrata prima della fonte) · formato senza annata (nessuna variante creata,
dichiarazione superata al ritiro) · ripristino del record · revoca della seconda fonte · riga e collegamento conservati ·
revoca concorrente (`wi018a_concorrenza.sh`).

**Limite noto.** Se una revisione successiva del record cambia l'annata, la variante approvata resta sostenuta dal record finché
questo vive; la nuova annata chiede una nuova decisione del curatore (la vecchia proposta è già superata).

### Concorrenza e pulizia dei test

La prima versione del test di concorrenza falliva alla seconda corsa (`profiles_pkey`): la pulizia cancellava `auth.users` con
`session_replication_role = replica`, che sospende anche le chiavi esterne a cascata e lasciava il **profilo orfano**. Ora la pulizia
(`pulisci_fixture`) è circoscritta ai soli dati sintetici (fonte `SINT-CONC`, utente `18a…c0ad1`, nomi «Conc…», eventi per attore),
cancella l'utente senza sospendere i trigger, **gira anche all'ingresso** (residui di una corsa interrotta) e verifica a fine corsa
conteggi di ogni tabella `catalog`, profilo, ruolo ed eventi. Provate: due corse consecutive e una corsa dopo `SIGKILL` a metà prova.
Nessun trigger applicativo (`handle_new_user`) è disattivato.

### Sicurezza

Le sei funzioni nuove di A.2 e le cinque di A sono definer **interne senza EXECUTE** per i ruoli applicativi; il riesame e il
generatore restano porte del curatore. Impronta della promozione LWIN `64e038526a78f44070a54498fd0ff607` invariata (verificata in
`wi018a` 17 e `wi018a2` 33), proiezione e promozione spente. Le griglie storiche 12zy/12zs (elenco chiuso delle definer) sono state
aggiornate con le firme nuove.

### Revisione indipendente della Fase A (correzioni applicate)

Letture non ancorate (revisore di codice, audit di sicurezza) sul diff completo. Corretti nella stessa release, con prova (`wi018a2` 34–36):

- **Proposta condivisa fra fonti.** Se cambia solo il record di una fonte, la proposta non si ritira più: se un altro record vivo di una fonte
  autorizzata la dichiara ancora (sottomissione `src:`), l'evidenza passa a quel record (stato corrente, nessun attributo) e la proposta
  resta approvabile (34).
- **Dati documentati e finestra.** `dati_documentati` non mostra più una rivendicazione su un'annata non sostenuta né una legata a un record
  di fonte ritirato; su un'annata sostenuta resta (35).
- **Generatore e import.** Il record si rilegge con `FOR SHARE SKIP LOCKED`: un import che lo tiene in scrittura non provoca attesa né stallo,
  il record è contato in `skipped_busy_or_removed` e ripreso alla corsa successiva.
- **Volume non intero o enorme** (`750.5`, `1e12`): non entra negli attributi, la corsa non si ferma e il cursore avanza (36).
- **Denominazione e tipologia** si propongono come arricchimento solo dove il canonico è vuoto (i vocabolari di fonte e canonico non coincidono:
  «Red» / «Still» non sono informazione nuova).
- Il ramo «aperta e aggiornata» azzera `superseded_by`; il controllo del legame confronta le identità **effettive** (vino fuso);
  la conferma del curatore richiede VINEA-CURATORE autorizzata e lascia un evento di audit (`variant_confirmed`).
- Pulizia della concorrenza circoscritta a «Conc Vino %» / «Conc Cantina %», destinazione loopback letta dopo l'ultima `@`.

**Limiti noti, non corretti in questa release** (nessuna perdita di dati; il curatore vede sempre lo stato):
1. Il sostegno di una variante non confronta il contenuto: se una revisione cambia l'annata, la variante già approvata resta sostenuta
   finché il record vive (vedi sopra). Il registro `source_proposal_revisions` permetterebbe di legarlo all'impronta corrente.
2. Dopo la prima decisione su un'identità, una revisione che aggiunge **solo** attributi (stessa impronta d'identità) è un'esistente
   decisa e non genera una nuova proposta di arricchimento.
3. Un record che torna a un'impronta valida può riaprire una proposta superata anche se una successiva sullo stesso record è stata decisa;
   il curatore può rifiutarla.
4. Il declassamento delle rivendicazioni di un record ritirato è a lotti nel riesame; la lettura (scheda, contesto) è invece dal vivo.
5. Le osservazioni di prezzo già collegate a un'annata non più sostenuta restano nel confronto (decisione del curatore).
6. Per le varianti nate prima di questa release da proposte di fonte (WI-17) la conferma indipendente non esiste: in Production non c'è alcun
   dato reale, ma su un catalogo popolato andrebbe fatta una passata di curatela.

## Fase B — vitigni sul modello delle rivendicazioni

Migration additiva `20261222100000_wi_execution_18_b_vitigni.sql`; griglia `supabase/tests/wi018b_vitigni.sql` (13 casi, registrata nel runner CI); contratto
`tools/wine-catalog/acquisition/contract.mjs`. Dati di prova sintetici; **nessun dato reale, nessuna fonte registrata, nessuna proiezione accesa**.

**Modello.** La composizione di un vino è una rivendicazione di `catalog.attribute_claims`, non una colonna nuova:

| chiave | soggetto | quando |
|---|---|---|
| `grapes` | vino | composizione del vino o della linea, senza annata dichiarata |
| `grapes_vintage` | annata | l'identità porta un'annata esplicita (4 cifre) e quell'annata è registrata per il vino |

La rivendicazione **nasce `proposed`** dalla decisione del curatore sulla proposta (o dalla porta `attributo_proponi`) e diventa leggibile solo
quando il curatore la accetta (`attributo_decidi`). Il valore resta quello dichiarato dalla fonte: lista di 1–20 elementi `{name, percent?}`
(la forma storica `["Nebbiolo"]` resta accettata dalla porta generica). Una nuova accettazione supera la precedente (indice di unicità esistente).

**Contratto di fonte.** Il record dichiara `grapes` **e** `grapes_scope`:

- `wine_composition` → la composizione diventa un attributo dell'evidenza della proposta;
- `denomination_disciplinary` → è il disciplinare della denominazione, **non** la composizione di una bottiglia: il record è valido ma il database lo ignora;
- `grapes` senza scopo valido, scopo senza `grapes`, percentuale fuori da (0, 100], somma > 100,5, campi estranei (per esempio un `variety_code` senza
  diritti) → record rifiutato (`bad_grapes`, `grapes_without_scope`, `bad_grapes_scope`, `grapes_percent_over_100`).

**Cosa non si fa.** Nessuna deduzione dal nome del vino (`Vino Nebbiolo Sette` non ha il vitigno Nebbiolo: caso 4); nessuna percentuale dedotta
(se la fonte non la dà resta `null`: caso 6); nessun uso del `variety_code` di ELID, non decodificato e senza diritti; il disciplinare non diventa
composizione (caso 1).

**Dizionario e sinonimi.** `catalog.grape_varieties` (59 vitigni) e `catalog.grape_synonyms` (106 chiavi normalizzate → vitigno), RLS attiva, nessun
grant, chiusi come ogni tabella del catalogo. Solo sinonimi non controversi (Spanna/Chiavennasca → Nebbiolo, Shiraz → Syrah, Garnacha/Cannonau,
Monastrell/Mataro, Pinot Grigio/Grauburgunder, Zinfandel → Primitivo, Cot → Malbec …); «Prosecco» è omesso di proposito (vitigno e denominazione).
Il valore dichiarato non si riscrive: i sinonimi si risolvono in lettura. Un vitigno fuori dizionario resta cercabile per lo stesso testo
(normalizzato) e nella scheda ha `vitigno: null`, `dichiarato` conservato. **Un termine aggiunto al dizionario dopo l'accettazione vale subito
per la lettura** (nessuna tabella derivata da ricalcolare).

**Lettura «viva».** Una composizione accettata è letta (ricerca, scheda, contesto del Sommelier) solo finché: il valore è una composizione valida, la fonte è
autorizzata, il record di fonte non è ritirato **e dichiara ancora esattamente quella composizione come composizione del vino** (se la fonte cambia lo scopo
in «disciplinare» o i vitigni, si spegne), l'annata (se è di annata) è sostenuta (`catalog.grape_claim_live`; caso 19). Una composizione senza fonte
autorizzata non è mai letta: la porta `attributo_proponi` usa la fonte del curatore. Ritirato il record o revocata la fonte, la
composizione esce dalla lettura e il declassamento a `superseded` segue nel riesame (casi 10 e 11).

**Ricerca.** `public.vini_canonici_per_caratteristiche` ha ora 10 argomenti (`p_vitigno text default null`, +30 punti, `corrispondenze` contiene
`vitigno`); la vecchia firma a 9 argomenti non esiste più (nessun secondo motore). I due chiamanti del frontend usano argomenti con nome e restano
compatibili. Due `EXISTS` (per vino, per annata) al posto di un `OR`. Con `p_annata` o `p_non_millesimato` la composizione di annata deve essere quella **stessa**
annata (caso 17); un vitigno richiesto che dopo la normalizzazione è vuoto («%», «---») non dà nessuna riga, mai «nessun vincolo» (caso 16).

**Scheda e contesto.** `private.vino_canonico_documentazione` espone la chiave `vitigni`: per ogni composizione viva, livello (`vino`/`annata`),
anno, elementi `{dichiarato, vitigno, percentuale}`, fonte, licenza e attribuzione.

**Impronta di promozione LWIN.** Invariata (`64e038526a78f44070a54498fd0ff607`, verificata nella migration e nel caso 13). Per questo **non** si
aggiunge alcun trigger su `attribute_claims` (l'impronta li include): la forma della composizione si controlla nelle porte che scrivono le
rivendicazioni (`propose_attribute_claim`, `source_proposal_claims_register`). Una prima versione con trigger e tabella derivata è stata scartata
per questo motivo (la migration stessa lo rilevava).

**Pilota complementare: NON eseguito.** Il mandato lo ammette (fino a 100 record locali) solo con licenza e accesso verificati; le licenze di
ELID e BC Liquor non sono verificate (`CHANGES.log`). Nessun dato reale è stato letto.

**Revisione indipendente della Fase B (correzioni applicate, griglia casi 14–20).** Revisore di codice e audit di sicurezza, sola lettura. Corretti:

- elementi senza nome (`{}`, solo percentuale), nome numerico, senza lettere o cifre, con caratteri invisibili (Cf) o percentuale testuale passavano la
  validazione per la logica a tre valori: ora rifiutati (`23514`), con lo stesso controllo nel contratto JS (che rifiuta anche lo stesso vitigno due volte);
- dal record, **tutto o niente**: un elemento non valido annulla l'intera composizione (prima gli elementi non oggetto sparivano in silenzio);
- annata dichiarata dal record ma non registrata sul vino: la composizione **non** ricade più sul vino;
- alla decisione il record di fonte è riletto: deve dichiarare ancora quella composizione con scopo `wine_composition` (evidenze generate prima della Fase B senza scopo non diventano composizioni);
- lettori robusti a un valore non lista accettato per inserimento diretto del curatore (che non passa dalla validazione: nessun trigger per non cambiare l'impronta);
- `vitigni` ordina il vino per primo e le annate recenti per prime. `dati_documentati` continua a contenere anche il valore grezzo di `grapes`/`grapes_vintage` (il contesto del Sommelier e il vino collegato lo leggono da lì: contratto di WI-016/WI-020): la doppia presenza è voluta, `vitigni` è la forma strutturata;
- `source_enrichment_gap` considera anche le composizioni sulle annate del vino (non si ripropone la stessa composizione a ogni revisione);
- chiavi di duplicato con prefisso (`id:` / `txt:`).

I casi 14–20 non sono stati eseguiti contro il codice precedente (nessun RED misurato): i difetti sono stati dimostrati per lettura dai revisori e corretti.

**Limiti noti.**
1. Con più composizioni accettate per lo stesso vino da fonti diverse vale quella accettata per ultima (una sola accettata per attributo e soggetto); non c'è confronto fra fonti.
2. La percentuale è conservata come dichiarata: la somma < 100 (vitigni non elencati) non è un errore.
3. Il dizionario non è esteso a tutti i vitigni del mondo: i fuori dizionario restano cercabili per testo, non per sinonimo.
4. La composizione di annata richiede che l'annata sia già registrata; altrimenti la proposta è sul vino (e il curatore può rifiutarla).
5. Nessuna interfaccia amministrativa dedicata ai vitigni: si usano le porte generiche degli attributi.
6. ~~Il ruolo `catalog_curator` ha INSERT diretto su `attribute_claims`~~ **Affermazione errata, corretta in WI-EXECUTION-19 A.4:** il ruolo aveva privilegi di tabella ereditati che la migration `20261224100000` revoca; le scritture passano da porte validate (`catalog.propose_attribute_claim`, `catalog.review_attribute_claim`). Nessun trigger nuovo; impronta e digest invariati.
7. La chiave `vitigni` arriva a scheda e contesto del Sommelier; il vino collegato legge solo `dati_documentati` (dove la composizione compare nel valore grezzo).
8. ~~Nessuna misura delle prestazioni della ricerca per solo vitigno a 200.000 vini.~~ Misurata e corretta in WI-EXECUTION-19 E (`wi019e`, migration `20261224130000`).
9. ~~La scheda frontend non mostra ancora la chiave `vitigni`.~~ Collegata in WI-EXECUTION-19 B (dizionario, `p_vitigno`, scheda canonica, vino collegato, contesto del Sommelier).

## Fase C — Company Brain operativo sul banco

Migration additiva `20261223100000_wi_execution_18_c_riconciliazione.sql` (ledger atteso 195); griglia `supabase/tests/wi018c_riconciliazione.sql` (17 casi), prova
end-to-end con processi veri `supabase/tests/wi018c_ciclo_operativo.sh` (24 controlli) e `wi018c_negativi.mjs`, tutte registrate in `12g_ci_run.sh`. Dati di prova sintetici;
**nessun agente, worker, scheduler o notifica acceso in Production, nessun dato reale**. Nessuna tabella, nessun trigger, nessun privilegio nuovo; l'impronta LWIN
`64e038526a78f44070a54498fd0ff607` resta invariata.

**Il ciclo, provato dall'inizio alla fine** (`wi018c_ciclo_operativo.sh`, PostgreSQL e processi veri, login dell'agente con privilegi minimi):

1. un agente nasce **spento** e non prende nulla finché non viene acceso (42501);
2. il Catalog Manager (deterministico, nessuna AI) accoda e analizza la proposta al catalogo e la consegna **in approvazione** con evidenze e una proposta strutturata, senza eseguire nulla: proposta ancora aperta, zero vini, zero produttori;
3. con la **credenziale vera dell'agente** dieci tentativi non autorizzati (approvare e confermare il proprio lavoro, aggiornare o cancellare task ed evidenze, riconciliare, applicare la proposta con la porta del curatore, scrivere nel catalogo, toccare le anomalie, disabilitare un agente) sono tutti negati con `42501`; dopo i tentativi nulla è cambiato;
4. un admin di prova **approva**; l'approvazione da sola non applica nulla al catalogo;
5. la **conferma prematura è rifiutata** (`55000`): la proposta non risulta ancora decisa nel catalogo (difetto corretto qui, sotto);
6. il curatore applica la decisione con la porta del dominio (`catalogo_admin_proposta_decidi`): identità creata nel catalogo;
7. la conferma dopo l'applicazione chiude il task (`completato`) e registra l'esito di **riconciliazione** (`conforme`) nel bus degli eventi: decisione, conferma e riconciliazione sono tre eventi tracciabili;
8. il **Data Quality successivo** vede il produttore appena creato senza paese: anomalia `P3` aperta e task `qualita.scansione` accodato; il worker lo analizza con una credenziale che non vede il catalogo;
9. una seconda scansione **non duplica**: l'anomalia persiste (occorrenze 2), un solo record, nessun task nuovo; l'admin la prende in carico (resta in carico alla scansione successiva) e può ignorarla solo con un motivo e per un tempo limitato;
10. nessun dato reale, nessuna proiezione accesa, impronta della promozione invariata; i residui della prova sono zero (verificati dallo script).

**Difetto corretto (RED sul banco prima, GREEN dopo).** La conferma «eseguito» di un task di proposta al catalogo era una dichiarazione dell'admin: nessuno verificava che il catalogo
riflettesse la decisione. Ora `brain.task_reconcile` (interna, nessun `EXECUTE` per i ruoli applicativi) confronta la proposta dell'agente con lo stato della proposta nel catalogo e
`azienda_admin_task_decidi` rifiuta `conferma_eseguito` con `55000` se la proposta è ancora aperta **e l'agente proponeva una modifica del catalogo** (`collega`, `crea`). Esiti: `conforme`, `difforme` (il curatore ha deciso altro, o collegato un altro vino: l'agente propone, non decide;
la conferma passa e l'esito resta in evidenza), `non_eseguito` (blocca), `non_applicabile` (altro tipo di task, proposta ritirata o inesistente, azione sconosciuta o assente, oppure azione che chiede solo di guardare o attendere — conflitto, verifiche, quarantena, attesa — con la proposta ancora aperta). Mai `conforme` per default. Nell'esito e negli eventi entra solo un'azione di una lista chiusa (`altra` per il resto): il testo libero dell'agente non viene copiato nel registro. Sulla vecchia porta i casi 1–5 e 7 della griglia diventano rossi; sulla nuova 17/17.

**SIGTERM su Linux.** La prova esiste già nel gate reale (`wi019_runtime.sh`, registrata in `12g_ci_run.sh`, gira su runner Linux): SIGTERM durante l'I/O con uscita pulita entro la grazia e
annullamento della query, restituzione del lease, SIGTERM con I/O che si sblocca nella grazia, `docker stop` sulla stessa immagine con limiti di risorse (memoria, CPU, PID, filesystem di sola lettura).
Su Windows quei casi sono saltati, in CI no. La Fase C non li duplica: aggiunge la prova del ciclo dopo l'approvazione.

**Revisione indipendente** (`vinea-code-reviewer`, `vinea-security-auditor`): nessun critico. Corretti nella stessa release: vicolo cieco delle azioni che non chiedono una modifica (ora confermabili), default `conforme` su azione sconosciuta o nulla, proposta inesistente con esito proprio, confronto del vino in forma canonica, testo libero dell'agente non copiato negli eventi, `brain_worker` e `anon` aggiunti al controllo della migration, sei casi di griglia aggiunti (collega A/collegato B, crea/curatore collega, senza riferimento, attendi con proposta aperta, `annulla` su task bloccato, azione di 4000 caratteri) e l'azione proposta asserita nel ciclo end-to-end. Residuo accettato: finestra TOCTOU fra riconciliazione e transizione senza lock sulla proposta (al più un `55000` spurio, riprovabile; le transizioni di una proposta sono monotone).

**Limiti.**
1. La riconciliazione confronta lo stato della proposta, non l'intero contenuto: per «collega» verifica che sia collegata a *quel* vino; per «crea» che l'identità sia stata creata, non che i campi coincidano con quelli suggeriti.
2. I task diversi da `catalogo.proposta` non hanno riconciliazione (`non_applicabile`): la scansione di qualità si chiude con la decisione dell'admin, la cura della causa dell'anomalia è un'altra azione.
3. La chiusura di un'anomalia per rimozione della causa (produttore con paese) non è nel ciclo: non esiste una porta amministrativa del produttore, quindi la prova si ferma a «persistente, in carico, ignorata con motivo».
4. Il worker usa regole deterministiche; nessun modello AI, nessuna chiamata di rete.
5. Nessun ospite reale: il ciclo gira sul banco locale e nella CI, non su Railway (fase E).

## Fase D — osservazione coordinata: chi si accorge di cosa

Nessun componente nuovo: scheduler, Sentinel, heartbeat, osservatore indipendente, anomalie, politica di notifica e Founder Control Center
esistono da WI-013…WI-019. La Fase D li fa girare **insieme, con processi veri e PostgreSQL**, e misura chi vede quale arresto
(`supabase/tests/wi018d_osservazione.sh`, 45 controlli, registrato in `12g_ci_run.sh`; parte da brain vuoto e lavori spenti, ripristina scheduler,
fonte e ruoli, verifica i residui). Una sola modifica al codice: l'osservatore stampa anche `agenti_accesi`, perché un verde significa
«la catena di osservazione è viva», non «gli agenti lavorano».

### Matrice dei fermi (misurata)

| Che cosa non parte o si ferma | Chi lo vede | Come | Chi NON può vederlo |
|---|---|---|---|
| Scheduler mai partito | osservatore (`scheduler_mai_eseguito`), Control Center (`mai_eseguito`) | un tick a mano **non** conta come pianificato (solo l'attore `pg_cron*`) | Sentinel (dipende dallo scheduler) |
| Scheduler fermo dopo l'avvio | osservatore (`scheduler_in_ritardo`), Control Center (`in_ritardo`) | letture passive del battito | Sentinel: senza giri non gira e non apre alcuna anomalia (provato) |
| Sentinel mai eseguita / ferma, scheduler vivo | osservatore (`sentinel_mai_eseguita`, `sentinel_in_ritardo`), Control Center | conta solo l'ultima esecuzione **completa** | Sentinel stessa |
| Worker acceso e mai partito | osservatore (`worker_senza_battito`), Sentinel (P2 `agente_senza_battito`), Control Center | `last_poll_at` assente = muto, anche a coda vuota | — (due controlli indipendenti) |
| Worker fermo dopo l'avvio | osservatore (30 min), Sentinel (60 min) | l'anomalia si chiude da sola alla ripresa | — |
| Osservatore mai partito o fermo | Sentinel (P2 `sorgente_monitor_ferma`, a fonte accesa, anche senza alcun battito mai ricevuto) | doppio dell'intervallo atteso | l'osservatore stesso |
| **Scheduler e osservatore fermi insieme** | **nessuno, in modo attivo** | solo il Control Center, se qualcuno lo apre | tutti: **lacuna dichiarata**, richiede un controllo di assenza su un fornitore esterno (VPM-022C-OBS-01; scelta del founder) |

Il battito di un worker non è lavoro: per il Control Center un agente acceso senza prese resta `acceso_senza_attivita` e `agenti.operativi = 0`.
«Operativo» richiede una presa nelle ultime 24 ore; un verde dell'osservatore non lo dichiara. Un'anomalia sparita si chiude alla Sentinel
successiva, una che ritorna si riapre.

### Anomalie, escalation e notifiche simulate

`notifiche.mjs --prova` (processo vero, login `brain_notify`): P0 subito, P1 una notifica, P2 in riepilogo, P3 nessuna; non registra nulla, e senza
`--prova` esce con 2 (canale non scelto non è un verde). `wi018d_canale_simulato.mjs` usa piano e consegna veri con un canale **locale** (nessuna
rete, rifiuta host non loopback): un canale che non conferma non produce recapiti (si ritenta), uno che conferma registra solo `simulato`; subito
dopo non c'è nulla da ripetere; dopo 30 minuti senza presa in carico il P0 sale in escalation (P1 e P2 no); la presa in carico dal Control Center
(`azienda_admin_anomalia_aggiorna`) la ferma. I login dell'osservatore e del notificatore non leggono tabelle del brain e l'osservatore non può
registrare recapiti (42501).

### RED
Mutazione dell'osservatore (worker muto non più riportato): 3 controlli su 45 diventano rossi (42/45); ripristinato, 45/45.

### Limiti e classificazione
- **Prerequisito di attivazione:** un controllo di assenza esterno che copra il fermo simultaneo di scheduler e osservatore (e il canale di avviso: nessun canale è scelto). Senza di esso un'accensione reale resta «collaudata sul banco, non sorvegliata».
- Il banco non ha `pg_cron`: l'attore `pg_cron:*` è simulato con la stessa funzione; il giro reale da `pg_cron` si osserva solo in Production (passo del founder).
- Le P0 e P1 della prova sono segnalazioni di fixture (nessun controllo di Sentinel nasce P0).
- Nessuna notifica reale, nessun fornitore, nessun segreto.

## Fase E — candidato del primo worker ospitato (Data Quality)

Il piano è quello del 5 dicembre (`docs/COMPANY_BRAIN.md` §3.2: un servizio Railway per agente, cron ogni 15 minuti, comando di default, login minimo): **non
riprogettato**. La prova di SIGTERM e `docker stop` esiste già in `wi019_runtime.sh` (CI: 19/19) e non è riscritta. Mancavano due cose, ora presenti:

1. **`tools/company-brain/verifica-ambiente.mjs`** (nell'immagine): verifica l'ambiente **prima** dell'interruttore, senza prendere lavoro, senza scrivere e senza leggere dati.
   Risponde solo vero/falso (nessun nome, host o valore): TLS verificato fuori da loopback, login senza attributi elevati e non membro di ruoli amministrativi, limite di due
   connessioni, membro di `brain_worker`, timeout di ruolo, nessun accesso al catalogo né alle tabelle del brain (42501), e **annullamento effettivo di una query da una seconda
   sessione dello stesso login** — la strada che ferma un lavoro all'arresto dell'ospite, mai provata attraverso il pooler in modalità sessione. Esce 0 pronto, 1 non pronto,
   2 non configurato o rifiutato (proprietario, `service_role`, porta 6543, senza CA).
2. **`supabase/tests/wi018e_candidato_ospitato.sh`** (27 controlli, registrato in `12g_ci_run.sh`, Docker in CI): l'immagine costruita da zero su Linux e avviata **come la avvierebbe
   Railway** — sole variabili d'ambiente, comando di default, nessun flag di sicurezza — contro un PostgreSQL di prova. RED: con il controllo del login ristretto reso sempre vero
   la prova diventa rossa (26/27).

### Requisiti del mandato → evidenza

| Requisito | Evidenza (banco/CI) |
|---|---|
| Build Linux | immagine `oven/bun:1.3.14-alpine` costruita in prova: `Linux`, utente `bun` non root, Bun 1.3.14 |
| Privilegio minimo | verifica dell'ambiente (login ristretto, `brain_worker`, nessun ruolo amministrativo, 42501 su catalogo, task e scritture del brain); un login CREATEROLE o con limite ≠ 2 risulta «non pronto» |
| Isolamento | contenuto dell'immagine chiuso (nessun `.env`, certificato, chiave, SQL, log, JSON); nessuna variabile applicativa nell'immagine; segreti solo come variabili d'ambiente dell'ospite |
| Limiti di risorse | giro riuscito anche con `--read-only --memory 256m --cpus 0.5 --pids-limit 128 --cap-drop ALL --no-new-privileges`, senza OOM; **senza** i flag (Railway) funziona lo stesso |
| TLS | fuori da loopback: senza CA, con `sslmode` diverso da `verify-full` o sul pooler 6543 il contenitore rifiuta **prima** di connettersi (uscita 2); catena e nome verificati provati il 4/12 contro `aws-0-eu-west-1.pooler.supabase.com:5432` (sola negoziazione) |
| Arresto | SIGTERM/`docker stop` durante l'I/O e nella grazia: `wi019_runtime.sh` (non riscritto); un giro termina da solo, entro secondi, con 0 |
| Rollback e spegnimento | scala provata sul solo Data Quality: sospensione dal Control Center → `brain.disable_agent` → `nologin`; a ogni gradino il giro dopo è rifiutato (42501 / connessione) e il task resta in coda; la sospensione si toglie e si riprende. Rollback del codice = ridistribuire l'immagine precedente (nessuna migration collegata) |
| Osservazione | Fase D: osservatore e Sentinel vedono il worker mai partito o fermo; il verde non lo dichiara operativo |
| Compatibilità con il cron | un giro: sole variabili, comando di default, 0 e poi esce; coda vuota → 0 senza fare nulla; **due giri sovrapposti** → il task è preso una volta sola, nessun doppione |
| Spento di default | senza interruttore uscita 2 «disattivato»; con interruttore ma agente spento nel database uscita 1 con 42501 e task intatto |

Il giro dura secondi, quindi il cron ogni 15 minuti sta sotto le soglie del battito (30 minuti l'osservatore, 60 Sentinel).

### Non provato (ambiente reale)
Un servizio Railway reale; il login sul database ospitato e il limite di due connessioni attraverso il pooler (lo prova `verifica-ambiente.mjs` il giorno dell'attivazione); la CA del
progetto in `VINEA_DB_CA_PEM` sul servizio; le metriche reali di CPU/memoria; l'assenza di `--read-only`, `cap-drop`, `no-new-privileges`, `pids-limit` su Railway (accettazione da scrivere, §3.2).

### Decisioni riservate al founder per l'attivazione successiva (elenco, nulla è richiesto ora)
1. Autorizzare il servizio Railway e il costo (stima ≈ 1 $/mese, dentro il credito Hobby; non è una fattura) e **accettare per iscritto** l'isolamento minore di Railway.
2. Creare il login del Data Quality (`agente/registra.sql`, password con `\password`) e inserire lui `VINEA_AGENT_DATABASE_URL` (Session Pooler 5432, `sslmode=verify-full`) e `VINEA_DB_CA_PEM`;
   cron 15 minuti, draining ≥ 10 s, watch paths come in §3.2.
3. Eseguire una volta `verifica-ambiente.mjs` sul servizio e leggere «pronto»; solo dopo accendere l'agente nel database, fare il primo giro supervisionato `--max 1` e, per **ultima**, `VINEA_WORKER_ENABLED=true`.
4. Scegliere il controllo di assenza esterno e il canale di avviso (lacuna della Fase D) **prima** di dichiarare il worker «sorvegliato».
5. Decidere quando riprendere DATA READY: il Data Quality su un catalogo vuoto non produce nulla di utile, e il lavoro `qualita_catalogo` dello scheduler si accende solo dopo l'ambiente.

## Fase F — Sommelier `economia-v1` lato server

La forma `economia-v1` (WI-EXECUTION-15 F) era un contratto puro, non collegato. Ora la Edge Function `ai-sommelier` può includerla, **solo se il client la chiede** e **solo calcolata dal server**. L'AI resta spenta (`AI_ENABLED` assente); nessun fornitore reale è stato chiamato.

### Cosa è collegato
| Elemento | Scelta |
|---|---|
| Richiesta | `contesto: { tipo: "vino", annuncio_id, economia: true }` oppure `{ tipo: "cantina", consenso: true, economia: true, consenso_costo?: true }`. Solo il booleano `true` accende; ogni altro tipo, `consenso_costo` sul vino o senza `economia`, e `economia` sulla ricerca → 400 «Contesto non valido», prima di qualunque lettura |
| Il client non porta valori | prezzi, valori, stime o costi nel corpo sono ignorati (provato con numeri sentinella). Il solo dato economico che il modello vede è quello letto dal server |
| Fonte dei dati | le porte `prezzi_vino_riferimenti` e `prezzi_cantina_riferimenti` (concesse a `authenticated`, non a `service_role`), chiamate con un client creato con `SUPABASE_ANON_KEY` (iniettata dalla piattaforma: nessuna variabile nuova) e il **token dell'utente**. Interruttori, kill switch (`brain.is_suspended`), limite di 60 richieste/min e protezione letture sono quelli del database; porta spenta, errore o configurazione incompleta → nessun blocco, il Sommelier risponde come prima. Prova sullo stack vero: la porta risponde al token (con il client di servizio rifiuterebbe) |
| Calcolo | lo stesso codice del frontend: `_shared/prezzi-valutazione.ts`, `prezzi-riferimenti.ts` e `sommelier-economia.ts` sono copie esatte (un test confronta i file e fallisce alla minima divergenza); la decisione dell'elenco chiuso dei campi è provata sugli stessi casi |
| Valutazione ≠ riferimento di prezzo | `valoreStimato` (solo vendite concluse) resta distinto da `prezzoRichiesto` e da listino, ingrosso, asta; i richiesti da soli danno «non disponibile» per la stima. Le regole fisse viaggiano con i dati |
| Minimizzazione | solo conteggi e sintesi: nessuna fonte, slug, identificativo o riga (il test cerca le fonti sentinella). Scheda: una riga ≤ 1.500 caratteri. Cantina: regole una volta, al più 4 gruppi (i primi del contesto, indicati per posizione), ≤ 4.000 caratteri; sopra il tetto si tolgono gruppi dalla coda |
| Costo personale | la colonna `acquisition_cost_cents` si legge **solo** con `consenso_costo: true` (senza, l'elenco colonne è identico a prima, test sull'elenco chiuso invariato). Entra solo nel blocco economico e solo se **uguale su tutte** le bottiglie del gruppo: costi diversi o mancanti → «non_condiviso» (nessuna media, nessuna scelta). Mai sul vino di un annuncio |
| Affidabilità del blocco | le porte hanno una scadenza di 4 secondi (poi «nessun blocco»); la porta della Cantina deve rispondere proprio per gli `slug`/`formato` chiesti e nello stesso ordine, altrimenti nessun blocco; il blocco dichiara `gruppiNelContesto` e `gruppiValutati` (i gruppi oltre i valutati sono «non valutati», non «senza dati») e `non_condiviso` è spiegato al modello come «costo non nel contesto», non come rifiuto dell'utente |
| Budget e gateway | invariati; il blocco è un'aggiunta: se farebbe superare il tetto di ingresso del gateway, si omette e la risposta è quella di prima |

### Prove
- `sommelier-edge.test.ts`: 108 → 125 (17 nuovi, database e fornitore finti, nessuna rete). RED misurato per mutazione: leggere sempre la colonna del costo → 3 fallimenti; accettare `consenso_costo` senza `economia` → 1.
- `sommelier-economia-server.test.ts` (24): parità delle copie, stessa decisione di `accettaRiferimento`, tetti, costo solo con `true`.
- Stack vero in CI (`wi004_sommelier_postgrest.sh`): quattro prove nuove con PostgREST e Auth veri e interruttore acceso solo nello stack effimero (rispento in uscita).
- Revisione indipendente (agente `vinea-security-auditor`, sola lettura): nessun rilievo critico o alto; quattro rilievi bassi corretti (scadenza delle porte, gruppi non valutati dichiarati, spiegazione di `non_condiviso`, eco di slug/formato). Resta come nota che una risposta del modello che riportasse il costo verrebbe salvata nello storico della stessa sessione (stesso utente), senza ricontrollare il consenso nei turni successivi, e che la porta economica consuma la quota `prezzi-valutazione` anche con l'AI chiusa per budget.
- Suite `frontend-next`: 4.812 test; soglia CI alzata a 4.800.

### Non fatto, e perché
- ~~Il frontend non invia ancora `economia`.~~ Collegato in WI-EXECUTION-19 C: due interruttori spenti per difetto nel pannello del Sommelier; il browser invia solo booleani.
- Nessuna prova con osservazioni reali nello stack di CI (la tabella è append-only). In WI-EXECUTION-19 C è stata aggiunta una prova a due stadi con osservazioni SINTETICHE su uno stack effimero dedicato (uscita vera della porta → codice vero del server → fornitore simulato).
- La qualità statistica su dati reali resta sconosciuta (limite di WI-EXECUTION-15).
