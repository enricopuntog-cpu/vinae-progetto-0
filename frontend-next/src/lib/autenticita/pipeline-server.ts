// WI-020 — analisi lato server della foto di una pratica di autenticità. Riusa il controllo strutturale e la misura di
// qualità (`immagini.ts`), la decodifica `sharp` già usata per le foto pubbliche, l'OCR locale WI-002 e l'estrazione
// dei campi. Produce segnali per una persona: l'autenticità resta «non determinabile».
//
// Si analizzano SOLO i byte appena scaricati dell'oggetto consensato (identità e versione le ricontrolla il database
// alla registrazione). Finché l'acquisizione di fotografie reali è spenta nel codice, passano esclusivamente le
// fixture versionate, riconosciute dall'impronta dei byte: nessuna variabile d'ambiente può allargare l'elenco.

import { createHash } from "node:crypto";
import { join } from "node:path";
import sharp from "sharp";
import { estraiCampiDaTestoOcr } from "@/lib/vendi/foto-etichetta/estrazione";
import { creaMotoreTesseract, type MotoreOcr } from "@/lib/vendi/foto-etichetta/ocr";
import { analizzaEvidenze, type SegnaleAutenticita } from "./analisi";
import {
  ACQUISIZIONE_IMMAGINI_REALI,
  ispezionaStrutturaImmagine,
  misuraQualita,
  type FormatoImmagine,
  type MotivoQualita,
  type MotivoRifiuto,
} from "./immagini";

/** `__fixtures__/etichetta-di-prova.png` e `immagine-senza-testo.png`: etichette sintetiche con nomi inventati. */
export const IMPRONTE_FIXTURE_AUTORIZZATE: ReadonlySet<string> = new Set([
  "8e7740e5ee33d44a52329fb8b2bd0cf25fdd80954a0ca2a46fc485e6937d1d12",
  "0fd0d54d671bf6670c6c7bd1fcebcb8793bf3526b36c043be12e19f6748c7400",
]);

export const MOTORE_EVIDENZE = "tesseract-7.0.0:ita:wi020.1";
const MAX_PIXEL = 40_000_000;
const LATO_MIN = 600;
const LATO_MISURA = 512;
const TIMEOUT_OCR_SERVER_MS = 20_000;

export type VinoDichiarato = { produttore: string; nome: string; annata: number | null };

/** Il riferimento che `azienda_admin_autenticita_foto` consegna al revisore. */
export type FotoDaAnalizzare = {
  foto_id: string;
  percorso: string;
  /** Impronta dei byte che il proprietario ha consensato: senza coincidenza non si legge e non si mostra nulla. */
  sha256_consenso: string;
  byte: number;
  mime: string;
  revisore: string;
  dichiarato: VinoDichiarato;
  annuncio: VinoDichiarato | null;
};

export type EsitoEvidenza = {
  autenticita: "non_determinabile";
  immagine: { formato: FormatoImmagine; larghezza: number; altezza: number };
  qualita: { sufficiente: boolean; motivi: (MotivoQualita | "risoluzione_bassa")[] };
  /** Mai il testo letto: solo se coincide con il dichiarato e l'annata, che è un numero. */
  lettura: { confidenza: number; produttore: "coerente" | "non_coerente" | "non_letto"; annata_letta: number | null };
  annuncio: "coerente" | "non_coerente" | "non_confrontabile" | "assente";
  segnali: SegnaleAutenticita[];
  mancanti: ("produttore_non_letto" | "annata_non_letta")[];
  revisione_specialistica: boolean;
};

export type RegistrazioneEvidenza = {
  foto_id: string;
  sha256: string;
  byte: number;
  motore: string;
  esito: EsitoEvidenza;
  revisore: string;
};

export type DipendenzeAnalisi = {
  scarica: (percorso: string) => Promise<Uint8Array | null>;
  /** Esito di `autenticita_evidenza_registra`; il database rifiuta se consenso o oggetto sono cambiati. */
  registra: (r: RegistrazioneEvidenza) => Promise<string>;
  motore: MotoreOcr;
};

