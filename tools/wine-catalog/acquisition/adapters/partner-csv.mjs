// WI-DATA-02 — adattatore del file consegnato da un PRODUTTORE (canale Vinea Partner, nessun portale).
//
// Il produttore (o chi lo rappresenta) consegna un CSV con le colonne di `PARTNER_CSV_COLUMNS`; l'adattatore lo traduce nel contratto
// `vinea-source-record/v1`, che è poi validato dal validatore comune. Regole:
//  * la licenza di contenuto NON è assunta: la dichiara il chiamante nel profilo (testo, data della liberatoria, attribuzione); senza
//    profilo completo l'adattatore non produce nulla;
//  * nulla è dedotto: un campo vuoto resta `null`; l'annata si legge solo dalla colonna `vintage_year` (mai dal nome), la composizione
//    dei vitigni solo dalla colonna `grapes` (mai dal nome del vino), le percentuali solo se scritte;
//  * un GTIN rende la riga un PRODOTTO COMMERCIALE (non un'identità di vino-base): richiede annata e formato espliciti;
//  * il file è input non fidato: ogni cella è testo, il lettore CSV ha limiti chiusi, le righe ostili sono scartate con un codice.
import { blankRecord, cleanText, explicitYear, normalizeGtin, sanitizeRawValue } from '../contract.mjs';
import { parseCsv } from '../csv.mjs';
import { AcquisitionStop } from './elid.mjs';

export const PARTNER_PARSER_VERSION = 'partner-csv-1';

/** Colonne del modello di consegna. `record_ref`, `producer_name`, `wine_name` sono obbligatorie; le altre possono restare vuote. */
export const PARTNER_CSV_COLUMNS = Object.freeze([
  'record_ref', 'producer_name', 'wine_name', 'lwin7', 'country', 'region', 'sub_region', 'appellation',
  'colour', 'type', 'sub_type', 'designation', 'vintage_year', 'non_vintage', 'volume_ml', 'grapes', 'gtin',
]);
const REQUIRED = ['record_ref', 'producer_name', 'wine_name'];

/** Un profilo di fonte-produttore è completo solo con licenza, attribuzione e data della liberatoria dichiarate. */
export function assertPartnerProfile(p) {
  const ok = p && typeof p.code === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{1,62}$/.test(p.code)
    && typeof p.license === 'string' && p.license.length > 0 && typeof p.attribution === 'string' && p.attribution.length > 0
    && typeof p.rights_signed_on === 'string' && !Number.isNaN(Date.parse(p.rights_signed_on));
  if (!ok) throw new AcquisitionStop('partner_profile_incomplete');
  return p;
}

/** «Sangiovese:90;Merlot:10» o «Sangiovese;Merlot» → elenco di vitigni; null se la forma non è leggibile (mai riparata a occhio). */
export function parseGrapes(text) {
  const t = (text ?? '').trim();
  if (t === '') return { grapes: null, code: null };
  const items = t.split(';').map((s) => s.trim());
  const grapes = [];
  for (const it of items) {
    const m = /^([^:;]{2,80})(?::\s*(\d{1,3}(?:[.,]\d{1,2})?)\s*%?)?$/.exec(it);
    if (!m) return { grapes: null, code: 'bad_grapes_format' };
    const g = { name: m[1].trim() };
    if (m[2] !== undefined) g.percent = Number(m[2].replace(',', '.'));
    grapes.push(g);
  }
  return { grapes, code: null };
}

/**
 * `ctx`: `{ profile, retrievedAt, snapshotSha256 }`. Restituisce `{ records, rejected, stats }`; `records` è un elenco di
 * `{ record, issues, raw }` come per gli altri adattatori. Non scrive nulla.
 */
