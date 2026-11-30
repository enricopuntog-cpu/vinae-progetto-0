# WI-020 — Intelligence Completion

30 novembre 2026, ramo `claude/wi-020-intelligence`. WI-020 **non crea sistemi nuovi**: collega catalogo, Company
Brain, gateway AI, pratiche di autenticità, OCR e comparabili già esistenti. Nessun interruttore viene acceso.

**Stato:** costruito, provato in ambiente isolato, **non mergiato e non distribuito**. Lo stato del rilascio si legge
dal ledger di Production e dalla PR. Migration additive: `20261204100000` e `20261205100000` (correzioni della
review).

## 1. Che cosa è collegato

| Collegamento | Prima | Ora |
|---|---|---|
| Dati approvati → scheda vino | solo identità | `vini_canonici_scheda`: identità, annate, claim accettati con la fonte, annunci collegati (**prezzo richiesto**). Un solo consumo del limite di ricerca |
| Dati approvati → annuncio e Cantina | nessuno | `vino_scheda_collegata`, **solo** tramite un collegamento attivo, cioè rivisto da un curatore. Mai per nome, nessuna copia |
| Dati approvati → Sommelier | solo ricerca per codice | anche il contesto «vino», tramite lo stesso collegamento; un dato che somiglia a un recapito resta fuori senza bloccare la risposta |
| Provenienza → curatore | non leggibile dal pannello | `catalogo_admin_provenienza`: riferimento, data, attendibilità, diritti, chi ha inviato |
| Evidenze degli agenti → chi approva | solo il numero | elenco nel Control Center, con il rimando al pannello del catalogo |
| Decisione di dominio → coda | si chiudevano solo le proposte | anche `ricerca.verifica` e `autenticita.verifica` (job `lavoro_catalogo`) |
| Pratica di autenticità → foto | nessuna immagine | una foto **privata già della bottiglia**, consenso separato, legata a oggetto e versione; analisi lato server; evidenze per il revisore |
| Pratica → proprietario | nessun ritorno | stato, ritiro sempre disponibile (anche a pratica chiusa, funzioni spente o arresto generale) |
| Sentinel | 33 controlli | 36: evidenze dopo la revoca (P0), foto non più integra, verifiche decise e ancora aperte |

La proiezione canonica spenta rende invisibili scheda, vino collegato e dati: in Production oggi **nulla cambia**.
La Cantina 3D non riceve dati di catalogo: la scena usa solo bottiglie e vini dell'utente.

## 2. Wine Research e knowledge base

Percorso: fonte autorizzata con diritti dichiarati → `research_submit` (provenienza per rivendicazione, replay
idempotente) → task `ricerca.verifica` → agente deterministico con evidenze → decisione del curatore → solo i claim
`accepted` di fonti ancora autorizzate raggiungono i consumer. La base si aggiorna così, mai addestrando sui dati
degli utenti.

**Gate operativo:** non è autorizzata nessuna fonte di ricerca reale nuova e nessun adattatore è seminato. La
dimostrazione usa una fonte **sintetica dichiarata tale**.

## 3. Authenticity

Catena: pratica → foto consensata → verifica di proprietà, oggetto e versione → controllo strutturale
(`immagini.ts`) → decodifica `sharp` → OCR WI-002 **della stessa foto** → estrazione dei campi → segnali
deterministici (`analisi.ts`) → evidenze → revisione umana.

- Il database ricontrolla consenso, pratica, bottiglia e versione al momento della scrittura. Un file sostituito non
  eredita il consenso.
- Le evidenze hanno forma chiusa: misure, motivi, coerenza, annata letta, segnali. **Mai il testo dell'OCR**.
  L'autenticità è sempre `non_determinabile`, anche per vincolo del database.
- La route `/api/admin/autenticita/analisi` chiede al database, con la sessione del revisore, che cosa può
  analizzare. Il percorso del file, che comincia con l'identificativo del proprietario, lo legge solo il server.
- `ACQUISIZIONE_IMMAGINI_REALI=false` **resta nel codice**: passano solo le due fixture versionate, riconosciute
  dall'impronta dei byte. Nessuna variabile d'ambiente allarga l'elenco.

