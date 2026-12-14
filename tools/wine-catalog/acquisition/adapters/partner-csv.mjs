// WI-DATA-02/03 — adattatore del file consegnato da un PRODUTTORE (canale Vinea Partner, nessun portale).
//
// Il produttore (o chi lo rappresenta) consegna un CSV (separato da virgola o da punto e virgola, come Excel italiano) oppure un
// XLSX a un foglio; l'adattatore lo traduce nel contratto `vinea-source-record/v1`, validato dal validatore comune. Regole:
//  * niente è assunto sui diritti: il PROFILO della fonte dichiara licenza, attribuzione, liberatoria approvata, produttori e
//    colonne autorizzate; la dichiarazione tecnica non sostituisce la liberatoria (verificata da `partner.mjs`) né
//    l'autorizzazione della fonte nel database (verificata allo staging);
//  * le colonne fuori dal perimetro autorizzato NON si leggono; un produttore diverso da quelli del profilo è scartato;
//  * nulla è dedotto: un campo vuoto resta `null`; l'annata si legge solo dalla colonna dell'annata (mai dal nome), la
//    composizione solo dalla colonna dei vitigni, le percentuali solo se scritte;
//  * gradazione e composizione di un'annata scritta ma illeggibile si escludono (non diventano del vino in generale);
//  * un GTIN rende la riga un PRODOTTO COMMERCIALE (non un'identità di vino-base): richiede annata e formato espliciti;
//  * il file è input non fidato: ogni cella è testo, il lettore CSV ha limiti chiusi, le righe ostili sono scartate con un codice.
// Un file con intestazioni diverse si riconduce al contratto con `column_map` nel profilo: nessun codice nuovo per produttore.
import { blankRecord, cleanText, explicitYear, foldKey, litresToMl, normalizeGtin, sanitizeRawValue } from '../contract.mjs';
import { parseCsv } from '../csv.mjs';
import { AcquisitionStop } from './elid.mjs';

export const PARTNER_PARSER_VERSION = 'partner-csv-2';

/** Colonne del modello di consegna. `record_ref`, `producer_name`, `wine_name` sono obbligatorie; le altre possono restare vuote. */
export const PARTNER_CSV_COLUMNS = Object.freeze([
  'record_ref', 'producer_name', 'wine_name', 'lwin7', 'country', 'region', 'sub_region', 'appellation',
  'colour', 'type', 'sub_type', 'designation', 'vintage_year', 'non_vintage', 'volume_ml', 'alcohol_pct', 'grapes', 'gtin',
]);
export const PARTNER_REQUIRED_COLUMNS = Object.freeze(['record_ref', 'producer_name', 'wine_name']);
/** Il codice di una fonte-produttore ha un prefisso proprio: non può coincidere con LWIN, ELID o BC Liquor. */
export const PARTNER_CODE = /^PARTNER-[A-Z0-9][A-Z0-9_-]{0,50}$/;
export const PARTNER_MAX_ROWS = 100_000;
/** Gradazione dichiarata plausibile per un vino (dealcolati sotto 0,5 % e valori oltre 25 % restano a una persona). */
export const ALCOHOL_RANGE = Object.freeze({ min: 0.5, max: 25 });

const YES = new Set(['si', 'sì', 'yes', 'true', '1']);
const VOLUME_UNITS = new Set(['ml', 'cl', 'l']);
const headerKey = (h) => String(h ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
const isText = (v, max = 300) => typeof v === 'string' && v.trim() !== '' && v.length <= max;
const isDay = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));

/** Il profilo è completo solo con licenza, attribuzione, liberatoria approvata, produttori e colonne autorizzate. */
export function assertPartnerProfile(p) {
  const r = p?.release;
  const map = p?.column_map ?? {};
  const ok = p && typeof p.code === 'string' && PARTNER_CODE.test(p.code) && isText(p.name)
    && isText(p.license) && isText(p.attribution, 600)
    && Array.isArray(p.producer_names) && p.producer_names.length > 0 && p.producer_names.every((n) => isText(n))
    && r && typeof r === 'object' && isText(r.document) && /^[0-9a-f]{64}$/.test(r.sha256 ?? '') && isText(r.approved_by)
    && isDay(r.signed_on) && isDay(r.approved_on) && (r.expires_on === undefined || r.expires_on === null || isDay(r.expires_on))
    && Array.isArray(p.authorized_columns) && p.authorized_columns.every((c) => PARTNER_CSV_COLUMNS.includes(c))
    && PARTNER_REQUIRED_COLUMNS.every((c) => p.authorized_columns.includes(c))
    && typeof map === 'object' && !Array.isArray(map) && Object.values(map).every((c) => PARTNER_CSV_COLUMNS.includes(c))
    && (p.volume_unit === undefined || VOLUME_UNITS.has(p.volume_unit));
  if (!ok) throw new AcquisitionStop('partner_profile_incomplete');
  return p;
}

