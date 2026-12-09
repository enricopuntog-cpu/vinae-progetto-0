#!/usr/bin/env node
// WI-EXECUTION-16 — acquisizione da fonti autorizzate (ELID, BC Liquor), un solo comando.
//
//   node tools/wine-catalog/acquire.mjs fetch elid --root <cartella privata> [--max 100] [--page 100] [--q IT-] [--country-prefix IT]
//   node tools/wine-catalog/acquire.mjs fetch bcl  --root <cartella privata> --url <file ufficiale .csv>
//   node tools/wine-catalog/acquire.mjs inspect <cartella snapshot>                       (dry-run: nessuna scrittura)
//   node tools/wine-catalog/acquire.mjs measure <cartella snapshot> --lwin <file LWIN locale> [--out <file privato>]   (sola lettura)
//   bun  tools/wine-catalog/acquire.mjs stage   <cartella snapshot> --db-url <locale>     (solo database locale)
//
// `fetch` scrive SOLO sul disco privato (fuori dal repository). `inspect` non scrive nulla. `stage` scrive lo staging di un
// database locale (loopback). Nessun comando promuove, pubblica o tocca Production. Uscita: una riga JSON con soli conteggi.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createSnapshot, assertPrivateRoot, verifySnapshot } from './acquisition/snapshot.mjs';
import { acquireCatalog, ELID_PARSER_VERSION, AcquisitionStop } from './acquisition/adapters/elid.mjs';
import { fetchBclCsv, BCL_PARSER_VERSION } from './acquisition/adapters/bcl.mjs';
import { ELID_PROFILE, BCL_PROFILE } from './acquisition/profiles.mjs';
import { loadSnapshot, ELID_PAGES_FILE } from './acquisition/sources.mjs';
import { stageToDatabase } from './acquisition/pipeline.mjs';
import { buildLwinIndex } from './acquisition/lwin-index.mjs';
import { measureElid, measureBcl } from './acquisition/measure.mjs';
import { ELID_SOURCE_CODE } from './acquisition/profiles.mjs';

class Exit extends Error {
  constructor(code, body) {
    super('exit');
    this.code = code;
    this.body = body;
  }
}
// «non ritorna»: lancia, e il blocco finale stampa e imposta il codice di uscita senza `process.exit` (su Windows con
// connessioni `fetch` ancora aperte `process.exit` fa fallire un'asserzione di libuv).
const out = (code, body) => {
  throw new Exit(code, body);
};
const arg = (name, fallback = null) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const [, , command, target] = process.argv;
const deps = { fetchImpl: fetch, sleep: (ms) => new Promise((r) => setTimeout(r, ms)), now: () => Date.now() };

async function fetchElid() {
  const root = assertPrivateRoot(arg('root'));
  const max = Number(arg('max', '100'));
  const page = Number(arg('page', '100'));
  const q = arg('q');
  const prefix = arg('country-prefix');
  if (!Number.isInteger(max) || max < 1 || max > ELID_PROFILE.pilot_caps.extended_max) out(2, { esito: 'rifiutato', motivo: `--max tra 1 e ${ELID_PROFILE.pilot_caps.extended_max}` });
  const dir = join(root, ELID_PROFILE.code);
  mkdirSync(dir, { recursive: true });
  const ledgerPath = join(dir, 'ledger.json');
  const ledger = existsSync(ledgerPath) ? JSON.parse(readFileSync(ledgerPath, 'utf8')) : { days: {} };
  // --extend <snapshot>: il nuovo snapshot è CUMULATIVO (pagine precedenti + nuove), perché ogni snapshot è lo stato completo
  // della fonte per il database (un record assente da uno snapshot successivo verrebbe segnato «ritirato»).
  const extend = arg('extend');
  let prior = null;
  let priorText = '';
  let priorEntries = 0;
  if (extend) {
    prior = verifySnapshot(extend);
    if (prior.manifest.source_code !== ELID_PROFILE.code || typeof prior.manifest.next_cursor !== 'string') out(2, { esito: 'rifiutato', motivo: 'lo snapshot da estendere non ha un cursore di ripresa' });
    priorText = readFileSync(join(extend, ELID_PAGES_FILE), 'utf8');
    priorEntries = priorText.split('\n').filter((l) => l.trim()).reduce((a, l) => a + (JSON.parse(l).body?.data?.length ?? 0), 0);
  }
  if (prior) {
    // la ricerca e il filtro paese sono del primo snapshot: non si mescolano pagine di ricerche diverse
    const pq = prior.manifest.origin?.query ?? null;
    const pp = prior.manifest.origin?.country_prefix ?? null;
    if ((q ?? null) !== pq || ((prefix ?? null) !== pp && prefix !== undefined && prefix !== null)) out(2, { esito: 'rifiutato', motivo: 'ricerca (--q) e filtro (--country-prefix) devono coincidere con lo snapshot da estendere' });
  }
  if (priorEntries + max > ELID_PROFILE.pilot_caps.extended_max) out(2, { esito: 'rifiutato', motivo: `il tetto del pilota è ${ELID_PROFILE.pilot_caps.extended_max} record (già ${priorEntries})` });
  const result = await acquireCatalog({ maxRecords: max, pageSize: page, q, startAfter: prior ? prior.manifest.next_cursor : arg('after'), ledger }, deps);
  writeFileSync(ledgerPath, JSON.stringify(result.ledger));
  // lo snapshot conserva ESATTAMENTE ciò che si è ricevuto; il filtro per paese si applica in lettura (dal manifest)
  const pages = result.pages;
  if (pages.length === 0) out(1, { esito: 'nessuna_pagina', fermata: result.stopped });
  const body = `${priorText}${pages.map((p) => JSON.stringify({ request: p.request, received_at: p.received_at, body: p.body, discarded_fields: p.discarded_fields })).join('\n')}\n`;
  const snap = createSnapshot({
    rootDir: root,
    profile: ELID_PROFILE,
    files: [{ name: ELID_PAGES_FILE, bytes: Buffer.from(body) }],
    retrievedAt: (prior ? prior.manifest.retrieved_at : pages[0].received_at),
    origin: { api: `${ELID_PROFILE.access.base_url}/wines`, query: q, start_after: prior ? prior.manifest.origin.start_after : arg('after'), extended_from: prior ? prior.manifest.snapshot_sha256 : null, pages: pages.length + (prior ? prior.manifest.origin.pages : 0), country_prefix: prefix ?? prior?.manifest.origin.country_prefix ?? null, requests_attempts: pages.map((p) => p.attempts) },
    parserVersion: ELID_PARSER_VERSION,
    extra: { stop: result.stopped, next_cursor: result.next_cursor, note: 'Solo catalogo (16 campi); nessuna scheda d\'annata richiesta.' },
  });
  const loaded = loadSnapshot(snap.dir);
  out(0, { esito: 'acquisito', creato: snap.created, snapshot: snap.dir, snapshot_sha256: snap.manifest.snapshot_sha256, fermata: result.stopped, parser: loaded.parsed.stats });
}

