// WI-020 — gestore della richiesta di analisi di una foto di pratica. Il browser indica solo la pratica: chi può
// chiedere, se la funzione è accesa, quale oggetto analizzare e se il consenso è vivo lo decide il database con la
// sessione del revisore. La chiave di servizio serve soltanto a scaricare quell'oggetto e a registrare le evidenze,
// che il database ricontrolla. Il chiamante non riceve percorsi, byte o testo letto.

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
const MAX_CORPO = 200;
const ATTESA_CORPO_MS = 5_000;
const BUCKET_FOTO_PRIVATE = "cantina";

export type DipendenzeRichiesta = {
  origineConsentita: (request: Request) => boolean;
  sessione: () => Promise<SupabaseClient | null>;
  servizio: () => SupabaseClient | null;
  analizza: (foto: FotoDaAnalizzare, servizio: SupabaseClient) => Promise<RisultatoAnalisi>;
};

const dipendenzeReali = (): DipendenzeRichiesta => ({
  origineConsentita: (request) => origineMediaConsentita(request),
  sessione: () => getSupabaseServerClient(),
  servizio: () => clientMediaPubblici(),
  analizza: (foto, servizio) => analizzaFotoPratica(foto, dipendenzeAnalisi(servizio)),
});

export function dipendenzeAnalisi(servizio: SupabaseClient): DipendenzeAnalisi {
  return {
    scarica: async (percorso) => {
      const { data, error } = await servizio.storage.from(BUCKET_FOTO_PRIVATE).download(percorso);
      if (error || !data) return null;
      return new Uint8Array(await data.arrayBuffer());
    },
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

const risposta = (status: number, corpo: Record<string, unknown>) =>
  Response.json(corpo, { status, headers: { "Cache-Control": "no-store" } });

/** Una decodifica con OCR alla volta per istanza: il lavoro è pesante e lo chiede una persona. */
let occupata = false;

export async function gestisciRichiestaAnalisi(
  request: Request,
  deps: DipendenzeRichiesta = dipendenzeReali(),
): Promise<Response> {
  if (!deps.origineConsentita(request)) return risposta(403, { stato: "origine_non_ammessa" });
  let richiestaId: unknown;
  try {
    // lettura a flusso con tetto in byte: un corpo grande si interrompe, prima di sessione e database
    const ricevuto = await riceviMediaPubblico(
      request.body, "application/json", MAX_CORPO, null, AbortSignal.timeout(ATTESA_CORPO_MS));
    if (!ricevuto.file) return risposta(400, { stato: "richiesta_non_valida" });
    const corpo = JSON.parse(await ricevuto.file.text()) as Record<string, unknown>;
    if (Object.keys(corpo).join() !== "richiestaId") return risposta(400, { stato: "richiesta_non_valida" });
    richiestaId = corpo.richiestaId;
  } catch {
    return risposta(400, { stato: "richiesta_non_valida" });
  }
  if (typeof richiestaId !== "string" || !UUID.test(richiestaId)) return risposta(400, { stato: "richiesta_non_valida" });

  try {
    const sessione = await deps.sessione();
    if (!sessione || !(await sessione.auth.getUser()).data.user) return risposta(401, { stato: "accesso_richiesto" });
    const porta = await sessione.rpc("azienda_admin_autenticita_foto", { p_richiesta: richiestaId });
    if (porta.error?.code === "42501") return risposta(403, { stato: "non_autorizzato" });
    if (porta.error?.code === "P0001") return risposta(409, { stato: "non_attiva" });
    if (porta.error) return risposta(503, { stato: "non_disponibile" });
    if (!porta.data) return risposta(409, { stato: "foto_non_disponibile" });
    const servizio = deps.servizio();
    if (!servizio) return risposta(503, { stato: "non_disponibile" });
    if (occupata) return risposta(429, { stato: "analisi_in_corso" });
    occupata = true;
    try {
      const riferimento = porta.data as Omit<FotoDaAnalizzare, "percorso">;
      // il percorso comincia con l'identificativo del proprietario: lo legge solo il server, per questa foto
      const percorso = await servizio.rpc("autenticita_foto_percorso", { p_foto: riferimento.foto_id });
      if (percorso.error) return risposta(503, { stato: "non_disponibile" });
      if (typeof percorso.data !== "string") return risposta(409, { stato: "foto_non_disponibile" });
      const r = await deps.analizza({ ...riferimento, percorso: percorso.data }, servizio);
      if (r.stato === "registrata" || r.stato === "gia_registrata") {
        return risposta(200, { stato: r.stato, sha256: r.sha256, esito: r.esito });
      }
      const status = r.stato === "ocr_non_disponibile" || r.stato === "registrazione_non_riuscita" ? 503 : 409;
      return risposta(status, { ...r });
    } finally {
      occupata = false;
    }
  } catch (errore) {
    console.error("[autenticita] analisi non riuscita:", codiceErrore(errore));
    return risposta(503, { stato: "non_disponibile" });
  }
}
