/**
 * CellarService reale su Supabase — Fase 6c-2.
 *
 * UNA BOTTIGLIA È UNA RIGA. Nei dati mock una `CellarBottle` porta un campo
 * `quantita` (2, 4, 3…) e un solo `storageLocationId`: una pila di quattro
 * Sassicaia sta in un foro solo. Nello schema reale `bottle_units` è per unità
 * e `cellar_slots` tiene una posizione per bottiglia, e nessun percorso di
 * codice ha mai creato una pila — il wizard di Fase 6b conia un'unità per
 * volta. Qui `quantita` vale quindi 1 per una bottiglia ancora chiusa e 0 per
 * una aperta o consumata: è la traduzione fedele dei comportamenti che nel mock
 * dipendevano da quel numero (il totale in cantina, il valore stimato, il
 * decremento all'apertura, la penalità nella ricerca per abbinamento), senza
 * introdurre un raggruppamento che il database non ha.
 *
 * IL PREZZO VIENE DALL'ANNUNCIO, non dal catalogo. In `wines` un prezzo non
 * esiste: appartiene a `listings`. Dalla 6d-2a una bottiglia privata o pubblica
 * può non avere annunci; in quel caso il valore resta zero invece di inventare
 * una stima.
 */

import { codiceErrore } from "@/lib/errore-per-log";
import type { SupabaseClient } from "@supabase/supabase-js";
import type {
  CellarBottle,
  StorageEnvironment,
  StorageModule,
  StorageSlot,
  WineVintageMeta,
} from "@/data/cellar";
import type { Wine } from "@/data/wines";
import {
  calcolaAnaliticaPortafoglio,
  type AnaliticaPortafoglio,
  type PortfolioAnaliticaRisposta,
} from "@/lib/cantina/portfolio";
import { rigaAMeta, type RigaMetaVino } from "@/services/wine-meta";
import { urlImmagine } from "@/services/listing-service";
import { STATI_BLOCCANTI_APERTURA } from "@/lib/cantina/apertura";
import { FORMATO_STANDARD, chiaveGruppo } from "@/lib/cantina/gruppo";
import { validaNotaPersonale, type NotaPersonaleVino } from "@/lib/cantina/note-personali";
import type {
  CellarService,
  DatiCantina,
  DatiNuovaBottiglia,
  DatiNuoveBottiglie,
  DatiNuovoAmbiente,
  EsitoLotto,
  OverrideFinestra,
  Result,
} from "@/services/types";
import { ERRORE_LIMITE_RITMO, ESITI_CONSENSO_CATALOGO, type EsitoConsensoCatalogo } from "./types";
import { statoGeografiaDichiarata } from "@/lib/geografia/dichiarata";

const IMMAGINE_ASSENTE = "/images/vinea-bottle-1.jpg";
export const BUCKET_CANTINA = "cantina";

const CANTINA_VUOTA: DatiCantina = {
  bottiglie: [],
  vini: [],
  metaPerVino: {},
  ambienti: [],
  moduli: [],
  notePerVino: {},
};

// -- Righe come arrivano da PostgREST ---------------------------------------

type RigaModulo = {
  id: string;
  environment_id: string;
  etichetta: string;
  posizione_x: number;
  posizione_y: number;
  posizione_z: number;
  rotazione_y: number;
  righe: number;
  colonne: number;
  profondita: number;
};

type RigaAmbiente = {
  id: string;
  nome: string;
  forma: StorageEnvironment["shape"];
  tema: StorageEnvironment["theme"];
  materiale: StorageEnvironment["material"];
  illuminazione: StorageEnvironment["lighting"];
  larghezza_cm: number;
  altezza_cm: number;
  profondita_cm: number;
  cellar_modules: RigaModulo[] | null;
};

type RigaAnnuncio = {
  id: string;
  slug: string;
  stato: string;
  prezzo_cents: number;
  prezzo_mercato_cents: number | null;
  condizione: string;
  conservazione: string;
  storia: string;
  degustazione: string;
  immagini: string[] | null;
  tag: string[] | null;
  created_at: string;
};

type RigaSlot = { module_id: string; riga: number; colonna: number };

type RigaVinoCantina = RigaMetaVino & {
  produttore: string;
  nome: string;
  annata: number;
  /** NULL = non indicata (WI-EXECUTION-09): solo per le schede utente della Cantina personale. */
  regione: string | null;
  /** Codice ISO del paese di provenienza, o NULL se non indicato. */
  paese: string | null;
  denominazione: string;
  tipo: string;
  formato: string;
  provenienza: "staff" | "utente";
};

type RigaBottiglia = {
  id: string;
  stato: "chiusa" | "aperta" | "consumata";
  visibilita: "privata" | "cantina_pubblica";
  apertura_pianificata: string | null;
  note_personali: string;
  degustazione_nota: string;
  degustazione_at: string | null;
  prezzo_visibilita: CellarBottle["priceVisibility"];
  override_finestra_inizio: number | null;
  override_finestra_fine: number | null;
  override_apice_inizio: number | null;
  override_apice_fine: number | null;
  override_preferenza: "giovane" | "equilibrato" | "evoluto" | null;
  override_nota: string;
  ceduta_at: string | null;
  immagini: string[] | null;
  created_at: string;
  formato: string | null;
  lotto_id: string | null;
  acquisition_cost_cents: number | null;
  wines: RigaVinoCantina | RigaVinoCantina[] | null;
  cellar_slots: RigaSlot | RigaSlot[] | null;
  listings: RigaAnnuncio[] | null;
};

/** WI-005B: riga di `wine_personal_notes` con lo slug del vino (relazione verso `wines`). */
type RigaNotaPersonale = {
  abbinamenti: string[] | null;
  temperatura_servizio_c: number | null;
  decantazione_minuti: number | null;
  calice: string;
  annata_dichiarata: number | null;
  non_millesimato: boolean;
  denominazione_dichiarata: string;
  regione_dichiarata: string;
  osservazioni: string;
  updated_at: string;
  wines: { slug: string } | { slug: string }[] | null;
};

