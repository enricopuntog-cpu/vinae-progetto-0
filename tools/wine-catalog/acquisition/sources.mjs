// WI-EXECUTION-16 — dal manifest allo stesso risultato: ogni snapshot si rilegge sempre DAL DISCO (mai dalla memoria della
// corsa che lo ha prodotto), così parsing e conteggi sono riproducibili e verificabili sullo stesso hash.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { verifySnapshot } from './snapshot.mjs';
import { prepare } from './pipeline.mjs';
import { parseElidPages, ELID_PARSER_VERSION } from './adapters/elid.mjs';
import { parseBclCsv, listingMonthFromName, BCL_PARSER_VERSION } from './adapters/bcl.mjs';
import { ELID_SOURCE_CODE, BCL_SOURCE_CODE } from './profiles.mjs';

export const ELID_PAGES_FILE = 'catalog-pages.jsonl';

/** Verifica i checksum e rilegge lo snapshot: `{ manifest, parsed, prepared }`. Nessuna scrittura. */
export function loadSnapshot(dir) {
  const { manifest } = verifySnapshot(dir);
  const ctx = { retrievedAt: manifest.retrieved_at, snapshotSha256: manifest.snapshot_sha256 };
  if (manifest.source_code === ELID_SOURCE_CODE) {
    const text = readFileSync(join(dir, ELID_PAGES_FILE), 'utf8');
    const parsed = parseElidPages(text, ctx, { countryPrefix: manifest.origin?.country_prefix ?? null });
    if (manifest.parser_version !== ELID_PARSER_VERSION) parsed.stats.parser_version_changed_since_snapshot = manifest.parser_version;
    return { manifest, parsed, prepared: prepare(manifest.source_code, parsed) };
  }
  if (manifest.source_code === BCL_SOURCE_CODE) {
    const file = manifest.files.find((f) => f.name.endsWith('.csv'));
    const text = readFileSync(join(dir, file.name), 'utf8');
    const parsed = parseBclCsv(text, { ...ctx, listingMonth: listingMonthFromName(file.name) });
    if (manifest.parser_version !== BCL_PARSER_VERSION) parsed.stats.parser_version_changed_since_snapshot = manifest.parser_version;
    return { manifest, parsed, prepared: prepare(manifest.source_code, parsed), listingMonth: listingMonthFromName(file.name) };
  }
  throw new Error('snapshot: fonte non gestita');
}
