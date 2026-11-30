import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { apriDom, chiudiDom } from "@/test/dom";

/** WI-020 — la stima dichiara ciò che non confronta: le condizioni della bottiglia non sono nei dati di mercato. */
apriDom();
const { cleanup, render, screen } = await import("@testing-library/react");
const { EsitoStima } = await import("./StimaPrezzoVino");
const { leggiStimaUtente } = await import("@/lib/prezzi/porta-utente");

afterEach(cleanup);
afterAll(chiudiDom);

describe("EsitoStima", () => {
  it("con dati insufficienti e con una stima dice che richiesti e condizioni non entrano nel calcolo", () => {
    const comune = { regola: "realizzati-v1", comparabili: 2, richiestiConsiderati: 3, spiegazione: "" };
    const stima = { esito: "stima" as const, regola: "realizzati-v1", valuta: "eur", medianaCents: 5000, quartileBassoCents: 4500,
      quartileAltoCents: 5500, comparabili: 6, richiestiConsiderati: 0, periodo: { dal: "2026-01-01", al: "2026-11-01" },
      fonti: ["vinea_interno"], incertezza: "alta" as const, spiegazione: "" };
    for (const valutazione of [{ esito: "dati_insufficienti" as const, ...comune }, stima]) {
      render(<EsitoStima esito={{ stato: "valutata", valutazione, condizioni: {} }} />);
      const testo = screen.getByRole("status").textContent ?? "";
      expect(testo).toContain("non sono vendite e non entrano nel calcolo");
      expect(testo).toContain("Non tiene conto delle condizioni di questa bottiglia");
      expect(screen.queryByTestId("condizioni-vendite")).toBeNull();
      cleanup();
    }
  });

  it("le condizioni dichiarate nelle vendite si mostrano come conteggi, senza cambiare la stima", () => {
    const valutazione = { esito: "dati_insufficienti" as const, regola: "realizzati-v1", comparabili: 5,
      richiestiConsiderati: 0, spiegazione: "" };
    render(<EsitoStima esito={{ stato: "valutata", valutazione, condizioni: { Ottimo: 3, non_dichiarata: 2 } }} />);
    expect(screen.getByTestId("condizioni-vendite").textContent)
      .toBe("Condizione dichiarata dal venditore nelle vendite del periodo: Ottimo 3, non dichiarata 2.");
    expect(screen.getByRole("status").textContent).toContain("Non tiene conto delle condizioni di questa bottiglia");
  });
});

describe("porta utente della stima", () => {
  const porta = (condizioniVendite: unknown) =>
    ({ rpc: async () => ({ data: { abilitata: true, soggetto: null, osservazioni: [], condizioniVendite }, error: null }) }) as never;

  it("accetta solo condizioni dell'elenco chiuso con conteggi interi positivi", async () => {
    const r = await leggiStimaUtente(
      porta({ Ottimo: 2, Perfetto: -1, Buono: 1.5, inventata: 9, non_dichiarata: 4 }), "s", "0,75 L", new Date());
    expect(r.ok && r.data.stato === "valutata" ? r.data.condizioni : null).toEqual({ Ottimo: 2, non_dichiarata: 4 });
  });

  it("una porta senza il campo (finestra di rilascio) non inventa condizioni", async () => {
    const r = await leggiStimaUtente(porta(undefined), "s", "0,75 L", new Date());
    expect(r.ok && r.data.stato === "valutata" ? r.data.condizioni : null).toEqual({});
  });
});