async function fetchBcl() {
  const root = assertPrivateRoot(arg('root'));
  const url = arg('url');
  if (!url) out(2, { esito: 'rifiutato', motivo: 'serve --url del file ufficiale' });
  const got = await fetchBclCsv(url, deps);
  const name = decodeURIComponent(new URL(url).pathname.split('/').pop());
  const snap = createSnapshot({
    rootDir: root,
    profile: BCL_PROFILE,
    files: [{ name, bytes: got.bytes }],
    retrievedAt: got.retrieved_at,
    origin: got.origin,
    parserVersion: BCL_PARSER_VERSION,
    extra: { dataset_notes: BCL_PROFILE.dataset_notes },
  });
  const loaded = loadSnapshot(snap.dir);
  out(0, { esito: 'acquisito', creato: snap.created, snapshot: snap.dir, snapshot_sha256: snap.manifest.snapshot_sha256, parser: loaded.parsed.stats, mese_listino: loaded.listingMonth ?? null });
}

try {
  if (command === 'fetch' && target === 'elid') await fetchElid();
  else if (command === 'fetch' && target === 'bcl') await fetchBcl();
  else if (command === 'inspect' && target) {
    const loaded = loadSnapshot(target);
    out(0, { esito: 'prova', scritture: 0, fonte: loaded.manifest.source_code, snapshot_sha256: loaded.manifest.snapshot_sha256, parser: loaded.parsed.stats,
      idoneita: loaded.prepared.eligibility, scartati_in_validazione: loaded.prepared.invalid.length, rilievi: loaded.prepared.issues });
  } else if (command === 'measure' && target) {
    const lwin = arg('lwin');
    if (!lwin) out(2, { esito: 'rifiutato', motivo: 'serve --lwin (file LWIN locale già autorizzato)' });
    const loaded = loadSnapshot(target);
    const idx = await buildLwinIndex(lwin);
    const recs = loaded.parsed.records.map((r) => r.record);
    const report = loaded.manifest.source_code === ELID_SOURCE_CODE ? measureElid(recs, idx) : measureBcl(recs, loaded.parsed.economic ?? [], idx);
    const body = { esito: 'misura', scritture_database: 0, fonte: loaded.manifest.source_code, snapshot_sha256: loaded.manifest.snapshot_sha256, lwin_file: idx.stats, parser: loaded.parsed.stats, misure: report };
    const outPath = arg('out');
    if (outPath) {
      assertPrivateRoot(join(outPath, '..'));
      writeFileSync(outPath, `${JSON.stringify(body, null, 2)}
`, { flag: 'wx' });
    }
    out(0, body);
  } else if (command === 'stage' && target) {
    const { connectLocal } = await import('./lib/db-bun.mjs');
    const url = arg('db-url');
    if (!url) out(2, { esito: 'rifiutato', motivo: 'serve --db-url (solo locale)' });
    const loaded = loadSnapshot(target);
    const db = await connectLocal(url, { role: 'catalog_loader' });
    try {
      const res = await stageToDatabase(db, { sourceCode: loaded.manifest.source_code, snapshot: { dir: target, manifest: loaded.manifest }, rows: loaded.prepared.rows, expectedRows: loaded.prepared.rows.length, allowMassRemoval: process.argv.includes('--allow-mass-removal') });
      out(0, { esito: 'staging', ...res });
    } finally {
      await db.close();
    }
  } else out(2, { esito: 'rifiutato', motivo: 'comando non riconosciuto (fetch elid|bcl, inspect, stage)' });
} catch (e) {
  let exit = e;
  if (!(e instanceof Exit)) {
    exit = e instanceof AcquisitionStop
      ? new Exit(1, { esito: 'fermata', motivo: e.reason, ...e.detail })
      : new Exit(1, { esito: 'errore', codice: String(e?.message ?? e).replace(/\s+/g, ' ').slice(0, 120) });
  }
  console.log(JSON.stringify(exit.body));
  process.exitCode = exit.code;
}
