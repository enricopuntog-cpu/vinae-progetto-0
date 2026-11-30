// WI-016 — giudizio dell'osservatore INDIPENDENTE sull'heartbeat del brain (`brain.heartbeat_minimo()`).
// Un controllo che non si legge o che ha una forma inattesa e rosso: l'assenza di prove non e un verde.

export const SOGLIE = { giroMinuti: 30, sentinelMinuti: 120 };

export function valutaHeartbeat(lettura, soglie = SOGLIE) {
  const motivi = [];
  const controlla = (chiave, limite, mai, ritardo) => {
    const v = lettura?.[chiave];
    if (v === null) motivi.push(mai);
    else if (!Number.isInteger(v) || v < 0) motivi.push("lettura_non_valida");
    else if (v > limite) motivi.push(ritardo);
  };
  controlla("minuti_dall_ultimo_giro_pianificato", soglie.giroMinuti, "scheduler_mai_eseguito", "scheduler_in_ritardo");
  controlla("minuti_dall_ultima_sentinel", soglie.sentinelMinuti, "sentinel_mai_eseguita", "sentinel_in_ritardo");
  if (lettura?.minuti_dall_ultima_sentinel !== null) {
    const nonEseguiti = lettura?.sentinel_non_eseguiti;
    if (!Number.isInteger(nonEseguiti) || nonEseguiti < 0) motivi.push("lettura_non_valida");
    else if (nonEseguiti > 0) motivi.push("sentinel_parziale");
  }
  // WI-019: un agente acceso che non chiede lavoro non è un verde, anche con la coda vuota. Così l'osservatore vede
  // insieme un worker fermo e un Sentinel fermo, che da soli si coprirebbero a vicenda.
  const muti = lettura?.agenti_senza_battito;
  if (!Number.isInteger(muti) || muti < 0) motivi.push("lettura_non_valida");
  else if (muti > 0) motivi.push("worker_senza_battito");
  return { verde: motivi.length === 0, motivi: [...new Set(motivi)] };
}
