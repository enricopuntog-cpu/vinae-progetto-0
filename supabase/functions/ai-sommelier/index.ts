// Fase 10b — la chat Sommelier, con storico e streaming.
//
// Porta di `backend/ai_routes.py:47-108`. È l'unica delle tre function che
// **scrive** e l'unica che fa streaming, ed è per questo che sta da sola
// (decisione 7.6).
//
// ---------------------------------------------------------------------------
// IL VINCOLO CHE NON VA SCOPERTO IN PRODUZIONE
// ---------------------------------------------------------------------------
//
// Una Edge Function che inoltra uno stream **può essere troncata** quando il
// worker viene ritirato: Supabase lo documenta come scenario noto («SSE or AI
// streams end before completion»). Se la `Response` viene restituita e l'isolate
// non ha più lavoro registrato, la piattaforma può ritirarlo mentre i chunk
// stanno ancora arrivando dal fornitore.
//
// Il rimedio è tenere l'isolate vivo per tutta la durata dell'inoltro con
// `EdgeRuntime.waitUntil()` sulla `pipeTo`, restituendo il lato leggibile.
// Senza, lo stream si interrompe **in modo intermittente e a metà risposta**,
// che è la classe di difetto peggiore: non fallisce nei test e non fallisce
// sempre.
//
// La decisione 7.7 ci aggiunge la metà che manca: `EdgeRuntime.waitUntil()`
// riduce la probabilità, non la azzera, quindi **anche il client deve trattare
// un troncamento parziale come caso atteso**. Uno stream che finisce senza
// l'evento `done` non è un errore da mostrare: è una risposta parziale da
// tenere. Il contratto lato client è `SommelierEsito.troncato`
// (`frontend-next/src/services/types.ts`).
//
// Conseguenza sulla persistenza, che è dove il troncamento fa male davvero: si
// salva **solo a stream concluso e non vuoto**, come nel legacy
// (`backend/ai_routes.py:92-101`). Una risposta troncata a metà non entra nello
// storico, perché diventerebbe il contesto delle battute successive.
//
// WI-016 — VERIFICA PRIMA DELLA TRASMISSIONE. Dal fornitore la risposta arriva a
// pezzi, ma al client non ne esce nessuno finché non è arrivata TUTTA ed è
// passata dallo stesso rilevatore dei dati sensibili usato in ingresso. Una
// finestra scorrevole non basta: un segreto può essere spezzato su più pezzi e
// alcune forme (JWT, «password: …») non hanno una lunghezza massima prima di
// essere riconoscibili. La risposta è già limitata, quindi si tiene in memoria.
// Nell'attesa partono solo commenti SSE senza contenuto: tengono viva la
// connessione e fanno accorgere subito di un client che se n'è andato. Un
// guasto o un troncamento a metà non consegna testo non verificato.

import { rilevaDatiSensibili, rilevaIstruzioniSospette } from "../_shared/ai-sicurezza.ts";

/** Un dato del catalogo che somiglia a un recapito o a un'istruzione per il modello resta fuori dal contesto. */
const datoAmmesso = (testo: string): boolean =>
  rilevaDatiSensibili(testo) === null && !rilevaIstruzioniSospette(testo);
import { AiFormatError, attendiAi } from "../_shared/ai-provider.ts";
import {
  bloccoEconomicoCantina,
  bloccoEconomicoVino,
  LIMITI_ECONOMIA,
  PROMPT_ISTRUZIONI_ECONOMIA,
} from "../_shared/sommelier-economia-lettura.ts";
import {
  apriIngresso,
  apriPorta,
  chiamataGovernata,
  chiusa,
  creaClienteUtente,
  json,
  leggiCorpo,
  testo,
  registraConsuntivo,
  registraEsitoFornitore,
  segnalaSicurezza,
  type Ingresso,
} from "../_shared/ai-gate.ts";
import {
  costruisciContestoCantinaConVini,
  PROMPT_ISTRUZIONI_CATALOGO_CANTINA,
  serializzaCantinaConCatalogo,
  type ContestoCantina,
  costruisciContestoVino,
  costruisciPromptConContesto,
  LIMITI_CONTESTO,
  PROMPT_ISTRUZIONI_CONTESTO,
  pulisciRigaStorico,
  type RigaBottiglia,
  type RigaVino,
  serializzaContesto,
} from "../_shared/sommelier-contesto.ts";
import {
  candidatiDaRigheCanoniche,
  costruisciContestoRicerca,
  costruisciSchedaDocumentata,
  LIMITI_RICERCA,
  PROMPT_ISTRUZIONI_RICERCA,
  serializzaContestoRicerca,
  serializzaSchedaDocumentata,
} from "../_shared/sommelier-ricerca.ts";

// Identico a `SOMMELIER_SYSTEM` (`backend/ai_routes.py:18-23`). Le due
// istruzioni finali — non inventare produttori o annate, nessun consiglio
// medico, consumo responsabile — sono l'unico presidio degli invarianti AI
// scritti in `docs/SECURITY.md`, e non sono formule di cortesia.
const SYSTEM = "Sei Vinea Sommelier, un sommelier virtuale esperto che assiste appassionati " +
  "italiani nell'esplorazione del vino. Rispondi sempre in italiano con tono " +
  "cordiale, competente e sintetico (max 4 paragrafi brevi). Non inventare " +
  "produttori o annate. Non fornire consigli medici e ricorda il consumo responsabile.";

