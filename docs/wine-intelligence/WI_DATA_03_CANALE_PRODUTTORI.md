# WI-DATA-03 — Canale di acquisizione dei produttori

Stato: **completo fino al banco locale**. Nessuna scrittura in Production, nessuna fonte reale acquisita, nessuna migration.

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
bun tools/wine-catalog/acquire.mjs fetch partner --file <consegna> --profile <profilo.json> --root <cartella-privata>
```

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

Il generatore non crea rivendicazioni di gradazione. Si propongono con la porta di curatela esistente:

```powershell
docker cp tools/wine-catalog/partner-gradazione.sql <contenitore-db>:/tmp/g.sql
```

```powershell
docker exec <contenitore-db> psql -U postgres -d postgres -v codice=PARTNER-XXX -v attore=<nome> -f /tmp/g.sql
```

Il file elenca le annate con valori discordi (non le propone), propone il resto e segnala le gradazioni accettate che la fonte
non dichiara più così. **Va rieseguito dopo ogni aggiornamento**: un valore corretto dal produttore non sostituisce da solo quello
già accettato.

## 6. Aggiornamenti, ritiri, revoca (osservato sul banco)

| Caso | Effetto |
|---|---|
| Stesso file di nuovo | stesso snapshot; staging `skipped` |
| Consegna parziale (difetto) | aggiorna e aggiunge; **nessun ritiro** |
| `--complete` con anche una riga scartata | declassata a parziale: nessun ritiro |
| `--complete` senza scarti | le righe assenti sono ritirate; le loro rivendicazioni sono superate al riesame; l'identità del vino resta |
| Ritiro oltre il 20 % | rifiutato senza `--allow-mass-removal` |
| Composizione cambiata | quella vecchia smette subito di comparire; la nuova compare dopo l'accettazione |
| Gradazione cambiata | **quella vecchia resta** finché il curatore non accetta la nuova (§5) |
| `catalog.source_revoke` | rivendicazioni superate, identificativi revocati, vini nati dalla fonte ritirati dalla pubblicazione, staging rifiutato |

Limiti: ri-eseguire lo `stage` di una consegna **più vecchia** riporta i valori vecchi (nessun controllo di data); per togliere
singoli vini serve un file completo che non li contiene; una composizione senza annata («non millesimato») vale per il vino.

## 7. Attribuzione mostrata (solo `frontend-next`)

| Dove | Fonte e licenza | Attribuzione | Indirizzo della licenza |
|---|---|---|---|
| Scheda del vino di catalogo | sì | sì | solo se scritto nel testo di attribuzione |
| Dati documentati e composizione | sì, per dato | sì | non mostrato come collegamento |
| Risultati di ricerca | sì (attribuzione, altrimenti fonte e licenza) | sì | non mostrato come collegamento |
| Sommelier (percorso candidati) | — | passata al modello con l'istruzione di citarla: **non garantita** | — |

Il testo di attribuzione LWIN nel database contiene già credito, licenza, indirizzo e nota di modifica. Nessuna omissione tecnica
indispensabile è stata trovata, quindi nessuna modifica al frontend o alle Edge Functions. **La formulazione resta da validare
con LEG**; proiezione pubblica e AI restano spente.

## 8. Verifiche

- `node --test tools/wine-catalog/test/*.test.mjs`: 322 test, 312 superati, 0 falliti, 10 saltati. I test nuovi del canale sono
  nati rossi (19 su 20 al primo giro; poi l'avviso sul codice a barre).
- Prova sul banco locale isolato (199 migration, dati sintetici): acquisizione → rifiuto senza fonte → staging idempotente →
  proposte → curatela → gradazione per annata → aggiornamento parziale → due cataloghi completi con ritiri → revoca. Banco
  rimosso a fine prova. La curatela è stata eseguita via SQL: **il pannello amministrativo non è stato provato**.
- Nessun file sotto `supabase/` cambia: procedura di promozione LWIN e Production invariate. In `lib/xlsx-stream.mjs` c'è la sola
  aggiunta di `countXlsxSheets`.
