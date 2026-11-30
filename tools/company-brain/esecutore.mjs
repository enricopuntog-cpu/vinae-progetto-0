#!/usr/bin/env bun
// WI-016 — esecuzione AUTONOMA di un worker su un ospite qualunque: un lotto ogni N minuti, finche non lo si ferma.
// Predisposto e NON distribuito: nessun ospite e stato scelto. Spento per difetto.
//
//   VINEA_WORKER_ENABLED=true VINEA_AGENT_DATABASE_URL=… VINEA_DB_CA_PEM=… VINEA_WORKER_INTERVAL_MINUTES=15 \
//       bun tools/company-brain/esecutore.mjs
//
// Nessuna chiamata AI e nessuna chiave amministrativa. Se l'esecutore muore, Sentinel lo vede quando restano task in
// coda che nessuno chiede (`esecutore_assente`); l'ospite lo vede perche il processo esce con codice 1.
// WI-019: SIGTERM durante l'I/O non lascia query nel database (vedi `lib/annullamento.mjs`), e la scadenza del giro
// annulla davvero: un `Promise.race` smetteva soltanto di aspettare.
import { apriSessione, arrestoControllato, conScadenza, dbAnnullabile, graziaMs } from "./lib/annullamento.mjs";
import { cicloPeriodico, intervalloMs } from "./lib/ciclo.mjs";
import { opzioniConnessione } from "./lib/connessione.mjs";
import { databaseDelWorker, eseguiLotto } from "./lib/worker.mjs";

const dire = (corpo) => console.log(JSON.stringify(corpo));
const esci = (codice, corpo) => {
  dire(corpo);
  process.exit(codice);
};

if (process.env.VINEA_WORKER_ENABLED !== "true") esci(2, { esito: "disattivato" });
const intervallo = intervalloMs(process.env.VINEA_WORKER_INTERVAL_MINUTES);
// WI-019: l'osservatore considera muto un agente dopo 30 minuti e Sentinel dopo 60: oltre 25 l'esecutore sano
// risulterebbe fermo. Chi ha bisogno di cadenze più lunghe usa worker.mjs dal proprio schedulatore.
if (intervallo === null || intervallo > 25 * 60_000) {
  esci(2, { esito: "rifiutato", motivo: "VINEA_WORKER_INTERVAL_MINUTES da 5 a 25" });
}
const connessione = opzioniConnessione(process.env.VINEA_AGENT_DATABASE_URL ?? "");
if (!connessione.ok) esci(2, { esito: "rifiutato", motivo: connessione.motivo });

const grazia = graziaMs(process.env.VINEA_WORKER_GRACE_SECONDS);
if (grazia === null) esci(2, { esito: "rifiutato", motivo: "VINEA_WORKER_GRACE_SECONDS da 0 a 300" });
const DURO_MS = 3_000;
const tagliaDuro = () => esci(1, { esito: "taglio_forzato" });
const arresto = arrestoControllato({ graziaMs: grazia, duroMs: DURO_MS, tagliaDuro });
let sveglia = () => {};
for (const segnale of ["SIGINT", "SIGTERM"]) {
  process.on(segnale, () => {
    arresto.richiedi();
    sveglia();
  });
}

const esito = await cicloPeriodico({
  continua: () => !arresto.richiesto(),
  intervallo,
  attendi: (ms) =>
    new Promise((risolvi) => {
      const timer = setTimeout(risolvi, ms);
      sveglia = () => {
        clearTimeout(timer);
        risolvi();
      };
    }),
  // una connessione per giro: fra un giro e l'altro non resta nessuna sessione aperta
  giro: async () => {
    let sessione;
    try {
      const giri = await conScadenza(async (segnale) => {
        sessione = await apriSessione(() => new Bun.SQL({ ...connessione.opzioni, max: 1, connectionTimeout: 15 }));
        return eseguiLotto(dbAnnullabile(databaseDelWorker(sessione.sql), segnale, sessione.annulla), 5,
          { segnale, continua: () => !arresto.richiesto() });
      }, { scadenzaMs: 4 * 60 * 1000, duroMs: DURO_MS, esterno: arresto.segnale, tagliaDuro });
      dire({ esito: "giro", giri });
      if (giri.some((g) => g.esito === "errore")) throw new Error("task_in_errore");
      if (giri.some((g) => g.esito === "interrotto") && !arresto.richiesto()) throw new Error("giro_scaduto");
    } catch (errore) {
      const codice = String(errore?.errno ?? errore?.code ?? "");
      dire({ esito: "giro_fallito", codice: /^[0-9A-Z]{5}$/.test(codice) ? codice : "giro" });
      throw errore;
    } finally {
      await sessione?.chiudi();
    }
  },
});
arresto.concluso();
esci(esito.esito === "arrestato" ? 0 : 1, esito);
