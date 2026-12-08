# WI-EXECUTION-11, blocco D — Barcode Intelligence

Stato: **implementato e collaudato sul ramo `claude/wi-execution-11-d-barcode`** (da `main` `7f031e9`). Non mergiato, non distribuito.
Nessuna migration, nessuna dipendenza nuova, nessun servizio a pagamento, nessuna chiamata AI.

## Che cosa c'è

- `frontend-next/src/lib/barcode/gtin.ts` — EAN-8, UPC-A, EAN-13, GTIN-14 con cifra di controllo GS1; il codice digitato (`grezzo`, zeri
  iniziali compresi) è distinto dalla chiave normalizzata a 14 cifre (`chiave14`): UPC-A, EAN-13 con lo zero davanti e GTIN-14 con
  indicatore 0 sono lo stesso articolo. Un GTIN-14 con indicatore 1–8 è una **confezione** (non la bottiglia; l'articolo contenuto è
  solo *dedotto*), indicatore 9 misura variabile. I prefissi GS1 a uso interno (020–029, 040–049, 200–299) non sono univoci. Rifiuta
  vuoto, caratteri non cifra, lunghezze non GS1, cifra errata (dice quale sarebbe) e codici di soli zeri; normalizza cifre a larghezza
  piena e separatori invisibili; nessun blocco su input molto lungo.
- `lib/barcode/lookup.ts` — porta iniettabile `PortaCodici.cercaPerChiave(chiave14)` (mai per testo libero) e `risolviCodice`:
  non interroga la porta con un codice non valido o a uso interno; distingue le entità (vino, annata, formato, prodotto commerciale,
  confezione) e l'affidabilità (verificato / dichiarato da un utente); un solo candidato **verificato** si propone da confermare,
  tutto il resto si sceglie a mano; porta in errore o nessun risultato ⇒ percorso manuale/OCR senza inventare nulla. Porta in memoria
  per le prove.
- `lib/barcode/rilevatore.ts` — lettura locale da fotografia con `BarcodeDetector` del browser quando esiste (l'immagine non lascia il
  dispositivo); dove manca resta l'inserimento manuale. Il valore letto passa dallo stesso controllo GTIN.
- `components/vinea/LookupCodiceBarre.tsx` — campo con etichetta e tastiera numerica, errore solo dopo il tocco, «Cerca» attivo solo
  con codice valido, elenco risultati da confermare, sempre «Compila a mano» e (se previsto) «Leggi l'etichetta».

## Prove

`lib/barcode` 41 test (di cui 1.000+ asserzioni): controllo confrontato con un'implementazione indipendente su 500 prefissi, ogni
alterazione di una cifra rilevata, equivalenza UPC-A/EAN-13/GTIN-14, confezioni, prefissi interni, lettura da immagine con rilevatore
finto; componente 5 test. Suite `frontend-next`: **4428 pass / 0 fail**, lint senza errori, typecheck, build.

## Limiti dichiarati

- **Nessuna fonte dati**: non esiste nel repository una tabella che associ codici a vini e questo blocco non la crea (sarebbe uno
  schema senza dati né fonte autorizzata). L'adattatore reale della porta (catalogo canonico e associazioni confermate dagli utenti)
  è da costruire dopo DATA READY, con la sua migration e la sua griglia. Oggi il componente funziona con una porta in memoria.
- **Il componente non è montato** nel wizard `/vendi` (stesse pagine toccate dal blocco A): punto di innesto previsto nel passo
  Identificazione, da collegare dopo l'integrazione di A.
- UPC-E (8 cifre compresse) non è espanso: un codice a 8 cifre si legge come EAN-8.
- La lettura da fotocamera non è provata su un browser reale (solo con un rilevatore finto).
