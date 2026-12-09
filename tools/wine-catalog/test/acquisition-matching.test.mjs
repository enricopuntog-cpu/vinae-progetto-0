// WI-EXECUTION-17 [B] — matching internazionale attendibile, versione OFFLINE. Le stesse semantiche della funzione SQL
// `catalog.source_record_match` (griglia supabase/tests/wi017b_matching_attendibile.sql): un LWIN dichiarato si conferma solo con
// produttore, NOME e PAESE coerenti; senza LWIN si confronta anche la fonte LWIN. Dati interamente sintetici.
import test from 'node:test';
import assert from 'node:assert/strict';
import { producerRelation, producerCoherent, wineNameRelation, countryRelation, countryKey, lwinDecision } from '../acquisition/lwin-index.mjs';
import { classifyElidAgainstLwin } from '../acquisition/measure.mjs';
import { foldKey } from '../acquisition/contract.mjs';

test('producerRelation: l\'inclusione di parole distintive NON è «stesso produttore»', () => {
  assert.equal(producerRelation('Chateau Latour', 'Chateau Latour Martillac'), 'variant');
  assert.equal(producerRelation('Château Latour Martillac', 'Château Latour'), 'variant');
  assert.equal(producerCoherent('Chateau Latour', 'Chateau Latour Martillac'), false);
  // parole d'impresa in più: ancora lo stesso produttore
  assert.equal(producerRelation('Casa Vinicola Rossi Antica', 'Rossi Antica Casa'), 'same');
  assert.equal(producerRelation('Tenuta San Guido', 'San Guido'), 'same'); // la parola in più è d'impresa
  assert.equal(producerRelation('Tenuta San Guido', 'Guido'), 'variant'); // 1 solo termine distintivo contenuto: caso da curatore
  assert.equal(producerRelation('Cantina Rossi', 'Cantina Bianchi'), 'different');
});

test('wineNameRelation: stessi termini, variante (nome più lungo), diverso, sconosciuto', () => {
  assert.equal(wineNameRelation('Amarone della Valpolicella', 'Amarone Valpolicella'), 'same');
  assert.equal(wineNameRelation('Sassicaia', 'Sassicaia Riserva'), 'variant');
  assert.equal(wineNameRelation('Sassicaia', 'Ornellaia'), 'different');
  assert.equal(wineNameRelation(null, 'Sassicaia'), 'unknown');
  assert.equal(wineNameRelation('Sassicaia', ''), 'unknown');
});

test('countryRelation: alias uniformi; paese mancante non contraddice ma neppure conferma', () => {
  assert.equal(countryKey('USA'), countryKey('United States of America'));
  assert.equal(countryRelation('Italy', 'Italy'), 'same');
  assert.equal(countryRelation('Italy', 'France'), 'different');
  assert.equal(countryRelation('USA', 'United States'), 'same');
  assert.equal(countryRelation(null, 'Italy'), 'unknown');
});

test('lwinDecision: conferma solo con produttore e nome uguali e paese uguale o ignoto', () => {
  assert.equal(lwinDecision('same', 'same', 'same'), 'lwin_confirmed');
  assert.equal(lwinDecision('same', 'same', 'unknown'), 'lwin_confirmed');
  assert.equal(lwinDecision('same', 'unknown', 'same'), 'lwin_probable_variant');
  assert.equal(lwinDecision('variant', 'same', 'same'), 'lwin_probable_variant');
  assert.equal(lwinDecision('same', 'variant', 'same'), 'lwin_probable_variant');
  assert.equal(lwinDecision('same', 'same', 'different'), 'lwin_conflict');
  assert.equal(lwinDecision('same', 'different', 'same'), 'lwin_conflict');
  assert.equal(lwinDecision('different', 'same', 'same'), 'lwin_conflict');
});

// indice sintetico costruito a mano, con la stessa forma di buildLwinIndex
function idx(rows) {
  const byLwin = new Map();
  const byWine = new Map();
  const byProducer = new Map();
  for (const r of rows) {
    byLwin.set(r.lwin, { lwin: r.lwin, status: r.status ?? 'Live', producer: r.producer, wine: r.wine ?? null, country: r.country, reference: r.reference ?? null });
    if ((r.status ?? 'Live') !== 'Live' || !r.wine) continue;
    const w = foldKey(r.wine);
    byWine.set(w, [...(byWine.get(w) ?? []), { lwin: r.lwin, producer: r.producer, country: r.country }]);
    const c = countryKey(r.country);
    const m = byProducer.get(c) ?? new Map();
    const p = foldKey(r.producer);
    m.set(p, new Set([...(m.get(p) ?? []), r.lwin]));
    byProducer.set(c, m);
  }
  return { byLwin, byWine, byProducer, byIdentity: new Map(), stats: { live_wine_records: rows.length } };
}
const rec = (producer, wine, { lwin7 = null, country = 'Italy', aliases = [] } = {}) => ({
  external_id: 'x', producer: { name: producer }, wine: { name: wine, lwin7, lwin_aliases: aliases }, geography: { country, region: null }, classification: {},
});
const INDEX = idx([
  { lwin: '2000001', producer: 'Tenuta San Guido', wine: 'Sassicaia', country: 'Italy' },
  { lwin: '2000002', producer: 'Tenuta San Guido', wine: null, country: 'Italy' },
  { lwin: '2000003', producer: 'Chateau Latour', wine: 'Les Forts de Latour', country: 'France' },
  { lwin: '2000004', producer: 'Vecchio Fuso', wine: 'Fuso', country: 'Italy', status: 'Combined', reference: '2000001' },
]);

