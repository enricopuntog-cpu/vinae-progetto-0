/**
 * WI-EXECUTION-11 E — dal CSV al piano di importazione, e dal piano alla Cantina.
 *
 * Il piano è l'anteprima: ogni riga ha uno stato e nulla è scritto finché l'utente non conferma. L'esecuzione passa
 * SOLO dalla porta autorevole `aggiungiBottiglie` (`cellar_bottiglie_aggiungi`): identità, idempotenza e geografia
 * le decide il database, non questo file.
 *
 * Garanzie, tutte verificate dai test:
 *   - nessun annuncio, nessuna pubblicazione: la visibilità è sempre `privata`;
 *   - nessuna proposta al catalogo condiviso: `propostaCatalogo` non è mai inviato (nessun consenso implicito);
 *   - nessuna sovrascrittura né cancellazione: la porta aggiunge bottiglie, non ne modifica né ne toglie;
 *   - idempotenza: ogni riga ha una chiave derivata dal contenuto del file e dal numero di riga, quindi rilanciare lo
 *     stesso file restituisce le stesse bottiglie (`replay`) invece di crearne altre;
 *   - nessun provider AI: tutto è deterministico.
 */

import type { DatiNuoveBottiglie, EsitoLotto, Result } from "@/services/types";
import { LIMITI_FILE, leggiCsv } from "./csv";
import {
  colonneMancanti,
  normalizzaTesto,
  riconosciColonne,
  validaRiga,
  type Mappatura,
  type ProblemaRiga,
  type RigaNormalizzata,
} from "./colonne";

export type StatoRiga = "pronta" | "da_correggere" | "duplicata_nel_file" | "gia_in_cantina";

export type RigaPiano = {
  /** Numero di riga nel file, contando l'intestazione come 1: quello che l'utente vede in Excel. */
  numero: number;
  stato: StatoRiga;
  riga?: RigaNormalizzata;
  problemi: ProblemaRiga[];
  avvisi: ProblemaRiga[];
  /** Di quale riga precedente è copia, per `duplicata_nel_file`. */
  duplicataDi?: number;
  /** Chiave per la porta del database; presente solo se la riga è valida. */
  chiave?: string;
};

export type Piano = {
  impronta: string;
  delimitatore: string;
  intestazioni: string[];
  mappatura: Mappatura;
  righe: RigaPiano[];
  riepilogo: Record<StatoRiga, number> & { bottiglie: number };
};

export type ErrorePiano =
  | "vuoto" | "troppo_grande" | "troppe_righe" | "troppe_colonne" | "virgolette_non_chiuse"
  | "solo_intestazione" | "colonne_mancanti";

export type EsitoPiano =
  | { ok: true; piano: Piano }
  | { ok: false; errore: ErrorePiano; mancanti?: string[]; intestazioni?: string[] };

/** FNV-1a a 2×32 bit: non è crittografico e non deve esserlo, serve a far coincidere due letture dello stesso file. */
export function improntaTesto(testo: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ 0xdeadbeef;
  for (let i = 0; i < testo.length; i += 1) {
    const c = testo.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c, 0x85ebca6b) >>> 0;
  }
  return a.toString(16).padStart(8, "0") + b.toString(16).padStart(8, "0");
}

/** Identità approssimata per cercare doppioni: stesso produttore, vino, annata e formato, senza accenti né maiuscole. */
export function chiaveIdentita(r: Pick<RigaNormalizzata, "produttore" | "nome" | "annata" | "formato">): string {
  return [normalizzaTesto(r.produttore), normalizzaTesto(r.nome), String(r.annata), r.formato].join("|");
}

export function chiaveRiga(impronta: string, numero: number): string {
  return `imp:${impronta}:${numero}`;
}

export type OpzioniPiano = {
  /** Mappatura scelta a mano; se assente si riconosce dalle intestazioni. */
  mappatura?: Mappatura;
  /** Identità già presenti nella Cantina dell'utente (`chiaveIdentita`): è la ricerca di identità lato client. */
  giaInCantina?: ReadonlySet<string>;
  oggi?: Date;
};

export function costruisciPiano(testo: string, opzioni: OpzioniPiano = {}): EsitoPiano {
  const lettura = leggiCsv(testo);
  if (!lettura.ok) return { ok: false, errore: lettura.errore };
  if (lettura.righe.length < 2) return { ok: false, errore: "solo_intestazione" };

  const [intestazioni, ...dati] = lettura.righe as [string[], ...string[][]];
  const mappatura = opzioni.mappatura ?? riconosciColonne(intestazioni);
  const mancanti = colonneMancanti(mappatura);
  if (mancanti.length > 0) return { ok: false, errore: "colonne_mancanti", mancanti, intestazioni };

  const impronta = improntaTesto(lettura.righe.map((r) => r.join("\u001f")).join("\u001e"));
  const oggi = opzioni.oggi ?? new Date();
  const viste = new Map<string, number>();
  const righe: RigaPiano[] = dati.map((cellule, i) => {
    const numero = i + 2;
    const esito = validaRiga(cellule, mappatura, oggi);
    if (!esito.ok) return { numero, stato: "da_correggere", problemi: esito.problemi, avvisi: [] };

    const id = chiaveIdentita(esito.riga);
    const prima = viste.get(id);
    const base = { numero, riga: esito.riga, problemi: [], avvisi: esito.avvisi, chiave: chiaveRiga(impronta, numero) };
    if (prima !== undefined) return { ...base, stato: "duplicata_nel_file" as const, duplicataDi: prima };
    viste.set(id, numero);
    if (opzioni.giaInCantina?.has(id)) return { ...base, stato: "gia_in_cantina" as const };
    return { ...base, stato: "pronta" as const };
  });

  const riepilogo = { pronta: 0, da_correggere: 0, duplicata_nel_file: 0, gia_in_cantina: 0, bottiglie: 0 };
  for (const r of righe) {
    riepilogo[r.stato] += 1;
    if (r.stato === "pronta" && r.riga) riepilogo.bottiglie += r.riga.quantita;
  }
  return { ok: true, piano: { impronta, delimitatore: lettura.delimitatore, intestazioni, mappatura, righe, riepilogo } };
}

