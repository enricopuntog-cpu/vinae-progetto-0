// WI-EXECUTION-16 — profili di fonte: licenza, perimetro dei campi, modalità d'accesso e finalità ammesse.
//
// Un profilo è una DICHIARAZIONE VERIFICATA su un testo primario in una data, non una convinzione. Ciò che il titolare non
// concede esplicitamente NON è concesso: i campi senza licenza chiara non vengono nemmeno letti dal parser (`unspecified`) e
// quelli concessi soltanto per uso interattivo non vengono mai richiesti (`interactive_only`).
//
// Nessun profilo registra una fonte in Production: `catalog.sources` si popola solo in un banco locale (fixture) o per
// decisione del founder. Questo file è la sola fonte di verità del codice per licenza, attribuzione e perimetro.

export const ELID_SOURCE_CODE = 'ELID-WINE';
export const BCL_SOURCE_CODE = 'BCLIQUOR-PRICELIST';

/** Campi del catalogo ELID (16) e loro stato di licenza, verificato su https://elid.wine/api il 9 dicembre 2026. */
export const ELID_FIELD_RIGHTS = Object.freeze({
  // CC BY 4.0 nominata dal titolare: «ELID, producer, wine, region, LWIN and aliases». Il catalogo include dati LWIN (CC BY 4.0).
  cc_by: Object.freeze(['elid', 'producer_name', 'wine', 'country', 'region', 'sub_region', 'lwin', 'lwins',
    // Campi del catalogo che coincidono con colonne del file LWIN (CC BY 4.0): stesso titolo, tenuti.
    'site', 'parcel', 'colour', 'type', 'sub_type', 'designation', 'classification', 'display_name']),
  // Campo del solo ELID, non nominato dalla licenza: NON si acquisisce finché il titolare non lo chiarisce.
  unspecified: Object.freeze(['variety_code']),
  // Schede d'annata (composizione, vigneto, vinificazione, invecchiamento, spumante, imbottigliamento, servizio): «free for
  // interactive lookups under fair-use limits»; l'acquisizione massiva è un prodotto a pagamento o su accordo. MAI richieste.
  interactive_only: Object.freeze(['alcohol_percent', 'residual_sugar_gl', 'total_acidity_gl', 'ph', 'sulfites_ppm', 'variety_blend',
    'grape_clone', 'soil', 'elevation_meters', 'harvest_dates', 'aging_days', 'oak_kinds', 'closure_type', 'drinking_window',
    'serving_temp_c', 'tasting_notes_descriptors', 'food_pairing', 'facts']),
});

export const ELID_PROFILE = Object.freeze({
  code: ELID_SOURCE_CODE,
  name: 'ELID Wine',
  url: 'https://elid.wine/',
  docs_url: 'https://elid.wine/api',
  license: 'CC BY 4.0 (identificativi e dati principali del catalogo)',
  license_url: 'https://creativecommons.org/licenses/by/4.0/',
  attribution: 'Wine data powered by ELID.wine (https://elid.wine/)',
  verified_on: '2026-12-09',
  trust_tier: 3,
  field_rights: ELID_FIELD_RIGHTS,
  access: Object.freeze({
    kind: 'official_api',
    base_url: 'https://elid.wine/api/v1',
    // Il solo endpoint di elenco del catalogo. NON `/wines/{elid}` (restituisce anche le schede d'annata), NON `/match`,
    // `/identify` né `/mcp`: nessuna comunicazione con il titolare, nessun dato nostro verso la fonte.
    allowed_paths: Object.freeze(['/wines']),
    // Limiti dichiarati dal titolare (fair use, per client).
    limits: Object.freeze({ per_minute: 120, per_day: 5000, catalog_pages_per_day: 20, page_size_max: 200 }),
    bulk: 'su richiesta al titolare (accordo): non richiesta, non contattato',
  }),
  purposes_allowed: Object.freeze(['anagrafica']), // nessuna finalità di prezzo
  pilot_caps: Object.freeze({ first_batch: 100, extended_max: 1000 }),
  open_questions: Object.freeze([
    'Il campo `variety_code` non è nominato dalla licenza CC BY: non acquisito.',
    'Le schede d\'annata (gradazione, vitigni percentuali, vigneto, invecchiamento) richiedono un accordo o un prodotto a pagamento per l\'uso massivo: fuori perimetro.',
    'Non esiste una pagina di termini d\'uso separata (404): le condizioni sono quelle della pagina /api.',
  ]),
});

