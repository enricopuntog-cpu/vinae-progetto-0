#!/usr/bin/env node
// INFRA-01 — collaudo del contenitore del sito, con soli valori sintetici: nessun progetto Supabase, nessuna chiave,
// nessun pagamento, nessuna chiamata AI. Serve Docker. Esce 1 se un controllo fallisce.
//
//   node .github/scripts/container-smoke.mjs            costruisce l'immagine e la prova
//   VINEA_SMOKE_IMAGE=vinea-web:smoke node ...          riusa un'immagine già costruita da questo script
//
// Il dominio `.invalid` non è risolvibile per definizione: le chiamate server verso Supabase falliscono subito.
import { spawnSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { request as richiestaHttp } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const radice = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const app = join(radice, "frontend-next");
const IMMAGINE = process.env.VINEA_SMOKE_IMAGE || "vinea-web:smoke";
const NOME = `vinea-smoke-${process.pid}`;
const ORIGINE = "https://vineawineclub.com";
const SUPABASE_SINTETICO = "https://progetto-sintetico.supabase.invalid";
// Sentinella: nessuna chiave vera ha questo valore; non deve comparire in immagine, pagine, bundle o log.
const SENTINELLA = "SENTINELLA-vinea-infra01-non-e-una-chiave-7f3a9c";

const esiti = [];
const controlla = (nome, ok, dettaglio = "") => {
  esiti.push({ nome, ok });
  console.log(`${ok ? "OK  " : "FAIL"} ${nome}${!ok && dettaglio ? ` — ${String(dettaglio).slice(0, 400)}` : ""}`);
};

const docker = (args, opzioni = {}) => {
  const r = spawnSync("docker", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...opzioni });
  return { ok: r.status === 0, out: r.stdout ?? "", err: r.stderr ?? "" };
};

const contenitori = new Set();
const pulisci = () => {
  for (const nome of contenitori) docker(["rm", "-f", nome]);
  contenitori.clear();
};

/** Come in esercizio: radice in sola lettura, nessuna capability, limiti di risorse. */
const avvia = (nome, ambiente) => {
  const args = [
    "run", "-d", "--name", nome, "-p", "127.0.0.1:0:3000",
    "--read-only", "--tmpfs", "/tmp:size=64m", "--tmpfs", "/app/.next/cache:uid=1000,gid=1000,size=128m",
    "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--memory", "512m", "--cpus", "1",
  ];
  for (const [chiave, valore] of Object.entries(ambiente)) args.push("-e", `${chiave}=${valore}`);
  const r = docker([...args, IMMAGINE]);
  if (!r.ok) throw new Error(`avvio fallito: ${r.err}`);
  contenitori.add(nome);
  const porta = Number(docker(["port", nome, "3000/tcp"]).out.trim().split("\n")[0].split(":").pop());
  if (!porta) throw new Error("porta non pubblicata");
  return porta;
};

// `node:http` e non `fetch`: `fetch` non lascia scegliere l'intestazione Host.
const chiama = (porta, percorso, { metodo = "GET", intestazioni = {}, corpo } = {}) =>
  new Promise((risolvi, rifiuta) => {
    const r = richiestaHttp(
      { host: "127.0.0.1", port: porta, path: percorso, method: metodo, headers: { host: "vineawineclub.com", ...intestazioni } },
      (risposta) => {
        const parti = [];
        risposta.on("data", (p) => parti.push(p));
        risposta.on("end", () => {
          const byte = Buffer.concat(parti);
          risolvi({ stato: risposta.statusCode, h: risposta.headers, byte, testo: byte.toString("utf8") });
        });
      },
    );
    r.setTimeout(30_000, () => r.destroy(new Error("timeout")));
    r.on("error", rifiuta);
    if (corpo !== undefined) r.write(corpo);
    r.end();
  });

