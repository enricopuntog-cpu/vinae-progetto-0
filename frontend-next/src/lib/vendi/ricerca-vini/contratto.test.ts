import { describe, expect, it } from "bun:test";
import type { CandidatoCodice } from "@/lib/barcode/lookup";
import type { CandidatoValutato } from "@/lib/vendi/foto-etichetta/candidati";
import { aRisultatoDaCodice, aRisultatoRicerca } from "./contratto";

const UUID = "10000000-0000-4000-8000-000000000001";

const valutato = (extra: Partial<CandidatoValutato> = {}): CandidatoValutato =>
  ({
    fonte: "catalogo_canonico", id: UUID, produttore: "Produttore Sintetico", nome: "Vino Sintetico", annata: null, formato: null,
    regione: null, denominazione: null, tipo: null, annunci: 0, esito: "probabile", punteggio: 0.8, omonimi: 1,
    canonico: { lwin7: null, codice: UUID, paese: "Italia", territorio: null, fonteNome: null, licenza: null, attribuzione: null },
    ...extra,
  }) as CandidatoValutato;

const codice = (extra: Partial<CandidatoCodice> = {}): CandidatoCodice => ({
  id: "7", vinoId: UUID, entita: "formato", affidabilita: "verificato", produttore: "Produttore Sintetico",
  nome: "Vino Sintetico", annata: 2019, formato: "0,75 L", bottigliePerConfezione: null, ...extra,
});

describe("WI-EXECUTION-14 — contratto unico di identificazione, LWIN non obbligatorio", () => {
  it("un'identità nativa ha l'identificativo canonico interno e nessun LWIN inventato", () => {
    const r = aRisultatoRicerca(valutato());
    expect(r.identita.idCanonico).toBe(UUID);
    expect(r.identita.codiceLwin).toBeNull();
    expect(r.identificativiEsterni).toEqual([]);
    expect(r.nonDisponibile).toContain("codice_lwin");
  });

  it("un'identità LWIN espone sia l'identificativo interno sia il LWIN come identificativo esterno", () => {
    const r = aRisultatoRicerca(valutato({ canonico: { lwin7: "1010001", codice: "1010001", paese: null, territorio: null, fonteNome: null, licenza: null, attribuzione: null } }));
    expect(r.identita.codiceLwin).toBe("1010001");
    expect(r.identificativiEsterni).toEqual([{ schema: "lwin", valore: "1010001" }]);
    expect(r.nonDisponibile).not.toContain("codice_lwin");
  });

  it("un candidato non canonico (annunci, catalogo Vinea) non ha identificativo canonico", () => {
    const r = aRisultatoRicerca(valutato({ canonico: undefined, fonte: "annunci_vinea", id: "slug-x" }));
    expect(r.identita.idCanonico).toBeNull();
  });

  it("il codice a barre produce lo stesso contratto: identità canonica per UUID, GTIN come identificativo, livello «identificativo»", () => {
    const r = aRisultatoDaCodice(codice(), "04006381333931");
    expect(r.identita).toMatchObject({ id: UUID, idCanonico: UUID, produttore: "Produttore Sintetico", nome: "Vino Sintetico", codiceLwin: null });
    expect(r.annata).toBe(2019);
    expect(r.formato).toBe("0,75 L");
    expect(r.identificativiEsterni).toEqual([{ schema: "gtin", valore: "04006381333931", affidabilita: "verificato" }]);
    expect(r.corrispondenza.livelloServer).toBe("identificativo");
    expect(r.provenienza.fonte).toBe("codice_a_barre");
    expect(r.nonDisponibile).toContain("codice_lwin");
  });

  it("un'associazione solo dichiarata non diventa «verificata» e non è una corrispondenza esatta", () => {
    const dichiarato = aRisultatoDaCodice(codice({ affidabilita: "dichiarato" }), "04006381333931");
    const verificato = aRisultatoDaCodice(codice({ affidabilita: "verificato" }), "04006381333931");
    expect(dichiarato.identificativiEsterni[0]?.affidabilita).toBe("dichiarato");
    expect(dichiarato.corrispondenza.esito).toBe("possibile");
    expect(verificato.corrispondenza.esito).not.toBe("possibile");
  });

  it("senza UUID valido il codice a barre non produce un'identità canonica", () => {
    expect(aRisultatoDaCodice(codice({ vinoId: undefined }), "04006381333931").identita.idCanonico).toBeNull();
  });
});
