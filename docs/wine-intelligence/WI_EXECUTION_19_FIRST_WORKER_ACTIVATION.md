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
- **Login dedicato (corretto in WI-ACTIVATION-01):** `agente/registra.sql` crea un login **`LOGIN`** per agente (membro solo di `brain_worker`, limite di due connessioni,
  nessun attributo elevato; i privilegi non si ampliano) e una riga `brain.agents` con `enabled = false`; password scelta con `password` dal founder, mai nel repository,
  in chat o in un file. Il login è **abilitato alla connessione** perché `verifica-ambiente.mjs` ha bisogno di una connessione vera; **non** è «nologin». Ciò che impedisce il lavoro
  prima dell'autorizzazione sono tre gate indipendenti: (1) agente spento nel database (`brain.claim_task_core` rifiuta con `42501` finché `enabled = false`), (2) interruttore del processo
  `VINEA_WORKER_ENABLED` assente (il worker esce con 2 «disattivato» prima di connettersi), (3) nessun cron. `nologin` resta solo un gradino di arresto (sotto).
- **TLS:** `sslmode=verify-full`, Session Pooler **5432** (mai 6543), `VINEA_DB_CA_PEM` con il certificato pubblico del progetto; fuori da loopback il contenitore rifiuta
  senza CA o con un altro modo (uscita 2) **prima** di connettersi.
- **Costo incrementale:** stima ≈ 1 USD/mese (0,5 vCPU / 512 MB con un giro di pochi secondi ogni 15 minuti), dentro i 5 USD di consumo inclusi nel piano Hobby già pagato.
  **Stima, non fattura:** il consumo reale va letto sul pannello dopo una settimana.

## Sequenza

**La sequenza ordinata, con chi fa che cosa, sta in un solo posto:** [`WI_ACTIVATION_01_SEQUENZA.md`](WI_ACTIVATION_01_SEQUENZA.md) §5 Fase 3. Qui restano le due regole tecniche corrette:

1. **Login e agente.** Si crea il login e la riga agente spenta (passo 3.1), si verifica l'ambiente con la connessione (3.5), e solo dopo si accende l'agente nel database (3.6).
2. **Primo giro supervisionato.** Il worker esce con codice 2 se `VINEA_WORKER_ENABLED` non è esattamente `true` (`tools/company-brain/worker.mjs`), quindi il primo giro **non** si può fare «prima» dell'interruttore.
   Lo si fa con un'**abilitazione circoscritta**: `VINEA_WORKER_ENABLED=true` solo sul servizio, **senza cron**, restart policy «Never», comando `worker.mjs --max 1`; la ridistribuzione è l'unico giro e non ne
   parte un altro da solo. Se l'esito non è 0 si arresta (nulla programmato). Solo dopo un giro riuscito si imposta il cron di 15 minuti con il comando di default; l'interruttore resta `true`.
   Un agente acceso senza giri per oltre 30 minuti rende rosso l'osservatore (`worker_senza_battito`): dopo il giro supervisionato si programma subito il cron, oppure si spegne l'agente.

L'osservatore e il controllo di assenza sono armati **prima** del worker (Fase 2 della sequenza unica), non dopo come nella versione precedente di questo documento.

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
