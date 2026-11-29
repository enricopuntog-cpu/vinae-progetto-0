import {
  ambienteCorrente, origineDaRifiutare, risolviOriginePubblica, type AmbienteOrigine,
} from "@/lib/auth/origine-redirect";

type Ricezione = { file: Blob; status: 200 } | { file: null; status: 400 | 408 | 413 };

export function origineMediaConsentita(request: Request, ambiente: AmbienteOrigine = ambienteCorrente()): boolean {
  const url = new URL(request.url);
  const host = request.headers.get("host") ?? url.host;
  const { origine, sorgente } = risolviOriginePubblica(url, ambiente, host);
  const origineBrowser = request.headers.get("origin");
  const contestoFetch = request.headers.get("sec-fetch-site");
  if (contestoFetch !== null && contestoFetch !== "same-origin") return false;
  // Netlify può conservare Host ma normalizzare request.url e fornire solo
  // l'URL Production anche su una Deploy Preview.
  if (contestoFetch === "same-origin" && origineBrowser === `https://${host}`) return true;
  return origineBrowser === origine && !origineDaRifiutare(sorgente);
}

/** Il limite si applica ai byte letti anche se Content-Length manca. */
export async function riceviMediaPubblico(
  body: ReadableStream<Uint8Array> | null,
  mime: string,
  massimo: number,
  dichiarati: number | null,
  signal: AbortSignal,
): Promise<Ricezione> {
  if (!body) return { file: null, status: 400 };
  const reader = body.getReader();
  const cancella = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener("abort", cancella, { once: true });
  try {
    signal.throwIfAborted();
    const bytes = new Uint8Array(dichiarati ?? massimo);
    let ricevuti = 0;
    for (;;) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      if (ricevuti + value.byteLength > massimo) return { file: null, status: 413 };
      if (ricevuti + value.byteLength > bytes.length) return { file: null, status: 400 };
      bytes.set(value, ricevuti);
      ricevuti += value.byteLength;
    }
    if (!ricevuti || (dichiarati !== null && dichiarati !== ricevuti)) return { file: null, status: 400 };
    return { file: new Blob([bytes.subarray(0, ricevuti)], { type: mime }), status: 200 };
  } catch {
    return { file: null, status: signal.aborted ? 408 : 400 };
  } finally {
    signal.removeEventListener("abort", cancella);
    cancella();
    reader.releaseLock();
  }
}
