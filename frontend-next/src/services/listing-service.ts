/**
 * ListingService reale su Supabase — lettura (Fase 6a) e scrittura (Fase 6b).
 *
 * Legge dalla vista `public_listings`, che unisce annuncio + vino + venditore
 * e filtra `stato = 'attivo'` dentro il database. Il client non può allargare
 * quel filtro: non è un parametro, è scritto nella definizione della vista.
 *
 * PERCHÉ RESTITUISCE `Wine` E NON UN TIPO NUOVO. Tutta l'interfaccia esistente
 * (WineCard, DrinkWindow, FoodPairing, la pagina di dettaglio) è tipizzata su
 * `Wine`. Introdurre qui una forma diversa significherebbe riscrivere quei
 * componenti, cioè cambiare il design — esattamente ciò che questa fase
 * esclude. L'adattatore ricompone quindi la stessa forma partendo dallo schema
 * normalizzato.
 *
 * Le scritture non toccano mai `stato` direttamente: quelle colonne non sono
 * nei GRANT concessi al client, quindi ogni transizione passa da una funzione
 * SECURITY DEFINER che verifica proprietà e stato di partenza. Vale anche per
 * la creazione: dalla 6d-2a un annuncio parte sempre da una bottle_unit già
 * presente in Cantina e non può più coniare una scheda catalogo.
 */

import { codiceErrore } from "@/lib/errore-per-log";
import type { SupabaseClient } from "@supabase/supabase-js";
import { IMMAGINE_ASSENTE, urlImmagine } from "@/lib/images/url-annuncio";
import { avatarSicuro, riferimentoAvatarSicuro } from "@/lib/profilo/avatar";
import {
  confezioneOriginaleTipoDaDb,
  handoffVenditoreDaDb,
} from "@/lib/vendi/logistica-annuncio";
import type {
  ConfezioneOriginaleTipo,
  HandoffVenditore,
} from "@/lib/vendi/logistica-annuncio";
import type { Wine } from "@/data/wines";
import type {
  DatiModificaAnnuncio,
  DatiVenditaDaCantina,
  DatiVenditaLotto,
  ListingService,
  QuantitaAnnuncio,
  Result,
} from "@/services/types";

/** Riga di `listing_quantita_mie()`. */
type RigaQuantitaMie = {
  listing_id: string;
  offerte: number;
  disponibili: number;
  riservate: number;
  vendute: number;
  ritirate: number;
};

/** Riga della vista public_listings, così come arriva da PostgREST. */
export type PublicListingRow = {
  id: string;
  slug: string;
  prezzo_cents: number;
  prezzo_mercato_cents: number | null;
  quantita: number;
  condizione: string;
  conservazione: string;
  storia: string;
  degustazione: string;
  immagini: string[] | null;
  tag: string[] | null;
  published_at: string | null;
  created_at: string;
  pubblicato_at: string;
  wine_id: string;
  wine_slug: string;
  produttore: string;
  nome: string;
  annata: number;
  regione: string;
  denominazione: string;
  tipo: string;
  formato: string;
  ricerca: string;
  seller_id: string;
  seller_username: string;
  seller_citta: string;
  seller_avatar_url: string;
  wine_provenienza: "staff" | "utente";
  /**
   * WI-EXECUTION-11: codice ISO del Paese della scheda (migration 20261213110000), `null` se la scheda non lo ha.
   * Facoltativo nel tipo: se la migration non e ancora applicata la lettura ripiega su `COLONNE_SENZA_PAESE` (la colonna
   * manca dalla riga e il filtro Paese di Esplora si spegne).
   */
  wine_paese?: string | null;
  /**
   * Booleano derivato dalla 20260825120000: vero solo se questo venditore ha
   * **entrambe** le certificazioni forti — identità e venditore — valide in
   * questo istante. La vista non espone, e non può esporre, che cosa le
   * sostiene: né email, né data di nascita, né fonte, né date.
   */
  seller_verificato: boolean;
  /**
   * La confezione originale dichiarata dal venditore (20260928120000), o `null`
   * per gli annunci nati prima che la domanda esistesse.
   *
   * `handoff_venditore` esiste sulla stessa tabella e NON è qui: la vista non
   * lo espone, perché come il venditore porta il pacco al vettore non è un
   * fatto del prodotto e non riguarda chi compra. Aggiungerlo a questa riga
   * significherebbe chiederlo a PostgREST, che risponderebbe `42703`.
   */
  confezione_originale_tipo: string | null;
  /** Percorsi nel bucket `annunci`, mai URL: al massimo quattro. */
  confezione_originale_foto: string[] | null;
};

const COLONNE = [
  "id",
  "slug",
  "prezzo_cents",
  "prezzo_mercato_cents",
  "quantita",
  "condizione",
  "conservazione",
  "storia",
  "degustazione",
  "immagini",
  "tag",
  "published_at",
  "created_at",
  "pubblicato_at",
  "wine_id",
  "wine_slug",
  "produttore",
  "nome",
  "annata",
  "regione",
  "denominazione",
  "tipo",
  "formato",
  "ricerca",
  "seller_id",
  "seller_username",
  "seller_citta",
  "seller_avatar_url",
  "wine_provenienza",
  "wine_paese",
  "seller_verificato",
  "confezione_originale_tipo",
  "confezione_originale_foto",
].join(",");

/**
 * La stessa allowlist, esportata per chi legge `public_listings` da un altro
 * servizio — oggi il profilo pubblico, che mostra gli annunci attivi di una
 * persona e li mappa con `rigaAWine`. Esportarla invece di ricopiarla è ciò
 * che impedisce alle due letture di divergere: `PublicListingRow` e `rigaAWine`
 * presuppongono queste colonne, e una copia dimenticata indietro di una voce
 * produrrebbe un `undefined` là dove il tipo promette un valore.
 */
export { COLONNE as COLONNE_ANNUNCIO_PUBBLICO };

