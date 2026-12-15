#!/usr/bin/env bun
// WI-DATA-03 / WI-PARTNER-RELEASE-01 — ordine delle consegne (deciso dal DATABASE: porta `partner_import_finish`), ripristino del curatore,
// autorizzazione tecnica e sostegno corrente della gradazione (migration 20261225100000) su un PostgreSQL LOCALE REALE, con le porte vere
// (comando `acquire.mjs`, proposte, curatela). Solo dati SINTETICI. NON fa parte di `node --test`: si lancia a mano su un
// banco USA E GETTA (crea fonti e vini di prova e non li toglie).
//
//   VINEA_STAGING_DB_URL=postgresql://postgres:…@127.0.0.1:PORT/postgres VINEA_BENCH_DB_CONTAINER=supabase_db_<progetto> \
//     bun tools/wine-catalog/test/pg-partner.mjs
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCli } from '../acquisition/cli.mjs';
import { connectLocal } from '../lib/db-bun.mjs';
import { assertIsolatedBench } from '../acquisition/staging-guard.mjs';
import { assertLocalDatabaseUrl } from '../lib/paths.mjs';
import { loadSnapshot } from '../acquisition/sources.mjs';
import { deliveryContentDigest } from '../acquisition/delivery-order.mjs';

const url = process.env.VINEA_STAGING_DB_URL;
const container = process.env.VINEA_BENCH_DB_CONTAINER;
if (!url || !container) { console.error('Mancano VINEA_STAGING_DB_URL o VINEA_BENCH_DB_CONTAINER.'); process.exit(2); }
assertLocalDatabaseUrl(url);

const HERE = dirname(fileURLToPath(import.meta.url));
const results = [];
const check = (id, desc, ok, detail = '') => { results.push(Boolean(ok)); console.log(`${ok ? 'OK  ' : 'FAIL'} ${id} ${desc}${ok ? '' : ` — ${detail}`}`); };
const RUN = String(Date.now()).slice(-7);
const ADMIN_ID = 'da7a0300-0000-4000-8000-0000000000ad';
const sha = (b) => createHash('sha256').update(b).digest('hex');

const admin = new Bun.SQL({ url, max: 1 });
const q = async (text, params = []) => Array.from(await admin.unsafe(text, params));
const asJson = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
await assertIsolatedBench({ query: async (t, p) => ({ rows: await q(t, p) }) });

const dir = mkdtempSync(join(tmpdir(), 'vinea-pg-partner-'));
const RELEASE = Buffer.from('documento sintetico di liberatoria');
writeFileSync(join(dir, 'liberatoria.txt'), RELEASE);
const COLUMNS = ['record_ref', 'producer_name', 'wine_name', 'vintage_year', 'volume_ml', 'alcohol_pct'];
const deps = {
  now: () => Date.now(), env: { VINEA_STAGING_DB_URL: url }, connectLocal,
  async connectAdmin() {
    const c = new Bun.SQL({ url, max: 1 });
    return { async query(t, p = []) { return { rows: Array.from(await c.unsafe(t, p)) }; }, close: () => c.close() };
  },
};

