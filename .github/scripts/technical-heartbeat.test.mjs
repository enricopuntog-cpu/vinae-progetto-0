import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as monitor from "./technical-heartbeat.mjs";
import { checkLiveness, checkPayoutHeartbeat, syncAlert, run } from "./technical-heartbeat.mjs";

test("liveness sends no credentials and accepts only the expected service", async () => {
  assert.deepEqual(await checkLiveness(async (url, options) => {
    assert.equal(url, "https://vineawineclub.com/api/health");
    assert.equal(options.credentials, "omit");
    assert.equal(options.redirect, "error");
    return Response.json({ status: "ok", service: "vinea-next" });
  }), []);
  assert.deepEqual(await checkLiveness(async () => Response.json({ status: "ok" })), ["next_invalid_health"]);
});

test("upstream failures, redirects, bad JSON and long bodies cannot leak into findings", async () => {
  for (const response of [new Response("fake@example.test", { status: 500 }),
    new Response("bad JSON"), new Response("x".repeat(129))]) {
    const codes = await checkLiveness(async () => response);
    assert.equal(codes.length, 1);
    assert.ok(codes[0].startsWith("next_"));
  }
  assert.deepEqual(await checkLiveness(async () => { throw new Error("fake-secret"); }), ["next_unreachable"]);
});

const now = Date.now();
const good = { id: 1, head_branch: "main", created_at: new Date(now - 3_600_000).toISOString(), status: "completed", conclusion: "success" };
test("scheduler gate is exact and missing/disabled does not alarm", () => {
  for (const enabled of [undefined, "false", "TRUE", " true"]) {
    assert.deepEqual(checkPayoutHeartbeat({ enabled }), []);
  }
  assert.deepEqual(checkPayoutHeartbeat({ enabled: "true", state: "active", runs: [good], now }), []);
  assert.deepEqual(checkPayoutHeartbeat({ enabled: "true", state: "disabled_manually", runs: [], now }), ["payout_scheduler_inactive"]);
});

test("stale/missing runs alarm even if GitHub never started a failing job", () => {
  for (const runs of [[], [{ ...good, head_branch: "other" }], [{ ...good, created_at: new Date(now - 13 * 3_600_000).toISOString() }]]) {
    assert.deepEqual(checkPayoutHeartbeat({ enabled: "true", state: "active", runs, now }), ["payout_heartbeat_stale"]);
  }
});

test("issue #322: un intervallo oltre soglia gia richiuso resta segnalato anche se il monitor non girava", () => {
  // Il monitor e pianificato dallo stesso GitHub che ritarda i payout: se il buco si apre e si richiude fra due sue
  // corse, la sola eta dell'ultimo successo non lo vede mai.
  const at = (ore, extra = {}) => ({ ...good, created_at: new Date(now - ore * 3_600_000).toISOString(), ...extra });
  const check = (runs) => checkPayoutHeartbeat({ enabled: "true", state: "active", runs, now });
  assert.deepEqual(check([at(1), at(15)]), ["payout_interval_exceeded"]);
  // l'ordine di risposta dell'API non conta, e una corsa fallita in mezzo non chiude il buco
  assert.deepEqual(check([at(15), at(8, { conclusion: "failure" }), at(1)]), ["payout_interval_exceeded"]);
  assert.deepEqual(check([at(1), at(13)]), [], "12 ore esatte restano entro la soglia");
  assert.deepEqual(check([at(1), at(8, { head_branch: "other" }), at(15)]), ["payout_interval_exceeded"]);
  // richiuso da piu di 36 ore: non tiene acceso l'allarme per sempre
  assert.deepEqual(check([...[1, 7, 13, 19, 25, 31, 37].map((ore) => at(ore)), at(57)]), []);
  // fermo adesso dopo un buco recente: due cause distinte
  assert.deepEqual(check([at(14), at(30)]), ["payout_heartbeat_stale", "payout_interval_exceeded"]);
});

test("issue #322: il codice dell'intervallo e nell'elenco chiuso e arriva nella issue", async () => {
  const writes = [];
  await syncAlert(async (method, path, body) => {
    if (method === "GET") return [];
    writes.push(body);
  }, ["payout_interval_exceeded"], "owner");
  assert.match(writes[0].body, /- payout_interval_exceeded/);
});

test("latest completed failure alarms despite an earlier successful heartbeat", () => {
  assert.deepEqual(checkPayoutHeartbeat({ enabled: "true", state: "active", now,
    runs: [good, { ...good, created_at: new Date(now).toISOString(), conclusion: "failure" }] }), ["payout_job_failed"]);
});

