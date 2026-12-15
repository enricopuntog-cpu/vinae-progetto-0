// WI-DATA-03 — il canale Partner collegato al percorso ordinario: file locale → profilo → perimetro → snapshot → normalizzazione →
// validazione → dry run → staging. Solo dati SINTETICI, nessuna rete, nessun database (il database è simulato).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from '../acquisition/cli.mjs';
import * as partnerCsv from '../acquisition/adapters/partner-csv.mjs';
const { parsePartnerCsv, detectDelimiter } = partnerCsv;
import { validateRecord } from '../acquisition/contract.mjs';
import { loadSnapshot } from '../acquisition/sources.mjs';
import { makeXlsx, makeTwoSheetXlsx } from './make-xlsx.mjs';

const NOW = Date.UTC(2026, 11, 14, 10, 0, 0);
const COLUMNS = ['record_ref', 'producer_name', 'wine_name', 'lwin7', 'country', 'region', 'appellation', 'colour', 'vintage_year', 'non_vintage', 'volume_ml', 'alcohol_pct', 'grapes', 'gtin'];
const LICENSE = 'Liberatoria di prova (sintetica)';
const ATTRIBUTION = 'Dati forniti dalla Cantina Sintetica';
const RELEASE_BYTES = Buffer.from('documento sintetico di liberatoria');
const sha = (b) => createHash('sha256').update(b).digest('hex');

