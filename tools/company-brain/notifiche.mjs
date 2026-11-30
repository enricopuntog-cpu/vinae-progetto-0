#!/usr/bin/env bun
// WI-019 — piano delle notifiche dai casi del Company Brain, con un login membro SOLO di `brain_notify`.
// Spento per difetto. NESSUN CANALE È SCELTO: l'unico disponibile è la stampa di prova, che non è un recapito e quindi
// non registra nulla. Un canale vero aggiunge un oggetto { nome, invia } dopo la decisione del founder.
//
//   VINEA_NOTIFY_DATABASE_URL=… [VINEA_DB_CA_PEM=…] bun tools/company-brain/notifiche.mjs --prova
// Uscita: 0 = piano stampato; 1 = lettura fallita; 2 = non configurato, rifiutato o canale non scelto.
import { opzioniConnessione } from "./lib/connessione.mjs";
import { pianificaNotifiche } from "./lib/notifiche.mjs";

const esci = (codice, corpo) => {
  console.log(JSON.stringify(corpo));
  process.exit(codice);
};
const url = process.env.VINEA_NOTIFY_DATABASE_URL ?? "";
if (!url) esci(2, { esito: "non_configurato" });
const connessione = opzioniConnessione(url);
if (!connessione.ok) esci(2, { esito: "rifiutato", motivo: connessione.motivo });
if (!process.argv.includes("--prova")) esci(2, { esito: "canale_non_scelto" });
const scadenza = setTimeout(() => esci(1, { esito: "errore", codice: "scaduto" }), 60 * 1000);
try {
  const sql = new Bun.SQL({ ...connessione.opzioni, max: 1, connectionTimeout: 15 });
  const [riga] = await sql`select brain.notifiche_incidenti()::text as casi`;
  await sql.end();
  clearTimeout(scadenza);
  esci(0, { esito: "prova", recapitate: 0, piano: pianificaNotifiche(JSON.parse(riga.casi), new Date()) });
} catch (errore) {
  clearTimeout(scadenza);
  const codice = String(errore?.errno ?? errore?.code ?? "");
  esci(1, { esito: "errore", codice: /^[0-9A-Z]{5}$/.test(codice) ? codice : "connessione" });
}
