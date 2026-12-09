import { describe, expect, it } from "bun:test";
import { valutaRiferimenti, type CategoriaRiferimento, type OsservazioneRiferimento } from "./riferimenti";

const ADESSO = new Date("2026-12-09T12:00:00Z");
const SOGGETTO = { vinoId: "pw", annata: 2018, formatoMl: 750, valuta: "eur" };

let n = 0;
const oss = (categoria: CategoriaRiferimento, centesimi: number, o: Partial<OsservazioneRiferimento> = {}): OsservazioneRiferimento => {
  n += 1;
  return {
    id: `o${n}`,
    categoria,
    centesimi,
    valuta: "eur",
    osservatoIl: "2026-11-01T10:00:00Z",
    fonte: "fonte-a",
    vinoId: "pw",
    annata: 2018,
    nonMillesimato: false,
    formatoMl: 750,
    lottoBottiglie: null,
    imposteIncluse: null,
    commissioniAstaCents: null,
    spedizioneCents: null,
    condizione: null,
    condizioneBase: null,
    evento: null,
    ...o,
  };
};
const serie = (categoria: CategoriaRiferimento, prezzi: number[], o: Partial<OsservazioneRiferimento> = {}) =>
  prezzi.map((p, i) => oss(categoria, p, { osservatoIl: `2026-11-0${i + 1}T10:00:00Z`, fonte: `fonte-${i % 2}`, ...o }));

