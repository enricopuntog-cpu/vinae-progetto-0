import { describe, expect, test } from "bun:test";
import { ERRORE_LIMITE_RITMO, type DatiNuoveBottiglie, type EsitoLotto, type Result } from "@/services/types";
import { esportaCantinaCsv, modelloImportazioneCsv } from "./esporta";
import { ERRORI_DI_FILA_MASSIMI, RITMO_IMPORTAZIONE, chiaveIdentita, costruisciPiano, eseguiPiano, improntaTesto, rapportoComeRighe, stimaAttesaMs, type PortaImportazione } from "./piano";

const OGGI = new Date("2026-12-08T10:00:00Z");
const INT = "Produttore;Vino;Annata;Regione;Paese;Tipo;Formato;Quantità;Costo;Data acquisto";
const csv = (...righe: string[]) => [INT, ...righe].join("\r\n");

function porta(esiti: (d: DatiNuoveBottiglie, n: number) => Result<EsitoLotto>): PortaImportazione & { chiamate: DatiNuoveBottiglie[] } {
  const chiamate: DatiNuoveBottiglie[] = [];
  return { chiamate, aggiungiBottiglie: async (d) => (chiamate.push(d), esiti(d, chiamate.length)) };
}
const bene = (d: DatiNuoveBottiglie, replay = false): Result<EsitoLotto> => ({
  ok: true,
  data: { lottoId: "l", wineId: `w-${d.nome}`, formato: d.formato, quantita: d.quantita, bottleUnitIds: Array.from({ length: d.quantita }, (_, i) => `b${i}`), replay },
});

describe("piano", () => {
  test("anteprima con stati distinti: pronta, da correggere, doppione nel file, già in Cantina", () => {
    const esito = costruisciPiano(
      csv(
        "Gaja;Barolo;2016;Piemonte;IT;Rosso;0,75 L;2;100,00;2024-01-01",
        "Gaja;Barolo;2016;;;Rosso;;1;;",
        "Gaja;Rotto;xx;;;Rosso;;;;",
        "Ca' del Bosco;Cuvée Prestige;2019;Lombardia;IT;Bollicine;;6;;",
      ),
      { oggi: OGGI, giaInCantina: new Set([chiaveIdentita({ produttore: "Ca' del Bosco", nome: "Cuvée Prestige", annata: 2019, formato: "0,75 L" })]) },
    );
    expect(esito.ok).toBe(true);
    if (!esito.ok) return;
    expect(esito.piano.righe.map((r) => [r.numero, r.stato])).toEqual([[2, "pronta"], [3, "duplicata_nel_file"], [4, "da_correggere"], [5, "gia_in_cantina"]]);
    expect(esito.piano.righe[1]!.duplicataDi).toBe(2);
    expect(esito.piano.riepilogo).toEqual({ pronta: 1, da_correggere: 1, duplicata_nel_file: 1, gia_in_cantina: 1, bottiglie: 2 });
  });

  test("errori del file: colonne obbligatorie mancanti, solo intestazione, vuoto", () => {
    expect(costruisciPiano("Produttore;Annata\r\nA;2019", { oggi: OGGI })).toMatchObject({ ok: false, errore: "colonne_mancanti", mancanti: ["nome"] });
    expect(costruisciPiano(INT, { oggi: OGGI })).toEqual({ ok: false, errore: "solo_intestazione" });
    expect(costruisciPiano("", { oggi: OGGI })).toEqual({ ok: false, errore: "vuoto" });
  });

  test("mappatura scelta a mano per intestazioni non riconosciute", () => {
    const e = costruisciPiano("A;B;C;D\r\nGaja;Barolo;2016;Rosso", { oggi: OGGI, mappatura: { produttore: 0, nome: 1, annata: 2, tipo: 3 } });
    expect(e.ok && e.piano.righe[0]!.stato).toBe("pronta");
  });

  test("l'impronta dipende dal contenuto, non dal fine riga né dal BOM; le chiavi sono valide per la porta", () => {
    const a = costruisciPiano(csv("Gaja;Barolo;2016;;;Rosso;;;;"), { oggi: OGGI });
    const b = costruisciPiano("\uFEFF" + csv("Gaja;Barolo;2016;;;Rosso;;;;").replace(/\r\n/g, "\n"), { oggi: OGGI });
    const c = costruisciPiano(csv("Gaja;Barolo;2017;;;Rosso;;;;"), { oggi: OGGI });
    expect(a.ok && b.ok && c.ok).toBe(true);
    if (!(a.ok && b.ok && c.ok)) return;
    expect(a.piano.impronta).toBe(b.piano.impronta);
    expect(a.piano.impronta).not.toBe(c.piano.impronta);
    const k = a.piano.righe[0]!.chiave!;
    expect(k).toMatch(/^[A-Za-z0-9._:-]{8,128}$/);
    expect(improntaTesto("x")).toHaveLength(16);
  });

  test("identità: accenti, maiuscole e spazi non creano doppioni diversi", () => {
    const e = costruisciPiano(csv("Château Pétrus;Pétrus;2015;;;Rosso;;;;", "chateau  petrus;PETRUS;2015;;;Rosso;;;;"), { oggi: OGGI });
    expect(e.ok && e.piano.righe.map((r) => r.stato)).toEqual(["pronta", "duplicata_nel_file"]);
  });
});

