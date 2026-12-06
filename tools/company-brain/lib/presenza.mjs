// Issue #322 — segnale di presenza verso un controllo di mancata esecuzione che vive FUORI da chi esegue il lavoro.
// SPENTO senza `VINEA_PRESENZA_URL`. L'indirizzo vale come un segreto: non entra mai in log, errori o uscite.
// Il segnale è una GET senza corpo né intestazioni: non porta identificativi, conteggi o dati.
// Si invia solo a lavoro riuscito: l'assenza del segnale è l'allarme, quindi un invio fallito non cambia l'esito.

const SCADENZA_MS = 10_000;

function leggiIndirizzo(valore) {
  try {
    const url = new URL(valore);
    return url.protocol === "https:" && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

/** Esiti chiusi: `non_configurato`, `rifiutato`, `consegnato`, `non_consegnato`. Non lancia mai. */
export async function segnalaPresenza({ env = process.env, fetchImpl = fetch } = {}) {
  const valore = env.VINEA_PRESENZA_URL?.trim();
  if (!valore) return "non_configurato";
  const url = leggiIndirizzo(valore);
  if (!url) return "rifiutato";
  try {
    const risposta = await fetchImpl(url, {
      method: "GET",
      redirect: "error",
      signal: AbortSignal.timeout(SCADENZA_MS),
    });
    await risposta.body?.cancel();
    return risposta.ok ? "consegnato" : "non_consegnato";
  } catch {
    return "non_consegnato";
  }
}

/** Per chi ha un giudizio verde/rosso: a rosso non si dichiara presenza. */
export async function presenzaSeVerde(verde, opzioni) {
  return verde === true ? segnalaPresenza(opzioni) : "non_dovuta";
}
