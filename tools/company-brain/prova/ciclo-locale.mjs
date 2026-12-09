#!/usr/bin/env bun
// WI-EXECUTION-17 / F — ciclo locale COMPLETO del Company Brain con il worker REALE (`tools/company-brain/worker.mjs`), contro un banco
// isolato: proposte da fonte → coda → presa con lease → contesto → evidenze → proposta in approvazione, più i casi difficili
// (idempotenza, scadenza del lease, ritentativi limitati, fallimento per blocco, arresto controllato, agente spento, credenziale del proprietario).
//
//   VINEA_BENCH_ADMIN_URL=postgres://postgres:…@127.0.0.1:<porta>/postgres bun tools/company-brain/prova/ciclo-locale.mjs [--keep]
//
// Che cosa NON è: non tocca Production (rifiuta ogni host non loopback e ogni database che non sia un banco vuoto con soli utenti `*.test`),
// non usa credenziali reali (le password degli agenti sono generate qui, solo per il banco, e non vengono mai stampate), non avvia agenti
// Production, non usa Railway, n8n né modelli AI, non decide nulla: la proposta resta «in_approvazione» per una persona.
// Dati interamente sintetici (`ciclo-locale-fixture.sql`). Con `--keep` il banco non viene ripulito.
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const QUI = dirname(fileURLToPath(import.meta.url));
const WORKER = join(QUI, "..", "worker.mjs");
const esiti = [];
const prova = (id, descrizione, ok, dettaglio = "") => {
  esiti.push({ id, descrizione, ok: Boolean(ok), dettaglio: String(dettaglio).slice(0, 300) });
  console.log(`${ok ? "OK  " : "FAIL"} ${id} ${descrizione}${ok || !dettaglio ? "" : ` :: ${String(dettaglio).slice(0, 300)}`}`);
};

const adminUrl = process.env.VINEA_BENCH_ADMIN_URL ?? "";
let host;
try {
  host = new URL(adminUrl).hostname;
} catch {
  console.log("VINEA_BENCH_ADMIN_URL mancante o non valido: rifiutato.");
  process.exit(2);
}
if (!["127.0.0.1", "localhost", "[::1]", "::1"].includes(host)) {
  console.log("Il database non è un indirizzo di loopback: rifiutato (solo banco locale).");
  process.exit(2);
}
const admin = new Bun.SQL(adminUrl, { max: 1, connectionTimeout: 10 });
const una = async (testo) => (await admin.unsafe(testo))[0];

// Guardia: banco vuoto e isolato.
const g = await una(`select (select count(*) from catalog.wines) w, (select count(*) from brain.tasks) t, (select count(*) from brain.agents) a,
  (select count(*) from auth.users where email is null or email not like '%.test') u, (select count(*) from catalog.contributions) c`);
if (Number(g.w) + Number(g.t) + Number(g.a) + Number(g.u) + Number(g.c) !== 0) {
  console.log("Il banco non è vuoto o contiene utenti reali: rifiutato.");
  await admin.close();
  process.exit(2);
}
const impronta0 = (await una(`select catalog.promotion_logic_fingerprint('lwin-conservative-v1') f`)).f;

// ----------------------------------------------------------------------------------------------------------------------- impianto
const fixture = readFileSync(join(QUI, "ciclo-locale-fixture.sql"), "utf8");
// più istruzioni in un'unica richiesta: il risultato è un elenco di risultati, l'ultimo è la generazione delle proposte
const gen = (await admin.unsafe(fixture)).at(-1)[0].generazione ?? {};
prova("F1", "generazione: 3 proposte (arricchimento, 2 nuove identità), il record già in LWIN non ne genera", gen.proposals_created === 3 && gen.classes?.lwin_identity_match === 1, JSON.stringify(gen));
const conta = async () => (await una(`select (select count(*) from catalog.wines) w, (select count(*) from catalog.wine_vintages) v, (select count(*) from catalog.external_identifiers) e,
  (select count(*) from catalog.contributions where status = 'aperta') c`));
const prima = await conta();

