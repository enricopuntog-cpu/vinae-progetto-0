import { describe, expect, it } from "bun:test";
import { analizzaCodice, cifraDiControllo, messaggioCodice, ripulisciCodice, stessoArticolo } from "./gtin";

/** Implementazione indipendente del controllo (somma pesata da sinistra) per non provare la funzione con se stessa. */
const controlloDaSinistra = (dati: string): number => {
  const n = dati.length;
  let s = 0;
  for (let i = 0; i < n; i++) s += Number(dati[i]) * ((n - i) % 2 === 1 ? 3 : 1);
  return (10 - (s % 10)) % 10;
};
const conControllo = (dati: string): string => `${dati}${controlloDaSinistra(dati)}`;

// Codici sintetici ben formati (esempi pubblici GS1, nessuna associazione a vini reali).
const EAN13 = "4006381333931";
const UPCA = "036000291452";
const EAN8 = "96385074";
const GTIN14_CONFEZIONE = "10614141000415";

describe("cifra di controllo", () => {
  it("coincide con l'implementazione indipendente su 500 prefissi di ogni lunghezza", () => {
    let seme = 12345;
    const casuale = () => (seme = (seme * 1103515245 + 12345) & 0x7fffffff);
    for (const lunghezza of [7, 11, 12, 13]) {
      for (let i = 0; i < 125; i++) {
        const dati = Array.from({ length: lunghezza }, () => casuale() % 10).join("");
        expect(cifraDiControllo(dati)).toBe(controlloDaSinistra(dati));
      }
    }
  });
  it("i codici di esempio sono validi e cambiare una sola cifra li rende non validi (ogni posizione, ogni cifra)", () => {
    for (const codice of [EAN13, UPCA, EAN8, GTIN14_CONFEZIONE]) {
      expect(analizzaCodice(codice).valido).toBe(true);
      for (let pos = 0; pos < codice.length; pos++) {
        for (let d = 0; d < 10; d++) {
          if (String(d) === codice[pos]) continue;
          const alterato = `${codice.slice(0, pos)}${d}${codice.slice(pos + 1)}`;
          if (/^0+$/.test(alterato)) continue;
          expect(analizzaCodice(alterato).valido).toBe(false);
        }
      }
    }
  });
});

describe("analizzaCodice: formati", () => {
  it("riconosce EAN-8, UPC-A, EAN-13 e GTIN-14", () => {
    const formati = [EAN8, UPCA, EAN13, GTIN14_CONFEZIONE].map((c) => {
      const e = analizzaCodice(c);
      return e.valido ? e.formato : e.motivo;
    });
    expect(formati).toEqual(["EAN-8", "UPC-A", "EAN-13", "GTIN-14"]);
  });

  it("la chiave di confronto ha sempre 14 cifre", () => {
    for (const c of [EAN8, UPCA, EAN13, GTIN14_CONFEZIONE]) {
      const e = analizzaCodice(c);
      expect(e.valido && e.chiave14.length).toBe(14);
    }
  });

  it("conserva il codice digitato con gli zeri iniziali (grezzo) e lo distingue dalla chiave normalizzata", () => {
    const e = analizzaCodice(UPCA);
    expect(e.valido && e.grezzo).toBe("036000291452");
    expect(e.valido && e.chiave14).toBe("00036000291452");
  });

  it("UPC-A, il suo EAN-13 con lo zero davanti e il GTIN-14 con indicatore 0 sono lo stesso articolo", () => {
    const ean13 = `0${UPCA}`;
    const gtin14 = `00${UPCA}`;
    expect(analizzaCodice(ean13).valido).toBe(true);
    expect(analizzaCodice(gtin14).valido).toBe(true);
    expect(stessoArticolo(UPCA, ean13)).toBe(true);
    expect(stessoArticolo(UPCA, gtin14)).toBe(true);
    expect(stessoArticolo(UPCA, EAN13)).toBe(false);
  });

  it("un EAN-8 con gli zeri davanti e lo stesso articolo, ma non lo e un altro codice che finisce con le stesse cifre", () => {
    expect(stessoArticolo(EAN8, `00000${EAN8}`)).toBe(true);
    expect(stessoArticolo(EAN8, `1${EAN8}`)).toBe(false);
  });
});

