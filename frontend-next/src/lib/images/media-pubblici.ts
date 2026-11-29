export type BucketMediaPubblici = "annunci" | "partner-vetrine";

export const MAX_RICEZIONE_ANNUNCI = 4 * 1024 * 1024;
export const MAX_BYTE_PARTNER = 2 * 1024 * 1024;
export const ERRORE_MEDIA = "Il caricamento non è disponibile. Riprova o aggiorna la pagina.";
export const AGGIORNA_MEDIA = "Aggiorna la pagina per caricare fotografie pubbliche.";

const FORMATI_ANNUNCI = new Set(["image/jpeg", "image/png", "image/webp", "image/avif"]);

export const eBucketPubblico = (bucket: string): bucket is BucketMediaPubblici =>
  bucket === "annunci" || bucket === "partner-vetrine";

export function formatoMediaPubblico(bucket: BucketMediaPubblici, mime: string): boolean {
  return bucket === "annunci" ? FORMATI_ANNUNCI.has(mime) : mime === "image/webp";
}
