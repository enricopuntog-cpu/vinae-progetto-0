# WI-EXECUTION-14 — riconoscimento unificato e ricerca per caratteristiche

Mandato CTO del 9 dicembre 2026. Questo documento descrive ciò che il ramo `claude/wi-execution-14-frontend-riconoscimento`
porta, che cosa dimostra e **che cosa non dimostra**. Lo stato di rilascio (PR, SHA, ledger, deploy) si legge in `CHANGES.log`
e dalla PR: qui restano i fatti stabili.

DATA READY resta sospesa, il catalogo canonico di Production è **vuoto** (0 vini canonici), proiezione e promozione sono
spente. Nulla di quanto segue è operativo con dati reali.

## 1. Riconoscimento unificato (B)

Difetto di partenza: la scelta di un candidato dal codice a barre (`applicaCodiceBarre`) precompilava i campi ma non lasciava
traccia della scheda canonica: cambiare strada (nome, etichetta, codice) cambiava il risultato salvato.

Ora tutte le strade (ricerca per nome, etichetta, codice a barre, ricerca per caratteristiche) finiscono nella **stessa** scelta
personale `SchedaScelta`, persistita al salvataggio da `cellar_catalogo_scegli` (LWIN-7 **o** UUID: il LWIN non è mai
obbligatorio). Distinzioni mantenute e mostrate:

| Che cosa | Dove vive | Che cosa non è |
|---|---|---|
| suggerimento / precompilazione | campi del wizard | non è una scelta |
| scelta personale di una scheda | `wine_catalog_selections` (privata, reversibile) | non è un collegamento verificato, non modifica la scheda condivisa |
| proposta al curatore | solo con LWIN-7 e consenso esplicito | non è un'approvazione |
| collegamento approvato | `catalog.*`, solo curatore | non lo crea l'utente |

La scelta vale finché produttore e nome restano quelli della scheda: se l'utente li cambia la scelta **decade** e l'interfaccia lo
dice (`scheda-scelta-decaduta`), senza perdere i dati personali. Il codice a barre produce una scelta solo se l'associazione porta
a un'identità canonica (UUID); altrimenti resta una precompilazione.

Contratto unico: `aRisultatoRicerca` / `aRisultatoDaCodice` espongono `idCanonico`, `identificativiEsterni` (LWIN, GTIN) e
dichiarano `codice_lwin` fra i dati non disponibili quando non c'è. Nessun identificativo è composto o dedotto.

## 2. Ricerca per caratteristiche (C)

`public.vini_canonici_per_caratteristiche(p_colore, p_stile, p_luoghi, p_testo, p_limite)`, migration
`20261217100000_wi_execution_14_ricerca_caratteristiche.sql`.

**Tipo di ricerca.** Filtro **strutturato e deterministico** su attributi documentati della fonte (colore, tipo/sottotipo,
denominazione, territorio) più confronto **lessicale** sulle parole del nome. **Non è ricerca vettoriale, non usa embedding, non
chiama provider AI.** Non va chiamata «semantica» o «vettoriale» in nessun testo di prodotto: il pannello dice «Descrivi il vino»
e dichiara che cerca per colore, stile, luogo e parole del nome.

**Divisione dei compiti.** L'interprete (`interprete.ts`, tabella chiusa di parole italiane, nessuna rete) separa:

- vincoli espliciti — colore, stile, luoghi: **obbligatori**, mai ignorati per produrre risultati;
- equivalenze — «toscano» → Toscana, «bollicine» → spumante: mostrate;
- parole del nome — cercano nel nome (produttore + vino). **Da sole sono obbligatorie; insieme a colore, stile o luogo ORDINANO
  soltanto** (alzano la riga, non escludono) e il pannello lo dice sotto «Preferisco nel nome»; più luoghi sono alternative (OR);
- preferenze dichiarate — annata e formato: **non filtrano** (il catalogo canonico non li ha), sono dette;
- concetti non interpretabili — gusto, abbinamento, prezzo, invecchiamento, biologico, «frizzante»: dichiarati, mai filtri;
- vitigni: il catalogo non li documenta; la parola si cerca **solo** come parola del nome e lo si dichiara;
- colori o stili in contrasto («rosso e bianco»): nessuno applicato, lo si dice.

