import { describe, expect, it } from "bun:test";
import { GEO } from "./geografia-di-prova";
import { PAESE_NON_IDENTIFICATO, REGIONE_NON_PRESENTE } from "./geografia";
import {
  datiProvenienza,
  scegliPaese,
  scegliRegione,
  SELEZIONE_VUOTA,
  validitaProvenienza,
  valoreSelectPaese,
  valoreSelectRegione,
  type SelezioneProvenienza,
} from "./selezione";

const con = (parziale: Partial<SelezioneProvenienza>): SelezioneProvenienza => ({ ...SELEZIONE_VUOTA, ...parziale });

describe("scegliPaese — il cambio di paese non lascia valori nascosti incoerenti", () => {
  it("cambiando paese si azzera la regione, il flag «non presente» e la dichiarazione", () => {
    const prima = con({ paese: "IT", regione: "Toscana" });
    expect(scegliPaese(prima, "FR")).toEqual(con({ paese: "FR" }));
    const con_flag = con({ paese: "IT", regioneNonPresente: true, regioneDichiarata: "Chianti vecchio" });
    expect(scegliPaese(con_flag, "FR")).toEqual(con({ paese: "FR" }));
  });

  it("riscegliere lo stesso paese non toglie nulla", () => {
    const prima = con({ paese: "IT", regione: "Toscana" });
    expect(scegliPaese(prima, "IT")).toEqual(prima);
  });

  it("«Paese non identificato» è uno stato esplicito: nessun paese, nessuna regione", () => {
    const s = scegliPaese(con({ paese: "IT", regione: "Toscana" }), PAESE_NON_IDENTIFICATO);
    expect(s).toEqual(con({ paeseNonIdentificato: true }));
    expect(s.paese).toBe("");
    expect(valoreSelectPaese(s)).toBe(PAESE_NON_IDENTIFICATO);
  });

  it("scegliere un paese spegne «non identificato»; il valore vuoto riporta allo stato iniziale", () => {
    expect(scegliPaese(con({ paeseNonIdentificato: true }), "DE")).toEqual(con({ paese: "DE" }));
    expect(scegliPaese(con({ paese: "DE", regione: "Mosella" }), "")).toEqual(SELEZIONE_VUOTA);
  });

  it("la dichiarazione scritta con «paese non identificato» sopravvive al ritorno su quella scelta, non a un paese vero", () => {
    const s = con({ paeseNonIdentificato: true, regioneDichiarata: "vigne sul lago" });
    expect(scegliPaese(s, PAESE_NON_IDENTIFICATO)).toEqual(s);
    expect(scegliPaese(s, "IT").regioneDichiarata).toBe("");
  });
});

describe("scegliRegione", () => {
  it("una regione dell'elenco spegne «non presente» e cancella la dichiarazione", () => {
    const s = scegliRegione(con({ paese: "IT", regioneNonPresente: true, regioneDichiarata: "x" }), "Piemonte");
    expect(s).toEqual(con({ paese: "IT", regione: "Piemonte" }));
  });

  it("«Regione non presente» è uno stato esplicito, non una regione", () => {
    const s = scegliRegione(con({ paese: "GE", regione: "Kakheti" }), REGIONE_NON_PRESENTE);
    expect(s).toEqual(con({ paese: "GE", regioneNonPresente: true }));
    expect(s.regione).toBe("");
    expect(valoreSelectRegione(s)).toBe(REGIONE_NON_PRESENTE);
  });

  it("il valore vuoto toglie la scelta", () => {
    expect(scegliRegione(con({ paese: "IT", regione: "Toscana" }), "")).toEqual(con({ paese: "IT" }));
  });
});

