#!/usr/bin/env node
// WI-020 — prova che il runtime OCR ospitato è completo. Dopo `next build` copia in una cartella isolata SOLO i file
// che Next ha tracciato per la route di analisi (è l'elenco con cui l'hosting compone la funzione) e da lì decodifica
// con `sharp` e legge con tesseract.js la fixture sintetica. Rete disabilitata nel processo figlio e nel worker.
// Non usa Netlify, non legge segreti e non tocca database.
//
//   bun run build && node scripts/verifica-runtime-ocr.mjs [rapporto.json]
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const progetto = join(dirname(fileURLToPath(import.meta.url)), "..");
const traccia = join(progetto, ".next/server/app/api/admin/autenticita/analisi/route.js.nft.json");

/** Limiti delle funzioni sincrone Netlify (AWS Lambda): 250 MB scompattati, 1024 MB di memoria, 60 s. */
const MAX_BYTE_FUNZIONE = 250 * 1024 * 1024;
const MAX_MEMORIA_KB = 1024 * 1024;
const MAX_MS = 60_000;

const errori = [];
const esigi = (condizione, messaggio) => {
  if (!condizione) errori.push(messaggio);
};

if (!existsSync(traccia)) {
  console.error("[ocr-hosted] traccia assente: esegui prima `bun run build`.");
  process.exit(1);
}

const tracciati = JSON.parse(readFileSync(traccia, "utf8")).files.map((f) => resolve(dirname(traccia), f));
const interni = [];
let byteTotali = 0;
for (const file of tracciati) {
  const rel = relative(progetto, file).replaceAll("\\", "/");
  if (rel.startsWith("..") || !existsSync(file) || !statSync(file).isFile()) continue;
  byteTotali += statSync(file).size;
  interni.push(rel);
}

const CORE = "node_modules/tesseract.js-core";
const necessari = [
  "node_modules/tesseract.js/src/worker-script/node/index.js",
  "node_modules/tesseract.js/src/worker-script/node/getCore.js",
  "node_modules/@tesseract.js-data/ita/4.0.0_best_int/ita.traineddata.gz",
  ...["tesseract-core-lstm", "tesseract-core-simd-lstm", "tesseract-core-relaxedsimd-lstm"].flatMap((v) => [
    `${CORE}/${v}.js`,
    `${CORE}/${v}.wasm`,
  ]),
  `${CORE}/LICENSE`,
  "node_modules/tesseract.js/LICENSE.md",
];
for (const file of necessari) esigi(interni.includes(file), `manca dalla funzione: ${file}`);
esigi(byteTotali <= MAX_BYTE_FUNZIONE, `funzione di ${byteTotali} byte oltre il limite`);

// le versioni e le licenze si leggono dai pacchetti installati e si confrontano con l'elenco verificato
const sorgente = readFileSync(join(progetto, "src/lib/autenticita/runtime-ocr.ts"), "utf8");
const componenti = [...sorgente.matchAll(/pacchetto: "([^"]+)", versione: "([^"]+)", licenza: "([^"]+)"/g)].map(
  ([, pacchetto, versione, licenza]) => {
    const p = JSON.parse(readFileSync(join(progetto, "node_modules", pacchetto, "package.json"), "utf8"));
    esigi(p.version === versione, `${pacchetto}: versione ${p.version}, verificata ${versione}`);
    esigi(p.license === licenza, `${pacchetto}: licenza ${p.license}, verificata ${licenza}`);
    return { pacchetto, versione: p.version, licenza: p.license };
  },
);
esigi(componenti.length === 4, "elenco dei componenti verificati incompleto");

const isolata = mkdtempSync(join(tmpdir(), "vinea-ocr-"));
let prova = null;
try {
  for (const rel of interni) {
    mkdirSync(dirname(join(isolata, rel)), { recursive: true });
    copyFileSync(join(progetto, rel), join(isolata, rel));
  }
  copyFileSync(
    join(progetto, "src/lib/vendi/foto-etichetta/__fixtures__/etichetta-di-prova.png"),
    join(isolata, "fixture.png"),
  );
  writeFileSync(
    join(isolata, "prova.cjs"),
    `
const { join } = require("node:path");
const { readFileSync } = require("node:fs");
const rete = () => { throw new Error("rete vietata"); };
globalThis.fetch = rete;
require("node:net").Socket.prototype.connect = rete;
(async () => {
  const inizio = Date.now();
  const sharp = require("sharp");
  const byte = readFileSync(join(__dirname, "fixture.png"));
  const info = await sharp(byte).metadata();
  const { createWorker } = require("tesseract.js");
  const radice = join(__dirname, "node_modules");
  const worker = await createWorker("ita", 1, {
    corePath: join(radice, "tesseract.js-core"),
    langPath: join(radice, "@tesseract.js-data", "ita", "4.0.0_best_int"),
    gzip: true,
    cacheMethod: "none",
  });
  const { data } = await worker.recognize(byte);
  await worker.terminate();
  const origini = Object.keys(require.cache).filter((f) => !f.startsWith(__dirname));
  process.stdout.write(JSON.stringify({
    larghezza: info.width, altezza: info.height, testo: data.text, confidenza: Math.round(data.confidence),
    ms: Date.now() - inizio, memoriaKb: process.resourceUsage().maxRSS, fuoriDallaFunzione: origini,
  }));
})().catch((e) => { process.stderr.write(String(e && e.stack || e)); process.exit(1); });
`,
  );
  const figlio = spawnSync(process.execPath, ["prova.cjs"], {
    cwd: isolata,
    encoding: "utf8",
    timeout: MAX_MS,
    // ambiente vuoto: niente NODE_PATH e nessuna variabile del progetto raggiunge la prova
    env: { PATH: process.env.PATH ?? "", SystemRoot: process.env.SystemRoot ?? "" },
  });
  if (figlio.status !== 0) {
    errori.push(`la funzione isolata non esegue l'OCR: ${(figlio.stderr || String(figlio.error)).slice(0, 1500)}`);
  } else {
    prova = JSON.parse(figlio.stdout);
    const letto = prova.testo.toUpperCase();
    esigi(letto.includes("BORGO ANTICO") && letto.includes("2019"), "la fixture non è stata letta correttamente");
    esigi(prova.fuoriDallaFunzione.length === 0, `moduli caricati fuori dalla funzione: ${prova.fuoriDallaFunzione}`);
    esigi(prova.memoriaKb <= MAX_MEMORIA_KB, `memoria di picco ${prova.memoriaKb} KB oltre il limite`);
    delete prova.testo;
  }
} finally {
  rmSync(isolata, { recursive: true, force: true });
}

const rapporto = {
  piattaforma: `${process.platform}-${process.arch}`,
  node: process.versions.node,
  file: interni.length,
  megabyteScompattati: Math.round((byteTotali / 1024 / 1024) * 10) / 10,
  componenti,
  prova,
  errori,
};
if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify(rapporto, null, 2));
console.log(JSON.stringify(rapporto, null, 2));
process.exit(errori.length ? 1 : 0);