let files = 0;
/** Una fonte-produttore di prova: registrata `authorized`, con regola approvata; restituisce i comandi sulle sue consegne. */
async function source(suffix, { authorizeImport = true } = {}) {
  const code = `PARTNER-PG${suffix}${RUN}`;
  const producer = `Cantina Sintetica ${suffix}${RUN}`;
  const license = 'Liberatoria di prova (sintetica)';
  const attribution = `Dati forniti da ${producer}`;
  writeFileSync(join(dir, `${code}.json`), JSON.stringify({
    code, name: producer, producer_names: [producer], license, attribution, authorized_columns: COLUMNS,
    release: { document: 'liberatoria.txt', sha256: sha(RELEASE), signed_on: '2026-01-01', approved_by: 'approvatore di prova', approved_on: '2026-01-02' },
  }));
  await q("insert into catalog.sources (code, name, authorization_status, trust_tier, license, attribution_text) values ($1, $2, 'authorized', 3, $3, $4)", [code, producer, license, attribution]);
  await q("select catalog.source_rule_register($1, 'v1', 'regola sintetica di prova', 'pg-partner')", [code]);
  await q("select catalog.source_rule_approve($1, 'v1', 'pg-partner')", [code]);
  if (authorizeImport) {
    const au = await runCli(['import-authorize', code, '--until', new Date(Date.now() + 30 * 86_400_000).toISOString(), '--reason', 'prova sintetica su banco locale', '--actor', 'pg-partner'], deps);
    if (au.code !== 0) throw new Error(JSON.stringify(au.body));
  }
  const src = {
    code, producer,
    id: (await q('select id from catalog.sources where code = $1', [code]))[0].id,
    async fetch(rows, { date, complete = false } = {}) {
      const file = join(dir, `${code}-${++files}.csv`);
      writeFileSync(file, `${[COLUMNS.join(';'), ...rows.map((r) => [r[0], producer, r[1], r[2], r[3], r[4]].join(';'))].join('\r\n')}\r\n`);
      const r = await runCli(['fetch', 'partner', '--file', file, '--profile', join(dir, `${code}.json`), '--root', join(dir, 'privato'),
        ...(date ? ['--catalog-date', date] : []), ...(complete ? ['--complete'] : [])], deps);
      if (r.code !== 0) throw new Error(JSON.stringify(r.body));
      return r.body.snapshot;
    },
    stage: (snapshot, ...extra) => runCli(['stage', snapshot, ...extra], deps),
    /** Decisione del curatore (ruolo catalog_curator), legata alla consegna corrente e al contenuto di questo snapshot. */
    restore: (snapshot, over, reason = 'ripristino chiesto dal produttore (prova)') => runCli(['restore', snapshot, '--confirm-over', over, '--reason', reason, '--actor', 'pg-partner'], deps),
    /** Consegna che il database rifiuta per l'ordine: se serve, decisione del curatore e poi import ordinario. */
    async forceDeliver(rows, opts, reason) {
      const snap = await src.fetch(rows, opts);
      let r = await src.stage(snap);
      if (r.code === 2 && r.body.motivo === 'ordine_consegne') {
        const rr = await src.restore(snap, r.body.consegna_corrente.id, reason);
        if (rr.code !== 0) throw new Error(JSON.stringify(rr.body));
        r = await src.stage(snap);
      }
      if (r.code !== 0) throw new Error(JSON.stringify(r.body));
      return r.body;
    },
    async deliver(rows, opts) {
      const r = await src.stage(await src.fetch(rows, opts));
      if (r.code !== 0) throw new Error(JSON.stringify(r.body));
      return r.body;
    },
    record: async (ref) => (await q('select payload, removed_from_source_at from catalog.source_records where source_id = $1 and external_id = $2', [src.id, ref]))[0],
    alcoholOf: async (ref) => (await src.record(ref))?.payload?.attributes?.alcohol_pct,
  };
  return src;
}