const COLONNE_NOTE = `
  abbinamenti, temperatura_servizio_c, decantazione_minuti, calice,
  annata_dichiarata, non_millesimato, denominazione_dichiarata,
  regione_dichiarata, osservazioni, updated_at,
  wines!inner ( slug )
`;

function rigaANota(riga: RigaNotaPersonale): NotaPersonaleVino {
  return {
    abbinamenti: riga.abbinamenti ?? [],
    temperaturaC: riga.temperatura_servizio_c,
    decantazioneMinuti: riga.decantazione_minuti,
    calice: riga.calice,
    annataDichiarata: riga.annata_dichiarata,
    nonMillesimato: riga.non_millesimato,
    denominazione: riga.denominazione_dichiarata,
    regione: riga.regione_dichiarata,
    osservazioni: riga.osservazioni,
    aggiornataAt: riga.updated_at,
  };
}

const COLONNE_AMBIENTI = `
  id, nome, forma, tema, materiale, illuminazione,
  larghezza_cm, altezza_cm, profondita_cm,
  cellar_modules (
    id, environment_id, etichetta,
    posizione_x, posizione_y, posizione_z, rotazione_y,
    righe, colonne, profondita
  )
`;

const COLONNE_BOTTIGLIE = `
  id, stato, visibilita, apertura_pianificata, note_personali, prezzo_visibilita,
  degustazione_nota, degustazione_at,
  override_finestra_inizio, override_finestra_fine,
  override_apice_inizio, override_apice_fine,
  override_preferenza, override_nota, ceduta_at, immagini, created_at,
  formato, lotto_id, acquisition_cost_cents,
  wines!inner (
    slug, produttore, nome, annata, regione, paese, denominazione, tipo, formato,
    provenienza,
    finestra_inizio, finestra_fine, apice_inizio, apice_fine,
    finestra_fonte, finestra_affidabilita, finestra_aggiornata_at,
    temperatura_servizio, decantazione_minuti, calice, occasione, abbinamenti
  ),
  cellar_slots ( module_id, riga, colonna ),
  listings ( id, slug, stato, prezzo_cents, prezzo_mercato_cents, condizione,
             conservazione, storia, degustazione, immagini, tag, created_at )
`;

/**
 * PostgREST restituisce un oggetto quando la relazione è uno-a-uno e un elenco
 * quando è uno-a-molti, e la distinzione dipende da come riconosce i vincoli.
 * `cellar_slots` ha un unico su `bottle_unit_id` e dovrebbe arrivare come
 * oggetto: normalizzare qui evita che un cambio di versione trasformi la
 * posizione delle bottiglie in `undefined` senza che nulla protesti.
 */
function primo<T>(valore: T | T[] | null | undefined): T | null {
  if (valore === null || valore === undefined) return null;
  return Array.isArray(valore) ? (valore[0] ?? null) : valore;
}

/**
 * L'annuncio che rappresenta la bottiglia: quello vivo se c'è, altrimenti il
 * più recente. Serve solo per prezzo, foto e collegamento alla scheda — lo
 * stato di vendita si calcola sull'insieme, non su questo.
 */
function annuncioRappresentativo(annunci: RigaAnnuncio[]): RigaAnnuncio | null {
  if (annunci.length === 0) return null;
  const vivo = annunci.find((a) => a.stato === "attivo" || a.stato === "riservato");
  if (vivo) return vivo;
  return [...annunci].sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
}

/**
 * `SaleStatus` resta derivato, come deciso in 6a: `in_vendita` e `venduta` non
 * sono colonne di `bottle_units`, sono fatti che vivono in `listings`.
 *
 * L'eccezione arriva con la 6d-1: `ceduta_at` dice che l'unità è uscita dal
 * possesso del proprietario, ed è il fatto autoritativo — un annuncio riscritto
 * o ritirato non la riporta indietro. Viene prima di tutto il resto.
 *
 * Ciò che si vede non cambia: `ceduta_at` la valorizza un trigger all'ingresso
 * dell'annuncio in `venduto`, cioè esattamente il caso che già restituiva
 * "venduta". Togliere le bottiglie cedute dai totali di cantina è un'altra cosa,
 * e appartiene al trasferimento di proprietà al compratore — debito dichiarato,
 * non lavoro di questa fase.
 */
function statoDiVendita(
  annunci: RigaAnnuncio[],
  visibilita: RigaBottiglia["visibilita"],
  cedutaAt: string | null,
): CellarBottle["saleStatus"] {
  if (cedutaAt !== null) return "venduta";
  if (annunci.some((a) => a.stato === "attivo" || a.stato === "riservato")) return "in_vendita";
  if (annunci.some((a) => a.stato === "venduto")) return "venduta";
  return visibilita === "cantina_pubblica" ? "cantina_pubblica" : "privata";
}

/**
 * Id di posizione nella forma usata dai dati mock (`<modulo>-r<riga>c<colonna>`).
 * `Cellar3D` e la finestra "Sposta" confrontano `CellarBottle.storageLocationId`
 * con `StorageSlot.id`: mantenere la stessa forma è ciò che permette di
 * collegare il componente esistente senza toccarlo.
 */
export function idPosizione(moduleId: string, riga: number, colonna: number): string {
  return `${moduleId}-r${riga}c${colonna}`;
}

/** Scompone l'id di posizione. Ritorna null se non ha quella forma. */
export function leggiPosizione(
  slotId: string,
): { moduleId: string; riga: number; colonna: number } | null {
  const m = /^(.*)-r(\d+)c(\d+)$/.exec(slotId);
  if (!m) return null;
  return { moduleId: m[1], riga: Number(m[2]), colonna: Number(m[3]) };
}

/** Riga di `cantina_unita_annunci()`: una bottiglia in un annuncio. */
type RigaUnitaAnnuncio = {
  bottle_unit_id: string;
  listing_id: string;
  listing_slug: string;
  listing_stato: string;
  stato: "in_vendita" | "riservata" | "venduta";
};

