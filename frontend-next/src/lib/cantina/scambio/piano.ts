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
 *   - idempotenza: ogni riga ha una chiave derivata dal contenuto del file, dalla mappatura delle colonne, dal numero di
 *     riga e dalla riga così come è stata interpretata: rilanciare lo stesso file con la stessa mappatura restituisce le
 *     stesse bottiglie (`replay`) invece di crearne altre, mentre una mappatura diversa o una riga interpretata in modo
 *     diverso non può mai essere scambiata per la stessa scrittura (la porta risponderebbe «replay» a una riga cambiata);
 *   - ritmo: il database limita le scritture (30 ogni 60 secondi per utente). L'esecuzione si dà un ritmo più prudente,
 *     tratta un 429 come attesa e non come errore, si può fermare e si riprende rilanciando lo stesso file: i replay non
 *     consumano quota. Nessun aggiramento del limite;
 *   - nessun provider AI: tutto è deterministico.
 */

import { ERRORE_LIMITE_RITMO, type DatiNuoveBottiglie, type EsitoLotto, type Result } from "@/services/types";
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

/** La riga come l'ha interpretata il piano, in ordine fisso: due letture diverse della stessa riga non hanno la stessa impronta. */
export function improntaRiga(r: RigaNormalizzata): string {
  return improntaTesto(
    [r.produttore, r.nome, r.annata, r.regione, r.paese ?? "", r.tipo, r.formato, r.quantita, r.acquisitionCostCents ?? "", r.acquiredAt ?? ""].join(""),
  ).slice(0, 8);
}

