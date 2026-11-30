// WI-020 — il revisore guarda la fotografia consensata. Stessa catena dell'analisi (`conFotoAutorizzata`): decide il
// database con la sua sessione. Al browser arriva solo una copia ridisegnata dai pixel, senza metadati, non
// memorizzabile, con l'impronta dell'originale consensato. La visione si registra DOPO lo scarico e PRIMA della
// consegna: se nel frattempo il consenso è stato ritirato, l'immagine non esce.

import type { SupabaseClient } from "@supabase/supabase-js";
import { copiaPerRevisore, scaricaFotoVerificata, type FotoDaAnalizzare } from "./pipeline-server";
import {
  conFotoAutorizzata,
  dipendenzeFotoReali,
  rispostaFoto,
  scaricaDalCantina,
  type DipendenzeFoto,
} from "./richiesta-analisi";

export type RisultatoVisione =
  | { stato: "ok"; immagine: Buffer; sha256: string }
  | { stato: "non_piu_valida" | "acquisizione_disattivata" | "file_rifiutato" | "registrazione_non_riuscita" };

export type DipendenzeVisione = DipendenzeFoto & {
  mostra: (foto: FotoDaAnalizzare, servizio: SupabaseClient) => Promise<RisultatoVisione>;
};

export async function visioneReale(foto: FotoDaAnalizzare, servizio: SupabaseClient): Promise<RisultatoVisione> {
  const verificata = await scaricaFotoVerificata(foto, scaricaDalCantina(servizio));
  if (verificata.stato !== "ok") return { stato: verificata.stato };
  const immagine = await copiaPerRevisore(verificata.byte, verificata.formato);
  if (!immagine) return { stato: "file_rifiutato" };
  const { data, error } = await servizio.rpc("autenticita_foto_visione_registra", {
    p_foto: foto.foto_id, p_sha256: verificata.sha256, p_revisore: foto.revisore,
  });
  if (error) return { stato: "registrazione_non_riuscita" };
  if (data !== "registrata") return { stato: "non_piu_valida" };
  return { stato: "ok", immagine, sha256: verificata.sha256 };
}

const dipendenzeReali = (): DipendenzeVisione => ({ ...dipendenzeFotoReali(), mostra: visioneReale });

export async function gestisciRichiestaVisione(
  request: Request,
  deps: DipendenzeVisione = dipendenzeReali(),
): Promise<Response> {
  return conFotoAutorizzata(request, deps, async (foto, servizio) => {
    const r = await deps.mostra(foto, servizio);
    if (r.stato !== "ok") {
      return rispostaFoto(r.stato === "registrazione_non_riuscita" ? 503 : 409, { stato: r.stato });
    }
    return new Response(new Uint8Array(r.immagine), {
      status: 200,
      headers: {
        "Content-Type": "image/jpeg",
        "Content-Disposition": "inline; filename=foto-pratica.jpg",
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "X-Vinea-Sha256": r.sha256,
      },
    });
  });
}
