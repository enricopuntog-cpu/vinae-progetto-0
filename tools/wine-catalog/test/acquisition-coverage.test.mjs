// WI-EXECUTION-17 [A] — copertura degli snapshot, identità dell'acquisizione, atomicità e concorrenza. Solo dati sintetici, nessuna rete.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readdirSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { COVERAGE_MODES, elidCoverage, bclCoverage, coverageForManifest, acquisitionIdentity, summaryCoverage } from '../acquisition/coverage.mjs';
import { createSnapshot, verifySnapshot } from '../acquisition/snapshot.mjs';
import { stageToDatabase } from '../acquisition/pipeline.mjs';
import { ELID_PROFILE } from '../acquisition/profiles.mjs';
import { readLedger, recordRequest, withLock } from '../acquisition/ledger.mjs';
import { assertIsolatedBench } from '../acquisition/staging-guard.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const withTmp = (fn) => {
  const root = mkdtempSync(join(tmpdir(), 'vinea-cov-'));
  const done = () => rmSync(root, { recursive: true, force: true });
  try {
    const r = fn(root);
    return r && typeof r.then === 'function' ? r.finally(done) : (done(), r);
  } catch (e) {
    done();
    throw e;
  }
};

// ------------------------------------------------------------------------------------------------------------------
test('copertura ELID: solo una traversata dall\'inizio alla fine, senza ricerca, prova la completezza', () => {
  const end = { reason: 'end_of_catalog' };
  assert.deepEqual(elidCoverage({ origin: { query: null, start_after: null }, stop: end }), { mode: 'complete', scope: null, proof: 'traversal_reached_end' });
  // con il filtro per paese lo snapshot è completo solo per quell'ambito (prefisso degli identificativi)
  assert.deepEqual(elidCoverage({ origin: { query: null, start_after: null, country_prefix: 'IT' }, stop: end }),
    { mode: 'complete_scope', scope: { external_id_prefix: 'IT-' }, proof: 'traversal_reached_end' });
  // campione (tetto di record), pagina singola, interruzione, errore dell'API, ricerca, ripresa da un cursore: NON completo
  for (const stop of [{ reason: 'max_records' }, { reason: 'daily_page_cap' }, { reason: 'network_error' }, { reason: 'rate_limited' }, { reason: 'server_error' }, { reason: 'schema_drift_no_data_array' }, null, undefined, {}]) {
    const c = elidCoverage({ origin: { query: null, start_after: null }, stop });
    assert.equal(c.mode, 'partial', JSON.stringify(stop));
    assert.equal(c.proof, null);
  }
  assert.equal(elidCoverage({ origin: { query: 'barolo', start_after: null }, stop: end }).mode, 'partial', 'una ricerca non è il catalogo');
  assert.equal(elidCoverage({ origin: { query: null, start_after: 'IT-0100' }, stop: end }).mode, 'incremental', 'dalla metà in poi: aggiornamento incrementale');
  assert.equal(elidCoverage({ origin: { query: null, start_after: null, extended_from: 'a'.repeat(64) }, stop: { reason: 'max_records' } }).mode, 'cumulative');
  assert.equal(elidCoverage({ origin: { query: null, start_after: null, extended_from: 'a'.repeat(64) }, stop: end }).mode, 'complete', 'una traversata cumulativa arrivata alla fine è completa');
});

test('copertura BC: il listino mensile letto per intero è completo; non completo se il file non è stato letto per intero', () => {
  assert.deepEqual(bclCoverage({ parsedAll: true }), { mode: 'complete', scope: null, proof: 'file_fully_parsed' });
  assert.equal(bclCoverage({ parsedAll: false }).mode, 'partial');
});

