// WI-008 — lettura della scheda autonoma di un vino del catalogo canonico.
//
// Passa dalla porta `vini_canonici_scheda` (WI-020), che usa la ricerca canonica per codice: valgono le sue regole —
// sessione, interruttore della proiezione, fonte autorizzata, vino pubblicato o promosso, Combined risolto, limite per
// utente consumato una sola volta. Nessuna seconda regola di visibilità e nessuna lettura di `catalog.*`.

import type { SupabaseClient } from "@supabase/supabase-js";
import { codiceErrore } from "@/lib/errore-per-log";
import { eCodiceScheda, LWIN7, UUID_SCHEDA } from "./codice-scheda";
import { leggiDatiDocumentati, type DatoDocumentato } from "./dati-documentati";
import { leggiComposizioniVitigni, type ComposizioneVitigni } from "./composizione-vitigni";

/** Un annuncio attivo di un vino collegato a questa scheda da un collegamento rivisto: prezzo RICHIESTO. */
export type AnnuncioCollegato = { slug: string; prezzoCents: number; annata: number | null; formato: string | null };

export type SchedaCanonica = {
  /** Codice con cui la scheda si richiama: LWIN-7 se esiste, altrimenti l'UUID del vino canonico. */
  codice: string;
  vinoId: string | null;
  /** `null` per un'identità nativa Vinea (WI-011): il codice non viene inventato. */
  lwin7: string | null;
  produttore: string;
  nome: string;
  paese: string | null;
  territorio: string | null;
  territorioTipo: string | null;
  denominazione: string | null;
  tipo: string | null;
  colore: string | null;
  fonteNome: string | null;
  licenza: string | null;
  attribuzione: string | null;
  /** Annate note del vino; `null` = non millesimato. */
  annate: (number | null)[];
  datiDocumentati: DatoDocumentato[];
  /** Composizione dei vitigni documentata da una fonte, per vino e per annata (WI-EXECUTION-19). */
  composizioni: ComposizioneVitigni[];
  annunci: AnnuncioCollegato[];
};

export type EsitoScheda =
  | { stato: "trovata"; scheda: SchedaCanonica }
  /** Non esiste, non è pubblica o il catalogo è spento: la pagina non distingue. */
  | { stato: "assente" }
  | { stato: "accesso" }
  | { stato: "non_disponibile" };

const testo = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const elenco = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === "object") : [];

const leggiAnnate = (v: unknown): (number | null)[] =>
  elenco(v).flatMap((a) => (Number.isInteger(a.anno) ? [a.anno as number] : a.non_millesimato === true ? [null] : []));

/** La scheda ne mostra i primi; il filtro del mercato usa l'elenco intero, che la porta limita a 60. */
export const ANNUNCI_IN_SCHEDA = 12;
const MAX_ANNUNCI = 60;

const leggiAnnunci = (v: unknown): AnnuncioCollegato[] =>
  elenco(v).slice(0, MAX_ANNUNCI).flatMap((a) => {
    const slug = testo(a.slug);
    if (!slug || !/^[a-z0-9][a-z0-9-]{0,150}$/i.test(slug) || !Number.isInteger(a.prezzo_cents) || (a.prezzo_cents as number) < 0) {
      return [];
    }
    return [{ slug, prezzoCents: a.prezzo_cents as number, formato: testo(a.formato),
      annata: Number.isInteger(a.annata) ? (a.annata as number) : null }];
  });

export async function leggiSchedaCanonica(client: SupabaseClient | null, codice: string): Promise<EsitoScheda> {
  if (!eCodiceScheda(codice)) return { stato: "assente" };
  if (!client) return { stato: "non_disponibile" };
  try {
    const { data: sessione } = await client.auth.getUser();
    if (!sessione.user) return { stato: "accesso" };
    const { data, error } = await client.rpc("vini_canonici_scheda", { p_codice: codice });
    // porta non ancora distribuita (finestra fra frontend e migration): come a catalogo spento, non un guasto
    if (error?.code === "PGRST202") return { stato: "assente" };
    if (error) return { stato: "non_disponibile" };
    if (data === null) return { stato: "assente" };
    const risposta = data as Record<string, unknown>;
    const r = risposta.vino as Record<string, unknown> | undefined;
    const lwin7 = testo(r?.lwin7);
    const produttore = testo(r?.produttore);
    const nome = testo(r?.nome);
    const vinoId = testo(r?.vino_id);
    const codiceScheda = lwin7 ?? (vinoId && UUID_SCHEDA.test(vinoId) ? vinoId : null);
    if (!r || (lwin7 && !LWIN7.test(lwin7)) || !codiceScheda || !produttore || !nome) {
      return { stato: "assente" };
    }
    const composizioni = leggiComposizioniVitigni(risposta.vitigni);
    // la composizione strutturata dice già i vitigni, con fonte e livello: l'elenco generico non li ripete
    const datiDocumentati = leggiDatiDocumentati(risposta.dati_documentati).filter((d) => composizioni.length === 0 || d.attributo !== "grapes");
    return {
      stato: "trovata",
      scheda: {
        codice: codiceScheda,
        vinoId,
        lwin7,
        produttore,
        nome,
        paese: testo(r.paese),
        territorio: testo(r.territorio),
        territorioTipo: testo(r.territorio_tipo),
        denominazione: testo(r.denominazione),
        tipo: testo(r.tipo),
        colore: testo(r.colore),
        fonteNome: testo(r.fonte_nome),
        licenza: testo(r.fonte_licenza),
        attribuzione: testo(r.attribuzione),
        annate: leggiAnnate(risposta.annate),
        datiDocumentati,
        composizioni,
        annunci: leggiAnnunci(risposta.annunci),
      },
    };
  } catch (errore) {
    console.error("[scheda-catalogo] lettura non riuscita:", codiceErrore(errore));
    return { stato: "non_disponibile" };
  }
}
