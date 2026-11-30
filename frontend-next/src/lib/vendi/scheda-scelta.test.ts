import { describe, expect, it } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { CandidatoVino } from "@/lib/vendi/foto-etichetta/candidati";
import { lwinDellaScheda, salvaSchedaDellaBottiglia, schedaAncoraValida, schedaDaCandidato } from "./scheda-scelta";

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
