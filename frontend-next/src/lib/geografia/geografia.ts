/**
 * Geografia del vino: Paese → Regione vinicola.
 *
 * WI-EXECUTION-09. Lo stesso confine che il database applica (`private.
 * geografia_risolvi`) letto dal browser, perché il wizard mostri solo scelte che
 * il database accetterà. Il database resta l'autorità: quando i due divergono
 * vince lui, e il wizard riceve un errore leggibile (`P0001`).
 *
 * LA REGOLA, IN UNA RIGA. Un testo diventa un valore canonico solo se coincide,
 * dopo normalizzazione (maiuscole, spazi, accenti, punteggiatura), con il nome
 * canonico o con un alias elencato DELLO STESSO PAESE. Niente distanza di edit,
 * niente traduzione implicita: «Toscanaa» è un refuso e resta rifiutato, «Mosel»
 * è la Mosella tedesca e in Francia non vale.
 *
 * Modulo puro: nessun accesso a rete o a Supabase. I dati arrivano da fuori
 * (`WineRegionsService.geografia`).
 */

export type Paese = {
  /** ISO 3166-1 alpha-2: l'identità stabile, indipendente dalla traduzione mostrata. */
  readonly iso: string;
  /** Il nome mostrato in italiano. */
  readonly nome: string;
  readonly alias: readonly string[];
};

export type Regione = {
  readonly paese: string;
  readonly nome: string;
  readonly alias: readonly string[];
};

export type Geografia = {
  readonly paesi: readonly Paese[];
  readonly regioni: readonly Regione[];
};

/**
 * Parità con `public.vini_normalizza`: minuscole, senza accenti, solo [a-z0-9]
 * separati da uno spazio. Se cambia una delle due, cambia l'altra: i casi di
 * `geografia.test.ts` sono le stesse stringhe che la griglia SQL prova.
 */
export const normalizzaGeo = (testo: string | null | undefined): string =>
  (testo ?? "")
    .replace(/ß/g, "ss")
    .replace(/[Ææ]/g, "ae")
    .replace(/[Œœ]/g, "oe")
    .toLowerCase()
    .replace(/[àáâãäåā]/g, "a")
    .replace(/[èéêëē]/g, "e")
    .replace(/[ìíîïī]/g, "i")
    .replace(/[òóôõöøō]/g, "o")
    .replace(/[ùúûüū]/g, "u")
    .replace(/[çćč]/g, "c")
    .replace(/[ñń]/g, "n")
    .replace(/[ýÿ]/g, "y")
    .replace(/[šś]/g, "s")
    .replace(/[žźż]/g, "z")
    .replace(/ł/g, "l")
    .replace(/đ/g, "d")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** Codice ISO, nome italiano o alias del paese. Mai un'approssimazione. */
export const trovaPaese = (geo: Geografia, testo: string | null | undefined): Paese | null => {
  const grezzo = (testo ?? "").trim();
  const chiave = normalizzaGeo(grezzo);
  if (!chiave) return null;

  const perIso = geo.paesi.find((p) => p.iso === grezzo.toUpperCase());
  if (perIso) return perIso;

  return (
    geo.paesi.find((p) => normalizzaGeo(p.nome) === chiave) ??
    geo.paesi.find((p) => p.alias.some((a) => normalizzaGeo(a) === chiave)) ??
    null
  );
};

/** Le regioni compatibili con il paese, nell'ordine in cui il registro le serve. */
export const regioniDelPaese = (geo: Geografia, iso: string | null | undefined): Regione[] =>
  iso ? geo.regioni.filter((r) => r.paese === iso) : [];

export type EsitoRegione =
  | { tipo: "trovata"; paese: string; regione: string }
  | { tipo: "ambigua" }
  | { tipo: "sconosciuta" };

const corrisponde = (r: Regione, chiave: string): boolean =>
  normalizzaGeo(r.nome) === chiave || r.alias.some((a) => normalizzaGeo(a) === chiave);

/**
 * Cerca la regione dentro il paese (`iso`), oppure fra tutti i paesi se `iso` è
 * assente: in quel caso il paese si ricava solo quando il nome è unico.
 */
export const trovaRegione = (
  geo: Geografia,
  iso: string | null | undefined,
  testo: string | null | undefined,
): EsitoRegione => {
  const chiave = normalizzaGeo(testo);
  if (!chiave) return { tipo: "sconosciuta" };

  // Senza paese, un testo che è il nome (o un alias) di un paese non è una regione: «Moldova», «Macedonia» non
  // deducono il paese di una regione omonima.
  if (!iso && trovaPaese(geo, testo)) return { tipo: "sconosciuta" };

  const candidate = geo.regioni.filter((r) => (!iso || r.paese === iso) && corrisponde(r, chiave));
  const distinte = new Set(candidate.map((r) => `${r.paese}\u001f${r.nome}`));

  if (distinte.size === 0) return { tipo: "sconosciuta" };
  if (distinte.size > 1) return { tipo: "ambigua" };
  const [unica] = candidate;
  return { tipo: "trovata", paese: unica.paese, regione: unica.nome };
};

export type Provenienza =
  | { stato: "completa"; paese: string; regione: string }
  | { stato: "solo_paese"; paese: string; regione: null }
  | { stato: "nessuna"; paese: null; regione: null }
  /** Qualcosa è stato dichiarato ma non si può usare: non si inventa e non si indovina. */
  | { stato: "incerta"; paese: string | null; regione: null };

/**
 * Da testo libero (OCR, suggerimento AI, scheda del catalogo) a una provenienza
 * canonica. Il paese dichiarato è un fatto e resta anche quando la regione non
 * si può usare; la regione non si usa mai se contraddice il paese.
 */
export const risolviProvenienza = (
  geo: Geografia,
  { paese, regione }: { paese: string | null | undefined; regione: string | null | undefined },
): Provenienza => {
  const testoPaese = (paese ?? "").trim();
  const testoRegione = (regione ?? "").trim();

  let iso: string | null = null;
  if (testoPaese) {
    const trovato = trovaPaese(geo, testoPaese);
    if (!trovato) return { stato: "incerta", paese: null, regione: null };
    iso = trovato.iso;
  }

  if (!testoRegione) {
    return iso
      ? { stato: "solo_paese", paese: iso, regione: null }
      : { stato: "nessuna", paese: null, regione: null };
  }

  const esito = trovaRegione(geo, iso, testoRegione);
  if (esito.tipo === "trovata") {
    return { stato: "completa", paese: esito.paese, regione: esito.regione };
  }
  return { stato: "incerta", paese: iso, regione: null };
};

/**
 * Valori che la tendina usa per le due uscite esplicite «non c'è / non lo so».
 * Non sono mai un paese né una regione e non devono mai arrivare al database:
 * `scegliPaese`/`scegliRegione` nel wizard li traducono in uno stato, e nei dati
 * della bottiglia restano stringa vuota.
 */
export const PAESE_NON_IDENTIFICATO = "__paese_non_identificato__";
export const REGIONE_NON_PRESENTE = "__regione_non_presente__";

/**
 * I nomi delle regioni, una volta sola, nell'ordine della tassonomia. Due paesi possono avere una regione
 * con lo stesso nome (la Mosella): chi filtra per nome le vede insieme, ed e quello che il filtro deve fare.
 */
export const nomiRegioniDistinti = (geo: Geografia): string[] => [...new Set(geo.regioni.map((r) => r.nome))];
