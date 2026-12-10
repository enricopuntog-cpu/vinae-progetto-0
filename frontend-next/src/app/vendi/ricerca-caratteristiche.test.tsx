import { afterAll, afterEach, describe, expect, it } from "bun:test";
import type { CandidatoVino } from "@/lib/vendi/foto-etichetta/candidati";
import type { CercaPerCaratteristiche, RisultatoCaratteristiche } from "@/lib/vendi/ricerca-vini/caratteristiche";
import type { Interpretazione } from "@/lib/vendi/ricerca-vini/interprete";
import { apriDom, chiudiDom } from "@/test/dom";

/**
 * WI-EXECUTION-14 / C — «Descrivi il vino»: la ricerca per caratteristiche nel passo Identificazione, nel DOM simulato con una
 * porta finta. Si verifica ciò che l'utente deve poter vedere (che cosa è stato capito e che cosa no), che nulla parta da solo,
 * che senza vincoli non si chiami il server e che l'unica uscita sia `applica`.
 */
apriDom();
const { cleanup, fireEvent, render, screen, waitFor } = await import("@testing-library/react");
const { RicercaCaratteristiche } = await import("./ricerca-caratteristiche");

afterEach(cleanup);
afterAll(chiudiDom);

const UUID = "30000000-0000-4000-8000-000000000003";
const VINO: CandidatoVino = {
  fonte: "catalogo_canonico", id: UUID, produttore: "Produttore Sintetico", nome: "Rosso Sintetico", annata: null, formato: null,
  regione: "Toscana", denominazione: null, tipo: null,
  canonico: { lwin7: null, codice: UUID, paese: "Italia", territorio: "Toscana", fonteNome: "Fonte sintetica", licenza: "test", attribuzione: "Sintetico" },
};
const RISULTATO: RisultatoCaratteristiche = { candidato: VINO, motivi: ["Colore", "Luogo"] };

function monta(esito: Awaited<ReturnType<CercaPerCaratteristiche>>, applica: (...a: unknown[]) => void = () => undefined) {
  const richieste: Interpretazione[] = [];
  const cerca: CercaPerCaratteristiche = async (i) => {
    richieste.push(i);
    return esito;
  };
  render(<RicercaCaratteristiche cerca={cerca} applica={applica as never} />);
  return richieste;
}
const scrivi = (v: string) => fireEvent.change(screen.getByTestId("ricerca-caratteristiche-input"), { target: { value: v } });
const premiCerca = () => fireEvent.click(screen.getByTestId("ricerca-caratteristiche-cerca-btn"));

