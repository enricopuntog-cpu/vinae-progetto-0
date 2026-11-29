import { expect, it, spyOn } from "bun:test";
import { dipendenzeBrowser } from "@/lib/partner/prepara-immagine-vetrina";
import { caricaMediaPubblico } from "./carica-media-pubblico";

it("su un browser che non codifica WebP (Safari) adatta in JPEG la foto Annunci fra 4 e 5 MiB", async () => {
  // Dal contratto di `toBlob`: per un tipo non codificabile il browser restituisce PNG.
  const decodifica = spyOn(dipendenzeBrowser, "decodifica").mockResolvedValue({ width: 1200, height: 1200 });
  const codifica = spyOn(dipendenzeBrowser, "codifica").mockImplementation(async (_immagine, opzioni) => {
    const chiesto = "tipo" in opzioni ? String(opzioni.tipo) : "image/webp";
    return new Blob(["adattata"], { type: chiesto === "image/webp" ? "image/png" : chiesto });
  });
  const fetcher = spyOn(globalThis, "fetch");
  fetcher.mockResolvedValueOnce(Response.json({ ok: true, data: "proprietario/foto.jpg" }));
  try {
    const grande = new Blob([new Uint8Array(4 * 1024 * 1024 + 1)], { type: "image/jpeg" });
    expect(await caricaMediaPubblico("annunci", grande)).toEqual({ ok: true, data: "proprietario/foto.jpg" });
    const inviata = fetcher.mock.calls[0]?.[1];
    expect((inviata?.body as Blob).type).toBe("image/jpeg");
    expect(inviata?.headers).toEqual({ "Content-Type": "image/jpeg" });
  } finally {
    fetcher.mockRestore();
    codifica.mockRestore();
    decodifica.mockRestore();
  }
});

it("ripete una risposta di rete persa con la stessa richiesta e senza client Storage", async () => {
  const fetcher = spyOn(globalThis, "fetch");
  fetcher.mockRejectedValueOnce(new TypeError("risposta persa"));
  fetcher.mockResolvedValueOnce(Response.json({ ok: true, data: "proprietario/foto.webp" }));
  try {
    const file = new Blob(["fixture"], { type: "image/webp" });
    const esito = await caricaMediaPubblico("annunci", file);
    expect(esito).toEqual({ ok: true, data: "proprietario/foto.webp" });
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [prima, seconda] = fetcher.mock.calls;
    expect(prima?.[0]).toMatch(/^\/api\/media-pubblici\?bucket=annunci&richiesta=/);
    expect(seconda?.[0]).toBe(prima?.[0]);
    expect(seconda?.[1]?.body).toBe(file);
  } finally {
    fetcher.mockRestore();
  }
});

it("ripete con lo stesso identificatore anche se la lettura JSON si interrompe", async () => {
  const fetcher = spyOn(globalThis, "fetch");
  fetcher.mockResolvedValueOnce(new Response("{"));
  fetcher.mockResolvedValueOnce(Response.json({ ok: true, data: "proprietario/foto.webp" }));
  try {
    expect((await caricaMediaPubblico("annunci", new Blob(["fixture"], { type: "image/webp" }))).ok).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[1]?.[0]).toBe(fetcher.mock.calls[0]?.[0]);
  } finally {
    fetcher.mockRestore();
  }
});
