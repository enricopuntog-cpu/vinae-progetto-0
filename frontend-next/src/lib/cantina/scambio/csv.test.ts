import { describe, expect, test } from "bun:test";
import { iniziaConFormula, leggiCsv, neutralizzaFormula, scriviCsv, togliNeutralizzazione, LIMITI_FILE } from "./csv";

describe("lettura CSV", () => {
  test("riconosce punto e virgola, virgola e tabulazione, con o senza BOM e CRLF", () => {
    for (const [d, testo] of [[";", "a;b\r\n1;2"], [",", "a,b\n1,2"], ["\t", "\uFEFFa\tb\r1\t2"]] as const) {
      const r = leggiCsv(testo);
      expect(r.ok && r.delimitatore).toBe(d);
      expect(r.ok && r.righe).toEqual([["a", "b"], ["1", "2"]]);
    }
  });

  test("celle tra virgolette con separatore, a capo e virgolette raddoppiate", () => {
    const r = leggiCsv('x;y\n"a;b";"riga1\nriga2 ""citata"""');
    expect(r.ok && r.righe[1]).toEqual(["a;b", 'riga1\nriga2 "citata"']);
  });

  test("scarta le righe vuote e rifiuta virgolette non chiuse, file vuoto, troppo grande, troppe righe e colonne", () => {
    expect(leggiCsv("a;b\n;\n\n1;2\n")).toMatchObject({ ok: true, righe: [["a", "b"], ["1", "2"]] });
    expect(leggiCsv('a;b\n"1;2')).toEqual({ ok: false, errore: "virgolette_non_chiuse" });
    expect(leggiCsv("  \n ")).toEqual({ ok: false, errore: "vuoto" });
    expect(leggiCsv("a".repeat(LIMITI_FILE.byte + 1))).toEqual({ ok: false, errore: "troppo_grande" });
    expect(leggiCsv("a\n" + "x\n".repeat(LIMITI_FILE.righeDati + 1))).toEqual({ ok: false, errore: "troppe_righe" });
    expect(leggiCsv(Array.from({ length: LIMITI_FILE.colonne + 1 }, (_, i) => `c${i}`).join(";"))).toEqual({ ok: false, errore: "troppe_colonne" });
  });

  test("il separatore dentro le virgolette dell'intestazione non conta", () => {
    expect(leggiCsv('"a,b,c";d\n1;2')).toMatchObject({ ok: true, delimitatore: ";" });
  });
});

describe("protezione dalle formule", () => {
  test("riconosce i caratteri che un foglio di calcolo esegue", () => {
    for (const c of ["=SUM(A1)", "+1", "-1", "@cmd", "\tx", "\rx"]) expect(iniziaConFormula(c)).toBe(true);
    for (const c of ["", "Barolo", "'=x", " =x", "1=1"]) expect(iniziaConFormula(c)).toBe(false);
  });

  test("l'esportazione mette l'apice davanti al testo pericoloso e non altera il resto", () => {
    expect(neutralizzaFormula('=HYPERLINK("http://x")')).toBe(`'=HYPERLINK("http://x")`);
    expect(neutralizzaFormula("Sassicaia")).toBe("Sassicaia");
    const csv = scriviCsv([["=cmd|' /C calc'!A0", "+39 333", "-x", "@SUM(1)", 2019]]);
    expect(csv).toBe("\uFEFF'=cmd|' /C calc'!A0;'+39 333;'-x;'@SUM(1);2019\r\n");
  });

  test("il giro completo restituisce il testo originale", () => {
    const originale = "=1+1";
    const r = leggiCsv(scriviCsv([["x"], [originale]]));
    expect(r.ok && togliNeutralizzazione(r.righe[1]![0]!)).toBe(originale);
  });

  test("togliNeutralizzazione non tocca un apice che non protegge una formula", () => {
    expect(togliNeutralizzazione("'Ndrangheta")).toBe("'Ndrangheta");
    expect(togliNeutralizzazione("'")).toBe("'");
  });

  test("cita le celle con separatore, virgolette e a capo", () => {
    expect(scriviCsv([["a;b", 'di "x"', "r\nr"]], { conBom: false })).toBe('"a;b";"di ""x""";"r\nr"\r\n');
  });
});
