# WI-EXECUTION-12 / 12B — catalogo canonico multi-fonte e codici a barre

Stato: sul ramo `claude/wi-execution-12-catalogo-multifonte` (candidato 2, contiene il candidato 1 `claude/wi-execution-12-integrazione`).
**Non mergiato, non distribuito, nessuna migration in Production, nessun dato reale.** Ledger atteso dopo il merge: 180 (170 in Production + 8 del candidato 1 + 2 di questo ramo).

## Che cosa è stato costruito

Un solo catalogo canonico (`catalog.wines`), indipendente da una fonte specifica. Una fonte non è più un'identità: è una prova.

| Elemento | Dove | Note |
| --- | --- | --- |
| Identificativi esterni con schema | `catalog.external_identifiers` (`scheme` = `source_record`, `gtin`, …) | append-only; la revoca è definitiva; annata e formato devono appartenere allo stesso vino |
| Regole di ingresso per fonte | `catalog.source_ingest_rules` | bozza → approvata; **LWIN è escluso** (`source_has_own_path`): ha la propria promozione con impronta |
| Porte del curatore | `source_rule_register/approve`, `source_wine_preview` (nessuna scrittura), `source_wine_resolve` (create / link), `source_revoke`, `gtin_link`, `gtin_unlink` | tutte `SECURITY DEFINER`, `search_path = ''`, attore identificato, evento registrato, EXECUTE solo al curatore |
| Lettura dei codici | `public.vini_per_codice(text)` | solo `authenticated`; interruttore della proiezione spento = nessuna riga; limite 40/min per utente; max 20 righe |
| Porta del client | `lib/barcode/porta-catalogo.ts` | adatta la RPC a `PortaCodici`; errori e 429 non sono risultati |

Migration (file `supabase/migrations/`): `20261215120000_…_e_identita_multifonte.sql` (non distribuita, corretta sul posto con il consenso del mandato) e `20261215130000_…_f_codici_a_barre.sql`.

## Semantica da non perdere

