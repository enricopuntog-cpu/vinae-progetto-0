# WI-020 — Intelligence Completion

30 novembre 2026. WI-020 **non crea sistemi nuovi**: collega catalogo, Company Brain, gateway AI, pratiche di
autenticità, OCR e comparabili già esistenti. Nessun interruttore viene acceso. Lo stato del rilascio si legge dalla
PR di WI-020 e dal ledger di Production. Quattro migration additive: `20261204100000`, `20261205100000` (prima
review), `20261206100000` (completamento) e `20261207100000` (limite dei lotti di pulizia, §7).

## 1. Che cosa è collegato

| Collegamento | Come funziona |
|---|---|
| Dati approvati → scheda vino | `vini_canonici_scheda`: identità, annate, claim accettati e annunci collegati (**prezzo richiesto**, al massimo 60, i primi 12 in pagina) |
| Dati approvati → annuncio e Cantina | `vino_scheda_collegata`, **solo** con un collegamento attivo, cioè rivisto da un curatore. Mai per nome, nessuna copia |
| Attribuzione per dato | ogni claim porta fonte, licenza, indirizzo della licenza, attribuzione e indirizzo della fonte **come registrati sulla sua fonte**; «Licenza non indicata» quando manca; collegamenti solo `https`. I riferimenti di ricerca restano al curatore |
| Mercato | filtri annata e formato (quelli della bottiglia offerta) e `/esplora?vino=<codice>`, che mostra i soli annunci collegati letti dalla scheda; scheda non leggibile = nessun filtro «a occhio» |
| Creazione di bottiglia e annuncio | la scheda scelta nel wizard resta con la bottiglia come **scelta personale** (`cellar_catalogo_scegli`); con il consenso alla proposta il suo **LWIN-7** arriva al curatore come candidata, solo se produttore e nome coincidono (lo ricontrolla il database). Partendo da una bottiglia della Cantina il passo «Identificazione» mostra l'identità verificata che l'annuncio eredita |
| Cantina e Cantina 3D | dati del catalogo su richiesta; nel pannello della bottiglia scelta in 3D gli stessi dati, distinti da ciò che riguarda la singola bottiglia. «Apri annuncio» compare solo se l'annuncio esiste (prima puntava a una pagina inesistente). La **scena 3D non riceve dati di catalogo** |
| Chi ha contribuito | in «Le tue proposte» il collegamento alla scheda risultante, solo se visibile a tutti, e lo stato del collegamento del proprio vino (`catalogo_proposte_esiti`). Mai la nota del curatore |
| Provenienza ed evidenze per chi decide | `catalogo_admin_provenienza`; evidenze degli agenti nel Control Center |
| Sommelier | contesto «vino» e **intera Cantina** (con consenso per richiesta): i dati documentati dei soli vini inclusi nel riepilogo (al massimo 12, una lettura, `vini_schede_collegate_servizio`), al massimo 3 per gruppo, aggiunti solo se stanno nel tetto di 8000 caratteri: il catalogo non fa mai uscire una bottiglia. Un dato che somiglia a un recapito o a un'istruzione per il modello resta fuori |
| Price Intelligence | condizione **dichiarata** (§4) |
| Pratica di autenticità | foto consensata legata ai byte, analisi e **visione** per il revisore (§3), ritiro sempre disponibile |
| Sentinel | 36 controlli: evidenze dopo la revoca (P0), foto non più integra, verifiche decise e ancora aperte |

**Difetto corretto durante il collaudo browser.** Prima del completamento il blocco dei dati nell'annuncio non
compariva **mai a chi compra**: il vino si risolveva leggendo `public.wines` con la sua sessione, e la RLS di quella
tabella mostra solo i vini dello staff e i propri. Ora, quando il vino non è proprio, si risolve dalla vista pubblica
`public_listings`, senza allargare alcun permesso. Né i test dei componenti (client finto) né la prima dimostrazione
(sessione del proprietario) potevano vederlo.

La proiezione canonica spenta rende invisibili scheda, vino collegato, filtro per vino e dati: in Production oggi
cambiano soltanto i filtri annata/formato, il collegamento «Apri annuncio» e l'invito a scegliere la condizione.

## 2. Wine Research e knowledge base

