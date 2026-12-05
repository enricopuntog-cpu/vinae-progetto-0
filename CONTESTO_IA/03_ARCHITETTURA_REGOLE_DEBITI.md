# Architettura, regole permanenti e debiti

## Mappa del repository

```text
frontend/       React 19 + TanStack Start — versione corrente servita
backend/        FastAPI + MongoDB — backend corrente, transitorio
frontend-next/  Next.js App Router — frontend target
supabase/       migrazioni PostgreSQL, RLS, test e query — backend target
docs/           roadmap, ADR, sicurezza, ambiente, sviluppo e report
.github/        CI indipendente per frontend, frontend-next e backend
CONTESTO_IA/    handoff sintetico per nuove IA/chat
```

## Direzione architetturale

- Il prodotto target è Next.js + TypeScript + Supabase/PostgreSQL.
- La migrazione conserva l'investimento visuale e comportamentale del
  frontend corrente.
- Le implementazioni reali sono adapter dietro le interfacce in
  `frontend-next/src/services/types.ts`.
- Le 8 slice dello store restano i confini di dominio.
- Auth Supabase reale e switcher demo Guest/User/Admin coesistono
  intenzionalmente finché tutti i domini non sono migrati.
- Il profilo di signup viene creato dal trigger PostgreSQL, non da un insert
  client.
- Redirect OAuth e magic-link usano l'origine corrente, che deve comunque
  essere autorizzata nel progetto Supabase.

## Regole di migrazione

1. Una fase usa branch e PR dedicati; non portare due fasi avanti in parallelo
   sulla stessa area.
2. L'ammissione di una nuova fase o funzionalità è una decisione organizzativa
   sul perimetro. Non è un gate di conferma per i singoli comandi tecnici.
3. Nessuna nuova funzionalità durante la migrazione, salvo quelle ammesse
   esplicitamente per nome; l'obiettivo ordinario è la parità.
4. Ogni dominio migrato ha un solo writer autorevole.
5. `frontend/` + `backend/` restano serviti fino alla Fase 13. Il cutover era la
   Fase 11 fino all'11 agosto 2026 e la Fase 12 fino al 16 agosto 2026; oggi la
   Fase 12 è Club/Community e la Fase 13 è Cutover.
6. Un agente dotato degli strumenti necessari completa autonomamente il ciclo
   `branch → implementazione → test → commit → push → PR → CI → fix CI → merge
   → verifica post-merge`, anche quando la PR contiene migrazioni. Si lavora
   fuori da `main`, il metodo ordinario è squash e il merge richiede i controlli
   pertinenti verdi e l'head esatto `MERGEABLE`/`CLEAN`. Force push su `main`,
   bypass deliberato della CI, distruzione di lavoro altrui e merge con controlli
   rilevanti falliti restano vietati.
7. Prima del merge, `CHANGES.log` deve descrivere lo stato che la PR produrrà.
   `CLAUDE.md` cambia solo quando cambia una regola costituzionale; questa
   cartella cambia quando serve memoria durevole.
8. Il lavoro Supabase richiesto dal task è tecnico e autonomo: migrazioni,
   schema, RPC, trigger, RLS, Storage, Edge Function, fixture necessarie e
   verifiche remote. Prima di ogni scrittura si verificano progetto, ref,
   ambiente e stato remoto; si opera migration-first e non si disabilita RLS
   globalmente.
9. Le fixture tecniche devono essere necessarie, minime e isolate. La pulizia va
   garantita anche sul percorso d'errore; i residui vanno riletti e riportati.
   Non si cancellano o riscrivono arbitrariamente dati reali.
10. Dopo `apply_migration` via API/MCP, allineare il file locale alla versione
    assegnata dal server e verificare la migration history e gli oggetti
    effettivi. Il merge non prova l'applicazione: l'integrazione può non partire
    e una corsa successiva può distribuire un backlog.
11. Un file di migrazione già pushato o distribuito almeno una volta non si
    modifica più in place: ogni correzione è un nuovo file con timestamp più
    recente. Un ambiente che ha già registrato una versione non ne riesegue il
    testo modificato. È successo sulla PR #19, dove l'anteprima eseguì la prima
    bozza della migrazione di Fase 7b e non riprese la riscrittura successiva.

La deroga del 16 agosto 2026 che limitava il merge autonomo alle PR senza file
sotto `supabase/migrations/` resta un fatto storico nelle voci PR #47–#51, ma è
stata sostituita dalla policy corrente sopra.

## Regole di tipo che hanno già rotto il denaro una volta

- **Mai assegnare un `case` nudo a una colonna enum.** Un letterale isolato ha tipo
  `unknown` e si lascia coercire dalla colonna di destinazione; un `case` fra due
  letterali si risolve a **`text`**, e da `text` a un enum non esiste conversione
  implicita: l'istruzione non compila e solleva `42804`. Il cast va su **entrambi** i
  rami di ogni `case`, non solo sul primo, così il tipo è l'enum per costruzione e non
  per una regola di risoluzione che un letterale in più potrebbe spostare di nuovo.
- **Il nome dell'enum si legge da `pg_type`, non si assume**, e si verifica che le
  etichette esistano: un cast verso un'etichetta inesistente è un `22P02` a runtime,
  cioè lo stesso difetto spostato.
- Perché è una regola e non un consiglio: la Fase 7c ha portato in produzione
  esattamente questo errore in `ordine_contestazione_risolvi`, e la conseguenza era
  che **nessuna contestazione poteva chiudersi a favore del venditore e i suoi fondi
  restavano bloccati per sempre**. Corretto dalla Fase 7f — vedi
  [`../docs/PHASE_7F_FIX_VERIFICATION.md`](../docs/PHASE_7F_FIX_VERIFICATION.md).
- Il difetto era invisibile a lettura e a chiamata parziale, perché un ramo su tre
  usciva prima di quell'`update`. L'ha trovato una griglia eseguita, non una revisione.

## Confini di fiducia

- Il frontend non assegna ruoli, non conferma pagamenti e non decide prezzo,
  valuta o proprietario.
- Identità, ownership e permessi sono verificati lato server/database.
- Un pagamento è affidabile solo da `payment_status=paid` e da webhook Stripe
  firmato e deduplicato.
- CORS e redirect usano allowlist di origin complete.
- Dati privati, ordini e conversazioni sono leggibili solo dal proprietario o
  da ruoli autorizzati.
- Provider auth/AI/payment sono dietro interfacce sostituibili e testabili con
  fake.

## Regole Supabase introdotte dalla 6d-1

- Nessun `SELECT` di tabella intera a ruoli che possono raggiungere righe non
  proprie.
- Le letture pubbliche passano da viste a elenco chiuso di colonne.
- Le colonne con regole di dominio non sono aggiornabili direttamente dal
  client.
- Gli invarianti fra tabelle sono protetti anche da trigger, così valgono
  anche per scrittori privilegiati.
- `anon` non deve poter eseguire funzioni `SECURITY DEFINER`.
- Le RPC applicative verificano `auth.uid()`, proprietà, stato e usano un
  `search_path` sicuro.
- Una bottiglia aperta, consumata, cancellata o ceduta non è vendibile.
- Una bottiglia con annuncio non terminale non può essere aperta o rimossa.
- Una vendita pubblicata richiede una data di nascita dichiarata compatibile
  con la maggiore età.

## Eccezione accettata: viste `SECURITY DEFINER` (lint Supabase 0010)

