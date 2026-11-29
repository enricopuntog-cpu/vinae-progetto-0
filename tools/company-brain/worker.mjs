#!/usr/bin/env bun
// WI-015 — avvio di un worker del Company Brain (Catalog Manager, Data Quality o Technical Monitor: lo decide la
// CREDENZIALE, non un parametro). Spento per difetto.
//
//   VINEA_WORKER_ENABLED=true VINEA_AGENT_DATABASE_URL=… [VINEA_DB_CA_PEM=…] bun tools/company-brain/worker.mjs [--max 5]
// WI-016: fuori da loopback la CA del progetto è obbligatoria (verifica di catena e nome del server).
//
// Uscita: una riga JSON con gli esiti; nessun dato del dominio e nessuna credenziale.
// WI-019: SIGINT/SIGTERM non lasciano lavoro nel database. Il task in corso ha VINEA_WORKER_GRACE_SECONDS (6) per
// finire, poi la sua query viene annullata nel server e il task restituito. Dopo 5 minuti vale la stessa strada.
import { apriSessione, arrestoControllato, conScadenza, dbAnnullabile, graziaMs } from "./lib/annullamento.mjs";
import { opzioniConnessione } from "./lib/connessione.mjs";
import { databaseDelWorker, eseguiLotto } from "./lib/worker.mjs";

const esci = (codice, corpo) => {
  console.log(JSON.stringify(corpo));
  process.exit(codice);
};

if (process.env.VINEA_WORKER_ENABLED !== "true") esci(2, { esito: "disattivato" });
const url = process.env.VINEA_AGENT_DATABASE_URL ?? "";
const controllo = opzioniConnessione(url);
if (!controllo.ok) esci(2, { esito: "rifiutato", motivo: controllo.motivo });

const indice = process.argv.indexOf("--max");
const massimo = indice > 0 ? Number(process.argv[indice + 1]) : 1;

const grazia = graziaMs(process.env.VINEA_WORKER_GRACE_SECONDS);
if (grazia === null) esci(2, { esito: "rifiutato", motivo: "VINEA_WORKER_GRACE_SECONDS da 0 a 300" });
const DURO_MS = 3_000;
const tagliaDuro = () => esci(3, { esito: "taglio_forzato" });
const arresto = arrestoControllato({ graziaMs: grazia, duroMs: DURO_MS, tagliaDuro });
for (const segnale of ["SIGINT", "SIGTERM"]) process.on(segnale, () => arresto.richiedi());

let sessione;
try {
  const giri = await conScadenza(async (segnale) => {
    sessione = await apriSessione(() => new Bun.SQL({ ...controllo.opzioni, max: 1, connectionTimeout: 15 }));
    return eseguiLotto(dbAnnullabile(databaseDelWorker(sessione.sql), segnale, sessione.annulla), massimo,
      { segnale, continua: () => !arresto.richiesto() });
  }, { scadenzaMs: 5 * 60 * 1000, duroMs: DURO_MS, esterno: arresto.segnale, tagliaDuro });
  await sessione.chiudi();
  arresto.concluso();
  const interrotto = giri.some((g) => g.esito === "interrotto");
  // un arresto richiesto dall'ospite e andato a buon fine esce con 0; una scadenza no
  const stato = giri.some((g) => g.esito === "errore") ? 1 : interrotto && !arresto.richiesto() ? 3 : 0;
  esci(stato, { esito: arresto.richiesto() ? "arrestato" : "completato", giri });
} catch (errore) {
  await sessione?.chiudi();
  const codice = String(errore?.errno ?? errore?.code ?? "");
  esci(1, { esito: "errore", codice: /^[0-9A-Z]{5}$/.test(codice) ? codice : "connessione" });
}