test('copertura da un manifest storico (senza il blocco) e da uno nuovo; fonte sconosciuta = parziale', () => {
  const legacy = { source_code: 'ELID-WINE', origin: { query: null, start_after: null, country_prefix: 'IT' }, stop: { reason: 'max_records' }, next_cursor: 'IT-0100' };
  assert.equal(coverageForManifest(legacy).mode, 'partial');
  assert.equal(coverageForManifest({ source_code: 'BCLIQUOR-PRICELIST' }).mode, 'complete');
  assert.equal(coverageForManifest({ source_code: 'ALTRA-FONTE' }).mode, 'partial');
  const declared = { source_code: 'ELID-WINE', coverage: { mode: 'complete_scope', scope: { external_id_prefix: 'IT-' }, proof: 'traversal_reached_end' } };
  assert.equal(coverageForManifest(declared).mode, 'complete_scope');
  // un blocco dichiarato non valido (modalità inventata, ambito mancante) non si crede: parziale
  assert.equal(coverageForManifest({ source_code: 'ELID-WINE', coverage: { mode: 'tutto' } }).mode, 'partial');
  assert.equal(coverageForManifest({ source_code: 'ELID-WINE', coverage: { mode: 'complete_scope', scope: null } }).mode, 'partial');
  assert.equal(coverageForManifest({ source_code: 'ELID-WINE', coverage: { mode: 'complete', proof: null } }).mode, 'partial', 'completo senza prova non è completo');
  assert.deepEqual([...COVERAGE_MODES].sort(), ['complete', 'complete_scope', 'cumulative', 'incremental', 'partial']);
});

test('riepilogo per il database: la copertura e le sole rimozioni documentate; l\'ambito solo se per ambito', () => {
  assert.deepEqual(summaryCoverage({ mode: 'complete', scope: null }), { coverage: 'complete' });
  assert.deepEqual(summaryCoverage({ mode: 'complete_scope', scope: { external_id_prefix: 'IT-' } }), { coverage: 'complete_scope', scope: { external_id_prefix: 'IT-' } });
  assert.deepEqual(summaryCoverage({ mode: 'partial', scope: null }, ['X-1', 'X-1', 'X-2']), { coverage: 'partial', documented_removals: ['X-1', 'X-2'] });
  assert.throws(() => summaryCoverage({ mode: 'complete_scope', scope: null }), /ambito/);
  assert.throws(() => summaryCoverage({ mode: 'inventata' }), /copertura/);
});

// ------------------------------------------------------------------------------------------------------------------
test('identità dell\'acquisizione: dipende da fonte, ambito, query, filtro, cursore, modalità, versione del parser e byte; non da data o ordine delle chiavi', () => {
  const base = { sourceCode: 'ELID-WINE', snapshotSha256: 'a'.repeat(64), parserVersion: 'elid-catalog-1', origin: { query: null, start_after: null, country_prefix: 'IT', api: 'https://elid.wine/api/v1/wines' }, coverage: { mode: 'complete_scope', scope: { external_id_prefix: 'IT-' }, proof: 'traversal_reached_end' } };
  const id = acquisitionIdentity(base);
  assert.match(id, /^[0-9a-f]{64}$/);
  assert.equal(acquisitionIdentity({ ...base, origin: { country_prefix: 'IT', api: 'https://elid.wine/api/v1/wines', start_after: null, query: null }, extraneous: 1 }), id, 'ordine delle chiavi e campi estranei non contano');
  const differs = (over) => assert.notEqual(acquisitionIdentity({ ...base, ...over }), id);
  differs({ parserVersion: 'elid-catalog-2' });
  differs({ origin: { ...base.origin, country_prefix: 'FR' } });
  differs({ origin: { ...base.origin, query: 'rosso' } });
  differs({ origin: { ...base.origin, start_after: 'IT-0100' } });
  differs({ snapshotSha256: 'b'.repeat(64) });
  differs({ sourceCode: 'BCLIQUOR-PRICELIST' });
  differs({ coverage: { mode: 'partial', scope: null, proof: null } });
  differs({ coverage: { ...base.coverage, scope: { external_id_prefix: 'FR-' } } });
});

test('snapshot: stessi byte, ambiti diversi = due acquisizioni distinte e verificabili; lo storico senza copertura si verifica ancora', () => withTmp((root) => {
  const files = [{ name: 'catalog-pages.jsonl', bytes: Buffer.from('{"body":{"data":[]}}\n') }];
  const mk = (originExtra, cov) => createSnapshot({ rootDir: root, profile: ELID_PROFILE, files, retrievedAt: '2026-12-09T10:00:00Z', origin: { query: null, start_after: null, ...originExtra }, parserVersion: 'elid-catalog-1', coverage: cov });
  const it = mk({ country_prefix: 'IT' }, { mode: 'complete_scope', scope: { external_id_prefix: 'IT-' }, proof: 'traversal_reached_end' });
  const fr = mk({ country_prefix: 'FR' }, { mode: 'complete_scope', scope: { external_id_prefix: 'FR-' }, proof: 'traversal_reached_end' });
  assert.notEqual(it.dir, fr.dir);
  assert.equal(it.manifest.snapshot_sha256, fr.manifest.snapshot_sha256, 'l\'hash dei byte originali resta uno solo');
  assert.notEqual(it.manifest.acquisition_id, fr.manifest.acquisition_id);
  assert.equal(it.created && fr.created, true);
  assert.equal(mk({ country_prefix: 'IT' }, { mode: 'complete_scope', scope: { external_id_prefix: 'IT-' }, proof: 'traversal_reached_end' }).created, false, 'idempotente');
  verifySnapshot(it.dir);
  verifySnapshot(fr.dir);
  // uno snapshot storico (nessun blocco di copertura, cartella dal solo hash dei byte) si crea e si verifica come prima
  const legacy = createSnapshot({ rootDir: root, profile: ELID_PROFILE, files: [{ name: 'catalog-pages.jsonl', bytes: Buffer.from('altro\n') }], retrievedAt: '2026-12-09T10:00:00Z', origin: {}, parserVersion: 'elid-catalog-1' });
  assert.equal(legacy.manifest.acquisition_id, undefined);
  verifySnapshot(legacy.dir);
}));

