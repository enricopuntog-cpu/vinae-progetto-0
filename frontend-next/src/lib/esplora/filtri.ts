import type { Wine } from "@/data/wines";
import type { Geografia, Paese, Regione } from "@/lib/geografia/geografia";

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

// ---------------------------------------------------------------------------------------------------------------------
// WI-EXECUTION-11 / A.5 — filtro geografico Paese -> Regione. Nessuna seconda tassonomia: la stessa geografia della
// Cantina e del wizard; il Paese e quello della scheda (colonna `wine_paese` della vista pubblica).
// ---------------------------------------------------------------------------------------------------------------------

export const PAESE_TUTTI = "Tutti";

/** I Paesi della tassonomia che gli annunci mostrati hanno davvero, nell'ordine della tassonomia. `null` = tassonomia non letta. */
export const paesiPresenti = (
  geo: Geografia | null,
  vini: readonly Pick<Wine, "paese">[],
): Paese[] | null => {
  if (geo === null) return null;
  const presenti = new Set(vini.map((v) => v.paese).filter((p): p is string => Boolean(p)));
  return geo.paesi.filter((p) => presenti.has(p.iso));
};

/**
 * Le regioni da offrire: quelle del Paese scelto (o di tutti, con «Tutti i paesi») che gli annunci mostrati hanno davvero.
 * Una regione si identifica con la coppia (paese, nome): due regioni omonime di paesi diversi restano due voci.
 */
export const regioniPresentiPerPaese = (
  geo: Geografia | null,
  vini: readonly Pick<Wine, "paese" | "regione">[],
  paese: string,
): Regione[] | null => {
  if (geo === null) return null;
  const presenti = new Set(vini.map((v) => `${v.paese ?? ""}\u001f${v.regione}`));
  return geo.regioni.filter(
    (r) => (paese === PAESE_TUTTI || r.paese === paese) && presenti.has(`${r.paese}\u001f${r.nome}`),
  );
};

/** «Mosella» da sola se è l'unica con quel nome fra le voci mostrate, «Mosella (Germania)» se ce ne sono due. */
export const etichettaRegione = (
  geo: Geografia,
  r: Regione,
  mostrate: readonly Regione[],
): string => {
  const omonime = mostrate.filter((x) => x.nome === r.nome).length > 1;
  if (!omonime) return r.nome;
  const paese = geo.paesi.find((p) => p.iso === r.paese)?.nome ?? r.paese;
  return `${r.nome} (${paese})`;
};

/** Paese e regione insieme, con i filtri già esistenti (testo, tipo, annata, formato, prezzo) applicati a parte. */
export const corrispondeProvenienza = (
  vino: Pick<Wine, "paese" | "regione">,
  paese: string,
  regione: string,
): boolean =>
  (paese === PAESE_TUTTI || vino.paese === paese) && (regione === REGIONE_TUTTE || vino.regione === regione);

/**
 * Valori iniziali da `?paese=` e `?regione=`. Un URL o un filtro salvato con la sola regione («?regione=Toscana») continua
 * a funzionare: se il nome è di un solo Paese lo si ricava, se è omonimo (Mosella) il Paese resta «Tutti» e il filtro vale
 * per il nome, come prima. Valori sconosciuti o incoerenti non filtrano nulla.
 */
export const risolviProvenienzaIniziale = (
  geo: Geografia | null,
  paeseRichiesto: string | undefined,
  regioneRichiesta: string | undefined,
): { paese: string; regione: string } => {
  const neutra = { paese: PAESE_TUTTI, regione: REGIONE_TUTTE };
  if (geo === null) return neutra;
  const paese = paeseRichiesto && geo.paesi.some((p) => p.iso === paeseRichiesto) ? paeseRichiesto : null;
  const candidate = regioneRichiesta ? geo.regioni.filter((r) => r.nome === regioneRichiesta) : [];
  if (paese) {
    return candidate.some((r) => r.paese === paese) ? { paese, regione: regioneRichiesta! } : { paese, regione: REGIONE_TUTTE };
  }
  if (candidate.length === 0) return neutra;
  const paesi = new Set(candidate.map((r) => r.paese));
  return { paese: paesi.size === 1 ? [...paesi][0]! : PAESE_TUTTI, regione: regioneRichiesta! };
};
