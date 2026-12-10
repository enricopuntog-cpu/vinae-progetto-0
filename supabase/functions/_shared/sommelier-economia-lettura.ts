// WI-EXECUTION-18 / F — il contesto economico `economia-v1` del Sommelier, costruito dal SERVER.
//
// Modulo PURO: nessuna rete, nessun `Deno`. Prende ciò che le porte del database hanno restituito (le stesse due porte della
// scheda e della Cantina: `prezzi_vino_riferimenti` e `prezzi_cantina_riferimenti`, lette con l'identità dell'utente, quindi con
// i loro interruttori, il kill switch e il limite di richieste) e lo trasforma con lo STESSO codice che calcola i riferimenti nel
// frontend (`prezzi-riferimenti.ts` e `sommelier-economia.ts` sono copie esatte dei moduli di `frontend-next`; un test confronta i
// file e fallisce se divergono).
//
// Regole che il modulo impone e i test provano:
// - il client NON porta mai un valore economico: può solo chiedere che il server li legga. Ciò che arriva dal database è accettato
//   con un elenco CHIUSO di campi; una riga con un campo in più si scarta intera;
// - il costo personale entra SOLO con `consensoCosto === true` (il booleano) e solo se uguale su tutte le bottiglie del gruppo:
//   altrimenti «non_condiviso». Non si fa media, non si sceglie una bottiglia;
// - al modello vanno conteggi e sintesi: nessuna fonte, nome, slug, identificativo o riga;
// - il blocco ha un tetto di caratteri. Se non basta, si tolgono gruppi dalla coda e lo si dichiara; mai un'eccezione;
// - qualunque dubbio vale «nessun contesto economico»: il Sommelier risponde come prima.

import { CATEGORIE_RIFERIMENTO, valutaRiferimenti, type OsservazioneRiferimento, type SoggettoRiferimenti } from "./prezzi-riferimenti.ts";
import {
  costruisciContestoEconomico,
  LIMITE_CARATTERI_ECONOMIA,
  REGOLE_ECONOMIA,
  serializzaContestoEconomico,
  VERSIONE_CONTESTO_ECONOMICO,
  type ContestoEconomico,
} from "./sommelier-economia.ts";

export const LIMITI_ECONOMIA = {
  /** Gruppi della Cantina che portano un riferimento economico (i primi del contesto, nello stesso ordine). */
  gruppiMax: 4,
  /** Tetto del blocco economico della Cantina, regole comprese. */
  caratteriMaxCantina: 4000,
} as const;

const CAMPI = [
  "id",
  "categoria",
  "centesimi",
  "valuta",
  "osservatoIl",
  "fonte",
  "vinoId",
  "annata",
  "nonMillesimato",
  "formatoMl",
  "lottoBottiglie",
  "imposteIncluse",
  "commissioniAstaCents",
  "spedizioneCents",
  "condizione",
  "condizioneBase",
  "evento",
] as const;

const testo = (v: unknown, massimo = 120): v is string => typeof v === "string" && v.length > 0 && v.length <= massimo;
const interoONullo = (v: unknown): boolean => v === null || Number.isInteger(v);
const testoONullo = (v: unknown, massimo = 120): boolean => v === null || testo(v, massimo);

/** Elenco chiuso di campi, come `accettaRiferimento` del frontend (un test li confronta sugli stessi casi). */
export function accettaRiferimento(riga: unknown): OsservazioneRiferimento | null {
  if (!riga || typeof riga !== "object" || Array.isArray(riga)) return null;
  const r = riga as Record<string, unknown>;
  if (Object.keys(r).some((k) => !(CAMPI as readonly string[]).includes(k))) return null;
  if (
    !testo(r.id) ||
    !(CATEGORIE_RIFERIMENTO as readonly string[]).includes(r.categoria as string) ||
    !Number.isInteger(r.centesimi) ||
    (r.centesimi as number) <= 0 ||
    typeof r.valuta !== "string" ||
    !/^[a-z]{3}$/.test(r.valuta) ||
    !testo(r.osservatoIl, 40) ||
    Number.isNaN(Date.parse(r.osservatoIl)) ||
    !testo(r.fonte) ||
    !testo(r.vinoId) ||
    !interoONullo(r.annata) ||
    typeof r.nonMillesimato !== "boolean" ||
    !interoONullo(r.formatoMl) ||
    !interoONullo(r.lottoBottiglie) ||
    !(r.imposteIncluse === null || typeof r.imposteIncluse === "boolean") ||
    !interoONullo(r.commissioniAstaCents) ||
    !interoONullo(r.spedizioneCents) ||
    !testoONullo(r.condizione, 40) ||
    !(r.condizioneBase === null || r.condizioneBase === "documentata" || r.condizioneBase === "dichiarata") ||
    !testoONullo(r.evento)
  ) {
    return null;
  }
  return r as unknown as OsservazioneRiferimento;
}