/** Ciò che del profilo decide COME si legge il file: entra nell'identità dell'acquisizione e nel manifest. */
export function partnerParseProfile(p) {
  assertPartnerProfile(p);
  return {
    code: p.code, name: p.name, url: p.url ?? null, license: p.license, license_url: p.license_url ?? null, attribution: p.attribution,
    producer_names: [...p.producer_names], authorized_columns: [...p.authorized_columns], column_map: { ...(p.column_map ?? {}) },
    volume_unit: p.volume_unit ?? 'ml',
    release: { document: p.release.document, sha256: p.release.sha256, signed_on: p.release.signed_on, approved_by: p.release.approved_by,
      approved_on: p.release.approved_on, expires_on: p.release.expires_on ?? null },
  };
}

/** Intestazione del file → nomi del contratto. Un'intestazione ripetuta, o due colonne sulla stessa destinazione, ferma tutto. */
function mapHeader(cells, columnMap = {}) {
  const map = new Map(Object.entries(columnMap).map(([k, v]) => [headerKey(k), v]));
  const names = cells.map((c) => headerKey(c));
  const targets = names.map((n) => map.get(n) ?? (PARTNER_CSV_COLUMNS.includes(n) ? n : null));
  const dup = (list) => { const x = list.filter(Boolean); return new Set(x).size !== x.length; };
  return { targets, duplicated: dup(names) || dup(targets), missing: PARTNER_REQUIRED_COLUMNS.filter((c) => !targets.includes(c)) };
}

function headerCells(text, delimiter) {
  const first = parseCsv(text, undefined, { delimiter }).next();
  if (first.done) throw new AcquisitionStop('empty_file');
  return first.value.cells;
}

/**
 * Separatore deterministico: quello con cui l'intestazione contiene le colonne obbligatorie. Se vale per entrambi non si
 * indovina (serve la dichiarazione), se non vale per nessuno il file non è leggibile. `forced` = dichiarato dall'operatore.
 */
