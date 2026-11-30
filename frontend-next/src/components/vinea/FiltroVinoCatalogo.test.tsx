import { afterAll, afterEach, describe, expect, it } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { apriDom, chiudiDom } from "@/test/dom";
import {
  ANNATE_TUTTE,
  annatePresenti,
  corrispondeAnnataEFormato,
  FORMATI_TUTTI,
  formatiPresenti,
} from "@/lib/esplora/filtri";

/** WI-020 — il mercato filtrato per annata, formato e vino del catalogo: solo collegamenti rivisti. */
apriDom();
const { cleanup, fireEvent, render, renderHook, screen, waitFor } = await import("@testing-library/react");
const { AvvisoFiltroVino, useFiltroVinoCatalogo } = await import("./FiltroVinoCatalogo");

afterEach(cleanup);
afterAll(chiudiDom);

const UUID = "10000000-0000-4000-8000-000000000001";
const vino = (annata: number, formato: string) => ({ annata, formato });

describe("annata e formato", () => {
  const annunci = [vino(2018, "0,75 L"), vino(2020, "1,5 L"), vino(2018, "0,75 L"), vino(0, "")];

  it("offre solo ciò che gli annunci hanno davvero", () => {
    expect(annatePresenti(annunci)).toEqual(["2020", "2018"]);
    expect(formatiPresenti(annunci)).toEqual(["0,75 L", "1,5 L"]);
  });

  it("i due filtri valgono insieme; «tutti» non esclude nessuno, nemmeno chi non ha il dato", () => {
    expect(annunci.filter((v) => corrispondeAnnataEFormato(v, ANNATE_TUTTE, FORMATI_TUTTI))).toHaveLength(4);
    expect(annunci.filter((v) => corrispondeAnnataEFormato(v, "2018", FORMATI_TUTTI))).toHaveLength(2);
    expect(annunci.filter((v) => corrispondeAnnataEFormato(v, "2018", "1,5 L"))).toHaveLength(0);
  });
});

function client(risposta: { data?: unknown; error?: { code: string } }, utente = true) {
  const chiamate: [string, unknown][] = [];
  const c = {
    auth: { getUser: async () => ({ data: { user: utente ? {} : null } }) },
    rpc: async (nome: string, args: unknown) => {
      chiamate.push([nome, args]);
      return { data: null, error: null, ...risposta };
    },
  };
  return { client: c as unknown as SupabaseClient, chiamate };
}

const scheda = (annunci: unknown[]) => ({
  data: { vino: { vino_id: UUID, lwin7: null, produttore: "Produttore", nome: "Rosso" }, annunci },
});

describe("filtro per vino del catalogo", () => {
  it("l'insieme è quello della scheda, anche oltre i dodici annunci che la scheda mostra", async () => {
    const annunci = Array.from({ length: 20 }, (_, i) => ({ slug: `annuncio-${i}`, prezzo_cents: 100, annata: 2019 }));
    const b = client(scheda(annunci));
    const { result } = renderHook(() => useFiltroVinoCatalogo(b.client, UUID));
    await waitFor(() => expect(result.current.stato).toBe("attivo"));
    expect(result.current.stato === "attivo" ? result.current.slug.size : 0).toBe(20);
    expect(b.chiamate).toEqual([["vini_canonici_scheda", { p_codice: UUID }]]);
  });

  it("senza codice non legge nulla; codice non valido, catalogo spento, visitatore ed errore sono dichiarati", async () => {
    const vuoto = client(scheda([]));
    expect(renderHook(() => useFiltroVinoCatalogo(vuoto.client, null)).result.current).toEqual({ stato: "assente" });
    expect(vuoto.chiamate).toEqual([]);
    const casi = [
      [client(scheda([])), "non-un-codice", "assente"],
      [client({ data: null }), UUID, "assente"],
      [client(scheda([]), false), UUID, "accesso"],
      [client({ error: { code: "XX000" } }), UUID, "non_disponibile"],
    ] as const;
    for (const [b, codice, motivo] of casi) {
      const { result, unmount } = renderHook(() => useFiltroVinoCatalogo(b.client, codice));
      await waitFor(() => expect(result.current).toEqual({ stato: "non_disponibile", motivo }));
      unmount();
    }
  });

  it("l'avviso spiega il filtro, nega l'abbinamento per nome e si toglie con un gesto", () => {
    let rimossi = 0;
    const { container, rerender } = render(<AvvisoFiltroVino filtro={{ stato: "assente" }} onRimuovi={() => rimossi++} />);
    expect(container.textContent).toBe("");
    rerender(<AvvisoFiltroVino filtro={{ stato: "attivo", codice: UUID, titolo: "P — N", slug: new Set() }}
      onRimuovi={() => rimossi++} />);
    expect(screen.getByRole("status").textContent).toContain("Un nome uguale non basta");
    expect(screen.getByRole("link", { name: "P — N" }).getAttribute("href")).toBe(`/vino-catalogo/${UUID}`);
    rerender(<AvvisoFiltroVino filtro={{ stato: "non_disponibile", motivo: "accesso" }} onRimuovi={() => rimossi++} />);
    expect(screen.getByRole("status").textContent).toContain("serve accedere");
    fireEvent.click(screen.getByRole("button", { name: "Mostra tutto il mercato" }));
    expect(rimossi).toBe(1);
  });
});
