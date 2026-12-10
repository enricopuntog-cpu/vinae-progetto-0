import { describe, expect, it } from "bun:test";
import { LUNGHEZZA_MASSIMA_DESCRIZIONE, interpretaDomanda, normalizzaParole } from "./interprete";

describe("WI-EXECUTION-14 / C — interprete deterministico della descrizione", () => {
  it("«un rosso toscano»: colore e luogo sono vincoli, l'aggettivo è un'equivalenza dichiarata", () => {
    const i = interpretaDomanda("Un rosso toscano");
    expect(i.vincoli).toMatchObject({ colore: "red", stile: null, luoghi: ["Toscana"], parole: [], annata: null, formatoMl: null, denominazione: null });
    expect(i.equivalenze).toContainEqual({ da: "toscano", a: "Toscana" });
    expect(i.eseguibile).toBe(true);
    expect(i.nonInterpretabili).toEqual([]);
  });

  it("«bollicine francesi»: sinonimo di stile e di paese, tutto dichiarato", () => {
    const i = interpretaDomanda("bollicine francesi");
    expect(i.vincoli).toMatchObject({ stile: "sparkling", luoghi: ["Francia"], colore: null });
    expect(i.equivalenze).toEqual([
      { da: "bollicine", a: "spumante" },
      { da: "francesi", a: "Francia" },
    ]);
  });

  it("luoghi di più parole e con apostrofo si riconoscono", () => {
    expect(interpretaDomanda("bianco Friuli Venezia Giulia").vincoli).toMatchObject({ colore: "white", luoghi: ["Friuli-Venezia Giulia"] });
    expect(interpretaDomanda("rosso Valle d'Aosta").vincoli.luoghi).toEqual(["Valle d'Aosta"]);
    expect(interpretaDomanda("vino della Nuova Zelanda").vincoli.luoghi).toEqual(["Nuova Zelanda"]);
  });

  it("annata, formato e denominazione sono vincoli ESPLICITI (WI-EXECUTION-17 E): vengono mostrati e inviati, mai scartati", () => {
    const i = interpretaDomanda("Barolo 2015 magnum");
    expect(i.vincoli).toEqual({
      colore: null, stile: null, luoghi: [], parole: [], annata: 2015, nonMillesimato: false, formatoMl: 1500, denominazione: "Barolo", vitigno: null,
    });
    expect(i.preferenze).toEqual([]);
    expect(i.eseguibile).toBe(true);
  });

  it("gusto, abbinamento, prezzo, invecchiamento: dichiarati non interpretabili e mai trasformati in filtri", () => {
    const i = interpretaDomanda("rosso corposo da abbinare alla carne, economico, invecchiato");
    expect(i.vincoli).toMatchObject({ colore: "red", stile: null, luoghi: [], parole: [], annata: null, formatoMl: null, denominazione: null });
    const testo = i.nonInterpretabili.join(" | ");
    expect(testo).toContain("gusto");
    expect(testo).toContain("abbinamento");
    expect(testo).toContain("prezzo");
    expect(testo).toContain("invecchiamento");
  });

  it("solo concetti non interpretabili: nessuna ricerca da fare, ma il motivo è detto", () => {
    const i = interpretaDomanda("dolce e fruttato");
    expect(i.eseguibile).toBe(false);
    expect(i.nonInterpretabili.length).toBe(2);
  });

  it("senza dizionario il vitigno non è un vincolo: si cerca solo come parola del nome e lo si dichiara", () => {
    const i = interpretaDomanda("Sangiovese toscano");
    expect(i.vincoli.parole).toEqual(["sangiovese"]);
    expect(i.vincoli.luoghi).toEqual(["Toscana"]);
    expect(i.nonInterpretabili.join(" ")).toContain("vitigno");
    expect(i.nonInterpretabili.join(" ")).toContain("solo come parola del nome");
  });

  it("colori o stili in contrasto non diventano filtri: non si sceglie al posto dell'utente", () => {
    const c = interpretaDomanda("rosso e bianco");
    expect(c.vincoli.colore).toBeNull();
    expect(c.eseguibile).toBe(false);
    expect(c.nonInterpretabili.join(" ")).toContain("colori in contrasto");
    const s = interpretaDomanda("spumante fermo toscano");
    expect(s.vincoli.stile).toBeNull();
    expect(s.vincoli.luoghi).toEqual(["Toscana"]);
  });

  it("«Greco di Tufo» non è la Grecia: parola ambigua = parola del nome", () => {
    const i = interpretaDomanda("Greco di Tufo");
    expect(i.vincoli.luoghi).toEqual([]);
    expect(i.vincoli.parole).toContain("tufo");
  });

  it("«frizzante» non è «spumante»: non si equipara, si dichiara", () => {
    const i = interpretaDomanda("frizzante");
    expect(i.vincoli.stile).toBeNull();
    expect(i.eseguibile).toBe(false);
  });

  it("articoli, verbi della richiesta, numeri e parole troppo corte non sono parole del nome", () => {
    expect(interpretaDomanda("vorrei un vino di 12 ml da una cantina").vincoli.parole).toEqual([]);
    expect(interpretaDomanda("").eseguibile).toBe(false);
    expect(interpretaDomanda("   ").eseguibile).toBe(false);
  });

  it("limiti: al massimo 5 luoghi e 4 parole, e lo dichiara; la descrizione è ritagliata", () => {
    const luoghi = interpretaDomanda("toscana piemonte sicilia veneto puglia umbria");
    expect(luoghi.vincoli.luoghi.length).toBe(5);
    expect(luoghi.nonInterpretabili.join(" ")).toContain("troppi luoghi");
    const parole = interpretaDomanda("alfa beta gamma delta epsilon");
    expect(parole.vincoli.parole).toEqual(["alfa", "beta", "gamma", "delta"]);
    expect(interpretaDomanda("a".repeat(500)).testo.length).toBe(LUNGHEZZA_MASSIMA_DESCRIZIONE);
  });

  it("è deterministico e non modifica l'ingresso: stessa descrizione, stessa interpretazione", () => {
    const a = interpretaDomanda("Rosso Piemontese Barolo");
    const b = interpretaDomanda("Rosso Piemontese Barolo");
    expect(a).toEqual(b);
  });

  it("la normalizzazione toglie accenti, apostrofi e punteggiatura", () => {
    expect(normalizzaParole("Rosé d'Orsay, Château!")).toEqual(["rose", "d", "orsay", "chateau"]);
  });
});

