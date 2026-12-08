import { describe, expect, it } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { CandidatoCodice } from "@/lib/barcode/lookup";
import type { CandidatoValutato, CandidatoVino } from "@/lib/vendi/foto-etichetta/candidati";
import { contestoRicercaDaCandidato } from "@/lib/phase10/sommelier-contesto-ui";
import { leggiSelezioniCatalogo } from "@/lib/cantina/selezione-catalogo";
import { candidatoDaRigaCanonica } from "@/lib/vendi/ricerca-vini/canonico";
import { aRisultatoRicerca } from "@/lib/vendi/ricerca-vini/contratto";
import { risultatoDaRiga } from "@/lib/vendi/ricerca-vini/caratteristiche";
import { schedaAncoraValida, schedaDaCandidato, schedaDaCodice } from "@/lib/vendi/scheda-scelta";
import { leggiSchedaCanonica } from "./scheda-canonica";

/**
 * WI-EXECUTION-14 / D — una identità del catalogo canonico con LWIN e una senza (nativa Vinea) attraversano gli stessi consumatori:
 * ricerca (nome e caratteristiche), codice a barre, scelta personale nel wizard, scheda canonica, selezione della Cantina (la
 * Cantina 3D legge la stessa selezione) e contesto del Sommelier. Dati sintetici, nessuna rete, nessun provider: è una
 * SIMULAZIONE di compatibilità dei contratti, non una prova su dati reali (il catalogo di Production è vuoto).
 */
const UUID = "40000000-0000-4000-8000-000000000004";
const LWIN = "1010001";

const riga = (lwin7: string | null) => ({
  fonte: "catalogo_canonico", vino_id: lwin7 ? "40000000-0000-4000-8000-0000000000a1" : UUID, lwin7, produttore: "Produttore Sintetico",
  nome: lwin7 ? "Vino con LWIN" : "Vino nativo", paese: "Italia", territorio: "Toscana", territorio_tipo: "region", denominazione: null,
  tipo: "Wine", colore: "Red", livello: "identificativo", punteggio: 100, corrispondenze: ["colore"],
  fonte_nome: "Fonte sintetica", fonte_licenza: "test", attribuzione: "Sintetico",
});

const casi = [
  { etichetta: "con LWIN", lwin7: LWIN, codiceAtteso: LWIN },
  { etichetta: "senza LWIN (nativa)", lwin7: null, codiceAtteso: UUID },
] as const;

for (const caso of casi) {
  describe(`identità ${caso.etichetta}`, () => {
    const r = riga(caso.lwin7);
    const candidato = candidatoDaRigaCanonica(r) as CandidatoVino;

    it("la ricerca per nome e quella per caratteristiche producono lo stesso candidato canonico", () => {
      expect(candidato.canonico?.codice).toBe(caso.codiceAtteso);
      expect(candidato.canonico?.lwin7).toBe(caso.lwin7);
      const perCaratteristiche = risultatoDaRiga(r)!.candidato;
      expect(perCaratteristiche.canonico).toEqual(candidato.canonico);
      expect(perCaratteristiche.id).toBe(candidato.id);
    });

    it("il contratto unico dichiara ciò che manca invece di inventarlo", () => {
      const v = { ...candidato, esito: "probabile", punteggio: 0.9, occorrenze: 1 } as CandidatoValutato;
      const c = aRisultatoRicerca(v);
      expect(c.identita.codiceLwin).toBe(caso.lwin7);
      expect(c.nonDisponibile.includes("codice_lwin")).toBe(caso.lwin7 === null);
      expect(c.identificativiEsterni.length).toBe(caso.lwin7 ? 1 : 0);
    });

    it("la scelta personale nel wizard porta il codice della scheda, da qualunque percorso", () => {
      expect(schedaDaCandidato(candidato, "ricerca")?.codice).toBe(caso.codiceAtteso);
      const scheda = schedaDaCandidato(candidato, "ricerca")!;
      expect(schedaAncoraValida(scheda, { produttore: scheda.produttore, nome: scheda.nome })).toBe(scheda);
      expect(schedaAncoraValida(scheda, { produttore: scheda.produttore, nome: "Altro nome" })).toBeNull();
    });

    it("il contesto del Sommelier accetta il codice della scheda (LWIN-7 o UUID) e nient'altro", () => {
      const contesto = contestoRicercaDaCandidato(candidato);
      expect(contesto).toMatchObject({ tipo: "ricerca", codice: caso.codiceAtteso });
      expect(JSON.stringify(contesto)).not.toContain("prezzo");
    });

    it("la selezione personale della Cantina (letta da Cantina 3D e dalla scheda bottiglia) accetta il codice", async () => {
      const righe = [{ lwin7: caso.lwin7, catalog_wine_id: caso.lwin7 ? null : UUID, wines: { slug: "vino-x" } }];
      const client = { from: () => ({ select: async () => ({ data: righe, error: null }) }), rpc: async () => ({ data: true, error: null }) };
      const esito = await leggiSelezioniCatalogo(client as unknown as SupabaseClient);
      expect(esito.scelte).toEqual({ "vino-x": caso.codiceAtteso });
    });

    it("la scheda canonica si legge dallo stesso codice e dichiara l'assenza di LWIN", async () => {
      const client = {
        auth: { getUser: async () => ({ data: { user: { id: "u1" } }, error: null }) },
        rpc: async () => ({ data: { vino: r, annate: [], dati_documentati: [], annunci: [] }, error: null }),
      };
      const esito = await leggiSchedaCanonica(client as unknown as SupabaseClient, caso.codiceAtteso);
      if (esito.stato !== "trovata") throw new Error("scheda attesa");
      expect(esito.scheda.codice).toBe(caso.codiceAtteso);
      expect(esito.scheda.lwin7).toBe(caso.lwin7);
      expect(esito.scheda.attribuzione).toBe("Sintetico");
    });
  });
}

describe("codice a barre → stessa scelta personale delle altre ricerche", () => {
  const codice = (extra: Partial<CandidatoCodice> = {}): CandidatoCodice => ({
    id: "9", vinoId: UUID, entita: "formato", affidabilita: "verificato", produttore: "Produttore Sintetico", nome: "Vino nativo",
    annata: null, formato: null, bottigliePerConfezione: null, ...extra,
  });
  it("un'associazione a un'identità nativa diventa una scelta personale con origine «codice a barre»", () => {
    const s = schedaDaCodice(codice());
    expect(s).toMatchObject({ codice: UUID, origine: "codice_barre" });
  });
  it("un'associazione senza identità canonica non produce nessuna scelta (resta una precompilazione)", () => {
    expect(schedaDaCodice(codice({ vinoId: undefined }))).toBeNull();
    expect(schedaDaCodice(codice({ vinoId: "non-un-uuid" }))).toBeNull();
  });
});
