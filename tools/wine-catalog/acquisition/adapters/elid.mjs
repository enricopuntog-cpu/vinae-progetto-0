// WI-EXECUTION-16 — adattatore ELID Wine (API ufficiale, pubblica, senza chiave).
//
// Perimetro, verificato sulla documentazione del titolare (https://elid.wine/api, 9 dicembre 2026):
//  * si legge SOLO `GET /api/v1/wines` (elenco del catalogo, 16 campi). Mai `/wines/{elid}` (restituisce anche le schede
//    d'annata, concesse solo per consultazione interattiva), mai `/match`, `/identify`, `/mcp`: nessun dato nostro va alla fonte
//    e nessun contatto col titolare;
//  * i campi CC BY 4.0 sono tenuti; `variety_code` (non nominato dalla licenza) e ogni scheda d'annata NON entrano mai;
//  * limiti del titolare rispettati con margine: ≥ 1 s fra richieste, pagine di catalogo giornaliere contate in un registro
//    locale, `Retry-After` onorato, mai più di un breve backoff: oltre, l'acquisizione si ferma e riprende da un checkpoint;
//  * nessuno scraping HTML, nessuna immagine, nessun dato personale.
import { ELID_PROFILE, ELID_SOURCE_CODE } from '../profiles.mjs';
import { blankRecord, cleanText, sanitizeRawValue, validateRecord } from '../contract.mjs';

export const ELID_PARSER_VERSION = 'elid-catalog-1';
export const ELID_USER_AGENT = 'VineaWineClub-catalog-acquisition/1.0 (read-only catalog pilot; respects documented fair use)';
const CATALOG_FIELDS = new Set([...ELID_PROFILE.field_rights.cc_by, ...ELID_PROFILE.field_rights.unspecified]);
const RESPONSE_MAX_BYTES = 2 * 1024 * 1024;
const MIN_INTERVAL_MS = 1000;
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/;
const CURSOR_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;
const QUERY_PATTERN = /^[A-Za-z0-9._ -]{1,40}$/;

/** Legge il corpo a flusso con un tetto reale (anche senza Content-Length o con un valore falso). */
export async function readCapped(res, maxBytes, tooLarge) {
  const reader = res.body?.getReader?.();
  if (!reader) {
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length > maxBytes) throw tooLarge();
    return bytes;
  }
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw tooLarge();
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks, total);
}

export class AcquisitionStop extends Error {
  constructor(reason, detail = {}) {
    super(`acquisition_stop:${reason}`);
    this.reason = reason;
    this.detail = detail;
  }
}

/** Registro locale delle pagine di catalogo richieste per giorno UTC (limite del titolare: 20/giorno). */
export function pagesUsedToday(ledger, now) {
  const day = new Date(now).toISOString().slice(0, 10);
  return ledger?.days?.[day]?.catalog_pages ?? 0;
}
export function ledgerWithPage(ledger, now) {
  const day = new Date(now).toISOString().slice(0, 10);
  const days = { ...(ledger?.days ?? {}) };
  days[day] = { catalog_pages: (days[day]?.catalog_pages ?? 0) + 1 };
  return { days };
}

function buildUrl({ after, limit, q }) {
  const params = new URLSearchParams();
  params.set('limit', String(limit));
  if (q) params.set('q', q);
  if (after) params.set('after', after);
  return `${ELID_PROFILE.access.base_url}/wines?${params.toString()}`;
}

/**
 * Una pagina di catalogo. `deps`: `fetchImpl`, `sleep`, `now` (iniettabili: i test non toccano la rete).
 * Ritenta SOLO 429 (se il titolare chiede un'attesa breve), 503/5xx e cadute di rete, in numero chiuso. Mai 4xx diversi.
 */
