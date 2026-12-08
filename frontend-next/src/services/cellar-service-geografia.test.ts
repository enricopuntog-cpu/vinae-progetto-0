/**
 * WI-EXECUTION-09 — paese e dichiarazione di provenienza viaggiano SOLO con la creazione a lotti
 * (`cellar_bottiglie_aggiungi`, l'unica che ha i parametri) e solo quando ci sono. Una regione assente arriva
 * come stringa vuota: è il database a decidere che la Cantina personale la ammette, mai il client.
 */
import { describe, expect, it } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createCellarService } from "./cellar-service";
import { ERRORE_LIMITE_RITMO, type DatiNuoveBottiglie } from "./types";

const DATI: DatiNuoveBottiglie = {
  produttore: "P", nome: "N", annata: 2019, regione: "Bordeaux", tipo: "Rosso", visibilita: "privata", immagini: [],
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

describe("creazione a lotti con provenienza internazionale", () => {
  it("il paese parte come codice ISO accanto alla regione", async () => {
    const b = registra();
    await b.servizio.aggiungiBottiglie({ ...DATI, paese: "FR" });
    expect(b.chiamate[0]![0]).toBe("cellar_bottiglie_aggiungi");
    expect(b.chiamate[0]![1]).toMatchObject({ p_regione: "Bordeaux", p_paese: "FR" });
    expect(Object.keys(b.chiamate[0]![1])).not.toContain("p_regione_dichiarata");
  });

  it("regione sconosciuta: regione vuota, paese noto e dichiarazione dell'utente", async () => {
    const b = registra();
    await b.servizio.aggiungiBottiglie({ ...DATI, regione: "", paese: "GE", regioneDichiarata: "Kakheti vecchia" });
    expect(b.chiamate[0]![1]).toMatchObject({ p_regione: "", p_paese: "GE", p_regione_dichiarata: "Kakheti vecchia" });
  });

  it("paese non identificato: nessun parametro geografico oltre alla regione vuota", async () => {
    const b = registra();
    await b.servizio.aggiungiBottiglie({ ...DATI, regione: "" });
    expect(b.chiamate[0]![1]).toMatchObject({ p_regione: "" });
    const chiavi = Object.keys(b.chiamate[0]![1]);
    expect(chiavi).not.toContain("p_paese");
    expect(chiavi).not.toContain("p_regione_dichiarata");
  });

  it("il client già distribuito (senza i campi nuovi) non cambia richiesta", async () => {
    const b = registra();
    await b.servizio.aggiungiBottiglie(DATI);
    const chiavi = Object.keys(b.chiamate[0]![1]);
    expect(chiavi).not.toContain("p_paese");
    expect(chiavi).not.toContain("p_regione_dichiarata");
  });

  it("la porta singola non riceve mai i parametri nuovi: non li ha", async () => {
    const b = registra();
    await b.servizio.aggiungiBottiglia({ ...DATI, paese: "FR", regioneDichiarata: "x" });
    expect(b.chiamate[0]![0]).toBe("cellar_bottiglia_aggiungi");
    const chiavi = Object.keys(b.chiamate[0]![1]);
    expect(chiavi).not.toContain("p_paese");
    expect(chiavi).not.toContain("p_regione_dichiarata");
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Una bottiglia con regione non indicata (NULL nel database) entra in Cantina come stringa vuota: nessun consumatore
// della Cantina (ricerca locale, schede, riepiloghi) deve ricevere `null` dove il contratto promette una stringa.
// ---------------------------------------------------------------------------------------------------------------------

function clientCantina(righeBottiglie: unknown[]): SupabaseClient {
  const catena = (tabella: string): unknown => {
    const esito = Promise.resolve({ data: tabella === "bottle_units" ? righeBottiglie : [], error: null });
    const proxy: unknown = new Proxy(() => undefined, {
      get(_t, prop) {
        if (prop === "then") return esito.then.bind(esito);
        return () => proxy;
      },
    });
    return proxy;
  };
  return {
    from: (tabella: string) => catena(tabella),
    rpc: () => Promise.resolve({ data: null, error: null }),
    auth: { getUser: () => Promise.resolve({ data: { user: null } }) },
    storage: { from: () => ({ createSignedUrls: () => Promise.resolve({ data: [], error: null }) }) },
  } as unknown as SupabaseClient;
}

const rigaBottiglia = (vino: Record<string, unknown>) => ({
  id: "b-1", wine_id: "w-1", stato: "chiusa", visibilita: "privata", prezzo_visibilita: "visibile", immagini: [],
  created_at: "2026-12-06T10:00:00Z", formato: "0,75 L", lotto_id: null, acquisition_cost_cents: null,
  note_personali: "", listings: [], cellar_slots: null,
  wines: {
    slug: "marani-saperavi-2020", produttore: "Marani", nome: "Saperavi", annata: 2020, denominazione: "",
    tipo: "Rosso", formato: "0,75 L", provenienza: "utente", ...vino,
  },
});

describe("Cantina con regione non indicata", () => {
  it("regione NULL: arriva come stringa vuota e il paese noto non si perde", async () => {
    const dati = await createCellarService(clientCantina([rigaBottiglia({ regione: null, paese: "GE" })])).carica();
    expect(dati.vini).toHaveLength(1);
    expect(dati.vini[0]!.regione).toBe("");
    expect(dati.vini[0]!.paese).toBe("GE");
    expect(dati.bottiglie).toHaveLength(1);
  });

  it("regione e paese nulli: nessun crash, entrambi vuoti", async () => {
    const dati = await createCellarService(clientCantina([rigaBottiglia({ regione: null, paese: null })])).carica();
    expect(dati.vini[0]!.regione).toBe("");
    expect(dati.vini[0]!.paese).toBeUndefined();
  });

  it("una scheda completa conserva regione e paese", async () => {
    const dati = await createCellarService(clientCantina([rigaBottiglia({ regione: "Borgogna", paese: "FR" })])).carica();
    expect(dati.vini[0]!.regione).toBe("Borgogna");
    expect(dati.vini[0]!.paese).toBe("FR");
  });
});

describe("esito geografico della creazione a lotti (WI-EXECUTION-11)", () => {
  const BASE = { lottoId: "l1", wineId: "w1", formato: "0,75 L", quantita: 1, bottleUnitIds: ["a"], replay: false };
  const con = (data: unknown) =>
    createCellarService({ rpc: async () => ({ data, error: null }) } as unknown as SupabaseClient);

  it("riporta lo stato quando la scheda condivisa non coincide con la provenienza dichiarata", async () => {
    const e = await con({ ...BASE, geografia: { stato: "dichiarata" } }).aggiungiBottiglie(DATI);
    expect(e.ok && e.data.geografia).toBe("dichiarata");
    const f = await con({ ...BASE, geografia: { stato: "in_conflitto" } }).aggiungiBottiglie(DATI);
    expect(f.ok && f.data.geografia).toBe("in_conflitto");
  });

  it("non inventa lo stato e ignora valori inattesi", async () => {
    const e = await con(BASE).aggiungiBottiglie(DATI);
    expect(e.ok && "geografia" in e.data).toBe(false);
    const f = await con({ ...BASE, geografia: { stato: "coincide" } }).aggiungiBottiglie(DATI);
    expect(f.ok && "geografia" in f.data).toBe(false);
  });
});

describe("limite di ritmo della creazione a lotti (WI-EXECUTION-12 D)", () => {
  const conErrore = (error: { code?: string; message?: string }) =>
    createCellarService({ rpc: async () => ({ data: null, error }) } as unknown as SupabaseClient);

  it("un 429 `rate_limit_exceeded` è riconoscibile e non perde il suo significato dietro l'errore generico", async () => {
    const e = await conErrore({ code: "rate_limit_exceeded", message: "interno" }).aggiungiBottiglie(DATI);
    expect(e).toEqual({ ok: false, error: ERRORE_LIMITE_RITMO });
  });

  it("ogni altro errore resta generico e non fa passare testo del database", async () => {
    const e = await conErrore({ code: "XX000", message: "dettaglio interno" }).aggiungiBottiglie(DATI);
    expect(e.ok).toBe(false);
    expect(!e.ok && e.error).not.toBe(ERRORE_LIMITE_RITMO);
    expect(!e.ok && e.error).not.toContain("dettaglio interno");
  });
});
