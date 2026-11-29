import { after } from "next/server";
import { eUuidValido } from "@/lib/listing/foto-riusabile";
import {
  ERRORE_MEDIA, MAX_BYTE_PARTNER, MAX_RICEZIONE_ANNUNCI, eBucketPubblico, formatoMediaPubblico,
} from "@/lib/images/media-pubblici";
import { prenotaMediaPubblico, pubblicaMedia, rimuoviMediaPubblici, utenteMedia } from "@/lib/images/media-pubblici-server";
import { origineMediaConsentita, riceviMediaPubblico } from "@/lib/images/ricevi-media-pubblico";
import type { Result } from "@/services/types";

export const runtime = "nodejs";

function risposta(esito: Result<string>, status: number): Response {
  return Response.json(esito, { status, headers: { "Cache-Control": "no-store" } });
}

const errore = (status: number, testo: string) => risposta({ ok: false, error: testo }, status);

export async function POST(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (!origineMediaConsentita(request)) {
    return errore(403, "Caricamento non autorizzato.");
  }

  const bucket = url.searchParams.get("bucket") ?? "";
  const richiesta = url.searchParams.get("richiesta") ?? "";
  const partner = url.searchParams.get("partner");
  const mime = request.headers.get("content-type") ?? "";
  if (!eBucketPubblico(bucket) || !eUuidValido(richiesta) ||
      (bucket === "partner-vetrine" ? !partner || !eUuidValido(partner) : partner !== null)) {
    return errore(400, "Parametri del caricamento non validi.");
  }
  if (!formatoMediaPubblico(bucket, mime) || request.headers.has("content-encoding")) {
    return errore(415, "Formato della fotografia non supportato.");
  }
  const tetto = bucket === "annunci" ? MAX_RICEZIONE_ANNUNCI : MAX_BYTE_PARTNER;
  const lunghezza = request.headers.get("content-length");
  const dichiarati = lunghezza === null ? null : Number(lunghezza);
  if (!request.body || (dichiarati !== null && (!Number.isSafeInteger(dichiarati) || dichiarati < 1))) {
    return errore(400, "Corpo del caricamento non valido.");
  }
  const troppoGrande = "La fotografia supera la dimensione consentita.";
  if (dichiarati !== null && dichiarati > tetto) return errore(413, troppoGrande);

  const attesaAuth = AbortSignal.any([request.signal, AbortSignal.timeout(5_000)]);
  const contesto = await utenteMedia(attesaAuth);
  if (request.signal.aborted) return errore(408, "Caricamento interrotto. Riprova.");
  if (attesaAuth.aborted) return errore(503, ERRORE_MEDIA);
  if (!contesto) return errore(401, "Devi accedere per caricare una fotografia.");
  if (!contesto.client) return errore(503, ERRORE_MEDIA);
  const { client, uid } = contesto;
  const prenotazione = await prenotaMediaPubblico(client, uid, bucket, partner, richiesta, mime);
  after(async () => {
    if (!await rimuoviMediaPubblici(client, uid, bucket, null)) {
      console.warn("[media-pubblici] pulizia a lotti da riconciliare");
    }
  });
  if (!prenotazione.ok) return risposta(prenotazione, 409);
  const { percorso, pubblicato } = prenotazione.data;
  if (pubblicato) return risposta({ ok: true, data: percorso }, 200);

  let statusRicezione: number = 200;
  const esito = await pubblicaMedia(client, uid, bucket, percorso, async () => {
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]);
    const ricevuta = await riceviMediaPubblico(request.body, mime, tetto, dichiarati, signal);
    statusRicezione = ricevuta.status;
    return ricevuta.file;
  }, request.signal);
  if (statusRicezione === 413) return errore(413, troppoGrande);
  if (statusRicezione === 408 || request.signal.aborted) return errore(408, "Caricamento interrotto. Riprova.");
  if (statusRicezione === 400) return errore(400, "Caricamento incompleto. Seleziona di nuovo il file.");
  return risposta(esito, esito.ok ? 200 : 422);
}