function rigaABottiglia(
  riga: RigaBottiglia,
  slugVino: string,
  chiave: string,
  unitaAnnuncio?: RigaUnitaAnnuncio,
): CellarBottle {
  const slot = primo(riga.cellar_slots);
  const annunci = riga.listings ?? [];
  const bloccante =
    annuncioCheBlocca(annunci) ??
    (unitaAnnuncio &&
    unitaAnnuncio.stato !== "venduta" &&
    (STATI_BLOCCANTI_APERTURA as readonly string[]).includes(unitaAnnuncio.listing_stato)
      ? { id: unitaAnnuncio.listing_id, stato: unitaAnnuncio.listing_stato }
      : null);

  const override: CellarBottle["override"] = {
    drinkWindowStart: riga.override_finestra_inizio ?? undefined,
    drinkWindowEnd: riga.override_finestra_fine ?? undefined,
    peakStart: riga.override_apice_inizio ?? undefined,
    peakEnd: riga.override_apice_fine ?? undefined,
    preferenza: riga.override_preferenza ?? undefined,
    nota: riga.override_nota || undefined,
  };
  const haOverride = Object.values(override).some((v) => v !== undefined);

  const bottiglia: CellarBottle = {
    bottleId: riga.id,
    wineVintageId: chiave,
    wineSlug: slugVino,
    formato: riga.formato ?? FORMATO_STANDARD,
    lottoId: riga.lotto_id ?? undefined,
    statoAnnuncio: unitaAnnuncio?.stato,
    acquisitionCostCents: riga.acquisition_cost_cents,
    // Chiusa = 1, aperta o consumata = 0. Vedi l'intestazione del file.
    quantita: riga.stato === "chiusa" ? 1 : 0,
    // Lo stato per esteso, accanto alla sua compressione e non al posto suo:
    // `quantita` è letto da mezza Cantina e restringerlo ora sarebbe un lavoro
    // che nessuno ha chiesto. Chi deve distinguere `aperta` da `consumata` —
    // il badge della scheda — legge questo.
    stato: riga.stato,
    plannedOpenDate: riga.apertura_pianificata ?? undefined,
    override: haOverride ? override : undefined,
    saleStatus: statoDiVendita(annunci, riga.visibilita, riga.ceduta_at),
    // La colonna com'è, accanto alla sua derivazione e non al posto suo:
    // `saleStatus` risponde «in_vendita» e si ferma lì, mentre l'interruttore
    // «Mostra nel mio profilo» deve sapere che cosa c'è scritto davvero.
    visibilitaCantina: riga.visibilita,
    priceVisibility: riga.prezzo_visibilita,
    storageLocationId: slot ? idPosizione(slot.module_id, slot.riga, slot.colonna) : undefined,
    personalNotes: riga.note_personali || undefined,
    // Distinta da `personalNotes`, e la distinzione è il punto della migrazione
    // 20260819120000: fino a quel file `bottiglia_apri` scriveva la nota di
    // degustazione *dentro* `note_personali`, cancellando quello che c'era. Chi
    // legge il commento da `personalNotes` sta leggendo la conseguenza di quel
    // difetto, non il commento.
    degustazioneNota: riga.degustazione_nota || undefined,
    degustazioneAt: riga.degustazione_at ?? undefined,
    annuncioBloccante: bloccante ?? undefined,
  };
  // VP-C: una bottiglia offerta da un annuncio di più bottiglie non è sempre
  // la sua rappresentativa, quindi l'innesto `listings` non la vede. La porta
  // `cantina_unita_annunci` sì, e vale sulla derivazione per riga.
  if (unitaAnnuncio && bottiglia.saleStatus !== "venduta") {
    bottiglia.saleStatus = unitaAnnuncio.stato === "venduta" ? "venduta" : "in_vendita";
  }
  return bottiglia;
}

/**
 * L'annuncio che `bottiglia_apri` conterebbe come ostacolo, se ce n'è uno.
 *
 * Distinto da `annuncioRappresentativo`, che sceglie il più vivo o il più
 * recente per mostrarne prezzo e foto: qui interessa solo se esiste una riga in
 * uno dei cinque stati che fanno fallire l'apertura. L'indice
 * `listings_un_solo_annuncio_non_terminale` garantisce che non ce ne sia più di
 * uno, quindi il primo trovato è *il* bloccante e non uno a caso.
 */
function annuncioCheBlocca(annunci: RigaAnnuncio[]): { id: string; stato: string } | null {
  const bloccante = annunci.find((a) =>
    (STATI_BLOCCANTI_APERTURA as readonly string[]).includes(a.stato),
  );
  return bloccante ? { id: bloccante.id, stato: bloccante.stato } : null;
}

type Venditore = Wine["venditore"];

function rigaAVino(
  vino: RigaVinoCantina,
  annuncio: RigaAnnuncio | null,
  venditore: Venditore,
  disponibili: number,
  immaginiCantina: string[],
  formato: string,
  chiave: string,
): Wine {
  const immagini =
    annuncio?.immagini && annuncio.immagini.length > 0
      ? annuncio.immagini.map(urlImmagine)
      : immaginiCantina.length > 0
        ? immaginiCantina
        : [IMMAGINE_ASSENTE];

  return {
    // Senza annuncio l'id resta quello del vino, ma detailHref è null: una
    // bottiglia privata non deve produrre un collegamento /annuncio inesistente.
    id: annuncio?.slug ?? chiave,
    detailHref: annuncio ? `/annuncio/${annuncio.slug}` : null,
    wineSlug: vino.slug,
    gruppoCantina: chiave,
    catalogSource: vino.provenienza,
    produttore: vino.produttore,
    nome: vino.nome,
    annata: vino.annata,
    // Una stringa vuota, mai null: la Cantina e letta da ricerca locale, schede e riepiloghi che promettono una stringa.
    regione: vino.regione ?? "",
    ...(vino.paese ? { paese: vino.paese } : {}),
    denominazione: vino.denominazione,
    tipo: vino.tipo as Wine["tipo"],
    formato,
    prezzo: annuncio ? annuncio.prezzo_cents / 100 : 0,
    prezzoMercato:
      annuncio?.prezzo_mercato_cents == null ? undefined : annuncio.prezzo_mercato_cents / 100,
    condizione: (annuncio?.condizione ?? "Ottimo") as Wine["condizione"],
    conservazione: annuncio?.conservazione ?? "",
    venditore,
    immagini,
    storia: annuncio?.storia ?? "",
    degustazione: annuncio?.degustazione ?? "",
    disponibili,
    tag: annuncio?.tag ?? [],
    createdAt: annuncio?.created_at ?? "",
  };
}

