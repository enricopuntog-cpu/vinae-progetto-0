// WI-EXECUTION-17 — logica dei comandi di `acquire.mjs`, con le dipendenze iniettabili (rete, orologio, database, ambiente):
// così il comando si prova per intero senza rete e senza database (test/acquire-cli.test.mjs). `acquire.mjs` è solo l'involucro.
//
// Il comando restituisce `{ code, body }`; `body` contiene SOLO conteggi e codici, mai contenuti dei dati né credenziali.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createSnapshot, assertPrivateRoot, verifySnapshot } from './snapshot.mjs';
import { acquireCatalog, ELID_PARSER_VERSION, AcquisitionStop } from './adapters/elid.mjs';
import { fetchBclCsv, parseBclCsv, listingMonthFromName, BCL_PARSER_VERSION } from './adapters/bcl.mjs';
import { ELID_PROFILE, BCL_PROFILE, ELID_SOURCE_CODE, BCL_SOURCE_CODE } from './profiles.mjs';
import { loadSnapshot, ELID_PAGES_FILE } from './sources.mjs';
import { buildLwinIndex } from './lwin-index.mjs';
import { measureElid, measureBcl } from './measure.mjs';
import { recognizeCommercialProduct, commercialBenchmark } from './commercial.mjs';
import { elidCoverage, bclCoverage, partnerCoverage, coverageForManifest } from './coverage.mjs';
import { parsePartnerCsv } from './adapters/partner-csv.mjs';
import { prepare, stageToDatabase } from './pipeline.mjs';
import { loadPartnerProfile, readDelivery, releaseExpired, assertPartnerSourceAuthorized } from './partner.mjs';
import { readLedger, recordRequest, withLock } from './ledger.mjs';
import { DeliveryRefused, deliveryContentDigest, validCatalogDate } from './delivery-order.mjs';
import { stagingUrlFromEnv, assertIsolatedBench } from './staging-guard.mjs';
import { assertCloudAuthorized, CLOUD_ENABLE_ENV } from '../lib/cloud-target.mjs';
import { assertCloudSession, assertLoaderPrivileges, applySessionLimits } from '../lib/cloud-guards.mjs';

/** Tetto di una consegna sul percorso cloud: oltre, il percorso non ha il controllo del WAL del caricatore LWIN (vedi CLOUD_IMPORT_RUNBOOK). */
export const PARTNER_CLOUD_MAX_ROWS = 20000;

class Exit extends Error {
  constructor(code, body) {
    super('exit');
    this.code = code;
    this.body = body;
  }
}
const out = (code, body) => {
  throw new Exit(code, body);
};

