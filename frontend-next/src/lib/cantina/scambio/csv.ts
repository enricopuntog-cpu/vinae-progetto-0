/**
 * WI-EXECUTION-11 E — lettura e scrittura CSV della Cantina, senza dipendenze.
 *
 * Il formato è quello che Excel italiano apre senza sorprese: punto e virgola come separatore, BOM UTF-8, fine riga CRLF.
 * La lettura riconosce comunque virgola, punto e virgola e tabulazione, e accetta con o senza BOM.
 *
 * Protezione dalle formule (CSV/formula injection). Un foglio di calcolo esegue come formula una cella che inizia con
 * `=`, `+`, `-`, `@`, tabulazione o ritorno a capo. Qui:
 *   - nell'ESPORTAZIONE ogni cella di TESTO che inizia così riceve un apice davanti (`'`), che Excel e Sheets mostrano
 *     come testo; i numeri veri non passano da questa strada;
 *   - nell'IMPORTAZIONE un apice davanti a un carattere di formula è tolto (è la forma che abbiamo scritto noi, il
 *     giro completo non deve sporcare i dati) e una cella che inizia con un carattere di formula SENZA apice è
 *     segnalata: la riga va corretta dall'utente, non viene modificata di nascosto.
 *
 * Nulla qui tocca la rete, il database o un provider.
 */

export const LIMITI_FILE = {
  /** Dimensione massima del testo letto: un inventario domestico sta largamente sotto. */
  byte: 1_000_000,
  righeDati: 500,
  colonne: 40,
  lunghezzaCella: 200,
} as const;

export type DelimitatoreCsv = ";" | "," | "\t";

export type RisultatoLettura =
  | { ok: true; delimitatore: DelimitatoreCsv; righe: string[][] }
  | { ok: false; errore: "vuoto" | "troppo_grande" | "troppe_righe" | "troppe_colonne" | "virgolette_non_chiuse" };

const INIZI_FORMULA = new Set(["=", "+", "-", "@", "\t", "\r"]);

/** Vero se un foglio di calcolo tratterebbe la cella come formula. */
export function iniziaConFormula(cella: string): boolean {
  return cella.length > 0 && INIZI_FORMULA.has(cella[0]!);
}

/** Per l'esportazione: un apice davanti alle celle di testo che sarebbero eseguite. */
export function neutralizzaFormula(cella: string): string {
  return iniziaConFormula(cella) ? `'${cella}` : cella;
}

/** Per l'importazione: toglie l'apice che mettiamo noi, solo davanti a un carattere di formula. */
export function togliNeutralizzazione(cella: string): string {
  return cella.length > 1 && cella[0] === "'" && INIZI_FORMULA.has(cella[1]!) ? cella.slice(1) : cella;
}

function conta(testo: string, c: string): number {
  let n = 0;
  for (const x of testo) if (x === c) n += 1;
  return n;
}

/** Sceglie il separatore dalla prima riga, fuori dalle virgolette. */
export function riconosciDelimitatore(testo: string): DelimitatoreCsv {
  const primaRiga = testo.split(/\r\n|\n|\r/, 1)[0] ?? "";
  let fuori = "";
  let dentro = false;
  for (const c of primaRiga) {
    if (c === '"') dentro = !dentro;
    else if (!dentro) fuori += c;
  }
  const candidati: DelimitatoreCsv[] = [";", ",", "\t"];
  let migliore: DelimitatoreCsv = ";";
  let massimo = 0;
  for (const d of candidati) {
    const n = conta(fuori, d);
    if (n > massimo) {
      massimo = n;
      migliore = d;
    }
  }
  return migliore;
}

export function leggiCsv(testoGrezzo: string): RisultatoLettura {
  if (testoGrezzo.length > LIMITI_FILE.byte) return { ok: false, errore: "troppo_grande" };
  const testo = testoGrezzo.charCodeAt(0) === 0xfeff ? testoGrezzo.slice(1) : testoGrezzo;
  if (testo.trim().length === 0) return { ok: false, errore: "vuoto" };

  const delimitatore = riconosciDelimitatore(testo);
  const righe: string[][] = [];
  let riga: string[] = [];
  let cella = "";
  let tra = false;
  let i = 0;
  const chiudiCella = () => {
    riga.push(cella);
    cella = "";
  };
  const chiudiRiga = () => {
    chiudiCella();
    // una riga del tutto vuota (solo separatori e spazi) non porta dati
    if (riga.some((c) => c.trim().length > 0)) righe.push(riga);
    riga = [];
  };

  while (i < testo.length) {
    const c = testo[i]!;
    if (tra) {
      if (c === '"') {
        if (testo[i + 1] === '"') {
          cella += '"';
          i += 2;
          continue;
        }
        tra = false;
        i += 1;
        continue;
      }
      cella += c;
      i += 1;
      continue;
    }
    if (c === '"' && cella.length === 0) {
      tra = true;
      i += 1;
    } else if (c === delimitatore) {
      chiudiCella();
      i += 1;
    } else if (c === "\r" || c === "\n") {
      chiudiRiga();
      i += c === "\r" && testo[i + 1] === "\n" ? 2 : 1;
    } else {
      cella += c;
      i += 1;
    }
  }
  if (tra) return { ok: false, errore: "virgolette_non_chiuse" };
  if (cella.length > 0 || riga.length > 0) chiudiRiga();

  if (righe.length === 0) return { ok: false, errore: "vuoto" };
  if (righe.length - 1 > LIMITI_FILE.righeDati) return { ok: false, errore: "troppe_righe" };
  if (righe.some((r) => r.length > LIMITI_FILE.colonne)) return { ok: false, errore: "troppe_colonne" };
  return { ok: true, delimitatore, righe };
}

export type CellaScrivibile = string | number | null | undefined;

function citaSeServe(testo: string, delimitatore: string): string {
  return /["\r\n]/.test(testo) || testo.includes(delimitatore) ? `"${testo.replace(/"/g, '""')}"` : testo;
}

/**
 * Le stringhe sono testo e passano dalla neutralizzazione; i numeri finiti sono numeri veri e non la subiscono
 * (un numero negativo non è una formula e la Cantina non ne scrive).
 */
export function scriviCsv(
  righe: CellaScrivibile[][],
  opzioni: { delimitatore?: DelimitatoreCsv; conBom?: boolean } = {},
): string {
  const d = opzioni.delimitatore ?? ";";
  const corpo = righe
    .map((r) =>
      r
        .map((c) => {
          if (c === null || c === undefined) return "";
          if (typeof c === "number") return Number.isFinite(c) ? String(c).replace(".", d === ";" ? "," : ".") : "";
          return citaSeServe(neutralizzaFormula(c), d);
        })
        .join(d),
    )
    .join("\r\n");
  return `${opzioni.conBom === false ? "" : "﻿"}${corpo}\r\n`;
}
