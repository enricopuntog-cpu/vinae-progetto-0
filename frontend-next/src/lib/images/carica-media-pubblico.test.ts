import { expect, it, spyOn } from "bun:test";
import { caricaMediaPubblico } from "./carica-media-pubblico";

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
