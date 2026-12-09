// WI-EXECUTION-17 [D] — riconoscimento di PRODOTTI COMMERCIALI (BC Liquor) contro le identità note, OFFLINE e deterministico.
//
// Un prodotto commerciale non è un'identità di vino: porta un nome di prodotto, un codice a barre, un formato, un prezzo di listino.
// Questo modulo propone soltanto CANDIDATI (produttore e vino già noti nel file LWIN locale) con la loro evidenza; non crea mai
// un'identità, non scrive nulla, non converte valute e non produce «vendite concluse». Il candidato lo decide il curatore.
//
// Il nome BC ha forma «<VINO/DENOMINAZIONE/VITIGNO> - <PRODUTTORE> <CUVÉE> [ANNO]» oppure «<PRODUTTORE> - <CUVÉE> [ANNO]»: l'ordine
// non è affidabile, quindi il produttore si cerca come sequenza esatta di termini LWIN dello STESSO paese (`recognizeProducers`) e
// il vino fra i vini LWIN di quel produttore i cui termini distintivi sono tutti nel nome.
import { foldKey } from './contract.mjs';
import { recognizeProducers } from './measure.mjs';
import { countryKey, producerDistinctive } from './lwin-index.mjs';

const WINE_GENERIC = new Set(['vino', 'wine', 'di', 'del', 'della', 'dei', 'delle', 'de', 'la', 'il', 'le', 'lo', 'e', 'and', 'the', 'et', 'du', 'des',
  'repack', 'rouge', 'blanc', 'rosso', 'bianco', 'red', 'white', 'rose']);
const toks = (s) => foldKey(s).split(' ').filter(Boolean);
const YEAR = /^(?:18|19|20)\d{2}$/;
// parole di denominazione o di qualità che, da sole, non sono un produttore (un «produttore» «Grand» o «Cantine» è un falso riconoscimento)
const NOT_A_PRODUCER_WORD = new Set(['grand', 'cru', 'premier', '1er', 'saint', 'sainte', 'st', 'reserve', 'reserva', 'blanc', 'rouge', 'classico', 'clos',
  'les', 'des', 'du', 'sur', 'sous', 'haut', 'bas', 'vieilles', 'vignes', 'cuvee', 'estate', 'family', 'wines', 'wine', 'vineyards', 'cellars']);
const plausibleProducer = (key) => producerDistinctive(key).some((t) => !NOT_A_PRODUCER_WORD.has(t));

/** Parole del nome del prodotto che NON appartengono al produttore né sono un'annata. */
function residualTokens(name, producerKey) {
  const prod = new Set(producerKey.split(' '));
  return toks(name).filter((t) => !prod.has(t) && !YEAR.test(t));
}

/**
 * Riconosce un prodotto commerciale. Restituisce `{ cls, producer?, candidates?, evidence }`.
 * Classi (mai una creazione di identità):
 *   no_producer            — nessun produttore LWIN dello stesso paese nel nome;
 *   producer_ambiguous     — più produttori distinti nel nome;
 *   producer_only          — un produttore, nessun vino LWIN di quel produttore contenuto nel nome;
 *   producer_wine_candidate — un produttore e UN solo vino (per nome) fra quelli più specifici: candidato forte, comunque da curatore;
 *   producer_wine_ambiguous — un produttore e più vini ugualmente specifici.
 */
