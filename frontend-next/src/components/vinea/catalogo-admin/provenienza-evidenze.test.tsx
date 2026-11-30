import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { apriDom, chiudiDom } from "@/test/dom";

/** WI-020 — chi decide vede la provenienza di una proposta di ricerca e le evidenze dell'agente. */
apriDom();
const { cleanup, fireEvent, render, screen, waitFor } = await import("@testing-library/react");
const { ProvenienzaRicerca } = await import("./ProvenienzaRicerca");
const { EvidenzeTask } = await import("@/components/vinea/azienda-admin/EvidenzeTask");

afterEach(cleanup);
afterAll(chiudiDom);

const RIF = { riferimento: "https://consorzio.test/scheda/1", acquisita: "2026-11-01T10:00:00Z", attendibilita: 4,
  diritti: "Uso concesso per Vinea", inviata_da: "curatore" };

describe("ProvenienzaRicerca", () => {
  it("si legge con un gesto e mostra diritti, attendibilità e data; solo https diventa un collegamento", async () => {
    let letture = 0;
    render(<ProvenienzaRicerca rivendicazione={7} leggi={async () => {
      letture++;
      return { ok: true, data: { "7": [RIF, { ...RIF, riferimento: "javascript:alert(1)" }] } };
    }} />);
    expect(letture).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: "Mostra provenienza" }));
    await waitFor(() => expect(screen.getByTestId("provenienza-7")).toBeDefined());
    const blocco = screen.getByTestId("provenienza-7");
    for (const t of ["Uso concesso per Vinea", "attendibilità 4/5", "curatore"]) expect(blocco.textContent).toContain(t);
    expect([...blocco.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual([RIF.riferimento]);
  });

  it("un errore resta visibile e si può riprovare; nessun riferimento è dichiarato", async () => {
    const esiti = [{ ok: false as const, error: "Non disponibile." }, { ok: true as const, data: {} }];
    render(<ProvenienzaRicerca rivendicazione={8} leggi={async () => esiti.shift()!} />);
    fireEvent.click(screen.getByRole("button", { name: "Mostra provenienza" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Non disponibile."));
    fireEvent.click(screen.getByRole("button", { name: "Mostra provenienza" }));
    await waitFor(() => expect(document.body.textContent).toContain("Nessuna provenienza di ricerca"));
  });
});

describe("EvidenzeTask", () => {
  it("elenca le evidenze e ricorda che approvare non esegue", () => {
    render(<EvidenzeTask tipo="ricerca.verifica" evidenze={[
      { tipo: "conflitto", dettaglio: { fonti: 2 }, registrata_da: "agente:ricerca", quando: "2026-11-01T10:00:00Z" },
    ]} />);
    const blocco = screen.getByTestId("evidenze-task");
    for (const t of ["Evidenze registrate (1)", "conflitto", "agente:ricerca", '{"fonti":2}', "approvare il task non la esegue"]) {
      expect(blocco.textContent).toContain(t);
    }
    expect(blocco.querySelector('a[href="/admin/catalogo"]')).not.toBeNull();
  });

  it("un altro tipo di task senza evidenze non aggiunge nulla", () => {
    const { container } = render(<EvidenzeTask tipo="qualita.scansione" evidenze={[]} />);
    expect(container.textContent).toBe("");
  });
});
