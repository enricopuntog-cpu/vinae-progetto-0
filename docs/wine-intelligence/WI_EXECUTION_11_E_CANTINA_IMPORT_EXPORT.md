# WI-EXECUTION-11 / E — Importazione ed esportazione della Cantina (CSV)

Stato: **implementato e collaudato in locale sul ramo `claude/wi-execution-11-e-cantina-import`** (da A, `2540a6b`).
Non mergiato, non distribuito, **non montato in nessuna pagina**, nessun database toccato (nessuna migration).

## Che cosa c'è

| Pezzo | File | Funzione |
| --- | --- | --- |
| Lettura e scrittura CSV | `lib/cantina/scambio/csv.ts` | separatore `;`/`,`/tab riconosciuto, BOM, CRLF, celle tra virgolette; limiti 1 MB, 500 righe, 40 colonne, 200 caratteri per cella |
| Colonne e righe | `lib/cantina/scambio/colonne.ts` | intestazioni italiane/inglesi, mappatura manuale, normalizzazione di tipo, formato, costo, data, paese; ogni problema è per colonna |
| Piano e importazione | `lib/cantina/scambio/piano.ts` | anteprima con stato per riga, doppioni nel file, già in Cantina, esecuzione solo tramite `aggiungiBottiglie`, rapporto |
| Esportazione | `lib/cantina/scambio/esporta.ts` | CSV con BOM aperto da Excel, modello da compilare |
| Interfaccia | `components/vinea/ScambioCantina.tsx` | file → mappatura → anteprima → conferma → rapporto; porta e dati iniettati |

## Regole che i test dimostrano

- **Formule.** In esportazione ogni cella di testo che inizia con `=`, `+`, `-`, `@`, tab o CR riceve un apice. In importazione l'apice nostro è tolto (il giro completo restituisce il testo originale) e una cella che inizia con un carattere di formula **senza** apice rende la riga «da correggere»: non è mai modificata di nascosto.
- **Nessuna scrittura prima della conferma.** Il piano è puro; scrive solo `eseguiPiano`, su richiesta esplicita, sulle righe scelte (di default le sole `pronta`).
- **Solo la porta autorevole** `cellar_bottiglie_aggiungi` (via `aggiungiBottiglie`): identità, geografia dichiarata (blocco A) e idempotenza le decide il database.
- **Nessuna pubblicazione, nessun consenso implicito:** `visibilita: "privata"`, nessun `propostaCatalogo`, nessun LWIN, nessuna immagine. Nessun annuncio. Nessuna sovrascrittura né cancellazione (la porta aggiunge).
- **Idempotenza.** La chiave di ogni riga è `imp:<impronta del contenuto>:<numero di riga>` (valida per il vincolo 8–128 caratteri `[A-Za-z0-9._:-]`): lo stesso file rilanciato restituisce le stesse bottiglie (`replay`) e il rapporto lo dice. Un file modificato ha un'altra impronta: per questo le identità già in Cantina sono segnalate in anteprima («Già in Cantina», esclusa di default).
- **Limiti e arresto.** Quantità 1–120 per riga (limite della porta), 500 righe per file; dopo tre errori di fila l'importazione si ferma e lo dice.
- **Costo e data sconosciuti restano `null`**, mai zero inventato. I vini senza annata (NV) sono segnalati: la porta richiede un'annata.
- Nessun provider AI, nessun servizio a pagamento, nessuna dipendenza nuova.

## Prove

`bun test --isolate`: csv 9, colonne 16, piano 11, componente 4 (rendering iniziale). Suite completa frontend-next **4542 pass / 0 fail** (310 file), `MIN_TESTS` portato a 4530; typecheck e lint senza errori; build non rieseguita dopo l'ultima modifica (nessun cambio di route).

## Limiti dichiarati (non sono lavoro finito)

1. **XLSX non prodotto né letto.** Nessuna dipendenza già presente; aggiungerne una per un formato solo non è giustificato. Il CSV con BOM e `;` si apre in Excel.
2. **Il componente non è montato** in `/cantina`: servono il collegamento alla porta reale, l'elenco delle identità esistenti (`chiaveIdentita`) e la mappatura delle bottiglie in `RigaEsportazione`. Finché non è montato, nessun utente lo vede.
3. **Nessuna prova nel browser** (desktop, mobile, WebKit) né con un file vero caricato dall'input: i test coprono la logica pura e il rendering iniziale.
4. **L'identità lato client è esatta sulle quattro chiavi** (produttore, vino, annata, formato, senza accenti/maiuscole): non riconosce varianti di scrittura. Il collegamento a una scheda condivisa resta del database.
5. Nessuna prova contro un database reale: la porta è un fake nei test; il comportamento di `cellar_bottiglie_aggiungi` è quello già collaudato dalle griglie esistenti.
6. Colonna «Paese»: solo codici ISO a due lettere o i nomi comuni elencati; gli altri producono un avviso e la bottiglia entra senza paese.
