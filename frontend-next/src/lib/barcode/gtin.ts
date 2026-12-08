/**
 * WI-EXECUTION-11 / D — codici a barre GS1: EAN-8, UPC-A, EAN-13 e GTIN-14.
 *
 * Funzioni pure, senza rete e senza dipendenze. Il codice digitato (`grezzo`) non si perde mai: la chiave di confronto
 * (`chiave14`) è lo stesso numero portato a 14 cifre con zeri a sinistra, così un UPC-A, il suo EAN-13 con lo zero davanti
 * e il GTIN-14 con indicatore 0 sono lo STESSO articolo. Un GTIN-14 con indicatore 1-8 è invece una confezione
 * (cartone, multipack): non si confonde con la bottiglia che contiene.
 *
 * Un codice valido dice solo che è ben formato: NON dice che il vino sia quello. L'identificazione resta una proposta da
 * confermare (vedi `lookup.ts`): niente unione per nome o per codice da solo.
 */

export type FormatoGtin = "EAN-8" | "UPC-A" | "EAN-13" | "GTIN-14";

const FORMATI_PER_LUNGHEZZA: Readonly<Record<number, FormatoGtin>> = {
  8: "EAN-8",
  12: "UPC-A",
  13: "EAN-13",
  14: "GTIN-14",
};

/** Livello di confezionamento dell'articolo identificato dal codice. */
export type LivelloConfezione = "unita" | "confezione" | "misura_variabile";

/** Il codice può essere assegnato da GS1 a livello globale o è riservato a un uso locale (non univoco fra negozi). */
export type AmbitoCodice = "globale" | "uso_interno";

export type MotivoNonValido =
  | "vuoto"
  | "caratteri_non_validi"
  | "lunghezza_non_valida"
  | "codice_nullo"
  | "cifra_di_controllo_errata";

export interface CodiceNonValido {
  valido: false;
  motivo: MotivoNonValido;
  /** Il testo digitato, ripulito solo da spazi e trattini: serve a mostrare l'errore, mai a cercare. */
  grezzo: string;
  /** Per un errore di cifra di controllo: la cifra che avrebbe reso valido il codice (aiuta a trovare il refuso). */
  cifraAttesa?: number;
}

export interface CodiceValido {
  valido: true;
  /** Le cifre come digitate (ripulite da spazi e trattini), zeri iniziali compresi. */
  grezzo: string;
  formato: FormatoGtin;
  /** Sempre 14 cifre: la chiave di confronto fra formati. */
  chiave14: string;
  /** Il codice portato al formato GTIN-13 quando è un articolo singolo (UPC-A, EAN-13, GTIN-14 con indicatore 0); altrimenti null. */
  gtin13: string | null;
  livello: LivelloConfezione;
  /** Solo per un GTIN-14 con indicatore 1-8: il GTIN-13 dell'articolo contenuto, DEDOTTO (stesse 12 cifre, controllo ricalcolato), non verificato. */
  unitaContenutaProbabile: string | null;
  ambito: AmbitoCodice;
}

export type EsitoCodice = CodiceValido | CodiceNonValido;

/** Cifra di controllo GS1 per le cifre di dati date: pesi 3 e 1 alternati partendo dalla cifra più a destra. */
export const cifraDiControllo = (datiSenzaControllo: string): number => {
  let somma = 0;
  for (let i = datiSenzaControllo.length - 1, peso = 3; i >= 0; i--, peso = peso === 3 ? 1 : 3) {
    somma += Number(datiSenzaControllo[i]) * peso;
  }
  return (10 - (somma % 10)) % 10;
};

/**
 * Ripulisce un testo digitato o letto da un lettore: normalizza le cifre a larghezza piena (NFKC), toglie spazi, trattini e
 * i separatori invisibili. Non toglie le lettere: un codice con lettere non è un GTIN.
 */