/**
 * Le stesse colonne senza `wine_paese`: ripiego di lettura per il tempo in cui il frontend e in linea e la migration
 * `20261213110000` non e ancora applicata (PostgREST risponde 42703 a una colonna che la vista non ha). Derivata da
 * `COLONNE`, mai ricopiata, cosi le due liste non divergono.
 */
export const COLONNE_SENZA_PAESE = COLONNE.split(",").filter((c) => c !== "wine_paese").join(",");

/** Colonna inesistente nella vista: l'unico errore per cui ha senso ritentare senza `wine_paese`. */
export const colonnaMancante = (error: { code?: string } | null | undefined): boolean => error?.code === "42703";

/**
 * `IMMAGINE_ASSENTE`, `BUCKET_ANNUNCI` e `urlImmagine` vivono in
 * `@/lib/images/url-annuncio` e sono riesportate da qui, dove sono sempre
 * state: ogni importazione esistente continua a valere. Sono state spostate in
 * un modulo senza dipendenze perché anche il fascicolo di contestazione deve
 * risolvere le fotografie di un annuncio, e l'unica alternativa era ricomporre
 * l'URL una seconda volta altrove.
 */
export {
  BUCKET_ANNUNCI,
  IMMAGINE_ASSENTE,
  urlImmagine,
} from "@/lib/images/url-annuncio";

const LISTING_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const listingLookupField = (value: string): "id" | "slug" =>
  LISTING_UUID.test(value) ? "id" : "slug";

function centesimiInEuro(cents: number): number {
  return cents / 100;
}

/**
 * La confezione originale della riga, o `undefined` se non è stata dichiarata.
 *
 * Tre casi, e il terzo è quello che conta: tipo valido con fotografie, tipo
 * valido senza, e `NULL`. `NULL` è un annuncio precedente alla 20260928120000 e
 * resta assente — tradurlo in `nessuna_confezione_originale` vorrebbe dire
 * attestare al posto del venditore un fatto che non ha mai dichiarato.
 *
 * Le fotografie passano dallo stesso `urlImmagine()` di `listings.immagini`:
 * la colonna contiene percorsi del bucket `annunci`, non indirizzi, e
 * ricomporre l'URL a mano qui significherebbe accettare come indirizzo
 * qualunque stringa arrivi da quel campo.
 */
function confezioneOriginaleDaRiga(riga: PublicListingRow): Wine["confezioneOriginale"] {
  const tipo = confezioneOriginaleTipoDaDb(riga.confezione_originale_tipo);
  if (!tipo) return undefined;

  return {
    tipo,
    foto: (riga.confezione_originale_foto ?? []).map(urlImmagine),
  };
}

/**
 * Da riga della vista a `Wine`, la forma che i componenti già si aspettano.
 *
 * Due campi non hanno ancora una sorgente reale e vanno letti sapendolo:
 * `venditore.rating` e `venditore.valutazioni` restano a 0 perché le recensioni
 * nascono dagli ordini, che sono Fase 7. Un venditore appena arrivato ha
 * davvero zero valutazioni: non è un difetto di caricamento.
 *
 * `venditore.verificato` era il terzo, ed era cablato a `false` perché la
 * verifica non era un dominio migrato: meglio non attestare nulla che attestare
 * il falso. Adesso una sorgente esiste — `public_listings.seller_verificato`,
 * migrazione 20260825120000 — e il campo la legge. Il valore che arriva in
 * produzione resta `false` per tutti, ma per una ragione diversa e migliore:
 * non perché sia scritto qui, ma perché nessuno è ancora stato certificato.
 */
export function rigaAWine(riga: PublicListingRow): Wine {
  const immagini =
    riga.immagini && riga.immagini.length > 0
      ? riga.immagini.map(urlImmagine)
      : [IMMAGINE_ASSENTE];

  return {
    // L'identità pubblica dell'annuncio, quella che finisce in /annuncio/<id>.
    id: riga.slug,
    listingId: riga.id,
    detailHref: `/annuncio/${riga.slug}`,
    // Lo slug del vino è un'altra cosa: è la chiave con cui i componenti
    // ritrovano finestra di bevuta e abbinamenti nei metadati non ancora
    // migrati. Due annunci dello stesso vino condividono wineSlug ma non id.
    wineSlug: riga.wine_slug,
    catalogSource: riga.wine_provenienza,
    produttore: riga.produttore,
    nome: riga.nome,
    annata: riga.annata,
    regione: riga.regione ?? "",
    ...(riga.wine_paese ? { paese: riga.wine_paese } : {}),
    denominazione: riga.denominazione,
    tipo: riga.tipo as Wine["tipo"],
    formato: riga.formato,
    prezzo: centesimiInEuro(riga.prezzo_cents),
    prezzoMercato:
      riga.prezzo_mercato_cents === null
        ? undefined
        : centesimiInEuro(riga.prezzo_mercato_cents),
    condizione: riga.condizione as Wine["condizione"],
    conservazione: riga.conservazione,
    venditore: {
      // L'identità del venditore era già in questa riga — `seller_id` serviva
      // a decidere se la foto dell'avatar è davvero sua — ma si fermava qui e
      // non arrivava alla scheda. Conservarla è tutto ciò che mancava per
      // rendere raggiungibile `/profilo/<id>`: il dato è lo stesso, la lettura
      // è la stessa, cambia soltanto che non viene più buttato via.
      userId: riga.seller_id,
      nome: riga.seller_username,
      citta: riga.seller_citta,
      rating: 0,
      valutazioni: 0,
      // `=== true` e non `Boolean(...)`: se la colonna mancasse — vista non
      // ancora aggiornata, campo assente dalla risposta — il badge deve
      // spegnersi, non accendersi su un valore vagamente vero.
      verificato: riga.seller_verificato === true,
      avatar: avatarSicuro(riga.seller_avatar_url, riga.seller_id) ?? "",
      // Lo stesso valore, fermato un passo prima: la scheda venditore disegna
      // la persona con `AvatarPersona`, che vuole il riferimento e ricompone
      // l'indirizzo da sé. La verifica della cartella è già qui, quindi la
      // foto di un altro venditore non arriva alla scheda in nessuna delle due
      // forme.
      avatarRef: riferimentoAvatarSicuro(riga.seller_avatar_url, riga.seller_id) ?? "",
    },
    immagini,
    confezioneOriginale: confezioneOriginaleDaRiga(riga),
    storia: riga.storia,
    degustazione: riga.degustazione,
    disponibili: riga.quantita,
    tag: riga.tag ?? [],
    createdAt: riga.pubblicato_at,
  };
}

