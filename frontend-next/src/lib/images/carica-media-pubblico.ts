import type { SupabaseClient } from "@supabase/supabase-js";
import { confermaIngressoMedia, firmaIngressoMedia } from "@/app/vendi/media-actions";
import type { BucketMediaPubblici } from "@/lib/images/media-pubblici-server";
import type { Result } from "@/services/types";

export async function caricaMediaPubblico(
  client: SupabaseClient, bucket: BucketMediaPubblici, file: Blob, partner: string | null = null,
): Promise<Result<string>> {
  const richiesta = crypto.randomUUID();
  const firma = await firmaIngressoMedia(bucket, partner, richiesta, file.type, file.size);
  if (!firma.ok) return firma;
  if (!firma.data.origine) return { ok: true, data: firma.data.percorso };
  const { bucket: ingresso, percorso, token } = firma.data.origine;
  await client.storage.from(ingresso).uploadToSignedUrl(percorso, token, file, { contentType: file.type });
  // Anche se la risposta dell'upload si perde, decide il server osservando
  // l'oggetto privato. Nessun percorso pubblico è consegnato prima dell'esito.
  return confermaIngressoMedia(bucket, firma.data.percorso);
}

