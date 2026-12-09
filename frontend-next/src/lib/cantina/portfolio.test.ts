import { describe, expect, it } from "bun:test";
import {
  calcolaAnaliticaPortafoglio,
  type PosizionePortafoglioRow,
  type StoricoRiferimentoRow,
} from "@/lib/cantina/portfolio";

let sequenza = 0;
const posizione = (parziale: Partial<PosizionePortafoglioRow>): PosizionePortafoglioRow => ({
  bottleUnitId: `b-${++sequenza}`,
  wineId: "w-1",
  wineSlug: "vino-uno",
  produttore: "Produttore",
  nome: "Etichetta",
  annata: 2020,
  tipo: "Rosso",
  formato: "0,75 L",
  stato: "in_cantina",
  acquiredAt: "2024-01-10T00:00:00.000Z",
  acquisizioneFonte: "manuale",
  costoManualeCents: null,
  ordineAcquistoId: null,
  acquistoPrezzoVenditoreCents: null,
  acquistoLordoCents: null,
  acquistoRimborsoCents: null,
  acquistoNettoCents: null,
  ordineVenditaId: null,
  venditaStato: null,
  venditaPayoutStato: null,
  venditaIncassoCents: null,
  venditaIncassoAt: null,
  cedutaAt: null,
  deletedAt: null,
  consumedAt: null,
  riferimentoCents: null,
  riferimentoComparabili: null,
  riferimentoAt: null,
  ...parziale,
});

const storico = (parziale: Partial<StoricoRiferimentoRow>): StoricoRiferimentoRow => ({
  wineId: "w-1",
  formato: "0,75 L",
  medianaCents: 5000,
  comparabili: 3,
  observedAt: "2026-01-01T00:00:00.000Z",
  ...parziale,
});

const calcola = (
  posizioni: PosizionePortafoglioRow[],
  storicoRighe: StoricoRiferimentoRow[] = [],
) =>
  calcolaAnaliticaPortafoglio({
    generatoAt: "2026-08-26T10:00:00.000Z",
    posizioni,
    storico: storicoRighe,
  });

describe("portafoglio — cantina vuota", () => {
  it("nessuna posizione non è un errore né uno zero inventato", () => {
    const a = calcola([]);
    expect(a.valoreRiferimentoCents).toBe(0);
    expect(a.posizioniCorrenti).toBe(0);
    expect(a.capitaleNotoCents).toBe(0);
    expect(a.performanceCents).toBeNull();
    expect(a.performancePercentuale).toBeNull();
    expect(a.coperturaValore).toBe("non_disponibile");
    expect(a.coperturaPerformance).toBe("non_disponibile");
    expect(a.serieValore).toEqual([]);
  });
});

describe("portafoglio — valore di riferimento", () => {
  it("somma solo il riferimento D3-A delle posizioni correnti", () => {
    const a = calcola([
      posizione({ riferimentoCents: 5000 }),
      posizione({ riferimentoCents: 7000 }),
    ]);
    expect(a.valoreRiferimentoCents).toBe(12000);
    expect(a.coperturaValore).toBe("completa");
  });

  it("un riferimento mancante resta scoperto, non vale zero nel conteggio", () => {
    const a = calcola([
      posizione({ riferimentoCents: 5000 }),
      posizione({ riferimentoCents: null }),
    ]);
    expect(a.valoreRiferimentoCents).toBe(5000);
    expect(a.posizioniConRiferimento).toBe(1);
    expect(a.posizioniCorrenti).toBe(2);
    expect(a.coperturaValore).toBe("parziale");
  });

  it("consumate, eliminate e cedute non sono posizioni correnti", () => {
    const a = calcola([
      posizione({ riferimentoCents: 5000 }),
      posizione({ riferimentoCents: 9000, consumedAt: "2026-02-01T00:00:00.000Z" }),
      posizione({ riferimentoCents: 9000, deletedAt: "2026-02-01T00:00:00.000Z" }),
      posizione({ riferimentoCents: 9000, cedutaAt: "2026-02-01T00:00:00.000Z" }),
    ]);
    expect(a.posizioniCorrenti).toBe(1);
    expect(a.valoreRiferimentoCents).toBe(5000);
    expect(a.coperturaValore).toBe("completa");
  });
});

