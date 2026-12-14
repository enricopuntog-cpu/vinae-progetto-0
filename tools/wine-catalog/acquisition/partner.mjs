// WI-DATA-03 — ciò che il canale Partner aggiunge al percorso ordinario: profilo e liberatoria, lettura del file consegnato
// (CSV o XLSX), e verifica dell'autorizzazione della fonte nel database. Snapshot, validazione e staging restano quelli comuni.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { canonical, insideRepo } from '../lib/paths.mjs';
import { countXlsxSheets, readXlsxRows } from '../lib/xlsx-stream.mjs';
import { canonicalJson } from './contract.mjs';
import { PARTNER_MAX_ROWS, PARTNER_PARSER_VERSION, assertPartnerProfile, partnerParseProfile } from './adapters/partner-csv.mjs';
import { AcquisitionStop } from './adapters/elid.mjs';

export const PARTNER_ROWS_FILE = 'partner-rows.csv';
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const ENCODINGS = new Set(['utf-8', 'windows-1252']);
const DELIMITERS = Object.freeze({ virgola: ',', puntoevirgola: ';', ',': ',', ';': ';' });
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** File del produttore e profilo sono riservati: non stanno nel repository (pubblico). */
function privateFile(path, what) {
  if (typeof path !== 'string' || path === '' || !existsSync(path) || !statSync(path).isFile()) throw new AcquisitionStop(`${what}_missing`);
  if (insideRepo(canonical(path))) throw new AcquisitionStop(`${what}_inside_repository`);
  if (statSync(path).size > MAX_FILE_BYTES) throw new AcquisitionStop(`${what}_too_large`);
  return readFileSync(path);
}

/** La liberatoria vale fino a fine giornata (UTC) della scadenza dichiarata. */
export function releaseExpired(release, now) {
  return Boolean(release?.expires_on) && now >= Date.parse(release.expires_on) + 86_400_000;
}

/**
 * Profilo + liberatoria approvata. La licenza scritta nel profilo non basta: deve esistere, accanto al profilo (o al percorso
 * indicato), il documento approvato con ESATTAMENTE l'impronta dichiarata, con chi l'ha approvato e quando, non scaduto.
 */
export function loadPartnerProfile(path, { now }) {
  let profile;
  try {
    profile = JSON.parse(privateFile(path, 'partner_profile').toString('utf8').replace(/^﻿/, ''));
  } catch (e) {
    if (e instanceof AcquisitionStop) throw e;
    throw new AcquisitionStop('partner_profile_unreadable');
  }
  assertPartnerProfile(profile);
  const doc = resolve(dirname(path), profile.release.document);
  if (!existsSync(doc) || !statSync(doc).isFile()) throw new AcquisitionStop('release_document_missing');
  if (sha256(readFileSync(doc)) !== profile.release.sha256) throw new AcquisitionStop('release_document_mismatch');
  if (releaseExpired(profile.release, now)) throw new AcquisitionStop('release_expired');
  return partnerParseProfile(profile);
}

export function decodeText(bytes, encoding = 'utf-8') {
  if (!ENCODINGS.has(encoding)) throw new AcquisitionStop('unknown_encoding');
  try {
    // UTF-8 «fatale»: un file di Excel in un'altra codifica si rifiuta invece di perdere le lettere accentate in silenzio
    return new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    throw new AcquisitionStop('not_utf8');
  }
}

const quote = (v) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** XLSX a un foglio → le stesse righe di un CSV (una riga per riga del foglio). L'originale resta nello snapshot. */
async function xlsxAsCsv(path) {
  if ((await countXlsxSheets(path)) !== 1) throw new AcquisitionStop('xlsx_multiple_sheets');
  const lines = [];
  let width = null;
  for await (const { rowNumber, cells } of readXlsxRows(path)) {
    if (rowNumber > PARTNER_MAX_ROWS + 1) throw new AcquisitionStop('too_many_rows');
    while (lines.length < rowNumber - 1) lines.push('');
    const row = Array.from(cells, (c) => c ?? '');
    if (width === null) {
      if (row.every((c) => c.trim() === '')) { lines.push(''); continue; }
      width = row.length;
    }
    // le celle vuote in coda non esistono nel foglio; celle piene oltre l'intestazione restano (riga irregolare)
    while (row.length < width) row.push('');
    while (row.length > width && row[row.length - 1] === '') row.pop();
    lines.push(row.map(quote).join(','));
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Legge il file consegnato: `{ files, text, delimiter, encoding, parserVersion }`. `files` sono i byte che entrano nello
 * snapshot (l'originale com'è arrivato; per un XLSX anche le righe lette). Il modo di leggere e la data del catalogo entrano
 * nella versione del parser: stesso file con un altro profilo, un'altra opzione o un'altra data = un'altra acquisizione.
 */
export async function readDelivery(path, { profile, delimiter = null, encoding = 'utf-8', catalogDate = null }) {
  const bytes = privateFile(path, 'partner_file');
  if (delimiter !== null && !Object.hasOwn(DELIMITERS, delimiter)) throw new AcquisitionStop('unknown_delimiter');
  const xlsx = bytes.length > 4 && bytes.readUInt32LE(0) === 0x04034b50;
  const forced = xlsx ? ',' : delimiter === null ? null : DELIMITERS[delimiter];
  let text;
  let files;
  if (xlsx) {
    try {
      text = await xlsxAsCsv(path);
    } catch (e) {
      if (e instanceof AcquisitionStop) throw e;
      throw new AcquisitionStop('xlsx_unreadable');
    }
    files = [{ name: 'partner-file.xlsx', bytes }, { name: PARTNER_ROWS_FILE, bytes: Buffer.from(text) }];
  } else {
    text = decodeText(bytes, encoding);
    files = [{ name: 'partner-file.csv', bytes }];
  }
  const config = sha256(canonicalJson({ profile, delimiter: forced, encoding: xlsx ? null : encoding, catalog_date: catalogDate })).slice(0, 16);
  return { files, text, delimiter: forced, encoding: xlsx ? 'utf-8' : encoding, parserVersion: `${PARTNER_PARSER_VERSION}:${config}` };
}

/**
 * L'autorizzazione che conta sta nel database: la fonte registrata da una persona, `authorized`, con la STESSA licenza e
 * attribuzione del profilo. Questo comando non registra e non autorizza fonti.
 */
export async function assertPartnerSourceAuthorized(db, profile) {
  const res = await db.query('select authorization_status, license, attribution_text from catalog.sources where code = $1', [profile.code]);
  const row = res?.rows?.[0];
  if (!row) throw new Error('fonte non registrata in catalog.sources: serve la registrazione autorizzata, nessuna scrittura');
  if (row.authorization_status !== 'authorized') throw new Error('fonte non autorizzata in catalog.sources: nessuna scrittura');
  if (row.license !== profile.license || row.attribution_text !== profile.attribution) {
    throw new Error('licenza o attribuzione della fonte registrata diversa da quella del profilo: nessuna scrittura');
  }
}