export async function runCli(argv, deps) {
  const [command, target] = argv;
  const arg = (name, fallback = null) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : fallback;
  };
  const has = (name) => argv.includes(`--${name}`);

  /** URL del banco: solo da ambiente (negli argomenti resterebbe visibile nell'elenco dei processi) e solo loopback. */
  function benchUrl() {
    if (has('db-url')) out(2, { esito: 'rifiutato', motivo: 'URL del database negli argomenti non ammesso: usare la variabile d\'ambiente VINEA_STAGING_DB_URL' });
    try {
      return stagingUrlFromEnv(deps.env ?? {});
    } catch (e) {
      return out(2, { esito: 'rifiutato', motivo: String(e?.message ?? e).replace(/\s+/g, ' ').slice(0, 160) });
    }
  }
  /** Il database raggiunto deve essere un banco isolato, non solo un indirizzo loopback; per una fonte Partner anche l'autorizzazione legale. */
  async function assertBench(url, partner) {
    const admin = await deps.connectAdmin(url);
    try {
      await assertIsolatedBench(admin);
      if (partner) await assertPartnerSourceAuthorized(admin, partner);
    } catch (e) {
      out(2, { esito: 'rifiutato', motivo: String(e?.message ?? e).replace(/\s+/g, ' ').slice(0, 160) });
    } finally {
      await admin.close();
    }
  }

  async function fetchElid() {
    const root = assertPrivateRoot(arg('root'));
    const max = Number(arg('max', '100'));
    const page = Number(arg('page', '100'));
    const q = arg('q');
    const prefix = arg('country-prefix');
    if (!Number.isInteger(max) || max < 1 || max > ELID_PROFILE.pilot_caps.extended_max) out(2, { esito: 'rifiutato', motivo: `--max tra 1 e ${ELID_PROFILE.pilot_caps.extended_max}` });
    const dir = join(root, ELID_PROFILE.code);
    mkdirSync(dir, { recursive: true });
    const ledgerPath = join(dir, 'ledger.json');
    // una sola acquisizione ELID alla volta: due processi insieme raddoppierebbero le richieste verso il titolare
    await withLock(join(dir, 'fetch.lock'), async () => {
      const ledger = readLedger(ledgerPath); // un registro illeggibile ferma l'acquisizione (non si riparte da un conteggio falso)
      // --extend <snapshot>: il nuovo snapshot è CUMULATIVO (pagine precedenti + nuove). Una traversata cumulativa arrivata in
      // fondo al catalogo è completa; altrimenti resta cumulativa e NON ritira nulla per assenza.
      const extend = arg('extend');
      let prior = null;
      let priorText = '';
      let priorEntries = 0;
      if (extend) {
        prior = verifySnapshot(extend);
        if (prior.manifest.source_code !== ELID_PROFILE.code || typeof prior.manifest.next_cursor !== 'string') out(2, { esito: 'rifiutato', motivo: 'lo snapshot da estendere non ha un cursore di ripresa' });
        priorText = readFileSync(join(extend, ELID_PAGES_FILE), 'utf8');
        priorEntries = priorText.split('\n').filter((l) => l.trim()).reduce((a, l) => a + (JSON.parse(l).body?.data?.length ?? 0), 0);
      }
      if (prior) {
        const pq = prior.manifest.origin?.query ?? null;
        const pp = prior.manifest.origin?.country_prefix ?? null;
        if ((q ?? null) !== pq || ((prefix ?? null) !== pp && prefix !== undefined && prefix !== null)) out(2, { esito: 'rifiutato', motivo: 'ricerca (--q) e filtro (--country-prefix) devono coincidere con lo snapshot da estendere' });
      }
      if (priorEntries + max > ELID_PROFILE.pilot_caps.extended_max) out(2, { esito: 'rifiutato', motivo: `il tetto del pilota è ${ELID_PROFILE.pilot_caps.extended_max} record (già ${priorEntries})` });
      const result = await acquireCatalog({ maxRecords: max, pageSize: page, q, startAfter: prior ? prior.manifest.next_cursor : arg('after'), ledger },
        { ...deps, countRequest: async () => recordRequest(ledgerPath, deps.now()) });
      const pages = result.pages;
      if (pages.length === 0) out(1, { esito: 'nessuna_pagina', fermata: result.stopped });
      const body = `${priorText}${pages.map((p) => JSON.stringify({ request: p.request, received_at: p.received_at, body: p.body, discarded_fields: p.discarded_fields })).join('\n')}\n`;
      const origin = {
        api: `${ELID_PROFILE.access.base_url}/wines`, query: q, start_after: prior ? prior.manifest.origin.start_after : arg('after'),
        extended_from: prior ? prior.manifest.snapshot_sha256 : null, pages: pages.length + (prior ? prior.manifest.origin.pages : 0),
        country_prefix: prefix ?? prior?.manifest.origin.country_prefix ?? null, requests_attempts: pages.map((p) => p.attempts),
      };
      const coverage = elidCoverage({ origin, stop: result.stopped });
      const snap = createSnapshot({
        rootDir: root, profile: ELID_PROFILE, files: [{ name: ELID_PAGES_FILE, bytes: Buffer.from(body) }],
        retrievedAt: prior ? prior.manifest.retrieved_at : pages[0].received_at, origin, parserVersion: ELID_PARSER_VERSION, coverage,
        extra: { stop: result.stopped, next_cursor: result.next_cursor, note: 'Solo catalogo (16 campi); nessuna scheda d\'annata richiesta.' },
      });
      const loaded = loadSnapshot(snap.dir);
      out(0, { esito: 'acquisito', creato: snap.created, snapshot: snap.dir, snapshot_sha256: snap.manifest.snapshot_sha256, acquisition_id: snap.manifest.acquisition_id, copertura: coverage.mode, fermata: result.stopped, parser: loaded.parsed.stats });
    }, { timeoutMs: 1000 });
  }

  async function fetchBcl() {
    const root = assertPrivateRoot(arg('root'));
    const url = arg('url');
    if (!url) out(2, { esito: 'rifiutato', motivo: 'serve --url del file ufficiale' });
    const got = await fetchBclCsv(url, deps);
    const name = decodeURIComponent(new URL(url).pathname.split('/').pop());
    // il file letto per intero (il parser rifiuta i file oltre i limiti: se non lancia, la lettura è completa)
    parseBclCsv(got.bytes.toString('utf8'), { retrievedAt: got.retrieved_at, snapshotSha256: '0'.repeat(64), listingMonth: listingMonthFromName(name) });
    const coverage = bclCoverage({ parsedAll: true });
    const snap = createSnapshot({
      rootDir: root, profile: BCL_PROFILE, files: [{ name, bytes: got.bytes }], retrievedAt: got.retrieved_at, origin: got.origin,
      parserVersion: BCL_PARSER_VERSION, coverage, extra: { dataset_notes: BCL_PROFILE.dataset_notes },
    });
    const loaded = loadSnapshot(snap.dir);
    out(0, { esito: 'acquisito', creato: snap.created, snapshot: snap.dir, snapshot_sha256: snap.manifest.snapshot_sha256, acquisition_id: snap.manifest.acquisition_id, copertura: coverage.mode, parser: loaded.parsed.stats, mese_listino: loaded.listingMonth ?? null });
  }

  // WI-DATA-03: il file consegnato da un produttore entra nello stesso percorso (snapshot → inspect → stage). Parziale per difetto.
  async function fetchPartner() {
    if (!arg('file') || !arg('profile') || !arg('root')) out(2, { esito: 'rifiutato', motivo: 'servono --file, --profile e --root' });
    const root = assertPrivateRoot(arg('root'));
    // la data che il produttore dà al catalogo: è l'ordine delle consegne (l'ora dell'acquisizione locale non lo prova)
    const catalogDate = has('catalog-date') ? arg('catalog-date') : null;
    if (has('catalog-date') && !validCatalogDate(catalogDate, deps.now())) out(2, { esito: 'rifiutato', motivo: 'bad_catalog_date' });
    let profile;
    let delivery;
    try {
      profile = loadPartnerProfile(arg('profile'), { now: deps.now() });
      delivery = await readDelivery(arg('file'), { profile, delimiter: arg('delimiter'), encoding: arg('encoding', 'utf-8'), catalogDate });
    } catch (e) {
      if (e instanceof AcquisitionStop) out(2, { esito: 'rifiutato', motivo: e.reason, ...e.detail });
      throw e;
    }
    const retrievedAt = new Date(deps.now()).toISOString();
    const parsed = parsePartnerCsv(delivery.text, { profile, retrievedAt, snapshotSha256: '0'.repeat(64), delimiter: delivery.delimiter });
    const invalid = prepare(profile.code, parsed).invalid.length;
    const { coverage, declined } = partnerCoverage({ declaredComplete: has('complete'), rows: parsed.stats.accepted, rejected: parsed.stats.rejected + invalid });
    const snap = createSnapshot({
      rootDir: root, files: delivery.files, retrievedAt, parserVersion: delivery.parserVersion, coverage,
      profile: { code: profile.code, name: profile.name, license: profile.license, license_url: profile.license_url, attribution: profile.attribution, verified_on: profile.release.signed_on },
      extra: {
        source_kind: 'partner_file', partner: profile, delimiter: parsed.stats.delimiter, encoding: delivery.encoding, partner_delivery: { catalog_date: catalogDate },
        release: { document_sha256: profile.release.sha256, signed_on: profile.release.signed_on, approved_by: profile.release.approved_by,
          approved_on: profile.release.approved_on, expires_on: profile.release.expires_on },
      },
    });
    const loaded = loadSnapshot(snap.dir);
    const s = loaded.parsed.stats;
    // una riga con codice a barre è prova di PRODOTTO: il generatore di proposte non ne fa un vino. Va detto subito, non scoperto dopo.
    const commercial = loaded.prepared.eligibility.commercial_product ?? 0;
    out(0, {
      esito: 'acquisito', creato: snap.created, snapshot: snap.dir, snapshot_sha256: snap.manifest.snapshot_sha256, acquisition_id: snap.manifest.acquisition_id,
      copertura: coverage.mode, ...(declined ? { completezza_non_accettata: declined } : {}), data_catalogo: catalogDate, parser: s, idoneita: loaded.prepared.eligibility,
      ...(commercial ? { avvisi: [{ codice: 'righe_con_codice_a_barre_senza_proposta', righe: commercial }] } : {}),
      riconciliazione: { righe: s.data_rows, accettate: s.accepted, scartate: s.rejected, duplicate_identiche: s.identical_duplicates,
        scartate_in_validazione: loaded.prepared.invalid.length, quadra: s.data_rows === s.accepted + s.rejected + s.identical_duplicates },
      scarti: loaded.parsed.rejected.slice(0, 50).map((x) => ({ riga: x.line, codice: x.code })),
      rilievi: loaded.prepared.issues,
    });
  }

  try {
    if (command === 'fetch' && target === 'partner') await fetchPartner();
    else if (command === 'fetch' && target === 'elid') await fetchElid();
    else if (command === 'fetch' && target === 'bcl') await fetchBcl();
    else if (command === 'inspect' && target) {
      const loaded = loadSnapshot(target);
      out(0, { esito: 'prova', scritture: 0, fonte: loaded.manifest.source_code, snapshot_sha256: loaded.manifest.snapshot_sha256, copertura: coverageForManifest(loaded.manifest).mode,
        parser: loaded.parsed.stats, idoneita: loaded.prepared.eligibility, scartati_in_validazione: loaded.prepared.invalid.length, rilievi: loaded.prepared.issues });
    } else if (command === 'measure' && target) {
      const lwin = arg('lwin');
      if (!lwin) out(2, { esito: 'rifiutato', motivo: 'serve --lwin (file LWIN locale già autorizzato)' });
      const loaded = loadSnapshot(target);
      const idx = await (deps.buildLwinIndex ?? buildLwinIndex)(lwin);
      // si misurano i SOLI record che la validazione accetta (quelli che lo staging riceverebbe): i rifiutati sono contati a parte
      const recs = loaded.prepared.rows.map((r) => r.payload);
      const identityOnly = loaded.manifest.source_code === ELID_SOURCE_CODE || loaded.manifest.source_kind === 'partner_file';
      const report = identityOnly ? measureElid(recs, idx) : measureBcl(recs, loaded.parsed.economic ?? [], idx);
      if (!identityOnly) {
        // WI-EXECUTION-17 D: riconoscimento dei prodotti commerciali contro le identità note (solo candidati: nessuna identità nasce da un nome commerciale)
        const classes = {};
        for (const r of recs) { const c = recognizeCommercialProduct(r, idx).cls; classes[c] = (classes[c] ?? 0) + 1; }
        report.commercial_recognition = { classes, records: recs.length, note: 'candidati per il curatore: nessun prodotto crea un\'identità; il candidato forte non è una conferma' };
      }
      const body = { esito: 'misura', scritture_database: 0, fonte: loaded.manifest.source_code, snapshot_sha256: loaded.manifest.snapshot_sha256, lwin_file: idx.stats,
        parser: loaded.parsed.stats, record_misurati: recs.length, scartati_in_validazione: loaded.prepared.invalid.length, misure: report };
      const outPath = arg('out');
      if (outPath) {
        assertPrivateRoot(join(outPath, '..'));
        writeFileSync(outPath, `${JSON.stringify(body, null, 2)}\n`, { flag: 'wx' });
      }
      out(0, body);
    } else if (command === 'benchmark' && target) {
      // benchmark deterministico del riconoscimento commerciale sul file LWIN locale (sola lettura, nessun dato di fonte)
      const idx = await (deps.buildLwinIndex ?? buildLwinIndex)(target);
      const n = has('n') ? Math.min(Math.max(Number.parseInt(arg('n'), 10) || 100, 10), 5000) : 100;
      out(0, { esito: 'benchmark', scritture_database: 0, lwin_file: idx.stats, risultato: commercialBenchmark(idx, { n }) });
    } else if (command === 'stage' && target) {
      const url = benchUrl();
      const loaded = loadSnapshot(target);
      const partner = loaded.manifest.source_kind === 'partner_file' ? loaded.manifest.partner : null;
      // la conferma di una consegna fuori ordine NON viaggia con l'import ordinario: è una decisione del curatore (comando `restore`)
      if (has('confirm-over') || has('reason')) out(2, { esito: 'rifiutato', motivo: 'ordine_consegne', cause: ['conferma_fuori_dal_percorso_ordinario'], per_procedere: 'la decisione si emette con il comando restore (ruolo curatore); l\'import ordinario non accetta --confirm-over/--reason' });
      if (partner && releaseExpired(partner.release, deps.now())) out(2, { esito: 'rifiutato', motivo: 'liberatoria scaduta: nessuna scrittura' });
      await assertBench(url, partner);
      const sourceCode = loaded.manifest.source_code;
      const parserVersion = partner ? loaded.manifest.parser_version : sourceCode === ELID_SOURCE_CODE ? ELID_PARSER_VERSION : sourceCode === BCL_SOURCE_CODE ? BCL_PARSER_VERSION : null;
      const coverage = coverageForManifest(loaded.manifest);
      const db = await deps.connectLocal(url, { role: 'catalog_loader' });
      try {
        const res = await stageToDatabase(db, { sourceCode, snapshot: { dir: target, manifest: loaded.manifest }, coverage, parserVersion, rows: loaded.prepared.rows,
          expectedRows: loaded.prepared.rows.length, allowMassRemoval: has('allow-mass-removal'), takeover: has('takeover'),
          partner: partner ? { catalogDate: loaded.manifest.partner_delivery?.catalog_date ?? null } : null });
        out(0, { esito: 'staging', copertura: coverage.mode, ...res });
      } catch (e) {
        if (e instanceof DeliveryRefused) out(2, { esito: 'rifiutato', motivo: 'ordine_consegne', ...e.detail });
        throw e;
      } finally {
        await db.close();
      }
    } else if (command === 'restore' && target) {
      // decisione intenzionale del curatore: legata alla consegna CORRENTE (--confirm-over) e al contenuto di questa consegna
      const url = benchUrl();
      const loaded = loadSnapshot(target);
      const partner = loaded.manifest.source_kind === 'partner_file' ? loaded.manifest.partner : null;
      if (!partner) out(2, { esito: 'rifiutato', motivo: 'il ripristino riguarda le sole consegne dei produttori' });
      if (releaseExpired(partner.release, deps.now())) out(2, { esito: 'rifiutato', motivo: 'liberatoria scaduta: nessuna scrittura' });
      if (!has('confirm-over') || !arg('reason') || !arg('actor')) out(2, { esito: 'rifiutato', motivo: 'servono --confirm-over <id della consegna corrente>, --reason "<motivo>" e --actor "<chi decide>"' });
      await assertBench(url, partner);
      const digest = deliveryContentDigest(loaded.prepared.rows);
      const db = await deps.connectLocal(url, { role: 'catalog_curator' });
      try {
        const res = await db.query('select catalog.partner_delivery_restore_authorize($1, $2::uuid, $3, $4, $5)::text as id', [loaded.manifest.source_code, arg('confirm-over'), digest, arg('reason'), arg('actor')]);
        out(0, { esito: 'ripristino_autorizzato', evento: res.rows[0].id, fonte: loaded.manifest.source_code, content_sha256: digest, valida_ore: 12, scritture_staging: 0,
          per_procedere: 'lanciare ora lo stage di questo stesso snapshot, senza opzioni: la porta del database consuma la decisione' });
      } catch (e) {
        if (e instanceof Exit) throw e;
        out(2, { esito: 'rifiutato', motivo: String(e?.message ?? e).replace(/\s+/g, ' ').slice(0, 160) });
      } finally {
        await db.close();
      }
    } else if ((command === 'import-authorize' || command === 'import-revoke') && target) {
      // autorizzazione TECNICA dell'import, distinta da quella legale della fonte: porta del curatore, con motivo ed esecutore
      const url = benchUrl();
      if (!/^PARTNER-[A-Z0-9][A-Z0-9_-]{0,50}$/.test(target)) out(2, { esito: 'rifiutato', motivo: 'il codice deve essere quello di una fonte Partner (PARTNER-…)' });
      if (!arg('reason') || !arg('actor')) out(2, { esito: 'rifiutato', motivo: 'servono --reason "<motivo>" e --actor "<chi decide>"' });
      const until = command === 'import-authorize' ? Date.parse(arg('until') ?? '') : null;
      if (command === 'import-authorize' && Number.isNaN(until)) out(2, { esito: 'rifiutato', motivo: 'serve --until <data ISO> (al massimo 90 giorni)' });
      await assertBench(url, null);
      const db = await deps.connectLocal(url, { role: 'catalog_curator' });
      try {
        const res = command === 'import-authorize'
          ? await db.query('select catalog.partner_import_authorize($1, $2::timestamptz, $3, $4)::text as id', [target, new Date(until).toISOString(), arg('reason'), arg('actor')])
          : await db.query('select catalog.partner_import_revoke($1, $2, $3)::text as id', [target, arg('reason'), arg('actor')]);
        out(0, { esito: command === 'import-authorize' ? 'import_autorizzato' : 'import_revocato', evento: res.rows[0].id, fonte: target, ...(until ? { valido_fino_a: new Date(until).toISOString() } : {}) });
      } catch (e) {
        if (e instanceof Exit) throw e;
        out(2, { esito: 'rifiutato', motivo: String(e?.message ?? e).replace(/\s+/g, ' ').slice(0, 160) });
      } finally {
        await db.close();
      }
    } else if (command === 'stage-cloud' && target) {
      // PERCORSO CLOUD DELLE CONSEGNE DEI PRODUTTORI — DISABILITATO DI DEFAULT. Distinto da `stage` (che resta solo banco isolato): stesse
      // condizioni dell'import cloud del caricatore LWIN (cloud-target.mjs) e in più: solo file di un produttore, nessuna conferma di
      // ripristino, ruolo caricatore, login dedicato. L'ammissione tecnica, l'ordine e l'identità sono del DATABASE (partner_import_finish).
      if (has('confirm-over') || has('reason')) out(2, { esito: 'rifiutato', motivo: 'ordine_consegne', cause: ['conferma_fuori_dal_percorso_ordinario'] });
      const loaded = loadSnapshot(target);
      const partner = loaded.manifest.source_kind === 'partner_file' ? loaded.manifest.partner : null;
      if (!partner) out(2, { esito: 'rifiutato', motivo: 'il percorso cloud riguarda le sole consegne dei produttori' });
      if (releaseExpired(partner.release, deps.now())) out(2, { esito: 'rifiutato', motivo: 'liberatoria scaduta: nessuna scrittura' });
      if (loaded.prepared.rows.length > PARTNER_CLOUD_MAX_ROWS) out(2, { esito: 'rifiutato', motivo: `consegna oltre ${PARTNER_CLOUD_MAX_ROWS} record: il percorso cloud non ha il controllo del WAL` });
      const env = deps.env ?? {};
      let cloudTarget;
      try {
        cloudTarget = assertCloudAuthorized({ url: env.CATALOG_DATABASE_URL ?? null, env,
          flags: { cloud: true, targetRef: arg('target-ref'), allowProduction: has('allow-production'), databaseUrlOnCommandLine: has('database-url') } });
      } catch (e) {
        // nessuna cifra nel motivo: un URL malformato non deve rimandare indietro pezzi di sé (porta, host) nell'esito
        return out(2, { esito: 'rifiutato', motivo: String(e?.message ?? e).replace(/\d{2,}/g, '#').replace(/\s+/g, ' ').slice(0, 200), disattivato_di_default: env[CLOUD_ENABLE_ENV] === undefined });
      }
      const db = await deps.connectCloud(env.CATALOG_DATABASE_URL, { role: 'catalog_loader', caFile: arg('ca-file') });
      try {
        const q = (t, p) => db.query(t, p);
        await assertCloudSession(q, { kind: cloudTarget.kind, clientTlsVerified: db.clientTlsVerified === true, preRoleSsl: db.preRoleSsl ?? null,
          expectedLogin: cloudTarget.kind === 'pooler' ? cloudTarget.user.slice(0, -(cloudTarget.ref.length + 1)) : null });
        await assertLoaderPrivileges(q);
        // il controllo generico guarda finish_import_run: la porta delle consegne Partner va verificata a parte (migration WI-PARTNER-RELEASE-01 B applicata e eseguibile)
        const door = await q("select coalesce(has_function_privilege('catalog_loader', to_regprocedure('catalog.partner_import_finish(uuid,bigint,jsonb)'), 'EXECUTE'), false) as can_finish_partner", []);
        if (door.rows?.[0]?.can_finish_partner !== true) throw new Error('la porta di chiusura delle consegne dei produttori non è disponibile per il caricatore: migration non applicata');
        await applySessionLimits(db, { statementTimeoutMs: 120_000, lockTimeoutMs: 30_000, idleTxTimeoutMs: 60_000 });
        const sourceCode = loaded.manifest.source_code;
        const res = await stageToDatabase(db, { sourceCode, snapshot: { dir: target, manifest: loaded.manifest }, coverage: coverageForManifest(loaded.manifest),
          parserVersion: loaded.manifest.parser_version, rows: loaded.prepared.rows, expectedRows: loaded.prepared.rows.length,
          allowMassRemoval: has('allow-mass-removal'), takeover: false, partner: { catalogDate: loaded.manifest.partner_delivery?.catalog_date ?? null } });
        // solo conteggi e codici: l'esito della porta contiene anche i nomi dei produttori e la decisione (dati coperti da licenza): non escono
        const { result, ...head } = res;
        const counts = Object.fromEntries(Object.entries(result ?? {}).filter(([, v]) => typeof v === 'number' || typeof v === 'boolean'));
        out(0, { esito: 'staging_cloud', destinazione: { tipo: cloudTarget.kind, produzione: cloudTarget.production }, ...head, risultato: counts, pubblicazione: 'nessuna', promozione: 'nessuna' });
      } catch (e) {
        if (e instanceof Exit) throw e;
        if (e instanceof DeliveryRefused) out(2, { esito: 'rifiutato', motivo: 'ordine_consegne', ...e.detail });
        out(2, { esito: 'rifiutato', motivo: String(e?.message ?? e).replace(/\s+/g, ' ').slice(0, 200) });
      } finally {
        await db.close();
      }
    } else out(2, { esito: 'rifiutato', motivo: 'comando non riconosciuto (fetch partner|elid|bcl, inspect, measure, benchmark, stage, restore, import-authorize, import-revoke, stage-cloud)' });
  } catch (e) {
    if (e instanceof Exit) return { code: e.code, body: e.body };
    if (e instanceof AcquisitionStop) return { code: 1, body: { esito: 'fermata', motivo: e.reason, ...e.detail } };
    return { code: 1, body: { esito: 'errore', codice: String(e?.message ?? e).replace(/\s+/g, ' ').slice(0, 120) } };
  }
  return { code: 2, body: { esito: 'errore', codice: 'nessun esito' } };
}

