/**
 * WI-EXECUTION-11 / A.6 — il servizio che completa la provenienza di un vino già in Cantina.
 */
import { describe, expect, it } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { creaProvenienzaService, messaggioProvenienza } from "./provenienza-service";

const client = (risposta: { data?: unknown; error?: { code?: string; message?: string } | null }) => {
  const chiamate: [string, Record<string, unknown>][] = [];
  const c = {
    rpc: async (nome: string, args: Record<string, unknown>) => {
      chiamate.push([nome, args]);
      return { data: risposta.data ?? null, error: risposta.error ?? null };
    },
  } as unknown as SupabaseClient;
  return { servizio: creaProvenienzaService(c), chiamate };
};

describe("creaProvenienzaService.completa", () => {
  it("chiama la sola porta autorizzata con slug, paese e regione", async () => {
    const b = client({ data: { stato: "coincide" } });
    const esito = await b.servizio.completa("gaja-sori-2015", "IT", "Piemonte");
    expect(b.chiamate).toEqual([
      ["cellar_vino_provenienza_completa", { p_wine_slug: "gaja-sori-2015", p_paese: "IT", p_regione: "Piemonte" }],
    ]);
    expect(esito).toEqual({ ok: true, data: "coincide" });
  });

  it("riporta gli stati dichiarata e in_conflitto, senza trasformarli in successo pieno", async () => {
    expect((await client({ data: { stato: "dichiarata" } }).servizio.completa("a", "IT", "Toscana")).ok).toBe(true);
    const e = await client({ data: { stato: "in_conflitto" } }).servizio.completa("a", "IT", "Toscana");
    expect(e.ok && e.data).toBe("in_conflitto");
  });

  it("mostra il messaggio leggibile del database (P0001) e nasconde ogni altro errore", async () => {
    const leggibile = await client({ error: { code: "P0001", message: "Questo vino non è nella tua Cantina." } }).servizio.completa("a", "IT", "Toscana");
    expect(leggibile).toEqual({ ok: false, error: "Questo vino non è nella tua Cantina." });
    const interno = await client({ error: { code: "XX000", message: "relation private.x does not exist" } }).servizio.completa("a", "IT", "Toscana");
    expect(interno.ok).toBe(false);
    expect(!interno.ok && interno.error).not.toContain("private");
  });

  it("una risposta malformata è un errore, mai un successo", async () => {
    expect((await client({ data: { stato: "ok" } }).servizio.completa("a", "IT", "Toscana")).ok).toBe(false);
    expect((await client({ data: null }).servizio.completa("a", "IT", "Toscana")).ok).toBe(false);
  });

  it("senza client non scrive", async () => {
    expect((await creaProvenienzaService(null).completa("a", "IT", "Toscana")).ok).toBe(false);
  });
});

describe("messaggioProvenienza", () => {
  it("dice quando la scheda condivisa non è cambiata", () => {
    expect(messaggioProvenienza("coincide")).toContain("ora puoi mettere in vendita");
    expect(messaggioProvenienza("dichiarata")).toContain("non è cambiata");
    expect(messaggioProvenienza("in_conflitto")).toContain("non è cambiata");
  });
});
