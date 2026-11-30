import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { apriDom, chiudiDom } from "@/test/dom";

/** WI-020 — la stima dichiara ciò che non confronta: le condizioni della bottiglia non sono nei dati di mercato. */
apriDom();
const { cleanup, render, screen } = await import("@testing-library/react");
const { EsitoStima } = await import("./StimaPrezzoVino");

afterEach(cleanup);
afterAll(chiudiDom);

describe("EsitoStima", () => {
  it("con dati insufficienti e con una stima dice che richiesti e condizioni non entrano nel calcolo", () => {
    const comune = { regola: "realizzati-v1", comparabili: 2, richiestiConsiderati: 3, spiegazione: "" };
    const stima = { esito: "stima" as const, regola: "realizzati-v1", valuta: "eur", medianaCents: 5000, quartileBassoCents: 4500,
      quartileAltoCents: 5500, comparabili: 6, richiestiConsiderati: 0, periodo: { dal: "2026-01-01", al: "2026-11-01" },
      fonti: ["vinea_interno"], incertezza: "alta" as const, spiegazione: "" };
    for (const valutazione of [{ esito: "dati_insufficienti" as const, ...comune }, stima]) {
      render(<EsitoStima esito={{ stato: "valutata", valutazione }} />);
      const testo = screen.getByRole("status").textContent ?? "";
      expect(testo).toContain("non sono vendite e non entrano nel calcolo");
      expect(testo).toContain("Non tiene conto delle condizioni di questa bottiglia");
      cleanup();
    }
  });
});
