import { readFileSync } from "node:fs";
import { describe, expect, it } from "bun:test";
import {
  nomiRegioniDistinti,
  normalizzaGeo,
  regioniDelPaese,
  risolviProvenienza,
  trovaPaese,
  trovaRegione,
} from "./geografia";
import { GEO } from "./geografia-di-prova";

describe("normalizzaGeo — parità con public.vini_normalizza", () => {
  it.each([
    ["Piemonte", "piemonte"],
    ["  Valle d'Aosta ", "valle d aosta"],
    ["Emilia-Romagna", "emilia romagna"],
    ["Württemberg", "wurttemberg"],
    ["Curaçao", "curacao"],
    ["España", "espana"],
    ["Mosel-Saar-Ruwer", "mosel saar ruwer"],
    ["Straße", "strasse"],
    ["", ""],
  ])("%j -> %j", (ingresso, atteso) => {
    expect(normalizzaGeo(ingresso)).toBe(atteso);
  });
});

describe("trovaPaese", () => {
  it("riconosce codice ISO, nome italiano e alias, senza distinguere maiuscole", () => {
    expect(trovaPaese(GEO, "FR")?.iso).toBe("FR");
    expect(trovaPaese(GEO, "fr")?.iso).toBe("FR");
    expect(trovaPaese(GEO, "Francia")?.iso).toBe("FR");
    expect(trovaPaese(GEO, "France")?.iso).toBe("FR");
    expect(trovaPaese(GEO, " germany ")?.iso).toBe("DE");
    expect(trovaPaese(GEO, "España")?.iso).toBe("ES");
  });

  it("non indovina: un nome ignoto o vuoto non è un paese", () => {
    expect(trovaPaese(GEO, "Atlantide")).toBeNull();
    expect(trovaPaese(GEO, "")).toBeNull();
    expect(trovaPaese(GEO, "Franci")).toBeNull();
  });
});

describe("regioniDelPaese", () => {
  it("restituisce solo le regioni compatibili, nell'ordine ricevuto", () => {
    expect(regioniDelPaese(GEO, "IT").map((r) => r.nome)).toEqual([
      "Piemonte", "Toscana", "Sicilia", "Emilia-Romagna", "Valle d'Aosta",
    ]);
    expect(regioniDelPaese(GEO, "FR").map((r) => r.nome)).toEqual(["Bordeaux", "Borgogna", "Mosella"]);
    expect(regioniDelPaese(GEO, "DE").map((r) => r.nome)).toEqual(["Mosella", "Rheingau"]);
  });

  it("un paese senza regioni, o ignoto, dà un elenco vuoto", () => {
    expect(regioniDelPaese(GEO, "GE")).toEqual([]);
    expect(regioniDelPaese(GEO, "ZZ")).toEqual([]);
    expect(regioniDelPaese(GEO, "")).toEqual([]);
  });
});

describe("trovaRegione", () => {
  it("risolve nome canonico e sinonimi dentro il paese", () => {
    expect(trovaRegione(GEO, "IT", "Piedmont")).toEqual({ tipo: "trovata", paese: "IT", regione: "Piemonte" });
    expect(trovaRegione(GEO, "IT", "tuscany")).toEqual({ tipo: "trovata", paese: "IT", regione: "Toscana" });
    expect(trovaRegione(GEO, "IT", "Emilia Romagna")).toEqual({ tipo: "trovata", paese: "IT", regione: "Emilia-Romagna" });
    expect(trovaRegione(GEO, "FR", "Burgundy")).toEqual({ tipo: "trovata", paese: "FR", regione: "Borgogna" });
    expect(trovaRegione(GEO, "FR", "Bourgogne")).toEqual({ tipo: "trovata", paese: "FR", regione: "Borgogna" });
    expect(trovaRegione(GEO, "DE", "Mosel")).toEqual({ tipo: "trovata", paese: "DE", regione: "Mosella" });
  });

  it("senza paese ricava il paese solo se il nome è unico", () => {
    expect(trovaRegione(GEO, null, "Piedmont")).toEqual({ tipo: "trovata", paese: "IT", regione: "Piemonte" });
    expect(trovaRegione(GEO, null, "Rioja")).toEqual({ tipo: "trovata", paese: "ES", regione: "Rioja" });
    expect(trovaRegione(GEO, null, "Mendoza")).toEqual({ tipo: "trovata", paese: "AR", regione: "Mendoza" });
  });

  it("un nome omonimo in due paesi è ambiguo senza paese e si risolve col paese", () => {
    expect(trovaRegione(GEO, null, "Mosella")).toEqual({ tipo: "ambigua" });
    expect(trovaRegione(GEO, "DE", "Mosella")).toEqual({ tipo: "trovata", paese: "DE", regione: "Mosella" });
    expect(trovaRegione(GEO, "FR", "Mosella")).toEqual({ tipo: "trovata", paese: "FR", regione: "Mosella" });
    // L'alias vale solo nel proprio paese: Mosel è tedesco, Moselle francese.
    expect(trovaRegione(GEO, "FR", "Mosel")).toEqual({ tipo: "sconosciuta" });
    expect(trovaRegione(GEO, "DE", "Moselle")).toEqual({ tipo: "sconosciuta" });
  });

  it("rifiuta le coppie incoerenti: la regione non migra di paese", () => {
    expect(trovaRegione(GEO, "IT", "Bordeaux")).toEqual({ tipo: "sconosciuta" });
    expect(trovaRegione(GEO, "FR", "Toscana")).toEqual({ tipo: "sconosciuta" });
    expect(trovaRegione(GEO, "DE", "California")).toEqual({ tipo: "sconosciuta" });
    expect(trovaRegione(GEO, "AR", "Rioja")).toEqual({ tipo: "sconosciuta" });
    expect(trovaRegione(GEO, "ES", "La Rioja")).toEqual({ tipo: "sconosciuta" });
  });

  it("un refuso o una traduzione non elencata non sono sinonimi", () => {
    expect(trovaRegione(GEO, null, "Toscanaa")).toEqual({ tipo: "sconosciuta" });
    expect(trovaRegione(GEO, "IT", "Piemont")).toEqual({ tipo: "sconosciuta" });
    expect(trovaRegione(GEO, "IT", "Tuscani")).toEqual({ tipo: "sconosciuta" });
    expect(trovaRegione(GEO, "IT", "")).toEqual({ tipo: "sconosciuta" });
  });
});