describe("WI-EXECUTION-15 D — riferimenti per bottiglia: categorie mai mescolate", () => {
  it("senza osservazioni: nessun dato, nessun blocco, nessuno zero", () => {
    const r = valutaRiferimenti(SOGGETTO, [], ADESSO);
    expect(r.nessunDato).toBe(true);
    expect(r.realizzato.esito).toBe("dati_insufficienti");
    expect([r.retail.stato, r.ingrosso.stato, r.richiesti.stato, r.aste.stato]).toEqual(["assente", "assente", "assente", "assente"]);
    expect(r.regola).toBe("riferimenti-v1");
  });

  it("la stima dai realizzati resta realizzati-v1 (min 5) e non vede asking, retail, ingrosso né aste", () => {
    const rumore = [
      ...serie("richiesto_privato", [90000, 95000, 99000, 91000, 92000, 93000]),
      ...serie("retail_pubblicato", [88000, 89000, 87000], { imposteIncluse: true }),
      ...serie("asta_aggiudicata", [70000, 71000, 72000, 73000, 74000, 75000], { lottoBottiglie: 1 }),
      ...serie("wholesale", [50000, 51000, 52000], { imposteIncluse: false }),
    ];
    const r = valutaRiferimenti(SOGGETTO, rumore, ADESSO);
    expect(r.realizzato.esito).toBe("dati_insufficienti");
    expect(r.realizzato.comparabili).toBe(0);
    const con = valutaRiferimenti(SOGGETTO, [...rumore, ...serie("transazione_conclusa", [20000, 21000, 22000, 23000, 24000], { lottoBottiglie: 1 })], ADESSO);
    if (con.realizzato.esito !== "stima") throw new Error(con.realizzato.esito);
    expect(con.realizzato.medianaCents).toBe(22000);
    expect(con.realizzato.comparabili).toBe(5);
  });

  it("le vendite Vinea e le transazioni concluse concorrono alla stessa stima; le richieste Vinea restano un riferimento a parte", () => {
    const r = valutaRiferimenti(
      SOGGETTO,
      [
        ...serie("vendita_vinea", [20000, 21000, 22000], { fonte: "vinea_interno" }),
        ...serie("transazione_conclusa", [23000, 24000], { lottoBottiglie: 1 }),
        ...serie("richiesto_vinea", [30000, 31000, 32000], { fonte: "vinea_interno" }),
      ],
      ADESSO,
    );
    if (r.realizzato.esito !== "stima") throw new Error(r.realizzato.esito);
    expect(r.realizzato.comparabili).toBe(5);
    expect(r.realizzato.richiestiConsiderati).toBe(3);
    expect(r.richiesti.stato === "disponibile" && r.richiesti.medianaCents).toBe(31000);
  });

  it("annata esatta: un'altra annata, un non millesimato e un'annata sconosciuta non entrano, e sono contati", () => {
    const r = valutaRiferimenti(
      SOGGETTO,
      [
        ...serie("richiesto_privato", [10000, 11000, 12000]),
        oss("richiesto_privato", 5000, { annata: 2017 }),
        oss("richiesto_privato", 5000, { annata: null }),
        oss("richiesto_privato", 5000, { annata: null, nonMillesimato: true }),
      ],
      ADESSO,
    );
    expect(r.richiesti.stato === "disponibile" && r.richiesti.conteggio).toBe(3);
    expect(r.escluse.annata_diversa).toBe(3);
  });

  it("formato e valuta diversi sono esclusi, senza conversioni né coefficienti", () => {
    const r = valutaRiferimenti(
      SOGGETTO,
      [oss("richiesto_privato", 10000, { formatoMl: 1500 }), oss("richiesto_privato", 10000, { valuta: "usd" }), oss("richiesto_privato", 10000, { formatoMl: null })],
      ADESSO,
    );
    expect(r.nessunDato).toBe(true);
    expect(r.escluse.formato_diverso).toBe(2);
    expect(r.escluse.valuta_diversa).toBe(1);
  });

  it("soggetto senza annata o senza formato: nessuna osservazione è confrontabile", () => {
    for (const s of [{ ...SOGGETTO, annata: null }, { ...SOGGETTO, formatoMl: null }]) {
      expect(valutaRiferimenti(s, serie("richiesto_privato", [1, 2, 3].map((x) => x * 10000)), ADESSO).nessunDato).toBe(true);
    }
  });

  it("un altro vino è escluso e contato (mai per nome)", () => {
    const r = valutaRiferimenti(SOGGETTO, [oss("richiesto_privato", 10000, { vinoId: "altro" })], ADESSO);
    expect(r.escluse.altro_vino).toBe(1);
    expect(r.nessunDato).toBe(true);
  });

  it("finestra di 730 giorni: più vecchie o future sono escluse; importo non intero o non positivo escluso", () => {
    const r = valutaRiferimenti(
      SOGGETTO,
      [
        oss("richiesto_privato", 10000, { osservatoIl: "2024-01-01T00:00:00Z" }),
        oss("richiesto_privato", 10000, { osservatoIl: "2027-01-01T00:00:00Z" }),
        oss("richiesto_privato", 0),
        oss("richiesto_privato", 10.5),
        oss("richiesto_privato", 10000, { osservatoIl: "non-una-data" }),
      ],
      ADESSO,
    );
    expect(r.escluse.fuori_finestra).toBe(3);
    expect(r.escluse.importo_non_valido).toBe(2);
    expect(r.nessunDato).toBe(true);
  });
});

describe("WI-EXECUTION-15 D — retail, ingrosso e imposte", () => {
  it("retail: solo con imposte dichiarate incluse; senza base d'imposta è escluso, mai mescolato", () => {
    const r = valutaRiferimenti(
      SOGGETTO,
      [...serie("retail_pubblicato", [26000, 27000, 28000], { imposteIncluse: true }), oss("retail_pubblicato", 20000, { imposteIncluse: false }), oss("retail_pubblicato", 20000, { imposteIncluse: null })],
      ADESSO,
    );
    if (r.retail.stato !== "disponibile") throw new Error(r.retail.stato);
    expect(r.retail.medianaCents).toBe(27000);
    expect(r.retail.imposte).toBe("incluse");
    expect(r.escluse.imposte_non_confrontabili).toBe(2);
  });

  it("ingrosso: solo con imposte escluse dichiarate, e separato dal retail", () => {
    const r = valutaRiferimenti(
      SOGGETTO,
      [...serie("wholesale", [15000, 16000, 17000], { imposteIncluse: false, lottoBottiglie: 1 }), ...serie("retail_pubblicato", [26000, 27000, 28000], { imposteIncluse: true })],
      ADESSO,
    );
    expect(r.ingrosso.stato === "disponibile" && r.ingrosso.medianaCents).toBe(16000);
    expect(r.retail.stato === "disponibile" && r.retail.medianaCents).toBe(27000);
  });

  it("sotto il minimo un riferimento NON mostra un valore centrale: «insufficiente» con il conteggio", () => {
    const r = valutaRiferimenti(SOGGETTO, serie("retail_pubblicato", [26000, 27000], { imposteIncluse: true }), ADESSO);
    expect(r.retail).toEqual({ stato: "insufficiente", conteggio: 2, minimo: 3 });
  });
});

