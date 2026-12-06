import type { Wine } from "@/data/wines";

export const REGIONE_TUTTE = "Tutte";

type VinoRicercabile = Pick<
  Wine,
  "produttore" | "nome" | "denominazione" | "annata" | "regione"
>;

export const risolviRegioneIniziale = (
  richiesta: string | undefined,
  regioniCanoniche: readonly string[] | null,
): string =>
  richiesta && regioniCanoniche?.includes(richiesta) ? richiesta : REGIONE_TUTTE;

/** Ricerca locale ordinaria: nessuna battuta genera una richiesta di rete. */
export const corrispondeRicercaTesto = (vino: VinoRicercabile, ricerca: string): boolean => {
  const termine = ricerca.trim().toLocaleLowerCase("it-IT");
  if (!termine) return true;

  return [
    vino.produttore,
    vino.nome,
    vino.denominazione,
    String(vino.annata),
    vino.regione,
  ]
    .join(" ")
    .toLocaleLowerCase("it-IT")
    .includes(termine);
};

export const ANNATE_TUTTE = "Tutte";
export const FORMATI_TUTTI = "Tutti";

/** Le scelte offerte sono solo quelle presenti negli annunci mostrati: nessun elenco inventato. */
export const annatePresenti = (vini: readonly Pick<Wine, "annata">[]): string[] =>
  [...new Set(vini.map((v) => v.annata).filter((a) => Number.isInteger(a) && a > 0))]
    .sort((a, b) => b - a)
    .map(String);

export const formatiPresenti = (vini: readonly Pick<Wine, "formato">[]): string[] =>
  [...new Set(vini.map((v) => v.formato).filter(Boolean))].sort((a, b) => a.localeCompare(b, "it"));

/** Annata e formato sono quelli dell'annuncio, cioè della bottiglia offerta. */
export const corrispondeAnnataEFormato = (
  vino: Pick<Wine, "annata" | "formato">,
  annata: string,
  formato: string,
): boolean =>
  (annata === ANNATE_TUTTE || String(vino.annata) === annata) &&
  (formato === FORMATI_TUTTI || vino.formato === formato);

/** Il filtro Regione e la ricerca ordinaria devono valere contemporaneamente. */
export const corrispondeRegioneETesto = (
  vino: VinoRicercabile,
  regione: string,
  ricerca: string,
): boolean =>
  (regione === REGIONE_TUTTE || vino.regione === regione) &&
  corrispondeRicercaTesto(vino, ricerca);

/**
 * WI-EXECUTION-09 — Le regioni da offrire come filtro: quelle della tassonomia che gli annunci mostrati
 * hanno davvero, nell'ordine della tassonomia. Con le regioni di tutto il mondo in registro un pulsante per
 * ciascuna sarebbe un muro; e un filtro senza risultati non serve. Non inventa nulla: una regione che il
 * registro non conosce non diventa un pulsante. `null` = tassonomia non letta (il filtro resta indisponibile).
 */
export const regioniPresenti = (
  regioniCanoniche: readonly string[] | null,
  vini: readonly Pick<Wine, "regione">[],
): string[] | null => {
  if (regioniCanoniche === null) return null;
  const presenti = new Set(vini.map((v) => v.regione));
  return regioniCanoniche.filter((r) => presenti.has(r));
};
