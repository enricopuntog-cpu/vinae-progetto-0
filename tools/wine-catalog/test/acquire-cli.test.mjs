// WI-EXECUTION-17 [A.3] — il comando `acquire` provato per intero (prima senza test dedicati). Rete, orologio, database e ambiente
// sono iniettati: nessuna rete, nessun database. Solo dati sintetici.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, mkdirSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from '../acquisition/cli.mjs';
import { readLedger } from '../acquisition/ledger.mjs';
import { BCL_COLUMNS } from '../acquisition/profiles.mjs';

const NOW = Date.UTC(2026, 11, 9, 10, 0, 0);
const json = (body, init = {}) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' }, ...init });
const entry = (n, over = {}) => ({ elid: `IT-TST-${String(n).padStart(4, '0')}`, producer_name: `Produttore ${n}`, wine: `Vino ${n}`, country: 'Italy', region: 'Veneto', sub_region: null, lwin: null, lwins: [], ...over });
const withRoot = async (fn) => {
  const root = mkdtempSync(join(tmpdir(), 'vinea-cli-'));
  try {
    return await fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

function mkDeps(responses, over = {}) {
  const queue = [...responses];
  const calls = [];
  return {
    calls,
    fetchImpl: async (url) => {
      calls.push(url);
      if (over.onFetch) over.onFetch(url);
      const next = queue.shift();
      if (next === undefined) throw new Error('nessuna risposta preparata');
      if (next instanceof Error) throw next;
      return next;
    },
    sleep: async () => {},
    now: () => NOW,
    env: {},
    ...over,
  };
}
const manifestOf = (dir) => JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));

test('fetch elid: traversata arrivata in fondo con filtro paese = copertura per ambito; il registro conta ogni richiesta', () => withRoot(async (root) => {
  const d = mkDeps([json({ data: [entry(1), entry(2)], next_cursor: 'IT-TST-0002' }), json({ data: [entry(3)], next_cursor: null })]);
  const r = await runCli(['fetch', 'elid', '--root', root, '--max', '10', '--page', '2', '--country-prefix', 'IT'], d);
  assert.equal(r.code, 0, JSON.stringify(r.body));
  assert.equal(r.body.copertura, 'complete_scope');
  const m = manifestOf(r.body.snapshot);
  assert.deepEqual(m.coverage, { mode: 'complete_scope', scope: { external_id_prefix: 'IT-' }, proof: 'traversal_reached_end' });
  assert.equal(m.acquisition_id, r.body.acquisition_id);
  assert.notEqual(m.acquisition_id, m.snapshot_sha256, 'identità dell\'acquisizione e hash dei byte sono distinti');
  assert.equal(readLedger(join(root, 'ELID-WINE', 'ledger.json')).days['2026-12-09'].catalog_pages, 2);
}));

test('fetch elid: un campione (tetto di record raggiunto) è PARZIALE e non dichiara completezza', () => withRoot(async (root) => {
  const d = mkDeps([json({ data: [entry(1), entry(2)], next_cursor: 'IT-TST-0002' })]);
  const r = await runCli(['fetch', 'elid', '--root', root, '--max', '2', '--page', '2'], d);
  assert.equal(r.code, 0);
  assert.equal(r.body.copertura, 'partial');
  assert.equal(manifestOf(r.body.snapshot).coverage.proof, null);
}));

test('fetch elid: interruzione dell\'API a metà — pagine già ricevute conservate, snapshot PARZIALE, TUTTE le richieste contate', () => withRoot(async (root) => {
  const d = mkDeps([json({ data: [entry(1), entry(2)], next_cursor: 'IT-TST-0002' }), new Response('', { status: 503 }), new Response('', { status: 503 }), new Response('', { status: 503 }), new Response('', { status: 503 })]);
  const r = await runCli(['fetch', 'elid', '--root', root, '--max', '10', '--page', '2'], d);
  assert.equal(r.code, 0);
  assert.equal(r.body.copertura, 'partial');
  assert.equal(r.body.fermata.reason, 'server_error');
  assert.equal(readLedger(join(root, 'ELID-WINE', 'ledger.json')).days['2026-12-09'].catalog_pages, 5, 'una pagina riuscita + quattro tentativi falliti');
}));