describe("validitaProvenienza — Cantina personale", () => {
  const v = (s: SelezioneProvenienza) => validitaProvenienza(GEO, s, { vendita: false });

  it("paese + regione dell'elenco: valida e completa", () => {
    expect(v(con({ paese: "FR", regione: "Borgogna" }))).toMatchObject({ valida: true, completa: true });
  });

  it("senza la geografia (ancora in caricamento o in errore) non si prosegue: non è una regione sconosciuta", () => {
    expect(validitaProvenienza(null, con({ paese: "IT", regione: "Toscana" }), { vendita: false }).valida).toBe(false);
    expect(validitaProvenienza(null, con({ paeseNonIdentificato: true }), { vendita: false }).valida).toBe(false);
  });

  it("nessuna scelta: non valida, e il messaggio dice cosa fare", () => {
    const e = v(SELEZIONE_VUOTA);
    expect(e.valida).toBe(false);
    expect(e.motivo).toContain("Paese");
  });

  it("paese senza regione: serve la regione oppure l'uscita esplicita", () => {
    const e = v(con({ paese: "IT" }));
    expect(e.valida).toBe(false);
    expect(e.motivo).toContain("Regione");
    expect(v(con({ paese: "IT", regioneNonPresente: true }))).toMatchObject({ valida: true, completa: false });
  });

  it("un paese senza regioni nel catalogo non blocca: la Cantina personale accetta il solo paese", () => {
    expect(v(con({ paese: "GE" }))).toMatchObject({ valida: true, completa: false });
  });

  it("paese non identificato è valido per la Cantina personale", () => {
    expect(v(con({ paeseNonIdentificato: true }))).toMatchObject({ valida: true, completa: false });
  });

  it("una regione di un altro paese, o senza paese, non si salva mai", () => {
    expect(v(con({ paese: "IT", regione: "Bordeaux" })).valida).toBe(false);
    expect(v(con({ regione: "Toscana" })).valida).toBe(false);
    expect(v(con({ paese: "ZZ", regione: "Toscana" })).valida).toBe(false);
  });
});

describe("validitaProvenienza — vendita", () => {
  const v = (s: SelezioneProvenienza) => validitaProvenienza(GEO, s, { vendita: true });

  it("per vendere servono paese e regione dell'elenco: le uscite esplicite non bastano", () => {
    expect(v(con({ paese: "IT", regione: "Piemonte" })).valida).toBe(true);
    expect(v(con({ paese: "IT", regioneNonPresente: true })).valida).toBe(false);
    expect(v(con({ paese: "GE" })).valida).toBe(false);
    expect(v(con({ paeseNonIdentificato: true })).valida).toBe(false);
    expect(v(con({ paese: "IT", regioneNonPresente: true })).motivo).toContain("vendere");
  });
});

describe("datiProvenienza — ciò che arriva al database", () => {
  it("valori canonici o vuoti: mai i valori sentinella della tendina", () => {
    const sentinelle = [PAESE_NON_IDENTIFICATO, REGIONE_NON_PRESENTE];
    for (const s of [
      con({ paese: "FR", regione: "Borgogna" }),
      scegliPaese(SELEZIONE_VUOTA, PAESE_NON_IDENTIFICATO),
      scegliRegione(con({ paese: "IT" }), REGIONE_NON_PRESENTE),
    ]) {
      const d = datiProvenienza(s);
      expect(sentinelle).not.toContain(d.paese ?? "");
      expect(sentinelle).not.toContain(d.regione);
      expect(sentinelle).not.toContain(d.regioneDichiarata ?? "");
    }
  });

  it("regione nota: la dichiarazione non viaggia; regione assente: viaggia pulita", () => {
    expect(datiProvenienza(con({ paese: "FR", regione: "Borgogna", regioneDichiarata: "residuo" }))).toEqual({
      paese: "FR", regione: "Borgogna", regioneDichiarata: undefined,
    });
    expect(datiProvenienza(con({ paese: "GE", regioneNonPresente: true, regioneDichiarata: "  Kakheti vecchia  " }))).toEqual({
      paese: "GE", regione: "", regioneDichiarata: "Kakheti vecchia",
    });
    expect(datiProvenienza(SELEZIONE_VUOTA)).toEqual({ paese: undefined, regione: "", regioneDichiarata: undefined });
  });

  it("la dichiarazione è tagliata a 80 caratteri come nel database", () => {
    const lunga = "x".repeat(120);
    expect(datiProvenienza(con({ paeseNonIdentificato: true, regioneDichiarata: lunga })).regioneDichiarata).toHaveLength(80);
  });
});
