# WI-EXECUTION-19 — Final Activation Gates (chiusura della fase BUILD)

Mandato CTO del 10 dicembre 2026. Base: `main` `3a2e6b6`, Production `pijnmcllmfgjmgsvtcej` con ledger 195 (ultima `20261223100000`), impronta della promozione LWIN
`64e038526a78f44070a54498fd0ff607`, digest `b352be426a3a32762fb7fa5140b7ee88`, tutti gli interruttori spenti, Railway `vinea-web` su `e6149cae…`.
**Nulla di operativo è stato acceso**: né DATA READY, né promozione o proiezione, né AI, né worker, scheduler o notifiche in Production, né fonti nuove, né prezzi reali.

Documenti collegati: [controllo di assenza](WI_EXECUTION_19_ABSENCE_CONTROL.md) · [sequenza del primo worker](WI_EXECUTION_19_FIRST_WORKER_ACTIVATION.md) ·
[stato operativo di WI-EXECUTION-18](WI_EXECUTION_18_OPERATIONAL_READINESS.md).

## Migration (tutte additive, nessuna tabella dei dati toccata, nessun trigger su `attribute_claims`)

| Versione | Fase | Contenuto |
|---|---|---|
| `20261224100000` | A | integrità del Living Catalog (sostegno delle varianti dal contenuto corrente, arricchimenti dopo la decisione, composizioni discordanti, porta generica validata) |
| `20261224110000` | B | `public.vitigni_dizionario()`; il vino collegato porta la composizione dei vitigni |
| `20261224120000` | C | `sommelier_messaggi.con_costo`; `sommelier_scambio_registra` / `sommelier_contesto_leggi` con un parametro in più (firme vecchie tolte) |
| `20261224130000` | E | prestazioni del filtro per vitigno: `catalog.grape_claim_keys`, indice GIN parziale, `catalog.wine_has_live_grape`, ricerca riscritta con vitalità verificata dopo l'ordinamento |

Ledger atteso dopo l'applicazione: 195 + 4 = **199**. L'impronta della promozione è verificata in fondo a ogni migration e **non cambia**; il digest non cambia.
Una migration non applicata non è provata dal merge: va riletto il ledger dopo l'integrazione Supabase (CLAUDE.md, «Supabase workflow»).

## A — Integrità

| # | Difetto | Correzione |
|---|---|---|
| A.1 | il sostegno di annata/formato leggeva la sola sopravvivenza del record: un record ancora vivo ma cambiato continuava a sostenere la variante; i comparabili economici non richiedevano una variante sostenuta | `catalog.record_declares_variant` e `contribution_declares_variant` leggono il **contenuto corrente** (campo esplicito, mai dedotto; stessa identità produttore+vino; confezione singola); i comparabili economici richiedono una variante ancora sostenuta (le osservazioni restano nello storico) |
| A.2 | un'identità già decisa non riceveva gli arricchimenti documentati dalle revisioni successive | arricchimenti dopo la decisione come rivendicazioni **solo proposte**; un dato respinto dalla stessa fonte non si ripropone |
| A.3 | due composizioni equivalenti davano un conflitto artificiale; le incompatibili non si vedevano | equivalenti senza conflitto, incompatibili segnalate, sostituzione solo con decisione esplicita |
| A.4 | la porta generica non validava forma e tipo del valore; il ruolo `catalog_curator` aveva privilegi di tabella ereditati su `attribute_claims` | la porta valida forma/tipo e non scrive le conferme interne; i privilegi ereditati sono revocati: **le scritture passano solo da porte validate** |

Prove: `wi019a_integrita.sql` 32/32 (RED misurato: 5 fallimenti contro la migration precedente). Revisione indipendente applicata (identità del record, confezioni, percentuali
implicite, conferma interna, testi). **Correzione di un'affermazione errata di WI-EXECUTION-18:** non era vero che «il curatore ha INSERT diretto»: aveva privilegi di tabella
ereditati, ora revocati; l'impronta non cambia perché non è stato aggiunto alcun trigger.

## B — Vitigni nel frontend

Dizionario unico lato server (`vitigni_dizionario()`, 59 varietà, 106 sinonimi: stesso dizionario del motore, nessun dizionario duplicato nel browser); interprete con
`p_vitigno` («Syrah» = «Shiraz», «Spanna» = Nebbiolo); scheda canonica con la composizione (vitigno del dizionario, dichiarato, percentuale solo se documentata, fonte,
licenza); vino collegato e contesto del Sommelier con la stessa composizione. Prove: `wi019b_dizionario.sql` 7/7, test del frontend (interprete, scheda, ricerca,
contesto). **QA nel browser: vedi «Non provato».**

## C — Sommelier economia-v1: consenso e costo

