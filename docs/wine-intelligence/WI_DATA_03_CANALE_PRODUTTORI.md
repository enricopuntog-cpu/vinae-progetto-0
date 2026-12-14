# WI-DATA-03 — Canale di acquisizione dei produttori

Stato: **completo fino al banco locale**. Nessuna scrittura in Production, nessuna fonte reale acquisita, nessuna migration.
Una correzione del database (§5, gradazione) è **solo locale** e va rilasciata come migration prima di qualsiasi dato reale in Production (§9).

Il file di una cantina entra nel percorso di acquisizione già esistente (snapshot → validazione → staging → proposte →
curatela). Un produttore nuovo richiede un **profilo** (configurazione), non codice.

## 1. Che cosa non fa

- **Non scrive in Production.** `stage` accetta solo un database su loopback senza utenti reali. Portare in Production dati di un
  produttore è un passo separato, non esistente oggi, che richiede un'autorizzazione esplicita.
- Non registra e non autorizza fonti, non approva regole, non pubblica e non promuove.
- La licenza scritta nel profilo non prova alcun diritto: servono la liberatoria approvata e la fonte registrata da una persona.

## 2. File accettati

| Forma | Note |
|---|---|
| CSV con virgola o punto e virgola | BOM, CRLF o LF, celle fra virgolette, decimali con la virgola |
| «CSV UTF-8» di Excel | percorso consigliato per un CSV |
| CSV normale di Excel (Windows-1252) | rifiutato (`not_utf8`) finché non si dichiara `--encoding windows-1252` |
| XLSX a **un** foglio | più fogli: `xlsx_multiple_sheets` |

Il separatore si determina dall'intestazione (quello con cui compaiono le colonne obbligatorie). Se vale per entrambi il file si
ferma (`ambiguous_delimiter`) e va dichiarato con `--delimiter virgola|puntoevirgola`. Verificato con file salvati da Microsoft
Excel (XLSX, CSV UTF-8, CSV normale) con dati sintetici.

## 3. Colonne

Obbligatorie: `record_ref` (codice stabile della riga), `producer_name`, `wine_name`.
Facoltative: `lwin7`, `country`, `region`, `sub_region`, `appellation`, `colour`, `type`, `sub_type`, `designation`,
`vintage_year`, `non_vintage`, `volume_ml` (o `cl`/`l` con `volume_unit`), `alcohol_pct`, `grapes`, `gtin`.

- `grapes`: `Nome[:percentuale];Nome[:percentuale]`. In un file con `;` la cella va fra virgolette (Excel lo fa da sé).
- `alcohol_pct`: 0,5–25; accetta `13,5`, `13.5 %`, `14% vol`. Senza annata (o «non millesimato») è escluso.
- Lo stesso `record_ref` su due righe con contenuto diverso: la seconda è scartata e **gradazione e vitigni della prima non entrano**.
- Un'annata scritta ma illeggibile esclude gradazione e vitigni di quella riga: non diventano del vino in generale.
- **`gtin`**: una riga con codice a barre è un *prodotto commerciale* e **non genera alcuna proposta di vino**. Il comando lo
  segnala (`avvisi: righe_con_codice_a_barre_senza_proposta`). Di norma la colonna non va in `authorized_columns`.
- Non si acquisiscono foto, PDF, testi descrittivi, prezzi.

Intestazioni diverse (anche italiane) si riconducono al contratto con `column_map` nel profilo.

## 4. Autorizzazione (tre porte indipendenti)

1. **Profilo completo**: `code` (`PARTNER-…`), `name`, `license`, `attribution`, `producer_names`, `authorized_columns`,
   `release { document, sha256, signed_on, approved_by, approved_on, expires_on }`. Le colonne fuori perimetro non si leggono; un
   produttore diverso è scartato.
2. **Liberatoria**: il documento deve esistere accanto al profilo, con l'impronta dichiarata, non scaduto (controllo anche allo
   staging).
3. **Fonte nel database**: `catalog.sources` con lo stesso codice, `authorized`, stessa licenza e attribuzione. La inserisce una
   persona:

