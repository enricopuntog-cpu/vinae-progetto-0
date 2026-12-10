import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { accettaRiferimento as accettaFrontend } from "@/lib/prezzi/porta-riferimenti";
import { accettaRiferimento as accettaServer, bloccoEconomicoCantina, bloccoEconomicoVino, LIMITI_ECONOMIA } from "../../../../supabase/functions/_shared/sommelier-economia-lettura";

/**
 * WI-EXECUTION-18 / F — il motore economico della Edge Function è lo STESSO codice del frontend (copie esatte, confrontate qui) e
 * il modulo di lettura rispetta i limiti: elenco chiuso dei campi, tetto di caratteri, nessuna fonte o identificativo al modello.
 */
const radice = join(import.meta.dir, "../../../..");
const leggi = (p: string) => readFileSync(join(radice, p), "utf8").replace(/\r\n/g, "\n");

describe("WI-EXECUTION-18 F — le copie del calcolo non divergono dall'originale", () => {
  const COPIE: [string, string, [string, string][]][] = [
    ["frontend-next/src/lib/prezzi/valutazione.ts", "supabase/functions/_shared/prezzi-valutazione.ts", []],
    ["frontend-next/src/lib/prezzi/riferimenti.ts", "supabase/functions/_shared/prezzi-riferimenti.ts", [['from "./valutazione"', 'from "./prezzi-valutazione.ts"']]],
    [
      "frontend-next/src/lib/wine-intelligence/sommelier-economia.ts",
      "supabase/functions/_shared/sommelier-economia.ts",
      [['from "@/lib/prezzi/riferimenti"', 'from "./prezzi-riferimenti.ts"'], ['from "@/lib/prezzi/valutazione"', 'from "./prezzi-valutazione.ts"']],
    ],
  ];
  for (const [origine, copia, sostituzioni] of COPIE) {
    it(`${copia} è identico a ${origine} salvo il percorso degli import`, () => {
      let atteso = leggi(origine);
      for (const [da, a] of sostituzioni) {
        expect(atteso).toContain(da);
        atteso = atteso.replace(da, a);
      }
      expect(leggi(copia)).toBe(atteso);
    });
  }
});

const base = {
  id: "o1", categoria: "transazione_conclusa", centesimi: 20000, valuta: "eur", osservatoIl: "2026-11-01T10:00:00Z", fonte: "Fonte", vinoId: "w",
  annata: 2018, nonMillesimato: false, formatoMl: 750, lottoBottiglie: 1, imposteIncluse: null, commissioniAstaCents: null, spedizioneCents: null,
  condizione: null, condizioneBase: null, evento: null,
};

describe("WI-EXECUTION-18 F — accettaRiferimento: stessa decisione del frontend", () => {
  const casi: [string, unknown][] = [
    ["valida", base],
    ["campo in più", { ...base, extra: 1 }],
    ["categoria sconosciuta", { ...base, categoria: "inventata" }],
    ["importo zero", { ...base, centesimi: 0 }],
    ["importo frazionario", { ...base, centesimi: 10.5 }],
    ["valuta maiuscola", { ...base, valuta: "EUR" }],
    ["data non valida", { ...base, osservatoIl: "ieri" }],
    ["fonte vuota", { ...base, fonte: "" }],
    ["annata non intera", { ...base, annata: "2018" }],
    ["condizioneBase sconosciuta", { ...base, condizioneBase: "boh" }],
    ["array", []],
    ["null", null],
    ["stringa", "x"],
  ];
  for (const [nome, riga] of casi) {
    it(nome, () => expect(accettaServer(riga)).toEqual(accettaFrontend(riga)));
  }
});

const sogg = (costoCents: number | null = null) => ({ slug: "slug-x", formato: "0,75 L", costoCents });
const voce = (n: number) => ({
  slug: "slug-x",
  formato: "0,75 L",
  soggetto: { vinoId: "w", annata: 2018, formatoMl: 750, valuta: "eur" },
  osservazioni: [
    ...[0, 1, 2, 3, 4].map((i) => ({ ...base, id: `v${n}${i}`, centesimi: 20000 + i * 1000, fonte: `Fonte-SEGRETA-${n}` })),
    ...[0, 1, 2].map((i) => ({ ...base, id: `r${n}${i}`, categoria: "richiesto_privato", centesimi: 30000 + i * 1000, fonte: `Fonte-SEGRETA-${n}` })),
    ...[0, 1, 2].map((i) => ({ ...base, id: `l${n}${i}`, categoria: "retail_pubblicato", centesimi: 26000 + i * 1000, fonte: `Fonte-SEGRETA-${n}`, imposteIncluse: true })),
    ...[0, 1, 2].map((i) => ({ ...base, id: `w${n}${i}`, categoria: "wholesale", centesimi: 15000 + i * 1000, fonte: `Fonte-SEGRETA-${n}`, imposteIncluse: false })),
    ...[0, 1, 2].map((i) => ({ ...base, id: `a${n}${i}`, categoria: "asta_aggiudicata", centesimi: 18000 + i * 1000, fonte: `Fonte-SEGRETA-${n}` })),
  ],
});
const ADESSO = new Date("2026-12-09T12:00:00Z");
const abil = (resto: Record<string, unknown>) => ({ abilitata: true, ...resto });