describe("portafoglio — capitale noto", () => {
  it("usa l'esborso netto dell'ordine per un acquisto Vinea e ignora il costo manuale", () => {
    const a = calcola([
      posizione({
        acquisizioneFonte: "acquisto_vinea",
        ordineAcquistoId: "o-1",
        costoManualeCents: null,
        acquistoLordoCents: 6000,
        acquistoRimborsoCents: 1000,
        acquistoNettoCents: 5000,
      }),
    ]);
    expect(a.capitaleNotoCents).toBe(5000);
    expect(a.posizioniConCosto).toBe(1);
  });

  it("un rimborso totale è un esborso noto di zero, non un fatto sconosciuto", () => {
    const a = calcola([
      posizione({
        acquisizioneFonte: "acquisto_vinea",
        ordineAcquistoId: "o-1",
        acquistoNettoCents: 0,
        consumedAt: "2026-02-01T00:00:00.000Z",
      }),
    ]);
    expect(a.capitaleNotoCents).toBe(0);
    expect(a.posizioniConCosto).toBe(1);
    expect(a.coperturaPerformance).toBe("completa");
    expect(a.performanceCents).toBe(0);
    // Senza esborso maggiore di zero la percentuale non esiste.
    expect(a.performancePercentuale).toBeNull();
  });

  it("un pagamento non autorevole lascia l'esborso sconosciuto", () => {
    const a = calcola([
      posizione({
        acquisizioneFonte: "acquisto_vinea",
        ordineAcquistoId: "o-1",
        acquistoNettoCents: null,
      }),
    ]);
    expect(a.posizioniConCosto).toBe(0);
    expect(a.coperturaPerformance).toBe("non_disponibile");
    expect(a.performanceCents).toBeNull();
  });

  it("il costo manuale zero è noto e non viene confuso con l'assenza", () => {
    const a = calcola([
      posizione({ costoManualeCents: 0 }),
      posizione({ costoManualeCents: null }),
    ]);
    expect(a.capitaleNotoCents).toBe(0);
    expect(a.posizioniConCosto).toBe(1);
    expect(a.posizioniTotali).toBe(2);
    expect(a.coperturaPerformance).toBe("parziale");
  });
});

describe("portafoglio — incassi e performance", () => {
  it("conta solo l'incasso trasferito, mai il prezzo dell'ordine", () => {
    const a = calcola([
      posizione({
        costoManualeCents: 4000,
        cedutaAt: "2026-03-01T00:00:00.000Z",
        ordineVenditaId: "o-9",
        venditaStato: "completato",
        venditaPayoutStato: "trasferito",
        venditaIncassoCents: 7000,
        venditaIncassoAt: "2026-03-01T00:00:00.000Z",
      }),
    ]);
    expect(a.incassiTrasferitiCents).toBe(7000);
    expect(a.performanceCents).toBe(7000 - 4000);
  });

  it("una cessione senza payout trasferito è incompleta, non un incasso zero", () => {
    const a = calcola([
      posizione({
        costoManualeCents: 4000,
        cedutaAt: "2026-03-01T00:00:00.000Z",
        ordineVenditaId: "o-9",
        venditaPayoutStato: "in_attesa",
        venditaIncassoCents: null,
      }),
    ]);
    expect(a.incassiTrasferitiCents).toBe(0);
    expect(a.coperturaPerformance).toBe("parziale");
  });

  it("un importo senza payout trasferito non diventa incasso", () => {
    const a = calcola([
      posizione({
        costoManualeCents: 4000,
        cedutaAt: "2026-03-01T00:00:00.000Z",
        venditaPayoutStato: "in_attesa",
        venditaIncassoCents: 7000,
        venditaIncassoAt: "2026-03-01T00:00:00.000Z",
      }),
    ]);
    expect(a.incassiTrasferitiCents).toBe(0);
    expect(a.performanceCents).toBe(-4000);
    expect(a.coperturaPerformance).toBe("parziale");
  });

  it("un payout trasferito senza data effettiva non diventa incasso", () => {
    const a = calcola([
      posizione({
        costoManualeCents: 4000,
        cedutaAt: "2026-03-01T00:00:00.000Z",
        venditaPayoutStato: "trasferito",
        venditaIncassoCents: 7000,
        venditaIncassoAt: null,
      }),
    ]);
    expect(a.incassiTrasferitiCents).toBe(0);
    expect(a.coperturaPerformance).toBe("parziale");
  });

  it("un riferimento corrente mancante rende parziale la performance", () => {
    const a = calcola([posizione({ costoManualeCents: 4000, riferimentoCents: null })]);
    expect(a.performanceCents).toBe(-4000);
    expect(a.coperturaPerformance).toBe("parziale");
  });

  it("performance = riferimento corrente + incassi trasferiti - esborsi noti", () => {
    const a = calcola([
      posizione({ costoManualeCents: 4000, riferimentoCents: 6000 }),
      posizione({
        costoManualeCents: 3000,
        cedutaAt: "2026-03-01T00:00:00.000Z",
        ordineVenditaId: "o-9",
        venditaPayoutStato: "trasferito",
        venditaIncassoCents: 5000,
        venditaIncassoAt: "2026-03-01T00:00:00.000Z",
      }),
    ]);
    // 6000 + 5000 - (4000 + 3000)
    expect(a.performanceCents).toBe(4000);
    expect(a.performancePercentuale).toBeCloseTo((4000 / 7000) * 100, 6);
    expect(a.coperturaPerformance).toBe("completa");
  });
});

