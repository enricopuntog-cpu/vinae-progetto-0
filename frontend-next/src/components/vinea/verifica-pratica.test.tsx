import { afterAll, afterEach, describe, expect, it } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { apriDom, chiudiDom } from "@/test/dom";

/** WI-020 — proprietario: pratica, una foto con consenso separato, ritiro. Revisore: evidenze e lettura della foto. */
apriDom();
const { cleanup, fireEvent, render, screen, waitFor } = await import("@testing-library/react");
const { RichiestaVerificaBottiglia } = await import("./RichiestaVerificaBottiglia");
const { EvidenzaFoto, MESSAGGI_ANALISI } = await import("./azienda-admin/EvidenzaFoto");

afterEach(cleanup);
afterAll(chiudiDom);

const BOTTIGLIA = "50000000-0000-4000-8000-000000000001";
const PRATICA = { id: "50000000-0000-4000-8000-000000000002", stato: "aperta", segnali: ["etichetta_non_coerente"], foto: null };

function proprietario(opzioni: { pratica?: unknown; fotoAttive?: boolean; erroreRitiro?: boolean } = {}) {
  let pratica: unknown = opzioni.pratica === undefined ? PRATICA : opzioni.pratica;
  const chiamate: [string, Record<string, unknown> | undefined][] = [];
  const client = {
    rpc: async (nome: string, args?: Record<string, unknown>) => {
      chiamate.push([nome, args]);
      if (nome === "cellar_verifica_autenticita_mia") return { data: pratica, error: null };
      if (nome === "cellar_verifica_autenticita_foto_disponibile") return { data: opzioni.fotoAttive ?? false, error: null };
      if (nome === "cellar_verifica_autenticita_foto_allega") {
        pratica = { ...PRATICA, foto: { consenso_il: "2026-11-30T10:00:00Z", integra: true, analizzata: false } };
        return { data: "allegata", error: null };
      }
      if (nome === "cellar_verifica_autenticita_ritira") {
        if (opzioni.erroreRitiro) return { data: null, error: { code: "XX000", message: "SEGRETO" } };
        pratica = { ...PRATICA, stato: "chiusa" };
        return { data: "ritirata", error: null };
      }
      return { data: null, error: null };
    },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { immagini: ["u/a.jpg", "u/b.jpg"] }, error: null }) }) }) }),
    storage: { from: () => ({ createSignedUrl: async (p: string) => ({ data: { signedUrl: `https://vinea.test/firmata/${p}` } }) }) },
  };
  return { client: client as unknown as SupabaseClient, chiamate, nomi: () => chiamate.map(([n]) => n) };
}

const apri = async (client: SupabaseClient) => {
  render(<RichiestaVerificaBottiglia client={client} bottleUnitId={BOTTIGLIA} produttore="Produttore" annata={2019} />);
  fireEvent.click(screen.getByTestId("verifica-apri"));
};