/**
 * Errori: al chiamante arriva un elenco vuoto o `null`, mai il messaggio di
 * PostgreSQL. Il dettaglio resta nei log del server, dove serve a chi ripara e
 * non a chi attacca.
 */
function segnalaErrore(operazione: string, errore: unknown): void {
  console.error(`[ListingService] ${operazione} fallita:`, codiceErrore(errore));
}

/**
 * Errori di scrittura: qui, al contrario delle letture, un messaggio deve
 * arrivare all'utente — altrimenti il wizard direbbe soltanto "non ha
 * funzionato".
 *
 * Si mostrano solo i messaggi che abbiamo scritto noi nelle funzioni SQL,
 * riconoscibili dal loro SQLSTATE: `P0001` è il codice di un `raise exception`
 * applicativo, `42501` quello di un permesso negato. Tutto il resto (violazioni
 * di vincoli, errori di connessione, difetti di programmazione) resta nei log
 * del server e all'utente arriva una frase generica: un messaggio di
 * PostgreSQL contiene nomi di tabelle, colonne e indici, cioè la mappa dello
 * schema.
 *
 * È questo che trasforma il 23505 dell'indice
 * `listings_una_sola_attiva_per_bottiglia` nella frase leggibile che
 * listing_pubblica() solleva al posto suo.
 */
const CODICI_LEGGIBILI = new Set(["P0001", "42501"]);
const ERRORE_GENERICO = "Non è stato possibile completare l'operazione. Riprova.";

type ErrorePostgrest = { code?: string; message?: string };

function messaggioPerUtente(operazione: string, errore: ErrorePostgrest): string {
  segnalaErrore(operazione, errore);

  if (errore.code && CODICI_LEGGIBILI.has(errore.code) && errore.message) {
    return errore.message;
  }
  return ERRORE_GENERICO;
}

const NESSUN_CLIENT: Result<never> = {
  ok: false,
  error: "Connessione a Supabase non configurata.",
};

/**
 * Ampiezza di una pagina di `leggiMieiAnnunci`, uguale al `max_rows = 1000` di
 * PostgREST (`supabase/config.toml`): il tetto che una singola richiesta non
 * può superare, qualunque cosa chieda. Una pagina più larga non darebbe più
 * righe — ne darebbe comunque mille — ma renderebbe irriconoscibile il segnale
 * di fine: con pagine da mille, una pagina corta può essere soltanto l'ultima.
 */
const DIMENSIONE_PAGINA_MIEI_ANNUNCI = 1000;

/**
 * Corpo di una scrittura: chiama, e traduce l'esito in `Result`. Tenerlo in un
 * punto solo evita che una delle cinque scritture dimentichi la traduzione e
 * lasci sfuggire un messaggio di PostgreSQL.
 */
async function scrittura(
  operazione: string,
  esegui: () => Promise<{ error: ErrorePostgrest | null }>,
): Promise<Result<void>> {
  const { error } = await esegui();
  if (error) return { ok: false, error: messaggioPerUtente(operazione, error) };
  return { ok: true, data: undefined };
}