describe("portafoglio — serie del valore nel tempo", () => {
  it("è vuota senza snapshot: nessun dato prima del primo riferimento reale", () => {
    const a = calcola([posizione({ riferimentoCents: 5000 })]);
    expect(a.serieValore).toEqual([]);
  });

  it("un solo punto è una serie valida di un punto", () => {
    const a = calcola([posizione({})], [storico({})]);
    expect(a.serieValore).toEqual([
      { at: "2026-01-01T00:00:00.000Z", valoreCents: 5000, coperte: 1, scoperte: 0 },
    ]);
  });

  it("è solo in avanti e applica i confini di acquisizione e cessione", () => {
    const a = calcola(
      [
        posizione({ wineId: "w-1", acquiredAt: "2025-06-01T00:00:00.000Z" }),
        posizione({
          wineId: "w-2",
          wineSlug: "vino-due",
          acquiredAt: "2025-06-01T00:00:00.000Z",
          cedutaAt: "2026-02-15T00:00:00.000Z",
        }),
      ],
      [
        storico({ wineId: "w-1", medianaCents: 5000, observedAt: "2026-01-01T00:00:00.000Z" }),
        storico({ wineId: "w-2", medianaCents: 8000, observedAt: "2026-01-01T00:00:00.000Z" }),
        storico({ wineId: "w-1", medianaCents: 6000, observedAt: "2026-03-01T00:00:00.000Z" }),
      ],
    );
    expect(a.serieValore.map((p) => p.at)).toEqual([
      "2026-01-01T00:00:00.000Z",
      "2026-03-01T00:00:00.000Z",
    ]);
    // Al primo punto entrambe erano in cantina: 5000 + 8000.
    expect(a.serieValore[0]).toMatchObject({ valoreCents: 13000, coperte: 2, scoperte: 0 });
    // Al secondo la ceduta è uscita e w-1 ha il riferimento più recente.
    expect(a.serieValore[1]).toMatchObject({ valoreCents: 6000, coperte: 1, scoperte: 0 });
  });

  it("dichiara la copertura parziale quando un vino non ha ancora snapshot", () => {
    const a = calcola(
      [posizione({ wineId: "w-1" }), posizione({ wineId: "w-9", wineSlug: "vino-nove" })],
      [storico({ wineId: "w-1", medianaCents: 5000 })],
    );
    expect(a.serieValore).toEqual([
      { at: "2026-01-01T00:00:00.000Z", valoreCents: 5000, coperte: 1, scoperte: 1 },
    ]);
  });

  it("uno snapshot nullo interrompe la copertura senza riportare avanti la mediana", () => {
    const a = calcola(
      [posizione({ wineId: "w-1" })],
      [
        storico({ medianaCents: 5000, observedAt: "2026-01-01T00:00:00.000Z" }),
        storico({ medianaCents: null, comparabili: 2, observedAt: "2026-02-01T00:00:00.000Z" }),
      ],
    );
    expect(a.serieValore).toEqual([
      { at: "2026-01-01T00:00:00.000Z", valoreCents: 5000, coperte: 1, scoperte: 0 },
      { at: "2026-02-01T00:00:00.000Z", valoreCents: 0, coperte: 0, scoperte: 1 },
    ]);
  });
});

