# WI-DATA-02 — Rivalidazione indipendente e arricchimento del catalogo

Data: 11 dicembre 2026. Base: `main` `154c8cb` (PR #378). Production (`pijnmcllmfgjmgsvtcej`) **invariata**: ledger 199, 212.894 record di fonte, 0 vini canonici,
regola LWIN in bozza, promozione e proiezione spente, Data Quality disabilitata, impronta `64e038526a78f44070a54498fd0ff607`, digest
`b352be426a3a32762fb7fa5140b7ee88`. Nessuna scrittura, nessun servizio toccato, nessuna spesa. Tutte le misure sono su un banco locale isolato (PostgreSQL
17 con le migration fino a 199 e il file LWIN reale), distrutto a fine lavoro.

Etichette: **MISURATO** (eseguito qui, numero letto), **SIMULATO** (valori sintetici su identità reali, solo banco), **STIMATO** (estrapolazione da campione),
**DICHIARATO** (affermato da una fonte o da un documento, non verificato qui), **NON VERIFICATO**.

Il dettaglio dei diritti per produttore, le domande di LEG e le richieste a Liv-ex ed ELID stanno in un documento **riservato** non versionato
(`WI_DATA_02_HANDOFF_LEG_MKT.md`, escluso da Git perché il repository è pubblico). Qui compare solo l'esito.

## 1. Rivalidazione indipendente della promozione LWIN

**Verdetto: PASS** — solo per codice, procedura `00`–`05` e prove CI su `154c8cb`. **Non** supera F-06, F-08b, F-08c né DATA READY.

Revisore: sessione Opus in sola lettura, che non aveva partecipato a WI-DATA-01. Il run CI `48693563510` (evento `pull_request`) ha fatto il checkout del merge ref
`37c64e9`, il cui albero (`de378b6c…`) è identico a quello di `154c8cb` e di `5a7ed24`: è stato provato esattamente il contenuto di `main`.

| Punto | Esito |
|---|---|
| Codice (`promote_wine_candidates`, `promotion_settings`, guardie di inserimento, privilegi) | OK: `SECURITY DEFINER`, `search_path=''`, tre lock, controlli di regola/impronta/digest/interruttore/limite; nessun ruolo API scrive le impostazioni |
| Procedura `00`–`05` | OK: try-lock prima dei controlli, interruttore acceso e spento nella stessa transazione e poi riletto, scadenze solo locali, conferma dopo il COMMIT |
| F-01…F-08a, A-01 | chiusi; **F-06, F-08b, F-08c aperti** (riservati al founder) |
| Delta migration dopo 199 | nessuna invalida l'impronta; sette migration la verificano all'applicazione; fuori impronta solo due indici |
| CI | concorrenza **112 verdi, 0 rosse** (T1–T15); banco: 212.894 record, 159.614 candidati, 39 lotti, 159.614 vini, 27.410 produttori, 4.206 alias, 0 eccezioni; ripristino: 43 tabelle identiche e +100 vini dopo il restore |
| Fail-closed, concorrenza, ripetibilità | OK sui casi T1–T13; rilanci e numeri ripetuti rifiutati |
| Riconciliazione e interruttori | OK; registro solo in aggiunta; **nessuna procedura di annullamento esiste** (la protezione è la proiezione spenta) |

Prove rieseguite in questa sessione: nessuna in CI (il run copre l'albero esatto). **MISURATO in locale**, con il file reale e la procedura `00`–`05`: 36 lotti
(100, 500, 1.000, 1.000 poi 5.000 fino a esaurimento), 1.210 s di lotti, **159.614 vini, 27.410 produttori, 4.206 alias, 0 eccezioni, 0 violazioni di superficie**,
database 867 MB, interruttori spenti a fine corsa. È la stessa sessione che ha eseguito WI-DATA-01: non sostituisce la verifica indipendente, la conferma.

Rilievi non bloccanti del revisore e loro destino:

1. Runbook §1 con impronta e conteggio funzioni vecchi — **corretto** (33 funzioni, `64e03852…`).
2. Runbook §5.6 con 101/0 — **corretto** (112/0).
3. Commenti «13 funzioni» in due migration pubblicate — **non modificati** (le migration pubblicate sono congelate); l'elenco corretto è nel runbook.
4. `assign_official_lwin` toglie un candidato senza lock di promozione; con `CANDIDATI_ATTESI` fisso l'ultimo lotto si ferma («creati X, attesi Y»), fail-closed — **documentato** nel runbook §4.4 con la procedura di ricalcolo. Rimane un limite di progetto.
5. L'impronta non copre vincoli, indici e le funzioni `lwin_native_conflicts` e `add_manual_wine` — **aperto**: la protezione è il confronto tra vini creati e attesi.
6. `03` non ricontrolla sotto lock il login `NOLOGIN` e `surface_audit` (TOCTOU di basso impatto) — **aperto**.
7. Nessun test su `transaction_timeout` né su `05` con lotto aperto — **aperto**.
8. Il run «Supabase DB regression» `48696602551` ha tutti i passi saltati: il suo successo non è evidenza — **annotato**.
9. `WI_DATA_01…md:161` descriveva male il comportamento a candidati esauriti — **corretto**.

Limiti dichiarati dal revisore: Production non riletta; impronta e digest non ricalcolati senza database; costi in Production di `lwin_native_conflicts` e del
rilevamento duplicati sui dati reali non misurati; il backup cifrato B2, Auth e Storage non sono provati dal drill.

## 2. Pilota gratuito: fonti ammesse

**Fonti ammesse al pilota reale: 0.** Nessuna delle 10 cantine candidate ha un diritto di acquisizione, conservazione ed elaborazione verificabile *oggi* senza
un contatto o un accordo: 9 bloccate (licenza assente, termini che vietano l'estrazione o riserva dei diritti), 1 non verificata. Non è stato scaricato nulla,
non è stato contattato nessuno, non sono stati aggirati robots, limiti o autenticazioni. Il motivo di ciascun blocco è nel documento riservato.

Per non lasciare il percorso non dimostrato è stato consegnato il canale che il progetto Partner può usare senza portale nuovo:
`tools/wine-catalog/acquisition/adapters/partner-csv.mjs` (parser CSV del produttore → contratto `vinea-source-record/v1`), con 7 test in
`acquisition-partner-csv.test.mjs`.

- Richiede un profilo completo (codice fonte, licenza, attribuzione, data di firma dei diritti), altrimenti `partner_profile_incomplete`.
- Non deduce nulla dal nome: composizione solo se dichiarata (`grapes_scope=wine_composition`); un GTIN rende la riga un prodotto commerciale e richiede annata e formato espliciti.
- Rifiuti con codice: riga irregolare, `record_ref` non valido, nome assente o non sicuro (formule, markup), annata contraddittoria, duplicato divergente; `schema_drift` ferma l'esecuzione.
- I test sono passati al primo giro: non è stato osservato un rosso prima del verde (nessun RED).

## 3. Ciclo Living Catalog sul banco (SIMULATO)

Percorso eseguito: fonte autorizzata → record → matching → proposta → decisione di curatela di prova → arricchimento → ricerca → scheda → Data Quality. Si sono
riusati gli oggetti esistenti (registro fonti, contratto, staging, matching, registro delle revisioni, evidenze, proposte, porte `catalogo_admin_*`, ricerca,
scheda, `brain.quality_cycle`); nessun agente, motore o migration nuovi.

**Fonte di prova.** `PILOTA-SINT`, sintetica e solo sul banco: 100 righe CSV generate sui 10 produttori dai **vini LWIN reali**, con valori di annata, formato,
denominazione e composizione **inventati** (quindi i dati arricchiti non hanno valore informativo: provano il meccanismo, non il catalogo). Classi di riga:
conferme LWIN, varianti del nome del produttore, conflitti, identità nuove, stessa identità senza LWIN, vini che portano il nome di un vitigno senza
composizione dichiarata, prodotti con GTIN, duplicati e righe ostili.

| Passo | Risultato (MISURATO) |
|---|---|
| Righe CSV in ingresso | 100 → **89 messe in staging** (79 identità, 10 prodotti commerciali) e **11 scartate** (6 ostili, 2 duplicati divergenti, 3 duplicati identici assorbiti) |
| Matching | 44 conferme certe (LWIN), 6 varianti probabili, 6 conflitti, 8 possibili duplicati (7 con un solo candidato, **1 ambiguo**), 15 identità nuove (10 nuove + 5 con nome di vitigno), 10 prodotti con GTIN |
| Proposte generate | 79 al primo giro, 6 al secondo = 85 |
| Decisioni di prova (curatore di test) | 63 collegate, 15 create, 6 rifiutate, **1 lasciata aperta** (ambigua: serve una persona) |
| Rivendicazioni | 142 proposte al primo giro (72 formato, 28 denominazione, 28 tipo, 14 composizione), tutte decise; 4 composizioni nuove al secondo |
| Aggiornamento di una fonte già acquisita | 2° snapshot: 86 righe, **10 modificate** (6 annate, 4 composizioni), 76 invariate, **3 ritirate dalla fonte** |
| Effetto dell'aggiornamento | 3 formati e 4 composizioni **superseded**; 2 composizioni accettate **non più vive** perché il record di fonte è ritirato (`grape_claim_live`); nessuna rivendicazione sopravvive senza sostegno |
| Prodotti con GTIN | 10 in staging come `listed`; **0 identificativi GTIN creati**, nessuna bottiglia dedotta da LWIN + annata + formato |
| Vini con nome di vitigno | 5 creati; **0 composizioni** (mai dedotta dal nome) |

**Completezza dei 328 vini dei 10 produttori (porte validate `vino_canonico_documentazione`, `variant_documented`, `grape_claim_live`, non i conteggi grezzi di `completezza.sql`):**

| | Prima | Dopo le decisioni | Dopo l'aggiornamento |
|---|---|---|---|
| Vini dei 10 produttori | 328 | 343 (+15 creati) | 343 |
| Annate documentate | 0 | 67 | 66 |
| Formati registrati | 0 | 67 | 73 |
| Vini con composizione valida | 0 | 14 | 12 |
| Vini con dati documentati | 0 | 72 | 69 |
| Vini nel catalogo | 159.614 | 159.629 | 159.629 |

**Ricerca e scheda** (proiezione accesa solo dentro una transazione annullata): per vitigno Sangiovese 2 risultati, Cabernet Sauvignon 4, per annata 2020 3, per
formato 1.500 ml 3, Tempranillo (mai dichiarato) 0. Un vino nativo creato dal curatore **non compare nella ricerca finché non è pubblicato**: Nebbiolo 0 prima di
`pubblica`, 1 dopo. La scheda riporta fonte, licenza, attribuzione e per ogni dato la provenienza; la licenza è vuota perché la fonte sintetica non ne ha una
(così è corretto: il sistema non ne inventa).

**Data Quality** (`brain.quality_findings` e `brain.quality_cycle`, in transazione annullata, Production non coinvolta): 2 rilievi, **12.708 duplicati aperti** (P2)
e **2.653 vini attivi omonimi** (P3); scansione 0,99 s, ciclo 0,38 s su 159.629 vini. I 15 vini creati non hanno aggiunto duplicati (12.708 prima e dopo).

**Tempi per scheda (MISURATO, macchina; il tempo del curatore umano NON è misurato):** staging 32 ms, matching e proposta 211 ms (primo giro; 12 ms nel
secondo), decisione 178 ms (collegamento) o 618 ms (creazione), rivendicazione 173 ms: circa **0,75 s di macchina per scheda**.

Conclusioni: il ciclo regge con identità reali e fonti sintetiche; i dati inventati escludono qualsiasi conclusione sulla qualità di una fonte vera. Non ci sono vini
realmente arricchiti: l'arricchimento reale attende una fonte autorizzata (§2).

## 4. Analisi delle coppie «possibile duplicato»

Strumento: `tools/wine-catalog/bench/promozione/duplicati_campione.sql` (sola lettura, tabelle temporanee; nessuna fusione, nessuna decisione). Popolazione sul
catalogo completo (MISURATO): **12.708 coppie aperte = 11.960 vini + 748 produttori**, coerente con WI-DATA-01 e con il rilievo di Data Quality.

Il rilevatore accoppia vini con lo **stesso produttore effettivo e la stessa chiave del nome** e produttori con la stessa chiave del nome. Ne segue che la
maggior parte delle coppie sono **omonimi legittimi di nomi di cuvée generici** («Blanc», «Rouge», «Vieilles Vignes») di appellazioni diverse.

Regole documentate (PROPOSTE misurate, non attivate; l'ordine di precedenza è nel file):

| Regola | Coppie | Esito proposto |
|---|---|---|
| P1 paese diverso (produttori) | 748 | distinti |
| R2 colore o tipo diversi | 1.045 | distinti |
| R3 sottotipo diverso (fermo/spumante) | 49 | distinti |
| R4 classificazione o denominazione diverse | 923 | distinti |
| R4b Premier/Grand Cru/Erste Lage su un solo lato | 422 | distinti (denominazioni diverse per legge) |
| R5 territorio diverso e non annidato | 8.270 | distinti |
| R5b un territorio contiene l'altro | 443 | **umano** |
| R6 tutto uguale (due LWIN, stesso nome e appellazione) | 806 | **umano** |
| R8 residuo | 2 | **umano** |
| Alias LWIN, variante di scrittura | 0 | — |

Distinti per regola **11.457 (90,2%)**, a un umano **1.251 (9,8%)**.

**Campione.** Deterministico (md5 dell'id con un sale fisso), stratificato, al più 100 coppie, riletto a mano. Due letture: la prima con le regole iniziali (100
coppie), la seconda con le regole finali (98 coppie; la quota degli strati piccoli non è ridistribuita per intero). Nella seconda ho riletto solo gli
strati modificati (R4b, R5, R5b, R8); gli altri strati sono invariati e coperti dalla prima lettura.

- Prima lettura: delle 72 coppie «distinte» per regola **69 corrette** (95,8%), 3 sbagliate perché un territorio contiene l'altro (Alsace/Grand Cru, Napa Valley/Diamond Mountain, Columbia Valley/Red Mountain). R2, R3, R4 e P1: 14/14, 15/15, 14/14, 14/14 distinti corretti. Delle 13 coppie del residuo «ambiguo», **tutte** erano un vino di villaggio contro un Premier Cru dello stesso comune, distinti per legge: da cui R4b.
- Seconda lettura: R4b 10/10 corrette, R5b 12/12 giustamente a un umano, R5: 1 errore su 12 (Napa Valley/Diamond Mountain, non collegati nelle relazioni dei territori), R8 residuo 2 coppie.
- STIMATO: le regole finali propongono «distinti» per il 90,2% della popolazione con una precisione attorno al 95% sul campione (più alta dopo R5b e R4b); il resto, 9,8%, va a una persona. L'errore residuo noto è di circa 1–2 coppie su 12 nello strato R5 (le zone americane non annidate nelle relazioni dei territori) e va letto con l'incertezza di un campione di 12.

Strati richiesti dal mandato: *corrispondenza esatta* = R6 (806, umano); *omonimo legittimo* = R2–R5 (10.709 distinti); *geografico* = R5 e P1; *ambiguo* = R5b, R6, R8.
Gli strati **variante di nome** e **alias** hanno 0 coppie **per costruzione**: il rilevatore richiede la stessa chiave del nome, perciò non vede varianti del tipo «Château X»
contro «X». Questo è un limite di copertura del rilevatore, non un'assenza di varianti nel catalogo.

Nulla è stato fuso e nessun canonico è cambiato. Le regole R4b e R5b sono proposte per una futura classificazione automatica che **suggerisca** (mai fonda); la decisione
resta del curatore. R6 (806) non è riducibile con i dati attuali: con lo stesso nome e la stessa appellazione due LWIN possono essere lo stesso vino duplicato o due *climats*
diversi.

## 5. Gate residui e decisioni riservate

Gate di DATA READY ancora aperti: **F-06** (percorso amministrativo di una sessione `psql` via Session Pooler con TLS `verify-full`), **F-08b** e **F-08c** (backup e
ripristino reali), spazio disco, finestra, approvazione scritta del founder. Il PASS del §1 non ne chiude nessuno.

Decisioni riservate al founder o al CTO: (1) parere LEG sulle domande del documento riservato (uso del file LWIN, conservazione e pubblicazione, attribuzione, addestramento
AI, informazioni dei produttori, licenza dei contributi, foto e schede tecniche); (2) l'invio delle richieste preparate a Liv-ex ed ELID (non inviate); (3) quali cantine
contattare per prime tramite il progetto Partner; (4) l'eventuale adozione delle regole R4b/R5b come classificatore di suggerimenti; (5) i gate di DATA READY.

## 6. Modelli, skill, costi e limiti

Modello principale Sonnet 5.5; revisione indipendente affidata a una sessione Opus in sola lettura; una sessione Sonnet per la lettura dei diritti dei produttori. Ricerche
web in lettura pubblica, nessun contenuto acquisito. Nessun servizio a pagamento, nessun nuovo servizio, nessuna chiave letta, nessun segreto stampato. Costo aggiunto: **0**.
Limiti: la fonte del pilota è sintetica; il tempo del curatore umano non è misurato; la proiezione è stata accesa soltanto in transazioni annullate; i tempi sono di un banco
locale, non di Production; un campione di 100 coppie non permette stime strette; il parere legale non è stato dato né dedotto.
