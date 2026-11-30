import { afterAll, afterEach, describe, expect, it } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { apriDom, chiudiDom } from "@/test/dom";
import { leggiVinoCollegato } from "./vino-collegato";

/** WI-020 — dal vino di un annuncio o della Cantina ai dati del catalogo, solo tramite un collegamento rivisto. */
apriDom();
const { cleanup, render, screen, waitFor, fireEvent } = await import("@testing-library/react");
const { VinoCollegato } = await import("@/components/vinea/VinoCollegato");

afterEach(cleanup);
afterAll(chiudiDom);

const ID = "40000000-0000-4000-8000-000000000001";
const CODICE = "40000000-0000-4000-8000-000000000002";
const COLLEGATO = {
  codice: CODICE, produttore: "Tenuta di prova", nome: "Rosso", annata: 2019,
  dati_documentati: [{ attributo: "grapes", valore: ["Nebbiolo"], fonte: "Consorzio di prova", annata: null }],
};

function finto(opzioni: { sessione?: boolean; vino?: { id: string } | null; rpc?: { data?: unknown; error?: unknown } } = {}) {
  const chiamate: string[] = [];
  const client = {
    auth: { getSession: async () => ({ data: { session: opzioni.sessione === false ? null : {} } }) },
    from: (tabella: string) => ({
      select: () => ({
        eq: (_c: string, slug: string) => ({
          maybeSingle: async () => {
            chiamate.push(`${tabella}:${slug}`);
            return { data: opzioni.vino === undefined ? { id: ID } : opzioni.vino, error: null };
          },
        }),
      }),
    }),
    rpc: async (nome: string, args: Record<string, unknown>) => {
      chiamate.push(`${nome}:${String(args.p_wine_id)}`);
      return { data: null, error: null, ...(opzioni.rpc ?? { data: COLLEGATO }) };
    },
  };
  return { client: client as unknown as SupabaseClient, chiamate };
}

describe("leggiVinoCollegato", () => {
  it("risolve lo slug e chiede alla porta del database il vino collegato", async () => {
    const b = finto();
    expect(await leggiVinoCollegato(b.client, "rosso-2019")).toMatchObject({
      codice: CODICE, annata: 2019, dati: [{ attributo: "grapes", valore: "Nebbiolo", fonte: "Consorzio di prova" }],
    });
    expect(b.chiamate).toEqual(["wines:rosso-2019", `vino_scheda_collegata:${ID}`]);
  });

  it("visitatore, vino ignoto, nessun collegamento, errore o codice anomalo: nulla da mostrare", async () => {
    const visitatore = finto({ sessione: false });
    expect(await leggiVinoCollegato(visitatore.client, "x")).toBeNull();
    expect(visitatore.chiamate).toEqual([]);
    for (const opzioni of [
      { vino: null }, { rpc: { data: null } }, { rpc: { error: { code: "PGRST202" } } },
      { rpc: { data: { ...COLLEGATO, codice: "../admin" } } },
    ]) {
      expect(await leggiVinoCollegato(finto(opzioni).client, "x")).toBeNull();
    }
    expect(await leggiVinoCollegato(null, "x")).toBeNull();
  });
});

describe("VinoCollegato", () => {
  it("in automatico mostra i dati con la fonte e il collegamento alla scheda", async () => {
    render(<VinoCollegato client={finto().client} wineSlug="rosso-2019" automatico />);
    await waitFor(() => expect(screen.getByTestId("vino-collegato")).toBeDefined());
    const blocco = screen.getByTestId("vino-collegato");
    expect(blocco.textContent).toContain("Nebbiolo");
    expect(blocco.textContent).toContain("Consorzio di prova");
    expect(blocco.querySelector(`a[href="/vino-catalogo/${CODICE}"]`)).not.toBeNull();
  });

  it("senza collegamento non compare nulla", async () => {
    const b = finto({ rpc: { data: null } });
    const { container } = render(<VinoCollegato client={b.client} wineSlug="x" automatico />);
    await waitFor(() => expect(b.chiamate).toHaveLength(2));
    expect(container.textContent).toBe("");
  });

  it("in Cantina si chiede con un gesto, e solo se il catalogo è disponibile", async () => {
    const b = finto();
    const spento = render(<VinoCollegato client={b.client} wineSlug="x" disponibile={false} />);
    expect(spento.container.textContent).toBe("");
    spento.unmount();
    render(<VinoCollegato client={b.client} wineSlug="x" disponibile />);
    expect(b.chiamate).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Dati dal catalogo" }));
    await waitFor(() => expect(screen.getByTestId("vino-collegato")).toBeDefined());
  });
});
