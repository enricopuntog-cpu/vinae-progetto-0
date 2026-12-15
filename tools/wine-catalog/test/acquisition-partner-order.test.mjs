// WI-DATA-03 / WI-PARTNER-RELEASE-01 — consegne dei produttori: il CLI porta la consegna alla PORTA del database, che decide l'ordine.
// Solo dati SINTETICI; il database è simulato (la prova della decisione sul database vero sono la griglia `supabase/tests/wi021b_*.sql`
// e `test/pg-partner.mjs`: qui si prova il cablaggio — quale porta si chiama, con quali argomenti, con quale ruolo, che cosa succede a un rifiuto).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from '../acquisition/cli.mjs';
import { deliveryContentDigest, deliveryRefusalFrom, DeliveryRefused, validCatalogDate } from '../acquisition/delivery-order.mjs';

const NOW = Date.UTC(2026, 11, 14, 10, 0, 0);
const COLUMNS = ['record_ref', 'producer_name', 'wine_name', 'vintage_year', 'volume_ml', 'alcohol_pct'];
const LICENSE = 'Liberatoria di prova (sintetica)';
const ATTRIBUTION = 'Dati forniti dalla Cantina Sintetica';
const RELEASE = Buffer.from('documento sintetico di liberatoria');
const PROFILE = {
  code: 'PARTNER-SINT', name: 'Cantina Sintetica', producer_names: ['Cantina Sintetica'], license: LICENSE, attribution: ATTRIBUTION,
  authorized_columns: COLUMNS,
  release: { document: 'liberatoria.txt', sha256: createHash('sha256').update(RELEASE).digest('hex'), signed_on: '2026-12-01', approved_by: 'approvatore di prova', approved_on: '2026-12-02' },
};
const row = (ref, alc, wine = 'Vino Sintetico') => ({ record_ref: ref, producer_name: 'Cantina Sintetica', wine_name: wine, vintage_year: '2021', volume_ml: '750', alcohol_pct: alc });
const writeColumns = [...COLUMNS];
const csv = (rows) => `${[writeColumns.join(';'), ...rows.map((r) => writeColumns.map((c) => r[c] ?? '').join(';'))].join('\r\n')}\r\n`;

/** Database simulato: un solo tentativo in corso per fonte, «skipped» se la consegna è già la corrente, ritiri solo se completa. */
function benchDb() {
  const state = { runs: [], records: new Map(), running: null, failed: 0, calls: [], refuse: null, roles: [] };
  let n = 0;
  return Object.assign(state, {
    async query(text, params = []) {
      state.calls.push({ text, params });
      if (text.includes('auth.users')) return { rows: [{ real_users: 0 }] };
      if (text.includes('from catalog.sources')) return { rows: [{ authorization_status: 'authorized', license: LICENSE, attribution_text: ATTRIBUTION }] };
      if (text.includes('begin_import_run')) {
        const [, identity, , , , takeover] = params;
        if (state.running && !takeover) throw new Error('catalog: import già in corso per la fonte');
        const latest = state.runs.at(-1);
        if (latest?.identity === identity) return { rows: [{ r: { mode: 'skipped', run_id: latest.run_id, of_run: latest.run_id } }] };
        n += 1;
        state.running = { run_id: '00000000-0000-4000-8000-' + String(n).padStart(12, '0'), identity, stage: [] };
        return { rows: [{ r: { mode: 'import', run_id: state.running.run_id, attempt_no: 1 } }] };
      }
      if (text.includes('stage_source_records')) {
        const batch = JSON.parse(params[1]);
        state.running.stage.push(...batch);
        return { rows: [{ r: { received: batch.length } }] };
      }
      if (text.includes('partner_import_finish') && state.refuse) {
        throw Object.assign(new Error('catalog: consegna rifiutata: ordine delle consegne'), { errno: 'VD001', detail: JSON.stringify(state.refuse) });
      }
      if (text.includes('finish_import_run') || text.includes('partner_import_finish')) {
        const summary = JSON.parse(params[2]);
        const seen = new Set();
        for (const s of state.running.stage) {
          seen.add(s.external_id);
          const r = state.records.get(s.external_id);
          if (!r) state.records.set(s.external_id, { hash: s.content_hash, old: new Set(), removed: false, alc: s.payload.attributes?.alcohol_pct });
          else { if (r.hash !== s.content_hash) { r.old.add(r.hash); r.hash = s.content_hash; r.alc = s.payload.attributes?.alcohol_pct; } r.removed = false; }
        }
        if (summary.coverage === 'complete') for (const [id, r] of state.records) if (!seen.has(id)) r.removed = true;
        state.runs.push({ run_id: state.running.run_id, identity: state.running.identity, counts: summary, door: text.includes('partner_import_finish') ? 'partner' : 'generic' });
        state.running = null;
        return { rows: [{ r: {} }] };
      }
      if (text.includes('fail_import_run')) { state.running = null; state.failed += 1; state.lastFailure = params[1]; }
      if (text.includes('partner_delivery_restore_authorize')) return { rows: [{ id: '4242' }] };
      if (text.includes('partner_import_authorize') || text.includes('partner_import_revoke')) return { rows: [{ id: '4343' }] };
      return { rows: [{ r: {} }] };
    },
    async close() {},
  });
}