describe("RicercaCaratteristiche", () => {
  it("non cerca da sola e senza testo il pulsante è spento", async () => {
    const richieste = monta({ ok: true, data: [RISULTATO] });
    await new Promise((r) => setTimeout(r, 20));
    expect(richieste).toHaveLength(0);
    expect((screen.getByTestId("ricerca-caratteristiche-cerca-btn") as HTMLButtonElement).disabled).toBe(true);
  });

  it("mostra che cosa è stato capito: vincoli, equivalenze, preferenze non applicate, concetti non usabili", async () => {
    const richieste = monta({ ok: true, data: [RISULTATO] });
    scrivi("rosso toscano 2015 jeroboam corposo");
    premiCerca();
    await waitFor(() => expect(screen.getByTestId("ricerca-caratteristiche-interpretazione")).toBeTruthy());
    expect(richieste[0].vincoli).toMatchObject({ colore: "red", luoghi: ["Toscana"] });
    const sintesi = screen.getByTestId("ricerca-caratteristiche-interpretazione").textContent ?? "";
    expect(sintesi).toContain("colore rosso");
    expect(sintesi).toContain("luogo Toscana");
    expect(sintesi).toContain("annata 2015");
    expect(screen.getByTestId("ricerca-caratteristiche-equivalenze").textContent).toContain("«toscano» come Toscana");
    expect(screen.getByTestId("ricerca-caratteristiche-preferenze").textContent).toContain("jéroboam");
    expect(screen.getByTestId("ricerca-caratteristiche-non-interpretabili").textContent).toContain("gusto");
  });

  it("senza nulla da filtrare non chiama il server e lo dice", async () => {
    const richieste = monta({ ok: true, data: [RISULTATO] });
    scrivi("dolce e fruttato");
    premiCerca();
    await waitFor(() => expect(screen.getByTestId("ricerca-caratteristiche-nessuno-trovato")).toBeTruthy());
    expect(richieste).toHaveLength(0);
    expect(screen.getByTestId("ricerca-caratteristiche-nessuno-trovato").textContent).toContain("nulla da cercare");
  });

  it("un risultato vuoto dichiara di non aver allargato la ricerca", async () => {
    monta({ ok: true, data: [] });
    scrivi("rosso toscano");
    premiCerca();
    await waitFor(() => expect(screen.getByTestId("ricerca-caratteristiche-nessuno-trovato")).toBeTruthy());
    expect(screen.getByTestId("ricerca-caratteristiche-nessuno-trovato").textContent).toContain("Non ho allargato");
  });

  it("i risultati mostrano scheda senza LWIN, luogo, motivi e attribuzione; i dati entrano solo con «Usa questo vino»", async () => {
    const chiamate: Array<[unknown, unknown]> = [];
    monta({ ok: true, data: [RISULTATO] }, (...a) => chiamate.push(a as [unknown, unknown]));
    scrivi("rosso toscano");
    premiCerca();
    const riga = await screen.findByTestId(`ricerca-caratteristiche-risultato-${UUID}`);
    expect(riga.textContent).toContain("Scheda Vinea senza codice LWIN");
    expect(riga.textContent).toContain("Corrisponde per: Colore, Luogo");
    expect(riga.textContent).toContain("Sintetico");
    expect((screen.getByTestId("ricerca-caratteristiche-usa-btn") as HTMLButtonElement).disabled).toBe(true);
    expect(chiamate).toHaveLength(0);
    fireEvent.click(riga.querySelector("input")!);
    fireEvent.click(screen.getByTestId("ricerca-caratteristiche-usa-btn"));
    expect(chiamate).toHaveLength(1);
    expect(chiamate[0][1]).toBe(VINO);
    expect(chiamate[0][0]).toMatchObject({ produttore: "Produttore Sintetico", nome: "Rosso Sintetico", annata: "", formato: "" });
    expect(screen.getByTestId("ricerca-caratteristiche-applicato")).toBeTruthy();
  });

  it("un errore resta un errore e lascia compilare a mano; cambiare la descrizione rende superato l'elenco", async () => {
    monta({ ok: false, error: "Ricerca non disponibile." });
    scrivi("rosso");
    premiCerca();
    expect((await screen.findByTestId("ricerca-caratteristiche-errore")).textContent).toContain("Puoi continuare a compilare a mano");
    cleanup();

    monta({ ok: true, data: [RISULTATO] });
    scrivi("rosso toscano");
    premiCerca();
    await screen.findByTestId("ricerca-caratteristiche-risultati");
    scrivi("bianco toscano");
    expect(screen.getByTestId("ricerca-caratteristiche-superata")).toBeTruthy();
    expect(screen.queryByTestId("ricerca-caratteristiche-risultati")).toBeNull();
  });
});

describe("onestà delle parole del nome (revisione WI-EXECUTION-14)", () => {
  it("con colore o luogo le parole non sono presentate come obbligatorie: «Preferisco nel nome», non «li rispetta tutti»", async () => {
    monta({ ok: true, data: [RISULTATO] });
    scrivi("sangiovese toscano");
    premiCerca();
    await screen.findByTestId("ricerca-caratteristiche-interpretazione");
    const testo = screen.getByTestId("ricerca-caratteristiche-interpretazione").textContent ?? "";
    expect(testo).toContain("luogo Toscana");
    expect(testo).not.toContain("nel nome «sangiovese»");
    expect(screen.getByTestId("ricerca-caratteristiche-parole-ordinano").textContent).toContain("non escludono");
  });

  it("da sole le parole sono vincoli obbligatori e lo si dice", async () => {
    monta({ ok: true, data: [RISULTATO] });
    scrivi("sassicaia tenuta");
    premiCerca();
    await screen.findByTestId("ricerca-caratteristiche-interpretazione");
    expect(screen.getByTestId("ricerca-caratteristiche-interpretazione").textContent).toContain("nel nome «sassicaia»");
    expect(screen.queryByTestId("ricerca-caratteristiche-parole-ordinano")).toBeNull();
  });

  it("l'esito vuoto non afferma «nessun vino»: il catalogo può essere vuoto o non attivo", async () => {
    monta({ ok: true, data: [] });
    scrivi("rosso toscano");
    premiCerca();
    const msg = await screen.findByTestId("ricerca-caratteristiche-nessuno-trovato");
    expect(msg.textContent).toContain("vuoto o non attivo");
  });

  it("dopo «Usa questo vino» un testo cambiato rende l'elenco superato", async () => {
    monta({ ok: true, data: [RISULTATO] });
    scrivi("rosso toscano");
    premiCerca();
    fireEvent.click(await screen.findByRole("radio"));
    fireEvent.click(screen.getByTestId("ricerca-caratteristiche-usa-btn"));
    scrivi("bianco");
    expect(await screen.findByTestId("ricerca-caratteristiche-superata")).toBeTruthy();
  });
});