describe("esecuzione", () => {
  const piano = () => {
    const e = costruisciPiano(
      csv("Gaja;Barolo;2016;Piemonte;IT;Rosso;0,75 L;2;100,00;2024-01-01", "Gaja;Barolo;2016;;;Rosso;;;;", "Gaja;Rotto;xx;;;Rosso;;;;", "Sassicaia;Sassicaia;2019;Toscana;;Rosso;;1;;"),
      { oggi: OGGI },
    );
    if (!e.ok) throw new Error("piano");
    return e.piano;
  };

  test("importa solo le righe pronte, per la porta autorevole, senza pubblicare né proporre al catalogo", async () => {
    const p = porta((d) => bene(d));
    const r = await eseguiPiano(piano(), p);
    expect(r).toMatchObject({ importate: 2, bottiglie: 3, fallite: 0, saltate: 2, replay: 0, interrotta: false });
    expect(p.chiamate).toHaveLength(2);
    for (const d of p.chiamate) {
      expect(d.visibilita).toBe("privata");
      expect("propostaCatalogo" in d).toBe(false);
      expect("catalogoLwin7" in d).toBe(false);
      expect(d.immagini).toEqual([]);
    }
    expect(p.chiamate[0]).toMatchObject({ produttore: "Gaja", annata: 2016, paese: "IT", quantita: 2, acquisitionCostCents: 10000, acquiredAt: "2024-01-01", formato: "0,75 L" });
    expect("paese" in p.chiamate[1]!).toBe(false);
  });

  test("una riga da correggere non si importa nemmeno se l'utente la include", async () => {
    const p = porta((d) => bene(d));
    const r = await eseguiPiano(piano(), p, { incluse: new Set([2, 3, 4, 5]) });
    expect(p.chiamate).toHaveLength(3);
    expect(r.righe.find((x) => x.numero === 4)).toEqual({ numero: 4, esito: "saltata", motivo: "da_correggere" });
  });

  test("lo stesso file rilanciato usa le stesse chiavi: il database risponde replay e il rapporto lo dice", async () => {
    const chiavi = new Map<string, true>();
    const p = porta((d) => { const replay = chiavi.has(d.idempotencyKey); chiavi.set(d.idempotencyKey, true); return bene(d, replay); });
    const uno = await eseguiPiano(piano(), p);
    const due = await eseguiPiano(piano(), p);
    expect(uno.replay).toBe(0);
    expect(due.replay).toBe(2);
    expect(p.chiamate.slice(0, 2).map((d) => d.idempotencyKey)).toEqual(p.chiamate.slice(2).map((d) => d.idempotencyKey));
  });

  test("un errore su una riga non ferma le altre; errori di fila interrompono", async () => {
    const p = porta((d, n) => (n === 1 ? { ok: false, error: "Non riuscito." } : bene(d)));
    const r = await eseguiPiano(piano(), p);
    expect(r).toMatchObject({ importate: 1, fallite: 1, interrotta: false });

    const tutti = costruisciPiano(csv(...Array.from({ length: 6 }, (_, i) => `P${i};V${i};2019;;;Rosso;;;;`)), { oggi: OGGI });
    if (!tutti.ok) throw new Error("piano");
    const q = porta(() => ({ ok: false, error: "giù" }));
    const s = await eseguiPiano(tutti.piano, q);
    expect(q.chiamate).toHaveLength(ERRORI_DI_FILA_MASSIMI);
    expect(s).toMatchObject({ fallite: 3, interrotta: true });
    expect(s.righe.filter((x) => x.esito === "saltata" && x.motivo === "interrotta")).toHaveLength(3);
  });

  test("rapporto scaricabile: righe fallite, saltate e da correggere con il motivo", async () => {
    const pi = piano();
    const r = await eseguiPiano(pi, porta((d) => bene(d)));
    const righe = rapportoComeRighe(pi, r);
    expect(righe[0]).toEqual(["Riga", "Esito", "Dettaglio"]);
    expect(righe.map((x) => x[0])).toEqual(["Riga", 3, 4]);
    expect(String(righe[2]![2])).toContain("annata");
  });
});

