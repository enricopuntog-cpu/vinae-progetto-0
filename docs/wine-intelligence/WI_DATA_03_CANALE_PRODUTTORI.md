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

## 4. Autorizzazione (quattro porte indipendenti)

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

4. **Autorizzazione tecnica dell'import** (WI-PARTNER-RELEASE-01): distinta da quella legale. Senza di essa il database non apre né chiude
   alcun tentativo sulla fonte, nemmeno con la fonte `authorized`. La emette il curatore con motivo ed esecutore, per al massimo 90 giorni;
   l'ultimo evento decide; la revoca (tecnica, o legale della fonte) la spegne subito:

```powershell
bun tools/wine-catalog/acquire.mjs import-authorize PARTNER-XXX --until 2026-12-31T00:00:00Z --reason "<motivo>" --actor "<chi decide>"
```

```powershell
bun tools/wine-catalog/acquire.mjs import-revoke PARTNER-XXX --reason "<motivo>" --actor "<chi decide>"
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

Il generatore non crea rivendicazioni di gradazione. La **lettura** corretta (una gradazione nata da un record di fonte si mostra solo
finché quel record la dichiara ancora) è ora nel database, nella migration `20261225100000_wi_partner_release_01_a_sostegno_gradazione.sql`:
scheda del vino, dati documentati del vino collegato, pannello amministrativo (`catalogo_admin_vino`, nuovo campo `corrente`),
`catalogo_admin_code` e contesto di Wine Research (`catalog.research_context`) usano la stessa condizione. Il valore non più sostenuto
resta nello storico, non è corrente. Il sostegno di un'altra fonte indipendente e autorizzata resta valido; formati o record discordi
non sostengono nessun valore. Un record sostiene un vino solo se è quello che il curatore ha deciso (identità dell'identificativo di fonte,
con il nome della proposta se c'è): il solo nome uguale non basta. Il controllo usa gli indici già presenti
(`external_identifiers_source_record_active_key`, `source_records_source_id_external_id_key`, `external_identifiers_wine_idx`).

Sul banco resta un solo file, `partner-gradazione.sql` (ruolo curatore, `-v codice=… -v attore=…`): propone i valori nuovi ed elenca quelli
non più sostenuti; **si rifiuta di girare** se la migration non è installata. Rifiuta un database con utenti reali.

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

La decisione è del **database**, nella porta di chiusura `catalog.partner_import_finish` (unica via di chiusura per le fonti `PARTNER-…`;
`finish_import_run` resta per le altre fonti). La porta ricalcola dallo staging di quel tentativo l'impronta di contenuto e i produttori
(non si fida del riepilogo del chiamante), li confronta con le consegne già applicate della stessa fonte (`import_runs.counts`, chiave
`partner_delivery`, scritta solo dalla porta) e rifiuta con codice `VD001` e un dettaglio in JSON quando l'ordine non è dimostrabile.
Un trigger sulle tabelle di fonte e sui tentativi impedisce a chi non passa dalla porta (il ruolo caricatore) di scrivere record o di
chiudere un tentativo Partner a mano. Concorrenza: lock della fonte, poi riga del tentativo, poi lock di dominio per l'identità del
produttore tra fonti diverse (prova con sessioni vere: `supabase/tests/wi021b_concorrenza.sh`).

| `cause` | Significato |
|---|---|
| `data_catalogo_assente` / `consegna_precedente_senza_data` | manca una delle due date dichiarate |
| `data_catalogo_precedente` | più vecchia della più recente mai applicata |
| `stessa_data_contenuto_diverso` | due contenuti con la stessa data |
| `contenuto_gia_superato` | stesse righe di una consegna già sostituita |
| `record_tornano_a_valori_precedenti` | almeno un record tornerebbe a un contenuto che aveva già lasciato (anche con data nuova) |
| `record_ritirati_che_ricompaiono` | un record ritirato ricompare identico: può essere un file vecchio ritoccato |
| `produttore_nuovo_nella_fonte` | un produttore che la fonte non aveva mai consegnato |
| `identita_produttore_ambigua` | **non derogabile**: lo stesso produttore sta già sotto un'altra fonte Partner |

**Ripristino intenzionale.** È una decisione del curatore, separata dall'import ordinario (che rifiuta `--confirm-over` e `--reason`).
Il comando `restore` emette, col ruolo curatore, una decisione **legata alla consegna corrente** (`--confirm-over`, la dà il rifiuto in
`consegna_corrente.id`) **e al contenuto della consegna da applicare** (impronta), con motivo ed esecutore; vale 12 ore, **una volta sola**,
e non scrive nessun record. Poi si ripete lo `stage` dello stesso snapshot, senza opzioni: la porta consuma la decisione e registra
sull'import consegna scavalcata, motivo ed esecutore. Una decisione per un'altra consegna, per altro contenuto, scaduta o già usata non vale.
L'identità del produttore non è derogabile.

```powershell
bun tools/wine-catalog/acquire.mjs restore <snapshot> --confirm-over <id-consegna-corrente> --reason "<motivo>" --actor "<chi decide>"
```

Limiti dichiarati:

- la data del catalogo è quella che l'operatore riporta, non è firmata; per togliere singoli vini serve un file completo che non li
  contiene; una composizione senza annata («non millesimato») vale per il vino;
- **confine di fiducia**: la protezione è contro l'errore del CLI e contro un chiamante diretto che non passa dalla porta, **non** contro un caricatore
  ostile con autorizzazione tecnica valida: l'impronta del singolo record (`content_hash`) e la data del catalogo le fornisce il chiamante e la tabella
  di staging è scrivibile dal caricatore; il database non ricalcola l'impronta dal payload. La chiusura è rifiutata se la transazione non è in READ COMMITTED;
- la protezione vale per un accesso che raggiunge soltanto il ruolo caricatore (login dedicato, verificato dal percorso cloud);
  il proprietario delle funzioni e i ruoli amministrativi di Supabase non sono vincolati dal trigger (sono fuori dal perimetro del caricatore);
- le difese per impronta non vedono un file vecchio se nel frattempo cambiano le impronte (colonne autorizzate, `column_map`, testo
  della licenza, versione del normalizzatore): resta solo la data dichiarata;
- `--complete` vale per tutta la fonte anche se il profilo elenca più produttori;
- una riga con «non millesimato» e un'annata con cifre illeggibili entra come non millesimata, senza gradazione né vitigni;
- un record col nome canonico del vino conta come suo anche senza una decisione del curatore.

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

## 9. Gate di rilascio e percorso verso Production (WI-PARTNER-RELEASE-01)

Il candidato è su un ramo dedicato, **non distribuito**. Contiene due migration additive (`20261225100000` sostegno della gradazione,
`20261225110000` protezione delle consegne), le griglie `wi021a`/`wi021b` (registrate nel gate DB) e lo script di concorrenza.
Un merge su `main` le distribuirebbe da solo (l'integrazione Supabase applica le migration al merge): per questo **non si fonde**
senza l'autorizzazione separata del founder e senza una finestra concordata. Ledger atteso dopo la distribuzione: 199 + 2 = 201.

**Percorso cloud (`acquire.mjs stage-cloud`) — esiste, ma è spento.** Distinto da `stage` (che resta solo banco locale e isolato, con le
sue guardie intatte). Riusa le condizioni del caricatore LWIN (`lib/cloud-target.mjs`, `CLOUD_IMPORT_RUNBOOK.md`): `CATALOG_CLOUD_IMPORT=enabled`,
URL solo da `CATALOG_DATABASE_URL`, `--target-ref` uguale al ref dell'URL, host Supabase ammesso, TLS `verify-full`; per Production in più
`--allow-production` e `CATALOG_PRODUCTION_APPROVAL=approved:<ref>:<riferimento>`, che **nessun agente imposta**. In più: solo file di un
produttore, nessuna conferma di ripristino, non oltre 20.000 record (non c'è il controllo del WAL del caricatore LWIN), sessione e privilegi del
login verificati prima di aprire un tentativo (login dedicato che raggiunge solo `catalog_loader`, nessuna tabella canonica), e poi la stessa porta
del database. Nessuna pubblicazione e nessuna promozione: il file entra in staging e nei record di fonte; proposte, curatela e pubblicazione
restano passaggi separati e umani. Provato solo con connessione simulata.

Restano, per aprire davvero il percorso, decisioni che non sono tecniche (servono prima di una finestra):

1. autorizzazione scritta del founder alla distribuzione delle due migration (finestra, verifica del ledger 199 → 201, fingerprint LWIN invariato);
2. per ogni produttore: liberatoria firmata, fonte registrata da una persona (`insert` della §4, porta 3), autorizzazione tecnica con scadenza (porta 4);
3. un login dedicato `catalog_loader` per il percorso cloud, creato e inserito dal founder (nessun agente lo crea né lo legge), e l'approvazione
   di Production con un riferimento scritto;
4. verifiche da fare **dopo** la distribuzione, in sola lettura: ACL e trigger delle funzioni nuove sul remoto, che `catalog_loader` (e il login dedicato) non possa
   impostare `session_replication_role` (metadati `pg_parameter_acl`), ledger 201 riletto e confrontato con le migration su `origin/main`, impronta LWIN invariata;
5. il piano di ritorno: revoca tecnica (`import-revoke`) e, per i dati già in staging, ritiro per assenza con un file completo.

Fino ad allora: nessuna fonte Partner è registrata in Production e nessun dato di un produttore la raggiunge.

## 10. Verifiche

- Banco locale azzerato con `supabase db reset` (201 migration in ordine): griglie `wi021a` 27/27 e `wi021b` 28/28; `12zs` e `12zy` aggiornate agli
  elenchi chiusi (66 funzioni definer, 30 porte del curatore); `wi017a/b/c`, `wi018a/a2/b`, `wi019a`, `wi012e`, `wi015c`, `wi020`, `12zz` invariate e verdi.
  Impronta della promozione LWIN `64e038526a78f44070a54498fd0ff607` e impronta delle viste `b352be426a3a32762fb7fa5140b7ee88` invariate.
- RED/GREEN: prima della migration A 20/27 (7 casi rossi); prima della B un caricatore chiudeva con `finish_import_run` una consegna nuova e una
  vecchia già superata, in silenzio; senza il lock di dominio due consegne con lo stesso produttore venivano entrambe applicate
  (`wi021b_concorrenza.sh`: 6/9 senza lock, 10/10 con, compreso il rifiuto dell'isolamento REPEATABLE READ); uno storico senza produttori registrati spegneva
  in silenzio il controllo di identità e di produttore nuovo (caso 28: senza correzione entrambe le consegne passavano).
- `node --test tools/wine-catalog/test/*.test.mjs` e `bun tools/wine-catalog/test/pg-partner.mjs` sul banco reale (dati sintetici): conteggi in `CHANGES.log`.
- Production non toccata: nessuna scrittura, nessuna connessione; ledger 199 verificato in sola lettura.