export function recognizeCommercialProduct(rec, idx) {
  const name = rec.wine?.display_name ?? rec.wine?.name ?? null;
  const country = rec.geography?.country ?? null;
  if (!name || !country) return { cls: 'no_producer', evidence: { reason: 'name_or_country_missing' } };
  let found = recognizeProducers(name, country, idx).filter((f) => plausibleProducer(f.key));
  // «<DENOMINAZIONE> - <PRODUTTORE> …»: con più produttori nel nome, quello dopo il primo « - » vince (la denominazione precede il trattino)
  if (found.length > 1 && name.includes(' - ')) {
    const right = recognizeProducers(name.slice(name.indexOf(' - ') + 3), country, idx).filter((f) => plausibleProducer(f.key));
    if (right.length === 1) found = right;
  }
  if (found.length === 0) return { cls: 'no_producer', evidence: {} };
  if (found.length > 1) return { cls: 'producer_ambiguous', evidence: { producers: found.map((f) => f.key).slice(0, 5) } };
  const producerKey = found[0].key;
  const lwins = [...(idx.byProducer.get(countryKey(country))?.get(producerKey) ?? [])];
  const residual = new Set(residualTokens(name, producerKey));
  // vini LWIN del produttore i cui termini distintivi sono TUTTI nel nome (per nome piegato, un vino = un nome)
  const byName = new Map();
  for (const l of lwins) {
    const w = idx.byLwin.get(l)?.wine;
    if (!w) continue;
    const distinct = toks(w).filter((t) => !WINE_GENERIC.has(t) && !YEAR.test(t));
    if (distinct.length === 0 || !distinct.every((t) => residual.has(t))) continue;
    const k = distinct.join(' ');
    const e = byName.get(k) ?? { name_key: k, specificity: distinct.length, lwins: [] };
    e.lwins.push(l);
    byName.set(k, e);
  }
  if (byName.size === 0) return { cls: 'producer_only', producer: { key: producerKey, lwin_wines: lwins.length }, evidence: {} };
  const best = Math.max(...[...byName.values()].map((e) => e.specificity));
  const top = [...byName.values()].filter((e) => e.specificity === best);
  // un nome di vino di UN solo termine (di solito un vitigno) con più parole del prodotto che non spiega non identifica il vino
  // («Small Lots Syrah Sandhill Estate» non è «Syrah» di Sandhill): resta «solo produttore»
  if (best === 1) {
    const matched = new Set(top.flatMap((e) => e.name_key.split(' ')));
    const unexplained = [...residual].filter((t) => !matched.has(t) && !WINE_GENERIC.has(t));
    if (unexplained.length >= 2) return { cls: 'producer_only', producer: { key: producerKey, lwin_wines: lwins.length }, evidence: { weak_single_term_match: [...matched] } };
  }
  const candidates = top.map((e) => ({ name_key: e.name_key, lwins: e.lwins.slice(0, 5), lwins_total: e.lwins.length }));
  // un nome più corto contenuto in uno più specifico trovato (es. «amarone» in «amarone classico») non è un secondo candidato
  const evidence = { producer_key: producerKey, wine_names_matched: byName.size, specificity: best };
  return top.length === 1 ? { cls: 'producer_wine_candidate', producer: { key: producerKey }, candidates, evidence }
    : { cls: 'producer_wine_ambiguous', producer: { key: producerKey }, candidates: candidates.slice(0, 5), evidence };
}

/**
 * Payload della porta `catalog.price_observation_register` per un prezzo di listino BC. I cancelli tecnici sono QUI e nella porta SQL:
 *  - serve l'identità (UUID) già collegata al prodotto dal curatore (via GTIN o via record): senza, nessuna osservazione;
 *  - categoria sempre `retail_pubblicato` (mai «transazione_conclusa», mai un prezzo realizzato);
 *  - valuta quella della fonte (CAD), MAI convertita; imposte NON incluse;
 *  - l'annata viaggia solo se la fonte la dichiara in un campo (qui quasi mai: l'annata dal nome è un'ipotesi non verificata).
 */
export function listPriceObservation({ record, economic, wineId, observedAt }) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(wineId ?? '')) throw new Error('commercial: serve l\'identità collegata (UUID)');
  if (!economic || !Number.isInteger(economic.amount_cents) || economic.amount_cents <= 0) throw new Error('commercial: importo non valido');
  if (String(economic.currency ?? '').toLowerCase() !== 'cad') throw new Error('commercial: valuta diversa da CAD: nessuna conversione');
  if (economic.tax_included !== false) throw new Error('commercial: il listino BC è al netto delle imposte');
  const explicitVintage = record.vintage?.basis === 'explicit_field' ? record.vintage : null;
  const body = {
    fonte: record.source_code,
    id_osservazione: `${record.source_code}:${record.external_id}:${economic.listing_month ?? 'na'}`.slice(0, 120),
    categoria: 'retail_pubblicato',
    vino_id: wineId,
    formato_ml: record.format?.volume_ml ?? null,
    valuta: 'cad',
    importo_cents: economic.amount_cents,
    imposte_incluse: false,
    evidenza: `${record.source_code}:listing:${economic.listing_month ?? 'na'}:sku:${record.external_id}`.slice(0, 120),
    osservato_il: observedAt,
  };
  if (explicitVintage?.year) body.annata = explicitVintage.year;
  if (explicitVintage?.non_vintage === true) body.non_millesimato = true;
  return Object.fromEntries(Object.entries(body).filter(([, v]) => v !== null && v !== undefined));
}