function rigaAAmbiente(riga: RigaAmbiente): StorageEnvironment {
  return {
    id: riga.id,
    name: riga.nome,
    shape: riga.forma,
    theme: riga.tema,
    material: riga.materiale,
    lighting: riga.illuminazione,
    // Lo schema misura in centimetri interi, la scena 3D in metri.
    dimensions: {
      width: riga.larghezza_cm / 100,
      height: riga.altezza_cm / 100,
      depth: riga.profondita_cm / 100,
    },
  };
}

function rigaAModulo(riga: RigaModulo): StorageModule {
  return {
    id: riga.id,
    environmentId: riga.environment_id,
    label: riga.etichetta,
    position: [Number(riga.posizione_x), Number(riga.posizione_y), Number(riga.posizione_z)],
    rotationY: Number(riga.rotazione_y),
    rows: riga.righe,
    columns: riga.colonne,
    depth: riga.profondita,
  };
}

/**
 * Le posizioni libere non hanno riga in `cellar_slots` (scelta di 6c-1): si
 * ricavano dalla geometria del modulo. Questa è la gemella di `makeSlots()` +
 * `slotsWithBottles()` di src/data/cellar.ts, che lavorano invece sui moduli
 * mock costanti.
 */
export function slotsDaModuli(
  moduli: StorageModule[],
  bottiglie: CellarBottle[],
): StorageSlot[] {
  const occupanti = new Map<string, string>();
  for (const b of bottiglie) {
    if (b.storageLocationId) occupanti.set(b.storageLocationId, b.bottleId);
  }

  const out: StorageSlot[] = [];
  for (const m of moduli) {
    for (let r = 0; r < m.rows; r++) {
      for (let c = 0; c < m.columns; c++) {
        const id = idPosizione(m.id, r, c);
        const bottleId = occupanti.get(id);
        out.push({
          id,
          moduleId: m.id,
          row: r,
          column: c,
          bottleId,
          status: bottleId ? "occupato" : "libero",
        });
      }
    }
  }
  return out;
}

// -- Errori ------------------------------------------------------------------

function segnalaErrore(operazione: string, errore: unknown): void {
  console.error(`[CellarService] ${operazione} fallita:`, codiceErrore(errore));
}

/** Stessa regola di ListingService: all'utente solo i messaggi scritti da noi.
 *  42501 (insufficient_privilege) NON è incluso: i messaggi del database
 *  su permessi non vanno esposti all'utente, va mediato a errore generico. */
const CODICI_LEGGIBILI = new Set(["P0001"]);
const ERRORE_GENERICO = "Non è stato possibile completare l'operazione. Riprova.";

type ErrorePostgrest = { code?: string; message?: string };

function messaggioPerUtente(operazione: string, errore: ErrorePostgrest): string {
  segnalaErrore(operazione, errore);
  if (errore.code && CODICI_LEGGIBILI.has(errore.code) && errore.message) return errore.message;
  return ERRORE_GENERICO;
}

/** Un solo testo per ogni modo in cui l'analitica può non esserci: all'utente
 *  interessa che il dato manchi, non quale passaggio è mancato. */
const ERRORE_ANALITICA = "Analitica non disponibile al momento.";

/** I messaggi applicativi ammessi appartengono alla singola RPC, non al solo
 *  codice P0001. Questa RPC oggi non ne emette: l'allowlist resta vuota. */
const MESSAGGI_ANALITICA_LEGGIBILI = new Set<string>();

function messaggioAnaliticaPerUtente(errore: ErrorePostgrest): string {
  segnalaErrore("analitica", errore);
  if (
    errore.code === "P0001" &&
    errore.message &&
    MESSAGGI_ANALITICA_LEGGIBILI.has(errore.message)
  ) {
    return errore.message;
  }
  return ERRORE_ANALITICA;
}

/** La RPC promette `generatoAt`, `posizioni` e `storico`: se non li mantiene, il
 *  modulo puro non deve nemmeno essere chiamato. */
function formaAnaliticaValida(data: unknown): data is PortfolioAnaliticaRisposta {
  if (data === null || typeof data !== "object") return false;
  const payload = data as Record<string, unknown>;
  return (
    typeof payload.generatoAt === "string" &&
    Array.isArray(payload.posizioni) &&
    Array.isArray(payload.storico)
  );
}

/**
 * La preferenza «il valore compare nella mia Cantina pubblica».
 *
 * Le RPC alzano `42501` per un chiamante non autenticato o un profilo rimosso e
 * `22004` per una preferenza nulla. Nessuno di quei messaggi arriva all'utente:
 * `CODICI_LEGGIBILI` ammette il solo `P0001`, e un «Autenticazione richiesta.»
 * stampato in interfaccia direbbe a chi guarda quale ramo del database ha
 * parlato. Il dettaglio resta nei log.
 */
const ERRORE_VALORE_PUBBLICO_LETTURA = "Non è stato possibile leggere questa preferenza.";
const ERRORE_VALORE_PUBBLICO_SCRITTURA =
  "Non è stato possibile salvare questa preferenza. Riprova.";

const NESSUN_CLIENT: Result<never> = {
  ok: false,
  error: "Connessione a Supabase non configurata.",
};

async function scrittura(
  operazione: string,
  esegui: () => Promise<{ error: ErrorePostgrest | null }>,
): Promise<Result<void>> {
  const { error } = await esegui();
  if (error) return { ok: false, error: messaggioPerUtente(operazione, error) };
  return { ok: true, data: undefined };
}

