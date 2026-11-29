import { describe, expect, it } from "bun:test";
import { formatoMediaPubblico, MAX_BYTE_PARTNER, MAX_RICEZIONE_ANNUNCI } from "./media-pubblici";
import { origineMediaConsentita, riceviMediaPubblico } from "./ricevi-media-pubblico";

const MIME = "image/png";
const signal = new AbortController().signal;
const stream = (...blocchi: Uint8Array[]) => new ReadableStream<Uint8Array>({
  start(controller) {
    for (const blocco of blocchi) controller.enqueue(blocco);
    controller.close();
  },
});

describe("ricezione foto pubbliche", () => {
  it("applica i limiti Annunci e Partner distinti dal bucket pubblico", () => {
    expect(MAX_RICEZIONE_ANNUNCI).toBe(4 * 1024 ** 2);
    expect(MAX_BYTE_PARTNER).toBe(2 * 1024 ** 2);
    expect(formatoMediaPubblico("annunci", "image/avif")).toBe(true);
    expect(formatoMediaPubblico("partner-vetrine", "image/avif")).toBe(false);
    expect(formatoMediaPubblico("partner-vetrine", "image/webp")).toBe(true);
  });

  it("accetta il limite esatto senza intestazione della lunghezza", async () => {
    const esito = await riceviMediaPubblico(stream(Uint8Array.of(1, 2), Uint8Array.of(3)), MIME, 3, null, signal);
    expect(esito.status).toBe(200);
    expect(new Uint8Array(await esito.file!.arrayBuffer())).toEqual(Uint8Array.of(1, 2, 3));
  });

  it("rifiuta i byte effettivi eccedenti, una lunghezza falsa e un body troncato", async () => {
    expect((await riceviMediaPubblico(stream(Uint8Array.of(1, 2)), MIME, 1, null, signal)).status).toBe(413);
    expect((await riceviMediaPubblico(stream(Uint8Array.of(1, 2)), MIME, 2, 1, signal)).status).toBe(400);
    expect((await riceviMediaPubblico(stream(Uint8Array.of(1)), MIME, 2, 2, signal)).status).toBe(400);
  });

  it("cancella due ricezioni abbandonate a metà, anche con la lettura in attesa", async () => {
    const interrotti = [new AbortController(), new AbortController()];
    let cancellazioni = 0;
    const letture = interrotti.map(({ signal }) => riceviMediaPubblico(new ReadableStream({
      start(controller) { controller.enqueue(Uint8Array.of(1)); },
      cancel() { cancellazioni++; },
    }), MIME, 2, 2, signal));
    await Promise.resolve();
    for (const controller of interrotti) controller.abort();
    expect((await Promise.all(letture)).map(({ status }) => status)).toEqual([408, 408]);
    expect(cancellazioni).toBe(2);
  });

  it("accetta l'host Preview preservato e rifiuta richieste di un'altra origine", () => {
    const host = "deploy-preview-321--timely-lokum-43a12e.netlify.app";
    const ambiente = { URL: "https://vineawineclub.com" };
    const richiesta = (origin: string, sito: string) => new Request("http://localhost:3000/api/media-pubblici", {
      headers: { host, origin, "sec-fetch-site": sito },
    });
    expect(origineMediaConsentita(richiesta(`https://${host}`, "same-origin"), ambiente)).toBe(true);
    expect(origineMediaConsentita(richiesta(`https://${host}`, "cross-site"), ambiente)).toBe(false);
    expect(origineMediaConsentita(richiesta("https://esempio.test", "same-origin"), ambiente)).toBe(false);
    expect(origineMediaConsentita(new Request("http://localhost:3000/api/media-pubblici"), {})).toBe(false);
  });
});
