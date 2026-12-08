/**
 * WI-EXECUTION-11 / A.5 — filtro geografico di Esplora: Paese -> Regione sulla stessa tassonomia della Cantina.
 */
import { describe, expect, it } from "bun:test";
import { GEO } from "@/lib/geografia/geografia-di-prova";
import {
  PAESE_TUTTI,
  REGIONE_TUTTE,
  corrispondeProvenienza,
  etichettaRegione,
  paesiPresenti,
  regioniPresentiPerPaese,
  risolviProvenienzaIniziale,
} from "@/lib/esplora/filtri";

const VINI = [
  { paese: "IT", regione: "Toscana" },
  { paese: "FR", regione: "Mosella" },
  { paese: "DE", regione: "Mosella" },
  { paese: "FR", regione: "Bordeaux" },
];

describe("paesiPresenti", () => {
  it("offre solo i paesi che gli annunci hanno, nell'ordine della tassonomia", () => {
    expect(paesiPresenti(GEO, VINI)?.map((p) => p.iso)).toEqual(["IT", "FR", "DE"]);
  });
  it("un annuncio senza paese non inventa un pulsante", () => {
    expect(paesiPresenti(GEO, [{ paese: undefined }])).toEqual([]);
  });
  it("tassonomia non letta: il filtro resta indisponibile (null)", () => {
    expect(paesiPresenti(null, VINI)).toBeNull();
  });
});

describe("regioniPresentiPerPaese", () => {
  it("con «Tutti i paesi» le regioni omonime sono due voci distinte", () => {
    const r = regioniPresentiPerPaese(GEO, VINI, PAESE_TUTTI)!;
    expect(r.filter((x) => x.nome === "Mosella").map((x) => x.paese).sort()).toEqual(["DE", "FR"]);
  });
  it("con un paese scelto compaiono le sole sue regioni presenti", () => {
    expect(regioniPresentiPerPaese(GEO, VINI, "FR")!.map((x) => x.nome).sort()).toEqual(["Bordeaux", "Mosella"]);
    expect(regioniPresentiPerPaese(GEO, VINI, "IT")!.map((x) => x.nome)).toEqual(["Toscana"]);
  });
  it("una regione senza annunci non è un pulsante", () => {
    expect(regioniPresentiPerPaese(GEO, VINI, "ES")).toEqual([]);
  });
  it("tassonomia non letta: null", () => {
    expect(regioniPresentiPerPaese(null, VINI, PAESE_TUTTI)).toBeNull();
  });
});

describe("etichettaRegione", () => {
  it("le omonime portano il paese, le altre no", () => {
    const mostrate = regioniPresentiPerPaese(GEO, VINI, PAESE_TUTTI)!;
    const de = mostrate.find((r) => r.paese === "DE" && r.nome === "Mosella")!;
    const toscana = mostrate.find((r) => r.nome === "Toscana")!;
    expect(etichettaRegione(GEO, de, mostrate)).toBe("Mosella (Germania)");
    expect(etichettaRegione(GEO, toscana, mostrate)).toBe("Toscana");
  });
});

describe("corrispondeProvenienza", () => {
  it("combina paese e regione: la Mosella tedesca non è quella francese", () => {
    expect(corrispondeProvenienza({ paese: "DE", regione: "Mosella" }, "DE", "Mosella")).toBe(true);
    expect(corrispondeProvenienza({ paese: "FR", regione: "Mosella" }, "DE", "Mosella")).toBe(false);
  });
  it("tutti i paesi e tutte le regioni non filtrano", () => {
    expect(corrispondeProvenienza({ paese: "FR", regione: "Bordeaux" }, PAESE_TUTTI, REGIONE_TUTTE)).toBe(true);
    expect(corrispondeProvenienza({ regione: "" }, PAESE_TUTTI, REGIONE_TUTTE)).toBe(true);
  });
  it("solo il paese: tutte le sue regioni", () => {
    expect(corrispondeProvenienza({ paese: "FR", regione: "Bordeaux" }, "FR", REGIONE_TUTTE)).toBe(true);
    expect(corrispondeProvenienza({ paese: "IT", regione: "Toscana" }, "FR", REGIONE_TUTTE)).toBe(false);
  });
});

describe("risolviProvenienzaIniziale (URL e filtri salvati)", () => {
  it("?regione=Toscana senza paese continua a funzionare e ricava il paese quando il nome è unico", () => {
    expect(risolviProvenienzaIniziale(GEO, undefined, "Toscana")).toEqual({ paese: "IT", regione: "Toscana" });
  });
  it("una regione omonima senza paese filtra per nome (come prima) e lascia il paese a «Tutti»", () => {
    expect(risolviProvenienzaIniziale(GEO, undefined, "Mosella")).toEqual({ paese: PAESE_TUTTI, regione: "Mosella" });
  });
  it("?paese=DE&regione=Mosella seleziona la Mosella tedesca", () => {
    expect(risolviProvenienzaIniziale(GEO, "DE", "Mosella")).toEqual({ paese: "DE", regione: "Mosella" });
  });
  it("una regione che non appartiene al paese indicato non filtra per regione", () => {
    expect(risolviProvenienzaIniziale(GEO, "IT", "Bordeaux")).toEqual({ paese: "IT", regione: REGIONE_TUTTE });
  });
  it("valori sconosciuti o assenti non filtrano nulla", () => {
    expect(risolviProvenienzaIniziale(GEO, "ZZ", "Atlantide")).toEqual({ paese: PAESE_TUTTI, regione: REGIONE_TUTTE });
    expect(risolviProvenienzaIniziale(GEO, undefined, undefined)).toEqual({ paese: PAESE_TUTTI, regione: REGIONE_TUTTE });
  });
  it("tassonomia non letta: nessun filtro", () => {
    expect(risolviProvenienzaIniziale(null, "IT", "Toscana")).toEqual({ paese: PAESE_TUTTI, regione: REGIONE_TUTTE });
  });
});
