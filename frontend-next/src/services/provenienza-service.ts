/**
 * WI-EXECUTION-11 / A.6 — completare Paese e Regione di un vino già in Cantina, prima di venderlo.
 *
 * Una sola porta, `cellar_vino_provenienza_completa`, che distingue il dato condiviso dal dato personale: il creatore
 * della scheda la completa; chiunque altro conserva la propria indicazione come nota privata e la scheda non cambia. Qui
 * si traduce la risposta; l'autorità è il database (nessun controllo del client è una difesa).
 */

import { codiceErrore } from "@/lib/errore-per-log";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Result } from "./types";

export const STATI_PROVENIENZA = ["coincide", "dichiarata", "in_conflitto"] as const;
export type StatoProvenienza = (typeof STATI_PROVENIENZA)[number];

const ERRORE = "Non è stato possibile salvare la provenienza. Riprova.";
const CODICI_LEGGIBILI = new Set(["P0001"]);

export function creaProvenienzaService(client: SupabaseClient | null) {
  return {
    async completa(wineSlug: string, paese: string, regione: string): Promise<Result<StatoProvenienza>> {
      if (!client) return { ok: false, error: ERRORE };
      const { data, error } = await client.rpc("cellar_vino_provenienza_completa", {
        p_wine_slug: wineSlug,
        p_paese: paese,
        p_regione: regione,
      });
      if (error) {
        console.error("[Provenienza] completamento fallito:", codiceErrore(error));
        return {
          ok: false,
          error: error.code && CODICI_LEGGIBILI.has(error.code) && error.message ? error.message : ERRORE,
        };
      }
      const stato = (data as { stato?: unknown } | null)?.stato;
      if (!STATI_PROVENIENZA.includes(stato as StatoProvenienza)) {
        console.error("[Provenienza] risposta malformata");
        return { ok: false, error: ERRORE };
      }
      return { ok: true, data: stato as StatoProvenienza };
    },
  };
}

/** Il messaggio dopo il salvataggio: dice che cosa è cambiato e che cosa no. */
export function messaggioProvenienza(stato: StatoProvenienza): string {
  switch (stato) {
    case "coincide":
      return "Provenienza salvata: ora puoi mettere in vendita la bottiglia.";
    case "dichiarata":
      return "Salvata come tua nota personale. La scheda condivisa non ha ancora una provenienza e non è cambiata: per vendere serve che la completi chi l'ha creata o la curatela.";
    case "in_conflitto":
      return "Salvata come tua nota personale. La scheda condivisa riporta un'altra provenienza e non è cambiata.";
  }
}