describe("WI-EXECUTION-15 E — il confronto vale solo sulla stessa parte confrontabile", () => {
  // Dieci bottiglie da 100 € ciascuna; una sola ha un riferimento (120 €). Il vecchio conto «valore parziale − costo totale»
  // raccontava una perdita di 880 € (−88%) mai avvenuta: il valore delle altre nove è sconosciuto, non zero.
  const dieci = () => [
    posizione({ wineId: "w-a", costoManualeCents: 10000, riferimentoCents: 12000, riferimentoAt: "2026-08-20T00:00:00.000Z" }),
    ...Array.from({ length: 9 }, (_, i) => posizione({ wineId: `w-${i + 2}`, costoManualeCents: 10000 })),
  ];

  it("la differenza si calcola SOLO sulle posizioni con riferimento E costo noto, mai sul costo totale", () => {
    const a = calcola(dieci());
    expect(a.confrontabile).toEqual({ posizioni: 1, valoreCents: 12000, costoCents: 10000, differenzaCents: 2000, percentuale: 20 });
    expect(a.posizioniSenzaRiferimento).toBe(9);
    expect(a.ultimoRiferimentoAt).toBe("2026-08-20T00:00:00.000Z");
  });

  it("riferimenti senza costo e costi senza riferimento non entrano nel confronto", () => {
    const a = calcola([
      posizione({ costoManualeCents: null, riferimentoCents: 9000 }),
      posizione({ costoManualeCents: 4000, riferimentoCents: null }),
    ]);
    expect(a.confrontabile).toEqual({ posizioni: 0, valoreCents: 0, costoCents: 0, differenzaCents: null, percentuale: null });
  });

  it("un costo noto zero con riferimento è confrontabile (differenza positiva, percentuale non definita)", () => {
    const a = calcola([posizione({ costoManualeCents: 0, riferimentoCents: 5000 })]);
    expect(a.confrontabile).toMatchObject({ posizioni: 1, differenzaCents: 5000, percentuale: null });
  });

  it("le bottiglie consumate, cedute o eliminate non fanno parte del confronto corrente", () => {
    const a = calcola([
      posizione({ costoManualeCents: 4000, riferimentoCents: 6000 }),
      posizione({ costoManualeCents: 4000, riferimentoCents: 6000, consumedAt: "2026-02-01T00:00:00.000Z" }),
      posizione({ costoManualeCents: 4000, riferimentoCents: 6000, deletedAt: "2026-02-01T00:00:00.000Z" }),
      posizione({ costoManualeCents: 4000, riferimentoCents: 6000, cedutaAt: "2026-02-01T00:00:00.000Z" }),
    ]);
    expect(a.confrontabile.posizioni).toBe(1);
    expect(a.confrontabile.differenzaCents).toBe(2000);
  });

  it("formati e costi diversi dello stesso vino si sommano per posizione, ognuna col suo costo", () => {
    const a = calcola([
      posizione({ wineId: "w-1", formato: "0,75 L", costoManualeCents: 3000, riferimentoCents: 5000 }),
      posizione({ wineId: "w-1", formato: "1,5 L", costoManualeCents: 9000, riferimentoCents: 12000 }),
    ]);
    expect(a.confrontabile).toMatchObject({ posizioni: 2, valoreCents: 17000, costoCents: 12000, differenzaCents: 5000 });
  });

  it("l'ultima data di riferimento è la più recente fra le posizioni valutate; assente se nessuna lo è", () => {
    const a = calcola([
      posizione({ riferimentoCents: 100, riferimentoAt: "2026-05-01T00:00:00.000Z" }),
      posizione({ riferimentoCents: 100, riferimentoAt: "2026-07-01T00:00:00.000Z" }),
    ]);
    expect(a.ultimoRiferimentoAt).toBe("2026-07-01T00:00:00.000Z");
    expect(calcola([posizione({})]).ultimoRiferimentoAt).toBeNull();
  });

  it("una Cantina grande (2.000 bottiglie) resta lineare e coerente", () => {
    const molte = Array.from({ length: 2000 }, (_, i) =>
      posizione({ wineId: `w-${i % 200}`, costoManualeCents: i % 2 === 0 ? 1000 : null, riferimentoCents: i % 4 === 0 ? 1500 : null }),
    );
    const t0 = performance.now();
    const a = calcola(molte);
    expect(performance.now() - t0).toBeLessThan(500);
    expect(a.confrontabile.posizioni).toBe(500);
    expect(a.confrontabile.differenzaCents).toBe(500 * 500);
    expect(a.posizioniSenzaRiferimento).toBe(1500);
  });
});