```sql
insert into catalog.sources (code, name, authorization_status, trust_tier, license, attribution_text)
values ('PARTNER-XXX', '…', 'authorized', 3, '<licenza del profilo>', '<attribuzione del profilo>');
```

Profilo, liberatoria e file del produttore stanno **fuori dal repository** (il comando li rifiuta se sono dentro).

## 5. Uso operativo

```powershell
bun tools/wine-catalog/acquire.mjs fetch partner --file <consegna> --profile <profilo.json> --root <cartella-privata> --catalog-date <AAAA-MM-GG>
```

`--catalog-date` è la data del catalogo **dichiarata dal produttore** (non quella di ricezione né di acquisizione). Serve a ordinare le
consegne (§6). Se il produttore non la dichiara si omette: dalla seconda consegna lo staging chiederà una decisione.

Aggiungere `--complete` solo se il produttore dichiara che il file è il catalogo completo. L'uscita riporta riconciliazione
(accettate, scartate con riga e codice), idoneità e la cartella dello snapshot.

```powershell
bun tools/wine-catalog/acquire.mjs inspect <snapshot>
```

```powershell
$env:VINEA_STAGING_DB_URL = "<URL del banco locale>"
```

```powershell
bun tools/wine-catalog/acquire.mjs stage <snapshot>
```

Poi, sul banco (porte esistenti):

```sql
select catalog.source_rule_register('PARTNER-XXX', 'v1', 'catalogo del produttore', '<attore>');
select catalog.source_rule_approve('PARTNER-XXX', 'v1', '<attore>');
select catalog.source_proposals_reexamine('PARTNER-XXX', 200, '<attore>');
select catalog.source_proposals_generate('PARTNER-XXX', 100, 0, '<attore>');
```

Il curatore decide ogni proposta (`catalogo_admin_proposta_decidi`):

- primo vino di una cantina: `crea`; i successivi: `crea` con `{"produttore_id": …}`;
- **altra annata dello stesso vino: `collega`** con `{"wine_id": …}`;
- il colore del file non entra da sé nella proposta: si indica nella decisione (`"colore": "Red" | "White" | "Rose"`, il
  vocabolario usato dalla ricerca).

Vitigni e gradazione nascono come proposte e si accettano una a una.

### Gradazione

Il generatore non crea rivendicazioni di gradazione. Sul **solo banco locale** servono due file, in quest'ordine. Il primo
(`partner-sostegno-gradazione.sql`, una volta per banco) corregge la lettura: una gradazione nata da un record di fonte si mostra
solo finché quel record la dichiara ancora. Il secondo (`partner-gradazione.sql`) propone, e **si rifiuta di girare senza il primo**.
Entrambi rifiutano un database con utenti reali.

```powershell
docker cp tools/wine-catalog/partner-sostegno-gradazione.sql <contenitore-db>:/tmp/s.sql
```

```powershell
docker exec <contenitore-db> psql -U postgres -d postgres -f /tmp/s.sql
```

```powershell
docker cp tools/wine-catalog/partner-gradazione.sql <contenitore-db>:/tmp/g.sql
```

```powershell
docker exec <contenitore-db> psql -U postgres -d postgres -v codice=PARTNER-XXX -v attore=<nome> -f /tmp/g.sql
```

Regole della correzione, verificate sul banco:

| Caso | Che cosa si legge |
|---|---|
| Il produttore corregge il valore | il vecchio **non** si legge più; il nuovo nasce `proposed` e compare solo dopo la curatela; il vecchio resta nello storico (`superseded` quando si accetta il nuovo) |
| Record dello stesso vino e annata con valori discordi (formati, o nomi diversi collegati allo stesso vino) | nessun valore leggibile e nessuna proposta: l'elenco chiede di sentire il produttore |
| Valore respinto dal curatore | la stessa fonte non lo ripropone |
| Codice riga riusato per un altro vino | non sostiene più il vino di prima |
| Record ritirato o fonte revocata | nessun valore di quella fonte |
| Un'altra fonte autorizzata ha una gradazione accettata | resta leggibile; il file **non** propone di scavalcarla (decide il curatore) |

