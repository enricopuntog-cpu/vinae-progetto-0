// Aiuto dei test (WI-EXECUTION-17): crea lo STESSO snapshot sintetico da un processo separato. Stampa `{created, dir}`.
import { createSnapshot } from '../../acquisition/snapshot.mjs';
import { ELID_PROFILE } from '../../acquisition/profiles.mjs';

const root = process.argv[2];
const files = [{ name: 'catalog-pages.jsonl', bytes: Buffer.from('{"body":{"data":[]}}\n'.repeat(2000)) }];
const r = createSnapshot({
  rootDir: root, profile: ELID_PROFILE, files, retrievedAt: '2026-12-09T10:00:00Z',
  origin: { query: null, start_after: null, country_prefix: 'IT' }, parserVersion: 'elid-catalog-1',
  coverage: { mode: 'complete_scope', scope: { external_id_prefix: 'IT-' }, proof: 'traversal_reached_end' },
});
console.log(JSON.stringify({ created: r.created, dir: r.dir }));
