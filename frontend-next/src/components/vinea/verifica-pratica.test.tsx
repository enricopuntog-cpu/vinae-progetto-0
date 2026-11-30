import { afterAll, afterEach, describe, expect, it } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { apriDom, chiudiDom } from "@/test/dom";

/** WI-020 — proprietario: pratica, una foto con consenso separato, ritiro. Revisore: evidenze e lettura della foto. */
apriDom();
const { cleanup, fireEvent, render, screen, waitFor } = await import("@testing-library/react");
const { RichiestaVerificaBottiglia } = await import("./RichiestaVerificaBottiglia");
const { EvidenzaFoto, MESSAGGI_ANALISI } = await import("./azienda-admin/EvidenzaFoto");
const { ConsensiVerifica } = await import("./ConsensiVerifica");

afterEach(cleanup);
afterAll(chiudiDom);

const BOTTIGLIA = "50000000-0000-4000-8000-000000000001";
const PRATICA = { id: "50000000-0000-4000-8000-000000000002", stato: "aperta", segnali: ["etichetta_non_coerente"], foto: null };

function proprietario(opzioni: { pratica?: unknown; fotoAttive?: boolean; erroreRitiro?: boolean; fileAssente?: boolean } = {}) {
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
    storage: { from: () => ({
      createSignedUrl: async (p: string) => ({ data: { signedUrl: `https://vinea.test/firmata/${p}` } }),
      download: async () => opzioni.fileAssente ? { data: null, error: {} } : { data: new Blob(["abc"]), error: null },
    }) },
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
      .toEqual({ p_richiesta: PRATICA.id, p_percorso: "u/b.jpg", p_consenso: true,
        // SHA-256 di "abc": il consenso vale per i byte scaricati in quel momento
        p_sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" });
  });

  it("se il file non si legge non si invia alcun consenso", async () => {
    const b = proprietario({ fotoAttive: true, fileAssente: true });
    await apri(b.client);
    await waitFor(() => expect(screen.getByTestId("verifica-foto-scelta")).toBeDefined());
    fireEvent.click(screen.getAllByRole("radio")[0]!);
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Allega la foto" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Non è stato possibile allegare"));
    expect(b.nomi()).not.toContain("cellar_verifica_autenticita_foto_allega");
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

describe("il consenso resta sempre raggiungibile (R1)", () => {
  it("pratica chiusa dal revisore con foto ancora consensata: stato e ritiro, non il modulo", async () => {
    const b = proprietario({ pratica: { ...PRATICA, stato: "chiusa",
      foto: { consenso_il: "2026-11-30T10:00:00Z", integra: true, analizzata: true } } });
    await apri(b.client);
    await waitFor(() => expect(screen.getByTestId("verifica-pratica")).toBeDefined());
    expect(screen.queryByTestId("verifica-bottiglia")).toBeNull();
    expect(screen.getByRole("button", { name: "Ritira la richiesta e il consenso" })).toBeDefined();
  });

  it("l'elenco dei consensi non dipende dagli interruttori e permette di ritirare ciascuno", async () => {
    let righe = [
      { id: "c1", stato: "chiusa", aperta_il: "2026-11-01T10:00:00Z", consenso_foto_il: "2026-11-02T10:00:00Z",
        produttore: "Produttore Uno", nome: "Rosso", annata: 2019 },
      { id: "c2", stato: "aperta", aperta_il: "2026-11-03T10:00:00Z", consenso_foto_il: null,
        produttore: "Produttore Due", nome: "Bianco", annata: null },
    ];
    const ritirate: unknown[] = [];
    const client = { rpc: async (nome: string, args?: { p_richiesta: string }) => {
      if (nome === "cellar_verifica_autenticita_consensi") return { data: righe, error: null };
      if (nome === "cellar_verifica_autenticita_ritira") {
        ritirate.push(args);
        righe = righe.filter((r) => r.id !== args!.p_richiesta);
        return { data: "gia_chiusa", error: null };
      }
      throw new Error(`inattesa: ${nome}`);
    } } as unknown as SupabaseClient;
    render(<ConsensiVerifica client={client} />);
    await waitFor(() => expect(screen.getByTestId("verifica-consensi")).toBeDefined());
    const testo = screen.getByTestId("verifica-consensi").textContent ?? "";
    for (const t of ["Produttore Uno — Rosso 2019", "Produttore Due — Bianco", "con una foto"]) expect(testo).toContain(t);
    fireEvent.click(screen.getAllByRole("button", { name: "Ritira" })[0]!);
    await waitFor(() => expect(screen.getByTestId("verifica-consensi").textContent).not.toContain("Produttore Uno"));
    expect(ritirate).toEqual([{ p_richiesta: "c1" }]);
  });

  it("senza nulla da ritirare, o con la porta assente, non compare nulla", async () => {
    for (const risposta of [{ data: [], error: null }, { data: null, error: { code: "PGRST202" } }]) {
      let letture = 0;
      const client = { rpc: async () => { letture++; return risposta; } } as unknown as SupabaseClient;
      const { container, unmount } = render(<ConsensiVerifica client={client} />);
      await waitFor(() => expect(letture).toBe(1));
      expect(container.textContent).toBe("");
      unmount();
    }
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

  it("la foto si apre dalla route autorizzata e dice se è la versione delle evidenze; chiusa, sparisce", async () => {
    for (const [sha, frase] of [["ab".repeat(32), "stessa versione delle evidenze"], ["cd".repeat(32), "versione diversa"]]) {
      const chiamate: [string, string, RequestCache | undefined][] = [];
      const invia = (async (u: unknown, i?: RequestInit) => {
        chiamate.push([String(u), String(i?.body), i?.cache]);
        return new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/jpeg", "x-vinea-sha256": sha! } });
      }) as typeof fetch;
      const { unmount } = render(<EvidenzaFoto richiestaId="r-1" chiusa={false} foto={FOTO} onAnalizzata={() => {}} invia={invia} />);
      fireEvent.click(screen.getByRole("button", { name: "Mostra la foto" }));
      const immagine = await screen.findByRole("img", { name: "Foto consensata della bottiglia" });
      expect(immagine.getAttribute("src")).toStartWith("blob:");
      expect(screen.getByTestId("evidenza-foto").textContent).toContain(frase!);
      expect(chiamate).toEqual([["/api/admin/autenticita/foto", '{"richiestaId":"r-1"}', "no-store"]]);
      fireEvent.click(screen.getByRole("button", { name: "Chiudi la foto" }));
      expect(screen.queryByRole("img")).toBeNull();
      unmount();
    }
  });

  it("un rifiuto della visione è spiegato e non mostra immagini; una risposta inattesa non diventa una foto", async () => {
    const risposte = [
      new Response(JSON.stringify({ stato: "non_piu_valida" }), { status: 409 }),
      new Response("<html>", { status: 200, headers: { "content-type": "text/html" } }),
    ];
    render(<EvidenzaFoto richiestaId="r" chiusa={false} foto={FOTO} onAnalizzata={() => {}}
      invia={(async () => risposte.shift()!) as unknown as typeof fetch} />);
    fireEvent.click(screen.getByRole("button", { name: "Mostra la foto" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(MESSAGGI_ANALISI.non_piu_valida));
    fireEvent.click(screen.getByRole("button", { name: "Mostra la foto" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Non è stato possibile mostrare"));
    expect(screen.queryByRole("img")).toBeNull();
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