export async function fetchCatalogPage({ after = null, limit = 100, q = null }, deps) {
  const { fetchImpl, sleep, now, maxRetries = 3, maxRetryAfterSeconds = 60, userAgent = ELID_USER_AGENT } = deps;
  if (!Number.isInteger(limit) || limit < 1 || limit > ELID_PROFILE.access.limits.page_size_max) throw new AcquisitionStop('bad_limit');
  if (after !== null && !CURSOR_PATTERN.test(after)) throw new AcquisitionStop('bad_cursor');
  if (q !== null && !QUERY_PATTERN.test(q)) throw new AcquisitionStop('bad_query');
  const url = buildUrl({ after, limit, q });
  const parsed = new URL(url);
  // Difesa: l'host e il percorso sono quelli del profilo, qualunque cosa sia stata costruita sopra.
  if (parsed.origin !== 'https://elid.wine' || !ELID_PROFILE.access.allowed_paths.some((p) => parsed.pathname === `/api/v1${p}`)) {
    throw new AcquisitionStop('url_not_allowed');
  }
  let attempt = 0;
  let waited = 0;
  for (;;) {
    let res;
    // il tempo massimo vale per intestazioni E corpo: il timer si ferma solo a lettura finita
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30_000);
    // ogni tentativo verso il titolare si conta PRIMA di partire (anche se poi fallisce o il processo muore)
    await deps.onRequest?.();
    try {
      res = await fetchImpl(url, { method: 'GET', redirect: 'error', headers: { Accept: 'application/json', 'User-Agent': userAgent }, signal: controller.signal });
    } catch {
      clearTimeout(timer);
      if (attempt >= maxRetries) throw new AcquisitionStop('network_error', { attempts: attempt + 1 });
      attempt += 1;
      await sleep(1000 * 2 ** (attempt - 1));
      continue;
    }
    if (res.status !== 200) clearTimeout(timer);
    if (res.status === 429) {
      // un'intestazione assente NON è «attendi 0 secondi»: senza indicazione del titolare non si insiste
      const header = (res.headers.get('retry-after') ?? '').trim();
      const wait = /^\d{1,6}$/.test(header) ? Number(header) : Number.NaN;
      if (!Number.isFinite(wait) || wait < 0 || wait > maxRetryAfterSeconds || attempt >= maxRetries) {
        throw new AcquisitionStop('rate_limited', { retry_after_seconds: Number.isFinite(wait) ? wait : null });
      }
      attempt += 1;
      waited += wait;
      await sleep(Math.max(1, wait) * 1000);
      continue;
    }
    if (res.status >= 500) {
      if (attempt >= maxRetries) throw new AcquisitionStop('server_error', { status: res.status, attempts: attempt + 1 });
      attempt += 1;
      await sleep(1000 * 2 ** (attempt - 1));
      continue;
    }
    if (res.status !== 200) throw new AcquisitionStop('unexpected_status', { status: res.status });
    if (!/^application\/json\b/i.test(res.headers.get('content-type') ?? '')) throw new AcquisitionStop('not_json');
    const declared = Number(res.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > RESPONSE_MAX_BYTES) { clearTimeout(timer); throw new AcquisitionStop('response_too_large'); }
    let text;
    try {
      text = (await readCapped(res, RESPONSE_MAX_BYTES, () => new AcquisitionStop('response_too_large'))).toString('utf8');
    } catch (e) {
      if (e instanceof AcquisitionStop) throw e;
      if (attempt >= maxRetries) throw new AcquisitionStop('network_error', { attempts: attempt + 1 });
      attempt += 1;
      await sleep(1000 * 2 ** (attempt - 1));
      continue;
    } finally {
      clearTimeout(timer);
    }
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      throw new AcquisitionStop('invalid_json');
    }
    return { body, received_at: new Date(now()).toISOString(), request: { after, limit, q }, attempts: attempt + 1, waited_seconds: waited };
  }
}

/**
 * Acquisizione a pagine con ripresa. `onPage(page)` riceve ogni pagina (per salvare il checkpoint). Si ferma a `maxRecords`
 * o al tetto giornaliero di pagine. Restituisce `{ pages, records_seen, stopped, next_cursor }`; una `AcquisitionStop` a metà
 * non perde le pagine già ricevute: le restituisce con `stopped.reason`.
 */