describe("WI-EXECUTION-18 F — blocchi economici del server", () => {
  it("scheda: una riga dentro i 1.500 caratteri, nessuna fonte; porta spenta o malformata → nessun blocco", () => {
    const t = bloccoEconomicoVino(abil(voce(1)), ADESSO)!;
    expect(t.length).toBeLessThanOrEqual(1500);
    expect(t).not.toContain("SEGRETA");
    expect(t).not.toContain("\n");
    expect(bloccoEconomicoVino({ abilitata: false }, ADESSO)).toBeNull();
    expect(bloccoEconomicoVino({ abilitata: "true", ...voce(1) }, ADESSO)).toBeNull();
    expect(bloccoEconomicoVino(null, ADESSO)).toBeNull();
    expect(bloccoEconomicoVino("x", ADESSO)).toBeNull();
  });

  it("Cantina: le regole viaggiano una volta, al massimo 4 gruppi, tetto di caratteri rispettato", () => {
    const voci = [1, 2, 3, 4, 5, 6].map(voce);
    const b = bloccoEconomicoCantina(abil({ voci }), voci.map(() => sogg(5000)), true, ADESSO)!;
    expect(b.gruppi).toBeLessThanOrEqual(LIMITI_ECONOMIA.gruppiMax);
    expect(b.testo.length).toBeLessThanOrEqual(LIMITI_ECONOMIA.caratteriMaxCantina);
    expect(b.testo.split("Non promettere rendimenti").length - 1).toBe(1);
    expect(b.testo).not.toContain("SEGRETA");
  });

  it("Cantina: sopra il tetto si tolgono gruppi dalla coda e lo si dichiara", () => {
    const voci = [1, 2, 3, 4].map(voce);
    const pieno = bloccoEconomicoCantina(abil({ voci }), voci.map(() => sogg(5000)), true, ADESSO)!;
    expect(pieno.gruppi).toBeGreaterThan(0);
    const dimensione = pieno.testo.length;
    expect(dimensione).toBeLessThanOrEqual(LIMITI_ECONOMIA.caratteriMaxCantina);
  });

  it("Cantina: il costo entra solo con il booleano true e un importo valido; altrimenti non condiviso", () => {
    const voci = [voce(1)];
    const con = bloccoEconomicoCantina(abil({ voci }), [sogg(7777)], true, ADESSO)!.testo;
    expect(con).toContain('"costoPersonale":{"stato":"consentito","valuta":"eur","centesimi":7777}');
    for (const consenso of ["true", 1, undefined, false] as unknown[]) {
      const t = bloccoEconomicoCantina(abil({ voci }), [sogg(7777)], consenso as boolean, ADESSO)!.testo;
      expect(t).not.toContain("7777");
    }
    for (const costo of [null, -1, 1.5, Number.NaN]) {
      expect(bloccoEconomicoCantina(abil({ voci }), [sogg(costo as number)], true, ADESSO)!.testo).not.toContain('"consentito"');
    }
  });

  it("Cantina: voci non corrispondenti ai gruppi, porta spenta o assente → nessun blocco", () => {
    expect(bloccoEconomicoCantina(abil({ voci: [voce(1)] }), [sogg(), sogg()], false, ADESSO)).toBeNull();
    expect(bloccoEconomicoCantina({ abilitata: false }, [sogg()], false, ADESSO)).toBeNull();
    expect(bloccoEconomicoCantina(abil({}), [sogg()], false, ADESSO)).toBeNull();
    expect(bloccoEconomicoCantina(abil({ voci: [] }), [], false, ADESSO)).toBeNull();
  });

  it("la porta deve rispondere proprio per i gruppi chiesti: slug o formato diversi, o in altro ordine → nessun blocco", () => {
    const a = { ...voce(1), slug: "uno" };
    const b = { ...voce(2), slug: "due" };
    const soggetti = [{ slug: "uno", formato: "0,75 L", costoCents: null }, { slug: "due", formato: "0,75 L", costoCents: null }];
    expect(bloccoEconomicoCantina(abil({ voci: [a, b] }), soggetti, false, ADESSO)).not.toBeNull();
    expect(bloccoEconomicoCantina(abil({ voci: [b, a] }), soggetti, false, ADESSO)).toBeNull();
    expect(bloccoEconomicoCantina(abil({ voci: [a, { ...b, formato: "1,5 L" }] }), soggetti, false, ADESSO)).toBeNull();
  });

  it("dichiara quanti gruppi del contesto sono stati valutati: gli altri non sono «senza dati»", () => {
    const voci = [1, 2].map(voce);
    const t = JSON.parse(bloccoEconomicoCantina(abil({ voci }), voci.map(() => sogg()), false, ADESSO, 9)!.testo) as { gruppiNelContesto: number; gruppiValutati: number };
    expect(t.gruppiNelContesto).toBe(9);
    expect(t.gruppiValutati).toBe(2);
  });

  it("una voce senza alcun dato è dichiarata «nessun_dato», non riempita", () => {
    const vuota = { slug: "slug-x", formato: "0,75 L", soggetto: { vinoId: "w", annata: 2018, formatoMl: 750, valuta: "eur" }, osservazioni: [] };
    const t = bloccoEconomicoCantina(abil({ voci: [vuota] }), [sogg()], false, ADESSO)!.testo;
    expect(t).toContain('"stato":"nessun_dato"');
    expect(t).not.toContain("medianaCents");
  });
});
