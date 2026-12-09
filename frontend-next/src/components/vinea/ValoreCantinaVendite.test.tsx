import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { apriDom, chiudiDom } from "@/test/dom";
import type { AnaliticaPortafoglio } from "@/lib/cantina/portfolio";

apriDom();
const { cleanup, render, screen, fireEvent, waitFor } = await import("@testing-library/react");
const { ValoreCantinaVendite } = await import("./ValoreCantinaVendite");

afterEach(cleanup);
afterAll(chiudiDom);

const analitica = (voci: AnaliticaPortafoglio["voci"]): AnaliticaPortafoglio => ({
  generatoAt: "2026-12-09T00:00:00Z", valoreRiferimentoCents: 0, posizioniCorrenti: voci.reduce((s, v) => s + v.bottiglie, 0), posizioniConRiferimento: 0,
  coperturaValore: "non_disponibile", capitaleNotoCents: 0, posizioniTotali: 0, posizioniConCosto: 0, incassiTrasferitiCents: 0, performanceCents: null,
  performancePercentuale: null, coperturaPerformance: "non_disponibile",
  confrontabile: { posizioni: 0, valoreCents: 0, costoCents: 0, differenzaCents: null, percentuale: null }, voci, posizioniSenzaRiferimento: 0,
  ultimoRiferimentoAt: null, serieValore: [],
});

const vendita = (slug: string, i: number, c: number) => ({
  id: `${slug}${i}`, categoria: "transazione_conclusa", centesimi: c, valuta: "eur", osservatoIl: "2026-11-01T10:00:00Z", fonte: `casa${i}`, vinoId: slug,
  annata: 2018, nonMillesimato: false, formatoMl: 750, lottoBottiglie: 1, imposteIncluse: null, commissioniAstaCents: null, spedizioneCents: null,
  condizione: null, condizioneBase: null, evento: null,
});
const client = (abilitata: boolean, chiamate: string[] = []) =>
  ({
    auth: { getSession: async () => ({ data: { session: { user: {} } } }) },
    rpc: async (nome: string, args: { p_voci?: { slug: string; formato: string }[] }) => {
      chiamate.push(nome);
      if (nome === "prezzi_vino_riferimenti") return { data: { abilitata }, error: null };
      return {
        data: {
          abilitata: true, esternaAbilitata: true,
          voci: (args.p_voci ?? []).map((v) => ({
            ...v, soggetto: { vinoId: v.slug, annata: 2018, formatoMl: 750, valuta: "eur" }, collegamento: true, nonCorrispondenti: 0,
            osservazioni: v.slug === "con-vendite" ? [10000, 12000, 11000, 15000, 13000].map((p, i) => vendita(v.slug, i, p)) : [],
          })),
        },
        error: null,
      };
    },
  }) as never;

describe("WI-EXECUTION-15 E — blocco «Valore dalle vendite concluse»", () => {
  it("spento per difetto: senza il sì della porta, o senza voci, non compare e non legge nulla", async () => {
    const chiamate: string[] = [];
    const a = render(<ValoreCantinaVendite client={client(false, chiamate)} analitica={analitica([{ wineSlug: "x", formato: "0,75 L", bottiglie: 1, bottiglieConCosto: 0, costoNotoCents: 0 }])} />);
    await new Promise((r) => setTimeout(r, 20));
    expect(a.container.textContent).toBe("");
    cleanup();
    render(<ValoreCantinaVendite client={client(true)} analitica={analitica([])} />);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId("valore-vendite")).toBeNull();
    expect(chiamate.filter((n) => n === "prezzi_cantina_riferimenti")).toHaveLength(0);
  });

  it("si chiede con un gesto; mostra la sola parte valutabile, la copertura e il confronto sulle stesse bottiglie", async () => {
    const chiamate: string[] = [];
    render(
      <ValoreCantinaVendite
        client={client(true, chiamate)}
        analitica={analitica([
          { wineSlug: "con-vendite", formato: "0,75 L", bottiglie: 2, bottiglieConCosto: 1, costoNotoCents: 8000 },
          { wineSlug: "senza-vendite", formato: "0,75 L", bottiglie: 3, bottiglieConCosto: 3, costoNotoCents: 30000 },
        ])}
      />,
    );
    const bottone = await screen.findByRole("button", { name: "Valuta la cantina" });
    expect(chiamate.filter((n) => n === "prezzi_cantina_riferimenti")).toHaveLength(0);
    fireEvent.click(bottone);
    await waitFor(() => expect(screen.getByTestId("valore-vendite-esito")).toBeTruthy());
    expect(chiamate.filter((n) => n === "prezzi_cantina_riferimenti")).toHaveLength(1);
    expect(screen.getByTestId("valore-vendite-valore").textContent).toContain("240");
    expect(screen.getByTestId("valore-vendite-copertura").textContent).toContain("Solo sulle 2 bottiglie valutabili di 5");
    expect(screen.getByTestId("valore-vendite-motivi").textContent).toContain("3 (vendite concluse comparabili insufficienti)");
    expect(screen.getByTestId("valore-vendite-confronto").textContent).toContain("sulle stesse 1 bottiglia");
    expect(screen.getByTestId("valore-vendite-confronto").textContent).not.toContain("300");
    expect(screen.getByTestId("valore-vendite-data").textContent).toContain("Storico di questa stima non disponibile");
  });

  it("nessuna bottiglia valutabile: «Non disponibile», mai zero euro", async () => {
    render(<ValoreCantinaVendite client={client(true)} analitica={analitica([{ wineSlug: "senza-vendite", formato: "0,75 L", bottiglie: 4, bottiglieConCosto: 0, costoNotoCents: 0 }])} />);
    fireEvent.click(await screen.findByRole("button", { name: "Valuta la cantina" }));
    await waitFor(() => expect(screen.getByTestId("valore-vendite-valore")).toBeTruthy());
    expect(screen.getByTestId("valore-vendite-valore").textContent).toBe("Non disponibile");
    expect(screen.getByTestId("valore-vendite-copertura").textContent).toContain("Nessuna delle 4 bottiglie");
  });
});