const crea = async (agente, ruolo, tipi) => {
  const password = randomBytes(18).toString("base64url");
  const sql = readFileSync(join(QUI, "..", "agente", "registra.sql"), "utf8")
    .replaceAll(':"ruolo"', `"${ruolo}"`).replaceAll(":'ruolo'", `'${ruolo}'`).replaceAll(":'agente'", `'${agente}'`).replaceAll(":'tipi'", `'${tipi}'`)
    .split("\n").filter((r) => !r.startsWith("--") && !/^select agent_key/.test(r)).join("\n");
  await admin.unsafe(sql);
  await admin.unsafe(`alter role "${ruolo}" password '${password}'`);
  const u = new URL(adminUrl);
  u.username = ruolo;
  u.password = password;
  return u.toString();
};
const urlCatalogo = await crea("catalog_manager", "vinea_agent_f_catalogo", "catalogo.proposta");
const urlQualita = await crea("data_quality", "vinea_agent_f_qualita", "qualita.scansione");

const lancia = async (url, { arg = ["--max", "5"], env = {}, segnaleDopoMs = null } = {}) => {
  const p = Bun.spawn(["bun", WORKER, ...arg], { env: { ...process.env, VINEA_WORKER_ENABLED: "true", VINEA_AGENT_DATABASE_URL: url, ...env }, stdout: "pipe", stderr: "pipe" });
  if (segnaleDopoMs !== null) setTimeout(() => p.kill("SIGTERM"), segnaleDopoMs);
  const testo = await new Response(p.stdout).text();
  const codice = await p.exited;
  let corpo = null;
  try { corpo = JSON.parse(testo.trim().split("\n").at(-1)); } catch { /* uscita non JSON */ }
  return { codice, corpo };
};
const stato = async (filtro) => (await admin.unsafe(`select id, status, attempts, lease_agent, (not_before is not null and not_before > now()) as attesa from brain.tasks where ${filtro} order by created_at, id`));

// ----------------------------------------------------------------------------------------------------------------------- 1. coda e idempotenza
const n1 = (await una(`select brain.enqueue_catalog_work(100, 'wi017f') n`)).n;
const n2 = (await una(`select brain.enqueue_catalog_work(100, 'wi017f') n`)).n;
prova("F2", "coda: 3 task dalle 3 proposte; un secondo giro non ne crea (una proposta, un task)", n1 === 3 && n2 === 0, `${n1}/${n2}`);
const spento = await lancia(urlCatalogo);
prova("F3", "agente SPENTO (nasce spento): il worker non prende nulla e fallisce chiuso", spento.codice !== 0 || (spento.corpo?.giri ?? []).length === 0, JSON.stringify(spento));
await admin.unsafe(`update brain.agents set enabled = true where agent_key in ('catalog_manager', 'data_quality')`);
const proprietario = await lancia(adminUrl);
prova("F4", "il worker rifiuta la credenziale del proprietario del database", proprietario.codice === 2 && proprietario.corpo?.esito === "rifiutato", JSON.stringify(proprietario.corpo));

// ----------------------------------------------------------------------------------------------------------------------- 2. ciclo reale
const r1 = await lancia(urlCatalogo);
const dopo = await conta();
const tasks = await admin.unsafe(`select t.payload->>'contributo_id' c, t.status, t.proposta->>'azione' azione, t.attempts, (select count(*) from brain.task_evidence e where e.task_id = t.id) ev
  from brain.tasks t where t.task_type = 'catalogo.proposta' order by 1`);
prova("F5", "worker reale: 3 task completati e messi IN APPROVAZIONE, ciascuno con evidenza e una proposta; una sola presa ciascuno",
  r1.codice === 0 && r1.corpo?.giri?.length === 3 && tasks.every((t) => t.status === "in_approvazione" && Number(t.ev) >= 1 && Number(t.attempts) === 1 && t.azione),
  JSON.stringify({ r1, tasks }));
