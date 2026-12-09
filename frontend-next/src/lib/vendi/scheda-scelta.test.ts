import { describe, expect, it } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { CandidatoVino } from "@/lib/vendi/foto-etichetta/candidati";
import type { CandidatoCodice } from "@/lib/barcode/lookup";
import {
  indicazioneProposta,
  lwinDellaScheda,
  salvaSchedaDellaBottiglia,
  schedaAncoraValida,
  schedaDaCandidato,
  schedaDaCodice,
  schedaDecaduta,
  uuidDellaScheda,
} from "./scheda-scelta";

const UUID = "10000000-0000-4000-8000-000000000001";
const candidato = (canonico: CandidatoVino["canonico"]): CandidatoVino => ({
  fonte: "catalogo", id: "x", produttore: "Tenuta Borgo", nome: "Rosso di Prova", annata: 2019, formato: null,
  regione: null, denominazione: null, tipo: null, canonico,
});
const canonico = (codice: string) => ({
  lwin7: null, codice, paese: null, territorio: null, fonteNome: null, licenza: null, attribuzione: null,
});

describe("scheda del catalogo scelta nel wizard", () => {
  it("nasce solo da un candidato canonico con un codice valido", () => {
    expect(schedaDaCandidato(null)).toBeNull();
    expect(schedaDaCandidato(candidato(undefined))).toBeNull();
    expect(schedaDaCandidato(candidato(canonico("../1")))).toBeNull();
    expect(schedaDaCandidato(candidato(canonico("1234567"))))
      .toEqual({ codice: "1234567", produttore: "Tenuta Borgo", nome: "Rosso di Prova" });
  });

  it("decade se produttore o nome cambiano; spazi e maiuscole non contano; nessuna somiglianza", () => {
    const scheda = schedaDaCandidato(candidato(canonico(UUID)));
    expect(schedaAncoraValida(scheda, { produttore: "  tenuta   BORGO ", nome: "rosso di prova" })).toEqual(scheda);
    for (const correnti of [
      { produttore: "Tenuta Borgo Antico", nome: "Rosso di Prova" },
      { produttore: "Tenuta Borgo", nome: "Rosso di Prova Riserva" },
      { produttore: "Tenuta Borgo", nome: "" },
    ]) expect(schedaAncoraValida(scheda, correnti)).toBeNull();
  });

  it("nella proposta entra solo un LWIN-7: un identificativo nativo resta personale", () => {
    expect(lwinDellaScheda(schedaDaCandidato(candidato(canonico("1234567"))))).toBe("1234567");
    expect(lwinDellaScheda(schedaDaCandidato(candidato(canonico(UUID))))).toBeNull();
    expect(lwinDellaScheda(null)).toBeNull();
  });

  it("WI-EXECUTION-15: l'indicazione per il curatore segue la scelta, con o senza LWIN, senza mai promuoverla", () => {
    // LWIN da ricerca per nome
    expect(indicazioneProposta(schedaDaCandidato(candidato(canonico("1234567"))))).toEqual({ catalogoLwin7: "1234567" });
    // identità nativa senza LWIN (UUID)
    expect(indicazioneProposta(schedaDaCandidato(candidato(canonico(UUID))))).toEqual({ catalogoVinoId: UUID });
    // codice a barre di un vino (anche con LWIN nel catalogo): la scelta è per UUID, l'UUID viaggia e il database ricava il LWIN
    const dalCodice = schedaDaCodice({
      vinoId: UUID, produttore: "Tenuta Borgo", nome: "Rosso di Prova", fonte: "catalogo", affidabilita: "verificato",
    } as unknown as CandidatoCodice);
    expect(indicazioneProposta(dalCodice)).toEqual({ catalogoVinoId: UUID });
    expect(uuidDellaScheda(dalCodice)).toBe(UUID);
    expect(uuidDellaScheda(schedaDaCandidato(candidato(canonico("1234567"))))).toBeNull();
    // senza scheda, o con un codice che non è né LWIN-7 né UUID, non viaggia nulla
    expect(indicazioneProposta(null)).toBeNull();
    expect(indicazioneProposta({ codice: "../1", produttore: "P", nome: "N" })).toBeNull();
  });

  it("WI-EXECUTION-15: annata e formato non confermano né fanno decadere la scheda (è l'identità base)", () => {
    const scheda = schedaDaCandidato(candidato(canonico(UUID)));
    const correnti = { produttore: "Tenuta Borgo", nome: "Rosso di Prova", annata: "1999", formato: "1,5 L" };
    expect(schedaAncoraValida(scheda, correnti)).toEqual(scheda);
    expect(scheda).not.toHaveProperty("annata");
    expect(scheda).not.toHaveProperty("formato");
  });

  it("la scelta personale usa il vino appena creato e la porta esistente; ogni errore resta un «no»", async () => {
    const chiamate: unknown[] = [];
    const client = (slug: unknown, errore = false) => ({
      from: (tabella: string) => ({ select: () => ({ eq: (_c: string, id: string) => ({
        maybeSingle: async () => { chiamate.push([tabella, id]); return { data: slug ? { slug } : null, error: null }; },
      }) }) }),
      rpc: async (nome: string, args: unknown) => {
        chiamate.push([nome, args]);
        return errore ? { data: null, error: { code: "P0001" } } : { data: "1234567", error: null };
      },
    }) as unknown as SupabaseClient;
    expect(await salvaSchedaDellaBottiglia(client("borgo-rosso-2019"), "w-1", "1234567")).toBe(true);
    expect(chiamate).toEqual([
      ["wines", "w-1"], ["cellar_catalogo_scegli", { p_wine_slug: "borgo-rosso-2019", p_lwin7: "1234567" }],
    ]);
    expect(await salvaSchedaDellaBottiglia(client(null), "w-1", "1234567")).toBe(false);
    expect(await salvaSchedaDellaBottiglia(client("s", true), "w-1", "1234567")).toBe(false);
  });
});