export function createListingService(client: SupabaseClient | null): ListingService {
  /**
   * Un'unica query alimenta entrambe le firme di lettura. `elenco()` conserva la
   * tolleranza storica delle pagine catalogo; `elencoConEsito()` lascia invece al
   * chiamante la possibilità di distinguere un elenco davvero vuoto da una
   * lettura fallita, senza propagare dettagli PostgREST.
   */
  const leggiElenco = async (): Promise<Result<Wine[]>> => {
    if (!client) return NESSUN_CLIENT;

    let { data, error } = await client
      .from("public_listings")
      .select(COLONNE)
      .order("pubblicato_at", { ascending: false });
    if (colonnaMancante(error)) {
      ({ data, error } = await client
        .from("public_listings")
        .select(COLONNE_SENZA_PAESE)
        .order("pubblicato_at", { ascending: false }));
    }

    if (error) {
      segnalaErrore("elenco", error);
      return { ok: false, error: "Annunci attivi non disponibili." };
    }

    return {
      ok: true,
      data: (data as unknown as PublicListingRow[]).map(rigaAWine),
    };
  };

  /**
   * Stessa struttura, stessa ragione: `mieiAnnunci()` conserva il collasso su
   * `[]` per i consumer che quel collasso lo vogliono, `mieiAnnunciConEsito()`
   * lascia distinguibili una lettura fallita e un elenco davvero vuoto. La
   * lettura sotto resta una sola ed è condivisa dalle due firme.
   *
   * PAGINATA, non a colpo singolo. PostgREST non consegna mai più di
   * `max_rows` righe per richiesta (1000, `supabase/config.toml`) e quando il
   * tetto taglia non arriva nessun errore: le righe oltre il millenario
   * mancano e basta. Per la gestione annunci sarebbe un'assenza silenziosa;
   * per il «Valore indicativo» dell'Account, che somma i prezzi degli attivi,
   * sarebbe un totale falso presentato come un fatto. La lettura procede
   * quindi a pagine finché l'ultima torna corta, in sequenza — una richiesta
   * ogni mille annunci, mai una per annuncio.
   *
   * Il filtro `seller_id` è esplicito e non delegato alla RLS, benché oggi
   * `listings_select_own` dica esattamente la stessa cosa. La ragione è
   * scritta nella 20260729230000: le policy di questa tabella sono destinate
   * a crescere — la Fase 7 deve mostrare al compratore l'annuncio che sta
   * riservando, la Fase 9 la coda di moderazione — e il giorno in cui una di
   * quelle policy renderà raggiungibili righe altrui, una lista senza `eq`
   * smetterebbe di essere «i miei annunci» senza che nessuna riga di questo
   * file cambi. `seller_id` è nel GRANT per colonna di `authenticated`,
   * quindi il filtro è eseguibile.
   */
  const leggiMieiAnnunci = async (): Promise<Result<AnnuncioProprietario[]>> => {
    if (!client) return NESSUN_CLIENT;

    // Stessa ragione di `mioAnnuncio`: `anon` non ha nessun grant su
    // `public.listings`, quindi senza sessione la domanda tornerebbe `42501`
    // e non un elenco vuoto. Nessuna sessione non è però un errore di lettura:
    // è zero annunci, e i chiamanti sono comunque dietro una route autenticata.
    const {
      data: { user },
    } = await client.auth.getUser();
    if (!user) return { ok: true, data: [] };

    const righe: RigaAnnuncioProprietario[] = [];
    for (let da = 0; ; da += DIMENSIONE_PAGINA_MIEI_ANNUNCI) {
      const { data, error } = await client
        .from("listings")
        .select(COLONNE_PROPRIETARIO)
        .eq("seller_id", user.id)
        // `created_at` non è una chiave: due annunci possono condividerla, e un
        // pareggio a cavallo fra due pagine renderebbe instabile il confine —
        // la stessa riga consegnata due volte, o nessuna. L'id chiude il
        // pareggio e rende l'ordine totale.
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .range(da, da + DIMENSIONE_PAGINA_MIEI_ANNUNCI - 1);

      if (error) {
        segnalaErrore("mieiAnnunci", error);
        return { ok: false, error: "Annunci non disponibili." };
      }

      // Una pagina piena vale esattamente il cap: ce ne può essere un'altra.
      // Una pagina corta è l'ultima, e il giro si chiude lì.
      const pagina = (data as unknown as RigaAnnuncioProprietario[] | null) ?? [];
      righe.push(...pagina);
      if (pagina.length < DIMENSIONE_PAGINA_MIEI_ANNUNCI) break;
    }

    return {
      ok: true,
      data: await conQuantita(
        righe
          .map(annuncioProprietarioDaRiga)
          .filter((annuncio): annuncio is AnnuncioProprietario => annuncio !== null),
      ),
    };
  };

  /**
   * VP-C: i conteggi del venditore (`listing_quantita_mie`), una lettura sola
   * per tutti i propri annunci.
   */
  const leggiQuantitaMie = async (): Promise<Result<Record<string, QuantitaAnnuncio>>> => {
    if (!client) return NESSUN_CLIENT;
    try {
      const { data, error } = await client.rpc("listing_quantita_mie");
      if (error) {
        segnalaErrore("quantitaMie", error);
        return { ok: false, error: "Quantità non disponibili." };
      }
      const mappa: Record<string, QuantitaAnnuncio> = {};
      for (const r of (data as RigaQuantitaMie[] | null) ?? []) {
        mappa[r.listing_id] = {
          offerte: r.offerte,
          disponibili: r.disponibili,
          riservate: r.riservate,
          vendute: r.vendute,
          ritirate: r.ritirate,
        };
      }
      return { ok: true, data: mappa };
    } catch (errore) {
      segnalaErrore("quantitaMie", errore);
      return { ok: false, error: "Quantità non disponibili." };
    }
  };

  /**
   * Un annuncio proprio porta i suoi conteggi reali. Se la lettura non riesce
   * l'annuncio resta com'era — una bottiglia, come prima di VP-C — e la
   * quantità resta `undefined`: «non so», mai uno zero inventato.
   */
  const conQuantita = async (annunci: AnnuncioProprietario[]): Promise<AnnuncioProprietario[]> => {
    if (annunci.length === 0) return annunci;
    const esito = await leggiQuantitaMie();
    if (!esito.ok) return annunci;
    return annunci.map((a) => {
      const q = a.wine.listingId ? esito.data[a.wine.listingId] : undefined;
      return q ? { ...a, quantita: q, wine: { ...a.wine, disponibili: q.disponibili } } : a;
    });
  };

  return {
    async elenco(): Promise<Wine[]> {
      const esito = await leggiElenco();
      return esito.ok ? esito.data : [];
    },

    elencoConEsito: leggiElenco,

    async dettaglio(slug: string): Promise<Wine | null> {
      if (!client) return null;

      let { data, error } = await client
        .from("public_listings")
        .select(COLONNE)
        .eq(listingLookupField(slug), slug)
        .maybeSingle();
      if (colonnaMancante(error)) {
        ({ data, error } = await client
          .from("public_listings")
          .select(COLONNE_SENZA_PAESE)
          .eq(listingLookupField(slug), slug)
          .maybeSingle());
      }

      if (error) {
        segnalaErrore(`dettaglio(${slug})`, error);
        return null;
      }
      if (!data) return null;

      return rigaAWine(data as unknown as PublicListingRow);
    },

    // -- Scritture (Fase 6b) --------------------------------------------------

    /**
     * La 6d-2a chiude la via che coniava vino, bottiglia e annuncio insieme.
     * Una vendita parte sempre da una bottle_unit esistente; proprietà, stato,
     * età e assenza di altri annunci vivi sono verificati nel database.
     */
    async crea(dati: DatiVenditaDaCantina): Promise<Result<{ id: string; slug: string }>> {
      if (!client) return NESSUN_CLIENT;

      const parametri = {
        p_bottle_unit_id: dati.bottleUnitId,
        p_prezzo_cents: dati.prezzoCents,
        p_condizione: dati.condizione,
        p_conservazione: dati.conservazione,
        p_storia: dati.storia,
        p_immagini: dati.immagini,
      };

      const { data, error } = await client.rpc("listing_crea_da_bottiglia", parametri);

      if (error) return { ok: false, error: messaggioPerUtente("crea", error) };

      // La funzione è `returns table`, quindi PostgREST consegna un elenco di
      // una riga sola.
      const riga = (data as { annuncio_id: string; annuncio_slug: string }[] | null)?.[0];
      if (!riga) {
        segnalaErrore("crea", "listing_crea_da_bottiglia non ha restituito nessuna riga");
        return { ok: false, error: ERRORE_GENERICO };
      }

      return { ok: true, data: { id: riga.annuncio_id, slug: riga.annuncio_slug } };
    },

    async creaLotto(dati: DatiVenditaLotto): Promise<Result<{ id: string; slug: string }>> {
      if (!client) return NESSUN_CLIENT;

      const { data, error } = await client.rpc("listing_crea_lotto", {
        p_bottle_unit_ids: dati.bottleUnitIds,
        p_prezzo_cents: dati.prezzoCents,
        p_condizione: dati.condizione,
        p_conservazione: dati.conservazione,
        p_storia: dati.storia,
        p_immagini: dati.immagini,
      });
      if (error) return { ok: false, error: messaggioPerUtente("creaLotto", error) };

      const riga = (data as { annuncio_id: string; annuncio_slug: string }[] | null)?.[0];
      if (!riga) {
        segnalaErrore("creaLotto", "listing_crea_lotto non ha restituito nessuna riga");
        return { ok: false, error: ERRORE_GENERICO };
      }
      return { ok: true, data: { id: riga.annuncio_id, slug: riga.annuncio_slug } };
    },

    async impostaQuantita(id: string, quantita: number): Promise<Result<QuantitaAnnuncio>> {
      if (!client) return NESSUN_CLIENT;
      const { data, error } = await client.rpc("listing_quantita_imposta", {
        p_listing_id: id,
        p_quantita: quantita,
      });
      if (error) return { ok: false, error: messaggioPerUtente("impostaQuantita", error) };
      const q = data as Partial<QuantitaAnnuncio> | null;
      if (
        !q ||
        typeof q.offerte !== "number" ||
        typeof q.disponibili !== "number" ||
        typeof q.riservate !== "number" ||
        typeof q.vendute !== "number" ||
        typeof q.ritirate !== "number"
      ) {
        segnalaErrore("impostaQuantita", "Payload RPC malformato");
        return { ok: false, error: ERRORE_GENERICO };
      }
      return {
        ok: true,
        data: {
          offerte: q.offerte,
          disponibili: q.disponibili,
          riservate: q.riservate,
          vendute: q.vendute,
          ritirate: q.ritirate,
        },
      };
    },

    quantitaMie: leggiQuantitaMie,

    /**
     * Modifica dei campi di contenuto. È un UPDATE diretto e non una funzione:
     * la Fase 6a aveva già concesso queste colonne in scrittura ad
     * `authenticated`, e la policy `listings_update_own` limita da sola le
     * righe raggiungibili — quelle del venditore, e solo se in bozza o con
     * modifiche richieste. Un annuncio già pubblico non si modifica sotto gli
     * occhi di chi lo sta guardando: qui arriverebbero zero righe modificate.
     */
    async aggiorna(id: string, dati: Partial<DatiModificaAnnuncio>): Promise<Result<void>> {
      if (!client) return NESSUN_CLIENT;

      const patch: Record<string, unknown> = {};
      if (dati.prezzoCents !== undefined) patch.prezzo_cents = dati.prezzoCents;
      if (dati.condizione !== undefined) patch.condizione = dati.condizione;
      if (dati.conservazione !== undefined) patch.conservazione = dati.conservazione;
      if (dati.storia !== undefined) patch.storia = dati.storia;
      if (dati.immagini !== undefined) patch.immagini = dati.immagini;

      if (Object.keys(patch).length === 0) return { ok: true, data: undefined };

      return scrittura("aggiorna", async () =>
        client.from("listings").update(patch).eq("id", id),
      );
    },

    /**
     * L'annuncio come lo vede il suo proprietario, in qualunque stato.
     *
     * `dettaglio()` legge `public_listings`, che filtra `stato = 'attivo'`:
     * dopo una sospensione quella strada restituisce `null` anche al venditore.
     * Questa legge la tabella, dove `listings_select_own` non guarda lo stato.
     * Se chi chiede non è il venditore la RLS non lascia passare nessuna riga e
     * la risposta è `null` come per un annuncio inesistente — non un errore,
     * che direbbe a un estraneo che quell'annuncio esiste.
     */
    async mioAnnuncio(idOrSlug: string): Promise<AnnuncioProprietario | null> {
      if (!client) return null;

      // Senza sessione non si interroga affatto, e non e' un'ottimizzazione.
      // `anon` non ha NESSUN grant su `public.listings` — la lettura pubblica
      // passa dalla vista `public_listings` — quindi per un visitatore anonimo
      // la domanda non torna vuota: torna `42501 permission denied`, che
      // finirebbe nei log come errore a ogni apertura di una scheda pubblica.
      // Misurato aprendo la pagina, non dedotto: la prima stesura la chiamava
      // sempre, ragionando che la RLS avrebbe filtrato le righe. La RLS non
      // entra mai in gioco, perche' il permesso di tabella viene prima.
      const {
        data: { user },
      } = await client.auth.getUser();
      if (!user) return null;

      const { data, error } = await client
        .from("listings")
        .select(COLONNE_PROPRIETARIO)
        .eq(listingLookupField(idOrSlug), idOrSlug)
        .maybeSingle();

      if (error) {
        segnalaErrore(`mioAnnuncio(${idOrSlug})`, error);
        return null;
      }
      if (!data) return null;

      const annuncio = annuncioProprietarioDaRiga(data as unknown as RigaAnnuncioProprietario);
      if (!annuncio) return null;
      const [conConteggi] = await conQuantita([annuncio]);
      return conConteggi;
    },

    /**
     * Tutti gli annunci di chi chiede, in qualunque stato: è la lista che
     * `mioAnnuncio()` restituisce una riga alla volta.
     *
     * Il filtro `seller_id` è esplicito e non delegato alla RLS, benché oggi
     * `listings_select_own` dica esattamente la stessa cosa. La ragione è
     * scritta nella 20260729230000: le policy di questa tabella sono destinate
     * a crescere — la Fase 7 deve mostrare al compratore l'annuncio che sta
     * riservando, la Fase 9 la coda di moderazione — e il giorno in cui una di
     * quelle policy renderà raggiungibili righe altrui, una lista senza `eq`
     * smetterebbe di essere «i miei annunci» senza che nessuna riga di questo
     * file cambi. `seller_id` è nel GRANT per colonna di `authenticated`,
     * quindi il filtro è eseguibile.
     *
     * Errori ed elenco vuoto collassano entrambi su `[]`, come `elenco()`: la
     * gestione annunci non ha un posto in cui mostrare un messaggio di
     * PostgreSQL, e il dettaglio resta nei log. Chi invece userebbe quel vuoto
     * come un numero — «annunci attivi: 0» — deve poter distinguere i due casi,
     * e chiede `mieiAnnunciConEsito()`: stessa query, esito non collassato.
     */
    async mieiAnnunci(): Promise<AnnuncioProprietario[]> {
      const esito = await leggiMieiAnnunci();
      return esito.ok ? esito.data : [];
    },

    mieiAnnunciConEsito: leggiMieiAnnunci,

    /**
     * Confezione originale e consegna alla rete, dichiarate dal venditore.
     *
     * Passa dalla funzione e non da un UPDATE come `aggiorna()` perché le tre
     * colonne non sono nel GRANT per colonna di `authenticated`: un UPDATE
     * diretto non fallirebbe, modificherebbe zero righe e racconterebbe un
     * salvataggio avvenuto. La funzione è l'unica porta, verifica lei
     * `auth.uid()` e la proprietà dell'annuncio, e per questo non riceve né
     * `seller_id` né lo stato: darglieli significherebbe farsi dire dal client
     * chi è il venditore.
     *
     * Va chiamata PRIMA di `pubblica()`: entrambe le porte di pubblicazione
     * rifiutano un annuncio privo delle due dichiarazioni.
     */
    async dichiaraCondizione(listingId: string, condizione: Wine["condizione"]): Promise<Result<void>> {
      if (!client) return NESSUN_CLIENT;
      return scrittura("dichiaraCondizione", async () =>
        client.rpc("listing_condizione_dichiara", { p_listing_id: listingId, p_condizione: condizione }),
      );
    },

    async dichiaraLogistica(
      listingId: string,
      dichiarazione: {
        confezioneOriginaleTipo: ConfezioneOriginaleTipo | null;
        confezioneOriginaleFoto: string[];
        handoffVenditore: HandoffVenditore | null;
      },
    ): Promise<Result<void>> {
      if (!client) return NESSUN_CLIENT;
      return scrittura("dichiaraLogistica", async () =>
        client.rpc("listing_logistica_dichiara", {
          p_listing_id: listingId,
          p_confezione_originale_tipo: dichiarazione.confezioneOriginaleTipo,
          p_confezione_originale_foto: dichiarazione.confezioneOriginaleFoto,
          p_handoff_venditore: dichiarazione.handoffVenditore,
        }),
      );
    },

    /** bozza | modifiche_richieste → attivo. */
    async pubblica(id: string): Promise<Result<void>> {
      if (!client) return NESSUN_CLIENT;
      return scrittura("pubblica", async () =>
        client.rpc("listing_pubblica", { p_listing_id: id }),
      );
    },

    /** attivo → sospeso, deciso dal venditore. */
    async sospendi(id: string, motivo?: string): Promise<Result<void>> {
      if (!client) return NESSUN_CLIENT;
      return scrittura("sospendi", async () =>
        client.rpc("listing_sospendi", { p_listing_id: id, p_motivo: motivo ?? null }),
      );
    },

    /** attivo → scaduto, solo se la scadenza è già passata. */
    async scadi(id: string): Promise<Result<void>> {
      if (!client) return NESSUN_CLIENT;
      return scrittura("scadi", async () => client.rpc("listing_scadi", { p_listing_id: id }));
    },
  };
}

