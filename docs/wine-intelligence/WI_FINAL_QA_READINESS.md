# Wine Intelligence — collaudo consolidato e prontezza operativa

30 novembre 2026, baseline `da7d92a` (WI-020, PR #336). Non riapre WI-001–020. Nessun popolamento, nessuna
attivazione, nessuna chiamata AI, nessuna nuova risorsa a pagamento. Legenda: **verificato** (misurato in questo
collaudo), **documentato** (letto in un verbale o in una fonte), **dichiarato** (riferito, non riletto), **proposta**.

## 1. Baseline (verificato, sola lettura)

CI `46403237348`, Security `46403237256`, browser `46403237270`, DB regression `46403237212`: verdi su `da7d92a`.
Production `pijnmcllmfgjmgsvtcej`: ledger 164, ultima `20261207100000`, solo il ramo `main`, 12 vini applicativi,
0 canonici, 0 chiamate AI, 0 tariffe, `pg_cron` assente. Spenti: promozione, proiezione, intake, foto, richieste di
verifica, stima, conservazione. Netlify `6b0d5431ba20c8ad5e032bd5` `ready` su `da7d92a`. I secret delle Edge Function
non sono stati letti. Issue #322 aperta, 0 commenti.

Artefatto `wi020-dimostrazione` della corsa `46403237212` letto: **65 passi su 65**. La dimostrazione non è stata
rieseguita: il delta di questo collaudo non tocca database, Edge Function né le sue route.

## 2. Percorsi collaudati (verificato)

Stack dedicato `vinea_e2e` (164 migration), dati e fornitore sintetici, distrutto a fine sessione; residui a zero.
«WebKit» è quello di Playwright, **non Safari reale**.

| Percorsi | Suite | Esito |
|---|---|---|
| curatore e proposte, scheda vino e fonti, mercato filtrato, annuncio, wizard e scelta dal catalogo, Cantina e pannello 3D, stima «dati insufficienti», evidenze e consenso foto, ritiro, revoche, catalogo spento | `wine-intelligence`, desktop, 375 px, WebKit | 27/27 (9 per progetto) |
| Sommelier sul vino e sull'intera Cantina, consenso e revoca, fonte revocata, AI spenta | `e2e:sommelier`, desktop, 375 px e **WebKit (prima mancante)** | 9/9 |
| Marketplace, ricerca e filtri, ricerca canonica, ciclo del catalogo, consigli di Cantina, note, media pubblici | sette suite, tre motori | 73/73 |

La suite completa e i gate sul candidato finale si leggono dalla PR.

## 3. Difetti confermati e corretti

### Cantina 3D nera — **difetto di Production**

- **Riproduzione:** sul codice di `da7d92a` il canvas mostra solo sfondo e pavimento; `pageerror Failed to fetch`.
- **Causa:** `<Text>` di drei senza font fa scaricare a troika il resolver dei caratteri da `cdn.jsdelivr.net` e
  sospende finché non risponde. Il `Suspense` avvolge **tutti** i moduli: nessuno scaffale e nessuna bottiglia. La
  `Content-Security-Policy` **enforcing** servita da vineawineclub.com (letta il 30/11 con una richiesta anonima) non
  ammette quell'origine in `connect-src`: non era un effetto del browser headless. Il difetto si presenta con almeno
  un modulo. Non è stato osservato con un account Production.
- **Escluso:** WebGL (pavimento disegnato), dimensione del canvas, asset della scena (non ne carica), differenza
  desktop e mobile.
- **Correzione:** l'etichetta del modulo usa `<Html>`, già presente nella scena: nessuna rete, asset o dipendenza, e
  nessun limite sui caratteri scritti dall'utente. Un font locale non bastava: per i glifi non coperti troika torna al
  CDN. Il contenitore è `isolate`, perché lo z-index di `Html` non copra header e dialoghi.
- **Rosso → verde:** il caso 3D non ammette più alcun errore di pagina e controlla dimensione del canvas, pixel
  dell'anello di selezione, etichetta e zero richieste al CDN. Rosso sul codice precedente, verde sui tre progetti.
  Gira nello smoke della CI. La scena resta scura: il tema non è stato ridisegnato.
- `frontend/` (legacy) usa lo stesso `<Text>`; la sua CSP e il suo runtime non sono stati collaudati né modificati.

### Riquadro immagine bianco — **non è un difetto**

Non appartiene al pannello Sommelier: è la scheda della Cantina senza foto, il cui ripiego `vinea-bottle-1.jpg` è
un'immagine lazy. Nelle istantanee a pagina intera può non essere ancora caricata. Portata in vista, si decodifica sui
tre progetti. Nessuna modifica all'applicazione; il caso ora lo controlla.

### Correzioni alle sole prove

La pulizia della suite Sommelier non cancellava `private.ai_porte`: tre progetti di fila esaurivano la quota oraria dei
nuovi account (il limite funziona). Su WebKit `scrollIntoViewIfNeeded` non muove una scheda con
`content-visibility: auto`: il caso usa uno scroll esplicito.

## 4. OCR e dimensione della funzione

| Misura | Valore | Fonte |
|---|---|---|
| funzione server prima di WI-020 (anteprima di #334, `959ff75`) | 25.137.943 byte | verificato, metadati del deploy |
| funzione server in Production, `6b0d5431…` | **46.931.361 byte** (+21,8 MB circa), deploy `ready` | verificato |
| traccia OCR isolata | 390 file, 88,6 MB, 771 ms, circa 143 MB di memoria | documentato (WI-020 §3) |
| limite di 250 MB **scompattati** | [documentazione Netlify](https://docs.netlify.com/build/frameworks/framework-setup-guides/nextjs/legacy-runtime/troubleshooting/) | documentato (pagina del runtime Next precedente) |
| limite di 50 MB compressi | nessuna fonte ufficiale trovata | **non confermato** |

La dimensione scompattata dell'intera funzione ospitata non è misurata. Non c'è oggi un motivo concreto per separare il
caricamento o ridurre varianti: nessuna modifica. In locale il server scrive `failed to load ./ita.special-words`,
mentre la lettura riesce.

**Prova ospitata (gate aperto):** serve un ambiente Netlify con dati non Production, senza credenziali Production, e le
sole due fixture ammesse. Non esiste. `foto_enabled=false` e `ACQUISIZIONE_IMMAGINI_REALI=false` restano.

## 5. Upload WI-018 e vetrina Partner

**Esito del controllo del founder: non acquisito.** In Production, dal rilascio di WI-018, il bucket `annunci` non ha
oggetti nuovi (6, l'ultimo del 20/08) e `private.media_pubblici_upload` ha zero righe. Non c'è quindi evidenza di un
upload riuscito; le due letture non distinguono «non eseguito» da «fermato prima della prenotazione». Il percorso su
stack isolato (`media-pubblici`) è verde. Nessuna regressione confermata, nessuna modifica.

**Vetrina Partner da Safari** (preesistente da VP-B, non regressione di WI-018): il client pretende WebP, che Safari non
codifica da canvas; anche database e bucket ammettono solo WebP.

**Proposta, non implementata:** solo per `partner-vetrine`, il client ripiega in JPEG come per gli Annunci, la route
accetta quel formato in ricezione, la prenotazione resta `image/webp` e il server ricodifica in WebP con `sharp`, già
presente. Database, bucket e consumer in lettura non cambiano. Tocca la pipeline di sicurezza di WI-018: PR a sé con
review mirata. **Non copre** le foto Accessori (`accessori-media`, `cantina-accessori-foto`), che usano la stessa
preparazione ma caricano direttamente in bucket solo WebP.

## 6. Price Intelligence: i 12 rossi di `price_intelligence_1a`

La griglia (agosto 2026) è fuori dal gate CI ed è scritta per PostgreSQL con `9c_bootstrap_postgres_locale.sql`.
Eseguita sul banco: 20/32 come nel report WI-020. Cause isolate con copie usa e getta; **la griglia versionata è
invariata**.

| Casi | Causa | Classe | Prova |
|---|---|---|---|
| 12 | impersona con `vinea.uid`, che l'`auth.uid()` di Supabase non legge | incompatibilità del banco | con la funzione del bootstrap: 21/32 |
| 2, 3, 4, 5, 6, 7, 24, 25 | le fixture pubblicano senza la dichiarazione di confezione (VP-A) e il caso 3 scrive una foto non validata (WI-018) | fixture obsolete, con rossi a cascata | corrette nella copia: passano |
| 8, 9 | attendono `Magnum 1,5 L`; da VP-C il formato dell'unità è normalizzato in `1,5 L` (1500 ml) | attesa non più coerente col contratto | corretta nella copia: **31/32** |
| 27 | elenco chiuso delle funzioni che nominano la tabella: mancano `prezzi_admin_osservazioni` (WI-017) e `private.prezzi_condizioni_vendite` (WI-020) | attesa non più coerente col contratto | entrambe `STABLE` senza scritture; la prima richiede l'admin del catalogo ed è dietro un interruttore spento; passano enum, vincolo e rifiuto della fonte inventata |

**Nessun difetto applicativo.** Il motore dei comparabili non è toccato. Aggiornare la griglia, se la si vuole nel gate,
è un lavoro a sé.

## 7. Gateway AI: confronto per la decisione sul budget

Contratto attuale (documentato, WI-020 §5): ogni tentativo prenota `R = (finestra × tariffa_input + max_output ×
tariffa_output) / 1.000.000`; per il modello di prova la finestra è 1.047.576 token a fronte di 1.311–4.955 byte inviati.

| | A — mantenere la finestra intera | B — conteggio esplicito |
|---|---|---|
| Limite | certo per contratto del modello | richiede il conteggio più un margine; la finestra resta il ripiego |
| API | Chat Completions, invariata | l'endpoint documentato è solo della **Responses API** ([guida](https://developers.openai.com/api/docs/guides/token-counting), [riferimento](https://developers.openai.com/api/reference/resources/responses/subresources/input_tokens/methods/count)): migrazione di adattatore, formato e test |
| Che cosa garantisce | tetto mai superato per l'input | la guida parla del conteggio esatto che il modello riceverà, con formattazione e strumenti; **non** dichiara che coincida con i token fatturati |
| Costo, limiti, conservazione del conteggio | — | le pagine lette il 30/11 **non** ne parlano. Corregge il «gratuito» di WI-020 §5 |
| Effetti ulteriori | tetti sotto R rifiutano tutto; pochi esiti ignoti fermano il periodo | una seconda trasmissione del prompt, un guasto e una latenza in più |
| Ordine di grandezza (tariffa **sintetica** 1/4 USD per milione) | R ≈ 1,05 USD | per pochi KB, qualche millesimo di USD prima del margine (stima, non misurata) |

**Proposta:** prima attivazione con A, dimensionando il tetto come R × richieste concorrenti volute più un margine per
gli esiti ignoti. Valutare B dopo la scelta di modello, listino e budget, verificando prima costo, limiti e
corrispondenza con la fattura. Nessuna migrazione del gateway e nessuna scelta di modello è stata fatta.

## 8. Sicurezza Netlify

Dettaglio, inventario e procedure in `docs/SECRETS_PRODUCTION.md`. Due anteprime da rimuovere (`6b0cc11b…`,
`6b0d479e…`), contesti della variabile da restringere (stato **dichiarato**, non riletto), sostituzione della chiave
legacy con una scadenza documentata a fine 2026. Nessuna divulgazione accertata; nulla è stato ruotato, eliminato o
chiuso.

## 9. DATA READY — ordine esecutivo (nulla è stato eseguito)

| # | Passo e runbook | Già disponibile | Serve al founder |
|---|---|---|---|
| 1 | **F-06**, percorso amministrativo (`WI-015-ACTIVATION-GATE.md` §4) | `preflight-founder.ps1` | installare `psql` e certificato CA, eseguire la prova |
| 2 | **F-08**, backup e ripristino (§4.2; `CONTINUITY_AND_BACKUP_RUNBOOK.md`) | backup giornaliero verde il 30/11 (`46412618347`, esito del workflow) | verifica dell'archivio del giorno (AWS CLI, chiave `age`); accettare il rischio (c) o pagare un restore isolato |
| 3 | Disco e approvazione della regola | impronta e digest nel runbook | leggere il disco; approvare per iscritto `lwin-conservative-v1` (irreversibile); finestra e `MAX_BATCH_AUTORIZZATO` |
| 4 | **Simulazione** LWIN (`PROMOZIONE_CANONICA_RUNBOOK.md`, `00`–`02`) | 212.894 record, procedura provata in CI | mandato del §5 del gate |
| 5 | **Popolamento canonico privato** (la promozione a lotti `03`–`05`) | arresti e ripresa nel runbook | stesso mandato; un solo esecutore |
| 6 | **Proiezione** (runbook §6, decisione separata) | interruttore spento | decisione, dopo le misure di ricerca a catalogo popolato (runbook §6, punto 1). L'ordinamento oltre 2.000 risultati, qui indicato il 30/11 come debito, era già chiuso da WI-008 (`wi008b`, nel gate) |

Il gate del 27/11 precede le migration successive (ledger 146 → 164): impronta, digest e stato **vanno riletti** con
`00` e il §4.1 del runbook prima di approvarli. Se differiscono, ci si ferma.

## 10. OPERATIONAL READY — ordine proposto

| # | Condizione | Già disponibile | Decisione o azione founder |
|---|---|---|---|
| 0 | Credenziali (`SECRETS_PRODUCTION.md` §4–5) | inventario, compatibilità sul banco, sequenza | contenimento subito; sostituzione entro la scadenza |
| 1 | Fonti autorizzate e diritti (WI-020 §2) | registro con licenza, attribuzione, autorizzazione | quali fonti e con quali diritti; oggi nessuna |
| 2 | Legacy AI | fornitore disabilitato nel repository | attestare il runtime distribuito del backend legacy |
| 3 | Tariffe e budget (`COMPANY_BRAIN.md` §7.1, §8.7; §7 sopra) | gateway, prenotazione, arresto | modello, tariffe, tetti, tetto presso il fornitore |
| 4 | Host dei worker (§3.1, §8.4, §10.1) | worker e registrazione degli agenti | scegliere l'ambiente (eventuale costo) |
| 5 | Scheduler (§8.2, §10.2) | `installa`, `attiva`, `riconcilia` | accensione per lavoro; `pg_cron` non provato su progetto ospitato |
| 6 | Sentinel (§4, §8.5, §10.3) | 36 controlli | fonti una alla volta e mittente ristretto |
| 7 | Osservatore indipendente, issue #322 (§8.3, §10.4) | `brain.heartbeat_minimo()` | esecutore fuori da Supabase; la connessione reale non è provata |
| 8 | Notifiche (§10.5) | casi P0–P3 e `brain_notify` | canale e destinatari |
| 9 | Diritti e conservazione delle evidenze (WI-020 §3, §7; §8.8) | ritiro e Sentinel sulla revoca | periodi, basi legali, linguaggio; senza, `foto_enabled` resta spento |
| 10 | Gate pagamenti | `PAYMENTS_ENABLED` spento per ultima attestazione (WI-017) | decisione separata, dopo il punto 0 e i residui pre-Stripe di `CHANGES.log` |

## 11. Costi, strumenti e limiti di attestazione

- **Costi:** nessuna risorsa creata, nessuna Preview, nessuna chiamata AI a pagamento.
- **Modello:** il runtime dichiara `claude-sonnet-5-5`. L'effort è impostato ma il suo valore non è stato letto
  (stampare variabili d'ambiente è vietato). L'endpoint configurato ha host `api.anthropic.com`, controllato come solo
  booleano: **OmniRoute e il profilo `vinea-coding` non risultano in uso**. Nessuna configurazione è stata cambiata.
- **Skill caricate:** `vinea-browser-qa`, `superpowers:systematic-debugging`. Di `vinea-task` (solo manuale) e
  `vinea-security` è stato letto e seguito il metodo, senza subagente di audit. Due letture di documentazione pubblica
  tramite l'agente `web-fetch`; nessuna nuova review indipendente.
- **Non verificato:** Safari reale, runtime Netlify e gateway Supabase ospitato per le novità, OCR ospitato, upload
  autenticato in Production, contesti attuali della variabile Netlify.
