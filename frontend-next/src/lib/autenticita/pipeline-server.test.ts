/**
 * WI-020 — pratica → foto consensata → verifica → decodifica → OCR della STESSA foto → evidenze → revisione.
 * Decodifica (`sharp`) e OCR (tesseract.js, dati `ita`) sono veri; scarico e registrazione sono controllati.
 */
import { describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { ErroreOcr, type MotoreOcr } from "@/lib/vendi/foto-etichetta/ocr";
import {
  analizzaFotoPratica,
  IMPRONTE_FIXTURE_AUTORIZZATE,
  motoreOcrServer,
  type DipendenzeAnalisi,
  type FotoDaAnalizzare,
  type RegistrazioneEvidenza,
} from "./pipeline-server";

const cartella = join(import.meta.dir, "..", "vendi", "foto-etichetta", "__fixtures__");
const etichetta = readFileSync(join(cartella, "etichetta-di-prova.png"));
const senzaTesto = readFileSync(join(cartella, "immagine-senza-testo.png"));
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

const pratica = (byte: number, extra: Partial<FotoDaAnalizzare> = {}): FotoDaAnalizzare => ({
  sha256_consenso: sha(etichetta),
  foto_id: "f0000000-0000-4000-8000-000000000001",
  percorso: "a0000000-0000-4000-8000-000000000001/etichetta.png",
  byte,
  mime: "image/png",
  revisore: "admin:prova",
  dichiarato: { produttore: "Tenuta Borgo Antico", nome: "Rosso di Prova", annata: 2019 },
  annuncio: null,
  ...extra,
});

function banco(byte: Uint8Array | null, opzioni: { motore?: MotoreOcr; esito?: string } = {}) {
  const registrate: RegistrazioneEvidenza[] = [];
  let letture = 0;
  const vero = motoreOcrServer();
  const deps: DipendenzeAnalisi = {
    scarica: async () => byte,
    registra: async (r) => {
      registrate.push(r);
      return opzioni.esito ?? "registrata";
    },
    motore: opzioni.motore ?? {
      riconosci: (immagine, o) => {
        letture++;
        return vero.riconosci(immagine, o);
      },
    },
  };
  return { deps, registrate, letture: () => letture };
}

describe("fixture autorizzate", () => {
  it("l'elenco chiuso coincide con le due fixture versionate", () => {
    expect([...IMPRONTE_FIXTURE_AUTORIZZATE].sort()).toEqual([sha(etichetta), sha(senzaTesto)].sort());
  });
});

describe("analisi della foto di una pratica", () => {
  it("legge la stessa foto e registra evidenze coerenti, senza testo grezzo né verdetto", async () => {
    const b = banco(etichetta);
    const r = await analizzaFotoPratica(pratica(etichetta.length), b.deps);
    expect(r.stato).toBe("registrata");
    expect(b.registrate).toHaveLength(1);
    const reg = b.registrate[0]!;
    expect(reg.sha256).toBe(sha(etichetta));
    expect(reg.byte).toBe(etichetta.length);
    expect(reg.motore).toMatch(/^[a-z0-9][a-z0-9_.:-]{0,59}$/);
    expect(reg.esito).toMatchObject({
      autenticita: "non_determinabile",
      immagine: { formato: "png", larghezza: 900, altezza: 1200 },
      lettura: { produttore: "coerente", annata_letta: 2019 },
      annuncio: "assente",
      segnali: [],
      mancanti: [],
      revisione_specialistica: false,
    });
    expect(JSON.stringify(reg.esito).toLowerCase()).not.toContain("borgo antico");
    expect(JSON.stringify(reg.esito).length).toBeLessThan(4000);
  }, 120_000);

  it("annata dichiarata diversa e annuncio con un altro produttore diventano segnali da rivedere", async () => {
    const b = banco(etichetta);
    await analizzaFotoPratica(pratica(etichetta.length, {
      dichiarato: { produttore: "Tenuta Borgo Antico", nome: "Rosso di Prova", annata: 2018 },
      annuncio: { produttore: "Cantina Altrove", nome: "Rosso di Prova", annata: 2019 },
    }), b.deps);
    expect(b.registrate[0]!.esito).toMatchObject({
      autenticita: "non_determinabile",
      annuncio: "non_coerente",
      revisione_specialistica: true,
    });
    expect(b.registrate[0]!.esito.segnali).toEqual(["annata_non_coerente", "etichetta_non_coerente"]);
  }, 120_000);

  it("foto senza testo: informazioni mancanti, nessun segnale inventato", async () => {
    const b = banco(senzaTesto);
    await analizzaFotoPratica(pratica(senzaTesto.length, { sha256_consenso: sha(senzaTesto) }), b.deps);
    expect(b.registrate[0]!.esito.mancanti).toEqual(["produttore_non_letto", "annata_non_letta"]);
    expect(b.registrate[0]!.esito.lettura).toEqual(expect.objectContaining({ produttore: "non_letto", annata_letta: null }));
    expect(b.registrate[0]!.esito.segnali).not.toContain("produttore_non_coerente");
    expect(b.registrate[0]!.esito.revisione_specialistica).toBe(true);
  }, 120_000);

  it("una foto che non è una fixture autorizzata non viene letta né registrata", async () => {
    // stessa etichetta ricodificata: immagine valida, byte diversi
    const altra = await sharp(etichetta).jpeg({ quality: 90 }).toBuffer();
    const b = banco(altra);
    const r = await analizzaFotoPratica(pratica(altra.length, { mime: "image/jpeg", sha256_consenso: sha(altra) }), b.deps);
    expect(r).toEqual({ stato: "acquisizione_disattivata" });
    expect(b.letture()).toBe(0);
    expect(b.registrate).toHaveLength(0);
  });

  it("oggetto assente o di dimensione diversa da quella consensata: non più valida", async () => {
    for (const byte of [null, etichetta.subarray(0, etichetta.length - 1)]) {
      const b = banco(byte);
      expect(await analizzaFotoPratica(pratica(etichetta.length), b.deps)).toEqual({ stato: "non_piu_valida" });
      expect(b.registrate).toHaveLength(0);
    }
  });

  it("byte diversi dall'impronta consensata: non più valida, prima di OCR e registrazione", async () => {
    const b = banco(etichetta);
    expect(await analizzaFotoPratica(pratica(etichetta.length, { sha256_consenso: sha(senzaTesto) }), b.deps))
      .toEqual({ stato: "non_piu_valida" });
    expect(b.letture()).toBe(0);
    expect(b.registrate).toHaveLength(0);
  });

  it("tipo dichiarato diverso dal contenuto: rifiutato prima dell'OCR", async () => {
    const b = banco(etichetta);
    expect(await analizzaFotoPratica(pratica(etichetta.length, { mime: "image/jpeg" }), b.deps))
      .toEqual({ stato: "file_rifiutato", motivo: "contenuto_non_corrisponde" });
    expect(b.letture()).toBe(0);
  });

  it("OCR non disponibile: si può ripetere, nulla è registrato", async () => {
    const b = banco(etichetta, { motore: { riconosci: async () => { throw new ErroreOcr("scaduto"); } } });
    expect(await analizzaFotoPratica(pratica(etichetta.length), b.deps)).toEqual({ stato: "ocr_non_disponibile" });
    expect(b.registrate).toHaveLength(0);
  });

  it("consenso ritirato durante l'analisi: il database rifiuta e l'esito lo dice", async () => {
    const b = banco(etichetta, { esito: "non_piu_valida" });
    expect(await analizzaFotoPratica(pratica(etichetta.length), b.deps)).toEqual({ stato: "non_piu_valida" });
  }, 120_000);
});
