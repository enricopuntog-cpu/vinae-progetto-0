# WI-DATA-01 — Popolamento locale con il file reale e qualificazione delle fonti

Data: 11 dicembre 2026. Base: `main` `ff99f90` (PR #377), ledger 199. Stato: **lavoro locale e di sola lettura; Production invariata** (nessuna
scrittura, nessuna promozione, nessuna fonte registrata, nessun download, nessun contatto con i titolari). Questo documento riporta
solo conteggi misurati e decisioni; **nessun dato di fonte, campione o valutazione legale di terzi è nel repository** (stanno nella
cartella locale riservata).

Vocabolario: **MISURATO** (calcolato qui su dati locali) · **SIMULATO** (stesso codice su dati sintetici) · **STIMATO** (ipotesi
dichiarata). Nulla è PROMOSSO, PUBBLICATO o OPERATIVO in Production.

## 1. Fase A — rivalidazione del popolamento a ledger 199

Banco: stack Supabase locale isolato (Docker, PostgreSQL 17.6, 199 migration dalle sole migration del commit, porte dedicate), PC di
sviluppo. Il file `LWINdatabase.xlsx` originale era sul PC (25.652.678 byte): **SHA-256 `7669ceab…fd488e`, identico a quello
importato in Production il 25/11**. Nessun nuovo download, nessun backup di Production, nessuna lettura di Production per ricostruire
il banco. Lo stesso `banco.sh` della CI (procedura `00`–`05` con i file veri) è stato eseguito due volte: sul catalogo sintetico
e, con la nuova variante `LWIN_FILE`, sul file reale caricato dal caricatore vero (`lwin-load.mjs`).

| Misura | Sintetico (SIMULATO) | File reale (MISURATO) | Storico |
|---|---|---|---|
| Record sorgente | 212.894 | 212.894 | 212.894 |
| Live in ambito vino | 185.761 | 185.761 | 185.761 |
| Identità eleggibili / vini promossi | 159.614 | **159.614** | 159.614 |
| Produttori | 27.410 | **27.410** | 27.410 |
| Paesi (con almeno un vino) | — | **59** | 59 |
| Alias Combined | 4.206 | **4.206** | 4.206 |
| Eccezioni, incoerenze, violazioni di superficie | 0, 0, 0 | 0, 0, 0 | 0 |
| Coppie «possibile duplicato» aperte (vini / produttori) | 6.565 / 0 | **11.960 / 748** | 11.960 / 748 |
| Live in ambito vino non promossi (185.761 − 159.614) | — | 26.147, di cui 26.036 senza nome del vino | — |

**Nessuna divergenza dalle cifre storiche** (il confronto è esplicito: la variante non forza i numeri). I 27.410 produttori e i 4.206
alias sono confermati; l'unica cifra del mandato che non era già nei documenti — «27.410 da riconfermare» — è riconfermata.

Tempi e dimensioni sul PC di sviluppo (un runner non è il compute di Production):

| Operazione | Sintetico | File reale |
|---|---|---|
| Import (staging + finish) | 249 s | 236 s |
| `promotion_simulation` ufficiale | 32,8 s | 57,7 s |
| 39 lotti (pilota 100, poi 500 e oltre) | non riletto | 1.243 s (≈ 20,7 min), ≈ 733 MB di WAL |
| Lettura fissa di ogni lotto (`promotion_lot`) | 20–26 s | 20–25 s |
| Rilevamento duplicati a catalogo pieno (annullato) | 569 ms | 716 ms |
| Banco completo | 45 min | ≈ 43 min |
| Database a fine corsa | — | **870 MB** (`source_records` 708 MB, `wines` 100 MB, `producers` 11 MB, duplicati 4 MB, alias 1,5 MB) |

Prove di procedura rieseguite sul candidato a ledger 199: interruzione a metà lotto senza effetti parziali (`statement_timeout`) e
riconciliazione `non_registrato`; rifiuto oltre `max_batch` 1.000 e oltre 1.000 senza due lotti da 1.000 puliti; lotto pilota
registrato e numero ripetuto rifiutato; esaurimento a 0; chiamata diretta fuori procedura rifiutata («promozione disattivata»);
registro coerente con i vini (159.614); interruttori di promozione e proiezione di nuovo spenti. Esito: 32 verifiche verdi sul file
reale (34 sul sintetico, che include il fixture sintetico). Gli esiti del gate di concorrenza e del ripristino sono nel §6.

