// WI-EXECUTION-16 — ciclo di acquisizione, indipendente dalla fonte.
//
//   acquisizione autorizzata → snapshot immutabile → manifest/checksum → parsing → validazione → normalizzazione →
//   classificazione → staging → abbinamento → proposte → curatela → Data Quality → report → aggiornamento incrementale
//
// Questo modulo copre fino allo STAGING; l'abbinamento e le proposte stanno nel database (`catalog.source_proposals_*`).
// Quattro modalità che non si confondono:
//   dry-run     nessuna scrittura da nessuna parte (né database né disco): parse, validazione e conteggi;
//   snapshot    scrive solo il disco privato (copia immutabile + manifest);
//   stage       scrive lo staging del database LOCALE (`begin_import_run` → `stage_source_records` → `finish_import_run`; per le
//               fonti Partner la chiusura è la porta `partner_import_finish`, che applica nel database l'ordine delle consegne);
//   promozione/pubblicazione  NON stanno qui: restano alle porte del curatore, alle regole approvate e alla proiezione spenta.
// La sola acquisizione di un file non autorizza la promozione.
import { validateRecord, contentHashOf, canonicalJson } from './contract.mjs';
import { PROFILES } from './profiles.mjs';
import { PARTNER_CODE } from './adapters/partner-csv.mjs';
import { acquisitionIdentity, summaryCoverage, validCoverage, coverageForManifest } from './coverage.mjs';
import { deliveryRefusalFrom } from './delivery-order.mjs';

export const IMPORTER_VERSION = 'WI-EXEC-16';
export const DEFAULT_BATCH = 500;

/** Classi di idoneità (non di verità): che cosa il record permette di fare, senza inventare ciò che manca. */
export const ELIGIBILITY = Object.freeze({
  identity_complete: 'produttore e nome del vino documentati: può diventare una proposta d\'identità',
  identity_partial: 'identità incompleta (manca produttore o nome del vino): resta in staging, nessuna proposta',
  commercial_product: 'prodotto commerciale: prova di prodotto (SKU, codice a barre, formato, prezzo), non un\'identità di base',
});

export function classifyEligibility(rec) {
  if (rec.record_kind === 'commercial_product') return 'commercial_product';
  return rec.producer.name && rec.wine.name ? 'identity_complete' : 'identity_partial';
}

/** Stato di un record in staging, per `catalog.source_records.status` (il vocabolario `Live` è di LWIN). */
const STAGING_STATUS = { wine_identity: 'active', commercial_product: 'listed' };

/** Riga per `catalog.stage_source_records` (forma di `jsonb_to_recordset`). */
export function toStagingRow(record, raw) {
  const valid = validateRecord(record);
  if (!valid.ok) throw new Error(`record non valido: ${valid.errors[0].code}`);
  return {
    external_id: record.external_id,
    status: STAGING_STATUS[record.record_kind],
    scope: 'wine',
    reference_external_id: null,
    country: record.geography.country,
    region: record.geography.region,
    sub_region: record.geography.sub_region,
    payload: record,
    raw,
    content_hash: contentHashOf(record),
  };
}

/**
 * Convalida e classifica una serie di `{record, issues, raw}` prodotti da un adattatore. Nessuna scrittura.
 * Restituisce righe di staging pronte, conteggi per categoria e gli scarti (codici, mai contenuti).
 */
export function prepare(sourceCode, parsed) {
  if (!PROFILES[sourceCode] && !PARTNER_CODE.test(sourceCode)) throw new Error('fonte sconosciuta');
  const rows = [];
  const invalid = [];
  const eligibility = {};
  const issues = {};
  for (const item of parsed.records) {
    for (const i of item.issues ?? []) issues[i.code] = (issues[i.code] ?? 0) + 1;
    const v = validateRecord(item.record);
    if (!v.ok) {
      invalid.push({ external_id: item.record?.external_id ?? null, codes: v.errors.map((e) => e.code) });
      continue;
    }
    const cls = classifyEligibility(item.record);
    eligibility[cls] = (eligibility[cls] ?? 0) + 1;
    rows.push({ ...toStagingRow(item.record, item.raw), eligibility: cls });
  }
  return { rows, invalid, eligibility, issues };
}

const asJson = (v) => (typeof v === 'string' ? JSON.parse(v) : v);

