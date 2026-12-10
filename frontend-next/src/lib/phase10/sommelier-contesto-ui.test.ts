import { afterEach, describe, expect, it } from "bun:test";
import {
  ascoltaRichiesteSommelier,
  concediConsenso,
  consensoAttivo,
  contestoVinoDaAnnuncio,
  contestoRicercaDaCandidato,
  mercatoAmmesso,
  richiediSommelier,
  richiestaContestoServer,
  type ContestoUi,
} from "./sommelier-contesto-ui";

const UTENTE_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const UTENTE_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ANNUNCIO = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

describe("consenso alla Cantina: legato a utente e sessione", () => {
  it("è inizialmente spento", () => {
    expect(consensoAttivo(null, UTENTE_A, "s-1234")).toBe(false);
  });

  it("si concede solo a un utente autenticato e con una sessione di conversazione", () => {
    expect(concediConsenso(null, "s-1234")).toBeNull();
    expect(concediConsenso(UTENTE_A, null)).toBeNull();
    expect(concediConsenso(UTENTE_A, "s-1234")).toEqual({ utenteId: UTENTE_A, sessionId: "s-1234" });
  });

  it("vale per quell'utente e quella sessione: altro utente (logout/cambio account) o altra sessione lo spengono", () => {
    const consenso = concediConsenso(UTENTE_A, "s-1234");
    expect(consensoAttivo(consenso, UTENTE_A, "s-1234")).toBe(true);
    expect(consensoAttivo(consenso, UTENTE_B, "s-1234")).toBe(false);
    expect(consensoAttivo(consenso, null, "s-1234")).toBe(false);
    expect(consensoAttivo(consenso, UTENTE_A, "s-altra")).toBe(false);
    expect(consensoAttivo(consenso, UTENTE_A, null)).toBe(false);
  });
});

describe("richiesta di contesto verso il server", () => {
  const vino: ContestoUi = { tipo: "vino", annuncioId: ANNUNCIO, etichetta: "Monfortino 2015" };
  const cantina: ContestoUi = { tipo: "cantina", vuota: false };

  it("nessun contesto: nessun campo, il Sommelier resta generale", () => {
    expect(richiestaContestoServer(null, false)).toBeUndefined();
    expect(richiestaContestoServer(null, true)).toBeUndefined();
  });

  it("il vino manda solo l'identificativo dell'annuncio, mai l'etichetta o attributi", () => {
    expect(richiestaContestoServer(vino, false)).toEqual({ tipo: "vino", annuncioId: ANNUNCIO });
    expect(JSON.stringify(richiestaContestoServer(vino, false))).not.toContain("Monfortino");
  });

  it("la Cantina senza consenso non genera nessuna richiesta di lettura", () => {
    expect(richiestaContestoServer(cantina, false)).toBeUndefined();
  });

  it("la Cantina con consenso manda il solo consenso, senza proprietario né inventario", () => {
    expect(richiestaContestoServer(cantina, true)).toEqual({ tipo: "cantina", consenso: true });
  });

  it("una Cantina vuota non chiede alcuna lettura nemmeno con consenso", () => {
    expect(richiestaContestoServer({ tipo: "cantina", vuota: true }, true)).toBeUndefined();
  });
});

describe("contesto dalla scheda dell'annuncio", () => {
  it("serve un identificativo di annuncio reale (uuid): dati dimostrativi non producono nessun pulsante", () => {
    expect(contestoVinoDaAnnuncio(ANNUNCIO, "Monfortino 2015")).toEqual({
      tipo: "vino",
      annuncioId: ANNUNCIO,
      etichetta: "Monfortino 2015",
    });
    expect(contestoVinoDaAnnuncio(undefined, "x")).toBeNull();
    expect(contestoVinoDaAnnuncio("barolo-monfortino-2015", "x")).toBeNull();
    expect(contestoVinoDaAnnuncio("", "x")).toBeNull();
  });

  it("l'etichetta è limitata e ripulita: è solo testo per l'interfaccia", () => {
    const c = contestoVinoDaAnnuncio(ANNUNCIO, `  ${"N".repeat(300)}\n`);
    expect(c?.tipo === "vino" && c.etichetta.length).toBeLessThanOrEqual(80);
  });
});

describe("apertura del Sommelier da una pagina", () => {
  const annulla: (() => void)[] = [];
  afterEach(() => {
    while (annulla.length) annulla.pop()!();
  });

  it("notifica i soli ascoltatori attivi, una volta ciascuno, con il contesto richiesto", () => {
    const visti: ContestoUi[] = [];
    annulla.push(ascoltaRichiesteSommelier((c) => visti.push(c)));
    richiediSommelier({ tipo: "cantina", vuota: false });
    richiediSommelier({ tipo: "vino", annuncioId: ANNUNCIO, etichetta: "x" });
    expect(visti.map((c) => c.tipo)).toEqual(["cantina", "vino"]);
  });

  it("dopo l'annullamento non arriva più niente", () => {
    const visti: ContestoUi[] = [];
    const stop = ascoltaRichiesteSommelier((c) => visti.push(c));
    stop();
    richiediSommelier({ tipo: "cantina", vuota: false });
    expect(visti).toHaveLength(0);
  });
});

