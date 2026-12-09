// WI-EXECUTION-17 [D] — riconoscimento dei prodotti commerciali (BC Liquor) contro le identità note. Dati interamente sintetici.
// Un prodotto commerciale produce al più un CANDIDATO per il curatore: mai un'identità, mai un prezzo realizzato, mai una conversione.
import test from 'node:test';
import assert from 'node:assert/strict';
import { recognizeCommercialProduct, listPriceObservation, commercialBenchmark } from '../acquisition/commercial.mjs';
import { runCli } from '../acquisition/cli.mjs';
import { foldKey } from '../acquisition/contract.mjs';
import { countryKey } from '../acquisition/lwin-index.mjs';

function idx(rows) {
  const byLwin = new Map();
  const byProducer = new Map();
  for (const r of rows) {
    byLwin.set(r.lwin, { lwin: r.lwin, status: 'Live', scope: 'wine', producer: r.producer, wine: r.wine ?? null, country: r.country });
    const c = countryKey(r.country);
    const m = byProducer.get(c) ?? new Map();
    const p = foldKey(r.producer);
    m.set(p, new Set([...(m.get(p) ?? []), r.lwin]));
    byProducer.set(c, m);
  }
  return { byLwin, byProducer, byWine: new Map(), byIdentity: new Map(), stats: { live_wine_records: rows.length } };
}
const INDEX = idx([
  { lwin: '3000001', producer: 'Penfolds', wine: 'Grange', country: 'Australia' },
  { lwin: '3000002', producer: 'Penfolds', wine: 'Bin 389', country: 'Australia' },
  { lwin: '3000003', producer: 'Sandhill', wine: 'Syrah', country: 'Canada' },
  { lwin: '3000004', producer: 'Tantalus', wine: 'Pinot Noir', country: 'Canada' },
  { lwin: '3000005', producer: 'Tantalus', wine: 'Old Vines Riesling', country: 'Canada' },
  { lwin: '3000006', producer: 'Tantalus', wine: 'Riesling', country: 'Canada' },
  { lwin: '3000007', producer: 'Chateau Lafite Rothschild', wine: null, country: 'France' },
  { lwin: '3000008', producer: 'Pauillac', wine: null, country: 'France' },
  { lwin: '3000009', producer: 'Cantine', wine: 'Qualcosa', country: 'Italy' },
  { lwin: '3000010', producer: 'Bollinger', wine: 'Special Cuvee', country: 'France' },
  { lwin: '3000011', producer: 'Bollinger', wine: 'Special', country: 'France' },
  { lwin: '3000012', producer: 'Tantalus', wine: 'Pinot Gris', country: 'Canada' },
]);
const prod = (display_name, country, extra = {}) => ({ source_code: 'BCLIQUOR-PRICELIST', external_id: '1', wine: { display_name }, geography: { country }, format: { volume_ml: 750 }, vintage: { year: null, non_vintage: null, basis: null }, ...extra });

test('candidato forte: produttore unico e UN vino fra quelli più specifici; mai una conferma', () => {
  const r = recognizeCommercialProduct(prod('SHIRAZ - PENFOLDS GRANGE 2018', 'AUSTRALIA'), INDEX);
  assert.equal(r.cls, 'producer_wine_candidate');
  assert.equal(r.producer.key, 'penfolds');
  assert.deepEqual(r.candidates[0].lwins, ['3000001']);
  assert.equal(r.candidates[0].name_key, 'grange');
});

test('il candidato più specifico prevale su quello contenuto («special cuvee» su «special»)', () => {
  const r = recognizeCommercialProduct(prod('BOLLINGER - SPECIAL CUVEE BRUT', 'FRANCE'), INDEX);
  assert.equal(r.cls, 'producer_wine_candidate');
  assert.equal(r.candidates[0].name_key, 'special cuvee');
});

test('solo produttore: nessun vino noto del produttore nel nome; vino di UN termine con parole non spiegate non identifica il vino', () => {
  assert.equal(recognizeCommercialProduct(prod('SHIRAZ - PENFOLDS SOMETHING NEW 2019', 'AUSTRALIA'), INDEX).cls, 'producer_only');
  const weak = recognizeCommercialProduct(prod('SANDHILL - SMALL LOTS SYRAH SANDHILL ESTATE 2019', 'CANADA'), INDEX);
  assert.equal(weak.cls, 'producer_only');
  assert.ok(weak.evidence.weak_single_term_match);
});

test('più vini ugualmente specifici → ambiguo; nessun produttore → niente; paese diverso → niente', () => {
  assert.equal(recognizeCommercialProduct(prod('TANTALUS - PINOT NOIR PINOT GRIS', 'CANADA'), INDEX).cls, 'producer_wine_ambiguous');
  assert.equal(recognizeCommercialProduct(prod('SOCONOSCIUTO - VINO ROSSO', 'ITALY'), INDEX).cls, 'no_producer');
  assert.equal(recognizeCommercialProduct(prod('SHIRAZ - PENFOLDS GRANGE 2018', 'ITALY'), INDEX).cls, 'no_producer');
  assert.equal(recognizeCommercialProduct(prod('PENFOLDS GRANGE', null), INDEX).cls, 'no_producer');
});