// `SOMMELIER_CONTEXT_MESSAGES`, `SOMMELIER_MAX_RESPONSE_CHARS`
// (`backend/.env.example:36-37`). Il tetto sui caratteri non è solo una difesa
// sul traffico: con la 7.2 = A è ciò che tiene la riga dentro il vincolo di
// lunghezza della colonna, quindi appartiene alla stessa migrazione.
const CONTESTO_MESSAGGI = 12;
const RISPOSTA_MAX_CHARS = 8000;
const MESSAGGIO_MAX_CHARS = 2000;

const SESSION_ID = /^[A-Za-z0-9_-]{4,64}$/;

// WI-016: quanto al massimo si può verificare per intero. Con il tetto di token
// in uscita non ci si avvicina; oltre non si trasmette nulla.
const RISPOSTA_VERIFICABILE_MAX_CHARS = 64_000;
const IN_VERIFICA = ": in verifica\n\n";
const RISPOSTA_BLOCCATA =
  "La risposta conteneva dati riservati ed è stata bloccata. Riformula la domanda.";

type RigaContesto = { ruolo: "utente" | "sommelier"; contenuto: string };

/**
 * Il prompt con il contesto, nella forma esatta del legacy
 * (`backend/ai_routes.py:57-68`): la conversazione precedente entra come testo
 * marcato «solo contesto», non come messaggi di ruolo. È una scelta del legacy
 * e viene trasportata, non migliorata: cambiarla cambierebbe le risposte, e
 * questa è una migrazione.
 */
export const costruisciPrompt = (contesto: RigaContesto[], messaggio: string): string => {
  if (contesto.length === 0) return messaggio;
  const trascritto = contesto
    .map((riga) => `${riga.ruolo === "utente" ? "Utente" : "Sommelier"}: ${riga.contenuto.trim()}`)
    .join("\n");
  return "Conversazione precedente (solo contesto, non ripetere):\n" +
    `${trascritto}\n\nNuovo messaggio dell'utente:\n${messaggio}`;
};

const sse = (payload: Record<string, unknown>): string =>
  `data: ${JSON.stringify(payload)}\n\n`;

// ---------------------------------------------------------------------------
// WI-004 — contesto verificato lato server
// ---------------------------------------------------------------------------
//
// Il corpo può portare `contesto`, e di quattro cose sole:
//   * assente → Sommelier generale, esattamente come prima (stesso prompt di
//     sistema, stesso prompt utente, nessuna lettura di dominio);
//   * `{ tipo: "vino", annuncio_id }` → la scheda del vino realmente consultato,
//     riletta qui dalla vista pubblica a colonne chiuse e dalla tabella dei vini;
//   * `{ tipo: "cantina", consenso: true }` → le bottiglie dell'utente del token;
//   * `{ tipo: "ricerca", produttore, nome, codice }` (WI-008) → i candidati del catalogo canonico per QUELLA ricerca esplicita,
//     letti dal server con `vini_canonici_cerca_servizio` (massimo 5, 3.500 caratteri). Il testo libero non viene analizzato per trovare vini.
//     Catalogo spento, vuoto o in errore → Sommelier generale, esattamente come prima (nessun 503, nessun contesto).
//
// Il browser non è un'autorità su nessuno dei due: non manda inventari, non
// sceglie il proprietario (qualunque `owner_id`, `user_id` o simile nel corpo è
// ignorato e il solo proprietario è `userId`, ricavato dal token da
// `apriPorta`), non fornisce attributi del vino. Il consenso vale per UNA
// richiesta: il client lo rimanda a ogni messaggio finché l'utente lo tiene
// attivo, e il server lo pretende ogni volta — non esiste uno stato «consenso»
// salvato che sopravviva a una conversazione, a un logout o a un cambio utente.
//
// La lettura della Cantina usa il client di servizio (non esiste una porta
// owner-scoped per questo, e una migrazione non è stata autorizzata): per questo
// il filtro `owner_id = userId` è esplicito, l'elenco colonne è chiuso e povero
// (niente note, costi, foto, posizioni, date) e i test provano l'isolamento fra
// utenti. Le stringhe del database entrano nel prompt solo come blocco dati
// ripulito e limitato (`_shared/sommelier-contesto.ts`), mai nel prompt di sistema.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// WI-EXECUTION-18 F — `economia` e `consenso_costo` sono SOLO richieste: il client non porta mai un valore, un prezzo, un costo
// o una stima. Il server legge i riferimenti dalle porte del database con l'identità dell'utente e li etichetta (economia-v1).
// Solo il booleano `true` accende; qualunque altro tipo è un contesto non valido.
type RichiestaContesto =
  | { tipo: "vino"; annuncioId: string; economia: boolean }
  | { tipo: "cantina"; economia: boolean; costo: boolean }
  | { tipo: "ricerca"; produttore: string; nome: string; codice: string | null };

