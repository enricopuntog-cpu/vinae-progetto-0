// WI-019 — chiamata alla porta di manutenzione dei media del server dell'app. Il processo che la esegue NON ha la
// chiave di servizio né accesso allo Storage: ha un solo token che permette di chiedere «recupera un lotto».

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

export async function chiamaManutenzione(env, richiedi = fetch) {
  const indirizzo = env.VINEA_MAINTENANCE_URL ?? "";
  const token = env.VINEA_MAINTENANCE_TOKEN ?? "";
  // come l'osservatore: un ospite che perde la configurazione non deve sembrare in salute
  if (!indirizzo || !token) return { codice: 2, corpo: { esito: "non_configurato" } };
  let url;
  try {
    url = new URL(indirizzo);
  } catch {
    return { codice: 2, corpo: { esito: "rifiutato", motivo: "indirizzo non valido" } };
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOOPBACK.has(url.hostname))) {
    return { codice: 2, corpo: { esito: "rifiutato", motivo: "serve HTTPS (HTTP solo su loopback)" } };
  }
  try {
    const risposta = await richiedi(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      redirect: "error",
      signal: AbortSignal.timeout(40_000),
    });
    if (risposta.status !== 200) return { codice: 1, corpo: { esito: "errore", stato: risposta.status } };
    const dati = await risposta.json();
    const numero = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
    const corpo = { candidati: numero(dati?.candidati), riusciti: numero(dati?.riusciti), falliti: numero(dati?.falliti) };
    if (Object.values(corpo).includes(null)) return { codice: 1, corpo: { esito: "errore", codice: "risposta_non_valida" } };
    return { codice: corpo.falliti > 0 ? 1 : 0, corpo: { esito: "completato", ...corpo } };
  } catch {
    return { codice: 1, corpo: { esito: "errore", codice: "rete" } };
  }
}
