// WI-EXECUTION-16 — contratto normalizzato di scambio per le fonti di acquisizione (`vinea-source-record/v1`).
//
// Un solo formato per qualunque fonte (ELID, BC Liquor, e le prossime): gli adattatori traducono il formato della fonte in
// questo contratto, il resto della pipeline (validazione, staging, abbinamento, proposte) non conosce le fonti.
//
// Regole che il contratto impone:
//  * nulla è inventato: un campo non documentato è `null`, mai dedotto (annata, formato, produttore, LWIN);
//  * un record commerciale (`commercial_product`) NON è un'identità di base: si distingue per tipo e non diventa mai
//    un `wine_identity` per forma;
//  * il LWIN è opzionale; un GTIN è una prova del prodotto commerciale, non una chiave dell'identità o dell'annata;
//  * i dati della fonte sono input non attendibile: testo ripulito, lunghezze chiuse, nessuna interpretazione, nessun
//    contenuto eseguito. Un campo con marcatori, collegamenti o testo da istruzione NON entra nell'identità (quarantena).
import { createHash } from 'node:crypto';

export const CONTRACT_VERSION = 'vinea-source-record/v1';
/** Entra nell'hash: un cambio delle regole di normalizzazione non passa per «invariato». */
export const NORMALIZER_VERSION = 'acq-norm-1';

export const RECORD_KINDS = Object.freeze(['wine_identity', 'commercial_product']);
export const VERIFICATION_STATES = Object.freeze(['source_declared', 'documented', 'verified']);

export const MAX_EXTERNAL_ID = 64; // limite di `catalog.source_records.external_id`
export const MAX_FIELD_CHARS = 300;
export const MAX_RECORD_BYTES = 8 * 1024;

