// WI-019 — un lotto con scadenza breve contro il database vero del banco. Con `--muori-prima-della-consegna` termina
// il processo dopo le evidenze. Con `--vecchio` riproduce la strada
// precedente (`Promise.race`), che smette di aspettare e lascia la query nel server: è il controllo causale.
// Uscita: una riga JSON con gli esiti e le sessioni dell'agente ancora attive. Solo loopback.
import { apriSessione, conScadenza, dbAnnullabile } from "../../tools/company-brain/lib/annullamento.mjs";
import { databaseDelWorker, eseguiLotto } from "../../tools/company-brain/lib/worker.mjs";

const url = process.env.VINEA_AGENT_DATABASE_URL ?? "";
if (!/@(127\.0\.0\.1|localhost):/.test(url)) throw new Error("solo loopback");
const crea = () => new Bun.SQL({ url, max: 1, connectionTimeout: 15 });
const SCADENZA_MS = 1_500;
const vecchio = process.argv.includes("--vecchio");
const sessione = await apriSessione(crea);
if (process.argv.includes("--muori-prima-della-consegna")) {
  // Crash vero dopo le evidenze confermate e prima della consegna: nessuna restituzione del lease.
  const db = databaseDelWorker(sessione.sql);
  await eseguiLotto({ ...db, finish: () => process.exit(137) }, 1);
  process.exit(1);
}
let giri;
if (vecchio) {
  giri = await Promise.race([
    eseguiLotto(databaseDelWorker(sessione.sql), 1),
    new Promise((risolvi) => setTimeout(() => risolvi("abbandonato"), SCADENZA_MS)),
  ]);
} else {
  giri = await conScadenza(
    (segnale) => eseguiLotto(dbAnnullabile(databaseDelWorker(sessione.sql), segnale, sessione.annulla), 1, { segnale }),
    { scadenzaMs: SCADENZA_MS, duroMs: 3_000, esterno: new AbortController().signal, tagliaDuro: () => process.exit(3) },
  );
}
await Bun.sleep(300);
// La seconda connessione dell'agente guarda le proprie sessioni: lo stesso ruolo le vede.
const occhio = crea();
const [riga] = await occhio`select count(*)::integer as n from pg_stat_activity
  where usename = session_user and state = 'active' and pid <> pg_backend_pid()`;
await occhio.end({ timeout: 1 }).catch(() => {});
console.log(JSON.stringify({ giri: vecchio ? giri : giri.map((g) => g.esito), attive: riga.n }));
process.exit(0);
