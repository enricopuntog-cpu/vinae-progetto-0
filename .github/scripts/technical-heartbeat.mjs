import { pathToFileURL } from "node:url";

const TITLE = "[OBS-01] Technical heartbeat";
const MARKER = "<!-- vinea-obs-01 -->";
const RECOVERY_MARKER = "<!-- vinea-obs-01-recovered -->";
const RECOVERY_NOTE = `${RECOVERY_MARKER}\nUn controllo successivo è tornato regolare. La issue resta aperta: si chiude a mano, con le evidenze della causa e della risoluzione (runbook).`;
const HOURS = 60 * 60 * 1000;

export async function checkLiveness(fetchImpl = fetch) {
  try {
    const response = await fetchImpl("https://vineawineclub.com/api/health", {
      redirect: "error", credentials: "omit", cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
    // Never publish a response body: an intermediary might return sensitive HTML.
    if (response.status !== 200) { await response.body?.cancel(); return ["next_unavailable"]; }
    const reader = response.body?.getReader();
    if (!reader) return ["next_invalid_health"];
    let text = "";
    let bytes = 0;
    try {
      const decoder = new TextDecoder();
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        bytes += chunk.value.byteLength;
        if (bytes > 128) { await reader.cancel(); return ["next_invalid_health"]; }
        text += decoder.decode(chunk.value, { stream: true });
      }
      text += decoder.decode();
      const body = JSON.parse(text);
      return body?.status === "ok" && body?.service === "vinea-next" ? [] : ["next_invalid_health"];
    } finally { reader.releaseLock(); }
  } catch { return ["next_unreachable"]; }
}

/** Observe runs only. Never call a payment function or read its payload/logs. */
export function checkPayoutHeartbeat({ enabled, state, runs, now = Date.now() }) {
  if (enabled !== "true") return [];
  if (state !== "active") return ["payout_scheduler_inactive"];
  const main = runs.filter((run) => run.head_branch === "main")
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const completed = main.find((run) => run.status === "completed");
  const successes = main.filter((run) => run.conclusion === "success");
  const successful = successes[0];
  const findings = [];
  if (completed && completed.conclusion !== "success") findings.push("payout_job_failed");
  const age = now - Date.parse(successful?.created_at ?? "");
  // 6h schedule plus 6h tolerance for GitHub scheduling delays observed in this repo.
  if (!Number.isFinite(age) || age < 0 || age > 12 * HOURS) findings.push("payout_heartbeat_stale");
  // Issue #322: this monitor runs late too, so a gap can open and close between two checks. Report any over-threshold
  // gap closed in the last 36h (observed pauses of this monitor reach about 25h); older ones stop alarming.
  const recentGap = successes.slice(1).some((previous, index) => {
    const closed = Date.parse(successes[index].created_at);
    return now - closed <= 36 * HOURS && closed - Date.parse(previous.created_at) > 12 * HOURS;
  });
  if (recentGap) findings.push("payout_interval_exceeded");
  return findings;
}

/** Nomi degli step di sola attestazione in payouts-auto-release.yml: un job verde non prova l'invocazione. */
export const PAYOUT_OUTCOME_STEPS = {
  saltata: "Esito: invocazione saltata",
  pagamenti_spenti: "Esito: function invocata, pagamenti spenti",
  pagamenti_accesi: "Esito: function invocata, pagamenti accesi",
};

/** Solo nomi e conclusioni degli step: nessun log, annotazione o payload. `null` = esito non attestato. */
function readPayoutOutcome(jobs) {
  const steps = jobs.find((job) => job.name === "Release due payouts")?.steps ?? [];
  const found = Object.entries(PAYOUT_OUTCOME_STEPS)
    .filter(([, name]) => steps.some((step) => step.name === name && step.conclusion === "success"));
  return found.length === 1 ? found[0][0] : null;
}

/** L'ultima corsa riuscita di main, più quelle delle ultime 36 ore: il monitor gira in ritardo come i payout. */
function runsToAttest(runs, now = Date.now()) {
  return runs.filter((run) => run.head_branch === "main" && run.conclusion === "success")
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
    .filter((run, index) => index === 0 || now - Date.parse(run.created_at) <= 36 * HOURS)
    .slice(0, 8);
}

async function checkPayoutOutcomes(api, runs) {
  const outcomes = [];
  for (const run of runsToAttest(runs)) {
    const data = await api("GET", `/actions/runs/${Number(run.id)}/jobs?per_page=10`);
    outcomes.push(readPayoutOutcome(data.jobs));
  }
  const findings = [];
  if (outcomes.includes("saltata")) findings.push("payout_invocation_skipped");
  // Solo l'ultima: le corse precedenti all'attestazione non hanno gli step e non devono allarmare da sole.
  if (outcomes.length && outcomes[0] === null) findings.push("payout_invocation_unattested");
  return { findings, latest: outcomes.length ? outcomes[0] ?? "non_attestato" : "nessuna_corsa" };
}

const ALLOWED = new Set([
  "next_unavailable", "next_invalid_health", "next_unreachable",
  "payout_scheduler_inactive", "payout_job_failed", "payout_heartbeat_stale",
  "payout_interval_exceeded", "payout_invocation_skipped", "payout_invocation_unattested",
  "github_monitor_unavailable",
]);

export async function syncAlert(api, findings, owner) {
  // This issue is public: strictly allowlisted codes, no upstream strings or URLs.
  if (findings.some((code) => !ALLOWED.has(code))) throw new Error("invalid_monitor_code");
  const codes = [...new Set(findings)].sort();
  const issues = (await api("GET", "/issues?state=open&creator=github-actions%5Bbot%5D&per_page=100"))
    .filter((issue) => !issue.pull_request && issue.title === TITLE && issue.body?.includes(MARKER));
  if (!codes.length) {
    // Un controllo tornato verde non prova che la causa sia risolta: l'issue resta aperta con una nota, scritta una
    // sola volta, e la chiude una persona dopo aver verificato le evidenze (issue #322).
    for (const issue of issues) {
      if (!issue.body.includes(RECOVERY_MARKER)) {
        await api("PATCH", `/issues/${issue.number}`, { body: `${issue.body}\n\n${RECOVERY_NOTE}` });
      }
    }
    return issues.length ? "recovered_awaiting_evidence" : "healthy";
  }
  const mention = /^[A-Za-z0-9-]{1,39}$/.test(owner) ? `@${owner}` : "Repository owner";
  const body = `${MARKER}\n${mention}: controllo tecnico da verificare.\n\n${codes.map((code) => `- ${code}`).join("\n")}\n\nRunbook: docs/VPM_022C_OBS_01.md. Nessun payload utente in questa issue.`;
  if (!issues.length) await api("POST", "/issues", { title: TITLE, body });
  else if (issues[0].body !== body) await api("PATCH", `/issues/${issues[0].number}`, { body });
  return "alert";
}

export function createApi(env, fetchImpl = fetch) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(env.GITHUB_REPOSITORY ?? "") || !env.GITHUB_TOKEN) {
    throw new Error("github_monitor_configuration");
  }
  return async (method, path, body) => {
    const response = await fetchImpl(`https://api.github.com/repos/${env.GITHUB_REPOSITORY}${path}`, {
      method, redirect: "error", signal: AbortSignal.timeout(15_000),
      headers: { Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28", ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) throw new Error("github_monitor_unavailable");
    return response.status === 204 ? null : response.json();
  };
}

export async function run({ env = process.env, fetchImpl = fetch, say = console.log } = {}) {
  const findings = await checkLiveness(fetchImpl);
  const api = createApi(env, fetchImpl);
  let payout = "";
  if (env.PAYOUTS_SCHEDULER_ENABLED === "true") {
    payout = " payout_ultima_riuscita=non_letto";
    try {
      const state = await api("GET", "/actions/workflows/payouts-auto-release.yml");
      const data = await api("GET", "/actions/workflows/payouts-auto-release.yml/runs?branch=main&per_page=30");
      findings.push(...checkPayoutHeartbeat({ enabled: "true", state: state.state, runs: data.workflow_runs }));
      const invocation = await checkPayoutOutcomes(api, data.workflow_runs);
      findings.push(...invocation.findings);
      payout = ` payout_ultima_riuscita=${invocation.latest}`;
    } catch { findings.push("github_monitor_unavailable"); }
  }
  const outcome = await syncAlert(api, findings, env.GITHUB_REPOSITORY.split("/")[0]);
  say(`[VINEA_OBS] heartbeat=${outcome} codes=${findings.join(",") || "none"}${payout}`);
  return findings.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run().then((code) => { process.exitCode = code; }).catch(() => {
    console.error("[VINEA_OBS] github_monitor_unavailable");
    process.exitCode = 1;
  });
}
