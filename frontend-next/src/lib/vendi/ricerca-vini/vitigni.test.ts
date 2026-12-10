import { beforeEach, describe, expect, it } from "bun:test";
import { interpretaDomanda } from "./interprete";
import { azzeraDizionarioVitigni, indiceDaDizionario, leggiDizionarioVitigni, type IndiceVitigni } from "./vitigni";
import { cercaPerCaratteristiche } from "./caratteristiche";

// Sottoinsieme fedele del dizionario del catalogo (stessa forma della porta `vitigni_dizionario`): chiavi già normalizzate.
const DIZIONARIO = [
  { nome: "Nebbiolo", chiavi: ["chiavennasca", "nebbiolo", "picotener", "spanna"] },
  { nome: "Syrah", chiavi: ["shiraz", "syrah"] },
  { nome: "Sangiovese", chiavi: ["brunello", "morellino", "nielluccio", "prugnolo gentile", "sangiovese", "sangiovese grosso"] },
  { nome: "Nero d'Avola", chiavi: ["calabrese", "nero d avola"] },
  { nome: "Greco", chiavi: ["greco"] },
  { nome: "Cabernet Sauvignon", chiavi: ["cabernet sauvignon"] },
  { nome: "Cabernet Franc", chiavi: ["cabernet franc"] },
  { nome: "Barbera", chiavi: ["barbera"] },
  { nome: "Moscato Bianco", chiavi: ["moscato bianco", "muscat blanc a petits grains"] },
];
const IDX = indiceDaDizionario(DIZIONARIO) as IndiceVitigni;

describe("dizionario dei vitigni (porta del catalogo, mai una copia)", () => {
  beforeEach(() => azzeraDizionarioVitigni());

  it("legge solo forme valide e scarta il resto", () => {
    expect(indiceDaDizionario(null)).toBeNull();
    expect(indiceDaDizionario([])).toBeNull();
    expect(indiceDaDizionario([{ nome: "", chiavi: ["x"] }, { nome: "Y" }, { nome: "Z", chiavi: [1, null] }])).toBeNull();
    expect(IDX.chiavi.get("shiraz")).toBe("Syrah");
    expect(IDX.paroleMassime).toBe(5);
  });

  it("lo legge una volta per client e riprova dopo un errore", async () => {
    let chiamate = 0;
    let guasto = true;
    const client = {
      rpc: async () => {
        chiamate++;
        return guasto ? { data: null, error: { code: "x" } } : { data: DIZIONARIO, error: null };
      },
    } as never;
    expect(await leggiDizionarioVitigni(client)).toBeNull();
    guasto = false;
    expect((await leggiDizionarioVitigni(client))?.chiavi.get("spanna")).toBe("Nebbiolo");
    await leggiDizionarioVitigni(client);
    expect(chiamate).toBe(2);
    expect(await leggiDizionarioVitigni(null)).toBeNull();
  });
});

