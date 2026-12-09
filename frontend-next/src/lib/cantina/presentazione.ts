/**
 * Come si mostra l'analitica di Cantina, senza React.
 *
 * Sta qui, e non nella pagina, perché la regola che applica è la stessa che il
 * modulo di calcolo protegge e che l'interfaccia può tradire da sola: **un
 * fatto sconosciuto non è zero**. `formatEUR(0)` è una frase — «vale zero
 * euro» — e va detta solo quando lo zero è noto. Quando invece nessuna
 * posizione ha un riferimento, o nessun esborso è noto, la casella non mostra
 * un numero: dichiara che il dato manca.
 *
 * La serie del valore segue la stessa disciplina: senza snapshot non c'è
 * grafico da disegnare, e con un solo snapshot non c'è un andamento — c'è
 * un'osservazione, e si dice così.
 */

import { formatEUR } from "@/lib/format";
import type {
  AnaliticaPortafoglio,
  CoperturaPortafoglio,
  PuntoValorePortafoglio,
} from "@/lib/cantina/portfolio";

/** Il testo che sostituisce un numero quando il numero non esiste. */
export const NON_DISPONIBILE = "Non disponibile";

/** Percentuale con segno deciso sul valore ARROTONDATO: −0,04 si legge «+0,0%», mai «−0,0%». */
export const formattaPercentuale = (p: number): string => {
  const r = p.toFixed(1).replace(/^-0.0$/, "0.0");
  return `${r.startsWith("-") ? "" : "+"}${r.replace(".", ",")}%`;
};

/** I centesimi sono l'unità del database; l'euro è quella dell'interfaccia. */
export const euro = (cents: number): string => formatEUR(cents / 100);

export type VoceAnalitica = {
  valore: string;
  nota: string;
  /** Versione di una riga, per le superfici strette. Assente: vale `nota`. */
  notaBreve?: string;
};

const noteCopertura = (
  copertura: CoperturaPortafoglio,
  noti: number,
  totali: number,
): string => {
  if (copertura === "non_disponibile") return "Nessun dato disponibile";
  if (copertura === "completa") return `Su tutte le ${totali} posizioni`;
  return `Su ${noti} posizioni di ${totali}`;
};

/** Valore di riferimento Vinea: solo snapshot D3-A, mai prezzi di annuncio. */
export function voceValoreRiferimento(a: AnaliticaPortafoglio): VoceAnalitica {
  return {
    valore:
      a.coperturaValore === "non_disponibile" ? NON_DISPONIBILE : euro(a.valoreRiferimentoCents),
    nota: noteCopertura(a.coperturaValore, a.posizioniConRiferimento, a.posizioniCorrenti),
  };
}

/** Capitale noto: la somma degli esborsi conosciuti, non di quelli mancanti. */
export function voceCapitaleNoto(a: AnaliticaPortafoglio): VoceAnalitica {
  const senzaCosto = a.posizioniConCosto === 0;
  return {
    valore: senzaCosto ? NON_DISPONIBILE : euro(a.capitaleNotoCents),
    nota: senzaCosto
      ? "Nessun costo di acquisto registrato"
      : `Esborsi noti su ${a.posizioniConCosto} posizioni di ${a.posizioniTotali}`,
  };
}

/** Incassi: solo i payout arrivati al venditore. Zero qui è uno zero noto. */
export function voceIncassiTrasferiti(a: AnaliticaPortafoglio): VoceAnalitica {
  return {
    valore: euro(a.incassiTrasferitiCents),
    nota: "Solo payout già trasferiti",
  };
}

/**
 * La performance confronta il valore corrente con ciò che è stato speso: se ci
 * sono posizioni correnti ma nessuna ha un riferimento, il valore corrente non
 * è zero, è sconosciuto, e il conto «0 + incassi − capitale» racconterebbe una
 * perdita (fino al −100%) mai avvenuta (UX-B2). Il calcolo in `portfolio.ts`
 * non cambia: qui si decide solo se il risultato è presentabile. Senza
 * posizioni correnti il valore è uno zero noto (tutto ceduto) e il conto
 * realizzato resta valido.
 */
export function performanceConfrontabile(a: AnaliticaPortafoglio): boolean {
  if (a.performanceCents === null || !Number.isFinite(a.performanceCents)) return false;
  // WI-EXECUTION-15 E: questo conto confronta valore, incassi e costo di TUTTE le posizioni. Con copertura parziale il
  // valore di alcune bottiglie finirebbe contro il costo di tutte (o viceversa): un guadagno o una perdita mai avvenuti. In
  // quel caso si mostra solo il confronto sulla parte confrontabile (`voceConfrontoParte`).
  if (a.coperturaPerformance !== "completa") return false;
  return !(a.posizioniCorrenti > 0 && a.posizioniConRiferimento === 0);
}

/**
 * Performance: valore corrente più incassi meno capitale noto. Senza un solo
 * esborso noto non è un pareggio, è un conto che non si può fare; la
 * percentuale in più richiede un capitale maggiore di zero e un valore
 * confrontabile.
 */