// --------------------------------------------------------------------------------------------- curatela (porte esistenti)
const asAdmin = (text, params = []) => admin.begin(async (tx) => {
  await tx.unsafe('select set_config($1, $2, true)', ['request.jwt.claims', JSON.stringify({ sub: ADMIN_ID, role: 'authenticated' })]);
  await tx.unsafe('select set_config($1, $2, true)', ['request.jwt.claim.sub', ADMIN_ID]);
  await tx.unsafe('set local role authenticated');
  return Array.from(await tx.unsafe(text, params));
});
async function decideAll(src, link = {}) {
  await q("select catalog.source_proposals_reexamine($1, 200, 'pg-partner')", [src.code]);
  await q("select catalog.source_proposals_generate($1, 100, 0, 'pg-partner')", [src.code]);
  const open = await q(`select distinct e.contribution_id as id, e.external_id as ref from catalog.source_proposal_evidence e
    join catalog.contributions c on c.id = e.contribution_id and c.status = 'aperta' where e.source_id = $1 order by 2`, [src.id]);
  for (const o of open) {
    const rec = await src.record(o.ref);
    const wine = (await q('select w.id from catalog.wines w join catalog.producers p on p.id = w.producer_id where p.name = $1 and w.name = $2', [src.producer, rec.payload.wine.name]))[0];
    const producer = (await q('select id from catalog.producers where name = $1', [src.producer]))[0];
    const target = link[rec.payload.wine.name] ?? wine?.id;
    const [decision, data] = target ? ['collega', { wine_id: target }] : ['crea', producer ? { produttore_id: producer.id } : {}];
    await asAdmin('select public.catalogo_admin_proposta_decidi($1::bigint, $2, ($3::text)::jsonb, $4)', [o.id, decision, JSON.stringify(data), 'prova sintetica']);
  }
}
const vintage = async (src, wine, year) => (await q(`select v.id, w.id as wine_id from catalog.wine_vintages v join catalog.wines w on w.id = v.wine_id
  join catalog.producers p on p.id = w.producer_id where p.name = $1 and w.name = $2 and v.vintage_year = $3`, [src.producer, wine, year]))[0];
/** Gradazioni leggibili dalla porta dei dati documentati (quella della scheda del vino). */
const shown = async (v) => {
  const doc = asJson((await q('select private.vino_canonico_documentazione($1::uuid, $2::uuid) as d', [v.wine_id, v.id]))[0].d);
  return doc.dati_documentati.filter((d) => d.attributo === 'alcohol_pct').map((d) => d.valore);
};
const claims = (v) => q("select c.id, c.status, (c.value #>> '{}')::numeric as valore, c.source_id from catalog.attribute_claims c where c.vintage_id = $1 and c.attribute_key = 'alcohol_pct' order by c.id", [v.id]);
const accept = (claimId) => q("select catalog.review_attribute_claim($1, 'accepted', 'pg-partner')", [claimId]);
const propose = async (v, sourceId, value, recordRef = null) => (await q("select catalog.propose_attribute_claim('alcohol_pct', 'vintage', $1, to_jsonb($2::numeric), $3, (select id from catalog.source_records where source_id = $3 and external_id = $4), 'prova sintetica', 'pg-partner') as id", [v.id, value, sourceId, recordRef]))[0].id;

function psql(file, vars = {}) {
  const inside = `/tmp/${file}`;
  const cp = spawnSync('docker', ['cp', join(HERE, '..', file), `${container}:${inside}`], { encoding: 'utf8' });
  if (cp.status !== 0) throw new Error(cp.stderr);
  const args = ['exec', container, 'psql', '-U', 'postgres', '-d', 'postgres', ...Object.entries(vars).flatMap(([k, v]) => ['-v', `${k}=${v}`]), '-f', inside];
  const r = spawnSync('docker', args, { encoding: 'utf8' });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}
const gradazione = (src) => psql('partner-gradazione.sql', { codice: src.code, attore: 'pg-partner' });
const installed = async () => (await q("select to_regprocedure('catalog.source_alcohol_record_supports(bigint,uuid,numeric)') is not null as si"))[0].si;