export async function acquireCatalog({ maxRecords, pageSize = 100, q = null, startAfter = null, ledger = { days: {} }, maxPagesPerDay = 8 }, deps, onPage = async () => {}) {
  const pages = [];
  let seen = 0;
  let after = startAfter;
  let currentLedger = ledger;
  let stopped = null;
  let nextCursor = startAfter;
  let first = true;
  // il conteggio è per RICHIESTA (non per pagina riuscita): `deps.countRequest` lo scrive sul registro condiviso e restituisce
  // il registro aggiornato; senza, si conta solo in memoria (prove)
  const pageDeps = { ...deps, onRequest: async () => { currentLedger = deps.countRequest ? await deps.countRequest() : ledgerWithPage(currentLedger, deps.now()); } };
  while (seen < maxRecords) {
    if (pagesUsedToday(currentLedger, deps.now()) >= Math.min(maxPagesPerDay, ELID_PROFILE.access.limits.catalog_pages_per_day)) {
      stopped = { reason: 'daily_page_cap' };
      break;
    }
    if (!first) await deps.sleep(MIN_INTERVAL_MS);
    first = false;
    let page;
    try {
      page = await fetchCatalogPage({ after, limit: Math.min(pageSize, maxRecords - seen), q }, pageDeps);
    } catch (e) {
      if (e instanceof AcquisitionStop) {
        stopped = { reason: e.reason, ...e.detail };
        break;
      }
      throw e;
    }
    const data = Array.isArray(page.body?.data) ? page.body.data : null;
    if (data === null) {
      stopped = { reason: 'schema_drift_no_data_array' };
      break;
    }
    pages.push(reducePage(page));
    seen += data.length;
    nextCursor = typeof page.body.next_cursor === 'string' ? page.body.next_cursor : null;
    await onPage(page, { ledger: currentLedger, next_cursor: nextCursor });
    if (nextCursor === null) {
      stopped = { reason: 'end_of_catalog' };
      break;
    }
    after = nextCursor;
  }
  return { pages, records_seen: seen, stopped: stopped ?? { reason: 'max_records' }, next_cursor: nextCursor, ledger: currentLedger };
}

/**
 * Lo snapshot conserva ciò che la licenza concede, non di più: ogni entrata si riduce ai campi CC BY (valori puliti e con tetto),
 * e della parte scartata resta solo il CONTEGGIO per nome di campo (`discarded_fields`). `variety_code`, le schede d'annata e
 * ogni campo imprevisto non toccano mai il disco.
 */
export function reducePage(page) {
  const allowed = new Set(ELID_PROFILE.field_rights.cc_by);
  const discarded = {};
  const data = page.body.data.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
    const kept = {};
    for (const [k, v] of Object.entries(entry)) {
      if (!allowed.has(k)) {
        const key = k in Object.prototype ? `~${k}` : k.slice(0, 60);
        discarded[key] = (discarded[key] ?? 0) + 1;
        continue;
      }
      const s = sanitizeRawValue(v, { max: 400 });
      if (s !== undefined) kept[k] = s;
    }
    return kept;
  });
  return { ...page, body: { data, next_cursor: typeof page.body.next_cursor === 'string' ? page.body.next_cursor.slice(0, 200) : null }, discarded_fields: discarded };
}

/** Un'entrata dell'API → record del contratto. Restituisce `{ record, issues, dropped_fields }`; `record` è null se inutilizzabile. */
export function normalizeElidWine(entry, ctx) {
  const issues = [];
  const dropped = [];
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return { record: null, issues: [{ code: 'not_object' }], dropped_fields: [] };
  for (const k of Object.keys(entry)) if (!CATALOG_FIELDS.has(k)) dropped.push(k);
  // ciò che la licenza non concede non si legge nemmeno
  const restricted = ELID_PROFILE.field_rights.unspecified.filter((k) => k in entry);
  const elid = typeof entry.elid === 'string' ? entry.elid.trim() : '';
  if (!ID_PATTERN.test(elid)) return { record: null, issues: [{ code: 'bad_elid' }], dropped_fields: dropped };

  const text = (field) => {
    const r = cleanText(entry[field]);
    for (const i of r.issues) issues.push({ ...i, field });
    return r;
  };
  const rec = blankRecord({
    sourceCode: ELID_SOURCE_CODE,
    externalId: elid,
    kind: 'wine_identity',
    provenance: { source_url: ELID_PROFILE.docs_url, retrieved_at: ctx.retrievedAt, snapshot_sha256: ctx.snapshotSha256, row_ref: ctx.rowRef ?? null },
    rights: { license: ELID_PROFILE.license, license_url: ELID_PROFILE.license_url, attribution: ELID_PROFILE.attribution, field_rights_verified_on: ELID_PROFILE.verified_on },
  });
  let unsafe = false;
  const put = (target, key, field) => {
    const r = text(field);
    if (r.flags.length > 0) {
      unsafe = true;
      issues.push({ code: 'unsafe_text', field, flags: r.flags });
      return;
    }
    target[key] = r.value;
  };
  put(rec.producer, 'name', 'producer_name');
  put(rec.wine, 'name', 'wine');
  put(rec.wine, 'display_name', 'display_name');
  put(rec.geography, 'country', 'country');
  put(rec.geography, 'region', 'region');
  put(rec.geography, 'sub_region', 'sub_region');
  put(rec.geography, 'site', 'site');
  put(rec.geography, 'parcel', 'parcel');
  put(rec.classification, 'colour', 'colour');
  put(rec.classification, 'type', 'type');
  put(rec.classification, 'sub_type', 'sub_type');
  put(rec.classification, 'designation', 'designation');
  put(rec.classification, 'classification', 'classification');
  if (unsafe) return { record: null, issues, dropped_fields: dropped, restricted_present: restricted };

  const aliasesRaw = Array.isArray(entry.lwins) ? entry.lwins : [];
  const aliases = [...new Set(aliasesRaw.filter((l) => typeof l === 'string' && /^\d{7}$/.test(l)))].slice(0, 20);
  if (aliasesRaw.length !== aliases.length) issues.push({ code: 'lwins_invalid_or_duplicate', field: 'lwins' });
  rec.wine.lwin_aliases = aliases;
  if (entry.lwin !== null && entry.lwin !== undefined) {
    if (typeof entry.lwin !== 'string' || !/^\d{7}$/.test(entry.lwin)) issues.push({ code: 'bad_lwin', field: 'lwin' });
    else if (aliases.length > 0 && !aliases.includes(entry.lwin)) issues.push({ code: 'lwin_not_in_aliases', field: 'lwin' });
    else {
      rec.wine.lwin7 = entry.lwin;
      if (aliases.length === 0) rec.wine.lwin_aliases = [entry.lwin];
    }
  }
  const v = validateRecord(rec, {});
  if (!v.ok) return { record: null, issues: [...issues, ...v.errors.map((e) => ({ code: `invalid:${e.code}`, field: e.path }))], dropped_fields: dropped, restricted_present: restricted };
  return { record: rec, issues, dropped_fields: dropped, restricted_present: restricted };
}

