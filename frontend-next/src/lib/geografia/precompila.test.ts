import { describe, expect, it } from "bun:test";
import { campiDaSuggerimento } from "@/lib/phase10/catalogazione";
import { campiWizardDaConferma } from "@/lib/vendi/foto-etichetta/applica";
import type { CandidatoVino } from "@/lib/vendi/foto-etichetta/candidati";
import type { CatalogazioneSuggerimento } from "@/services/types";
import { GEO } from "./geografia-di-prova";

const CORRENTI = {
  produttore: "", nome: "", annata: "", paese: "", regione: "", tipo: "Rosso", storia: "", conservazione: "",
};

const sugg = (regione: string, extra: Partial<CatalogazioneSuggerimento> = {}): CatalogazioneSuggerimento => ({
  produttore: "", nome: "", annata: null, denominazione: "", regione, tipologia: "", noteDegustazione: "",
  condizioniSuggerite: "", confidence: 0.9, ...extra,
});

describe("suggerimento AI → Paese e Regione", () => {
  it("una regione riconosciuta precompila entrambi: Piedmont → IT/Piemonte", () => {
    const r = campiDaSuggerimento(sugg("Piedmont"), CORRENTI, GEO);
    expect([r.paese, r.regione]).toEqual(["IT", "Piemonte"]);
  });

  it("Bordeaux, Rioja e Mendoza ricavano il loro paese", () => {
    expect(campiDaSuggerimento(sugg("Bordeaux"), CORRENTI, GEO)).toMatchObject({ paese: "FR", regione: "Bordeaux" });
    expect(campiDaSuggerimento(sugg("Rioja"), CORRENTI, GEO)).toMatchObject({ paese: "ES", regione: "Rioja" });
    expect(campiDaSuggerimento(sugg("Mendoza"), CORRENTI, GEO)).toMatchObject({ paese: "AR", regione: "Mendoza" });
  });

  it("una regione ambigua non si indovina: Mosella senza paese non cambia nulla", () => {
    expect(campiDaSuggerimento(sugg("Mosella"), CORRENTI, GEO)).toEqual(CORRENTI);
  });

  it("con il paese già scelto dall'utente l'omonimia si risolve nel suo paese", () => {
    const r = campiDaSuggerimento(sugg("Mosella"), { ...CORRENTI, paese: "DE" }, GEO);
    expect([r.paese, r.regione]).toEqual(["DE", "Mosella"]);
  });

  it("una regione che contraddice il paese scelto non lo cambia: il fatto dell'utente vince", () => {
    const r = campiDaSuggerimento(sugg("Bordeaux"), { ...CORRENTI, paese: "IT", regione: "Toscana" }, GEO);
    expect([r.paese, r.regione]).toEqual(["IT", "Toscana"]);
  });

  it("un refuso, una traduzione non elencata o un campo vuoto lasciano com'è", () => {
    expect(campiDaSuggerimento(sugg("Toscanaa"), CORRENTI, GEO)).toEqual(CORRENTI);
    expect(campiDaSuggerimento(sugg("Tuscani"), CORRENTI, GEO)).toEqual(CORRENTI);
    expect(campiDaSuggerimento(sugg(""), { ...CORRENTI, paese: "FR", regione: "Bordeaux" }, GEO)).toMatchObject({
      paese: "FR", regione: "Bordeaux",
    });
  });
});

const candidato = (over: Partial<CandidatoVino> = {}): CandidatoVino => ({
  fonte: "vini_cerca", id: "x", produttore: "P", nome: "N", annata: null, formato: null, regione: null,
  denominazione: null, tipo: null, annunci: 0, ...over,
});

const canonico = (paese: string | null, regione: string | null): CandidatoVino =>
  candidato({
    fonte: "catalogo_canonico", regione,
    canonico: { lwin7: "1234567", codice: "1234567", paese, territorio: regione, fonteNome: null, licenza: null, attribuzione: null },
  });

const CONFERMATI = { produttore: "P", nome: "N", annata: "2018", denominazione: "", formato: "0,75 L" };
const CORR = { ...CORRENTI, formato: "0,75 L" };

describe("OCR e ricerca canonica → Paese e Regione", () => {
  it("scheda canonica con provenienza completa: Italy + Piedmont → IT/Piemonte", () => {
    const r = campiWizardDaConferma(CONFERMATI, canonico("Italy", "Piedmont"), CORR, GEO);
    expect([r.paese, r.regione]).toEqual(["IT", "Piemonte"]);
  });

  it("solo il paese noto: il paese si precompila, la regione resta da completare", () => {
    const r = campiWizardDaConferma(CONFERMATI, canonico("France", null), CORR, GEO);
    expect([r.paese, r.regione]).toEqual(["FR", ""]);
  });

  it("regione che la fonte conosce e noi no: il paese resta, la regione non si inventa", () => {
    const r = campiWizardDaConferma(CONFERMATI, canonico("Italy", "Gavi"), CORR, GEO);
    expect([r.paese, r.regione]).toEqual(["IT", ""]);
  });

  it("provenienza incerta (nessun dato utilizzabile): nulla viene inventato", () => {
    const r = campiWizardDaConferma(CONFERMATI, canonico(null, "Atlantide"), CORR, GEO);
    expect([r.paese, r.regione]).toEqual(["", ""]);
    const senza = campiWizardDaConferma(CONFERMATI, null, CORR, GEO);
    expect([senza.paese, senza.regione]).toEqual(["", ""]);
  });

  it("la scheda canonica non sostituisce una provenienza già scelta dall'utente", () => {
    const r = campiWizardDaConferma(CONFERMATI, canonico("Italy", "Piedmont"), { ...CORR, paese: "FR", regione: "Bordeaux" }, GEO);
    expect([r.paese, r.regione]).toEqual(["FR", "Bordeaux"]);
  });

  it("la scheda canonica completa solo la regione mancante di un paese coerente", () => {
    const r = campiWizardDaConferma(CONFERMATI, canonico("Italy", "Tuscany"), { ...CORR, paese: "IT" }, GEO);
    expect([r.paese, r.regione]).toEqual(["IT", "Toscana"]);
    const altro = campiWizardDaConferma(CONFERMATI, canonico("France", "Bordeaux"), { ...CORR, paese: "IT" }, GEO);
    expect([altro.paese, altro.regione]).toEqual(["IT", ""]);
  });

  it("una scheda Vinea (non canonica) con regione canonica ricava il paese se unico", () => {
    const r = campiWizardDaConferma(CONFERMATI, candidato({ regione: "Toscana" }), CORR, GEO);
    expect([r.paese, r.regione]).toEqual(["IT", "Toscana"]);
  });

  it("una scheda Vinea con regione omonima ambigua non indovina il paese", () => {
    const r = campiWizardDaConferma(CONFERMATI, candidato({ regione: "Mosella" }), CORR, GEO);
    expect([r.paese, r.regione]).toEqual(["", ""]);
  });
});