export type RisultatoAnalisi =
  | { stato: "registrata" | "gia_registrata"; esito: EsitoEvidenza; sha256: string }
  | { stato: "non_piu_valida" | "acquisizione_disattivata" | "ocr_non_disponibile" | "registrazione_non_riuscita" }
  | { stato: "file_rifiutato"; motivo: MotivoRifiuto };

/** Il motore WI-002 con core e dati di lingua presi dai pacchetti installati: nessuna rete. */
export function motoreOcrServer(radice = process.cwd()): MotoreOcr {
  return creaMotoreTesseract({
    ambienteNode: true,
    timeoutMs: TIMEOUT_OCR_SERVER_MS,
    percorsi: {
      corePath: join(radice, "node_modules", "tesseract.js-core"),
      langPath: join(radice, "node_modules", "@tesseract.js-data", "ita", "4.0.0_best_int"),
    },
  });
}

async function decodifica(byte: Buffer, formato: FormatoImmagine) {
  const decoder = sharp(byte, { failOn: "warning", limitInputPixels: MAX_PIXEL });
  const info = await decoder.metadata();
  if (info.format !== formato || !info.width || !info.height || (info.pages ?? 1) !== 1) return null;
  const { data, info: ridotta } = await decoder
    .autoOrient()
    .greyscale()
    .resize({ width: LATO_MISURA, height: LATO_MISURA, fit: "inside", withoutEnlargement: true })
    .timeout({ seconds: 5 })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const grigi = new Uint8Array(ridotta.width * ridotta.height);
  for (let i = 0; i < grigi.length; i++) grigi[i] = data[i * ridotta.channels]!;
  return {
    larghezza: info.width,
    altezza: info.height,
    pixel: { larghezza: ridotta.width, altezza: ridotta.height, grigi },
  };
}

function confronta(dichiarato: VinoDichiarato, letto: { produttore: string; annata: number | null }) {
  return analizzaEvidenze({
    dichiarato: { produttore: dichiarato.produttore, annata: dichiarato.annata },
    etichetta: letto,
    documentoAcquisto: null,
    fotoNitida: null,
    condizioniDubbie: false,
  });
}

export type FotoVerificata =
  | { stato: "ok"; byte: Buffer; sha256: string; formato: FormatoImmagine }
  | { stato: "non_piu_valida" | "acquisizione_disattivata" }
  | { stato: "file_rifiutato"; motivo: MotivoRifiuto };

/**
 * L'unica porta dai byte dell'oggetto consensato al resto del server: dimensione, impronta consensata, elenco chiuso
 * delle fixture finché l'acquisizione reale è spenta e controllo strutturale. La usano la lettura e la visione.
 */
export async function scaricaFotoVerificata(
  foto: Pick<FotoDaAnalizzare, "percorso" | "byte" | "mime" | "sha256_consenso">,
  scarica: DipendenzeAnalisi["scarica"],
): Promise<FotoVerificata> {
  const scaricati = await scarica(foto.percorso);
  if (!scaricati || scaricati.length !== foto.byte) return { stato: "non_piu_valida" };
  const byte = Buffer.from(scaricati);
  const sha256 = createHash("sha256").update(byte).digest("hex");
  if (sha256 !== foto.sha256_consenso) return { stato: "non_piu_valida" };
  if (!ACQUISIZIONE_IMMAGINI_REALI && !IMPRONTE_FIXTURE_AUTORIZZATE.has(sha256)) {
    return { stato: "acquisizione_disattivata" };
  }
  const struttura = ispezionaStrutturaImmagine(byte, foto.mime);
  if (!struttura.ok) return { stato: "file_rifiutato", motivo: struttura.motivo };
  return { stato: "ok", byte, sha256, formato: struttura.formato };
}

const LATO_VISIONE = 1600;

/**
 * La copia che il revisore guarda: ridisegnata dai pixel, ridotta e senza metadati (EXIF, posizione, profili). Non è
 * il file originale e non lo sostituisce: l'impronta mostrata resta quella dell'originale consensato.
 */
