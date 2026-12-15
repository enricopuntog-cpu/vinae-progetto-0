// WI-PARTNER-RELEASE-01 / C — percorso cloud delle consegne dei produttori: DISABILITATO di default, provato senza rete e senza database
// (connessione simulata, URL e password SINTETICI). Si prova il cablaggio: nessuna connessione senza TUTTE le condizioni, nessuna
// scrittura se la sessione non è conforme, porta del database e ruolo caricatore quando tutto è conforme, nessuna pubblicazione.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli, PARTNER_CLOUD_MAX_ROWS } from '../acquisition/cli.mjs';
import { PRODUCTION_REF } from '../lib/cloud-target.mjs';

const NOW = Date.UTC(2026, 11, 14, 10, 0, 0);
const COLUMNS = ['record_ref', 'producer_name', 'wine_name', 'vintage_year', 'volume_ml', 'alcohol_pct'];
const RELEASE = Buffer.from('documento sintetico di liberatoria');
const PROFILE = {
  code: 'PARTNER-SINT', name: 'Cantina Sintetica', producer_names: ['Cantina Sintetica'], license: 'Liberatoria di prova (sintetica)', attribution: 'Dati forniti dalla Cantina Sintetica',
  authorized_columns: COLUMNS,
  release: { document: 'liberatoria.txt', sha256: createHash('sha256').update(RELEASE).digest('hex'), signed_on: '2026-12-01', approved_by: 'approvatore di prova', approved_on: '2026-12-02' },
};
const REF = 'abcdefghijklmnopqrst';
const urlFor = (ref) => `postgresql://loader_login:password-sintetica@db.${ref}.supabase.co:5432/postgres?sslmode=verify-full`;
const ENABLED = (ref = REF) => ({ CATALOG_CLOUD_IMPORT: 'enabled', CATALOG_DATABASE_URL: urlFor(ref) });

const goodSession = {
  version_num: 170006, version: '17.6', db: 'postgres', session_user: 'loader_login', session_superuser: false, in_recovery: false, session_powers: false,
  session_owns_catalog: false, session_curator: false, ssl: true, pid: 1, has_finish: true, has_begin: true, has_stage: true, stage_unlogged: true,
};
const goodAudit = { login_found: true, login_can_login: true, login_powers: false, reachable: ['catalog_loader'], powerful: [], admin_over: [], direct_grants: 0, owned_objects: 0, db_create: false, public_create: false, catalog_create: false };
const goodPrivs = { sr_insert: true, sr_update: true, sr_delete: false, sr_truncate: false, stage_insert: true, sources_insert: false, sources_update: false, canonical_select: false, canonical_insert: false, curator_member: false, public_create: false, can_finish: true };

function cloudDb({ session = goodSession, privs = goodPrivs, refuseTechnical = false, partnerDoor = true } = {}) {
  const st = { calls: [], closed: 0 };
  return Object.assign(st, {
    clientTlsVerified: true,
    async setLimits(text, params) { st.calls.push({ text, params }); },
    async query(text, params = []) {
      st.calls.push({ text, params });
      if (text.includes('server_version_num')) return { rows: [session] };
      if (text.includes('can_finish_partner')) return { rows: [{ can_finish_partner: partnerDoor }] };
      if (text.includes('set_config')) return { rows: [{}] };
      if (text.includes('has_table_privilege')) return { rows: [privs] };
      if (text.includes('pg_auth_members') || text.includes('login_found')) return { rows: [{ audit: goodAudit }] };
      if (text.includes('select catalog.begin_import_run(') && refuseTechnical) throw Object.assign(new Error('catalog: la fonte non ha l\'autorizzazione tecnica all\'import'), { errno: '42501' });
      if (text.includes('select catalog.begin_import_run(')) return { rows: [{ r: { mode: 'import', run_id: '00000000-0000-4000-8000-000000000001', attempt_no: 1 } }] };
      if (text.includes('select catalog.stage_source_records(')) return { rows: [{ r: { received: JSON.parse(params[1]).length } }] };
      if (text.includes('select catalog.partner_import_finish(')) return { rows: [{ r: { status: 'succeeded', rows: 1, partner_delivery: { producers: ['cantina riservata'] }, decision: { reason: 'riservato' } } }] };
      return { rows: [{ r: {} }] };
    },
    async close() { st.closed += 1; },
  });
}

const csv = (n) => `${[COLUMNS.join(';'), ...Array.from({ length: n }, (_, i) => [`R${i}`, 'Cantina Sintetica', `Vino ${i}`, '2021', '750', '13'].join(';'))].join('\r\n')}\r\n`;