export function detectDelimiter(text, columnMap = {}, forced = null) {
  if (forced !== null && forced !== undefined) return forced;
  let readable = [];
  for (const d of [',', ';']) {
    let cells;
    try {
      cells = headerCells(text, d);
    } catch (e) {
      if (e instanceof AcquisitionStop) throw e;
      continue; // con questo separatore l'intestazione non si legge (colonne o celle oltre i limiti)
    }
    if (mapHeader(cells, columnMap).missing.length === 0) readable.push(d);
  }
  if (readable.length === 2) throw new AcquisitionStop('ambiguous_delimiter');
  if (readable.length === 0) throw new AcquisitionStop('schema_drift', { missing_columns: mapHeader(headerCells(text, ','), columnMap).missing });
  return readable[0];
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

/** «13,5», «13.5 %», «14% vol» → numero; fuori dall'intervallo o in altra forma → null (mai riparata). */
export function parseAlcohol(text) {
  const t = (text ?? '').trim();
  if (t === '') return { alcohol: null, code: null };
  const m = /^(\d{1,2}(?:[.,]\d{1,2})?)\s*(?:%\s*(?:vol\.?)?)?$/i.exec(t);
  const n = m ? Number(m[1].replace(',', '.')) : NaN;
  return n >= ALCOHOL_RANGE.min && n <= ALCOHOL_RANGE.max ? { alcohol: n, code: null } : { alcohol: null, code: 'bad_alcohol' };
}

function parseVolume(text, unit) {
  const t = (text ?? '').trim();
  if (t === '') return { ml: null, bad: false };
  let ml = null;
  if (unit === 'ml') ml = /^\d{2,5}$/.test(t) ? Number(t) : null;
  else if (unit === 'l') ml = litresToMl(t.replace(',', '.')).ml;
  else if (/^\d{1,4}(?:[.,]\d)?$/.test(t)) ml = Math.round(Number(t.replace(',', '.')) * 10);
  return ml !== null && ml >= 50 && ml <= 30000 ? { ml, bad: false } : { ml: null, bad: true };
}

/**
 * `ctx`: `{ profile, retrievedAt, snapshotSha256, delimiter? }`. Restituisce `{ records, rejected, stats }`; `records` è un
 * elenco di `{ record, issues, raw }` come per gli altri adattatori. Non scrive nulla.
 */
export function parsePartnerCsv(text, ctx) {
  const profile = assertPartnerProfile(ctx?.profile);
  const delimiter = detectDelimiter(text, profile.column_map, ctx.delimiter ?? null);
  const rows = parseCsv(text, undefined, { delimiter });
  const first = rows.next();
  if (first.done) throw new AcquisitionStop('empty_file');
  const header = first.value.cells.map((c) => c.trim());
  const { targets, duplicated, missing } = mapHeader(first.value.cells, profile.column_map);
  if (duplicated) throw new AcquisitionStop('duplicate_columns');
  if (missing.length > 0) throw new AcquisitionStop('schema_drift', { missing_columns: missing });
  const extra = header.filter((h, i) => h !== '' && targets[i] === null);
  const allowed = new Set(profile.authorized_columns);
  const notAuthorized = targets.filter((c) => c !== null && !allowed.has(c));
  const idx = Object.fromEntries(PARTNER_CSV_COLUMNS.map((c) => [c, allowed.has(c) ? targets.indexOf(c) : -1]));
  const producers = new Set(profile.producer_names.map(foldKey));
  const unit = profile.volume_unit ?? 'ml';

  const records = [];
  const rejected = [];
  const seen = new Map();
  let dataRows = 0;
  let blankRows = 0;
  let identicalDuplicates = 0;
  let divergentDuplicates = 0;

  for (const { line, cells } of rows) {
    if (cells.every((c) => c.trim() === '')) { blankRows += 1; continue; } // righe vuote di un foglio di calcolo
    dataRows += 1;
    if (dataRows > PARTNER_MAX_ROWS) throw new AcquisitionStop('too_many_rows');
    if (cells.length !== header.length) { rejected.push({ line, code: 'ragged_row' }); continue; }
    const cell = (c) => (idx[c] >= 0 ? cells[idx[c]] ?? '' : '');
    const issues = [];
    const t = (c) => {
      const r = cleanText(cell(c));
      for (const i of r.issues) issues.push({ ...i, field: c });
      return r;
    };
    const ref = cell('record_ref').trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(ref)) { rejected.push({ line, code: 'bad_record_ref' }); continue; }
    const producer = t('producer_name');
    const wine = t('wine_name');
    if (producer.value === null || wine.value === null) { rejected.push({ line, code: 'no_name' }); continue; }
    if (producer.flags.length > 0 || wine.flags.length > 0) { rejected.push({ line, code: 'unsafe_name' }); continue; }
    if (!producers.has(foldKey(producer.value))) { rejected.push({ line, code: 'producer_out_of_scope' }); continue; }
    const safe = (c) => { const r = t(c); return r.flags.length > 0 ? (issues.push({ code: 'unsafe_text', field: c }), null) : r.value; };

    const gtin = normalizeGtin(cell('gtin'));
    const rec = blankRecord({
      sourceCode: profile.code,
      externalId: ref,
      kind: gtin ? 'commercial_product' : 'wine_identity',
      provenance: { source_url: profile.url ?? null, retrieved_at: ctx.retrievedAt, snapshot_sha256: ctx.snapshotSha256, row_ref: `line:${line}` },
      rights: { license: profile.license, license_url: profile.license_url ?? null, attribution: profile.attribution, field_rights_verified_on: profile.release.signed_on },
    });
    rec.verification = 'source_declared';
    rec.producer.external_id = profile.code;
    rec.producer.name = producer.value;
    rec.wine.name = wine.value;
    const lwin = cell('lwin7').trim();
    if (lwin !== '') {
      if (/^\d{7}$/.test(lwin)) rec.wine.lwin7 = lwin; else issues.push({ code: 'bad_lwin', field: 'lwin7' });
    }
    for (const c of ['country', 'region', 'sub_region', 'appellation']) rec.geography[c] = safe(c);
    for (const c of ['colour', 'type', 'sub_type', 'designation']) rec.classification[c] = safe(c);

    const yearRaw = cell('vintage_year').trim();
    const nv = YES.has(cell('non_vintage').trim().toLowerCase());
    const year = explicitYear(yearRaw);
    const unreadableYear = yearRaw !== '' && year === null;
    if (unreadableYear) issues.push({ code: 'bad_vintage_year', field: 'vintage_year' });
    if (year !== null && nv) { rejected.push({ line, code: 'vintage_contradiction' }); continue; }
    if (year !== null) rec.vintage = { year, non_vintage: null, basis: 'explicit_field' };
    else if (nv) rec.vintage = { year: null, non_vintage: true, basis: 'explicit_field' };

    const volume = parseVolume(cell('volume_ml'), unit);
    if (volume.bad) issues.push({ code: 'bad_volume', field: 'volume_ml' });
    else rec.format.volume_ml = volume.ml;

    const g = parseGrapes(cell('grapes'));
    const a = parseAlcohol(cell('alcohol_pct'));
    if (g.code) issues.push({ code: g.code, field: 'grapes' });
    if (a.code) issues.push({ code: a.code, field: 'alcohol_pct' });
    // con «non millesimato» vale solo una sigla (NV): un'annata con cifre illeggibili resta un'annata che non sappiamo leggere
    if (unreadableYear && (!nv || /\d/.test(yearRaw)) && (g.grapes || a.alcohol !== null)) {
      // il dato è di un'annata che non sappiamo leggere: non diventa del vino, né di un'altra annata
      issues.push({ code: 'vintage_data_excluded', field: 'vintage_year' });
    } else {
      if (g.grapes) { rec.grapes = g.grapes; rec.grapes_scope = 'wine_composition'; }
      if (a.alcohol !== null) {
        if (rec.vintage.year === null && rec.vintage.non_vintage !== true) issues.push({ code: 'alcohol_without_vintage', field: 'alcohol_pct' });
        else rec.attributes = { alcohol_pct: a.alcohol };
      }
    }

    if (gtin) {
      rec.barcodes.push({ raw: gtin.raw, key14: gtin.key14, valid: gtin.valid, zero_padded: gtin.zero_padded, scope: 'commercial_product' });
      if (!gtin.valid) issues.push({ code: `gtin_${gtin.reason}`, field: 'gtin' });
      // un GTIN identifica la bottiglia con la sua annata e il suo formato: senza, non è attribuibile
      if (rec.vintage.year === null && rec.vintage.non_vintage !== true) issues.push({ code: 'gtin_without_vintage', field: 'gtin' });
      if (rec.format.volume_ml === null) issues.push({ code: 'gtin_without_format', field: 'gtin' });
    }

    const key = JSON.stringify([rec.producer, rec.wine, rec.geography, rec.classification, rec.vintage, rec.format, rec.grapes ?? null, rec.attributes ?? null, rec.barcodes]);
    const prev = seen.get(ref);
    if (prev !== undefined) {
      if (prev.key === key) identicalDuplicates += 1;
      else {
        divergentDuplicates += 1;
        rejected.push({ line, code: 'divergent_duplicate' });
        // lo stesso codice dice due cose: né la gradazione né i vitigni della prima riga sono certi
        delete prev.record.attributes;
        delete prev.record.grapes;
        delete prev.record.grapes_scope;
        if (!prev.issues.some((i) => i.code === 'divergent_duplicate_data_excluded')) prev.issues.push({ code: 'divergent_duplicate_data_excluded', field: 'record_ref' });
      }
      continue;
    }
    seen.set(ref, { key, record: rec, issues });
    const raw = Object.fromEntries(PARTNER_CSV_COLUMNS.filter((c) => idx[c] >= 0).map((c) => [c, sanitizeRawValue(cell(c))]));
    records.push({ record: rec, issues, raw });
  }
  return {
    records,
    rejected,
    stats: {
      delimiter, data_rows: dataRows, accepted: records.length, rejected: rejected.length, blank_rows: blankRows,
      identical_duplicates: identicalDuplicates, divergent_duplicates: divergentDuplicates,
      extra_columns_ignored: extra, columns_not_authorized: notAuthorized,
    },
  };
}