describe("parole spurie e misure (revisione WI-EXECUTION-14)", () => {
  it("le preposizioni apostrofate non diventano parole obbligatorie del nome", () => {
    const i = interpretaDomanda("vino dell'Etna");
    expect(i.vincoli.parole).not.toContain("dell");
    expect(i.vincoli.denominazione).toBe("Etna");
  });
  it("«75cl» e «750ml» sono il formato 750 ml (vincolo), non una parola del nome", () => {
    for (const m of ["75cl", "750ml"]) {
      const i = interpretaDomanda(`rosso toscano ${m}`);
      expect(i.vincoli.parole).toEqual([]);
      expect(i.vincoli.formatoMl).toBe(750);
      expect(i.preferenze).toEqual([]);
    }
  });
});

describe("annata, non millesimato, formato, denominazione (WI-EXECUTION-17 E)", () => {
  const senza = { colore: null, stile: null, luoghi: [], parole: [], annata: null, nonMillesimato: false, formatoMl: null, denominazione: null, vitigno: null };

  it("un'annata esatta diventa un vincolo; più annate diverse non ne applicano nessuna e lo dicono", () => {
    expect(interpretaDomanda("rosso 2015").vincoli).toMatchObject({ colore: "red", annata: 2015 });
    const i = interpretaDomanda("rosso 2015 2016");
    expect(i.vincoli.annata).toBeNull();
    expect(i.nonInterpretabili.join(" ")).toContain("più annate");
    expect(interpretaDomanda("rosso 2015 2015").vincoli.annata).toBe(2015);
  });

  it("«non millesimato», «senza annata» e «NV» sono lo stesso vincolo; con un'annata sono una contraddizione e nessuno si applica", () => {
    for (const t of ["spumante non millesimato", "spumante senza annata", "spumante NV"]) {
      expect(interpretaDomanda(t).vincoli).toMatchObject({ stile: "sparkling", nonMillesimato: true, annata: null });
    }
    const i = interpretaDomanda("spumante NV 2015");
    expect(i.vincoli).toMatchObject({ nonMillesimato: false, annata: null });
    expect(i.nonInterpretabili.join(" ")).toContain("contraddizione");
  });

  it("i formati con un volume univoco sono vincoli in millilitri; quelli ambigui restano dichiarati e non filtrano", () => {
    expect(interpretaDomanda("rosso magnum").vincoli.formatoMl).toBe(1500);
    expect(interpretaDomanda("rosso mezza bottiglia").vincoli.formatoMl).toBe(375);
    expect(interpretaDomanda("rosso 1,5 l").vincoli.formatoMl).toBe(1500);
    expect(interpretaDomanda("rosso 0,75 l").vincoli.formatoMl).toBe(750);
    expect(interpretaDomanda("rosso 37,5cl").vincoli.formatoMl).toBe(375);
    expect(interpretaDomanda("rosso 3 litri").vincoli.formatoMl).toBe(3000);
    const j = interpretaDomanda("rosso jeroboam");
    expect(j.vincoli.formatoMl).toBeNull();
    expect(j.preferenze[0]).toMatchObject({ tipo: "formato" });
    const piu = interpretaDomanda("rosso magnum 75cl");
    expect(piu.vincoli.formatoMl).toBeNull();
    expect(piu.nonInterpretabili.join(" ")).toContain("più formati");
  });

  it("una misura che non è un formato possibile non diventa un vincolo", () => {
    for (const t of ["rosso 0,3 cl", "rosso 0 l"]) {
      const i = interpretaDomanda(t);
      expect(i.vincoli.formatoMl).toBeNull();
      expect(i.preferenze.some((p) => p.tipo === "formato")).toBe(true);
    }
  });

  it("le denominazioni note sono un vincolo (sequenza più lunga prima), non una parola del nome; una sola per richiesta", () => {
    expect(interpretaDomanda("Chianti Classico rosso").vincoli).toMatchObject({ colore: "red", denominazione: "Chianti Classico", parole: [] });
    expect(interpretaDomanda("Chianti").vincoli.denominazione).toBe("Chianti");
    expect(interpretaDomanda("Brunello di Montalcino").vincoli.denominazione).toBe("Brunello di Montalcino");
    expect(interpretaDomanda("St Emilion rosso").vincoli.denominazione).toBe("Saint-Emilion");
    const due = interpretaDomanda("Barolo Barbaresco");
    expect(due.vincoli.denominazione).toBeNull();
    expect(due.nonInterpretabili.join(" ")).toContain("più denominazioni");
    expect(interpretaDomanda("Barolo").equivalenze).toEqual([]);
  });

  it("senza questi elementi i vincoli nuovi restano vuoti; senza dizionario il vitigno resta una parola del nome, dichiarata", () => {
    expect(interpretaDomanda("rosso toscano").vincoli).toEqual({ ...senza, colore: "red", luoghi: ["Toscana"] });
    const v = interpretaDomanda("Sangiovese 2018");
    expect(v.vincoli).toMatchObject({ annata: 2018, parole: ["sangiovese"] });
    expect(v.vincoli.vitigno).toBeNull();
    expect(v.nonInterpretabili.join(" ")).toContain("dizionario dei vitigni non disponibile");
  });

  it("solo un'annata o solo una denominazione è già una ricerca eseguibile; la richiesta ostile non rompe nulla", () => {
    expect(interpretaDomanda("2015").eseguibile).toBe(true);
    expect(interpretaDomanda("NV").eseguibile).toBe(true);
    expect(interpretaDomanda("Barolo").eseguibile).toBe(true);
    expect(interpretaDomanda("1,5 l").eseguibile).toBe(true);
    const e = interpretaDomanda("x'; drop table y; -- 99999999999 l 1e9 cl ,l .5 l");
    expect(e.vincoli.formatoMl).toBeNull();
  });
});
