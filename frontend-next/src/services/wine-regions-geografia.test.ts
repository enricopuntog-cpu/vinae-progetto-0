import { describe, expect, it } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { creaWineRegionsService } from "@/services/wine-regions-service";

type Risposta = { data?: unknown; error?: { code?: string; message?: string } | null };

/** Un doppio del client che risponde per relazione e registra cosa viene chiesto. */
const fakeClient = (risposte: Record<string, Risposta>) => {
  const richieste: { relazione: string; colonne: string; ordini: string[] }[] = [];
  const scritture: string[] = [];
  const client = {
    from: (relazione: string) => {
      const richiesta = { relazione, colonne: "", ordini: [] as string[] };
      richieste.push(richiesta);
      const chain: Record<string, unknown> = {};
      chain.select = (c: string) => {
        richiesta.colonne = c;
        return chain;
      };
      chain.order = (colonna: string) => {
        richiesta.ordini.push(colonna);
        return chain;
      };
      chain.then = (risolvi: (v: Risposta) => unknown) =>
        Promise.resolve(risposte[relazione] ?? { data: [], error: null }).then(risolvi);
      for (const m of ["insert", "update", "delete", "upsert"]) {
        chain[m] = () => {
          scritture.push(`${m}:${relazione}`);
          return chain;
        };
      }
      return chain;
    },
  } as unknown as SupabaseClient;
  return { client, richieste, scritture };
};

const DATI = {
  wine_countries: {
    data: [
      { iso: "IT", nome: "Italia" },
      { iso: "FR", nome: "Francia" },
      { iso: "DE", nome: "Germania" },
    ],
    error: null,
  },
  wine_country_aliases: { data: [{ iso: "IT", alias: "Italy" }, { iso: "ZZ", alias: "Orfano" }], error: null },
  wine_regions: {
    data: [
      { paese: "IT", nome: "Piemonte" },
      { paese: "FR", nome: "Mosella" },
      { paese: "DE", nome: "Mosella" },
    ],
    error: null,
  },
  wine_region_aliases: {
    data: [
      { paese: "IT", nome: "Piemonte", alias: "Piedmont" },
      { paese: "DE", nome: "Mosella", alias: "Mosel" },
      { paese: "DE", nome: "Inesistente", alias: "Fantasma" },
    ],
    error: null,
  },
};

describe("WineRegionsService.geografia", () => {
  it("compone paesi, regioni e alias leggendo solo le quattro tabelle della tassonomia", async () => {
    const { client, richieste, scritture } = fakeClient(DATI);
    const esito = await creaWineRegionsService(client).geografia();

    expect(esito.ok).toBe(true);
    if (!esito.ok) return;
    expect(esito.data.paesi.map((p) => [p.iso, p.nome, [...p.alias]])).toEqual([
      ["IT", "Italia", ["Italy"]],
      ["FR", "Francia", []],
      ["DE", "Germania", []],
    ]);
    expect(esito.data.regioni.map((r) => [r.paese, r.nome, [...r.alias]])).toEqual([
      ["IT", "Piemonte", ["Piedmont"]],
      ["FR", "Mosella", []],
      ["DE", "Mosella", ["Mosel"]],
    ]);
    expect(richieste.map((r) => r.relazione).sort()).toEqual([
      "wine_countries", "wine_country_aliases", "wine_region_aliases", "wine_regions",
    ]);
    expect(scritture).toEqual([]);
  });

  it("chiede l'ordine del registro (ordine, nome) per paesi e regioni", async () => {
    const { client, richieste } = fakeClient(DATI);
    await creaWineRegionsService(client).geografia();
    const di = (relazione: string) => richieste.find((r) => r.relazione === relazione)?.ordini;
    expect(di("wine_countries")).toEqual(["ordine", "nome"]);
    expect(di("wine_regions")).toEqual(["paese", "ordine", "nome"]);
  });

  it("scarta righe malformate e alias orfani invece di lasciarli entrare", async () => {
    const { client } = fakeClient({
      ...DATI,
      wine_countries: { data: [{ iso: "IT", nome: "Italia" }, { iso: "it", nome: "x" }, { iso: "FR" }, { nome: "Senza" }, null], error: null },
      wine_regions: { data: [{ paese: "IT", nome: "Piemonte" }, { paese: "IT", nome: "" }, { nome: "Senza paese" }, { paese: 3, nome: "x" }], error: null },
    });
    const esito = await creaWineRegionsService(client).geografia();
    expect(esito.ok && esito.data.paesi.map((p) => p.iso)).toEqual(["IT"]);
    expect(esito.ok && esito.data.regioni.map((r) => r.nome)).toEqual(["Piemonte"]);
  });

  it.each(["wine_countries", "wine_country_aliases", "wine_regions", "wine_region_aliases"])(
    "se %s non si legge l'esito è un errore leggibile, senza il messaggio del database",
    async (relazione) => {
      const { client } = fakeClient({
        ...DATI,
        [relazione]: { data: null, error: { code: "42501", message: "permission denied for table x" } },
      });
      const esito = await creaWineRegionsService(client).geografia();
      expect(esito.ok).toBe(false);
      if (!esito.ok) {
        expect(esito.error).toBe("Non è stato possibile leggere l'elenco dei paesi e delle regioni.");
        expect(esito.error).not.toContain("permission denied");
      }
    },
  );

  it("un registro dei paesi vuoto non è un successo: il selettore non deve sembrare completo", async () => {
    const { client } = fakeClient({ ...DATI, wine_countries: { data: [], error: null } });
    const esito = await creaWineRegionsService(client).geografia();
    expect(esito.ok).toBe(false);
  });

  it("senza client fallisce chiuso con una frase, non con la configurazione", async () => {
    const esito = await creaWineRegionsService(null).geografia();
    expect(esito.ok).toBe(false);
    if (!esito.ok) expect(esito.error).not.toInclude("NEXT_PUBLIC");
  });
});
