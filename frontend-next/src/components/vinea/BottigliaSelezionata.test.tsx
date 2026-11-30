import { afterAll, afterEach, describe, expect, it } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { apriDom, chiudiDom } from "@/test/dom";

/** WI-020 — Cantina 3D: il pannello della bottiglia scelta e il solo punto in cui arrivano i dati del catalogo. */
apriDom();
const { cleanup, fireEvent, render, screen, waitFor } = await import("@testing-library/react");
const { BottigliaSelezionata } = await import("./BottigliaSelezionata");

afterEach(cleanup);
afterAll(chiudiDom);

const VINO = { nome: "Rosso", annata: 2019, produttore: "P", regione: "Piemonte", wineSlug: "p-rosso-2019", detailHref: null };
const CODICE = "10000000-0000-4000-8000-000000000001";

function client(collegato: boolean) {
  const chiamate: string[] = [];
  const c = {
    auth: { getSession: async () => ({ data: { session: {} } }) },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: "w" }, error: null }) }) }) }),
    rpc: async (nome: string) => {
      chiamate.push(nome);
      return {
        data: collegato
          ? { codice: CODICE, annata: 2019, dati_documentati: [{ attributo: "grapes", valore: ["Nebbiolo"], fonte: "Consorzio" }] }
          : null,
        error: null,
      };
    },
  };
  return { client: c as unknown as SupabaseClient, chiamate };
}

describe("BottigliaSelezionata", () => {
  it("senza annuncio non offre alcuna scheda da aprire; con annuncio punta al suo indirizzo", () => {
    const { rerender } = render(
      <BottigliaSelezionata vino={VINO} posizione="modulo A" catalogo={null} catalogoDisponibile={false} />,
    );
    expect(screen.queryByRole("link")).toBeNull();
    rerender(
      <BottigliaSelezionata vino={{ ...VINO, detailHref: "/annuncio/vendo-rosso" }} posizione="modulo A"
        catalogo={null} catalogoDisponibile={false} />,
    );
    expect(screen.getByRole("link", { name: "Apri annuncio" }).getAttribute("href")).toBe("/annuncio/vendo-rosso");
  });

  it("i dati del vino si leggono solo su richiesta, con la fonte, e si distinguono dalla bottiglia", async () => {
    const b = client(true);
    render(<BottigliaSelezionata vino={VINO} posizione="modulo A" catalogo={b.client} catalogoDisponibile />);
    expect(b.chiamate).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Dati dal catalogo" }));
    await waitFor(() => expect(screen.getByTestId("vino-collegato")).toBeDefined());
    const testo = screen.getByTestId("bottiglia-selezionata").textContent ?? "";
    expect(testo).toContain("Nebbiolo");
    expect(testo).toContain("Consorzio");
    expect(testo).toContain("non questa singola bottiglia");
    expect(screen.getByRole("link", { name: "Scheda del catalogo" }).getAttribute("href")).toBe(`/vino-catalogo/${CODICE}`);
  });

  it("vino senza collegamento rivisto: lo dice e non mostra dati; catalogo non consultabile: nessun comando", async () => {
    const b = client(false);
    const { unmount } = render(
      <BottigliaSelezionata vino={VINO} posizione="m" catalogo={b.client} catalogoDisponibile />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Dati dal catalogo" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("non c'è ancora un collegamento"));
    expect(screen.queryByTestId("vino-collegato")).toBeNull();
    unmount();
    render(<BottigliaSelezionata vino={VINO} posizione="m" catalogo={b.client} catalogoDisponibile={false} />);
    expect(screen.queryByRole("button", { name: "Dati dal catalogo" })).toBeNull();
  });
});
