// WI-EXECUTION-16 — indice OFFLINE del file LWIN locale già autorizzato (lo stesso, per hash, importato in Production).
//
// Serve SOLO a misurare la sovrapposizione fra una fonte e LWIN quando il catalogo canonico è vuoto (Production: 0 vini).
// Non scrive nulla, non apre connessioni, non rilegge il database di Production e non lo riesporta. L'hash del file è verificato
// contro quello registrato: un file diverso non si usa.
import { iterateRecords, sha256File } from '../lib/import.mjs';
import { foldKey } from './contract.mjs';

export const LWIN_FILE_SHA256 = '7669ceab4e815716aa6c90643c117f3da7c7daeaa202ecd3f7cfbc4db7fd488e';

const tokens = (s) => foldKey(s).split(' ').filter(Boolean);

/**
 * `{ byLwin, byProducer, byIdentity, countries, stats }`. Una sola passata in streaming. Si tengono solo i campi d'identità.
 * `byProducer`: paese → (chiave produttore → Set di LWIN-7). `byIdentity`: «paese|produttore|vino» → [LWIN-7].
 */
export async function buildLwinIndex(path, { expectedSha256 = LWIN_FILE_SHA256, onProgress = () => {} } = {}) {
  const { sha256, size } = await sha256File(path);
  if (expectedSha256 && sha256 !== expectedSha256) throw new Error('lwin-index: hash del file LWIN diverso dall\'atteso');
  const byLwin = new Map();
  const byProducer = new Map();
  const byIdentity = new Map();
  const countries = new Map();
  let rows = 0;
  let wineScope = 0;
  for await (const { record } of iterateRecords(path)) {
    rows += 1;
    if (rows % 50000 === 0) onProgress({ rows });
    if (!record) continue;
    if (!byLwin.has(record.lwin)) {
      byLwin.set(record.lwin, {
        lwin: record.lwin, status: record.status, scope: record.scope, producer: record.producer_name, wine: record.wine, country: record.country,
        region: record.region, sub_region: record.sub_region, site: record.site, parcel: record.parcel, colour: record.colour, sub_type: record.sub_type,
        designation: record.designation, classification: record.classification, reference: record.reference_lwin,
      });
    }
    if (record.scope !== 'wine' || record.status !== 'Live') continue;
    wineScope += 1;
    const c = countryKey(record.country);
    countries.set(c, (countries.get(c) ?? 0) + 1);
    const p = foldKey(record.producer_name);
    if (p) {
      let m = byProducer.get(c);
      if (!m) byProducer.set(c, (m = new Map()));
      let set = m.get(p);
      if (!set) m.set(p, (set = new Set()));
      set.add(record.lwin);
      const w = foldKey(record.wine);
      if (w) {
        const k = `${c}|${p}|${w}`;
        const arr = byIdentity.get(k);
        if (arr) arr.push(record.lwin);
        else byIdentity.set(k, [record.lwin]);
      }
    }
  }
  return { byLwin, byProducer, byIdentity, countries, stats: { file_sha256: sha256, size_bytes: size, rows, live_wine_records: wineScope, distinct_countries: countries.size } };
}

/** Due nomi di produttore sono coerenti se uguali o se l'insieme dei termini dell'uno contiene quello dell'altro (almeno 2 termini o uguaglianza). */
export function producerCoherent(a, b) {
  const ta = tokens(a);
  const tb = tokens(b);
  if (ta.length === 0 || tb.length === 0) return false;
  if (ta.join(' ') === tb.join(' ')) return true;
  const [small, big] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  if (small.length < 2) return false;
  return small.every((t) => big.includes(t));
}

/** Parole d'impresa e di legame che non distinguono un produttore (tabella chiusa; solo ciò che è stato osservato nei dati). */
const GENERIC_PRODUCER_WORDS = new Set([
  'cantina', 'cantine', 'azienda', 'agricola', 'agricole', 'agraria', 'tenuta', 'tenute', 'fattoria', 'societa', 'soc', 'coop', 'cooperativa',
  'vini', 'vino', 'vigneti', 'vigne', 'vitivinicola', 'casa', 'castello', 'domaine', 'chateau', 'bodega', 'bodegas', 'weingut',
  'srl', 'spa', 'snc', 'sas', 'di', 'del', 'della', 'dei', 'delle', 'de', 'la', 'il', 'le', 'lo', 'e', 'and', 'the', 'et', 'fratelli', 'f', 'lli', 'figli',
]);
const distinctive = (s) => tokens(s).filter((t) => !GENERIC_PRODUCER_WORDS.has(t));

/**
 * Relazione fra due nomi di produttore: 'same' (coerenza forte, come producerCoherent), 'variant' (stesso nucleo distintivo con
 * parole d'impresa diverse: «Bertani» / «Cantine Bertani» — è un caso da curatore, MAI una conferma automatica) o 'different'.
 */
export function producerRelation(a, b) {
  if (producerCoherent(a, b)) return 'same';
  const da = distinctive(a);
  const db = distinctive(b);
  if (da.length === 0 || db.length === 0) return 'different';
  const [small, big] = da.length <= db.length ? [da, db] : [db, da];
  if (small.every((t) => big.includes(t)) && small.some((t) => t.length >= 4)) return 'variant';
  return 'different';
}

/** Corrispondenze di nome: nomi di paese diversi fra fonti per lo stesso paese reale (tabella chiusa, solo ciò che è stato osservato). */
const COUNTRY_ALIASES = new Map([
  ['united states of america', 'united states'], ['usa', 'united states'], ['us', 'united states'],
  ['uk', 'united kingdom'], ['great britain', 'united kingdom'], ['republic of south africa', 'south africa'],
]);
export const countryKey = (name) => {
  const k = foldKey(name);
  return COUNTRY_ALIASES.get(k) ?? k;
};
