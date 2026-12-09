# WI-EXECUTION-16 — Acquisizione dati vino: ELID, BC Liquor e catalogo vivo

Data: 9 dicembre 2026. Stato: **costruito e collaudato in locale; nessuna fonte registrata, nessun dato acquisito e nessuna
proposta in Production**. Questo documento contiene solo codice, conteggi misurati e decisioni. I dati delle fonti, gli
snapshot e ogni valutazione riservata stanno **fuori dal repository** (cartella privata dell'utente, non versionata).

Vocabolario di stato usato in tutto il documento: RICERCATO · QUALIFICATO · AUTORIZZATO · ACQUISITO IN LOCALE · NORMALIZZATO ·
MATCHATO · PROMOSSO · PUBBLICATO · OPERATIVO. Nessuna fonte qui supera MATCHATO, e solo sul banco locale.

## 1. Che cosa è stato costruito

| Fase | Contenuto | Stato |
|---|---|---|
| A — Core | contratto `vinea-source-record/v1`, ciclo ripetibile (inspect → fetch → snapshot → normalizza → misura → staging), snapshot immutabili e atomici con manifesto e checksum, quarantena dell'input ostile | consegnata, 56 test |
| B — ELID | adattatore dell'API ufficiale, pilota 100 poi 1000 record | consegnata |
| C — BC Liquor | adattatore del file CSV ufficiale, un solo snapshot mensile | consegnata |
| C — economia | mapper verso `catalog.price_observation_register` (preparazione) | preparato e provato con dati sintetici; **nessun prezzo importato** |
| D — matching | `catalog.source_record_match`, `source_proposals_generate`, coda di riesame, griglia 32/32 | consegnata sul banco locale |
| E — Company Brain | le proposte entrano nelle code esistenti, senza task duplicati | provata sul banco |
| F — ricerca per caratteristiche | arricchimento (annata, NV, formato, denominazione, vitigni) | **NON ESEGUITA** (quota riservata alle fasi A–E e alla revisione) |
| G — registro e piano | `SOURCE_REGISTRY.md`, §9 di questo documento | consegnata |

### Ciclo di acquisizione e confini

```text
fetch (API/CSV ufficiale, host e percorsi in lista chiusa, tetti di byte, nessun redirect)
  → snapshot privato immutabile (manifest.json + manifest.sha256, fuori dal repository)
  → parse + validazione (input non fidato; righe ostili in quarantena, contate)
  → misura offline (nessuna scrittura)             ← dry-run
  → staging su database LOCALE (begin/stage/finish) ← stage; rifiuta ogni URL non locale
  → proposte da fonte (curatore, nessun vino creato) ← proposals
  → promozione canonica                              ← fuori da questo lavoro
  → pubblicazione/proiezione                         ← fuori, interruttore spento
```

`acquire.mjs` espone `fetch elid|bcl`, `inspect`, `measure`, `stage`. Lo staging accetta solo `localhost`/`127.0.0.1`/`[::1]`
(`assertLocalDatabaseUrl`); la cartella privata non può stare dentro il repository, sotto OneDrive né sotto un checkout git (`assertPrivateRoot`).
Lo snapshot ELID conserva **solo i campi CC BY** (valori puliti e con tetto) e, di ciò che scarta, il conteggio per nome di campo:
`variety_code` e le schede d'annata non toccano mai il disco.

## 2. Licenze e perimetro (verificati il 9 dicembre 2026 su testo primario)

**ELID** — CC BY 4.0 per identificativo, produttore, vino, regione, LWIN e alias (il catalogo include dati LWIN CC BY 4.0).
Attribuzione: «Wine data powered by ELID.wine». Non acquisiti: `variety_code` (non nominato dalla licenza) e le schede d'annata
(gradazione, vitigni percentuali, vigneto, invecchiamento…), concesse per uso interattivo entro limiti di fair use; l'uso massivo
richiede accordo o prodotto a pagamento, **non richiesto e nessun contatto col titolare**. Si usa solo `GET /wines` (elenco
paginato); mai `/wines/{elid}`, `/match`, `/identify`, `/mcp`. Limiti rispettati: 120/min, 5000/giorno, 20 pagine/giorno,
pagina massima 200. Finalità ammessa: anagrafica. Nessuna finalità di prezzo.

**BC Liquor Stores** — Open Government Licence – British Columbia: uso commerciale e modifica ammessi con attribuzione.
Esenzioni: marchi di terzi (i nomi commerciali contengono marchi: uso solo identificativo, nessun patrocinio) e diritti di
terzi. Il file dichiara prezzi **senza imposte** e soggetti a variazione. Il file non separa produttore e nome del vino.

## 3. Misure reali (locali; categorie distinte, mai sommate)

**ELID, 1000 record dell'Italia** (6 pagine, 1000 identità ELID, 277 produttori; 0 scarti, 0 duplicati divergenti, nessuna deriva
di schema; i campi non concessi sono nella risposta del titolare ma **mai conservati** (restano i conteggi degli scarti)):

