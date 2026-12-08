/**
 * WI-EXECUTION-11 / D — dal codice a barre a un vino: una PROPOSTA da confermare, mai un'unione automatica.
 *
 * La ricerca passa da una porta iniettabile (`PortaCodici`): la prova usa dati sintetici in memoria, e l'adattatore
 * reale (catalogo canonico, associazioni confermate dagli utenti) potrà implementarla senza toccare la logica qui sotto.
 * Nessun servizio a pagamento, nessuna chiamata AI.
 *
 * Distinzioni che la logica non perde:
 * - che cosa identifica il codice: un vino, un'annata, un formato (bottiglia da 0,75 L), un prodotto commerciale (la
 *   referenza del produttore/importatore) o una confezione (cartone da 6): `entita`;
 * - quanto è sicura l'associazione: `verificato` (catalogo curato) oppure `dichiarato` (indicata da un utente, non verificata);
 * - un codice a uso interno del negozio (prefissi riservati) non è univoco: non si propone mai come identificazione.
 */

import { analizzaCodice, messaggioCodice, type CodiceValido, type EsitoCodice } from "@/lib/barcode/gtin";

export type EntitaCodice = "vino" | "annata" | "formato" | "prodotto_commerciale" | "confezione";
export type AffidabilitaAssociazione = "verificato" | "dichiarato";

export interface CandidatoCodice {
  /** Identificativo stabile del candidato nella sua fonte (mai un nome). */
  id: string;
  /**
   * WI-EXECUTION-14 — UUID dell'identità canonica (`catalog.wines`) a cui l'associazione porta. È l'unica chiave
   * con cui il candidato si collega a una scheda: un nome o una somiglianza non lo sono mai. Assente nelle porte
   * che non lo conoscono (le prove con dati in memoria): allora il codice a barre precompila e basta.
   */
  vinoId?: string;
  entita: EntitaCodice;
  affidabilita: AffidabilitaAssociazione;
  produttore: string;
  nome: string;
  annata: number | null;
  /** Es. «0,75 L». */
  formato: string | null;
  /** Per una confezione: quante bottiglie contiene. */
  bottigliePerConfezione: number | null;
}

export type EsitoPorta = { ok: true; data: CandidatoCodice[] } | { ok: false; error: string };

export interface PortaCodici {
  /** Cerca per chiave a 14 cifre (mai per testo libero). */
  cercaPerChiave(chiave14: string): Promise<EsitoPorta>;
}

export type ProssimaAzione =
  /** Il codice non è utilizzabile: si corregge. */
  | "correggi_codice"
  /** Un solo candidato verificato: lo si propone, l'utente conferma. */
  | "conferma"
  /** Più candidati o un'associazione solo dichiarata: l'utente sceglie. */
  | "scegli"
  /** Nessun risultato (o ricerca non disponibile): si compila a mano o si legge l'etichetta (OCR). */
  | "manuale_o_ocr";

export interface RisoluzioneCodice {
  codice: EsitoCodice;
  candidati: CandidatoCodice[];
  azione: ProssimaAzione;
  /** Un testo per l'utente; `null` quando basta l'elenco dei candidati. */
  messaggio: string | null;
}

/** Un candidato verificato è l'unico che si può proporre come predefinito; un dichiarato si mostra, mai preselezionato. */
const ordina = (a: CandidatoCodice, b: CandidatoCodice): number =>
  Number(b.affidabilita === "verificato") - Number(a.affidabilita === "verificato") ||
  a.produttore.localeCompare(b.produttore, "it") ||
  a.nome.localeCompare(b.nome, "it") ||
  (a.annata ?? 0) - (b.annata ?? 0) ||
  (a.formato ?? "").localeCompare(b.formato ?? "", "it", { numeric: true }) ||
  a.id.localeCompare(b.id, "it", { numeric: true });

/**
 * Decide che cosa fare di un codice digitato o letto. Non scrive nulla.
 * - codice non valido: non si interroga la porta;
 * - codice a uso interno: valido ma non identificativo, si va a mano;
 * - una confezione (GTIN-14 con indicatore 1-8) non si presenta come la bottiglia;
 * - porta in errore: si dichiara e si resta sul percorso manuale, mai un risultato inventato.
 */
export const risolviCodice = async (testo: string, porta: PortaCodici): Promise<RisoluzioneCodice> => {
  const codice = analizzaCodice(testo);
  if (!codice.valido) {
    return { codice, candidati: [], azione: "correggi_codice", messaggio: messaggioCodice(codice) };
  }
  if (codice.ambito === "uso_interno") {
    return {
      codice,
      candidati: [],
      azione: "manuale_o_ocr",
      messaggio:
        "Questo codice è riservato all'uso interno di un negozio e non identifica lo stesso vino altrove: compila i dati a mano o leggi l'etichetta.",
    };
  }

  const esito = await porta.cercaPerChiave(codice.chiave14);
  if (!esito.ok) {
    return {
      codice,
      candidati: [],
      azione: "manuale_o_ocr",
      messaggio: "La ricerca per codice a barre non è disponibile ora: compila i dati a mano o leggi l'etichetta.",
    };
  }

  const candidati = [...esito.data].sort(ordina);
  if (candidati.length === 0) {
    return {
      codice,
      candidati,
      azione: "manuale_o_ocr",
      messaggio: "Nessun vino associato a questo codice: compila i dati a mano o leggi l'etichetta.",
    };
  }
  if (candidati.length === 1 && candidati[0]!.affidabilita === "verificato" && candidati[0]!.entita !== "confezione") {
    return { codice, candidati, azione: "conferma", messaggio: null };
  }
  return {
    codice,
    candidati,
    azione: "scegli",
    messaggio:
      candidati.length > 1
        ? "Più risultati per questo codice: scegli quello giusto."
        : candidati[0]!.entita === "confezione"
          ? "Il codice è quello di una confezione: scegli la bottiglia che contiene."
          : "L'associazione di questo codice è stata indicata da un utente e non è verificata: controlla prima di usarla.",
  };
};

/** La descrizione breve di un candidato per l'elenco (produttore, nome, annata, formato, confezione). */
export const etichettaCandidato = (c: CandidatoCodice): string => {
  const parti = [c.produttore, c.nome, c.annata ? String(c.annata) : null, c.formato];
  const base = parti.filter(Boolean).join(" · ");
  return c.entita === "confezione" && c.bottigliePerConfezione ? `${base} (confezione da ${c.bottigliePerConfezione})` : base;
};

/** Una porta in memoria per le prove e per l'ambiente senza catalogo: solo dati sintetici passati dal chiamante. */
export const creaPortaInMemoria = (righe: ReadonlyArray<{ chiave14: string; candidato: CandidatoCodice }>): PortaCodici => ({
  async cercaPerChiave(chiave14) {
    return { ok: true, data: righe.filter((r) => r.chiave14 === chiave14).map((r) => r.candidato) };
  },
});

export type { CodiceValido };
