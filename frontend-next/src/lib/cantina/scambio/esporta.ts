/**
 * WI-EXECUTION-11 E — esportazione della Cantina in CSV (si apre in Excel).
 *
 * Esporta SOLO ciò che l'utente ha scritto sulla propria Cantina: nessun prezzo di vendita, nessun dato di un annuncio,
 * nessun identificativo interno, nessuna nota personale. Le celle di testo passano dalla neutralizzazione delle formule.
 * L'XLSX non è prodotto: non c'è una dipendenza già in uso nel repository e una nuova per un solo formato non è
 * giustificata; il CSV con BOM e punto e virgola si apre in Excel, Numbers e Sheets.
 */

import { COLONNE, INTESTAZIONI_ESPORTAZIONE, type RigaNormalizzata } from "./colonne";
import { scriviCsv } from "./csv";

export type RigaEsportazione = Pick<RigaNormalizzata, "produttore" | "nome" | "annata" | "regione" | "tipo" | "formato" | "quantita"> & {
  paese?: string | null;
  acquisitionCostCents?: number | null;
  acquiredAt?: string | null;
};

function eur(centesimi: number): string {
  return `${Math.floor(centesimi / 100)},${String(centesimi % 100).padStart(2, "0")}`;
}

export function esportaCantinaCsv(righe: readonly RigaEsportazione[]): string {
  const intestazione = COLONNE.map((c) => INTESTAZIONI_ESPORTAZIONE[c]);
  const corpo = righe.map((r) => [
    r.produttore,
    r.nome,
    r.annata,
    r.regione,
    r.paese ?? "",
    r.tipo,
    r.formato,
    r.quantita,
    r.acquisitionCostCents === null || r.acquisitionCostCents === undefined ? "" : eur(r.acquisitionCostCents),
    r.acquiredAt ?? "",
  ]);
  return scriviCsv([intestazione, ...corpo]);
}

/** Un file vuoto con le sole intestazioni e una riga d'esempio: il modello da compilare. */
export function modelloImportazioneCsv(): string {
  const intestazione = COLONNE.map((c) => INTESTAZIONI_ESPORTAZIONE[c]);
  return scriviCsv([intestazione, ["Esempio Produttore", "Esempio Rosso", 2019, "Toscana", "IT", "Rosso", "0,75 L", 2, "18,50", "2024-05-12"]]);
}