/**
 * Staging nel database LOCALE con il protocollo generico (lo stesso del caricatore LWIN, senza toccarlo). `db` espone
 * `query(text, params) → { rows }`.
 *
 * COPERTURA (WI-EXECUTION-17): ogni chiamata DEVE dichiarare quanto della fonte lo snapshot copre (`coverage`, di norma
 * `coverageForManifest(manifest)`). Solo uno snapshot di cui è provata la completezza (della fonte o di un ambito) ritira per
 * assenza, «ritirato dalla fonte» e mai cancellato; un campione, una pagina o un aggiornamento incrementale non ritirano nulla.
 * Le sole altre cause di ritiro sono le rimozioni documentate dalla fonte (`documentedRemovals`). Senza copertura non si scrive
 * nulla. Il consenso al ritiro di massa (> 20 %) ha senso, e viaggia, solo con copertura completa.
 * Identità dello staging = identità dell'acquisizione (byte + ambito + modalità + versione del parser), non i soli byte: lo
 * stesso file riletto con un parser o un filtro diversi non viene saltato come «già corrente».
 *
 * PARTNER (WI-PARTNER-RELEASE-01): con `partner: { catalogDate }` la chiusura passa dalla porta `catalog.partner_import_finish`, l'unico
 * modo di rendere `succeeded` un tentativo di una fonte Partner. L'ordine delle consegne lo decide il database sullo staging; un
 * rifiuto (VD001) chiude il tentativo `failed` e si rilancia come `DeliveryRefused`. La data del catalogo viaggia nel riepilogo
 * solo come dichiarazione dell'operatore (`partner_catalog_date`): lo storico lo scrive la porta, non il chiamante.
 */
export async function stageToDatabase(db, { sourceCode, snapshot, rows, coverage, documentedRemovals = [], parserVersion = null, expectedRows = null, batchSize = DEFAULT_BATCH, takeover = false, allowMassRemoval = false, force = false, onProgress = () => {}, guard = null, partner = null }) {
  if (!coverage) throw new Error('copertura dello snapshot non dichiarata: nessuna scrittura');
  if ((coverage.mode === 'complete' || coverage.mode === 'complete_scope') && !coverage.proof) throw new Error('copertura completa senza prova: nessuna scrittura');
  if (!validCoverage(coverage)) throw new Error('copertura dello snapshot non valida: nessuna scrittura');
  const cover = summaryCoverage(coverage, documentedRemovals);
  const fileName = `${snapshot.dir.split(/[\\/]/).pop()}.snapshot`;
  const identity = snapshot.manifest.acquisition_id ?? acquisitionIdentity({
    sourceCode, snapshotSha256: snapshot.manifest.snapshot_sha256, parserVersion: parserVersion ?? snapshot.manifest.parser_version, origin: snapshot.manifest.origin ?? {}, coverage,
  });
  const absence = coverage.mode === 'complete' || coverage.mode === 'complete_scope';
  const begun = await db.query('select catalog.begin_import_run($1, $2, $3, $4, $5, $6, make_interval(mins => 10), $7) as r', [
    sourceCode, identity, fileName, expectedRows, IMPORTER_VERSION, takeover, force,
  ]);
  const begin = asJson(begun.rows[0].r);
  if (begin.mode === 'skipped') return { mode: 'skipped', run_id: begin.run_id, reason: 'snapshot_already_current', of_run: begin.of_run };
  const runId = begin.run_id;
  const totals = { received: 0, new: 0, updated: 0, unchanged: 0, reappeared: 0 };
  try {
    // controllo del chiamante a fonte già riservata (un solo tentativo per fonte): se rifiuta, il tentativo si chiude come fallito
    const extra = guard ? await guard(db) : {};
    for (let i = 0; i < rows.length; i += batchSize) {
      const batch = rows.slice(i, i + batchSize).map(({ eligibility: _e, ...row }) => row);
      const r = await db.query('select catalog.stage_source_records($1::uuid, ($2::text)::jsonb) as r', [runId, JSON.stringify(batch)]);
      const got = asJson(r.rows[0].r);
      for (const k of Object.keys(totals)) totals[k] += Number(got[k] ?? 0);
      await onProgress({ written: totals.received });
    }
    const summary = { importer_version: IMPORTER_VERSION, data_rows: expectedRows ?? rows.length, ...(allowMassRemoval && absence ? { allow_mass_removal: true } : {}), ...cover, staged: totals, ...extra,
      ...(partner && partner.catalogDate ? { partner_catalog_date: partner.catalogDate } : {}) };
    const door = partner ? 'catalog.partner_import_finish' : 'catalog.finish_import_run';
    const fin = await db.query(`select ${door}($1::uuid, $2::bigint, ($3::text)::jsonb) as r`, [runId, rows.length, JSON.stringify(summary)]);
    return { mode: 'stage', run_id: runId, attempt_no: begin.attempt_no, distinct_external_ids: rows.length, staged: totals, result: asJson(fin.rows[0].r) };
  } catch (e) {
    const refused = partner ? deliveryRefusalFrom(e) : null;
    try {
      await db.query('select catalog.fail_import_run($1::uuid, $2)', [runId, (refused ?? e)?.ledger ?? `staging interrotto (${String(e?.errno ?? e?.code ?? 'errore').slice(0, 5)})`]);
    } catch {
      /* il tentativo resta running: lo riprende il takeover */
    }
    throw refused ?? e;
  }
}

/** Impronta stabile di un insieme di righe: confronta due acquisizioni senza leggere i contenuti. */
export const stagingDigest = (rows) => canonicalJson(rows.map((r) => [r.external_id, r.content_hash]).sort((a, b) => (a[0] < b[0] ? -1 : 1)));