- **Staging ≠ idoneo.** Un record di fonte entra in staging; diventa identità solo con regola approvata, fonte autorizzata, record non ritirato e coerenza produttore/nome. Nessuna fusione automatica per nome: lo stesso produttore e lo stesso nome vanno alla curatela come possibile doppione; omonimi di produttori diversi restano distinti.
- **GTIN ≠ chiave di un'annata.** Lo stesso codice può avere più associazioni (annate, formati, confezioni). `vini_per_codice` le restituisce tutte, verificate per prime; la scelta è dell'utente. Un'associazione solo dichiarata è mostrata come «indicata da un utente, non verificata».
- **`gtin_link` è una dichiarazione del curatore con nota ed evidenza, non un ingresso di fonte**: richiede la fonte autorizzata ma non una regola di ingresso approvata (decisione documentata; la revisione indipendente l'ha segnalata come P2). Compare agli utenti solo con l'interruttore acceso e su identità visibili.
- **Revoca di una fonte** (`source_revoke`): revoca i suoi identificativi (righe e prove restano), supera le sue `attribute_claims` (la scheda non le mostra più come verificate), ritira dalla pubblicazione le identità native che non hanno più un identificativo di **record** attivo (un GTIN di un'altra fonte non ne sostiene l'identità), chiude regola e import. I dati personali degli utenti non si toccano. Gli eventi storici restano.
- **Visibilità pubblica** = identità attiva e (promossa da una fonte ancora autorizzata oppure nativa con `native_published_at`), produttore attivo/finale. Stessa regola per la ricerca canonica e per i codici.

## LWIN: compatibilità e impronta

- Impronta della logica di promozione `lwin-conservative-v1` **invariata**: `64e038526a78f44070a54498fd0ff607` (griglia `wi008a` 39/39 sul ramo). Digest del candidato storico `b352be426a3a32762fb7fa5140b7ee88` (banco storico `47547262825`): **non** automaticamente valido per il nuovo candidato, perché i file di migration sono cambiati; va rivalidato prima di qualunque DATA READY.
- Nessuna regola di Production toccata, nessuna promozione rifatta, nessuna fonte reale nuova (ELID, BC Liquor, TTB non autorizzate né scaricate), nessun LWIN inventato.

## Consumer verificati con identità non LWIN (dati sintetici)

| Consumer | Esito | Prova |
| --- | --- | --- |
| Ricerca canonica e scheda | funziona | `wi012e` 18, 27 |
| Codici a barre | funziona | `wi012f` 27/27, e2e `barcode-identificazione` |
| Curatela (fusione, doppioni) | funziona | `wi012e` 11, 19 |
| Data Quality | la scansione vede l'identità nativa (anomalia «produttori senza paese») e il ciclo completa | sonda locale `brain.quality_cycle` |
| Living Catalog (doppioni, qualità) | funziona | `wi011` 57/57, `wi011b` 20/20 |
| Cantina, Marketplace | non leggono `catalog.*` (usano `public.wines`): nessuna dipendenza dal LWIN; il wizard precompila solo i campi, non collega | e2e `ricerca-canonica`, `barcode-identificazione` |
| Sommelier | legge solo dalla porta di sola lettura della ricerca canonica | `wi008d` (non rieseguita in locale in questo mandato; gira nel gate CI) |

## Codici a barre nel prodotto

Percorso: digitare o leggere → validare il GTIN (cifra di controllo, zeri iniziali, UPC-A/EAN-13/GTIN-14 → chiave a 14 cifre) → cercare (`vini_per_codice`) → elenco di candidati → l'utente conferma («È questo») → completare annata/formato/geografia → salvare con il writer di sempre. Un codice assente o non valido lascia proseguire a mano o con l'etichetta. Nessuna associazione automatica su un risultato incerto, nessuna scrittura al catalogo dal wizard, nessun servizio esterno.

**Fotocamera.** `BarcodeDetector` è usato solo se il browser lo espone. Nello stack di prova (Playwright Chromium su Windows, WebKit) **non è disponibile**: lì si è provato il ripiego manuale; la logica immagine → ricerca → conferma è provata con un rilevatore **simulato** (dichiarato tale nel test). **Una lettura con una fotocamera reale non è stata provata.**

## Prove

DB (stack pulito, 180 migration): `wi012e` 37/37 · concorrenza a due connessioni 14/14 (RED 7/12 senza il blocco per nome) · `wi012f` 27/27 · `12zs` 153/153 · `12zy` 246/246 · `12zu` 34/34 · `12zv` 34/34 · `wi008a` 39/39 · `wi007b` 30/30 · `wi011` 57/57 · `wi011b` 20/20 · `wi012c` 16/16 · `12zzzb` 16/16 · `wi016f` 25/25.
Frontend: unit 4613, typecheck, lint (solo avvisi preesistenti), build. Browser (desktop, Chromium 375 px, WebKit): `barcode-identificazione` 8/8 per progetto, `scambio-cantina` 5–6/progetto, regressione `ricerca-canonica`/`ricerca-vini`/`geografia-internazionale`/`catalogo-ciclo-vita` 30/30 su desktop.

## Esito della revisione indipendente (sola lettura)

Sicurezza DB: nessun P0/P1, sette P2. Corretti: LWIN senza regole di fonte, approvazione solo per fonte autorizzata, revoca che conta solo gli identificativi di record, GTIN su record ritirato rifiutato, codice troppo lungo senza costo. Lasciati e dichiarati: `gtin_link` senza regola di ingresso (sopra); revoca dei privilegi su tabelle/viste nuove solo da `public, anon, authenticated` (nessun `grant usage on schema catalog` a `service_role`, impatto nullo); `status` del record non controllato (il vocabolario `Live` è di LWIN).
Codice: corrette le risposte superate nella ricerca per codice, il formato 187 ml, l'ordine numerico, l'accessibilità (nome del pulsante, input file fuori dal tab, azzeramento del file) e la fixture e2e (cancella solo le proprie righe). Aperto: candidato di sola confezione senza messaggio dedicato; il 429 reale non è provato in browser (solo test unitario).

## Limiti dichiarati

Nessun dato reale, nessuna popolazione, nessuna proiezione accesa in Production. Il candidato non è «operativo con dati reali».

## WI-EXECUTION-13 — revoca sequenziale di più fonti e ammissibilità alla lettura

**Difetto** (dedotto dal codice, poi riprodotto con fonti sintetiche, `wi012e` casi 38, 40 e 42 rossi prima della correzione):
`source_revoke` ritirava dalla pubblicazione solo le identità in cui la fonte revocata *in quel momento* aveva un identificativo
`created`, e contava gli identificativi attivi per `wine_id`. Conseguenze: se A crea e B collega, revocata A l'identità resta
pubblicata (giusto), revocata B non veniva più intercettata e restava pubblicata senza fonte valida; dopo una fusione, gli
identificativi della fonte confluita restavano sul vino confluito e l'identità vigente veniva ritirata **troppo presto**.

**Regola attuale** (migration `20261216100000`, nuova: E ed F restano congelate). Candidate: le identità *vigenti* (`wine_effective`) su cui
la fonte revocata aveva un identificativo attivo, di qualsiasi tipo. Si ritira dalla pubblicazione una candidata nativa, attiva e
pubblicata che sia *nata da una fonte* (ha un identificativo `created` sul proprio `wine_id`) e non abbia più alcun identificativo
di **record** attivo, di una fonte ancora autorizzata, su sé o sulle identità confluite in lei. Quindi: un vino creato a mano e
pubblicato per altra via non si ritira mai per una revoca; non si cancella nulla (bottiglie, righe, eventi); la coda
`source_revocation_review` segue la stessa regola. Decisioni del revisore indipendente (nessun P0/P1; i P2 sono corretti): le identità toccate si leggono prima della revoca, contano solo identificativi di **record** (perdere un GTIN non cambia il sostegno) e i vini candidati sono bloccati `for update` in ordine di id dopo la riga della fonte, quindi collegamenti e fusioni concorrenti sono riletti dopo il blocco (ragionato, **non provato con connessioni concorrenti**); il sostegno si calcola in una sola passata, senza scansione per vino. Un record ritirato dalla fonte conta ancora come sostegno della *pubblicazione* (la pubblicazione è una decisione di curatela, si ritira solo con la revoca dell'autorizzazione) ma non è un risultato della lettura dei codici: asimmetria voluta. Se un vino creato da una fonte assorbe uno scritto a mano e pubblicato dal curatore, la revoca della fonte lo ritira (fail-closed, resta nella coda di riesame e il curatore può ripubblicarlo). Limite noto: se un vino nativo indipendente assorbe, per fusione, un'identità
nata da una fonte, resta pubblicato anche a fonti revocate (la sua pubblicazione non dipende da esse).

**Lettura dei codici** (`public.vini_per_codice`): oltre a fonte autorizzata, associazione attiva e identità visibile, un'associazione
ancorata a un record di fonte non è un risultato se la fonte ha *ritirato* il record (`removed_from_source_at`, lo stesso criterio per cui
l'anteprima di scrittura risponde `record_removed`). Tre stati distinti: **record ritirato** (associazione ancora attiva, non risultato,
torna se il record ricompare), **fonte revocata** (associazioni revocate con motivo e autore), **associazione ritirata dal curatore**
(`gtin_unlink`). Un GTIN dichiarato dal curatore senza record non dipende dai record della fonte (`wi012f` 28–32).

**Governance dichiarata.** (1) Il collegamento manuale di un GTIN da parte del curatore non richiede una regola di ingresso: richiede fonte
autorizzata, prova, nota, esecutore identificato ed evento; **non si estende** a importatori o agenti autonomi, e non esiste
approvazione automatica. (2) La migration `20261215120000` era stata pubblicata sul ramo con un delimitatore SQL invalido (commit WIP
`0c184ab`) e corretta *sul posto* nei commit successivi, in violazione del congelamento di CLAUDE.md; non è mai stata applicata a
nessun ambiente persistente (ledger Production a `20261211120000`, un solo branch Supabase `main`, nessuna PR né Preview prima del
rilascio). Si conserva la sola versione corretta e collaudata; l'eccezione **non** si estende ad altre migration e da qui in poi il file
è congelato (le correzioni vanno in migration nuove, come questa).