describe("annata, formato, denominazione mostrati e inviati (WI-EXECUTION-17 E)", () => {
  it("i vincoli nuovi compaiono in «Cerco» e nella richiesta al server; «Non applicato» resta per ciò che il motore non applica", async () => {
    const richieste = monta({ ok: true, data: [RISULTATO] });
    scrivi("Barolo 2015 magnum jeroboam");
    premiCerca();
    await waitFor(() => expect(screen.getByTestId("ricerca-caratteristiche-interpretazione")).toBeTruthy());
    expect(richieste[0].vincoli).toMatchObject({ annata: 2015, formatoMl: 1500, denominazione: "Barolo" });
    const sintesi = screen.getByTestId("ricerca-caratteristiche-interpretazione").textContent ?? "";
    expect(sintesi).toContain("annata 2015");
    expect(sintesi).toContain("formato 1500 ml");
    expect(sintesi).toContain("denominazione Barolo");
    expect(screen.getByTestId("ricerca-caratteristiche-preferenze").textContent).toContain("jéroboam");
  });
});

describe("RicercaCaratteristiche: vitigno del dizionario (WI-EXECUTION-19 B)", () => {
  const { indiceDaDizionario } = require("@/lib/vendi/ricerca-vini/vitigni") as typeof import("@/lib/vendi/ricerca-vini/vitigni");
  const indice = indiceDaDizionario([
    { nome: "Nebbiolo", chiavi: ["nebbiolo", "spanna"] },
    { nome: "Syrah", chiavi: ["shiraz", "syrah"] },
  ]);

  function montaConDizionario(dizionario: () => Promise<typeof indice>) {
    const richieste: Interpretazione[] = [];
    const cerca: CercaPerCaratteristiche = async (i) => {
      richieste.push(i);
      return { ok: true, data: [{ candidato: VINO, motivi: ["Luogo", "Vitigno (nella composizione documentata)"] }] };
    };
    render(<RicercaCaratteristiche cerca={cerca} applica={(() => undefined) as never} dizionario={dizionario} />);
    return richieste;
  }

  it("«Nebbiolo piemontese»: il vitigno è un vincolo mostrato, inviato, e dichiarato come documentato da una fonte", async () => {
    const richieste = montaConDizionario(async () => indice);
    scrivi("Nebbiolo piemontese");
    premiCerca();
    await waitFor(() => expect(screen.getByTestId("ricerca-caratteristiche-interpretazione")).toBeTruthy());
    expect(richieste[0].vincoli).toMatchObject({ vitigno: "Nebbiolo", luoghi: ["Piemonte"], parole: [] });
    const sintesi = screen.getByTestId("ricerca-caratteristiche-interpretazione").textContent ?? "";
    expect(sintesi).toContain("vitigno Nebbiolo (come documentato da una fonte, non dal nome)");
    expect(sintesi).toContain("luogo Piemonte");
    expect(screen.getByTestId(`ricerca-caratteristiche-risultato-${UUID}`).textContent).toContain("Vitigno");
  });

  it("«Shiraz»: mostra l'equivalenza con il vitigno del dizionario", async () => {
    montaConDizionario(async () => indice);
    scrivi("Shiraz australiano");
    premiCerca();
    await waitFor(() => expect(screen.getByTestId("ricerca-caratteristiche-equivalenze")).toBeTruthy());
    expect(screen.getByTestId("ricerca-caratteristiche-equivalenze").textContent).toContain("Syrah");
  });

  it("dizionario non disponibile: nessun vincolo di vitigno, la richiesta prosegue e lo dichiara", async () => {
    const richieste = montaConDizionario(async () => null);
    scrivi("Nebbiolo piemontese");
    premiCerca();
    await waitFor(() => expect(screen.getByTestId("ricerca-caratteristiche-non-interpretabili")).toBeTruthy());
    expect(richieste[0].vincoli.vitigno).toBeNull();
    expect(screen.getByTestId("ricerca-caratteristiche-non-interpretabili").textContent).toContain("dizionario dei vitigni non disponibile");
  });

  it("un dizionario che lancia non blocca la ricerca", async () => {
    const richieste = montaConDizionario(async () => {
      throw new Error("rete");
    });
    scrivi("rosso toscano");
    premiCerca();
    await waitFor(() => expect(richieste).toHaveLength(1));
  });
});
