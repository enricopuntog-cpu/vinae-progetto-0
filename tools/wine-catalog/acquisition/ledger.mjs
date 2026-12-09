// WI-EXECUTION-17 [A] — registro locale delle richieste, con blocco esclusivo e scrittura atomica.
//
// Il registro conta le pagine di catalogo richieste per giorno UTC (limite del titolare). Difetti chiusi: (1) due processi che lo
// aggiornano insieme si perdevano gli incrementi (lettura-modifica-scrittura senza blocco); (2) il conteggio si scriveva solo a
// fine corsa, quindi un errore o un'interruzione facevano dimenticare richieste già partite verso il titolare; (3) una scrittura
// a metà lasciava un JSON troncato che ripartiva da zero in silenzio.
// Ora: blocco con cartella (creazione atomica, proprietario e scadenza), conteggio PRIMA della richiesta, scrittura tmp+rename,
// e un registro illeggibile FERMA l'acquisizione (non si riparte da un conteggio falso).
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';

const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const STALE_MS = 120_000;

function ownerAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e?.code === 'EPERM';
  }
}

/** Prende il blocco esclusivo su una cartella e restituisce la funzione che lo rilascia. Recupera il blocco di un processo morto. */
export function acquireLockSync(lockDir, { timeoutMs = 15_000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      mkdirSync(lockDir);
      try {
        writeFileSync(`${lockDir}/owner`, JSON.stringify({ pid: process.pid, at: Date.now() }));
      } catch (e) {
        rmSync(lockDir, { recursive: true, force: true });
        throw e;
      }
      break;
    } catch (e) {
      if (e?.code !== 'EEXIST') throw e;
      let owner = null;
      try {
        owner = JSON.parse(readFileSync(`${lockDir}/owner`, 'utf8'));
      } catch {
        // il proprietario non ha ancora scritto il file (o la cartella è sparita): si riprova
      }
      const dead = owner && !ownerAlive(owner.pid);
      const stale = owner && Date.now() - Number(owner.at) > STALE_MS && !ownerAlive(owner.pid);
      if (dead || stale) {
        // si rimuove solo un blocco il cui proprietario non esiste più
        rmSync(lockDir, { recursive: true, force: true });
        continue;
      }
      if (Date.now() > deadline) throw new Error('registro bloccato da un altro processo: riprovare');
      sleepSync(15 + Math.floor(Math.random() * 25));
    }
  }
  return () => rmSync(lockDir, { recursive: true, force: true });
}

/** Sezione protetta SINCRONA (brevi: lettura-modifica-scrittura del registro). */
export function withLockSync(lockDir, fn, opts) {
  const release = acquireLockSync(lockDir, opts);
  try {
    return fn();
  } finally {
    release();
  }
}

/** Sezione protetta asincrona (un'intera acquisizione): il blocco resta fino alla fine di `fn`, anche se fallisce. */
export async function withLock(lockDir, fn, opts) {
  const release = acquireLockSync(lockDir, opts);
  try {
    return await fn();
  } finally {
    release();
  }
}

/** Legge il registro. Assente = vuoto; illeggibile o con forma sbagliata = errore (mai «ripartire da zero»). */
export function readLedger(path) {
  if (!existsSync(path)) return { days: {} };
  let data;
  try {
    data = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new Error('registro delle richieste illeggibile: verificarlo prima di proseguire (non si riparte da zero)');
  }
  if (!data || typeof data !== 'object' || typeof data.days !== 'object' || data.days === null || Array.isArray(data.days)) {
    throw new Error('registro delle richieste con forma non valida: verificarlo prima di proseguire');
  }
  for (const v of Object.values(data.days)) {
    if (!Number.isInteger(v?.catalog_pages) || v.catalog_pages < 0) throw new Error('registro delle richieste con conteggio non valido');
  }
  return data;
}

function writeAtomic(path, text) {
  const tmp = `${path}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
  writeFileSync(tmp, text, { flag: 'wx' });
  try {
    renameSync(tmp, path);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

/** Conta UNA richiesta per il giorno UTC di `now`, sotto blocco e con scrittura atomica. Restituisce il registro aggiornato. */
export function recordRequest(path, now) {
  return withLockSync(`${path}.lock`, () => {
    const ledger = readLedger(path);
    const day = new Date(now).toISOString().slice(0, 10);
    const next = { days: { ...ledger.days, [day]: { catalog_pages: (ledger.days[day]?.catalog_pages ?? 0) + 1 } } };
    writeAtomic(path, JSON.stringify(next));
    return next;
  });
}