Il server riceve solo vincoli già interpretati, valida le liste chiuse (valori fuori lista = nessuna riga), limita a 5 luoghi (120
caratteri ciascuno, il tetto PRIMA della normalizzazione), 4 parole (80), 20 righe, 30 richieste al minuto per utente e rientra nella
protezione comune delle letture di WI-016 (superficie `ricerca_caratteristiche`: posti di concorrenza per identità e globali, tetti
al minuto e all'ora, rifiuto immediato senza code), stessa visibilità di `vini_canonici_cerca` (proiezione accesa, vino e
produttore attivi, fonte autorizzata o nativo pubblicato). Un luogo che il catalogo non conosce non restituisce mai il paese
intero al suo posto. Il database dichiara per ogni riga **che cosa ha deciso** (`corrispondenze`).

**Che cosa il catalogo non ha** (quindi non si cerca e non si inventa): annata, formato, vitigni, prezzi, gusto, abbinamenti,
potenziale d'invecchiamento. LWIN-7 non li fornisce.

**Non confondere.** Questa ricerca interroga le identità del **catalogo canonico**: non cerca nella Cantina dell'utente
(`/cantina`) né negli annunci del marketplace.

### Misure (banco locale, dati sintetici)

Griglia di correttezza `wi014a`: **34/34** (vincoli, sinonimi di luogo, discesa nei territori, parole, privilegi, interruttore spento, limite di frequenza, input ostili), in CI
(`12g_ci_run.sh`). Benchmark `wi014b` (manuale, non in CI): catalogo **sintetico** fino a 200.000 vini promossi (20.000
produttori, 3 paesi, 60 regioni, 240 zone, 480 denominazioni), transazione chiusa da ROLLBACK, banco Docker di sviluppo.

| Caso | 50.000 | 100.000 | 200.000 |
|---|---|---|---|
| rosso + Piemonte | 12,7 ms | 15,9 ms | 26,6 ms |
| rosso + Italia | 5,0 ms | 4,6 ms | 4,8 ms |
| sola parola «barolo» | 1,7 ms | 1,7 ms | 1,8 ms |
| luogo sconosciuto | ~1,1 ms | ~1,1 ms | ~1,1 ms |

Tutti i casi ≤ 48 ms a 200.000; **esattezza** (ogni riga rispetta tutti i vincoli) e **completezza** (le righe attese più alte per
ordine deterministico sono quelle restituite) verificate contro la verità calcolata sulle tabelle. Piano: discesa ricorsiva dei
territori, scansione bitmap su `wines_territory_idx`, ordinamento top-N, parole come `search_key like` sull'indice trigramma.
Una prima versione costava 4,9 s a 200.000 (valutazione per riga): riscritta e ri-misurata; la crescita ora è quasi piatta.

**Limite.** Sono ordini di grandezza su una macchina di sviluppo e su dati inventati, non una garanzia: il catalogo reale è
vuoto e non si afferma nulla sulle sue prestazioni, né sulla qualità dei risultati su dati reali.

### Se un giorno servissero gli embedding

Non servono ora: i vincoli sono attributi discreti e la ricerca per nome è già lessicale e tollerante ai refusi. Servirebbero
per descrizioni libere («qualcosa di elegante da abbinare al pesce»), ma il catalogo non contiene gusto né abbinamenti: gli
embedding non avrebbero dati da confrontare e produrrebbero somiglianze non spiegabili. Costi da stimare prima di qualsiasi
adozione: estensione `pgvector`, calcolo dei vettori (fornitore AI = nuova spesa e nuovo flusso di dati), indice, aggiornamento
a ogni variazione del catalogo, e il passaggio dalla garanzia «ogni risultato rispetta tutti i vincoli» a una classifica per
somiglianza. È una decisione di prodotto e di spesa del founder, non di questo mandato.

## 3. Compatibilità delle identità (D)

Test di matrice (`compatibilita-identita.test.ts`, 14): una identità con LWIN e una senza (nativa Vinea) attraversano ricerca per
nome, ricerca per caratteristiche, contratto unico, scelta personale del wizard, contesto del Sommelier (LWIN-7 o UUID),
selezione personale della Cantina (la Cantina 3D legge la stessa selezione), scheda canonica e codice a barre. Dati sintetici, nessuna rete,
nessun provider: è una **simulazione di contratti**, non una prova su dati reali. Prezzi: nessuno è mostrato o inventato per
una scheda canonica. Le protezioni del Sommelier (consenso, minimizzazione, gateway, budget, interruttore, prompt injection)
non sono state toccate.