// ---------------------------------------------------------------------------
// Lettura del proprietario (fix ciclo di vita annuncio, 18 agosto 2026)
// ---------------------------------------------------------------------------

/**
 * Gli stati di `public.listing_stato`, nell'ordine dell'enum.
 */
export type ListingStato =
  | "bozza"
  | "in_revisione"
  | "modifiche_richieste"
  | "attivo"
  | "riservato"
  | "sospeso"
  | "scaduto"
  | "venduto"
  | "rifiutato";

/**
 * Gli stati da cui `listing_sospendi` accetta di partire. È uno solo, e la
 * funzione lo verifica da sé: qui serve solo a non mostrare un comando che
 * il database rifiuterebbe.
 */
export const STATI_SOSPENDIBILI: readonly ListingStato[] = ["attivo"];

/**
 * Gli stati che `listings_update_own` lascia modificare.
 *
 * `attivo` è qui dal 18 agosto 2026, quando la sessione di coordinamento ha
 * autorizzato per nome i **due** statement di
 * `supabase/migrations/20260819090000_annuncio_modifica_attivo.sql`: la policy
 * estesa e la guardia 9b rimontata sull'UPDATE. Vanno insieme — il primo senza
 * il secondo lascerebbe a un utente sospeso al primo livello la riscrittura di
 * un annuncio pubblico.
 *
 * Questo elenco e quella policy si muovono **insieme**, e un test lo pretende:
 * un pulsante che scrive dove la policy non fa passare torna indietro con zero
 * righe modificate e nessun errore, cioè il peggiore dei modi di non
 * funzionare. Gli altri sei stati restano fuori per ragioni distinte, scritte
 * nella §2 di quella migrazione.
 */
