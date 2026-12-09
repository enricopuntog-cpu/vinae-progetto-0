# WI-EXECUTION-17 — Living Catalog, arricchimento dalle fonti e completamento dell'acquisizione

Data: 9 dicembre 2026. Stato: **costruito e collaudato sul banco locale isolato; nulla in Production** (nessun DATA READY,
nessun dato, prezzo o fonte reale, proiezione, AI, worker o scheduler spenti, nessun servizio nuovo). Questo documento contiene
solo codice, conteggi misurati e decisioni; gli snapshot e i file delle fonti stanno fuori dal repository.

Vocabolario di stato (mai mescolato): ACQUISITO · NORMALIZZATO · MATCHATO · PROPOSTO · APPROVATO · PROMOSSO · PUBBLICATO · OPERATIVO.
In questo lavoro si arriva al più a **PROPOSTO** (e, sul banco con dati sintetici, ad **APPROVATO** da un amministratore di prova).
Nessun record reale è PROMOSSO, PUBBLICATO o OPERATIVO.

## 1. Verdetti per fase

| Fase | Oggetto | Verdetto | Prova |
|---|---|---|---|
| A | Nucleo di acquisizione sicuro (copertura degli snapshot, identità dell'acquisizione, atomicità, concorrenza) | **COMPLETA** | griglia `wi017a` 21/21; `12zs` 153/153 e `12zy` 246/246 con il percorso LWIN identico; 14 test del CLI |
| B | Matching internazionale attendibile | **COMPLETA** | griglia `wi017b` 29/29; `wi016a` 32/32; test Node di equivalenza fra offline e SQL |
| C | Dalla fonte al canonico (arricchimento, nuova identità, riesame) | **COMPLETA, limite dichiarato sui vitigni** | griglia `wi017c` 22/22 |
| D | Riconoscimento dei prodotti commerciali (BC Liquor) | **COMPLETA per il perimetro «candidati»** | 10 test Node, benchmark deterministico, `wi017b` casi 28–29 |
| E | Ricerca per caratteristiche con annata, NV, formato, denominazione | **COMPLETA, limite dichiarato sui vitigni** | griglia `wi017e` 19/19; 153 test frontend sulla ricerca; misure a 200.000 vini |
| F | Ciclo completo del Company Brain con il worker reale | **COMPLETA sul banco; arresto SIGTERM non eseguito su Windows** | `tools/company-brain/prova/ciclo-locale.mjs`: 14 prove eseguite + 1 (SIGTERM) non eseguibile su Windows |
| G | Piano di campionamento per l'espansione delle fonti | **PIANO** (nessuna espansione eseguita) | §8 |

## 2. Fase A — nucleo di acquisizione sicuro

Difetto riprodotto con un test che falliva (RED): `catalog.finish_import_run` trattava **ogni** snapshot come lo stato completo della
fonte; uno snapshot parziale (un paese, una query, un'acquisizione interrotta) ritirava i record validi che non conteneva. La soglia
del 20 % non lo rende sicuro (un campione del 10 % ritira il 90 % senza saperlo).

- Migrazione `20261220100000`: il riepilogo dichiara la **copertura** (`complete` — percorso LWIN identico, `complete_scope` con ambito
  dichiarato, `partial` | `incremental` | `cumulative`, che **non ritirano mai per assenza**, nemmeno con `allow_mass_removal`). Un ritiro
  si produce solo da `documented_removals` (identificativi che la fonte stessa ha dichiarato rimossi).
- Lato strumenti: copertura derivata con prova (`coverage.mjs`); l'identità dell'acquisizione è distinta dall'hash dei byte; creazione
  concorrente degli snapshot atomica; registro delle richieste con blocco; l'URL del banco si legge solo dall'ambiente e il database
  raggiunto deve essere un banco isolato (non basta un indirizzo di loopback); `measure` misura solo i record che la validazione accetta.

## 3. Fase B — matching internazionale attendibile

Difetti corretti: una conferma LWIN verificava solo il produttore; il paese non era uniforme (l'identità canonica non portava il paese);
`producer_name_relation` trattava come uguale l'inclusione con una parola distintiva in più (Château Latour / Château Latour Martillac);
il matching SQL senza LWIN non cercava nella fonte LWIN in staging; i GTIN non rispettavano fonte, evidenza, revoca e identità effettiva.

Regole (stessa logica in SQL e nella misura offline; **limite**: la normalizzazione del testo differisce, in SQL la punteggiatura è conservata e offline no, quindi «Saint-Emilion» e «Saint Emilion» sono lo stesso nome offline e due nomi in SQL, con al peggio un candidato duplicato che il curatore vede): relazione del produttore `same | variant | different`; relazione del nome del vino
`same | variant | different | unknown` (gli articoli non contano); chiave del paese con alias; decisione LWIN: **conferma solo se tutto è
coerente**, nome sconosciuto → `lwin_probable_variant`, qualunque `different` → `lwin_conflict`. Classe nuova `lwin_identity_match`:
l'identità è già nella fonte LWIN, quindi **non genera una proposta di nuova identità**. I GTIN valgono solo se collegati, attivi, di fonte
autorizzata, su identità effettiva e attiva; l'esito riporta fonte, modo ed evidenza.

**Misura prima/dopo** (ELID, 1000 record Italia, contro 185.761 righe LWIN vive):

| Classe | Prima (WI-16) | Dopo (WI-17 B) |
|---|---|---|
| LWIN confermato | 958 | **802** |
| LWIN, produttore variante | 3 | — |
| LWIN, variante probabile (nome o produttore) | — | **150** |
| LWIN con più alias | 7 | 7 |
| LWIN in conflitto | 1 | **10** |
| Nuovo vino di produttore noto | 27 | 27 |
| Candidata nuova identità | 4 | 4 |

Delle 958 «conferme» di prima, 156 non lo sono più: 147 hanno nome del vino variante o sconosciuto (ora «variante probabile») e 9 un nome **diverso**
(ora «conflitto»): erano conferme sbagliate o non dimostrate. Nessun record è stato perso: la somma delle classi resta 1000. Il file BC (6.231 righe) non cambia classi: i suoi prodotti non
hanno produttore e nome separati (§5).

## 4. Fase C — dalla fonte al canonico

Percorso: fonte approvata → proposta (`catalog.source_proposals_generate`) → decisione di un amministratore
(`public.catalogo_admin_proposta_decidi`: `collega | crea | rifiuta | duplicata`) → identità, annata e formato scritti dalle porte
dei curatori. Nulla si scrive da solo e nulla si pubblica da solo.

- **Arricchimento di un'identità esistente**: annata, non millesimato, formato, tipo, denominazione, origine dichiarati dalla fonte
  diventano proposta di arricchimento (una per identità e fonte); `C5` (nulla di nuovo) non produce proposta. **Limiti noti** (curatore): un record con il solo formato (senza annata né NV) genera una proposta ma l'approvazione non scrive il formato (richiede un'annata); se il record di fonte è già legato a un altro vino, «collega» a un vino diverso fallisce con un errore di unicità non descrittivo e la proposta resta aperta.
- **Nuova identità senza LWIN** (via multi-fonte): produttore, vino, annata, formato, tipo e denominazione nella stessa proposta.
- **Evidenza legata alla revisione**: la tabella `catalog.source_proposal_evidence` lega contributo, record di fonte, impronta e
  revisione; l'approvazione si **blocca** (`55000`) se il record è cambiato, ritirato o se la fonte non è più autorizzata.
  L'approvazione scrive un collegamento `source_record` con modo e evidenza.
- **Riesame** (`catalog.source_proposals_reexamine`): quando la fonte cambia o ritira un record, le proposte aperte diventano «superate» e l'approvazione è rifiutata (55000); il curatore può solo rifiutarle. **Limite**: un record che ha già una proposta (anche rifiutata) non ne genera una nuova con la revisione aggiornata; la rigenerazione per revisione non esiste ancora.
- **Mai dedotto**: un'annata ricavata solo dal nome del prodotto (`name_suffix_unverified`) non viaggia; NV e annata esatta sono
  stati distinti; il formato è quello dichiarato.

**Limite dichiarato — vitigni.** La fonte ELID dà solo un `variety_code` non decodificato e il contratto dei record non ha un campo
vitigni: i vitigni **non** sono arricchiti. Sbloccarli richiede una tabella di decodifica documentata dal titolare e un campo nel
contratto: è un lavoro a parte, non una scorciatoia (un vitigno dedotto dal nome sarebbe un'invenzione).

## 5. Fase D — prodotti commerciali (BC Liquor)

Un prodotto commerciale non è un'identità: porta un nome di prodotto, un codice a barre, un formato, un prezzo di listino.
`tools/wine-catalog/acquisition/commercial.mjs` propone solo **candidati per il curatore**:

- classi: `no_producer`, `producer_ambiguous`, `producer_only`, `producer_wine_candidate`, `producer_wine_ambiguous`. Nessuna crea un vino,
  un produttore o un LWIN. Un «produttore» fatto di parole generiche (Grand, Cantine, Saint…) non esiste; con più produttori nel nome
  vince quello dopo il trattino; un nome di vino di un solo termine con altre parole non spiegate resta «solo produttore».
- **Benchmark deterministico** (`acquire.mjs benchmark <LWIN.xlsx> --n 100`, ordine per hash stabile, 4 forme di nome BC, controlli
  negativi in un altro paese): su 100 vini LWIN, **84 candidati, 84 corretti (100 %)**, produttore riconosciuto in 91; su 2.000: 1.647
  candidati, 1.640 corretti (99,6 %), 7 errati, copertura 82,4 %; controlli negativi: 0 candidati. Il benchmark è una verità
  costruita (sintetica da LWIN), non un campione reale.
- **Listino BC reale** (6.231 prodotti, misurato in locale): 1.030 candidati forti, 14 ambigui, 3.852 solo produttore, 193 produttore
  ambiguo, 1.142 nessun produttore. Una rilettura manuale di 100 prodotti scelti per hash ha mostrato i casi corretti (es. nome di
  cuvée con produttore noto) e ha guidato le due regole sopra (denominazioni prese per produttori, vitigno di un termine). Il
  conteggio dei candidati è una stima di misura: **nessun prodotto diventa identità senza curatore**.
- **Cancelli del prezzo di listino** (`listPriceObservation`): serve l'identità già collegata (UUID); categoria sempre
  `retail_pubblicato` (mai transazione conclusa); valuta CAD **mai convertita**; imposte non incluse; l'annata dal nome non viaggia.
  I cancelli tecnici di Price Intelligence (finalità `prezzi_retail`, fonte autorizzata, categorie separate, nessuna mescolanza con i
  prezzi realizzati) sono quelli già collaudati dalle griglie `wi015c` e `wi016a`; **nessun listino compare in «realizzati-v1»**.
- Griglia `wi017b` casi 28–29: un prodotto commerciale che porta produttore, vino, LWIN e paese di un'identità nota resta
  `product_evidence`, senza proposta, contributo né invio.

## 6. Fase E — ricerca per caratteristiche (stesso motore di WI-14)

La porta `public.vini_canonici_per_caratteristiche` guadagna quattro vincoli **opzionali e obbligatori**: `p_annata`,
`p_non_millesimato`, `p_formato_ml`, `p_denominazione` (migrazione `20261220130000`; la firma cambia con parametri in coda e valori
predefiniti, la vecchia si elimina: nessun secondo motore, nessun embedding). Regole: un vino risponde a una ricerca per annata/formato solo se
ha **quella annata registrata**; annata e formato valgono sulla **stessa** annata registrata; annata + NV insieme = nessuna riga; valori
fuori limite e input ostili = nessuna riga e nessuna scrittura; la denominazione si confronta sull'attributo del vino (uguale o con
qualifica, es. «Barolo DOCG») oppure compare nel nome. Visibilità, privilegi (`authenticated`) e protezione delle letture invariati.

L'interprete della richiesta (`interprete.ts`) mostra sempre ciò che è stato capito: annata, «non millesimato/senza annata/NV», formato
(«magnum», «mezza bottiglia», «75cl», «1,5 l», «3 litri» → millilitri), denominazione (tabella chiusa di 26 denominazioni); jéroboam e
«split» sono ambigui e restano dichiarati; più annate/formati/denominazioni nella stessa richiesta non ne applicano nessuna. Il client
invia gli argomenti nuovi **solo se presenti**: una richiesta senza di essi ha la forma di sempre.

**Misure a 50.000 / 100.000 / 200.000 vini sintetici** (`wi014b`, ms, macchina di sviluppo; tutte esatte e complete):

| Caso | 50k | 100k | 200k |
|---|---|---|---|
| solo annata | 19,8 | 41,3 | 98,1 |
| solo formato | 49,8 | 94,3 | 213,9 |
| annata + formato + rosso + Italia | 19,3 | 34,3 | 68,3 |
| non millesimato | 3,3 | 3,1 | 2,6 |
| denominazione «barolo» | 6,8 | 4,6 | 4,3 |
| annata inesistente (1999) | 2,2 | 1,8 | 2,6 |

I casi senza altri vincoli (solo annata, solo formato) crescono linearmente col catalogo: ~0,1–0,2 s a 200.000 vini (due esecuzioni: le misure variano del 10–20 % con il carico della macchina), accettabile perché
il catalogo reale non ha ancora annate registrate. Un indice dedicato al volume non ha migliorato la misura ed è stato scartato.

**Limite dichiarato — vitigni.** Nessun campo vitigni nel catalogo: la parola del vitigno resta una parola del nome, dichiarata
«non documentato dal catalogo». Non si cerca per vitigno, gusto, abbinamento, prezzo o invecchiamento.

## 7. Fase F — ciclo completo del Company Brain

`tools/company-brain/prova/ciclo-locale.mjs` (Bun, con `ciclo-locale-fixture.sql` e `ciclo-locale-pulizia.sql`) esegue il **worker reale**
(`worker.mjs`, lo stesso del WI-015) contro un banco isolato: rifiuta ogni host non loopback e ogni database non vuoto; le password degli
agenti sono generate sul momento, solo per il banco, e non vengono stampate; nessun agente Production, nessun servizio Railway nuovo,
nessun n8n, nessun modello AI. 15 prove (14 eseguite, più l'arresto SIGTERM non eseguibile su Windows e contato a parte):

proposte da fonte (3: arricchimento + 2 nuove identità; il record già in LWIN non ne genera) → coda (3 task; un secondo giro non ne crea) →
agente **spento** per difetto (nessuna presa) → credenziale del proprietario **rifiutata** → worker reale: 3 task in approvazione con
evidenza e proposta, una presa ciascuno → **nessun vino, annata o collegamento scritto**, proposte ancora aperte → seconda esecuzione
senza effetti (idempotenza) → blocco del database: il worker esce con errore (solo codice del server), il task torna in coda con **attesa
dopo il guasto** (un nuovo worker non lo riprende subito) e al secondo tentativo viene completato → lease scaduto (esecutore morto):
requeue e completamento da un altro worker → **tentativi limitati**: dopo 3 prese senza esito il task è `fallito` e nessuno lo riprende →
impronta della promozione e proiezione invariate.

Limiti: l'arresto controllato (SIGTERM con restituzione del lease) **non è eseguibile su Windows** (la terminazione è forzata); resta
coperto dai test `annullamento.test.mjs` e va eseguito su Linux prima di attivare un agente. L'analisi del Catalog Manager non legge
l'evidenza della revisione della fonte (campi di arricchimento, impronta): la proposta del worker dice `collega`/`crea` e il curatore vede il
dettaglio nella proposta di fonte; estendere il contesto è un lavoro futuro. Scoperta tecnica: `GRANT … TO CURRENT_USER` manda in crash il
server di prova locale (segmentation fault); lo script usa il nome esplicito dell'utente.

## 8. Fase G — piano di campionamento per l'espansione delle fonti

**Non è stata eseguita nessuna espansione.** Nessun adattatore nuovo in massa, nessun aumento del tetto ELID oltre **1000 record reali**,
nessun contatto con titolari, nessun acquisto di dataset.

Per ogni fonte candidata, in ordine, ognuno con uscita esplicita (stop se manca):

1. **Profilo e licenza** letti su testo primario (campi concessi, attribuzione, divieti, limiti di frequenza). Senza licenza chiara: stop.
2. **Adattatore con sole prove sintetiche** (nessun dato reale nel repository), regole di scarto e perimetro dei campi chiuso.
3. **Campione locale** di al più 1000 record, scelto **per hash stabile dell'identificativo** (riproducibile, non scelto a mano),
   stratificato per paese e tipo quando la fonte lo consente; mai un tetto superiore senza una decisione del founder.
4. **Misura offline** con le stesse sette misure di WI-16/17: classi contro LWIN (confermato, variante, conflitto, nuovo), attributi in
   più rispetto a LWIN, conflitti di attributo, annate e formati disponibili, duplicati interni, identificativi stabili, scarti.
5. **Soglie di ammissione** prima di qualunque passo successivo: conflitti LWIN ≤ 2 % dei record; nessun conflitto di attributo non
   spiegato; nessun campo non concesso conservato; scarti di validazione ≤ 1 %; per le fonti commerciali, 0 identità create dal nome.
6. **Staging locale e proposte** sul banco; lettura manuale di 100 proposte per hash; solo dopo, il founder decide se la fonte merita il
   passo successivo (registrazione e DATA READY).

Candidati e ordine suggerito (da qualificare uno alla volta; nessuno è avviato): la seconda lettura mensile di BC Liquor (misura della
variazione del listino, stesso adattatore), le fonti con **annate e formati documentati** (colmano ciò che ELID non ha: oggi 0 annate), i
registri pubblici di denominazioni come riferimento di verifica, mai come anagrafica. Ogni nuovo tipo di dato (vitigni, GTIN, prezzi)
richiede prima il campo nel contratto e la sua decodifica documentata.

## 9. Ciò che resta fuori (non perso)

Sommelier economia-v1 non collegato; benchmark fotografico (60 vini / 120 foto) non eseguito; valutazione dei non millesimati;
storico del valore della Cantina e scheda Cantina 2D; concorrenza revoca/collegamento (prova di concorrenza ripetibile); prove reali di
login, caricamento e iPhone; DATA READY (popolamento LWIN reale, F-06, F-08, backup); attivazione progressiva di Company Brain e Sentinel.

## 10. Interruttori e Production

Invariati: proiezione pubblica spenta; impronta di promozione `64e038526a78f44070a54498fd0ff607` e digest
`b352be426a3a32762fb7fa5140b7ee88` non modificati; nessun agente abilitato; nessuna fonte reale registrata. Le quattro migrazioni nuove
(`20261220100000`, `…110000`, `…120000`, `…130000`) sono additive e verificate sul banco; l'applicazione in Production avviene solo con il merge
e va verificata dal registro delle migrazioni, non dal merge.
