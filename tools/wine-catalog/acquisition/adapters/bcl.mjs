// WI-EXECUTION-16 — adattatore BC Liquor Stores (file CSV ufficiale di dati aperti, Open Government Licence – British Columbia).
//
// Perimetro:
//  * si scarica UN file mensile dall'elenco chiuso di host/percorso del profilo (limite prudenziale 100 MB); nessuna altra
//    superficie commerciale dello stesso operatore, nessuno storico;
//  * solo la categoria «Wine»: birre, distillati, bevande pronte e altro sono esclusi e contati;
//  * un SKU è un PRODOTTO COMMERCIALE, non un'identità di vino: la descrizione commerciale non è prova di identità, il
//    produttore non si separa senza evidenza, l'annata non si estrae da cifre ambigue, un GTIN non è una chiave d'identità;
//  * i prezzi sono listini al pubblico in CAD, imposte escluse (dichiarato dal dataset): restano in un'uscita economica separata,
//    mai nello staging d'anagrafica e mai nelle vendite concluse.
import { BCL_PROFILE, BCL_SOURCE_CODE, BCL_COLUMNS } from '../profiles.mjs';
import { blankRecord, cleanText, litresToMl, normalizeGtin, sanitizeRawValue, trailingYearFromName } from '../contract.mjs';
import { parseCsv } from '../csv.mjs';
import { AcquisitionStop } from './elid.mjs';

// una categoria del file non deve poter essere un nome del prototipo (`constructor`, `__proto__`…)
const safeKey = (k) => (k in Object.prototype ? `~${k}` : k);

export const BCL_PARSER_VERSION = 'bcl-pricelist-1';
export const BCL_USER_AGENT = 'VineaWineClub-catalog-acquisition/1.0 (single monthly open-data file)';

/** Scarica il file mensile. L'URL deve stare nell'elenco chiuso; nessun reindirizzamento; tetto di byte in streaming. */
export async function fetchBclCsv(url, { fetchImpl, now, maxBytes = BCL_PROFILE.access.max_bytes, userAgent = BCL_USER_AGENT }) {
  let u;
  try {
    u = new URL(url);
  } catch {
    throw new AcquisitionStop('bad_url');
  }
  if (u.protocol !== 'https:' || u.port !== '' || !BCL_PROFILE.access.allowed_hosts.includes(u.hostname) || u.search || u.hash || u.username || u.password
      || !BCL_PROFILE.access.path_pattern.test(u.pathname)) {
    throw new AcquisitionStop('url_not_allowed');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 120_000);
  try {
  const res = await fetchImpl(u.toString(), { method: 'GET', redirect: 'error', headers: { Accept: 'text/csv', 'User-Agent': userAgent }, signal: controller.signal });
  if (res.status !== 200) throw new AcquisitionStop('unexpected_status', { status: res.status });
  if (!/^text\/csv\b/i.test(res.headers.get('content-type') ?? '')) throw new AcquisitionStop('not_csv');
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) throw new AcquisitionStop('file_too_large', { bytes: declared });
  const chunks = [];
  let total = 0;
  const reader = res.body?.getReader?.();
  if (reader) {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new AcquisitionStop('file_too_large', { bytes: total });
      }
      chunks.push(Buffer.from(value));
    }
  } else {
    const bytes = Buffer.from(await res.arrayBuffer());
    total = bytes.length;
    if (total > maxBytes) throw new AcquisitionStop('file_too_large', { bytes: total });
    chunks.push(bytes);
  }
  return {
    bytes: Buffer.concat(chunks, total),
    retrieved_at: new Date(now()).toISOString(),
    origin: { url: u.toString(), http_status: res.status, etag: res.headers.get('etag') ?? null, last_modified: res.headers.get('last-modified') ?? null, content_length: total },
  };
  } catch (e) {
    if (e instanceof AcquisitionStop) throw e;
    throw new AcquisitionStop('network_error');
  } finally {
    clearTimeout(timer);
  }
}

const WINE_CATEGORY = 'Wine';
// Sottocategorie della categoria «Wine» che non sono vino da uva (il sakè è di riso): escluse e contate a parte.
const NON_GRAPE_SUBCATEGORIES = new Set(['Sake']);

/**
 * Il nome del file porta il mese del listino («…_August_2026.csv»); nel file non c'è nessuna data. Senza un mese leggibile
 * la data del listino resta ignota (null): non si usa la data di scarico al suo posto.
 */
