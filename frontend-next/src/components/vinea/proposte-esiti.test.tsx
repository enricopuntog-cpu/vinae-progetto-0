import { afterAll, afterEach, describe, expect, it } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { apriDom, chiudiDom } from "@/test/dom";

/** WI-020 — chi ha contribuito un dato raggiunge l'esito: solo ciò che la porta autorizza, mai note del curatore. */
apriDom();
const { cleanup, render, screen, waitFor } = await import("@testing-library/react");
const { ProposteInviate } = await import("./ProposteInviate");

afterEach(cleanup);
afterAll(chiudiDom);

const CODICE = "10000000-0000-4000-8000-000000000001";
const riga = (id: number, stato: string) =>
  ({ id, produttore: "P", nome: `Vino ${id}`, annata: 2019, stato, inviata_il: "2026-11-30T10:00:00Z" });

function client(esiti: unknown, errore = false) {
  const chiamate: [string, unknown][] = [];
  const c = {
    rpc: async (nome: string, args?: unknown) => {
      chiamate.push([nome, args]);
      if (nome === "catalogo_proposte_mie") {
        return { data: [riga(1, "accolta"), riga(2, "in_revisione"), riga(-3, "in_attesa_di_invio"), riga(4, "gia_presente")], error: null };
      }
      return errore ? { data: null, error: { code: "PGRST202" } } : { data: esiti, error: null };
    },
  };
  return { client: c as unknown as SupabaseClient, chiamate };
}

describe("esito delle proposte inviate", () => {
  it("chiede l'esito delle sole proposte accolte e collega la scheda visibile", async () => {
    const b = client({
      "1": { codice: CODICE, collegamento: "verificato", nota: "NOTA DEL CURATORE" },
      "4": { codice: null, collegamento: "in_revisione" },
      "2": { codice: CODICE, collegamento: "verificato" },
    });
    render(<ProposteInviate client={b.client} utenteId="u" />);
    await waitFor(() => expect(screen.getAllByTestId("esito-proposta")).toHaveLength(2));
    expect(b.chiamate.find(([n]) => n === "catalogo_proposte_esiti")?.[1]).toEqual({ p_ids: [1, 4] });
    const link = screen.getAllByRole("link", { name: "Apri la scheda del catalogo" });
    expect(link).toHaveLength(1);
    expect(link[0]!.getAttribute("href")).toBe(`/vino-catalogo/${CODICE}`);
    const testo = screen.getByTestId("proposte-inviate").textContent ?? "";
    expect(testo).toContain("il tuo vino è collegato alla scheda");
    expect(testo).toContain("il collegamento del tuo vino è in revisione");
    expect(testo).not.toContain("NOTA DEL CURATORE");
  });

  it("un codice non valido o una porta assente non producono collegamenti né errori: l'elenco resta", async () => {
    const casi = [
      client({ "1": { codice: "../admin", collegamento: "assente" }, "4": { collegamento: "inventato" } }),
      client(null, true),
    ];
    for (const b of casi) {
      const { unmount } = render(<ProposteInviate client={b.client} utenteId="u" />);
      await waitFor(() => expect(b.chiamate.some(([n]) => n === "catalogo_proposte_esiti")).toBe(true));
      await new Promise((r) => setTimeout(r, 10));
      expect(screen.queryByRole("link")).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.getByTestId("proposte-inviate").textContent).toContain("Vino 1");
      unmount();
    }
  });
});