- Due interruttori **separati e spenti per difetto** nel pannello: «Includi informazioni di mercato» e «Condividi il mio costo di acquisto» (il secondo solo con il consenso
  alla Cantina e con il primo acceso); in memoria, azzerati al cambio di contesto, alla revoca, alla chiusura del pannello e alla nuova conversazione. Il browser invia solo
  booleani `true`; il server decide e calcola (CLAUDE.md: il frontend non è un confine di fiducia).
- **Gateway chiuso = nessuna quota economica consumata:** la quota della porta economica (`rate_limit_consume('prezzi-valutazione', …)`) si consuma solo **dopo** la
  prenotazione del budget AI (`dopoPrenotazione` in `_shared/ai-gate.ts`).
- **Consenso ritirato:** gli scambi nati con il costo nel contesto sono marcati (`con_costo`) e **non tornano al modello**; la cronologia che l'utente vede non cambia (nessuna
  cancellazione retroattiva, non promessa). Il tetto di righe si applica dopo l'esclusione.
- Prova a due stadi con osservazioni **sintetiche** su uno stack effimero dedicato e fornitore simulato: uscita vera della porta del database → codice vero del server.

- **Ritenzione:** le righe nate con il costo e già scadute si tolgono alla scrittura successiva dello stesso proprietario (caso 12 di `wi019c`); le altre righe restano come da decisione dell'11 agosto (nessuna cancellazione fisica nel v0). **Residuo:** una conversazione abbandonata senza altre scritture non viene toccata.
- **Ordine di rilascio:** migration, **poi** Edge Function, **poi** `AI_ENABLED` (mai il contrario: una Edge nuova su un database senza la migration risponde 503; una Edge vecchia su un database nuovo funziona, perché i parametri nuovi hanno un valore di default). Finché l'Edge non è aggiornata gli scambi con costo non sono marcati; con `AI_ENABLED` assente non esistono.
- Le scelte di mercato sono **legate al contesto** per cui sono state fatte: un contesto diverso (anche vino → altro vino) le rende inerti nello stesso render, senza attendere un effetto; chiusura del pannello e cambio di utente le spengono.

Prove: `wi019c_storico_costo.sql` 19 righe, 0 non superate; `sommelier-edge.test.ts` 138 (RED misurato per mutazione: 10 fallimenti contro il codice precedente); test del frontend.

## D — Controllo di assenza

Percorso esterno raccomandato (Healthchecks.io Hobbyist, segnale solo a esito verde) e alternativa, costi, dati, spegnimento e simulazione del contratto: vedi
[`WI_EXECUTION_19_ABSENCE_CONTROL.md`](WI_EXECUTION_19_ABSENCE_CONTROL.md). Nessun account creato, nessuna credenziale, nessuna email reale.

## E — Prestazioni del filtro per vitigno (catalogo sintetico, banco locale)

Misura prima della correzione (`wi019e`, 14% dei vini con composizione, distribuzione sbilanciata): «solo Nebbiolo» 6,4 s, «Sangiovese + annata 2013» **51 s**, «Sangiovese + toscana + chianti» **75 s** a 200.000 vini;
in una transazione lunga la memoria cresceva fino a far uccidere il processo (OOM sul banco). Causa: la vitalità (0,3-0,5 ms a rivendicazione, `grapes_valid` apre una
sotto-transazione) era valutata per tutte le composizioni, e poi per tutti i candidati.

Dopo la correzione (migration `20261224130000`), ms, tetto 15 righe, **tutte le risposte esatte** (verità calcolata indipendentemente; per il combinato ogni riga restituita è riverificata):

| Caso | 50k | 100k | 200k |
|---|---:|---:|---:|
| solo Nebbiolo (frequente) | 41 | 56 | 94 |
| sinonimo «Spanna» | 40 | 58 | 90 |
| solo Sangiovese (~19% dei vini) | 46 | 81 | 149 |
| vitigno raro (Raboso) / assente dal dizionario | 3 | 5 | 9 |
| Sangiovese + annata 2013 | 15 | 28 | 54 |
| Cabernet Sauvignon + 2013 + 1500 + rosso + italia | 41 | 63 | 109 |
| Nebbiolo + rosso | 42 | 62 | 116 |
| Merlot + rosso + italia | 32 | 46 | 83 |
| Nebbiolo + denominazione «barolo» | 49 | 83 | 157 |
| Sangiovese + toscana + parola «chianti» (caso peggiore) | 75 | 128 | 218 |
| Chardonnay + non millesimato | 6 | 9 | 16 |
| riferimento senza vitigno: annata + formato + rosso + italia | 145 | 257 | 512 |

Percorso del piano: candidati dall'indice GIN (una volta) → ordinamento per `search_key` → verifica della vitalità riga per riga **fino alla quindicesima riga viva**. I percorsi
senza vitigno non sono toccati (`wi014b` rieseguita: stessi tempi). Limite noto: se i candidati fossero tutti morti la verifica li percorre tutti (ordine di grandezza
0,4 ms × candidati); è il costo atteso di un catalogo con molte composizioni ritirate e non un caso del catalogo di oggi, che è vuoto.