Percorso: fonte autorizzata con diritti dichiarati → `research_submit` (provenienza per rivendicazione, replay
idempotente) → task `ricerca.verifica` → agente deterministico con evidenze → decisione del curatore → solo i claim
`accepted` di fonti ancora autorizzate raggiungono i consumer. La base si aggiorna così, mai addestrando sui dati
degli utenti.

Una fonte reale futura si integra senza codice nuovo: si registra in `catalog.sources` con licenza, indirizzo della
licenza, attribuzione, indirizzo, livello di fiducia e autorizzazione; i consumer mostrano quei campi per ogni dato.
La granularità è quella della **fonte**: lo schema non ha una licenza propria del singolo claim. Una fonte senza
diritto di pubblicazione non va autorizzata: l'interfaccia non presume nulla e non sostituisce la decisione legale.

**Gate operativo:** non è autorizzata nessuna fonte reale nuova e nessun adattatore è seminato. Le prove usano fonti
**sintetiche dichiarate tali**.

## 3. Autenticità

Catena: pratica → foto consensata → verifica di proprietà, oggetto, versione, dimensione e **impronta** → controllo
strutturale (`immagini.ts`) → decodifica `sharp` → OCR WI-002 **della stessa foto** → segnali deterministici →
evidenze → revisione umana.

- **Legame con i byte.** Il proprietario calcola lo SHA-256 del file che sta consentendo e lo consegna con il consenso
  (`cellar_verifica_autenticita_foto_allega` a quattro argomenti; la versione senza impronta non esiste più). Il
  server ricalcola l'impronta dei byte scaricati: se non coincide non legge, non registra e non mostra nulla. Si
  aggiunge ai controlli di identità e versione, non li sostituisce. Un'impronta falsa può solo far rifiutare.
- **Visione del revisore** (`POST /api/admin/autenticita/foto`): stessa catena autorizzata dell'analisi. Al browser
  arriva solo una **copia ridisegnata dai pixel**, al massimo 1600 px, senza EXIF, posizione o profili, `private,
  no-store`, con CSP chiusa; mai un URL firmato o il percorso (che contiene l'identificativo del proprietario).
  L'interfaccia dice se è la stessa versione delle evidenze. La visione si registra (`autenticita.visione`, con il
  revisore) **dopo** lo scarico e **prima** della consegna, a pratica e bottiglia bloccate: se il ritiro vince,
  l'immagine non esce.
- Le evidenze hanno forma chiusa **anche dentro le sezioni**, per vincolo del database: misure, esiti da elenco,
  numeri. Un testo libero, per esempio quello dell'OCR, è rifiutato. L'autenticità è sempre `non_determinabile`.
- `ACQUISIZIONE_IMMAGINI_REALI=false` **resta nel codice**: lettura e visione ammettono solo le due fixture versionate,
  riconosciute dall'impronta. Nessuna variabile d'ambiente allarga l'elenco.

**Runtime OCR ospitato.** La funzione di analisi include per elenco esplicito (`runtime-ocr.ts`,
`outputFileTracingIncludes`) il worker, le tre varianti LSTM del core (`.js` e `.wasm`), i dati `ita` e le licenze.
Versioni e licenze verificate: `tesseract.js` 7.0.0 e `tesseract.js-core` 7.0.0 (Apache-2.0),
`@tesseract.js-data/ita` 1.0.0 (MIT), `sharp` 0.35.5 (Apache-2.0). `scripts/verifica-runtime-ocr.mjs`, eseguito dal job
`frontend-next` della CI su Linux, copia in una cartella isolata **solo i file tracciati** da Next per quella funzione,
disabilita la rete, decodifica e legge la fixture, e controlla che nessun modulo venga da fuori, che la dimensione
scompattata stia sotto 250 MB, la memoria sotto 1 GB e il tempo sotto 60 s. Misura del 30 novembre in un
container Linux x64 con Node 22, senza rete e limitato a 1 GB: 390 file, 88,6 MB, lettura in 771 ms (confidenza 92),
picco di circa 143 MB, nessun modulo da fuori. **Non provato:** l'esecuzione su Netlify
(nessun deploy con foto accese); il bundling dell'hosting parte dalla stessa traccia ma non è stato osservato.