Il file va rieseguito dopo ogni aggiornamento: propone i valori nuovi ed elenca le rivendicazioni non più sostenute (quelle ancora
`proposed` vanno rifiutate).

## 6. Aggiornamenti, ritiri, revoca (osservato sul banco)

| Caso | Effetto |
|---|---|
| Stesso file di nuovo (ultima consegna applicata) | stesso snapshot; staging `skipped` |
| Consegna precedente rimessa in staging (A → B → A) | **rifiutata** (uscita 2, `ordine_consegne`), nulla cambia |
| Due staging insieme | il secondo si ferma («già in corso»); riprovare |
| Staging interrotto | `--takeover` abbandona il tentativo senza battito e riapplica |
| Consegna parziale (difetto) | aggiorna e aggiunge; **nessun ritiro** |
| `--complete` con anche una riga scartata | declassata a parziale: nessun ritiro |
| `--complete` senza scarti | le righe assenti sono ritirate; le loro rivendicazioni sono superate al riesame; l'identità del vino resta |
| Ritiro oltre il 20 % | rifiutato senza `--allow-mass-removal` |
| Composizione cambiata | quella vecchia smette subito di comparire; la nuova compare dopo l'accettazione |
| Gradazione cambiata | quella vecchia smette di comparire; la nuova compare dopo l'accettazione (§5) |
| `catalog.source_revoke` | rivendicazioni superate, identificativi revocati, vini nati dalla fonte ritirati dalla pubblicazione, staging rifiutato |

### Ordine delle consegne

Lo staging confronta la consegna con le consegne già applicate della stessa fonte, lette dal database (`import_runs.counts`, chiave
`partner_delivery`): non usa la data di acquisizione locale. Si ferma quando l'ordine non è dimostrabile:

| `cause` | Significato |
|---|---|
| `data_catalogo_assente` / `consegna_precedente_senza_data` | manca una delle due date dichiarate |
| `data_catalogo_precedente` | più vecchia della più recente mai applicata |
| `stessa_data_contenuto_diverso` | due contenuti con la stessa data |
| `contenuto_gia_superato` | stesse righe di una consegna già sostituita |
| `record_tornano_a_valori_precedenti` | almeno un record tornerebbe a un contenuto che aveva già lasciato (anche con data nuova) |
| `record_ritirati_che_ricompaiono` | un record ritirato ricompare identico: può essere un file vecchio ritoccato |

**Ripristino intenzionale.** È diverso da un'importazione: si ripete lo `stage` indicando la consegna che si sta scavalcando (la dà
il rifiuto, in `consegna_corrente.id`) e il motivo. Decisione e motivo restano registrati sull'import. Lo stesso comando, dopo
un'altra consegna, non vale più.

```powershell
bun tools/wine-catalog/acquire.mjs stage <snapshot> --confirm-over <id-consegna-corrente> --reason "<motivo>"
```

Limiti: il controllo vive nel comando `stage`, non in una funzione del database (scrivere con SQL diretto lo aggira: è riservato al
banco locale); la data dichiarata è quella che l'operatore riporta, non è firmata; per togliere singoli vini serve un file completo
che non li contiene; una composizione senza annata («non millesimato») vale per il vino.

Altri limiti dichiarati (rilievi della revisione indipendente, non bloccanti):

- le difese per impronta non vedono un file vecchio se nel frattempo cambiano le impronte (colonne autorizzate, `column_map`, testo
  della licenza, versione del normalizzatore): resta solo la data dichiarata;
- la conferma è legata alla consegna corrente, non allo snapshot, e vale per tutti i motivi insieme;
- il manifest dello snapshot è protetto solo dalla propria impronta: l'autorizzazione vera è la fonte nel database;
- `--complete` vale per tutta la fonte anche se il profilo elenca più produttori;
- due codici `PARTNER-` per lo stesso produttore spezzano la storia delle consegne e sembrano due fonti indipendenti.
- una riga con «non millesimato» e un'annata con cifre illeggibili entra come non millesimata, senza gradazione né vitigni;
- un record col nome canonico del vino conta come suo anche senza una decisione del curatore;
- un vino ritirato che il produttore reinserisce identico richiede `--confirm-over`, anche in un catalogo più recente.