describe("WI-EXECUTION-15 D — risultati d'asta, lotti e commissioni", () => {
  it("l'aggiudicazione è per bottiglia (lotto diviso) e le commissioni stanno a parte, mai sommate", () => {
    const r = valutaRiferimenti(
      SOGGETTO,
      [oss("asta_aggiudicata", 60000, { lottoBottiglie: 6, commissioniAstaCents: 12000, osservatoIl: "2026-11-20T00:00:00Z" })],
      ADESSO,
    );
    if (r.aste.stato !== "disponibile") throw new Error(r.aste.stato);
    expect(r.aste.ultimi[0]).toMatchObject({ aggiudicazioneCents: 10000, commissioniCents: 2000, lottoBottiglie: 6 });
    expect(r.aste.medianaCents).toBeNull();
    expect(r.aste.minimoCents).toBe(10000);
    expect(r.realizzato.esito).toBe("dati_insufficienti");
  });

  it("asta, ingrosso e transazione senza lotto indicato sono esclusi: nessun lotto supposto", () => {
    const r = valutaRiferimenti(
      SOGGETTO,
      [oss("asta_aggiudicata", 60000), oss("wholesale", 60000, { imposteIncluse: false }), oss("transazione_conclusa", 60000)],
      ADESSO,
    );
    expect(r.escluse.lotto_non_indicato).toBe(3);
    expect(r.nessunDato).toBe(true);
  });

  it("annuncio, retail e vendita Vinea senza lotto valgono per UNA bottiglia", () => {
    const r = valutaRiferimenti(SOGGETTO, serie("richiesto_privato", [10000, 11000, 12000]), ADESSO);
    expect(r.richiesti.stato === "disponibile" && r.richiesti.medianaCents).toBe(11000);
  });

  it("con almeno tre risultati la mediana compare; si mostrano al più cinque, i più recenti", () => {
    const r = valutaRiferimenti(
      SOGGETTO,
      serie("asta_aggiudicata", [10000, 11000, 12000, 13000, 14000, 15000, 16000], { lottoBottiglie: 1 }).map((o, i) => ({ ...o, osservatoIl: `2026-11-${10 + i}T00:00:00Z` })),
      ADESSO,
    );
    if (r.aste.stato !== "disponibile") throw new Error(r.aste.stato);
    expect(r.aste.conteggio).toBe(7);
    expect(r.aste.medianaCents).toBe(13000);
    expect(r.aste.ultimi).toHaveLength(5);
    expect(r.aste.ultimi[0]!.aggiudicazioneCents).toBe(16000);
  });
});

