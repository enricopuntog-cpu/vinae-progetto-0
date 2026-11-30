// WI-019 — politica di notifica del founder, riduzione dei log e manutenzione dei media: regole pure.
import test from "node:test";
import assert from "node:assert/strict";
import { consegna, pianificaNotifiche } from "../lib/notifiche.mjs";
import { riduciLog } from "../lib/riduzione-log.mjs";
import { chiamaManutenzione } from "../lib/manutenzione-media.mjs";
import { valutaHeartbeat } from "../lib/osservatore.mjs";

const ORA = new Date("2026-12-10T12:00:00Z");
const fa = (minuti) => new Date(ORA.getTime() - minuti * 60_000).toISOString();
const caso = (incidente, severita, o = {}) => ({
  incidente, severita, codici: [`codice_${incidente}`], anomalie: 1, occorrenze: 1, dal: fa(90), ultima: fa(1),
  presa_in_carico: false, azione: `azione ${incidente}`, recapiti: [], ultimo_riepilogo: null, ...o,
});
const tipi = (piano) => piano.map((m) => `${m.tipo}:${m.severita}:${m.casi.map((c) => c.incidente).join("+")}`);

test("P0 subito, P1 con evidenze e azione, P2 in un solo riepilogo, P3 mai", () => {
  const piano = pianificaNotifiche(
    [caso("a", "P2"), caso("b", "P0"), caso("c", "P3"), caso("d", "P1"), caso("e", "P2")], ORA);
  assert.deepEqual(tipi(piano), ["immediata:P0:b", "notifica:P1:d", "riepilogo:P2:a+e"]);
  assert.deepEqual(piano[1].casi[0], { incidente: "d", codici: ["codice_d"], anomalie: 1, occorrenze: 1, dal: fa(90), azione: "azione d" });
});

test("deduplica: un caso già recapitato non si ripete; l'aggravamento torna a farsi sentire", () => {
  const p1 = [{ tipo: "notifica", severita: "P1", il: fa(600) }];
  assert.deepEqual(tipi(pianificaNotifiche([caso("a", "P1", { recapiti: p1 })], ORA)), []);
  assert.deepEqual(tipi(pianificaNotifiche([caso("a", "P0", { recapiti: p1 })], ORA)), ["immediata:P0:a"]);
  // un caso sceso di gravità non si notifica di nuovo
  const p0 = [{ tipo: "immediata", severita: "P0", il: fa(600) }];
  assert.deepEqual(tipi(pianificaNotifiche([caso("a", "P1", { recapiti: p0 })], ORA)), []);
});

test("escalation P0: solo dopo 30 minuti e solo finché nessuno l'ha presa in carico", () => {
  const con = (minuti, o) => caso("a", "P0", { recapiti: [{ tipo: "immediata", severita: "P0", il: fa(minuti) }], ...o });
  assert.deepEqual(tipi(pianificaNotifiche([con(29)], ORA)), []);
  assert.deepEqual(tipi(pianificaNotifiche([con(30)], ORA)), ["escalation:P0:a"]);
  assert.deepEqual(tipi(pianificaNotifiche([con(300, { presa_in_carico: true })], ORA)), []);
});

test("riepilogo P2: al massimo uno al giorno, anche se i casi già riassunti si sono risolti", () => {
  assert.deepEqual(tipi(pianificaNotifiche([caso("a", "P2", { ultimo_riepilogo: fa(23 * 60) })], ORA)), []);
  assert.deepEqual(tipi(pianificaNotifiche([caso("a", "P2", { ultimo_riepilogo: fa(24 * 60) })], ORA)), ["riepilogo:P2:a"]);
});

test("recapito: si registra solo ciò che il canale conferma; il resto si ritenta", async () => {
  const registrati = [];
  const registra = async (r) => registrati.push(`${r.incidente}:${r.tipo}:${r.severita}:${r.canale}:${r.riferimento}`);
  const piano = pianificaNotifiche([caso("a", "P0"), caso("b", "P1"), caso("c", "P2"), caso("d", "P2")], ORA);
  const esiti = await consegna(piano, {
    nome: "prova",
    invia: async (m) => {
      if (m.tipo === "notifica") throw new Error("canale irraggiungibile");
      return m.tipo === "immediata" ? { consegnata: false } : { consegnata: true, riferimento: "rif-7" };
    },
  }, registra);
  assert.deepEqual(esiti, { consegnate: 1, non_consegnate: 2, casi_registrati: 2, non_registrati: 0 });
  assert.deepEqual(registrati, ["c:riepilogo:P2:prova:rif-7", "d:riepilogo:P2:prova:rif-7"]);
});