type EsitoContesto =
  | { ok: true; richiesta: RichiestaContesto | null }
  | { ok: false; status: number; corpo: Record<string, unknown> };

const interruttore = (v: unknown): boolean | null => (v === undefined || v === null ? false : typeof v === "boolean" ? v : null);
const NON_VALIDO: EsitoContesto = { ok: false, status: 400, corpo: { error: "Contesto non valido." } };

const leggiRichiestaContesto = (grezzo: unknown): EsitoContesto => {
  if (grezzo === undefined || grezzo === null) return { ok: true, richiesta: null };
  if (typeof grezzo !== "object" || Array.isArray(grezzo)) {
    return { ok: false, status: 400, corpo: { error: "Contesto non valido." } };
  }
  const c = grezzo as Record<string, unknown>;
  if (c.tipo === "vino") {
    const economia = interruttore(c.economia);
    // il costo personale non esiste per il vino di un annuncio: chiederlo è un contesto non valido
    if (economia === null || (c.consenso_costo !== undefined && c.consenso_costo !== null)) return NON_VALIDO;
    return typeof c.annuncio_id === "string" && UUID.test(c.annuncio_id)
      ? { ok: true, richiesta: { tipo: "vino", annuncioId: c.annuncio_id.toLowerCase(), economia } }
      : NON_VALIDO;
  }
  if (c.tipo === "cantina") {
    // Solo il booleano `true`: «true», 1 e simili non sono un consenso.
    const economia = interruttore(c.economia);
    const costo = interruttore(c.consenso_costo);
    // il costo personale richiede il riferimento economico e il consenso alla Cantina: da solo non ha senso
    if (economia === null || costo === null || (costo && !economia)) return NON_VALIDO;
    return c.consenso === true
      ? { ok: true, richiesta: { tipo: "cantina", economia, costo } }
      : {
        ok: false,
        status: 400,
        corpo: { error: "Serve il tuo consenso esplicito per usare la tua Cantina.", code: "consenso_richiesto" },
      };
  }
  if (c.tipo === "ricerca") {
    // nessun dato economico per la ricerca nel catalogo canonico
    if ([c.economia, c.consenso_costo].some((v) => v !== undefined && v !== null)) return NON_VALIDO;
    const campo = (v: unknown): string | null =>
      v === undefined || v === null ? "" : typeof v === "string" && v.length <= 120 ? v.trim() : null;
    const produttore = campo(c.produttore);
    const nome = campo(c.nome);
    const codice = c.codice === undefined || c.codice === null ? "" : typeof c.codice === "string" ? c.codice.trim() : null;
    // WI-011: il codice di una scheda è il LWIN-7 oppure l'UUID del vino canonico (schede senza LWIN).
    if (produttore === null || nome === null || codice === null || (codice !== "" && !/^[0-9]{7}$/.test(codice) && !UUID.test(codice))) {
      return { ok: false, status: 400, corpo: { error: "Contesto non valido." } };
    }
    // Serve almeno un nome o un identificativo: una ricerca vuota non interroga il catalogo.
    if (nome === "" && codice === "") return { ok: false, status: 400, corpo: { error: "Contesto non valido." } };
    return { ok: true, richiesta: { tipo: "ricerca", produttore, nome, codice: codice || null } };
  }
  return { ok: false, status: 400, corpo: { error: "Contesto non valido." } };
};

// Solo ciò che il contesto usa davvero (niente `finestra_affidabilita`, `creato_da`, date).
const COLONNE_VINO = "slug, produttore, nome, annata, regione, denominazione, tipo, formato, provenienza, " +
  "finestra_inizio, finestra_fine, apice_inizio, apice_fine, finestra_fonte, " +
  "temperatura_servizio, decantazione_minuti, calice, occasione, abbinamenti";

// Elenco chiuso. Assenti di proposito: id, owner_id, note_personali,
// override_nota, degustazione_nota, acquisition_cost_cents (salvo consenso_costo, sotto), immagini, posizione
// (cellar_slots), prezzi, date, collegamenti a annunci e ordini.
// `wine_id` serve solo alla lettura dal catalogo lato server: non entra nel blocco inviato al fornitore.
const COLONNE_BOTTIGLIA = "wine_id, stato, formato, ceduta_at, override_finestra_inizio, override_finestra_fine, " +
  `override_apice_inizio, override_apice_fine, override_preferenza, wines!inner(${COLONNE_VINO})`;

// WI-EXECUTION-18 F: `acquisition_cost_cents` si legge SOLO con il consenso esplicito al costo personale (`consenso_costo: true`);
// senza, l'elenco è identico a quello chiuso sopra e il costo non lascia il database.
const colonneBottiglia = (conCosto: boolean): string =>
  conCosto ? COLONNE_BOTTIGLIA.replace("override_preferenza,", "override_preferenza, acquisition_cost_cents,") : COLONNE_BOTTIGLIA;

type Letto =
  // `economia` è PIGRA: la lettura costa una quota della porta dei prezzi, quindi parte solo quando il gateway AI ha concesso la
  // prenotazione (WI-EXECUTION-19 C). Un gateway chiuso non la consuma.
  | { ok: true; blocco: string; istruzioni?: string; economia?: () => Promise<string | undefined> }
  // `vuoto`: nessun contesto utilizzabile (catalogo spento/vuoto/in errore): si prosegue come il Sommelier generale.
  | { ok: true; vuoto: true }
  | { ok: false; status: number; corpo: Record<string, unknown> };