try {
  await q(`insert into auth.users (id, instance_id, aud, role, email, created_at) values ($1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'curatore@wi-data-03.test', now() - interval '60 days') on conflict (id) do nothing`, [ADMIN_ID]);
  await q("insert into public.user_roles (user_id, role) values ($1, 'admin') on conflict do nothing", [ADMIN_ID]);

  // ------------------------------------------------------------------------------------------- ordine delle consegne
  const o = await source('O');
  const R = (ref, alc, wine = 'Vino Ordine', year = 2021, ml = 750) => [ref, wine, year, ml, alc];
  const a = await o.fetch([R('R1', '13')], { date: '2026-11-01' });
  await o.stage(a);
  const b = await o.fetch([R('R1', '14')], { date: '2026-12-01' });
  await o.stage(b);
  let r = await o.stage(a);
  check('O1', 'A → B → A: la consegna vecchia è rifiutata', r.code === 2 && r.body.motivo === 'ordine_consegne', JSON.stringify(r.body));
  check('O2', 'il record resta quello di B e il riconoscimento è del database (contenuto superato, valore che torna)',
    (await o.alcoholOf('R1')) === 14 && ['data_catalogo_precedente', 'contenuto_gia_superato', 'record_tornano_a_valori_precedenti'].every((c) => r.body.cause.includes(c)), JSON.stringify(r.body));
  r = await o.stage(b);
  check('O3', 'reimportazione identica: skipped', r.code === 0 && r.body.mode === 'skipped', JSON.stringify(r.body));
  r = await o.stage(await o.fetch([R('R1', '13'), R('R9', '12', 'Vino Nuovo')], { date: '2026-12-02' }));
  check('O4', 'file vecchio ritoccato con data nuova: un valore che torna indietro richiede la decisione',
    r.code === 2 && r.body.record_che_tornano_indietro === 1 && !(await o.record('R9')), JSON.stringify(r.body));

  // due scrittori insieme: la fonte è di un solo tentativo
  const held = await connectLocal(url);
  const held1 = asJson((await held.query('select catalog.begin_import_run($1, $2, $3, $4, $5) as r', [o.code, sha(`${RUN}-held`), 'prova', null, 'pg-partner'])).rows[0].r);
  const c = await o.fetch([R('R1', '14,5')], { date: '2026-12-05' });
  r = await o.stage(c);
  check('O5', 'mentre un import è in corso il secondo si ferma senza scrivere', r.code === 1 && /già in corso/.test(r.body.codice) && (await o.alcoholOf('R1')) === 14, JSON.stringify(r.body));
  r = await o.stage(c, '--takeover');
  check('O6', 'un tentativo ancora vivo non si abbandona, nemmeno con --takeover', r.code === 1 && /ancora attivo/.test(r.body.codice), JSON.stringify(r.body));
  // interruzione: il processo sparisce e il battito invecchia
  await held.close();
  await q("update catalog.import_runs set heartbeat_at = now() - interval '1 hour' where id = $1", [held1.run_id]);
  r = await o.stage(c);
  check('O7', 'interruzione: senza --takeover resta fermo', r.code === 1, JSON.stringify(r.body));
  r = await o.stage(c, '--takeover');
  check('O8', 'ripresa con --takeover: applicata, il tentativo interrotto è abbandonato',
    r.code === 0 && (await o.alcoholOf('R1')) === 14.5 && (await q('select status from catalog.import_runs where id = $1', [held1.run_id]))[0].status === 'abandoned', JSON.stringify(r.body));

  const d = await o.fetch([R('R1', '15')], { date: '2026-12-06' });
  let [p1, p2] = await Promise.all([o.stage(d), o.stage(a)]);
  if (p1.code === 1 && /già in corso/.test(p1.body.codice)) p1 = await o.stage(d);
  check('O9', 'nuova e vecchia lanciate insieme: resta la nuova, la vecchia è rifiutata o trova la fonte occupata',
    p1.code === 0 && p2.code !== 0 && (await o.alcoholOf('R1')) === 15, JSON.stringify([p1.body, p2.body]));

  await o.deliver([R('R2', '12', 'Secondo Vino')], { date: '2026-12-07' });
  r = await o.stage(await o.fetch([R('R1', '15')], { date: '2026-12-03', complete: true }));
  check('O10', 'catalogo completo più vecchio: rifiutato, nessun ritiro', r.code === 2 && (await o.record('R2')).removed_from_source_at === null, JSON.stringify(r.body));
  await o.deliver([R('R1', '15'), R('R3', '13', 'Terzo Vino'), R('R4', '13', 'Quarto Vino'), R('R5', '13', 'Quinto Vino'), R('R6', '13', 'Sesto Vino')], { date: '2026-12-08' });
  await o.deliver([R('R1', '15'), R('R3', '13', 'Terzo Vino'), R('R4', '13', 'Quarto Vino'), R('R5', '13', 'Quinto Vino'), R('R6', '13', 'Sesto Vino')], { date: '2026-12-09', complete: true });
  check('O11', 'catalogo completo più recente: ritira ciò che non contiene', (await o.record('R2')).removed_from_source_at !== null);

  r = await o.stage(await o.fetch([R('R1', '15,2'), R('R2', '12', 'Secondo Vino'), R('R3', '13', 'Terzo Vino')], { date: '2026-12-11' }));
  check('O14', 'record ritirato che ricompare identico in un file con data nuova: serve la decisione',
    r.code === 2 && r.body.cause?.includes('record_ritirati_che_ricompaiono') && (await o.record('R2')).removed_from_source_at !== null && (await o.alcoholOf('R1')) === 15, JSON.stringify(r.body));

  r = await o.stage(a);
  const current = r.body.consegna_corrente.id;
  const reason = 'ripristino chiesto dal produttore (prova)';
  // la sola conferma sull'import ordinario non esiste più: la decisione è del curatore
  const viaFlag = await o.stage(a, '--confirm-over', current, '--reason', reason);
  check('O12a', 'l\'import ordinario rifiuta --confirm-over/--reason: nessun bypass dal comando di import', viaFlag.code === 2 && viaFlag.body.cause?.includes('conferma_fuori_dal_percorso_ordinario') && (await o.alcoholOf('R1')) === 15, JSON.stringify(viaFlag.body));
  const wrong = await o.restore(a, '00000000-0000-4000-8000-00000000dead');
  check('O12b', 'la decisione per una consegna corrente diversa è rifiutata dal database', wrong.code === 2 && /non si riferisce alla consegna corrente/.test(wrong.body.motivo), JSON.stringify(wrong.body));
  const auth = await o.restore(a, current, reason);
  check('O12c', 'decisione del curatore emessa (ruolo curatore): nessuno staging', auth.code === 0 && auth.body.esito === 'ripristino_autorizzato' && auth.body.scritture_staging === 0, JSON.stringify(auth.body));
  r = await o.stage(a);
  const kept = asJson((await q("select counts -> 'partner_delivery' as d from catalog.import_runs where source_id = $1 and status = 'succeeded' order by seq desc limit 1", [o.id]))[0].d);
  check('O12', 'ripristino intenzionale: applicato dalla porta e registrato con la consegna scavalcata, il motivo e chi ha deciso',
    r.code === 0 && (await o.alcoholOf('R1')) === 13 && kept.decision?.over_run === current && kept.decision?.reason === reason && kept.decision?.authorized_by === 'pg-partner', JSON.stringify([r.body, kept]));
  const snapRows = loadSnapshot(a).prepared.rows;
  check('O12d', 'l\'impronta di contenuto calcolata dal CLI è quella ricalcolata dal database', kept.content_sha256 === deliveryContentDigest(snapRows), JSON.stringify(kept));
  await o.deliver([R('R1', '15,5')], { date: '2026-12-10' });
  r = await o.stage(a);
  check('O13', 'dopo un\'altra consegna la decisione consumata non vale più: la consegna vecchia è di nuovo rifiutata',
    r.code === 2 && r.body.cause?.includes('contenuto_gia_superato') && (await o.alcoholOf('R1')) === 15.5, JSON.stringify(r.body));
  const reuse = await o.restore(a, current, reason);
  check('O13b', 'lo stesso comando di ripristino, rilanciato dopo un\'altra consegna, non vale più', reuse.code === 2 && /non si riferisce alla consegna corrente/.test(reuse.body.motivo), JSON.stringify(reuse.body));

  // il caricatore reale (ruolo catalog_loader) non ha altra strada: finish generico e scrittura diretta sono bloccati dal database
  const ld = await connectLocal(url);
  let started = null;
  try {
    started = asJson((await ld.query('select catalog.begin_import_run($1, $2, $3, $4, $5) as r', [o.code, sha(`${RUN}-bypass`), 'prova', 1, 'pg-partner'])).rows[0].r);
    await ld.query("select catalog.stage_source_records($1::uuid, ($2::text)::jsonb)", [started.run_id, JSON.stringify([{ external_id: 'BYPASS', status: 'active', scope: 'wine', country: 'Italy', region: null, sub_region: null, reference_external_id: null, payload: { external_id: 'BYPASS', producer: { name: o.producer } }, raw: {}, content_hash: sha('bypass') }])]);
    const direct = await ld.query("select catalog.finish_import_run($1::uuid, 1, '{\"data_rows\":1,\"coverage\":\"partial\"}'::jsonb)", [started.run_id]).then(() => 'chiusa', (e) => String(e?.errno ?? e?.code ?? e?.message));
    const forged = await ld.query("select set_config('catalog.finishing', $1, false)", [started.run_id]).then(() => ld.query("update catalog.import_runs set status = 'succeeded', finished_at = now() where id = $1::uuid", [started.run_id])).then(() => 'chiusa', (e) => String(e?.errno ?? e?.code ?? e?.message));
    const write = await ld.query("update catalog.source_records set content_hash = $1 where source_id = $2", [sha('forgiato'), o.id]).then(() => 'scritto', (e) => String(e?.errno ?? e?.code ?? e?.message));
    check('P1', 'ruolo caricatore vero: finish generico, chiusura con marcatore falsificato e scrittura diretta dei record sono bloccati',
      direct === '42501' && forged === '42501' && write === '42501' && !(await o.record('BYPASS')), JSON.stringify({ direct, forged, write }));
  } finally {
    if (started) await ld.query('select catalog.fail_import_run($1::uuid, $2)', [started.run_id, 'prova di bypass chiusa']).catch(() => {});
    await ld.close();
  }
  const noAuth = await source('N', { authorizeImport: false });
  const na = await noAuth.stage(await noAuth.fetch([R('R1', '13')], { date: '2026-12-01' }));
  check('P2', 'senza autorizzazione tecnica la fonte, pur autorizzata sul piano legale, non importa nulla', na.code === 1 && /importazione tecnica non autorizzata/.test(na.body.codice) && !(await noAuth.record('R1')), JSON.stringify(na.body));
  const rv = await runCli(['import-revoke', o.code, '--reason', 'sospensione per verifica (prova)', '--actor', 'pg-partner'], deps);
  const blocked = await o.stage(await o.fetch([R('R1', '16')], { date: '2026-12-14' }));
  check('P3', 'revoca dell\'autorizzazione tecnica: nessun nuovo import, il dato non cambia', rv.code === 0 && blocked.code === 1 && /importazione tecnica non autorizzata/.test(blocked.body.codice) && (await o.alcoholOf('R1')) === 15.5, JSON.stringify([rv.body, blocked.body]));
  await runCli(['import-authorize', o.code, '--until', new Date(Date.now() + 30 * 86_400_000).toISOString(), '--reason', 'ripresa dopo la verifica (prova)', '--actor', 'pg-partner'], deps);

  // ------------------------------------------------------------------------------------------- gradazione e sostegno
  const g = await source('G');
  const G = (ref, alc, ml = 750, wine = 'Rosso Grado') => [ref, wine, 2021, ml, alc];
  const B = (alc) => ['B1', 'Bianco Grado', 2022, 750, alc];
  await g.deliver([G('R1', '13,5'), G('R2', '13,5', 1500), B('12')], { date: '2026-11-01' });
  await decideAll(g);
  const red = await vintage(g, 'Rosso Grado', 2021);
  const white = await vintage(g, 'Bianco Grado', 2022);
  check('G0', 'il sostegno corrente della gradazione è nel database (migration 20261225100000)', await installed());
  await gradazione(g);
  await accept((await claims(red)).at(-1).id);
  await g.deliver([G('R1', '14'), G('R2', '14', 1500), B('12')], { date: '2026-11-02' });
  check('G3', 'il valore non più sostenuto non è più leggibile', (await shown(red)).length === 0, String(await shown(red)));
  check('G4', 'lo storico resta: la rivendicazione è ancora registrata come accettata', (await claims(red)).some((x) => x.status === 'accepted' && Number(x.valore) === 13.5));
  let p = gradazione(g);
  let open = (await claims(red)).filter((x) => x.status === 'proposed');
  check('G5', 'il nuovo valore nasce PROPOSTO e non si vede prima della curatela', p.code === 0 && open.length === 1 && Number(open[0].valore) === 14 && (await shown(red)).length === 0, p.out.slice(-400));
  await accept(open[0].id);
  check('G6', 'dopo la curatela si vede il nuovo valore e il vecchio è superato, non cancellato',
    (await shown(red)).join() === '14' && (await claims(red)).some((x) => x.status === 'superseded' && Number(x.valore) === 13.5), String(await shown(red)));

  await g.deliver([G('R1', '14'), G('R2', '15', 1500), B('12')], { date: '2026-11-03' });
  p = gradazione(g);
  check('G7', 'formati discordi della stessa annata: nessun valore leggibile e nessuna proposta',
    (await shown(red)).length === 0 && (await claims(red)).filter((x) => x.status === 'proposed').length === 0 && p.out.includes('R2=15'), p.out.slice(-600));
  // il ritorno di R2 a un valore già dichiarato è un valore che torna: decisione esplicita del curatore, come previsto
  await g.forceDeliver([G('R1', '14'), G('R2', '14', 1500), B('12')], { date: '2026-11-04' }, 'correzione del formato 1500 confermata dal produttore (prova)');
  check('G8', 'formati di nuovo concordi: il valore accettato torna leggibile', (await shown(red)).join() === '14', String(await shown(red)));

  await g.deliver([G('R1', '14', 750, 'Altro Vino'), G('R2', '14', 1500), B('12')], { date: '2026-11-05' });
  const holder = (await q("select r.external_id from catalog.attribute_claims c join catalog.source_records r on r.id = c.source_record_id where c.vintage_id = $1 and c.status = 'accepted' and c.attribute_key = 'alcohol_pct'", [red.id]))[0]?.external_id;
  check('G9', 'codice riga riusato per un altro vino: la sua gradazione non sostiene più il vino precedente',
    holder === 'R1' ? (await shown(red)).length === 0 : (await shown(red)).join() === '14', `${holder} ${await shown(red)}`);
  if (holder === 'R1') {
    gradazione(g);
    open = (await claims(red)).filter((x) => x.status === 'proposed');
    check('G10', 'il formato che dichiara ancora il vino permette una nuova proposta', open.length === 1, JSON.stringify(await claims(red)));
    if (open[0]) await accept(open[0].id);
    check('G11', 'accettata, torna leggibile col sostegno del record rimasto', (await shown(red)).join() === '14', String(await shown(red)));
  }

  // un valore respinto non si ripropone (stessa fonte, stessa annata)
  await g.deliver([G('R1', '14,3', 750, 'Altro Vino'), G('R2', '14,4', 1500), B('12')], { date: '2026-11-06' });
  gradazione(g);
  for (const x of (await claims(red)).filter((c2) => c2.status === 'proposed')) await q("select catalog.review_attribute_claim($1, 'rejected', 'pg-partner')", [x.id]);
  const rejected = (await claims(red)).filter((x) => x.status === 'rejected').length;
  gradazione(g);
  check('G15', 'un valore respinto dal curatore non viene riproposto', rejected > 0 && (await claims(red)).filter((x) => x.status === 'proposed').length === 0, JSON.stringify(await claims(red)));

  // due record con nomi diversi collegati allo stesso vino: un valore discorde non è una certezza
  const m = await source('M');
  await m.deliver([['M1', 'Vino Due Nomi', 2020, 750, '14']], { date: '2026-11-01' });
  await decideAll(m);
  const two = await vintage(m, 'Vino Due Nomi', 2020);
  await m.deliver([['M1', 'Vino Due Nomi', 2020, 750, '14'], ['M2', 'Vino Due Nomi Magnum', 2020, 1500, '15']], { date: '2026-11-02' });
  await decideAll(m, { 'Vino Due Nomi Magnum': two.wine_id });
  p = gradazione(m);
  check('G16', 'nomi diversi, stesso vino, gradazioni diverse: nessuna proposta e il record discorde è elencato',
    p.code === 0 && (await claims(two)).length === 0 && p.out.includes('M2=15'), p.out.slice(-900));
  await accept(await propose(two, m.id, 14, 'M1'));
  check('G17', 'e anche se accettata a mano non si legge', (await shown(two)).length === 0, String(await shown(two)));

  // un'altra fonte indipendente conserva il proprio sostegno
  gradazione(g);
  await accept((await claims(white)).filter((x) => x.status === 'proposed').at(-1).id);
  check('G12', 'bianco: gradazione del produttore accettata', (await shown(white)).join() === '12');
  const other = await source('H');
  await other.deliver([['H1', 'Bianco Grado', 2022, 750, '12,5']], { date: '2026-11-01' });
  await decideAll(other, { 'Bianco Grado': white.wine_id });
  await accept(await propose(white, other.id, 12.5, 'H1'));
  await g.deliver([G('R1', '14,3', 750, 'Altro Vino'), G('R2', '14,4', 1500), B('13')], { date: '2026-11-07' });
  p = gradazione(g);
  check('G13', 'l\'altra fonte resta leggibile e il produttore non propone di scavalcarla',
    (await shown(white)).join() === '12.5' && (await claims(white)).filter((x) => x.status === 'proposed').length === 0 && p.out.includes(other.code), p.out.slice(-700));

  await q("select catalog.source_revoke($1, 'prova', 'pg-partner')", [g.code]);
  await other.deliver([['H1', 'Bianco Grado', 2022, 750, '11']], { date: '2026-11-02' });
  const hidden = (await shown(white)).length === 0;
  await other.forceDeliver([['H1', 'Bianco Grado', 2022, 750, '12,5']], { date: '2026-11-03' }, 'valore confermato (prova)');
  check('G18', 'anche l\'altra fonte è sostenuta solo dal proprio record', hidden && (await shown(white)).join() === '12.5', `${hidden} ${await shown(white)}`);

  // l'annata nata solo dalla fonte revocata perde il proprio sostegno (regola preesistente): la rivendicazione dell'altra fonte non si tocca
  const own = (await claims(white)).filter((x) => x.source_id === other.id).map((x) => x.status);
  const gone = (await claims(red)).every((x) => x.status !== 'accepted');
  check('G14', 'revoca della fonte: le sue gradazioni sono superate e non si leggono; quella dell\'altra fonte resta accettata', gone && (await shown(red)).length === 0 && own.join() === 'accepted', `${own} / ${await shown(red)}`);
} catch (e) {
  check('X', 'la prova è arrivata in fondo', false, String(e?.stack ?? e).slice(0, 900));
} finally {
  await admin.close();
  rmSync(dir, { recursive: true, force: true });
}
const failed = results.filter((x) => !x).length;
console.log(`\n${results.length - failed} superati, ${failed} falliti`);
process.exitCode = failed ? 1 : 0;
