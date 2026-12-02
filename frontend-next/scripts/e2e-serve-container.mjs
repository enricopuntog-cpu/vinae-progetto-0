#!/usr/bin/env node
// INFRA-01 — la stessa suite browser, con l'app servita dall'IMMAGINE DOCKER invece che da `next start`.
// Si attiva con `E2E_CONTENITORE=1`; bersaglio, guardie e ambiente restano quelli di playwright.config.ts: solo lo
// stack E2E dedicato locale, con le sue chiavi effimere.
//
// L'URL dello stack (`http://127.0.0.1:55321`) è incorporato nel bundle e deve valere per browser E contenitore:
// un secondo contenitore tiene la rete, pubblica l'app e inoltra quella porta di loopback all'host. Le chiavi passano
// come variabili ereditate (`-e NOME`), mai sulla riga di comando.
//
//   E2E_CONTENITORE=1 bun run e2e            E2E_SKIP_BUILD=1 riusa l'immagine già costruita da qui
//   docker rm -f vinea-e2e-app vinea-e2e-rete        a fine corsa, se Playwright non li ha fermati
import { spawn, spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const radiceApp = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const porta = process.env.PORT ?? "3100";
const apiUrl = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "");
if (apiUrl.protocol !== "http:" || apiUrl.hostname !== "127.0.0.1" || !apiUrl.port) {
  console.error("[e2e-contenitore] bersaglio non locale: rifiutato.");
  process.exit(2);
}

const IMMAGINE = "vinea-web:e2e";
const RETE = "vinea-e2e-rete";
const APP = "vinea-e2e-app";
const ETICHETTA = "vinea.e2e.bersaglio";
const pubbliche = Object.keys(process.env).filter((nome) => nome.startsWith("NEXT_PUBLIC_")).sort();
const server = [
  "SUPABASE_SERVICE_ROLE_KEY", "AUTH_REDIRECT_ORIGIN", "ACCESSORI_ENABLED", "ACCESSORI_LOGISTICA_ENABLED",
  "ACCESSORI_ORDINI_ENABLED", "PAYMENTS_ENABLED", "AI_ENABLED", "NEXT_TELEMETRY_DISABLED",
].filter((nome) => process.env[nome] !== undefined);

const docker = (args, opzioni = {}) => spawnSync("docker", args, { cwd: radiceApp, encoding: "utf8", ...opzioni });
const rimuovi = () => void docker(["rm", "-f", APP, RETE], { stdio: "ignore" });
// Le variabili pubbliche sono nel bundle: si riusa solo un'immagine fatta per lo stesso bersaglio.
const impronta = Buffer.from(JSON.stringify(pubbliche.map((n) => [n, process.env[n]]))).toString("base64url");
const esistente = docker(["image", "inspect", "-f", `{{index .Config.Labels "${ETICHETTA}"}}`, IMMAGINE]);

if (process.env.E2E_SKIP_BUILD !== "1" || esistente.status !== 0 || esistente.stdout.trim() !== impronta) {
  console.log("[e2e-contenitore] docker build con l'ambiente di prova…");
  const build = docker(
    ["build", "-t", IMMAGINE, "--label", `${ETICHETTA}=${impronta}`,
      ...pubbliche.flatMap((nome) => ["--build-arg", nome]), "."],
    { stdio: "inherit" },
  );
  if (build.status !== 0) process.exit(build.status ?? 1);
}

rimuovi();
const base = JSON.parse(docker(["image", "inspect", IMMAGINE]).stdout)[0].Id;
const inoltro =
  `const net=require("net");net.createServer(c=>{const u=net.connect(${Number(apiUrl.port)},"host.docker.internal");` +
  `c.on("error",()=>u.destroy());u.on("error",()=>c.destroy());c.pipe(u).pipe(c)}).listen(${Number(apiUrl.port)},"127.0.0.1")`;
const rete = docker(["run", "-d", "--name", RETE, "-p", `127.0.0.1:${porta}:3000`,
  "--add-host", "host.docker.internal:host-gateway", base, "node", "-e", inoltro]);
if (rete.status !== 0) {
  console.error(`[e2e-contenitore] rete non avviata: ${rete.stderr}`);
  process.exit(1);
}

const app = spawn("docker", [
  "run", "--rm", "--name", APP, "--network", `container:${RETE}`,
  "--read-only", "--tmpfs", "/tmp:size=64m", "--tmpfs", "/app/.next/cache:uid=1000,gid=1000,size=128m",
  "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--memory", "768m",
  ...[...pubbliche, ...server].flatMap((nome) => ["-e", nome]),
  IMMAGINE,
], { stdio: "inherit", env: { ...process.env, PORT: porta } });
for (const segnale of ["SIGINT", "SIGTERM"]) process.on(segnale, rimuovi);
app.on("exit", (codice) => {
  docker(["rm", "-f", RETE], { stdio: "ignore" });
  process.exit(codice ?? 0);
});