test("WI-015 / issue #322: il verde non chiude l'allarme: lo annota una volta e la chiusura resta a una persona con le prove", async () => {
  let issues = [];
  const writes = [];
  const api = async (method, path, body) => {
    if (method === "GET") return issues;
    writes.push({ method, path, body });
    if (method === "POST") issues = [{ ...body, number: 1 }];
    if (method === "PATCH") issues = [{ ...issues[0], ...body }];
  };
  assert.equal(await syncAlert(api, ["next_unavailable"], "enricopuntog-cpu"), "alert");
  await syncAlert(api, ["next_unavailable"], "enricopuntog-cpu");
  assert.equal(writes.length, 1);
  assert.ok(writes[0].body.body.includes("@enricopuntog-cpu"));
  assert.equal(await syncAlert(api, [], "enricopuntog-cpu"), "recovered_awaiting_evidence");
  assert.equal(await syncAlert(api, [], "enricopuntog-cpu"), "recovered_awaiting_evidence");
  assert.equal(writes.length, 2, "la nota di ripristino si scrive una volta sola");
  assert.equal(writes[1].body.state, undefined);
  assert.match(writes[1].body.body, /La issue resta aperta/);
  assert.match(writes[1].body.body, /next_unavailable/, "le cause originali restano leggibili");
  // se il problema torna, il corpo torna allo stato d'allarme
  assert.equal(await syncAlert(api, ["next_unavailable"], "enricopuntog-cpu"), "alert");
  assert.doesNotMatch(writes[2].body.body, /La issue resta aperta/);
});

test("alert rejects arbitrary text and does not edit unrelated issues", async () => {
  await assert.rejects(syncAlert(() => {}, ["fake@example.test"], "owner"), /invalid_monitor_code/);
  const writes = [];
  await syncAlert(async (method, path, body) => {
    if (method === "GET") return [{ number: 2, title: "unrelated", body: "private" }];
    writes.push(body);
  }, [], "owner");
  assert.equal(writes.length, 0);
});

test("runner observes GitHub state without ever calling payouts or Supabase", async () => {
  const calls = [];
  const code = await run({ env: { GITHUB_TOKEN: "test-only", GITHUB_REPOSITORY: "owner/repo", PAYOUTS_SCHEDULER_ENABLED: "true" },
    say: () => {}, fetchImpl: async (url) => {
      calls.push(url);
      if (url.endsWith("/api/health")) return Response.json({ status: "ok", service: "vinea-next" });
      if (url.endsWith("/payouts-auto-release.yml")) return Response.json({ state: "active" });
      if (url.includes("/runs?")) return Response.json({ workflow_runs: [good] });
      if (url.includes("/runs/1/jobs")) return Response.json(jobs("pagamenti_spenti"));
      if (url.includes("/issues?")) return Response.json([]);
      throw new Error("unexpected request");
    } });
  assert.equal(code, 0);
  assert.equal(calls.length, 5);
  assert.ok(calls.every((url) => !url.includes("supabase") && !url.includes("functions/v1")));
});

// Issue #322: «job verde» non prova che la function sia stata invocata. L'esito si legge dalle conclusioni degli step,
// metadati consentiti con actions: read: nessun log, annotazione o payload.
const NOMI = {
  saltata: "Esito: invocazione saltata",
  pagamenti_spenti: "Esito: function invocata, pagamenti spenti",
  pagamenti_accesi: "Esito: function invocata, pagamenti accesi",
};
const jobs = (esito) => ({
  jobs: [{ name: "Release due payouts", steps: [
    { name: "Invoke payouts-release", conclusion: "success" },
    ...Object.entries(NOMI).map(([chiave, name]) => ({ name, conclusion: chiave === esito ? "success" : "skipped" })),
  ] }],
});

const giro = async ({ corse, esiti }) => {
  const righe = [];
  const corpi = [];
  const lette = [];
  const code = await run({
    env: { GITHUB_TOKEN: "test-only", GITHUB_REPOSITORY: "owner/repo", PAYOUTS_SCHEDULER_ENABLED: "true" },
    say: (riga) => righe.push(riga),
    fetchImpl: async (url, options) => {
      if (url.endsWith("/api/health")) return Response.json({ status: "ok", service: "vinea-next" });
      if (url.endsWith("/payouts-auto-release.yml")) return Response.json({ state: "active" });
      if (url.includes("/runs?")) return Response.json({ workflow_runs: corse });
      const trovato = url.match(/\/actions\/runs\/(\d+)\/jobs/);
      if (trovato) {
        lette.push(Number(trovato[1]));
        const esito = esiti[trovato[1]];
        return esito === "errore" ? new Response("no", { status: 500 }) : Response.json(jobs(esito));
      }
      if (url.includes("/issues?")) return Response.json([]);
      if (options.method === "POST" && url.endsWith("/issues")) { corpi.push(JSON.parse(options.body).body); return Response.json({}); }
      throw new Error("unexpected request");
    },
  });
  return { code, riga: righe.join(" | "), corpo: corpi.join(" | "), lette };
};
const corsa = (id, ore, extra = {}) => ({ ...good, id, created_at: new Date(Date.now() - ore * 3_600_000).toISOString(), ...extra });