test("log: restano soli conteggi; il contenuto non esce mai", () => {
  const righe = [
    { level: "info", message: "utente mario@example.test accede", status: 200 },
    { level: "error", message: "token eyJsegretosegretosegreto", status: 500 },
    { error_severity: "FATAL", query: "select * from profiles" },
    { status_code: 503, path: "/api/segreto" },
    "riga non json",
  ].map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join("\n");
  const ridotto = riduciLog(righe, { soglia: 20 });
  assert.deepEqual(ridotto, { stato: "degradato", conteggi: { righe: 5, errori: 2, errori_server: 1, illeggibili: 1 } });
  assert.ok(!/mario|eyJ|profiles|segreto/.test(JSON.stringify(ridotto)));
  assert.equal(riduciLog(righe, { soglia: 2 }).stato, "guasto");
  assert.equal(riduciLog(JSON.stringify({ level: "info" }), {}).stato, "ok");
});

test("log: forme non riconosciute non contano come prove di salute", () => {
  for (const riga of [
    JSON.stringify([{ level: "error" }]),
    JSON.stringify({ event_message: "qualcosa", metadata: { level: "error" } }),
    JSON.stringify({ level: "boh" }),
  ]) {
    assert.deepEqual(riduciLog(riga, {}), { stato: "sconosciuto", conteggi: { righe: 1, errori: 0, errori_server: 0, illeggibili: 1 } }, riga);
  }
  // livelli numerici di pino e gravità syslog
  const righe = [{ level: 50 }, { level: 60 }, { level: 30 }, { severity: "critical" }, { severity: "EMERGENCY" }, { level: "warn" }];
  assert.deepEqual(riduciLog(righe.map((x) => JSON.stringify(x)).join("\n"), {}).conteggi,
    { righe: 6, errori: 4, errori_server: 0, illeggibili: 0 });
});

test("recapito: un rifiuto o un errore di registrazione non si conta e non ferma gli altri casi", async () => {
  const piano = pianificaNotifiche([caso("a", "P1"), caso("b", "P1"), caso("c", "P1")], ORA);
  const esiti = await consegna(piano, { nome: "prova", invia: async () => ({ consegnata: true, riferimento: "r" }) },
    async (r) => {
      if (r.incidente === "a") throw new Error("database irraggiungibile");
      return r.incidente !== "b";
    });
  assert.deepEqual(esiti, { consegnate: 3, non_consegnate: 0, casi_registrati: 1, non_registrati: 2 });
});

test("log: un'esportazione vuota o illeggibile non è un verde", () => {
  assert.equal(riduciLog("", {}).stato, "sconosciuto");
  assert.equal(riduciLog("a\nb\n{\"level\":\"info\"}", {}).stato, "sconosciuto");
});

test("manutenzione media: spenta senza configurazione, solo HTTPS o loopback, soli conteggi", async () => {
  // come osservatore e notifiche: «non configurato» non è un successo
  assert.deepEqual(await chiamaManutenzione({}, () => assert.fail("non deve chiamare")), { codice: 2, corpo: { esito: "non_configurato" } });
  const env = { VINEA_MAINTENANCE_URL: "http://sito.example/api/manutenzione/media", VINEA_MAINTENANCE_TOKEN: "t".repeat(40) };
  assert.equal((await chiamaManutenzione(env, () => assert.fail("http remoto"))).codice, 2);
  env.VINEA_MAINTENANCE_URL = "https://sito.example/api/manutenzione/media";
  let richiesta;
  const ok = await chiamaManutenzione(env, async (url, init) => {
    richiesta = { url: String(url), ...init };
    return Response.json({ candidati: 2, riusciti: 2, falliti: 0, extra: "non inoltrato" });
  });
  assert.deepEqual(ok, { codice: 0, corpo: { esito: "completato", candidati: 2, riusciti: 2, falliti: 0 } });
  assert.equal(richiesta.headers.Authorization, `Bearer ${"t".repeat(40)}`);
  assert.equal(richiesta.redirect, "error");
  assert.equal((await chiamaManutenzione(env, async () => new Response("no", { status: 401 }))).codice, 1);
  assert.equal((await chiamaManutenzione(env, async () => Response.json({ candidati: 3, riusciti: 1, falliti: 2 }))).codice, 1);
});

test("osservatore: un worker acceso senza battito è rosso; chiavi mancanti non sono un verde", () => {
  const base = { minuti_dall_ultimo_giro_pianificato: 3, minuti_dall_ultima_sentinel: 10, sentinel_non_eseguiti: 0, agenti_accesi: 2, agenti_senza_battito: 0 };
  assert.deepEqual(valutaHeartbeat(base), { verde: true, motivi: [] });
  assert.deepEqual(valutaHeartbeat({ ...base, agenti_senza_battito: 1 }).motivi, ["worker_senza_battito"]);
  // worker e Sentinel indisponibili insieme: entrambi i motivi, non uno solo
  assert.deepEqual(valutaHeartbeat({ ...base, agenti_senza_battito: 2, minuti_dall_ultima_sentinel: 500 }).motivi,
    ["sentinel_in_ritardo", "worker_senza_battito"]);
  const { agenti_senza_battito: _x, ...senza } = base;
  assert.deepEqual(valutaHeartbeat(senza).motivi, ["lettura_non_valida"]);
});