const attendi = async (porta) => {
  const fine = Date.now() + 60_000;
  for (;;) {
    try {
      if ((await chiama(porta, "/api/health")).stato === 200) return;
    } catch {
      /* non ancora in ascolto */
    }
    if (Date.now() > fine) throw new Error("il server non risponde entro 60 s");
    await new Promise((r) => setTimeout(r, 500));
  }
};

const memoriaMiB = (nome) => {
  const uso = docker(["stats", "--no-stream", "--format", "{{.MemUsage}}", nome]).out.split("/")[0].trim();
  const m = /([\d.]+)\s*(KiB|MiB|GiB)/.exec(uso);
  if (!m) return null;
  return Math.round(Number(m[1]) * { KiB: 1 / 1024, MiB: 1, GiB: 1024 }[m[2]]);
};

const provaOcr = `
const { join } = require("node:path");
const { readFileSync } = require("node:fs");
(async () => {
  const inizio = Date.now();
  const { createWorker } = require("/app/node_modules/tesseract.js");
  const radice = "/app/node_modules";
  const worker = await createWorker("ita", 1, {
    corePath: join(radice, "tesseract.js-core"),
    langPath: join(radice, "@tesseract.js-data", "ita", "4.0.0_best_int"),
    gzip: true, cacheMethod: "none",
  });
  const byte = readFileSync("/prova/etichetta.png");
  const info = await require("/app/node_modules/sharp")(byte).metadata();
  const { data } = await worker.recognize(byte);
  await worker.terminate();
  process.stdout.write(JSON.stringify({ larghezza: info.width, testo: data.text, ms: Date.now() - inizio,
    memoriaKb: process.resourceUsage().maxRSS }));
})().catch((e) => { process.stderr.write(String((e && e.stack) || e)); process.exit(1); });
`;

