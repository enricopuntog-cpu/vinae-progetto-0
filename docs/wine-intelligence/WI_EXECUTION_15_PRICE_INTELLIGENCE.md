# WI-EXECUTION-15 — Price Intelligence, valore della Cantina e osservazioni multi-fonte

Mandato CTO del 9 dicembre 2026, ramo `claude/wi-execution-15-price-intelligence`. Questo documento descrive ciò che il ramo porta,
che cosa dimostra e **che cosa non dimostra**. Lo stato di rilascio (PR, SHA, ledger, deploy) si legge in `CHANGES.log` e dalla PR:
qui restano i fatti stabili.

DATA READY resta sospesa, il catalogo canonico di Production è **vuoto** (0 vini canonici), proiezione e promozione sono spente,
nessuna fonte di prezzo reale è registrata. Nulla di quanto segue è operativo con dati reali: tutto è collaudato con dati sintetici.

## 1. Mappa dell'architettura esistente (Fase B)

Non esiste un secondo motore di prezzo: si estende quello che c'era.

| Pezzo | Dove | Ruolo |
|---|---|---|
| Stima `realizzati-v1` | `frontend-next/src/lib/prezzi/valutazione.ts` | mediana e quartili delle vendite concluse comparabili, minimo 5, finestra 730 giorni. **Invariata.** |
| Porta di lettura utente | `lib/prezzi/porta-utente.ts` + `public.prezzi_*` | lettura protetta della sola stima realizzata |
| Pannello della scheda | `components/vinea/StimaPrezzoVino.tsx` | oggi mostra anche i nuovi blocchi, con ripiego sulla porta precedente |
| Riferimento Vinea di Cantina | `lib/cantina/portfolio.ts` | snapshot D3-A, prezzi richiesti; **resta separato** dal nuovo valore da vendite |
| Smart Sell Price | `lib/price-intelligence/*`, `SmartSellPricePanel` | suggerimento del prezzo di annuncio, **non toccato** |

Difetto trovato e corretto in questa PR (Fase E): con copertura parziale la Cantina confrontava il valore delle poche bottiglie con
riferimento contro il costo di **tutte** le bottiglie (10 bottiglie, 1 sola con riferimento → «−88 %» mai avvenuto). Ora il confronto
vale solo sulle posizioni che hanno insieme riferimento e costo (`confrontabile`), la performance netta compare solo a copertura
completa, e la tendenza in testa alla card dichiara su quante bottiglie vale. Due test che fissavano il vecchio comportamento sono
stati cambiati di proposito.

## 2. Proposta con identità canonica (Fase A)

Migration `20261218100000_wi_execution_15_a_proposta_identita_canonica.sql`, griglia `wi015a` 27/27. La proposta con consenso porta
l'identità canonica per **UUID**, con o senza LWIN; il database la rivalida (esiste, è attiva, il consenso è esplicito). Il LWIN non
è mai obbligatorio e nessun identificativo è composto o dedotto.

## 3. Osservazioni economiche multi-fonte (Fase C)

Migration `20261218110000_wi_execution_15_c_osservazioni_economiche.sql`, griglia `wi015c` 46/46 (nel gate `12g_ci_run.sh`).

- `catalog.source_purposes`: la finalità di prezzo è **per fonte**, elenco chiuso (richiesto privato/Vinea, retail pubblicato,
  wholesale, asta aggiudicata, transazione conclusa). Una fonte autorizzata per l'anagrafica **non** lo è per i prezzi.
- `catalog.price_observations`: campi chiusi — identità canonica, annata (esatta, NV o ignota), formato in ml, lotto, valuta,
  **importo del lotto intero** in centesimi, imposte incluse/escluse, commissioni d'asta e spedizione separate, condizione dichiarata,
  evidenza, diritti, stato e revoca. Nessun dato di acquirente o venditore, nessun nome libero come chiave.
- Registrazione solo `catalog.price_observation_register(actor, jsonb)` (ruolo `catalog_loader`); revoca e finalità solo al
  `catalog_curator`. Una revoca esclude l'osservazione da ogni lettura. Deduplicazione **solo con prova** (stesso evento).