// -- Servizio ----------------------------------------------------------------

export function createCellarService(client: SupabaseClient | null): CellarService {
  async function venditoreCorrente(): Promise<Venditore> {
    const vuoto: Venditore = {
      nome: "",
      citta: "",
      rating: 0,
      valutazioni: 0,
      verificato: false,
      avatar: "",
    };
    if (!client) return vuoto;

    const { data: sessione } = await client.auth.getUser();
    const uid = sessione.user?.id;
    if (!uid) return vuoto;

    const { data, error } = await client
      .from("profiles")
      .select("username, citta, avatar_url")
      .eq("id", uid)
      .maybeSingle();

    if (error || !data) {
      if (error) segnalaErrore("profilo", error);
      return vuoto;
    }

    // `rating` e `valutazioni` restano a zero per la ragione dichiarata in 6a:
    // nascono dagli ordini, dominio non ancora migrato.
    //
    // `verificato` resta `false` per la stessa ragione di
    // `rigaProprietarioAWine`: è la propria cantina, non il catalogo. Questa
    // lettura non passa da `public_listings` e la certificazione non è
    // raggiungibile da altrove — `profile_certifications` non ha privilegi
    // client. Il proprio stato di verifica si legge in /account, dove ha un
    // senso, e non da un `Venditore` che serve a comporre un'anteprima.
    return {
      ...vuoto,
      nome: data.username as string,
      citta: data.citta as string,
      avatar: data.avatar_url as string,
    };
  }

  /**
   * Le proprie bottiglie offerte, prenotate o vendute da un annuncio (VP-C).
   * Se la lettura non riesce la Cantina si mostra lo stesso, con lo stato
   * derivato dall'annuncio rappresentativo: l'apertura di una bottiglia in
   * vendita la rifiuta comunque il database.
   */
  async function leggiUnitaAnnunci(): Promise<Map<string, RigaUnitaAnnuncio>> {
    const mappa = new Map<string, RigaUnitaAnnuncio>();
    if (!client) return mappa;
    try {
      const { data, error } = await client.rpc("cantina_unita_annunci");
      if (error) {
        segnalaErrore("unità in vendita", error);
        return mappa;
      }
      for (const r of (data as RigaUnitaAnnuncio[] | null) ?? []) {
        const gia = mappa.get(r.bottle_unit_id);
        // Una vendita conclusa vince su tutto; una in corso su nulla.
        if (!gia || r.stato === "venduta" || gia.stato === "in_vendita") {
          mappa.set(r.bottle_unit_id, r);
        }
      }
    } catch (errore) {
      segnalaErrore("unità in vendita", errore);
    }
    return mappa;
  }

  return {
    async carica(): Promise<DatiCantina> {
      if (!client) return CANTINA_VUOTA;

      const [ambientiRes, bottiglieRes, venditore, unitaAnnunci, noteRes] = await Promise.all([
        client.from("cellar_environments").select(COLONNE_AMBIENTI).order("created_at"),
        client
          .from("bottle_units")
          .select(COLONNE_BOTTIGLIE)
          .is("deleted_at", null)
          // VP-C: la Cantina è il patrimonio personale. Le scorte commerciali
          // di un Partner sono dello stesso titolare ma non sono sue bottiglie.
          .eq("inventario", "personale")
          .order("created_at"),
        venditoreCorrente(),
        leggiUnitaAnnunci(),
        // WI-005B: la RLS limita la lettura alle sole righe del proprietario; un errore non
        // deve nascondere le bottiglie (le note restano allora vuote).
        client.from("wine_personal_notes").select(COLONNE_NOTE),
      ]);

      if (noteRes.error) segnalaErrore("note personali", noteRes.error);
      const notePerVino: Record<string, NotaPersonaleVino> = {};
      for (const r of (noteRes.data ?? []) as unknown as RigaNotaPersonale[]) {
        const vinoNota = primo(r.wines);
        if (vinoNota) notePerVino[vinoNota.slug] = rigaANota(r);
      }

      if (ambientiRes.error) segnalaErrore("ambienti", ambientiRes.error);
      if (bottiglieRes.error) segnalaErrore("bottiglie", bottiglieRes.error);

      const righeAmbienti = (ambientiRes.data ?? []) as unknown as RigaAmbiente[];
      const ambienti = righeAmbienti.map(rigaAAmbiente);
      const moduli = righeAmbienti.flatMap((a) => (a.cellar_modules ?? []).map(rigaAModulo));

      const righeBottiglie = (bottiglieRes.data ?? []) as unknown as RigaBottiglia[];
      const percorsiCantina = Array.from(
        new Set(righeBottiglie.flatMap((riga) => riga.immagini ?? [])),
      );
      const urlCantina = new Map<string, string>();
      if (percorsiCantina.length > 0) {
        const { data: firme, error: erroreFirme } = await client.storage
          .from(BUCKET_CANTINA)
          .createSignedUrls(percorsiCantina, 3600);
        if (erroreFirme) {
          segnalaErrore("foto cantina", erroreFirme);
        } else {
          for (const firma of firme ?? []) {
            if (firma.path && firma.signedUrl) urlCantina.set(firma.path, firma.signedUrl);
          }
        }
      }

      const bottiglie: CellarBottle[] = [];
      const metaPerVino: Record<string, WineVintageMeta> = {};
      // Un vino per scheda, come in frontend/: le viste a griglia ed elenco
      // mostrano vini, non unità. La prima bottiglia incontrata (ordine di
      // creazione) è quella che presta annuncio, prezzo e foto alla scheda.
      // Un gruppo per vino e formato (VP-C): la chiave del formato standard è
      // lo slug, quindi per ogni bottiglia esistente nulla cambia.
      const primoAnnuncioPerGruppo = new Map<string, RigaAnnuncio | null>();
      const primeImmaginiPerGruppo = new Map<string, string[]>();
      const gruppi = new Map<string, { vino: RigaVinoCantina; formato: string }>();
      const chiusePerGruppo = new Map<string, number>();

      for (const riga of righeBottiglie) {
        const vino = primo(riga.wines);
        if (!vino) continue;
        const formato = riga.formato ?? FORMATO_STANDARD;
        const chiave = chiaveGruppo(vino.slug, formato);

        bottiglie.push(rigaABottiglia(riga, vino.slug, chiave, unitaAnnunci.get(riga.id)));

        if (!gruppi.has(chiave)) {
          gruppi.set(chiave, { vino, formato });
          metaPerVino[chiave] = rigaAMeta(vino);
          metaPerVino[vino.slug] ??= metaPerVino[chiave];
        }
        // L'annuncio che presta prezzo e foto alla scheda: il primo trovato fra
        // le bottiglie del gruppo, non solo nella prima.
        if (!primoAnnuncioPerGruppo.get(chiave)) {
          primoAnnuncioPerGruppo.set(chiave, annuncioRappresentativo(riga.listings ?? []));
        }
        if ((primeImmaginiPerGruppo.get(chiave)?.length ?? 0) === 0) {
          primeImmaginiPerGruppo.set(
            chiave,
            (riga.immagini ?? [])
              .map((percorso) => urlCantina.get(percorso))
              .filter((url): url is string => Boolean(url)),
          );
        }
        chiusePerGruppo.set(
          chiave,
          (chiusePerGruppo.get(chiave) ?? 0) + (riga.stato === "chiusa" ? 1 : 0),
        );
      }

      const vini = Array.from(gruppi.entries()).map(([chiave, { vino, formato }]) =>
        rigaAVino(
          vino,
          primoAnnuncioPerGruppo.get(chiave) ?? null,
          venditore,
          chiusePerGruppo.get(chiave) ?? 0,
          primeImmaginiPerGruppo.get(chiave) ?? [],
          formato,
          chiave,
        ),
      );

      return { bottiglie, vini, metaPerVino, ambienti, moduli, notePerVino };
    },

    async aggiungiBottiglia(
      dati: DatiNuovaBottiglia,
    ): Promise<Result<{ bottleUnitId: string; wineId: string }>> {
      if (!client) return NESSUN_CLIENT;

      const { data, error } = await client.rpc("cellar_bottiglia_aggiungi", {
        p_produttore: dati.produttore,
        p_nome: dati.nome,
        p_annata: dati.annata,
        p_regione: dati.regione,
        p_tipo: dati.tipo,
        p_visibilita: dati.visibilita,
        p_immagini: dati.immagini,
        // Assenza e zero vanno inoltrati distinti: `null` resta «sconosciuto»,
        // non un default che il wizard abbia dimenticato di compilare.
        p_acquisition_cost_cents: dati.acquisitionCostCents ?? null,
        p_acquired_at: dati.acquiredAt ?? null,
        // WI-016: il parametro parte solo con il consenso.
        ...(dati.propostaCatalogo ? { p_catalogo_consenso: dati.propostaCatalogo } : {}),
      });

      if (error) return { ok: false, error: messaggioPerUtente("aggiungiBottiglia", error) };

      const riga = (
        data as { bottle_unit_id: string; wine_id: string }[] | null
      )?.[0];
      if (!riga) {
        segnalaErrore("aggiungiBottiglia", "RPC senza risultato");
        return { ok: false, error: ERRORE_GENERICO };
      }
      return {
        ok: true,
        data: { bottleUnitId: riga.bottle_unit_id, wineId: riga.wine_id },
      };
    },

    async aggiungiBottiglie(dati: DatiNuoveBottiglie): Promise<Result<EsitoLotto>> {
      if (!client) return NESSUN_CLIENT;

      const { data, error } = await client.rpc("cellar_bottiglie_aggiungi", {
        p_produttore: dati.produttore,
        p_nome: dati.nome,
        p_annata: dati.annata,
        p_regione: dati.regione,
        p_tipo: dati.tipo,
        p_formato: dati.formato,
        p_quantita: dati.quantita,
        p_idempotency_key: dati.idempotencyKey,
        p_visibilita: dati.visibilita,
        p_immagini: dati.immagini,
        p_acquisition_cost_cents: dati.acquisitionCostCents ?? null,
        p_acquired_at: dati.acquiredAt ?? null,
        ...(dati.propostaCatalogo ? { p_catalogo_consenso: dati.propostaCatalogo } : {}),
        // il codice viaggia solo con il consenso: senza proposta non ha alcun destinatario
        ...(dati.propostaCatalogo && dati.catalogoLwin7 ? { p_catalogo_lwin7: dati.catalogoLwin7 } : {}),
        // WI-EXECUTION-15: l'identità canonica per UUID (anche senza LWIN); come il codice, solo con il consenso
        ...(dati.propostaCatalogo && dati.catalogoVinoId ? { p_catalogo_vino_id: dati.catalogoVinoId } : {}),
        // WI-EXECUTION-09: solo quando ci sono. Un client già distribuito non li manda e la richiesta non cambia.
        ...(dati.paese ? { p_paese: dati.paese } : {}),
        ...(dati.regioneDichiarata ? { p_regione_dichiarata: dati.regioneDichiarata } : {}),
      });
      if (error) {
        // WI-EXECUTION-12 D: il limite di ritmo è un segnale da distinguere, non un errore generico.
        if ((error as ErrorePostgrest).code === "rate_limit_exceeded") return { ok: false, error: ERRORE_LIMITE_RITMO };
        return { ok: false, error: messaggioPerUtente("aggiungiBottiglie", error) };
      }

      const esito = data as Partial<EsitoLotto> | null;
      if (
        !esito ||
        typeof esito.lottoId !== "string" ||
        typeof esito.wineId !== "string" ||
        typeof esito.quantita !== "number" ||
        !Array.isArray(esito.bottleUnitIds) ||
        esito.bottleUnitIds.length !== esito.quantita
      ) {
        segnalaErrore("aggiungiBottiglie", "Payload RPC malformato");
        return { ok: false, error: ERRORE_GENERICO };
      }
      return {
        ok: true,
        data: {
          lottoId: esito.lottoId,
          wineId: esito.wineId,
          formato: String(esito.formato ?? dati.formato),
          quantita: esito.quantita,
          bottleUnitIds: esito.bottleUnitIds.map(String),
          replay: esito.replay === true,
          ...(ESITI_CONSENSO_CATALOGO.includes(esito.catalogo as EsitoConsensoCatalogo)
            ? { catalogo: esito.catalogo as EsitoConsensoCatalogo }
            : {}),
          ...(statoGeografiaDichiarata(esito) ? { geografia: statoGeografiaDichiarata(esito)! } : {}),
        },
      };
    },

    /**
     * Dalla 6d-1 aprire una bottiglia è una RPC e non più un UPDATE diretto.
     * La 6c-2 poteva permetterselo perché `stato` non aveva regole dietro; ora
     * ne ha una che un CHECK non sa esprimere — «non si apre una bottiglia con
     * un annuncio non terminale» guarda un'altra tabella — e la verifica
     * deve avvenire sotto lock di riga, o due sessioni concorrenti la
     * aggirerebbero. `stato` è quindi uscito dai GRANT di colonna: questo
     * `UPDATE` oggi verrebbe rifiutato da PostgreSQL prima ancora della RLS.
     *
     * Il messaggio di rifiuto arriva all'utente già scritto in italiano dalla
     * funzione SQL: `P0001` è fra i `CODICI_LEGGIBILI`, quindi «questa bottiglia
     * è in vendita: sospendi il suo annuncio prima di aprirla» passa da
     * `messaggioPerUtente` senza altro lavoro qui.
     */
    async apri(bottleUnitId: string, nota?: string): Promise<Result<void>> {
      if (!client) return NESSUN_CLIENT;

      return scrittura("apri", async () =>
        client.rpc("bottiglia_apri", {
          p_bottle_unit_id: bottleUnitId,
          p_nota: nota ?? null,
        }),
      );
    },

    async pianificaApertura(bottleUnitId: string, data: string): Promise<Result<void>> {
      if (!client) return NESSUN_CLIENT;
      return scrittura("pianificaApertura", async () =>
        client.from("bottle_units").update({ apertura_pianificata: data }).eq("id", bottleUnitId),
      );
    },

    /** Qui invece serve la funzione: la posizione va verificata contro la
     * geometria del modulo e la bottiglia contro il suo proprietario, e
     * `cellar_slots` non è scrivibile dal client (scelta di 6c-1). */
    async colloca(
      bottleUnitId: string,
      moduleId: string,
      riga: number,
      colonna: number,
    ): Promise<Result<void>> {
      if (!client) return NESSUN_CLIENT;
      return scrittura("colloca", async () =>
        client.rpc("cellar_posiziona", {
          p_bottle_unit_id: bottleUnitId,
          p_module_id: moduleId,
          p_riga: riga,
          p_colonna: colonna,
        }),
      );
    },

    async togliDallaPosizione(bottleUnitId: string): Promise<Result<void>> {
      if (!client) return NESSUN_CLIENT;
      return scrittura("togliDallaPosizione", async () =>
        client.rpc("cellar_togli_posizione", { p_bottle_unit_id: bottleUnitId }),
      );
    },

    async impostaVisibilitaPrezzo(
      bottleUnitIds: string[],
      visibilita: CellarBottle["priceVisibility"],
    ): Promise<Result<void>> {
      if (!client) return NESSUN_CLIENT;
      if (bottleUnitIds.length === 0) return { ok: true, data: undefined };

      return scrittura("impostaVisibilitaPrezzo", async () =>
        client
          .from("bottle_units")
          .update({ prezzo_visibilita: visibilita })
          .in("id", bottleUnitIds),
      );
    },

    /**
     * L'interruttore «Mostra nel mio profilo».
     *
     * NESSUNA RPC NUOVA, ed è una scelta. Il permesso esisteva già ed era già
     * quello giusto: `authenticated` ha su `bottle_units` un GRANT di **colonna**
     * `UPDATE (visibilita)` — concesso dalla 20260728193937, sopravvissuto alla
     * revoca di `stato` e `deleted_at` della 20260729230000 — e la policy
     * `bottle_units_update_own` restringe la scrittura alla propria riga non
     * eliminata e non ceduta. Aggiungere una funzione `SECURITY DEFINER` per lo
     * stesso gesto avrebbe creato una seconda porta da sorvegliare senza
     * togliere la prima. La migrazione 20260925140000 verifica quel GRANT
     * invece di rifarlo.
     *
     * Prende un elenco di unità come `impostaVisibilitaPrezzo` e per la stessa
     * ragione: l'interfaccia della Cantina indicizza per vino, la colonna sta
     * sull'unità.
     */
    async impostaVisibilitaCantina(
      bottleUnitIds: string[],
      visibilita: "privata" | "cantina_pubblica",
    ): Promise<Result<void>> {
      if (!client) return NESSUN_CLIENT;
      if (bottleUnitIds.length === 0) return { ok: true, data: undefined };

      return scrittura("impostaVisibilitaCantina", async () =>
        client.from("bottle_units").update({ visibilita }).in("id", bottleUnitIds),
      );
    },

    async salvaNotaVino(wineSlug: string, nota: NotaPersonaleVino): Promise<Result<void>> {
      if (!client) return NESSUN_CLIENT;
      // Stessa validazione del modulo: il database è la barriera, qui si evita il giro inutile.
      const verifica = validaNotaPersonale(nota);
      if (!verifica.ok) {
        return { ok: false, error: Object.values(verifica.errori)[0] ?? "Le informazioni non sono valide." };
      }
      const n = verifica.nota;
      return scrittura("salvaNotaVino", async () =>
        client.rpc("cellar_nota_vino_salva", {
          p_wine_slug: wineSlug,
          p_abbinamenti: n.abbinamenti,
          p_temperatura: n.temperaturaC,
          p_decantazione: n.decantazioneMinuti,
          p_calice: n.calice,
          p_annata: n.annataDichiarata,
          p_non_millesimato: n.nonMillesimato,
          p_denominazione: n.denominazione,
          p_regione: n.regione,
          p_osservazioni: n.osservazioni,
        }),
      );
    },

    async eliminaNotaVino(wineSlug: string): Promise<Result<void>> {
      if (!client) return NESSUN_CLIENT;
      return scrittura("eliminaNotaVino", async () =>
        client.rpc("cellar_nota_vino_elimina", { p_wine_slug: wineSlug }),
      );
    },

    async impostaOverrideFinestra(
      bottleUnitIds: string[],
      override: OverrideFinestra,
    ): Promise<Result<void>> {
      if (!client) return NESSUN_CLIENT;
      if (bottleUnitIds.length === 0) return { ok: true, data: undefined };

      return scrittura("impostaOverrideFinestra", async () =>
        client
          .from("bottle_units")
          .update({
            override_finestra_inizio: override.drinkWindowStart ?? null,
            override_finestra_fine: override.drinkWindowEnd ?? null,
            override_apice_inizio: override.peakStart ?? null,
            override_apice_fine: override.peakEnd ?? null,
            override_preferenza: override.preferenza ?? null,
            override_nota: override.nota ?? "",
          })
          .in("id", bottleUnitIds),
      );
    },

    /** Ambiente e primo modulo nascono nella stessa transazione SQL. */
    async creaAmbiente(dati: DatiNuovoAmbiente): Promise<Result<void>> {
      if (!client) return NESSUN_CLIENT;
      return scrittura("creaAmbiente", async () =>
        client.rpc("cellar_ambiente_crea", {
          p_nome: dati.nome,
          p_forma: dati.forma,
          p_tema: dati.tema,
          p_righe: dati.righe,
          p_colonne: dati.colonne,
        }),
      );
    },

    /**
     * L'analitica owner-only del portafoglio (D3-B).
     *
     * Legge la sola RPC: niente table reads, niente N+1, niente provider fetches.
     * Il modulo puro `@/lib/cantina/portfolio` calcola dal payload; qui si valida
     * la forma e si media l'errore.
     */
    async analitica(): Promise<Result<AnaliticaPortafoglio>> {
      if (!client) return NESSUN_CLIENT;

      const { data, error } = await client.rpc("cellar_portfolio_analitica");
      if (error) return { ok: false, error: messaggioAnaliticaPerUtente(error) };

      // La forma si controlla prima di calcolare: un payload inatteso deve
      // diventare un esito negativo dichiarato, non un'eccezione da intercettare
      // né una somma su dati che non sono quelli promessi.
      if (!formaAnaliticaValida(data)) {
        segnalaErrore("analitica", "Payload RPC malformato");
        return { ok: false, error: ERRORE_ANALITICA };
      }

      try {
        return { ok: true, data: calcolaAnaliticaPortafoglio(data) };
      } catch (errore) {
        segnalaErrore("analitica", errore);
        return { ok: false, error: ERRORE_ANALITICA };
      }
    },

    /**
     * Legge la preferenza del valore nella propria Cantina pubblica.
     *
     * UNA SOLA PORTA, e non è una tabella. La riga sta in
     * `private.cellar_public_settings`, che ha RLS senza policy e nessun
     * privilegio per `anon` e `authenticated`: un `from("cellar_public_settings")`
     * qui non funzionerebbe, e se un giorno funzionasse sarebbe il difetto.
     * `cantina_pubblica_valore_impostazione()` non prende parametri — non esiste
     * un argomento con cui chiedere la preferenza di qualcun altro.
     *
     * Il default non si indovina: `false` arriva dal database quando la riga non
     * c'è, e un valore che non sia un booleano è un guasto, non un `false`.
     */
    async leggiVisibilitaValorePubblico(): Promise<Result<boolean>> {
      if (!client) return NESSUN_CLIENT;

      const { data, error } = await client.rpc("cantina_pubblica_valore_impostazione");
      if (error) {
        segnalaErrore("leggiVisibilitaValorePubblico", error);
        return { ok: false, error: ERRORE_VALORE_PUBBLICO_LETTURA };
      }
      if (typeof data !== "boolean") {
        segnalaErrore("leggiVisibilitaValorePubblico", "Payload RPC malformato");
        return { ok: false, error: ERRORE_VALORE_PUBBLICO_LETTURA };
      }

      return { ok: true, data };
    },

    /**
     * Accende o spegne quella preferenza, e restituisce lo stato confermato.
     *
     * Restituisce il booleano invece di `void` perché lo stato dell'interruttore
     * deve venire dalla risposta e non dal gesto: aggiornarlo prima di sapere
     * come è andata mostrerebbe una Cantina pubblica diversa da quella vera.
     * L'RPC ritorna `p_visibile` dopo l'upsert; se torna qualcos'altro è un
     * errore, non un successo da cui dedurre un valore.
     *
     * NON TOCCA NESSUNA BOTTIGLIA. `bottle_units.visibilita` ha la sua porta
     * (`impostaVisibilitaCantina`) e resta com'è: qui si decide soltanto se il
     * valore delle unità **già** esposte viene mostrato.
     */
    async impostaVisibilitaValorePubblico(visibile: boolean): Promise<Result<boolean>> {
      if (!client) return NESSUN_CLIENT;

      const { data, error } = await client.rpc("cantina_pubblica_valore_imposta", {
        p_visibile: visibile,
      });
      if (error) {
        segnalaErrore("impostaVisibilitaValorePubblico", error);
        return { ok: false, error: ERRORE_VALORE_PUBBLICO_SCRITTURA };
      }
      if (typeof data !== "boolean") {
        segnalaErrore("impostaVisibilitaValorePubblico", "Payload RPC malformato");
        return { ok: false, error: ERRORE_VALORE_PUBBLICO_SCRITTURA };
      }

      return { ok: true, data };
    },
  };
}