// ---------------------------------------------------------------------------------------------- esecuzione

export type PortaImportazione = {
  aggiungiBottiglie(dati: DatiNuoveBottiglie): Promise<Result<EsitoLotto>>;
};

export type EsitoRigaImportata =
  | { numero: number; esito: "importata"; wineId: string; quantita: number; replay: boolean; geografia?: EsitoLotto["geografia"] }
  | { numero: number; esito: "fallita"; messaggio: string }
  | { numero: number; esito: "saltata"; motivo: StatoRiga | "non_scelta" | "interrotta" };

export type Rapporto = {
  righe: EsitoRigaImportata[];
  importate: number;
  replay: number;
  fallite: number;
  saltate: number;
  bottiglie: number;
  interrotta: boolean;
};

/** Dopo tre errori di fila ci si ferma: o il servizio non risponde o l'utente ha un limite, e insistere non aiuta. */
export const ERRORI_DI_FILA_MASSIMI = 3;

/**
 * Importa le righe scelte. Di default sono scelte le sole righe `pronta`: le altre (da correggere, doppioni nel file,
 * già in Cantina) restano fuori finché l'utente non le include esplicitamente tra `incluse` — e una riga
 * `da_correggere` non può mai essere inclusa.
 */
export async function eseguiPiano(
  piano: Piano,
  porta: PortaImportazione,
  opzioni: { incluse?: ReadonlySet<number> } = {},
): Promise<Rapporto> {
  const righe: EsitoRigaImportata[] = [];
  let erroriDiFila = 0;
  let interrotta = false;

  for (const r of piano.righe) {
    const scelta = opzioni.incluse ? opzioni.incluse.has(r.numero) : r.stato === "pronta";
    if (r.stato === "da_correggere" || !r.riga || !r.chiave) {
      righe.push({ numero: r.numero, esito: "saltata", motivo: "da_correggere" });
      continue;
    }
    if (!scelta) {
      righe.push({ numero: r.numero, esito: "saltata", motivo: r.stato === "pronta" ? "non_scelta" : r.stato });
      continue;
    }
    if (interrotta) {
      righe.push({ numero: r.numero, esito: "saltata", motivo: "interrotta" });
      continue;
    }

    const x = r.riga;
    const esito = await porta.aggiungiBottiglie({
      produttore: x.produttore,
      nome: x.nome,
      annata: x.annata,
      regione: x.regione,
      tipo: x.tipo,
      formato: x.formato,
      quantita: x.quantita,
      idempotencyKey: r.chiave,
      // Una importazione non pubblica nulla: la Cantina pubblica resta una scelta fatta bottiglia per bottiglia.
      visibilita: "privata",
      immagini: [],
      acquisitionCostCents: x.acquisitionCostCents,
      acquiredAt: x.acquiredAt,
      ...(x.paese ? { paese: x.paese } : {}),
      // Nessun `propostaCatalogo`: il consenso al catalogo condiviso non si dà con un file.
    });
    if (esito.ok) {
      erroriDiFila = 0;
      righe.push({
        numero: r.numero,
        esito: "importata",
        wineId: esito.data.wineId,
        quantita: esito.data.quantita,
        replay: esito.data.replay,
        ...(esito.data.geografia ? { geografia: esito.data.geografia } : {}),
      });
    } else {
      erroriDiFila += 1;
      righe.push({ numero: r.numero, esito: "fallita", messaggio: esito.error });
      if (erroriDiFila >= ERRORI_DI_FILA_MASSIMI) interrotta = true;
    }
  }

  const ok = righe.filter((r): r is Extract<EsitoRigaImportata, { esito: "importata" }> => r.esito === "importata");
  return {
    righe,
    importate: ok.length,
    replay: ok.filter((r) => r.replay).length,
    fallite: righe.filter((r) => r.esito === "fallita").length,
    saltate: righe.filter((r) => r.esito === "saltata").length,
    bottiglie: ok.reduce((s, r) => s + r.quantita, 0),
    interrotta,
  };
}

/** Il rapporto come CSV, per l'utente che vuole correggere il file e riprovare. Le righe da correggere in testa. */
export function rapportoComeRighe(piano: Piano, rapporto: Rapporto): (string | number)[][] {
  const per = new Map(piano.righe.map((r) => [r.numero, r]));
  const intestazione = ["Riga", "Esito", "Dettaglio"];
  const corpo = rapporto.righe
    .filter((r) => r.esito !== "importata" || r.replay)
    .map((r) => {
      const p = per.get(r.numero);
      if (r.esito === "fallita") return [r.numero, "Non importata", r.messaggio];
      if (r.esito === "importata") return [r.numero, "Già presente (stessa importazione)", ""];
      const dettaglio = (p?.problemi ?? []).map((x) => x.messaggio).join(" ");
      return [r.numero, r.motivo === "da_correggere" ? "Da correggere" : `Saltata (${r.motivo})`, dettaglio];
    });
  return [intestazione, ...corpo];
}

export const LIMITE_RIGHE_PER_IMPORTAZIONE = LIMITI_FILE.righeDati;
