// WI-EXECUTION-16 — snapshot immutabile e manifest con checksum.
//
// Un dato acquisito da una fonte si conserva così com'è stato ricevuto, una volta sola, in una cartella FUORI dal repository
// (il repository è pubblico: i dati reali e le valutazioni non vi entrano mai). Il manifest dice che cosa è stato preso, da
// dove, quando, con quale licenza e con quale hash; `verifySnapshot` ricalcola tutto: un file toccato dopo l'acquisizione si vede.
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync, statSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { join, basename, dirname } from 'node:path';
import { canonical, insideRepo } from '../lib/paths.mjs';
import { canonicalJson, sha256Hex } from './contract.mjs';
import { acquisitionIdentity, validCoverage } from './coverage.mjs';

export const MANIFEST_VERSION = 'vinea-snapshot-manifest/v1';
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;

const sha256Bytes = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** La radice dei dati acquisiti non può stare dentro il repository, né sotto una cartella versionata. */
export function assertPrivateRoot(rootDir) {
  if (typeof rootDir !== 'string' || rootDir.trim() === '') throw new Error('snapshot: cartella radice mancante');
  if (insideRepo(rootDir)) throw new Error('snapshot: la cartella dei dati acquisiti non può stare dentro il repository (pubblico)');
  const resolved = canonical(rootDir);
  // una cartella sincronizzata nel cloud o sotto un altro checkout non è privata: i dati finirebbero fuori controllo
  if (/[\\/]onedrive(?:[\\/ ]|$)/i.test(resolved)) throw new Error('snapshot: la cartella dei dati acquisiti non può stare sotto OneDrive (sincronizzata nel cloud)');
  for (let cur = resolved; ; cur = dirname(cur)) {
    if (existsSync(join(cur, '.git'))) throw new Error('snapshot: la cartella dei dati acquisiti non può stare dentro un checkout git');
    if (dirname(cur) === cur) break;
  }
  return resolved;
}

/**
 * Crea lo snapshot. `files`: `[{ name, bytes }]` (bytes: Buffer/Uint8Array).
 * Due identità distinte (WI-EXECUTION-17): `snapshot_sha256` = hash dei byte originali (invariato, verificabile come prima);
 * `acquisition_id` = identità dell'ACQUISIZIONE (byte + fonte + ambito + query + filtro + cursore + modalità + versione del
 * parser). Con `coverage` dichiarata la cartella si chiama come l'acquisizione: gli stessi byte con un filtro o un parser
 * diversi sono un'altra acquisizione. Senza `coverage` (snapshot storici) la cartella resta quella dei soli byte.
 * Un secondo tentativo identico non crea una seconda copia; la creazione concorrente da processi diversi produce una sola
 * cartella integra (scrittura in una cartella temporanea propria e rinomina atomica).
 */