const INDISPONIBILE = { error: "Il Sommelier non è al momento disponibile." };

const primo = <T>(valore: T | T[] | null | undefined): T | null =>
  Array.isArray(valore) ? (valore[0] ?? null) : (valore ?? null);

// deno-lint-ignore no-explicit-any
const leggiContesto = async (
  supabase: any,
  userId: string,
  richiesta: RichiestaContesto,
  messaggio: string,
  // deno-lint-ignore no-explicit-any
  utente: () => any,
): Promise<Letto> => {
  const adesso = new Date();
  const annoCorrente = adesso.getUTCFullYear();

  if (richiesta.tipo === "ricerca") {
    // Porta di sola lettura riservata a service_role, spenta con l'interruttore del catalogo. Il limite per utente è quello
    // del gate AI, già consumato; qui nessun contatore condiviso fra utenti.
    // Gli errori non sono mai mostrati: il Sommelier torna quello di prima.
    const { data, error } = await supabase.rpc("vini_canonici_cerca_servizio", {
      p_produttore: richiesta.produttore,
      p_nome: richiesta.nome,
      p_limite: LIMITI_RICERCA.candidatiLetti,
      p_codice: richiesta.codice,
    });
    if (error) {
      console.error("[ai-sommelier] ricerca canonica non disponibile", { code: error.code });
      return { ok: true, vuoto: true };
    }
    const contestoRicerca = costruisciContestoRicerca(candidatiDaRigheCanoniche(data));
    if (contestoRicerca.inclusi === 0) return { ok: true, vuoto: true };
    let blocco = serializzaContestoRicerca(contestoRicerca).testo;
    // WI-016: annate e dati documentati SOLO per il vino identificato dal codice richiesto (una lettura mirata).
    if (richiesta.codice && contestoRicerca.candidati.some((c) => c.identificato)) {
      const scheda = await supabase.rpc("vini_canonici_scheda_servizio", { p_codice: richiesta.codice });
      if (scheda.error) console.error("[ai-sommelier] scheda documentata non disponibile", { code: scheda.error.code });
      else {
        const documentata = costruisciSchedaDocumentata(scheda.data);
        const testo = serializzaSchedaDocumentata(
          documentata && {
            ...documentata,
            dati_documentati: documentata.dati_documentati.filter((d) => datoAmmesso(JSON.stringify(d))),
            ...((documentata.vitigni ?? []).some((v) => datoAmmesso(JSON.stringify(v)))
              ? { vitigni: (documentata.vitigni ?? []).filter((v) => datoAmmesso(JSON.stringify(v))) }
              : { vitigni: undefined }),
          },
        );
        if (testo) blocco += `\nScheda documentata del candidato identificato:\n${testo}`;
      }
    }
    return { ok: true, blocco, istruzioni: PROMPT_ISTRUZIONI_RICERCA };
  }

  if (richiesta.tipo === "vino") {
    // Vista pubblica a colonne chiuse: un annuncio non pubblico non esiste per questa lettura.
    const { data: annuncio, error } = await supabase
      .from("public_listings")
      .select("wine_id, formato")
      .eq("id", richiesta.annuncioId)
      .maybeSingle();
    if (error) {
      console.error("[ai-sommelier] lettura annuncio fallita", { code: error.code });
      return { ok: false, status: 503, corpo: INDISPONIBILE };
    }
    if (!annuncio?.wine_id) {
      return { ok: false, status: 404, corpo: { error: "Questo vino non è disponibile per il Sommelier." } };
    }
    const { data: vino, error: erroreVino } = await supabase
      .from("wines")
      .select(COLONNE_VINO)
      .eq("id", annuncio.wine_id)
      .maybeSingle();
    if (erroreVino) {
      console.error("[ai-sommelier] lettura vino fallita", { code: erroreVino.code });
      return { ok: false, status: 503, corpo: INDISPONIBILE };
    }
    if (!vino) {
      return { ok: false, status: 404, corpo: { error: "Questo vino non è disponibile per il Sommelier." } };
    }
    const riga = { ...(vino as RigaVino), formato: annuncio.formato ?? (vino as RigaVino).formato };
    let blocco = serializzaContesto(costruisciContestoVino(riga, { annoCorrente })).testo;
    // WI-020: dati documentati dal catalogo, SOLO tramite un collegamento rivisto da un curatore. Stessa forma chiusa
    // della scheda per codice (il codice canonico non entra nel prompt). Se la porta non risponde, nulla cambia.
    const collegata = await supabase.rpc("vino_scheda_collegata_servizio", { p_wine_id: annuncio.wine_id });
    if (collegata.error) console.error("[ai-sommelier] vino collegato non disponibile", { code: collegata.error.code });
    else {
      const scheda = costruisciSchedaDocumentata({ dati_documentati: collegata.data?.dati_documentati, vitigni: collegata.data?.vitigni });
      // un recapito dentro un dato farebbe rifiutare l'intera richiesta: si lascia fuori solo quel dato
      const vitigniAmmessi = (scheda?.vitigni ?? []).filter((v) => datoAmmesso(JSON.stringify(v)));
      const testoDati = serializzaSchedaDocumentata(
        scheda && {
          ...scheda,
          dati_documentati: scheda.dati_documentati.filter((d) => datoAmmesso(JSON.stringify(d))),
          ...(vitigniAmmessi.length > 0 ? { vitigni: vitigniAmmessi } : { vitigni: undefined }),
        },
      );
      if ((scheda?.dati_documentati.some((d) => datoAmmesso(JSON.stringify(d))) || vitigniAmmessi.length > 0) && testoDati) {
        blocco += `
Dati documentati dal catalogo per questo vino (collegamento verificato):
${testoDati}`;
      }
    }
    return { ok: true, blocco, economia: richiesta.economia ? () => economiaVino(utente(), riga.slug, riga.formato, adesso) : undefined };
  }

  // Cantina: il proprietario è `userId` e basta.
  const { data, error, count } = await supabase
    .from("bottle_units")
    .select(colonneBottiglia(richiesta.costo), { count: "exact" })
    .eq("owner_id", userId)
    .eq("inventario", "personale")
    .is("deleted_at", null)
    .is("ceduta_at", null)
    .in("stato", ["chiusa", "aperta"])
    .order("created_at", { ascending: true })
    .limit(LIMITI_CONTESTO.righeLetteMax);
  if (error) {
    console.error("[ai-sommelier] lettura Cantina fallita", { code: error.code });
    return { ok: false, status: 503, corpo: INDISPONIBILE };
  }
  const righe = ((data ?? []) as { wines: RigaVino | RigaVino[] | null }[])
    .map((r) => ({ ...r, wines: primo(r.wines) }))
    .filter((r): r is RigaBottiglia => r.wines !== null);
  const letturaLimitata = typeof count === "number" && count > righe.length;
  const { contesto, viniInclusi, soggettiInclusi } = costruisciContestoCantinaConVini(righe, messaggio, { annoCorrente, letturaLimitata });
  const arricchita = await cantinaDalCatalogo(supabase, contesto, viniInclusi);
  const economia = richiesta.economia ? () => economiaCantina(utente(), soggettiInclusi, richiesta.costo, adesso) : undefined;
  return { ...(arricchita ?? { ok: true as const, blocco: serializzaContesto(contesto).testo }), economia };
};

