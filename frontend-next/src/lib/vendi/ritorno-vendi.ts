// WI-EXECUTION-02 — chi arriva su /vendi senza sessione deve tornare allo stesso percorso: `bottiglia=` decide che
// si sta vendendo una bottiglia della Cantina e che le foto vanno nell'archivio pubblico. La pagina di ritorno resta
// scritta dal chiamante; qui passano solo i due parametri che decidono il percorso, e solo con valori riconosciuti.

const BOTTIGLIA = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** La query da riattaccare a `/vendi`, con il `?`, oppure stringa vuota. */
export const codaRitornoVendi = (parametri: { get(nome: string): string | null }): string => {
  const coda = new URLSearchParams();
  if (parametri.get("mode") === "sell") coda.set("mode", "sell");
  const bottiglia = parametri.get("bottiglia");
  if (bottiglia && BOTTIGLIA.test(bottiglia)) coda.set("bottiglia", bottiglia);
  const testo = coda.toString();
  return testo ? `?${testo}` : "";
};
