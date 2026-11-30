// WI-020 — il vino di un annuncio o di una bottiglia raggiunge il catalogo SOLO tramite un collegamento rivisto da un
// curatore (`vino_scheda_collegata`). Nessun abbinamento per nome e nessuna copia: ciò che manca non si mostra.

import type { SupabaseClient } from "@supabase/supabase-js";
import { codiceErrore } from "@/lib/errore-per-log";
import { UUID_SCHEDA } from "./codice-scheda";
import { leggiDatiDocumentati, type DatoDocumentato } from "./dati-documentati";

export type DatiVinoCollegato = {
  /** UUID del vino canonico: apre la scheda del catalogo. */
  codice: string;
  annata: number | null;
  dati: DatoDocumentato[];
};

export async function leggiVinoCollegato(client: SupabaseClient | null, wineSlug: string): Promise<DatiVinoCollegato | null> {
  if (!client || !wineSlug) return null;
  try {
    const { data: sessione } = await client.auth.getSession();
    if (!sessione.session) return null;
    const vino = await client.from("wines").select("id").eq("slug", wineSlug).maybeSingle();
    const id = (vino.data as { id?: unknown } | null)?.id;
    if (vino.error || typeof id !== "string") return null;
    const { data, error } = await client.rpc("vino_scheda_collegata", { p_wine_id: id });
    if (error || !data || typeof data !== "object") return null;
    const r = data as Record<string, unknown>;
    if (typeof r.codice !== "string" || !UUID_SCHEDA.test(r.codice)) return null;
    return {
      codice: r.codice,
      annata: Number.isInteger(r.annata) ? (r.annata as number) : null,
      dati: leggiDatiDocumentati(r.dati_documentati),
    };
  } catch (errore) {
    console.error("[vino-collegato] lettura non riuscita:", codiceErrore(errore));
    return null;
  }
}
