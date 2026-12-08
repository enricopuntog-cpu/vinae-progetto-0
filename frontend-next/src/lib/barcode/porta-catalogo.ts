/**
 * WI-EXECUTION-12 / F — l'adattatore REALE della porta dei codici a barre: legge il catalogo canonico unico attraverso
 * `public.vini_per_codice`, l'unica porta pubblica sui GTIN.
 *
 * Che cosa NON fa, di proposito:
 * - non interroga servizi esterni né lo staging (`catalog.*` non è raggiungibile dal client: la porta è una funzione del
 *   database che rispetta l'interruttore della proiezione, la fonte autorizzata, l'associazione attiva e la visibilità
 *   dell'identità);
 * - non inventa nulla: una riga senza produttore, nome o identificativo viene scartata, mai completata a caso;
 * - non tratta il codice come chiave univoca di un'annata: restituisce TUTTE le associazioni attive e lascia la scelta
 *   all'utente (vedi `risolviCodice`).
 * - un errore, il limite di frequenza o una sessione assente NON diventano un risultato: la porta risponde `ok: false` e
 *   l'utente prosegue a mano o con l'etichetta.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import type { CandidatoCodice, EntitaCodice, EsitoPorta, PortaCodici } from "@/lib/barcode/lookup";

export const FUNZIONE_CODICI = "vini_per_codice";

export type ClienteRpcCodici = Pick<SupabaseClient, "rpc">;

const ENTITA: ReadonlyArray<EntitaCodice> = ["vino", "annata", "formato", "prodotto_commerciale", "confezione"];

const testo = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const interoOnull = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) ? v : null);

/** 750 → «0,75 L», 1500 → «1,5 L», 3000 → «3 L»: lo stesso formato delle bottiglie della Cantina. */
export const formatoDaMl = (ml: number | null): string | null => {
  if (ml === null || ml <= 0) return null;
  if (ml === 187 || ml === 188) return "0,1875 L"; // il quarto di bottiglia (piccolo) ha 187,5 ml: le due approssimazioni
  return `${String(ml / 1000).replace(".", ",")} L`;
};

/** Una riga della RPC → candidato; `null` se manca l'identità. L'annata e il formato restano quelli dichiarati nel database. */
export const candidatoDaRigaCodice = (riga: unknown): (CandidatoCodice & { vinoId: string }) | null => {
  if (typeof riga !== "object" || riga === null) return null;
  const r = riga as Record<string, unknown>;
  const id = typeof r.identificativo === "number" || typeof r.identificativo === "string" ? String(r.identificativo) : "";
  const vinoId = testo(r.vino_id);
  const produttore = testo(r.produttore);
  const nome = testo(r.nome);
  const entita = ENTITA.find((e) => e === r.entita);
  if (!id || !vinoId || !produttore || !nome || !entita) return null;
  return {
    id,
    vinoId,
    entita,
    // Solo «verificato» (confermata da un curatore) è verificata; ogni altro valore è «dichiarato».
    affidabilita: r.affidabilita === "verificato" ? "verificato" : "dichiarato",
    produttore,
    nome,
    annata: interoOnull(r.annata),
    formato: formatoDaMl(interoOnull(r.volume_ml)),
    bottigliePerConfezione: entita === "confezione" ? interoOnull(r.bottiglie_per_confezione) : null,
  };
};

export const creaPortaCatalogo = (client: ClienteRpcCodici): PortaCodici => ({
  async cercaPerChiave(chiave14: string): Promise<EsitoPorta> {
    try {
      const { data, error } = await client.rpc(FUNZIONE_CODICI, { p_codice: chiave14 });
      if (error) return { ok: false, error: "ricerca_non_disponibile" };
      const righe = Array.isArray(data) ? data : [];
      return { ok: true, data: righe.map(candidatoDaRigaCodice).filter((c): c is NonNullable<typeof c> => c !== null) };
    } catch {
      return { ok: false, error: "ricerca_non_disponibile" };
    }
  },
});