export function parsePartnerCsv(text, ctx) {
  const profile = assertPartnerProfile(ctx?.profile);
  const rows = parseCsv(text);
  const first = rows.next();
  if (first.done) throw new AcquisitionStop('empty_file');
  const header = first.value.cells.map((c) => c.trim());
  const missing = REQUIRED.filter((c) => !header.includes(c));
  if (missing.length > 0) throw new AcquisitionStop('schema_drift', { missing_columns: missing });
  const extra = header.filter((c) => !PARTNER_CSV_COLUMNS.includes(c));
  const idx = Object.fromEntries(PARTNER_CSV_COLUMNS.map((c) => [c, header.indexOf(c)]));

  const records = [];
  const rejected = [];
  const seen = new Map();
  let dataRows = 0;
  let identicalDuplicates = 0;
  let divergentDuplicates = 0;

  for (const { line, cells } of rows) {
    dataRows += 1;
    if (cells.length !== header.length) { rejected.push({ line, code: 'ragged_row' }); continue; }
    const cell = (c) => (idx[c] >= 0 ? cells[idx[c]] ?? '' : '');
    const issues = [];
    const t = (c) => {
      const r = cleanText(cell(c));
      for (const i of r.issues) issues.push({ ...i, field: c });
      return r;
    };
    const ref = (cell('record_ref') ?? '').trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(ref)) { rejected.push({ line, code: 'bad_record_ref' }); continue; }
    const producer = t('producer_name');
    const wine = t('wine_name');
    if (producer.value === null || wine.value === null) { rejected.push({ line, code: 'no_name' }); continue; }
    if (producer.flags.length > 0 || wine.flags.length > 0) { rejected.push({ line, code: 'unsafe_name' }); continue; }
    const safe = (c) => { const r = t(c); return r.flags.length > 0 ? (issues.push({ code: 'unsafe_text', field: c }), null) : r.value; };

    const gtin = normalizeGtin(cell('gtin'));
    const rec = blankRecord({
      sourceCode: profile.code,
      externalId: ref,
      kind: gtin ? 'commercial_product' : 'wine_identity',
      provenance: { source_url: profile.url ?? null, retrieved_at: ctx.retrievedAt, snapshot_sha256: ctx.snapshotSha256, row_ref: `line:${line}` },
      rights: { license: profile.license, license_url: profile.license_url ?? null, attribution: profile.attribution, field_rights_verified_on: profile.rights_signed_on },
    });
    rec.verification = 'source_declared';
    rec.producer.name = producer.value;
    rec.wine.name = wine.value;
    const lwin = (cell('lwin7') ?? '').trim();
    if (lwin !== '') {
      if (/^\d{7}$/.test(lwin)) rec.wine.lwin7 = lwin; else issues.push({ code: 'bad_lwin', field: 'lwin7' });
    }
    for (const [k, c] of [['country', 'country'], ['region', 'region'], ['sub_region', 'sub_region'], ['appellation', 'appellation']]) rec.geography[k] = safe(c);
    for (const [k, c] of [['colour', 'colour'], ['type', 'type'], ['sub_type', 'sub_type'], ['designation', 'designation']]) rec.classification[k] = safe(c);

    const yearRaw = (cell('vintage_year') ?? '').trim();
    const nv = (cell('non_vintage') ?? '').trim().toLowerCase();
    const year = explicitYear(yearRaw);
    if (yearRaw !== '' && year === null) issues.push({ code: 'bad_vintage_year', field: 'vintage_year' });
    if (year !== null && ['si', 'sì', 'yes', 'true', '1'].includes(nv)) { rejected.push({ line, code: 'vintage_contradiction' }); continue; }
    if (year !== null) rec.vintage = { year, non_vintage: null, basis: 'explicit_field' };
    else if (['si', 'sì', 'yes', 'true', '1'].includes(nv)) rec.vintage = { year: null, non_vintage: true, basis: 'explicit_field' };

    const mlRaw = (cell('volume_ml') ?? '').trim();
    if (mlRaw !== '') {
      const ml = /^\d{2,5}$/.test(mlRaw) ? Number(mlRaw) : null;
      if (ml !== null && ml >= 50 && ml <= 30000) rec.format.volume_ml = ml; else issues.push({ code: 'bad_volume', field: 'volume_ml' });
    }

    const g = parseGrapes(cell('grapes'));
    if (g.code) issues.push({ code: g.code, field: 'grapes' });
    else if (g.grapes) { rec.grapes = g.grapes; rec.grapes_scope = 'wine_composition'; }

    if (gtin) {
      rec.barcodes.push({ raw: gtin.raw, key14: gtin.key14, valid: gtin.valid, zero_padded: gtin.zero_padded, scope: 'commercial_product' });
      if (!gtin.valid) issues.push({ code: `gtin_${gtin.reason}`, field: 'gtin' });
      // un GTIN identifica la bottiglia con la sua annata e il suo formato: senza, non è attribuibile
      if (rec.vintage.year === null && rec.vintage.non_vintage !== true) issues.push({ code: 'gtin_without_vintage', field: 'gtin' });
      if (rec.format.volume_ml === null) issues.push({ code: 'gtin_without_format', field: 'gtin' });
    }

    const key = JSON.stringify([rec.producer, rec.wine, rec.geography, rec.classification, rec.vintage, rec.format, rec.grapes ?? null, rec.barcodes]);
    const prev = seen.get(ref);
    if (prev !== undefined) {
      if (prev === key) identicalDuplicates += 1; else { divergentDuplicates += 1; rejected.push({ line, code: 'divergent_duplicate' }); }
      continue;
    }
    seen.set(ref, key);
    const raw = Object.fromEntries(PARTNER_CSV_COLUMNS.filter((c) => idx[c] >= 0).map((c) => [c, sanitizeRawValue(cell(c))]));
    records.push({ record: rec, issues, raw });
  }
  return {
    records,
    rejected,
    stats: {
      data_rows: dataRows, accepted: records.length, rejected: rejected.length, identical_duplicates: identicalDuplicates,
      divergent_duplicates: divergentDuplicates, extra_columns_ignored: extra,
    },
  };
}