**Prima di accendere `autenticita_settings.foto_enabled`** (oggi `false`) servono: diritti sulle immagini per questa
finalità, procedura con responsabilità umana, decisione legale sul linguaggio, periodo di conservazione di evidenze e
consensi, soglie di qualità tarate su un campione autorizzato e poi la modifica del codice. Con l'interruttore acceso e
la costante spenta gli utenti darebbero un consenso a un'analisi che non avviene: **non accenderlo**.

**Limiti:** il revisore non vede la fotografia dalla pagina (vede le evidenze); nessun invio di documenti; il core
WASM e i dati di lingua dell'OCR **non entrano nel bundle Netlify** (`serverExternalPackages` soltanto), quindi il
runtime ospitato dell'analisi non è predisposto né provato; al consenso non si fissa un hash dei byte: il legame si
fonda su identità, versione e dimensione dello Storage.

## 4. Price Intelligence

Il motore WI-014 non è stato modificato: nessun difetto riscontrato. Minimo 5 vendite concluse, 730 giorni (17.520 ore
nella porta), stesso vino, annata, formato e valuta; i richiesti non entrano; «dati insufficienti» senza
estrapolazione. Nella porta utente le vendite precedono i richiesti entro il tetto di 500 righe. La porta assegna
identificativi sintetici, quindi la deduplica delle vendite è quella del database (una vendita per ordine). Le
**condizioni della bottiglia non sono nelle osservazioni** e la stima ora lo dichiara. La scheda del catalogo mostra
i prezzi degli annunci collegati come **richiesti**. Valutazione utenti e admin restano spente: finalità e campione
reale sono decisioni aperte.

## 5. Gateway AI ed efficienza economica

Misura con il fornitore finto (modello `gpt-4.1-mini-2025-04-14`):

| Funzione | Input prenotato | Output prenotato | Byte UTF-8 inviati (system + prompt) |
|---|---|---|---|
| catalogo | 1.047.576 token (intera finestra) | 800 | 1.311 |
| abbinamento (60 annunci) | 1.047.576 token | 800 | 4.955 |

La riserva è **transitoria** quando il fornitore dichiara il consumo: il consuntivo la sostituisce. Resta contata solo
a consumo ignoto.

- **Corretto:** una chiamata annullata fra prenotazione e invio si consuntiva a **zero token** (nessun byte è
  partito). Dopo l'invio un consumo ignoto resta ignoto e conta il massimo.
- **Non cambiato:** il limite sull'input resta l'intera finestra. Un limite dai byte sarebbe centinaia di volte più
  basso, ma richiede la garanzia che i token fatturati (cornice dei messaggi compresa) non lo superino mai; non è
  dimostrata per i modelli ammessi. Finché non lo è, si resta prudenti. Effetto pratico: ogni esito senza consumo
  occupa l'intera finestra nei tetti di spesa; i tetti vanno dimensionati su questo.
- Nel repository il backend legacy ha il fornitore disabilitato e non contiene chiamate a un fornitore. **Il runtime
  distribuito non è attestato**: il gate Legacy AI resta chiuso.

## 6. Dimostrazione riproducibile

`supabase/tests/wi020_dimostrazione.ts` percorre consenso → contributo → task → agente isolato → proposta con
evidenze → approvazione → azione umana distinta → ricerca, scheda, Cantina e Sommelier → autenticità → Sentinel →
arresto e revoche. Veri: Auth, PostgREST, Storage e database locali; agenti come processi separati con login proprio
e il solo ruolo `brain_worker`; route di analisi, `sharp` e OCR. Di prova: utenti, vino, fonte e fotografia
sintetici; il fornitore AI **non è chiamato** (si mostra il blocco dati che riceverebbe); i job che lo scheduler
eseguirebbe sono lanciati a mano.

**Per vederla senza installare nulla:** GitHub → Actions → «Supabase DB regression» → *Run workflow* sul ramo →
a corsa finita scaricare l'artefatto **`wi020-dimostrazione`** (un documento con ogni passo, l'evidenza e l'esito).
La corsa manuale non crea Preview.