export function vocePerformance(a: AnaliticaPortafoglio): VoceAnalitica {
  if (a.performanceCents === null) {
    return { valore: NON_DISPONIBILE, nota: "Serve almeno un costo di acquisto" };
  }
  if (a.posizioniCorrenti > 0 && a.posizioniConRiferimento === 0) {
    return { valore: NON_DISPONIBILE, nota: "Serve almeno un riferimento di valore" };
  }
  if (!performanceConfrontabile(a)) {
    return {
      valore: NON_DISPONIBILE,
      nota: "Serve la copertura completa di costi, riferimenti e incassi: guarda il confronto sulla parte confrontabile",
    };
  }
  const percentuale =
    a.performancePercentuale === null || !Number.isFinite(a.performancePercentuale)
      ? null
      : formattaPercentuale(a.performancePercentuale);
  const copertura = "su dati completi";
  const notaBreve = percentuale === null ? `Calcolata ${copertura}` : `${percentuale} · ${copertura}`;
  return {
    valore: euro(a.performanceCents),
    notaBreve,
    nota:
      a.coperturaPerformance === "completa"
        ? notaBreve
        : `${notaBreve}: mancano costi, riferimenti o incassi di alcune bottiglie`,
  };
}

/**
 * La differenza valore − costo sulle SOLE posizioni che hanno insieme un riferimento e un costo noto. Dice su quante bottiglie
 * vale: mai il costo di tutte contro il valore di alcune.
 */
export function voceConfrontoParte(a: AnaliticaPortafoglio): VoceAnalitica {
  const c = a.confrontabile;
  if (c.posizioni === 0 || c.differenzaCents === null) {
    return { valore: NON_DISPONIBILE, nota: "Nessuna bottiglia ha insieme un riferimento di valore e un costo noto" };
  }
  const percentuale =
    c.percentuale === null || !Number.isFinite(c.percentuale)
      ? null
      : formattaPercentuale(c.percentuale);
  const su = `${c.posizioni} ${c.posizioni === 1 ? "bottiglia" : "bottiglie"} di ${a.posizioniCorrenti}`;
  const notaBreve = percentuale === null ? `Su ${su}` : `${percentuale} · su ${su}`;
  return {
    valore: euro(c.differenzaCents),
    notaBreve,
    nota: `${percentuale === null ? "" : `${percentuale} · `}Valore ${euro(c.valoreCents)} contro costo ${euro(c.costoCents)} su ${su}`,
  };
}

export type TendenzaCantina = { segno: "positivo" | "negativo"; valore: string; nota: string; origine: "performance" | "parte_confrontabile" };

/** Il segno in testa alla card: la performance completa se c'è, altrimenti la parte confrontabile, altrimenti nulla. */
export function tendenzaCantina(a: AnaliticaPortafoglio): TendenzaCantina | null {
  if (a.performanceCents !== null && performanceConfrontabile(a)) {
    const v = vocePerformance(a);
    return { segno: a.performanceCents >= 0 ? "positivo" : "negativo", valore: v.valore, nota: v.notaBreve ?? v.nota, origine: "performance" };
  }
  if (a.confrontabile.differenzaCents !== null && a.confrontabile.posizioni > 0) {
    const v = voceConfrontoParte(a);
    return {
      segno: a.confrontabile.differenzaCents >= 0 ? "positivo" : "negativo",
      valore: v.valore,
      nota: v.notaBreve ?? v.nota,
      origine: "parte_confrontabile",
    };
  }
  return null;
}

// ---- Serie del valore -------------------------------------------------------

export type StatoSerieValore = "vuota" | "osservazione_unica" | "andamento";

export function statoSerieValore(serie: PuntoValorePortafoglio[]): StatoSerieValore {
  if (serie.length === 0) return "vuota";
  if (serie.length === 1) return "osservazione_unica";
  return "andamento";
}

export type RigaSerieValore = {
  at: string;
  /** Data leggibile, in fuso locale come il resto dell'interfaccia. */
  giorno: string;
  valore: string;
  copertura: string;
  /** Vero quando a quell'istante qualche posizione non aveva riferimento. */
  parziale: boolean;
};

const giorno = (at: string): string =>
  new Date(at).toLocaleDateString("it-IT", { day: "2-digit", month: "short", year: "numeric" });

/**
 * L'equivalente testuale del grafico: le stesse righe, con la copertura
 * dichiarata punto per punto. Un valore più basso perché mancava un
 * riferimento non è un calo del portafoglio, e la tabella lo dice.
 */
export function righeSerieValore(serie: PuntoValorePortafoglio[]): RigaSerieValore[] {
  return serie.map((p) => ({
    at: p.at,
    giorno: giorno(p.at),
    valore: euro(p.valoreCents),
    copertura:
      p.scoperte === 0
        ? `${p.coperte} posizioni, tutte con riferimento`
        : `${p.coperte} posizioni con riferimento, ${p.scoperte} senza`,
    parziale: p.scoperte > 0,
  }));
}

/** I punti come li vuole il grafico: millisecondi ed euro. */
export function puntiGrafico(
  serie: PuntoValorePortafoglio[],
): Array<{ t: number; valore: number; coperte: number; scoperte: number }> {
  return serie.map((p) => ({
    t: new Date(p.at).getTime(),
    valore: p.valoreCents / 100,
    coperte: p.coperte,
    scoperte: p.scoperte,
  }));
}
