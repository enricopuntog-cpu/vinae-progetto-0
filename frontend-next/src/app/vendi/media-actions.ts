"use server";

import { AGGIORNA_MEDIA, eBucketPubblico, type BucketMediaPubblici } from "@/lib/images/media-pubblici";
import { mediaFallita, rimuoviMediaPubblici, utenteMedia } from "@/lib/images/media-pubblici-server";
import type { Result } from "@/services/types";

// Mantiene leggibile l'errore per i bundle FIX-01 già in cache.
export async function firmaIngressoMedia(): Promise<Result<never>> {
  return { ok: false, error: AGGIORNA_MEDIA };
}

export async function confermaIngressoMedia(): Promise<Result<never>> {
  return { ok: false, error: AGGIORNA_MEDIA };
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