test('snapshot: la creazione concorrente dello stesso snapshot da processi diversi produce UNA sola cartella integra', async () => withTmp(async (root) => {
  const worker = join(HERE, 'helpers', 'snapshot-writer.mjs');
  const runs = await Promise.all(Array.from({ length: 6 }, () => new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [worker, root], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('close', (code) => (code === 0 ? resolve(JSON.parse(out)) : reject(new Error(`worker ${code}: ${err.slice(0, 300)}`))));
  })));
  assert.equal(runs.filter((r) => r.created).length, 1, 'uno solo ha creato lo snapshot');
  assert.equal(new Set(runs.map((r) => r.dir)).size, 1);
  const parent = dirname(runs[0].dir);
  assert.deepEqual(readdirSync(parent).filter((n) => n.includes('.tmp-')), [], 'nessuna cartella temporanea residua');
  assert.equal(readdirSync(parent).length, 1);
  verifySnapshot(runs[0].dir);
}));

// ------------------------------------------------------------------------------------------------------------------
function fakeDb(finishSummaries) {
  const calls = [];
  return {
    calls,
    async query(text, params) {
      calls.push({ text, params });
      if (text.includes('begin_import_run')) return { rows: [{ r: { run_id: 'r1', mode: 'import', attempt_no: 1 } }] };
      if (text.includes('stage_source_records')) return { rows: [{ r: { received: 1, new: 1, updated: 0, unchanged: 0, reappeared: 0 } }] };
      if (text.includes('finish_import_run')) { finishSummaries.push(JSON.parse(params[2])); return { rows: [{ r: { ok: true } }] }; }
      return { rows: [{ r: {} }] };
    },
  };
}
const SNAP = (cov, extra = {}) => ({ dir: '/x/snap1', manifest: { snapshot_sha256: 'a'.repeat(64), acquisition_id: 'c'.repeat(64), source_code: 'ELID-WINE', coverage: cov, ...extra } });
const ROWS = [{ external_id: 'IT-1', status: 'active', scope: 'wine', content_hash: 'h', payload: {}, raw: {}, eligibility: 'identity_complete' }];

test('staging: la copertura dichiarata e l\'identità dell\'acquisizione arrivano al database; senza copertura non si scrive nulla', async () => {
  const sums = [];
  const db = fakeDb(sums);
  const cov = { mode: 'complete_scope', scope: { external_id_prefix: 'IT-' }, proof: 'traversal_reached_end' };
  await stageToDatabase(db, { sourceCode: 'ELID-WINE', snapshot: SNAP(cov), coverage: cov, rows: ROWS, expectedRows: 1, allowMassRemoval: true });
  const begin = db.calls.find((c) => c.text.includes('begin_import_run'));
  assert.equal(begin.params[1], 'c'.repeat(64), 'file_sha256 = identità dell\'acquisizione, non i soli byte');
  assert.equal(sums[0].coverage, 'complete_scope');
  assert.deepEqual(sums[0].scope, { external_id_prefix: 'IT-' });
  assert.equal(sums[0].allow_mass_removal, true);

  const sums2 = [];
  const db2 = fakeDb(sums2);
  await stageToDatabase(db2, { sourceCode: 'ELID-WINE', snapshot: SNAP({ mode: 'partial', scope: null, proof: null }), coverage: { mode: 'partial', scope: null, proof: null }, rows: ROWS, expectedRows: 1, allowMassRemoval: true });
  assert.equal(sums2[0].coverage, 'partial');
  assert.equal(sums2[0].allow_mass_removal, undefined, 'il consenso al ritiro di massa non ha senso (e non viaggia) con uno snapshot non completo');

  const db3 = fakeDb([]);
  await assert.rejects(stageToDatabase(db3, { sourceCode: 'ELID-WINE', snapshot: SNAP(undefined), rows: ROWS, expectedRows: 1 }), /copertura/);
  assert.equal(db3.calls.length, 0, 'nessuna scrittura, nemmeno l\'apertura della corsa');
  await assert.rejects(stageToDatabase(db3, { sourceCode: 'ELID-WINE', snapshot: SNAP({ mode: 'complete', scope: null, proof: null }), coverage: { mode: 'complete', scope: null, proof: null }, rows: ROWS, expectedRows: 1 }), /prova/);
  assert.equal(db3.calls.length, 0);
});

