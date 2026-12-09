// WI-EXECUTION-16 — misure di capacità di una fonte, per CATEGORIA DISTINTA (mai sommate fra categorie).
//
// Le categorie non si sommano per gonfiare il catalogo: record sorgente, produttori distinti, identità di vino distinte,
// annate, formati, SKU, codici a barre, osservazioni economiche e attributi sono conteggi separati. Ogni percentuale dichiara
// il suo denominatore. Il confronto con LWIN è OFFLINE (file locale autorizzato): non è un abbinamento al catalogo canonico.
import { foldKey } from './contract.mjs';
import { producerRelation, wineNameRelation, countryRelation, lwinDecision, countryKey } from './lwin-index.mjs';

const pct = (n, d) => (d === 0 ? null : Math.round((n / d) * 1000) / 10);
const bump = (o, k, by = 1) => { const key = k in Object.prototype ? `~${k}` : k; o[key] = (o[key] ?? 0) + by; };

/**
 * Esito d'abbinamento di un'identità ELID verso LWIN, nell'ordine di evidenza del mandato (senza catalogo canonico). WI-EXECUTION-17:
 * stessa semantica di `catalog.source_record_match`. Un LWIN dichiarato si CONFERMA solo con produttore, nome del vino e paese coerenti;
 * senza LWIN l'identità si cerca fra i record LWIN vivi (produttore same|variant + nome uguale + paese non contraddittorio).
 */
export function classifyElidAgainstLwin(rec, idx) {
  const aliases = rec.wine.lwin_aliases ?? [];
  const single = rec.wine.lwin7;
  const country = rec.geography.country;
  if (!rec.producer.name || (!rec.wine.name && !single)) return { cls: 'insufficient_data' };
  if (single) {
    const l = idx.byLwin.get(single);
    if (!l) return { cls: 'lwin_unknown_in_snapshot', lwin: single };
    if (l.status === 'Deleted') return { cls: 'lwin_deleted', lwin: single };
    if (l.status === 'Combined') return { cls: 'lwin_combined', lwin: single, into: l.reference };
    const producer = producerRelation(rec.producer.name, l.producer);
    const name = wineNameRelation(rec.wine.name, l.wine);
    const ctry = countryRelation(country, l.country);
    const decision = lwinDecision(producer, name, ctry);
    const detail = { lwin: single, match: l, producer_relation: producer, name_relation: name, country_relation: ctry };
    if (decision === 'lwin_confirmed') return { cls: 'lwin_confirmed', ...detail };
    return decision === 'lwin_probable_variant' ? { cls: 'lwin_probable_variant', ...detail } : { cls: 'lwin_conflict', ...detail };
  }
  if (!rec.wine.name) return { cls: 'insufficient_data' };
  if (aliases.length > 1) {
    const live = aliases.filter((a) => idx.byLwin.get(a)?.status === 'Live');
    return { cls: 'lwin_multiple_aliases', aliases, live };
  }
  const candidates = idx.byWine?.get(foldKey(rec.wine.name)) ?? [];
  const hits = [];
  let best = 'variant';
  for (const c of candidates) {
    const rel = producerRelation(rec.producer.name, c.producer);
    if (rel === 'different' || countryRelation(country, c.country) === 'different') continue;
    hits.push(c.lwin);
    if (rel === 'same') best = 'same';
  }
  if (hits.length) return { cls: 'lwin_identity_match', lwins: hits.slice(0, 20), matches_total: hits.length, producer_relation: best };
  const prod = idx.byProducer.get(countryKey(country))?.get(foldKey(rec.producer.name));
  return { cls: prod ? 'new_wine_known_producer' : 'new_identity_candidate', producer_lwins: prod ? prod.size : 0 };
}