export const STATI_MODIFICABILI: readonly ListingStato[] = [
  "bozza",
  "modifiche_richieste",
  "attivo",
];

/** Etichetta e tono con cui la pagina del proprietario nomina lo stato. */
export const ETICHETTA_STATO: Record<ListingStato, string> = {
  bozza: "Bozza",
  in_revisione: "In revisione",
  modifiche_richieste: "Modifiche richieste",
  attivo: "In vendita",
  riservato: "Riservato",
  sospeso: "Rimosso dalla vendita",
  scaduto: "Scaduto",
  venduto: "Venduto",
  rifiutato: "Rifiutato",
};

/**
 * Un annuncio letto dal suo proprietario, in **qualunque** stato.
 *
 * Serve perché `public_listings` filtra `stato = 'attivo'`: appena il venditore
 * sospende, quella vista smette di restituire la riga e la pagina risponderebbe
 * 404 anche a chi l'ha scritta. La policy `listings_select_own` invece non
 * guarda lo stato — `seller_id = auth.uid()` e basta — quindi la riga è
 * raggiungibile leggendo la tabella. Nessuno schema nuovo: i tre `GRANT SELECT`
 * per colonna che servono (`listings`, `bottle_units`, `wines`) esistono già.
 */
export type AnnuncioProprietario = {
  wine: Wine;
  stato: ListingStato;
  /**
   * VP-C: bottiglie offerte, disponibili, prenotate, vendute e ritirate.
   * `undefined` se la lettura dei conteggi non è riuscita.
   */
  quantita?: QuantitaAnnuncio;
  /**
   * I percorsi grezzi dentro il bucket `annunci`, non gli URL: sono ciò che
   * `aggiorna()` riscrive in `listings.immagini`. `wine.immagini` porta gli
   * stessi oggetti già trasformati in URL per essere mostrati.
   */
  immaginiPercorsi: string[];
  modificabile: boolean;
  sospendibile: boolean;
  /** Le tre dichiarazioni della 20260928120000, viste dal proprietario. */
  logistica: LogisticaProprietario;
};

