# WI-EXECUTION-09 — Geografia internazionale e bottiglia sconosciuta

Stato: **sul ramo `claude/wi-execution-09-geografia`, non mergiato, non applicato in Production** (6 dicembre 2026).
Ledger Production atteso dopo l'integrazione: 173 (`20261212100000`, `20261212110000`, `20261212120000`).

## Il difetto

`public.wine_regions` aveva 17 voci (16 regioni italiane e Champagne) e `public.wines.regione` era `NOT NULL` con una chiave
esterna verso quella tabella. Un Bordeaux, un Mosel o un Rioja non si inserivano in Cantina, i nomi inglesi di LWIN
(`Piedmont`) non compilavano il campo, e una bottiglia di cui l'utente non conosce la regione non si poteva conservare.
Riprodotto in WI-EXECUTION-08 e riverificato sul progetto reale il 6 dicembre 2026 (sola lettura).

## Modello

```text
public.wine_countries        iso (PK, ISO 3166-1 alpha-2), nome (italiano), ordine
public.wine_country_aliases  alias_key (PK, normalizzato dal database), iso, alias, fonte
public.wine_regions          (paese, nome) PK, ordine          <- estesa: prima la chiave era `nome`
public.wine_region_aliases   (paese, alias_key) PK, nome, alias, fonte
public.wines                 + paese, FK composita (paese, regione) -> wine_regions; regione ora annullabile
```

- **Identità stabile**: il codice ISO del paese. Una regione è identificata da `(paese, nome)`: due territori omonimi di
  paesi diversi coesistono (oggi `Mosella`, in Germania e in Francia) e **non si identificano mai dal solo nome** quando
  c'è ambiguità: senza paese la risoluzione si ferma e chiede il paese.
- **Gerarchia**: Paese → Regione vinicola → (sottozone e denominazioni, invariate in `catalog.territories`). Il wizard
  espone solo Paese e Regione; nessun campo obbligatorio in più.
- **Riuso**: stessa tassonomia estensibile della D2 (`wine_regions`, una tabella e non un enum), stesso normalizzatore
  della ricerca (`public.vini_normalizza`), stesso writer autorevole (`private.catalogo_risolvi_vino_utente` ←
  `private.inventario_lotto_crea` ← `public.cellar_bottiglie_aggiungi`), stesso flusso di consenso e proposta
  (`catalog.contribution_consent`). Nessun secondo sistema geografico. `catalog.territories` non viene letto né scritto
  dalla migration: il seed è statico e riproducibile, e nessuna FK lega `public` al catalogo importato.
- **Risoluzione**: `private.geografia_risolvi(paese, regione, ammetti_sconosciuta)`. Un testo diventa un valore canonico
  solo se, normalizzato (maiuscole, spazi, accenti, punteggiatura), coincide col nome canonico o con un alias **dello
  stesso paese**. Niente distanza di edit, niente traduzione implicita: `Toscanaa` resta un refuso rifiutato. La stessa
  regola è in `frontend-next/src/lib/geografia/geografia.ts` (parità provata con gli stessi vettori); il database resta
  l'autorità.
- **Compatibilità all'indietro**: `wines_geografia_deriva` (trigger) ricava il paese da `regione` quando il nome è unico,
  così ogni scrittura storica (staff, fixture, seed) continua a funzionare senza conoscere il paese; con un nome ambiguo
  rifiuta. La firma delle RPC cresce solo con parametri facoltativi in coda.

## Copertura effettiva (da LWIN, sola lettura il 6 dicembre 2026)

| | |
|---|---|
| Paesi | **101** (tutti quelli LWIN), con codice ISO e nome italiano |
| Paesi con almeno una regione selezionabile | **46** |
| Paesi senza regioni in elenco | 55 (il solo paese basta: vedi «Regione non presente») |
| Regioni LWIN di livello `region` | 370 |
| Regioni selezionabili | **290** (Italia 20, Francia 16, Germania 13, Stati Uniti 25, Spagna 17, Portogallo 15, Svizzera 18, Argentina 11, Australia 7 …) |
| Regioni LWIN non selezionabili | 78, più 2 duplicati della fonte fusi (`Burgundy`+`Bourgogne`, `Catalonia`+`Catalunya`) |

