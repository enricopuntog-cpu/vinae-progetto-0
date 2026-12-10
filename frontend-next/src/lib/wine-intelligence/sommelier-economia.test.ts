import { describe, expect, it } from "bun:test";
import { costruisciContestoEconomico, serializzaContestoEconomico, LIMITE_CARATTERI_ECONOMIA, REGOLE_ECONOMIA } from "./sommelier-economia";
import { valutaRiferimenti, type OsservazioneRiferimento } from "@/lib/prezzi/riferimenti";

const ADESSO = new Date("2026-12-09T12:00:00Z");
const S = { vinoId: "pw", annata: 2018, formatoMl: 750, valuta: "eur" };
let n = 0;
const o = (categoria: OsservazioneRiferimento["categoria"], centesimi: number, x: Partial<OsservazioneRiferimento> = {}): OsservazioneRiferimento => ({
  id: `o${++n}`, categoria, centesimi, valuta: "eur", osservatoIl: "2026-11-01T10:00:00Z", fonte: `Casa Segreta ${n}`, vinoId: "pw", annata: 2018,
  nonMillesimato: false, formatoMl: 750, lottoBottiglie: 1, imposteIncluse: null, commissioniAstaCents: null, spedizioneCents: null, condizione: null,
  condizioneBase: null, evento: null, ...x,
});
const tre = (cat: OsservazioneRiferimento["categoria"], base: number, x: Partial<OsservazioneRiferimento> = {}) => [0, 1, 2].map((i) => o(cat, base + i * 1000, x));