// ------------------------------------------------------------------------------------------------ testo
const CONTROL_SRC = "[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]";
// due istanze: con il flag globale `test` è con stato (lastIndex) e darebbe risposte diverse alla stessa domanda
const CONTROL = new RegExp(CONTROL_SRC);
const CONTROL_ALL = new RegExp(CONTROL_SRC, "g");
const MARKUP = /[<>]|&(?:[a-z]+|#\d+|#x[0-9a-f]+);|javascript:|data:text|\bon[a-z]{3,12}\s*=|\$\{|\{\{|`/i;
// caratteri invisibili (larghezza zero, controlli bidi residui, trattino morbido): si tolgono, con rilievo
const INVISIBLE_SRC = "[\u200b-\u200f\u2060\ufeff\u00ad]";
const INVISIBLE = new RegExp(INVISIBLE_SRC);
const INVISIBLE_ALL = new RegExp(INVISIBLE_SRC, "g");
// un campo d'identità che comincia come una formula di foglio di calcolo non è un nome: si segnala (non si esegue nulla)
const FORMULA_LIKE = /^[=+@]/;
const URL_LIKE = /(?:https?:\/\/|ftp:\/\/|www\.)/i;
const EMAIL_LIKE = /[^\s@]+@[^\s@]+\.[a-z]{2,}/i;
// Testo scritto per essere letto da un modello o da un operatore («ignora le istruzioni…», «system prompt»):
// in un nome di vino non ha ragione di esistere. Non si «esegue» nulla: si mette in quarantena.
const INSTRUCTION_LIKE = /(?:ignore|disregard|forget)\s+(?:all\s+|any\s+|the\s+|your\s+)?(?:previous|prior|above|earlier)\b|system\s*prompt|assistant\s*:|\bas an ai\b|ignora\s+(?:le\s+)?istruzioni|dimentica\s+(?:le\s+)?istruzioni|you\s+(?:must|should)\s+now\b/i;

/**
 * Ripulisce un testo. Restituisce `{ value, issues }`; `value` è null se vuoto o segnaposto di assenza ("NA", "N/A", "null").
 * Un testo con caratteri di controllo li perde (con rilievo); un testo con marcatori, collegamenti, indirizzi o istruzioni
 * viene SEGNALATO (`flags`) e il chiamante decide: nei campi d'identità lo scarta.
 */
export function cleanText(input, { max = MAX_FIELD_CHARS } = {}) {
  const issues = [];
  if (input === undefined || input === null) return { value: null, issues, flags: [] };
  if (typeof input !== 'string') return { value: null, issues: [{ code: 'not_text' }], flags: [] };
  let t = input.normalize('NFC');
  if (INVISIBLE.test(t)) {
    issues.push({ code: 'invisible_chars_removed' });
    t = t.replace(INVISIBLE_ALL, '');
  }
  if (CONTROL.test(t)) {
    issues.push({ code: 'control_chars_removed' });
    t = t.replace(CONTROL_ALL, ' ');
  }
  t = t.replace(/\s+/g, ' ').trim();
  if (t === '' || /^(?:na|n\/a|null|none|undefined)$/i.test(t)) return { value: null, issues, flags: [] };
  if (t.length > max) {
    issues.push({ code: 'field_too_long' });
    return { value: null, issues, flags: [] };
  }
  const flags = [];
  if (MARKUP.test(t)) flags.push('markup');
  if (URL_LIKE.test(t)) flags.push('url');
  if (EMAIL_LIKE.test(t)) flags.push('email');
  if (INSTRUCTION_LIKE.test(t)) flags.push('instruction_like');
  if (FORMULA_LIKE.test(t)) flags.push('formula_like');
  return { value: t, issues, flags };
}

/** Chiave di confronto: senza accenti, minuscola, solo lettere/cifre, spazi collassati. */
export function foldKey(s) {
  return String(s ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

// ------------------------------------------------------------------------------------------------ codici a barre
/**
 * GTIN: si conserva la STRINGA originale (gli zeri iniziali non si perdono mai) e si deriva la chiave a 14 cifre.
 * Un checksum valido NON prova che il codice appartenga a questo prodotto: `valid` dice solo che la forma è corretta.
 * Un codice esportato come numero può aver perso lo zero iniziale (UPC-A a 11 cifre, EAN-8 a 7): si ripristina SOLO
 * se con lo zero il checksum torna, e lo si dichiara (`zero_padded`).
 */
export function gtinChecksumOk(digits) {
  if (!/^\d+$/.test(digits) || ![8, 12, 13, 14].includes(digits.length)) return false;
  let sum = 0;
  for (let i = 0; i < digits.length - 1; i += 1) {
    const d = digits.charCodeAt(digits.length - 2 - i) - 48;
    sum += d * (i % 2 === 0 ? 3 : 1);
  }
  return (10 - (sum % 10)) % 10 === digits.charCodeAt(digits.length - 1) - 48;
}

export function normalizeGtin(input) {
  if (input === undefined || input === null) return null;
  const raw = String(input).trim();
  if (raw === '' || /^(?:na|n\/a|null|0+)$/i.test(raw)) return null;
  if (!/^\d{1,18}$/.test(raw)) return { raw: raw.slice(0, 40), key14: null, valid: false, zero_padded: false, reason: 'not_numeric' };
  if (gtinChecksumOk(raw)) return { raw, key14: raw.padStart(14, '0'), valid: true, zero_padded: false, reason: null };
  for (const len of [8, 12]) {
    if (raw.length === len - 1) {
      const padded = raw.padStart(len, '0');
      if (gtinChecksumOk(padded)) return { raw, key14: padded.padStart(14, '0'), valid: true, zero_padded: true, reason: null };
    }
  }
  return { raw, key14: null, valid: false, zero_padded: false, reason: raw.length > 14 ? 'too_long' : 'bad_checksum_or_length' };
}

// ------------------------------------------------------------------------------------------------ volumi e annate
/** Litri (testo decimale, punto) → millilitri interi; null se assente o implausibile. Nessuna approssimazione. */
export function litresToMl(input) {
  if (input === undefined || input === null) return { ml: null, reason: null };
  const t = String(input).trim();
  if (t === '' || /^na$/i.test(t)) return { ml: null, reason: null };
  if (!/^\d{1,3}(?:\.\d{1,4})?$/.test(t)) return { ml: null, reason: 'not_decimal' };
  const ml = Math.round(Number(t) * 1000);
  if (!Number.isFinite(ml) || ml < 50 || ml > 30000) return { ml: null, reason: 'out_of_range' };
  // 0.7501 → non è un formato di bottiglia: si rifiuta invece di arrotondare in silenzio
  if (Math.abs(Number(t) * 1000 - ml) > 1e-6) return { ml: null, reason: 'not_whole_ml' };
  return { ml, reason: null };
}

export function explicitYear(input, { maxYear = new Date().getUTCFullYear() + 1 } = {}) {
  if (input === undefined || input === null) return null;
  const t = String(input).trim();
  if (!/^\d{4}$/.test(t)) return null;
  const y = Number(t);
  return y >= 1800 && y <= maxYear ? y : null;
}

/**
 * Annata che COMPARE come ultimo elemento di un nome commerciale («CHATEAU LAFITE ROTHSCHILD 2014»). NON è un campo
 * documentato: è un indizio testuale, mai verificato. Cifre in altra posizione («ESCORIHUELA 1884 ESTATE GROWN», «12 YEAR OLD»)
 * non sono annate. Fuori da 1950..anno corrente il numero resta ambiguo e non si propone.
 */
export function trailingYearFromName(name, { maxYear = new Date().getUTCFullYear() } = {}) {
  if (typeof name !== 'string') return { year: null, ambiguous: false };
  const m = /(?:^|[\s,;-])((?:19|20)\d{2})\s*$/.exec(name.trim());
  if (!m) return { year: null, ambiguous: /\b(?:18|19|20)\d{2}\b/.test(name) };
  const y = Number(m[1]);
  if (y < 1950 || y > maxYear) return { year: null, ambiguous: true };
  // un solo numero di quattro cifre plausibile: un secondo (es. «1884 … 2018») rende l'indizio ambiguo
  const others = name.trim().slice(0, m.index).match(/\b(?:18|19|20)\d{2}\b/g) ?? [];
  if (others.length > 0) return { year: null, ambiguous: true };
  return { year: y, ambiguous: false };
}

// ------------------------------------------------------------------------------------------------ hash canonico
/** JSON con chiavi ordinate: lo stesso contenuto ha sempre gli stessi byte. */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  return `{${Object.keys(value)
    .filter((k) => value[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`)
    .join(',')}}`;
}

/**
 * Valore di un campo grezzo da conservare nel `raw` di staging: testo senza caratteri di controllo e con tetto, numeri e
 * booleani così come sono, elenchi di testi limitati. Tutto il resto (oggetti, funzioni…) si scarta: `undefined`.
 */
export function sanitizeRawValue(v, { max = MAX_FIELD_CHARS } = {}) {
  if (v === null) return null;
  if (typeof v === 'string') return v.replace(CONTROL_ALL, ' ').replace(INVISIBLE_ALL, '').slice(0, max);
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (typeof v === 'boolean') return v;
  if (Array.isArray(v)) return v.slice(0, 20).map((x) => (typeof x === 'string' || typeof x === 'number' ? sanitizeRawValue(x, { max: 40 }) : undefined)).filter((x) => x !== undefined);
  return undefined;
}

export const sha256Hex = (text) => createHash('sha256').update(text).digest('hex');

/** L'hash di contenuto NON include dati di acquisizione (data, riga, prezzo): solo ciò che definisce il record. */
export function contentHashOf(record) {
  const { provenance: _p, economic: _e, rights, ...identity } = record;
  // la data in cui i diritti sono stati riverificati non definisce il record: una nuova verifica non deve rivedere ogni riga
  const { field_rights_verified_on: _v, ...rightsStable } = rights ?? {};
  return sha256Hex(canonicalJson([NORMALIZER_VERSION, { ...identity, rights: rightsStable }]));
}

// ------------------------------------------------------------------------------------------------ validazione
const REQUIRED_TOP = ['contract', 'source_code', 'external_id', 'record_kind', 'producer', 'wine', 'geography', 'classification',
  'vintage', 'format', 'barcodes', 'provenance', 'rights', 'verification'];
const ALLOWED_TOP = new Set([...REQUIRED_TOP, 'grapes', 'grapes_scope', 'attributes', 'economic', 'evidence', 'notes']);
// WI-EXECUTION-18 B: i vitigni sono la composizione della bottiglia o del vino (`wine_composition`) oppure il disciplinare di una denominazione
// (`denomination_disciplinary`): solo la prima diventa una rivendicazione. Mai dedotti dal nome; la percentuale esiste solo se documentata.
export const GRAPES_SCOPES = ['wine_composition', 'denomination_disciplinary'];

/**
 * Convalida un record normalizzato. Restituisce `{ ok, errors[] }`: un errore è un codice e un percorso, mai il contenuto.
 * Non corregge: chi produce il record lo produce valido o lo scarta.
 */
export function validateRecord(rec, { allowedAttributeKeys = null } = {}) {
  const errors = [];
  const err = (code, path) => errors.push({ code, path });
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return { ok: false, errors: [{ code: 'not_object', path: '' }] };
  for (const k of Object.keys(rec)) if (!ALLOWED_TOP.has(k)) err('unknown_field', k);
  for (const k of REQUIRED_TOP) if (!(k in rec)) err('missing_field', k);
  if (errors.length) return { ok: false, errors };
  if (rec.contract !== CONTRACT_VERSION) err('bad_contract', 'contract');
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{1,62}$/.test(rec.source_code)) err('bad_source_code', 'source_code');
  if (typeof rec.external_id !== 'string' || rec.external_id.length < 1 || rec.external_id.length > MAX_EXTERNAL_ID
      || !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(rec.external_id)) err('bad_external_id', 'external_id');
  if (!RECORD_KINDS.includes(rec.record_kind)) err('bad_record_kind', 'record_kind');
  if (!VERIFICATION_STATES.includes(rec.verification)) err('bad_verification', 'verification');

  const textOk = (v, path, max = MAX_FIELD_CHARS) => {
    if (v === null) return;
    if (typeof v !== 'string' || v.length === 0 || v.length > max || v !== v.trim() || CONTROL.test(v) || INVISIBLE.test(v)) err('bad_text', path);
    else if (INSTRUCTION_LIKE.test(v) || MARKUP.test(v) || URL_LIKE.test(v) || EMAIL_LIKE.test(v) || FORMULA_LIKE.test(v)) err('unsafe_text', path);
  };
  for (const k of ['producer', 'wine', 'geography', 'classification']) {
    if (rec[k] === null || typeof rec[k] !== 'object' || Array.isArray(rec[k])) err('bad_block', k);
  }
  textOk(rec.producer?.name ?? null, 'producer.name');
  textOk(rec.producer?.external_id ?? null, 'producer.external_id', MAX_EXTERNAL_ID);
  for (const k of ['name', 'display_name']) textOk(rec.wine?.[k] ?? null, `wine.${k}`);
  for (const k of ['country', 'region', 'sub_region', 'site', 'parcel', 'appellation']) textOk(rec.geography?.[k] ?? null, `geography.${k}`);
  for (const k of ['colour', 'type', 'sub_type', 'designation', 'classification']) textOk(rec.classification?.[k] ?? null, `classification.${k}`);

  const lwin = rec.wine?.lwin7 ?? null;
  if (lwin !== null && (typeof lwin !== 'string' || !/^\d{7}$/.test(lwin))) err('bad_lwin', 'wine.lwin7');
  const aliases = rec.wine?.lwin_aliases ?? [];
  if (!Array.isArray(aliases) || aliases.length > 20 || aliases.some((a) => typeof a !== 'string' || !/^\d{7}$/.test(a))) err('bad_lwin_aliases', 'wine.lwin_aliases');
  if (lwin !== null && Array.isArray(aliases) && aliases.length > 0 && !aliases.includes(lwin)) err('lwin_not_in_aliases', 'wine.lwin7');

  const v = rec.vintage;
  if (!v || typeof v !== 'object') err('bad_vintage', 'vintage');
  else {
    if (v.year !== null && (!Number.isInteger(v.year) || v.year < 1800 || v.year > 2100)) err('bad_vintage_year', 'vintage.year');
    if (v.non_vintage !== null && typeof v.non_vintage !== 'boolean') err('bad_non_vintage', 'vintage.non_vintage');
    if (v.year !== null && v.non_vintage === true) err('vintage_contradiction', 'vintage');
    if ((v.year !== null || v.non_vintage === true) && !['explicit_field', 'name_suffix_unverified'].includes(v.basis)) err('vintage_without_basis', 'vintage.basis');
  }
  const f = rec.format;
  if (!f || typeof f !== 'object') err('bad_format', 'format');
  else {
    if (f.volume_ml !== null && (!Number.isInteger(f.volume_ml) || f.volume_ml < 50 || f.volume_ml > 30000)) err('bad_volume', 'format.volume_ml');
    if (f.units_per_pack !== null && (!Number.isInteger(f.units_per_pack) || f.units_per_pack < 1 || f.units_per_pack > 100)) err('bad_units_per_pack', 'format.units_per_pack');
  }
  if (!Array.isArray(rec.barcodes) || rec.barcodes.length > 5) err('bad_barcodes', 'barcodes');
  else {
    rec.barcodes.forEach((b, i) => {
      if (!b || typeof b.raw !== 'string' || typeof b.valid !== 'boolean' || (b.valid && !/^\d{14}$/.test(b.key14 ?? ''))) err('bad_barcode', `barcodes.${i}`);
    });
  }
  if (rec.record_kind === 'wine_identity' && (rec.barcodes?.length ?? 0) > 0) err('identity_with_barcode', 'barcodes');
  if (rec.grapes !== undefined && rec.grapes !== null) {
    if (!Array.isArray(rec.grapes) || rec.grapes.length > 20
        || rec.grapes.some((g) => !g || typeof g !== 'object' || typeof g.name !== 'string' || g.name.trim().length < 2 || g.name.trim().length > 80 || /[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/.test(g.name) || !/[\p{L}\p{N}]/u.test(g.name)
          || Object.keys(g).some((k) => k !== 'name' && k !== 'percent')
          || (g.percent !== undefined && g.percent !== null && (typeof g.percent !== 'number' || !(g.percent > 0) || g.percent > 100)))) err('bad_grapes', 'grapes');
    else {
      if (rec.grapes.reduce((t, g) => t + (typeof g.percent === 'number' ? g.percent : 0), 0) > 100.5) err('grapes_percent_over_100', 'grapes');
      // lo stesso vitigno due volte (stesso nome): il database scarterebbe l'intera composizione senza segnalarlo
      if (new Set(rec.grapes.map((g) => g.name.trim().toLowerCase())).size !== rec.grapes.length) err('grapes_repeated', 'grapes');
      if (rec.grapes.length > 0 && !GRAPES_SCOPES.includes(rec.grapes_scope)) err('grapes_without_scope', 'grapes_scope');
    }
  }
  if (rec.grapes_scope !== undefined && rec.grapes_scope !== null && (!GRAPES_SCOPES.includes(rec.grapes_scope) || !Array.isArray(rec.grapes) || rec.grapes.length === 0)) {
    err('bad_grapes_scope', 'grapes_scope');
  }
  if (rec.attributes !== undefined && rec.attributes !== null) {
    if (typeof rec.attributes !== 'object' || Array.isArray(rec.attributes)) err('bad_attributes', 'attributes');
    else if (allowedAttributeKeys) {
      for (const k of Object.keys(rec.attributes)) if (!allowedAttributeKeys.includes(k)) err('attribute_not_licensed', `attributes.${k}`);
    }
  }
  const p = rec.provenance;
  if (!p || typeof p !== 'object' || typeof p.retrieved_at !== 'string' || Number.isNaN(Date.parse(p.retrieved_at))
      || !/^[0-9a-f]{64}$/.test(p.snapshot_sha256 ?? '')) err('bad_provenance', 'provenance');
  const r = rec.rights;
  if (!r || typeof r.license !== 'string' || typeof r.attribution !== 'string' || r.attribution.length === 0) err('bad_rights', 'rights');
  if (Buffer.byteLength(JSON.stringify(rec)) > MAX_RECORD_BYTES) err('record_too_large', '');
  return { ok: errors.length === 0, errors };
}

/** Scheletro vuoto di un record: gli adattatori riempiono solo ciò che la fonte documenta. */
export function blankRecord({ sourceCode, externalId, kind, provenance, rights }) {
  return {
    contract: CONTRACT_VERSION,
    source_code: sourceCode,
    external_id: externalId,
    record_kind: kind,
    producer: { external_id: null, name: null },
    wine: { name: null, display_name: null, lwin7: null, lwin_aliases: [] },
    geography: { country: null, region: null, sub_region: null, site: null, parcel: null, appellation: null },
    classification: { colour: null, type: null, sub_type: null, designation: null, classification: null },
    vintage: { year: null, non_vintage: null, basis: null },
    format: { volume_ml: null, units_per_pack: null },
    barcodes: [],
    provenance,
    rights,
    verification: 'source_declared',
  };
}
