// WI-DATA-02 — adattatore del file consegnato dal produttore. Dati interamente sintetici.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePartnerCsv, parseGrapes, assertPartnerProfile, PARTNER_CSV_COLUMNS } from '../acquisition/adapters/partner-csv.mjs';
import { validateRecord } from '../acquisition/contract.mjs';

const PROFILE = {
  code: 'PARTNER-SINT', name: 'Produttore di prova', license: 'Licenza di contenuto di prova (sintetica)', attribution: 'Dati forniti dal produttore di prova',
  producer_names: ['Produttore Prova', 'Produttore'], authorized_columns: [...PARTNER_CSV_COLUMNS],
  release: { document: 'liberatoria.pdf', sha256: 'b'.repeat(64), signed_on: '2026-12-11', approved_by: 'approvatore di prova', approved_on: '2026-12-11' },
};
const CTX = { profile: PROFILE, retrievedAt: '2026-12-11T10:00:00.000Z', snapshotSha256: 'a'.repeat(64) };
const HEAD = PARTNER_CSV_COLUMNS.join(',');
const row = (o) => PARTNER_CSV_COLUMNS.map((c) => o[c] ?? '').join(',');

test('profilo senza licenza, attribuzione o data della liberatoria: nessun record', () => {
  assert.throws(() => parsePartnerCsv(`${HEAD}\n`, { ...CTX, profile: { ...PROFILE, license: '' } }), /partner_profile_incomplete/);
  assert.throws(() => parsePartnerCsv(`${HEAD}\n`, { ...CTX, profile: { ...PROFILE, release: { ...PROFILE.release, signed_on: 'ieri' } } }), /partner_profile_incomplete/);
  assert.throws(() => assertPartnerProfile(null), /partner_profile_incomplete/);
});

test('riga completa: annata, formato e composizione dichiarati arrivano; il record è valido per il contratto', () => {
  const csv = `${HEAD}\n${row({ record_ref: 'P1', producer_name: 'Produttore Prova', wine_name: 'Vino Prova', lwin7: '1234567', country: 'Italy', vintage_year: '2019', volume_ml: '750', grapes: 'Sangiovese:90;Merlot:10' })}\n`;
  const r = parsePartnerCsv(csv, CTX);
  assert.equal(r.stats.accepted, 1);
  const { record } = r.records[0];
  assert.equal(record.record_kind, 'wine_identity');
  assert.deepEqual(record.vintage, { year: 2019, non_vintage: null, basis: 'explicit_field' });
  assert.equal(record.format.volume_ml, 750);
  assert.deepEqual(record.grapes, [{ name: 'Sangiovese', percent: 90 }, { name: 'Merlot', percent: 10 }]);
  assert.equal(record.grapes_scope, 'wine_composition');
  assert.equal(record.rights.attribution, PROFILE.attribution);
  assert.deepEqual(validateRecord(record), { ok: true, errors: [] });
});

test('nulla è dedotto: nessuna annata dal nome, nessun vitigno dal nome, percentuale solo se scritta', () => {
  const csv = `${HEAD}\n${row({ record_ref: 'P2', producer_name: 'Produttore Prova', wine_name: 'Chardonnay Riserva 2018' })}\n${row({ record_ref: 'P3', producer_name: 'Produttore Prova', wine_name: 'Vino Tre', grapes: 'Nebbiolo' })}\n`;
  const r = parsePartnerCsv(csv, CTX);
  assert.equal(r.records[0].record.vintage.year, null);
  assert.equal(r.records[0].record.grapes, undefined);
  assert.deepEqual(r.records[1].record.grapes, [{ name: 'Nebbiolo' }]);
});

test('scarti con codice: riga irregolare, riferimento o nome ostile, contraddizione annata/NV, duplicato divergente', () => {
  const csv = [HEAD,
    'solo,tre,celle',
    row({ record_ref: '../x', producer_name: 'A', wine_name: 'B' }),
    row({ record_ref: 'P4', producer_name: 'Produttore', wine_name: '<script>alert(1)</script>' }),
    row({ record_ref: 'P5', producer_name: 'Produttore', wine_name: 'Vino', vintage_year: '2020', non_vintage: 'sì' }),
    row({ record_ref: 'P6', producer_name: 'Produttore', wine_name: 'Vino Sei', vintage_year: '2020' }),
    row({ record_ref: 'P6', producer_name: 'Produttore', wine_name: 'Vino Sei', vintage_year: '2021' }),
    row({ record_ref: 'P6', producer_name: 'Produttore', wine_name: 'Vino Sei', vintage_year: '2020' }),
  ].join('\n');
  const r = parsePartnerCsv(csv, CTX);
  assert.deepEqual(r.rejected.map((x) => x.code), ['ragged_row', 'bad_record_ref', 'unsafe_name', 'vintage_contradiction', 'divergent_duplicate']);
  assert.equal(r.stats.accepted, 1);
  assert.equal(r.stats.identical_duplicates, 1);
});

test('un GTIN rende la riga un prodotto commerciale e richiede annata e formato espliciti', () => {
  const csv = `${HEAD}\n${row({ record_ref: 'P7', producer_name: 'Produttore', wine_name: 'Vino', gtin: '4006381333931' })}\n${row({ record_ref: 'P8', producer_name: 'Produttore', wine_name: 'Vino', gtin: '4006381333931', vintage_year: '2020', volume_ml: '750' })}\n`;
  const r = parsePartnerCsv(csv, CTX);
  assert.equal(r.records[0].record.record_kind, 'commercial_product');
  assert.deepEqual(r.records[0].issues.map((i) => i.code).sort(), ['gtin_without_format', 'gtin_without_vintage']);
  assert.deepEqual(r.records[1].issues, []);
  assert.equal(r.records[1].record.barcodes[0].valid, true);
});

test('vitigni: forma illeggibile non è riparata; percentuali oltre il 100 % non superano il contratto', () => {
  assert.deepEqual(parseGrapes('Sangiovese:abc'), { grapes: null, code: 'bad_grapes_format' });
  assert.deepEqual(parseGrapes(''), { grapes: null, code: null });
  const csv = `${HEAD}\n${row({ record_ref: 'P9', producer_name: 'Produttore', wine_name: 'Vino', grapes: 'A1:70;B2:60' })}\n`;
  const { record } = parsePartnerCsv(csv, CTX).records[0];
  assert.ok(validateRecord(record).errors.some((e) => e.code === 'grapes_percent_over_100'));
});

test('schema: colonne obbligatorie mancanti fermano tutto', () => {
  assert.throws(() => parsePartnerCsv('record_ref,producer_name\nP1,A\n', CTX), /schema_drift/);
});
