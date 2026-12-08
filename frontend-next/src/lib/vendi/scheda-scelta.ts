// WI-020 — la scheda del catalogo scelta mentre si aggiunge una bottiglia. Prima di WI-020 il codice si perdeva dopo
// aver copiato i testi nel modulo. Ora accompagna la bottiglia in due modi, entrambi già previsti dai contratti:
//   - scelta PERSONALE (`cellar_catalogo_scegli`): privata, reversibile, non è il collegamento verificato;
//   - proposta con consenso: il codice LWIN-7 arriva al curatore come candidata. Il collegamento lo decide lui.
// La scelta vale solo finché produttore e nome restano quelli della scheda: nessun abbinamento per somiglianza.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { CandidatoVino } from "@/lib/vendi/foto-etichetta/candidati";
import { scegliSchedaCatalogo } from "@/lib/cantina/selezione-catalogo";
import { codiceErrore } from "@/lib/errore-per-log";
import type { CandidatoCodice } from "@/lib/barcode/lookup";
import { eCodiceScheda, UUID_SCHEDA } from "@/lib/wine-intelligence/codice-scheda";

/** Da quale percorso dell'identificazione è arrivata la scelta: serve a dirlo all'utente, non cambia il codice. */
export type OrigineScheda = "ricerca" | "etichetta" | "codice_barre";

export type SchedaScelta = { codice: string; produttore: string; nome: string; origine?: OrigineScheda };

export function schedaDaCandidato(candidato: CandidatoVino | null, origine?: OrigineScheda): SchedaScelta | null {
  const codice = candidato?.canonico?.codice;
  return candidato && eCodiceScheda(codice)
    ? { codice, produttore: candidato.produttore, nome: candidato.nome, ...(origine ? { origine } : {}) }
    : null;
}

/**
 * WI-EXECUTION-14 — il candidato del codice a barre porta all'identità canonica per UUID (`vini_per_codice`), anche
 * senza LWIN. Senza un UUID valido non c'è collegamento: il codice a barre resta una precompilazione. L'affidabilità
 * dell'associazione (verificata o dichiarata) NON entra nella scelta: la scelta è personale e non la promuove.
 */
export function schedaDaCodice(candidato: CandidatoCodice): SchedaScelta | null {
  const codice = candidato.vinoId;
  return typeof codice === "string" && UUID_SCHEDA.test(codice)
    ? { codice, produttore: candidato.produttore, nome: candidato.nome, origine: "codice_barre" }
    : null;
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

/** La scelta fatta e poi lasciata cadere perché produttore o nome sono cambiati: serve a dirlo, mai a ripristinarla da sola. */
export function schedaDecaduta(
  scheda: SchedaScelta | null,
  correnti: { produttore: string; nome: string },
): SchedaScelta | null {
  return scheda && !schedaAncoraValida(scheda, correnti) ? scheda : null;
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