test('staging: le rimozioni documentate dalla fonte viaggiano solo come elenco di identificativi', async () => {
  const sums = [];
  const db = fakeDb(sums);
  const cov = { mode: 'incremental', scope: null, proof: null };
  await stageToDatabase(db, { sourceCode: 'ELID-WINE', snapshot: SNAP(cov), coverage: cov, rows: ROWS, expectedRows: 1, documentedRemovals: ['IT-9'] });
  assert.deepEqual(sums[0].documented_removals, ['IT-9']);
});

// ------------------------------------------------------------------------------------------------------------------
test('registro delle richieste: la richiesta è contata PRIMA della chiamata, anche se la chiamata fallisce o il processo muore', () => withTmp(async (root) => {
  const path = join(root, 'ledger.json');
  const now = Date.parse('2026-12-09T10:00:00Z');
  assert.deepEqual(readLedger(path), { days: {} });
  recordRequest(path, now);
  recordRequest(path, now);
  assert.equal(readLedger(path).days['2026-12-09'].catalog_pages, 2);
  // JSON alterato o troncato: non si riparte da zero in silenzio (si ripartirebbe da un conteggio falso)
  rmSync(path);
  await import('node:fs').then((fs) => fs.writeFileSync(path, '{"days":{"2026-12-09":{"catalog_pa'));
  assert.throws(() => readLedger(path), /registro/);
}));

test('registro delle richieste: cinque processi che contano insieme non perdono nessun aggiornamento (blocco esclusivo)', async () => withTmp(async (root) => {
  const path = join(root, 'ledger.json');
  const worker = join(HERE, 'helpers', 'ledger-writer.mjs');
  await Promise.all(Array.from({ length: 5 }, () => new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [worker, path, '12'], { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => (err += d));
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`worker ${code}: ${err.slice(0, 300)}`))));
  })));
  const day = new Date().toISOString().slice(0, 10);
  assert.equal(readLedger(path).days[day].catalog_pages, 60);
  assert.equal(existsSync(`${path}.lock`), false, 'nessun blocco residuo');
  assert.deepEqual(readdirSync(root).filter((n) => n.includes('.tmp')), [], 'nessun file temporaneo residuo');
}));

test('blocco: un blocco abbandonato da un processo morto si recupera; uno vivo non si ruba', () => withTmp(async (root) => {
  const lock = join(root, 'x.lock');
  const fs = await import('node:fs');
  fs.mkdirSync(lock);
  fs.writeFileSync(join(lock, 'owner'), JSON.stringify({ pid: 2 ** 22 + 12345, at: Date.now() - 60_000 }));
  let ran = false;
  await withLock(lock, () => { ran = true; });
  assert.equal(ran, true);
  fs.mkdirSync(lock);
  fs.writeFileSync(join(lock, 'owner'), JSON.stringify({ pid: process.pid, at: Date.now() }));
  await assert.rejects(withLock(lock, () => {}, { timeoutMs: 300 }), /bloccato/);
  fs.rmSync(lock, { recursive: true });
}));

// ------------------------------------------------------------------------------------------------------------------
test('guardia del banco: rifiuta un database con utenti reali; accetta solo utenti .test', async () => {
  const mk = (rows) => ({ async query() { return { rows }; } });
  await assertIsolatedBench(mk([{ real_users: 0 }]));
  await assert.rejects(assertIsolatedBench(mk([{ real_users: 3 }])), /utenti reali/);
  await assert.rejects(assertIsolatedBench(mk([])), /banco/);
});
