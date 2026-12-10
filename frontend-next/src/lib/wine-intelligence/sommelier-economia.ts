// WI-EXECUTION-15 / F e WI-EXECUTION-18 / F — il contesto ECONOMICO `economia-v1` che il Sommelier riceve. Il contratto è puro. Lo
// usa la Edge Function `ai-sommelier` tramite una COPIA ESATTA in `supabase/functions/_shared/sommelier-economia.ts` (un test
// confronta i due file e fallisce se divergono): il calcolo è uno solo. Il browser non lo costruisce e non lo porta: può solo
// chiedere (`economia: true`, `consenso_costo: true`) che il server lo legga dalle porte del database con l'identità dell'utente.
// Resta in vigore ogni presidio del gateway AI: consenso, minimizzazione, budget, interruttori e kill switch. L'AI è spenta.
//
// Cinque cose che il modello non deve mai confondere:
//   valoreStimato     — stima dalle vendite concluse (realizzati-v1), con la sua incertezza;
//   prezzoRichiesto   — quanto si CHIEDE in annunci: non è una vendita;
//   prezzoRiferimento — listino al pubblico, ingrosso e risultati d'asta: fatti di mercato, ciascuno col suo nome;
//   nonDisponibile    — ciò che manca, detto come mancanza: mai riempito con un numero plausibile;
//   costoPersonale    — il costo d'acquisto dell'utente: SOLO con il suo consenso esplicito, altrimenti non esiste nel contesto.
// Il modello non vede fonti, nomi di venditori o acquirenti, identificativi, né righe: solo conteggi e sintesi.

import { REGOLE_RIFERIMENTI, type BloccoRiferimento, type RiferimentiBottiglia } from "@/lib/prezzi/riferimenti";
import { REGOLE_VALUTAZIONE } from "@/lib/prezzi/valutazione";

export const VERSIONE_CONTESTO_ECONOMICO = "economia-v1" as const;
export const LIMITE_CARATTERI_ECONOMIA = 1500;

type Sintesi = { mediana: number; minimo: number; massimo: number; osservazioni: number };
type Voce = { stato: "disponibile"; valuta: "eur" } & Sintesi | { stato: "insufficiente"; osservazioni: number; minimo: number } | { stato: "non_disponibile" };

export type ContestoEconomico = {
  versione: typeof VERSIONE_CONTESTO_ECONOMICO;
  valoreStimato:
    | { stato: "disponibile"; valuta: "eur"; medianaCents: number; dalCents: number; alCents: number; vendite: number; incertezza: "bassa" | "media" | "alta" }
    | { stato: "non_disponibile"; motivo: "dati_insufficienti"; vendite: number; minimo: number };
  prezzoRichiesto: Voce;
  prezzoRiferimento: { listino: Voce; ingrosso: Voce; asta: Voce };
  costoPersonale: { stato: "consentito"; valuta: "eur"; centesimi: number } | { stato: "non_condiviso" };
  /** Regole fisse per il modello: viaggiano insieme ai dati e non dipendono da essi. */
  regole: readonly string[];
};

export const REGOLE_ECONOMIA: readonly string[] = [
  "I valori sono centesimi di euro e vengono dal database Vinea: non inventare, non arrotondare per eccesso, non aggiungere prezzi.",
  "Una voce non_disponibile o insufficiente significa che il dato manca: dillo, non stimare tu un numero.",
  "valoreStimato è l'unica stima da vendite concluse; prezzoRichiesto e prezzoRiferimento NON sono vendite e non vanno presentati come il valore.",
  "Non promettere rendimenti, guadagni o rivalutazioni futuri e non consigliare investimenti.",
  "Il costo personale, se presente, è dell'utente e non è un prezzo di mercato: non confrontarlo con una stima non disponibile.",
] as const;

const voce = (b: BloccoRiferimento): Voce => {
  if (b.stato === "assente") return { stato: "non_disponibile" };
  if (b.stato === "insufficiente") return { stato: "insufficiente", osservazioni: b.conteggio, minimo: b.minimo };
  return { stato: "disponibile", valuta: "eur", mediana: b.medianaCents, minimo: b.minimoCents, massimo: b.massimoCents, osservazioni: b.conteggio };
};

/**
 * Costruisce il contesto economico di una bottiglia. Il costo personale entra SOLO se `consensoCostoPersonale === true` (il
 * booleano vero, come per gli altri consensi: «true», 1 e simili non lo sono) E il valore è un importo valido.
 */
export function costruisciContestoEconomico(r: RiferimentiBottiglia, opzioni: { consensoCostoPersonale?: unknown } = {}): ContestoEconomico {
  const v = r.realizzato;
  const consenso = opzioni.consensoCostoPersonale === true;
  const aste: Voce =
    r.aste.stato === "assente"
      ? { stato: "non_disponibile" }
      : r.aste.medianaCents === null
        ? { stato: "insufficiente", osservazioni: r.aste.conteggio, minimo: REGOLE_RIFERIMENTI.minimoRiferimento }
        : { stato: "disponibile", valuta: "eur", mediana: r.aste.medianaCents, minimo: r.aste.minimoCents, massimo: r.aste.massimoCents, osservazioni: r.aste.conteggio };
  return {
    versione: VERSIONE_CONTESTO_ECONOMICO,
    valoreStimato:
      v.esito === "stima"
        ? { stato: "disponibile", valuta: "eur", medianaCents: v.medianaCents, dalCents: v.quartileBassoCents, alCents: v.quartileAltoCents, vendite: v.comparabili, incertezza: v.incertezza }
        : { stato: "non_disponibile", motivo: "dati_insufficienti", vendite: v.comparabili, minimo: REGOLE_VALUTAZIONE.minimoRealizzati },
    prezzoRichiesto: voce(r.richiesti),
    prezzoRiferimento: { listino: voce(r.retail), ingrosso: voce(r.ingrosso), asta: aste },
    costoPersonale:
      consenso &&
      r.costoPersonale !== null &&
      r.costoPersonale.valuta === "eur" &&
      Number.isSafeInteger(r.costoPersonale.centesimi) &&
      r.costoPersonale.centesimi >= 0
        ? { stato: "consentito", valuta: "eur", centesimi: r.costoPersonale.centesimi }
        : { stato: "non_condiviso" },
    regole: REGOLE_ECONOMIA,
  };
}

/** Una sola riga JSON dentro il tetto di caratteri: è ciò che entrerebbe nel blocco di contesto. */
export function serializzaContestoEconomico(c: ContestoEconomico): string {
  const testo = JSON.stringify(c);
  if (testo.length > LIMITE_CARATTERI_ECONOMIA) throw new Error("contesto economico oltre il limite");
  return testo;
}
