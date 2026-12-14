// WI-EXECUTION-16 — dal manifest allo stesso risultato: ogni snapshot si rilegge sempre DAL DISCO (mai dalla memoria della
// corsa che lo ha prodotto), così parsing e conteggi sono riproducibili e verificabili sullo stesso hash.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { verifySnapshot } from './snapshot.mjs';
import { prepare } from './pipeline.mjs';
import { parseElidPages, ELID_PARSER_VERSION } from './adapters/elid.mjs';
import { parseBclCsv, listingMonthFromName, BCL_PARSER_VERSION } from './adapters/bcl.mjs';
import { ELID_SOURCE_CODE, BCL_SOURCE_CODE } from './profiles.mjs';
import { parsePartnerCsv, PARTNER_PARSER_VERSION } from './adapters/partner-csv.mjs';
import { decodeText } from './partner.mjs';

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
  if (manifest.source_kind === 'partner_file') {
    const file = manifest.files.length === 1 ? manifest.files[0] : manifest.files.find((f) => f.name === 'partner-rows.csv');
    const text = decodeText(readFileSync(join(dir, file.name)), manifest.encoding);
    const parsed = parsePartnerCsv(text, { ...ctx, profile: manifest.partner, delimiter: manifest.delimiter });
    if (!String(manifest.parser_version).startsWith(`${PARTNER_PARSER_VERSION}:`)) parsed.stats.parser_version_changed_since_snapshot = manifest.parser_version;
    return { manifest, parsed, prepared: prepare(manifest.source_code, parsed) };
  }
  throw new Error('snapshot: fonte non gestita');
}