describe("esportazione e giro completo", () => {
  test("esporta e rilegge gli stessi dati; il testo pericoloso resta testo", () => {
    const testo = esportaCantinaCsv([
      { produttore: "=EVIL()", nome: "Barolo", annata: 2016, regione: "Piemonte", paese: "IT", tipo: "Rosso", formato: "1,5 L", quantita: 2, acquisitionCostCents: 12050, acquiredAt: "2024-05-12" },
      { produttore: "Gaja", nome: "Sito; Moresco", annata: 2019, regione: "", tipo: "Rosso", formato: "0,75 L", quantita: 1 },
    ]);
    expect(testo.startsWith("\uFEFF")).toBe(true);
    expect(testo).toContain("'=EVIL()");
    expect(testo).not.toContain(";=EVIL");
    expect(testo).toContain("120,50");
    const e = costruisciPiano(testo, { oggi: OGGI });
    expect(e.ok).toBe(true);
    if (!e.ok) return;
    expect(e.piano.righe[0]).toMatchObject({ stato: "pronta", riga: { produttore: "=EVIL()", formato: "1,5 L", acquisitionCostCents: 12050, paese: "IT" } });
    expect(e.piano.righe[1]).toMatchObject({ stato: "pronta", riga: { nome: "Sito; Moresco", acquisitionCostCents: null } });
  });

  test("non esporta nulla che non sia della Cantina: intestazioni fisse, nessun id né prezzo di vendita", () => {
    const testo = modelloImportazioneCsv();
    const prima = testo.split("\r\n")[0]!.replace("\uFEFF", "");
    expect(prima).toBe("Produttore;Vino;Annata;Regione;Paese;Tipo;Formato;Quantità;Costo per bottiglia (EUR);Data acquisto");
    expect(costruisciPiano(testo, { oggi: OGGI }).ok).toBe(true);
  });
});

