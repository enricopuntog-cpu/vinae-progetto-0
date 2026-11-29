"use server";

import { eUuidValido } from "@/lib/listing/foto-riusabile";
import {
  BUCKET_INGRESSO, clientMediaPubblici, mediaFallita, prenotaMediaPubblico,
  pubblicaMedia, rimuoviMediaPubblici, supportaMedia, type BucketMediaPubblici,
} from "@/lib/images/media-pubblici-server";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import type { Result } from "@/services/types";

type Prenotazione = {
  percorso: string;
  origine: { bucket: string; percorso: string; token: string } | null;
};

const eBucketPubblico = (bucket: string): bucket is BucketMediaPubblici =>
  bucket === "annunci" || bucket === "partner-vetrine";

async function utenteMedia() {
  const sessione = await getSupabaseServerClient();
  const utente = sessione ? (await sessione.auth.getUser()).data.user : null;
  return utente ? { uid: utente.id, client: clientMediaPubblici() } : null;
}

export async function firmaIngressoMedia(
  bucket: BucketMediaPubblici, partner: string | null, richiesta: string,
  mime: string, dimensione: number,
): Promise<Result<Prenotazione>> {
  if (!eBucketPubblico(bucket) || !eUuidValido(richiesta) ||
      (bucket === "partner-vetrine" ? !partner || !eUuidValido(partner) : partner !== null) ||
      !supportaMedia(bucket, mime, dimensione)) {
    return { ok: false, error: "Formato o dimensione della fotografia non supportati." };
  }
  const contesto = await utenteMedia();
  if (!contesto?.client) return mediaFallita(null);
  const { client, uid } = contesto;
  const prenotazione = await prenotaMediaPubblico(client, uid, bucket, partner, richiesta, mime, true);
  if (!prenotazione.ok) return prenotazione;
  const { percorso, pubblicato } = prenotazione.data;
  if (pubblicato) return { ok: true, data: { percorso, origine: null } };
  const origine = `${bucket}/${percorso}`;
  const { data, error } = await client.storage.from(BUCKET_INGRESSO).createSignedUploadUrl(origine);
  if (error || !data) return mediaFallita(error);
  return { ok: true, data: { percorso, origine: { bucket: BUCKET_INGRESSO, percorso: origine, token: data.token } } };
}

export async function confermaIngressoMedia(bucket: BucketMediaPubblici, percorso: string): Promise<Result<string>> {
  if (!eBucketPubblico(bucket) || typeof percorso !== "string" || percorso.length > 160) return mediaFallita(null);
  const contesto = await utenteMedia();
  if (!contesto?.client) return mediaFallita(null);
  return pubblicaMedia(contesto.client, contesto.uid, bucket, percorso);
}

export async function eliminaMediaPubblici(
  bucket: BucketMediaPubblici, percorsi: string[],
): Promise<Result<null>> {
  if (!eBucketPubblico(bucket) || !Array.isArray(percorsi) || percorsi.length > 12 ||
      percorsi.some((p) => typeof p !== "string" || p.length > 160)) return mediaFallita(null);
  if (percorsi.length === 0) return { ok: true, data: null };
  const contesto = await utenteMedia();
  if (!contesto?.client) return mediaFallita(null);
  return await rimuoviMediaPubblici(contesto.client, contesto.uid, bucket, percorsi)
    ? { ok: true, data: null } : mediaFallita(null);
}