export const ripulisciCodice = (testo: string): string =>
  testo
    .normalize("NFKC")
    .replace(/[\s\-­​‌‍﻿]/g, "");

/** Prefissi GS1 riservati a un uso locale: non identificano lo stesso articolo in negozi diversi. */
const ambitoDi = (chiave14: string): AmbitoCodice => {
  // Il prefisso GS1 sono le prime tre cifre del GTIN-13 (le ultime 13 della chiave).
  const prefisso = chiave14.slice(1, 4);
  const numero = Number(prefisso);
  // 020-029 e 200-299 (circolazione ristretta, es. pesi variabili del negozio), 040-049 (uso interno/ristretto).
  if ((numero >= 20 && numero <= 29) || (numero >= 200 && numero <= 299) || (numero >= 40 && numero <= 49)) {
    return "uso_interno";
  }
  return "globale";
};

export const analizzaCodice = (testo: string): EsitoCodice => {
  const grezzo = ripulisciCodice(testo);
  if (grezzo === "") return { valido: false, motivo: "vuoto", grezzo };
  if (!/^[0-9]+$/.test(grezzo)) return { valido: false, motivo: "caratteri_non_validi", grezzo };
  const formato = FORMATI_PER_LUNGHEZZA[grezzo.length];
  if (!formato) return { valido: false, motivo: "lunghezza_non_valida", grezzo };

  // Un codice di soli zeri passa il controllo aritmetico ma non e assegnato a nessun articolo.
  if (/^0+$/.test(grezzo)) return { valido: false, motivo: "codice_nullo", grezzo };

  const dati = grezzo.slice(0, -1);
  const atteso = cifraDiControllo(dati);
  if (atteso !== Number(grezzo[grezzo.length - 1])) {
    return { valido: false, motivo: "cifra_di_controllo_errata", grezzo, cifraAttesa: atteso };
  }

  const chiave14 = grezzo.padStart(14, "0");
  const indicatore = formato === "GTIN-14" ? Number(grezzo[0]) : 0;
  const livello: LivelloConfezione = indicatore === 0 ? "unita" : indicatore === 9 ? "misura_variabile" : "confezione";
  const gtin13 = livello === "unita" ? chiave14.slice(1) : null;
  // Confezione (indicatore 1-8): le stesse dodici cifre di dati dell'articolo contenuto con il suo controllo.
  const unitaContenutaProbabile =
    livello === "confezione" ? `${chiave14.slice(1, 13)}${cifraDiControllo(chiave14.slice(1, 13))}` : null;

  return {
    valido: true,
    grezzo,
    formato,
    chiave14,
    gtin13,
    livello,
    unitaContenutaProbabile,
    ambito: ambitoDi(chiave14),
  };
};

/** Due testi indicano lo stesso articolo se, validi, hanno la stessa chiave a 14 cifre. Un codice non valido non è uguale a nulla. */
export const stessoArticolo = (a: string, b: string): boolean => {
  const x = analizzaCodice(a);
  const y = analizzaCodice(b);
  return x.valido && y.valido && x.chiave14 === y.chiave14;
};

const MESSAGGI: Readonly<Record<MotivoNonValido, string>> = {
  vuoto: "Inserisci il codice a barre stampato sull'etichetta o sulla confezione.",
  caratteri_non_validi: "Il codice a barre contiene solo cifre: controlla di non aver scritto lettere o simboli.",
  lunghezza_non_valida: "Un codice a barre ha 8, 12, 13 o 14 cifre. Controlla di averle scritte tutte, anche gli zeri iniziali.",
  codice_nullo: "Un codice di soli zeri non identifica nessun vino: controlla le cifre.",
  cifra_di_controllo_errata: "Il codice non è valido: probabilmente c'è un refuso in una cifra.",
};

/** Il messaggio leggibile per un codice non valido; `null` quando è valido. */
export const messaggioCodice = (esito: EsitoCodice): string | null => (esito.valido ? null : MESSAGGI[esito.motivo]);