**Prima di accendere `autenticita_settings.foto_enabled`** (oggi `false`) servono: diritti sulle immagini per questa
finalità, procedura con responsabilità umana, decisione legale sul linguaggio, **periodo di conservazione di evidenze
e consensi** (oggi nessuno: un consenso su una pratica chiusa e mai ritirato resta), soglie di qualità tarate su un
campione autorizzato e poi la modifica del codice. Con l'interruttore acceso e la costante spenta gli utenti
darebbero un consenso a un'analisi che non avviene: **non accenderlo**.

## 4. Price Intelligence

Il motore WI-014 non è stato modificato: minimo 5 vendite concluse, 730 giorni, stesso vino, annata, formato e
valuta; i richiesti non entrano; «dati insufficienti» senza estrapolazione.

**Condizioni.** `listings.condizione` ha un valore predefinito e il wizard ne propone uno: da solo non prova una
scelta. Il completamento aggiunge un contratto senza inventare nulla:

- il venditore la **dichiara** quando la sceglie nel wizard (anche confermando quella proposta) o la cambia in
  «Modifica annuncio» (`listing_condizione_dichiara`: scrive solo la dichiarazione, solo se coincide con la
  condizione attuale);
- l'ordine **fotografa** la dichiarazione quando nasce (trigger, non fornibile dal chiamante); l'osservazione di
  prezzo la eredita dall'ordine (vendita) o dall'annuncio (richiesta); la tabella resta append-only;
- nessun valore è ricostruito per il passato: senza dichiarazione resta assente;
- la stima mostra «quante vendite del periodo avevano quale condizione dichiarata» come **soli conteggi** separati.
  La porta utente continua a leggere le righe dalla sola vista pubblica, che non cambia. **Nessun peso, nessun
  coefficiente**: la stima dichiara ancora di non tenere conto delle condizioni.

