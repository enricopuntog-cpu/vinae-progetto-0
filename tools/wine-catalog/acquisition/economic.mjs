// WI-EXECUTION-16 — preparazione (SOLO preparazione) del collegamento fra l'uscita economica di una fonte e la porta delle
// osservazioni economiche (`catalog.price_observation_register`, WI-EXECUTION-15 C).
//
// Questo modulo non scrive nulla e non apre connessioni: trasforma le uscite economiche in payload per la porta e dichiara, con
// un motivo, ogni uscita che NON può passare. La porta resta l'unico cancello (finalità di prezzo approvata per quella fonte,
// identità canonica risolta, evidenza, plausibilità, deduplicazione, revoca): qui non si aggira niente, si prepara soltanto.
// In Production nessuna importazione economica è autorizzata da questo lavoro.
//
// Regole di preparazione:
//  * senza un'identità canonica RISOLTA per lo SKU (`resolveWineId`) nessuna uscita è pronta: un prodotto commerciale non è un vino;
//  * un prezzo di listino al pubblico è categoria `retail_pubblicato` (finalità `prezzi_retail`, da approvare per fonte);
//  * senza il mese del listino la data di osservazione è ignota: l'uscita resta ferma (non si usa la data di scarico);
//  * l'identificativo dell'osservazione è stabile e con prefisso di fonte e mese: lo stesso listino riletto non crea doppioni,
//    un altro mese è un'altra osservazione;
//  * imposte escluse come dichiarato dal dataset (`imposte_incluse: false`); il prezzo è per unità di vendita, `bottiglie_lotto`
//    porta il numero di bottiglie dell'unità; l'annata non si propone mai da un indizio testuale non verificato.
const MAX_ID = 100;

export function toPriceObservations(economic, { sourceCode, listingMonth, resolveWineId = () => null } = {}) {
  const ready = [];
  const held = {};
  const hold = (reason) => { held[reason] = (held[reason] ?? 0) + 1; };
  if (typeof sourceCode !== 'string' || sourceCode === '') throw new Error('economic: serve il codice della fonte');
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(listingMonth ?? '') ? listingMonth : null;
  for (const e of economic ?? []) {
    if (month === null) { hold('listing_month_unknown'); continue; }
    if (e.kind !== 'retail_list_price') { hold('category_not_supported'); continue; }
    if (!Number.isInteger(e.amount_minor) || e.amount_minor <= 0) { hold('amount_invalid'); continue; }
    if (!/^[A-Z]{3}$/.test(e.currency ?? '')) { hold('currency_invalid'); continue; }
    if (!Number.isInteger(e.volume_ml)) { hold('format_unknown'); continue; }
    // senza il numero di bottiglie dell'unità di vendita il prezzo non è confrontabile: non si assume una bottiglia
    if (!Number.isInteger(e.units_per_pack) || e.units_per_pack < 1) { hold('pack_size_unknown'); continue; }
    const wineId = resolveWineId(e.external_id);
    if (typeof wineId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(wineId)) { hold('no_resolved_identity'); continue; }
    const id = `${sourceCode}:${month}:${e.external_id}`;
    if (id.length > MAX_ID) { hold('observation_id_too_long'); continue; }
    ready.push({
      fonte: sourceCode,
      id_osservazione: id,
      categoria: 'retail_pubblicato',
      vino_id: wineId,
      formato_ml: e.volume_ml,
      bottiglie_lotto: e.units_per_pack,
      valuta: e.currency.toLowerCase(),
      importo_cents: e.amount_minor,
      imposte_incluse: e.tax_included === true,
      evidenza: `${sourceCode}:listing:${month}:sku:${e.external_id}`,
      osservato_il: `${month}-01T00:00:00Z`,
    });
  }
  return { ready, held, total: (economic ?? []).length };
}