type VoceGrezza = { soggetto?: SoggettoRiferimenti | null; osservazioni?: unknown[] };
const SENZA_SOGGETTO: SoggettoRiferimenti = { vinoId: "", annata: null, formatoMl: null, valuta: "eur" };

const importoValido = (c: unknown): c is number => typeof c === "number" && Number.isSafeInteger(c) && c >= 0;

/** Il contesto economico di UNA voce restituita dalla porta, o `null` se la porta non l'ha resa o il calcolo non regge. */
export function contestoDaVoce(voce: unknown, adesso: Date, costoCents: number | null, consensoCosto: boolean): ContestoEconomico | null {
  if (!voce || typeof voce !== "object" || Array.isArray(voce)) return null;
  const v = voce as VoceGrezza;
  try {
    const osservazioni: OsservazioneRiferimento[] = [];
    for (const riga of Array.isArray(v.osservazioni) ? v.osservazioni : []) {
      const o = accettaRiferimento(riga);
      if (o) osservazioni.push(o);
    }
    const consentito = consensoCosto === true && importoValido(costoCents);
    const riferimenti = valutaRiferimenti(
      v.soggetto ?? SENZA_SOGGETTO,
      osservazioni,
      adesso,
      consentito ? { centesimi: costoCents, valuta: "eur" } : null,
    );
    return costruisciContestoEconomico(riferimenti, { consensoCostoPersonale: consensoCosto });
  } catch {
    return null;
  }
}

/** La porta ha risposto «spenta»: nessun contesto economico, nessun messaggio al modello. */
const abilitata = (porta: unknown): porta is Record<string, unknown> =>
  !!porta && typeof porta === "object" && !Array.isArray(porta) && (porta as Record<string, unknown>).abilitata === true;

/** Scheda di un vino (porta `prezzi_vino_riferimenti`): una riga JSON con le regole, dentro il tetto del contratto. */
export function bloccoEconomicoVino(porta: unknown, adesso: Date): string | null {
  if (!abilitata(porta)) return null;
  const contesto = contestoDaVoce(porta, adesso, null, false);
  if (!contesto) return null;
  try {
    return serializzaContestoEconomico(contesto);
  } catch {
    return null;
  }
}

type VoceCompatta = { gruppo: number } & (
  | { stato: "nessun_dato" }
  | Pick<ContestoEconomico, "valoreStimato" | "prezzoRichiesto" | "prezzoRiferimento" | "costoPersonale">
);

export type BloccoCantina = { testo: string; gruppi: number; omessi: number };

/**
 * Cantina (porta `prezzi_cantina_riferimenti`, una sola richiesta). `costi[i]` è il costo uniforme del gruppo `i` (o `null`);
 * `consensoCosto` è il solo booleano `true`. Le regole viaggiano UNA volta; ogni gruppo è indicato dalla posizione (da 1) nell'elenco dei
 * gruppi del contesto. Oltre il tetto si tolgono gruppi dalla coda.
 */
