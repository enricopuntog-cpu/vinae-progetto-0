// WI-EXECUTION-19 / B — il dizionario dei vitigni per l'interprete delle richieste.
//
// UNICA fonte: il dizionario chiuso del catalogo (WI-EXECUTION-18 B), letto dalla porta `vitigni_dizionario`. Il frontend non ne tiene
// una copia: se la porta non risponde il dizionario è `null` e l'interprete lo dichiara («dizionario dei vitigni non disponibile»),
// non ne inventa uno. Le chiavi sono già normalizzate dal database con la stessa funzione che normalizza la richiesta.

import type { SupabaseClient } from "@supabase/supabase-js";
import { codiceErrore } from "@/lib/errore-per-log";
import { normalizzaParole } from "./interprete";

export const FUNZIONE_DIZIONARIO_VITIGNI = "vitigni_dizionario";

export type VoceDizionarioVitigni = { nome: string; chiavi: string[] };

/** Indice chiave normalizzata → nome canonico del vitigno, con la lunghezza massima (in parole) di una chiave. */
export type IndiceVitigni = { chiavi: ReadonlyMap<string, string>; paroleMassime: number };

export type ClienteDizionario = Pick<SupabaseClient, "rpc">;

const MAX_VOCI = 400;
const MAX_CHIAVI = 40;

/** Legge la risposta della porta con la stessa prudenza di ogni altro dato del server: forme inattese si scartano, mai si indovinano. */
export function indiceDaDizionario(grezzo: unknown): IndiceVitigni | null {
  if (!Array.isArray(grezzo) || grezzo.length === 0) return null;
  const chiavi = new Map<string, string>();
  let paroleMassime = 1;
  for (const voce of grezzo.slice(0, MAX_VOCI)) {
    const v = voce as Record<string, unknown> | null;
    const nome = typeof v?.nome === "string" ? v.nome.trim().slice(0, 80) : "";
    if (!nome || !Array.isArray(v?.chiavi)) continue;
    for (const k of (v!.chiavi as unknown[]).slice(0, MAX_CHIAVI)) {
      if (typeof k !== "string") continue;
      // la chiave del server è già normalizzata; qui la si riporta alla stessa forma per sicurezza, senza cambiarne il senso
      const chiave = normalizzaParole(k).join(" ");
      if (!chiave || chiavi.has(chiave)) continue;
      chiavi.set(chiave, nome);
      paroleMassime = Math.max(paroleMassime, chiave.split(" ").length);
    }
  }
  return chiavi.size > 0 ? { chiavi, paroleMassime } : null;
}

let cache: { client: unknown; promessa: Promise<IndiceVitigni | null> } | null = null;

/**
 * Legge il dizionario una volta per client e lo riusa. Un errore NON resta in memoria: la richiesta successiva riprova.
 * `null` = dizionario non disponibile (sessione assente, porta non ancora distribuita, errore di rete).
 */
export function leggiDizionarioVitigni(client: ClienteDizionario | null): Promise<IndiceVitigni | null> {
  if (!client) return Promise.resolve(null);
  if (cache && cache.client === client) return cache.promessa;
  const promessa = (async (): Promise<IndiceVitigni | null> => {
    try {
      const { data, error } = await client.rpc(FUNZIONE_DIZIONARIO_VITIGNI);
      if (error) return null;
      return indiceDaDizionario(data);
    } catch (errore) {
      console.error("[ricerca-vini] dizionario dei vitigni non letto:", codiceErrore(errore));
      return null;
    }
  })();
  cache = { client, promessa };
  void promessa.then((indice) => {
    if (indice === null && cache?.promessa === promessa) cache = null;
  });
  return promessa;
}

/** Solo per i test: svuota la memoria del dizionario. */
export function azzeraDizionarioVitigni(): void {
  cache = null;
}
