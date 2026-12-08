import { describe, expect, it } from "bun:test";
import { creaPortaInMemoria, etichettaCandidato, risolviCodice, type CandidatoCodice, type PortaCodici } from "./lookup";
import { leggiCodiceDaImmagine, rilevatoreDisponibile } from "./rilevatore";

const EAN13 = "4006381333931";
const EAN13_B = "5449000000996";
const UPCA = "036000291452";
const GTIN14_CARTONE = "10614141000415";

const candidato = (parziale: Partial<CandidatoCodice> & Pick<CandidatoCodice, "id">): CandidatoCodice => ({
  entita: "formato",
  affidabilita: "verificato",
  produttore: "Cantina Sintetica",
  nome: "Rosso Prova",
  annata: 2019,
  formato: "0,75 L",
  bottigliePerConfezione: null,
  ...parziale,
});

const chiave = (codice: string) => codice.padStart(14, "0");

const porta = (righe: Array<[string, CandidatoCodice]>) =>
  creaPortaInMemoria(righe.map(([c, cand]) => ({ chiave14: chiave(c), candidato: cand })));

describe("risolviCodice", () => {
  it("un codice non valido non interroga la porta e chiede di correggerlo", async () => {
    let chiamate = 0;
    const spia: PortaCodici = { async cercaPerChiave() { chiamate++; return { ok: true, data: [] }; } };
    for (const t of ["", "abc", "123", "4006381333930"]) {
      const r = await risolviCodice(t, spia);
      expect(r.azione).toBe("correggi_codice");
      expect(r.messaggio).toBeTruthy();
    }
    expect(chiamate).toBe(0);
  });

  it("un solo candidato verificato: si propone da confermare", async () => {
    const r = await risolviCodice(EAN13, porta([[EAN13, candidato({ id: "w1" })]]));
    expect(r.azione).toBe("conferma");
    expect(r.candidati).toHaveLength(1);
    expect(r.messaggio).toBeNull();
  });

  it("nessun risultato: si va a mano o con OCR, mai un risultato inventato", async () => {
    const r = await risolviCodice(EAN13, porta([]));
    expect(r.azione).toBe("manuale_o_ocr");
    expect(r.candidati).toEqual([]);
    expect(r.messaggio).toContain("a mano");
  });

  it("più risultati: l'utente sceglie, i verificati prima dei dichiarati", async () => {
    const r = await risolviCodice(
      EAN13,
      porta([
        [EAN13, candidato({ id: "d", affidabilita: "dichiarato", produttore: "Aaa" })],
        [EAN13, candidato({ id: "v2", produttore: "Zzz" })],
        [EAN13, candidato({ id: "v1", produttore: "Bbb" })],
      ]),
    );
    expect(r.azione).toBe("scegli");
    expect(r.candidati.map((c) => c.id)).toEqual(["v1", "v2", "d"]);
  });

  it("un solo candidato solo dichiarato non si propone come certo", async () => {
    const r = await risolviCodice(EAN13, porta([[EAN13, candidato({ id: "d", affidabilita: "dichiarato" })]]));
    expect(r.azione).toBe("scegli");
    expect(r.messaggio).toContain("non è verificata");
  });

  it("il codice di una confezione non si presenta come la bottiglia", async () => {
    const r = await risolviCodice(
      GTIN14_CARTONE,
      porta([[GTIN14_CARTONE, candidato({ id: "c", entita: "confezione", bottigliePerConfezione: 6 })]]),
    );
    expect(r.azione).toBe("scegli");
    expect(r.messaggio).toContain("confezione");
  });

  it("UPC-A, EAN-13 con lo zero davanti e GTIN-14 con indicatore 0 trovano lo stesso candidato", async () => {
    const p = porta([[UPCA, candidato({ id: "u" })]]);
    for (const t of [UPCA, `0${UPCA}`, `00${UPCA}`]) {
      const r = await risolviCodice(t, p);
      expect(r.candidati.map((c) => c.id)).toEqual(["u"]);
    }
  });

  it("due codici diversi non si mescolano", async () => {
    const p = porta([[EAN13, candidato({ id: "a" })], [EAN13_B, candidato({ id: "b" })]]);
    expect((await risolviCodice(EAN13, p)).candidati.map((c) => c.id)).toEqual(["a"]);
    expect((await risolviCodice(EAN13_B, p)).candidati.map((c) => c.id)).toEqual(["b"]);
  });

  it("un codice a uso interno non interroga la porta e va a mano", async () => {
    let chiamate = 0;
    const spia: PortaCodici = { async cercaPerChiave() { chiamate++; return { ok: true, data: [candidato({ id: "x" })] }; } };
    const interno = "0200000000015"; // prefisso 020, ben formato (controllo calcolato sotto)
    const dati = interno.slice(0, 12);
    let s = 0;
    for (let i = dati.length - 1, p = 3; i >= 0; i--, p = p === 3 ? 1 : 3) s += Number(dati[i]) * p;
    const codice = `${dati}${(10 - (s % 10)) % 10}`;
    const r = await risolviCodice(codice, spia);
    expect(r.azione).toBe("manuale_o_ocr");
    expect(r.messaggio).toContain("uso interno");
    expect(chiamate).toBe(0);
  });

  it("la porta in errore si dichiara e si resta sul percorso manuale", async () => {
    const guasta: PortaCodici = { async cercaPerChiave() { return { ok: false, error: "dettaglio interno da non mostrare" }; } };
    const r = await risolviCodice(EAN13, guasta);
    expect(r.azione).toBe("manuale_o_ocr");
    expect(r.messaggio).not.toContain("dettaglio interno");
  });

  it("la porta riceve la chiave a 14 cifre, mai il testo digitato", async () => {
    const viste: string[] = [];
    const spia: PortaCodici = { async cercaPerChiave(k) { viste.push(k); return { ok: true, data: [] }; } };
    await risolviCodice(" 4006-3813 33931 ", spia);
    expect(viste).toEqual([chiave(EAN13)]);
  });

  it("distingue le entità: vino, annata, formato, prodotto commerciale, confezione", async () => {
    for (const entita of ["vino", "annata", "formato", "prodotto_commerciale"] as const) {
      const r = await risolviCodice(EAN13, porta([[EAN13, candidato({ id: entita, entita })]]));
      expect(r.candidati[0]!.entita).toBe(entita);
      expect(r.azione).toBe("conferma");
    }
  });
});

