// WI-019 — da un'esportazione di log (una riga JSON per evento) ai SOLI conteggi di un segnale. Messaggi, percorsi,
// query, identità e token non lasciano mai il processo: si leggono i campi di livello e stato e si conta. Una
// esportazione vuota o in gran parte illeggibile è «sconosciuto»: l'assenza di prove non è un verde.

const GRAVI = new Set(["error", "err", "fatal", "panic", "critical", "crit", "alert", "emergency", "emerg"]);
const ORDINARI = new Set(["trace", "debug", "info", "notice", "log", "warn", "warning"]);

/** "errore", "errore_server", "ordinario" oppure null quando la riga non dice nulla di riconoscibile. */
function classifica(evento) {
  if (!evento || typeof evento !== "object" || Array.isArray(evento)) return null;
  const grezzo = evento.level ?? evento.severity ?? evento.error_severity;
  const stato = Number(evento.status ?? evento.status_code);
  const conStato = Number.isInteger(stato) && stato >= 100 && stato <= 599;
  let livello = null;
  if (typeof grezzo === "number") livello = grezzo >= 50 ? "errore" : grezzo >= 10 ? "ordinario" : null;
  else if (typeof grezzo === "string") {
    const nome = grezzo.toLowerCase();
    livello = GRAVI.has(nome) ? "errore" : ORDINARI.has(nome) ? "ordinario" : null;
    if (livello === null) return null;
  }
  if (livello === "errore") return "errore";
  if (conStato && stato >= 500) return "errore_server";
  return livello ?? (conStato ? "ordinario" : null);
}

export function riduciLog(testo, { soglia = 20 } = {}) {
  const conteggi = { righe: 0, errori: 0, errori_server: 0, illeggibili: 0 };
  for (const riga of String(testo).split("\n")) {
    if (!riga.trim()) continue;
    conteggi.righe++;
    let evento;
    try {
      evento = JSON.parse(riga);
    } catch {
      evento = null;
    }
    const classe = classifica(evento);
    if (classe === null) conteggi.illeggibili++;
    else if (classe === "errore") conteggi.errori++;
    else if (classe === "errore_server") conteggi.errori_server++;
  }
  const gravi = conteggi.errori + conteggi.errori_server;
  if (conteggi.righe === 0 || conteggi.illeggibili * 2 > conteggi.righe) return { stato: "sconosciuto", conteggi };
  return { stato: gravi === 0 ? "ok" : gravi < soglia ? "degradato" : "guasto", conteggi };
}
