import { describe, expect, it } from "bun:test";
import { LUNGHEZZA_MASSIMA_DESCRIZIONE, interpretaDomanda, normalizzaParole } from "./interprete";

describe("WI-EXECUTION-14 / C — interprete deterministico della descrizione", () => {
  it("«un rosso toscano»: colore e luogo sono vincoli, l'aggettivo è un'equivalenza dichiarata", () => {
    const i = interpretaDomanda("Un rosso toscano");
    expect(i.vincoli).toEqual({ colore: "red", stile: null, luoghi: ["Toscana"], parole: [] });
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

  it("annata e formato sono preferenze dichiarate, MAI filtri: il catalogo canonico non li ha", () => {
    const i = interpretaDomanda("Barolo 2015 magnum");
    expect(i.vincoli).toEqual({ colore: null, stile: null, luoghi: [], parole: ["barolo"] });
    expect(i.preferenze).toEqual([
      { tipo: "annata", valore: "2015" },
      { tipo: "formato", valore: "magnum (1,5 l)" },
    ]);
  });

  it("gusto, abbinamento, prezzo, invecchiamento: dichiarati non interpretabili e mai trasformati in filtri", () => {
    const i = interpretaDomanda("rosso corposo da abbinare alla carne, economico, invecchiato");
    expect(i.vincoli).toEqual({ colore: "red", stile: null, luoghi: [], parole: [] });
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

  it("il vitigno non è un attributo del catalogo: si cerca solo come parola del nome e lo si dichiara", () => {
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
    expect(i.vincoli.parole).toContain("etna");
  });
  it("«75cl» e «750ml» sono un formato dichiarato, non una parola del nome", () => {
    for (const m of ["75cl", "750ml"]) {
      const i = interpretaDomanda(`rosso toscano ${m}`);
      expect(i.vincoli.parole).toEqual([]);
      expect(i.preferenze).toContainEqual({ tipo: "formato", valore: m });
    }
  });
});