prova("F6", "il worker non decide né scrive: nessun vino, annata o collegamento creato; le 3 proposte restano aperte",
  Number(dopo.w) === Number(prima.w) && Number(dopo.v) === Number(prima.v) && Number(dopo.e) === Number(prima.e) && Number(dopo.c) === 3, JSON.stringify({ prima, dopo }));
const r2 = await lancia(urlCatalogo);
const n3 = (await una(`select brain.enqueue_catalog_work(100, 'wi017f') n`)).n;
prova("F7", "idempotenza: una seconda esecuzione non trova nulla e non duplica evidenze, task o proposte", r2.codice === 0 && (r2.corpo?.giri ?? []).length === 0 && n3 === 0
  && Number((await una(`select count(*) n from brain.tasks`)).n) === 3, JSON.stringify(r2.corpo));

// ----------------------------------------------------------------------------------------------------------------------- 3. casi difficili (agente Data Quality)
const nuovo = async (chiave) => (await una(`select brain.enqueue_task('qualita.scansione', 'Scansione ${chiave}', 2, '{}'::jsonb, '${chiave}', true, null)::text id`)).id;
const a = await nuovo("wi017f-blocco");
// 3a. fallimento per blocco: una tabella letta dalla scansione è bloccata, il ruolo dell'agente ha lock_timeout (5 s) → il lease torna indietro
let rilascia;
const bloccato = new Promise((risolvi) => { rilascia = risolvi; });
const tenuta = admin.begin(async (tx) => { await tx.unsafe(`lock table catalog.wines in access exclusive mode`); await bloccato; });
await new Promise((r) => setTimeout(r, 500));
const rb = await lancia(urlQualita);
rilascia();
await tenuta;
const sa = (await stato(`id = '${a}'`))[0];
prova("F8", "blocco sul database: il worker esce con errore (codice del server, nessun dato), il task NON è perso: torna in coda con 1 tentativo e un'ATTESA dopo il guasto",
  rb.codice === 1 && rb.corpo?.giri?.[0]?.esito === "errore" && sa.status === "in_attesa" && Number(sa.attempts) === 1 && sa.lease_agent === null && sa.attesa === true, JSON.stringify({ rb, sa }));
const subito = await lancia(urlQualita);
prova("F8b", "attesa dopo il guasto: subito dopo, un nuovo worker NON riprende il task (nessuna tempesta di ritentativi)", subito.codice === 0 && (subito.corpo?.giri ?? []).length === 0, JSON.stringify(subito.corpo));
await admin.unsafe(`update brain.tasks set not_before = now() where id = '${a}'`); // l'attesa è trascorsa
const rc = await lancia(urlQualita);
const sa2 = (await stato(`id = '${a}'`))[0];
prova("F9", "ritentativo: sbloccato, il worker completa lo stesso task al secondo tentativo", rc.codice === 0 && ["in_approvazione", "completato", "chiuso"].includes(sa2.status) && Number(sa2.attempts) === 2, JSON.stringify({ rc, sa2 }));

const b = await nuovo("wi017f-lease");
const agenteQ = new Bun.SQL(urlQualita, { max: 1, connectionTimeout: 10 });
const presa = (await agenteQ`select * from brain.claim_task(60)`)[0];
await agenteQ.close();
prova("F10", "presa con lease: il task passa ad «assegnato» con scadenza", presa?.task_id === b, JSON.stringify(presa));
await admin.unsafe(`update brain.tasks set lease_expires_at = now() - interval '1 second' where id = '${b}'`);
const rd = await lancia(urlQualita);
const sb = (await stato(`id = '${b}'`))[0];
prova("F11", "lease scaduto (l'esecutore è morto): il task torna in coda e un nuovo worker lo porta a termine (2 tentativi, nessun doppione)",
  rd.codice === 0 && ["in_approvazione", "completato", "chiuso"].includes(sb.status) && Number(sb.attempts) === 2, JSON.stringify({ rd, sb }));

