// WI-EXECUTION-17 [A] — copertura di uno snapshot e identità dell'acquisizione.
//
// Il difetto che chiude: ogni acquisizione era trattata come lo STATO COMPLETO della fonte, quindi uno snapshot parziale (un
// paese, una query, una pagina, un'interruzione) faceva ritirare dalla fonte i record validi che non conteneva. L'assenza di un
// record da un campione non è un documento. Qui si dichiara, per ogni snapshot, QUANTO della fonte copre e con quale prova;
// il database (`catalog.finish_import_run`) ritira per assenza solo con copertura completa (della fonte o di un ambito).
//
// Modalità (vocabolario chiuso, lo stesso del database):
//   complete        lo snapshot è lo stato completo della fonte (prova: traversata arrivata in fondo / file letto per intero);
//   complete_scope  completo per un AMBITO dichiarato (prefisso degli identificativi): l'assenza ritira solo dentro l'ambito;
//   partial         un campione: nessun ritiro per assenza;
//   incremental     solo ciò che è cambiato/nuovo dopo un cursore: nessun ritiro per assenza;
//   cumulative      pagine accumulate che non arrivano in fondo: nessun ritiro per assenza (arrivate in fondo diventano complete).
import { canonicalJson, sha256Hex } from './contract.mjs';

export const COVERAGE_MODES = Object.freeze(['complete', 'complete_scope', 'partial', 'incremental', 'cumulative']);
const PARTIAL = Object.freeze({ mode: 'partial', scope: null, proof: null });
const PREFIX_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** Validazione di un blocco di copertura: una dichiarazione non valida o senza prova NON si crede (diventa parziale). */
export function validCoverage(c) {
  if (!c || typeof c !== 'object' || !COVERAGE_MODES.includes(c.mode)) return false;
  if (c.mode === 'complete') return typeof c.proof === 'string' && c.proof !== '' && (c.scope === null || c.scope === undefined);
  if (c.mode === 'complete_scope') return typeof c.proof === 'string' && c.proof !== '' && typeof c.scope?.external_id_prefix === 'string' && PREFIX_PATTERN.test(c.scope.external_id_prefix);
  return true;
}

/** ELID: completo solo se la traversata è arrivata in fondo al catalogo partendo dall'inizio e senza ricerca. */
export function elidCoverage({ origin = {}, stop = null }) {
  const startedAtBeginning = !origin?.start_after;
  const noQuery = !origin?.query;
  const reachedEnd = stop?.reason === 'end_of_catalog';
  if (reachedEnd && startedAtBeginning && noQuery) {
    const prefix = origin?.country_prefix ?? null;
    if (prefix) {
      const external_id_prefix = `${prefix}-`;
      return PREFIX_PATTERN.test(external_id_prefix)
        ? { mode: 'complete_scope', scope: { external_id_prefix }, proof: 'traversal_reached_end' }
        : { ...PARTIAL };
    }
    return { mode: 'complete', scope: null, proof: 'traversal_reached_end' };
  }
  if (!noQuery) return { ...PARTIAL };
  if (!startedAtBeginning) return { mode: 'incremental', scope: null, proof: null };
  if (origin?.extended_from) return { mode: 'cumulative', scope: null, proof: null };
  return { ...PARTIAL };
}

/** BC Liquor: il listino mensile è lo stato completo del listino SE il file è stato letto per intero. */
export function bclCoverage({ parsedAll }) {
  return parsedAll === true ? { mode: 'complete', scope: null, proof: 'file_fully_parsed' } : { ...PARTIAL };
}

/**
 * File di un produttore (WI-DATA-03): parziale per difetto. «Completo» solo se chi consegna lo DICHIARA e nessuna riga è stata
 * scartata: una riga persa farebbe ritirare un record che il produttore ha invece inviato.
 */
export function partnerCoverage({ declaredComplete, rows, rejected }) {
  if (declaredComplete !== true) return { coverage: { ...PARTIAL }, declined: null };
  const declined = rows === 0 ? 'nessuna_riga' : rejected > 0 ? 'righe_scartate' : null;
  return { coverage: declined ? { ...PARTIAL } : { mode: 'complete', scope: null, proof: 'producer_declared_all_rows_accepted' }, declined };
}

/**
 * Copertura di un manifest: quella dichiarata se valida; per i manifest STORICI (senza blocco) la si ricava dai campi che già
 * avevano (`origin`, `stop`), mai in modo più generoso di prima; fonte sconosciuta = parziale.
 */
export function coverageForManifest(manifest) {
  if (manifest?.coverage !== undefined) return validCoverage(manifest.coverage) ? { scope: null, proof: null, ...manifest.coverage } : { ...PARTIAL };
  if (manifest?.source_code === 'ELID-WINE') return elidCoverage({ origin: manifest.origin ?? {}, stop: manifest.stop ?? null });
  if (manifest?.source_code === 'BCLIQUOR-PRICELIST') return bclCoverage({ parsedAll: true });
  return { ...PARTIAL };
}

/**
 * Parte del riepilogo di `finish_import_run` che dichiara la copertura. Lancia se la copertura non è usabile. Le rimozioni
 * documentate (`documentedRemovals`: identificativi che la FONTE dichiara rimossi) sono le sole altre cause di ritiro.
 */
export function summaryCoverage(coverage, documentedRemovals = []) {
  if (!coverage || !COVERAGE_MODES.includes(coverage.mode)) throw new Error('copertura dello snapshot non dichiarata o sconosciuta');
  const out = { coverage: coverage.mode };
  if (coverage.mode === 'complete_scope') {
    if (!coverage.scope?.external_id_prefix) throw new Error('copertura per ambito senza ambito dichiarato');
    out.scope = { external_id_prefix: coverage.scope.external_id_prefix };
  }
  const ids = [...new Set(documentedRemovals)].filter((x) => typeof x === 'string' && x !== '');
  if (ids.length > 0) out.documented_removals = ids;
  return out;
}

/**
 * Identità dell'ACQUISIZIONE (distinta dall'hash dei byte): fonte, byte, ambito, query, filtro, cursore, modalità e versione
 * del parser. Gli stessi byte letti con un filtro o un parser diverso sono un'altra acquisizione.
 */
export function acquisitionIdentity({ sourceCode, snapshotSha256, parserVersion, origin = {}, coverage }) {
  return sha256Hex(canonicalJson({
    v: 1,
    source: sourceCode,
    bytes: snapshotSha256,
    parser: parserVersion,
    api: origin.api ?? null,
    query: origin.query ?? null,
    country_prefix: origin.country_prefix ?? null,
    start_after: origin.start_after ?? null,
    extended_from: origin.extended_from ?? null,
    mode: coverage?.mode ?? null,
    scope: coverage?.scope?.external_id_prefix ?? null,
  }));
}