/** Una porta economica che non risponde in pochi secondi vale «nessun blocco»: non trattiene la risposta del Sommelier. */
const SCADENZA_ECONOMIA_MS = 4000;
// deno-lint-ignore no-explicit-any
const conScadenza = <T>(promessa: PromiseLike<T>): Promise<T> => {
  let timer: ReturnType<typeof setTimeout>;
  const scaduta = new Promise<never>((_, rifiuta) => {
    timer = setTimeout(() => rifiuta(new Error("ScadenzaEconomia")), SCADENZA_ECONOMIA_MS);
  });
  return Promise.race([Promise.resolve(promessa), scaduta]).finally(() => clearTimeout(timer));
};

/**
 * WI-EXECUTION-18 F — riferimenti economici di UN vino (porta `prezzi_vino_riferimenti`, con l'identità dell'utente: interruttori,
 * kill switch e limite di richieste sono quelli del database). Spenta, in errore o senza dati → nessun blocco: il Sommelier
 * risponde come prima. Gli errori non escono, nemmeno nel log (solo il codice).
 */
// deno-lint-ignore no-explicit-any
const economiaVino = async (cliente: any, slug: string, formato: string | null, adesso: Date): Promise<string | undefined> => {
  if (!cliente) return undefined;
  try {
    const { data, error } = await conScadenza(cliente.rpc("prezzi_vino_riferimenti", { p_wine_slug: slug, p_formato: formato ?? "" }));
    if (error) {
      console.error("[ai-sommelier] riferimenti economici non disponibili", { code: error.code });
      return undefined;
    }
    return bloccoEconomicoVino(data, adesso) ?? undefined;
  } catch (errore) {
    console.error("[ai-sommelier] riferimenti economici non letti", { tipo: errore instanceof Error ? errore.name : "sconosciuto" });
    return undefined;
  }
};

/** Come sopra per i gruppi inclusi della Cantina: UNA richiesta (porta `prezzi_cantina_riferimenti`), solo i primi gruppi. */
const economiaCantina = async (
  // deno-lint-ignore no-explicit-any
  cliente: any,
  soggetti: readonly { slug: string; formato: string; costoCents: number | null }[],
  conCosto: boolean,
  adesso: Date,
): Promise<string | undefined> => {
  if (!cliente || soggetti.length === 0) return undefined;
  const scelti = soggetti.slice(0, LIMITI_ECONOMIA.gruppiMax);
  try {
    const { data, error } = await conScadenza(cliente.rpc("prezzi_cantina_riferimenti", {
      p_voci: scelti.map((g) => ({ slug: g.slug, formato: g.formato })),
    }));
    if (error) {
      console.error("[ai-sommelier] riferimenti economici non disponibili", { code: error.code });
      return undefined;
    }
    return bloccoEconomicoCantina(data, scelti, conCosto, adesso, soggetti.length)?.testo;
  } catch (errore) {
    console.error("[ai-sommelier] riferimenti economici non letti", { tipo: errore instanceof Error ? errore.name : "sconosciuto" });
    return undefined;
  }
};