/**
 * Legge le pagine di uno snapshot (`catalog-pages.jsonl`) e produce i record del contratto. Un ELID ripetuto con contenuto
 * diverso è un duplicato divergente: si tiene il primo e si segnala, mai si fonde.
 */
export function parseElidPages(text, ctx, { countryPrefix = null } = {}) {
  const records = [];
  const rejected = [];
  const seen = new Map();
  const divergent = [];
  const driftFields = new Map();
  let restrictedPresent = 0;
  let entries = 0;
  const lines = text.split('\n').filter((l) => l.trim() !== '');
  lines.forEach((line, pageIndex) => {
    let page;
    try {
      page = JSON.parse(line);
    } catch {
      rejected.push({ page: pageIndex, code: 'page_not_json' });
      return;
    }
    const data = Array.isArray(page?.body?.data) ? page.body.data : [];
    if (page?.discarded_fields && typeof page.discarded_fields === 'object') {
      for (const [f, n] of Object.entries(page.discarded_fields)) if (Number.isInteger(n)) driftFields.set(f, (driftFields.get(f) ?? 0) + n);
    }
    data.forEach((entry, i) => {
      // filtro di lettura (la ricerca `q` del titolare è per sottostringa): solo gli ELID del paese richiesto
      if (countryPrefix && !(typeof entry?.elid === 'string' && entry.elid.startsWith(`${countryPrefix}-`))) return;
      entries += 1;
      const rowRef = `page:${pageIndex + 1}#${i + 1}`;
      const out = normalizeElidWine(entry, { ...ctx, rowRef });
      for (const f of out.dropped_fields) driftFields.set(f, (driftFields.get(f) ?? 0) + 1);
      if (out.restricted_present?.length) restrictedPresent += 1;
      if (!out.record) {
        rejected.push({ page: pageIndex + 1, index: i + 1, codes: out.issues.map((x) => x.code) });
        return;
      }
      const prev = seen.get(out.record.external_id);
      const key = JSON.stringify([out.record.producer, out.record.wine, out.record.geography, out.record.classification]);
      if (prev !== undefined) {
        if (prev !== key) divergent.push(out.record.external_id);
        return;
      }
      seen.set(out.record.external_id, key);
      // Nel database finisce solo ciò che la licenza concede: i campi senza licenza chiara non passano nemmeno nel `raw`.
      const raw = Object.fromEntries(Object.entries(entry)
        .filter(([k]) => ELID_PROFILE.field_rights.cc_by.includes(k))
        .map(([k, v]) => [k, sanitizeRawValue(v)])
        .filter(([, v]) => v !== undefined));
      records.push({ record: out.record, issues: out.issues, raw });
    });
  });
  return {
    records,
    stats: {
      pages: lines.length,
      entries,
      accepted: records.length,
      rejected: rejected.length,
      divergent_duplicates: divergent.length,
      schema_drift_fields: Object.fromEntries([...driftFields].sort()),
      records_with_restricted_fields_present: restrictedPresent,
    },
    rejected,
    divergent,
  };
}