export async function copiaPerRevisore(byte: Buffer, formato: FormatoImmagine): Promise<Buffer | null> {
  try {
    const decoder = sharp(byte, { failOn: "warning", limitInputPixels: MAX_PIXEL });
    const info = await decoder.metadata();
    if (info.format !== formato || (info.pages ?? 1) !== 1) return null;
    return await decoder
      .autoOrient()
      .resize({ width: LATO_VISIONE, height: LATO_VISIONE, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#ffffff" })
      .jpeg({ quality: 82 })
      .timeout({ seconds: 5 })
      .toBuffer();
  } catch {
    return null;
  }
}

export async function analizzaFotoPratica(foto: FotoDaAnalizzare, deps: DipendenzeAnalisi): Promise<RisultatoAnalisi> {
  const verificata = await scaricaFotoVerificata(foto, deps.scarica);
  if (verificata.stato !== "ok") return verificata;
  const { byte, sha256, formato } = verificata;
  let immagine: Awaited<ReturnType<typeof decodifica>>;
  try {
    immagine = await decodifica(byte, formato);
  } catch {
    immagine = null;
  }
  if (!immagine) return { stato: "file_rifiutato", motivo: "contenuto_non_corrisponde" };

  const misura = misuraQualita(immagine.pixel);
  const motivi: EsitoEvidenza["qualita"]["motivi"] = [...misura.motivi];
  if (Math.min(immagine.larghezza, immagine.altezza) < LATO_MIN) motivi.push("risoluzione_bassa");

  let testo: string;
  let confidenza: number;
  try {
    ({ testo, confidenza } = await deps.motore.riconosci(byte));
  } catch {
    return { stato: "ocr_non_disponibile" };
  }
  const campi = estraiCampiDaTestoOcr(testo);
  const letto = { produttore: campi.produttore ?? "", annata: campi.annata };
  const dichiarato = confronta(foto.dichiarato, letto);
  const annuncio = foto.annuncio ? confronta(foto.annuncio, letto) : null;

  const segnali = new Set<SegnaleAutenticita>(dichiarato.segnali);
  if (annuncio?.identificazione.esito === "non_coerente") segnali.add("etichetta_non_coerente");
  if (motivi.length > 0) segnali.add("qualita_foto_insufficiente");
  const mancanti: EsitoEvidenza["mancanti"] = [];
  if (!letto.produttore) mancanti.push("produttore_non_letto");
  if (letto.annata === null) mancanti.push("annata_non_letta");

  const esito: EsitoEvidenza = {
    autenticita: "non_determinabile",
    immagine: { formato, larghezza: immagine.larghezza, altezza: immagine.altezza },
    qualita: { sufficiente: motivi.length === 0, motivi },
    lettura: {
      confidenza: Math.round(Math.min(100, Math.max(0, confidenza))),
      produttore: !letto.produttore
        ? "non_letto"
        : dichiarato.segnali.includes("produttore_non_coerente")
          ? "non_coerente"
          : "coerente",
      annata_letta: letto.annata,
    },
    annuncio: !annuncio
      ? "assente"
      : annuncio.identificazione.esito === "non_verificata"
        ? "non_confrontabile"
        : annuncio.identificazione.esito,
    segnali: [...segnali],
    mancanti,
    revisione_specialistica: segnali.size > 0 || mancanti.length > 0,
  };

  let registrato: string;
  try {
    registrato = await deps.registra({
      foto_id: foto.foto_id, sha256, byte: byte.length, motore: MOTORE_EVIDENZE, esito, revisore: foto.revisore,
    });
  } catch {
    return { stato: "registrazione_non_riuscita" };
  }
  if (registrato === "registrata" || registrato === "gia_registrata") return { stato: registrato, esito, sha256 };
  return { stato: registrato === "non_piu_valida" ? "non_piu_valida" : "registrazione_non_riuscita" };
}