describe("chiave idempotente e ritmo (WI-EXECUTION-12 D)", () => {
  const nPiano = (n: number, opzioni: Parameters<typeof costruisciPiano>[1] = {}) => {
    const e = costruisciPiano(csv(...Array.from({ length: n }, (_, i) => `P${i};V${i};2019;;;Rosso;;;;`)), { oggi: OGGI, ...opzioni });
    if (!e.ok) throw new Error("piano");
    return e.piano;
  };
  /** Orologio finto: l'attesa fa avanzare il tempo, così nessun test aspetta davvero. */
  const orologio = () => {
    let t = 1_000_000;
    const attese: number[] = [];
    return { attese, ora: () => t, attendi: async (ms: number) => { attese.push(ms); t += ms; } };
  };

  test("la chiave cambia con la mappatura e con la riga interpretata, non con il solo numero di riga", () => {
    const testo = "A;B;C;D;E\r\nGaja;Barolo;2016;Rosso;3";
    const x = costruisciPiano(testo, { oggi: OGGI, mappatura: { produttore: 0, nome: 1, annata: 2, tipo: 3, quantita: 4 } });
    const y = costruisciPiano(testo, { oggi: OGGI, mappatura: { produttore: 0, nome: 1, annata: 2, tipo: 3 } });
    expect(x.ok && y.ok).toBe(true);
    if (!(x.ok && y.ok)) return;
    expect(x.piano.righe[0]!.chiave).not.toBe(y.piano.righe[0]!.chiave); // stesso file, stessa riga, mappatura diversa
    const k = x.piano.righe[0]!.chiave!;
    expect(k).toMatch(/^imp:[0-9a-f]{16}:2:[0-9a-f]{8}$/);
    expect(k.length).toBeLessThanOrEqual(128);
    // stesso file e stessa mappatura: stessa chiave, sempre
    const z = costruisciPiano(testo, { oggi: OGGI, mappatura: { quantita: 4, tipo: 3, annata: 2, nome: 1, produttore: 0 } });
    expect(z.ok && z.piano.righe[0]!.chiave).toBe(k);
  });

  test("un replay non è un'importazione: non conta come importata né come bottiglie aggiunte", async () => {
    const piano = nPiano(2);
    const gia = new Set<string>();
    const p = porta((d) => { const replay = gia.has(d.idempotencyKey); gia.add(d.idempotencyKey); return bene(d, replay); });
    await eseguiPiano(piano, p);
    const due = await eseguiPiano(piano, p);
    expect(due).toMatchObject({ importate: 0, replay: 2, bottiglie: 0, fallite: 0 });
  });

  test("al massimo 25 scritture per finestra di 60 secondi: la ventiseiesima aspetta", async () => {
    const piano = nPiano(60);
    const o = orologio();
    const p = porta((d) => bene(d));
    const r = await eseguiPiano(piano, p, { ora: o.ora, attendi: o.attendi });
    expect(r).toMatchObject({ importate: 60, fallite: 0, interrotta: false });
    expect(o.attese).toHaveLength(2);
    expect(o.attese.every((ms) => ms >= RITMO_IMPORTAZIONE.finestraMs)).toBe(true);
    expect(stimaAttesaMs(60)).toBe(2 * (RITMO_IMPORTAZIONE.finestraMs + RITMO_IMPORTAZIONE.margineMs));
    expect(stimaAttesaMs(25)).toBe(0);
  });

  test("i replay non consumano quota: riprendere un file già importato non aspetta", async () => {
    const piano = nPiano(60);
    const o = orologio();
    const p = porta((d) => bene(d, true));
    const r = await eseguiPiano(piano, p, { ora: o.ora, attendi: o.attendi });
    expect(r).toMatchObject({ importate: 0, replay: 60 });
    expect(o.attese).toHaveLength(0);
  });

  test("un 429 è un'attesa, non un errore: la stessa riga si ripete con la stessa chiave", async () => {
    const piano = nPiano(3);
    const o = orologio();
    let n = 0;
    const p = porta((d) => (++n === 2 ? { ok: false, error: ERRORE_LIMITE_RITMO } : bene(d)));
    const r = await eseguiPiano(piano, p, { ora: o.ora, attendi: o.attendi });
    expect(r).toMatchObject({ importate: 3, fallite: 0, interrotta: false });
    expect(o.attese).toEqual([RITMO_IMPORTAZIONE.finestraMs + RITMO_IMPORTAZIONE.margineMs]);
    expect(p.chiamate[1]!.idempotencyKey).toBe(p.chiamate[2]!.idempotencyKey);
  });

  test("se il limite non cede ci si ferma con motivo «ritmo», senza segnare la riga come fallita", async () => {
    const piano = nPiano(4);
    const o = orologio();
    const p = porta((d, n) => (n >= 2 ? { ok: false, error: ERRORE_LIMITE_RITMO } : bene(d)));
    const r = await eseguiPiano(piano, p, { ora: o.ora, attendi: o.attendi });
    expect(r).toMatchObject({ importate: 1, fallite: 0, interrotta: true, fermataPer: "ritmo" });
    expect(r.righe.filter((x) => x.esito === "saltata" && x.motivo === "interrotta")).toHaveLength(3);
  });

  test("lo stop dell'utente ferma le righe seguenti; riprendendo lo stesso file le righe già entrate sono replay", async () => {
    const piano = nPiano(5);
    const stop = new AbortController();
    const gia = new Set<string>();
    const p = porta((d, n) => {
      const replay = gia.has(d.idempotencyKey);
      gia.add(d.idempotencyKey);
      if (n === 2) stop.abort();
      return bene(d, replay);
    });
    const uno = await eseguiPiano(piano, p, { segnale: stop.signal });
    expect(uno).toMatchObject({ importate: 2, interrotta: true, fermataPer: "utente" });
    const due = await eseguiPiano(piano, p);
    expect(due).toMatchObject({ importate: 3, replay: 2, interrotta: false });
  });

  test("l'avanzamento riporta righe fatte e attesa", async () => {
    const piano = nPiano(26);
    const o = orologio();
    const visti: { fatte: number; attesa?: number }[] = [];
    await eseguiPiano(piano, porta((d) => bene(d)), {
      ora: o.ora,
      attendi: o.attendi,
      onAvanzamento: (a) => visti.push({ fatte: a.fatte, ...(a.attesaFinoA ? { attesa: a.attesaFinoA } : {}) }),
    });
    expect(visti.at(-1)).toEqual({ fatte: 26 });
    expect(visti.some((v) => v.attesa !== undefined)).toBe(true);
  });
});
