import {
  ERRORE_MEDIA, MAX_BYTE_PARTNER, MAX_RICEZIONE_ANNUNCI, formatoMediaPubblico,
  type BucketMediaPubblici,
} from "@/lib/images/media-pubblici";
import { dipendenzeBrowser } from "@/lib/partner/prepara-immagine-vetrina";
import type { Result } from "@/services/types";

async function adattaFotoAnnuncio(file: Blob): Promise<Blob | null> {
  const immagine = await dipendenzeBrowser.decodifica(new File([file], "foto", { type: file.type }));
  try {
    const { width, height } = immagine;
    if (width < 1 || height < 1 || Math.max(width, height) > 12_000 || width * height > 40_000_000) return null;
    const sorgente = { x: 0, y: 0, larghezza: width, altezza: height };
    // Safari non codifica WebP da canvas e restituisce PNG: per gli Annunci, che
    // accettano anche JPEG, si ripiega su quel formato.
    for (const tipo of ["image/webp", "image/jpeg"] as const) {
      for (const qualita of [0.92, 0.82, 0.72]) {
        const foto = await dipendenzeBrowser.codifica(immagine, {
          sorgente, larghezza: width, altezza: height, qualita, tipo,
        });
        if (foto.type !== tipo) break;
        if (foto.size > 0 && foto.size <= MAX_RICEZIONE_ANNUNCI) return foto;
      }
    }
    return null;
  } finally {
    immagine.close?.();
  }
}

export async function caricaMediaPubblico(
  bucket: BucketMediaPubblici, file: Blob, partner: string | null = null,
): Promise<Result<string>> {
  if (!formatoMediaPubblico(bucket, file.type) || !file.size) {
    return { ok: false, error: "Formato della fotografia non supportato." };
  }
  try {
    const foto = bucket === "annunci" && file.size > MAX_RICEZIONE_ANNUNCI && file.size <= 5 * 1024 * 1024
      ? await adattaFotoAnnuncio(file) : file;
    if (!foto || foto.size > (bucket === "annunci" ? MAX_RICEZIONE_ANNUNCI : MAX_BYTE_PARTNER)) {
      return { ok: false, error: "La fotografia supera la dimensione consentita. Scegli un file più leggero." };
    }
    const richiesta = crypto.randomUUID();
    const query = new URLSearchParams({ bucket, richiesta });
    if (partner) query.set("partner", partner);
    const signal = AbortSignal.timeout(55_000);
    const invia = async (): Promise<Result<string>> => {
      const risposta = await fetch(`/api/media-pubblici?${query}`, {
        method: "POST", body: foto, headers: { "Content-Type": foto.type },
        mode: "same-origin", signal,
      });
      return await risposta.json() as Result<string>;
    };
    // Un errore di rete può arrivare dopo il commit. Un solo replay con lo
    // stesso identificatore permette di recuperare il risultato già registrato.
    return await invia().catch((error: unknown) => {
      if (signal.aborted) throw error;
      return invia();
    });
  } catch {
    return { ok: false, error: ERRORE_MEDIA };
  }
}