describe("etichettaCandidato", () => {
  it("compone produttore, nome, annata e formato; per una confezione dice quante bottiglie", () => {
    expect(etichettaCandidato(candidato({ id: "a" }))).toBe("Cantina Sintetica · Rosso Prova · 2019 · 0,75 L");
    expect(etichettaCandidato(candidato({ id: "b", annata: null, formato: null }))).toBe("Cantina Sintetica · Rosso Prova");
    expect(etichettaCandidato(candidato({ id: "c", entita: "confezione", bottigliePerConfezione: 6 }))).toContain("confezione da 6");
  });
});

describe("lettura locale da immagine", () => {
  const bitmap = { close() {} } as unknown as ImageBitmap;
  const ambiente = (letti: string[]) => ({
    BarcodeDetector: class {
      async detect() {
        return letti.map((rawValue) => ({ rawValue }));
      }
    } as never,
    createImageBitmap: async () => bitmap,
  });

  it("senza BarcodeDetector non c'è lettura e resta l'inserimento manuale", async () => {
    expect(rilevatoreDisponibile({})).toBe(false);
    expect(await leggiCodiceDaImmagine(new Blob(["x"]), {})).toBeNull();
  });
  it("restituisce il primo codice valido letto", async () => {
    expect(await leggiCodiceDaImmagine(new Blob(["x"]), ambiente(["12345", EAN13]))).toBe(EAN13);
  });
  it("un codice letto ma non valido si scarta come se fosse digitato", async () => {
    expect(await leggiCodiceDaImmagine(new Blob(["x"]), ambiente(["4006381333930"]))).toBeNull();
  });
  it("un errore del rilevatore non si propaga", async () => {
    const guasto = {
      BarcodeDetector: class { async detect(): Promise<never> { throw new Error("boom"); } } as never,
      createImageBitmap: async () => bitmap,
    };
    expect(await leggiCodiceDaImmagine(new Blob(["x"]), guasto)).toBeNull();
  });
});
