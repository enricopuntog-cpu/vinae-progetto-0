// WI-DATA-03 — consegne obsolete: una consegna più vecchia non sovrascrive in silenzio una più recente. Solo dati SINTETICI;
// il database è simulato con la stessa semantica di `begin/stage/finish` (la prova sul database vero è `test/pg-partner.mjs`).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from '../acquisition/cli.mjs';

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
  const state = { runs: [], records: new Map(), running: null, failed: 0, calls: [] };
  let n = 0;
  return Object.assign(state, {
    async query(text, params = []) {
      state.calls.push({ text, params });
      if (text.includes('auth.users')) return { rows: [{ real_users: 0 }] };
      if (text.includes('source_record_events')) {
        const known = JSON.parse(params[1]).map((b) => ({ b, r: state.records.get(b.external_id) })).filter((x) => x.r);
        const back = known.filter(({ b, r }) => r.hash !== b.content_hash && r.old.has(b.content_hash));
        const returned = text.includes('removed_from_source_at') ? known.filter(({ b, r }) => r.removed && r.hash === b.content_hash) : [];
        return { rows: [{ n: back.length, ritirati: returned.length }] };
      }
      if (text.includes("counts -> 'partner_delivery'")) {
        return { rows: [...state.runs].reverse().map((r) => ({ run_id: r.run_id, delivery: r.counts.partner_delivery ?? null })) };
      }
      if (text.includes('from catalog.sources')) return { rows: [{ authorization_status: 'authorized', license: LICENSE, attribution_text: ATTRIBUTION }] };
      if (text.includes('begin_import_run')) {
        const [, identity, , , , takeover] = params;
        if (state.running && !takeover) throw new Error('catalog: import già in corso per la fonte');
        const latest = state.runs.at(-1);
        if (latest?.identity === identity) return { rows: [{ r: { mode: 'skipped', run_id: latest.run_id, of_run: latest.run_id } }] };
        n += 1;
        state.running = { run_id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, identity, stage: [] };
        return { rows: [{ r: { mode: 'import', run_id: state.running.run_id, attempt_no: 1 } }] };
      }
      if (text.includes('stage_source_records')) {
        const batch = JSON.parse(params[1]);
        state.running.stage.push(...batch);
        return { rows: [{ r: { received: batch.length } }] };
      }
      if (text.includes('finish_import_run')) {
        const summary = JSON.parse(params[2]);
        const seen = new Set();
        for (const s of state.running.stage) {
          seen.add(s.external_id);
          const r = state.records.get(s.external_id);
          if (!r) state.records.set(s.external_id, { hash: s.content_hash, old: new Set(), removed: false, alc: s.payload.attributes?.alcohol_pct });
          else { if (r.hash !== s.content_hash) { r.old.add(r.hash); r.hash = s.content_hash; r.alc = s.payload.attributes?.alcohol_pct; } r.removed = false; }
        }
        if (summary.coverage === 'complete') for (const [id, r] of state.records) if (!seen.has(id)) r.removed = true;
        state.runs.push({ run_id: state.running.run_id, identity: state.running.identity, counts: summary });
        state.running = null;
        return { rows: [{ r: {} }] };
      }
      if (text.includes('fail_import_run')) { state.running = null; state.failed += 1; }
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
  const deps = { now: () => NOW, env: { VINEA_STAGING_DB_URL: 'postgres://postgres:x@127.0.0.1:5/db' }, connectAdmin: async () => db, connectLocal: async () => db };
  let files = 0;
  const fetch = async (rows, { date, complete = false } = {}) => {
    const file = join(dir, `consegna-${++files}.csv`);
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
const refused = (r, ...causes) => {
  assert.equal(r.code, 2, JSON.stringify(r.body));
  assert.equal(r.body.motivo, 'ordine_consegne', JSON.stringify(r.body));
  for (const c of causes) assert.ok(r.body.cause.includes(c), `${c} fra ${JSON.stringify(r.body.cause)}`);
};

test('A → B → di nuovo A: rifiutata, niente cambia, e il rilancio resta rifiutato', () => world(async ({ db, fetch, stage, applied }) => {
  const a = await applied([row('R1', '13,5')], { date: '2026-11-01' });
  await applied([row('R1', '14')], { date: '2026-12-01' });
  for (let i = 0; i < 2; i++) refused(await stage(a), 'data_catalogo_precedente', 'contenuto_gia_superato', 'record_tornano_a_valori_precedenti');
  assert.equal(db.records.get('R1').alc, 14);
  assert.equal(db.runs.length, 2);
  assert.equal(db.failed, 2, 'i tentativi rifiutati restano chiusi nel registro');
  const again = await fetch([row('R1', '13,5')], { date: '2026-12-10' });
  refused(await stage(again), 'contenuto_gia_superato', 'record_tornano_a_valori_precedenti');
  assert.equal(db.records.get('R1').alc, 14);
}));

test('reimportazione identica o stesso contenuto risalvato con la stessa data: nessuna decisione richiesta', () => world(async ({ db, fetch, stage, applied }) => {
  const a = await applied([row('R1', '13,5')], { date: '2026-12-01' });
  const same = await stage(a);
  assert.equal(same.body.mode, 'skipped', JSON.stringify(same.body));
  const resaved = await fetch([row('R1', '13.5')], { date: '2026-12-01' });
  assert.equal((await stage(resaved)).code, 0);
  assert.equal(db.records.get('R1').alc, 13.5);
}));

test('aggiornamenti parziali e completi: il più recente passa, il più vecchio non ritira e non aggiunge', () => world(async ({ db, fetch, stage, applied }) => {
  await applied([row('R1', '13'), row('R2', '12', 'Secondo Vino')], { date: '2026-11-01' });
  await applied([row('R3', '14', 'Terzo Vino')], { date: '2026-12-01' });
  assert.equal(db.records.get('R1').removed, false, 'una consegna parziale non ritira');
  const oldComplete = await fetch([row('R1', '13')], { date: '2026-11-15', complete: true });
  refused(await stage(oldComplete), 'data_catalogo_precedente');
  assert.equal(db.records.get('R3').removed, false, 'un catalogo completo più vecchio non ritira ciò che è arrivato dopo');
  await applied([row('R1', '13'), row('R3', '14', 'Terzo Vino')], { date: '2026-12-05', complete: true });
  assert.equal(db.records.get('R2').removed, true);
}));

test('ordine non dimostrabile: senza data, o stessa data con contenuto diverso, serve la decisione', () => world(async ({ db, fetch, stage, applied }) => {
  await applied([row('R1', '13')]); // la prima consegna non ha nulla da scavalcare
  refused(await stage(await fetch([row('R1', '14')], { date: '2026-12-01' })), 'consegna_precedente_senza_data');
  refused(await stage(await fetch([row('R1', '14,5')])), 'data_catalogo_assente');
  assert.equal(db.records.get('R1').alc, 13);
}));

test('stessa data dichiarata e contenuto diverso: l\'ordine non è dimostrabile', () => world(async ({ db, fetch, stage, applied }) => {
  await applied([row('R1', '13')], { date: '2026-12-01' });
  refused(await stage(await fetch([row('R1', '14')], { date: '2026-12-01' })), 'stessa_data_contenuto_diverso');
  assert.equal(db.records.get('R1').alc, 13);
}));

test('data nuova ma un valore torna a una revisione superata: serve la decisione', () => world(async ({ db, fetch, stage, applied }) => {
  await applied([row('R1', '13')], { date: '2026-11-01' });
  await applied([row('R1', '14')], { date: '2026-11-20' });
  const edited = await fetch([row('R1', '13'), row('R9', '12', 'Vino Nuovo')], { date: '2026-12-01' });
  const r = await stage(edited);
  refused(r, 'record_tornano_a_valori_precedenti');
  assert.equal(r.body.record_che_tornano_indietro, 1);
  assert.equal(db.records.has('R9'), false);
}));

test('data nuova ma un record ritirato ricompare identico: serve la decisione', () => world(async ({ db, fetch, stage, applied }) => {
  await applied([row('R1', '13'), row('R2', '12', 'Secondo Vino')], { date: '2026-11-01' });
  await applied([row('R1', '13')], { date: '2026-12-01', complete: true });
  assert.equal(db.records.get('R2').removed, true);
  const edited = await fetch([row('R1', '14'), row('R2', '12', 'Secondo Vino')], { date: '2026-12-05' });
  const r = await stage(edited);
  refused(r, 'record_ritirati_che_ricompaiono');
  assert.equal(r.body.record_che_ricompaiono, 1);
  assert.equal(db.records.get('R2').removed, true);
  assert.equal(db.records.get('R1').alc, 13);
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

test('ripristino intenzionale: conferma legata alla consegna corrente e motivata; lo stesso comando non vale più dopo', () => world(async ({ db, stage, applied }) => {
  const a = await applied([row('R1', '13')], { date: '2026-11-01' });
  await applied([row('R1', '14')], { date: '2026-12-01' });
  const no = await stage(a);
  const current = no.body.consegna_corrente.id;
  refused(await stage(a, '--confirm-over', current), 'data_catalogo_precedente');
  refused(await stage(a, '--confirm-over', 'un-altro-tentativo', '--reason', 'richiesta del produttore'), 'data_catalogo_precedente');
  const command = ['--confirm-over', current, '--reason', 'il produttore chiede il catalogo di novembre'];
  const ok = await stage(a, ...command);
  assert.equal(ok.code, 0, JSON.stringify(ok.body));
  assert.equal(db.records.get('R1').alc, 13);
  const decision = db.runs.at(-1).counts.partner_delivery.decision;
  assert.equal(decision.over_run, current);
  assert.equal(decision.reason, command[3]);
  assert.ok(decision.motives.includes('data_catalogo_precedente'));
  // dopo un'altra consegna, il vecchio comando di ripristino (dalla cronologia della shell) non ha più effetto
  await applied([row('R1', '14,5')], { date: '2026-12-10' });
  refused(await stage(a, ...command), 'contenuto_gia_superato');
  assert.equal(db.records.get('R1').alc, 14.5);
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
