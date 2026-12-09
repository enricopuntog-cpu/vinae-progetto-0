// WI-EXECUTION-17 [A] — guardia del banco di staging: oltre il controllo dell'indirizzo (loopback), si verifica che il database
// raggiunto sia davvero un banco isolato e non un progetto con dati reali raggiunto per un tunnel locale.
//
// L'indirizzo è solo testo: un tunnel su 127.0.0.1 può portare a Production. La prova è nel database stesso: gli stessi criteri
// delle griglie (nessun utente reale: ogni indirizzo di accesso termina in `.test`). Un banco appena creato non ha utenti.
import { assertLocalDatabaseUrl } from '../lib/paths.mjs';

export const STAGING_URL_ENV = 'VINEA_STAGING_DB_URL';

/** L'URL del banco si legge dall'ambiente: un URL negli argomenti resta visibile nell'elenco dei processi. */
export function stagingUrlFromEnv(env) {
  const url = env?.[STAGING_URL_ENV];
  if (!url) throw new Error(`serve la variabile d'ambiente ${STAGING_URL_ENV} (URL del database locale; non si passa negli argomenti)`);
  try {
    assertLocalDatabaseUrl(url);
  } catch {
    // il motivo generico: il messaggio del controllo ripeterebbe l'indirizzo (e un URL può contenere credenziali)
    throw new Error(`${STAGING_URL_ENV} non è l'URL di un database locale (solo loopback, senza parametri di connessione non ammessi)`);
  }
  return url;
}

/** Verifica sul database connesso che sia un banco isolato. `db.query(text) → { rows }`. */
export async function assertIsolatedBench(db) {
  const res = await db.query(
    "select count(*)::int as real_users from auth.users where email is null or email not like '%.test'",
    [],
  );
  const row = res?.rows?.[0];
  if (!row || !Number.isInteger(row.real_users)) throw new Error('banco di staging non verificabile: non si scrive');
  if (row.real_users > 0) throw new Error('il database contiene utenti reali: non è un banco isolato, nessuna scrittura');
}
