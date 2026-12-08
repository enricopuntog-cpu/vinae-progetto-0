# WI-EXECUTION-13 — release dei candidati 12B: evidenze e readiness DATA READY

Stato al 8 dicembre 2026. Tutto ciò che segue è **collaudato con dati sintetici su stack isolato** e **distribuito** (migration in
Production) dove indicato; **nulla è operativo con dati reali**: il catalogo canonico ha 0 vini, nessuna fonte non LWIN è autorizzata,
DATA READY non è iniziata.

## 1. Release

| Candidato | PR | Merge su `main` | Migration | Ledger Production |
|---|---|---|---|---|
| 1 — geografia, curatela della provenienza, Data Quality, Cantina CSV | #358 | `fab78da` (squash, testa `00f16b7`) | 8 (`20261212100000` … `20261215110000`) | 170 → **178** riletto |
| 2 — multi-fonte, codici a barre, correzione della revoca | #359 | vedi `CHANGES.log` | 3 (`20261215120000`, `20261215130000`, `20261216100000`) | atteso 181 |

Il candidato 1 aveva un difetto di CI introdotto dal ramo: il pin di `actions/cache` alterato per errore (SHA inesistente) faceva fallire
«Set up job» in frontend e frontend-next; ripristinato prima del merge. La PR del candidato 2 è stata costruita da `main` con il **solo
delta** (nessuna migration duplicata; albero verificato uguale a «candidato 2 + correzione» salvo `CHANGES.log` e il pin).

Verifica Production dopo il merge del candidato 1 (sola lettura): le 25 funzioni nuove o riscritte (geografia, qualità, curatela) hanno
corpo, `SECURITY DEFINER`, `search_path` e privilegi di `anon`/`authenticated`/`service_role` **identici** al banco che ha eseguito le griglie
(impronta aggregata `51115953e1a1937319ac179371a462ef`); RLS attiva sulle tre tabelle di riferimento geografico; trigger e colonne di
`public_listings` (35) uguali; 0 vini, 212.894 record LWIN, regola `draft`, proiezione spenta.

## 2. Revoca multi-fonte (rilievo residuo del CTO)

Riprodotto con fonti sintetiche prima di correggere: `wi012e` casi 38 (A crea, B collega, revoca A poi B), 40 (tre fonti) e 42 (identità fuse)
rossi; `wi012f` caso 29 (GTIN su record ritirato) rosso. Corretto con una migration **nuova** (`20261216100000`); verde: `wi012e` 46/46,
`wi012f` 32/32, `12zy` 246/246, `wi008a` 39/39, concorrenza multifonte 14/14. Regola e limiti: `WI_EXECUTION_12_CATALOGO_MULTIFONTE_BARCODE.md`,
sezione WI-EXECUTION-13. Non provata con connessioni concorrenti la corsa revoca-contro-collegamento (ragionata, bloccata `for update` in ordine).

## 3. Dimostrazione integrata: che cosa è concatenato e che cosa è collaudato separatamente

Non esiste un unico percorso che concatena tutti i passi; ogni passo ha la sua prova. Indice (tutte su stack Supabase isolato, dati sintetici):

| # | Passo | Prova | Concatenato con il successivo? |
|---|---|---|---|
| 1 | Inserimento internazionale | browser `geografia-internazionale` (desktop, 375 px, WebKit) | sì → 2 (la bottiglia con provenienza incompleta è intercettata alla vendita) |
| 2 | Curatela della provenienza | griglia DB `12zzzb` 16/16 (curatela della provenienza) e `wi011` 57/57 + concorrenza 9/9 (porte di amministrazione) | no: collaudata separatamente |
| 3 | Importazione CSV | browser `scambio-cantina` (anteprima, replay senza doppioni, stop e ripresa, 429) | sì → 4 (il file esportato rientra senza perdere i dati) |
| 4 | Esportazione Cantina | browser `scambio-cantina` | sì (come sopra) |
| 5 | Creazione controllata di un'identità non LWIN | DB `wi012e` (staging generico → regola approvata → `source_wine_resolve`; concorrenza 14/14) | sì → 6 nello stesso schema SQL (`wi012f` collega il GTIN a identità native pubblicate) |
| 6 | Ricerca e associazione barcode | DB `wi012f` 32/32 e browser `barcode-identificazione` (rilevatore **simulato**, ripiego manuale) | no con il wizard di vendita reale in Production |
| 7 | Data Quality con anomalie persistenti | DB `wi011b` 20/20 (anomalie nuove/persistenti/aggravate), `wi012c` 16/16 e concorrenza 5/5 | no: collaudata separatamente |

**Non validato**: il riconoscimento con una fotocamera reale (`BarcodeDetector` assente nello stack di prova; provato solo il ripiego manuale e un
rilevatore simulato dichiarato tale). Nessuna bottiglia reale né annuncio sintetico è stato inserito in Production.

## 4. Readiness tecnica per DATA READY (nessuna procedura eseguita)

Distinguere sempre: **candidato storico** `7f031e9` (su cui girano il banco e le prove della finestra) · **`main` dopo le release** ·
**impronta della logica di promozione** · **digest della vista dei candidati** · **SHA delle prove** · **ledger**.

| Grandezza | Candidato storico `7f031e9` | `main` dopo #358 (Production, ledger 178) | Banco locale con 181 migration |
|---|---|---|---|
| Impronta `lwin-conservative-v1` | `64e038526a78f44070a54498fd0ff607` | `64e038526a78f44070a54498fd0ff607` | `64e038526a78f44070a54498fd0ff607` |
| Digest vista candidati | `b352be426a3a32762fb7fa5140b7ee88` | `b352be426a3a32762fb7fa5140b7ee88` | `b352be426a3a32762fb7fa5140b7ee88` |

Misurati in sola lettura con `catalog.promotion_logic_fingerprint('lwin-conservative-v1')` e `catalog.promotion_view_digest()`. Che un file di
migration cambi non muta da solo il digest: qui i valori **non** sono cambiati (griglia `wi008a` 39/39 sul commit del candidato 2).

**Non si dichiara valido il vecchio banco sul nuovo SHA.** Quando DATA READY riprenderà vanno rieseguiti sul commit di `main` scelto per la
finestra: banco di promozione e preflight (la run `47547262825` vale solo per `7f031e9`), `wi008a` e `12zy`, gate DB e browser sulla testa esatta,
rilettura di ledger, impronta e digest, e tutte le approvazioni scritte e verifiche del founder già richieste (regola, F-06, F-08 (b) e (c),
finestra, `MAX_BATCH_AUTORIZZATO`, backup manuale). Il backup automatico verde (`47980174573`, watch di freschezza `48114775880`) prova la
continuità, **non** la decifratura del backup reale né sostituisce F-08 (b).