const profileOf = (over = {}, release = {}) => ({
  code: 'PARTNER-SINT', name: 'Cantina Sintetica', producer_names: ['Cantina Sintetica'], license: LICENSE, attribution: ATTRIBUTION,
  release: { document: 'liberatoria.txt', sha256: sha(RELEASE_BYTES), signed_on: '2026-12-01', approved_by: 'approvatore di prova', approved_on: '2026-12-02', ...release },
  authorized_columns: COLUMNS, ...over,
});
const CTX = (profile = profileOf(), over = {}) => ({ profile, retrievedAt: '2026-12-14T10:00:00.000Z', snapshotSha256: 'a'.repeat(64), ...over });
const base = (o = {}) => ({ record_ref: 'R1', producer_name: 'Cantina Sintetica', wine_name: 'Vino Sintetico', country: 'Italy', vintage_year: '2021', volume_ml: '750', ...o });
const csvOf = (rows, { sep = ',', eol = '\n', bom = false, header = COLUMNS, keys = COLUMNS } = {}) => {
  const q = (v) => (String(v).includes(sep) || /["\r\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  return `${bom ? '﻿' : ''}${[header.map(q).join(sep), ...rows.map((r) => keys.map((k) => q(r[k] ?? '')).join(sep))].join(eol)}${eol}`;
};
const parse = (rows, { profile, ...opts } = {}) => parsePartnerCsv(csvOf(rows, opts), CTX(profile));
const codes = (rec) => rec.issues.map((i) => i.code).sort();

// ---------------------------------------------------------------------------------------------- compatibilità dei file
test('separatore virgola e punto e virgola: stesso risultato, anche con BOM e CRLF e vitigni separati da «;»', () => {
  const rows = [base({ grapes: 'Sangiovese:90;Merlot:10', alcohol_pct: '13,5' })];
  const comma = parse(rows);
  const semi = parse(rows, { sep: ';', eol: '\r\n', bom: true });
  assert.deepEqual(semi.records[0].record, comma.records[0].record);
  assert.equal(semi.stats.delimiter, ';');
  assert.equal(comma.stats.delimiter, ',');
  assert.deepEqual(semi.records[0].record.grapes, [{ name: 'Sangiovese', percent: 90 }, { name: 'Merlot', percent: 10 }]);
});

test('in un file «;» i vitigni non racchiusi fra virgolette non sono interpretati: riga scartata', () => {
  const text = `${COLUMNS.join(';')}\nR1;Cantina Sintetica;Vino;;Italy;;;;2021;;750;;Sangiovese:90;Merlot:10;\n`;
  const r = parsePartnerCsv(text, CTX());
  assert.equal(r.stats.accepted, 0);
  assert.equal(r.rejected[0].code, 'ragged_row');
});

test('separatore: determinato dall\'intestazione; illeggibile si ferma; dichiarato si usa quello', () => {
  assert.equal(detectDelimiter('record_ref;producer_name;wine_name\n'), ';');
  assert.equal(detectDelimiter('record_ref,producer_name,wine_name\n'), ',');
  assert.throws(() => detectDelimiter('record_ref|producer_name|wine_name\n'), /schema_drift/);
  // un'intestazione leggibile in entrambi i modi non si indovina
  assert.throws(() => detectDelimiter('record_ref,producer_name,wine_name,x;record_ref;producer_name;wine_name\n'), /ambiguous_delimiter/);
  assert.equal(detectDelimiter('record_ref,producer_name,wine_name,x;record_ref;producer_name;wine_name\n', {}, ','), ',');
});

test('intestazioni duplicate (anche solo per maiuscole, o due colonne rimappate sulla stessa) fermano il file', () => {
  assert.throws(() => parsePartnerCsv('record_ref,producer_name,wine_name,Wine_Name\n', CTX()), /duplicate_columns/);
  assert.throws(() => parsePartnerCsv('record_ref,producer_name,wine_name,Etichetta\n', CTX(profileOf({ column_map: { Etichetta: 'wine_name' } }))), /duplicate_columns/);
});

test('un file già esistente si riconduce al contratto dal profilo: intestazioni del produttore, litri con la virgola', () => {
  const profile = profileOf({ column_map: { 'Codice': 'record_ref', 'Cantina': 'producer_name', 'Vino': 'wine_name', 'Annata': 'vintage_year', 'Litri': 'volume_ml', 'Grado alcolico': 'alcohol_pct' }, volume_unit: 'l' });
  const text = 'Codice;Cantina;Vino;Annata;Litri;Grado alcolico;Note interne\nA-1;Cantina Sintetica;Rosso;2020;0,75;14,0% vol;riservato\n';
  const r = parsePartnerCsv(text, CTX(profile));
  assert.equal(r.records[0].record.format.volume_ml, 750);
  assert.equal(r.records[0].record.attributes.alcohol_pct, 14);
  assert.equal(r.records[0].record.vintage.year, 2020);
  assert.deepEqual(r.stats.extra_columns_ignored, ['Note interne']);
  assert.ok(!JSON.stringify(r.records[0]).includes('riservato'));
});

// ---------------------------------------------------------------------------------------------- perimetro autorizzato
test('le colonne fuori dal perimetro autorizzato non si leggono; il produttore estraneo è scartato', () => {
  const profile = profileOf({ authorized_columns: ['record_ref', 'producer_name', 'wine_name', 'vintage_year'] });
  const r = parsePartnerCsv(csvOf([base({ grapes: 'Nebbiolo', alcohol_pct: '14', gtin: '4006381333931' }), base({ record_ref: 'R2', producer_name: 'Altra Cantina' })]), CTX(profile));
  assert.equal(r.records.length, 1);
  const rec = r.records[0].record;
  assert.equal(rec.record_kind, 'wine_identity');
  assert.equal(rec.grapes, undefined);
  assert.equal(rec.attributes, undefined);
  assert.equal(rec.format.volume_ml, null);
  assert.ok(!('grapes' in r.records[0].raw) && !('gtin' in r.records[0].raw));
  assert.deepEqual(r.rejected.map((x) => x.code), ['producer_out_of_scope']);
  assert.ok(r.stats.columns_not_authorized.includes('grapes'));
});

test('profilo: licenza, liberatoria approvata, produttori e perimetro obbligatori; il codice non può essere quello di un\'altra fonte', () => {
  const bad = [
    profileOf({ license: '' }), profileOf({ producer_names: [] }), profileOf({ authorized_columns: undefined }), profileOf({ authorized_columns: ['wine_name'] }),
    profileOf({ release: undefined }), profileOf({}, { approved_by: '' }), profileOf({}, { approved_on: 'domani' }), profileOf({}, { sha256: 'xx' }),
    profileOf({ code: 'LIVEX-LWIN7' }), profileOf({ code: 'ELID-WINE' }), profileOf({ volume_unit: 'gal' }), profileOf({ column_map: { a: 'prezzo' } }),
  ];
  for (const p of bad) assert.throws(() => parsePartnerCsv(csvOf([base()]), CTX(p)), /partner_profile_incomplete/, JSON.stringify(p).slice(0, 120));
});

// ---------------------------------------------------------------------------------------------- completezza dei dati
test('gradazione: decimali italiani, limiti, mancante, senza annata; attribuita all\'annata della riga', () => {
  const r = parse([
    base({ record_ref: 'A1', alcohol_pct: '13,5' }), base({ record_ref: 'A2', alcohol_pct: '12.5 %' }), base({ record_ref: 'A3' }),
    base({ record_ref: 'A4', alcohol_pct: '135' }), base({ record_ref: 'A5', alcohol_pct: '0.135' }), base({ record_ref: 'A6', alcohol_pct: 'circa 13' }),
    base({ record_ref: 'A7', alcohol_pct: '13', vintage_year: '' }), base({ record_ref: 'A8', alcohol_pct: '12', vintage_year: '', non_vintage: 'sì' }),
  ]);
  const got = r.records.map((x) => [x.record.attributes?.alcohol_pct ?? null, codes(x)]);
  assert.deepEqual(got, [
    [13.5, []], [12.5, []], [null, []], [null, ['bad_alcohol']], [null, ['bad_alcohol']], [null, ['bad_alcohol']],
    [null, ['alcohol_without_vintage']], [12, []],
  ]);
  for (const x of r.records) assert.deepEqual(validateRecord(x.record), { ok: true, errors: [] });
});

test('annata scritta ma illeggibile: la composizione e la gradazione di quell\'annata non diventano del vino', () => {
  const r = parse([base({ vintage_year: '2019/2020', grapes: 'Nebbiolo:100', alcohol_pct: '14' })]);
  const { record } = r.records[0];
  assert.equal(record.vintage.year, null);
  assert.equal(record.grapes, undefined);
  assert.equal(record.attributes, undefined);
  assert.deepEqual(codes(r.records[0]), ['bad_vintage_year', 'vintage_data_excluded']);
});

test('righe vuote (tipiche di Excel) ignorate; il conto torna', () => {
  const text = `${csvOf([base()], { sep: ';' })};;;;;;;;;;;;;\n\n`;
  const r = parsePartnerCsv(text, CTX());
  assert.equal(r.stats.data_rows, 1);
  assert.equal(r.stats.rejected, 0);
});

// ---------------------------------------------------------------------------------------------- percorso ordinario (CLI)
const withDir = async (fn) => {
  const dir = mkdtempSync(join(tmpdir(), 'vinea-partner-'));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};
const deliver = (dir, { rows = [base()], profile = profileOf(), bytes, file = 'consegna.csv', sep = ';' } = {}) => {
  writeFileSync(join(dir, 'liberatoria.txt'), RELEASE_BYTES);
  writeFileSync(join(dir, 'profilo.json'), JSON.stringify(profile));
  writeFileSync(join(dir, file), bytes ?? csvOf(rows, { sep, bom: true, eol: '\r\n' }));
  return ['fetch', 'partner', '--file', join(dir, file), '--profile', join(dir, 'profilo.json'), '--root', join(dir, 'privato')];
};
const deps = (over = {}) => ({ now: () => NOW, env: {}, ...over });
const manifestOf = (d) => JSON.parse(readFileSync(join(d, 'manifest.json'), 'utf8'));

test('fetch partner: snapshot con provenienza, parziale per difetto; inspect è un dry run', () => withDir(async (dir) => {
  const r = await runCli(deliver(dir, { rows: [base(), base({ record_ref: 'R2', producer_name: 'Altra' })] }), deps());
  assert.equal(r.code, 0, JSON.stringify(r.body));
  assert.equal(r.body.copertura, 'partial');
  assert.deepEqual(r.body.riconciliazione, { righe: 2, accettate: 1, scartate: 1, duplicate_identiche: 0, scartate_in_validazione: 0, quadra: true });
  assert.deepEqual(r.body.scarti, [{ riga: 3, codice: 'producer_out_of_scope' }]);
  assert.ok(!JSON.stringify(r.body).includes('Vino Sintetico'), 'in uscita solo conteggi e codici');
  const m = manifestOf(r.body.snapshot);
  assert.equal(m.source_code, 'PARTNER-SINT');
  assert.equal(m.license, LICENSE);
  assert.equal(m.release.document_sha256, sha(RELEASE_BYTES));
  assert.equal(m.files[0].sha256, sha(readFileSync(join(dir, 'consegna.csv'))));
  const i = await runCli(['inspect', r.body.snapshot], deps());
  assert.equal(i.code, 0, JSON.stringify(i.body));
  assert.equal(i.body.scritture, 0);
  assert.equal(i.body.parser.accepted, 1);
}));

test('fetch partner: completo solo se dichiarato e senza scarti; con scarti è declassato a parziale', () => withDir(async (dir) => {
  const clean = await runCli([...deliver(dir), '--complete'], deps());
  assert.equal(clean.body.copertura, 'complete', JSON.stringify(clean.body));
  const dirty = await runCli([...deliver(dir, { rows: [base(), base({ record_ref: '../x' })], file: 'b.csv' }), '--complete'], deps());
  assert.equal(dirty.body.copertura, 'partial');
  assert.equal(dirty.body.completezza_non_accettata, 'righe_scartate');
  const empty = await runCli([...deliver(dir, { rows: [], file: 'c.csv' }), '--complete'], deps());
  assert.equal(empty.body.copertura, 'partial');
}));

test('fetch partner: reimportazione identica = stesso snapshot; profilo cambiato = nuova acquisizione', () => withDir(async (dir) => {
  const a = await runCli(deliver(dir), deps());
  const b = await runCli(deliver(dir), deps());
  assert.equal(b.body.creato, false);
  assert.equal(b.body.acquisition_id, a.body.acquisition_id);
  const c = await runCli(deliver(dir, { profile: profileOf({ authorized_columns: ['record_ref', 'producer_name', 'wine_name'] }) }), deps());
  assert.notEqual(c.body.acquisition_id, a.body.acquisition_id);
  assert.equal(loadSnapshot(c.body.snapshot).prepared.rows[0].payload.format.volume_ml, null);
}));

test('fetch partner: profilo mancante, liberatoria assente, diversa o scaduta = rifiuto senza snapshot', () => withDir(async (dir) => {
  const argv = deliver(dir);
  const noProfile = await runCli(argv.filter((a, i) => a !== '--profile' && argv[i - 1] !== '--profile'), deps());
  assert.equal(noProfile.code, 2);
  writeFileSync(join(dir, 'liberatoria.txt'), 'altro testo');
  const changed = await runCli(argv, deps());
  assert.equal(changed.body.motivo, 'release_document_mismatch', JSON.stringify(changed.body));
  rmSync(join(dir, 'liberatoria.txt'));
  assert.equal((await runCli(argv, deps())).body.motivo, 'release_document_missing');
  const expired = await runCli(deliver(dir, { profile: profileOf({}, { expires_on: '2026-12-13' }) }), deps());
  assert.equal(expired.body.motivo, 'release_expired');
}));

test('fetch partner: file o profilo dentro il repository (pubblico) rifiutati', () => withDir(async (dir) => {
  const argv = deliver(dir);
  argv[argv.indexOf('--file') + 1] = join(process.cwd(), 'CHANGES.log');
  const r = await runCli(argv, deps());
  assert.equal(r.code, 2);
  assert.equal(r.body.motivo, 'partner_file_inside_repository');
}));

test('fetch partner: testo non UTF-8 rifiutato; windows-1252 solo se dichiarato', () => withDir(async (dir) => {
  const bytes = Buffer.from(csvOf([base({ wine_name: 'Rosé Sintetico' })], { sep: ';' }), 'latin1');
  const argv = deliver(dir, { bytes });
  const refused = await runCli(argv, deps());
  assert.equal(refused.body.motivo, 'not_utf8', JSON.stringify(refused.body));
  const ok = await runCli([...argv, '--encoding', 'windows-1252'], deps());
  assert.equal(ok.code, 0, JSON.stringify(ok.body));
  assert.equal(loadSnapshot(ok.body.snapshot).prepared.rows[0].payload.wine.name, 'Rosé Sintetico');
}));

test('fetch partner: un file XLSX (un foglio) segue la stessa strada; più fogli rifiutati', () => withDir(async (dir) => {
  const rows = [COLUMNS, COLUMNS.map((c) => ({ record_ref: 'X1', producer_name: 'Cantina Sintetica', wine_name: 'Vino Foglio', vintage_year: 2021, volume_ml: 750, alcohol_pct: 13.5, grapes: 'Sangiovese;Merlot' })[c] ?? '')];
  const argv = deliver(dir, { bytes: makeXlsx(rows, { shared: true }), file: 'consegna.xlsx' });
  const r = await runCli(argv, deps());
  assert.equal(r.code, 0, JSON.stringify(r.body));
  const [row] = loadSnapshot(r.body.snapshot).prepared.rows;
  assert.equal(row.payload.attributes.alcohol_pct, 13.5);
  assert.equal(row.payload.grapes.length, 2);
  assert.equal(manifestOf(r.body.snapshot).files.length, 2, 'originale e righe lette, entrambi col proprio hash');
  const two = await runCli(deliver(dir, { bytes: makeTwoSheetXlsx(), file: 'due.xlsx' }), deps());
  assert.equal(two.body.motivo, 'xlsx_multiple_sheets', JSON.stringify(two.body));
}));

// ---------------------------------------------------------------------------------------------- staging (database simulato)
test('fetch partner: una riga con codice a barre non diventerà una proposta di vino, e il comando lo dice', () => withDir(async (dir) => {
  const rows = [base(), base({ record_ref: 'R2', gtin: '8001234567894' })];
  const res = await runCli(deliver(dir, { rows }), deps());
  assert.equal(res.code, 0);
  assert.deepEqual(res.body.idoneita, { identity_complete: 1, commercial_product: 1 });
  assert.deepEqual(res.body.avvisi, [{ codice: 'righe_con_codice_a_barre_senza_proposta', righe: 1 }]);
  const clean = await runCli(deliver(dir, { rows: [base()] }), deps());
  assert.equal(clean.body.avvisi, undefined);
}));

function fakeDb({source = { authorization_status: 'authorized', license: LICENSE, attribution_text: ATTRIBUTION }, realUsers = 0 } = {}) {
  const calls = [];
  const conn = {
    calls,
    async query(text, params = []) {
      calls.push({ text, params });
      if (text.includes('auth.users')) return { rows: [{ real_users: realUsers }] };
      if (text.includes("counts -> 'partner_delivery'")) return { rows: [] }; // nessuna consegna già applicata
      if (text.includes('from catalog.sources')) return { rows: source ? [source] : [] };
      if (text.includes('begin_import_run')) return { rows: [{ r: { mode: 'import', run_id: '00000000-0000-4000-8000-000000000001', attempt_no: 1 } }] };
      if (text.includes('stage_source_records')) return { rows: [{ r: { received: JSON.parse(params[1]).length } }] };
      return { rows: [{ r: {} }] };
    },
    async close() {},
  };
  return conn;
}
const stageDeps = (db) => deps({ env: { VINEA_STAGING_DB_URL: 'postgres://postgres:x@127.0.0.1:5/db' }, connectAdmin: async () => db, connectLocal: async () => db });

test('stage partner: fonte non registrata, non autorizzata o con licenza diversa = nessuna scrittura', () => withDir(async (dir) => {
  const snap = (await runCli(deliver(dir), deps())).body.snapshot;
  const cases = [
    [null, /non registrata/],
    [{ authorization_status: 'revoked', license: LICENSE, attribution_text: ATTRIBUTION }, /non autorizzata/],
    [{ authorization_status: 'authorized', license: 'altra', attribution_text: ATTRIBUTION }, /diversa/],
    [{ authorization_status: 'authorized', license: LICENSE, attribution_text: 'altra' }, /diversa/],
  ];
  for (const [source, motivo] of cases) {
    const db = fakeDb({ source });
    const r = await runCli(['stage', snap], stageDeps(db));
    assert.equal(r.code, 2, JSON.stringify(r.body));
    assert.match(r.body.motivo, motivo);
    assert.ok(!db.calls.some((c) => c.text.includes('begin_import_run')));
  }
}));

test('stage partner: fonte autorizzata = staging con la copertura dichiarata; aggiornamento parziale senza ritiri', () => withDir(async (dir) => {
  const snap = (await runCli(deliver(dir), deps())).body;
  const db = fakeDb();
  const r = await runCli(['stage', snap.snapshot], stageDeps(db));
  assert.equal(r.code, 0, JSON.stringify(r.body));
  const begin = db.calls.find((c) => c.text.includes('begin_import_run'));
  assert.equal(begin.params[0], 'PARTNER-SINT');
  assert.equal(begin.params[1], snap.acquisition_id);
  const finish = db.calls.find((c) => c.text.includes('partner_import_finish'));
  assert.ok(finish, 'la fonte Partner si chiude dalla porta del database, non da finish_import_run');
  assert.equal(db.calls.some((c) => /catalog\.finish_import_run\(/.test(c.text)), false);
  assert.equal(JSON.parse(finish.params[2]).coverage, 'partial');
}));

test('stage partner: liberatoria scaduta dopo l\'acquisizione = nessuna scrittura', () => withDir(async (dir) => {
  const snap = (await runCli(deliver(dir, { profile: profileOf({}, { expires_on: '2026-12-20' }) }), deps())).body.snapshot;
  const db = fakeDb();
  const r = await runCli(['stage', snap], { ...stageDeps(db), now: () => Date.UTC(2026, 11, 21) });
  assert.equal(r.code, 2);
  assert.match(r.body.motivo, /scaduta/);
}));