/** `imp:<file+mappatura>:<riga>:<riga interpretata>`: 4+16+1+≤5+1+8 caratteri, nell'alfabeto che la porta accetta. */
export function chiaveRiga(impronta: string, numero: number, riga: RigaNormalizzata): string {
  return `imp:${impronta}:${numero}:${improntaRiga(riga)}`;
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

  // Il file e la mappatura insieme: lo stesso file letto con colonne abbinate in un altro modo è un'altra importazione.
  const improntaMappatura = Object.entries(mappatura)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join(",");
  const impronta = improntaTesto(lettura.righe.map((r) => r.join("\u001f")).join("\u001e") + "\u001d" + improntaMappatura);
  const oggi = opzioni.oggi ?? new Date();
  const viste = new Map<string, number>();
  const righe: RigaPiano[] = dati.map((cellule, i) => {
    const numero = i + 2;
    const esito = validaRiga(cellule, mappatura, oggi);
    if (!esito.ok) return { numero, stato: "da_correggere", problemi: esito.problemi, avvisi: [] };

    const id = chiaveIdentita(esito.riga);
    const prima = viste.get(id);
    const base = { numero, riga: esito.riga, problemi: [], avvisi: esito.avvisi, chiave: chiaveRiga(impronta, numero, esito.riga) };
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

/** Perché l'esecuzione si è fermata prima della fine: l'utente, troppi errori di fila, o il limite di ritmo che non cede. */
export type FermataPer = "utente" | "errori" | "ritmo";

export type Rapporto = {
  righe: EsitoRigaImportata[];
  /** Righe davvero aggiunte ora alla Cantina. Un replay NON è un'importazione: è una riga già entrata in precedenza. */
  importate: number;
  /** Righe già entrate con questo stesso file e questa stessa mappatura: nessuna bottiglia aggiunta. */
  replay: number;
  fallite: number;
  saltate: number;
  /** Bottiglie davvero aggiunte ora (i replay non contano). */
  bottiglie: number;
  interrotta: boolean;
  fermataPer?: FermataPer;
};

export type Avanzamento = {
  /** Righe scelte già trattate (importate, replay o fallite) su quelle scelte. */
  fatte: number;
  totali: number;
  importate: number;
  replay: number;
  fallite: number;
  /** Se l'esecuzione sta aspettando per rispettare il limite di ritmo, fino a quando (ms dall'epoca). */
  attesaFinoA?: number;
};

/** Dopo tre errori di fila ci si ferma: o il servizio non risponde o l'utente ha un limite, e insistere non aiuta. */
export const ERRORI_DI_FILA_MASSIMI = 3;

/**
 * Il database accetta 30 scritture ogni 60 secondi per utente. Il client ne fa al massimo 25 in qualsiasi finestra
 * scorrevole di 60 secondi (la finestra scorrevole è prudente anche se quella del database fosse fissa) e lascia un
 * margine: le altre scritture dello stesso utente, per esempio dal wizard, consumano la stessa quota.
 */
export const RITMO_IMPORTAZIONE = { scrittureMassime: 25, finestraMs: 60_000, margineMs: 1_500 } as const;
/** Quante volte, su una stessa riga, si aspetta e si riprova dopo un 429 prima di fermarsi con motivo «ritmo». */
export const TENTATIVI_RITMO_MASSIMI = 4;

/** Tempo di sola attesa per rispettare il ritmo, per dirlo all'utente prima di confermare. */
export function stimaAttesaMs(scritture: number): number {
  if (scritture <= RITMO_IMPORTAZIONE.scrittureMassime) return 0;
  const finestre = Math.ceil(scritture / RITMO_IMPORTAZIONE.scrittureMassime) - 1;
  return finestre * (RITMO_IMPORTAZIONE.finestraMs + RITMO_IMPORTAZIONE.margineMs);
}

export type OpzioniEsecuzione = {
  incluse?: ReadonlySet<number>;
  /** Ferma l'esecuzione: la riga in corso termina, le altre restano non importate e si riprende rilanciando lo stesso file. */
  segnale?: AbortSignal;
  onAvanzamento?: (a: Avanzamento) => void;
  /** Iniettabili per i test: l'orologio e l'attesa. L'attesa deve tornare subito se il segnale scatta. */
  ora?: () => number;
  attendi?: (ms: number, segnale?: AbortSignal) => Promise<void>;
};

export function attesaReale(ms: number, segnale?: AbortSignal): Promise<void> {
  return new Promise((risolvi) => {
    if (segnale?.aborted) return risolvi();
    const fine = () => {
      clearTimeout(t);
      segnale?.removeEventListener("abort", fine);
      risolvi();
    };
    const t = setTimeout(fine, ms);
    segnale?.addEventListener("abort", fine, { once: true });
  });
}

/**
 * Importa le righe scelte. Di default sono scelte le sole righe `pronta`: le altre (da correggere, doppioni nel file,
 * già in Cantina) restano fuori finché l'utente non le include esplicitamente tra `incluse` — e una riga
 * `da_correggere` non può mai essere inclusa.
 */
export async function eseguiPiano(piano: Piano, porta: PortaImportazione, opzioni: OpzioniEsecuzione = {}): Promise<Rapporto> {
  const ora = opzioni.ora ?? Date.now;
  const attendi = opzioni.attendi ?? attesaReale;
  const righe: EsitoRigaImportata[] = [];
  const scritture: number[] = []; // istanti delle scritture che hanno consumato quota (non replay)
  let erroriDiFila = 0;
  let fermataPer: FermataPer | undefined;

  const scelta = (r: RigaPiano) => (opzioni.incluse ? opzioni.incluse.has(r.numero) : r.stato === "pronta");
  const totali = piano.righe.filter((r) => r.stato !== "da_correggere" && r.riga && r.chiave && scelta(r)).length;
  let importate = 0;
  let replay = 0;
  let fallite = 0;
  const avanza = (attesaFinoA?: number) =>
    opzioni.onAvanzamento?.({ fatte: importate + replay + fallite, totali, importate, replay, fallite, ...(attesaFinoA ? { attesaFinoA } : {}) });

  /** Aspetta, se serve, che nella finestra scorrevole ci sia posto per un'altra scrittura. */
  async function rispettaRitmo(): Promise<void> {
    for (;;) {
      if (opzioni.segnale?.aborted) return;
      const t = ora();
      while (scritture.length > 0 && t - scritture[0]! >= RITMO_IMPORTAZIONE.finestraMs) scritture.shift();
      if (scritture.length < RITMO_IMPORTAZIONE.scrittureMassime) return;
      const attesa = scritture[0]! + RITMO_IMPORTAZIONE.finestraMs + RITMO_IMPORTAZIONE.margineMs - t;
      avanza(t + attesa);
      await attendi(attesa, opzioni.segnale);
    }
  }

  avanza();
  for (const r of piano.righe) {
    if (r.stato === "da_correggere" || !r.riga || !r.chiave) {
      righe.push({ numero: r.numero, esito: "saltata", motivo: "da_correggere" });
      continue;
    }
    if (!scelta(r)) {
      righe.push({ numero: r.numero, esito: "saltata", motivo: r.stato === "pronta" ? "non_scelta" : r.stato });
      continue;
    }
    if (!fermataPer && opzioni.segnale?.aborted) fermataPer = "utente";
    if (!fermataPer) {
      await rispettaRitmo();
      if (opzioni.segnale?.aborted) fermataPer = "utente";
    }
    if (fermataPer) {
      righe.push({ numero: r.numero, esito: "saltata", motivo: "interrotta" });
      continue;
    }

    const x = r.riga;
    const dati: DatiNuoveBottiglie = {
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
    };

    // Un 429 non è un errore della riga: si aspetta una finestra intera e si ripete la STESSA scrittura con la stessa
    // chiave (se la prima fosse arrivata, la risposta sarebbe un replay, mai un doppione).
    let esito = await porta.aggiungiBottiglie(dati);
    scritture.push(ora());
    for (let tentativo = 1; !esito.ok && esito.error === ERRORE_LIMITE_RITMO && tentativo <= TENTATIVI_RITMO_MASSIMI; tentativo += 1) {
      const attesa = RITMO_IMPORTAZIONE.finestraMs + RITMO_IMPORTAZIONE.margineMs;
      avanza(ora() + attesa);
      await attendi(attesa, opzioni.segnale);
      if (opzioni.segnale?.aborted) break;
      scritture.length = 0;
      esito = await porta.aggiungiBottiglie(dati);
      scritture.push(ora());
    }

    if (esito.ok) {
      erroriDiFila = 0;
      if (esito.data.replay) {
        // Il replay non ha consumato quota nel database: non la consuma nemmeno nel conto del client.
        scritture.pop();
        replay += 1;
      } else importate += 1;
      righe.push({
        numero: r.numero,
        esito: "importata",
        wineId: esito.data.wineId,
        quantita: esito.data.quantita,
        replay: esito.data.replay,
        ...(esito.data.geografia ? { geografia: esito.data.geografia } : {}),
      });
    } else if (esito.error === ERRORE_LIMITE_RITMO) {
      // Il limite non cede (altre schede aperte, altre importazioni): ci si ferma senza segnare la riga come fallita.
      scritture.pop();
      fermataPer = opzioni.segnale?.aborted ? "utente" : "ritmo";
      righe.push({ numero: r.numero, esito: "saltata", motivo: "interrotta" });
    } else {
      erroriDiFila += 1;
      fallite += 1;
      righe.push({ numero: r.numero, esito: "fallita", messaggio: esito.error });
      if (erroriDiFila >= ERRORI_DI_FILA_MASSIMI) fermataPer = "errori";
    }
    avanza();
  }

  const ok = righe.filter((r): r is Extract<EsitoRigaImportata, { esito: "importata" }> => r.esito === "importata");
  return {
    righe,
    importate: ok.filter((r) => !r.replay).length,
    replay: ok.filter((r) => r.replay).length,
    fallite: righe.filter((r) => r.esito === "fallita").length,
    saltate: righe.filter((r) => r.esito === "saltata").length,
    bottiglie: ok.filter((r) => !r.replay).reduce((s, r) => s + r.quantita, 0),
    interrotta: fermataPer !== undefined,
    ...(fermataPer ? { fermataPer } : {}),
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