In locale, con uno stack appena azzerato e le dipendenze di `frontend-next`:

```bash
E2E_SUPABASE_URL=… E2E_ANON_KEY=… E2E_SERVICE_KEY=… E2E_DB_URL=… WI020_REPORT=rapporto.md \
  bun supabase/tests/wi020_dimostrazione.ts
```

Lo script rifiuta indirizzi non loopback.

## 7. Review indipendente

Una review consolidata sul solo delta (`vinea-security-auditor`, sola lettura, analisi statica): **PASS a
interruttori spenti, nessun P0 o P1**, nessun percorso con byte partiti e spesa registrata a zero.

| Rilievo | Correzione | Prova |
|---|---|---|
| R1 (P2): dall'interfaccia il ritiro non era sempre raggiungibile | `cellar_verifica_autenticita_consensi` ed elenco in Cantina indipendente dagli interruttori; la pratica chiusa con foto mostra il ritiro | griglia 35-36, test dei componenti |
| R2: il percorso, con l'UUID del proprietario, usciva verso il revisore | porta di solo servizio `autenticita_foto_percorso` | griglia 32, test del gestore |
| R3: registrazione possibile a bottiglia ceduta | bottiglia e foto ricontrollate e bloccate alla scrittura | griglia 33 |
| R4: padre decaduto e dipendente bloccati a vicenda | la chiusura per regola torna a soddisfare le dipendenze | griglia 7-8 |
| R5: scheda «non disponibile» nella finestra di rilascio | porta assente = scheda assente | test |
| R6: un recapito in un dato del catalogo bloccava il Sommelier | si omette solo il blocco dati | test Edge |
| R7: corpo letto per intero prima del tetto | lettura a flusso con tetto in byte | test |
| R8: produttore confluito con il nome vecchio | stessa risoluzione della ricerca | griglia 39 |
| T1, T2, T5 | il ritiro annulla i derivati; riferimenti malformati tollerati; forma delle evidenze chiusa nel database | griglia 34, 37, 38 |

**Non corretti, tracciati:** possibile incrocio di lock fra job e annullamento di un'operazione (schema preesistente);
nessuna conservazione definita per evidenze e consensi; il gate delle fixture e la forma interna delle evidenze
vivono nel codice del server; le schede mostrano il nome della fonte ma non licenza o attribuzione per singolo dato
(da valutare con il legale prima di pubblicare dati di fonti che lo richiedano).

## 8. Prove

Griglia `wi020_intelligence.sql` 39 casi; griglie WI-011, 013, 015a, 015b, 016, 016f, 016g, 018, 019 rieseguite sullo
schema nuovo (le asserzioni sul numero dei controlli Sentinel passano da 33 a 36); dimostrazione 44 passi;
`frontend-next` 4279 test (soglia CI alzata a 4279). I gate in CI sullo SHA finale si leggono dalle corse.

## 9. Rilascio

Una PR con file in `supabase/` crea una **Preview Supabase a pagamento**: il budget autorizzato per WI-019 non si
trasferisce, quindi la PR si apre solo con una nuova autorizzazione. Il merge applica le migration e ridistribuisce
Edge Function e sito in modo non atomico; le finestre degradano in modo chiuso. Dopo il merge: ledger atteso **162**,
36 controlli Sentinel, ACL e RLS delle tabelle nuove, interruttori spenti. In caso di difetto si corregge in avanti
con migration additive.

## 10. Collaudo consolidato della Wine Intelligence (handoff)

1. Eseguire la dimostrazione sul ramo e leggerne l'artefatto.
2. Con la PR autorizzata, ripetere sulla Preview i percorsi di ricerca, scheda, Cantina e Sommelier con soli dati
   sintetici.
3. Decidere, separatamente e prima di qualsiasi accensione: fonti reali e diritti, promozione e proiezione del
   catalogo, budget e tariffe AI, finalità della stima prezzi, requisiti di §3 per le foto, host dei worker.