describe("WI-EXECUTION-15 D — duplicati: solo con prova, mai gonfiare l'affidabilità", () => {
  it("lo STESSO evento riportato da due fonti (chiave documentata) conta una volta", () => {
    const r = valutaRiferimenti(
      SOGGETTO,
      [
        oss("richiesto_privato", 10000, { fonte: "a", evento: "ev-1" }),
        oss("richiesto_privato", 10000, { fonte: "b", evento: "ev-1" }),
        oss("richiesto_privato", 11000, { fonte: "a" }),
        oss("richiesto_privato", 12000, { fonte: "a" }),
      ],
      ADESSO,
    );
    expect(r.duplicati.provati).toBe(1);
    expect(r.richiesti.stato === "disponibile" && r.richiesti.conteggio).toBe(3);
  });

  it("lo stesso evento con importi diversi è un CONFLITTO: tutte le righe sono escluse", () => {
    const r = valutaRiferimenti(
      SOGGETTO,
      [oss("richiesto_privato", 10000, { fonte: "a", evento: "ev-9" }), oss("richiesto_privato", 15000, { fonte: "b", evento: "ev-9" })],
      ADESSO,
    );
    expect(r.escluse.evento_in_conflitto).toBe(2);
    expect(r.nessunDato).toBe(true);
  });

  it("coincidenze SENZA prova fra fonti diverse non gonfiano le soglie: cinque vendite «uguali» da cinque fonti non fanno una stima", () => {
    const cinqueFonti = ["a", "b", "c", "d", "e"].map((f) => oss("transazione_conclusa", 20000, { fonte: f, lottoBottiglie: 1, osservatoIl: "2026-11-05T09:00:00Z" }));
    const r = valutaRiferimenti(SOGGETTO, cinqueFonti, ADESSO);
    expect(r.realizzato.esito).toBe("dati_insufficienti");
    expect(r.realizzato.comparabili).toBe(1);
    expect(r.duplicati.possibili).toBe(4);
  });

  it("due vendite identiche della STESSA fonte sono vendite distinte: nessuna fusione", () => {
    const r = valutaRiferimenti(
      SOGGETTO,
      [0, 1].map((i) => oss("transazione_conclusa", 20000, { id: `lotto-${i}`, fonte: "casa", lottoBottiglie: 1, osservatoIl: "2026-11-05T09:00:00Z" })),
      ADESSO,
    );
    expect(r.realizzato.comparabili).toBe(2);
    expect(r.duplicati.possibili).toBe(0);
  });

  it("la stessa riga ricevuta due volte (stessa categoria, fonte e id) conta una volta", () => {
    const una = oss("richiesto_privato", 10000, { id: "fisso" });
    const r = valutaRiferimenti(SOGGETTO, [una, { ...una }, ...serie("richiesto_privato", [11000, 12000])], ADESSO);
    expect(r.richiesti.stato === "disponibile" && r.richiesti.conteggio).toBe(3);
  });
});

describe("WI-EXECUTION-15 D — condizione, costo personale e determinismo", () => {
  it("la condizione è un fatto sul campione, mai un coefficiente: eterogenea = segnalata, prezzi invariati", () => {
    const base = serie("transazione_conclusa", [20000, 21000, 22000, 23000, 24000], { lottoBottiglie: 1, fonte: "casa" }).map((o, i) => ({
      ...o,
      id: `t${i}`,
      condizione: i < 3 ? "ottima" : null,
      condizioneBase: i < 3 ? ("documentata" as const) : null,
    }));
    const r = valutaRiferimenti(SOGGETTO, base, ADESSO);
    expect(r.condizioni).toEqual({ ottima: 3, "non dichiarata": 2 });
    expect(r.condizioniEterogenee).toBe(true);
    if (r.realizzato.esito !== "stima") throw new Error(r.realizzato.esito);
    expect(r.realizzato.medianaCents).toBe(22000);
  });

  it("il costo personale passa da solo e non altera nessun calcolo; valore non valido = assente", () => {
    const osserv = serie("richiesto_privato", [10000, 11000, 12000]);
    const a = valutaRiferimenti(SOGGETTO, osserv, ADESSO, null);
    const b = valutaRiferimenti(SOGGETTO, osserv, ADESSO, { centesimi: 5000, valuta: "eur" });
    expect(b.costoPersonale).toEqual({ centesimi: 5000, valuta: "eur" });
    expect({ ...b, costoPersonale: null } as typeof a).toEqual(a);
    expect(valutaRiferimenti(SOGGETTO, osserv, ADESSO, { centesimi: -1, valuta: "eur" }).costoPersonale).toBeNull();
    expect(valutaRiferimenti(SOGGETTO, osserv, ADESSO, { centesimi: 10.5, valuta: "eur" }).costoPersonale).toBeNull();
  });

  it("un costo personale da solo (nessuna osservazione) NON è un riferimento di mercato: nessunDato resta vero", () => {
    expect(valutaRiferimenti(SOGGETTO, [], ADESSO, { centesimi: 5000, valuta: "eur" }).nessunDato).toBe(true);
  });

  it("l'ordine delle osservazioni e delle fonti non cambia l'esito (deterministico)", () => {
    const tutte = [
      ...serie("transazione_conclusa", [20000, 21000, 22000, 23000, 24000], { lottoBottiglie: 1 }),
      ...serie("retail_pubblicato", [26000, 27000, 28000], { imposteIncluse: true }),
      ...serie("asta_aggiudicata", [15000, 16000, 17000], { lottoBottiglie: 1 }),
      oss("richiesto_privato", 30000, { evento: "x", fonte: "a" }),
      oss("richiesto_privato", 30000, { evento: "x", fonte: "b" }),
    ];
    const avanti = valutaRiferimenti(SOGGETTO, tutte, ADESSO);
    const indietro = valutaRiferimenti(SOGGETTO, [...tutte].reverse(), ADESSO);
    expect(indietro).toEqual(avanti);
  });
});

