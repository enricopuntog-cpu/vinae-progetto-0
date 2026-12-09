import { describe, expect, it } from "bun:test";
import { MESSAGGIO_TROPPE_RICERCHE } from "./rpc";
import { MESSAGGIO_RICERCA_NON_DISPONIBILE } from "./sorgenti";
import {
  FUNZIONE_RICERCA_CARATTERISTICHE,
  LIMITE_RISULTATI_CARATTERISTICHE,
  cercaPerCaratteristiche,
  motiviDaCorrispondenze,
  type ClienteRpcCaratteristiche,
} from "./caratteristiche";
import { interpretaDomanda } from "./interprete";

const UUID = "20000000-0000-4000-8000-000000000002";
const riga = (extra: Record<string, unknown> = {}) => ({
  fonte: "catalogo_canonico", vino_id: UUID, lwin7: null, produttore: "Produttore Sintetico", nome: "Rosso Sintetico",
  paese: "Italia", territorio: "Toscana", territorio_tipo: "region", denominazione: null, tipo: "Wine", colore: "Red",
  punteggio: 65, corrispondenze: ["colore", "luogo", "parola:rosso"], fonte_nome: "Fonte sintetica", fonte_licenza: "test",
  attribuzione: "Sintetico", ...extra,
});

type Chiamata = { nome: string; argomenti: Record<string, unknown> };
function cliente(risposta: () => Promise<Record<string, unknown>>) {
  const chiamate: Chiamata[] = [];
  const c = { rpc: (nome: string, argomenti: Record<string, unknown>) => { chiamate.push({ nome, argomenti }); return risposta(); } };
  return Object.assign(c as unknown as ClienteRpcCaratteristiche, { chiamate });
}

describe("WI-EXECUTION-14 / C — porta client della ricerca per caratteristiche", () => {
  it("manda alla RPC solo i vincoli interpretati, con colore e stile null se assenti", async () => {
    const c = cliente(async () => ({ data: [riga()], error: null }));
    const r = await cercaPerCaratteristiche(c, interpretaDomanda("rosso toscano"));
    expect(c.chiamate).toEqual([{
      nome: FUNZIONE_RICERCA_CARATTERISTICHE,
      argomenti: { p_colore: "red", p_stile: null, p_luoghi: ["Toscana"], p_testo: [], p_limite: LIMITE_RISULTATI_CARATTERISTICHE },
    }]);
    expect(r.ok).toBe(true);
  });

  it("annata, formato e denominazione arrivano al server come vincoli; i concetti non interpretabili (gusto) no", async () => {
    const c = cliente(async () => ({ data: [], error: null }));
    await cercaPerCaratteristiche(c, interpretaDomanda("Barolo 2015 magnum corposo"));
    expect(c.chiamate[0].argomenti).toEqual({
      p_colore: null, p_stile: null, p_luoghi: [], p_testo: [], p_limite: 15, p_annata: 2015, p_formato_ml: 1500, p_denominazione: "Barolo",
    });
  });

  it("non millesimato è inviato come vero; senza questi vincoli la richiesta ha la forma di sempre (nessun argomento nuovo)", async () => {
    const c = cliente(async () => ({ data: [], error: null }));
    await cercaPerCaratteristiche(c, interpretaDomanda("spumante NV"));
    expect(c.chiamate[0].argomenti).toEqual({ p_colore: null, p_stile: "sparkling", p_luoghi: [], p_testo: [], p_limite: 15, p_non_millesimato: true });
    await cercaPerCaratteristiche(c, interpretaDomanda("rosso toscano"));
    expect(Object.keys(c.chiamate[1].argomenti)).toEqual(["p_colore", "p_stile", "p_luoghi", "p_testo", "p_limite"]);
  });

  it("le corrispondenze nuove sono leggibili e un'etichetta sconosciuta non viene inventata", () => {
    expect(motiviDaCorrispondenze(["annata", "non_millesimato", "formato", "denominazione", "inventata", "parola:rosso"])).toEqual([
      "Annata", "Non millesimato", "Formato", "Denominazione", "Nel nome: «rosso»",
    ]);
  });

  it("senza vincoli né parole non fa nessuna richiesta", async () => {
    const c = cliente(async () => ({ data: [riga()], error: null }));
    const r = await cercaPerCaratteristiche(c, interpretaDomanda("dolce fruttato"));
    expect(r).toEqual({ ok: true, data: [] });
    expect(c.chiamate.length).toBe(0);
  });

  it("l'identità nativa senza LWIN resta tale e porta i motivi leggibili", async () => {
    const c = cliente(async () => ({ data: [riga()], error: null }));
    const r = await cercaPerCaratteristiche(c, interpretaDomanda("rosso toscano"));
    if (!r.ok) throw new Error("atteso ok");
    const [x] = r.data;
    expect(x.candidato.canonico?.lwin7).toBeNull();
    expect(x.candidato.canonico?.codice).toBe(UUID);
    expect(x.candidato.regione).toBe("Toscana");
    expect(x.motivi).toEqual(["Colore", "Luogo", "Nel nome: «rosso»"]);
  });

  it("un'identità LWIN è ugualmente accettata; una riga senza identità valida è scartata", async () => {
    const c = cliente(async () => ({
      data: [riga({ lwin7: "1010001", vino_id: "uuid-qualsiasi" }), riga({ vino_id: "non-uuid" }), riga({ produttore: "" }), null, 5],
      error: null,
    }));
    const r = await cercaPerCaratteristiche(c, interpretaDomanda("rosso"));
    if (!r.ok) throw new Error("atteso ok");
    expect(r.data.length).toBe(1);
    expect(r.data[0].candidato.canonico?.lwin7).toBe("1010001");
  });

  it("limite di frequenza e guasti: l'errore resta un errore, mai «nessun vino»", async () => {
    const limitato = cliente(async () => ({ data: null, error: { code: "rate_limit_exceeded" }, status: 429 }));
    expect(await cercaPerCaratteristiche(limitato, interpretaDomanda("rosso"))).toEqual({ ok: false, error: MESSAGGIO_TROPPE_RICERCHE });
    const guasto = cliente(async () => ({ data: null, error: { code: "XX000" } }));
    expect(await cercaPerCaratteristiche(guasto, interpretaDomanda("rosso"))).toEqual({ ok: false, error: MESSAGGIO_RICERCA_NON_DISPONIBILE });
    const lancia = cliente(async () => { throw new Error("rete"); });
    expect(await cercaPerCaratteristiche(lancia, interpretaDomanda("rosso"))).toEqual({ ok: false, error: MESSAGGIO_RICERCA_NON_DISPONIBILE });
    expect(await cercaPerCaratteristiche(null, interpretaDomanda("rosso"))).toEqual({ ok: false, error: MESSAGGIO_RICERCA_NON_DISPONIBILE });
  });

  it("un segnale già annullato non produce richieste", async () => {
    const c = cliente(async () => ({ data: [], error: null }));
    const ctl = new AbortController();
    ctl.abort();
    const r = await cercaPerCaratteristiche(c, interpretaDomanda("rosso"), ctl.signal);
    expect(r.ok).toBe(false);
    expect(c.chiamate.length).toBe(0);
  });

  it("i motivi ignorano etichette sconosciute e valori non testuali", () => {
    expect(motiviDaCorrispondenze(["colore", "boh", 3, "parola:", "parola:barolo"])).toEqual(["Colore", "Nel nome: «barolo»"]);
    expect(motiviDaCorrispondenze(null)).toEqual([]);
  });
});