describe("contesto di ricerca canonica (WI-008)", () => {
  const candidato = { produttore: "  Gaja ", nome: "Sorì   Tildìn", canonico: { codice: "1010003" } };

  it("nasce solo da un candidato con un codice di scheda valido (LWIN-7 o UUID)", () => {
    expect(contestoRicercaDaCandidato({ produttore: "Gaja", nome: "x" })).toBeNull();
    expect(contestoRicercaDaCandidato({ produttore: "Gaja", nome: "x", canonico: { codice: "12" } })).toBeNull();
    expect(contestoRicercaDaCandidato(candidato)).toEqual({
      tipo: "ricerca",
      produttore: "Gaja",
      nome: "Sorì Tildìn",
      codice: "1010003",
      etichetta: "Gaja Sorì Tildìn",
    });
  });

  it("i testi lunghi sono tagliati ai limiti del server (120) e dell'etichetta (80)", () => {
    const c = contestoRicercaDaCandidato({ produttore: "p".repeat(300), nome: "n".repeat(300), canonico: { codice: "1010003" } });
    expect(c?.tipo).toBe("ricerca");
    if (c?.tipo !== "ricerca") return;
    expect([c.produttore.length, c.nome.length, c.etichetta.length]).toEqual([120, 120, 80]);
  });

  it("al server va la richiesta (codice, produttore, nome): niente etichetta, nessun consenso richiesto", () => {
    expect(richiestaContestoServer(contestoRicercaDaCandidato(candidato), false)).toEqual({
      tipo: "ricerca",
      produttore: "Gaja",
      nome: "Sorì Tildìn",
      codice: "1010003",
    });
  });
});

describe("WI-EXECUTION-19 C — interruttori del contesto economico", () => {
  const vino: ContestoUi = { tipo: "vino", annuncioId: ANNUNCIO, etichetta: "x" };
  const cantina: ContestoUi = { tipo: "cantina", vuota: false };
  const ricerca: ContestoUi = { tipo: "ricerca", produttore: "Gaja", nome: "Sorì", codice: "1010003", etichetta: "x" };

  it("spenti per difetto: nessuna scelta = nessun campo economico, per ogni contesto", () => {
    expect(richiestaContestoServer(vino, false)).toEqual({ tipo: "vino", annuncioId: ANNUNCIO });
    expect(richiestaContestoServer(cantina, true)).toEqual({ tipo: "cantina", consenso: true });
    expect(richiestaContestoServer(cantina, true, { economia: false, costo: true })).toEqual({ tipo: "cantina", consenso: true });
  });

  it("vino: le informazioni di mercato sono una richiesta booleana; il costo non esiste", () => {
    expect(richiestaContestoServer(vino, false, { economia: true, costo: true })).toEqual({ tipo: "vino", annuncioId: ANNUNCIO, economia: true });
  });

  it("Cantina: il costo viaggia solo con il consenso alla Cantina E le informazioni di mercato", () => {
    expect(richiestaContestoServer(cantina, true, { economia: true, costo: false })).toEqual({ tipo: "cantina", consenso: true, economia: true });
    expect(richiestaContestoServer(cantina, true, { economia: true, costo: true })).toEqual({ tipo: "cantina", consenso: true, economia: true, costo: true });
    expect(richiestaContestoServer(cantina, false, { economia: true, costo: true })).toBeUndefined();
    expect(richiestaContestoServer({ tipo: "cantina", vuota: true }, true, { economia: true, costo: true })).toBeUndefined();
  });

  it("un vino scelto dal catalogo non porta mai dati economici", () => {
    expect(richiestaContestoServer(ricerca, false, { economia: true, costo: true })).toEqual({
      tipo: "ricerca", produttore: "Gaja", nome: "Sorì", codice: "1010003",
    });
  });

  it("cosa il contesto consente di chiedere", () => {
    expect(mercatoAmmesso(null, true)).toEqual({ economia: false, costo: false });
    expect(mercatoAmmesso(vino, false)).toEqual({ economia: true, costo: false });
    expect(mercatoAmmesso(ricerca, true)).toEqual({ economia: false, costo: false });
    expect(mercatoAmmesso(cantina, false)).toEqual({ economia: false, costo: false });
    expect(mercatoAmmesso(cantina, true)).toEqual({ economia: true, costo: true });
    expect(mercatoAmmesso({ tipo: "cantina", vuota: true }, true)).toEqual({ economia: false, costo: false });
  });
});