| Esito contro il file LWIN (185.761 record vino vivi) | Record |
|---|---|
| LWIN confermato (stesso produttore) | 958 |
| LWIN con produttore probabilmente variante | 3 |
| LWIN con più alias | 7 |
| LWIN in conflitto di produttore | 1 |
| Nuovo vino di produttore noto (nessun LWIN) | 27 |
| Candidata nuova identità (nessun LWIN, nessuna identità uguale) | 4 |

Record con almeno un LWIN: 969 (96,9 %); senza: 31. Attributi in più rispetto a LWIN sui confermati: **0** (sito, particella,
denominazione, classificazione, colore, sottotipo coincidono); conflitti di attributo: 0. Annate e formati: **0 disponibili**
(l'elenco del catalogo non li porta). «Candidata» non vuol dire vino nuovo: lo decide la curatela.

**BC Liquor, un solo listino mensile** (8.563 righe; 6.231 vino accettate, 0 scartate; escluse per categoria: Spirits 1.601,
Beer 404, Refreshment Beverages 238, Wine/Sake 47, General Merchandise 42): 5.485 codici a barre validi (88,0 %; 597 ripristinati
con UN solo zero iniziale perso, solo dove la cifra di controllo poi torna; 11 non validi; nessun GTIN condiviso fra SKU), 3.846 indizi di annata nel
nome (61,7 %, **non verificati e mai usati come annata**), formati da 200 ml a 16 L (750 ml: 5.691), 100 % con prezzo di listino
al pubblico in CAD, imposte escluse. Riconoscimento del produttore contro LWIN: 2.680 univoci, 2.456 ambigui, 1.095 nessuno
(stima di misura, non evidenza). **Identità di vino risolvibili dal solo file: 0.** I prodotti sono prove commerciali, non vini.

## 4. Matching e proposte (banco locale)

`catalog.source_record_match(fonte, id)` è sola lettura e applica prove in ordine: identificativo già collegato → prodotto
commerciale (il codice a barre non indica vino, annata né formato) → LWIN dichiarato con confronto del produttore (prima
catalogo canonico, poi la fonte LWIN in staging) → identità uguale → insufficiente. Il nome del vino non serve per confermare un
LWIN con produttore coerente; serve per ogni altra strada. Un LWIN che nella fonte LWIN è cancellato o fuso (`Deleted`/`Combined`) è una decisione propria (`lwin_not_live`), mai conferma né indizio da proporre; lo stesso produttore con un paese diverso dal record LWIN è conflitto. Il confronto per identità contro i record LWIN in staging **non** si fa: un record senza LWIN diventa candidata anche se esiste uguale in LWIN (scelta dichiarata, la vede il curatore). Il confronto del produttore è a tre esiti (`same`, `variant`,
`different`): una variante (Bertani / Cantine Bertani) non conferma mai da sola, va al curatore.

`catalog.source_proposals_generate` (SECURITY DEFINER, solo `catalog_curator`, `search_path` vuoto; nessun accesso per `anon`, `authenticated`, `service_role` né `catalog_loader`) richiede fonte
autorizzata e regola **approvata**, e crea soltanto **proposte aperte** (`contribution_register`, origine `partner`, utente nullo)
per le classi che meritano un occhio umano. Non crea vini, non collega identificativi, non tocca l'impronta di promozione
`lwin-conservative-v1` (`64e038526a78f44070a54498fd0ff607` invariata) né l'interruttore di proiezione (spento). Idempotente per
`source_ref` unico; la ripetizione e le sessioni concorrenti non creano doppioni.

Prova sui 1000 record ELID reali con la fonte LWIN in staging sul banco (regola approvata solo sul banco): 958 confermati
(nessuna proposta), 42 proposte (31 nuove candidate, 7 alias multipli, 3 varianti probabili, 1 conflitto), 0 vini creati;
generazione in circa 0,5 s; seconda esecuzione 0 create / 42 esistenti; **tre sessioni concorrenti: 42 create in totale, 42
`source_ref` distinti** (il generatore prende un blocco per record di fonte). Company Brain: `brain.enqueue_catalog_work` crea 42 task `catalogo.proposta` la prima volta e 0 la
seconda. Scenari coperti dalla griglia `wi016a_proposte_da_fonte.sql` (32/32): stesso vino con e senza LWIN, produttori
omonimi, formati e annate, ID commerciali in conflitto, nuovo produttore, candidata nuova identità, fonte non autorizzata o
revocata, replay, aggiornamento, rimozione di un record, ritiro di massa oltre il 20 %, proiezione OFF, cancello economico.

Limiti noti: un record già proposto e poi aggiornato dalla fonte **non genera una seconda proposta** (la proposta resta quella
aperta; l'aggiornamento è visibile nel record staging e nella revisione); un record ELID senza nome del vino non produce
proposta (contato come `skipped_without_wine_name`).

## 5. Cancello economico (preparazione)

`tools/wine-catalog/acquisition/economic.mjs` trasforma l'uscita prezzi in payload per `catalog.price_observation_register`
(categoria `retail_pubblicato`, CAD, imposte escluse, identificativo stabile `fonte:mese:sku`, data = mese del listino). Nulla è
pronto senza un'**identità canonica risolta** per lo SKU: oggi il risultato su BC è «0 pronti, tutti fermi per
`no_resolved_identity`». La porta resta l'unico cancello: sul banco, il payload viene **rifiutato (42501)** finché la
finalità `prezzi_retail` non è approvata per la fonte, ed è accettato una sola volta (idempotente) dopo. **Nessun prezzo reale
è stato importato**; in Production non esiste alcuna fonte di prezzo.

## 6. Interruttori e Production

Invariati: promozione OFF, proiezione OFF, AI e agenti OFF, scheduler e notifiche OFF, nessuna fonte registrata, 0 vini
canonici. La migration `20261219100000` è additiva (tre funzioni, una vista, ACL); distribuirla non cambia dati né interruttori.

## 7. Prestazioni

Elenco ELID: 1000 record in 6 pagine, entro i limiti del titolare. Misura offline di 1000 record contro 185.761 righe LWIN:
secondi. Staging locale di 6.231 righe BC e di 1000 ELID: secondi; generazione delle proposte su 1000 record: ~0,5 s.

## 8. Prerequisiti per un'acquisizione reale in Production

Decisioni del founder, in quest'ordine: (1) accettare licenza e attribuzione di ogni fonte e registrarla con una regola
`approved` (tre atti espliciti); (2) chiudere DATA READY (popolamento LWIN, F-06, F-08, backup) — **nessuna acquisizione prima**;
(3) per ELID, decidere se restare sul perimetro CC BY dell'elenco o chiedere l'accordo per le schede d'annata; (4) per i
prezzi BC, approvare la finalità `prezzi_retail` e disporre di identità canoniche risolte; (5) un esecutore con identità
dedicata (`catalog_loader`) e l'ambiente di staging separato.

## 9. Piano di espansione

| Fonte | Stato | Note |
|---|---|---|
| LWIN (Liv-ex) | RICERCATO, QUALIFICATO, ACQUISITO in Production (staging, 212.894 record) | CC BY 4.0, base del riconoscimento; promozione ferma |
| ELID | QUALIFICATO, ACQUISITO IN LOCALE (pilota 1000), MATCHATO sul banco | CC BY sull'elenco; schede d'annata fuori perimetro |
| BC Liquor | QUALIFICATO, ACQUISITO IN LOCALE (un listino), prezzi non importati | OGL-BC; è commercio, non anagrafica |
| TTB (Stati Uniti, COLA) | RICERCATO | dati pubblici federali; verificare termini e struttura prima di un adattatore |
| Vinea Partner | progettato | già previsto come origine `partner`: produttori che inviano le proprie schede con liberatoria |
| Registri di denominazioni (eAmbrosia), Wikidata, Open Food Facts | da qualificare | licenza per licenza, task dedicati |

Regola: ogni fonte nuova passa da profilo (licenza e campi), adattatore con prove sintetiche, snapshot locale, misura, staging
locale e proposte; nessun numero di catalogo viene dichiarato prima della misura, e le categorie distinte non si sommano.
