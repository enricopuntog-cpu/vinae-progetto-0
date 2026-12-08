/**
 * WI-EXECUTION-11 / A.4 — il flusso Partner porta il Paese con la stessa porta di prima (`scorte_partner_aggiungi`) e
 * riporta lo stato geografico dell'esito, senza altro cambiamento.
 */
import { describe, expect, it } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { creaScortePartnerService, type DatiNuoveScorte } from "./partner-scorte-service";

const DATI: DatiNuoveScorte = {
  produttore: "P", nome: "N", annata: 2020, regione: "Mosella", tipo: "Bianco",
  formato: "0,75 L", quantita: 2, idempotencyKey: "chiave-partner-0001",
};

function client(risposta: unknown) {
  const chiamate: [string, Record<string, unknown>][] = [];
  const c = {
    rpc: async (nome: string, args: Record<string, unknown>) => {
      chiamate.push([nome, args]);
      return { data: risposta, error: null };
    },
  } as unknown as SupabaseClient;
  return { servizio: creaScortePartnerService(c), chiamate };
}

const BASE = { lottoId: "l1", wineId: "w1", formato: "0,75 L", quantita: 2, bottleUnitIds: ["a", "b"], replay: false };

describe("scorte Partner con Paese", () => {
  it("il paese parte come codice ISO, solo quando c'è", async () => {
    const con = client(BASE);
    await con.servizio.aggiungi({ ...DATI, paese: "DE" });
    expect(con.chiamate[0]![0]).toBe("scorte_partner_aggiungi");
    expect(con.chiamate[0]![1]).toMatchObject({ p_regione: "Mosella", p_paese: "DE" });

    const senza = client(BASE);
    await senza.servizio.aggiungi(DATI);
    expect(Object.keys(senza.chiamate[0]![1])).not.toContain("p_paese");
  });

  it("riporta lo stato geografico quando la scheda condivisa riporta un altro territorio", async () => {
    const esito = await client({ ...BASE, geografia: { stato: "in_conflitto" } }).servizio.aggiungi({ ...DATI, paese: "FR" });
    expect(esito.ok && esito.data.geografia).toBe("in_conflitto");
  });

  it("senza stato geografico l'esito non lo inventa", async () => {
    const esito = await client(BASE).servizio.aggiungi({ ...DATI, paese: "DE" });
    expect(esito.ok && "geografia" in esito.data).toBe(false);
  });
});
