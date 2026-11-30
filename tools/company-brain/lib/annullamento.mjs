// WI-019 — abbandonare un lavoro vuol dire fermarlo nel database, non smettere di aspettarlo.
// Misurato su Bun 1.3.14 e PostgreSQL 17: `Promise.race`, `query.cancel()` e `sql.end({ timeout: 0 })` lasciano la
// query in esecuzione nel server. La ferma soltanto `pg_cancel_backend` da una seconda sessione dello stesso login:
// e per questo che un agente ha esattamente due connessioni. Lo `statement_timeout` del ruolo resta il limite ultimo.

/** Sessione di un processo del brain con l'annullamento della propria query in corso. Serve la modalità sessione. */
export async function apriSessione(crea) {
  const sql = crea();
  const [{ pid }] = await sql`select pg_backend_pid()::integer as pid`;
  return {
    sql,
    annulla: async () => {
      const seconda = crea();
      try {
        await seconda`select pg_cancel_backend(${pid}::integer)`;
      } finally {
        await seconda.end({ timeout: 1 }).catch(() => {});
      }
    },
    chiudi: () => sql.end({ timeout: 2 }).catch(() => {}),
  };
}

/**
 * Porte del worker che si fermano con `segnale`. Un passo nuovo non parte dopo l'abbandono; quello in volo viene
 * annullato nel server, e l'annullamento si ripete finché la chiamata non si chiude (un `cancel` arrivato un istante
 * prima che la query parta non ha effetto). La restituzione del task (`finish` senza successo) non si annulla mai.
 */
export function dbAnnullabile(db, segnale, annulla, { ripetiMs = 500 } = {}) {
  const protetto = (porta) => async (...argomenti) => {
    segnale.throwIfAborted();
    let timer;
    let attiva = true;
    let inViaggio = null;
    // Un annullamento alla volta, ripetuto solo dopo l'esito del precedente: la seconda connessione è una, e uno
    // rimasto in viaggio colpirebbe la chiamata successiva, cioè la restituzione del task.
    const insisti = () => {
      inViaggio = Promise.resolve().then(annulla).catch(() => {}).then(() => {
        if (attiva) timer = setTimeout(insisti, ripetiMs);
      });
    };
    segnale.addEventListener("abort", insisti, { once: true });
    try {
      return await porta(...argomenti);
    } finally {
      attiva = false;
      segnale.removeEventListener("abort", insisti);
      clearTimeout(timer);
      // il taglio forzato dell'ospite limita anche un annullamento che non risponde
      await inViaggio;
    }
  };
  const consegna = protetto(db.finish);
  return {
    claim: protetto(db.claim),
    context: protetto(db.context),
    evidence: protetto(db.evidence),
    spawn: protetto(db.spawn),
    closeIfAllowed: protetto(db.closeIfAllowed),
    finish: (task, lease, successo, proposta) =>
      successo ? consegna(task, lease, successo, proposta) : db.finish(task, lease, false, null),
  };
}

/**
 * Arresto richiesto dall'ospite. Da subito non si prende lavoro nuovo; quello in corso ha `graziaMs` per finire,
 * poi si annulla; se dopo altri `duroMs` non è concluso, il processo si taglia e il lease scade nel database.
 * La somma deve restare sotto il tempo di arresto dell'ospite (Docker: 10 secondi per difetto).
 */
export function arrestoControllato({ graziaMs, duroMs, tagliaDuro }) {
  const annullamento = new AbortController();
  const timer = [];
  let richiesto = false;
  return {
    segnale: annullamento.signal,
    richiesto: () => richiesto,
    richiedi: () => {
      if (richiesto) return;
      richiesto = true;
      timer.push(setTimeout(() => {
        annullamento.abort();
        timer.push(setTimeout(tagliaDuro, duroMs));
      }, graziaMs));
    },
    concluso: () => {
      for (const t of timer.splice(0)) clearTimeout(t);
    },
  };
}

/** Esegue `lavoro(segnale)` con una scadenza; l'abbandono (scadenza o `esterno`) ha `duroMs` per concludersi. */
export async function conScadenza(lavoro, { scadenzaMs, duroMs, esterno, tagliaDuro }) {
  // Un timer proprio, non `AbortSignal.timeout`: quello non tiene vivo il processo, che potrebbe uscire prima della
  // scadenza lasciando il lavoro a meta senza annullarlo.
  const lotto = new AbortController();
  const scadenza = setTimeout(() => lotto.abort(new DOMException("Scadenza del lotto", "TimeoutError")), scadenzaMs);
  const segnale = AbortSignal.any([esterno, lotto.signal]);
  let taglio;
  const arma = () => {
    taglio = setTimeout(tagliaDuro, duroMs);
  };
  if (segnale.aborted) arma();
  else segnale.addEventListener("abort", arma, { once: true });
  try {
    return await lavoro(segnale);
  } finally {
    clearTimeout(scadenza);
    segnale.removeEventListener("abort", arma);
    clearTimeout(taglio);
  }
}

/** Secondi concessi al task in corso quando arriva SIGTERM: 6 per difetto, da 0 a 300. */
export const graziaMs = (secondi) => {
  if (secondi === undefined || secondi === "") return 6_000;
  const n = Number(secondi);
  return Number.isInteger(n) && n >= 0 && n <= 300 ? n * 1_000 : null;
};