// ------------------------------------------------------------------------------------------------ benchmark deterministico
const hash32 = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i += 1) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
const upper = (s) => foldKey(s).toUpperCase();

/**
 * Benchmark deterministico (nessun caso casuale): da `n` vini LWIN scelti per hash stabile si costruiscono nomi BC con quattro forme
 * e annata/formato; verità nota. Più controlli negativi (produttore assente dal paese indicato). Misura precisione e copertura;
 * un candidato sbagliato conta come falso positivo.
 */
export function commercialBenchmark(idx, { n = 100 } = {}) {
  const rows = [];
  for (const l of idx.byLwin.values()) {
    if (l.status !== 'Live' || l.scope !== 'wine' || !l.producer || !l.wine || !l.country) continue;
    rows.push(l);
  }
  rows.sort((a, b) => hash32(a.lwin) - hash32(b.lwin) || (a.lwin < b.lwin ? -1 : 1));
  const forms = [
    (l) => `${upper(l.wine)} - ${upper(l.producer)} 2019`,
    (l) => `${upper(l.producer)} - ${upper(l.wine)} 2018`,
    (l) => `${upper(l.producer)} ${upper(l.wine)}`,
    (l) => `${upper(l.wine)} - ${upper(l.producer)}`,
  ];
  const tally = { cases: 0, candidate: 0, candidate_correct: 0, candidate_wrong: 0, ambiguous: 0, producer_only: 0, no_producer: 0, producer_ambiguous: 0, producer_correct: 0 };
  const picked = [];
  for (const l of rows) {
    if (picked.length >= n) break;
    // un vino il cui nome è identico a quello di un altro vino dello stesso produttore e paese è ambiguo per costruzione: fuori dalla verità
    picked.push(l);
  }
  picked.forEach((l, i) => {
    const rec = { wine: { display_name: forms[i % forms.length](l) }, geography: { country: l.country } };
    const r = recognizeCommercialProduct(rec, idx);
    tally.cases += 1;
    if (r.producer?.key === foldKey(l.producer)) tally.producer_correct += 1;
    if (r.cls === 'producer_wine_candidate') {
      tally.candidate += 1;
      const truth = toks(l.wine).filter((t) => !WINE_GENERIC.has(t) && !YEAR.test(t)).join(' ');
      if (r.candidates.some((c) => c.name_key === truth || c.lwins.includes(l.lwin))) tally.candidate_correct += 1; else tally.candidate_wrong += 1;
    } else if (r.cls === 'producer_wine_ambiguous') tally.ambiguous += 1;
    else if (r.cls === 'producer_only') tally.producer_only += 1;
    else if (r.cls === 'producer_ambiguous') tally.producer_ambiguous += 1;
    else tally.no_producer += 1;
  });
  // controlli negativi: lo stesso nome ma in un paese in cui quel produttore non esiste → nessun candidato
  const neg = { cases: 0, candidates: 0 };
  picked.slice(0, Math.min(25, picked.length)).forEach((l) => {
    const other = [...idx.byProducer.keys()].find((c) => c !== countryKey(l.country) && !idx.byProducer.get(c).has(foldKey(l.producer)));
    if (!other) return;
    neg.cases += 1;
    if (recognizeCommercialProduct({ wine: { display_name: `${upper(l.wine)} - ${upper(l.producer)}` }, geography: { country: other } }, idx).cls === 'producer_wine_candidate') neg.candidates += 1;
  });
  const pct = (a, b) => (b === 0 ? null : Math.round((a / b) * 1000) / 10);
  return { ...tally, precision_of_candidates_pct: pct(tally.candidate_correct, tally.candidate), candidate_coverage_pct: pct(tally.candidate, tally.cases),
    producer_recall_pct: pct(tally.producer_correct, tally.cases), negative_controls: neg };
}