Concorrenza, solo il caso residuo (`wi014c_concorrenza_scelta_revoca.sh`, due sessioni PostgreSQL vere, **9/9** sul banco, in
CI): la scelta personale **non si blocca** su una revoca della fonte in corso e salva la preferenza decisa sullo stato già
committato; dopo il commit la scheda non è più visibile a nessuno e una nuova scelta è rifiutata; la preferenza rimasta è inerte
(`catalog.wine_links` resta vuota). Con la revoca già committata la scelta è rifiutata e non salva nulla. I collegamenti
canonici contro revoca erano già provati da `wi012e` (casi 4–6).

## 4. Benchmark di riconoscimento (E)

**Non eseguito su fotografie.** Il benchmark 60 vini / 120 foto di WI-EXECUTION-08 (`benchmark-60-vini-120-foto.csv`) è una
matrice da compilare con bottiglie reali, fotografie e diritti verificati: in questo ambiente non c'è alcun corpus fotografico e
non si chiede al founder di fotografare bottiglie. **Il riconoscimento da fotografia reale non è validato.** Il motore OCR è
provato solo su due immagini sintetiche (`ocr-reale.test.ts`).

Eseguito invece un benchmark **sul testo** (`benchmark-testo.test.ts`): 60 vini sintetici × 2 letture = 120, dalla riga di
testo OCR ai campi estratti e ai candidati ordinati; 56 nel catalogo (con distrattori: stessa casa e altra annata, stesso nome
e altro produttore) e 4 sconosciuti. La lettura «difficile» è rumore inventato (confusioni di caratteri, riga persa,
controetichetta, solo produttore e nome). Misura estrazione e classifica, **non** l'OCR.

| | produttore | nome | annata | formato | top1 | top3 | annata distinta | formato distinto | sconosciuti presentati come certi |
|---|---|---|---|---|---|---|---|---|---|
| lettura pulita | 56/56 | 56/56 | 56/56 | 56/56 | 56/56 | 56/56 | 56/56 | 56/56 | 0/4 |
| lettura difficile | 42/56 (75 %) | 44/56 (79 %) | 42/56 (75 %) | 42/56 (75 %) | 41/56 (73 %) | 43/56 (77 %) | 29/29 | 29/29 | 0/4 |

Invariante imposta dal test: **nessun vino presentato come certo quando non è quello giusto** e nessuno sconosciuto trovato con
certezza (0 su 120). I numeri sono del corpus inventato e non si estendono a fotografie reali. Il benchmark ha trovato un
difetto di estrazione reale: «Quinta», «Herdade», «Maison», «Azienda vinicola» e «Bodegas» non erano riconosciuti come
produttore (la riga del produttore diventava il nome). Corretto in `estrazione.ts` con test.

## 5. Revisione indipendente (code review + audit di sicurezza) e correzioni

Due revisori in sola lettura hanno letto il diff. Corretto prima della PR: testo del pannello che dichiarava obbligatorie parole che
solo ordinano; frammenti come «dell» (da «dell'Etna») e misure «75cl»/«750ml» che diventavano parole obbligatorie e azzeravano i
risultati (ora stop-word e formato dichiarato); esito vuoto presentato come «nessun vino» anche a catalogo spento (ora dice che il
catalogo può essere vuoto o non attivo); richiesta non annullata allo smontaggio; avviso «superata» nascosto dopo «Usa questo vino»;
RPC fuori dalla protezione globale delle letture (M1); tetto di lunghezza dopo la normalizzazione (M2); griglia con input ostili
(%, _, apici, ;, barra rovesciata, 240.000 caratteri, liste oltre i tetti, valori fuori lista: casi 29–35); guardia utenti `.test` anche
sulla griglia di prestazioni e `bash -n` di wi014c in CI. Nessuna iniezione SQL né LIKE-wildcard trovata. Non corretto, dichiarato: la
scelta dal codice a barre salva l'UUID anche per identità con LWIN (la ricerca per nome salva il LWIN-7): due rappresentazioni valide
della stessa scelta personale, entrambe accettate da `cellar_catalogo_scegli`; il timestamp della migration (`20261217100000`) è
futuro ma successivo all'ultima del ledger, da riverificare al merge.

## 6. Limiti dichiarati

- nessuna prova con login reale, upload reale o iPhone (restano del founder); l'e2e browser gira in CI, non in locale;
- il pannello «Descrivi il vino» compare solo con sessione; con proiezione spenta il catalogo risponde vuoto;
- «Cerca per descrizione» non copre dialetti, errori di battitura nei luoghi né sinonimi non in tabella: in quel caso la parola
  diventa una parola del nome o un concetto dichiarato, mai un filtro indovinato;
- le denominazioni (Barolo, Chianti Classico) si trovano come parole del nome o, se scritte come luogo noto, come territorio.