export function measureElid(records, idx) {
  const out = { records: records.length };
  const classes = {};
  const producers = new Set();
  const identityKeys = new Map();
  const incremental = { site: 0, parcel: 0, designation: 0, classification: 0, colour: 0, sub_type: 0 };
  const attributeConflicts = { designation: 0, classification: 0, colour: 0, sub_type: 0, region: 0 };
  const lwinAliasesExtra = { records_with_multiple_aliases: 0 };
  let withLwin = 0;
  let withoutLwin = 0;
  const countries = {};
  for (const rec of records) {
    if (rec.producer.name) producers.add(`${countryKey(rec.geography.country)}|${foldKey(rec.producer.name)}`);
    bump(countries, rec.geography.country ?? '(vuoto)');
    if (rec.wine.lwin7 || (rec.wine.lwin_aliases ?? []).length > 0) withLwin += 1;
    else withoutLwin += 1;
    const k = `${countryKey(rec.geography.country)}|${foldKey(rec.producer.name)}|${foldKey(rec.wine.name)}`;
    // un'identità incompleta (senza produttore o nome) non ha chiave: non è «duplicata» di un'altra incompleta
    if (rec.producer.name && rec.wine.name) identityKeys.set(k, [...(identityKeys.get(k) ?? []), rec.external_id]);
    const r = classifyElidAgainstLwin(rec, idx);
    bump(classes, r.cls);
    if ((rec.wine.lwin_aliases ?? []).length > 1) lwinAliasesExtra.records_with_multiple_aliases += 1;
    if (r.cls === 'lwin_confirmed') {
      for (const f of ['site', 'parcel']) if (rec.geography[f] && !r.match[f]) incremental[f] += 1;
      for (const f of ['designation', 'classification', 'sub_type', 'colour']) {
        if (rec.classification[f] && !r.match[f]) incremental[f] += 1;
        if (rec.classification[f] && r.match[f] && foldKey(rec.classification[f]) !== foldKey(r.match[f])) attributeConflicts[f] += 1;
      }
      if (rec.geography.region && r.match.region && foldKey(rec.geography.region) !== foldKey(r.match.region)) attributeConflicts.region += 1;
    }
  }
  const dupGroups = [...identityKeys.values()].filter((g) => g.length > 1);
  out.distinct = {
    elid_identities: records.length,
    producers: producers.size,
    identity_keys_producer_wine_country: identityKeys.size,
  };
  out.with_lwin = { records_with_any_lwin: withLwin, records_without_lwin: withoutLwin, pct_with_lwin_of_records: pct(withLwin, records.length) };
  out.against_lwin_offline = { classes, lwin_file_live_wine_records: idx.stats.live_wine_records };
  out.possible_duplicates_within_source = { groups: dupGroups.length, records_involved: dupGroups.reduce((a, g) => a + g.length, 0) };
  out.incremental_attributes_over_lwin_on_confirmed = incremental;
  out.attribute_conflicts_with_lwin_on_confirmed = attributeConflicts;
  out.vintages_available = 0; // il catalogo non porta annate: le schede d'annata non sono state richieste (licenza)
  out.formats_available = 0;
  out.countries = countries;
  out.new_identity_candidates_note = 'candidate = nessun LWIN documentato e nessuna identità uguale nel file LWIN; NON sono vini nuovi finché la curatela non li conferma';
  return out;
}

const FIELD_PATHS = {
  country: (r) => r.geography.country, producer: (r) => r.producer.name, wine_name: (r) => r.wine.name, display_name: (r) => r.wine.display_name,
  volume_ml: (r) => r.format.volume_ml, gtin: (r) => (r.barcodes[0] ? r.barcodes[0].raw : null), vintage: (r) => r.vintage.year,
  type: (r) => r.classification.type, classification: (r) => r.classification.classification,
};

