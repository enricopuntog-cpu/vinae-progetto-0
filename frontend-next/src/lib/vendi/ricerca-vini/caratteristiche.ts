// WI-EXECUTION-14 / C — porta client della ricerca per caratteristiche (`public.vini_canonici_per_caratteristiche`).
//
// La RPC riceve vincoli GIÀ interpretati (vedi `interprete.ts`), li pretende tutti e restituisce al massimo 20 identità
// canoniche con l'elenco di ciò che ha deciso ogni riga. Non è una ricerca vettoriale e non cerca nella Cantina
// dell'utente né negli annunci: sono le identità del catalogo canonico (proiezione pubblica approvata, spenta di default).
// Un errore resta un errore: «non so» non è «nessun vino».

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Result } from "@/services/types";
import type { CandidatoVino } from "@/lib/vendi/foto-etichetta/candidati";
import { codiceErrore } from "@/lib/errore-per-log";
import type { Interpretazione } from "./interprete";
import { candidatoDaRigaCanonica, CODICE_FONTE_CANONICA } from "./canonico";
import { MESSAGGIO_TROPPE_RICERCHE } from "./rpc";
import { MESSAGGIO_RICERCA_NON_DISPONIBILE } from "./sorgenti";

export const FUNZIONE_RICERCA_CARATTERISTICHE = "vini_canonici_per_caratteristiche";
export const LIMITE_RISULTATI_CARATTERISTICHE = 15;

export type ClienteRpcCaratteristiche = Pick<SupabaseClient, "rpc">;

const CODICI_PROTEZIONE: ReadonlySet<string> = new Set([
  "rate_limit_exceeded",
  "troppe_ricerche_in_corso",
  "ricerca_satura",
]);

/** Etichette mostrate per ciò che il server dichiara di aver deciso. Un'etichetta sconosciuta non viene inventata. */
const ETICHETTE_CORRISPONDENZA: Record<string, string> = {
  colore: "Colore",
  stile: "Stile",
  luogo: "Luogo",
  annata: "Annata",
  non_millesimato: "Non millesimato",
  formato: "Formato",
  denominazione: "Denominazione",
  vitigno: "Vitigno (nella composizione documentata)",
};

export type CercaPerCaratteristiche = (
  interpretazione: Interpretazione,
  segnale: AbortSignal,
) => Promise<Result<RisultatoCaratteristiche[]>>;

export type RisultatoCaratteristiche = {
  candidato: CandidatoVino;
  /** Ciò che ha deciso la riga: vincoli soddisfatti e parole trovate nel nome, in forma leggibile. */
  motivi: string[];
};

export function motiviDaCorrispondenze(valori: unknown): string[] {
  if (!Array.isArray(valori)) return [];
  const motivi: string[] = [];
  for (const v of valori) {
    if (typeof v !== "string") continue;
    if (v.startsWith("parola:")) {
      const parola = v.slice("parola:".length).trim();
      if (parola) motivi.push(`Nel nome: «${parola}»`);
    } else if (ETICHETTE_CORRISPONDENZA[v]) {
      motivi.push(ETICHETTE_CORRISPONDENZA[v]);
    }
  }
  return motivi;
}

export function risultatoDaRiga(riga: unknown): RisultatoCaratteristiche | null {
  const candidato = candidatoDaRigaCanonica(riga);
  if (!candidato) return null;
  const grezzo = (riga as Record<string, unknown>).corrispondenze;
  return { candidato: { ...candidato, fonte: CODICE_FONTE_CANONICA }, motivi: motiviDaCorrispondenze(grezzo) };
}

/**
 * Chiama il server con i vincoli dell'interpretazione. Senza vincoli né parole non fa nessuna richiesta (nessun consumo
 * del limite di frequenza). Colore e stile mancanti sono `null`, mai una stringa vuota.
 */
export async function cercaPerCaratteristiche(
  client: ClienteRpcCaratteristiche | null,
  interpretazione: Interpretazione,
  segnale?: AbortSignal,
): Promise<Result<RisultatoCaratteristiche[]>> {
  if (!client || segnale?.aborted) return { ok: false, error: MESSAGGIO_RICERCA_NON_DISPONIBILE };
  if (!interpretazione.eseguibile) return { ok: true, data: [] };
  const { colore, stile, luoghi, parole, annata, nonMillesimato, formatoMl, denominazione, vitigno } = interpretazione.vincoli;
  try {
    // Annata, non millesimato, formato, denominazione e vitigno si inviano SOLO se la richiesta li contiene: una richiesta senza di essi ha la
    // stessa forma di sempre (e funziona anche contro un database non ancora aggiornato).
    const richiesta = client.rpc(FUNZIONE_RICERCA_CARATTERISTICHE, {
      p_colore: colore,
      p_stile: stile,
      p_luoghi: luoghi,
      p_testo: parole,
      p_limite: LIMITE_RISULTATI_CARATTERISTICHE,
      ...(annata !== null ? { p_annata: annata } : {}),
      ...(nonMillesimato ? { p_non_millesimato: true } : {}),
      ...(formatoMl !== null ? { p_formato_ml: formatoMl } : {}),
      ...(denominazione !== null ? { p_denominazione: denominazione } : {}),
      // Vitigno del dizionario (nome canonico): il server lo cerca nella composizione DOCUMENTATA, mai nel nome del vino.
      ...(vitigno !== null ? { p_vitigno: vitigno } : {}),
    });
    const annullabile = richiesta as unknown as { abortSignal?: (s: AbortSignal) => typeof richiesta };
    const { data, error, status } = await (segnale && typeof annullabile.abortSignal === "function"
      ? annullabile.abortSignal(segnale)
      : richiesta);
    if (status === 429 || (error?.code && CODICI_PROTEZIONE.has(error.code))) {
      return { ok: false, error: MESSAGGIO_TROPPE_RICERCHE };
    }
    if (error || !Array.isArray(data)) return { ok: false, error: MESSAGGIO_RICERCA_NON_DISPONIBILE };
    const risultati: RisultatoCaratteristiche[] = [];
    for (const riga of data) {
      const r = risultatoDaRiga(riga);
      if (r) risultati.push(r);
    }
    return { ok: true, data: risultati };
  } catch (errore) {
    if (!segnale?.aborted) console.error("[ricerca-vini] ricerca per caratteristiche non riuscita:", codiceErrore(errore));
    return { ok: false, error: MESSAGGIO_RICERCA_NON_DISPONIBILE };
  }
}
