/**
 * La scelta di provenienza del wizard (Paese → Regione vinicola) come stato puro.
 *
 * WI-EXECUTION-09. Il wizard tiene cinque valori, e questo modulo è l'unico posto
 * che decide come si muovono insieme:
 *
 *   paese                 codice ISO scelto, oppure ""
 *   regione               nome canonico scelto, oppure ""
 *   paeseNonIdentificato  uscita esplicita «non so da che paese viene»
 *   regioneNonPresente    uscita esplicita «la regione non è nell'elenco / non la so»
 *   regioneDichiarata     come la chiama l'utente, solo quando manca la regione
 *
 * Le due uscite esplicite NON sono un paese né una regione: nessun territorio
 * «Sconosciuto» entra mai nel catalogo, e un testo libero non è un dato geografico
 * approvato (resta una nota personale, e al massimo una proposta da rivedere).
 */

import {
  PAESE_NON_IDENTIFICATO,
  REGIONE_NON_PRESENTE,
  regioniDelPaese,
  trovaPaese,
  type Geografia,
} from "./geografia";

export type SelezioneProvenienza = {
  paese: string;
  regione: string;
  paeseNonIdentificato: boolean;
  regioneNonPresente: boolean;
  regioneDichiarata: string;
};

export const SELEZIONE_VUOTA: SelezioneProvenienza = {
  paese: "",
  regione: "",
  paeseNonIdentificato: false,
  regioneNonPresente: false,
  regioneDichiarata: "",
};

/** Lunghezza massima della dichiarazione: la stessa del database (`wine_personal_notes`). */
export const MAX_REGIONE_DICHIARATA = 80;

/**
 * Cambiando paese una regione scelta per il paese precedente non può restare: né
 * visibile né nascosta. La stessa scelta ripetuta non toglie nulla.
 */
export const scegliPaese = (s: SelezioneProvenienza, valore: string): SelezioneProvenienza => {
  if (valore === PAESE_NON_IDENTIFICATO) {
    if (s.paeseNonIdentificato && !s.paese) return s;
    return { ...SELEZIONE_VUOTA, paeseNonIdentificato: true };
  }
  if (!valore) return SELEZIONE_VUOTA;
  if (valore === s.paese) return s;
  return { ...SELEZIONE_VUOTA, paese: valore };
};

export const scegliRegione = (s: SelezioneProvenienza, valore: string): SelezioneProvenienza => {
  if (valore === REGIONE_NON_PRESENTE) {
    return { ...s, regione: "", regioneNonPresente: true };
  }
  if (!valore) return { ...s, regione: "", regioneNonPresente: false, regioneDichiarata: "" };
  return { ...s, regione: valore, regioneNonPresente: false, regioneDichiarata: "" };
};

export const impostaRegioneDichiarata = (s: SelezioneProvenienza, testo: string): SelezioneProvenienza => ({
  ...s,
  regioneDichiarata: testo,
});

/** Il valore che la tendina deve mostrare per lo stato corrente. */
export const valoreSelectPaese = (s: SelezioneProvenienza): string =>
  s.paese || (s.paeseNonIdentificato ? PAESE_NON_IDENTIFICATO : "");

export const valoreSelectRegione = (s: SelezioneProvenienza): string =>
  s.regione || (s.regioneNonPresente ? REGIONE_NON_PRESENTE : "");

export type Validita = {
  valida: boolean;
  /** `true` solo con paese e regione dell'elenco: la sola provenienza che permette di vendere. */
  completa: boolean;
  motivo?: string;
};

/**
 * Si può proseguire? Senza la geografia caricata no: un guasto di rete non è una
 * regione sconosciuta e non deve poter salvare una bottiglia «senza territorio».
 * Per la Cantina personale bastano le due uscite esplicite; per vendere servono
 * paese e regione dell'elenco (lo stesso requisito di sempre, ora detto chiaro).
 */
export const validitaProvenienza = (
  geo: Geografia | null,
  s: SelezioneProvenienza,
  { vendita }: { vendita: boolean },
): Validita => {
  const non = (motivo: string): Validita => ({ valida: false, completa: false, motivo });
  const soloVendita = "Per vendere servono Paese e Regione dell'elenco. Puoi comunque tenere la bottiglia nella tua Cantina.";

  if (!geo) return non("L'elenco dei paesi e delle regioni non è ancora disponibile.");

  if (!s.paese) {
    // Una regione senza paese è un valore nascosto incoerente: mai valido.
    if (s.regione) return non("Scegli il Paese di provenienza della Regione indicata.");
    if (vendita) return non(soloVendita);
    return s.paeseNonIdentificato
      ? { valida: true, completa: false }
      : non("Scegli il Paese di provenienza, oppure indica che non è identificato.");
  }

  if (trovaPaese(geo, s.paese)?.iso !== s.paese) return non("Il Paese scelto non è nell'elenco.");
  const regioni = regioniDelPaese(geo, s.paese);

  if (s.regione) {
    return regioni.some((r) => r.nome === s.regione)
      ? { valida: true, completa: true }
      : non("La Regione scelta non appartiene al Paese: scegline una dell'elenco.");
  }

  if (vendita) return non(soloVendita);
  return s.regioneNonPresente || regioni.length === 0
    ? { valida: true, completa: false }
    : non("Scegli la Regione vinicola, oppure indica che non è presente.");
};

/** Ciò che arriva al database: valori canonici o vuoti, mai le sentinelle della tendina. */
export const datiProvenienza = (
  s: SelezioneProvenienza,
): { paese: string | undefined; regione: string; regioneDichiarata: string | undefined } => {
  const dichiarata = s.regione ? "" : s.regioneDichiarata.trim().slice(0, MAX_REGIONE_DICHIARATA);
  return {
    paese: s.paese || undefined,
    regione: s.regione,
    regioneDichiarata: dichiarata || undefined,
  };
};
