import { describe, expect, test } from "bun:test";
import {
  colonneMancanti, leggiCostoCentesimi, leggiData, leggiFormato, leggiPaese, leggiTipo, mappaturaValida, riconosciColonne, validaRiga,
} from "./colonne";

const OGGI = new Date("2026-12-08T10:00:00Z");
const MAPPA = riconosciColonne(["Produttore", "Vino", "Annata", "Regione", "Paese", "Tipo", "Formato", "Quantità", "Costo", "Data acquisto"]);

describe("intestazioni", () => {
  test("riconosce intestazioni italiane e inglesi, con accenti e punteggiatura", () => {
    const m = riconosciColonne(["Winery", "Wine", "Vintage", "Qty.", "Colore", "Size", "Price (EUR)"]);
    expect(m).toMatchObject({ produttore: 0, nome: 1, annata: 2, quantita: 3, tipo: 4, formato: 5 });
    expect(riconosciColonne(["Quantità", "Cantina"])).toMatchObject({ quantita: 0, produttore: 1 });
  });

  test("una colonna del file non serve due campi e nulla è indovinato per somiglianza", () => {
    const m = riconosciColonne(["Anno", "Anno", "Vinello"]);
    expect(m.annata).toBe(0);
    expect(Object.values(m)).not.toContain(2);
  });

  test("segnala le obbligatorie mancanti e valida una mappatura a mano", () => {
    expect(colonneMancanti(riconosciColonne(["Produttore", "Annata"]))).toEqual(["nome"]);
    expect(mappaturaValida({ produttore: 0, nome: 1, annata: 2 }, 3)).toBe(true);
    expect(mappaturaValida({ produttore: 0, nome: 0, annata: 2 }, 3)).toBe(false);
    expect(mappaturaValida({ produttore: 0, nome: 1, annata: 9 }, 3)).toBe(false);
    expect(mappaturaValida({ produttore: 0, nome: 1 }, 3)).toBe(false);
  });
});

describe("valori", () => {
  test("tipo", () => {
    expect(leggiTipo("Rosé")).toBe("Rosato");
    expect(leggiTipo("Sparkling")).toBe("Bollicine");
    expect(leggiTipo("Passito")).toBe("Dolce");
    expect(leggiTipo("arancione")).toBeNull();
  });

  test("formato: unità, nomi e valori fuori elenco", () => {
    expect(leggiFormato("")).toBe("0,75 L");
    expect(leggiFormato("750 ml")).toBe("0,75 L");
    expect(leggiFormato("75cl")).toBe("0,75 L");
    expect(leggiFormato("0.75")).toBe("0,75 L");
    expect(leggiFormato("1,5 L")).toBe("1,5 L");
    expect(leggiFormato("Magnum")).toBe("1,5 L");
    expect(leggiFormato("37,5 cl")).toBe("0,375 L");
    expect(leggiFormato("2 L")).toBeNull();
  });

  test("costo: formati italiani e inglesi, vuoto = sconosciuto, mai zero inventato", () => {
    expect(leggiCostoCentesimi("")).toEqual({ ok: true, valore: null });
    expect(leggiCostoCentesimi("12,50")).toEqual({ ok: true, valore: 1250 });
    expect(leggiCostoCentesimi("€ 1.200,00")).toEqual({ ok: true, valore: 120000 });
    expect(leggiCostoCentesimi("1,200.50")).toEqual({ ok: true, valore: 120050 });
    expect(leggiCostoCentesimi("0")).toEqual({ ok: true, valore: 0 });
    for (const x of ["-5", "abc", "1.2.3", "99999999"]) expect(leggiCostoCentesimi(x).ok).toBe(false);
  });

  test("data: due formati, giorni impossibili e futuro rifiutati", () => {
    expect(leggiData("2024-05-12", OGGI)).toEqual({ ok: true, valore: "2024-05-12" });
    expect(leggiData("5/3/2021", OGGI)).toEqual({ ok: true, valore: "2021-03-05" });
    expect(leggiData("", OGGI)).toEqual({ ok: true, valore: null });
    for (const x of ["2024-02-30", "31/04/2024", "2030-01-01", "1850-01-01", "ieri"]) expect(leggiData(x, OGGI).ok).toBe(false);
  });

  test("paese: codice ISO o nome noto; il resto è sconosciuto", () => {
    expect(leggiPaese("it")).toBe("IT");
    expect(leggiPaese("Francia")).toBe("FR");
    expect(leggiPaese("Stati Uniti")).toBe("US");
    expect(leggiPaese("Atlantide")).toBeNull();
  });
});

