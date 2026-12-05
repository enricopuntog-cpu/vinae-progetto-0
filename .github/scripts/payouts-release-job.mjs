// Due gate distinti, e la distinzione è il punto:
//
//   `PAYOUTS_SCHEDULER_ENABLED` (variabile Actions) autorizza *questo runner* a
//   chiamare la Edge Function. Spento, non esiste nessuna richiesta e nessun
//   secret è necessario: il fallimento schedulato di uno scheduler mai
//   autorizzato smette di somigliare a uno scheduler rotto.
//
//   `PAYMENTS_ENABLED` (ambiente della function) autorizza il *payout reale*.
//
// Sono indipendenti per costruzione: scheduler acceso e pagamenti spenti è la
// combinazione che permette di provare invocazione, autenticazione e sanità in
// produzione con zero trasferimenti.
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { segnalaPresenza } from "../../tools/company-brain/lib/presenza.mjs";

const OPERATION_COUNTERS = [
  "trasferiti",
  "gia_trasferiti",
  "bloccati",
  "falliti",
  "auto_rilasciati",
  "prelievi_falliti",
  "rimborsi_accessori_falliti",
];

// Contatori introdotti da VPM-FIN-001. Opzionali: se la Edge Function in esecuzione e precedente
// (o il job precede il deploy) il campo manca e vale zero; se c'e deve essere un intero >= 0.
// `prelievi_incerti_aperti` e uno STOCK: non e nullo con i pagamenti spenti solo se esistono
// prelievi in attesa di riconciliazione, ed e proprio quello che deve restare visibile.
const OPTIONAL_COUNTERS = [
  "prelievi_incerti",
  "prelievi_orfani_marcati",
  "prelievi_incerti_aperti",
  // WI-EXECUTION-06: esiti incerti di questo giro e stock di `payout_sanita`.
  "payout_incerti",
  "payout_ordini_falliti",
  "payout_ordini_fermi",
  "payout_rimborsati_con_transfer",
  "payout_in_conflitto",
  "rimborsi_accessori_da_riconciliare",
];

// Nessuna esecuzione li chiude da sola e nessuna coda li ripropone: finché restano, il giro non è sano.
const IRRISOLTI = [
  ["payout_incerti", "Payout di ordini con esito incerto"],
  ["payout_ordini_falliti", "Payout di ordini falliti da risolvere"],
  ["payout_ordini_fermi", "Payout di ordini fermi in corso o incerti"],
  ["payout_rimborsati_con_transfer", "Ordini rimborsati con Transfer riuscito"],
  ["payout_in_conflitto", "Payout di ordini in conflitto da verificare"],
  ["rimborsi_accessori_da_riconciliare", "Rimborsi Accessori da riconciliare"],
];

const required = (env, name) => {
  const value = env[name]?.trim();
  if (!value) throw new Error(`Configurazione mancante: ${name}`);
  return value;
};

const positiveInteger = (value, name, maximum) => {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > maximum) {
    throw new Error(`Configurazione non valida: ${name}`);
  }
  return parsed;
};

const validatePayload = (value, expectedBatch) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Payload inatteso dalla Edge Function");
  }
  if (typeof value.payments_enabled !== "boolean" || value.batch_limit !== expectedBatch) {
    throw new Error("Payload inatteso dalla Edge Function");
  }
  for (const field of [...OPERATION_COUNTERS, "trattenuti_scaduti_oltre_24h"]) {
    if (!Number.isInteger(value[field]) || value[field] < 0) {
      throw new Error("Payload inatteso dalla Edge Function");
    }
  }
  for (const field of OPTIONAL_COUNTERS) {
    if (value[field] !== undefined && (!Number.isInteger(value[field]) || value[field] < 0)) {
      throw new Error("Payload inatteso dalla Edge Function");
    }
  }
  if (
    !value.payments_enabled &&
    OPERATION_COUNTERS.some(
      (field) => value[field] !== 0,
    )
  ) {
    throw new Error("Payload inatteso dalla Edge Function");
  }
  return value;
};

// Issue #322: l'esito è un output chiuso che il workflow rende leggibile come conclusione di uno step, quindi come soli
// metadati. Un'invocazione fallita non ne dichiara nessuno: la dice già il job rosso.
const dichiaraEsito = (env, esito) => {
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `esito=${esito}
`);
};

