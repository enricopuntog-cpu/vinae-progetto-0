#!/usr/bin/env bun
// WI-019 — adattatore per le fonti `app_errors` e `supabase_logs`: riduce a conteggi un'esportazione LOCALE di log e,
// se c'è la credenziale ristretta `brain_ingest`, la consegna come segnale. Nessuna lettura di rete e nessuna
// credenziale dei fornitori: l'esportazione la produce chi ha già il diritto di leggere i log.
//
//   bun tools/company-brain/riduci-log.mjs --fonte app_errors --file esportazione.jsonl \
//       --evento export:2026-12-10 --osservato 2026-12-10T12:00:00Z [--soglia 20]
// Senza VINEA_INGEST_DATABASE_URL stampa il solo riepilogo («non_inviato»), con codice 0. Un'esportazione che non
// prova nulla («sconosciuto») non si consegna ed esce con 1: la fonte invecchia e Sentinel lo segnala.
import { createReadStream } from "node:fs";
import { leggiFileLimitato, percorsoAmmesso } from "./lib/acquisizione.mjs";
import { opzioniConnessione } from "./lib/connessione.mjs";
import { inviaSegnale } from "./lib/invio.mjs";
import { riduciLog } from "./lib/riduzione-log.mjs";

const esci = (codice, corpo) => {
  console.log(JSON.stringify(corpo));
  process.exit(codice);
};
const arg = (nome) => {
  const i = process.argv.indexOf(`--${nome}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const fonte = arg("fonte");
const evento = arg("evento");
const osservato = arg("osservato");
const percorso = arg("file") ?? "";
const soglia = Number(arg("soglia") ?? 20);
if (!["app_errors", "supabase_logs"].includes(fonte) || !evento || Number.isNaN(Date.parse(osservato)) ||
    !percorsoAmmesso(percorso) || !Number.isInteger(soglia) || soglia < 1) {
  esci(2, { esito: "rifiutato", motivo: "servono --fonte app_errors|supabase_logs, --file .jsonl locale, --evento e --osservato" });
}
let ridotto;
try {
  ridotto = riduciLog(await leggiFileLimitato(createReadStream(percorso)), { soglia });
} catch {
  // un file che non si legge è un'assenza di prove, e come tale si dichiara
  ridotto = { stato: "sconosciuto", conteggi: {} };
}
if (ridotto.stato === "sconosciuto") esci(1, { esito: "non_leggibile", fonte, ...ridotto });
const url = process.env.VINEA_INGEST_DATABASE_URL ?? "";
if (!url) esci(0, { esito: "non_inviato", fonte, ...ridotto });
const connessione = opzioniConnessione(url);
if (!connessione.ok) esci(2, { esito: "rifiutato", motivo: connessione.motivo });
try {
  const sql = new Bun.SQL({ ...connessione.opzioni, max: 1, connectionTimeout: 15 });
  const consegnato = await inviaSegnale(sql, { fonte, evento, osservato, riferimento: null, ...ridotto });
  await sql.end();
  esci(0, { esito: consegnato, fonte, ...ridotto });
} catch (errore) {
  const codice = String(errore?.errno ?? errore?.code ?? "");
  esci(1, { esito: "errore", codice: /^[0-9A-Z]{5}$/.test(codice) ? codice : "invio" });
}