Esattezza e significato identico: `wi018b` (21 casi, uno nuovo per la forma «vitigno + vincolo + parole»), `wi014a`, `wi019a/b/c`, `12zy`, `12zs`: nessun fallimento.
La misura non è su dati reali: è su un catalogo sintetico, con una macchina di sviluppo.

## F — Release e stato

Vedi `CHANGES.log` e il resoconto finale. Residui classificati sotto.

## Revisioni indipendenti (agenti in sola lettura, nessuna esecuzione)

| Revisore | Esito | Applicato |
|---|---|---|
| sicurezza/privacy (C, D, E, frontend) | nessun critico o alto; 3 medi, 8 bassi | ordine di rilascio dichiarato; ritenzione delle righe con costo; `REINDEX` se cambia il normalizzatore; revoche anche a `catalog_loader`/`catalog_curator`; reset dei mercati alla chiusura; testo del contesto vino; test del segnale che intercetta le uscite; documento dell'assenza allineato (formato dell'uscita, intestazioni, «in attesa» non avvisa) |
| correttezza (migration E, interfaccia, assenza) | significato della ricerca **identico** (nessuna riga entra o esce); 1 medio, 5 bassi | scelte di mercato legate al contesto (finestra vino → vino); ramo morto della forma «solo parole» rimosso; `avvisiNelTempo` normalizza l'intervallo; test su zero segnali e confini |

Non applicati (dichiarati): `dopoPrenotazione` non riceve il segnale di annullamento del client (la lettura economica dura al più 4 s + 3 s: la quota resta consumata, è voluto e coerente); `create index` non è `concurrently` (la migration gira in transazione; il catalogo è vuoto); verifica di vitalità su tutti i candidati nel caso peggiore (costo 0,4 ms × candidati, monitorare dopo la prima popolazione).

### Non provato (dichiarato)
- QA nel **browser** (desktop, 375 px, WebKit) dei percorsi cambiati: non eseguita in questa sessione contro lo stack isolato (la suite E2E in CI la esegue sul merge).
- Un segnale **reale** del controllo di assenza non è mai stato inviato; un servizio Railway reale per il primo worker non esiste; nessun fornitore AI reale è stato chiamato.
- RED misurato: non per `wi019c` (RED per costruzione) né per i casi 20/21 di `wi018b` (guardia di equivalenza: il comportamento è lo stesso di prima per progetto).

### Residui noti, non bloccanti
- Test dell'interfaccia del curatore sulla sostituzione/conflitto coperto solo in parte; le due ambiguità `prezzi_soggetto_riferimenti` (non collegato vs non sostenuto) e «solo la prima comparsa dell'impronta» restano come in WI-EXECUTION-18.
- La validazione dei tipi booleani lato server accetta solo `true`: altri valori sono rifiutati o ignorati secondo il contratto di WI-EXECUTION-18 F.
- Il controllo di assenza esterno ha, sul piano gratuito, un solo avviso per episodio: l'escalation è delegata alle regole del telefono del founder.

## Matrice di prontezza

| Livello | Stato | Cosa serve per il prossimo livello |
|---|---|---|
| **BUILD READY** | **sì**: codice, migration, test, documenti; il rilascio avviene con la CI sull'esatta testa | verificare ledger 199 e funzione Edge dopo il merge |
| **DATA READY** | **non eseguito** | decisioni del founder su fonti/licenze/finestra (`WI_EXECUTION_17_LIVING_CATALOG.md` §8) e ripresa della procedura 00–05; strumenti già pronti |
| **OPERATIONAL READY** | **no** | sequenza del primo worker (9 passi) e controllo di assenza acceso e provato **prima** di dichiarare «sorvegliato» |

### Operazioni riservate al founder, in una sequenza
1. Decidere DATA READY (fonti, licenza, finestra) o rinviare.
2. Scegliere il controllo di assenza: creare l'account del fornitore con un'email dedicata, inserire lui l'URL segreto del segnale nel runner (Railway cron) e provare l'assenza.
3. Autorizzare il servizio Railway del Data Quality e il costo (≈ 1 USD/mese), accettare per iscritto l'isolamento minore, creare il login e inserire lui `VINEA_AGENT_DATABASE_URL` e `VINEA_DB_CA_PEM`.
4. Eseguire `verifica-ambiente.mjs` («pronto»), accendere l'agente, primo giro `--max 1`, cron, e per ultima `VINEA_WORKER_ENABLED=true`.

Nessun passo è un comando di Git o di Supabase: sono credenziali, costi, decisioni di prodotto e fornitori, riservati dal CLAUDE.md.