/** Colonne del file ufficiale BC Liquor (formato verificato sul file reale). */
export const BCL_COLUMNS = Object.freeze([
  'ITEM_CATEGORY_NAME', 'ITEM_SUBCATEGORY_NAME', 'ITEM_CLASS_NAME', 'PRODUCT_COUNTRY_ORIGIN_NAME', 'PRODUCT_SKU_NO',
  'PRODUCT_LONG_NAME', 'PRODUCT_BASE_UPC_NO', 'PRODUCT_LITRES_PER_CONTAINER', 'PRD_CONTAINER_PER_SELL_UNIT',
  'PRODUCT_ALCOHOL_PERCENT', 'PRODUCT_PRICE', 'SWEETNESS_CODE',
]);

export const BCL_PROFILE = Object.freeze({
  code: BCL_SOURCE_CODE,
  name: 'BC Liquor Stores — Product Price List (open data)',
  url: 'https://open.canada.ca/data/en/dataset/e43be180-7511-4e6f-84d3-ad6c9f5c3e2b',
  license: 'Open Government Licence – British Columbia (v2.0)',
  license_url: 'https://www2.gov.bc.ca/gov/content/data/open-data/open-government-licence-bc',
  attribution: 'Contains information licensed under the Open Government Licence – British Columbia.',
  verified_on: '2026-12-09',
  trust_tier: 3,
  // OGL-BC: uso commerciale, copia, modifica e distribuzione ammessi con attribuzione. Esclusi (art. «Exemptions»): informazioni
  // personali, diritti di terzi che il titolare non può licenziare, marchi e segni ufficiali, altri diritti di proprietà
  // intellettuale. I nomi commerciali dei prodotti contengono marchi di terzi: si usano per IDENTIFICARE il prodotto, mai per
  // suggerire un patrocinio, e non si estrae un «catalogo di marchi» come attivo autonomo.
  trademark_caution: 'PRODUCT_LONG_NAME contiene marchi di terzi (OGL-BC, esenzioni): uso solo identificativo, nessun patrocinio.',
  dataset_notes: 'Il file dichiara: prezzi senza imposte, soggetti a variazione; in caso di errore prevalgono descrizione e prezzo nei negozi; l\'inclusione non garantisce disponibilità.',
  access: Object.freeze({
    kind: 'official_open_data_file',
    // Il file mensile (CSV) ospitato dal catalogo dati di BC. Host e percorso sono un elenco chiuso.
    allowed_hosts: Object.freeze(['catalogue.data.gov.bc.ca']),
    path_pattern: /^\/dataset\/e43be180-7511-4e6f-84d3-ad6c9f5c3e2b\/resource\/[0-9a-f-]{36}\/download\/[a-z0-9_.-]+\.csv$/i,
    max_bytes: 100 * 1024 * 1024,
  }),
  columns: BCL_COLUMNS,
  price_semantics: Object.freeze({
    kind: 'retail_list_price',
    currency: 'CAD',
    tax_included: false,
    note: 'Listino al pubblico di un monopolio provinciale canadese, imposte escluse (dichiarato dal dataset). Non è una vendita conclusa e non è un prezzo di mercato italiano.',
  }),
  purposes_allowed: Object.freeze(['anagrafica']), // la finalità di prezzo resta da approvare per fonte (WI-15 C)
});

export const PROFILES = Object.freeze({ [ELID_SOURCE_CODE]: ELID_PROFILE, [BCL_SOURCE_CODE]: BCL_PROFILE });

/** Riga per `catalog.sources` (solo banchi locali): autorizzazione esplicita, mai per difetto. */
export function sourceRowFromProfile(profile, { authorization = 'authorized' } = {}) {
  return {
    code: profile.code,
    name: profile.name,
    url: profile.url,
    license: profile.license,
    license_url: profile.license_url,
    attribution_text: profile.attribution,
    authorization_status: authorization,
    trust_tier: profile.trust_tier,
    verified_at: profile.verified_on,
  };
}