export function listingMonthFromName(name) {
  const months = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
  const m = /(january|february|march|april|may|june|july|august|september|october|november|december)[_ -]+((?:19|20)\d{2})/i.exec(name ?? '');
  if (!m) return null;
  return `${m[2]}-${String(months.indexOf(m[1].toLowerCase()) + 1).padStart(2, '0')}`;
}

/** Prezzo decimale testuale → centesimi interi; nessun arrotondamento di un prezzo con più di due decimali. */
export function priceToMinor(input) {
  const t = String(input ?? '').trim();
  if (!/^\d{1,7}(?:\.\d{1,2})?$/.test(t)) return null;
  const [i, f = ''] = t.split('.');
  return Number(i) * 100 + Number(f.padEnd(2, '0'));
}

/**
 * Parser del file. `ctx`: `{ retrievedAt, snapshotSha256, listingMonth }`. Restituisce record del contratto (solo vino),
 * uscite economiche separate, esclusi per categoria e scarti con codice. Una deriva dello schema (colonne diverse) ferma tutto.
 */
export function parseBclCsv(text, ctx) {
  const rows = parseCsv(text);
  const first = rows.next();
  if (first.done) throw new AcquisitionStop('empty_file');
  const header = first.value.cells.map((c) => c.trim());
  const missing = BCL_COLUMNS.filter((c) => !header.includes(c));
  if (missing.length > 0) throw new AcquisitionStop('schema_drift', { missing_columns: missing });
  const extra = header.filter((c) => !BCL_COLUMNS.includes(c));
  const idx = Object.fromEntries(BCL_COLUMNS.map((c) => [c, header.indexOf(c)]));

  const records = [];
  const economic = [];
  const excluded = {};
  const subcategories = {};
  const rejected = [];
  const seen = new Map();
  const divergent = [];
  let dataRows = 0;
  let identicalDuplicates = 0;

  for (const { line, cells } of rows) {
    dataRows += 1;
    if (cells.length !== header.length) {
      rejected.push({ line, code: 'ragged_row' });
      continue;
    }
    const cell = (c) => cells[idx[c]];
    const category = (cleanText(cell('ITEM_CATEGORY_NAME')).value ?? '(vuoto)');
    if (category !== WINE_CATEGORY) {
      excluded[safeKey(category)] = (excluded[safeKey(category)] ?? 0) + 1;
      continue;
    }
    const sku = (cell('PRODUCT_SKU_NO') ?? '').trim();
    if (!/^\d{1,12}$/.test(sku)) {
      rejected.push({ line, code: 'bad_sku' });
      continue;
    }
    const issues = [];
    const text1 = (c) => {
      const r = cleanText(cell(c));
      for (const i of r.issues) issues.push({ ...i, field: c });
      return r;
    };
    const longName = text1('PRODUCT_LONG_NAME');
    if (longName.value === null || longName.flags.length > 0) {
      rejected.push({ line, code: longName.value === null ? 'no_name' : 'unsafe_name' });
      continue;
    }
    const sub = text1('ITEM_SUBCATEGORY_NAME').value;
    const klass = text1('ITEM_CLASS_NAME').value;
    const country = text1('PRODUCT_COUNTRY_ORIGIN_NAME').value;
    if (sub !== null && NON_GRAPE_SUBCATEGORIES.has(sub)) {
      excluded[safeKey(`${WINE_CATEGORY}/${sub}`)] = (excluded[safeKey(`${WINE_CATEGORY}/${sub}`)] ?? 0) + 1;
      continue;
    }
    subcategories[safeKey(sub ?? '(vuoto)')] = (subcategories[safeKey(sub ?? '(vuoto)')] ?? 0) + 1;

    const rec = blankRecord({
      sourceCode: BCL_SOURCE_CODE,
      externalId: sku,
      kind: 'commercial_product',
      provenance: { source_url: BCL_PROFILE.url, retrieved_at: ctx.retrievedAt, snapshot_sha256: ctx.snapshotSha256, row_ref: `line:${line}` },
      rights: { license: BCL_PROFILE.license, license_url: BCL_PROFILE.license_url, attribution: BCL_PROFILE.attribution, field_rights_verified_on: BCL_PROFILE.verified_on },
    });
    // Descrizione commerciale: NON diventa il nome del vino né il produttore. Resta il nome di prodotto.
    rec.wine.display_name = longName.value;
    rec.geography.country = country;
    rec.classification.type = sub;
    rec.classification.classification = klass;

    const ml = litresToMl(cell('PRODUCT_LITRES_PER_CONTAINER'));
    if (ml.reason) issues.push({ code: `volume_${ml.reason}`, field: 'PRODUCT_LITRES_PER_CONTAINER' });
    rec.format.volume_ml = ml.ml;
    const units = Number((cell('PRD_CONTAINER_PER_SELL_UNIT') ?? '').trim());
    rec.format.units_per_pack = Number.isInteger(units) && units >= 1 && units <= 100 ? units : null;
    if (rec.format.units_per_pack === null && (cell('PRD_CONTAINER_PER_SELL_UNIT') ?? '').trim() !== '') issues.push({ code: 'bad_units_per_pack', field: 'PRD_CONTAINER_PER_SELL_UNIT' });

    const gtin = normalizeGtin(cell('PRODUCT_BASE_UPC_NO'));
    if (gtin) {
      rec.barcodes.push({ raw: gtin.raw, key14: gtin.key14, valid: gtin.valid, zero_padded: gtin.zero_padded, scope: 'commercial_product' });
      if (!gtin.valid) issues.push({ code: `gtin_${gtin.reason}`, field: 'PRODUCT_BASE_UPC_NO' });
    }

    // Annata: indizio testuale non verificato, solo se è l'ultimo elemento del nome. Mai un campo documentato.
    const hint = trailingYearFromName(longName.value);
    if (hint.year !== null) rec.vintage = { year: hint.year, non_vintage: null, basis: 'name_suffix_unverified' };
    else if (hint.ambiguous) issues.push({ code: 'vintage_ambiguous', field: 'PRODUCT_LONG_NAME' });

    const alcohol = Number((cell('PRODUCT_ALCOHOL_PERCENT') ?? '').trim());
    const attributes = {};
    if ((cell('PRODUCT_ALCOHOL_PERCENT') ?? '').trim() !== '' && Number.isFinite(alcohol) && alcohol > 0 && alcohol <= 100) attributes.alcohol_percent = alcohol;
    const sweetR = text1('SWEETNESS_CODE');
    const sweetness = sweetR.flags.length > 0 || (sweetR.value !== null && sweetR.value.length > 20) ? null : sweetR.value;
    if (sweetness !== null && sweetness !== '0') attributes.sweetness_code = sweetness; // il codice non è documentato nel file: si conserva così com'è
    if (Object.keys(attributes).length > 0) rec.attributes = attributes;

    // il prezzo fa parte della chiave dei doppioni: lo stesso SKU con un altro prezzo è un doppione DIVERGENTE, non identico
    const key = JSON.stringify([rec.wine, rec.geography, rec.classification, rec.format, rec.barcodes, rec.vintage, rec.attributes ?? null, (cell('PRODUCT_PRICE') ?? '').trim()]);
    const prev = seen.get(sku);
    if (prev !== undefined) {
      if (prev === key) identicalDuplicates += 1;
      else divergent.push(sku);
      continue;
    }
    seen.set(sku, key);

    const minor = priceToMinor(cell('PRODUCT_PRICE'));
    const priceRaw = (cell('PRODUCT_PRICE') ?? '').trim();
    if (minor === null && priceRaw !== '') issues.push({ code: 'bad_price', field: 'PRODUCT_PRICE' });
    if (minor !== null && minor > 0) {
      economic.push({
        external_id: sku,
        kind: BCL_PROFILE.price_semantics.kind,
        currency: BCL_PROFILE.price_semantics.currency,
        amount_minor: minor,
        tax_included: BCL_PROFILE.price_semantics.tax_included,
        listed_month: ctx.listingMonth ?? null,
        unit: 'per_sell_unit',
        units_per_pack: rec.format.units_per_pack,
        volume_ml: rec.format.volume_ml,
        note: BCL_PROFILE.price_semantics.note,
      });
    }

    const raw = Object.fromEntries(BCL_COLUMNS.filter((c) => c !== 'PRODUCT_PRICE').map((c) => [c, sanitizeRawValue(cell(c) ?? '')]));
    records.push({ record: rec, issues, raw });
  }
  // Le righe ripetute con contenuto diverso: si tiene la prima e si segnala (mai fusione).
  return {
    records,
    economic,
    stats: {
      data_rows: dataRows,
      wine_rows: records.length + identicalDuplicates + divergent.length + rejected.filter((r) => ['bad_sku', 'no_name', 'unsafe_name'].includes(r.code)).length,
      accepted: records.length,
      rejected: rejected.length,
      identical_duplicates: identicalDuplicates,
      divergent_duplicates: divergent.length,
      excluded_by_category: Object.fromEntries(Object.entries(excluded).sort((a, b) => b[1] - a[1])),
      wine_subcategories: Object.fromEntries(Object.entries(subcategories).sort((a, b) => b[1] - a[1])),
      extra_columns_ignored: extra,
    },
    rejected,
    divergent,
  };
}