describe("WI-EXECUTION-15 F — contesto economico per il Sommelier (contratto; collegato al server in WI-EXECUTION-18 F)", () => {
  it("senza dati: tutto non disponibile e dichiarato tale; nessun numero, il costo non condiviso", () => {
    const c = costruisciContestoEconomico(valutaRiferimenti(S, [], ADESSO));
    expect(c.valoreStimato).toEqual({ stato: "non_disponibile", motivo: "dati_insufficienti", vendite: 0, minimo: 5 });
    expect(c.prezzoRichiesto).toEqual({ stato: "non_disponibile" });
    expect(c.prezzoRiferimento).toEqual({ listino: { stato: "non_disponibile" }, ingrosso: { stato: "non_disponibile" }, asta: { stato: "non_disponibile" } });
    expect(c.costoPersonale).toEqual({ stato: "non_condiviso" });
  });

  it("le cinque cose restano distinte: stima, richiesto, listino, ingrosso, asta ognuna nel suo campo", () => {
    const r = valutaRiferimenti(
      S,
      [
        ...[0, 1, 2, 3, 4].map((i) => o("transazione_conclusa", 20000 + i * 1000)),
        ...tre("richiesto_privato", 30000),
        ...tre("retail_pubblicato", 26000, { imposteIncluse: true }),
        ...tre("wholesale", 15000, { imposteIncluse: false }),
        ...tre("asta_aggiudicata", 18000),
      ],
      ADESSO,
    );
    const c = costruisciContestoEconomico(r);
    expect(c.valoreStimato).toMatchObject({ stato: "disponibile", medianaCents: 22000, vendite: 5 });
    expect(c.prezzoRichiesto).toMatchObject({ stato: "disponibile", mediana: 31000 });
    expect(c.prezzoRiferimento.listino).toMatchObject({ stato: "disponibile", mediana: 27000 });
    expect(c.prezzoRiferimento.ingrosso).toMatchObject({ stato: "disponibile", mediana: 16000 });
    expect(c.prezzoRiferimento.asta).toMatchObject({ stato: "disponibile", mediana: 19000 });
  });

  it("sotto la soglia dice «insufficiente» col conteggio, non un valore", () => {
    const c = costruisciContestoEconomico(valutaRiferimenti(S, [o("retail_pubblicato", 26000, { imposteIncluse: true }), o("asta_aggiudicata", 9000)], ADESSO));
    expect(c.prezzoRiferimento.listino).toEqual({ stato: "insufficiente", osservazioni: 1, minimo: 3 });
    expect(c.prezzoRiferimento.asta).toEqual({ stato: "insufficiente", osservazioni: 1, minimo: 3 });
  });

  it("il costo personale entra SOLO con il booleano vero del consenso e un importo valido", () => {
    const r = valutaRiferimenti(S, tre("richiesto_privato", 30000), ADESSO, { centesimi: 9000, valuta: "eur" });
    expect(costruisciContestoEconomico(r, { consensoCostoPersonale: true }).costoPersonale).toEqual({ stato: "consentito", valuta: "eur", centesimi: 9000 });
    for (const consenso of [false, undefined, "true", 1, "si", {}, null]) {
      expect(costruisciContestoEconomico(r, { consensoCostoPersonale: consenso }).costoPersonale).toEqual({ stato: "non_condiviso" });
    }
    expect(costruisciContestoEconomico(valutaRiferimenti(S, [], ADESSO, null), { consensoCostoPersonale: true }).costoPersonale).toEqual({ stato: "non_condiviso" });
    // senza consenso il numero non compare NEMMENO nel testo serializzato
    expect(serializzaContestoEconomico(costruisciContestoEconomico(r))).not.toContain("9000");
  });

  it("minimizzazione: nessuna fonte, nome, identificativo, data di riga o evento arriva al modello", () => {
    const r = valutaRiferimenti(S, [...tre("retail_pubblicato", 26000, { imposteIncluse: true }), ...tre("asta_aggiudicata", 18000, { evento: "ev-segreto" })], ADESSO, { centesimi: 5000, valuta: "eur" });
    const testo = serializzaContestoEconomico(costruisciContestoEconomico(r, { consensoCostoPersonale: true }));
    for (const vietato of ["Casa Segreta", "ev-segreto", "fonte", "pw", "o1", "osservatoIl", "evento", "acquirente", "venditore"]) {
      expect(testo).not.toContain(vietato);
    }
  });

  it("le regole fisse viaggiano col contesto: niente promesse di rendimento, niente invenzioni, la stima è solo da vendite", () => {
    const testo = serializzaContestoEconomico(costruisciContestoEconomico(valutaRiferimenti(S, [], ADESSO)));
    expect(REGOLE_ECONOMIA.join(" ")).toContain("Non promettere rendimenti");
    expect(REGOLE_ECONOMIA.join(" ")).toContain("non inventare");
    expect(REGOLE_ECONOMIA.join(" ")).toContain("NON sono vendite");
    expect(testo).toContain("Non promettere rendimenti");
  });

  it("simulazione: un contesto pieno resta nel tetto di caratteri ed è una sola riga JSON valida", () => {
    const r = valutaRiferimenti(
      S,
      [...[0, 1, 2, 3, 4].map((i) => o("transazione_conclusa", 20000 + i * 1000)), ...tre("richiesto_privato", 30000), ...tre("retail_pubblicato", 26000, { imposteIncluse: true }),
        ...tre("wholesale", 15000, { imposteIncluse: false }), ...tre("asta_aggiudicata", 18000)],
      ADESSO,
      { centesimi: 9000, valuta: "eur" },
    );
    const testo = serializzaContestoEconomico(costruisciContestoEconomico(r, { consensoCostoPersonale: true }));
    expect(testo.length).toBeLessThanOrEqual(LIMITE_CARATTERI_ECONOMIA);
    expect(testo).not.toContain("\n");
    expect(JSON.parse(testo).versione).toBe("economia-v1");
  });

  it("simulazione: conflitti e duplicati non gonfiano ciò che il modello vede", () => {
    const cinqueUguali = ["a", "b", "c", "d", "e"].map((f) => o("transazione_conclusa", 20000, { fonte: f, osservatoIl: "2026-11-05T09:00:00Z" }));
    const c = costruisciContestoEconomico(valutaRiferimenti(S, cinqueUguali, ADESSO));
    expect(c.valoreStimato).toEqual({ stato: "non_disponibile", motivo: "dati_insufficienti", vendite: 1, minimo: 5 });
  });

  it("il modulo non importa nulla di rete, AI o database (contratto puro, nessun collegamento attivo)", async () => {
    const sorgente = await Bun.file(new URL("./sommelier-economia.ts", import.meta.url)).text();
    expect(sorgente).not.toMatch(/from "@supabase|fetch\(|process\.env|Deno\./);
  });
});

describe("WI-EXECUTION-15 F — correzioni della revisione", () => {
  it("il costo personale in un'altra valuta non è condiviso come euro", () => {
    const r = { ...valutaRiferimenti(S, [], ADESSO), costoPersonale: { centesimi: 9000, valuta: "usd" } } as ReturnType<typeof valutaRiferimenti>;
    expect(costruisciContestoEconomico(r, { consensoCostoPersonale: true }).costoPersonale).toEqual({ stato: "non_condiviso" });
  });

  it("caso peggiore: tutte le voci disponibili con importi a 11 cifre restano nel tetto dei caratteri", () => {
    const grande = 99_999_999_999;
    const voce = { stato: "disponibile" as const, medianaCents: grande, minimoCents: grande, massimoCents: grande, conteggio: 999, fonti: 99, periodo: { dal: "2024-01-01", al: "2026-12-01" }, imposte: null };
    const r = {
      ...valutaRiferimenti(S, [], ADESSO),
      realizzato: { ...valutaRiferimenti(S, [], ADESSO).realizzato, esito: "stima", medianaCents: grande, quartileBassoCents: grande, quartileAltoCents: grande, comparabili: 9999, incertezza: "media" },
      richiesti: voce, retail: voce, ingrosso: voce,
      aste: { stato: "disponibile", conteggio: 999, medianaCents: grande, minimoCents: grande, massimoCents: grande, risultati: [] },
      costoPersonale: { centesimi: grande, valuta: "eur" },
    } as unknown as ReturnType<typeof valutaRiferimenti>;
    const testo = serializzaContestoEconomico(costruisciContestoEconomico(r, { consensoCostoPersonale: true }));
    expect(testo.length).toBeLessThanOrEqual(LIMITE_CARATTERI_ECONOMIA);
  });
});
