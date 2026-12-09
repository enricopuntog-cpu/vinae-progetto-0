import { describe, expect, it } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  accettaRiferimento,
  chiaveVoce,
  DIMENSIONE_LOTTO_CANTINA,
  leggiRiferimentiBottiglia,
  leggiRiferimentiCantina,
  PORTA_ASSENTE,
  riferimentiDisponibili,
} from "./porta-riferimenti";

const ADESSO = new Date("2026-12-09T12:00:00Z");
const SOGGETTO = { vinoId: "pw", annata: 2018, formatoMl: 750, valuta: "eur", nonMillesimato: false };

const riga = (i: number, categoria: string, centesimi: number, extra: Record<string, unknown> = {}) => ({
  id: `x${i}`,
  categoria,
  centesimi,
  valuta: "eur",
  osservatoIl: "2026-11-01T10:00:00Z",
  fonte: `fonte-${i}`,
  vinoId: "pw",
  annata: 2018,
  nonMillesimato: false,
  formatoMl: 750,
  lottoBottiglie: null,
  imposteIncluse: null,
  commissioniAstaCents: null,
  spedizioneCents: null,
  condizione: null,
  condizioneBase: null,
  evento: null,
  ...extra,
});

type Risposta = { data: unknown; error: unknown };
const client = (risposta: Risposta | Error | ((nome: string, argomenti: unknown) => Risposta), chiamate: [string, unknown][] = []) =>
  ({
    rpc: async (nome: string, argomenti: unknown) => {
      chiamate.push([nome, argomenti]);
      if (risposta instanceof Error) throw risposta;
      return typeof risposta === "function" ? risposta(nome, argomenti) : risposta;
    },
  }) as unknown as SupabaseClient;

describe("WI-EXECUTION-15 — riga di riferimento: elenco chiuso dei campi", () => {
  it("accetta la riga completa e rifiuta un campo in più (persone, annunci), una categoria ignota o un tipo errato", () => {
    expect(accettaRiferimento(riga(1, "asta_aggiudicata", 20000))).not.toBeNull();
    expect(accettaRiferimento({ ...riga(1, "asta_aggiudicata", 20000), acquirente: "Mario" })).toBeNull();
    expect(accettaRiferimento({ ...riga(1, "asta_aggiudicata", 20000), listingId: "l1" })).toBeNull();
    expect(accettaRiferimento(riga(1, "prezzo_inventato", 20000))).toBeNull();
    expect(accettaRiferimento(riga(1, "retail_pubblicato", 0))).toBeNull();
    expect(accettaRiferimento(riga(1, "retail_pubblicato", 10.5))).toBeNull();
    expect(accettaRiferimento(riga(1, "retail_pubblicato", 100, { valuta: "EUR" }))).toBeNull();
    expect(accettaRiferimento(riga(1, "retail_pubblicato", 100, { imposteIncluse: "si" }))).toBeNull();
    expect(accettaRiferimento(riga(1, "retail_pubblicato", 100, { condizioneBase: "inventata" }))).toBeNull();
    expect(accettaRiferimento(riga(1, "retail_pubblicato", 100, { osservatoIl: "ieri" }))).toBeNull();
    expect(accettaRiferimento(null)).toBeNull();
    expect(accettaRiferimento([riga(1, "retail_pubblicato", 100)])).toBeNull();
  });
});

describe("WI-EXECUTION-15 — porta della scheda", () => {
  it("spenta per difetto: solo il booleano vero la accende; errore, forma inattesa o rete la spengono", async () => {
    expect(await riferimentiDisponibili(client({ data: { abilitata: true }, error: null }))).toBe(true);
    for (const r of [
      { data: { abilitata: false }, error: null },
      { data: { abilitata: "true" }, error: null },
      { data: null, error: { code: "XX000" } },
      new Error("rete"),
    ]) {
      expect(await riferimentiDisponibili(client(r))).toBe(false);
    }
    expect(await riferimentiDisponibili(null)).toBe(false);
  });

  it("database più vecchio (porta assente): il chiamante può ripiegare sulla porta precedente", async () => {
    const assente = { data: null, error: { code: "PGRST202", message: "Could not find the function public.prezzi_vino_riferimenti" } };
    expect(await riferimentiDisponibili(client(assente))).toBe(PORTA_ASSENTE);
    expect(await leggiRiferimentiBottiglia(client(assente), "s", "0,75 L", ADESSO)).toBe(PORTA_ASSENTE);
  });

  it("calcola i blocchi, scarta le righe fuori elenco e riporta collegamento e non corrispondenti", async () => {
    const porta = {
      abilitata: true,
      esternaAbilitata: true,
      soggetto: SOGGETTO,
      collegamento: true,
      nonCorrispondenti: 4,
      osservazioni: [
        riga(1, "retail_pubblicato", 26000, { imposteIncluse: true }),
        riga(2, "retail_pubblicato", 27000, { imposteIncluse: true }),
        riga(3, "retail_pubblicato", 28000, { imposteIncluse: true }),
        { ...riga(4, "asta_aggiudicata", 20000, { lottoBottiglie: 1 }), acquirente: "Mario" },
      ],
    };
    const r = await leggiRiferimentiBottiglia(client({ data: porta, error: null }), "wi015c-vino-2018", "0,75 L", ADESSO, { centesimi: 9000, valuta: "eur" });
    if (r === PORTA_ASSENTE || !r.ok || r.data.stato !== "valutata") throw new Error("atteso valutata");
    expect(r.data.scartate).toBe(1);
    expect(r.data.nonCorrispondenti).toBe(4);
    expect(r.data.collegamento).toBe(true);
    expect(r.data.riferimenti.retail.stato === "disponibile" && r.data.riferimenti.retail.medianaCents).toBe(27000);
    expect(r.data.riferimenti.aste.stato).toBe("assente");
    expect(r.data.riferimenti.costoPersonale).toEqual({ centesimi: 9000, valuta: "eur" });
  });

  it("porta spenta: stato spenta, nessun calcolo; errore o rete: messaggio generico, nessun dettaglio interno", async () => {
    const spenta = await leggiRiferimentiBottiglia(client({ data: { abilitata: false }, error: null }), "s", "f", ADESSO);
    expect(spenta).toEqual({ ok: true, data: { stato: "spenta" } });
    for (const r of [{ data: null, error: { code: "XX000", message: "dettaglio interno segreto" } }, new Error("password=segreta")]) {
      const e = await leggiRiferimentiBottiglia(client(r), "s", "f", ADESSO);
      if (e === PORTA_ASSENTE || e.ok) throw new Error("atteso errore");
      expect(e.error).not.toContain("segreta");
      expect(e.error).not.toContain("dettaglio");
    }
  });

  it("soggetto nullo (vino non leggibile): nessun dato, mai un errore né un valore", async () => {
    const r = await leggiRiferimentiBottiglia(client({ data: { abilitata: true, soggetto: null, collegamento: false, osservazioni: [] }, error: null }), "s", "f", ADESSO);
    if (r === PORTA_ASSENTE || !r.ok || r.data.stato !== "valutata") throw new Error("atteso valutata");
    expect(r.data.riferimenti.nessunDato).toBe(true);
  });
});