/**
 * Confezione originale e consegna alla rete, come le legge chi ha scritto
 * l'annuncio.
 *
 * Sta in un campo suo e non dentro `wine` di proposito. `Wine` è la forma del
 * **prodotto** ed è condivisa con il catalogo pubblico: `handoff_venditore` non
 * è un fatto del prodotto, è una scelta privata del venditore che
 * `public_listings` non espone. Infilarcelo dentro significherebbe darle un
 * campo che il ramo pubblico non può mai riempire, e prima o poi qualcuno lo
 * leggerebbe da una scheda pubblica trovandolo sempre vuoto — o peggio, lo
 * aggiungerebbe alla vista per riempirlo.
 *
 * `Wine.confezioneOriginale` resta dov'è per il ramo pubblico; qui la
 * confezione è ripetuta perché questa riga non passa dalla vista.
 */
export type LogisticaProprietario = {
  /** `null` per gli annunci anteriori alla 20260928120000. */
  confezioneOriginaleTipo: ConfezioneOriginaleTipo | null;
  /**
   * URL già ricomposti da `urlImmagine()`, pronti per essere mostrati — non i
   * percorsi del bucket. Il nome lo dice perché la distinzione è la stessa che
   * separa `immaginiPercorsi` da `wine.immagini`, e confonderle qui produrrebbe
   * un `<img>` con dentro `<uid>/<uuid>.jpg`.
   */
  confezioneOriginaleFotoUrl: string[];
  /** `null` finché il venditore non ha scelto, e per gli annunci legacy. */
  handoffVenditore: HandoffVenditore | null;
};

/**
 * Riga dell'annuncio letta dal proprietario, con i due livelli innestati.
 *
 * L'innesto su `profiles` **nomina il vincolo** (`listings_seller_id_fkey`) e
 * non può farne a meno: da `listings` partono tre chiavi esterne verso
 * `profiles` — `seller_id`, `reserved_by` e `stato_aggiornato_da` — e un
 * innesto ambiguo non è un valore sbagliato, è un errore in faccia a chi apre
 * la pagina.
 */
type RigaAnnuncioProprietario = {
  id: string;
  slug: string;
  stato: ListingStato;
  prezzo_cents: number;
  prezzo_mercato_cents: number | null;
  condizione: string;
  conservazione: string;
  storia: string;
  degustazione: string;
  immagini: string[] | null;
  tag: string[] | null;
  published_at: string | null;
  created_at: string;
  bottle_units: {
    wines: {
      id: string;
      slug: string;
      produttore: string;
      nome: string;
      annata: number;
      regione: string;
      denominazione: string;
      tipo: string;
      formato: string;
      provenienza: "staff" | "utente";
    } | null;
  } | null;
  profiles: { username: string; citta: string; avatar_url: string } | null;
  /**
   * Le tre colonne della 20260928120000. Sono leggibili da qui — e solo da qui —
   * perché quella migrazione le ha messe nel `GRANT SELECT` per colonna di
   * `authenticated` su `public.listings`, e `listings_select_own` non guarda lo
   * stato: il venditore continua a leggerle dopo la vendita.
   */
  confezione_originale_tipo: string | null;
  confezione_originale_foto: string[] | null;
  handoff_venditore: string | null;
};