test('classifyElidAgainstLwin: LWIN dichiarato con produttore, nome e paese coerenti → confermato', () => {
  const r = classifyElidAgainstLwin(rec('Tenuta San Guido', 'Sassicaia', { lwin7: '2000001' }), INDEX);
  assert.equal(r.cls, 'lwin_confirmed');
  assert.equal(r.name_relation, 'same');
  assert.equal(r.country_relation, 'same');
});

test('classifyElidAgainstLwin: produttore coerente ma nome del vino DIVERSO → conflitto, non conferma (il difetto di WI-EXECUTION-16)', () => {
  const r = classifyElidAgainstLwin(rec('Tenuta San Guido', 'Guidalberto', { lwin7: '2000001' }), INDEX);
  assert.equal(r.cls, 'lwin_conflict');
  assert.equal(r.name_relation, 'different');
});

test('classifyElidAgainstLwin: nome non verificabile o variante → compatibile non confermato', () => {
  assert.equal(classifyElidAgainstLwin(rec('Tenuta San Guido', null, { lwin7: '2000001' }), INDEX).cls, 'lwin_probable_variant');
  assert.equal(classifyElidAgainstLwin(rec('Tenuta San Guido', 'Sassicaia', { lwin7: '2000002' }), INDEX).cls, 'lwin_probable_variant'); // il record LWIN non porta il nome
  assert.equal(classifyElidAgainstLwin(rec('Tenuta San Guido', 'Sassicaia Riserva', { lwin7: '2000001' }), INDEX).cls, 'lwin_probable_variant');
});

test('classifyElidAgainstLwin: paese diverso → conflitto; stesso paese con alias → conferma', () => {
  assert.equal(classifyElidAgainstLwin(rec('Chateau Latour', 'Les Forts de Latour', { lwin7: '2000003', country: 'Italy' }), INDEX).cls, 'lwin_conflict');
  assert.equal(classifyElidAgainstLwin(rec('Chateau Latour', 'Les Forts de Latour', { lwin7: '2000003', country: 'France' }), INDEX).cls, 'lwin_confirmed');
});

test('classifyElidAgainstLwin: LWIN fuso, sconosciuto, senza produttore, alias multipli', () => {
  assert.equal(classifyElidAgainstLwin(rec('Vecchio Fuso', 'Fuso', { lwin7: '2000004' }), INDEX).cls, 'lwin_combined');
  assert.equal(classifyElidAgainstLwin(rec('X', 'Y', { lwin7: '9999999' }), INDEX).cls, 'lwin_unknown_in_snapshot');
  assert.equal(classifyElidAgainstLwin(rec(null, 'Sassicaia', { lwin7: '2000001' }), INDEX).cls, 'insufficient_data');
  assert.equal(classifyElidAgainstLwin(rec('Z', 'Zeta', { aliases: ['2000001', '2000002'] }), INDEX).cls, 'lwin_multiple_aliases');
});

test('classifyElidAgainstLwin: senza LWIN l\'identità già presente nella fonte LWIN non è una «nuova identità» (nessun doppione)', () => {
  const same = classifyElidAgainstLwin(rec('Tenuta San Guido', 'Sassicaia'), INDEX);
  assert.equal(same.cls, 'lwin_identity_match');
  assert.deepEqual(same.lwins, ['2000001']);
  assert.equal(same.producer_relation, 'same');
  // produttore con parole d'impresa diverse: ancora la stessa identità, ma come variante di produttore
  assert.equal(classifyElidAgainstLwin(rec('Guido', 'Sassicaia'), INDEX).producer_relation, 'variant');
  // stesso nome ma ALTRO produttore, o altro paese: un altro vino
  assert.equal(classifyElidAgainstLwin(rec('Altro Produttore', 'Sassicaia'), INDEX).cls, 'new_identity_candidate');
  assert.equal(classifyElidAgainstLwin(rec('Tenuta San Guido', 'Sassicaia', { country: 'France' }), INDEX).cls, 'new_identity_candidate');
  // produttore noto, vino nuovo
  assert.equal(classifyElidAgainstLwin(rec('Tenuta San Guido', 'Vino Mai Visto'), INDEX).cls, 'new_wine_known_producer');
});