describe("analizzaCodice: livello di confezionamento", () => {
  it("EAN-13, UPC-A ed EAN-8 sono articoli singoli e hanno il GTIN-13", () => {
    for (const c of [EAN13, UPCA, EAN8]) {
      const e = analizzaCodice(c);
      expect(e.valido && e.livello).toBe("unita");
      expect(e.valido && e.gtin13?.length).toBe(13);
      expect(e.valido && e.unitaContenutaProbabile).toBeNull();
    }
  });

  it("GTIN-14 con indicatore 1-8 è una confezione, non la bottiglia, e dedude (senza affermare) l'articolo contenuto", () => {
    const e = analizzaCodice(GTIN14_CONFEZIONE);
    expect(e.valido && e.livello).toBe("confezione");
    expect(e.valido && e.gtin13).toBeNull();
    const contenuta = e.valido ? e.unitaContenutaProbabile : null;
    expect(contenuta).toBe(conControllo("061414100041"));
    expect(analizzaCodice(contenuta!).valido).toBe(true);
  });

  it("per ogni indicatore 1-8 la confezione e valida e distinta dall'articolo con lo stesso corpo", () => {
    const corpo = "061414100041";
    const articolo = analizzaCodice(conControllo(corpo));
    for (let ind = 1; ind <= 8; ind++) {
      const e = analizzaCodice(conControllo(`${ind}${corpo}`));
      expect(e.valido && e.livello).toBe("confezione");
      expect(e.valido && articolo.valido && e.chiave14 !== articolo.chiave14).toBe(true);
    }
  });

  it("GTIN-14 con indicatore 0 è un articolo singolo; con indicatore 9 è a misura variabile", () => {
    const zero = analizzaCodice(conControllo("0061414100041"));
    const nove = analizzaCodice(conControllo("9061414100041"));
    expect(zero.valido && zero.livello).toBe("unita");
    expect(nove.valido && nove.livello).toBe("misura_variabile");
  });
});

describe("analizzaCodice: ambito", () => {
  it("un prefisso GS1 ordinario e globale", () => {
    const e = analizzaCodice(EAN13);
    expect(e.valido && e.ambito).toBe("globale");
  });
  it("i prefissi 020-029, 040-049 e 200-299 sono a uso interno del negozio", () => {
    for (const prefisso of ["020", "029", "040", "049", "200", "250", "299"]) {
      const e = analizzaCodice(conControllo(`${prefisso}123456789`));
      expect(e.valido && e.ambito).toBe("uso_interno");
    }
  });
  it("i confini 019, 030, 039, 050, 199 e 300 restano globali", () => {
    for (const prefisso of ["019", "030", "039", "050", "199", "300"]) {
      const e = analizzaCodice(conControllo(`${prefisso}123456789`));
      expect(e.valido && e.ambito).toBe("globale");
    }
  });
});

describe("analizzaCodice: non validi", () => {
  it("vuoto o solo spazi", () => {
    expect(analizzaCodice("")).toMatchObject({ valido: false, motivo: "vuoto" });
    expect(analizzaCodice("  \t ")).toMatchObject({ valido: false, motivo: "vuoto" });
  });
  it("lettere e simboli", () => {
    for (const t of ["40063813339A1", "abc", "4006381333931x", "4006381.333931", "4006381,333931"]) {
      expect(analizzaCodice(t)).toMatchObject({ valido: false, motivo: "caratteri_non_validi" });
    }
  });
  it("lunghezze diverse da 8, 12, 13 e 14", () => {
    for (const n of [1, 5, 7, 9, 10, 11, 15, 18]) {
      const c = "1".repeat(n);
      expect(analizzaCodice(c)).toMatchObject({ valido: false, motivo: "lunghezza_non_valida" });
    }
  });
  it("cifra di controllo errata: dice quale sarebbe stata", () => {
    const sbagliato = `${EAN13.slice(0, 12)}0`;
    const e = analizzaCodice(sbagliato);
    expect(e).toMatchObject({ valido: false, motivo: "cifra_di_controllo_errata", cifraAttesa: 1 });
  });
  it("un codice di soli zeri non è un codice", () => {
    for (const z of ["00000000", "000000000000", "0000000000000", "00000000000000"]) {
      expect(analizzaCodice(z)).toMatchObject({ valido: false, motivo: "codice_nullo" });
    }
  });
  it("ogni errore ha un messaggio leggibile e un codice valido non ne ha", () => {
    for (const t of ["", "abc", "123", "4006381333930", "0000000000000"]) {
      const m = messaggioCodice(analizzaCodice(t));
      expect(typeof m).toBe("string");
      expect(m!.length).toBeGreaterThan(20);
    }
    expect(messaggioCodice(analizzaCodice(EAN13))).toBeNull();
  });
});

describe("ripulisciCodice: input reale", () => {
  it("toglie spazi, trattini e separatori invisibili e normalizza le cifre a larghezza piena", () => {
    expect(ripulisciCodice(" 4006 3813-33931 ")).toBe(EAN13);
    expect(ripulisciCodice(`4006​381333931`)).toBe(EAN13);
    expect(ripulisciCodice("４００６３８１３３３９３１")).toBe(EAN13);
    expect(analizzaCodice("４００６３８１３３３９３１").valido).toBe(true);
  });
  it("non toglie le lettere: un codice con lettere non diventa valido", () => {
    expect(ripulisciCodice("40063O1333931")).toBe("40063O1333931");
    expect(analizzaCodice("40063O1333931").valido).toBe(false);
  });
  it("non interpreta un numero come numero: gli zeri iniziali non si perdono", () => {
    const e = analizzaCodice("0036000291452");
    expect(e.valido && e.grezzo).toBe("0036000291452");
  });
  it("un testo lungo non e un codice (nessun blocco sull'input arbitrario)", () => {
    const e = analizzaCodice("1".repeat(100_000));
    expect(e).toMatchObject({ valido: false, motivo: "lunghezza_non_valida" });
  });
});