describe("WI-EXECUTION-15 — correzioni della revisione indipendente", () => {
  it("un importo che per bottiglia arrotonda a zero è escluso: mai uno zero mostrato come prezzo", () => {
    const r = valutaRiferimenti(SOGGETTO, serie("asta_aggiudicata", [100, 100, 100], { lottoBottiglie: 1000 }), ADESSO);
    expect(r.escluse.importo_non_valido).toBe(3);
    expect(r.aste.stato).toBe("assente");
  });

  it("importi non interi, oltre il tetto o oltre il safe integer sono esclusi", () => {
    const r = valutaRiferimenti(
      SOGGETTO,
      [oss("richiesto_privato", 1e300), oss("richiesto_privato", 100_000_000_001), oss("richiesto_privato", 12345.5), oss("richiesto_privato", 100_000_000_000)],
      ADESSO,
    );
    expect(r.escluse.importo_non_valido).toBe(3);
    expect(r.richiesti.stato).toBe("insufficiente");
  });

  it("la stessa vendita come vendita Vinea e come transazione conclusa conta una volta: cinque coppie non fanno cinque vendite", () => {
    const coppie = [0, 1, 2].flatMap((i) => {
      const quando = `2026-10-0${i + 1}T10:00:00Z`;
      return [
        oss("vendita_vinea", 20000 + i * 1000, { osservatoIl: quando, fonte: "vinea" }),
        oss("transazione_conclusa", 20000 + i * 1000, { osservatoIl: quando, fonte: "casa-esterna", lottoBottiglie: 1 }),
      ];
    });
    const r = valutaRiferimenti(SOGGETTO, coppie, ADESSO);
    expect(r.realizzato.comparabili).toBe(3);
    expect(r.realizzato.esito).toBe("dati_insufficienti");
    expect(r.duplicati.possibili).toBe(3);
  });

  it("il costo personale in un'altra valuta o fuori scala non è un costo noto", () => {
    expect(valutaRiferimenti(SOGGETTO, [], ADESSO, { centesimi: 9000, valuta: "usd" }).costoPersonale).toBeNull();
    expect(valutaRiferimenti(SOGGETTO, [], ADESSO, { centesimi: 1e300, valuta: "eur" }).costoPersonale).toBeNull();
    expect(valutaRiferimenti(SOGGETTO, [], ADESSO, { centesimi: 9000, valuta: "eur" }).costoPersonale).toEqual({ centesimi: 9000, valuta: "eur" });
  });

  it("un'etichetta di condizione come «constructor» è solo un'etichetta", () => {
    const r = valutaRiferimenti(
      SOGGETTO,
      serie("transazione_conclusa", [20000, 21000, 22000, 23000, 24000], { lottoBottiglie: 1, condizione: "constructor" }),
      ADESSO,
    );
    expect(r.condizioni["constructor"]).toBe(5);
    expect(Object.keys(r.condizioni)).toEqual(["constructor"]);
  });
});
