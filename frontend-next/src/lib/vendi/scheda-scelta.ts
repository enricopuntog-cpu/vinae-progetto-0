// WI-020 — la scheda del catalogo scelta mentre si aggiunge una bottiglia. Prima di WI-020 il codice si perdeva dopo
// aver copiato i testi nel modulo. Ora accompagna la bottiglia in due modi, entrambi già previsti dai contratti:
//   - scelta PERSONALE (`cellar_catalogo_scegli`): privata, reversibile, non è il collegamento verificato;
//   - proposta con consenso: il codice LWIN-7 arriva al curatore come candidata. Il collegamento lo decide lui.
// La scelta vale solo finché produttore e nome restano quelli della scheda: nessun abbinamento per somiglianza.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { CandidatoVino } from "@/lib/vendi/foto-etichetta/candidati";
import { scegliSchedaCatalogo } from "@/lib/cantina/selezione-catalogo";
import { codiceErrore } from "@/lib/errore-per-log";
import { eCodiceScheda } from "@/lib/wine-intelligence/codice-scheda";

export type SchedaScelta = { codice: string; produttore: string; nome: string };

export function schedaDaCandidato(candidato: CandidatoVino | null): SchedaScelta | null {
  const codice = candidato?.canonico?.codice;
  return candidato && eCodiceScheda(codice) ? { codice, produttore: candidato.produttore, nome: candidato.nome } : null;
}

const uguale = (a: string, b: string): boolean =>
  a.replace(/\s+/g, " ").trim().toLocaleLowerCase("it") === b.replace(/\s+/g, " ").trim().toLocaleLowerCase("it");

/** `null` appena il vino scritto nel modulo non è più quello della scheda. */
export function schedaAncoraValida(
  scheda: SchedaScelta | null,
  correnti: { produttore: string; nome: string },
): SchedaScelta | null {
  return scheda && uguale(scheda.produttore, correnti.produttore) && uguale(scheda.nome, correnti.nome) ? scheda : null;
}

/** Solo un LWIN-7 è un campo ammesso nella proposta: un identificativo nativo resta nella scelta personale. */
export const lwinDellaScheda = (scheda: SchedaScelta | null): string | null =>
  scheda && /^[0-9]{7}$/.test(scheda.codice) ? scheda.codice : null;

/** Salva la scelta personale sul vino appena creato. `false` non tocca la bottiglia, che è già in Cantina. */
export async function salvaSchedaDellaBottiglia(client: SupabaseClient, wineId: string, codice: string): Promise<boolean> {
  try {
    const vino = await client.from("wines").select("slug").eq("id", wineId).maybeSingle();
    const slug = (vino.data as { slug?: unknown } | null)?.slug;
    if (vino.error || typeof slug !== "string") return false;
    return (await scegliSchedaCatalogo(client, slug, codice)).ok;
  } catch (errore) {
    console.error("[vendi] scelta della scheda non salvata:", codiceErrore(errore));
    return false;
  }
}