Accettati e tracciati: con un campione di una sola vendita il conteggio ne rivela la condizione (prezzo e data sono
già pubblici, e la condizione era sull'annuncio); le RPC che restituiscono `public.orders` includono la nuova colonna,
visibile alle parti dell'ordine. Valutazione utenti e admin restano spente: finalità, campione reale e calibrazione
sono gate operativi.

## 5. Gateway AI ed efficienza economica

Misura con il fornitore finto (`gpt-4.1-mini-2025-04-14`): con 1.311–4.955 byte inviati il gateway prenota **1.047.576
token** di input, cioè l'intera finestra, più 800 di output.

**Perché non si riduce.** Per i modelli ammessi non risulta un limite superiore contrattuale dei token fatturati
derivabile dai byte: la guida di OpenAI dice che il conteggio del solo testo non copre per forza tutti i token di una
richiesta (struttura dei messaggi, strumenti, schemi), e le cornici per messaggio note vengono da esempi, non da un
contratto. Il conteggio esatto gratuito documentato è quello della **Responses API**; il gateway usa Chat Completions,
per cui non è stato verificato un equivalente. La finestra del modello è invece un limite certo. Una modalità di
conteggio esplicito richiederebbe di passare a quell'API e di ricontare con la stessa richiesta: lavoro futuro, non
un'opzione di configurazione.

**Impatto sull'attivazione futura.** Con `R = (finestra × tariffa_input + max_output × tariffa_output) / 1.000.000`:

| Aspetto | Conseguenza |
|---|---|
| Budget minimo | un tetto giornaliero o mensile **inferiore a R rifiuta ogni richiesta**. Per `gpt-4.1-mini` R ≈ 1,048 × tariffa input per milione; per `gpt-5.4-mini` (400.000) ≈ 0,4 × |
| Concorrenza | richieste in volo ammesse ≤ ⌊(tetto − già impegnato) / R⌋ |
| Richieste rifiutate | `spesa_giorno_esaurita` / `spesa_mese_esaurita` appena il tetto meno l'impegnato scende sotto R, anche con spesa reale minima |
| Consumo ignoto | resta impegnato R per intero fino al rinnovo del periodo: in un giorno bastano ⌊tetto / R⌋ esiti ignoti per fermare tutto |
| Consumo noto | il consuntivo sostituisce la riserva (`costo_stimato`; `costo_effettivo` resta per una fattura) |
| Massimo per operazione | **ogni tentativo prenota il proprio R**: tentativi autorizzati (1 o 2) più al massimo una riserva, quindi fino a 3 R se tutti falliscono con consumo ignoto |

Esempio **non di listino**, con la tariffa sintetica delle prove (1 USD input, 4 USD output per milione):
R = 1,050776 USD; la chiamata di prova con 321 token in ingresso e 45 in uscita si consuntiva a 0,000501 USD. I tetti
si dimensionano su R, non sul costo medio.

Corretto in precedenza: una chiamata annullata fra prenotazione e invio si consuntiva a **zero token**. Il backend
legacy nel repository ha il fornitore disabilitato; il runtime distribuito non è attestato: il gate Legacy AI resta
chiuso. Nessuna chiamata a pagamento è stata effettuata.

## 6. Prove

**Dimostrazione riproducibile** (`supabase/tests/wi020_dimostrazione.ts`, 65 passi): consenso → contributo → task →
agente isolato → proposta con evidenze → approvazione → azione distinta → ricerca, scheda, Cantina → scelta personale,
annuncio, mercato, dichiarazione, esito per chi ha contribuito, «dati insufficienti» → **Sommelier attraverso la sua
Edge Function** con il gateway vero (budget assente, vino, intera Cantina, consenso assente, altro utente, ricerca,
guasto, prenotazione e consuntivo, arresto e AI spenta) → autenticità con consenso sui byte, lettura e visione →
Sentinel → arresto e revoche fino al Sommelier. I 44 passi precedenti restano; l'ultimo, «nessuna chiamata AI
prenotata», è diventato «nessuna richiesta è uscita dalla macchina e ogni prenotazione corrisponde a una chiamata al
fornitore sintetico». Veri: Auth, PostgREST, Storage, database, processi degli agenti, route, `sharp`, OCR, Edge
Function e gateway. Di prova: utenti, vino, fonte, fotografia, tariffa, tetti e **fornitore AI**.

**Per vederla senza installare nulla:** GitHub → Actions → «Supabase DB regression» → *Run workflow* sul ramo (o la
corsa della PR) → artefatto **`wi020-dimostrazione`**. Gli screenshot dei percorsi sono nell'artefatto della suite
browser.

**Browser** (`E2E_BROWSER.md`): `wine-intelligence` 9 casi su Chromium desktop, 375 px e WebKit, con 13 istantanee
per i progetti Chromium; `wine-intelligence.sommelier` 3 casi su desktop e 375 px (WebKit non eseguito). In CI sulla
PR gira lo smoke (desktop); la suite completa si avvia a mano.

**Griglie:** `wi020_intelligence.sql` 52 casi (mutazioni di controllo rendono rossi i casi sull'impronta,
sull'ordine e sul lotto); WI-006B, 007, 007B, 008A,
008E, 010, 011, 013, 015a, 015b, 016, 016f, 016g, 019, VP-C, 018 superfici anonime e definer rieseguite sullo schema
nuovo. `price_intelligence_1a`, fuori dal gate CI, ha 12 casi rossi **anche senza i trigger nuovi** (stessi numeri).

## 7. Review indipendenti

1. Prima review (delta iniziale, sola lettura): PASS a interruttori spenti; otto rilievi corretti con
   `20261205100000`.
2. Review consolidata sul completamento e sulle correzioni della prima (sola lettura, statica): **PASS CON RILIEVI**,
   nessun P0 o P1; nessuna regressione trovata nelle correzioni precedenti.

| Rilievo | Esito |
|---|---|
| P2 — il blocco delle anteprime Netlify è aggirabile (ramo senza il comando, chiave limitata alle funzioni) | confermato: resta difesa in profondità, il confine è la configurazione Netlify (§8) |
| P3 — un LWIN dichiarato e non corrispondente toglieva al curatore le candidate per nome | corretto: il database accetta il codice solo per produttore e nome di quella scheda (griglia 45) |
| P3 — dati di catalogo verso il modello senza filtro delle istruzioni sospette | corretto in tutti i rami del Sommelier (test Edge) |
| P3 — colonna nuova esposta dalle RPC che restituiscono `orders`; conteggio con campione 1 | accettati (§4) |

**Difetto trovato dalla CI, preesistente (WI-019).** `brain.pulizia_temporanei` non garantiva il limite del lotto:
con un piano a ciclo annidato la sottoquery con `limit … for update skip locked` si rieseguiva e un lotto da 2
cancellava tutte le righe idonee (solo righe idonee: nessuna perdita indebita). Il piano dipende dalle statistiche,
quindi il rosso compariva a caso (griglia WI-019, caso 5). Riprodotto forzando il piano, corretto con
`20261207100000` (CTE materializzata), provato rosso→verde (griglia WI-020, caso 52) e con WI-019 sotto il piano
peggiore.

I quattro rilievi teorici residui: (1) incrocio di lock fra job e annullamento — **non confermato** sulle superfici
WI-020; (2) nessuna conservazione di evidenze e consensi — **confermato** come lacuna di policy, decisione founder e
legale, nessuna scadenza inventata; (3) forma delle evidenze solo nel server — **confermato** come difesa in
profondità e **corretto** con il vincolo interno (griglia 51); il gate delle fixture resta nel codice di proposito;
(4) licenza e attribuzione per dato — **chiuso**.

## 8. Anteprime Netlify e chiave di servizio

Un preview Netlify di una PR che tocca `frontend-next/` **si costruisce davvero** (sulle PR 333 e 334 era annullato
solo perché il sito non cambiava) e userebbe l'URL Supabase di Production. Il comando `ignore`
(`scripts/netlify-ignore.sh`) chiude per difetto ogni contesto non Production; Production si costruisce come prima.
È una difesa in profondità: **restringere `SUPABASE_SERVICE_ROLE_KEY` al solo contesto Production resta un'azione
del founder** nel pannello Netlify, insieme alla politica delle Deploy Preview. I rami nati prima del comando, comprese
le PR di Dependabot aperte, non lo contengono finché non si ribasano.

Valutazione sulle build precedenti, **senza presumere una divulgazione**: la chiave è letta solo da moduli server, non
è `NEXT_PUBLIC_*` e non passa da `next.config`; risultando marcata segreta, Netlify controlla di norma che il suo
valore non finisca nell'output (non verificato su ogni build). Il rischio residuo è l'**esecuzione** di codice di un
ramo con la chiave disponibile (build o funzioni di un'anteprima, aggiornamenti di dipendenze compresi). La rotazione
è una scelta del founder, coordinata: nessuna rotazione autonoma è stata fatta.

## 9. Rilascio e ripristino

Il merge applica le quattro migration e ridistribuisce Edge Function e sito in modo non atomico. Finestre: il sito nuovo
con database vecchio degrada chiuso (porte assenti); il sito vecchio con database nuovo può aggiungere bottiglie (il
parametro nuovo è facoltativo); allegare una foto fallisce finché sito e database coincidono, ed è spento. Dopo il
merge: ledger atteso **164**, 36 controlli Sentinel, ACL e RLS delle porte nuove, interruttori spenti. In caso di
difetto si corregge in avanti con migration additive.

## 10. Che cosa resta

**Sviluppo non fatto o fuori perimetro:** la Cantina 3D carica i caratteri del testo 3D da un CDN esterno che la CSP
blocca (preesistente; nel collaudo headless il canvas risulta nero, causa non dimostrata); conteggio esatto dei token;
conservazione di evidenze e consensi; invio di documenti nella pratica; WebKit per le suite nuove.

**Configurazioni operative mancanti:** fonti reali e diritti, promozione e proiezione del catalogo, popolamento,
tariffe e budget AI, finalità e campione della stima, requisiti di §3 per le foto, host dei worker, scheduler,
osservatore indipendente, canali (issue #322), chiave Netlify (§8).

## 11. Collaudo consolidato (handoff)

**Eseguito il 30 novembre 2026:** `WI_FINAL_QA_READINESS.md`. Corregge il §10 (la Cantina 3D nera era un difetto, ora
risolto, anche in Production; WebKit eseguito) e il §5 (le pagine lette non dichiarano gratuito il conteggio dei
token). Quanto segue resta come verbale.

1. Eseguire la dimostrazione dalla corsa CI e leggerne l'artefatto; guardare gli screenshot della suite browser.
2. Collaudare la Production a interruttori spenti: filtri annata e formato, «Apri annuncio» in Cantina 3D,
   dichiarazione della condizione nel wizard.
3. Decidere, separatamente e prima di qualsiasi accensione, le voci di «Configurazioni operative mancanti».
