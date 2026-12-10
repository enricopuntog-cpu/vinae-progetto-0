import { afterAll, afterEach, describe, expect, it } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { apriDom, chiudiDom } from "@/test/dom";
import { leggiComposizioniVitigni } from "./composizione-vitigni";
import { leggiSchedaCanonica } from "./scheda-canonica";
import { leggiVinoCollegato } from "./vino-collegato";

/** WI-EXECUTION-19 B — composizione dei vitigni documentata: scheda canonica e vino collegato, database finto. */
apriDom();
const { cleanup, render, screen } = await import("@testing-library/react");
const { SchedaVinoCatalogo } = await import("@/components/vinea/SchedaVinoCatalogo");
const { VinoCollegato } = await import("@/components/vinea/VinoCollegato");

afterEach(cleanup);
afterAll(chiudiDom);

const RIGA = {
  vino_id: "v1", lwin7: "1010003", produttore: "Gaja", nome: "Sorì Tildìn", paese: "Italy", territorio: "Piedmont",
  territorio_tipo: "region", denominazione: null, tipo: "Wine", colore: "Red", fonte_nome: "Liv-ex LWIN", fonte_licenza: "CC BY 4.0",
  attribuzione: "Contiene dati LWIN",
};
const busta = (extra: Record<string, unknown> = {}) => ({ vino: RIGA, annate: [], dati_documentati: [], annunci: [], ...extra });
const clienteScheda = (data: unknown) =>
  ({
    auth: { getUser: async () => ({ data: { user: { id: "u1" } }, error: null }) },
    rpc: async () => ({ data, error: null }),
  }) as unknown as SupabaseClient;

const SU_ANNATA = {
  livello: "annata", anno: 2016, fonte: "Consorzio di prova", licenza: "CC BY 4.0", attribuzione: "Dati del Consorzio",
  vitigni: [
    { dichiarato: "Spanna", vitigno: "Nebbiolo", percentuale: 85 },
    { dichiarato: "Vespolina", vitigno: null, percentuale: 15 },
  ],
};
const SU_VINO = {
  livello: "vino", anno: null, fonte: "Consorzio di prova", licenza: null, attribuzione: null,
  vitigni: [{ dichiarato: "Nebbiolo", vitigno: "Nebbiolo", percentuale: null }],
};

describe("leggiComposizioniVitigni", () => {
  it("accetta solo composizioni con fonte, livello noto e almeno un vitigno; non inventa percentuali", () => {
    expect(leggiComposizioniVitigni(null)).toEqual([]);
    expect(leggiComposizioniVitigni([SU_ANNATA, SU_VINO]).map((c) => [c.livello, c.anno])).toEqual([["annata", 2016], ["vino", null]]);
    // senza fonte, livello sconosciuto, annata mancante a livello annata, elenco vuoto, percentuali non valide
    expect(leggiComposizioniVitigni([
      { ...SU_VINO, fonte: "" },
      { ...SU_VINO, livello: "altro" },
      { ...SU_ANNATA, anno: null },
      { ...SU_VINO, vitigni: [] },
      { ...SU_VINO, vitigni: [{ dichiarato: "Barbera", vitigno: "Barbera", percentuale: 250 }, { dichiarato: "X", percentuale: "50" }] },
    ])).toMatchObject([{ vitigni: [{ percentuale: null }, { percentuale: null, vitigno: null }] }]);
  });
});

describe("scheda canonica: composizione dei vitigni", () => {
  const monta = async (extra: Record<string, unknown>) => {
    const esito = await leggiSchedaCanonica(clienteScheda(busta(extra)), "1010003");
    if (esito.stato !== "trovata") throw new Error(esito.stato);
    return { esito, ...render(<SchedaVinoCatalogo scheda={esito.scheda} codiceRichiesto="1010003" />) };
  };

  it("mostra composizione per annata e per vino, ciascuna con la sua fonte; la forma della fonte si distingue dal vitigno del dizionario", async () => {
    await monta({ vitigni: [SU_ANNATA, SU_VINO] });
    const t = screen.getByTestId("composizione-vitigni").textContent ?? "";
    expect(t).toContain("Annata 2016");
    expect(t).toContain("Nebbiolo 85%");
    expect(t).toContain("la fonte scrive «Spanna»");
    expect(t).toContain("Vespolina 15%");
    expect(t).toContain("non nel dizionario del catalogo");
    expect(t).toContain("Vino, senza annata specifica");
    expect(screen.getAllByTestId("composizione-vitigni-voce")).toHaveLength(2);
    expect(t).toContain("Fonte: Consorzio di prova. Licenza: CC BY 4.0 · Dati del Consorzio");
    expect(t).toContain("Licenza non indicata");
    expect(screen.getByTestId("scheda-catalogo-mancanti").textContent).not.toContain("Vitigni");
  });

  it("senza composizione documentata (non verificata, fonte revocata, assente) i vitigni sono dichiarati mancanti", async () => {
    await monta({ vitigni: [] });
    expect(screen.queryByTestId("composizione-vitigni")).toBeNull();
    expect(screen.getByTestId("scheda-catalogo-mancanti").textContent).toContain("Vitigni");
  });

  it("l'elenco generico non ripete i vitigni già mostrati dalla composizione", async () => {
    const { esito } = await monta({
      vitigni: [SU_VINO],
      dati_documentati: [{ attributo: "grapes", valore: ["Nebbiolo"], fonte: "Consorzio di prova" }, { attributo: "alcohol_pct", valore: 14, fonte: "Consorzio di prova" }],
    });
    expect(esito.scheda.datiDocumentati.map((d) => d.attributo)).toEqual(["alcohol_pct"]);
  });
});

describe("vino collegato: composizione dei vitigni", () => {
  const ID = "40000000-0000-4000-8000-000000000001";
  const CODICE = "40000000-0000-4000-8000-000000000002";
  const client = (vitigni: unknown) =>
    ({
      auth: { getSession: async () => ({ data: { session: {} } }) },
      from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: ID }, error: null }) }) }) }),
      rpc: async () => ({ data: { codice: CODICE, annata: 2016, dati_documentati: [], vitigni }, error: null }),
    }) as unknown as SupabaseClient;

  it("legge la composizione dell'annata collegata e la mostra con la fonte", async () => {
    const dati = await leggiVinoCollegato(client([SU_ANNATA]), "rosso-2016");
    expect(dati?.composizioni).toHaveLength(1);
    render(<VinoCollegato client={client([SU_ANNATA])} wineSlug="rosso-2016" automatico />);
    const t = (await screen.findByTestId("composizione-vitigni")).textContent ?? "";
    expect(t).toContain("Annata 2016");
    expect(t).toContain("Consorzio di prova");
  });

  it("un database non ancora aggiornato (nessuna chiave «vitigni») non rompe la lettura", async () => {
    const dati = await leggiVinoCollegato(client(undefined), "rosso-2016");
    expect(dati?.composizioni).toEqual([]);
  });
});