export const runPayoutsRelease = async ({ env = process.env, fetchImpl = fetch } = {}) => {
  // Confronto esatto, senza `trim` e senza varianti maiuscole: la variabile è
  // assente finché qualcuno non la scrive, e ogni altro valore resta spento.
  if (env.PAYOUTS_SCHEDULER_ENABLED !== "true") {
    console.log(
      "::notice title=Payouts scheduler disabilitato::" +
        'PAYOUTS_SCHEDULER_ENABLED non vale "true": nessuna invocazione, nessun payout.',
    );
    console.log("[payouts-release] disabilitato: scheduler non autorizzato");
    dichiaraEsito(env, "saltata");
    return { stato: "disabilitato" };
  }

  const baseUrl = required(env, "SUPABASE_URL");
  const anonKey = required(env, "SUPABASE_ANON_KEY");
  const jobToken = required(env, "PAYOUTS_JOB_TOKEN");
  const batchLimit = positiveInteger(env.PAYOUTS_BATCH_LIMIT ?? "50", "PAYOUTS_BATCH_LIMIT", 500);
  const timeoutMs = positiveInteger(
    env.PAYOUTS_REQUEST_TIMEOUT_MS ?? "45000",
    "PAYOUTS_REQUEST_TIMEOUT_MS",
    300000,
  );

  const url = new URL("/functions/v1/payouts-release", baseUrl);
  if (!["http:", "https:"].includes(url.protocol)) {
    throw new Error("Configurazione non valida: SUPABASE_URL");
  }

  // Il secret `SUPABASE_ANON_KEY` ammette la anon legacy (un JWT) o la publishable key nuova. La publishable non è un
  // JWT: come Bearer il gateway la rifiuta, quindi viaggia nel solo `apikey` (e la function deve avere
  // `verify_jwt = false`; l'autorizzazione resta il job token). Una secret key qui è un errore di configurazione.
  if (anonKey.startsWith("sb_secret_")) {
    throw new Error("Configurazione non valida: SUPABASE_ANON_KEY");
  }
  const gateway = anonKey.startsWith("sb_publishable_")
    ? { apikey: anonKey }
    : { apikey: anonKey, Authorization: `Bearer ${anonKey}` };

  let response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers: {
        ...gateway,
        "Content-Type": "application/json",
        "x-vinea-job-token": jobToken,
      },
      body: JSON.stringify({ limit: batchLimit }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    if (error?.name === "AbortError" || error?.name === "TimeoutError") {
      throw new Error(`Timeout dopo ${timeoutMs} ms`);
    }
    throw new Error("Edge Function non raggiungibile");
  }

  if (!response.ok) throw new Error(`Edge Function HTTP ${response.status}`);

  let rawPayload;
  try {
    rawPayload = await response.json();
  } catch {
    throw new Error("Payload JSON non valido dalla Edge Function");
  }
  const payload = validatePayload(rawPayload, batchLimit);

  if (payload.falliti > 0) {
    throw new Error(`Rilasci falliti: ${payload.falliti}`);
  }
  if (payload.prelievi_falliti > 0) {
    throw new Error(`Prelievi falliti: ${payload.prelievi_falliti}`);
  }
  // Un trasferimento dall'esito incerto non libera mai i fondi da solo: resta bloccato finche un
  // operatore non lo riconcilia (docs/PRELIEVI_ESITO_INCERTO_RUNBOOK.md). Il job lo segnala a
  // ogni giro, anche dopo che il prelievo e uscito dalla coda automatica.
  if ((payload.prelievi_incerti_aperti ?? 0) > 0) {
    throw new Error(
      `Prelievi con esito incerto da riconciliare: ${payload.prelievi_incerti_aperti}`,
    );
  }
  if (payload.rimborsi_accessori_falliti > 0) {
    throw new Error(`Rimborsi Accessori falliti: ${payload.rimborsi_accessori_falliti}`);
  }
  // Tutti insieme: un conteggio senza porta di chiusura resta per sempre e non deve nascondere quelli successivi.
  const aperti = IRRISOLTI.filter(([campo]) => (payload[campo] ?? 0) > 0)
    .map(([campo, messaggio]) => `${messaggio}: ${payload[campo]}`);
  if (payload.trattenuti_scaduti_oltre_24h > 0) {
    aperti.push(`Sanita scheduler fallita: ${payload.trattenuti_scaduti_oltre_24h} ordini trattenuti oltre 24h`);
  }
  if (aperti.length > 0) throw new Error(aperti.join("; "));

  console.log(
    `[payouts-release] ok enabled=${payload.payments_enabled} batch=${payload.batch_limit} ` +
      `auto=${payload.auto_rilasciati} trasferiti=${payload.trasferiti} ` +
      `gia=${payload.gia_trasferiti} bloccati=${payload.bloccati}`,
  );
  dichiaraEsito(env, payload.payments_enabled ? "pagamenti_accesi" : "pagamenti_spenti");
  // Solo qui, a giro riuscito e sano: ogni errore sopra lascia mancare il segnale, ed è l'allarme.
  const presenza = await segnalaPresenza({ env, fetchImpl });
  if (presenza !== "non_configurato") console.log(`[payouts-release] presenza=${presenza}`);
  return { stato: "eseguito", payload, presenza };
};

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  runPayoutsRelease().catch((error) => {
    console.error(`::error::${error.message}`);
    process.exitCode = 1;
  });
}
