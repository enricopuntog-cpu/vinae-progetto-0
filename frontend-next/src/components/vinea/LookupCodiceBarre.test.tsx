import { describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { creaPortaInMemoria } from "@/lib/barcode/lookup";
import { LookupCodiceBarre } from "./LookupCodiceBarre";

const porta = creaPortaInMemoria([]);

describe("LookupCodiceBarre (rendering iniziale)", () => {
  const html = renderToStaticMarkup(<LookupCodiceBarre porta={porta} onScelto={() => {}} onManuale={() => {}} onOcr={() => {}} />);

  it("il campo ha un'etichetta associata e tastiera numerica", () => {
    expect(html).toContain("Codice a barre (facoltativo)");
    expect(html).toMatch(/<label[^>]*for="([^"]+)"/);
    expect(html).toContain('inputMode="numeric"');
  });
  it("la via d'uscita c'è sempre: compila a mano e leggi l'etichetta", () => {
    expect(html).toContain("Compila a mano");
    expect(html).toContain("Leggi l&#x27;etichetta");
  });
  it("«Cerca» è spento finché il codice non è valido, e senza fotocamera non compare «Inquadra il codice»", () => {
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Cerca<\/button>/);
    expect(html).not.toContain("Inquadra il codice");
  });
  it("senza onOcr il pulsante dell'etichetta non compare", () => {
    const senza = renderToStaticMarkup(<LookupCodiceBarre porta={porta} onScelto={() => {}} onManuale={() => {}} />);
    expect(senza).not.toContain("Leggi l&#x27;etichetta");
  });
  it("nessun errore mostrato prima che l'utente tocchi il campo", () => {
    expect(html).not.toContain('role="alert"');
  });
});