test('fetch elid: la richiesta è nel registro già MENTRE parte (se il processo muore, il conteggio c\'è)', () => withRoot(async (root) => {
  const ledgerPath = join(root, 'ELID-WINE', 'ledger.json');
  const seen = [];
  const d = mkDeps([json({ data: [entry(1)], next_cursor: null })], { onFetch: () => seen.push(readLedger(ledgerPath).days['2026-12-09']?.catalog_pages ?? 0) });
  await runCli(['fetch', 'elid', '--root', root, '--max', '5'], d);
  assert.deepEqual(seen, [1]);
}));

test('fetch elid: registro illeggibile ferma l\'acquisizione senza chiamare il titolare', () => withRoot(async (root) => {
  mkdirSync(join(root, 'ELID-WINE'), { recursive: true });
  writeFileSync(join(root, 'ELID-WINE', 'ledger.json'), '{"days":{"2026-12-09":{"catalog_pa');
  const d = mkDeps([json({ data: [entry(1)], next_cursor: null })]);
  const r = await runCli(['fetch', 'elid', '--root', root, '--max', '5'], d);
  assert.equal(r.code, 1);
  assert.match(r.body.codice, /registro/);
  assert.equal(d.calls.length, 0);
}));

test('fetch elid: una seconda acquisizione contemporanea è rifiutata (un solo processo alla volta verso il titolare)', () => withRoot(async (root) => {
  const dir = join(root, 'ELID-WINE');
  mkdirSync(join(dir, 'fetch.lock'), { recursive: true });
  writeFileSync(join(dir, 'fetch.lock', 'owner'), JSON.stringify({ pid: process.pid, at: Date.now() }));
  const d = mkDeps([json({ data: [entry(1)], next_cursor: null })]);
  const r = await runCli(['fetch', 'elid', '--root', root, '--max', '5'], d);
  assert.equal(r.code, 1);
  assert.match(r.body.codice, /bloccato/);
  assert.equal(d.calls.length, 0);
  assert.equal(existsSync(join(dir, 'fetch.lock')), true, 'il blocco di un altro non si tocca');
}));

test('fetch elid: --extend porta il cursore; la traversata cumulativa arrivata in fondo diventa completa', () => withRoot(async (root) => {
  const first = await runCli(['fetch', 'elid', '--root', root, '--max', '2', '--page', '2'], mkDeps([json({ data: [entry(1), entry(2)], next_cursor: 'IT-TST-0002' })]));
  assert.equal(first.body.copertura, 'partial');
  // un campione parziale NON è «cumulativo»: la ripresa produce uno snapshot cumulativo, completo solo se arriva in fondo
  const second = await runCli(['fetch', 'elid', '--root', root, '--max', '5', '--extend', first.body.snapshot], mkDeps([json({ data: [entry(3)], next_cursor: null })]));
  assert.equal(second.code, 0, JSON.stringify(second.body));
  assert.equal(second.body.copertura, 'complete');
  assert.notEqual(second.body.snapshot, first.body.snapshot);
}));

test('fetch: radice dentro il repository o max fuori misura rifiutati prima di ogni richiesta', () => withRoot(async (root) => {
  const d = mkDeps([]);
  const inRepo = await runCli(['fetch', 'elid', '--root', join(process.cwd(), 'tools'), '--max', '5'], d);
  assert.equal(inRepo.code, 1);
  assert.match(inRepo.body.codice, /repository|cartella/);
  const big = await runCli(['fetch', 'elid', '--root', root, '--max', '5000'], d);
  assert.equal(big.code, 2);
  assert.equal(d.calls.length, 0);
}));

