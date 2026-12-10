// WI-020 — il vino di un annuncio o di una bottiglia raggiunge il catalogo SOLO tramite un collegamento rivisto da un
// curatore (`vino_scheda_collegata`). Nessun abbinamento per nome e nessuna copia: ciò che manca non si mostra.

import type { SupabaseClient } from "@supabase/supabase-js";
import { codiceErrore } from "@/lib/errore-per-log";
import { UUID_SCHEDA } from "./codice-scheda";
import { leggiDatiDocumentati, type DatoDocumentato } from "./dati-documentati";
import { leggiComposizioniVitigni, type ComposizioneVitigni } from "./composizione-vitigni";

export type DatiVinoCollegato = {
  /** UUID del vino canonico: apre la scheda del catalogo. */
  codice: string;
  annata: number | null;
  dati: DatoDocumentato[];
  /** Composizione dei vitigni documentata (WI-EXECUTION-19): vale per questo vino e per l'annata del collegamento, mai per altre. */
  composizioni: ComposizioneVitigni[];
};

/**
 * L'identificativo del vino dal suo slug, senza allargare nulla: `wines` lascia leggere solo i vini dello staff e i
 * propri (Cantina); per l'annuncio di un altro il vino si ricava dalla vista pubblica degli annunci, già leggibile da
 * chiunque. Un vino che non è né proprio né in un annuncio pubblico non si risolve.
 */
async function idDelVino(client: SupabaseClient, wineSlug: string): Promise<string | null> {
  const proprio = await client.from("wines").select("id").eq("slug", wineSlug).maybeSingle();
  if (proprio.error) return null;
  const mio = (proprio.data as { id?: unknown } | null)?.id;
  if (typeof mio === "string") return mio;
  const pubblico = await client.from("public_listings").select("wine_id").eq("wine_slug", wineSlug).limit(1).maybeSingle();
  const altrui = (pubblico.data as { wine_id?: unknown } | null)?.wine_id;
  return !pubblico.error && typeof altrui === "string" ? altrui : null;
}

export async function leggiVinoCollegato(client: SupabaseClient | null, wineSlug: string): Promise<DatiVinoCollegato | null> {
  if (!client || !wineSlug) return null;
  try {
    const { data: sessione } = await client.auth.getSession();
    if (!sessione.session) return null;
    const id = await idDelVino(client, wineSlug);
    if (!id) return null;
    const { data, error } = await client.rpc("vino_scheda_collegata", { p_wine_id: id });
    if (error || !data || typeof data !== "object") return null;
    const r = data as Record<string, unknown>;
    if (typeof r.codice !== "string" || !UUID_SCHEDA.test(r.codice)) return null;
    const composizioni = leggiComposizioniVitigni(r.vitigni);
    return {
      codice: r.codice,
      annata: Number.isInteger(r.annata) ? (r.annata as number) : null,
      dati: leggiDatiDocumentati(r.dati_documentati).filter((d) => composizioni.length === 0 || d.attributo !== "grapes"),
      composizioni,
    };
  } catch (errore) {
    console.error("[vino-collegato] lettura non riuscita:", codiceErrore(errore));
    return null;
  }
}