describe("WI-EXECUTION-14 — origine e decadenza della scelta", () => {
  it("l'origine accompagna la scheda senza cambiarne il codice", () => {
    expect(schedaDaCandidato(candidato(canonico("1234567")), "etichetta"))
      .toEqual({ codice: "1234567", produttore: "Tenuta Borgo", nome: "Rosso di Prova", origine: "etichetta" });
    expect(schedaDaCandidato(null, "ricerca")).toBeNull();
  });
});

const codiceBarre = (extra: Partial<CandidatoCodice> = {}): CandidatoCodice => ({
  id: "7", vinoId: UUID, entita: "formato", affidabilita: "dichiarato", produttore: "Produttore Sintetico",
  nome: "Vino Sintetico", annata: 2019, formato: "0,75 L", bottigliePerConfezione: null, ...extra,
});

describe("WI-EXECUTION-14 — il codice a barre collega l'identità canonica, anche senza LWIN", () => {
  it("la scheda scelta dal codice è l'UUID del vino canonico, marcata come nata dal codice a barre", () => {
    expect(schedaDaCodice(codiceBarre())).toEqual({
      codice: UUID, produttore: "Produttore Sintetico", nome: "Vino Sintetico", origine: "codice_barre",
    });
  });

  it("senza identificativo canonico valido non si inventa nulla: resta una precompilazione", () => {
    expect(schedaDaCodice(codiceBarre({ vinoId: undefined }))).toBeNull();
    expect(schedaDaCodice(codiceBarre({ vinoId: "../1" }))).toBeNull();
    expect(schedaDaCodice(codiceBarre({ vinoId: "" }))).toBeNull();
  });

  it("un'associazione «dichiarata» collega solo l'identità: nessun valore di verifica entra nella scelta", () => {
    const dichiarato = schedaDaCodice(codiceBarre({ affidabilita: "dichiarato" }));
    expect(dichiarato).toEqual(schedaDaCodice(codiceBarre({ affidabilita: "verificato" })));
    expect(Object.keys(dichiarato ?? {}).sort()).toEqual(["codice", "nome", "origine", "produttore"]);
  });

  it("l'identità non LWIN non entra nella proposta al curatore: resta una scelta personale", () => {
    expect(lwinDellaScheda(schedaDaCodice(codiceBarre()))).toBeNull();
  });

  it("annata e formato modificati dopo la scelta non cambiano l'identità; produttore e nome sì", () => {
    const scheda = schedaDaCodice(codiceBarre());
    expect(schedaAncoraValida(scheda, { produttore: "Produttore Sintetico", nome: "Vino Sintetico" })).toEqual(scheda);
    expect(schedaAncoraValida(scheda, { produttore: "Produttore Sintetico", nome: "Vino Sintetico 2" })).toBeNull();
  });

  it("quando la scelta decade lo dice, conservando la scheda: nessun silenzio", () => {
    const scheda = schedaDaCodice(codiceBarre());
    expect(schedaDecaduta(scheda, { produttore: "Produttore Sintetico", nome: "Vino Sintetico" })).toBeNull();
    expect(schedaDecaduta(scheda, { produttore: "Altro", nome: "Vino Sintetico" })).toEqual(scheda);
    expect(schedaDecaduta(null, { produttore: "Altro", nome: "x" })).toBeNull();
  });
});