Le 78 escluse sono **denominazioni, zone, dipartimenti, prodotti non vinicoli o aree minori** che LWIN classifica come
«regione» (es. Gavi, Lugana, Prosecco, Pays d'Oc, Cognac, Port, Cava): non si confondono regione amministrativa, regione
vinicola e denominazione. Restano territori LWIN, compatibili con la struttura, e si possono promuovere con una migration
quando il prodotto lo decide. Le quattro regioni italiane prima assenti (Basilicata, Calabria, Molise, Valle d'Aosta) ora
ci sono: l'Italia ha venti regioni. **Napa Valley** è una sottoregione della California in LWIN: un vino della Napa Valley
si inserisce come Stati Uniti → California. Nessun territorio è stato inventato per completare gli elenchi.

## Alias e nomi

Italiano solo per Italia, Francia e Germania (esonimi correnti: Borgogna, Valle del Rodano, Alsazia, Loira, Provenza,
Savoia, Corsica, Sud-Ovest, Mosella, Palatinato, Assia Renana, Franconia, Sassonia); per ogni altro paese il nome
originale della fonte. Gli alias hanno `fonte` = `LWIN` (nome originale conservato, es. `Piedmont`, `Tuscany`, `Sicily`,
`Emilia Romagna`) o `documentato` (variante verificabile, es. `Südtirol`, `Rhône`, `Mosel-Saar-Ruwer`). Un alias vale
solo nel proprio paese: `Mosel` è tedesco, `Moselle` francese.

**Fonte e attribuzione**: dati geografici di LWIN © Liv-ex, licenza CC BY 4.0
(https://creativecommons.org/licenses/by/4.0/); selezionati, normalizzati e tradotti in parte da Vinea. La nota di
attribuzione resta quella di [`SOURCE_REGISTRY.md`](SOURCE_REGISTRY.md). Nessun nuovo import, nessun download.

## Bottiglia sconosciuta

- La Cantina personale accetta una bottiglia con **regione non indicata** (`wines.regione` NULL, solo per
  `provenienza = 'utente'`) e con **paese non identificato** (`paese` NULL). Nessun territorio «Sconosciuto» esiste nel
  catalogo.
- Il testo libero dell'utente («come la chiami tu», 80 caratteri) **non è un dato geografico**: resta una nota personale
  privata (`wine_personal_notes.regione_dichiarata`, mai sovrascritta) e, solo con il consenso già previsto, entra come
  testo nella proposta al catalogo, che un curatore rivede. Nessuna approvazione automatica, nessun Wine Research.
- **Vendita**: per mettere in vendita servono paese e regione dell'elenco, come già oggi (la regione era obbligatoria
  sulla scheda). Il requisito non cambia, ma ora lo difende il database: `listings_geografia_guard` rifiuta un annuncio
  `in_revisione`/`attivo`/`riservato` su una scheda senza paese e regione, e il wizard lo dice prima. La bozza e il
  percorso personale restano possibili.
- Il flusso **Partner** (inventario commerciale) continua a richiedere la regione; `WineRegionsService.elenco()` resta sul
  perimetro storico (le venti regioni italiane e Champagne) finché il Partner non avrà il suo selettore di paese.

## Correzioni dalla revisione indipendente (migration `20261212120000`)

La revisione (sicurezza/DB e frontend, sola lettura) non ha trovato P0. Corretto in una migration nuova, senza toccare le due già nel ramo:

- **Scheda utente senza regione che occupa la tripletta**: chi porta dopo un Paese e una Regione validi la completa
  (`private.catalogo_vino_utente_completa`), solo da NULL a valore, solo su schede `utente`, mai sovrascrivendo; con un altro paese non si tocca.
- **Annunci**: la guardia vale all'ingresso; un annuncio già pubblicato sulla stessa bottiglia cambia stato (riserva, rilascio,
  ripristino) senza essere bloccato. In più, una scheda con un annuncio in revisione/attivo/riservato non può perdere paese o regione
  (trigger `wines_geografia_non_annullabile`, vale anche per chi scrive con privilegi).
- **Input**: tetto di 80 caratteri su paese e regione prima di normalizzarli, messaggio che non ripete il testo; senza paese, il nome di
  un paese non deduce una regione omonima (Moldova, Macedonia, Georgia); filtro dei caratteri invisibili della dichiarazione scritto con
  escape e insieme completo (U+2060–2064, FEFF, 00AD, 061C, 2028–202E, 2066–2069).
- **Frontend**: il motivo per cui «Continua» è spento è sempre scritto sotto la Regione (anche in Cantina); un'uscita esplicita («Paese non
  identificato», «Regione non presente») non si sovrascrive con un suggerimento; con l'elenco non ancora caricato il toast dice che Paese e
  Regione non sono stati applicati; `elenco()` per il Partner copre tutte le venti regioni italiane; parità di `normalizzaGeo` provata
  su tutti i 43 caratteri della tabella del database.