**Ricerca sul catalogo reale (MISURATO, proiezione accesa solo dentro una transazione annullata, ruolo `authenticated`).**
Identificativo LWIN-7 3 ms; LWIN di un record Combined 3 ms; LWIN inesistente 3 ms; produttore + nome esatto 9 ms; nome più diffuso
(15 righe) 5 ms; solo nome più diffuso 18 ms; prefisso del nome 7 ms; testo con parole sparse 49 ms; refuso nel produttore 48 ms;
nessun risultato 9 ms; solo produttore 4 ms; termine comune 7 ms; input enorme 21 ms. Il catalogo sintetico dava 1,36 s (prefisso),
1,41 s (testo) e 0,85 s (refuso) per la similarità su nomi sintetici molto ripetitivi: **sul catalogo reale il livello «simile» non
si avvicina al tetto di 1,5 s del wizard**, sul PC di sviluppo. Resta da rimisurare in Production (compute diverso) prima di accendere
la proiezione. Porte amministrative a catalogo pieno (stesso PC): pannello Controllo 269 ms, aggiornamento LWIN 473 ms, rilievi di
qualità 262 ms, cruscotto 43 ms, riepilogo 37 ms.

**Difetto di strumento trovato e corretto** (non del prodotto): `ricerca.sql` campionava nomi sintetici («Vino %», «Omonimo 1»);
su un catalogo reale il campione era nullo e il banco falliva con «0 righe». La variante reale usa `ricerca_catalogo_reale.sql`.

## 2. Fase B — qualità e completezza del catalogo reale locale

Calcolata con `tools/wine-catalog/bench/promozione/completezza.sql` (sola lettura) sui **159.614 vini attivi** del banco. «Documentato»
significa presente nel database, non dedotto dal nome.

| Attributo | Vini | % |
|---|---|---|
| Produttore | 159.614 | 100,0 |
| Nome del vino | 159.614 | 100,0 |
| Paese (del produttore) | 159.614 | 100,0 |
| LWIN-7 (identificativo esterno del vino-base) | 159.614 | 100,0 |
| Tipo (Wine / Fortified Wine) | 159.614 | 100,0 |
| Sottotipo (Still, Sparkling, Port…) | 159.170 | 99,7 |
| Colore | 156.839 | 98,3 |
| Territorio a livello regione o inferiore | 153.711 | 96,3 |
| Territorio a livello sotto-regione | 101.008 | 63,3 |
| Denominazione (categoria: AOP, AVA, DOC…) | 140.308 | 87,9 |
| Classificazione (Grand Cru, Premier Cru…) | 5.346 | 3,3 |
| **Vitigni** | **0** | **0,0** |
| **Annate** | **0** | **0,0** |
| **Formati** | **0** | **0,0** |
| **Identificativi esterni diversi dal LWIN (GTIN, ELID…)** | **0** | **0,0** |
| **Schede tecniche** | **0** | **0,0** |
| **Immagini utilizzabili** | **0** (il catalogo non ha un modello di media; le tabelle `media` esistenti sono caricamenti utente) | 0,0 |
| **Riferimenti economici** | **0** | **0,0** |

Note di lettura: la «denominazione» di LWIN è la **categoria** (AOP, AVA, DOC…), non il nome della denominazione (Barolo): quel nome sta, quando c'è,
nella sotto-regione (63,3 %). Il file dichiara una «prima annata» in 2.221 record vivi (1,2 %): è l'estremo di un intervallo, non una
bottiglia, e non è stata caricata come annata. **Il nome non è prova della composizione:** 21.329 vini (13,4 %) hanno un nome uguale a un
vitigno o sinonimo del dizionario chiuso, 74.407 (46,6 %) ne contengono uno come parola; nessuno di questi ha vitigni documentati. A livello di fonte, 26.036 record
vivi di vino non hanno il nome del vino (restano fuori dal canonico: riguardano 10.005 coppie produttore-paese, circa 5.078 nomi di produttore
assenti fra i canonici, confronto per nome, STIMA) e 5.962 non hanno regione.

Per paese i vini canonici sono: Francia 41.095, Stati Uniti 34.496, Italia 19.311, Australia 11.574, Spagna 8.672, Germania 8.418.
Produttori con un solo vino 8.728; con almeno 10 vini 4.881; massimo 242 vini per produttore.

