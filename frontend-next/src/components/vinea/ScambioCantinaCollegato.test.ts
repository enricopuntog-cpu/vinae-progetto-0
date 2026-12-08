import { describe, expect, test } from "bun:test";
import type { CellarBottle } from "@/data/cellar";
import type { Wine } from "@/data/wines";
import { righeDaCantina } from "./ScambioCantinaCollegato";

const vino = (p: Partial<Wine>): Wine => ({ id: "x", produttore: "Gaja", nome: "Barolo", annata: 2016, regione: "Piemonte", tipo: "Rosso", formato: "0,75 L", ...p }) as Wine;
const bott = (p: Partial<CellarBottle>): CellarBottle => ({ bottleId: "b", wineVintageId: "barolo", quantita: 1, saleStatus: "non_in_vendita", priceVisibility: "visibile", ...p }) as CellarBottle;

describe("righeDaCantina", () => {
  test("somma le sole bottiglie chiuse del gruppo e porta il costo solo se è lo stesso per tutte", () => {
    const { righe } = righeDaCantina(
      [vino({ id: "1", wineSlug: "barolo", paese: "IT" })],
      [bott({ bottleId: "1", acquisitionCostCents: 5000 }), bott({ bottleId: "2", acquisitionCostCents: 5000 }), bott({ bottleId: "3", quantita: 0, acquisitionCostCents: 5000 })],
    );
    expect(righe).toEqual([{ produttore: "Gaja", nome: "Barolo", annata: 2016, regione: "Piemonte", paese: "IT", tipo: "Rosso", formato: "0,75 L", quantita: 2, acquisitionCostCents: 5000 }]);
    const mix = righeDaCantina([vino({ id: "1", wineSlug: "barolo" })], [bott({ acquisitionCostCents: 5000 }), bott({ bottleId: "2", acquisitionCostCents: 6000 })]);
    expect(mix.righe[0]!.acquisitionCostCents).toBeNull();
  });

  test("non esporta una scheda senza bottiglie ma ne ricorda l'identità per riconoscere i doppioni", () => {
    const { righe, identita } = righeDaCantina([vino({ id: "1", wineSlug: "barolo" })], [bott({ quantita: 0 })]);
    expect(righe).toEqual([]);
    expect(identita.size).toBe(1);
  });

  test("le bottiglie di un altro gruppo non si mescolano (formato diverso = gruppo diverso)", () => {
    const { righe } = righeDaCantina(
      [vino({ id: "1", wineSlug: "barolo" }), vino({ id: "2", wineSlug: "barolo", gruppoCantina: "barolo@1-5l", formato: "1,5 L" })],
      [bott({ wineVintageId: "barolo" }), bott({ bottleId: "m", wineVintageId: "barolo@1-5l", quantita: 1 })],
    );
    expect(righe.map((r) => [r.formato, r.quantita])).toEqual([["0,75 L", 1], ["1,5 L", 1]]);
  });

  test("le bottiglie vendute (anche se ancora «chiuse») e quelle consumate non si esportano; quella in vendita sì", () => {
    const v = [vino({ id: "1", wineSlug: "barolo" })];
    const venduta = righeDaCantina(v, [bott({ bottleId: "1", saleStatus: "venduta" }), bott({ bottleId: "2", quantita: 0, stato: "consumata" })]);
    expect(venduta.righe).toEqual([]);
    // l'identità resta: riacquistare lo stesso vino non è un doppione per caso
    expect(venduta.identita.size).toBe(1);
    const mista = righeDaCantina(v, [bott({ bottleId: "1", saleStatus: "venduta", acquisitionCostCents: 9000 }), bott({ bottleId: "2", saleStatus: "in_vendita", acquisitionCostCents: 5000 }), bott({ bottleId: "3", quantita: 0, stato: "aperta" })]);
    expect(mista.righe.map((r) => [r.quantita, r.acquisitionCostCents])).toEqual([[1, 5000]]);
  });
});