- **Limite noto, non corretto di proposito**: `vini_normalizza` non traduce ș ț ă ő ű ě ř ů ą ę ğ ı ş né «æ» in «ae» in tutte le varianti
  oltre quelle già coperte; la funzione fa parte dell'impronta di promozione di DATA READY e non si tocca qui. Un nome con quei caratteri si
  confronta con la grafia già normalizzata del seed.
- **Nota di prodotto da confermare**: con il consenso al catalogo, la dichiarazione personale diventa il testo di regione della proposta al
  curatore (non un dato approvato).

## Dati precedenti e compatibilità

Backfill deterministico: le 17 voci storiche prendono `IT` o `FR` (Champagne); le schede esistenti prendono il paese della
propria regione solo se il nome è unico; la migration si ferma con un errore leggibile se una scheda resta senza paese.
Nessun id rinumerato, nessuna scheda, bottiglia o annuncio ricreato o cancellato. Le viste pubbliche non cambiano e non
espongono `paese`. Ricerca, Esplora (ora le sole regioni presenti negli annunci), Cantina e Cantina 3D leggono `regione` come
prima (stringa vuota se non indicata).

## Protezione di DATA READY

Il candidato `7f031e9` non cambia. La migration non tocca `catalog.*`, né il corpo o le dipendenze delle funzioni nell'impronta
di promozione (`wines_search_key`, `vini_normalizza`, le guardie di `catalog.wines`), né digest o regola `lwin-conservative-v1`;
lo staging LWIN non è esposto (nessun grant, nessuna vista). Il gate DB include la griglia `12zzza` e le griglie dell'impronta
(`wi008a`) restano verdi. **Da integrare dopo il completamento di DATA READY**, riallineando il ramo a `main`.

## Decisioni residue

1. Correggere la provenienza **canonica** di una scheda utente già completa (oggi la completa solo chi arriva quando manca, da NULL a valore): serve una porta di
   correzione per il creatore, con la stessa risoluzione. Non costruita.
2. Selettore di paese nel flusso Partner (oggi `elenco()` storico, e le porte Partner non accettano ancora `p_paese`: la Mosella
   resterebbe ambigua) e nel filtro di Esplora (oggi per nome).
3. Una bottiglia già in Cantina senza paese o regione non è precontrollata all'ingresso del wizard di vendita: il blocco arriva dalla guardia
   del database, con il suo messaggio.
4. Promuovere a regione le denominazioni escluse di maggior interesse, e portare in seed i nomi italiani di altri paesi.