test('denominazione e produttore entrambi noti: il produttore dopo il trattino vince; un «produttore» fatto di parole generiche non esiste', () => {
  const r = recognizeCommercialProduct(prod('PAUILLAC - CHATEAU LAFITE ROTHSCHILD 2018', 'FRANCE'), INDEX);
  assert.equal(r.cls, 'producer_only');
  assert.equal(r.producer.key, 'chateau lafite rothschild');
  assert.equal(recognizeCommercialProduct(prod('AMARONE CLASSICO - CANTINE DELIBORI', 'ITALY'), INDEX).cls, 'no_producer');
});

test('un prodotto commerciale non diventa mai un\'identità: l\'esito non porta campi d\'identità né LWIN da collegare', () => {
  const r = recognizeCommercialProduct(prod('SHIRAZ - PENFOLDS GRANGE 2018', 'AUSTRALIA'), INDEX);
  assert.equal('wine_id' in r, false);
  assert.equal('identity' in r, false);
  assert.ok(['producer_wine_candidate', 'producer_wine_ambiguous', 'producer_only', 'producer_ambiguous', 'no_producer'].includes(r.cls));
});

const WINE_ID = '11111111-2222-4333-8444-555555555555';
const REC = { source_code: 'BCLIQUOR-PRICELIST', external_id: '175430', format: { volume_ml: 750 }, vintage: { year: 2018, non_vintage: null, basis: 'name_suffix_unverified' } };
const ECON = { amount_cents: 4999, currency: 'CAD', tax_included: false, listing_month: '2026-08' };

test('osservazione di listino: retail pubblicato, CAD, imposte escluse, nessuna conversione; l\'annata dal nome non viaggia', () => {
  const p = listPriceObservation({ record: REC, economic: ECON, wineId: WINE_ID, observedAt: '2026-08-15T00:00:00Z' });
  assert.equal(p.categoria, 'retail_pubblicato');
  assert.equal(p.valuta, 'cad');
  assert.equal(p.importo_cents, 4999);
  assert.equal(p.imposte_incluse, false);
  assert.equal(p.formato_ml, 750);
  assert.equal('annata' in p, false, 'un\'annata ricavata dal nome è un\'ipotesi, non una prova');
  assert.equal(p.vino_id, WINE_ID);
  const explicit = listPriceObservation({ record: { ...REC, vintage: { year: 2019, basis: 'explicit_field' } }, economic: ECON, wineId: WINE_ID, observedAt: '2026-08-15T00:00:00Z' });
  assert.equal(explicit.annata, 2019);
});

test('osservazione di listino: senza identità collegata, con altra valuta, con imposte incluse o con importo non valido si rifiuta', () => {
  const base = { record: REC, economic: ECON, wineId: WINE_ID, observedAt: 'x' };
  assert.throws(() => listPriceObservation({ ...base, wineId: null }), /identità collegata/);
  assert.throws(() => listPriceObservation({ ...base, wineId: 'non-un-uuid' }), /identità collegata/);
  assert.throws(() => listPriceObservation({ ...base, economic: { ...ECON, currency: 'EUR' } }), /nessuna conversione/);
  assert.throws(() => listPriceObservation({ ...base, economic: { ...ECON, tax_included: true } }), /imposte/);
  assert.throws(() => listPriceObservation({ ...base, economic: { ...ECON, tax_included: null } }), /imposte/);
  assert.throws(() => listPriceObservation({ ...base, economic: { ...ECON, amount_cents: 0 } }), /importo/);
  assert.throws(() => listPriceObservation({ ...base, economic: { ...ECON, amount_cents: 49.99 } }), /importo/);
});

test('benchmark commerciale: deterministico (stesso esito a ogni esecuzione), precisione misurata, controlli negativi senza candidati', () => {
  const rows = [];
  const names = ['Grange', 'Bin Uno', 'Cuvee Rara', 'Vigna Alta', 'Selezione Oro', 'Riserva Speciale', 'Terra Rossa', 'Colle Bello'];
  const producers = ['Penfolds', 'Tantalus', 'Bollinger', 'Argiano', 'Gabbiano', 'Bolla', 'Dereszla', 'Faustino'];
  producers.forEach((p, i) => names.forEach((w, j) => rows.push({ lwin: String(4000000 + i * 10 + j), producer: p, wine: w, country: i % 2 ? 'France' : 'Italy' })));
  const ix = idx(rows);
  const a = commercialBenchmark(ix, { n: 40 });
  const b = commercialBenchmark(ix, { n: 40 });
  assert.deepEqual(a, b);
  assert.equal(a.cases, 40);
  assert.equal(a.candidate_wrong, 0);
  assert.equal(a.precision_of_candidates_pct, 100);
  assert.equal(a.negative_controls.candidates, 0);
  assert.ok(a.candidate > 0);
});

test('CLI: il comando benchmark legge il solo file LWIN, non scrive nulla e stampa le misure', async () => {
  const lines = [];
  const rows = [{ lwin: '5000001', producer: 'Penfolds', wine: 'Grange', country: 'Australia' }, { lwin: '5000002', producer: 'Tantalus', wine: 'Riesling', country: 'Canada' }];
  const ix = idx(rows);
  const r = await runCli(['benchmark', 'finto.xlsx', '--n', '10'], {
    buildLwinIndex: async () => ix, now: () => new Date('2026-12-09T00:00:00Z'), env: {}, sleep: async () => {}, fetch: async () => { throw new Error('rete non ammessa'); },
    write: (l) => lines.push(l),
  });
  assert.equal(r.code, 0, JSON.stringify(r.body));
  assert.equal(r.body.esito, 'benchmark');
  assert.equal(r.body.scritture_database, 0);
  assert.equal(r.body.risultato.cases, 2);
});