describe("pratica del proprietario", () => {
  it("nessuna richiesta finché non si apre; senza pratica compare il modulo di sempre", async () => {
    const b = proprietario({ pratica: null });
    render(<RichiestaVerificaBottiglia client={b.client} bottleUnitId={BOTTIGLIA} produttore="P" annata={null} />);
    expect(b.chiamate).toEqual([]);
    fireEvent.click(screen.getByTestId("verifica-apri"));
    await waitFor(() => expect(screen.getByTestId("verifica-bottiglia")).toBeDefined());
    expect(screen.queryByTestId("verifica-pratica")).toBeNull();
  });

  it("verifica foto spenta: stato e ritiro, nessuna scelta di foto", async () => {
    const b = proprietario();
    await apri(b.client);
    await waitFor(() => expect(screen.getByTestId("verifica-pratica")).toBeDefined());
    await waitFor(() => expect(b.nomi()).toContain("cellar_verifica_autenticita_foto_disponibile"));
    expect(screen.queryByTestId("verifica-foto-scelta")).toBeNull();
    expect(screen.getByTestId("verifica-pratica").textContent).toContain("Nessuno stabilisce se la bottiglia è autentica");
  });

  it("serve scegliere UNA foto e dare il consenso; poi si vede che è allegata", async () => {
    const b = proprietario({ fotoAttive: true });
    await apri(b.client);
    await waitFor(() => expect(screen.getByTestId("verifica-foto-scelta")).toBeDefined());
    const allega = screen.getByRole("button", { name: "Allega la foto" }) as HTMLButtonElement;
    expect(allega.disabled).toBe(true);
    fireEvent.click(screen.getAllByRole("radio")[1]!);
    expect(allega.disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(allega);
    await waitFor(() => expect(screen.getByTestId("verifica-foto-allegata")).toBeDefined());
    expect(b.chiamate.find(([n]) => n === "cellar_verifica_autenticita_foto_allega")?.[1])
      .toEqual({ p_richiesta: PRATICA.id, p_percorso: "u/b.jpg", p_consenso: true });
  });

  it("il ritiro riporta al modulo dichiarando chiusa la richiesta precedente", async () => {
    const b = proprietario();
    await apri(b.client);
    await waitFor(() => expect(screen.getByTestId("verifica-pratica")).toBeDefined());
    fireEvent.click(screen.getByRole("button", { name: "Ritira la richiesta e il consenso" }));
    await waitFor(() => expect(screen.getByTestId("verifica-bottiglia").textContent).toContain("La richiesta precedente è chiusa"));
  });

  it("un ritiro non riuscito lo dice senza dettagli interni e la pratica resta", async () => {
    const b = proprietario({ erroreRitiro: true });
    await apri(b.client);
    await waitFor(() => expect(screen.getByTestId("verifica-pratica")).toBeDefined());
    fireEvent.click(screen.getByRole("button", { name: "Ritira la richiesta e il consenso" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Non è stato possibile ritirare"));
    expect(document.body.textContent).not.toContain("SEGRETO");
    expect(screen.getByTestId("verifica-pratica")).toBeDefined();
  });
});

describe("EvidenzaFoto (revisore)", () => {
  const FOTO = {
    consenso_il: "2026-11-30T10:00:00Z",
    integra: true,
    evidenza: {
      sha256: "ab".repeat(32), motore: "m", registrata_il: "2026-11-30T10:01:00Z",
      esito: { autenticita: "non_determinabile" as const, qualita: { sufficiente: true, motivi: [] },
        lettura: { confidenza: 91, produttore: "coerente", annata_letta: 2019 }, annuncio: "non_coerente",
        segnali: ["etichetta_non_coerente"], mancanti: ["annata_non_letta"], revisione_specialistica: true },
    },
  };

  it("mostra segnali, mancanze e confronto con l'annuncio, mai un verdetto", () => {
    render(<EvidenzaFoto richiestaId="r" chiusa={false} foto={FOTO} onAnalizzata={() => {}} />);
    const testo = screen.getByTestId("evidenza-foto").textContent ?? "";
    for (const t of ["annata letta 2019", "Annuncio: non coerente", "annata non letta", "Da rivedere con attenzione",
      "Autenticità: non determinabile"]) expect(testo).toContain(t);
    expect(testo).not.toMatch(/autentica\b|contraffatt|falsa\b/i);
  });

  it("la lettura invia solo la pratica; un rifiuto del server è spiegato, il successo ricarica", async () => {
    const corpi: string[] = [];
    const risposte = [new Response(JSON.stringify({ stato: "acquisizione_disattivata" }), { status: 409 }), new Response("{}")];
    let ricariche = 0;
    render(<EvidenzaFoto richiestaId="r-1" chiusa={false} foto={{ ...FOTO, evidenza: null }} onAnalizzata={() => ricariche++}
      invia={(async (_u: unknown, i?: RequestInit) => { corpi.push(String(i?.body)); return risposte.shift()!; }) as typeof fetch} />);
    fireEvent.click(screen.getByRole("button", { name: "Leggi la foto" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(MESSAGGI_ANALISI.acquisizione_disattivata));
    fireEvent.click(screen.getByRole("button", { name: "Leggi la foto" }));
    await waitFor(() => expect(ricariche).toBe(1));
    expect(corpi).toEqual(['{"richiestaId":"r-1"}', '{"richiestaId":"r-1"}']);
  });

  it("pratica chiusa o file cambiato: nessun comando di lettura; senza foto nulla", () => {
    const { rerender, container } = render(<EvidenzaFoto richiestaId="r" chiusa foto={FOTO} onAnalizzata={() => {}} />);
    expect(screen.queryByRole("button")).toBeNull();
    rerender(<EvidenzaFoto richiestaId="r" chiusa={false} foto={{ ...FOTO, integra: false }} onAnalizzata={() => {}} />);
    expect(screen.queryByRole("button")).toBeNull();
    rerender(<EvidenzaFoto richiestaId="r" chiusa={false} foto={null} onAnalizzata={() => {}} />);
    expect(container.textContent).toBe("");
  });
});