- Interruttore `private.prezzi_settings.riferimenti_multifonte_enabled`, **falso per difetto**.
- Porte di lettura `public.prezzi_vino_riferimenti(slug, formato)` e `public.prezzi_cantina_riferimenti(jsonb ≤ 25)`: stessa
  protezione delle letture di WI-016 (superficie `prezzi_valutazione`), nessun privilegio ad `anon`. Il soggetto si risolve per UUID;
  le osservazioni esterne contano solo tramite un `wine_link` attivo e coerente con annata e formato del soggetto, altrimenti sono
  restituite come `nonCorrispondenti` (conteggio, mai righe). Nessun abbinamento per nome.

## 4. Valutazione di una bottiglia (Fase D)

`lib/prezzi/riferimenti.ts` (`valutaRiferimenti`, versione `riferimenti-v1`), con 24 test. Blocchi distinti, **mai sommati né
mescolati**:

| Blocco | Che cosa è | Soglia |
|---|---|---|
| Stima da vendite concluse | `realizzati-v1` invariato (vendite Vinea + transazioni concluse) | 5 |
| Richiesti | prezzi chiesti in annunci: non sono vendite | 3 |
| Listino al pubblico | solo imposte incluse | 3 |
| Ingrosso | solo imposte escluse, lotto obbligatorio | 3 |
| Aste | per bottiglia = importo ÷ lotto, commissioni separate, lotto obbligatorio, ultimi 5 risultati | 3 |
| Costo personale | solo dell'utente, mai confrontato con una stima non disponibile | — |
| Dati insufficienti | detto come tale, mai un numero | — |

Eventi con importi in conflitto sono esclusi; coincidenze non provate fra fonti contano una volta per le soglie. Nessun
coefficiente di condizione è inventato: la condizione dichiarata si mostra, non corregge il prezzo. Le commissioni Vinea non entrano.
Il prezzo scelto dal venditore **non cambia mai**: i blocchi sono una lettura.

Dove compaiono (spenti per difetto, si chiedono con un gesto): scheda del vino e annuncio (`StimaPrezzoVino`), pannello della
bottiglia nella Cantina 3D (`BottigliaSelezionata`), passo «Prezzo» del wizard di vendita (accanto a Smart Sell Price, senza toccarlo).
La carta della bottiglia in Cantina 2D non ha una superficie di prezzo propria: oggi non è collegata (dichiarato).

## 5. Valore della Cantina (Fase E)

`lib/cantina/valutazione-vendite.ts` + `components/vinea/ValoreCantinaVendite.tsx`: bottiglie possedute, quante valutabili e perché
no (dati insufficienti, non collegato, lettura non riuscita, porta spenta), copertura, **valore della sola parte valutata**, costo noto
e differenza **sulle stesse bottiglie**, data dell'ultima vendita considerata, storico di questa stima «non disponibile» (non è
conservato). Mai zero per un dato ignoto, mai estrapolazione. Letture a lotti da 25 (nessun N+1), con ripiego sulla porta
precedente e lettura incompleta segnalata. Nessun job, scheduler o snapshot nuovo.

Prove: fixture piccole e una da 2.000 bottiglie (`portfolio.test.ts`); lotti e deduplicazione in `porta-riferimenti.test.ts`.

## 6. Compatibilità con il Sommelier (Fase F)

`lib/wine-intelligence/sommelier-economia.ts`: contratto puro. **Aggiornamento (WI-EXECUTION-18 F): collegato lato server** a `ai-sommelier` solo su richiesta esplicita del client, con calcolo identico (copie esatte) e tutti i presidi sotto; vedi `WI_EXECUTION_18_OPERATIONAL_READINESS.md`, Fase F. Testo originale di questa sezione: Oggi il Sommelier esclude
di proposito prezzi e costi e gateway, consenso, minimizzazione, budget e interruttori restano com'erano. Il contratto fissa solo la
forma `economia-v1`: valore stimato, prezzo richiesto, riferimenti (listino, ingrosso, asta), non disponibile, costo personale **solo
con il booleano `true`** del consenso; nessuna fonte, nome o identificativo; tetto di 1.500 caratteri; regole fisse per il modello
(non inventare, non presentare un richiesto come valore, nessuna promessa di rendimento). Collegarlo richiede una decisione e una
modifica separate della funzione `ai-sommelier` e della sua lista chiusa di colonne.

