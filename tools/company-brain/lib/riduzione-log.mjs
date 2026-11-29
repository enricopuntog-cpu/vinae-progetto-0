// WI-019 — da un'esportazione di log (una riga JSON per evento) ai SOLI conteggi di un segnale. Messaggi, percorsi,
// query, identità e token non lasciano mai il processo: si leggono i campi di livello e stato e si conta. Una
// esportazione vuota o in gran parte illeggibile è «sconosciuto»: l'assenza di prove non è un verde.

const GRAVI = new Set(["error", "fatal", "panic"]);
const livello = (e) => String(e.level ?? e.severity ?? e.error_severity ?? "").toLowerCase();
const stato = (e) => Number(e.status ?? e.status_code ?? 0);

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
    if (!evento || typeof evento !== "object") {
      conteggi.illeggibili++;
      continue;
    }
    if (GRAVI.has(livello(evento))) conteggi.errori++;
    else if (stato(evento) >= 500) conteggi.errori_server++;
  }
  const gravi = conteggi.errori + conteggi.errori_server;
  if (conteggi.righe === 0 || conteggi.illeggibili * 2 > conteggi.righe) return { stato: "sconosciuto", conteggi };
  return { stato: gravi === 0 ? "ok" : gravi < soglia ? "degradato" : "guasto", conteggi };
}