try {
  if (!process.env.VINEA_SMOKE_IMAGE) {
    // La chiave server è passata come build-arg apposta: il Dockerfile non la dichiara, quindi non deve arrivare.
    const build = spawnSync("docker", [
      "build", "-t", IMMAGINE,
      "--build-arg", `NEXT_PUBLIC_SUPABASE_URL=${SUPABASE_SINTETICO}`,
      "--build-arg", "NEXT_PUBLIC_SUPABASE_ANON_KEY=sb_publishable_sintetica_collaudo",
      "--build-arg", `SUPABASE_SERVICE_ROLE_KEY=${SENTINELLA}`,
      app,
    ], { stdio: "inherit" });
    if (build.status !== 0) throw new Error("docker build fallita");
  }

  // ---- barriera sui valori pubblici: la build si ferma e non ripete il valore ----
  if (!process.env.VINEA_SMOKE_IMAGE) {
    const scambiata = "sb_secret_sentinella_scambiata_per_publishable";
    const rifiutata = docker(["build", "--progress=plain", "-t", `${IMMAGINE}-rifiutata`,
      "--build-arg", `NEXT_PUBLIC_SUPABASE_ANON_KEY=${scambiata}`, app]);
    const uscita = rifiutata.out + rifiutata.err;
    controlla("una secret key in una variabile pubblica ferma la build",
      !rifiutata.ok && uscita.includes("Credenziale server in una variabile pubblica: NEXT_PUBLIC_SUPABASE_ANON_KEY"), uscita.slice(-600));
  }

  // ---- immagine ----
  const config = JSON.parse(docker(["image", "inspect", IMMAGINE]).out)[0];
  controlla("l'immagine gira come utente non root", config.Config.User === "node", config.Config.User);
  controlla("Node è il processo avviato", JSON.stringify(config.Config.Cmd) === '["node","server.js"]', config.Config.Cmd);
  const ambienteImmagine = config.Config.Env.join("\n");
  controlla(
    "nessuna variabile segreta nell'ambiente dell'immagine",
    !/SERVICE_ROLE|SECRET|TOKEN|STRIPE_|OPENAI|PASSWORD/i.test(ambienteImmagine),
  );
  const storia = docker(["history", "--no-trunc", "--format", "{{.CreatedBy}}", IMMAGINE]).out;
  controlla("la sentinella non è nella storia dei layer", !storia.includes(SENTINELLA));
  const ricerca = docker([
    "run", "--rm", "--user", "root", "--entrypoint", "sh", IMMAGINE, "-c",
    `grep -rlI -e '${SENTINELLA}' /app /tmp /root /home 2>/dev/null; find /app -name '.env*' -not -path '*/node_modules/*'; ` +
    `grep -rlE 'sb_secret_[A-Za-z0-9_]{20,}' /app/.next/static /app/public 2>/dev/null; true`,
  ]);
  controlla("nessuna sentinella, file .env o chiave secret nei file dell'immagine", ricerca.ok && ricerca.out.trim() === "", ricerca.out + ricerca.err);

  // ---- OCR offline dentro l'immagine, rete assente ----
  const nomeOcr = `${NOME}-ocr`;
  contenitori.add(nomeOcr);
  docker(["create", "--name", nomeOcr, "--network", "none", "--cap-drop", "ALL", "--memory", "512m", "--entrypoint", "sh",
    IMMAGINE, "-c", "node /tmp/prova.cjs"]);
  const fixture = join(app, "src/lib/vendi/foto-etichetta/__fixtures__/etichetta-di-prova.png");
  const { mkdtempSync, writeFileSync, copyFileSync, mkdirSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const banco = mkdtempSync(join(tmpdir(), "vinea-smoke-"));
  try {
    mkdirSync(join(banco, "prova"));
    copyFileSync(fixture, join(banco, "prova", "etichetta.png"));
    writeFileSync(join(banco, "prova.cjs"), provaOcr);
    docker(["cp", join(banco, "prova"), `${nomeOcr}:/prova`]);
    docker(["cp", join(banco, "prova.cjs"), `${nomeOcr}:/tmp/prova.cjs`]);
    const ocr = docker(["start", "-a", nomeOcr], { timeout: 120_000 });
    let letto = null;
    try { letto = JSON.parse(ocr.out); } catch { /* riportato sotto */ }
    const testo = letto?.testo.toUpperCase() ?? "";
    controlla("OCR e sharp nell'immagine, senza rete", testo.includes("BORGO ANTICO") && testo.includes("2019"), ocr.err || ocr.out);
    if (letto) console.log(`     OCR: ${letto.ms} ms, picco ${Math.round(letto.memoriaKb / 1024)} MB`);
  } finally {
    rmSync(banco, { recursive: true, force: true });
  }

  // ---- server ----
  const ambiente = {
    AUTH_REDIRECT_ORIGIN: ORIGINE,
    PAYMENTS_ENABLED: "false",
    SUPABASE_SERVICE_ROLE_KEY: SENTINELLA,
    STRIPE_WEBHOOK_SECRET: SENTINELLA,
    MEDIA_MAINTENANCE_TOKEN: SENTINELLA,
  };
  const porta = avvia(NOME, ambiente);
  await attendi(porta);
  console.log(`     memoria a riposo: ${memoriaMiB(NOME)} MiB`);

  const salute = await chiama(porta, "/api/health", { intestazioni: { host: "healthcheck.railway.app" } });
  controlla("healthcheck con l'Host di Railway", salute.stato === 200 && salute.testo.includes('"status":"ok"') && salute.h["cache-control"] === "no-store", salute.testo);

  const home = await chiama(porta, "/");
  const csp = String(home.h["content-security-policy"] ?? "");
  const nonce = /'nonce-([^']+)'/.exec(csp)?.[1];
  controlla("home 200 resa dal server", home.stato === 200 && home.testo.includes("<html"), home.stato);
  controlla("CSP delle pagine con nonce, usato dagli script", Boolean(nonce) && home.testo.includes(`nonce="${nonce}"`), csp);
  // L'elenco intero e per uguaglianza: una ricerca di sottostringa accetterebbe un host che contiene quello atteso.
  const connessioni = csp.split(";").map((d) => d.trim().split(/\s+/)).find(([nome]) => nome === "connect-src")?.slice(1) ?? [];
  const attese = ["'self'", SUPABASE_SINTETICO, SUPABASE_SINTETICO.replace("https://", "wss://"), "https://api.stripe.com"];
  controlla(
    "la CSP delle pagine ammette il solo progetto Supabase configurato",
    JSON.stringify(connessioni) === JSON.stringify(attese),
    connessioni.join(" "),
  );
  const attesi = {
    "x-frame-options": "DENY",
    "x-content-type-options": "nosniff",
    "referrer-policy": "strict-origin-when-cross-origin",
    "cross-origin-opener-policy": "same-origin",
    "cross-origin-resource-policy": "same-origin",
    "strict-transport-security": "max-age=63072000; includeSubDomains; preload",
    "x-robots-tag": "noindex, nofollow",
    "cache-control": "private, no-store",
  };
  const diversi = Object.entries(attesi).filter(([k, v]) => home.h[k] !== v).map(([k]) => `${k}=${home.h[k]}`);
  controlla("header di sicurezza e cache privata sulle pagine", diversi.length === 0, diversi.join("; "));
  controlla("il framework non si dichiara", home.h["x-powered-by"] === undefined);
  controlla("anteprima social sul dominio pubblico", home.testo.includes(`content="${ORIGINE}/brand/`), "og:image");

  const statico = /\/_next\/static\/[^"\\]+?\.js/.exec(home.testo)?.[0];
  const js = statico ? await chiama(porta, statico) : null;
  controlla("asset statici con cache immutabile", js?.stato === 200 && String(js.h["cache-control"]).includes("immutable"), js?.stato);

  const marchio = await chiama(porta, "/brand/vinea-email-logo-240-v1.png");
  controlla(
    "logo delle email incorporabile da altre origini",
    marchio.stato === 200 && marchio.h["cross-origin-resource-policy"] === "cross-origin" && marchio.h["cache-control"] === "public, max-age=86400",
    `${marchio.stato} ${marchio.h["cross-origin-resource-policy"]} ${marchio.h["cache-control"]}`,
  );

  const inesistente = await chiama(porta, "/brand/inesistente.png");
  controlla("un percorso inesistente sotto /brand non è memorizzabile", inesistente.stato === 404 && /private|no-store/.test(String(inesistente.h["cache-control"])), `${inesistente.stato} ${inesistente.h["cache-control"]}`);

  for (const asset of ["/ocr/worker.min.js", "/ocr/core/tesseract-core-simd-lstm.wasm.js", "/ocr/lang/ita.traineddata.gz", "/favicon.ico", "/robots.txt"]) {
    const r = await chiama(porta, asset);
    controlla(`asset ${asset}`, r.stato === 200 && r.byte.length > 0, r.stato);
  }

  const ottimizzata = await chiama(porta, `/_next/image?url=${encodeURIComponent("/images/vinea-logo-scelto.png")}&w=64&q=75`, {
    intestazioni: { accept: "image/webp" },
  });
  controlla("ottimizzazione immagini con sharp, cache scrivibile", ottimizzata.stato === 200 && ottimizzata.h["content-type"] === "image/webp", `${ottimizzata.stato} ${ottimizzata.h["content-type"]} ${ottimizzata.testo.slice(0, 120)}`);
  const estranea = await chiama(porta, `/_next/image?url=${encodeURIComponent("https://example.com/x.png")}&w=64&q=75`);
  controlla("ottimizzazione immagini chiusa alle origini estranee", estranea.stato === 400, estranea.stato);

  const www = await chiama(porta, "/esplora?ordine=recenti", { intestazioni: { host: "www.vineawineclub.com" } });
  controlla("www rimanda al dominio principale con 301", www.stato === 301 && www.h.location === `${ORIGINE}/esplora?ordine=recenti`, `${www.stato} ${www.h.location}`);
  const vecchio = await chiama(porta, "/esplora", { intestazioni: { host: "timely-lokum-43a12e.netlify.app" } });
  controlla("vecchio host rimanda al dominio principale", vecchio.stato === 308 && vecchio.h.location === `${ORIGINE}/esplora`, `${vecchio.stato} ${vecchio.h.location}`);

  for (const percorso of ["/auth/callback", "/auth/confirm", "/auth/recupero", "/auth/accesso"]) {
    const r = await chiama(porta, percorso, { intestazioni: { "x-forwarded-host": "evil.example", host: "evil.example" } });
    const meta = String(r.h.location ?? "");
    controlla(`${percorso}: il redirect lo decide il server, non l'Host`, meta.startsWith(`${ORIGINE}/`) || (r.stato < 300 && !r.testo.includes("evil.example")), `${r.stato} ${meta}`);
  }

  const webhook = await chiama(porta, "/api/public/webhooks/stripe", { metodo: "POST", corpo: "{}", intestazioni: { "content-type": "application/json", "content-length": "2" } });
  controlla("webhook di pagamento chiuso con i pagamenti spenti", webhook.stato === 503, webhook.stato);

  const carica = (intestazioni) => chiama(porta, "/api/media-pubblici?bucket=annunci&richiesta=11111111-1111-4111-8111-111111111111", {
    metodo: "POST", corpo: "x", intestazioni: { "content-type": "image/jpeg", "content-length": "1", ...intestazioni },
  });
  const estraneo = await carica({ origin: "https://evil.example", "sec-fetch-site": "cross-site" });
  controlla("upload rifiutato da un'altra origine", estraneo.stato === 403, estraneo.stato);
  const anonimo = await carica({ origin: ORIGINE, "sec-fetch-site": "same-origin" });
  controlla("upload dalla stessa origine richiede l'accesso", anonimo.stato === 401, `${anonimo.stato} ${anonimo.testo}`);

  const manutenzione = await chiama(porta, "/api/manutenzione/media", { metodo: "POST" });
  controlla("manutenzione dei media spenta", manutenzione.stato >= 400 && !manutenzione.testo.includes(SENTINELLA), manutenzione.stato);

  const club = await chiama(porta, "/community");
  controlla("interruttori spenti per difetto (Club 404)", club.stato === 404, club.stato);
  const traversata = await chiama(porta, "/_next/static/..%2f..%2f..%2fserver.js");
  controlla("nessuna lettura di file del server dagli statici", traversata.stato >= 400 && !traversata.testo.includes("require("), traversata.stato);

  let corpi = "";
  for (const percorso of ["/", "/accedi", "/esplora", "/vendi", "/cantina", "/legale", "/beta-test"]) {
    const r = await chiama(porta, percorso);
    corpi += r.testo + JSON.stringify(r.h);
    controlla(`pagina ${percorso} senza errori del server`, r.stato < 500, r.stato);
  }
  controlla("la sentinella non compare in pagine e intestazioni", !corpi.includes(SENTINELLA));

  // carico leggero, per la sola misura di memoria
  for (let giro = 0; giro < 10; giro++) {
    await Promise.all(["/", "/accedi", "/esplora", "/vendi", "/legale"].map((p) => chiama(porta, p)));
  }
  console.log(`     memoria dopo 50 pagine e le immagini: ${memoriaMiB(NOME)} MiB (limite del collaudo 512)`);

  const log = docker(["logs", NOME]);
  controlla("la sentinella non compare nei log", !(log.out + log.err).includes(SENTINELLA));

  const inizio = Date.now();
  docker(["stop", "-t", "30", NOME]);
  const uscita = docker(["inspect", "-f", "{{.State.ExitCode}}", NOME]).out.trim();
  const durata = Date.now() - inizio;
  controlla("arresto controllato su SIGTERM, senza kill forzato", durata < 15_000 && uscita !== "137", `uscita ${uscita} in ${durata} ms`);
  docker(["start", NOME]);
  const portaDopo = Number(docker(["port", NOME, "3000/tcp"]).out.trim().split("\n")[0].split(":").pop());
  await attendi(portaDopo);
  controlla("riavvio e ripresa", (await chiama(portaDopo, "/")).stato === 200);

  // ---- limiti dei payload ----
  const troppoGrande = await chiama(portaDopo, "/api/media-pubblici?bucket=annunci&richiesta=11111111-1111-4111-8111-111111111111", {
    metodo: "POST", corpo: Buffer.alloc(4 * 1024 * 1024 + 1),
    intestazioni: { "content-type": "image/jpeg", "content-length": String(4 * 1024 * 1024 + 1), origin: ORIGINE, "sec-fetch-site": "same-origin" },
  });
  controlla("upload oltre il tetto rifiutato prima dell'accesso", troppoGrande.stato === 413, troppoGrande.stato);

  // ---- webhook firmato sintetico: segreto finto, evento ignorato, nessun database ----
  // Prova che il server autonomo consegna alla route i byte esatti del corpo, su cui si calcola la firma. Un evento
  // non gestito risponde subito dopo la firma: nessun incasso, nessuna RPC.
  const SEGRETO_FINTO = "whsec_sintetico_del_collaudo";
  const portaWebhook = avvia(`${NOME}-webhook`, {
    PAYMENTS_ENABLED: "true", STRIPE_WEBHOOK_SECRET: SEGRETO_FINTO,
    SUPABASE_SERVICE_ROLE_KEY: SENTINELLA, NEXT_PUBLIC_SUPABASE_URL: SUPABASE_SINTETICO,
  });
  await attendi(portaWebhook);
  const evento = (corpo, segreto) => {
    const t = Math.floor(Date.now() / 1000);
    const firma = createHmac("sha256", segreto).update(`${t}.${corpo}`).digest("hex");
    return chiama(portaWebhook, "/api/public/webhooks/stripe", {
      metodo: "POST", corpo,
      intestazioni: { "content-type": "application/json", "content-length": String(Buffer.byteLength(corpo)), "stripe-signature": `t=${t},v1=${firma}` },
    });
  };
  const corpoEvento = '{"id":"evt_sintetico","type":"collaudo.ignorato","created":1,"data":{"object":{"nota":"accènti €  spazi"}}}';
  const buono = await evento(corpoEvento, SEGRETO_FINTO);
  controlla("webhook: firma valida sui byte esatti accettata", buono.stato === 200 && buono.testo.includes('"received":true'), `${buono.stato} ${buono.testo}`);
  const falso = await evento(corpoEvento, "whsec_un_altro_segreto");
  controlla("webhook: firma non valida rifiutata", falso.stato === 400, falso.stato);
  const enorme = await evento(`{"x":"${"a".repeat(1_048_576)}"}`, SEGRETO_FINTO);
  controlla("webhook: corpo oltre 1 MB rifiutato", enorme.stato === 413, enorme.stato);

  // ---- senza origine configurata si fallisce chiusi (GAP-016) ----
  const portaSenza = avvia(`${NOME}-senza-origine`, {});
  await attendi(portaSenza);
  const senza = await chiama(portaSenza, "/auth/callback?code=x", { intestazioni: { host: "evil.example", "x-forwarded-host": "evil.example" } });
  controlla("senza AUTH_REDIRECT_ORIGIN si fallisce chiusi: nessun redirect", senza.stato === 503 && senza.h.location === undefined, `${senza.stato} ${senza.h.location}`);
} catch (errore) {
  controlla("il collaudo si è concluso", false, errore?.stack ?? errore);
} finally {
  pulisci();
}

const falliti = esiti.filter((e) => !e.ok).length;
console.log(`\n${esiti.length - falliti}/${esiti.length} controlli superati.`);
process.exit(falliti ? 1 : 0);