describe("interprete: vitigno del dizionario (WI-EXECUTION-19 B)", () => {
  it("Nebbiolo piemontese: vitigno + luogo, il vitigno NON è una parola del nome", () => {
    const i = interpretaDomanda("Nebbiolo piemontese", IDX);
    expect(i.vincoli).toMatchObject({ vitigno: "Nebbiolo", luoghi: ["Piemonte"], parole: [] });
    expect(i.eseguibile).toBe(true);
    expect(i.nonInterpretabili).toEqual([]);
  });

  it("Shiraz australiano: il sinonimo porta al vitigno del dizionario, e lo si dice", () => {
    const i = interpretaDomanda("Shiraz australiano", IDX);
    expect(i.vincoli).toMatchObject({ vitigno: "Syrah", luoghi: ["Australia"] });
    expect(i.equivalenze).toContainEqual({ da: "shiraz", a: "vitigno Syrah" });
  });

  it("Riesling tedesco: vitigno fuori dal dizionario, nessun vincolo di vitigno; dichiarato e cercato come parola del nome", () => {
    const i = interpretaDomanda("Riesling tedesco", IDX);
    expect(i.vincoli.vitigno).toBeNull();
    expect(i.vincoli.luoghi).toEqual(["Germania"]);
    expect(i.vincoli.parole).toEqual(["riesling"]);
    expect(i.nonInterpretabili.join(" ")).toContain("non individua un vitigno del dizionario");
  });

  it("un vitigno e un'annata: la composizione vale per quell'annata, l'annata resta un vincolo a parte", () => {
    const i = interpretaDomanda("Nebbiolo 2016", IDX);
    expect(i.vincoli).toMatchObject({ vitigno: "Nebbiolo", annata: 2016 });
  });

  it("omonimia con una denominazione o un luogo: vince la denominazione/il luogo, il vitigno non si impone, e lo si dice", () => {
    const b = interpretaDomanda("Brunello", IDX);
    expect(b.vincoli).toMatchObject({ denominazione: "Brunello", vitigno: null });
    expect(b.nonInterpretabili.join(" ")).toContain("è anche un vitigno (Sangiovese)");
    const c = interpretaDomanda("rosso calabrese", IDX);
    expect(c.vincoli).toMatchObject({ luoghi: ["Calabria"], vitigno: null });
    expect(c.nonInterpretabili.join(" ")).toContain("applicato come luogo");
  });

  it("«Greco di Tufo» e «Nebbiolo d'Alba» possono essere denominazioni: nessun filtro di vitigno", () => {
    const g = interpretaDomanda("Greco di Tufo", IDX);
    expect(g.vincoli.vitigno).toBeNull();
    expect(g.vincoli.luoghi).toEqual([]);
    expect(g.vincoli.parole).toEqual(expect.arrayContaining(["greco", "tufo"]));
    expect(g.nonInterpretabili.join(" ")).toContain("può essere una denominazione");
    const n = interpretaDomanda("Nebbiolo d'Alba", IDX);
    expect(n.vincoli.vitigno).toBeNull();
    expect(n.vincoli.parole).toEqual(expect.arrayContaining(["nebbiolo", "alba"]));
  });

  it("più parole di uno stesso vitigno restano un vitigno; due vitigni diversi non ne applicano nessuno", () => {
    expect(interpretaDomanda("Syrah Shiraz", IDX).vincoli.vitigno).toBe("Syrah");
    const due = interpretaDomanda("Nebbiolo Barbera", IDX);
    expect(due.vincoli.vitigno).toBeNull();
    expect(due.nonInterpretabili.join(" ")).toContain("più vitigni (Nebbiolo, Barbera): nessuno applicato");
  });

  it("nomi di più parole: prima la sequenza più lunga («cabernet sauvignon», «nero d'Avola»)", () => {
    expect(interpretaDomanda("Cabernet Sauvignon", IDX).vincoli.vitigno).toBe("Cabernet Sauvignon");
    expect(interpretaDomanda("Nero d'Avola siciliano", IDX).vincoli).toMatchObject({ vitigno: "Nero d'Avola", luoghi: ["Sicilia"] });
    // «cabernet» da solo non individua un vitigno
    const c = interpretaDomanda("cabernet", IDX);
    expect(c.vincoli.vitigno).toBeNull();
    expect(c.vincoli.parole).toEqual(["cabernet"]);
  });

  it("dizionario non disponibile: nessun vincolo di vitigno, dichiarato", () => {
    const i = interpretaDomanda("Nebbiolo piemontese", null);
    expect(i.vincoli.vitigno).toBeNull();
    expect(i.vincoli.parole).toEqual(["nebbiolo"]);
    expect(i.nonInterpretabili.join(" ")).toContain("dizionario dei vitigni non disponibile");
  });

  it("è deterministico e non lascia stato fra una chiamata e l'altra", () => {
    expect(interpretaDomanda("Nebbiolo piemontese", IDX)).toEqual(interpretaDomanda("Nebbiolo piemontese", IDX));
    expect(interpretaDomanda("rosso", IDX).vincoli.vitigno).toBeNull();
  });
});

describe("ricerca per caratteristiche: p_vitigno", () => {
  const cliente = (righe: unknown[] = []) => {
    const chiamate: Array<Record<string, unknown>> = [];
    const client = {
      rpc: (_nome: string, args: Record<string, unknown>) => {
        chiamate.push(args);
        return Promise.resolve({ data: righe, error: null, status: 200 });
      },
    };
    return { client: client as never, chiamate };
  };

  it("invia p_vitigno solo se c'è un vitigno del dizionario, con il nome canonico", async () => {
    const { client, chiamate } = cliente();
    await cercaPerCaratteristiche(client, interpretaDomanda("Shiraz australiano", IDX));
    expect(chiamate[0]).toMatchObject({ p_vitigno: "Syrah", p_luoghi: ["Australia"], p_testo: [] });
    await cercaPerCaratteristiche(client, interpretaDomanda("rosso toscano", IDX));
    expect("p_vitigno" in chiamate[1]).toBe(false);
  });

  it("un vitigno da solo basta per cercare (è un vincolo, non una parola)", async () => {
    const { client, chiamate } = cliente();
    const r = await cercaPerCaratteristiche(client, interpretaDomanda("Nebbiolo", IDX));
    expect(r.ok).toBe(true);
    expect(chiamate).toHaveLength(1);
    expect(chiamate[0].p_vitigno).toBe("Nebbiolo");
  });

  it("mostra «Vitigno» fra i motivi della corrispondenza", async () => {
    const riga = {
      fonte: "canonico", vino_id: "11111111-1111-4111-8111-111111111111", lwin7: "1010003", produttore: "Gaja", nome: "Sorì Tildìn",
      paese: "Italy", territorio: "Piedmont", territorio_tipo: "region", denominazione: null, tipo: "Wine", colore: "Red",
      corrispondenze: ["luogo", "vitigno"], fonte_nome: "Liv-ex LWIN", fonte_licenza: "CC BY 4.0",
    };
    const { client } = cliente([riga]);
    const r = await cercaPerCaratteristiche(client, interpretaDomanda("Nebbiolo piemontese", IDX));
    if (!r.ok) throw new Error(r.error);
    expect(r.data[0]?.motivi.join(" ")).toContain("Vitigno");
  });
});