describe("riga", () => {
  const riga = (...c: string[]) => validaRiga(c, MAPPA, OGGI);

  test("riga completa normalizzata", () => {
    const e = riga("  Gaja ", "Barolo  Sperss", "2016", "Piemonte", "Italia", "rosso", "magnum", "3", "250,00", "2024-01-02");
    expect(e).toMatchObject({
      ok: true,
      riga: { produttore: "Gaja", nome: "Barolo Sperss", annata: 2016, regione: "Piemonte", paese: "IT", tipo: "Rosso", formato: "1,5 L", quantita: 3, acquisitionCostCents: 25000, acquiredAt: "2024-01-02" },
    });
  });

  test("minimo: quantità 1, formato standard, costo e data sconosciuti", () => {
    const e = riga("Gaja", "Barolo", "2016", "", "", "Rosso", "", "", "", "");
    expect(e).toMatchObject({ ok: true, riga: { quantita: 1, formato: "0,75 L", acquisitionCostCents: null, acquiredAt: null } });
    expect(e.ok && "paese" in e.riga).toBe(false);
  });

  test("ogni problema è dichiarato per colonna e la riga non è indovinata", () => {
    const e = riga("", "Barolo", "NV", "", "", "viola", "2 L", "0", "-3", "31/02/2024");
    expect(e.ok).toBe(false);
    if (e.ok) return;
    expect(e.problemi.map((p) => p.codice).sort()).toEqual(
      ["costo_non_valido", "data_non_valida", "formato_non_valido", "non_millesimato", "obbligatorio", "quantita_non_valida", "tipo_non_riconosciuto"].sort(),
    );
  });

  test("quantità oltre il limite della porta, annata non numerica e annata futura", () => {
    expect(riga("A", "B", "2016", "", "", "Rosso", "", "121", "", "").ok).toBe(false);
    expect(riga("A", "B", "20l6", "", "", "Rosso", "", "", "", "").ok).toBe(false);
    expect(riga("A", "B", "2099", "", "", "Rosso", "", "", "", "").ok).toBe(false);
  });

  test("testo che inizia con una formula è segnalato e non modificato; con l'apice nostro torna normale", () => {
    const e = riga("=cmd()", "Barolo", "2016", "", "", "Rosso", "", "", "", "");
    expect(e.ok === false && e.problemi.some((p) => p.codice === "formula" && p.colonna === "produttore")).toBe(true);
    const ok = riga("'=cmd()", "Barolo", "2016", "", "", "Rosso", "", "", "", "");
    expect(ok.ok && ok.riga.produttore).toBe("=cmd()");
    expect(riga("+Elle", "Barolo", "2016", "", "", "Rosso", "", "", "", "").ok).toBe(false);
  });

  test("lunghezza e caratteri internazionali", () => {
    expect(riga("A".repeat(121), "B", "2016", "", "", "Rosso", "", "", "", "").ok).toBe(false);
    const e = riga("Château Pétrus", "Grüner Veltliner «Smaragd»", "2019", "Wachau", "Österreich", "Bianco", "", "", "", "");
    expect(e).toMatchObject({ ok: true, riga: { produttore: "Château Pétrus", nome: "Grüner Veltliner «Smaragd»" } });
    expect(e.ok && e.avvisi.map((a) => a.codice)).toEqual(["paese_non_riconosciuto"]);
  });
});
