// WI-020 — gestore della richiesta di analisi di una foto di pratica. Il browser indica solo la pratica: chi può
// chiedere, se la funzione è accesa, quale oggetto leggere e se il consenso è vivo lo decide il database con la
// sessione del revisore. La chiave di servizio serve soltanto a scaricare quell'oggetto e a registrare ciò che il
// database ricontrolla. Il chiamante non riceve percorsi o testo letto.
//
// `conFotoAutorizzata` è la catena comune: la usano l'analisi e la visione (`richiesta-visione.ts`).

import type { SupabaseClient } from "@supabase/supabase-js";
import { codiceErrore } from "@/lib/errore-per-log";
import { origineMediaConsentita, riceviMediaPubblico } from "@/lib/images/ricevi-media-pubblico";
import { clientMediaPubblici } from "@/lib/images/media-pubblici-server";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import {
  analizzaFotoPratica,
  motoreOcrServer,
  type DipendenzeAnalisi,
  type FotoDaAnalizzare,
  type RisultatoAnalisi,
} from "./pipeline-server";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IMPRONTA = /^[0-9a-f]{64}$/;
const MAX_CORPO = 200;
const ATTESA_CORPO_MS = 5_000;
const BUCKET_FOTO_PRIVATE = "cantina";

export type DipendenzeFoto = {
  origineConsentita: (request: Request) => boolean;
  sessione: () => Promise<SupabaseClient | null>;
  servizio: () => SupabaseClient | null;
};

export type DipendenzeRichiesta = DipendenzeFoto & {
  analizza: (foto: FotoDaAnalizzare, servizio: SupabaseClient) => Promise<RisultatoAnalisi>;
};

export const dipendenzeFotoReali = (): DipendenzeFoto => ({
  origineConsentita: (request) => origineMediaConsentita(request),
  sessione: () => getSupabaseServerClient(),
  servizio: () => clientMediaPubblici(),
});

const dipendenzeReali = (): DipendenzeRichiesta => ({
  ...dipendenzeFotoReali(),
  analizza: (foto, servizio) => analizzaFotoPratica(foto, dipendenzeAnalisi(servizio)),
});

export function scaricaDalCantina(servizio: SupabaseClient): DipendenzeAnalisi["scarica"] {
  return async (percorso) => {
    const { data, error } = await servizio.storage.from(BUCKET_FOTO_PRIVATE).download(percorso);
    if (error || !data) return null;
    return new Uint8Array(await data.arrayBuffer());
  };
}

export function dipendenzeAnalisi(servizio: SupabaseClient): DipendenzeAnalisi {
  return {
    scarica: scaricaDalCantina(servizio),
    registra: async (r) => {
      const { data, error } = await servizio.rpc("autenticita_evidenza_registra", {
        p_foto: r.foto_id, p_sha256: r.sha256, p_byte: r.byte, p_motore: r.motore, p_esito: r.esito, p_revisore: r.revisore,
      });
      if (error || typeof data !== "string") throw new Error("registrazione non riuscita");
      return data;
    },
    motore: motoreOcrServer(),
  };
}

export const rispostaFoto = (status: number, corpo: Record<string, unknown>) =>
  Response.json(corpo, { status, headers: { "Cache-Control": "no-store" } });

/** Decodifiche e OCR sono pesanti e le chiede una persona: una alla volta per istanza, qualunque sia la porta. */
let occupata = false;

export async function conFotoAutorizzata(
  request: Request,
  deps: DipendenzeFoto,
  usa: (foto: FotoDaAnalizzare, servizio: SupabaseClient) => Promise<Response>,
): Promise<Response> {
  if (!deps.origineConsentita(request)) return rispostaFoto(403, { stato: "origine_non_ammessa" });
  let richiestaId: unknown;
  try {
    // lettura a flusso con tetto in byte: un corpo grande si interrompe, prima di sessione e database
    const ricevuto = await riceviMediaPubblico(
      request.body, "application/json", MAX_CORPO, null, AbortSignal.timeout(ATTESA_CORPO_MS));
    if (!ricevuto.file) return rispostaFoto(400, { stato: "richiesta_non_valida" });
    const corpo = JSON.parse(await ricevuto.file.text()) as Record<string, unknown>;
    if (Object.keys(corpo).join() !== "richiestaId") return rispostaFoto(400, { stato: "richiesta_non_valida" });
    richiestaId = corpo.richiestaId;
  } catch {
    return rispostaFoto(400, { stato: "richiesta_non_valida" });
  }
  if (typeof richiestaId !== "string" || !UUID.test(richiestaId)) {
    return rispostaFoto(400, { stato: "richiesta_non_valida" });
  }

  try {
    const sessione = await deps.sessione();
    if (!sessione || !(await sessione.auth.getUser()).data.user) return rispostaFoto(401, { stato: "accesso_richiesto" });
    const porta = await sessione.rpc("azienda_admin_autenticita_foto", { p_richiesta: richiestaId });
    if (porta.error?.code === "42501") return rispostaFoto(403, { stato: "non_autorizzato" });
    if (porta.error?.code === "P0001") return rispostaFoto(409, { stato: "non_attiva" });
    if (porta.error) return rispostaFoto(503, { stato: "non_disponibile" });
    if (!porta.data) return rispostaFoto(409, { stato: "foto_non_disponibile" });
    const servizio = deps.servizio();
    if (!servizio) return rispostaFoto(503, { stato: "non_disponibile" });
    if (occupata) return rispostaFoto(429, { stato: "analisi_in_corso" });
    occupata = true;
    try {
      const foto = porta.data as Omit<FotoDaAnalizzare, "percorso" | "sha256_consenso">;
      // il percorso comincia con l'identificativo del proprietario: lo legge solo il server, per questa foto
      const letto = await servizio.rpc("autenticita_foto_riferimento", { p_foto: foto.foto_id });
      if (letto.error) return rispostaFoto(503, { stato: "non_disponibile" });
      const riferimento = letto.data as { percorso?: unknown; sha256?: unknown } | null;
      if (typeof riferimento?.percorso !== "string" || typeof riferimento.sha256 !== "string"
          || !IMPRONTA.test(riferimento.sha256)) {
        return rispostaFoto(409, { stato: "foto_non_disponibile" });
      }
      return await usa({ ...foto, percorso: riferimento.percorso, sha256_consenso: riferimento.sha256 }, servizio);
    } finally {
      occupata = false;
    }
  } catch (errore) {
    console.error("[autenticita] richiesta sulla foto non riuscita:", codiceErrore(errore));
    return rispostaFoto(503, { stato: "non_disponibile" });
  }
}

export async function gestisciRichiestaAnalisi(
  request: Request,
  deps: DipendenzeRichiesta = dipendenzeReali(),
): Promise<Response> {
  return conFotoAutorizzata(request, deps, async (foto, servizio) => {
    const r = await deps.analizza(foto, servizio);
    if (r.stato === "registrata" || r.stato === "gia_registrata") {
      return rispostaFoto(200, { stato: r.stato, sha256: r.sha256, esito: r.esito });
    }
    const status = r.stato === "ocr_non_disponibile" || r.stato === "registrazione_non_riuscita" ? 503 : 409;
    return rispostaFoto(status, { ...r });
  });
}
