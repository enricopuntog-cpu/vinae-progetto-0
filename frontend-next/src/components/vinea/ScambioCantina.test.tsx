import { describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ScambioCantina } from "./ScambioCantina";

const porta = { aggiungiBottiglie: async () => ({ ok: false as const, error: "no" }) };

describe("ScambioCantina (rendering iniziale)", () => {
  const html = renderToStaticMarkup(<ScambioCantina porta={porta} righeEsportazione={[]} />);

  it("il campo del file ha un'etichetta associata e accetta solo CSV", () => {
    expect(html).toMatch(/<label[^>]*for="([^"]+)"[^>]*>File CSV da importare/);
    expect(html).toContain('type="file"');
    expect(html).toContain('accept=".csv,text/csv"');
  });

  it("dichiara che l'importazione non pubblica, non modifica e non invia al catalogo", () => {
    expect(html).toContain("non pubblica nulla");
    expect(html).toContain("non modifica né");
    expect(html).toContain("catalogo condiviso");
  });

  it("senza bottiglie «Esporta» è spento, il modello si scarica sempre, e non compare alcuna anteprima", () => {
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Esporta la mia Cantina<\/button>/);
    expect(html).toContain("Scarica il modello");
    expect(html).not.toContain("Importa ");
    expect(html).not.toContain('role="alert"');
  });

  it("con bottiglie «Esporta» è attivo", () => {
    const con = renderToStaticMarkup(
      <ScambioCantina porta={porta} righeEsportazione={[{ produttore: "A", nome: "B", annata: 2019, regione: "", tipo: "Rosso", formato: "0,75 L", quantita: 1 }]} />,
    );
    expect(con).not.toMatch(/<button[^>]*disabled=""[^>]*>Esporta la mia Cantina<\/button>/);
  });
});