## 7. Prerequisiti per una futura Data Acquisition (Fase G)

Il modello **sa già rappresentare** annate (esatta, NV, ignota), formati (ml) e lotti. Non è un limite del catalogo. Prima di acquisire
dati servono, **fuori da questo ramo**: (1) una fonte con licenza esplicita per i prezzi, non solo per l'anagrafica; (2) la decisione
del founder di registrarla con la sua finalità (`source_purpose_set`); (3) un caricatore con ruolo `catalog_loader` che mappi ogni
riga sull'UUID canonico (nessun abbinamento per nome) e porti evento, imposte, lotto e commissioni; (4) catalogo canonico popolato
(oggi vuoto) e collegamenti rivisti; (5) l'accensione dell'interruttore `riferimenti_multifonte_enabled` solo dopo la prova con dati
veri. Non è stato scaricato, contattato o registrato nulla; gli artefatti riservati di WI-008 non sono pubblicati.

## 8. Limiti dichiarati

- Tutto è collaudato con dati **sintetici**; la qualità statistica su dati reali è sconosciuta.
- Il costo personale per bottiglia nelle schede arriva solo dove la superficie lo conosce (scheda da Cantina); altrove è assente.
- Nessuno storico della stima di Cantina: ogni calcolo è del momento.
- Il confronto fra fonti non provate è prudente (conta una volta) e non è un'identificazione.

## 9. Revisione indipendente (integrità, statistica, sicurezza)

Due revisori in sola lettura (nessuna esecuzione). Nessun P0/P1. Corretti prima del merge, con prova:
importi che per bottiglia arrotondano a zero (esclusi), tetto e `isSafeInteger` sugli importi, stessa vendita Vinea + transazione
esterna contata una volta (cluster per classe e non per categoria), valuta del costo personale, etichette di condizione senza
prototipo, replay di registrazione confrontato su **tutti** i campi e rifiutato su osservazione revocata, tabella delle osservazioni
**append-only** (trigger), evento di audit solo se la finalità cambia, voci duplicate della porta Cantina lette una volta, lettura
esterna **sargable** (identità vigente risolta una volta, indice su `wine_id`; conteggio dei non corrispondenti limitato a 1.000),
limite di righe della scheda allineato a quello della Cantina (200 per parte), «annunci» rinominato «osservazioni di prezzo
richiesto». Griglia `wi015c` portata a 49 casi.

Residui dichiarati, non corretti qui (diventano reali con il primo caricamento di dati o con il collegamento del Sommelier):

- i «prezzi richiesti» interni derivano dalla storia dei prezzi: un annuncio che cambia prezzo più volte conta più osservazioni;
- oltre 200 vendite comparabili per parte il campione è troncato alle più recenti senza segnalarlo;
- la chiave d'evento è libera e globale (non per fonte): serve convenzione di nomi nel caricatore prima del primo caricamento;
- il nome della fonte è mostrato agli utenti: serve una decisione su attribuzione e licenza prima di accendere l'interruttore;
- nessun vincolo fra credenziale del caricatore e fonte, nessun controllo di plausibilità o di concentrazione per fonte: cinque
  osservazioni della stessa fonte bastano per una stima; da progettare prima dei dati reali;
- oltre ~300 vini distinti in Cantina la lettura a lotti incontra i limiti di frequenza: copertura parziale dichiarata, nessun ripiego;
- il contesto economico del Sommelier va costruito **dentro la Edge Function** con letture lato server e consenso persistito: non
  deve mai essere accettato dal client;
- i motivi «non valutabile» distinguono poco fra formato non risolto e porta esterna spenta.
