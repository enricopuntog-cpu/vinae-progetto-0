# WI-EXECUTION-11, blocco B — qualità dei dati autonoma

Stato: **implementato e collaudato sul ramo `claude/wi-execution-11-b-qualita`** (da `main` `7f031e9`). Non mergiato, non distribuito,
nessuna migration applicata in Production. Ledger atteso dopo il merge: 171 (170 + `20261214100000`). Worker, scheduler e
notifiche **non** sono stati attivati né toccati: il lavoro `qualita_catalogo` resta quello esistente, spento dove lo era.

## Il difetto

`brain.enqueue_quality_scan` rifiutava una nuova scansione finché una era `in_attesa`, `assegnato` **o `in_approvazione`**, e
`brain.close_if_allowed_core` chiudeva uno scan solo se non restava alcun rilievo. Uno scan che aspettava un curatore bloccava
per sempre quelli successivi: i rilievi nuovi o peggiorati non emergevano e il task era l'unico modo di sapere se un problema
fosse aperto, persistente o risolto. Riprodotto sul banco: con lo scan in approvazione e il conteggio salito da 3 a 5, la
vecchia funzione restituisce **0** (RED), la nuova **1** (caso 5 della griglia).

## Il modello (nessuna tabella nuova)

- **Ciclo** `brain.quality_cycle(actor)`: osservazione deterministica. Legge `brain.quality_findings()` e registra ogni rilievo come
  anomalia di `brain.anomalies` (`qualita_<codice>`) con `brain.report_anomaly` (impronta, ricorrenze, riapertura, aggravamento di
  gravità, task `anomalia.verifica` per P0/P1). Per ogni rilievo: **nuova** (assente o risolta), **persistente**, **aggravata**
  (conteggio salito: evento `qualita.rilievo_aggravato`), **in revisione** (`presa_in_carico`, conservata), **ignorata**
  (temporanea, conservata). Un rilievo sparito **chiude** la sua anomalia, anche se ignorata (evento `qualita.rilievo_risolto`).
- **Task di analisi** `brain.enqueue_quality_scan`: nasce solo con un rilievo **nuovo o aggravato**, sostituisce gli scan in attesa
  o in approvazione (si chiudono per regola, «Sostituita da una scansione più recente»), non interrompe uno scan assegnato, non nasce
  per rilievi solo persistenti, in revisione o ignorati. Senza rilievi gli scan aperti si chiudono per regola. Richiede sempre approvazione.
- **Guasto** della scansione (errore o annullamento): niente scritture parziali, anomalia `qualita_scansione_non_eseguita` (P2),
  chiusa dal primo ciclo riuscito; il giro successivo riprova. **Concorrenza**: lock advisory, il secondo chiamante riceve `gia_in_corso`.
- **Nessuna inondazione**: le sole ricorrenze non lasciano eventi né task (caso 3: tre cicli, zero eventi nuovi). Le notifiche P0–P3
  restano quelle esistenti di `report_anomaly`.
- **Nessuna decisione**: non accorpa duplicati, non tocca il catalogo canonico, non invia nulla (caso 16).
- `close_if_allowed_core` chiude anche uno scan superato da uno più recente; il resto del corpo è identico.

## Prove

- Griglia `wi011b` **20/20** (rilievi sintetici: `brain.quality_findings()` sostituita nella transazione, ROLLBACK finale), agganciata
  a `12g_ci_run.sh`. Su banco con reset pulito a 171 migration.
- Regressioni sullo stesso banco: wi013 31/31, wi015a 32/32, wi015b 37/37, wi016 64/64, wi016f 25/25, wi016g 21/21, wi019 20/20,
  wi020 52/52, 12zv 34/34, 12zu 34/34.
- **Non provato**: il caso di due cicli concorrenti veri (serve una seconda connessione, non una transazione sola) e il giro con login
  reali e `pg_cron` (`wi015_operazioni.sh`, non eseguibile sul banco locale senza stack completo): il lock advisory è lo stesso
  meccanismo già provato da `sentinel_run`.
