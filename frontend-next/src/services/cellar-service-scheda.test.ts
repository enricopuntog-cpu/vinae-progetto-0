/**
 * WI-020 — il LWIN-7 della scheda scelta viaggia SOLO con la creazione a lotti (`cellar_bottiglie_aggiungi`, l'unica
 * che ha il parametro) e solo insieme al consenso. La porta singola non lo conosce: inviarlo la farebbe fallire.
 */
import { describe, expect, it } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createCellarService } from "./cellar-service";
import type { DatiNuoveBottiglie } from "./types";

const DATI: DatiNuoveBottiglie = {
  produttore: "P", nome: "N", annata: 2019, regione: "Piemonte", tipo: "Rosso", visibilita: "privata", immagini: [],
  formato: "0,75 L", quantita: 1, idempotencyKey: "chiave-di-prova-0001",
};

function registra() {
  const chiamate: [string, Record<string, unknown>][] = [];
  const client = {
    rpc: async (nome: string, args: Record<string, unknown>) => {
      chiamate.push([nome, args]);
      return { data: null, error: { code: "P0001", message: "fermo qui" } };
    },
  } as unknown as SupabaseClient;
  return { servizio: createCellarService(client), chiamate };
}

describe("scheda scelta e creazione delle bottiglie", () => {
  it("con consenso il codice parte con la creazione a lotti", async () => {
    const b = registra();
    await b.servizio.aggiungiBottiglie({ ...DATI, propostaCatalogo: "manuale", catalogoLwin7: "1234567" });
    expect(b.chiamate[0]![0]).toBe("cellar_bottiglie_aggiungi");
    expect(b.chiamate[0]![1]).toMatchObject({ p_catalogo_consenso: "manuale", p_catalogo_lwin7: "1234567" });
  });

  it("senza consenso, o senza codice, il parametro non esiste nella richiesta", async () => {
    const b = registra();
    await b.servizio.aggiungiBottiglie({ ...DATI, catalogoLwin7: "1234567" });
    await b.servizio.aggiungiBottiglie({ ...DATI, propostaCatalogo: "ocr" });
    for (const [, args] of b.chiamate) expect(Object.keys(args)).not.toContain("p_catalogo_lwin7");
  });

  it("la porta singola non riceve mai il codice: non ha quel parametro", async () => {
    const b = registra();
    await b.servizio.aggiungiBottiglia({ ...DATI, propostaCatalogo: "manuale", catalogoLwin7: "1234567" });
    expect(b.chiamate[0]![0]).toBe("cellar_bottiglia_aggiungi");
    expect(Object.keys(b.chiamate[0]![1])).not.toContain("p_catalogo_lwin7");
  });
});