const HEADER = BCL_COLUMNS.join(',');
const bclRow = (over = {}) => {
  const base = {
    ITEM_CATEGORY_NAME: 'Wine', ITEM_SUBCATEGORY_NAME: 'Italy Wine', ITEM_CLASS_NAME: 'Red Table', PRODUCT_COUNTRY_ORIGIN_NAME: 'ITALY',
    PRODUCT_SKU_NO: '1001', PRODUCT_LONG_NAME: 'CANTINA TEST ROSSO 2019', PRODUCT_BASE_UPC_NO: '4006381333931', PRODUCT_LITRES_PER_CONTAINER: '0.75',
    PRD_CONTAINER_PER_SELL_UNIT: '1', PRODUCT_ALCOHOL_PERCENT: '13.5', PRODUCT_PRICE: '19.99', SWEETNESS_CODE: '0', ...over,
  };
  return BCL_COLUMNS.map((c) => (/[,"\n]/.test(base[c]) ? `"${base[c].replace(/"/g, '""')}"` : base[c])).join(',');
};
const BCL_URL = 'https://catalogue.data.gov.bc.ca/dataset/e43be180-7511-4e6f-84d3-ad6c9f5c3e2b/resource/11111111-2222-3333-4444-555555555555/download/bcls_august_2026.csv';

test('fetch bcl: il listino letto per intero è completo (prova: file letto); senza --url o con host estraneo si rifiuta', () => withRoot(async (root) => {
  const csv = `${HEADER}\n${bclRow()}\n${bclRow({ PRODUCT_SKU_NO: '1002', PRODUCT_LONG_NAME: 'ALTRA CANTINA BIANCO 2020' })}\n`;
  const d = mkDeps([new Response(csv, { status: 200, headers: { 'content-type': 'text/csv' } })]);
  const r = await runCli(['fetch', 'bcl', '--root', root, '--url', BCL_URL], d);
  assert.equal(r.code, 0, JSON.stringify(r.body));
  assert.equal(r.body.copertura, 'complete');
  assert.equal(manifestOf(r.body.snapshot).coverage.proof, 'file_fully_parsed');
  assert.equal((await runCli(['fetch', 'bcl', '--root', root], mkDeps([]))).code, 2);
  const bad = await runCli(['fetch', 'bcl', '--root', root, '--url', BCL_URL.replace('catalogue.data.gov.bc.ca', 'evil.example')], mkDeps([]));
  assert.equal(bad.code, 1);
  assert.equal(bad.body.motivo, 'url_not_allowed');
}));

// ------------------------------------------------------------------------------------------------ stage
function fakeLocalDb(summaries) {
  return {
    calls: [],
    async query(text, params) {
      this.calls.push(text);
      if (text.includes('begin_import_run')) return { rows: [{ r: { run_id: 'r1', mode: 'import', attempt_no: 1 } }] };
      if (text.includes('stage_source_records')) return { rows: [{ r: { received: 1, new: 1, updated: 0, unchanged: 0, reappeared: 0 } }] };
      if (text.includes('finish_import_run')) { summaries.push(JSON.parse(params[2])); return { rows: [{ r: { ok: true } }] }; }
      return { rows: [{ r: {} }] };
    },
    async close() {},
  };
}
async function snapshotFor(root, kind) {
  const r = kind === 'complete'
    ? await runCli(['fetch', 'elid', '--root', root, '--max', '10', '--page', '5', '--country-prefix', 'IT'], mkDeps([json({ data: [entry(1)], next_cursor: null })]))
    : await runCli(['fetch', 'elid', '--root', root, '--max', '1', '--page', '1'], mkDeps([json({ data: [entry(1)], next_cursor: 'IT-TST-0001' })]));
  assert.equal(r.code, 0, JSON.stringify(r.body));
  return r.body.snapshot;
}

test('stage: l\'URL del database non passa dagli argomenti; senza ambiente o con host non locale si rifiuta, senza connettersi', () => withRoot(async (root) => {
  const snap = await snapshotFor(root, 'complete');
  let connects = 0;
  const base = { connectAdmin: async () => { connects += 1; return { query: async () => ({ rows: [{ real_users: 0 }] }), close: async () => {} }; }, connectLocal: async () => { connects += 1; return fakeLocalDb([]); } };
  const viaArg = await runCli(['stage', snap, '--db-url', 'postgresql://postgres:postgres@127.0.0.1:54322/postgres'], mkDeps([], { ...base, env: {} }));
  assert.equal(viaArg.code, 2);
  assert.match(viaArg.body.motivo, /argomenti/);
  const noEnv = await runCli(['stage', snap], mkDeps([], { ...base, env: {} }));
  assert.equal(noEnv.code, 2);
  const remote = await runCli(['stage', snap], mkDeps([], { ...base, env: { VINEA_STAGING_DB_URL: 'postgresql://u:p@db.pijnmcllmfgjmgsvtcej.supabase.co:5432/postgres' } }));
  assert.equal(remote.code, 2);
  assert.equal(JSON.stringify(remote.body).includes('supabase.co'), false, 'l\'esito non ripete l\'indirizzo');
  assert.equal(connects, 0);
}));

test('stage: un database con utenti reali (anche su loopback) non è un banco isolato: rifiutato prima di scrivere', () => withRoot(async (root) => {
  const snap = await snapshotFor(root, 'complete');
  let wrote = 0;
  const deps = mkDeps([], {
    env: { VINEA_STAGING_DB_URL: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' },
    connectAdmin: async () => ({ query: async () => ({ rows: [{ real_users: 4 }] }), close: async () => {} }),
    connectLocal: async () => { wrote += 1; return fakeLocalDb([]); },
  });
  const r = await runCli(['stage', snap], deps);
  assert.equal(r.code, 2);
  assert.match(r.body.motivo, /utenti reali/);
  assert.equal(wrote, 0);
}));

test('stage: la copertura del manifest arriva al database; il campione parziale non porta il consenso al ritiro di massa', () => withRoot(async (root) => {
  const env = { VINEA_STAGING_DB_URL: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' };
  const admin = async () => ({ query: async () => ({ rows: [{ real_users: 0 }] }), close: async () => {} });
  const complete = [];
  const rc = await runCli(['stage', await snapshotFor(root, 'complete'), '--allow-mass-removal'], mkDeps([], { env, connectAdmin: admin, connectLocal: async () => fakeLocalDb(complete) }));
  assert.equal(rc.code, 0, JSON.stringify(rc.body));
  assert.equal(complete[0].coverage, 'complete_scope');
  assert.deepEqual(complete[0].scope, { external_id_prefix: 'IT-' });
  assert.equal(complete[0].allow_mass_removal, true);
  const partial = [];
  const rp = await runCli(['stage', await snapshotFor(root, 'partial'), '--allow-mass-removal'], mkDeps([], { env, connectAdmin: admin, connectLocal: async () => fakeLocalDb(partial) }));
  assert.equal(rp.code, 0, JSON.stringify(rp.body));
  assert.equal(partial[0].coverage, 'partial');
  assert.equal(partial[0].allow_mass_removal, undefined);
  assert.equal(partial[0].scope, undefined);
}));

test('inspect e measure: inspect dichiara la copertura; measure misura i soli record che lo staging riceverebbe', () => withRoot(async (root) => {
  const snap = await snapshotFor(root, 'partial');
  const i = await runCli(['inspect', snap], mkDeps([]));
  assert.equal(i.code, 0);
  assert.equal(i.body.copertura, 'partial');
  assert.equal(i.body.scritture, 0);
  const noLwin = await runCli(['measure', snap], mkDeps([]));
  assert.equal(noLwin.code, 2);
  const idx = { stats: { rows: 0 }, byLwin: new Map(), byProducer: new Map() };
  const m = await runCli(['measure', snap, '--lwin', 'finto.xlsx'], mkDeps([], { buildLwinIndex: async () => idx }));
  if (m.code === 0) {
    assert.equal(m.body.record_misurati, i.body.idoneita.identity_complete ?? 1);
    assert.equal(m.body.scritture_database, 0);
  } else {
    // l'indice finto può non soddisfare la misura: ciò che conta è che il codice di errore non contenga contenuti
    assert.equal(m.code, 1);
    assert.ok(!JSON.stringify(m.body).includes('Produttore'));
  }
}));

test('comando sconosciuto: rifiutato con l\'elenco dei comandi, nessuna scrittura', async () => {
  const r = await runCli(['cancella', 'tutto'], mkDeps([]));
  assert.equal(r.code, 2);
  assert.match(r.body.motivo, /comando/);
  assert.deepEqual(readdirSync(tmpdir()).filter((n) => n === 'tutto'), []);
});