## 7. Attribuzione mostrata (solo `frontend-next`)

| Dove | Fonte e licenza | Attribuzione | Indirizzo della licenza |
|---|---|---|---|
| Scheda del vino di catalogo | sì | sì | solo se scritto nel testo di attribuzione |
| Dati documentati e composizione | sì, per dato | sì | non mostrato come collegamento |
| Risultati di ricerca | sì (attribuzione, altrimenti fonte e licenza) | sì | non mostrato come collegamento |
| Sommelier (percorso candidati) | — | passata al modello con l'istruzione di citarla: **non garantita** | — |

La citazione della fonte da parte del Sommelier è un **prerequisito dell'attivazione AI** (non attivata).

Il testo di attribuzione LWIN nel database contiene già credito, licenza, indirizzo e nota di modifica. Nessuna omissione tecnica
indispensabile è stata trovata, quindi nessuna modifica al frontend o alle Edge Functions. **La formulazione resta da validare
con LEG**; proiezione pubblica e AI restano spente.

## 8. Pannello amministrativo (provato sul banco locale, `/admin/catalogo`)

Eseguito dal pannello, con una consegna sintetica di tre righe: vedere le proposte; creare un vino; collegare la seconda annata allo
stesso vino; creare un secondo vino dello stesso produttore; accettare e rifiutare rivendicazioni; sostituire una gradazione;
leggere fonte e record sulla scheda della rivendicazione.

Si fa **solo con SQL**: registrare la fonte, registrare e approvare la regola, generare e riesaminare le proposte, proporre la
gradazione.

Limiti osservati (pannello non modificato):

- l'identificativo del **produttore** non è mostrato: per il secondo vino di una cantina va letto da `catalog.producers`;
- le proposte non hanno il campo **colore**;
- «Mostra provenienza» riguarda la ricerca: per una rivendicazione da file dice «proposta inserita a mano» (fonte e record sono nel
  testo della scheda);
- una gradazione che la fonte non dichiara più compare ancora come `accepted` / «attuale» per l'amministratore, anche se non è più
  leggibile nella scheda del vino.

## 9. Gate di rilascio

Prima che un dato di un produttore possa raggiungere Production servono, con un mandato proprio:

1. una **migration con marca temporale nuova** che porti il contenuto di `partner-sostegno-gradazione.sql` (funzioni e condizione
   nella porta `private.vino_canonico_documentazione`), con griglia e gate DB; nella stessa vanno coperti i lettori interni che
   oggi mostrano ancora il valore superato (`catalog.research_context` → `accettata`, `valore_attuale` del pannello) e un indice
   per il controllo di sostegno (oggi scorre i record della fonte a ogni lettura della scheda);
2. la decisione sul percorso verso Production (oggi non esiste) e la relativa autorizzazione.

Fino ad allora la funzione è bloccata nel perimetro locale: nessuna fonte Partner è registrata in Production.

## 10. Verifiche

- `node --test tools/wine-catalog/test/*.test.mjs`: 334 test, 324 superati, 0 falliti, 10 saltati.
- `bun tools/wine-catalog/test/pg-partner.mjs` sul banco locale reale (199 migration, dati sintetici, banco appena azzerato):
  33/33. Il difetto della gradazione è stato riprodotto prima di applicare la correzione.
- Revisione indipendente in sola lettura (Opus, effort alto): favorevole con condizioni; le quattro condizioni sono corrette con
  prove rosse e verdi. La prova crea fonti e vini e non li toglie: banco usa e getta.
- Nessun file sotto `supabase/` cambia: procedura di promozione LWIN e Production invariate. In `lib/xlsx-stream.mjs` c'è la sola
  aggiunta di `countXlsxSheets`.