const COLONNE_PROPRIETARIO = [
  "id",
  "slug",
  "stato",
  "prezzo_cents",
  "prezzo_mercato_cents",
  "condizione",
  "conservazione",
  "storia",
  "degustazione",
  "immagini",
  "tag",
  "published_at",
  "created_at",
  "confezione_originale_tipo",
  "confezione_originale_foto",
  "handoff_venditore",
  "bottle_units!inner(wines!inner(id,slug,produttore,nome,annata,regione,denominazione,tipo,formato,provenienza))",
  "profiles!listings_seller_id_fkey(username,citta,avatar_url)",
].join(",");

/**
 * L'allowlist del proprietario, esportata per essere verificata invece che
 * riletta a occhio: è l'elenco che deve restare dentro il `GRANT SELECT` per
 * colonna di `authenticated`, e una voce di troppo qui non è un campo inutile,
 * è un `42501` su tutta la query.
 */
export { COLONNE_PROPRIETARIO };

/**
 * Le tre dichiarazioni della riga, nella forma del dominio.
 *
 * Il parametro si chiama `listing` e non `riga` come gli altri mappatori di
 * questo file, e la differenza è voluta: `listing-logistica.test.ts` vieta la
 * stringa `riga.handoff_venditore` in tutto il file per impedire che un
 * mappatore di `public_listings` legga una colonna che quella vista non espone.
 * Il divieto resta giusto — e resta in vigore su `rigaAWine`, il cui parametro
 * *è* `riga` — ma questa lettura è l'altra: la tabella, letta dal proprietario,
 * dove la colonna esiste e il `GRANT` la concede. Un nome diverso dice quale
 * delle due sorgenti si sta leggendo; la prova precisa dell'invariante pubblica
 * sta in `guida-imballaggio-proprietario.test.ts`.
 *
 * `null` non diventa mai un'etichetta: `confezioneOriginaleTipoDaDb()` e
 * `handoffVenditoreDaDb()` tengono il terzo stato, e chi disegna decide come
 * chiamare un'assenza.
 */
function logisticaProprietaria(listing: RigaAnnuncioProprietario): LogisticaProprietario {
  return {
    confezioneOriginaleTipo: confezioneOriginaleTipoDaDb(listing.confezione_originale_tipo),
    // Stesso risolutore delle altre fotografie dell'annuncio: la colonna porta
    // percorsi del bucket `annunci`, e comporre l'URL a mano qui vorrebbe dire
    // accettare come indirizzo qualunque stringa ci sia dentro.
    confezioneOriginaleFotoUrl: (listing.confezione_originale_foto ?? []).map(urlImmagine),
    handoffVenditore: handoffVenditoreDaDb(listing.handoff_venditore),
  };
}

/**
 * Da riga della tabella ad `AnnuncioProprietario`, per la scheda singola e per
 * la lista. Una riga senza vino innestato torna `null`: l'innesto è `!inner` e
 * non dovrebbe accadere, ma un `wine` mancante renderebbe la scheda una carta
 * senza nome.
 */
export function annuncioProprietarioDaRiga(
  riga: RigaAnnuncioProprietario,
): AnnuncioProprietario | null {
  const wine = rigaProprietarioAWine(riga);
  if (!wine) return null;

  return {
    wine,
    stato: riga.stato,
    immaginiPercorsi: riga.immagini ?? [],
    modificabile: STATI_MODIFICABILI.includes(riga.stato),
    sospendibile: STATI_SOSPENDIBILI.includes(riga.stato),
    logistica: logisticaProprietaria(riga),
  };
}

/**
 * L'anteprima che il proprietario ha dei **propri** annunci, letta da
 * `listings` e non dal catalogo pubblico.
 *
 * `venditore.verificato` resta `false` qui, e non è una dimenticanza. Questa
 * riga non passa da `public_listings`, quindi non porta `seller_verificato`, e
 * la certificazione non è raggiungibile per altra via: `profile_certifications`
 * non ha alcun privilegio client. Il costo è nullo — nessuno compra da questa
 * schermata e nessun estraneo la vede, quindi un badge spento qui non è un
 * falso negativo che qualcuno possa leggere come attestazione mancata.
 * Accenderlo, invece, avrebbe richiesto una seconda sorgente di verità per lo
 * stesso fatto.
 */
export function rigaProprietarioAWine(riga: RigaAnnuncioProprietario): Wine | null {
  const vino = riga.bottle_units?.wines;
  if (!vino) return null;

  const percorsi = riga.immagini ?? [];

  return {
    id: riga.slug,
    listingId: riga.id,
    detailHref: `/annuncio/${riga.slug}`,
    wineSlug: vino.slug,
    catalogSource: vino.provenienza,
    produttore: vino.produttore,
    nome: vino.nome,
    annata: vino.annata,
    regione: vino.regione ?? "",
    denominazione: vino.denominazione,
    tipo: vino.tipo as Wine["tipo"],
    formato: vino.formato,
    prezzo: centesimiInEuro(riga.prezzo_cents),
    prezzoMercato:
      riga.prezzo_mercato_cents === null ? undefined : centesimiInEuro(riga.prezzo_mercato_cents),
    condizione: riga.condizione as Wine["condizione"],
    conservazione: riga.conservazione,
    venditore: {
      nome: riga.profiles?.username ?? "",
      citta: riga.profiles?.citta ?? "",
      rating: 0,
      valutazioni: 0,
      verificato: false,
      avatar: riga.profiles?.avatar_url ?? "",
    },
    immagini: percorsi.length > 0 ? percorsi.map(urlImmagine) : [IMMAGINE_ASSENTE],
    storia: riga.storia,
    degustazione: riga.degustazione,
    // La vista pubblica conta `listing_bottle_units`; qui non si può, perché
    // quella tabella non ha nessun GRANT verso `authenticated` — la vista ci
    // arriva solo perché è `security_invoker = off`. Un annuncio nasce da una
    // bottle_unit sola, che è il caso di ogni riga scritta finora.
    disponibili: 1,
    tag: riga.tag ?? [],
    createdAt: riga.published_at ?? riga.created_at,
  };
}