const world = async (fn) => {
  const dir = mkdtempSync(join(tmpdir(), 'vinea-order-'));
  writeFileSync(join(dir, 'liberatoria.txt'), RELEASE);
  writeFileSync(join(dir, 'profilo.json'), JSON.stringify({ ...PROFILE, authorized_columns: [...COLUMNS, 'non_vintage'] }));
  const db = benchDb();
  const deps = { now: () => NOW, env: { VINEA_STAGING_DB_URL: 'postgres://postgres:x@127.0.0.1:5/db' }, connectAdmin: async () => db, connectLocal: async (_url, opts) => { db.roles.push(opts?.role); return db; } };
  let files = 0;
  const fetch = async (rows, { date, complete = false } = {}) => {
    const file = join(dir, 'consegna-' + (++files) + '.csv');
    writeFileSync(file, csv(rows));
    const r = await runCli(['fetch', 'partner', '--file', file, '--profile', join(dir, 'profilo.json'), '--root', join(dir, 'privato'),
      ...(date ? ['--catalog-date', date] : []), ...(complete ? ['--complete'] : [])], deps);
    assert.equal(r.code, 0, JSON.stringify(r.body));
    return r.body.snapshot;
  };
  const stage = (snapshot, ...extra) => runCli(['stage', snapshot, ...extra], deps);
  const applied = async (rows, opts) => {
    const snap = await fetch(rows, opts);
    const r = await stage(snap);
    assert.equal(r.code, 0, JSON.stringify(r.body));
    return snap;
  };
  try {
    return await fn({ dir, db, deps, fetch, stage, applied });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test('una consegna Partner si chiude dalla porta del database e porta la data del catalogo; il caricatore non chiama finish_import_run', () => world(async ({ db, applied }) => {
  await applied([row('R1', '13,5')], { date: '2026-12-01' });
  const closing = db.calls.filter((c) => c.text.includes('finish_import_run') || c.text.includes('partner_import_finish'));
  assert.equal(closing.length, 1);
  assert.match(closing[0].text, /catalog\.partner_import_finish\(/);
  assert.doesNotMatch(closing[0].text, /catalog\.finish_import_run\(/);
  assert.equal(JSON.parse(closing[0].params[2]).partner_catalog_date, '2026-12-01');
  assert.equal(db.runs[0].door, 'partner');
  assert.deepEqual(db.roles, ['catalog_loader']);
  // il riepilogo non dichiara nessuno storico: lo scrive la porta
  assert.equal('partner_delivery' in JSON.parse(closing[0].params[2]), false);
}));

test('senza data del catalogo il riepilogo non porta la chiave (la porta la tratta come assente)', () => world(async ({ db, applied }) => {
  await applied([row('R1', '13')]);
  assert.equal('partner_catalog_date' in JSON.parse(db.calls.find((c) => c.text.includes('partner_import_finish')).params[2]), false);
}));

test('rifiuto del database (VD001): esito ordine_consegne con il dettaglio, tentativo chiuso failed, nessuna scrittura di record', () => world(async ({ db, fetch, stage, applied }) => {
  await applied([row('R1', '13')], { date: '2026-12-01' });
  db.refuse = { cause: ['data_catalogo_precedente', 'contenuto_gia_superato'], consegna_corrente: { id: 'x', data_catalogo: '2026-12-01' }, per_procedere: 'restore' };
  const r = await stage(await fetch([row('R1', '14')], { date: '2026-11-01' }));
  assert.equal(r.code, 2, JSON.stringify(r.body));
  assert.equal(r.body.motivo, 'ordine_consegne');
  assert.deepEqual(r.body.cause, ['data_catalogo_precedente', 'contenuto_gia_superato']);
  assert.equal(db.failed, 1);
  assert.equal(db.lastFailure, 'rifiutata: ordine delle consegne');
  assert.equal(db.records.get('R1').alc, 13);
  assert.equal(db.runs.length, 1);
}));

test('un errore del database diverso da VD001 non diventa un esito di ordine', () => world(async ({ db, fetch, stage, applied }) => {
  await applied([row('R1', '13')], { date: '2026-12-01' });
  const snap = await fetch([row('R1', '14')], { date: '2026-12-02' });
  const orig = db.query.bind(db);
  db.query = async (text, params) => { if (text.includes('partner_import_finish')) throw Object.assign(new Error('catalog: importazione tecnica non autorizzata'), { errno: '42501' }); return orig(text, params); };
  const r = await stage(snap);
  assert.equal(r.code, 1, JSON.stringify(r.body));
  assert.match(r.body.codice, /importazione tecnica non autorizzata/);
  assert.equal(db.failed, 1);
}));

test('l\'import ordinario non accetta conferme: --confirm-over e --reason sono rifiutati prima di toccare il database', () => world(async ({ db, fetch, stage }) => {
  const a = await fetch([row('R1', '13')], { date: '2026-12-01' });
  const before = db.calls.length;
  for (const extra of [['--confirm-over', 'x'], ['--reason', 'motivo'], ['--confirm-over', 'x', '--reason', 'motivo']]) {
    const r = await stage(a, ...extra);
    assert.equal(r.code, 2, JSON.stringify(r.body));
    assert.equal(r.body.motivo, 'ordine_consegne');
    assert.deepEqual(r.body.cause, ['conferma_fuori_dal_percorso_ordinario']);
  }
  assert.equal(db.calls.length, before);
}));

test('restore: ruolo curatore, impronta di contenuto della consegna da applicare, id della consegna corrente, motivo ed esecutore; nessuno staging', () => world(async ({ db, fetch, deps }) => {
  const a = await fetch([row('R1', '13')], { date: '2026-11-01' });
  const miss = await runCli(['restore', a, '--confirm-over', '11111111-1111-4111-8111-111111111111', '--reason', 'solo motivo'], deps);
  assert.equal(miss.code, 2);
  assert.match(miss.body.motivo, /--actor/);
  const r = await runCli(['restore', a, '--confirm-over', '11111111-1111-4111-8111-111111111111', '--reason', 'il produttore chiede il catalogo di novembre', '--actor', 'curatore di prova'], deps);
  assert.equal(r.code, 0, JSON.stringify(r.body));
  assert.equal(r.body.esito, 'ripristino_autorizzato');
  assert.equal(r.body.scritture_staging, 0);
  const call = db.calls.find((c) => c.text.includes('partner_delivery_restore_authorize'));
  assert.deepEqual(db.roles, ['catalog_curator']);
  assert.equal(call.params[0], 'PARTNER-SINT');
  assert.equal(call.params[1], '11111111-1111-4111-8111-111111111111');
  assert.match(call.params[2], /^[0-9a-f]{64}$/);
  assert.equal(r.body.content_sha256, call.params[2]);
  assert.equal(call.params[3], 'il produttore chiede il catalogo di novembre');
  assert.equal(call.params[4], 'curatore di prova');
  assert.equal(db.calls.some((c) => c.text.includes('begin_import_run') || c.text.includes('stage_source_records')), false);
}));

test('restore: URL del database solo da ambiente; uno snapshot inesistente non apre nessuna connessione', () => world(async ({ dir, deps, fetch }) => {
  const a = await fetch([row('R1', '13')], { date: '2026-11-01' });
  const args = ['--confirm-over', 'x', '--reason', 'motivo sufficiente', '--actor', 'curatore'];
  const viaArgs = await runCli(['restore', a, ...args, '--db-url', 'postgres://x'], deps);
  assert.equal(viaArgs.code, 2);
  assert.match(viaArgs.body.motivo, /VINEA_STAGING_DB_URL/);
  const notPartner = await runCli(['restore', join(dir, 'inesistente'), ...args], deps);
  assert.notEqual(notPartner.code, 0);
}));

test('import-authorize e import-revoke: ruolo curatore, solo fonti Partner, motivo ed esecutore obbligatori, scadenza valida', () => world(async ({ db, deps }) => {
  const base = ['import-authorize', 'PARTNER-SINT', '--until', '2027-01-31T00:00:00Z', '--reason', 'primo giro di prova sintetico', '--actor', 'curatore di prova'];
  const ok = await runCli(base, deps);
  assert.equal(ok.code, 0, JSON.stringify(ok.body));
  assert.equal(ok.body.esito, 'import_autorizzato');
  assert.deepEqual(db.roles, ['catalog_curator']);
  const call = db.calls.find((c) => c.text.includes('partner_import_authorize'));
  assert.deepEqual(call.params, ['PARTNER-SINT', '2027-01-31T00:00:00.000Z', 'primo giro di prova sintetico', 'curatore di prova']);
  for (const bad of [['import-authorize', 'LIVEX-LWIN7', '--until', '2027-01-31', '--reason', 'motivo sufficiente', '--actor', 'x'],
                     ['import-authorize', 'PARTNER-SINT', '--until', 'non-una-data', '--reason', 'motivo sufficiente', '--actor', 'x'],
                     ['import-authorize', 'PARTNER-SINT', '--until', '2027-01-31', '--actor', 'x'],
                     ['import-revoke', 'PARTNER-SINT', '--reason', 'motivo sufficiente']]) {
    const r = await runCli(bad, deps);
    assert.equal(r.code, 2, JSON.stringify(bad));
  }
  const rev = await runCli(['import-revoke', 'PARTNER-SINT', '--reason', 'sospensione per verifica', '--actor', 'curatore di prova'], deps);
  assert.equal(rev.code, 0, JSON.stringify(rev.body));
  assert.equal(rev.body.esito, 'import_revocato');
}));

test('impronta di contenuto: indipendente dall\'ordine, dai byte del file e identica a quella ricalcolata dal database', () => {
  const h = (x) => createHash('md5').update(x).digest('hex') + createHash('md5').update(x + 'x').digest('hex');
  const rows = ['A1', 'A2', 'A3', 'A4', 'A5'].map((id) => ({ external_id: id, content_hash: h(id + ':1') }));
  // valore ricalcolato dal DATABASE nella griglia wi021b (caso 4) sulla stessa consegna sintetica
  assert.equal(deliveryContentDigest(rows), '6ba39eeaab74f0b18233f1ca2be288742b8aab6ccc09119ca6449659e31aa3a4');
  assert.equal(deliveryContentDigest([...rows].reverse()), deliveryContentDigest(rows));
  assert.notEqual(deliveryContentDigest(rows.slice(1)), deliveryContentDigest(rows));
  // ordine in byte UTF-8, non in unità UTF-16 (differiscono fra U+FFFF e i caratteri fuori dal piano base)
  const emoji = { external_id: '\u{1F377}', content_hash: 'a'.repeat(64) };
  const bmp = { external_id: '\uFF21', content_hash: 'b'.repeat(64) };
  assert.equal(deliveryContentDigest([emoji, bmp]), deliveryContentDigest([bmp, emoji]));
  assert.equal(deliveryContentDigest([emoji, bmp]),
    createHash('sha256').update([bmp, emoji].map((r) => r.external_id + ':' + r.content_hash).join('\n')).digest('hex'));
});

test('deliveryRefusalFrom traduce solo VD001; il dettaglio illeggibile resta un rifiuto, mai un successo', () => {
  assert.equal(deliveryRefusalFrom(new Error('altro')), null);
  assert.equal(deliveryRefusalFrom({ errno: '42501' }), null);
  const e = deliveryRefusalFrom({ errno: 'VD001', detail: '{"cause":["x"]}' });
  assert.ok(e instanceof DeliveryRefused);
  assert.deepEqual(e.detail.cause, ['x']);
  assert.deepEqual(deliveryRefusalFrom({ errno: 'VD001', detail: 'non json' }).detail.cause, ['rifiuto_non_leggibile']);
  assert.equal(e.ledger, 'rifiutata: ordine delle consegne');
});

test('reimportazione identica o stesso contenuto risalvato con la stessa data: nessuna decisione richiesta', () => world(async ({ db, fetch, stage, applied }) => {
  const a = await applied([row('R1', '13,5')], { date: '2026-12-01' });
  const same = await stage(a);
  assert.equal(same.body.mode, 'skipped', JSON.stringify(same.body));
  const resaved = await fetch([row('R1', '13.5')], { date: '2026-12-01' });
  assert.equal((await stage(resaved)).code, 0);
  assert.equal(db.records.get('R1').alc, 13.5);
}));

test('consegna completa: ritira per assenza solo con copertura dichiarata completa; una parziale non ritira', () => world(async ({ db, applied }) => {
  await applied([row('R1', '13'), row('R2', '12', 'Secondo Vino')], { date: '2026-11-01' });
  await applied([row('R3', '14', 'Terzo Vino')], { date: '2026-12-01' });
  assert.equal(db.records.get('R1').removed, false, 'una consegna parziale non ritira');
  await applied([row('R1', '13'), row('R3', '14', 'Terzo Vino')], { date: '2026-12-05', complete: true });
  assert.equal(db.records.get('R2').removed, true);
}));

test('codice riga ripetuto con valori diversi: gradazione e vitigni non entrano da nessuna delle due righe', () => world(async ({ db, applied }) => {
  await applied([row('R1', '14'), { ...row('R1', '15'), volume_ml: '1500' }, row('R2', '12', 'Secondo Vino')], { date: '2026-12-01' });
  assert.equal(db.records.get('R1').alc, undefined);
  assert.equal(db.records.get('R2').alc, 12);
}));

test('annata illeggibile con cifre e «non millesimato»: la gradazione non entra; la sigla NV resta valida', () => world(async ({ db, applied }) => {
  writeColumns.push('non_vintage');
  try {
    await applied([{ ...row('R1', '13'), vintage_year: '2019/2020', non_vintage: 'si' }, { ...row('R2', '12', 'Secondo Vino'), vintage_year: 'NV', non_vintage: 'si' }], { date: '2026-12-01' });
  } finally {
    writeColumns.pop();
  }
  assert.equal(db.records.get('R1').alc, undefined);
  assert.equal(db.records.get('R2').alc, 12);
}));

test('data del catalogo non valida o nel futuro: rifiutata all\'acquisizione', () => world(async ({ dir, deps }) => {
  writeFileSync(join(dir, 'x.csv'), csv([row('R1', '13')]));
  const argv = ['fetch', 'partner', '--file', join(dir, 'x.csv'), '--profile', join(dir, 'profilo.json'), '--root', join(dir, 'privato'), '--catalog-date'];
  for (const bad of ['14/12/2026', '2026-02-30', '2027-01-01', 'ieri']) {
    const r = await runCli([...argv, bad], deps);
    assert.equal(r.code, 2, `${bad}: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.motivo, 'bad_catalog_date');
  }
}));

test('interruzione: un tentativo rimasto aperto ferma il comando; --takeover lo riprende con la porta esistente', () => world(async ({ db, fetch, stage }) => {
  const a = await fetch([row('R1', '13')], { date: '2026-12-01' });
  db.running = { run_id: 'interrotto', identity: 'x', stage: [] };
  const blocked = await stage(a);
  assert.equal(blocked.code, 1, JSON.stringify(blocked.body));
  assert.match(blocked.body.codice, /import già in corso/);
  assert.equal(db.calls.filter((c) => c.text.includes('begin_import_run')).at(-1).params[5], false);
  const resumed = await stage(a, '--takeover');
  assert.equal(resumed.code, 0, JSON.stringify(resumed.body));
  assert.equal(db.calls.filter((c) => c.text.includes('begin_import_run')).at(-1).params[5], true);
}));