export function bloccoEconomicoCantina(
  porta: unknown,
  soggetti: readonly { slug: string; formato: string; costoCents: number | null }[],
  consensoCosto: boolean,
  adesso: Date,
  /** Quanti gruppi ha il contesto della Cantina: i gruppi oltre quelli valutati si dichiarano «non valutati». */
  gruppiNelContesto: number = soggetti.length,
): BloccoCantina | null {
  const costi = soggetti.map((g) => g.costoCents);
  if (!abilitata(porta) || !Array.isArray(porta.voci)) return null;
  const voci = porta.voci as unknown[];
  // la porta ripete una voce una volta sola: se le voci non sono tante quante i gruppi, la corrispondenza per posizione non regge
  if (voci.length !== costi.length) return null;
  // eco: ogni voce deve essere proprio quella richiesta (slug e formato come li restituisce la porta: 200 e 40 caratteri)
  for (let i = 0; i < voci.length; i++) {
    const v = voci[i] as { slug?: unknown; formato?: unknown } | null;
    if (!v || v.slug !== soggetti[i]!.slug.slice(0, 200) || v.formato !== soggetti[i]!.formato.slice(0, 40)) return null;
  }
  const considerate = Math.min(voci.length, LIMITI_ECONOMIA.gruppiMax);
  const gruppi: VoceCompatta[] = [];
  for (let i = 0; i < considerate; i++) {
    const c = contestoDaVoce(voci[i], adesso, costi[i] ?? null, consensoCosto);
    if (!c) continue;
    gruppi.push(
      c.valoreStimato.stato === "non_disponibile" &&
        c.valoreStimato.vendite === 0 &&
        [c.prezzoRichiesto, c.prezzoRiferimento.listino, c.prezzoRiferimento.ingrosso, c.prezzoRiferimento.asta].every((x) => x.stato === "non_disponibile") &&
        c.costoPersonale.stato === "non_condiviso"
        ? { gruppo: i + 1, stato: "nessun_dato" }
        : { gruppo: i + 1, valoreStimato: c.valoreStimato, prezzoRichiesto: c.prezzoRichiesto, prezzoRiferimento: c.prezzoRiferimento, costoPersonale: c.costoPersonale },
    );
  }
  if (gruppi.length === 0) return null;
  let tenuti = gruppi;
  const serializza = (g: VoceCompatta[]) =>
    JSON.stringify({
      versione: VERSIONE_CONTESTO_ECONOMICO,
      // quali gruppi del contesto sono stati valutati: gli altri NON sono valutati (non «senza dati»)
      gruppiNelContesto,
      gruppiValutati: g.length,
      regole: REGOLE_ECONOMIA,
      gruppi: g,
    });
  let testoBlocco = serializza(tenuti);
  while (testoBlocco.length > LIMITI_ECONOMIA.caratteriMaxCantina && tenuti.length > 1) {
    tenuti = tenuti.slice(0, -1);
    testoBlocco = serializza(tenuti);
  }
  if (testoBlocco.length > LIMITI_ECONOMIA.caratteriMaxCantina) return null;
  return { testo: testoBlocco, gruppi: tenuti.length, omessi: gruppi.length - tenuti.length };
}

/** Aggiunta al prompt di sistema SOLO quando il blocco economico è presente. */
export const PROMPT_ISTRUZIONI_ECONOMIA =
  " Il blocco può contenere riferimenti economici (versione economia-v1) con le loro regole: seguile alla lettera. " +
  "valoreStimato è l'unica stima da vendite concluse; prezzoRichiesto, listino, ingrosso e asta sono fatti di mercato di natura diversa e non vanno mai presentati come il valore. " +
  "Una voce non_disponibile o insufficiente significa che il dato manca: dillo, non stimare tu un numero. Gli importi sono centesimi di euro. " +
  "Per la Cantina il campo gruppo è la posizione, da 1, nell'elenco dei gruppi del blocco; sono valutati solo i primi gruppiValutati su gruppiNelContesto: gli altri non sono stati valutati, quindi non dire che mancano dati, di' che non li hai valutati. " +
  "costoPersonale non_condiviso significa solo che il costo non è nel contesto (non consentito, non noto o diverso fra le bottiglie del gruppo): non dire all'utente che non l'ha condiviso. " +
  "Il costoPersonale, se c'è, è dell'utente e non è un prezzo di mercato. Non promettere rendimenti e non consigliare investimenti.";

export { LIMITE_CARATTERI_ECONOMIA };
