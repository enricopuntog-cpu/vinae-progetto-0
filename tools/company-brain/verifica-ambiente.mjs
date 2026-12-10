#!/usr/bin/env bun
// WI-EXECUTION-18 [E] — verifica dell'AMBIENTE di un worker prima di accenderlo. Non prende lavoro, non scrive, non
// legge dati del dominio: dice solo se la credenziale e la connessione sono quelle previste (sole risposte vero/falso,
// nessun nome, host o valore). Funziona anche con `VINEA_WORKER_ENABLED` spento: l'interruttore resta l'ULTIMO passo.
//
//   VINEA_AGENT_DATABASE_URL=… [VINEA_DB_CA_PEM=…] bun tools/company-brain/verifica-ambiente.mjs
// Uscita: 0 = pronto; 1 = non pronto (almeno un controllo falso o la connessione fallita); 2 = non configurato o rifiutato.
//
// Controlli: TLS verificato (fuori da loopback), login ristretto (nessun attributo elevato, membro di `brain_worker`,
// di nessun ruolo amministrativo, limite di due connessioni, timeout di ruolo), nessun accesso alle tabelle del
// catalogo e del brain (42501), e annullamento effettivo di una query da una seconda sessione dello stesso login
// (`pg_cancel_backend`, 57014): è la strada che ferma un lavoro all'arresto dell'ospite e deve funzionare anche
// attraverso il pooler in modalità sessione.
import { opzioniConnessione } from "./lib/connessione.mjs";

const esci = (codice, corpo) => {
  console.log(JSON.stringify(corpo));
  process.exit(codice);
};

const url = process.env.VINEA_AGENT_DATABASE_URL ?? "";
if (!url) esci(2, { esito: "non_configurato" });
const connessione = opzioniConnessione(url);
if (!connessione.ok) esci(2, { esito: "rifiutato", motivo: connessione.motivo });
const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname);

const scadenza = setTimeout(() => esci(1, { esito: "non_pronto", controlli: { completata_in_tempo: false } }), 90 * 1000);
const crea = () => new Bun.SQL({ ...connessione.opzioni, max: 1, connectionTimeout: 15 });
const codice = (e) => {
  const grezzo = String(e?.errno ?? e?.code ?? "");
  return /^[0-9A-Z]{5}$/.test(grezzo) ? grezzo : "altro";
};
const sqlstate = async (sql, istruzione) => {
  try {
    await sql.unsafe(istruzione);
    return "ok";
  } catch (e) {
    return codice(e);
  }
};
const ms = (testo) => {
  // `current_setting` restituisce «15s», «30000ms», «0»: convertito in millisecondi
  const m = /^(\d+(?:\.\d+)?)(ms|s|min|h)?$/.exec(String(testo).trim());
  if (!m) return null;
  return Math.round(Number(m[1]) * ({ ms: 1, s: 1000, min: 60_000, h: 3_600_000 }[m[2] ?? "ms"]));
};

const controlli = {};
let a;
let b;
try {
  a = crea();
  const [r] = await a`select
      coalesce((select s.ssl from pg_stat_ssl s where s.pid = pg_backend_pid()), false) as ssl,
      (select not (o.rolsuper or o.rolcreatedb or o.rolcreaterole or o.rolreplication or o.rolbypassrls)
         from pg_roles o where o.rolname = current_user) as ristretto,
      (select o.rolconnlimit from pg_roles o where o.rolname = current_user) as limite,
      pg_has_role(current_user, 'brain_worker', 'member') as membro_worker,
      coalesce((select bool_or(pg_has_role(current_user, p.rolname, 'member')) from pg_roles p
        where p.rolname in ('postgres', 'service_role', 'authenticated', 'anon', 'authenticator', 'supabase_admin',
          'catalog_curator', 'catalog_import_login', 'brain_ingest', 'brain_monitor_read', 'brain_notify')), false) as ruolo_vietato,
      current_setting('statement_timeout') as st,
      current_setting('lock_timeout') as lt,
      current_setting('idle_in_transaction_session_timeout') as it,
      pg_backend_pid()::integer as pid`;
  controlli.tls = loopback ? "non_richiesto_su_loopback" : r.ssl === true;
  controlli.login_ristretto = r.ristretto === true;
  controlli.limite_due_connessioni = r.limite === 2;
  controlli.membro_brain_worker = r.membro_worker === true;
  controlli.nessun_ruolo_amministrativo = r.ruolo_vietato === false;
  const st = ms(r.st);
  const lt = ms(r.lt);
  const it = ms(r.it);
  controlli.timeout_di_ruolo = st > 0 && st <= 60_000 && lt > 0 && lt <= 10_000 && it > 0 && it <= 60_000;

  // nessun accesso diretto: il login legge soltanto attraverso le porte del brain
  controlli.nessun_accesso_al_catalogo = (await sqlstate(a, "select count(*) from catalog.wines")) === "42501";
  controlli.nessun_accesso_ai_task = (await sqlstate(a, "select count(*) from brain.tasks")) === "42501";
  controlli.nessuna_scrittura_sul_brain = (await sqlstate(a, "update brain.agents set enabled = enabled")) === "42501";

  // annullamento effettivo: una query lunga sulla prima sessione, fermata dalla seconda dello stesso login
  b = crea();
  const lunga = a`select pg_sleep(60)`.then(() => "completata", (e) => codice(e));
  await new Promise((risolvi) => setTimeout(risolvi, 500));
  const inizio = Date.now();
  let annullata = false;
  while (!annullata && Date.now() - inizio < 8_000) {
    const [x] = await b`select pg_cancel_backend(${r.pid}::integer) as ok`;
    annullata = x.ok === true;
    if (!annullata) await new Promise((risolvi) => setTimeout(risolvi, 250));
  }
  const esitoLunga = await Promise.race([lunga, new Promise((risolvi) => setTimeout(() => risolvi("in_corso"), 6_000))]);
  controlli.annullamento_da_seconda_sessione = annullata && esitoLunga === "57014";
} catch (e) {
  controlli.connessione_e_controlli = false;
  controlli.errore = codice(e);
} finally {
  await a?.end({ timeout: 1 }).catch(() => {});
  await b?.end({ timeout: 1 }).catch(() => {});
}
clearTimeout(scadenza);
const pronto = Object.entries(controlli).every(([chiave, v]) => chiave === "errore" || v === true || v === "non_richiesto_su_loopback");
esci(pronto ? 0 : 1, { esito: pronto ? "pronto" : "non_pronto", controlli });