test("#322: function invocata con pagamenti spenti o accesi non e un allarme e resta distinguibile", async () => {
  for (const esito of ["pagamenti_spenti", "pagamenti_accesi"]) {
    const { code, riga } = await giro({ corse: [corsa(7, 1)], esiti: { 7: esito } });
    assert.equal(code, 0);
    assert.match(riga, new RegExp(`payout_ultima_riuscita=${esito}`));
  }
});

test("#322: un job verde che ha saltato l'invocazione allarma, anche se una corsa successiva ha invocato", async () => {
  const solo = await giro({ corse: [corsa(7, 1)], esiti: { 7: "saltata" } });
  assert.equal(solo.code, 1);
  assert.match(solo.corpo, /- payout_invocation_skipped/);
  const prima = await giro({ corse: [corsa(8, 1), corsa(7, 7)], esiti: { 8: "pagamenti_spenti", 7: "saltata" } });
  assert.equal(prima.code, 1);
  assert.match(prima.corpo, /- payout_invocation_skipped/);
});

test("#322: l'ultima corsa riuscita senza attestazione non vale come invocata", async () => {
  const { code, corpo, riga } = await giro({ corse: [corsa(8, 1), corsa(7, 7)], esiti: { 8: null, 7: "pagamenti_spenti" } });
  assert.equal(code, 1);
  assert.match(corpo, /- payout_invocation_unattested/);
  assert.match(riga, /payout_ultima_riuscita=non_attestato/);
  // le corse precedenti al rilascio dell'attestazione non allarmano da sole
  const vecchie = await giro({ corse: [corsa(8, 1), corsa(7, 7)], esiti: { 8: "pagamenti_spenti", 7: null } });
  assert.equal(vecchie.code, 0);
});

test("#322: si leggono solo l'ultima corsa riuscita di main e quelle delle ultime 36 ore", async () => {
  const corse = [corsa(9, 1), corsa(8, 2, { conclusion: "failure" }), corsa(7, 3, { head_branch: "other" }),
    corsa(6, 7), corsa(5, 13), corsa(4, 19), corsa(3, 25), corsa(2, 31), corsa(1, 40)];
  const esiti = Object.fromEntries(corse.map((c) => [c.id, "pagamenti_spenti"]));
  // l'ordine della risposta non conta, e al massimo si leggono 8 corse
  assert.deepEqual((await giro({ corse: [...corse].reverse(), esiti })).lette, [9, 6, 5, 4, 3, 2]);
  const fitte = Array.from({ length: 11 }, (_, i) => corsa(11 - i, i + 1));
  assert.equal((await giro({ corse: fitte, esiti })).lette.length, 8);
  assert.deepEqual((await giro({ corse: [corsa(1, 40)], esiti })).lette, [1]);
});

test("#322: metadati illeggibili non diventano un verde", async () => {
  const { code, corpo, riga } = await giro({ corse: [corsa(7, 1)], esiti: { 7: "errore" } });
  assert.equal(code, 1);
  assert.match(corpo, /- github_monitor_unavailable/);
  assert.match(riga, /payout_ultima_riuscita=non_letto/);
});

test("#322: il workflow dei payout pubblica esattamente gli step che il monitor legge", () => {
  const yaml = readFileSync(new URL("../workflows/payouts-auto-release.yml", import.meta.url), "utf8");
  assert.deepEqual(monitor.PAYOUT_OUTCOME_STEPS, NOMI);
  assert.match(yaml, /name: Release due payouts\r?\n/);
  assert.match(yaml, /- name: Invoke payouts-release\r?\n {8}id: invoca\r?\n/);
  for (const [chiave, name] of Object.entries(NOMI)) {
    assert.match(yaml, new RegExp(`- name: "${name}"\\r?\\n {8}if: steps\\.invoca\\.outputs\\.esito == '${chiave}'\\r?\\n`));
  }
});