/** Quanti dati del catalogo al massimo per ciascun gruppo della Cantina. */
const DATI_CATALOGO_PER_GRUPPO = 3;

/**
 * WI-020: dati documentati dei SOLI vini inclusi nel riepilogo (al massimo 12, una lettura), tramite collegamenti
 * rivisti. Un dato che somiglia a un recapito resta fuori. Porta assente, spenta o in errore: la Cantina di sempre.
 */
// deno-lint-ignore no-explicit-any
const cantinaDalCatalogo = async (supabase: any, contesto: ContestoCantina, viniInclusi: (string | null)[]): Promise<Letto | null> => {
  const ids = [...new Set(viniInclusi.filter((v): v is string => typeof v === "string"))];
  if (ids.length === 0) return null;
  const { data, error } = await supabase.rpc("vini_schede_collegate_servizio", { p_wine_ids: ids });
  if (error) {
    console.error("[ai-sommelier] catalogo per la Cantina non disponibile", { code: error.code });
    return null;
  }
  const perVino = (data ?? {}) as Record<string, { dati_documentati?: unknown } | undefined>;
  const datiPerGruppo = viniInclusi.map((id) => {
    const scheda = id ? costruisciSchedaDocumentata({ dati_documentati: perVino[id]?.dati_documentati }) : null;
    return (scheda?.dati_documentati ?? [])
      .filter((d) => datoAmmesso(JSON.stringify(d)))
      .slice(0, DATI_CATALOGO_PER_GRUPPO);
  });
  const { testo, gruppiArricchiti } = serializzaCantinaConCatalogo(contesto, datiPerGruppo);
  return gruppiArricchiti === 0 ? null : { ok: true, blocco: testo, istruzioni: PROMPT_ISTRUZIONI_CATALOGO_CANTINA };
};

Deno.serve(async (request) => {
  const porta = await apriPorta(request, "ai:chat");
  if (chiusa(porta)) return porta.risposta;
  const { cors, supabase, userId } = porta;

  const lettura = await leggiCorpo(request, cors);
  if ("risposta" in lettura) return lettura.risposta;
  const corpo = lettura.corpo;
  const sessionId = corpo ? testo(corpo.session_id, 64) : null;
  const messaggio = corpo ? testo(corpo.message, MESSAGGIO_MAX_CHARS) : null;
  if (!sessionId || !SESSION_ID.test(sessionId) || !messaggio) {
    return json({ error: "Sessione o messaggio non validi." }, 400, cors);
  }

  const esitoContesto = leggiRichiestaContesto(corpo?.contesto);
  if (!esitoContesto.ok) return json(esitoContesto.corpo, esitoContesto.status, cors);
  const richiestaContesto = esitoContesto.richiesta;

  // WI-016: ingresso per identità PRIMA di ogni lettura di dominio; si chiude qui, o a stream concluso.
  const ingresso = await apriIngresso(supabase, "ai:chat", userId, cors, {
    liberi: [messaggio, ...(richiestaContesto?.tipo === "ricerca" ? [richiestaContesto.produttore, richiestaContesto.nome] : [])],
    identita: [sessionId, messaggio, JSON.stringify(richiestaContesto)],
  });
  if ("risposta" in ingresso) return ingresso.risposta;
  let inStream = false;
  try {
    // il token è già stato verificato da `apriPorta`; serve solo a leggere i riferimenti economici con l'identità dell'utente
    const accessToken = (request.headers.get("authorization") ?? "").slice(7);
    const risposta = await rispondi({ cors, supabase, userId, sessionId, messaggio, richiestaContesto, ingresso, accessToken, segnaleRichiesta: request.signal });
    inStream = risposta.headers.get("content-type") === "text/event-stream";
    return risposta;
  } finally {
    if (!inStream) await ingresso.chiudi(false);
  }
});

type Turno = {
  cors: HeadersInit;
  // deno-lint-ignore no-explicit-any
  supabase: any;
  userId: string;
  sessionId: string;
  messaggio: string;
  richiestaContesto: RichiestaContesto | null;
  ingresso: Ingresso;
  accessToken: string;
  segnaleRichiesta: AbortSignal;
};