describe("WI-EXECUTION-15 — Cantina: una richiesta per lotto di vini distinti, mai per bottiglia", () => {
  const voce = (i: number) => ({ slug: `vino-${i}`, formato: "0,75 L" });
  const rispondi = (_nome: string, argomenti: unknown): Risposta => {
    const voci = (argomenti as { p_voci: { slug: string; formato: string }[] }).p_voci;
    return {
      data: {
        abilitata: true,
        esternaAbilitata: true,
        voci: voci.map((v) => ({ ...v, soggetto: { ...SOGGETTO, vinoId: v.slug }, collegamento: true, nonCorrispondenti: 0, osservazioni: [] })),
      },
      error: null,
    };
  };

  it("deduplica le voci identiche e divide in lotti da 25: 60 vini distinti = 3 richieste, anche con 500 bottiglie", async () => {
    const chiamate: [string, unknown][] = [];
    const bottiglie = Array.from({ length: 500 }, (_, i) => voce(i % 60));
    const r = await leggiRiferimentiCantina(client(rispondi, chiamate), bottiglie, ADESSO);
    if (r === PORTA_ASSENTE || !r.ok) throw new Error("atteso ok");
    expect(chiamate).toHaveLength(3);
    expect(r.data.richieste).toBe(3);
    expect(r.data.esiti.size).toBe(60);
    expect(r.data.incomplete).toBe(false);
    for (const [, argomenti] of chiamate) expect((argomenti as { p_voci: unknown[] }).p_voci.length).toBeLessThanOrEqual(DIMENSIONE_LOTTO_CANTINA);
    expect(r.data.esiti.get(chiaveVoce(voce(7)))?.stato).toBe("valutata");
  });

  it("una Cantina vuota non fa nessuna richiesta", async () => {
    const chiamate: [string, unknown][] = [];
    const r = await leggiRiferimentiCantina(client(rispondi, chiamate), [], ADESSO);
    expect(chiamate).toHaveLength(0);
    expect(r).toEqual({ ok: true, data: { esiti: new Map(), incomplete: false, richieste: 0 } });
  });

  it("un lotto che fallisce lascia le sue voci fuori e lo dichiara (incomplete); gli altri lotti restano validi", async () => {
    let n = 0;
    const alterna = (nome: string, a: unknown): Risposta => (++n === 2 ? { data: null, error: { code: "XX000" } } : rispondi(nome, a));
    const r = await leggiRiferimentiCantina(client(alterna), Array.from({ length: 60 }, (_, i) => voce(i)), ADESSO);
    if (r === PORTA_ASSENTE || !r.ok) throw new Error("atteso ok parziale");
    expect(r.data.incomplete).toBe(true);
    expect(r.data.esiti.size).toBe(35);
  });

  it("tutti i lotti falliti: errore generico; porta assente: ripiego; porta spenta: voci spente", async () => {
    const tutti = await leggiRiferimentiCantina(client({ data: null, error: { code: "XX000" } }), [voce(1)], ADESSO);
    if (tutti === PORTA_ASSENTE || tutti.ok) throw new Error("atteso errore");
    expect(await leggiRiferimentiCantina(client({ data: null, error: { code: "42883" } }), [voce(1)], ADESSO)).toBe(PORTA_ASSENTE);
    const spenta = await leggiRiferimentiCantina(client({ data: { abilitata: false }, error: null }), [voce(1), voce(2)], ADESSO);
    if (spenta === PORTA_ASSENTE || !spenta.ok) throw new Error("atteso ok");
    expect([...spenta.data.esiti.values()].every((e) => e.stato === "spenta")).toBe(true);
  });

  it("risposta con un numero di voci diverso da quello chiesto: lotto scartato, mai allineamento a caso", async () => {
    const r = await leggiRiferimentiCantina(client({ data: { abilitata: true, voci: [] }, error: null }), [voce(1), voce(2)], ADESSO);
    expect(r === PORTA_ASSENTE ? "assente" : r.ok ? "ok" : "errore").toBe("errore");
  });
});
