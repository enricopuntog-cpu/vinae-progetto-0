# WI-EXECUTION-19 / E — attivazione del primo worker ospitato (Data Quality): sequenza consolidata

Stato: **nulla creato.** Nessun servizio Railway, login, variabile, cron o interruttore è stato toccato; nessuna credenziale è stata chiesta né letta. Questo
documento mette in un solo ordine ciò che era sparso in `COMPANY_BRAIN.md` §3.2 e §8.6, in `WI_EXECUTION_18_OPERATIONAL_READINESS.md` (Fase E) e in
[`WI_EXECUTION_19_ABSENCE_CONTROL.md`](WI_EXECUTION_19_ABSENCE_CONTROL.md). Il piano non è riprogettato.

## Riferimento e limiti

- **Riferimento:** il servizio Railway esistente (`vinea-web`, progetto di INFRA-01) per piano, regione e consumo. Il worker **non** vi entra: un servizio nuovo,
  **solo dopo l'autorizzazione del founder**, nello stesso progetto, con `RAILWAY_DOCKERFILE_PATH=tools/company-brain/Dockerfile`, radice del repository.
- **Limiti e isolamento:** 0,5 vCPU e 512 MB; utente non root; immagine con i soli moduli del worker; nessun `.env`, certificato o chiave nell'immagine. Railway **non**
  offre `--read-only`, `--cap-drop`, `no-new-privileges`, `--pids-limit`: l'isolamento è minore di quello provato in laboratorio (la prova dell'immagine passa con e senza i flag) e
  va **accettato per iscritto** dal founder prima dell'accensione.
- **Login dedicato:** `agente/registra.sql` crea un login per agente, membro solo di `brain_worker`, limite di due connessioni, nessun attributo elevato; password scelta
  con `\password` dal founder; mai nel repository, in chat o in un file.
- **TLS:** `sslmode=verify-full`, Session Pooler **5432** (mai 6543), `VINEA_DB_CA_PEM` con il certificato pubblico del progetto; fuori da loopback il contenitore rifiuta
  senza CA o con un altro modo (uscita 2) **prima** di connettersi.
- **Costo incrementale:** stima ≈ 1 USD/mese (0,5 vCPU / 512 MB con un giro di pochi secondi ogni 15 minuti), dentro i 5 USD di consumo inclusi nel piano Hobby già pagato.
  **Stima, non fattura:** il consumo reale va letto sul pannello dopo una settimana.

## Sequenza (azioni del founder in grassetto; ogni passo ha la sua prova)

| # | Azione | Chi | Prova / uscita attesa |
|---|---|---|---|
| 1 | Autorizzare il servizio e il costo; accettare per iscritto l'isolamento minore di Railway | **founder** | decisione scritta |
| 2 | Creare il login con `agente/registra.sql` e scegliere la password con `\password` | **founder** | il login esiste, `nologin` finché l'agente non è acceso |
| 3 | Creare il servizio (impostazioni di §3.2: cron ogni 15 minuti, comando di default, `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` ≥ 10, watch paths `tools/company-brain/**` e `tools/wine-catalog/lib/cloud-tls.mjs`) e inserire `VINEA_AGENT_DATABASE_URL` e `VINEA_DB_CA_PEM` — **senza** `VINEA_WORKER_ENABLED` | **founder** | il giro esce 2 «disattivato», nessuna connessione |
| 4 | Eseguire una volta `bun tools/company-brain/verifica-ambiente.mjs` nel servizio | founder (o agente con accesso già concesso) | uscita **0 «pronto»**; con 1 «non pronto» si corregge e si ripete; 2 = non configurato |
| 5 | Accendere l'agente nel database: `update brain.agents set enabled = true where agent_key = '…';` (COMPANY_BRAIN §8.4, solo con l'ambiente pronto) | founder | il worker può prendere lavoro; senza lavoro esce 0 |
| 6 | Primo giro **supervisionato** con `--max 1` (§8.4), senza cron | founder o agente | un task preso, consegnato, battito e consumo registrati; uscita 0 |
| 7 | Attivare il cron di 15 minuti | founder | i giri successivi escono 0 in pochi secondi; coda vuota = 0 senza lavoro |
| 8 | **Per ultima** `VINEA_WORKER_ENABLED=true` | founder | il worker prende lavoro nei giri programmati |
| 9 | **Prima** di dichiarare il worker «sorvegliato»: controllo di assenza esterno acceso e provato (vedi il documento dedicato) | founder | email di assenza ricevuta alla prova deliberata |

L'ordine 5 → 8 è deliberato: il database e l'ambiente sono pronti prima che l'interruttore del processo apra.

## Kill switch e rollback (scala provata sul solo Data Quality, di cui ogni gradino ferma il giro successivo)

1. sospensione dal Control Center (`brain.is_suspended`): il giro dopo è rifiutato, il task resta in coda; si toglie e si riprende;
2. `brain.disable_agent`: l'agente non può più prendere lavoro (42501);
3. `alter role <login> nologin`: nessuna connessione;
4. rimozione di `VINEA_WORKER_ENABLED` e del cron sul servizio;
5. rollback del codice = ridistribuire l'immagine precedente (nessuna migration collegata al worker).

## Criteri di arresto (si ferma e si riferisce, non si «ritenta»)

`verifica-ambiente.mjs` esce ≠ 0; il giro esce ≠ 0 due volte di fila; osservatore o Sentinel rossi per il worker (`worker_senza_battito`); consumo reale oltre il doppio della stima dopo
una settimana; qualunque scrittura inattesa nel dominio (il Data Quality non scrive sui domini: conta e riferisce); una connessione oltre le due consentite.

## Rischio residuo (dichiarato)

Non provato in ambiente reale: servizio Railway vero, login sul database ospitato e limite di due connessioni attraverso il pooler (lo prova `verifica-ambiente.mjs` il giorno
dell'attivazione), CA del progetto sul servizio, metriche reali. Un Data Quality su catalogo vuoto non produce nulla di utile: l'attivazione ha senso insieme a DATA READY.

## DATA READY: solo la baseline tecnica di riferimento

DATA READY **non è stata eseguita né toccata.** Il riferimento tecnico per la sua ripresa è ora: `main` dopo il merge di WI-EXECUTION-19 (commit nel resoconto finale), migration fino a
`20261224130000`, impronta della promozione `64e038526a78f44070a54498fd0ff607` e digest `b352be426a3a32762fb7fa5140b7ee88` invariati, proiezione e promozione spente. Le decisioni sulle
fonti e sulla finestra restano al founder (`WI_EXECUTION_17_LIVING_CATALOG.md`).