Registrata dopo il security audit del 17 settembre 2026 (PR #119). Il linter
Supabase segnala come ERROR (lint 0010, `security_definer_view`) le viste
`public.*` che girano con i privilegi del proprietario. Per Vinea sono
**intenzionali e corrette** e **non vanno convertite a
`security_invoker = on`**: sono il meccanismo con cui dati curati arrivano ad
`anon` e ad `authenticated`, che giustamente non hanno grant sulle tabelle base.
Convertirle romperebbe il marketplace pubblico, i club e le code di
moderazione. Il filtro vive nel loro `WHERE` e nel loro elenco chiuso di
colonne: per esempio `moderation_report_queue` filtra su
`user_roles.role = 'admin'`, `my_reports` su `reporter_id = auth.uid()`,
`public_listings` su `stato = 'attivo'` senza colonne PII.

Elenco chiuso delle diciannove viste accettate all'11 ottobre 2026, tutte di
proprietà di `postgres`:

- pubbliche: `public_listings`, `public_clubs`, `public_club_posts`,
  `public_club_post_risposte`, `public_marketplace_config`,
  `public_packaging_options`, `wine_price_history`, `public_partners`
  (VP-A, 11 ottobre 2026: `WHERE stato = 'attivo'`, sette colonne, nessun
  titolare, partita IVA, indirizzo o email);
- del proprietario: `my_reports`, `my_report_events`, `my_certifications`,
  `my_listing_moderation`, `my_sommelier_messages`;
- di moderazione: `moderation_report_queue`, `moderation_report_events`,
  `moderation_dispute_queue`, `moderation_dispute_shipping_evidence`,
  `moderation_dispute_tracking`, `moderation_audit_log`.

Aggiornamento del 4 novembre 2026 (GAP-024): le viste sono ora **trentacinque**, elenco imposto dalla griglia `12zv` caso 15 sullo stack costruito dai file. Oltre alle diciannove sopra: club `club_external_links_visible`, `club_management_clubs`, `club_management_events_visible`, `club_management_members`, `club_management_moderators`, `club_membership_request_queue`, `club_rule_versions_visible`, `moderation_club_proposals`, `my_club_membership_requests`, `public_club_external_links`, `visible_club_governance_events`; altre `dispute_case_timeline`, `moderation_dispute_admin_notes`, `public_incident_notice`, `listing_bottle_units` e `order_margine_riconciliazione` (queste due senza grant ai ruoli client). Senza `WHERE`: `order_margine_riconciliazione`, nessun grant client, e `wine_price_history`, osservazioni di prezzo pubbliche senza dati personali. Elenco non verificato in Production (VER-PROD-01).

Regola: una nuova vista `public_*`, `my_*` o `moderation_*` con
`security_invoker = off` deve avere un `WHERE` di filtro esplicito (stato
pubblico, `auth.uid()` o ruolo verificato) e un elenco chiuso di colonne, e va
aggiunta a questo elenco nella stessa PR. Una vista che compare nel lint 0010 e
non è in questo elenco è un difetto da esaminare, non un'eccezione.

## Cantina pubblica del profilo e sorgente dell'annuncio (25 settembre 2026)

PR #154, migrazioni `20260925140000_public_cellar_profile`,
`20260925191500_public_cellar_listing_source` e
`20260925201500_public_cellar_listing_source_rettifica`.

La Cantina pubblica di un profilo è la vista `private.cantina_pubblica`
(`security_invoker = off`, `security_barrier = true`), sedici colonne, senza
alcun privilegio per `anon` e `authenticated`. Sta in `private` proprio perché
PostgREST non raggiunge quello schema: l'unica porta è
`public.cantina_pubblica_profilo(uuid, int, int)`, che espone quattordici
colonne — non `user_id`, non `aggiunta_at` — e accetta un solo uuid per volta,
senza parametro di ricerca. Non è quindi nel lint 0010 e non entra nell'elenco
chiuso qui sopra, ma segue le stesse regole: `WHERE` di filtro esplicito
(`visibilita = 'cantina_pubblica'`, non cancellata, non ceduta) ed elenco
chiuso di colonne. Il proprietario dev'essere visibile: la join con
`private.profili_pubblici` porta con sé le due direzioni della decisione 7.6b.

**Regola.** Una superficie pubblica che mostra un annuncio non decide da sé che
cosa sia un annuncio pubblico: lo deriva da `public.public_listings`, che è
l'unica definizione. Lo fa già `public_club_posts` dalla 12b; dalla
20260925191500 lo fa anche la Cantina. La prima stesura aveva ricopiato tre
delle condizioni di pubblicazione e dimenticato `bu.stato = 'chiusa'`, con il
risultato che una bottiglia aperta con un annuncio rimasto `attivo` mostrava un
badge «In vendita» e un collegamento a una pagina che il marketplace considera
non pubblica. Due definizioni della stessa cosa divergono: questa era divergente
dal giorno in cui è stata scritta. La 20260925191500 contiene un `do $$` che
fallisce in applicazione se la vista torna a nominare `l.stato` o `expires_at`.

**Fino a dove arriva un trigger.** Quello stato incoerente è vietato in
entrambe le direzioni da `listings_bottiglia_idonea` e
`bottle_units_preserva_annuncio_non_terminale` (20260729234500), che sono
`security invoker` e valgono anche per `postgres`. Ma i trigger non girano con
`session_replication_role = replica`, cioè durante ogni `pg_restore`, ogni
`supabase db reset` da dump e ogni replica logica — e in questo repository i
ripristini si fanno davvero. Un ripristino riporta i dati com'erano, difetti
compresi, senza riverificare nulla. Per una superficie pubblica la domanda non è
se il database sappia impedire uno stato, ma che cosa mostri quando se lo
ritrova davanti: la risposta dev'essere fail-closed. La griglia
`supabase/tests/12i_cantina_pubblica_profilo.sql` (21 invarianti, nel gate
`Supabase DB regression`) costruisce quello stato spegnendo i trigger per il
solo tempo di un UPDATE, e il caso 21 prova i due rifiuti a trigger in vigore.

**Visibilità: della bottiglia nel database, del vino nell'interfaccia.**
`bottle_units.visibilita` è una proprietà della singola bottiglia, e la Cantina
pubblica elenca bottiglie: due unità esposte dello stesso vino sono due righe.
La scheda della Cantina del proprietario è però del vino, e il suo interruttore
scrive tutte le unità di quel vino. È un'aggregazione dell'interfaccia, decisa
il 25 settembre 2026 e non un riflesso della proprietà del database. Perché non
resti ambigua, lo stato esposto ha tre valori — `nessuna`, `alcune`, `tutte` —
l'interruttore dichiara `aria-pressed="mixed"` nello stato misto, e da misto il
primo tocco espone tutto e il secondo ritira tutto, invece di alternare. Una
futura superficie per singola bottiglia non contraddice questa decisione: la
sostituisce, e il database non va toccato.

## Valore di riferimento della Cantina pubblica (26 settembre 2026)

Migrazione `20260925220000_public_cellar_value_foundation.sql`. Fondazione DB
senza interfaccia.

**Opt-in, e il default è OFF.** La preferenza vive in
`private.cellar_public_settings` (`owner_id` chiave primaria, `mostra_valore`
non nullo), fuori dalla portata di PostgREST, con RLS attiva e **nessuna
policy**: anche un GRANT aggiunto per errore resterebbe chiuso. L'assenza della
riga *è* OFF, quindi non esiste backfill e nessun utente si ritrova esposto da
una migrazione. Si legge e si scrive solo con
`public.cantina_pubblica_valore_impostazione()` e
`public.cantina_pubblica_valore_imposta(boolean)`, owner-only: il proprietario è
`auth.uid()` e non un parametro, perciò non esiste la forma «imposta il valore
di qualcun altro». Il setter è idempotente e non muove `updated_at` quando il
valore non cambia.

**Che cosa esce dalla porta pubblica.** `public.cantina_pubblica_valore(uuid)`
accetta un solo profilo già noto e restituisce soltanto aggregati: flag di
visibilità, `generato_at`, valore di riferimento, bottiglie pubbliche,
bottiglie con riferimento, copertura e una serie di punti aggregati. Non escono
`bottle_unit_id`, `wine_id`, `order_id`, `acquired_at`, costi, prezzi o
provenienza: non «non vengono resi dall'interfaccia», proprio non attraversano
la funzione. Un `do $$` in coda alla migrazione fallisce in applicazione se il
corpo torna a nominare contabilità o `acquisition_cost_cents`, se la firma
smette di essere quell'elenco chiuso, o se i ruoli client ottengono un
privilegio diretto sui setting. OFF, uuid sconosciuto, proprietario non
pubblico e chiamante rimosso restituiscono **la stessa** riga `visibile=false`
con serie vuota: la porta non diventa un oracolo sugli stati di moderazione.

**È un valore di riferimento, non un patrimonio.** La sorgente economica è
esclusivamente `public.wine_reference_snapshots` — le stesse mediane D3 della
Cantina privata, chiave `(wine_id, formato)`, almeno tre comparabili. «Ultimo
riferimento» ha una definizione sola in tutto il dominio:
`observed_at desc, created_at desc`, qui con un `id desc` in più come rottura di
parità deterministica. Un riferimento mancante è NULL, cioè *ignoto*, e non uno
zero: ecco perché la copertura viaggia accanto al valore. Costo d'acquisto,
prezzo dell'annuncio, ordini, pagamenti, payout e saldi non entrano nel calcolo,
e `cellar_portfolio_analitica()` resta owner-only.

**Lo storico ha una semantica dichiarata e limitata.** Non esiste uno storico
delle transizioni `privata <-> cantina_pubblica`, quindi non si finge di
ricostruire «la Cantina che era pubblica quel giorno». È lo storico del valore
della **collezione attualmente esposta**: si prende l'insieme pubblico di
adesso, e per quelle sole unità si aggregano gli snapshot reali già esistenti,
as-of e mai futuri, senza punti prima del primo snapshot vero e senza mostrare
una posizione prima del suo `acquired_at` — che resta un confine interno e non
attraversa la porta. Chi leggerà quel grafico sta guardando la collezione di
oggi valutata nel passato, non la vetrina di allora.

**L'appartenenza non si riscrive.** L'insieme delle bottiglie viene interamente
da `private.cantina_pubblica`: la funzione non ricostruisce `visibilita`,
cancellata, ceduta, consumata o visibilità del proprietario. È la stessa ragione
per cui l'annuncio pubblico lo dichiara solo `public.public_listings`. Il join
alla tabella base recupera unicamente `acquired_at`.

Prova: `supabase/tests/12j_cantina_pubblica_valore.sql`, 35 invarianti, nel gate
`Supabase DB regression`. Il caso 12 della `12i` custodisce un **elenco chiuso
delle porte pubbliche** che possono leggere la proiezione, e verifica che
nessuna quarta esista. Due sono per profilo noto — bottiglie e valore — e si
difendono dall'enumerazione con un uuid obbligatorio: anche la seconda,
chiamata senza uuid, risponde con la riga chiusa invece che con i dati di
qualcuno. La terza, `cantine_seguite_page` dalla `20260926091000`, non prende
l'uuid di un proprietario ma il grafo del chiamante, e si difende con
l'identità: per `anon` non esiste affatto (42501). Aggiungere un nome a
quell'elenco è una decisione deliberata, non manutenzione, e va accompagnato
dalla prova di come quel nome rifiuta l'enumerazione.

## Segui una Cantina (26 settembre 2026)

**Si segue la Cantina, non l'utente.** La decisione è di dominio, non di
implementazione: nessun grafo sociale generico, nessun follow-utente,
follow-produttore o follow-Club, nessuna coppia follower/following da
riutilizzare altrove. I nomi restano specifici — `private.cellar_follows`,
`cantina_segui`, `cantina_smetti_di_seguire`, `cantina_seguita_stato`,
`cantine_seguite_page`. Chi volesse un giorno un grafo generale apre una
decisione di prodotto, non generalizza queste porte.

**Il grafo è dato privato del follower.** La tabella vive in `private` con RLS
attiva e nessuna policy, e i ruoli client non hanno alcun privilegio diretto:
si passa solo dalle porte controllate. Il proprietario **non** riceve l'elenco
dei suoi follower e **non** esiste un conteggio pubblico di follower: sono
assenze deliberate, non funzionalità mancanti. Le sole tre domande legittime
sono lo stato di *un* profilo noto, la scrittura su *un* profilo noto e
l'elenco delle Cantine seguite **dal chiamante**. Nessuna RPC accetta un
`follower_id`: l'identità è sempre `auth.uid()`. Introdurre
`followers(owner_id)`, una directory o una ricerca di follower violerebbe la
decisione.

Una relazione verso un proprietario che smette di essere pubblicamente
raggiungibile **resta** nella tabella ma non appare in `cantine_seguite_page` e
non genera notifiche: la visibilità si deriva, non si cancella un fatto.
Smettere di seguire non cancella lo storico delle notifiche già ricevute.

**Le notifiche sono quelle della Fase 8.** Nessuna tabella, nessun canale,
nessun servizio nuovo: `public.notifications`, la sua deduplica, il conteggio
non lette e il trigger `private.notifications_after_change` sul topic privato
`user:<uid>:notifications`, che non è stato toccato. La destinazione nuova è
tipizzata — `notification_destination_kind` guadagna `cellar` e la tabella la
colonna `destination_profile_id` — perché nel database vive il tipo più
l'identificativo, mai un URL.

**Il vincolo di forma era fail-open.** `notifications_destination_shape` della
Fase 8 è un `CASE destination_kind ... END` senza `ELSE`: per una label non
elencata vale NULL, e un CHECK che vale NULL non è violato. Ogni destinazione
aggiunta in futuro vi sarebbe passata senza forma verificata. La
`20260926091000` lo ricostruisce con tutte e sei le forme e un `else false`
finale. Una destinazione nuova si aggiunge a quel `CASE`; appoggiarsi al suo
silenzio è un difetto, non una scorciatoia.

**L'evento è l'ingresso nella Cantina pubblica**, non la creazione di una
bottiglia: INSERT già `cantina_pubblica`, oppure UPDATE da `privata` a
`cantina_pubblica`. Pubblico→pubblico, pubblico→privata e le modifiche di campi
estranei non notificano. La pubblicabilità non viene riaffermata: il fanout
interroga `private.cantina_pubblica` per l'unità appena scritta e, se non c'è,
tace. Da quella vista arrivano insieme visibilità, stato della bottiglia,
cessione, cancellazione e — per la join su `private.profili_pubblici` —
proprietario non pubblico o rimosso. Stessa lezione dell'annuncio pubblico: una
superficie che ricopia i predicati altrui prima o poi ne perde uno.

**La deduplica è per pubblicazione, non permanente per vino.** La chiave è
`cellar:<owner>:<wine>:<txid_current()>` con
`on conflict (recipient_id, dedupe_key) do nothing`. Tre unità dello stesso
vino pubblicate nello stesso UPDATE sono **una** notifica per follower; due
vini nella stessa transazione sono due notifiche; una pubblicazione reale dello
stesso vino in una transazione futura notifica di nuovo. Una chiave permanente
`owner+wine` silenzierebbe per sempre il secondo acquisto dello stesso vino, ed
è per questo che non è stata usata.

**Nessun recupero del passato.** Applicare le migrazioni non genera notifiche
per le bottiglie già pubbliche, non esiste backfill dei follow, e iniziare a
seguire non consegna gli eventi precedenti. Il corpo è composto da soli dati
già pubblicabili — username ed etichetta — troncato entro i 500 caratteri della
Fase 8 perché un'etichetta lunga non deve far fallire una pubblicazione
legittima; posizione fisica, costi, note e quantità private non lo sfiorano.

**Una guardia su `prosrc` deve leggere il codice, non la prosa.** Le guardie
fail-closed della `20260926091000` stanno nella migrazione e non in una griglia,
perché una migrazione futura che allarghi la superficie deve fallire mentre
viene applicata. Quella che vieta al fanout di ricopiare i predicati della
Cantina pubblica confrontava `pg_proc.prosrc` con un elenco di nomi vietati — e
`prosrc` include i commenti, così il commento che spiega quali predicati *non*
vengono riletti li nominava e la guardia intercettava se stessa: la migrazione
non poteva applicarsi su nessun database. Ora il confronto avviene sul corpo con
i commenti di riga rimossi, per tutti e tre i controlli di quella guardia: i due
positivi ne uscono più stretti, perché un commento non può più soddisfarli. I
casi 56 e 57 della `12k` misurano le due direzioni della normalizzazione — un
nome vietato nel solo commento deve tacere, lo stesso nome nel codice eseguibile
deve continuare a parlare. Regola generale: una guardia che ispeziona il
sorgente di una funzione normalizza i commenti prima del confronto, altrimenti
misura ciò che il codice dichiara invece di ciò che esegue.

Prova: `supabase/tests/12k_cantina_follow.sql`, 57 invarianti, cablata nel gate
`Supabase DB regression` ed eseguita 57/57 il 26 settembre 2026 sullo stack
effimero della CI, insieme a `12i` 21/21 e `12j` 35/35. L'esito è stato letto
dal log del job: un check verde non dice quali griglie hanno girato.

## Confezione originale e consegna del venditore (28 settembre 2026)

Tre concetti che il linguaggio comune confonde e che il database tiene separati
per sempre.

**A — confezione originale del prodotto.** Descrive *cosa si compra*: nessuna
confezione originale, cofanetto, cassa di legno, confezione multipla. È una
proprietà dell'annuncio, non del vino: la stessa bottiglia può essere venduta
oggi nel suo cofanetto e riannunciata domani senza, e `confezione_multipla_originale`
deve restare compatibile con la futura evoluzione 1→N di `listing_bottle_units`.
Per questo vive su `public.listings` (`confezione_originale_tipo`,
`confezione_originale_foto`) e non su `wines`, e non ha niente a che vedere con
lo stoccaggio fisico di `bottle_units`.

**B — imballaggio di spedizione.** È la Fase 7c: `listings.imballaggio_codice` è
un codice di listino di `public.packaging_options`, con un prezzo, che decide
*come la merce viene protetta in transito*. Non va rinominato, non va riusato e
non va riletto come confezione originale. I due concetti hanno campi propri
perché un giorno cambieranno per ragioni diverse.

**La distinzione che si perde più facilmente.**
`nessuna_confezione_originale` significa che il prodotto non è venduto con
cofanetto, cassa o confezione originale. **Non** significa che la spedizione non
richieda imballaggio: quella bottiglia va protetta esattamente come le altre. Il
contrario vale allo stesso modo: cofanetto, cassa e confezione multipla
descrivono una parte di ciò che si compra e **non attestano nessuna idoneità al
trasporto**. Un commento durevole sulla colonna lo dice, perché è la confusione
che prima o poi qualcuno commetterà leggendo solo il nome del campo.

**C — consegna del venditore alla rete logistica.** `handoff_venditore` dice
soltanto come il pacco entra nella rete: `dropoff_pudo` o `ritiro_domicilio`. È
un campo distinto da A e da B. Il drop-off presso un punto di ritiro è lo
**standard di prodotto**, il ritiro a domicilio l'alternativa; ma lo standard non
viene scritto nel database come scelta dell'utente. Il campo resta NULL finché il
venditore non sceglie davvero: una preferenza suggerita dall'interfaccia e una
dichiarazione del venditore non sono lo stesso fatto, e solo la seconda può
vincolare una spedizione. Il default lo propone la UI, in modo visibile e
reversibile.

**Nessun prezzo e nessun provider sono decisi qui.** Il pacchetto fondativo non
introduce sovrapprezzi, tariffe, corrieri, hub, associazione a un PUDO reale né
alcuna superficie economica: commissione, importi dell'ordine, payout, checkout
e `packaging_options` restano invariati. Chi aggiungerà il prezzo del ritiro a
domicilio lo farà in un pacchetto proprio, con le regole di denaro della 7b/7d.

Superficie: le tre colonne non entrano in nessun `GRANT UPDATE` del client e si
scrivono solo da `public.listing_logistica_dichiara(uuid, text, text[], text)`,
owner-only sull'identità del chiamante. `public.public_listings` espone A e
**non** C: la consegna alla rete logistica è una preferenza operativa del
venditore, non un dato di catalogo. Nessun backfill: gli annunci anteriori alla
migrazione restano leggibili e acquistabili con i campi NULL, che significano
«non dichiarato» e mai «nessuna confezione».

### Le porte verso `attivo`, tutte

Un cancello vale quanto la porta più debole che lo aggira, quindi le porte si
enumerano invece di fidarsi della prima che si trova. Verso `stato = 'attivo'`
scrivono tre famiglie di codice, non una.

1. **`public.listing_pubblica`** — la pubblicazione del venditore. **Guardata.**
2. **`private.moderazione_annuncio_transizione` con `p_stato = 'attivo'`**, cioè
   `public.moderazione_annuncio_ripristina` della 9b. **Guardata**, sul solo ramo
   `attivo`. La prima stesura di questa fondazione guardava solo la porta 1 e
   dichiarava la porta 2 come limite deliberato: era sbagliato. Non è un debito,
   è un invariante di pubblicazione, e un contratto che si aggira con un
   ripristino non è un contratto. Le altre transizioni della moderazione —
   `in_revisione`, `modifiche_richieste`, `sospeso`, `rifiutato` — non sono
   toccate: servono proprio a chiedere al venditore i dati che mancano, e
   vincolarle avrebbe chiuso la via d'uscita invece di aprirla.
3. **Il rilascio di una prenotazione**, `riservato → attivo` quando un ordine
   scade, viene annullato o rimborsato (migrazioni 7, 7b, 7c). **Non guardata, ed
   è deliberato**: ripristina uno stato precedente invece di entrare in vendita, e
   vincolarla lascerebbe la merce bloccata in `riservato` quando un pagamento non
   va a termine — esattamente il difetto che le regole di denaro vietano. Chi
   volesse guardarla toccherebbe i percorsi di pagamento, che sono un pacchetto
   proprio.

La regola, in una riga: gli annunci **già** `attivo` alla migrazione non vengono
toccati e restano pubblici e acquistabili con i campi NULL; ogni ingresso
**futuro** in `attivo` pretende entrambe le dichiarazioni, legacy compreso. Non
serve distinguere annunci legacy da annunci nuovi al momento della riattivazione:
se un vecchio annuncio vuole tornare in vendita, prima dichiara.

### Nessun vicolo cieco: la matrice degli stati dichiarabili

Un cancello che chiede un dato senza lasciare aperta una porta per scriverlo non
è un cancello, è un muro. La prima stesura del gate lasciava la porta del
venditore sui soli tre stati di `listings_update_own` e dichiarava come
conseguenza operativa che un legacy sospeso sarebbe tornato in vendita passando
per `in_revisione`/`modifiche_richieste`. Quella conseguenza era incompleta, e
la parte mancante era una regressione: `moderazione_annuncio_ripristina` riporta
ad `attivo` da quattro stati, e da **`rifiutato` non esiste nessuna
transizione** verso uno stato dichiarabile. Un annuncio rifiutato senza i nuovi
metadati non poteva né compilarli né essere ripristinato: murato.

Perciò `public.listing_logistica_dichiara` accetta anche `sospeso` e
`rifiutato`. L'eccezione riguarda **solo i tre campi logistici**: la policy
`listings_update_own`, il `GRANT UPDATE` delle colonne normali e gli stati
modificabili del frontend non sono stati toccati, e quei due stati non hanno un
acquisto in corso, quindi completarli non sfiora il denaro. La matrice finale:

| stato | dichiara | perché |
| --- | --- | --- |
| `bozza` | sì | non ancora pubblicato |
| `modifiche_richieste` | sì | tornato al venditore per correzioni |
| `attivo` | sì | pubblico e modificabile dalla 20260819090000 |
| `sospeso` | sì | nessun acquisto in corso, la moderazione può ripristinarlo |
| `rifiutato` | sì | idem, ed era l'unico vicolo cieco senza uscita |
| `in_revisione` | no | la moderazione sta leggendo la riga; l'uscita è `modifiche_richieste`, che dichiara |
| `riservato` | no | un acquisto è in corso proprio su questi dati |
| `venduto` | no | transazione conclusa |
| `scaduto` | no | terminale: nessuna porta lo riporta ad `attivo`, quindi nessun cancello lo blocca |

Incrocio finale, che è il controllo che conta: dei quattro stati da cui la
moderazione può tentare il ritorno in vendita, tre dichiarano direttamente e
`in_revisione` dichiara dopo una transizione. Non resta nessuno stato in cui il
cancello pretenda un dato che il venditore non possa scrivere.

Il motore di moderazione è stato ricreato con `create or replace` dalla sua
definizione **effettiva** più recente, non dalla prima che nomina la funzione: la
9b `20260810180000` riga 642, dopo aver verificato che nessuna migrazione
successiva la ridefinisca e che nessuna `alter function` la tocchi (la 12c la
chiama e ne modella una speculare per il Club, senza cambiarne il corpo). Il
diff contro la 9b è di undici righe — due `declare`, due colonne in più nel
`select ... for update` e il cancello prima dell'`UPDATE`. I privilegi non sono
ridichiarati perché `create or replace function` conserva l'ACL. Il controllo sta
sulla riga già lockata, non su una rilettura. Nessun helper booleano condiviso:
la porta del venditore deve dire *quale* delle due dichiarazioni manca, la
moderazione parla allo staff con un messaggio neutro, e un predicato comune
avrebbe servito un chiamante su due senza ridurre nulla.

Prova: `supabase/tests/12l_listing_logistics_metadata.sql`, 48 invarianti,
cablata nel gate `Supabase DB regression`. I casi 32-38 coprono le due porte
guardate e il ciclo completo di un annuncio legacy; 39-41 provano che il resto
della moderazione è invariato; 42-48 percorrono la matrice qui sopra riga per
riga, compresi il ripristino da `rifiutato` e quello da `sospeso` che prima
erano impossibili. **NON VERIFICATO** alla scrittura: mai eseguita, l'ambiente
di sviluppo non ha né CLI Supabase né Docker attivo.

## Prove di spedizione e cancello di preparazione (28 settembre 2026)

Migrazione `20260928210000_shipping_evidence_gate.sql`.

**Il difetto chiuso.** Fino a questa migrazione `public.ordine_segna_spedito`
accettava anche lo stato `pagato`. Un venditore poteva portare un ordine da
`pagato` a `spedito` senza aprire la preparazione, senza checklist e senza una
sola fotografia — e in caso di contestazione non esisteva nulla che dicesse come
la merce fosse partita. **Un ordine non può più saltare `pagato → spedito`**:
l'unico stato di partenza ammesso è `in_preparazione`, e in più
`private.ordine_spedizione_pronta()` deve dire di sì.

**L'autorità delle prove è `private.order_shipping_evidence`**, non
`orders.imballaggio_foto`. La tabella conserva tipo, caricatore (sempre
`auth.uid()`, mai un parametro), percorso, istante e `superseded_at`. La
sostituzione non cancella: marca la precedente e inserisce la nuova, così lo
storico resta verificabile. Un indice parziale
`(order_id, evidence_kind) where superseded_at is null` è il vincolo vero della
regola «una sola prova corrente per tipo»: non dipende dal fatto che la RPC si
ricordi di marcare quella prima. RLS attiva **senza policy**, più `revoke all`
dai ruoli client: si passa solo dalle due porte `SECURITY DEFINER`.

**`orders.imballaggio_foto` è una proiezione di compatibilità**, riscritta dal
database a ogni registrazione con le sole prove CORRENTI. Non è più una colonna
che il client possa popolare: mandare una stringa qualsiasi non crea una prova,
e nessuna lettura deve trattarla come autorità — né in SQL né nel frontend.

**Due tipi, e solo due.** `collo_finale` (il collo chiuso) è **obbligatoria** ed
entra nel cancello; `interno_pre_chiusura` è **facoltativa** e non ci entra: è
documentazione utile in contestazione, non una condizione per spedire. L'elenco
è un `check` sulla colonna: un terzo tipo non si aggiunge dal codice applicativo.

**Stesso bucket privato delle contestazioni, `dispute-evidence`.** Prova di
preparazione e prova di contestazione appartengono al fascicolo dello stesso
ordine: due bucket significherebbero due formati di percorso, due politiche e
due TTL da riconciliare a mano per mostrarle insieme. Restano il limite di
5 MiB, il solo `image/webp` e la sanitizzazione per ricodifica (è la ricodifica
a togliere EXIF e GPS, non un filtro sui metadati). La policy di INSERT si
estende di **un ramo solo** — il venditore di *quell'ordine*, finché lo stato è
`pagato` o `in_preparazione` — e i due rami delle contestazioni sono riportati
identici. `private.prova_ordine_depositata()` estende l'immutabilità alle prove
di spedizione, correnti **o sostituite**: una prova sostituita è ancora citata
dallo storico, quindi il suo oggetto deve continuare a esistere.

**Il riuso del bucket ha richiesto di stringere la policy di SELECT, e questo è
il punto più delicato della migrazione.** La regola in vigore dalla
`20260923160000` diceva: «admin, oppure compratore o venditore dell'ordine, su
qualunque oggetto sotto `<order_id>/`». Finché sotto quel prefisso c'erano solo
prove di contestazione — depositate da chi le aveva caricate, in una pratica
aperta — era la regola giusta. Depositarci anche le fotografie
dell'imballaggio l'avrebbe trasformata in **una finestra permanente del
compratore sulle prove di spedizione di ogni ordine, senza alcuna
contestazione**. E il percorso non è un segreto che protegga: `imballaggio_foto`
è leggibile da entrambe le parti e contiene i percorsi esatti. È la policy a
dover negare, mai l'ignoranza del nome.

Il ramo del compratore ora chiede due cose e non una: che sia parte
dell'ordine **e** che l'oggetto sia o un proprio caricamento
(`split_part(name, '/', 2) = auth.uid()`) o un percorso depositato in una
contestazione (`private.prova_contestazione_depositata(name)`). È esattamente il
confine del fascicolo: finché una prova non è citata da `disputes.foto` o
`venditore_foto` resta del venditore; dal deposito in poi segue le regole della
contestazione e il compratore la legge, perché è su quella che deve poter
rispondere. Il ramo del venditore e quello dell'admin non cambiano, e
`has_role()` resta **fuori** dalla sottoquery su `public.orders`, che è protetta
da RLS. Un effetto collaterale voluto: si chiude anche la finestra fra
`upload` e registrazione, in cui un oggetto orfano del venditore era leggibile
dal compratore. Regressioni: casi 54-57 della 12m.

**Nessuna URL persistita.** Il bucket è privato: il database conserva il
percorso, e la lettura produce URL firmate a 15 minuti al momento in cui
servono. Il frontend non costruisce percorsi e non riceve quelli privati.

**Il cancello è riusabile, ed è il punto di aggancio del futuro fornitore.**
`private.ordine_spedizione_pronta(uuid)` risponde sulla riga: ordine
`in_preparazione`, `preparazione_confermata_at` valorizzata, sei voci canoniche
di `private.imballaggio_checklist_voci()` tutte spuntate, prova corrente
`collo_finale` caricata dal venditore dell'ordine, pagamento `paid`. Quando
arriverà un adattatore logistico, **`createShipment`/`generateLabel` devono
interrogare questa funzione prima di creare una spedizione**, non riscrivere la
condizione: una seconda copia della regola è esattamente il modo in cui il
bypass tornerebbe. Questo work package non integra nessun fornitore, nessun QR,
nessuna etichetta reale, nessun PUDO reale, nessuna API di tracking, nessun
prezzo logistico e nessuna assicurazione.

**La checklist ha sei voci canoniche**, dichiarazioni di sicurezza e non più le
quattro voci fotografiche della 7c (`foto_frontale` e le altre): erano spunte
che *affermavano* una fotografia senza che ne esistesse una, e la fotografia ora
si carica davvero. `private.imballaggio_checklist_completa(jsonb)` conta totale,
distinti e spuntati contro l'elenco: «più qualcosa» non è completa e un ID
inventato non sostituisce quello che manca. La copia TypeScript in
`frontend-next/src/lib/orders/imballaggio-checklist.ts` serve ad accendere un
bottone, non a decidere: il suo test rilegge la migrazione e fallisce quando le
due divergono.

**L'evento di conferma nasce solo nella transizione reale.** La migrazione
additiva `20260929083156_shipping_preparation_confirmation_event.sql` chiude un
difetto trovato in audit sulla versione distribuita: `ordine_prepara_spedizione`
rendeva idempotente l'istante `preparazione_confermata_at` con un `coalesce`, ma
poi decideva l'evento `shipping_preparation_confirmed` sulla sola condizione
«l'istante non è nullo». Risultato: ogni risalvataggio conforme di una
preparazione già confermata aggiungeva un evento di audit identico, e il
registro diceva N conferme dove ce n'era una. Ora la transizione è calcolata
prima dell'`update` (`v_completa and v_collo and preparazione_confermata_at is
null`) e solo quella emette l'evento. Una conferma che decade — prova sostituita
o checklist rotta — e poi si rifà torna a essere una transizione vera e produce
il suo evento: il caso 40 della 12m conta infatti tre conferme su O1, che sono
tre transizioni reali. La 20260928210000 **non è stata modificata**: era già
stata applicata al branch Supabase Preview della PR #165 e quindi congelata; la
regola di immutabilità vale anche per i branch di anteprima.

Prova: `supabase/tests/12m_shipping_evidence_gate.sql`, 59 casi, e la
regressione `supabase/tests/7c_consegna_imballaggio.sql`, 22 casi, entrambe
cablate nel gate `Supabase DB regression`. Eseguite sull'HEAD esatto
`3e7c26f1b3711f24a95e314f2b3f09bd3a79e8fb` della PR #165: **12m 59/59**, **7c
22/22**, con 12e 10/10, 12g SQL 7/7, 12h 21/21, 12i 21/21, 12j 35/35, 12k 57/57,
12l 48/48, dinieghi di ruolo 12f PASS, MFA REST 13/13 ed E2E 12g PASS su 177
controlli; nessun movimento economico e residui di pulizia a zero. Il caso 59
prova in particolare che risalvare senza modifiche una preparazione già
confermata non sposta l'istante e non duplica l'evento.

## Guida contestuale di preparazione del pacco (29 settembre 2026)

Il pannello di preparazione della WP3 chiedeva le stesse quattro frasi generiche
a una bottiglia nuda e a una cassa di legno. La WP4 le rende contestuali, e lo fa
senza toccare il database: cinque decisioni durevoli, tutte sul lato lettura.

**Le istruzioni derivano dalla confezione dichiarata sull'annuncio.**
`confezione_originale_tipo` sceglie quale guida leggere — titolo, introduzione,
passi numerati — e come è scritta la sesta voce della checklist. Il dominio è
puro (`frontend-next/src/lib/orders/guida-imballaggio.ts`): nessun JSX, nessuna
lettura, cinque guide costanti e tre etichette.

**La sorgente è la lettura da proprietario, anche dopo la vendita.** Non
`public_listings`: quella vista filtra `stato = 'attivo'`, e l'annuncio dietro un
ordine da preparare è `venduto`, quindi da lì non uscirebbe più. Si legge la
tabella `listings` con `ListingService.mioAnnuncio()`, sotto `listings_select_own`,
che filtra sul venditore e sullo stato non guarda affatto. Le tre colonne entrano
in `COLONNE_PROPRIETARIO`, dove il `GRANT` per colonna della 20260928120000 le
concedeva già: nessun grant nuovo, e una colonna fuori dall'allowlist non darebbe
un campo vuoto ma un `42501` su tutta la lettura.

**L'attributo resta dell'annuncio: niente viene copiato sull'ordine.** L'ordine
ha già `listing_id`. Congelare lì la confezione creerebbe una seconda sorgente
dello stesso fatto, che divergerebbe alla prima modifica dell'annuncio, e
sarebbe una migrazione per un dato che serve solo a scegliere quali frasi
mostrare. La lettura vive nell'hook dell'ordine, la chiede il solo venditore ed è
isolata: se fallisce, il pannello lo dichiara e mostra la guida generale, mentre
l'ordine continua a rendersi.

**NULL è «non dichiarata», mai «nessuna confezione originale».** Gli annunci
anteriori alla 20260928120000 ricevono la guida prudente — quella che protegge
ciò che *potrebbe* esserci — e la sesta voce condizionale «se presente». È la
stessa regola già scritta per il catalogo, riaffermata dove sarebbe più comodo
violarla: un pannello che attesta l'assenza di un cofanetto che nessuno ha mai
negato farebbe firmare al venditore una dichiarazione falsa.

**Il tipo di confezione cambia la lingua, non il cancello.** Gli ID della
checklist restano i sei canonici e la sostituzione della sesta etichetta avviene
per identità, dentro lo stesso `.map` sull'elenco canonico. Può farlo perché
`private.imballaggio_checklist_completa()` legge `id` e `done` e la `label` la
registra senza confrontarla: il testo che si salva è esattamente la frase che il
venditore ha letto mentre spuntava. `preparazione_confermata_at` e
`ordine_segna_spedito` restano le uniche autorità, e nessuna condizione
dell'interfaccia sfiora il tipo di confezione — se lo facesse, un annuncio
legacy avrebbe un cancello diverso da uno scritto oggi, e la differenza sarebbe
invisibile.

**Due domini fotografici convivono e non si mescolano.** Le foto della confezione
vengono dal bucket pubblico `annunci`, passano dal risolutore già indurito e sono
*reference* del prodotto, in sola lettura: dal pannello non si caricano, non si
sostituiscono, non si cancellano. Le prove della WP3 stanno nel bucket privato,
hanno URL firmate che scadono, e sono le sole di cui il database tenga conto. Il
pannello lo dice per iscritto, perché due griglie di immagini nella stessa
schermata si confondono se nessuno spiega che cosa sono.

Prove: `frontend-next/src/lib/orders/guida-imballaggio.test.ts` (22),
`src/services/guida-imballaggio-proprietario.test.ts` (9),
`src/hooks/ordine-contesto-annuncio.test.ts` (6) e
`src/components/vinea/orders/seller-prep-contestuale.test.ts` (18).

## Fascicolo prove della contestazione (29 settembre 2026)

Migrazione `20260929140000_dispute_evidence_dossier.sql`.

**1 — Un read model, non un secondo sistema di contestazioni.** Il fascicolo
amministrativo vive nella coda esistente: `moderation_dispute_queue` conserva le
33 colonne già distribuite nello stesso ordine e ne aggiunge dieci in coda;
`codaContestazioni()` resta l'unica porta del servizio e `ModerationPanelClient`
il solo pannello. Le due viste nuove proiettano prove pre-spedizione e tracking,
ma non esiste una nuova tabella evidence, una seconda RPC di coda o un lifecycle
parallelo. Le cinque porte di presa in carico, revisione, nota, decisione e
risoluzione non vengono modificate né chiamate dal dossier: **il fascicolo legge,
non decide**.

**2 — Le tre classi fotografiche sono prove di natura diversa e non si
mescolano.** (A) immagini dell'annuncio e della confezione originale dichiarata:
riferimento pubblico del prodotto; (B) prove pre-spedizione WP3 del venditore:
stato del pacco prima della partenza; (C) fotografie depositate nella pratica da
compratore e venditore: accusa e difesa. Restano in sezioni titolate e contenitori
distinti. Una foto di catalogo non diventa prova di imballaggio solo perché viene
mostrata accanto alla pratica.

**3 — L'annuncio collegato non è uno snapshot storico.** La coda fa un `left
join` sulla riga corrente di `public.listings`: mantiene visibile la pratica se
l'annuncio non è raggiungibile, ma non conserva la versione dell'annuncio al
momento dell'acquisto. L'interfaccia lo dichiara come «dati dell'annuncio come
sono adesso». Anche qui `confezione_originale_tipo = NULL` resta **non
dichiarata**, mai reinterpretata come `nessuna_confezione_originale`; le
etichette riusano il dominio logistico già esistente.

**4 — Le prove WP3 sostituite restano materiale probatorio.** La vista
`moderation_dispute_shipping_evidence` espone una lista chiusa senza
`uploader_id`, porta sia righe correnti sia righe con `superseded_at`, e calcola
`is_current = (superseded_at is null)`. Fuori da una contestazione interessa
l'ultima prova; dentro una contestazione conta anche che una fotografia sia
stata sostituita e quando. L'interfaccia quindi marca «Corrente»/«Sostituita» e
non filtra lo storico.

**5 — Gli oggetti privati si firmano al momento della lettura, in un solo
giro.** I percorsi di `disputes.foto`, `venditore_foto` e delle prove WP3 vengono
deduplicati e passati a `createSignedUrls(..., 15 * 60)` sul bucket privato
`dispute-evidence`; nessun `storage_path` esce nel contratto UI e nessuna URL
firmata è persistita. Un percorso che non riceve una firma non produce un
riquadro muto; un errore di firma ferma il fascicolo. Le immagini pubbliche di
annuncio e confezione passano invece dallo stesso risolutore indurito del
catalogo, estratto in `lib/images/url-annuncio.ts`: nessun `getPublicUrl` per
oggetti privati e nessun URL Supabase composto a mano nel dossier.

**6 — Le viste sono porte admin chiuse; lo Storage non cambia.** Le tre viste
usano `security_invoker = off`, `security_barrier = true`, lista di colonne
esplicita e il predicato interno `public.has_role((select auth.uid()), 'admin')`;
`anon` e `public` non hanno grant, `authenticated` ha il solo `SELECT`. L'audit
della policy WP3 ha confermato che `dispute_evidence_participants_select` ha già
un ramo admin esterno alla sottoquery RLS sugli ordini: il moderatore può firmare
l'oggetto. Perciò la migrazione non crea, modifica o allarga alcuna policy
Storage. Se quel ramo viene meno, la soluzione non è aprire il bucket: il dossier
deve fallire chiuso finché non esiste una porta deliberata e stretta.

**7 — Consegna registrata non significa POD del vettore.** Corriere, tracking,
`spedito_at`, `consegnato_at`, `ricezione_confermata_at` e gli eventi del nostro
dominio sono contesto, non attestazioni del provider. Nessun provider logistico
è integrato e non esiste un dato POD: il pannello scrive «POD vettore: non
disponibile» e spiega che arriverà con il provider, senza inferirlo da
`consegnato_at`, senza nuova colonna e senza deep-link al sito di un corriere.
Il pacchetto non aggiunge inoltre azioni economiche: importi e payout già
presenti nella coda restano invariati e nessuna vista nuova espone denaro.

**8 — Un fascicolo parziale non può sembrare intero.** PostgREST tronca una
risposta più lunga di `max_rows` senza produrre un errore: sulle letture figlie
della coda — note, timeline, prove WP3, tracking — significherebbe decidere su
prove mancanti senza saperlo. Ogni lettura figlia chiede quindi finestre da 500
righe con `count: "exact"` e avanza finché il conteggio conferma di aver letto
tutto, con un ordinamento che include sempre la chiave perché due righe dello
stesso istante non hanno un ordine garantito e una finestra instabile
ripeterebbe una riga saltandone un'altra. Oltre venti finestre la lettura
fallisce con `Phase9Error`. La regola per chi aggiunge una proiezione figlia:
**mai una `.select()` senza tetto né finestra**, e se il tetto viene raggiunto
si fallisce ad alta voce invece di consegnare meno righe di quante ne esistano.

Prove: `frontend-next/src/services/phase9/dispute-dossier.test.ts` (28),
`src/components/vinea/moderation/dispute-dossier.test.ts` (29) e la regressione
`src/services/phase9/moderation-service.test.ts` (41), tutte verdi. La griglia
`supabase/tests/12n_dispute_evidence_dossier.sql` contiene 50 casi, è cablata nel
gate `Supabase DB regression` ed è stata eseguita davvero sullo stack effimero
del gate con esito **50/50** (PR #169, squash `d17f9ab`).

## Fondazione economica della logistica (29 settembre 2026)

Migrazione `20260930090000_logistics_economic_foundation.sql`. Dominio nuovo:
non integra alcun vettore, non entra nel checkout, non muove denaro.

**1 — Un listino di fornitura non è una API pubblica.** Le undici tabelle
autoritative stanno in `private` (`logistics_packaging_skus`,
`pack_definitions`, `pack_lines`, `pack_fulfillment_orders`,
`pack_fulfillment_order_lines`, `packaging_stock`, `shipping_rates`,
`rate_surcharges`, `fulfillment_costs`, `quote_config`, `quotes`) e non hanno
alcun grant per `anon` o `authenticated`. Le sole porte sono funzioni
`public.*` `security definer` con `set search_path = ''`. Un costo di
fornitura leggibile dal browser sarebbe un listino all'ingrosso pubblicato;
qui non esiste nemmeno la superficie per chiederlo.

**2 — `public.packaging_options` resta il dominio 7c.** Descrive le modalità di
consegna (`kit_domicilio`, `centro_partner`, `punto_quartiere`), non gli
imballaggi fisici. WP6A non la rinomina, non la riconverte, non ne altera la
semantica e non la usa come scorciatoia: il catalogo fisico è
`private.logistics_packaging_skus`, tabella distinta. Riciclare una tabella
perché il nome somiglia è il modo più rapido di far quadrare i conti oggi e
sbagliarli per sempre.

**3 — Una sola autorità sull'8%.** Il margine resta
`marketplace_config.margine_obiettivo_bps`, riletto dal motore via
`private.marketplace_config_corrente()` e `private.marketplace_totale_cents()`.
Il dominio logistico non ha una propria colonna di commissione, nessun default
`800`, nessun `logistics_commission_rate`. La commissione esce dal preventivo
come **componente separata**: mai dentro packaging, distribuzione imballaggi,
trasporto, tecnologia, fulfillment, buffer logistico, upgrade dell'acquirente,
decurtazione al venditore o totale logistico. Due copie della stessa
percentuale divergono, e la divergenza si scopre su una fattura.

**4 — La rotta è generica, i fornitori sono dati.** `origin_kind` e
`destination_kind` valgono `pudo` o `domicilio` e coprono le quattro rotte del
modello prodotto, upgrade dell'acquirente e ritiro al domicilio del venditore
compresi. `provider_code` e `service_code` sono testo configurato: nessun
`check (provider_code in (...))`, nessun nome commerciale in un file di
runtime. Un vettore scelto domani è una riga, non un deploy.

**5 — Un preventivo emesso è una promessa, quindi è immutabile.** La riga in
`private.logistics_quotes` conserva le componenti e gli identificativi di
versione (packaging, tariffa, tariffa di destinazione, tariffa di origine,
configurazione di preventivo, configurazione marketplace) che hanno prodotto
quel numero. Un trigger la difende anche da uno scrittore privilegiato. Per la
stessa ragione «versionare» non significa modificare: la riga corrente si
chiude con `effective_to` e ne nasce una nuova, perché un preventivo di ieri
deve restare ricostruibile.

**6 — Aritmetica intera, niente virgola mobile.** Centesimi e bps sono
`integer`; l'arrotondamento è half-up esplicito (`((base * bps) + 5000) /
10000`) e il volume è `ceil(l * w * h / 1000)` cm³, senza divisori volumetrici
inventati. Il motore fallisce chiuso quando manca la tariffa: preferibile un
rifiuto a un totale plausibile.

**7 — Un costo di periodo non si spalma su una spedizione.** `monthly_fee`,
`setup` e `storage` non hanno componente di preventivo: `quote_component` resta
`NULL`. Allocare un canone mensile a un singolo pacco produrrebbe un prezzo che
dipende da quanti pacchi passeranno quel mese, cioè da un dato che al momento
del preventivo non esiste.

**8 — Il buffer logistico non è la commissione.** È configurazione separata,
può valere zero, e nel seed vale zero: un valore neutro di partenza, non un
prezzo commerciale deciso da una migrazione. Nessun listino, nessuna tariffa,
nessun costo di fulfillment è seminato; tutto entra dalle sette porte admin,
ciascuna con `auth.uid()`, `has_role(..., 'admin')`, rate limit e nessuna
riscrittura in place dello storico.

**9 — WP6A non tocca il denaro.** `orders`, `payments`, `payouts`, `balance_*`,
`order_checkout_reserve` e Stripe restano invariati; lo snapshot legacy
`imballaggio_*` sull'ordine non viene riscritto. `logistics_quote_conferma`
lega preventivo e ordine e si ferma lì, con ramo di replay idempotente.
L'integrazione nel checkout è **WP7** ed è l'unico luogo in cui il preventivo
potrà diventare un addebito.

Prove: `frontend-next/src/services/logistics/` — servizio preventivo, servizio
configurazione e guardrail sulla sorgente — dentro i **2131 test** della suite
estesa, che è ora la soglia `MIN_TESTS` in CI. La griglia
`supabase/tests/12o_logistics_economic_foundation.sql` è cablata nel gate
`Supabase DB regression` ed è stata **eseguita davvero** sullo stack effimero
del gate con esito **78/78**, accanto a 12l 48/48, 12m 59/59, 12n 50/50 e 7c
22/22, zero residui di fixture.

**10 — I tre difetti trovati erano della griglia, non del dominio.** Meritano di
restare scritti perché ciascuno avrebbe potuto far modificare una migrazione
corretta per compiacere una prova sbagliata. (a) La griglia ritirava la
configurazione seminata con `now() - interval '1 hour'`: su uno stack effimero
quella riga ha l'età di `supabase start`, e una chiusura nel passato viola
`logistics_quote_config_finestra`; il ritiro corretto usa `greatest(effective_from
+ interval '1 microsecond', now() - interval '1 hour')`. (b) Il controllo sulle
porte confrontava `proconfig` con `search_path=`, mentre PostgreSQL conserva il
valore virgolettato `search_path=""` — l'idioma già documentato in
`supabase/tests/README.md` e usato dalla 9a. (c) Un caso pretendeva
`imballaggio_cents` e `addebito_totale_cents` nulle sull'ordine, impossibile: la
prima è `not null default 0` dalla 7c e la seconda è generata. L'invariante vero
— la conferma non muove quelle colonne — è ciò che il caso misura adesso.

## Instradamento logistico della Beta e contratto corriere (1 ottobre 2026)

WP6B, migrazione `20260930170000_logistics_beta_routing.sql` e strato
provider-neutral in `frontend-next`. WP6A aveva dato l'economia; qui si decide
**chi porta il pacco e per quale tratta**, e si scrive il contratto del corriere
senza implementarne nessuno. Le decisioni che seguono sono durevoli: valgono
oltre la Beta e vanno riaperte esplicitamente, non erose da una feature.

**1 — Né l'acquirente né il venditore scelgono il corriere.** Non esiste un
selettore di vettore in nessuna superficie, e non deve comparirne uno. Il
venditore sceglie una cosa sola, la modalità di consegna del pacco alla rete
(`dropoff_pudo` o `ritiro_domicilio`); l'acquirente sceglie il punto di ritiro
di destinazione. Il vettore non è una preferenza dell'utente: è il risultato di
un vincolo di copertura e di un listino.

**2 — È Vinea ad assegnare `provider_code` e `service_code`.** L'assegnazione è
di `private.logistics_service_assegna`, che sceglie fra i servizi compatibili
con la capability **esatta** della rotta. Nessuna capability è implicita e
nessuna è derivata: un servizio che copre `PUDO_TO_PUDO` non copre
`HOME_TO_PUDO` finché qualcuno non lo dichiara in
`private.logistics_service_capabilities`.

**3 — Le capability sono dati di configurazione, mai un ramo di codice.**
Provider e servizi sono stringhe opache versionate; la griglia di copertura è
una tabella. Un `if providerCode === "<nome corriere>"`, ovunque, sposterebbe
nel codice una decisione commerciale che oggi cambia senza rilascio e senza
migrazione — e i nomi commerciali sono esattamente ciò che cambia più spesso.
Per questo nel codice TypeScript non compare nessun corriere per nome, e i test
lo verificano sui sorgenti.

**4 — In Beta la destinazione è sempre un punto di ritiro.** `PUDO_TO_HOME` e
`HOME_TO_HOME` esistono come etichette nel `check` della migrazione perché la
griglia è generica, ma sono fuori perimetro: nessun servizio le dichiara e il
tipo `ShippingCapability` lato TypeScript ammette solo `pudo_to_pudo` e
`home_to_pudo`, così che nessuno ne scriva il ramo prima che la decisione sia
presa.

**5 — La messaggistica non è un atto logistico.** Un accordo preso in chat non
cambia la rotta. Nessun percorso di messaggistica scrive
`private.logistics_shipment_plans`, e il trigger
`logistics_shipment_plans_rotta_congelata` lega anche gli scrittori che oggi non
esistono: una porta è una promessa, un trigger è un vincolo.

**6 — Le prove fotografiche sono due e sono entrambe obbligatorie.**
`interno_pre_chiusura` (imballaggio ancora aperto) e `collo_finale` (pacco
chiuso), entrambe **correnti**. La 7c/WP3 ne chiedeva una sola e trattava
l'altra come facoltativa: quella asimmetria rendeva indimostrabile la
contestazione sul contenuto, che è il caso che conta. Il cancello è
`private.ordine_spedizione_pronta`, che ora somma preparazione confermata,
checklist canonica completa, entrambe le prove correnti, pagamento incassato
**e** rotta pronta.

**7 — Le prove si congelano alla conferma della preparazione, la rotta più
tardi.** Due confini deliberatamente diversi: le prove non si correggono dopo
`preparazione_confermata_at` se non con una riapertura strutturale, mentre la
rotta resta modificabile finché `private.logistics_label_ready` non diventa
vera. La prova documenta un istante e non va rifatta a posteriori; la rotta è
una scelta finché non è stata consegnata a qualcuno.

**8 — `private.logistics_label_ready(order_id)` è l'autorità, e non ha copie.**
È il cancello WP3 esteso alla rotta, non un secondo cancello parallelo. Il
TypeScript **non** lo riscrive e non ne deduce il verdetto: l'orchestratore
riceve una porta (`LetturaProntezza`) che interroga quella funzione lato server
ed è fail-closed su tre esiti — no, guasto della porta ed eccezione fermano
tutti e tre la chiamata al fornitore, ma solo «no» è un rifiuto e gli altri due
sono un guasto da segnalare. Un cancello duplicato in TypeScript sarebbe un
cancello che diverge.

**9 — `ShipmentProvider` è distinto da `PackagingProvider`, e resterà tale.** Il
corriere e il fornitore dell'imballaggio sono due domini, due cataloghi, due
cicli di vita; `public.packaging_options` resta il dominio 7c, non rinominato e
non riconvertito. Un nome unico li avrebbe fatti collassare alla prima
implementazione reale. Il contratto ha nove metodi (punti di destinazione e di
origine, preventivo, creazione, etichetta, annullamento, tracciamento, webhook
di tracciamento, prova di consegna) e vive in
`frontend-next/src/services/types.ts` con gli altri contratti di servizio.

**10 — L'unico adattatore che esiste è finto, e non è raggiungibile dal
prodotto.** `createFakeShipmentProvider` non fa rete: nessun `fetch`, nessuna
credenziale, nessun URL risolvibile (usa solo il dominio riservato `.invalid`),
e i suoi codici sono anonimi (`provider_a`, `service_a`, `network_a`). Nessun
componente, pagina o servizio lo importa, e un test lo verifica camminando
l'albero dei sorgenti: un finto corriere raggiungibile dalla UI sarebbe peggio
di nessun corriere, perché stamperebbe etichette che nessuna rete accetta.

**11 — L'etichetta del fornitore si stampa com'è.** Non si rigenerano codici a
barre né QR, non si ricompone il layout del corriere. L'unico calcolo ammesso è
geometrico, in `frontend-next/src/lib/orders/shipping-label.ts`: regola
`contain` sui due soli fogli previsti — A4 210×297 mm e termica 100×150 mm — con
fattore di scala mai superiore a 1, proporzioni conservate e spazio residuo
bianco. Mai `cover`, mai un ritaglio: un codice riscalato in modo anisotropo o
tagliato al bordo è un codice che il lettore della rete rifiuta, e il PDF
sembrerà comunque a posto a chi lo guarda.

**12 — Il checkout resta WP7.** WP6B assegna la rotta, congela le prove e
definisce il contratto; non compra spedizioni, non chiama fornitori e non tocca
`orders`, `payments`, `payouts` o `balance_*`. Il preventivo entra nel checkout
in WP7, e prima di allora nessuna porta logistica deve essere chiamata da un
percorso di pagamento.

**13 — Tre prezzi diversi dell'imballaggio, tre domini separati.** Il costo che
paghiamo al fornitore del cartone, il contributo di imballaggio che l'acquirente
versa nella transazione e l'economia della spedizione sono tre numeri distinti,
e devono poter divergere senza che nessuno li allinei per sbaglio. Vivono in
tabelle diverse — `private.logistics_packaging_supplier_price_tiers`,
`private.logistics_packaging_contributions`, le sezioni di listino della rotta —
e si leggono da finestre admin diverse:
`public.admin_logistics_supplier_catalogo_leggi` e
`public.admin_logistics_beta_config_leggi` sono separate di proposito. La
coincidenza è già qui, ed è il motivo della regola: 369 centesimi sono insieme
il primo scaglione d'acquisto del cartone da sei e un contributo possibile della
Beta. Due significati che oggi hanno lo stesso valore sono esattamente il caso
in cui una riga di codice «semplificatrice» li fonde per sempre. Un margine si
calcola leggendo i due domini, non facendone uno.

**14 — Il nome del fornitore è un dato, non un ramo del programma.** Il listino
reale del fornitore di imballaggi della Beta esiste come configurazione
versionata, raccolta in un unico blocco delimitato in fondo alla migrazione fra
i marcatori `>>> SEED COMMERCIALE BETA` e `<<< SEED COMMERCIALE BETA`. Fuori da
quel blocco il codice non conosce nessun nome: il risolutore degli scaglioni
riceve un codice fornitore come parametro e legge il MOQ dal profilo invece di
cablare il numero. La regola è la stessa del punto 3, applicata al lato
acquisto, e la verifica non è una promessa in un commento:
`frontend-next/src/services/logistics/procurement-guardrails.test.ts` misura i
sorgenti e distingue il vincolo di forma della colonna
(`check (supplier_code ~ '^[a-z0-9_]{2,40}$')`, lecito) dal confronto con un
nome commerciale (un ramo, vietato).

**15 — I metadati d'acquisto non entrano in nessuna decisione di rotta.**
Palletizzazione, unità per pallet, altezza del pallet misto, scorta pianificata,
soglia e quantità di riordino, MOQ: sono condizioni d'acquisto, e non devono
influenzare compatibilità del vettore, graduatoria delle rotte, assegnazione di
provider/servizio, filtro dei punti di ritiro, prontezza della spedizione o
producibilità dell'etichetta. Il confine è strutturale — tabelle private con RLS
attiva, nessun privilegio a `public`/`anon`/`authenticated`, accesso solo
tramite porte admin `security definer` con `search_path` vuoto — e in più è
misurato: nessuna delle quarantatré funzioni di dominio che non sono del
fornitore nomina quel vocabolario, e la griglia 12p verifica a runtime che
versionare il listino non muova la firma delle rotte.

**16 — Ciò che non abbiamo misurato resta vuoto.** Il peso prudenziale del collo
pieno non esiste come colonna del dominio d'acquisto: dipende dal vino, non dal
cartone, e una stima inventata diventerebbe un dato operativo. Soglia e quantità
di riordino sono colonne senza `default`, inizializzate a `NULL`, perché la
decisione non è stata presa. La scorta **pianificata**
(`planned_initial_stock_min`/`_max`) è distinta dalla giacenza reale di WP6A:
non valorizza `available_quantity` né `reserved_quantity`, che restano a zero
finché un carico vero non le muove. L'articolo da dodici bottiglie è registrato
come prodotto del fornitore ma è `inactive_beta`, senza palletizzazione, senza
scorta e senza scaglioni: esiste nel listino, non nel perimetro Beta.
L'altezza massima del pallet misto, 2400 mm, è un vincolo dichiarato dal
fornitore, non una composizione validata: WP6B non compone pallet. WP6A resta
**CLOSED**: la sua migrazione non è stata riaperta e
`private.logistics_packaging_skus` non è stata ricostruita — il formato dei suoi
`sku` (`^[a-z0-9_]{2,40}$`) e quello degli SKU del fornitore
(`^[A-Z0-9][A-Z0-9-]{1,39}$`) sono incompatibili per costruzione, e questo è il
confine fra un codice d'acquisto e un codice operativo, non un attrito da
smussare.

**17 — Il prezzo si legge a una data, e la data è l'inizio della transazione.**
Ogni lettore versionato della logistica — listino, override del pack, capability,
reti — filtra `effective_from <= p_now` con `p_now` che vale `now()` per
default, cioè l'istante d'inizio della transazione. È ciò che rende rileggibile
il prezzo di un preventivo già emesso: si ripassa l'istante di allora e si
ottiene lo stesso numero. Le porte di versionamento, invece, timbrano il taglio
con `private.logistics_versione_istante`, che usa `clock_timestamp()` perché due
versionamenti nella stessa transazione devono produrre due istanti distinti.
I due fatti insieme hanno una conseguenza che va saputa in anticipo: **dentro
una sola transazione, una riga appena scritta da una porta nasce qualche
microsecondo nel futuro e non si applica alle letture di quella transazione.**
In produzione non si vede, perché ogni richiesta PostgREST è una transazione
nuova; si vede nelle griglie SQL, che girano tutte in un unico `begin`/`rollback`.
Per questo le fixture della 12o e della 12p nascono a `now() - interval '1 hour'`,
e per questo i casi che devono passare dalla porta di versionamento rileggono
il motore a `clock_timestamp()`. La correzione sta nella griglia, mai nel motore:
portare il lettore a `clock_timestamp()` farebbe passare i test e renderebbe
irriproducibile ogni prezzo storico. Il caso 106 della 12p asserisce entrambi i
lati — l'override vale all'istante in cui è efficace e non vale a `now()` —
proprio perché nessuno lo «aggiusti» una terza volta.

## Configurazione commerciale della Beta (1 ottobre 2026)

Migrazione `20261001150000_logistics_beta_commercial_config.sql` (WP6C), di soli
dati: nessuna DDL, nessuna funzione, nessuna porta. Carica come configurazione
versionata i dati commerciali già approvati dal titolare del prodotto —
capability per provider, venti tariffe finali Umbria Hub, cinque contributi di
imballaggio, soglia di unit economics, catalogo e prezzi del Vinea Pack — che
fino a quel momento risultavano vuoti.

**Configurazione commerciale conosciuta non è rotta percorribile.** È la frase
che questo lavoro mette per scritto, perché è l'unico punto in cui il dominio
può rompersi in modo persuasivo: un database pieno di capability approvate e di
tariffe reali *sembra* pronto. Non lo è, e la distanza fra le due cose è
deliberata. Capability e listino sono il **dato commerciale**: che cosa è stato
negoziato, a quale prezzo, per quale rotta. Reti PUDO, rubrica dei punti,
limiti operativi di peso e dimensione e conferma operativa su vetro e
responsabilità sono il **dato operativo**: se quella rotta si può davvero
percorrere oggi. Il secondo insieme non si deduce dal primo, e **nessuna delle
due metà va completata per somiglianza con l'altra.**

Il fail-closed resta percio chiuso da **cinque lucchetti indipendenti**, e
servono tutti e cinque aperti per assegnare un servizio: i cinque limiti
operativi sono `NULL`; `operational_eligibility` è `false`; `active` è `false`;
le tariffe commerciali sono in `preactivation` e non `active`; non esiste
nessuna rete PUDO né nessun punto di ritiro. Sono lucchetti diversi di
proposito: ognuno corrisponde a una cosa diversa che manca, e aprirne uno per
sbaglio non apre la porta. `eligibility_note` dice per iscritto, servizio per
servizio, che cosa manca — così chi leggerà la tabella fra sei mesi saprà che
la bozza è voluta e saprà che cosa serve per chiuderla.

Un limite assente **non** significa «illimitato»: significa che il motore
esclude. È la ragione per cui non è stata scritta nessuna riga in
`private.logistics_shipping_rates`, che esige `max_weight_g not null check (> 0)`:
la fascia di peso reale non la conosciamo, e inventarne una plausibile avrebbe
prodotto una rotta verde al prezzo del fail-closed. Il dato commerciale vive in
`logistics_commercial_rate_sources`, che non ha quel vincolo perché descrive un
prezzo e non una fascia operativa; la tariffa operativa si attiverà quando i
parametri saranno reali.

I prezzi Umbria Hub sono **finali e lordi**: l'IVA è dentro.
`source_gross_micros` conserva il valore esatto, frazione sotto il centesimo
compresa (5,9405 — 7,96027 — 11,28695 — 6,29693), e `billable_cents` è
l'arrotondamento HALF-UP applicato **una sola volta**, verificato dal CHECK
`logistics_commercial_rate_sources_arrotondamento`, che ricalcola il fatturabile
con `private.logistics_micros_to_cents` e rifiuta la riga se divergono: è il
database a verificare le venti conversioni, non l'autore della migrazione. Il
rischio concreto è la **seconda IVA**, e non somiglierebbe a un difetto:
`logistics_shipping_rates.vat_bps` ha `default 2200`, quindi materializzare una
di queste tariffe senza azzerare esplicitamente IVA e fuel porterebbe InPost
formato 1 da 415 a 506 centesimi, con l'aria di essere giusto.

Due coincidenze di cifre che non sono fusioni di dominio, entrambe presidiate da
un caso di griglia. La prima: 369 centesimi è il contributo di imballaggio del
formato da **due** bottiglie **e** il primo scaglione del cartone da **sei** nel
listino Vigoroso. Il contributo del cartone da sei vale 609, non 369, ed è la
prova che i due domini non si sono fusi — il costo d'acquisto del fornitore non
è il contributo della transazione. La seconda: il 5% di buffer del Vinea Pack
somiglia a un buffer di preventivo, ma `private.logistics_quote_config` di WP6A
resta `buffer_bps = 0` e `buffer_fixed_cents = 0`; portarlo lì per somiglianza
rincarerebbe ogni preventivo logistico del marketplace. La commissione di
marketplace (800 bps) resta un'altra autorità e resta **sempre esclusa**
dall'unit economics, che è una guardia osservabile e non un rifiuto: riferisce,
non blocca.

La soglia di 1500 centesimi IVA inclusa è percio target e report. Dai dati
configurati emergono, senza che nessun numero sia scritto come costante:
InPost `PUDO_TO_PUDO` 734/791/801/1031/931 e il fallback SDA
832/1011/1021/1259/1022, tutti sotto soglia; e le deduzioni del ritiro a
domicilio 179/199/199/411/199, che sono la differenza fra il minimo
`HOME_TO_PUDO` e il minimo `PUDO_TO_PUDO` dello stesso formato — quanto costa in
più non portare il collo al punto. Quei valori **discendono dalla
configurazione** e cambiano con essa; la griglia li deriva dal listino proprio
per provarlo.

Il formato da 12 bottiglie non è Standard Beta: non ha tariffa, non ha
contributo, non compare fra i formati ammessi e il suo articolo fornitore resta
`inactive_beta`. L'assenza è la forma corretta della decisione. Allo stesso
modo non sono state create reti PUDO finte, punti di ritiro finti, coordinate,
mappe o chiamate a API di provider: **reti e punti reali restano dati futuri del
provider**, con una scadenza, e una copia inventata manderebbe un venditore
davanti a una saracinesca chiusa con un'etichetta già pagata.

La griglia `supabase/tests/12q_logistics_beta_commercial_config.sql` (32 casi,
sola lettura in `begin`/`rollback`) misura tutto questo, e porta un **secondo
guard** oltre a quello sugli utenti Auth reali: si ferma se la configurazione
WP6C è assente. Metà dei suoi casi afferma assenze — zero reti, zero punti,
zero rotte, zero tariffe a 12 bottiglie — e un'assenza passa anche su un
database dove la migrazione non è mai girata; senza quel guard la griglia
stamperebbe trenta PASS vuoti. Il caso centrale chiede al motore una rotta per
tutte e dieci le combinazioni commerciali configurate, con un collo di 500 g e
10×10×10 cm che nessun limite reale escluderebbe, e verifica che non ne arrivi
nessuna: l'esclusione non può essere confusa con un pacco fuori misura.

Per lo stesso motivo la `12p` è salita da 165 a 166 casi. I suoi casi 16, 17 e
153 pinnavano la **premessa** «le migrazioni non seminano servizi, tariffe né
contributi», che il prodotto ha deliberatamente cambiato; la **conclusione** che
deve sopravvivere — nessuna rotta è assegnabile — è invariata, e il nuovo caso
166 la asserisce direttamente. È un test bug, non un difetto di dominio: una
griglia che pinna una premessa invece della conclusione fallisce il giorno in
cui il prodotto avanza come previsto. Gli id si aggiungono in coda perché
`esiti_12p.id` è una chiave primaria e rinumerare centosessanta casi renderebbe
illeggibile ogni diff futuro.

Entrambe le griglie sono state **eseguite davvero** il 2 ottobre 2026 dal gate
`Supabase DB regression` sullo stack effimero della PR #178: `12q` 32/32 e `12p`
166/166, con 12l 48/48, 12m 62/62, 12n 50/50, 12o 78/78, 7c 22/22, 12g 177
controlli E2E e residui 0. Nello stesso giro il check `Supabase Preview` ha
applicato la migrazione a un branch Preview (progetto `qsknroyjzempizibcywa`,
non la produzione), che è una seconda prova indipendente che il file si applica
su un database vuoto e non solo su quello costruito dal gate.

La produzione è stata poi **certificata in sola lettura** il 3 ottobre 2026 sul
progetto `pijnmcllmfgjmgsvtcej`: la migrazione è presente nel ledger e i
conteggi coincidono con la configurazione attesa — 3 definizioni di servizio, 4
capability, 20 tariffe commerciali correnti, 0 tariffe operative, 0 reti PUDO, 0
punti di ritiro, 5 contributi 319/369/379/609/509, target 1500, catalogo pack a
quattro righe con prezzi 500/1000/1000/1000, spedizione kit 550 in `planning`,
quattro prezzi di catalogo 1000/2190/3190/5390, buffer di preventivo WP6A 0/0,
commissione di marketplace 800 bps, Vigoroso con 1 profilo, 6 articoli e 25
scaglioni, e nessuna riga di actual packaging stock non nulla. Tutti i servizi
restano `active = false` con `operational_eligibility = false` e nessuna rotta è
percorribile: **il fail-closed sopravvive al caricamento della configurazione in
produzione**, che è esattamente ciò che questo lavoro doveva dimostrare. La
lettura chiude anche l'unico rischio residuo della migrazione: gli otto `insert`
sono guardati da `not exists` sulla riga corrente, quindi una riga preesistente
e diversa sarebbe stata saltata in silenzio invece di essere sovrascritta, e
solo un conteggio reale poteva escluderlo.

## Market Validation separata (MV1, 3 ottobre 2026)

Market Validation è un programma separato in `frontend-next/`, non una variante
di marketplace, checkout, logistica o IA. MV1 ne costruisce soltanto la
fondazione chiusa: porta `/beta-test`, sessione anonima riprendibile, analytics
first-party, contratto dei dati demo e costo di spedizione dimostrativo. WP6A,
WP6B e WP6C restano **CLOSED**; WP7, MV2, MV3 e Fase 11 non sono aperte da questa
fondazione.

- Il `participant_code` canonico `V001`–`V999` è uno pseudonimo di test, non un
  account e non un'identità sensibile. Non è globalmente univoco: lo stesso
  codice può avere più sessioni concluse. Il dominio non raccoglie nome,
  cognome, email, telefono o credenziali e non usa IP, GPS, advertising ID,
  user-agent completo o fingerprinting come identità.
- L'autorizzazione anonima è una capability UUID casuale generata nel browser.
  Il database conserva solo il suo SHA-256 e accetta una sessione o un evento
  soltanto quando `session_id`, codice e hash coincidono. Il browser conserva
  esclusivamente codice e capability come suggerimento di ripresa; il server e
  il database rivalidano prima di mostrare la sessione. Dopo completion o
  scadenza il database ruota il vecchio hash, così la stessa capability locale
  può aprire una sessione nuova senza riattribuire quella chiusa.
- `private.beta_validation_sessions` e
  `private.beta_validation_events` non hanno grant client di lettura o scrittura.
  Le sole porte client sono due RPC `SECURITY DEFINER` a `search_path` vuoto:
  apertura/ripresa e append di un evento allowlisted. Gli eventi sono
  append-only dal client; `completed_at` cambia soltanto insieme a
  `beta_completed`. Rate limit condiviso e lock advisory serializzano gli avvii.
- I record `mv_demo_*`, tipizzati e versionati, non sono `public.listings`, non
  hanno venditore e non possono creare ordini o inventario. Anche i preferiti MV
  restano stato della sessione e non fanno rivivere i preferiti legacy.
- `MARKET_VALIDATION_SHIPPING_FEE_CENTS` è configurazione server esclusiva del
  percorso demo. Non legge né modifica tariffe WP6, preventivi, contributi di
  imballaggio, commissioni, `ShipmentProvider`, carrier o piani di spedizione.
  Nessuna spedizione reale o finta viene acquistata o simulata dal provider.
- MV2 resta interamente nella singola route `/beta-test`: hub, marketplace da 40
  annunci fittizi, dettaglio, checkout, percorso venditore e preview non creano
  route commerciali né aprono i domini di produzione. Il costo di spedizione è
  risolto dalla configurazione MV1 sul server; checkout e vendita sono
  simulazioni senza ordine, pagamento, annuncio, inventario o spedizione.
- Il progresso MV2 usa una chiave locale distinta dalla reference di sessione
  MV1. Conserva soltanto completion buyer/seller, acknowledgement delle preview
  e ID `mv_demo_*` preferiti; non conserva form venditore, note, file, nome file,
  MIME o object URL. Buyer e seller sono entrambi necessari per `beta_completed`;
  AI e Club sono facoltativi.
- La foto venditore facoltativa è soltanto un object URL del browser, revocato
  alla sostituzione, completion o unmount: zero upload. L'anteprima AI usa tre
  asset statici approvati e nessun `AiService`, provider, PhotoRoom o bucket;
  la preview Club è sola lettura e non usa porte di scrittura Club. MV2 non
  modifica la Fase 10, non apre la Fase 11 e non produce side effect commerciali.
- Correzione UX (7 ottobre 2026; supera i due punti MV2 precedenti su percorso
  venditore, foto locale e preview Club): l'hub «Prova Vinea» resta il tutorial e
  l'acquisto resta simulato. Vendi e Club non hanno più una copia interna: aprono
  in nuova scheda le vere `/vendi` e `/community`, registrando `sell_started` e
  `club_viewed`. Il venditore si completa solo con la conferma esplicita al
  ritorno e `sell_completed` registrato, senza pubblicare annunci;
  `sell_photo_selected` resta nel contratto e nel CSV solo come storico.
  L'anteprima AI spiega Sommelier, catalogazione e abbinamenti con link reali
  governati da `AI_UI` e presenta la foto/sfondo come funzione in sviluppo. Il
  codice MV importa solo moduli MV, UI e tipi: navigare verso Vinea reale è
  ammesso, chiamarne le porte di dominio no.
- Guida autocontenuta (7 ottobre 2026, dopo la PR #187; supera il punto
  precedente sulle uscite verso Vinea reale): durante il test la guida non porta
  mai al sito. Vendi e Club tornano schermate interne (`SellDemo`, `ClubDemo`)
  con fixture statiche `mv_sell_*` e `mv_club_*`, senza upload, form persistiti,
  iscrizioni, post o follow. Vendi ricalca `/vendi` (foto d'esempio, assistente
  AI con suggerimenti statici, le tre destinazioni con le stesse parole,
  riepilogo) e si completa solo sulla conferma finale dopo `sell_completed`
  registrato; Club registra `club_viewed` all'apertura e descrive soltanto
  funzioni reali. Anteprima AI e Cantina non hanno link; l'unica uscita è
  «Continua a esplorare Vinea» dopo `beta_completed`. In modalità focus
  (`/beta-test`) la shell non disegna navigazione, azioni dell'header né
  Sommelier e il marchio non è un link; il footer legale resta raggiungibile ma
  apre Centro legale, Privacy, Termini e Cookie in una nuova scheda
  (`noopener noreferrer`), mentre fuori dalla guida resta identico. I Club
  d'esempio portano un segno «Esempio» in elenco e nel dettaglio. La UI parla di
  «Step 1/2» e «Approfondimento», ma la completion resta legata ad acquisto e
  vendita. Tassonomia eventi, DB e RPC sono invariati.
- MV3 aggiunge `/admin/beta-validation` nell'area admin esistente e riusa
  `user_roles` più `eAdminReale`; non crea un nuovo ruolo amministrativo. Le
  tabelle MV restano `private`, senza `SELECT` browser o policy pubbliche: due RPC
  `SECURITY DEFINER`, stabili, bounded e con `search_path` vuoto ricontrollano
  `auth.uid()` e il ruolo reale prima di restituire analytics in sola lettura.
- L'unità principale delle analytics MV3 è il `participant_code` distinto. Il CSV
  ha una riga per codice, aggrega gli eventuali rientri e non espone capability,
  UUID di sessione, metadata, IP, user-agent o PII. Il filtro accetta soltanto il
  formato canonico `V001`–`V999`; summary e tabella non leggono direttamente le
  tabelle private dal browser.
- L'URL finale da codificare e stampare è esattamente
  `https://vineawineclub.com/beta-test`, senza query, shortener o tracking. PNG e
  SVG sono generati deterministicamente in locale, conservano una quiet zone di
  quattro moduli e vengono decodificati nei test; la scansione smartphone e la
  resa di stampa restano acceptance necessaria, non una prova della BUILD.
- L'attivazione richiede insieme i valori esatti
  `NEXT_PUBLIC_MARKET_VALIDATION_ENABLED=true` e
  `MARKET_VALIDATION_ENABLED=true`. La seconda è il kill switch server: falsa o
  assente chiude route e azioni. Il programma resta indipendente da
  `AI_ENABLED`, `PAYMENTS_ENABLED`, shipping operativo, scritture Club, selettore
  demo e ogni altra feature flag.
- Le griglie `12r_market_validation_foundation.sql` e
  `12s_market_validation_admin_analytics.sql` sono cablate nel gate Supabase
  effimero. Finché una nuova griglia non viene eseguita lì, il suo runtime resta
  **NON VERIFICATO**: una revisione statica locale non è evidenza
  PostgreSQL/PostgREST.
- Questionario digitale QV1 (8 ottobre 2026, PR #189, migrazione
  `20261008120000`): il rollout è il flag solo server
  `MARKET_VALIDATION_QUESTIONNAIRE_V2_ENABLED` (valore esatto `true`), che si
  somma a `MARKET_VALIDATION_ENABLED` su route e su tutte le cinque server
  action QV2. Spento, `/beta-test` serve la guida approvata dalla PR #188 da
  `page-client-legacy.tsx` e nessun codice QV2 viene allocato; acceso, la guida
  sta tra PRE (Q1–Q13) e POST (Q14–Q20) e la fase aperta si deriva solo dallo
  stato server. Il `participant_code` QV2 lo assegna il database (V001–V999,
  lock advisory, esaurimento esplicito senza wrap), non il tester. Le risposte
  sono colonne tipizzate di `private.beta_validation_qv2`, senza JSON libero né
  grant client; le porte `beta_validation_qv2_*` riusano la capability hash
  delle sessioni MV1. `finish_post` richiede PRE chiuso, Q14–Q20, acquisto,
  vendita e `beta_completed`, e scrive una sola volta `validation_completed`;
  `final_feedback` è l'unica risposta facoltativa. Dopo `beta_completed` le
  porte MV1 rifiutano la sessione, perciò il POST passa soltanto dalle porte
  QV2. La griglia `12t` è nel gate DB effimero.
- Dashboard admin QV2 (8 ottobre 2026, PR #191, migrazione
  `20261008180000`): quattro
  porte read-only `public.beta_validation_qv2_admin_{summary,participants,participant_detail,distributions}`,
  `stable`, `security definer`, `search_path` vuoto, EXECUTE solo ad
  `authenticated`, ognuna con il ricontrollo di `auth.uid()` e del ruolo admin
  in `public.user_roles`. Un solo helper privato,
  `private.beta_validation_qv2_admin_rows()`, fissa la regola di aggregazione
  per tutte: una riga per `participant_code`; un codice con riga in
  `private.beta_validation_qv2` è coorte QV2 e conta **solo** quella sessione
  (prima per `started_at, id`), così una sessione legacy con lo stesso codice
  non contamina risposte, eventi o KPI; un codice senza questionario è legacy e
  somma tutte le sessioni come MV3. I denominatori QV2 escludono i legacy; Core
  Beta (`beta_completed`) e Market Validation completa
  (`validation_completed`) restano metriche distinte. Il dettaglio si chiede
  per `participant_code` canonico, mai per UUID di sessione; nessuna porta
  proietta capability, hash, metadata o dati di account. Le porte MV3 restano
  invariate e il client admin non legge tabelle. La decodifica delle risposte
  usa soltanto le label di `frontend-next/src/lib/market-validation/questionnaire.ts`.
  La griglia `12u` è cablata nel gate DB effimero (42/42 alla PR #191).
  In produzione la migrazione è applicata (merge `3cb23c9`), corpi e ACL
  verificati; QV2 resta OFF finché non arriva l'attivazione controllata.
  L'export QV2 segue i filtri attivi: senza filtri è completo, con codice o
  coorte il bottone dichiara «filtrato»; pagina fino a `total_count` e fallisce
  invece di troncare.
- Allineamento finale QV2 (8 ottobre 2026, migrazione `20261008220000`):
  Q7 e Q19 hanno l'opzione `other` con `q07_other`/`q19_other` (1–500
  caratteri), obbligatoria con `other` e vietata senza, imposta sia dalla porta
  `beta_validation_qv2_answer` (forma `{choices, other?}` accanto all'array)
  sia dai CHECK di tabella; `other` conta nel massimo (3/2). La migrazione
  allarga soltanto le allowlist, non riscrive righe, ricrea
  `beta_validation_qv2_admin_participants` (tipo di ritorno cambiato) con le
  stesse ACL e lascia invariate QV1 e QV2 admin. Il client conserva la
  capability QV2 in una chiave propria (`vinea:market-validation:qv2-session:v1`)
  e non la cancella più al GRAZIE: ricarica e riapertura restano sul test
  concluso dello stesso codice, e solo «Fai provare Vinea a un'altra persona»
  la libera. La griglia `12v` è cablata nel gate DB effimero (24/24 alla PR
  #193, merge `f4e3fc2`). In produzione la migrazione è applicata
  dall'integrazione e verificata (colonne, CHECK, corpi md5, ACL, dinieghi);
  `MARKET_VALIDATION_QUESTIONNAIRE_V2_ENABLED=true` è attiva nel solo contesto
  production di Netlify dall'8 ottobre 2026.
- Cinque prove obbligatorie QV2 (8 ottobre 2026, dopo il primo test reale su
  iPhone, migrazione `20261008230000`): Acquisto (`checkout_beta_completed`),
  Vendita (`sell_completed`), Vinea AI (`ai_preview_viewed`), Club
  (`club_viewed`) e Cantina (`cellar_viewed`, evento nuovo aggiunto
  all'allowlist con un CHECK ricreato, registrato solo all'apertura della
  schermata Cantina). `experience_completed` è uno stato derivato dal database
  (`private.beta_validation_qv2_experience_completed`, nessun grant client),
  non un evento: per le sessioni QV2 la porta `beta_validation_event_record`
  rifiuta `beta_completed` sotto 5/5 e `beta_validation_qv2_finish_post` esige
  PRE + 5/5 + `beta_completed` + POST, quindi un client manipolato non produce
  `validation_completed`. MV1/legacy invariata. Le sessioni chiuse con la regola
  precedente non vengono reinterpretate né completate a posteriori: il client
  propone un nuovo codice, la dashboard le segnala. Le porte admin espongono
  `cellar_viewed` ed `experience_completed` (aggregato privato ricreato perché
  cambia il tipo di ritorno; stesse ACL). Il codice test assegnato dal server è
  visibile come badge su ogni schermata e come «Codice test» nel GRAZIE; la
  landing usa l'immagine approvata versionata in
  `frontend-next/public/images/market-validation/vinea-market-validation-cover.webp`.
  La griglia `12w` è cablata nel gate DB effimero; le griglie `12t`, `12u` e
  `12v` registrano ora anche AI, Club e Cantina prima di `beta_completed`.
- Superficie anonima (8 ottobre 2026, nessuna migrazione): `/beta-test` non
  dipende da alcuno stato Supabase Auth del browser. Le guardie globali
  sull'account (AgeGate: overlay «Verifica dell'accesso…», rimando a
  `/completa-profilo`, errore di lettura profilo) la saltano tramite
  `superficieMarketValidationAnonima()`; prima un qualunque cookie di sessione,
  anche scaduto o di un account senza data di nascita, portava il tester nel
  flusso account. Tutte le porte server MV usano
  `getSupabaseAnonServerClient()` (sola chiave anon, nessun cookie, nessun
  refresh): un JWT utente non raggiunge mai le RPC MV, che restano autorizzate
  solo da sessione + codice + capability. Nuove guardie o provider globali
  devono rispettare questa esenzione; `/admin/beta-validation` non ne fa parte
  e resta login + ruolo admin.

## Vinea Partner — fondazione VP-A (11 ottobre 2026)

Migrazione `20261011150000_partner_program_blocco_a_fondazione.sql`, griglia
`supabase/tests/12x_partner_program_blocco_a.sql` nel gate `Supabase DB
regression`. Filone ammesso all'implementazione l'11 ottobre 2026
(`docs/ROADMAP_V1.md`, «Filone VP»). Regole durevoli:

- **Classe commerciale ≠ qualifica personale.** Il Partner è un operatore
  commerciale (`private.partners`, partita IVA italiana, sede in Italia); le
  `professional_qualifications` restano titoli della persona. La migrazione non
  legge né scrive il dominio delle qualifiche e non usa `vinea.pq_review`.
- **Nessun ruolo in `user_roles`.** La classe Partner si deriva dallo stato
  (`attivo`/`sospeso`); non esiste un ruolo da autoassegnarsi o da
  sincronizzare. Un blocco successivo che ne avesse bisogno deve derivarlo da
  `private.partners`, non introdurre una seconda fonte.
- **Marcatore dedicato e legato alla riga.** `vinea.partner_porta` vale
  `<admin|titolare>:<partner|invito>:<uuid>`; la porta lo imposta con
  `set_config(..., true)` subito prima della scrittura e lo azzera subito dopo.
  I trigger `private.partners_guard` e `private.partner_inviti_guard` lo
  confrontano con la riga e con il tipo di porta: un marcatore per un'altra
  riga, un marcatore da titolare su un esito admin, `vinea.pq_review` o nessun
  marcatore danno 42501 anche a `service_role`/`postgres`. Cancellazione e
  truncate di inviti, Partner ed eventi sono vietati.
- **Porte admin per sessione, non `service_role`.** A differenza della porta
  D1 (riservata a un worker fidato senza `auth.uid()`), le decisioni Partner le
  prende una persona dall'interfaccia: le porte `partner_admin_*` sono concesse
  ad `authenticated` e ricontrollano `user_roles.role = 'admin'` dal database
  (forma MV3). La severità D1 resta nel trigger. Nessun admin decide sul
  proprio Partner né invita il proprio indirizzo. Non è richiesto `aal2`:
  coerente con le altre porte admin attuali, da riconsiderare se il blocco che
  attiva condizioni economiche lo richiede.
- **Inviti monouso.** Nessun contatore di utilizzi: il token (64 esadecimali,
  due `gen_random_uuid()`) è restituito una volta, è salvato solo come sha256 e
  viaggia nel frammento `#t=` del link (mai in query, quindi mai nei log del
  server); `/partner/invito` lo toglie dall'indirizzo appena letto e lo tiene solo in `sessionStorage` della scheda per il giro accedi → ritorno. L'accettazione
  pretende l'email **confermata** dell'account uguale a quella dell'invito,
  blocca l'invito `for update` (due accettazioni parallele producono un solo
  Partner, misurato su due sessioni reali) e risponde con lo stesso Partner al
  replay del destinatario. La creazione è serializzata per email con un
  advisory lock. Nessuna email parte dalla piattaforma: il link lo consegna
  l'amministratore.
- **Stati.** `invitato → in_verifica` (titolare, dati completi: vincolo
  `partners_dati_completi`); `in_verifica → attivo | invitato` (admin,
  «restituisci» con motivo); `attivo ⇄ sospeso` (admin, sospensione con
  motivo); ogni stato `→ revocato` (admin, motivo), terminale senza uscite.
  La ripetizione verso lo stato già raggiunto risponde senza scrivere; ogni
  altra combinazione è rifiutata con hint `transizione_non_ammessa`, mai
  ignorata. I dati dichiarati si congelano alla consegna e l'amministrazione
  non li riscrive; le marcature (`inviato_verifica_at`, `attivo_dal`, …) le
  scrive solo il trigger.
- **Audit append-only.** `private.partner_eventi` è scritto da trigger `AFTER`
  (quindi anche un writer privilegiato lascia traccia) con attore, tipo di
  porta e motivo; per i dati registra solo i nomi dei campi cambiati, mai i
  valori.
- **Gate sul checkout.** `private.partner_checkout_gate` (trigger `BEFORE
  INSERT` su `orders`, stessa forma di `commercio_rimosso_guard`) rifiuta con
  hint `partner_checkout_non_disponibile` ogni nuovo ordine il cui venditore è
  un Partner attivo o sospeso: venderebbe all'8% dei privati. Non tocca ordini
  esistenti, compratori Partner, Partner invitati o in verifica, privati.
  `marketplace_config` e `order_checkout_reserve` sono invariati; 1500 bps è
  una decisione registrata, non un parametro. Va rimosso o sostituito solo dal
  blocco che implementa il checkout professionale.
- **Superficie pubblica.** `public.public_partners` (elenco chiuso del lint
  0010) espone solo i Partner attivi e sette colonne; ogni nuova colonna di
  `private.partners` resta privata finché non viene esposta lì di proposito.
- **Interfacce minime (PR #207).** `/admin/partner` ha la stessa guardia server
  di `/admin` (ruolo reale da `user_roles`, `notFound()` altrimenti) e mostra il
  link d'invito una sola volta; `/partner` è privata (redirect ad `/accedi`);
  `/partner/invito` non ha guardia server perché il token vive solo nel client.
  `/account` mostra il collegamento solo a chi ha un Partner ed è fail-silent:
  per i privati `partner_me` risponde `null` e la pagina non cambia. Le azioni
  mostrate per stato in `lib/partner` sono uno specchio del guardiano SQL, non
  un'autorità; un test di contratto confronta enum e RPC con la migrazione.

Bozza Codex sostituita: `supabase/migrations/20261011120000_partner_program_blocco_a.sql`
era un file non tracciato nel worktree principale, mai spinto né applicato, e
non applicabile (`comment on` dentro `create table`, apostrofi non raddoppiati,
`;` mancanti). Dei 13 rilievi dell'audit Codex: confermati e risolti per
costruzione 1 (`max_usi` assente: inviti monouso), 2 (`email = p_code`: ora
hash del token più confronto con l'email confermata), 3 (policy su `user_id`
inesistente: nessuna policy client, tabelle in `private`), 4 (guardia che
rifiutava ogni cambio di stato, compresa la sua porta), 5-6 (`vinea.pq_review`
riusato e mai legato alla riga), 7 (`least(..., 0)` dava sempre ≤ 0), 8
(`vinea_partners` senza RLS e con un guardiano mai collegato a un trigger; colonne
inesistenti nell'insert), 9 (`case` senza `else` sul verdetto e ritorno
silenzioso sugli stati terminali), 10 (registrazione nella roadmap), 11
(griglia assente), 12 (12l è la griglia logistica: la nuova è 12x), 13
(generale). La porta di creazione della bozza rifiutava inoltre proprio il
chiamante senza identità che dichiarava di servire.

## Vinea Partner — vetrina VP-B (11-12 ottobre 2026)

Migrazione `20261011200000_partner_program_blocco_b_vetrina.sql`, griglia
`supabase/tests/12y_partner_program_blocco_b_vetrina.sql` nel gate `Supabase
DB regression` (PR #209); interfacce nella PR #210. Regole durevoli:

- **La vetrina è il profilo.** Nessun secondo sito, sottodominio o page
  builder: `/profilo/[id]` rende `VetrinaPartner` quando
  `vetrina_partner_pubblica(uuid)` risponde, altrimenti il profilo di sempre
  (anche se quella lettura fallisce). La porta risponde solo per un Partner
  `attivo` il cui profilo è in `private.profili_pubblici`; sospeso e revocato
  spariscono subito e conservano i dati.
- **Proiezione chiusa.** `private.partner_vetrina_json` emette 14 chiavi
  elencate; partita IVA, ragione sociale, indirizzo, CAP, email commerciale,
  stato e motivi non ci sono. Una nuova colonna di `private.partners` o
  `private.partner_vetrine` resta privata finché non viene aggiunta lì. Nessuna
  nuova vista: il lint 0010 non cambia e `public_partners` resta a 7 colonne.
- **Contenuti e media.** `private.partner_vetrine` non ha grant client; scrive
  solo `vetrina_partner_salva` sotto il marcatore `titolare:vetrina:<partner>`
  (stesso guardiano/stesso audit di VP-A, solo nomi dei campi). Il bucket
  `partner-vetrine` è pubblico, solo `image/webp` ≤2 MB; si carica solo in
  `<titolare>/<partner>/<uuid>.webp` del proprio Partner (invitato, in verifica
  o attivo, account attivo), non esiste una policy UPDATE (niente
  sovrascritture) e si cancella solo un file proprio non più referenziato. La
  porta di salvataggio verifica che ogni percorso esista in `storage.objects`
  come WebP. Gli URL pubblici di file già caricati restano raggiungibili da chi
  li conosce anche dopo una sospensione, come negli altri bucket pubblici, ma
  non sono più collegati da nessuna pagina.
- **Nessuna vendita professionale prematura.** `proposals_partner_gate`
  (BEFORE INSERT su `proposals`) affianca `orders_partner_checkout_gate`: stesso
  predicato (venditore Partner attivo o sospeso), stesso hint
  `partner_checkout_non_disponibile`. `acquisto_da_venditore_disponibile(uuid)`
  è lo specchio per l'interfaccia, non l'autorità. Vanno sostituiti solo dal
  blocco che implementa il checkout professionale (VP-D).
- **Classe dell'interfaccia a tre esiti.** `classeDelChiamante()`
  (`frontend-next/src/lib/partner/classe-server.ts`) risponde `privato`,
  `commerciale` (Partner attivo o sospeso, da `partner_me` sul server) o
  `errore` (lettura di `partner_me` fallita o illeggibile, guasto di rete verso
  Auth). Un errore non è mai «privato»: `/cantina`, `/vendi` e la degustazione
  mostrano «riprova» invece della Cantina da collezionista o del wizard
  privato, e la scheda annuncio nasconde le azioni da collezionista. Allo
  stesso modo `statoAcquistoDa()` distingue `disponibile`, `partner` e
  `non_verificato`: un errore della porta specchio non offre acquisto,
  proposta né checkout. Anonimi e modalità senza Supabase restano `privato`.
- **Catalogo vuoto fino a VP-C, di proposito.** Nel database non c'è ancora
  una distinzione autorevole fra prodotti dell'attività e annunci personali del
  titolare: la vetrina e la Cantina commerciale non leggono gli annunci
  personali e non li presentano come merce dell'attività. Bottiglie e annunci
  personali restano intatti (niente conversioni, niente cancellazioni) e si
  gestiscono da `/account`; gli annunci personali di un Partner attivo restano
  pubblici con «Acquisti da Partner non ancora disponibili» perché i gate
  guardano il venditore. La Cantina dei privati non cambia.
- **Contatto diretto differito.** `conversations.listing_id` è `not null` e
  unico per coppia: una conversazione senza annuncio richiederebbe di cambiare
  il modello della messaggistica (Fase 8). La vetrina lo dichiara e non mostra
  un pulsante; il contatto arriverà con i prodotti dell'attività.
- **Recensioni del titolare, non dell'attività.** La vetrina mostra le
  recensioni ricevute dall'account e lo dice; le qualifiche sono etichettate
  «del titolare» e il badge «Partner Vinea · Venditore professionale» è
  distinto da esse.
- **Decisioni aperte del titolare.** Un Partner `revocato` oggi torna ai
  comportamenti dei privati (i gate coprono solo attivo e sospeso); manca una
  leva admin per svuotare i contenuti di una vetrina (oggi solo la
  sospensione); `aal2` sulle porte admin resta una raccomandazione separata.

## Quantità multiple VP-C (12 ottobre 2026)

Contratto completo in [`../docs/VP_C_QUANTITA_MULTIPLE.md`](../docs/VP_C_QUANTITA_MULTIPLE.md).
Parte 1: migrazione `20261012090000_vp_c_inventario_unita_lotti.sql`, griglia
`supabase/tests/12z_vp_c_inventario_lotti.sql` e prova su sessioni reali
`supabase/tests/12z_vp_c_concorrenza.sh`, entrambe nel gate `Supabase DB
regression`. Regole durevoli:

- **Una quantità è un conteggio di righe di `bottle_units`.** Nessuna colonna
  `quantita` su bottiglie, vini o annunci; nessuna tabella di giacenze
  parallela. Un gruppo nella Cantina è una lettura, non un oggetto.
- **Omogeneità = vino + formato + classe + Partner + proprietario.** Il
  formato è dell'unità (`bottle_units.formato`, elenco chiuso), ereditato dal
  vino alla nascita quando non è indicato. Formato, lotto, classe, Partner,
  vino e proprietario non cambiano mai dopo l'INSERT, nemmeno per `postgres`
  (`bottle_units_inventario_guard`, hint `unita_immutabile`).
- **Aggiunta multipla idempotente.** `private.cellar_lotti` registra ogni
  aggiunta con `(owner_id, idempotency_key)` unici e un'impronta dei dati;
  il replay restituisce le stesse unità, la stessa chiave con dati diversi è
  `chiave_idempotenza_riusata`. 1-120 unità per operazione, costo per
  bottiglia. Il nucleo `private.inventario_lotto_crea` è condiviso dalla porta
  privata e da quella commerciale: un solo motore.
- **Patrimonio personale ≠ inventario commerciale.** Classe
  `public.inventario_classe`; le unità commerciali sono del titolare ma legate
  al Partner, mai convertite, sempre `privata`, escluse da apertura,
  posizione 3D, Cantina pubblica e analitica. Solo un Partner `attivo`
  aggiunge scorte; uno sospeso le conserva.
- **Interruttori fail-closed** in `private.inventario_impostazioni`
  (`ordini_multi_unita`, `vendita_partner`, entrambi `false`), senza grant
  client: li accende solo la migrazione del blocco che ne soddisfa le
  dipendenze (VP-E, VP-D).
- **Nomi delle porte.** Le griglie 12x/12y contano esattamente nove porte
  `public.partner_*` (identità Partner del Blocco A): le porte nuove del
  filone usano nomi come `scorte_partner_*` e `vetrina_partner_*`.

Parte 2: migrazione `20261012150000_vp_c_annunci_allocazioni_ordini.sql`,
griglia `supabase/tests/12za_vp_c_annunci_allocazioni_ordini.sql` e le
prove di acquisto nello script di concorrenza. Regole durevoli:

- **Due tabelle di righe, nessun numero.** `private.listing_unita` dice quali
  bottiglie un annuncio offre (una sola appartenenza aperta per bottiglia),
  `private.listing_allocazioni` quali sono prenotate o cedute (una sola
  allocazione non rilasciata per bottiglia: è l'unicità che impedisce
  l'overselling anche fra sessioni). Offerte, disponibili, riservate, vendute
  e ritirate sono conteggi (`private.listing_conteggi`); `listings.stato` fra
  attivo, riservato e venduto ne è una conseguenza.
- **Rappresentativa sempre viva.** `listings.bottle_unit_id` è sempre una
  bottiglia offerta e non ceduta mentre l'annuncio è in corso: i trigger
  storici su `listings` la leggono ancora.
- **Un ordine, N bottiglie, una determinazione economica.**
  `orders.prezzo_cents` è il subtotale (`prezzo_unitario_cents × quantita`) e
  la commissione si calcola una volta sull'aggregato. La liquidazione cede
  ogni bottiglia allocata creando l'unità nuova del compratore e non legge lo
  stato dell'annuncio. Un ordine `annullato` rilascia le sue bottiglie da
  trigger, qualunque porta lo annulli.
- **Prezzi per bottiglia** su annunci e proposte; `proposals.quantita`.
- **In una vista, niente funzioni private.** Il privilegio EXECUTE di una
  funzione chiamata da una vista `security_invoker = off` si verifica sul
  lettore (anche `anon`), mentre le tabelle si leggono con i privilegi del
  proprietario: `public_listings` calcola le disponibili inline.
- **Pulizie delle fixture.** Le FK delle due tabelle verso annunci, ordini e
  proposte sono in cascata (nessuna porta li cancella), verso le bottiglie
  `restrict`.
- **Gate.** `ordini_multi_unita` spento: una bottiglia per ordine e per
  proposta (`multi_bottiglia_non_disponibile`). `vendita_partner` spento: un
  prodotto commerciale resta in bozza e non riceve proposte né ordini, qualunque
  sia lo stato del Partner (`partner_vendita_non_disponibile`,
  `partner_checkout_non_disponibile`). Li accende solo la migrazione di VP-E e
  VP-D rispettivamente.

Parte 3 (interfacce, nessuna migrazione). Regole durevoli:

- **Chiave del gruppo = vino + formato** (`chiaveGruppo` in
  `frontend-next/src/lib/cantina/gruppo.ts`): per il formato standard resta lo
  slug, quindi preferenze e metadati per vino già salvati non cambiano. Ogni
  punto della Cantina che lega una scheda alle sue bottiglie usa
  `chiaveCantina(w)`, mai `w.wineSlug ?? w.id`; `CellarBottle.wineSlug` resta
  lo slug del vino di catalogo per Price Intelligence e metadati.
- **Azioni per bottiglia**: il dettaglio del gruppo elenca le righe e le
  azioni ricevono la singola unità; i comandi della scheda scelgono una
  bottiglia chiusa e libera.
- **Stato di vendita per unità** da `cantina_unita_annunci`, non solo
  dall'innesto `listings` sulla rappresentativa; una lettura fallita degrada
  allo stato per riga e non apre nulla che il database rifiuterebbe.
- **Nessun selettore che il database rifiuterebbe**: la quantità d'acquisto
  compare solo se `inventario_capacita()` dice `ordiniMultiUnita`; il browser
  manda un numero di bottiglie, mai un importo.
- **Cantina commerciale = scorte commerciali**: legge solo righe
  `commerciale` (`creaScortePartnerService`), senza strumenti da collezionista;
  la vetrina legge solo `vetrina_partner_catalogo`.

## Classi economiche VP-D (12 ottobre 2026)

Contratto completo in [`../docs/VP_D_CLASSI_ECONOMICHE.md`](../docs/VP_D_CLASSI_ECONOMICHE.md).
Parte 1: migrazione `20261012200000_vp_d_classi_economiche.sql`, griglia
`supabase/tests/12zb_vp_d_classi_economiche.sql` e prova su sessioni reali
`supabase/tests/12zb_vp_d_concorrenza.sh`, entrambe nel gate `Supabase DB
regression`. Supera, per l'aliquota, il 16% di
`docs/ALIQUOTA_PER_CLASSE_VENDITORE_SPEC.md` (strada A adottata, margine
Partner 1500 bps). Regole durevoli:

- **Una riga corrente PER CLASSE** in `public.marketplace_config`
  (`classe_venditore` = `privato` | `partner`, indice
  `marketplace_config_una_corrente_per_classe`, colonna senza default). Il
  lettore è `private.marketplace_config_corrente(classe)`: la versione a zero
  argomenti non esiste più, e una classe senza riga corrente blocca il
  checkout invece di ricadere sull'8%. Le griglie che asserivano «una riga
  corrente a 800 bps» filtrano `classe_venditore = 'privato'`.
- **Una sola formula** `private.marketplace_totale_cents`, invariata: il
  venditore riceve il suo prezzo, la classe sceglie solo il margine. Mai
  sottrazioni dal prezzo del venditore, mai «prezzo × 1,15».
- **La classe la decide il database.** Nucleo `stable`
  `private.venditore_classe_di(annuncio)`; nei punti autorevoli (checkout,
  proposte, pubblicazione) l'involucro `private.venditore_classe_risolvi`
  prende FOR SHARE sulle righe Partner del venditore, così una sospensione
  concorrente attende o vede l'ordine. Annuncio personale di un Partner
  attivo o sospeso → `partner` non vendibile; prodotto commerciale vendibile
  solo con Partner attivo, titolare con account attivo e `vendita_partner`
  acceso. Nessuna porta accetta la classe come parametro.
- **Congelamento.** `orders.venditore_classe` e i parametri economici
  dell'ordine sono immutabili (`orders_economia_immutabile`); il gate
  `orders_partner_checkout_gate` ricontrolla classe, parametri e commissione
  anche per writer privilegiati (hint `classe_incoerente`,
  `economia_incoerente`, `partner_checkout_non_disponibile`). La consegna
  rilegge la configurazione con la classe dell'ordine.
- **Preventivi autorevoli** `listing_preventivo` (anon/auth),
  `preventivo_vendita` e `prodotti_partner_miei` (auth): stessa riga e stessa
  formula del checkout. Le superfici del browser (scheda, proposta, checkout,
  vendita, catalogo Partner, riepilogo ordine) leggono solo questi preventivi
  con parser che verificano le identità subtotale/totale, mostrano importi al
  centesimo e non offrono azioni che il database rifiuterebbe.
- **Partner revocato: decisione aperta** (§4.1 del contratto). Il codice
  preserva il comportamento precedente: prodotti commerciali mai vendibili,
  annunci personali di nuovo privati.
- **Spegnere `vendita_partner` dopo un'accensione** lascia i prodotti
  commerciali già `attivo` nascosti agli acquirenti e non modificabili
  (`partner_vendita_non_disponibile` in `listings_bottiglia_idonea`):
  sospenderli prima di spegnere, se servono modifiche.

## Logistica multi-collo VP-E (12 ottobre 2026)

Contratto completo in [`../docs/VP_E_LOGISTICA_MULTI_COLLO.md`](../docs/VP_E_LOGISTICA_MULTI_COLLO.md).
Migrazione `20261012230000_vp_e_logistica_multi_collo.sql`, griglia
`supabase/tests/12zc_vp_e_logistica_multi_collo.sql` e prova su sessioni reali
`supabase/tests/12zc_vp_e_concorrenza.sh`, entrambe nel gate `Supabase DB
regression`. Regole durevoli:

- **Un ordine di più bottiglie spedite esige il preventivo logistico** dentro
  la transazione del checkout (`logistica_non_configurata` con i motivi nel
  `detail`); il vincolo differito `orders_logistica_coerente` lega anche gli
  scrittori privilegiati. Le griglie che creano ordini di più bottiglie
  spedite includono la fixture `12zc_vp_e_fixture_logistica.sql` (provider
  fittizi, solo nella transazione): senza, falliscono per costruzione.
- **La logistica è `orders.logistica_cents`**, dentro
  `addebito_totale_cents` (colonna generata, espressione cambiata con `SET
  EXPRESSION`) e fuori da `totale_cents` e dalla commissione. Ordini da una
  bottiglia, consegna a mano e ordini storici: zero, nessun collo, piano di
  sempre. Il frontend ricava la logistica dello storico come addebito −
  totale − imballaggio, per non dipendere dall'ordine di rilascio.
- **Colli pieni, un servizio per ordine, costo minimo deterministico**, solo
  con configurazione esistente (contributo, SKU operativo, motore WP6B di
  compatibilità, tariffa attiva, reti PUDO). Nessun peso volumetrico: nessun
  divisore è configurato. Ogni assenza produce un codice preciso per formato
  (`private.logistica_formato_mancanti`), mai un importo plausibile.
- **Congelamento e immutabilità.** `private.ordine_logistica` e
  `private.ordine_colli` non si aggiornano mai e si cancellano solo con
  l'ordine; `orders_economia_immutabile` comprende la logistica.
- **Il piano WP6B conosce i colli**: un servizio vale solo se regge tutti i
  colli (`private.logistica_servizio_regge_ordine`, vero per costruzione
  senza colli congelati).
- **Domicilio preventivabile, non ordinabile**: l'ordine non ha un indirizzo
  di consegna; la decisione WP6B n. 4 resta valida finché quel dominio non
  esiste.

## Predisposizione internazionale VP-F (12 ottobre 2026)

Migrazione `20261012233000_vp_f_predisposizione_internazionale.sql`, griglia
`supabase/tests/12zd_vp_f_predisposizione_internazionale.sql` nel gate
`Supabase DB regression`; lato client `frontend-next/src/lib/mercato.ts`.
Italia ed euro restano l'unico mercato operativo. Regole durevoli:

- **Registri unici.** `private.mercato_paesi` (ISO 3166-1 alpha-2 maiuscolo,
  cinque usi: registrazione commerciale, vendita, acquisto, origine e
  destinazione di spedizione) e `private.mercato_valute` (ISO 4217 minuscolo
  come `orders.currency`, cifre dell'unità minima). Paese assente = nessun
  uso. Nessun grant client; le interfacce leggono
  `public.mercato_configurazione()` (anon/auth), che non è un controllo.
- **Serrature di migrazione.** `mercato_paesi_solo_italia` e
  `mercato_valute_solo_eur` impediscono di abilitare un altro Paese o una
  seconda valuta con un UPDATE: aprire un mercato è una decisione del
  titolare che passa da una migrazione (insieme a fisco, fatturazione,
  logistica, pagamenti e all'allargamento dei `check (currency = 'eur')`
  esistenti, che restano la serratura delle colonne monetarie).
- **Paese dell'utente ≠ sede del venditore ≠ origine/destinazione.**
  `private.utenti_paese` (fuori da `profiles`, che `authenticated` legge per
  intero; assenza di riga = `IT`); `private.paese_sede_venditore` = Paese del
  Partner non revocato, altrimenti dell'utente;
  `orders.paese_origine`/`paese_destinazione` decisi dal trigger
  `orders_mercato_gate` (i valori passati dallo scrittore sono ignorati) e
  immutabili con la valuta (`orders_mercato_immutabile`). La destinazione è
  il Paese del compratore finché l'ordine non conserva un indirizzo.
- **Gate per qualunque scrittore** (42501, hint `paese_non_consentito` /
  `valuta_non_consentita`): ordini, proposte, annunci (`vendita`), Partner
  (`registrazione_commerciale`; il vecchio `partners_paese_italia` è ora
  `partners_paese_iso` più il gate) e punti PUDO. La Cantina personale non è
  commercio e non è filtrata.
- **Differiti dichiarati:** nessuna porta per scegliere il Paese dell'utente;
  indirizzi di consegna; IVA/accise/dogane e fatturazione estere; valute e
  conversioni; corrieri e Stripe esteri; traduzione inglese (solo la locale
  `en` dichiarata e `formatImportoMinimo`; le ~37 chiamate `"it-IT"` e
  `config/labels.ts` restano da migrare quando l'inglese sarà ammesso).

## Accessori Vinea — fondazione Beta VPM-015A (20 ottobre 2026)

Migrazioni `20261020120000_vpm_015a_accessori_fondazione.sql` e, correttiva per
decisione del titolare, `20261020170000_vpm_015a_accessori_rilascio_e_media_privati.sql`
(la prima era già distribuita, quindi congelata), griglia
`supabase/tests/12zh_vpm_015a_accessori.sql` nel gate `Supabase DB regression`;
contratto completo in `../docs/VPM_015A_ACCESSORI.md`. Catalogo e bozze senza
alcuna vendita. Regole durevoli:

- **Dominio separato.** Tabelle `private.accessori*` senza grant e senza viste;
  nessuna FK da o verso `listings`, `orders`, `payments`, `wines`,
  `bottle_units`. Gli «accessori» logistici (`packaging_options`, componenti di
  spedizione) sono costi di transazione del vino e non entrano nel catalogo.
- **Nessun campo economico.** Niente prezzo, valuta, varianti, dimensioni, peso,
  fornitore, IVA o commissione finché VPM-015B non li decide con FIN/LEG; il
  test `accessori-contratto.test.ts` e la griglia (casi 25–27) fanno fallire
  qualunque percorso di transazione o colonna economica.
- **Tre chiavi di visibilità.** `NEXT_PUBLIC_ACCESSORI_ENABLED` (solo
  navigazione), `ACCESSORI_ENABLED` (gate server, serve anche la pubblica) e
  `private.accessori_impostazioni.visibilita_pubblica` (database, spento di
  default). Con l'interruttore spento le letture pubbliche sono vuote anche a
  flag accese.
- **Il rilascio pubblico è del titolare.** Accendere la visibilità richiede un
  admin reale con il ruolo `accessori_release` in `public.user_roles` (assegnabile
  solo da `service_role`/SQL di produzione; nessuna identità nel repo); un admin
  ordinario può solo spegnere (interruttore di emergenza). Un trigger vincola
  anche i writer privilegiati; l'accensione è nel registro con utente e motivo.
  Procedura e limiti in `../docs/VPM_015A_ACCESSORI.md`.
- **Anteprima admin.** `p_anteprima = true` sulle tre letture richiede il ruolo
  admin reale (`user_roles`) e mostra le bozze; è la via per verificare la Beta
  in produzione senza accendere nulla.
- **Elenco chiuso di campi.** `private.accessorio_json` decide tutto il JSON:
  8 chiavi pubbliche, mai `quantita`, `stato`, `id` o date (lo `stato` compare
  solo in anteprima).
- **Identità riusate.** Nessun ruolo nuovo: `public.user_roles` /
  `private.partner_admin_richiesto()`. I Partner non creano accessori in 015A.
- **Catalogo non cancellabile.** Nessuna `DELETE`/`TRUNCATE` (trigger anche per i
  privilegiati): si archivia la scheda o si disattiva la categoria. Registro
  append-only delle azioni admin.
- **Foto private.** Il bucket `accessori-media` è privato: nessun URL pubblico,
  solo URL firmate a tempo (900 s). La policy di Storage concede la firma
  all'admin reale e, a chiunque, per le sole foto di schede pubblicate in
  categoria attiva con la visibilità accesa (`private.accessorio_media_pubblica`).
  Non rendere mai pubblico il bucket né aggiungere policy di lettura per `anon`
  oltre questa.
- **Navigazione mobile predisposta.** `NEXT_PUBLIC_ACCESSORI_NAV_MOBILE`
  (subordinata a `NEXT_PUBLIC_ACCESSORI_ENABLED`, spenta) sostituisce Home con
  Accessori nella barra mobile; il marchio resta il collegamento alla Home. Con la
  flag spenta la barra è identica a prima.
- **Residuo accettato.** Una URL firmata già emessa vale fino a scadenza anche
  dopo il ritiro della scheda; il ruolo di rilascio si assegna a mano.
- **Requisito per il blocco successivo (20 ottobre 2026; la parte «esposti» è implementata da VPM-015B1, la vendita no).** Gli
  accessori posseduti dagli utenti seguono il modello della Cantina delle
  bottiglie: privati per impostazione predefinita, poi esposti nella Cantina
  pubblica o messi in vendita, riusando visibilità, Cantina pubblica e annuncio
  senza forzarli nelle entità del vino (`wines`, `bottle_units`). Dettaglio in
  `../docs/VPM_015A_ACCESSORI.md`.

## Cantina Accessori personale — VPM-015B1 (21 ottobre 2026)

Migrazione `20261021090000_vpm_015b1_cantina_accessori.sql`, griglia
`supabase/tests/12zi_vpm_015b1_cantina_accessori.sql` nel gate `Supabase DB
regression`; contratto completo in `../docs/VPM_015B1_CANTINA_ACCESSORI.md`.
Implementa il requisito del titolare (accessori posseduti dagli utenti) **senza
alcuna vendita**. Regole durevoli:

- **Entità dedicata.** `private.cantina_accessori`: una riga per tipo posseduto con
  `quantita`; nessun accessorio in `wines`, `bottle_units`, `cellar_slots`; nessuna
  FK verso vino, annunci, ordini o pagamenti (le sole FK vanno a `profiles`, alla
  tassonomia `accessori_categorie` e, facoltativa e in sola lettura, a
  `accessori`). Proprietario sempre da `auth.uid()`.
- **Nasce privato, si espone per scelta.** Lessico `privata | cantina_pubblica`
  come `bottle_units.visibilita`; il trigger richiede un marcatore dichiarato dalla
  porta nella stessa transazione, quindi vincola anche i writer privilegiati.
  Esposto non significa in vendita.
- **Categoria dalla tassonomia Vinea.** FK per id (rinominare non rompe), foglia e
  attiva; la sottocategoria è obbligatoria dove esiste; gli utenti non creano
  categorie. `cantina_accessori_categorie_elenca()` serve la tassonomia a chi
  inserisce anche con il catalogo commerciale spento.
- **Due interruttori nel database**, spenti di default, indipendenti da quello del
  catalogo (015A): `funzione_attiva` e `visibilita_pubblica` in
  `private.cantina_accessori_impostazioni`. Accensione solo col ruolo
  `accessori_release` (stesso marcatore `vinae.accessori_rilascio`), spegnimento a
  ogni admin, registro append-only. Nessuna variabile d'ambiente. Un admin reale
  collauda la funzione e l'anteprima pubblica anche da spenta.
- **Lettura pubblica a campi chiusi.** Vista `private.cantina_accessori_pubblica`
  (`security_invoker = off`, `security_barrier`, filtro esplicito, join con
  `private.profili_pubblici`, nessun grant) e unica porta
  `cantina_accessori_pubblica_profilo(uuid, int, int, boolean)`: un profilo per
  volta, 10 chiavi, tetto 48. Mai note private, proprietario, legame col catalogo.
  Va aggiunta a ogni elenco chiuso delle viste di lettura pubblica.
  Dalla VPM-015QA/M1 (migrazione 20261101090000) la vista esclude gli accessori il cui annuncio
  B3 e oscurato, con modifiche richieste, ritirato dopo un provvedimento o ritirato col contenuto segnalato: la moderazione
  dell'annuncio non si aggira esponendo l'accessorio dalla Cantina (griglia 12zl).
- **Foto in bucket privato** `cantina-accessori-foto` (nome scelto per non
  collidere con i controlli sul bucket `accessori-media` della 12zh): lettura e
  scrittura del proprietario nella cartella `<uid>/<accessorio>/`; firma pubblica
  solo per foto di accessori esposti, non archiviati, con funzione e visibilità
  accese. Non rendere mai pubblico il bucket né aggiungere policy `anon` oltre
  quella di SELECT delle foto esposte. URL firmate a 900 s: ritiro efficace sulle
  nuove letture, non su quelle già emesse.
- **Frontend.** Sezione `CantinaAccessori` dentro `/cantina` (si nasconde se la
  funzione non è abilitata), `AccessoriCantinaPubblici` in profilo e Cantina
  pubblica (rende nulla se vuoto), `leggiAccessoriPubblici` (fail-closed) per le
  pagine server, pannello `CantinaAccessoriAdmin` in `/admin/accessori`. Per la
  vetrina Partner non si leggono accessori (la vendita Partner di accessori è
  fuori perimetro).
- **Residui accettati.** Contenuti pubblici senza pre-moderazione; file orfani se
  un account viene cancellato (serve un job di pulizia); ruolo di rilascio
  assegnato a mano.

## Annunci Accessori — VPM-015B2 (21 ottobre 2026)

Migrazione `20261021150000_vpm_015b2_annunci_accessori.sql`, griglia
`supabase/tests/12zj_vpm_015b2_annunci_accessori.sql` e prova di concorrenza
`12zj_vpm_015b2_concorrenza.sh` nel gate `Supabase DB regression`; contratto
completo in `../docs/VPM_015B2_ANNUNCI_ACCESSORI.md`. Prepara la futura vendita di
accessori posseduti **senza alcuna vendita**. Regole durevoli:

- **Margini per dominio.** Accessori privato 10% (1000 bps), Partner 15% (1500 bps),
  in `private.marketplace_margini_dominio` (versionata, una riga corrente per
  dominio e classe, `check (dominio <> 'vino')`, immutabile). Il vino resta in
  `marketplace_config` (800/1500). **Una formula sola** (`marketplace_totale_cents`)
  e **nessun parametro Stripe duplicato**: fee di riferimento e finestra si leggono
  da `marketplace_config` della classe. `private.preventivo_dominio` è il nucleo
  dei preventivi; per il vino coincide con `preventivo_classe`. Gli «accessori» di
  `pagamento_fee_accessori_cents` sono gli importi accessori dell'ordine (imballaggio,
  trasporto), non i gadget: il dominio si chiama `accessori_enologici`.
- **Annuncio = bozza.** `private.annunci_accessori`: stati `bozza | in_revisione |
  ritirato` (**non esiste «attivo»**), nessuna FK verso listings, ordini, pagamenti,
  proposte o vino, nessuna vista. `annunci_accessori_pubblica` risponde sempre
  `pubblicazione_chiusa`; `pubblicazione_attiva` è vincolata a falso. Il blocco che
  aprirà la vendita sostituisce quella porta e quel vincolo.
- **Quantità senza doppia fonte.** Il posseduto è `cantina_accessori.quantita`;
  l'impegnato è la somma degli annunci aperti, sempre derivata (nessuna colonna). Un
  solo annuncio aperto per accessorio; `quantità ≤ posseduto` sotto `FOR UPDATE`
  sull'accessorio per ogni writer; ordine dei lock *accessorio, poi annuncio*; la
  Cantina non toglie la merce sotto un annuncio aperto. Con gli ordini la FK
  annuncio → accessorio (oggi `cascade`, per la cancellazione dell'account) dovrà
  diventare `restrict` e le vendite parziali ridurre posseduto e annuncio nella
  stessa transazione.
- **Percorso dei privati.** Partner attivo/sospeso e Partner revocato non
  riabilitato non usano il percorso personale (`annuncio_accessorio_venditore`);
  classe e ammissione sono del database. Categorie vendibili **fail-closed**
  (`annunci_accessori_categorie`: nessuna riga = no) più dichiarazione di
  conformità (niente alcolici né articoli regolamentati).
- **Spedizione senza tariffa.** Nessuna tariffa inventata: preventivo
  `disponibile: false` (`tariffa_accessori_non_configurata`), mostrato come
  «non disponibile», mai 0 €; la commissione non tocca la spedizione; imballaggio a
  cura del venditore.
- **Interruttore** `preparazione_attiva` nel database, spento di default, accensione
  col ruolo `accessori_release` (stesso marcatore), nessuna variabile d'ambiente.
- **Frontend.** `accessori-vendita/` (provider, comando per scheda, finestra,
  riepilogo economico, interruttore admin) separato dalle cartelle B1, il cui test di
  contratto vieta parole economiche. Il browser sceglie solo accessorio, quantità e
  prezzo; ogni importo mostrato è del database e un preventivo incoerente non si
  mostra.
- **Residui accettati.** «In revisione» non ha ancora un destinatario operativo
  (moderazione = blocco successivo); le foto dell'annuncio sono quelle private
  dell'accessorio. *(Superati da VPM-015B3: vedi sotto.)*

## Pubblicazione automatica e moderazione degli annunci Accessori — VPM-015B3 (22 ottobre 2026)

Migrazioni `20261022090000_vpm_015b3_report_target_annuncio_accessorio.sql` (solo il
valore dell'enum, in un file proprio come per i Club) e
`20261022091000_vpm_015b3_pubblicazione_accessori.sql`; griglia
`12zk_vpm_015b3_pubblicazione_accessori.sql`, prova di concorrenza
`12zk_vpm_015b3_concorrenza.sh` e prova REST/Storage `12zk_vpm_015b3_e2e.mjs` nel gate
`Supabase DB regression`; contratto completo in
`../docs/VPM_015B3_PUBBLICAZIONE_ACCESSORI.md`. Decisione del titolare: **pubblicazione
automatica senza approvazione preventiva, moderazione successiva** — decisione sul
*modello*, non sul rilascio: tutto parte spento e **visibile non è acquistabile**.
Regole durevoli:

- **Stati.** `bozza | pubblicato | modifiche_richieste | oscurato | ritirato`.
  `in_revisione` non esiste più (le righe tornano bozza). Nessuno stato acquistabile,
  nessun ordine/checkout/pagamento/prenotazione di Accessori.
- **Gate.** `pubblicazione_attiva` spenta di default, accensione solo col ruolo
  `accessori_release` (anche per i writer privilegiati, marcatore transazionale);
  spegnere (ogni admin) nasconde subito. «Pubblicazione aperta» = Cantina + preparazione
  + pubblicazione. Le categorie pubblicabili sono una tabella **separata** da
  `vendibile` (filtro di preparazione): nessun backfill, fail-closed, approvazione solo
  dal rilascio e mai per categorie chiuse; revocare nasconde.
- **Guardia unica.** `private.annunci_accessori_guard` impone ogni requisito
  all'ingresso in `pubblicato` per ogni writer (interruttore, venditore, categoria,
  dichiarazione, foto, termini vietati, anti-elusione, prezzo calcolabile, quantità).
  Oscurare/richiedere modifiche/riaprire e i campi di esito richiedono il marcatore
  della moderazione; l'offerta pubblicata si cambia solo con l'aggiornamento controllato
  (`versione`+1, snapshot rifatto).
- **Snapshot.** `annunci_accessori_snapshot` (nome, marchio, categoria, percorsi foto)
  separato dalla Cantina, scritto solo alla pubblicazione; non si rifà alla riapertura da
  oscurato. Foto **non duplicate**: bucket privato, firma solo per snapshot di annunci
  visibili (o admin in moderazione); un file di un annuncio non ritirato non si
  cancella.
- **Moderazione riusata, non parallela.** Nuovo bersaglio `annuncio_accessorio` in
  `reports`/`audit_log`/`mod_action`; le quattro azioni sulla pratica ora lo gestiscono
  (senza il ramo avrebbero scritto un audit senza effetto); porta diretta
  `annunci_accessori_admin_modera`. Segnalazione solo per utenti **autenticati** (nessuna
  porta anonima). Anti-elusione proporzionata: accessorio con provvedimento non
  ripubblicabile, stesso articolo entro 90 giorni da una rimozione bloccato.
- **Letture pubbliche.** Solo funzioni (`annunci_accessori_pubblici_elenca`,
  `_pubblico_dettaglio`), nessuna vista; forma a 13 chiavi con prezzo per l'acquirente
  calcolato dal database, mai il prezzo del venditore né id di Cantina.
- **Residui accettati.** URL firmate già emesse valide fino a scadenza (900 s, misurato
  in E2E); file orfani alla cancellazione dell'account; nessuna pre-moderazione;
  segnalazioni anonime non supportate (verifica LEG se richieste dalla normativa).

## Grant di `public.profiles` dopo l'hardening del 18 settembre 2026

Migrazione `20260918090918_security_hardening_grants.sql` (PR #119):
`anon` non ha alcun privilegio su `public.profiles`; `authenticated` ha
`SELECT` di tabella e `UPDATE` **di colonna** sulle otto colonne della Fase 9b
(`username, bio, citta, provincia, esperienza, avatar_url, dob, obiettivi`);
`INSERT`/`DELETE` non esistono per i client, perché la riga nasce dal trigger
`on_auth_user_created`. La tabella ha `FORCE ROW LEVEL SECURITY`, innocuo per
`handle_new_user()` perché il proprietario `postgres` ha `rolbypassrls`. Non
sostituire mai il grant di colonna con un `grant update on public.profiles`:
renderebbe scrivibili dal client `stato_utente` e `provvedimenti`, lasciando il
solo trigger `profiles_stato_utente_guard` a fermare un utente sospeso.
`public_marketplace_config` è in sola lettura per `anon` e `authenticated`.

## Step-up auth sulle porte che fanno uscire denaro (18 settembre 2026)

Le sessioni restano lunghe per scelta; la contropartita, decisa dalla chat
organizzativa, è un'autenticazione **recente** (15 minuti) per il denaro che
esce verso l'utente. Migrazione `20260918102406_step_up_auth_prelievi.sql`.

- **Regola.** Ogni porta che fa uscire denaro verso l'utente chiama
  `perform private.autenticazione_recente_richiedi(900);` come **prima
  istruzione dopo il ramo di replay** e prima di rate limit, blocchi e
  scritture. Ogni nuova porta di questo tipo deve farlo nella stessa PR che la
  crea. Il replay di una richiesta già accettata non chiede riautenticazione:
  non crea nulla e ha la sua idempotenza.
- **Ambito deciso, non allargabile senza decisione.** Protetta oggi solo
  `public.balance_prelievo_richiedi`. Non protette per decisione di prodotto:
  `order_checkout_reserve_saldo` (merce all'indirizzo del compratore; costo di
  conversione) e `balance_prelievo_annulla` (annullare non è dannoso). Cambio
  password ed email: interruttori della dashboard Auth, non codice.
- **Come si misura.** La claim `session_id` del JWT (verificata con un token
  reale) individua la riga di `auth.sessions`; conta
  `greatest(sessions.created_at, max(mfa_amr_claims.updated_at))`. Il refresh
  sposta `refreshed_at`/`updated_at`, non quei due (misurato). Mai
  `max(created_at)` su tutte le sessioni dell'utente: un login fresco sul
  telefono farebbe passare una sessione vecchia rubata altrove. Fail-closed se
  manca la claim o la riga (sessione chiusa con logout: 403 misurato).
- **Risposta.** `raise sqlstate 'PGRST'` con `code = reauth_required` e
  `status 403`, non 401 (un 401 innesca refresh/logout nei client). PostgREST
  esige la chiave `headers` nel DETAIL anche vuota: senza, il client riceve un
  `500 PGRST121` (misurato).
- **Client.** `frontend-next` apre `ConfermaIdentita` e ripete la stessa
  chiamata con la stessa chiave di idempotenza. I metodi si leggono dalle
  identità (`getUser()`): identità `email` → password; `google`/`facebook` →
  nuovo giro OAuth con rientro su `/account` (l'importo va reinserito). Un
  account nato con Google non vede mai un campo password.
- **Limite noto.** Un account con identità `email` ma senza password (nato da
  magic link) vede il campo password e deve usare «password dimenticata». Un
  account Google che ha impostato una password Vinea ha solo l'identità
  `google` e conferma con Google.

## Regole di denaro introdotte dalla 7b

- La commissione è calcolata lato server e **congelata sull'ordine** insieme ai
  tre parametri che l'hanno prodotta. Il client non la propone mai, e cambiare
  `marketplace_config` dopo non tocca gli ordini già nati.
- La formula sta in un posto solo, `private.marketplace_totale_cents`, usata
  tanto dalla prenotazione quanto dalla vista di riconciliazione. Due copie da
  tenere allineate sarebbero due copie che divergono.
- L'arrotondamento del totale è sempre per eccesso: per difetto il margine
  scenderebbe sotto l'obiettivo di un centesimo.
- I fondi restano alla piattaforma perché non vengono mossi: l'addebito non
  porta `transfer_data` né `on_behalf_of`, e il Transfer nasce solo al rilascio,
  per il solo prezzo del venditore.
- La fee davvero trattenuta si misura e basta: nessun percorso di rilascio fondi
  la legge, e lo scarto rispetto alla fee di riferimento non è compensato da
  alcun automatismo.
- `charges_enabled`, `payouts_enabled` e il ruolo `seller_enabled` che ne deriva
  si scrivono solo applicando un evento firmato del fornitore, mai su richiesta
  del venditore. Il vincolo sta in un trigger, così vale anche per
  `service_role`.

## Payout d'ordine irrisolti e riconciliazione (5 dicembre 2026, WI-EXECUTION-06/07)

- Il Transfer diretto d'ordine è il percorso **precedente al saldo Vinea**: un ordine pagato dopo la D1 viene
  rilasciato nel saldo e `payout_coda` lo esclude. Non estenderlo: il denaro nuovo esce solo con un prelievo.
- Un esito senza prova di rifiuto resta `in_corso` (non entra in coda, non si contesta, non si riprende) e un rifiuto
  successivo non lo chiude. Si chiude solo con un Transfer esistente: `payout_riconcilia` (`service_role`).
- La verifica negativa **non esiste**: dopo un `fallito` la chiave di idempotenza può essere scaduta. Serve una
  decisione del founder su prova, attesa e ritentativo.
- Un identificativo di Transfer chiude un solo ordine **o** un solo prelievo (trigger sui due libri, con advisory lock).
- Un payout `trasferito` fissa `orders.payout_stato`: risolvere una contestazione non lo riporta indietro.
- Le righe `payouts` nascono solo da un reclamo: una riga su un ordine rientrato in `in_attesa` è un secondo tentativo e
  `payout_prepara` lo rifiuta (`tentativo_precedente`). Non riaprirlo senza una procedura di recupero approvata.
- `payout_prepara` prende il pagamento con `for share skip locked`: l'evento del fornitore blocca pagamento e poi
  ordine, il reclamo ha già l'ordine, quindi non deve aspettare. Non cambiarlo in un lock in attesa (deadlock).
- I rimborsi del vino nascono presso il fornitore e arrivano come evento firmato: il database li registra e conta le
  doppie uscite, non può impedirle. Runbook: `docs/PAYOUT_ORDINI_RICONCILIAZIONE_RUNBOOK.md`.

## Decisioni economiche chiuse dalla 7d (vincolanti, PR #22)

La 7d non ha scritto SQL. Ha chiuso decisioni che vincolano ciò che le fasi
successive possono costruire.

- **1a — l'auto-rilascio lo chiama uno scheduler esterno (GitHub Actions), non
  `pg_cron`.** `pg_cron` e `pg_net` sono esclusi, non rinviati: metterebbero
  service role key e job token in chiaro in `cron.job`, e `pg_net` è
  fire-and-forget, quindi `cron.job_run_details` registra `succeeded` anche su
  `401`/`503`. Riproporli richiede di riaprire la decisione. La 1d ha confermato
  `0 */6 * * *` e `PAYOUTS_BATCH_LIMIT` 50; un workflow schedulato gira solo dal
  branch di default, quindi il file dovrà stare su `main`.
- **1e — lo scheduler si accende e si verifica prima di `PAYMENTS_ENABLED`, mai
  dopo.** Invertito, la prima esecuzione erediterebbe un backlog storico di
  ordini già scaduti.
- **La credenziale del workflow è legacy anon JWT più `PAYOUTS_JOB_TOKEN`, non
  la service role key.** `payouts-release` costruisce il client privilegiato
  dalle variabili d'ambiente della function, quindi il JWT del chiamante serve
  solo ad attraversare il gateway e non porta autorità sul database. Finché
  `verify_jwt=true`, una chiave `sb_publishable_...` richiede una decisione
  separata sulla configurazione del gateway.
- **1c è chiusa:** notifiche native di fallimento e rotazione del job token sono
  responsabilità di Enrico / `enricopuntog-cpu`; rotazione ogni 90 giorni e
  immediata dopo sospetta esposizione. Nessuna integrazione esterna in 7g.
- **3a — la voce «protezione» (3%) esce dal modello Supabase**; in `frontend/`
  resta fino al cutover di Fase 13, dove la sua rimozione va scritta nella lista
  di cutover o nessuno se ne ricorderà.
- **2c — un tetto ai tentativi di riconciliazione della fee non deve mai essere
  un valore nuovo di `public.payment_stato`.** `payout_prepara`,
  `ordine_auto_rilascio_esegui` e `conferma_ricezione` filtrano tutti su
  `payments.stato = 'paid'`: un valore nuovo congelerebbe i fondi del venditore
  perché la piattaforma non riesce a leggere il proprio costo, e cancellerebbe le
  proprie prove, dato che `payments_fee_da_riconciliare_idx` filtra anch'esso
  `stato = 'paid'`. Il marcatore va derivato da un contatore `fee_tentativi >= N`
  e non deve entrare in alcun predicato di rilascio. Design approvato — opzione A,
  colonne contatore su `payments`, tetto a 5 — **schema non scritto**.
- **`spedizione` non si decide** finché la 3e non ha risposta commerciale: un
  importo unico o due dal partner logistico. Progettare prima è scommettere.

## Debiti e decisioni ancora aperte

### Bloccanti prima di denaro reale o beta pubblica

- Stripe Connect, payout e onboarding venditore: merged con la Fase 7b e
  verificati sul progetto reale dopo la corsa d'integrazione — schema a ledger e
  tre Edge Function `ACTIVE` — ma mai percorsi da un ordine e mai provati contro
  Stripe, nemmeno
  in test mode. Restano fuori il KYC oltre l'onboarding ospitato,
  l'interfaccia di gestione delle contestazioni e il recupero automatico di un
  rimborso successivo a un Transfer già creato;
- schedulazione dell'auto-rilascio: **integrata dalla 7g** con la PR #26 al
  merge squash `f9c53e0`, con sanità oltre 24 ore e modalità read-only quando
  `PAYMENTS_ENABLED=false`. Configurazione, secret e prima invocazione reale
  con pagamenti spenti sono chiusi: le run `35450587237` e `35450783027` hanno
  invocato `payouts-release` con `enabled=false` e zero trasferimenti, e le run
  schedulate successive restano verdi. Resta la verifica delle notifiche native;
- verifica legale italiana/UE su vendita di alcolici, età, privacy e modello
  marketplace;
- rate limiting condiviso per RPC/Edge Functions;
- threat model e revisione indipendente;
- gestione centralizzata segreti, osservabilità, alert;
- CSP: dalla PR #119 gli header di sicurezza e HSTS con `includeSubDomains;
  preload` sono in `netlify.toml`. La PR #123 ha chiuso la CSP enforcing con
  nonce per richiesta in `frontend-next/src/proxy.ts`, riletta sull'header del
  dominio reale il 23 settembre 2026. Resta `style-src 'unsafe-inline'`,
  richiesto dagli stili React/Radix correnti; la policy Report-Only di
  `netlify.toml` convive per raccogliere violazioni;
- backup e restore: il backup reale del run `35738026438` e stato decifrato e
  ricostruito in una branch Supabase temporanea, poi eliminata; il primo run
  automatico `35833711496` ha completato export, cifratura, upload, readback e
  Object Lock. Il capitolo B2/DR e chiuso e si riapre solo per guasto, incidente
  o requisito nuovo. HARDENING FUTURO non bloccante: ruotare la B2 Application Key
  con least privilege, rimuovendo
  `bypassGovernance` e `deleteFiles`;
- Leaked Password Protection in Supabase Auth: ON dal 18 settembre 2026 con
  secure email change e secure password change (record in
  `docs/PRELAUNCH_TASK_RECONCILIATION.md`); resta da valutare le passkey.
- enumerazione degli account nel recupero password (R-AUTH-01, 3 novembre
  2026, `docs/VPM_018_R_AUTH_01.md`): `/accedi` mostra lo stesso testo a
  iscritti e sconosciuti (il servizio, senza `indirizzoDellaSessione`, tratta
  come successo ogni errore non deciso prima della ricerca dell'account), ma
  GoTrue `/auth/v1/recover` resta un oracolo per stato, codice e tempo con la
  chiave anon (supabase/auth#2398). PARZIALMENTE MITIGATO / BLOCCATO DAL
  PROVIDER; la scelta fra CAPTCHA, Send Email Hook, limiti e recupero
  server-side è del titolare.

### Debiti della migrazione

- trasferimento della proprietà della bottiglia al compratore: chiuso dalla
  Fase 7, che al pagamento confermato crea l'unità privata del compratore in
  `orders.buyer_bottle_unit_id` e conserva quella storica del venditore;
- scheduler affidabile per scadenza annunci;
- catalogo condiviso: chiuso dalla Fase 6d-2a, che ha introdotto
  `wines.provenienza` e `creato_da` e ha tolto ai client la vecchia via
  `listing_crea`; resta da sorvegliare la moderazione della provenienza;
- automazione delle prove remote 33/33 e 11/11, oggi eseguite manualmente;
- automazione dei test Supabase in CI con database effimero: nessun job copre
  ancora `supabase/**`, e le griglie SQL si eseguono a mano. **La 7e ha misurato
  quanto costa:** la griglia 7c, versionata e mai eseguita, era rotta in quattro
  punti e non poteva committare in nessuno scenario; nessuno dei quattro difetti si
  vedeva leggendo il file. Una griglia versionata e mai eseguita non è una prova.
  Restano senza esito la griglia della Fase 7 (16 casi), quella della 7b (23) e
  quella della 6d-2a (18);
- test frontend per `frontend-next/`: esistono e sono imposti in CI da
  `MIN_TESTS`; la Fase 8 aggiunge contratti, adapter, mock e Realtime, mentre le
  pagine sono state verificate con uno smoke locale nel browser;
- revisione delle viste proprietario/security barrier prima del cutover;
- valutazione degli indici dopo traffico rappresentativo;
- rate limiting delle RPC Supabase;
- formattazione `formatEUR` che arrotonda alla visualizzazione gli importi con
  centesimi.

### Decisioni prodotto/infrastruttura non chiuse

- hosting del frontend Next.js;
- piano e regione Supabase;
- provider email transazionale;
- strategia di feature flag/cutover progressivo;
- provider AI e budget.

## Decisioni operative chiuse il 21 settembre 2026

- La finestra di contestazione e di 48 ore dalla consegna. Le prove sono
  fotografie private WebP ricodificate lato client senza EXIF; compratore,
  venditore e admin le leggono solo tramite URL firmati temporanei. Il venditore
  risponde entro 48 ore. La stima di tre giorni lavorativi parte dalla
  documentazione completa e non e una garanzia. Il payout resta bloccato usando
  il motore gia esistente; nessun rimborso o provider viene acceso.
- I Club nascono come proposte e richiedono approvazione. Possono essere aperti
  o chiusi, hanno richieste di ingresso, moderatori, regolamento versionato,
  link esterni e audit append-only. Dalla PR #128 la superficie e aperta con
  `NEXT_PUBLIC_CLUBS_ENABLED=true` e `CLUBS_ENABLED=true`: le viste pubbliche
  espongono soltanto Club approvati e ogni scrittura passa da RPC autenticate.
- Il banner incidenti e scrivibile solo da `admin` o `emergency_delegate`, con
  audit append-only. La migrazione non assegna il ruolo a nessuno. La pagina di
  stato statica deve essere distribuita su infrastruttura separata.
- `emergency_delegate` e una capability di sola continuita: compare soltanto in
  `public.incident_notice_set`. Ogni controllo di ruolo usa un ruolo letterale
  (`has_role(..., 'admin')` o `ur.role = 'admin'`); un controllo del tipo
  "qualsiasi riga in `user_roles`" darebbe al delegato poteri admin. La griglia
  `supabase/tests/12h_emergency_delegate_matrix.sql`, nel gate `Supabase DB
  regression`, lo verifica per catalogo e per comportamento: il delegato deve
  avere gli stessi esiti di un utente normale su ogni RPC e relazione diversa
  dal banner, e ogni RPC riservata agli admin deve rifiutarlo con `42501`. Una
  nuova porta per il delegato richiede di aggiornare quella griglia e
  `docs/EMERGENCY_DELEGATE_ACCESS_MATRIX.md`.
- Dal 23 settembre 2026 (migrazione `20260923200000`) il delegato usa il banner
  solo con `auth.jwt() ->> 'aal' = 'aal2'`: il controllo sta nella porta,
  prima di validazione, rate limit e scritture, con hint `aal2_required`;
  claim assente vale aal1. L'admin resta ammesso in aal1 per scelta. Una nuova
  capability del delegato deve applicare lo stesso vincolo nel database, non
  solo nella UI. Prove: griglia 12h (controlli 19–21) e
  `supabase/tests/12h_delegate_mfa_e2e.mjs` con token reali di GoTrue, nel
  gate CI. La MFA è offerta solo ai ruoli di continuità (`/account/sicurezza`).
- GitHub: `main` protetto dal ruleset `main-protection` (PR, squash, niente
  force push o cancellazione, sei check di Actions, review di Code Owner) e da
  `.github/CODEOWNERS` (tutto, `.github/` e il file stesso al titolare;
  `/status-page/site/` senza owner). I job con secret dichiarano environment
  limitati a `main` (`production-backup`, `production-payouts`), che
  contengono gli **unici** valori: a livello di repository non esiste alcun
  secret dal 23–24 settembre 2026. Un nuovo secret va creato nell'environment
  del job che lo usa, mai nel repository (un secret di repository tornerebbe
  leggibile da un workflow su qualunque branch). Un nuovo workflow con secret
  dichiara un environment (test in `operational-foundations.test.ts`) e
  nessun workflow usa `pull_request_target`, che girerebbe con il ref di
  `main`. Prova negativa: da un altro branch i job con environment, anche con
  `deployment: false`, sono rifiutati prima di partire.
- Disaster recovery del delegato di emergenza: modello **A** per la Beta
  (decisione di Enrico del 24 settembre 2026). Il delegato non riceve la
  chiave privata `age`, ruoli Supabase *Owner*/*Administrator* né una
  capacità break-glass; il restore catastrofico resta a Enrico. Il modello B
  si rivaluta prima dei pagamenti reali.
- La destinazione offsite scelta e Backblaze B2 EU Central con cifratura `age`,
  Object Lock e retention 30 giornalieri, 12 settimanali, 12 mensili. Il job
  è attivo dal 22 settembre 2026 e resta fail-closed se il gate non vale
  esattamente `true` o se configurazione, retention o readback non sono validi.
  Il run schedulato `35833711496` del 23 settembre 2026 ha verificato il primo
  ciclo automatico completo con il gate attivo; il ritardo di avvio non modifica
  la cron `17 2 * * *` UTC.

## Eccezione nominativa dell'audit delle dipendenze (3 ottobre 2026)

`bun audit` gira nel solo job `Frontend Next` e prima di lint, typecheck, test e
build: un avviso nuovo fa cadere il check richiesto senza che la soglia dei test
venga nemmeno misurata. Il 3 ottobre 2026 GHSA-vfj7-8cjw-p6xm (high, stack
exhaustion in `braces <= 3.0.3`) ha reso rossa ogni PR verso `main` senza che il
repository fosse cambiato: albero delle dipendenze identico, stesso job verde il
giorno prima. L'ultima `braces` pubblicata è la 3.0.3, quindi non esiste
versione corretta da installare, e né attendere upstream né disattivare l'audit
erano opzioni.

Lo step `Audit dependencies` esegue `.github/scripts/frontend-next-audit.mjs`,
che legge `bun audit --json` e ammette **un solo** finding, per nome:
GHSA-vfj7-8cjw-p6xm su `braces` 3.0.3 con intervallo vulnerabile `<=3.0.3`, e
soltanto mentre il pacchetto resta transitivo di tooling di sviluppo
(`eslint-config-next › @next/eslint-plugin-next › fast-glob › micromatch ›
braces`; il ramo `shadcn › fast-glob` è sparito con VPM-017). La regola durevole
è che l'eccezione è **fail-closed fuori da quel caso esatto**: una seconda
advisory, la stessa advisory su un altro pacchetto, un intervallo vulnerabile
allargato, una versione installata diversa o doppia, `braces` raggiungibile dal
grafo di runtime dell'applicazione, `braces` dichiarata fra le dipendenze
dirette, un output non interpretabile o un'uscita inattesa di `bun` tornano a
bloccare il check richiesto. Il confine dev-only non è assunto: la chiusura di
runtime è calcolata da `bun.lock` partendo dalle sole `dependencies` del
workspace e seguendo anche i rami `optionalDependencies` e `peerDependencies`,
e un ramo irrisolvibile conta come runtime, perché un grafo illeggibile non deve
poter tenere in vita un'eccezione. I casi della policy stanno in
`.github/scripts/frontend-next-audit.test.mjs` e girano nello stesso step prima
del gate, così una policy rotta non passa per verde.

Nessun `continue-on-error`, nessun `|| true`, nessun filtro di severity e
`MIN_TESTS` invariato: l'unico modo di ammettere un'altra vulnerabilità è
scriverla, con la sua motivazione, nello script e qui. Quando `braces` esce
dall'intervallo vulnerabile — nuova pubblicazione upstream o tooling che non la
tira più dentro — l'eccezione va rimossa, non lasciata a dormire.

### Rimedio VPM-017 (29 ottobre 2026)

Il 29 ottobre 2026 il gate è tornato rosso su ogni PR con 24 advisory pubblicate
dopo l'ultimo verde su `main`: tre su `next` 16.3.8 (GHSA-2464-fhr4-w9xw e
GHSA-673q-mjm6-r5xr critical, GHSA-p3m5-59mp-jv5r high), le altre su
transitive di solo sviluppo. Il rimedio non tocca il wrapper:

- `next` ed `eslint-config-next` 16.3.8 → 16.4.3 (stabile; la correzione è
  dalla 16.4.1);
- `shadcn` tolto dalle `devDependencies`: non era importato da nessun sorgente,
  script o workflow (solo CLI di generazione dei componenti, `components.json`
  resta) ed era l'unico ingresso di `deepmerge` (GHSA-gcqx-w48m-w2h4, nessuna
  versione corretta pubblicata), `undici`, `systeminformation` (via
  `@dotenvx/dotenvx`), `ip-address` (via `socks`), `@modelcontextprotocol/sdk`
  con `express`/`body-parser`/`qs`/`@hono/node-server`, `ajv` 8/`fast-uri`;
  la CLI si usa a richiesta con `bunx shadcn@<versione>`;
- tolti gli override `@modelcontextprotocol/sdk` e `hono`, che servivano solo
  a quel ramo;
- override `zod` 4.6.7 (GHSA-mrhx-c7xc-m3w5, `<4.6.6`): l'unico consumatore
  rimasto, `eslint-plugin-react-hooks`, dichiara `^3.25.0 || ^4.0.0`.

Una seconda eccezione nominativa per `deepmerge` è stata scartata: l'eccezione
resta una sola. Se la CLI di `shadcn` torna fra le dipendenze, il gate tornerà
rosso finché `deepmerge` non pubblica una correzione.

## Comandi di verifica

### `frontend/`

```powershell
cd frontend
bun install --frozen-lockfile
bun run lint
bun run typecheck
bun run test
bun run build
```

### `frontend-next/`

```powershell
cd frontend-next
bun install --frozen-lockfile
bun run lint
bun run typecheck
bun run test
bun run build
```

Lo script `test` esiste ed è eseguito anche in CI, dietro la soglia minima
`MIN_TESTS` definita in [`.github/workflows/ci.yml`](../.github/workflows/ci.yml).
La soglia è volatile e va letta dal workflow: serve perché `bun test` esce 0
quando i file di test esistono ma non contengono casi. Si alza deliberatamente
quando si aggiungono test; non si abbassa come manutenzione.

### `backend/`

```powershell
cd backend
python -m compileall -q .
python -m ruff check .
$env:APP_ENV = "test"
python -m pytest -q
```

I test backend non devono usare rete, MongoDB reale o credenziali
Stripe/AI.

### Gate database Club/contestazioni (`Supabase DB regression`)

Il workflow [`.github/workflows/supabase-db-regression.yml`](../.github/workflows/supabase-db-regression.yml)
gira su ogni PR, sui push su `main` e su richiesta manuale. Lo scope è calcolato
da [`.github/scripts/supabase-db-gate-scope.sh`](../.github/scripts/supabase-db-gate-scope.sh)
sul diff `HEAD^1..HEAD`. Sono pertinenti:

- `supabase/migrations/**`, `supabase/config.toml` e `supabase/seed.sql`;
- `supabase/tests/7c_*`, `12e_*`, `12f_*`, `12g_*`, `12h_*`, `12i_*`, `12j_*`,
  `12k_*`, `12l_*`, `12m_*`, `12n_*`, `12o_*`, `12p_*`, `12q_*`, `12r_*` …
  `12y_*` e `12z*` (che copre anche `12z_vp_c_concorrenza.sh`);
- il workflow e lo script di scope stessi.

Per il resto il gate produce uno skip dichiarato (notice e job summary), non un
fallimento. Se il diff non è calcolabile, il gate gira.

Quando è pertinente, `supabase start` (CLI fissata) costruisce uno stack
locale dalle migrazioni del commit: database, Auth, PostgREST, Storage e
gateway. Poi [`supabase/tests/12g_ci_run.sh`](../supabase/tests/12g_ci_run.sh)
esegue nell'ordine:

1. le griglie `12e`, `12g_..._regressions` e `12f`;
2. la fixture `12g` con password generata a runtime e mascherata;
3. l'E2E `12g` completo nelle tre fasi (177 controlli);
4. il controllo economico: importi e stato degli ordini invariati e zero righe
   in `payments`, `payouts`, `balance_*` e `payment_provider_events`;
5. in `trap EXIT`, pulizia e conteggio dei residui, che devono essere tutti a
   zero.

Lo stack è distrutto in uno step `always()`.

Guardie fail-closed prima di qualunque scrittura:

- API e database devono essere su loopback; il ref di produzione è rifiutato e
  non esiste fallback remoto;
- il ledger `supabase_migrations.schema_migrations` deve coincidere versione per
  versione con `supabase/migrations/`;
- non devono esistere utenti Auth estranei alla fixture.

Il driver `12g_club_dispute_e2e.mjs` accetta soltanto loopback o
`<ref>.supabase.co` diverso dalla produzione. Con `E2E_REQUIRE_LOOPBACK=true`,
impostato dal runner, accetta solo loopback. Le guardie e lo scope hanno test
senza rete in [`.github/scripts/supabase-db-gate.test.sh`](../.github/scripts/supabase-db-gate.test.sh),
eseguiti nel job CI "Continuity scripts".

Perché non la Supabase Preview: il branch Preview è creato dall'integrazione
GitHub di Supabase e il suo check "Supabase Preview" riporta solo l'esito delle
migrazioni. URL, chiavi e password del database del branch arrivano ad Actions
soltanto con un access token di account Supabase, che vede anche la
produzione. Nel repository i secret Supabase esistenti puntano alla
produzione. Usarli, o aggiungere quel token, darebbe al job di regressione un
potere sulla produzione e lo renderebbe dipendente dai tempi
dell'integrazione. Lo stack effimero non richiede secret, gira identico sulle
PR da fork (evento `pull_request`, token in sola lettura) e ha una prontezza
deterministica: `supabase start` ritorna a migrazioni applicate e il runner
rilegge comunque il ledger. Eseguire il 12g anche sulla Preview richiederebbe
un token Supabase limitato ai soli branch, che oggi non è disponibile.
Resta possibile a mano con il procedimento del 23 settembre.

## Fonti dettagliate

- [`../docs/ROADMAP_V1.md`](../docs/ROADMAP_V1.md)
- [`../docs/MIGRATION_PHASE_1_BACKLOG.md`](../docs/MIGRATION_PHASE_1_BACKLOG.md)
- [`../docs/adr/001-target-architecture.md`](../docs/adr/001-target-architecture.md)
- [`../docs/adr/002-migration-strategy.md`](../docs/adr/002-migration-strategy.md)
- [`../docs/SECURITY.md`](../docs/SECURITY.md)
- [`../docs/DEVELOPMENT.md`](../docs/DEVELOPMENT.md)
- [`../docs/ENVIRONMENT.md`](../docs/ENVIRONMENT.md)