export function createSnapshot({ rootDir, profile, files, retrievedAt, origin = {}, parserVersion, extra = {}, coverage }) {
  const root = assertPrivateRoot(rootDir);
  if (!Array.isArray(files) || files.length === 0 || files.length > 16) throw new Error('snapshot: da 1 a 16 file');
  const entries = files.map((f) => {
    if (!SAFE_NAME.test(f.name) || f.name === 'manifest.json' || f.name === 'manifest.sha256') throw new Error('snapshot: nome file non ammesso');
    const bytes = Buffer.from(f.bytes);
    return { name: f.name, size: bytes.length, sha256: sha256Bytes(bytes), bytes };
  }).sort((a, b) => a.name.localeCompare(b.name));
  if (new Set(entries.map((e) => e.name)).size !== entries.length) throw new Error('snapshot: nomi file ripetuti');
  const snapshotSha256 = sha256Hex(entries.map((e) => `${e.name}:${e.sha256}`).join('\n'));

  if (coverage !== undefined && !validCoverage(coverage)) throw new Error('snapshot: copertura dichiarata non valida');
  const acquisitionId = coverage === undefined ? null : acquisitionIdentity({ sourceCode: profile.code, snapshotSha256, parserVersion, origin, coverage });
  let dir = join(root, profile.code, (acquisitionId ?? snapshotSha256).slice(0, 16));
  if (existsSync(join(dir, 'manifest.json'))) {
    const verified = verifySnapshot(dir);
    return { dir, manifest: verified.manifest, created: false };
  }
  // scrittura in una cartella temporanea e poi rinomina: un'interruzione non lascia mai uno snapshot a metà
  mkdirSync(dirname(dir), { recursive: true });
  // una cartella senza manifest non è uno snapshot (resto di una versione precedente); la rinomina atomica non ne lascia di nuove
  if (existsSync(dir) && !existsSync(join(dir, 'manifest.json'))) rmSync(dir, { recursive: true, force: true });
  const work = `${dir}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
  mkdirSync(work, { recursive: true });
  const finalDir = dir;
  dir = work;
  for (const e of entries) {
    const target = join(dir, e.name);
    writeFileSync(target, e.bytes, { flag: 'wx', mode: 0o444 });
    chmodSync(target, 0o444);
  }
  const manifest = {
    manifest_version: MANIFEST_VERSION,
    source_code: profile.code,
    source_name: profile.name,
    license: profile.license,
    license_url: profile.license_url,
    attribution: profile.attribution,
    rights_verified_on: profile.verified_on,
    retrieved_at: new Date(retrievedAt).toISOString(),
    origin: { ...origin },
    parser_version: parserVersion,
    files: entries.map(({ name, size, sha256 }) => ({ name, size, sha256 })),
    snapshot_sha256: snapshotSha256,
    ...(acquisitionId === null ? {} : { acquisition_id: acquisitionId, coverage }),
    ...extra,
  };
  const text = `${JSON.stringify(manifest, null, 2)}\n`;
  writeFileSync(join(dir, 'manifest.json'), text, { flag: 'wx', mode: 0o444 });
  writeFileSync(join(dir, 'manifest.sha256'), `${sha256Bytes(Buffer.from(text))}  manifest.json\n`, { flag: 'wx', mode: 0o444 });
  chmodSync(join(dir, 'manifest.json'), 0o444);
  chmodSync(join(dir, 'manifest.sha256'), 0o444);
  try {
    renameSync(work, finalDir);
  } catch (e) {
    // un altro processo ha completato la stessa cartella un attimo prima: la sua è integra (rinomina atomica), si usa quella
    rmSync(work, { recursive: true, force: true });
    if (existsSync(join(finalDir, 'manifest.json'))) {
      const verified = verifySnapshot(finalDir);
      return { dir: finalDir, manifest: verified.manifest, created: false };
    }
    throw e;
  }
  return { dir: finalDir, manifest, created: true };
}

/** Ricalcola i checksum. Lancia al primo scarto (file mancante, alterato, in più, manifest alterato). */
export function verifySnapshot(dir) {
  const manifestPath = join(dir, 'manifest.json');
  if (!existsSync(manifestPath)) throw new Error('snapshot: manifest assente');
  const text = readFileSync(manifestPath);
  const declared = /^([0-9a-f]{64})\s/.exec(readFileSync(join(dir, 'manifest.sha256'), 'utf8'))?.[1];
  if (declared !== sha256Bytes(text)) throw new Error('snapshot: checksum del manifest non corrisponde');
  const manifest = JSON.parse(text.toString('utf8'));
  if (manifest.manifest_version !== MANIFEST_VERSION) throw new Error('snapshot: versione del manifest sconosciuta');
  const known = new Set(['manifest.json', 'manifest.sha256', ...manifest.files.map((f) => f.name)]);
  for (const name of readdirSync(dir)) if (!known.has(name)) throw new Error('snapshot: file non dichiarato nel manifest');
  for (const f of manifest.files) {
    const p = join(dir, f.name);
    if (!existsSync(p) || statSync(p).size !== f.size) throw new Error(`snapshot: file ${basename(f.name)} mancante o di dimensione diversa`);
    if (sha256Bytes(readFileSync(p)) !== f.sha256) throw new Error(`snapshot: checksum di ${basename(f.name)} non corrisponde`);
  }
  const recomputed = sha256Hex(manifest.files.map((e) => `${e.name}:${e.sha256}`).join('\n'));
  if (recomputed !== manifest.snapshot_sha256) throw new Error('snapshot: hash dello snapshot non corrisponde');
  return { dir, manifest };
}

export const manifestDigest = (manifest) => sha256Hex(canonicalJson(manifest));