describe("risolviProvenienza", () => {
  it("paese e regione compatibili: completa, con i valori canonici", () => {
    expect(risolviProvenienza(GEO, { paese: "France", regione: "Burgundy" })).toEqual({
      stato: "completa", paese: "FR", regione: "Borgogna",
    });
    expect(risolviProvenienza(GEO, { paese: "", regione: "Piedmont" })).toEqual({
      stato: "completa", paese: "IT", regione: "Piemonte",
    });
  });

  it("solo il paese: la regione resta da completare, mai inventata", () => {
    expect(risolviProvenienza(GEO, { paese: "Georgia", regione: "" })).toEqual({
      stato: "solo_paese", paese: "GE", regione: null,
    });
    expect(risolviProvenienza(GEO, { paese: "Italy", regione: "" })).toEqual({
      stato: "solo_paese", paese: "IT", regione: null,
    });
  });

  it("niente: nessun valore, nessun paese di ripiego", () => {
    expect(risolviProvenienza(GEO, { paese: "", regione: "" })).toEqual({
      stato: "nessuna", paese: null, regione: null,
    });
  });

  it("incerto o incoerente: nessun valore si inventa e nessuno si perde in silenzio", () => {
    // Regione ambigua senza paese: né paese né regione.
    expect(risolviProvenienza(GEO, { paese: "", regione: "Mosella" })).toEqual({
      stato: "incerta", paese: null, regione: null,
    });
    // Coppia incoerente: il paese resta (è un fatto dichiarato), la regione no.
    expect(risolviProvenienza(GEO, { paese: "Italia", regione: "Bordeaux" })).toEqual({
      stato: "incerta", paese: "IT", regione: null,
    });
    // Paese ignoto con regione che esiste: si usa la regione per ricavare il paese solo se unica.
    expect(risolviProvenienza(GEO, { paese: "Atlantide", regione: "Mendoza" })).toEqual({
      stato: "incerta", paese: null, regione: null,
    });
  });
});

describe("nomiRegioniDistinti", () => {
  it("un nome omonimo in due paesi compare una volta, nell'ordine della tassonomia", () => {
    const nomi = nomiRegioniDistinti(GEO);
    expect(nomi.filter((n) => n === "Mosella")).toHaveLength(1);
    expect(nomi.slice(0, 3)).toEqual(["Piemonte", "Toscana", "Sicilia"]);
  });
});

describe("normalizzaGeo — parità completa con la tabella di public.vini_normalizza", () => {
  // La tabella si legge dalla migration che definisce la funzione: se qualcuno la cambia, questo test lo vede.
  const sql = readFileSync(
    new URL("../../../../supabase/migrations/20261121100000_wi_006b_motore_ricerca_vini.sql", import.meta.url),
    "utf8",
  );
  const origine = /'(àáâãäåāèéêëēìíîïīòóôõöøōùúûüūçćčñńýÿšśžźżłđ)'/.exec(sql)?.[1] ?? "";
  const arrivo = ["aaaaaaaeeeeeiiiiiooooooouuuuuccc", "nnyyssz", "zzld"].join("");

  it("la tabella ha 43 caratteri e corrisponde 1 a 1", () => {
    expect([...origine].length).toBe(43);
    expect(arrivo.length).toBe(43);
  });

  it("ogni carattere, minuscolo e maiuscolo, dà lo stesso risultato del database", () => {
    [...origine].forEach((c, i) => {
      expect(normalizzaGeo(c)).toBe(arrivo[i]);
      expect(normalizzaGeo(c.toUpperCase())).toBe(arrivo[i]);
    });
  });

  it("le legature e la ß sono sostituite prima del confronto, come nel database", () => {
    expect(normalizzaGeo("Æ œ ß")).toBe("ae oe ss");
  });
});

describe("regione omonima di un paese", () => {
  it("senza paese, il nome di un paese non deduce una regione (Georgia resta un paese)", () => {
    expect(trovaRegione({ ...GEO, regioni: [...GEO.regioni, { paese: "US", nome: "Georgia", alias: [] }] }, null, "Georgia")).toEqual({
      tipo: "sconosciuta",
    });
  });

  it("con il paese, la stessa regione omonima si trova", () => {
    const geo = { ...GEO, regioni: [...GEO.regioni, { paese: "US", nome: "Georgia", alias: [] }] };
    expect(trovaRegione(geo, "US", "Georgia")).toEqual({ tipo: "trovata", paese: "US", regione: "Georgia" });
  });
});