**Data Quality con il sistema esistente** (`brain.quality_cycle` sul banco, nessun agente, nessuna notifica reale): ciclo completato, **2 rilievi nuovi** e nessun altro
dei 12 controlli: `duplicati_aperti` P2 = 12.708 (11.960 coppie di vini + 748 di produttori, quasi tutti omonimi legittimi) e `omonimi_attivi` P3 = 2.653 gruppi di
nome uguale (il runbook contava 2.617 gruppi sui candidati; la differenza è la definizione, il gruppo qui è per chiave di ricerca sul canonico). 0 conflitti nativi, 0 canonici
non più vivi, 0 annate future, 0 fonti in conflitto. Il sistema segnala anomalie, **non misura la copertura**: l'assenza di annate o vitigni non è un rilievo.
`completezza.sql` è la misura della copertura; una vista stabile è una decisione di prodotto, non costruita.

## 3. Fase C — fonti: contributo incrementale e condizioni

Misure rieseguite offline contro il file LWIN reale (stesse classi di WI-EXECUTION-17, risultato **identico**), senza nuovi download né
chiamate: il tetto di acquisizione autorizzato (ELID: 1.000 record) non è superato.

**ELID** (1.000 record italiani, 277 produttori; sono i **primi** del cursore `IT-`, non un campione casuale: Trentino-Alto Adige 65,4 %,
Veneto 19,8 %): 802 LWIN confermati, 150 varianti probabili, 7 con più alias, 10 in conflitto, 27 nuovi vini di produttore noto, 4 candidate nuova
identità. **Attributi aggiuntivi sui confermati: 0**; annate e formati: 0; conflitti di attributo: 0. Contributo netto del perimetro CC BY dell'elenco:
al più 31 *candidate* su 1.000 (3,1 %), da confermare una per una dal curatore; l'estrapolazione al catalogo dichiarato è una STIMA con campione distorto.
Il valore di ELID è nelle schede d'annata, fuori da quel perimetro.

**BC Liquor** (6.231 prodotti vino, un listino): 5.485 GTIN validi (88,0 %), 5.691 bottiglie da 750 ml, 3.846 indizi di annata nel nome (61,7 %, mai usati come annata), 1.030
candidati forti per produttore e vino, 14 ambigui, 3.852 solo produttore, 193 produttore ambiguo, 1.142 nessun produttore; prezzo di listino in CAD, imposte escluse, 100 %.
**Identità risolvibili dal solo file: 0.** Un GTIN valido non è attribuito al vino corretto (identifica un prodotto commerciale); un prezzo di listino non è una vendita
conclusa; nessuna identità si crea dalla somiglianza del nome.

**Condizioni riletta l'11/12 su pagine ufficiali (nessun download):** LWIN: CC BY 4.0; aggiornamenti e data dell'ultima versione non dichiarati; i termini del sito
Liv-ex contengono clausole su raccolta massiva e uso dei dati per AI/ML la cui relazione con la licenza CC non è dichiarata (lettura di un subagente, da far
confermare sul testo primario). ELID: CC BY 4.0 per identificativi e dati principali, attribuzione «Wine data powered by ELID.wine»; limiti 120/min, 5.000/giorno, 20 pagine di catalogo/giorno;
le schede d'annata sono fuori dal CC BY e il bulk è a pagamento (importi pubblicati sul sito per uso individuale; aziende con licenza separata); API in Beta. BC:
dataset «BC Liquor Store Product Price List – Historical Prices», Open Government Licence – British Columbia, risorsa agosto 2026 (ultima modifica 17/11/2026), prezzi senza imposte,
prevalgono i prezzi in negozio. Le valutazioni per fonte e la graduatoria delle fonti complementari restano nella cartella riservata.

**Lacune da colmare** (dalla Fase B), in ordine di priorità del mandato: annate e formati; composizioni dei vitigni; schede tecniche ufficiali; barcode documentati; nuove
identità non coperte da LWIN; informazioni economiche autorizzate. Nessuna fonte aperta già qualificata colma annate, composizioni o schede per vino senza accordo: i
percorsi sono le schede ELID (a pagamento), il canale diretto dei produttori (Vinea Partner) e, per i GTIN, BC come prova commerciale.

## 4. Fase D — progressione del catalogo vivo (identità, produttori, annate, formati, record, attributi, identificativi, prezzi mai sommati)

Oggi (MISURATO sul banco): 212.894 record di fonte · 159.614 identità · 27.410 produttori · 0 annate · 0 formati · 0 GTIN · 0 prezzi.