/** Produttori riconoscibili in un nome commerciale: sequenze di termini che sono ESATTAMENTE un produttore LWIN dello stesso paese. */
export function recognizeProducers(name, country, idx) {
  const m = idx.byProducer.get(countryKey(country));
  if (!m) return [];
  const t = foldKey(name).split(' ').filter(Boolean);
  const found = new Map();
  for (let len = Math.min(5, t.length); len >= 1; len -= 1) {
    for (let i = 0; i + len <= t.length; i += 1) {
      const gram = t.slice(i, i + len).join(' ');
      // un solo termine corto o generico non è evidenza di un produttore
      if (len === 1 && gram.length < 5) continue;
      const hit = m.get(gram);
      if (hit) found.set(gram, hit);
    }
  }
  // un produttore contenuto in un altro più lungo già trovato non conta a sé
  const grams = [...found.keys()];
  // confronto per termini interi: «rossi» non è contenuto in «rossini»
  return grams.filter((g) => !grams.some((o) => o !== g && ` ${o} `.includes(` ${g} `))).map((g) => ({ key: g, lwins: found.get(g).size }));
}

export function measureBcl(records, economic, idx) {
  const n = records.length;
  const gtinKeys = new Map();
  let withBarcode = 0;
  let validGtin = 0;
  let invalidGtin = 0;
  let zeroPadded = 0;
  const volumes = {};
  const missing = Object.fromEntries(Object.keys(FIELD_PATHS).map((k) => [k, 0]));
  let vintageHinted = 0;
  const producers = { none: 0, unique: 0, ambiguous: 0 };
  const producerKeys = new Set();
  const byCountry = {};
  for (const rec of records) {
    for (const [k, get] of Object.entries(FIELD_PATHS)) if (get(rec) === null || get(rec) === undefined) missing[k] += 1;
    if (rec.barcodes.length) {
      withBarcode += 1;
      const b = rec.barcodes[0];
      if (b.valid) {
        validGtin += 1;
        if (b.zero_padded) zeroPadded += 1;
        gtinKeys.set(b.key14, [...(gtinKeys.get(b.key14) ?? []), rec.external_id]);
      } else invalidGtin += 1;
    }
    bump(volumes, rec.format.volume_ml ?? 'ignoto');
    if (rec.vintage.year !== null) vintageHinted += 1;
    const found = recognizeProducers(rec.wine.display_name, rec.geography.country, idx);
    if (found.length === 0) producers.none += 1;
    else if (found.length === 1 && found[0].lwins >= 1) {
      producers.unique += 1;
      producerKeys.add(`${countryKey(rec.geography.country)}|${found[0].key}`);
    } else producers.ambiguous += 1;
    bump(byCountry, rec.geography.country ?? '(vuoto)');
  }
  const sharedGtins = [...gtinKeys.values()].filter((g) => g.length > 1);
  return {
    records: n,
    distinct: { skus: new Set(records.map((r) => r.external_id)).size, valid_gtin_keys: gtinKeys.size, producers_recognized_unique: producerKeys.size },
    barcodes: { records_with_barcode: withBarcode, valid: validGtin, invalid: invalidGtin, zero_padded_restored: zeroPadded, gtin_shared_by_multiple_skus: sharedGtins.length,
      skus_involved_in_shared_gtins: sharedGtins.reduce((a, g) => a + g.length, 0), pct_valid_of_records: pct(validGtin, n) },
    missing_fields_pct: Object.fromEntries(Object.entries(missing).map(([k, v]) => [k, pct(v, n)])),
    vintage_hints_unverified: { records: vintageHinted, pct_of_records: pct(vintageHinted, n) },
    formats_ml: Object.fromEntries(Object.entries(volumes).sort((a, b) => b[1] - a[1]).slice(0, 12)),
    producer_recognition_against_lwin: { ...producers, pct_unique_of_records: pct(producers.unique, n),
      note: 'riconoscimento per sequenza esatta di termini LWIN nello stesso paese: stima di misura, NON evidenza sufficiente per creare identità' },
    economic: { price_rows: economic.length, pct_of_records: pct(economic.length, n), currency: 'CAD', tax_included: false, kind: 'retail_list_price' },
    resolvable_identities: { with_unique_producer_and_wine_name: 0,
      note: 'il file non separa produttore e nome del vino: nessuna identità di vino è risolvibile dal solo file; i prodotti sono prove commerciali' },
    by_country_top: Object.fromEntries(Object.entries(byCountry).sort((a, b) => b[1] - a[1]).slice(0, 10)),
  };
}
