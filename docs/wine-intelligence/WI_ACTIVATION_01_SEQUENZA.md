# WI-ACTIVATION-01 — sequenza unica di attivazione (BUILD → OPERATIONAL READY e DATA READY)

Data: 10 dicembre 2026. Stato: **preflight di attivazione; nulla è stato creato, acceso o speso.** Nessun servizio, login, account, variabile, cron,
fonte, backup, notifica o scrittura in Production. Questo è l'**unico** documento che dice in quale ordine si accende il sistema e chi fa che cosa:
[`WI_EXECUTION_19_FIRST_WORKER_ACTIVATION.md`](WI_EXECUTION_19_FIRST_WORKER_ACTIVATION.md) e
[`WI_EXECUTION_19_ABSENCE_CONTROL.md`](WI_EXECUTION_19_ABSENCE_CONTROL.md) restano come riferimento tecnico (limiti, contratto, politica P0–P3) e rinviano qui per l'ordine.

## 1. Stato effettivo

| Livello | Stato | Che cosa manca |
|---|---|---|
| **BUILD READY** | **Sì.** Codice, migration (ledger 199), prove e revisioni di WI-EXECUTION-19 su `main` `7b0493f` (#374 `c329ba9`, #375). Nessuna funzione da costruire. | — |
| **OPERATIONAL READY** | **No.** Nessun osservatore, nessun controllo di assenza, nessun worker ospitato, nessuno scheduler installato (`pg_cron` assente, 0 agenti registrati). | decisioni D1–D3, tre operazioni riservate (§4), sequenza §5 |
| **DATA READY** | **No, sospesa.** 0 vini canonici, regola `draft`. | gate §7 (backup reale e prova di decifratura, F-06, disco, approvazioni scritte, finestra) |

Baseline riletta il 10/12/2026 in sola lettura su Production (`pijnmcllmfgjmgsvtcej`): ledger **199** (ultima `20261224130000`), regola `lwin-conservative-v1`
`draft`, impronta `64e038526a78f44070a54498fd0ff607`, digest `b352be426a3a32762fb7fa5140b7ee88`, 212.894 record di fonte, 0 vini e 0 produttori canonici,
promozione e proiezione spente (`max_batch` 1.000), 0 violazioni di superficie, `conflitti_nativi` 0, login di import `NOLOGIN`, 0 agenti, 0 fonti di monitoraggio accese,
`pg_cron` non installato, database 769.453.203 byte. Railway: `vinea-web` su `c329ba9` (deploy `5085f685`, ritorno `d362a21c`). Non letti, per P0: valori di variabili
(compreso `AI_ENABLED`). Impronta e digest invariati **non** provano la prontezza complessiva (§7).

## 2. Decisioni del founder (A) — una sola risposta, sei voci

| # | Decisione | Raccomandazione dell'agente | Se non arriva |
|---|---|---|---|
| D1 | **Autorizzazione economica complessiva** per l'operatività: tetto di consumo Railway aggiuntivo e conferma che Healthchecks.io Hobbyist e la casella email dedicata costano 0 (stime al §6) | tetto di **5 USD/mese** di consumo totale (esistente + nuovo, ≈ 2,7 USD nel caso prudenziale) e avviso morbido a 3 USD | nessun servizio viene creato |
| D2 | **Accettazione scritta dell'isolamento effettivo di Railway**: utente non root, immagine minima, login minimo, limiti 0,5 vCPU/512 MB; **mancano** file system in sola lettura, `cap-drop`, `no-new-privileges`, `pids-limit` | accettare: i dati toccati dal Data Quality sono conteggi e riferimenti, senza dati personali | nessun worker ospitato |
| D3 | **Canale di avviso**: Healthchecks.io Hobbyist + casella email **dedicata** (non la personale) con notifica persistente sul telefono. Accettare per iscritto: nessun SLA («multi-hour or even multi-day outages are possible»), nessun DPA firmato, dati su server in Germania, avviso unico per episodio | accettare; alternativa senza fornitore esterno nel documento dell'assenza | l'assenza simultanea resta **non coperta** |
| D4 | **Autorizzazione delle fonti** (licenze ELID, BC Liquor, altre; `WI_EXECUTION_17_LIVING_CATALOG.md` §8) | decisione separata dall'operatività: non blocca la Fase 1–3 | nessuna fonte registrata |
| D5 | **Finestra DATA READY** (data, ora, esecutore unico) e `MAX_BATCH` (1.000 fino a 5.000, mai 10.000) | non fissare prima che i gate §7 siano chiusi | DATA READY resta sospesa |
| D6 | **Rischi residui accettati**: F-08(c) (restore reale mai provato col database di oggi), sorveglianza non garantita del fornitore del controllo, escalation affidata al telefono | accettare F-08(c) **solo** con restore isolato deciso come costo, altrimenti dichiarare il rischio | — |

Le voci sono indipendenti: D1–D3 aprono OPERATIONAL READY; D4–D6 riguardano DATA READY.

## 3. Operazioni delegabili (B) — le fa l'agente, dopo D1–D3, senza che il founder digiti nulla

Creazione dei servizi Railway nel progetto esistente e della configurazione **non sensibile** (cron, comando, limiti, watch paths, draining); installazione dello
scheduler (`installa.sql`/`attiva.sql`/`riconcilia.sql`, `pg_cron` incluso, gratis); registrazione dell'agente spento (`registra.sql` **senza** password) e dei login di sola
lettura **senza** password; collaudi sul banco isolato; verifica con soli metadati (stato dei deploy, metriche, ledger, `riconcilia.sql`); primo giro supervisionato;
monitoraggio; riconciliazione; arresto in sicurezza (§8). Mai: leggere valori di variabili, ruotare chiavi, creare account.

## 4. Operazioni riservate (C) — solo il founder

1. Scegliere la password dei login con `\password <login>` (due login: agente Data Quality e osservatore) e inserire nel pannello Railway `VINEA_AGENT_DATABASE_URL`,
   `VINEA_OBSERVER_DATABASE_URL`, `VINEA_DB_CA_PEM` (certificato **pubblico** del progetto) e `VINEA_PRESENZA_URL`.
2. Creare l'account Healthchecks.io con la casella dedicata, accettare i termini, creare il controllo e copiare l'indirizzo di segnale (vale come un segreto).
3. Per DATA READY: password del proprietario, chiave `age` offline, pannello Supabase (disco), conferme del provider, verifica privata del backup reale.

## 5. Sequenza unica (ogni passo ha la sua prova; si ferma al primo esito diverso)

L'ordine è **osservare prima di lavorare**: l'osservatore deve poter vedere il worker prima che esista.

### Fase 1 — Scheduler (nessun costo, nessun servizio nuovo)

| # | Chi | Passo | Prova |
|---|---|---|---|
| 1.1 | agente | `installa.sql` poi `attiva.sql -v lavori=sentinel,lease_scaduti,attivita_ferme` | `riconcilia.sql`: solo questi tre lavori accesi |
| 1.2 | agente | dopo 30–45 minuti: `riconcilia.sql` e `brain.heartbeat_minimo()` | `pianificato = true` con un giro da `pg_cron`; `sentinel_non_eseguiti = 0`; `agenti_accesi = 0` (la forma verde è già provata dalla griglia `wi019_operazioni`, casi 10–11) |

### Fase 2 — Osservatore e controllo di assenza (il primo segnale deve nascere da un controllo vero)

| # | Chi | Passo | Prova |
|---|---|---|---|
| 2.1 | agente | registra il login di sola lettura (`brain_monitor_read`, `connection limit 2`, **nessuna** password) | `verifica-ambiente`-equivalente: privilegi letti dal catalogo |
| 2.2 | **founder** | `\password` sul login dell'osservatore | — |
| 2.3 | **founder** | crea account e controllo Healthchecks.io: periodo **30 min**, tolleranza **30 min**, destinazione la casella dedicata; **non** invia nulla a mano | il controllo resta «in attesa» (nessun segnale mai ricevuto: **non avvisa**) |
| 2.4 | agente | crea il servizio `vinea-observer` (stessa immagine, comando `bun tools/company-brain/osservatore.mjs`, cron `*/30 * * * *`, restart policy «Never»), **senza** variabili | primo deploy: uscita `non_configurato` (2) **oppure** `disattivato` (2) del worker: il secondo significa che il comando **non** ha sostituito l'ENTRYPOINT → si ferma e si usa un'immagine dedicata |
| 2.5 | **founder** | inserisce `VINEA_OBSERVER_DATABASE_URL`, `VINEA_DB_CA_PEM`, poi **per ultimo** `VINEA_PRESENZA_URL` | — |
| 2.6 | agente | legge i log del giro | JSON `esito:"verde"` e `presenza:"consegnato"` |
| 2.7 | **founder** | guarda il pannello del fornitore | controllo **verde** (un controllo ancora «in attesa» oltre il periodo = indirizzo sbagliato o segnale non partito: non si va avanti) |
| 2.8 | agente + founder | prova deliberata di assenza: l'agente toglie il cron (non l'URL) per **61 minuti**; il founder verifica l'arrivo dell'email | email di assenza ricevuta |
| 2.9 | agente | ripristina il cron | email di ripresa; controllo di nuovo verde |