const rispondi = async ({ cors, supabase, userId, sessionId, messaggio, richiestaContesto, ingresso, accessToken, segnaleRichiesta }: Turno): Promise<Response> => {
  // Il contesto passa dalla porta concessa a `service_role`, non dalla vista:
  // con il client di servizio `auth.uid()` è nullo e la vista darebbe zero
  // righe, cioè una conversazione senza memoria che sembra funzionare.
  const { data: contestoGrezzo, error: contestoError } = await supabase.rpc(
    "sommelier_contesto_leggi",
    {
      p_owner_id: userId,
      p_session_id: sessionId,
      p_limite: CONTESTO_MESSAGGI,
      // WI-EXECUTION-19 C: gli scambi nati con il costo personale nel contesto tornano al modello SOLO se il consenso al costo vale
      // anche per questa richiesta. La cronologia visibile all'utente non cambia.
      p_includi_costo: richiestaContesto?.tipo === "cantina" && richiestaContesto.economia && richiestaContesto.costo,
    },
  );
  if (contestoError) {
    console.error("[ai-sommelier] lettura contesto fallita", { code: contestoError.code });
    return json({ error: "Il Sommelier non è al momento disponibile." }, 503, cors);
  }
  // WI-016: stessa regola dell'ingresso anche per lo storico: una riga salvata con un dato sensibile non riparte.
  const contesto = ((contestoGrezzo ?? []) as RigaContesto[]).filter(
    (riga) => rilevaDatiSensibili(riga.contenuto) === null,
  );

  let system = SYSTEM;
  let prompt = costruisciPrompt(contesto, messaggio);
  let dopoPrenotazione: (() => Promise<{ system: string; prompt: string } | null>) | undefined;
  if (richiestaContesto) {
    // Lettura autorizzata PRIMA del fornitore: se fallisce non parte nessuna chiamata.
    let letto: Letto;
    try {
      let clienteUtente: ReturnType<typeof creaClienteUtente> | undefined;
      letto = await leggiContesto(supabase, userId, richiestaContesto, messaggio, () => (clienteUtente ??= creaClienteUtente(accessToken)));
    } catch (errore) {
      // Anche un'eccezione imprevista resta un 503 generico con gli header CORS:
      // senza, il browser vedrebbe un errore opaco e i log lo stack.
      console.error("[ai-sommelier] contesto non costruito", {
        tipo: errore instanceof Error ? errore.name : "sconosciuto",
      });
      return json(INDISPONIBILE, 503, cors);
    }
    if (!letto.ok) return json(letto.corpo, letto.status, cors);
    if (!("vuoto" in letto)) {
      system = SYSTEM + PROMPT_ISTRUZIONI_CONTESTO + (letto.istruzioni ?? "");
      // Lo storico è testo di conversazioni precedenti: con dati in gioco potrebbe
      // ripetere un valore ostile del database, quindi ogni riga torna ripulita.
      const conversazione = costruisciPrompt(
        contesto.map((riga) => ({ ruolo: riga.ruolo, contenuto: pulisciRigaStorico(riga.contenuto) })),
        messaggio,
      );
      prompt = costruisciPromptConContesto(letto.blocco, conversazione);
      if (letto.economia) {
        // WI-EXECUTION-18 F: il blocco economico è un'aggiunta. Se farebbe superare il tetto di ingresso del gateway, si lascia
        // fuori e il Sommelier risponde come prima: non deve mai peggiorare una risposta che prima passava.
        // WI-EXECUTION-19 C: la lettura dei riferimenti (che consuma la quota della porta dei prezzi) avviene SOLO dopo che il
        // gateway ha concesso la prenotazione: con budget, interruttore o kill switch chiusi non parte e non consuma nulla.
        const leggiEconomia = letto.economia;
        const systemBase = system;
        const bloccoBase = letto.blocco;
        dopoPrenotazione = async () => {
          const economia = await leggiEconomia();
          if (!economia) return null;
          return {
            system: systemBase + PROMPT_ISTRUZIONI_ECONOMIA,
            prompt: costruisciPromptConContesto(
              `${bloccoBase}
Riferimenti economici (economia-v1, calcolati dal server):
${economia}`,
              conversazione,
            ),
          };
        };
      }
    }
  }

  // Tentativi e riserva valgono solo PRIMA che lo stream cominci: dopo, l'errore è un evento dentro lo stream e
  // una risposta parziale non si rifà.
  const disconnessione = new AbortController();
  const segnaleClient = AbortSignal.any([segnaleRichiesta, disconnessione.signal]);
  const chiamata = await chiamataGovernata({
    supabase,
    userId,
    scope: "ai:chat",
    compito: "chat",
    cors,
    ingresso,
    system,
    prompt,
    nonDisponibile: "Il Sommelier non è al momento disponibile.",
    segnaleClient,
    chiama: (provider, call) => provider.streamText(call),
    dopoPrenotazione,
  });
  if (!chiamata.ok) return chiamata.risposta;
  // il costo personale può essere nel blocco solo se il consenso c'era E il blocco economico è davvero partito
  const conCosto = chiamata.arricchito && richiestaContesto?.tipo === "cantina" && richiestaContesto.economia && richiestaContesto.costo;
  const { richiestaId } = chiamata;
  const sorgente = chiamata.valore;

  const encoder = new TextEncoder();
  // L'output verificato è limitato. La consegna non può trattenere la porta
  // mentre il client è in backpressure. Il commento SSE usa al massimo un posto in coda.
  let uscita!: ReadableStreamDefaultController<Uint8Array>;
  const readable = new ReadableStream<Uint8Array>({
    start: (controllo) => { uscita = controllo; },
    cancel: () => { disconnessione.abort(); },
  });
  const invia = (evento: string) => {
    segnaleClient.throwIfAborted();
    uscita.enqueue(encoder.encode(evento));
  };

  const inoltra = async () => {
    const lettore = sorgente.getReader();
    let duranteLettura = true;
    let consuntivata = false;
    let completata = false;
    try {
      let raccolta = "";
      let verificabile = true;
      while (true) {
        const { done, value } = await attendiAi(lettore.read(), chiamata.segnale);
        if (done) break;
        raccolta += value;
        if (raccolta.length > RISPOSTA_VERIFICABILE_MAX_CHARS) {
          verificabile = false;
          void lettore.cancel().catch(() => {});
          break;
        }
        if ((uscita.desiredSize ?? 0) > 0) invia(IN_VERIFICA);
      }

      duranteLettura = false;
      chiamata.segnale.throwIfAborted();
      await registraEsitoFornitore(supabase, "ai:chat", true);
      await registraConsuntivo(supabase, richiestaId, verificabile ? "ok" : "formato_non_valido", chiamata.uso());
      consuntivata = true;

      // La verifica guarda la risposta INTERA, prima del troncamento: un segreto a cavallo del tetto si vede.
      const bloccata = !verificabile || rilevaDatiSensibili(raccolta) !== null;
      if (bloccata) {
        if (verificabile) await segnalaSicurezza(supabase, userId, "ai:chat", "output_scartato");
        await ingresso.chiudi(false);
        invia(sse({ error: verificabile ? RISPOSTA_BLOCCATA : "Il Sommelier non è al momento disponibile." }));
        return;
      }

      // Troncamento in uscita, come `remaining_chars`
      // (`backend/ai_routes.py:72`, `:79-87`): vale su ciò che si trasmette e
      // su ciò che si salva.
      const trasmessa = raccolta.slice(0, RISPOSTA_MAX_CHARS);
      chiamata.segnale.throwIfAborted();
      if (trasmessa) invia(sse({ delta: trasmessa }));
      const risposta = trasmessa.trim();
      if (risposta) {
        // Si salva solo qui: a stream concluso e non vuoto. Una risposta
        // interrotta a metà non entra nello storico, perché diventerebbe il
        // contesto delle battute successive.
        const { error } = await supabase.rpc("sommelier_scambio_registra", {
          p_owner_id: userId,
          p_session_id: sessionId,
          p_domanda: messaggio,
          p_risposta: risposta,
          // lo scambio nato con il costo non torna al modello se il consenso poi viene tolto (la cronologia visibile resta)
          p_con_costo: conCosto,
        });
        if (error) {
          // Il testo è già arrivato all'utente: qui non si può più cambiare la
          // risposta, si può solo non mentire sul fatto che non è stata
          // salvata. Resta nel log della function, come vuole la 7.5.
          console.error("[ai-sommelier] scambio non salvato", { code: error.code });
        }
      }
      completata = true;
      // la porta si chiude PRIMA di «done»: chi ripete subito la domanda non deve trovarla ancora in corso
      await ingresso.chiudi(true);
      invia(sse({ done: true }));
    } catch (errore) {
      // Evento generico dentro lo stream e nessun salvataggio, come
      // `backend/ai_routes.py:88-90`. Il messaggio del fornitore non esce.
      const formatoNonValido = errore instanceof AiFormatError;
      const guastoFornitore = duranteLettura && !segnaleClient.aborted && !formatoNonValido;
      if (guastoFornitore) await registraEsitoFornitore(supabase, "ai:chat", false);
      // In ogni caso si ferma la lettura dal fornitore (client andato via o fornitore muto). Senza attendere:
      // un fornitore muto potrebbe non confermare mai l'annullamento.
      void lettore.cancel().catch(() => {});
      if (!consuntivata) {
        const esito = segnaleClient.aborted ? "interrotta_client"
          : formatoNonValido ? "formato_non_valido"
          : guastoFornitore ? "guasto_fornitore" : "errore_applicativo";
        await registraConsuntivo(supabase, richiestaId, esito, chiamata.uso());
      }
      console.error("[ai-sommelier] stream interrotto", {
        tipo: errore instanceof Error ? errore.name : "sconosciuto",
      });
      await ingresso.chiudi(completata);
      try {
        invia(sse({ error: "Il Sommelier non è al momento disponibile." }));
      } catch {
        // Il lato scrivente è già chiuso: non c'è nessuno da avvisare.
      }
    } finally {
      chiamata.termina();
      try {
        uscita.close();
      } catch {
        // Idem.
      }
      await ingresso.chiudi(completata);
    }
  };

  // Il punto: senza questo, la piattaforma può ritirare il worker appena la
  // `Response` è restituita, e i chunk ancora in arrivo dal fornitore vanno
  // persi a metà risposta.
  const attendi = (globalThis as { EdgeRuntime?: { waitUntil?: (p: Promise<unknown>) => void } })
    .EdgeRuntime?.waitUntil;
  const lavoro = inoltra();
  if (typeof attendi === "function") attendi(lavoro);

  return new Response(readable, {
    status: 200,
    headers: {
      ...cors,
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      // Stesso header del legacy (`backend/ai_routes.py:107`): senza, un proxy
      // che bufferizza annulla il vantaggio dello streaming.
      "X-Accel-Buffering": "no",
    },
  });
};