const world = async (fn, { rows = 1 } = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'vinea-cloud-'));
  writeFileSync(join(dir, 'liberatoria.txt'), RELEASE);
  writeFileSync(join(dir, 'profilo.json'), JSON.stringify({ ...PROFILE, authorized_columns: [...COLUMNS, 'non_vintage'] }));
  writeFileSync(join(dir, 'consegna.csv'), csv(rows));
  const connections = [];
  const make = (env, db) => ({ now: () => NOW, env, connectCloud: async (url, opts) => { connections.push({ url, opts }); return db; } });
  const fetched = await runCli(['fetch', 'partner', '--file', join(dir, 'consegna.csv'), '--profile', join(dir, 'profilo.json'), '--root', join(dir, 'privato'), '--catalog-date', '2026-12-01'], make({}, null));
  assert.equal(fetched.code, 0, JSON.stringify(fetched.body));
  try {
    return await fn({ snapshot: fetched.body.snapshot, connections, make });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test('disabilitato di default: senza l\'interruttore nessuna connessione, nessuna scrittura', () => world(async ({ snapshot, connections, make }) => {
  const r = await runCli(['stage-cloud', snapshot, '--target-ref', REF], make({ CATALOG_DATABASE_URL: urlFor(REF) }, cloudDb()));
  assert.equal(r.code, 2, JSON.stringify(r.body));
  assert.match(r.body.motivo, /DISABILITATA/);
  assert.equal(r.body.disattivato_di_default, true);
  assert.equal(connections.length, 0);
}));

test('ogni condizione mancante ferma prima di qualunque connessione: ref non confermato, ref diverso, interruttore diverso da «enabled»', () => world(async ({ snapshot, connections, make }) => {
  const cases = [
    [['stage-cloud', snapshot], ENABLED(), /target-ref/],
    [['stage-cloud', snapshot, '--target-ref', 'zzzzzzzzzzzzzzzzzzzz'], ENABLED(), /non coincide/],
    [['stage-cloud', snapshot, '--target-ref', REF], { ...ENABLED(), CATALOG_CLOUD_IMPORT: 'true' }, /DISABILITATA/],
    [['stage-cloud', snapshot, '--target-ref', REF], { CATALOG_CLOUD_IMPORT: 'enabled' }, /CATALOG_DATABASE_URL/],
    [['stage-cloud', snapshot, '--target-ref', REF, '--database-url', 'postgres://x'], ENABLED(), /CATALOG_DATABASE_URL/],
    [['stage-cloud', snapshot, '--target-ref', REF, '--allow-production'], ENABLED(), /incoerente/],
  ];
  for (const [argv, env, re] of cases) {
    const r = await runCli(argv, make(env, cloudDb()));
    assert.equal(r.code, 2, JSON.stringify([argv.slice(2), r.body]));
    assert.match(r.body.motivo, re);
  }
  assert.equal(connections.length, 0);
}));

test('Production: senza approvazione scritta (variabile) nemmeno con --allow-production; l\'approvazione non si imposta da qui', () => world(async ({ snapshot, connections, make }) => {
  for (const [argv, env] of [
    [['stage-cloud', snapshot, '--target-ref', PRODUCTION_REF], ENABLED(PRODUCTION_REF)],
    [['stage-cloud', snapshot, '--target-ref', PRODUCTION_REF, '--allow-production'], ENABLED(PRODUCTION_REF)],
    [['stage-cloud', snapshot, '--target-ref', PRODUCTION_REF], { ...ENABLED(PRODUCTION_REF), CATALOG_PRODUCTION_APPROVAL: `approved:${PRODUCTION_REF}:rif-2026-1` }],
  ]) {
    const r = await runCli(argv, make(env, cloudDb()));
    assert.equal(r.code, 2, JSON.stringify(r.body));
    assert.match(r.body.motivo, /Production rifiutata/);
  }
  assert.equal(connections.length, 0);
}));

test('il percorso non accetta conferme di ripristino e non porta file che non siano di un produttore, né consegne oltre il tetto', async () => {
  await world(async ({ snapshot, connections, make }) => {
    const r = await runCli(['stage-cloud', snapshot, '--target-ref', REF, '--confirm-over', 'x', '--reason', 'y'], make(ENABLED(), cloudDb()));
    assert.equal(r.code, 2);
    assert.deepEqual(r.body.cause, ['conferma_fuori_dal_percorso_ordinario']);
    assert.equal(connections.length, 0);
  });
  await world(async ({ snapshot, connections, make }) => {
    const r = await runCli(['stage-cloud', snapshot, '--target-ref', REF], make(ENABLED(), cloudDb()));
    assert.equal(r.code, 2);
    assert.match(r.body.motivo, /oltre/);
    assert.equal(connections.length, 0);
  }, { rows: PARTNER_CLOUD_MAX_ROWS + 1 });
});

test('sessione non conforme (login con poteri, connessione non cifrata, privilegi eccessivi): rifiutato PRIMA di aprire un tentativo, connessione chiusa', () => world(async ({ snapshot, make }) => {
  for (const [opts, re] of [
    [{ session: { ...goodSession, session_superuser: true } }, /superuser/],
    [{ session: { ...goodSession, ssl: false } }, /non è cifrata/],
    [{ session: { ...goodSession, session_curator: true } }, /catalog_curator/],
    [{ privs: { ...goodPrivs, canonical_insert: true } }, /tabelle canoniche/],
    [{ privs: { ...goodPrivs, sr_delete: true } }, /DELETE/],
    [{ partnerDoor: false }, /porta di chiusura/],
  ]) {
    const db = cloudDb(opts);
    const r = await runCli(['stage-cloud', snapshot, '--target-ref', REF], make(ENABLED(), db));
    assert.equal(r.code, 2, JSON.stringify(r.body));
    assert.match(r.body.motivo, re);
    assert.equal(db.calls.some((c) => c.text.includes('select catalog.begin_import_run(')), false, 'nessun tentativo aperto');
    assert.equal(db.closed, 1);
  }
}));

test('senza autorizzazione tecnica nel database il tentativo non si apre: nessun record in staging', () => world(async ({ snapshot, make }) => {
  const db = cloudDb({ refuseTechnical: true });
  const r = await runCli(['stage-cloud', snapshot, '--target-ref', REF], make(ENABLED(), db));
  assert.equal(r.code, 2, JSON.stringify(r.body));
  assert.equal(db.calls.some((c) => c.text.includes('select catalog.stage_source_records(')), false);
  assert.equal(db.closed, 1);
}));

test('percorso conforme (destinazione NON Production): ruolo caricatore, porta partner_import_finish, mai finish generico, nessuna pubblicazione né promozione', () => world(async ({ snapshot, connections, make }) => {
  const db = cloudDb();
  const r = await runCli(['stage-cloud', snapshot, '--target-ref', REF], make(ENABLED(), db));
  assert.equal(r.code, 0, JSON.stringify(r.body));
  assert.equal(r.body.esito, 'staging_cloud');
  assert.equal(r.body.destinazione.produzione, false);
  assert.equal(r.body.pubblicazione, 'nessuna');
  assert.equal(r.body.promozione, 'nessuna');
  assert.equal(connections.length, 1);
  assert.equal(connections[0].opts.role, 'catalog_loader');
  const closing = db.calls.filter((c) => /select catalog\.(partner_import_finish|finish_import_run)\(/.test(c.text));
  assert.equal(closing.length, 1);
  assert.match(closing[0].text, /catalog\.partner_import_finish\(/);
  assert.equal(db.calls.some((c) => /select catalog\.(promote|set_native|assign_official|add_manual|source_wine_resolve|propose_)/.test(c.text)), false);
  assert.equal(db.closed, 1);
  // l'URL con la password non compare nell'esito
  assert.doesNotMatch(JSON.stringify(r.body), /password-sintetica|loader_login/);
  // l'esito non porta i nomi dei produttori né la decisione: solo conteggi e codici
  assert.doesNotMatch(JSON.stringify(r.body), /cantina riservata|riservato|partner_delivery|decision/);
  assert.equal(r.body.risultato.rows, 1);
  assert.equal(db.calls.some((c) => c.text.includes('set_config')), true, 'timeout di sessione applicati');
}));

test('il comando `stage` del banco resta locale: l\'ambiente cloud non lo sblocca', () => world(async ({ snapshot, connections, make }) => {
  const r = await runCli(['stage', snapshot], { ...make(ENABLED(), cloudDb()), connectAdmin: async () => { throw new Error('non deve connettersi'); }, connectLocal: async () => { throw new Error('non deve connettersi'); } });
  assert.equal(r.code, 2, JSON.stringify(r.body));
  assert.match(r.body.motivo, /VINEA_STAGING_DB_URL/);
  assert.equal(connections.length, 0);
}));
