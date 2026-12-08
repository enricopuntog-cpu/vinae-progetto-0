import { describe, expect, it } from "bun:test";
import { risolviCodice } from "@/lib/barcode/lookup";
import { schedaDaCodice } from "@/lib/vendi/scheda-scelta";
import { candidatoDaRigaCodice, creaPortaCatalogo, formatoDaMl, FUNZIONE_CODICI } from "@/lib/barcode/porta-catalogo";

const riga = (extra: Record<string, unknown> = {}) => ({
  identificativo: 7,
  vino_id: "11111111-1111-4111-8111-111111111111",
  annata_id: null,
  formato_id: null,
  entita: "vino",
  affidabilita: "verificato",
  produttore: "Produttore Sintetico",
  nome: "Vino Sintetico",
  annata: null,
  volume_ml: null,
  bottiglie_per_confezione: null,
  fonte_nome: "Catalogo Vinea",
  ...extra,
});

const client = (esito: { data?: unknown; error?: unknown } | "lancia") => {
  const chiamate: Array<{ fn: string; args: unknown }> = [];
  return {
    chiamate,
    rpc: async (fn: string, args: unknown) => {
      chiamate.push({ fn, args });
      if (esito === "lancia") throw new Error("rete");
      return { data: esito.data ?? null, error: esito.error ?? null };
    },
  } as never;
};

describe("formatoDaMl", () => {
  it("scrive i formati come la Cantina", () => {
    expect(formatoDaMl(750)).toBe("0,75 L");
    expect(formatoDaMl(1500)).toBe("1,5 L");
    expect(formatoDaMl(3000)).toBe("3 L");
    expect(formatoDaMl(null)).toBeNull();
    expect(formatoDaMl(0)).toBeNull();
    expect(formatoDaMl(187)).toBe("0,1875 L");
  });
});

describe("candidatoDaRigaCodice", () => {
  it("mappa una riga verificata con annata e formato", () => {
    const c = candidatoDaRigaCodice(riga({ entita: "formato", annata: 2019, volume_ml: 750 }));
    expect(c).toMatchObject({ id: "7", entita: "formato", affidabilita: "verificato", annata: 2019, formato: "0,75 L", bottigliePerConfezione: null });
  });
  it("un valore diverso da «verificato» resta dichiarato", () => {
    expect(candidatoDaRigaCodice(riga({ affidabilita: "boh" }))?.affidabilita).toBe("dichiarato");
    expect(candidatoDaRigaCodice(riga({ affidabilita: "dichiarato" }))?.affidabilita).toBe("dichiarato");
  });
  it("scarta le righe senza identità o con entità sconosciuta, mai completate a caso", () => {
    expect(candidatoDaRigaCodice(riga({ nome: "" }))).toBeNull();
    expect(candidatoDaRigaCodice(riga({ vino_id: null }))).toBeNull();
    expect(candidatoDaRigaCodice(riga({ entita: "altro" }))).toBeNull();
    expect(candidatoDaRigaCodice(null)).toBeNull();
    expect(candidatoDaRigaCodice("x")).toBeNull();
  });
  it("le bottiglie per confezione valgono solo per una confezione", () => {
    expect(candidatoDaRigaCodice(riga({ entita: "confezione", bottiglie_per_confezione: 6 }))?.bottigliePerConfezione).toBe(6);
    expect(candidatoDaRigaCodice(riga({ entita: "vino", bottiglie_per_confezione: 6 }))?.bottigliePerConfezione).toBeNull();
  });
});

describe("creaPortaCatalogo", () => {
  it("interroga la sola RPC dei codici con la chiave a 14 cifre", async () => {
    const c = client({ data: [riga()] });
    const esito = await creaPortaCatalogo(c).cercaPerChiave("04006381333931");
    expect(esito.ok && esito.data).toHaveLength(1);
    const chiamate = (c as unknown as { chiamate: Array<{ fn: string; args: unknown }> }).chiamate;
    expect(chiamate).toEqual([{ fn: FUNZIONE_CODICI, args: { p_codice: "04006381333931" } }]);
  });
  it("WI-EXECUTION-14: il candidato porta l'UUID dell'identità canonica e collega la scheda anche senza LWIN", async () => {
    const esito = await creaPortaCatalogo(client({ data: [riga()] })).cercaPerChiave("04006381333931");
    expect(esito.ok && esito.data[0]?.vinoId).toBe("11111111-1111-4111-8111-111111111111");
    const scheda = esito.ok ? schedaDaCodice(esito.data[0]!) : null;
    expect(scheda).toEqual({
      codice: "11111111-1111-4111-8111-111111111111", produttore: "Produttore Sintetico", nome: "Vino Sintetico", origine: "codice_barre",
    });
  });
  it("errore, limite di frequenza o rete caduta non sono risultati", async () => {
    expect((await creaPortaCatalogo(client({ error: { code: "rate_limit_exceeded" } })).cercaPerChiave("04006381333931")).ok).toBe(false);
    expect((await creaPortaCatalogo(client("lancia")).cercaPerChiave("04006381333931")).ok).toBe(false);
  });
  it("zero righe o dati assenti: nessun candidato (si prosegue a mano)", async () => {
    const vuoto = await creaPortaCatalogo(client({ data: [] })).cercaPerChiave("04006381333931");
    expect(vuoto).toEqual({ ok: true, data: [] });
    const nullo = await creaPortaCatalogo(client({ data: null })).cercaPerChiave("04006381333931");
    expect(nullo).toEqual({ ok: true, data: [] });
  });
  it("con risolviCodice: una porta in errore porta al percorso manuale, un solo verificato si propone, più associazioni si scelgono", async () => {
    const errore = await risolviCodice("4006381333931", creaPortaCatalogo(client({ error: { message: "x" } })));
    expect(errore.azione).toBe("manuale_o_ocr");
    const uno = await risolviCodice("4006381333931", creaPortaCatalogo(client({ data: [riga()] })));
    expect(uno.azione).toBe("conferma");
    const dichiarato = await risolviCodice("4006381333931", creaPortaCatalogo(client({ data: [riga({ affidabilita: "dichiarato" })] })));
    expect(dichiarato.azione).toBe("scegli");
    const due = await risolviCodice(
      "4006381333931",
      creaPortaCatalogo(client({ data: [riga({ identificativo: 1, entita: "formato", annata: 2019, volume_ml: 750 }), riga({ identificativo: 2, entita: "formato", annata: 2019, volume_ml: 1500 })] })),
    );
    expect(due.azione).toBe("scegli");
    expect(due.candidati.map((c) => c.formato)).toEqual(["0,75 L", "1,5 L"]);
  });
  it("un codice non valido non interroga nemmeno la porta", async () => {
    const c = client({ data: [riga()] });
    const r = await risolviCodice("4006381333932", creaPortaCatalogo(c));
    expect(r.azione).toBe("correggi_codice");
    expect((c as unknown as { chiamate: unknown[] }).chiamate).toHaveLength(0);
  });
});