const c = await nuovo("wi017f-limite");
for (let i = 1; i <= 3; i += 1) {
  const q = new Bun.SQL(urlQualita, { max: 1, connectionTimeout: 10 });
  await q`select * from brain.claim_task(60)`;
  await q.close();
  await admin.unsafe(`update brain.tasks set lease_expires_at = now() - interval '1 second' where id = '${c}' and status = 'assegnato'`);
  await admin.unsafe(`select brain.reap_expired_leases()`);
}
const sc = (await stato(`id = '${c}'`))[0];
const re = await lancia(urlQualita);
prova("F12", "tentativi LIMITATI: dopo 3 prese senza esito il task diventa «fallito» e nessun worker lo riprende",
  sc.status === "fallito" && Number(sc.attempts) === 3 && (re.corpo?.giri ?? []).length === 0, JSON.stringify({ sc, re: re.corpo }));

// 3d. arresto controllato (SIGTERM): non emulabile su Windows (kill = terminazione forzata); coperto da test/annullamento.test.mjs
if (process.platform === "win32") {
  prova("F13", "arresto controllato (SIGTERM) con il lease restituito: NON eseguito su Windows (la terminazione è forzata); coperto da annullamento.test.mjs", true, "saltato");
} else {
  const d = await nuovo("wi017f-sigterm");
  let rilascia2;
  const bloccato2 = new Promise((risolvi) => { rilascia2 = risolvi; });
  const tenuta2 = admin.begin(async (tx) => { await tx.unsafe(`lock table catalog.wines in access exclusive mode`); await bloccato2; });
  await new Promise((r) => setTimeout(r, 500));
  const rs = await lancia(urlQualita, { env: { VINEA_WORKER_GRACE_SECONDS: "1" }, segnaleDopoMs: 1500 });
  rilascia2();
  await tenuta2;
  const sd = (await stato(`id = '${d}'`))[0];
  prova("F13", "arresto controllato (SIGTERM): il task in corso torna in coda senza lease occupato", [0, 3].includes(rs.codice) && sd.status === "in_attesa" && sd.lease_agent === null, JSON.stringify({ rs, sd }));
}

// ----------------------------------------------------------------------------------------------------------------------- 4. invarianti
const fine = await conta();
const eventi = Number((await una(`select count(*) n from brain.task_evidence`)).n);
prova("F14", "nessuna scrittura sul catalogo dal ciclo; l'impronta della promozione è invariata e la proiezione pubblica resta spenta",
  Number(fine.w) === Number(prima.w) && Number(fine.v) === Number(prima.v) && Number(fine.e) === Number(prima.e)
  && (await una(`select catalog.promotion_logic_fingerprint('lwin-conservative-v1') f`)).f === impronta0
  && !(await una(`select exists (select 1 from catalog.public_projection_settings where enabled) x`)).x, JSON.stringify({ fine, eventi }));

// ----------------------------------------------------------------------------------------------------------------------- pulizia del banco
if (!process.argv.includes("--keep")) {
  try {
    await admin.unsafe(readFileSync(join(QUI, "ciclo-locale-pulizia.sql"), "utf8"));
    for (const ruolo of ["vinea_agent_f_catalogo", "vinea_agent_f_qualita"]) {
      // il creatore deve poter eliminare ciò che possiede il ruolo: concessione, poi eliminazione (richieste separate)
      await admin.unsafe(`select pg_terminate_backend(pid) from pg_stat_activity where usename = '${ruolo}'`);
      // «grant … to current_user» manda in crash il server di prova (segmentation fault): si usa il nome esplicito dell'utente di amministrazione
      await admin.unsafe(`grant "${ruolo}" to "${decodeURIComponent(new URL(adminUrl).username)}"`);
      await admin.unsafe(`drop owned by "${ruolo}"`);
      await admin.unsafe(`drop role "${ruolo}"`);
    }
  } catch (e) {
    console.log(`pulizia non riuscita: ${String(e?.message ?? e).slice(0, 160)}`);
  }
}
await admin.close();
const falliti = esiti.filter((e) => !e.ok);
console.log(JSON.stringify({ esito: falliti.length === 0 ? "ok" : "falliti", prove: esiti.length, falliti: falliti.map((f) => f.id), piattaforma: process.platform }));
process.exit(falliti.length === 0 ? 0 : 1);