| Scenario | Identità verificate | Stima | Condizioni |
|---|---|---|---|
| A — Fondazione LWIN | 159.614 (53 % di 300.000; 16 % di 1.000.000) | nuovi LWIN di Liv-ex non misurabili (frequenza non dichiarata) | gate DATA READY; costo 0 |
| B — Fonti aperte e autorizzabili | 159.614 (0 in più verificate) | ≈ 160.000–230.000, solo 159.614 verificate; ELID 0–qualche migliaio di *candidate*; registri etichette USA e Open Food Facts sono i soli serbatoi aperti di identità nuove ma attendono un parere legale | D4 (licenze fonte per fonte), parere LEG, DATA READY prima di ogni acquisizione |
| C — Produttori, Vinea Partner, accordi | 159.614 | fino a ≈ 340.000 nello scenario espansivo come somma di canali **senza sottrarre le sovrapposizioni**; 1.000.000 senza sostegno documentato | canale produttori e licenza di contenuto, consenso utenti, eventuale contratto B2B |

I traguardi di 300.000 e 1.000.000 sono obiettivi strategici da valutare, non risultati: **300.000 compare solo nello scenario C espansivo**; 1.000.000 non è sostenuto da nessuna fonte
trovata (le cifre di milioni dei concorrenti sono righe a livello di annata). Il valore del catalogo oggi sta nelle colonne a zero, non nel numero di identità: la sequenza
raccomandata per il Living Catalog (Catalog Manager, Wine Research, Data Quality già costruiti; nessun nuovo agente) è LWIN → denominazioni e alias → schede e annate dai
canali autorizzati → GTIN come prove → prezzi solo da transazioni proprie. Dettaglio per fonte, costi e incertezze: cartella riservata.

## 5. Decisioni ancora mancanti e gate DATA READY residui

Licenze (nessun contatto avviato): LEG sul rapporto fra CC BY di LWIN e termini del sito (raccolta massiva, AI/ML) e sull'uso come contesto di un assistente AI; ELID: perimetro
e prezzo aziendale delle schede; BC: finalità `prezzi_retail` solo dopo identità risolte; Open Food Facts e registri etichette USA: parere prima di ogni uso; testo della licenza del
canale produttori.

Gate DATA READY **realmente residui** (invariati, da `WI_ACTIVATION_01_SEQUENZA.md` §7): approvazione scritta del founder di regola, impronta, digest e run; backup lanciato subito
prima con **prova di decifratura (F-08b)** e restore reale (F-08c, costo, D6); F-06 `verifica_percorso.sql` il giorno della finestra; disco libero ≥ 2 GB oltre il database; finestra,
esecutore unico e `MAX_BATCH` (D5). **Chiuso da questo lavoro:** la rivalidazione di procedura a ledger 199 (precondizione 1 del runbook) è stata rieseguita dall'agente su questo candidato;
resta la rivalidazione indipendente richiesta dal runbook.

## 6. Ripristino sintetico e gate di concorrenza

**Ripristino sintetico (NON è F-08b né F-08c).** `ripristino.sh`, adattato in locale, sul catalogo reale popolato: dump dei dati dello schema `catalog` (stesso comando del backup), ambiente nuovo dalle sole migration del commit, ripristino in una transazione, confronto riga per riga e per contenuto di tutte le 43 tabelle (159.614 vini): **identico**; regola approvata, impronte e interruttori (spenti) conservati; 0 violazioni di superficie. Il passo «la promozione riprende» è debole su questo catalogo (i candidati sono già esauriti: il lotto non crea vini e l'asserzione «+100 vini» dello script non può essere soddisfatta; i vini restano 159.614): su quel punto vale la corsa sintetica della CI. Nel primo tentativo il confronto era privo di valore perché `psql.exe` emette fine riga CRLF: corretto con uno shim locale e ripetuto; conta solo la ripetizione. Non è la prova del backup cifrato di Production né un ripristino reale.

**Gate di concorrenza e chiusura per difetto (`concorrenza.sh`): non eseguito in locale.** Usa FIFO POSIX che il `psql.exe` nativo di questo PC non legge (`Bad file descriptor` alla prima sessione tenuta aperta); non è un difetto della procedura. Le asserzioni precedenti al blocco passano. La prova valida è la corsa CI del banco promozione su Linux, che parte perché questa PR tocca `banco.sh`: l'esito è nella PR.

## 7. Strumenti toccati

`tools/wine-catalog/bench/promozione/banco.sh` (variante `LWIN_FILE`, default invariato), `ricerca_catalogo_reale.sql` e `completezza.sql` (nuovi, sola lettura). Nessuna migration, nessun
cambio di funzione di database, ledger 199. Limiti: misure su un PC di sviluppo (non Production); ELID campione non casuale; il banco con file reale richiede il file locale (non nel repository).