Nessun ping artificiale: il segnale parte solo se `valutaHeartbeat` è verde (scheduler visto, Sentinel completa, nessun agente muto). Se l'osservatore è rosso,
il controllo non si arma e si corregge la causa.

### Fase 3 — Primo worker (Data Quality)

| # | Chi | Passo | Prova |
|---|---|---|---|
| 3.1 | agente | `registra.sql` per `data_quality`: crea un login **LOGIN** a privilegi minimi (membro solo di `brain_worker`, `connection limit 2`, nessun attributo elevato) e una riga `brain.agents` con `enabled = false` | `select … from brain.agents` → `enabled = false` |
| 3.2 | **founder** | `\password` sul login dell'agente | — |
| 3.3 | agente | servizio `vinea-worker-dq` (Dockerfile del Company Brain, 0,5 vCPU/512 MB, `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` ≥ 10, watch paths), **senza cron, restart policy «Never», senza `VINEA_WORKER_ENABLED`**, comando `bun tools/company-brain/verifica-ambiente.mjs` (stessa prova di semantica del comando di 2.4) | primo deploy: uscita 2 `non_configurato` (nessuna connessione) |
| 3.4 | **founder** | inserisce `VINEA_AGENT_DATABASE_URL` e `VINEA_DB_CA_PEM` (la variabile di abilitazione **non** c'è) | — |
| 3.5 | agente | ridistribuisce con lo stesso comando: `verifica-ambiente` | uscita **0** «pronto» (con 1: si corregge, con 2: non configurato). Il login **può connettersi** ma l'agente è spento nel database: prelevare un task darebbe `42501` |
| 3.6 | agente | `update brain.agents set enabled = true where agent_key = 'data_quality'` **e** accoda un task di prova (o accende per un giro `qualita_catalogo`) | l'osservatore, se gira ora, vede l'agente acceso: il giro seguente deve arrivare entro 30 minuti |
| 3.7 | agente | **giro supervisionato (abilitazione circoscritta)**: comando `bun tools/company-brain/worker.mjs --max 1`, `VINEA_WORKER_ENABLED=true` impostata **sul solo servizio, senza cron e con restart policy «Never»**; la ridistribuzione è l'unico giro | JSON con al più un giro, un task preso e consegnato, battito e consumo registrati, uscita **0**; nessuna scrittura sui domini |
| 3.8 | agente | **subito dopo**: se l'esito non è 0 → arresto (§8); se è 0 → cron `*/15 * * * *` con comando di default | i giri successivi escono 0 in pochi secondi, coda vuota = 0; `agenti_senza_battito = 0` all'osservatore |

Un agente acceso senza giri per più di 30 minuti rende **rosso** l'osservatore (`worker_senza_battito`): per questo 3.8 segue 3.7 senza pause, e se si interrompe si spegne
l'agente (`brain.disable_agent`).

### Fase 4 — Controllo dei costi (dopo una settimana)

Il founder legge **un solo pannello**: Railway → Workspace → Usage (`railway.com/workspace/usage`). Criterio d'arresto: consumo oltre il doppio della stima (§6).

### Fase 5 — DATA READY

Soltanto dopo la Fase 2 (il popolamento è la prima operazione che merita di essere sorvegliata) e con tutti i gate del §7 chiusi.

## 6. Costi (stima prudenziale complessiva)

Prezzi correnti letti il 10/12 sulla documentazione ufficiale: Railway Hobby **5 USD/mese** di abbonamento fisso, con 5 USD di consumo come **credito** (non extra: si paga
solo l'eccedenza oltre 5 USD); RAM 10 USD/GB/mese, CPU 20 USD/vCPU/mese, uscita 0,05 USD/GB, volumi 0,15 USD/GB/mese, build gratuiti. Healthchecks.io Hobbyist 0 USD,
20 controlli (se ne usano 1–2).

| Voce | Base | Stima mensile |
|---|---|---|
| **Esistente**: `vinea-web` + `vinea-tunnel` (metriche 7 giorni lette il 10/12: RAM media 0,076 + 0,027 GB, CPU media 0,0003 + 0,0049 vCPU, uscita trascurabile) | misurato | **≈ 1,15 USD** di consumo (RAM 1,04 + CPU 0,10) |
| **Incremento Data Quality** ogni 15 minuti (96 giri/giorno) | tetto: 0,5 vCPU e 0,5 GB per 60 s a giro | **≤ 1,0 USD** (verosimile 0,1–0,3) |
| **Incremento osservatore** ogni 30 minuti (48 giri/giorno) | tetto: 0,5 vCPU e 0,5 GB per 60 s a giro | **≤ 0,5 USD** (verosimile 0,05–0,2) |
| Healthchecks.io, casella email, `pg_cron`, build | listino | 0 |
| **Totale consumo prudenziale** | | **≈ 2,7 USD** contro 5 USD di credito → **0 USD oltre i 5 USD di abbonamento** |
| Possibile sforamento | un processo che non esce (il worker ha scadenza di 5 minuti, l'osservatore di 60 s), un ciclo di riavvii (policy «Never» lo evita), traffico del sito | sotto 10 USD in ogni caso realistico |

**Limiti dichiarati.** Il consumo **accumulato nel ciclo corrente** e il piano effettivo non sono leggibili senza il pannello (nessuno strumento sicuro lo espone, e non si leggono
variabili): la stima poggia sulle metriche di CPU/RAM. Un credito di 5 USD non è «risorsa ancora disponibile»: è il consumo già in corso (≈ 1,15 USD) a consumarlo. **Pannello da consultare:**
Railway → Workspace → Usage. **Arresto della spesa:** «Usage Limits» (avviso email morbido; limite rigido minimo 10 USD che **spegne tutti i carichi, `vinea-web` compreso**): si raccomanda
solo l'avviso morbido a 3 USD.

## 7. DATA READY — gate (recuperati, non ricominciati)

La procedura precedente è sospesa dal triage di sicurezza delle credenziali (SEC-P0-DATA-READY-01: nessuna evidenza di acquisizione di credenziali reali, residuo da far verificare al
founder: cronologia appunti di Windows e redirezione degli appunti della Sandbox). Non si aggira, non si riapre Sandbox e non si ripetono F-06 e F-08.

| Gate | Stato | Chi |
|---|---|---|
| Procedura `00`–`05` fail-closed (WI-009, #319), banco di concorrenza e ripristino sintetico in CI | **valido**; da **rivalidare** sullo SHA che si esegue (precondizione 1 del runbook: ledger 165 → 199 dopo la rivalidazione) | agente |
| Impronta `64e03852…` e digest `b352be42…` | letti uguali il 10/12; **non** bastano come prontezza | agente (rilettura con `00_stato.sql` nella finestra) |
| Regola `lwin-conservative-v1` `draft`; approvazione irreversibile di regola, impronta, digest e run `1335acaa-72db-45fa-bba0-2dfdca7e545a` (SHA-256 `7669ceab…`) | **decisione scritta del founder**, mai data | founder |
| Conteggio atteso (misurato il 26/11, **da riconfermare nella finestra**) | 159.614 vini, 27.410 produttori distinti, 59 paesi, 4.206 alias Combined; esclusi 26.099 + 48 | agente |
| Backup della finestra (`offsite-backup`, lanciato **subito prima**), log con data dump completata | gli ultimi run pianificati sono verdi (ultimo 9/12 15:00 UTC) ma **il backup automatico non è una prova di ripristino** e non vale per la finestra | agente (lancio) |
| Decifratura e hash dell'archivio (F-08b) con chiave `age` offline in macchina isolata | **mai eseguita su Production** (i «SUPERATA» riguardavano archivi sintetici); sospesa dal problema Backblaze/credenziali | **founder** |
| Restore reale dell'archivio Production in progetto isolato (F-08c) | mai provato col database di oggi (ultimo restore reale 22/09/2026, 60 migration); decisione di costo | founder (D6) |
| F-06 `verifica_percorso.sql` (stesso giorno, ≈ 4 minuti, sola lettura) | da rieseguire il giorno della finestra | **founder** (password del proprietario) |
| Disco: libero ≥ 2 GB oltre al database (769 MB) | da leggere sul pannello Supabase | **founder** |
| `conflitti_nativi = 0` | letto 0 il 10/12; si rilegge in `02` e `03` | agente |
| Finestra, esecutore unico, `MAX_BATCH` (pilota 100 + due lotti da 1.000 puliti prima di salire) | non fissati | founder (D5) |
| Strumenti locali (`%LOCALAPPDATA%\Vinea\data-ready`, candidato fermo a `7f031e9`) | **da riallineare** a `main` prima di usarli | agente |

Nessun gate è stato rimosso o attenuato.

## 8. Arresto in sicurezza (nell'ordine; ogni gradino ferma il giro successivo)

1. `select brain.disable_agent('data_quality', '<motivo>', '<chi>');` (il prelievo dà 42501);
2. `alter role <login> nologin;` poi `select pg_terminate_backend(pid) from pg_stat_activity where usename = '<login>';`;
3. rimuovere il cron e `VINEA_WORKER_ENABLED` dal servizio;
4. scheduler: `disattiva.sql` + `riconcilia.sql`; osservatore: togliere il cron e **mettere in pausa il controllo** presso il fornitore (altrimenti avvisa);
5. rollback del codice: ridistribuire il deploy precedente (nessuna migration collegata al worker).

## 9. Dipendenze circolari e come sono spezzate

| Dipendenza | Rischio | Soluzione nella sequenza |
|---|---|---|
| L'osservatore è verde solo se scheduler e Sentinel girano; il controllo di assenza si arma col primo segnale verde | armare il controllo prima dello scheduler dà «in attesa» per sempre (nessun avviso) o un segnale finto | Fase 1 prima della 2; nessun ping manuale |
| L'agente acceso senza battito rende rosso l'osservatore, ma l'osservatore deve esistere prima del worker | worker acceso → rosso → nessun segnale → falso allarme di assenza | osservatore verde e provato (2.9) **prima** di 3.6; 3.7 e 3.8 senza pause |
| L'osservatore e il worker stanno sullo stesso fornitore (Railway) | un fermo di Railway li spegne insieme | il controllo esterno è su un altro fornitore; rischio residuo dichiarato (D3) |
| Il login dell'osservatore e quello dell'agente richiedono entrambi la password del founder | stessa credenziale per due scopi | **due login distinti**: l'osservatore (`brain_monitor_read`) non usa mai la credenziale Data Quality, che è membro solo di `brain_worker` (`verifica-ambiente` rifiuta l'appartenenza ad altri ruoli) |
| Il worker prende lavoro solo con agente acceso **e** interruttore del processo acceso; la verifica dell'ambiente richiede una connessione | confondere «login valido» con «agente autorizzato» | il login (LOGIN) autorizza solo la **connessione**; il database nega il lavoro finché `enabled = false`; l'interruttore del processo è un secondo gate; cron assente è un terzo |

## 10. QA residua nel browser

Eseguita il 10/12 contro lo stack isolato `vinea_e2e` (Playwright 1.64.1, Chromium desktop, Chromium 375 px, WebKit) sul commit di questo ramo, con la build di prova; nessuna modifica del prodotto.
Lo stack è stato distrutto a fine corsa (0 container residui).

| Percorso | Prova | Esito |
|---|---|---|
| Scheda vino con composizione dei vitigni, fonte e licenza; annuncio, Cantina, riferimenti di mercato, revoca | `wine-intelligence.e2e.ts` (9 casi × 3 progetti) | verde |
| Ricerca del wizard («Descrivi il vino», catalogo canonico, ricerca dei vini) | `ricerca-canonica.e2e.ts`, `ricerca-vini.e2e.ts`: con le righe sopra **57/57** verdi in 6,8 min | verde |
| **Ricerca per vitigno** (mancava nel browser) | nuovo `ricerca-vitigno.e2e.ts`: «sangiovese» trova la scheda con composizione documentata; «nebbiolo» non documentato non allarga; nessuna scrittura, nessuna funzione edge | **3/3** verde (desktop, 375 px, WebKit) |
| Sommelier: consenso alla Cantina, revoca, fonte revocata, AI spenta | `wine-intelligence.sommelier.ts` | verde |
| **Consensi economici del Sommelier** (mancavano) | nuovo caso in `wine-intelligence.sommelier.ts`: annuncio → informazioni di mercato spente, costo assente; Cantina senza consenso → nessun interruttore; con consenso spenti e costo bloccato finché il mercato è spento; revoca → interruttori tolti | verde; con i precedenti **12/12** (4 casi × 3 progetti) |

Difetti trovati: nessuno nel prodotto. Gli unici due errori della corsa erano nel mio caso nuovo (un import sbagliato), corretti prima del verde. `tsc --noEmit` e ESLint sui file toccati puliti.
Limiti: dati sintetici; un solo tipo di vitigno documentato; il Sommelier risponde con un fornitore AI sintetico (nessuna chiamata a pagamento); i valori economici reali (prezzi, costo) non sono nello stack.

**Prerequisito per l'attivazione AI (registrato, non attivato nulla):** la gestione delle righe di cronologia con costo di conversazioni **abbandonate**: oggi la ritenzione le
toglie solo alla scrittura successiva dello stesso proprietario, quindi restano oltre il TTL. Va risolta (o accettata per iscritto) **prima** di `AI_ENABLED=true`.

## 11. Riferimento per il PMO

L'heartbeat tecnico dei pagamenti (`technical-heartbeat`, `payout_interval_exceeded`) continua a risultare **rosso**: è un fatto noto (issue #322 aperta), non toccato né ridisegnato qui e non apre
un nuovo cantiere payout.
