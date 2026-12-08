/**
 * Il profilo pubblico di un'altra persona, in sola lettura.
 *
 * NON HA `"use client"`, e non è una dimenticanza. La pagina che userà questo
 * servizio è una destinazione raggiunta da un link — da un annuncio, da un post
 * del Club — e va resa dal server: un profilo che esiste solo dopo l'idratazione
 * è un profilo che nessun motore di ricerca vede e che appare in ritardo a chi
 * lo apre. Il modulo prende quindi il client Supabase come parametro
 * (`creaPublicProfileService`) invece di procurarselo da
 * `@/lib/supabase/client`, che è un modulo browser: chi rende dal server passa
 * il proprio client, chi rende nel browser passa il suo. Nessuna delle due
 * strade è cablata qui.
 *
 * PERCHÉ UNA RPC E NON UNA TABELLA. `public.profiles` non è e non diventa
 * leggibile pubblicamente: la policy `profiles_select_own` resta l'unica, e la
 * migrazione 20260825180000 non l'allarga. La proiezione pubblica vive nello
 * schema `private`, dove PostgREST non arriva, e l'unica porta è
 * `public.profilo_pubblico(uuid)` — una funzione che prende un identificativo e
 * restituisce al massimo una riga. È la ragione per cui questo servizio non
 * può offrire un elenco nemmeno volendo: non esiste la chiamata.
 *
 * NIENTE DATI INVENTATI. La regola non è cambiata, è cambiato che cosa ha una
 * sorgente. La reputazione ora ce l'ha — `order_reviews`, scritta solo da chi
 * ha davvero comprato — e quindi entra; il conteggio arriva sempre, anche a
 * zero, perché «nessuna recensione» è un fatto misurato; le medie arrivano
 * `null` quando non c'è niente da mediare, perché 0/5 sarebbe un giudizio che
 * nessuno ha espresso. Non c'è ancora, e non va inventato, un livello o un
 * badge di fiducia che non sia calcolato da righe reali.
 */

import { codiceErrore } from "@/lib/errore-per-log";
import type { SupabaseClient } from "@supabase/supabase-js";
import { routes } from "@/config/routes";
import { riferimentoAvatarSicuro } from "@/lib/profilo/avatar";
import {
  COLONNE_ANNUNCIO_PUBBLICO,
  COLONNE_SENZA_PAESE,
  colonnaMancante,
  IMMAGINE_ASSENTE,
  rigaAWine,
  urlImmagine,
  type PublicListingRow,
} from "./listing-service";
import type { Esperienza } from "@/data/onboarding";
import type { Wine } from "@/data/wines";
import type {
  BottigliaCantinaPubblica,
  MedieRecensioni,
  ProfiloPubblico,
  PublicProfileService,
  PuntoValoreCantinaPubblica,
  QualificaProfessionalePubblica,
  RecensionePubblica,
  Result,
  ValoreCantinaPubblica,
} from "./types";

/** Vedi `profile-service.ts`: il nome delle variabili d'ambiente non è una cosa
 *  da dire a chi visita un profilo pubblico. */
const NOT_CONFIGURED_ERROR = "Questo profilo non è disponibile in questo momento.";

const LETTURA_FALLITA = "Non è stato possibile leggere questo profilo.";
const ANNUNCI_FALLITI = "Non è stato possibile leggere gli annunci di questa persona.";
const RECENSIONI_FALLITE = "Non è stato possibile leggere le recensioni di questa persona.";
const CANTINA_FALLITA = "Non è stato possibile leggere la Cantina di questa persona.";

/**
 * Il nome della funzione SQL, in un posto solo. La firma è
 * `profilo_pubblico(p_user_id uuid)` e restituisce le sette colonne
 * dell'allowlist: nessun parametro di ricerca, nessun limite, nessun offset —
 * aggiungerne uno qui non servirebbe a niente, perché la funzione non li ha.
 */
const RPC_PROFILO_PUBBLICO = "profilo_pubblico";

/**
 * L'elenco paginato delle recensioni ricevute. È l'unica altra porta pubblica
 * del dominio: `order_reviews` non è leggibile se non si è parte dell'ordine, e
 * la proiezione pubblica sta in `private`, dove PostgREST non arriva.
 */
const RPC_RECENSIONI_PUBBLICHE = "recensioni_pubbliche_elenco";

/** Quante recensioni per pagina, se il chiamante non lo dice. */
const RECENSIONI_PER_PAGINA = 10;

/**
 * La Cantina pubblica di quella persona: le bottiglie che ha deciso di
 * mostrare, una pagina per volta.
 *
 * È la terza porta pubblica del dominio e ha la stessa forma delle altre due:
 * un `uuid` e nient'altro che permetta di chiedere «chi ha bottiglie
 * pubbliche». `bottle_units` non è leggibile da `anon` — la 20260729230000 le
 * ha tolto ogni privilegio sulla tabella — e la proiezione pubblicabile sta in
 * `private.cantina_pubblica`, dove PostgREST non arriva. Non esiste una
 * chiamata che restituisca le bottiglie di due profili.
 */
const RPC_CANTINA_PUBBLICA = "cantina_pubblica_profilo";

/**
 * Quante bottiglie per pagina, se il chiamante non lo dice. Il profilo ne
 * mostra una pagina sola: una Cantina non è un catalogo da sfogliare dentro il
 * profilo di qualcun altro.
 */
const CANTINA_PER_PAGINA = 12;

/**
 * Il valore di riferimento aggregato della Cantina pubblica di quella persona.
 *
 * Quarta porta pubblica, stessa forma: un `uuid` e nient'altro. La sorgente
 * economica è `public.wine_reference_snapshots`, che `anon` non legge, e
 * l'aggregazione avviene dentro la funzione: da qui non passa nessuna riga per
 * bottiglia e nessun costo.
 *
 * NON ESISTE UN EQUIVALENTE PRIVATO DA RIUSARE. `cellar_portfolio_analitica()`
 * è la contabilità del proprietario, non prende un identificativo e non
 * potrebbe rispondere su un terzo; chiamarla qui sarebbe un errore di dominio
 * prima che di permessi.
 */
const RPC_VALORE_CANTINA_PUBBLICA = "cantina_pubblica_valore";

const VALORE_FALLITO = "Non è stato possibile leggere il valore di questa Cantina.";

/**
 * Un identificativo malformato non arriva al database.
 *
 * Non è una convalida di sicurezza — la barriera è la funzione SQL, non questa
 * riga — ma un modo di dare la risposta giusta: passare `"pippo"` a un
 * parametro `uuid` produce un errore PostgreSQL (`22P02`), che finirebbe nel
 * ramo «lettura fallita» e mostrerebbe un guasto dove invece c'è semplicemente
 * un indirizzo che non corrisponde a nessuno. Un id che non è un id non è un
 * profilo: è un «non trovato».
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const ESPERIENZE: readonly Esperienza[] = [
  "curioso",
  "appassionato",
  "collezionista",
  "esperto",
] as const;

function esperienzaValida(valore: unknown): Esperienza {
  return ESPERIENZE.includes(valore as Esperienza) ? (valore as Esperienza) : "curioso";
}

function testo(valore: unknown): string {
  return typeof valore === "string" ? valore : "";
}

function testoOpzionale(valore: unknown): string | null {
  return typeof valore === "string" && valore !== "" ? valore : null;
}

/**
 * PostgREST serializza `numeric` come stringa, per non perdere precisione: le
 * medie arrivano come `"4.33"`, non come `4.33`. Vanno convertite qui e non
 * stampate così come sono, altrimenti `toFixed` su una stringa esplode e un
 * confronto numerico mente.
 */
function numero(valore: unknown): number | null {
  if (typeof valore === "number") return Number.isFinite(valore) ? valore : null;
  if (typeof valore === "string" && valore.trim() !== "") {
    const n = Number(valore);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function intero(valore: unknown): number {
  const n = numero(valore);
  return n === null ? 0 : Math.trunc(n);
}

/**
 * Come `intero`, ma `null` resta `null`.
 *
 * Serve dove l'assenza di misura è un fatto da mostrare — «riferimento non
 * ancora disponibile» — e non un conteggio a zero. `intero` va bene per una
 * annata mancante; qui trasformerebbe «non lo sappiamo» in «sono zero
 * bottiglie», che è un'affermazione diversa e falsa.
 */
function interoOpzionale(valore: unknown): number | null {
  const n = numero(valore);
  return n === null ? null : Math.trunc(n);
}

/**
 * Errori: al chiamante arriva un messaggio in italiano, mai quello di
 * PostgreSQL. Il dettaglio resta nei log, dove serve a chi ripara.
 */
function segnalaErrore(operazione: string, errore: unknown): void {
  console.error(`[PublicProfileService] ${operazione} fallita:`, codiceErrore(errore));
}

/**
 * Da riga della RPC a `ProfiloPubblico`.
 *
 * L'avatar passa da `riferimentoAvatarSicuro(valore, userId)` e non viene
 * copiato così com'è, benché sia lo stesso valore che il database ha appena
 * restituito. `profiles.avatar_url` è scrivibile dall'interessato tramite
 * `profiles_update_own`: è un campo di testo che una persona controlla, quindi
 * una riga può contenere un URL esterno o il percorso della cartella di
 * qualcun altro. La fondazione avatar CHIUSA verifica entrambe le cose —
 * catalogo dei preset, oppure cartella che coincide con `user_id` — e qui si
 * riusa invece di riscriverla. Ciò che non supera la verifica diventa stringa
 * vuota, che `risolviAvatarPersona` traduce nella silhouette: nessuna richiesta
 * di rete verso un indirizzo scelto da un utente, e nessuna immagine rotta.
 *
 * Le colonne sono quelle che la funzione dichiara. Non c'è una mappatura per
 * `email`, `dob`, `stato_utente` o le certificazioni perché la RPC non le
 * restituisce: non sono state omesse qui, non arrivano proprio.
 *
 * La spunta e i badge arrivano dalla STESSA riga. Non c'è una seconda chiamata
 * per le qualifiche, e non deve nascerne una: una pagina di profilo è un uuid e
 * una lettura, e una RPC di badge interrogabile su un elenco di uuid sarebbe una
 * sonda su chi è verificato. `seller_verificato` non entra qui in nessuna forma:
 * è un attributo di annuncio e dice un'altra cosa.
 */
function mappaProfiloPubblico(riga: Record<string, unknown>): ProfiloPubblico {
  const userId = testo(riga.user_id);
  return {
    userId,
    username: testo(riga.username),
    bio: testo(riga.bio),
    citta: testo(riga.citta),
    provincia: testo(riga.provincia),
    esperienza: esperienzaValida(riga.esperienza),
    avatarUrl: riferimentoAvatarSicuro(testo(riga.avatar_url), userId) ?? "",
    professionistaVerificato: riga.professionista_verificato === true,
    qualificheProfessionali: mappaQualifichePubbliche(riga.qualifiche_professionali),
    recensioniTotali: intero(riga.recensioni_totali),
    recensioniMedie: mappaMedie(riga.recensioni_medie),
  };
}

/**
 * Le medie, o `null`.
 *
 * `null` è la risposta del database quando non c'è nessuna recensione, e
 * **resta** `null` fin qui: non diventa un oggetto di zeri lungo la strada.
 * Diventa `null` anche quando una delle quattro medie manca o non è un numero,
 * perché mezze medie non sono un riepilogo — sono un riepilogo sbagliato.
 */
function mappaMedie(valore: unknown): MedieRecensioni | null {
  if (typeof valore !== "object" || valore === null) return null;
  const riga = valore as Record<string, unknown>;
  const voto = numero(riga.voto);
  const conformita = numero(riga.conformita);
  const imballaggio = numero(riga.imballaggio);
  const comunicazione = numero(riga.comunicazione);
  if (voto === null || conformita === null || imballaggio === null || comunicazione === null) {
    return null;
  }
  return { voto, conformita, imballaggio, comunicazione };
}

/**
 * Una recensione pubblica, copiata campo per campo.
 *
 * Stessa ragione della copia esplicita dei badge: la funzione SQL restituisce
 * già solo le colonne ammesse — non c'è `order_id` nella vista sorgente, quindi
 * non c'è niente dell'ordine da filtrare — ma una colonna aggiunta un giorno
 * alla firma non arriverebbe in interfaccia per il solo fatto di essere stata
 * aggiunta. L'avatar dell'autore passa dalla stessa verifica del profilo: è un
 * campo che l'interessato controlla.
 */
function mappaRecensionePubblica(riga: Record<string, unknown>): RecensionePubblica {
  const autoreId = testo(riga.autore_id);
  const rispostaTesto = testoOpzionale(riga.risposta_testo);
  const rispostaCreatedAt = testoOpzionale(riga.risposta_created_at);
  return {
    id: testo(riga.review_id),
    voto: intero(riga.voto),
    conformita: intero(riga.conformita),
    imballaggio: intero(riga.imballaggio),
    comunicazione: intero(riga.comunicazione),
    testo: testoOpzionale(riga.testo),
    createdAt: testo(riga.created_at),
    autore: {
      userId: autoreId,
      username: testo(riga.autore_username),
      avatarUrl: riferimentoAvatarSicuro(testo(riga.autore_avatar_url), autoreId) ?? "",
    },
    risposta:
      rispostaTesto !== null && rispostaCreatedAt !== null
        ? { testo: rispostaTesto, createdAt: rispostaCreatedAt }
        : null,
  };
}

/**
 * I badge pubblici, copiati campo per campo.
 *
 * COPIA ESPLICITA E NON UN CAST. Il database restituisce già la sola allowlist —
 * `private.qualifiche_professionali_valide` non contiene nemmeno
 * `credential_reference` — ma qui si riscrive comunque l'oggetto: una colonna
 * aggiunta un giorno alla vista non arriverebbe in interfaccia per il solo fatto
 * di essere stata aggiunta. Un elemento che non è un oggetto o che non ha un
 * titolo viene scartato invece di diventare un badge vuoto.
 */
function mappaQualifichePubbliche(valore: unknown): QualificaProfessionalePubblica[] {
  if (!Array.isArray(valore)) return [];
  const badge: QualificaProfessionalePubblica[] = [];
  for (const voce of valore) {
    if (typeof voce !== "object" || voce === null) continue;
    const riga = voce as Record<string, unknown>;
    const titolo = testo(riga.titolo);
    if (titolo === "") continue;
    badge.push({
      titolo,
      enteEmittente: testo(riga.ente_emittente),
      paese: testoOpzionale(riga.paese),
      issuedOn: testoOpzionale(riga.issued_on),
      expiresOn: testoOpzionale(riga.expires_on),
    });
  }
  return badge;
}

/**
 * Una bottiglia della Cantina pubblica, copiata campo per campo.
 *
 * LA COPIA ESPLICITA È LA SECONDA BARRIERA, non la prima. La prima è la
 * funzione SQL, che restituisce quattordici colonne e non ne conosce altre; ma
 * `bottle_units` è la tabella più privata del progetto — note personali,
 * posizione nello scaffale, costo d'acquisto, fotografie in un bucket chiuso —
 * e una colonna aggiunta un giorno alla firma della funzione non deve poter
 * arrivare in interfaccia per il solo fatto di essere stata aggiunta. Qui
 * passano queste e nient'altro.
 *
 * L'IMMAGINE. `bottle_units.immagini` sta nel bucket privato `cantina` e non
 * entra in questa fase: renderlo leggibile vorrebbe dire o aprire il bucket —
 * mai — o firmare URL a tempo per ogni visitatore anonimo, che è un meccanismo
 * che oggi non esiste e non va improvvisato per una prima versione. Quando la
 * bottiglia ha un annuncio attivo, le sue fotografie sono già pubbliche e si
 * riusano; altrimenti resta il segnaposto Vinea, lo stesso degli annunci senza
 * foto.
 */
function mappaBottigliaCantinaPubblica(riga: Record<string, unknown>): BottigliaCantinaPubblica {
  const immaginiAnnuncio = Array.isArray(riga.listing_immagini)
    ? riga.listing_immagini.filter((v): v is string => typeof v === "string")
    : [];
  const slugAnnuncio = testoOpzionale(riga.listing_slug);

  return {
    id: testo(riga.bottle_unit_id),
    wineSlug: testo(riga.wine_slug),
    produttore: testo(riga.produttore),
    nome: testo(riga.nome),
    annata: intero(riga.annata),
    regione: testo(riga.regione),
    denominazione: testo(riga.denominazione),
    tipo: tipoValido(riga.tipo),
    formato: testo(riga.formato),
    // La funzione SQL non restituisce `consumata`: la esclude nel proprio
    // corpo. Qui si difende comunque il tipo invece di fidarsi, perché è ciò
    // che decide quale badge disegna la scheda.
    stato: riga.bottiglia_stato === "aperta" ? "aperta" : "chiusa",
    annuncio:
      slugAnnuncio === null
        ? null
        : { slug: slugAnnuncio, href: routes.annuncio(encodeURIComponent(slugAnnuncio)) },
    immagine: immaginiAnnuncio.length > 0 ? urlImmagine(immaginiAnnuncio[0]) : IMMAGINE_ASSENTE,
  };
}

/**
 * La forma chiusa, usata quando il valore non c'è: preferenza disattivata,
 * profilo non pubblico, identificativo che non è un identificativo, payload che
 * non si riconosce.
 *
 * È la stessa riga che la funzione SQL restituisce nel ramo OFF, ricostruita qui
 * così che ogni strada di fallimento converga su una risposta sola. Gli
 * aggregati sono `null` e non `0`: «non visibile» non è «vale zero euro», e
 * `serie: []` non è «il valore è rimasto piatto».
 */
const VALORE_NON_VISIBILE: ValoreCantinaPubblica = {
  visibile: false,
  generatoAt: null,
  valoreRiferimentoCents: null,
  bottigliePubbliche: null,
  bottiglieConRiferimento: null,
  copertura: null,
  serie: [],
};

const COPERTURE: readonly NonNullable<ValoreCantinaPubblica["copertura"]>[] = [
  "completa",
  "parziale",
  "non_disponibile",
] as const;

function coperturaValida(valore: unknown): ValoreCantinaPubblica["copertura"] {
  return COPERTURE.includes(valore as NonNullable<ValoreCantinaPubblica["copertura"]>)
    ? (valore as NonNullable<ValoreCantinaPubblica["copertura"]>)
    : null;
}

/**
 * Da `serie jsonb` a punti tipati.
 *
 * Difensivo su ogni elemento: il campo è `jsonb`, cioè l'unico pezzo della
 * risposta di cui il tipo di colonna non garantisce la forma. Un punto senza
 * `at` viene scartato invece di ricevere una data inventata — senza istante non
 * si può collocare su un asse — mentre `valoreCents` nullo resta nullo, perché
 * è esattamente ciò che il database dice quando a quell'istante nessuna
 * posizione aveva un riferimento noto.
 */
function mappaSerieValorePubblica(valore: unknown): PuntoValoreCantinaPubblica[] {
  if (!Array.isArray(valore)) return [];

  return valore
    .filter((p): p is Record<string, unknown> => typeof p === "object" && p !== null)
    .map((p) => ({
      at: testo(p.at),
      valoreCents: numero(p.valoreCents),
      coperte: intero(p.coperte),
      scoperte: intero(p.scoperte),
    }))
    .filter((p) => p.at !== "");
}

/**
 * Da riga della RPC a `ValoreCantinaPubblica`, campo per campo.
 *
 * `visibile` è l'unico interruttore e si legge in positivo: qualunque cosa che
 * non sia `true` — `false`, `null`, una stringa, un campo assente — porta alla
 * forma chiusa. Fosse scritto come `riga.visibile !== false`, un payload
 * malformato aprirebbe la porta invece di chiuderla.
 */
function mappaValoreCantinaPubblica(riga: Record<string, unknown>): ValoreCantinaPubblica {
  if (riga.visibile !== true) return VALORE_NON_VISIBILE;

  return {
    visibile: true,
    generatoAt: testoOpzionale(riga.generato_at),
    // `bigint`: PostgREST lo serializza come stringa quando supera il sicuro di
    // JavaScript, e `numero` accetta entrambe le forme. `null` sopravvive:
    // nessuna bottiglia con riferimento non fa un portafoglio da zero euro.
    valoreRiferimentoCents: numero(riga.valore_riferimento_cents),
    bottigliePubbliche: interoOpzionale(riga.bottiglie_pubbliche),
    bottiglieConRiferimento: interoOpzionale(riga.bottiglie_con_riferimento),
    copertura: coperturaValida(riga.copertura),
    serie: mappaSerieValorePubblica(riga.serie),
  };
}

const TIPI: readonly Wine["tipo"][] = ["Rosso", "Bianco", "Bollicine", "Rosato", "Dolce"] as const;

/**
 * `wines.tipo` è `text` con un `check`, non un enum: il vincolo vive nel
 * database e non nel tipo della colonna. Un valore fuori elenco non deve
 * diventare una classe CSS inesistente o un filtro che non esiste.
 */
function tipoValido(valore: unknown): Wine["tipo"] {
  return TIPI.includes(valore as Wine["tipo"]) ? (valore as Wine["tipo"]) : "Rosso";
}

export function creaPublicProfileService(client: SupabaseClient | null): PublicProfileService {
  return {
    async profilo(userId: string): Promise<Result<ProfiloPubblico | null>> {
      if (!client) return { ok: false, error: NOT_CONFIGURED_ERROR };
      if (!UUID.test(userId)) return { ok: true, data: null };

      const { data, error } = await client.rpc(RPC_PROFILO_PUBBLICO, { p_user_id: userId });

      if (error) {
        segnalaErrore("lettura del profilo pubblico", error);
        return { ok: false, error: LETTURA_FALLITA };
      }

      // La funzione restituisce un insieme, quindi PostgREST risponde con un
      // array. Zero righe significa «non esiste» oppure «non visibile» — la
      // persona è stata rimossa, o è chi guarda a esserlo — e i due casi
      // arrivano qui identici. È voluto: distinguerli direbbe a un visitatore
      // che quell'identificativo appartiene a qualcuno, e in che stato si
      // trova, cioè esattamente lo stato di moderazione che non è pubblico.
      const righe = Array.isArray(data) ? data : [];
      const riga = righe[0];
      if (!riga || typeof riga !== "object") return { ok: true, data: null };

      return { ok: true, data: mappaProfiloPubblico(riga as Record<string, unknown>) };
    },

    async annunciAttivi(userId: string): Promise<Result<Wine[]>> {
      if (!client) return { ok: false, error: NOT_CONFIGURED_ERROR };
      if (!UUID.test(userId)) return { ok: true, data: [] };

      // `public_listings` ha già tutto: filtra `stato = 'attivo'`, la scadenza e
      // lo stato del venditore dentro la propria definizione, ed espone
      // `seller_id`. Non serve — e non va creato — alcun oggetto di database per
      // questa sezione. Il filtro qui è una comodità di lettura, non una
      // barriera: le barriere sono nella vista.
      let { data, error } = await client
        .from("public_listings")
        .select(COLONNE_ANNUNCIO_PUBBLICO)
        .eq("seller_id", userId)
        .order("pubblicato_at", { ascending: false });
      // WI-EXECUTION-11: migration `wine_paese` non ancora applicata, la lettura ripiega senza quella colonna.
      if (colonnaMancante(error)) {
        ({ data, error } = await client
          .from("public_listings")
          .select(COLONNE_SENZA_PAESE)
          .eq("seller_id", userId)
          .order("pubblicato_at", { ascending: false }));
      }

      if (error) {
        segnalaErrore("lettura degli annunci attivi", error);
        return { ok: false, error: ANNUNCI_FALLITI };
      }

      // Un elenco vuoto è una risposta normale e non un errore: il profilo
      // pubblico esiste anche per chi non ha mai messo in vendita nulla, ed è
      // il motivo per cui questa lettura è separata da `profilo()` invece di
      // essere un suo campo.
      const righe = (data ?? []) as unknown as PublicListingRow[];
      return { ok: true, data: righe.map(rigaAWine) };
    },

    async recensioni(
      userId: string,
      opzioni?: { limite?: number; offset?: number },
    ): Promise<Result<RecensionePubblica[]>> {
      if (!client) return { ok: false, error: NOT_CONFIGURED_ERROR };
      if (!UUID.test(userId)) return { ok: true, data: [] };

      // Il limite e l'offset arrivano come sono: la funzione SQL taglia il
      // limite a 50 e riporta a zero un offset negativo nel proprio corpo. Un
      // parametro che parte da qui non decide quanto lavoro fa il database, e
      // ripetere il taglio in questo file darebbe una seconda regola da tenere
      // allineata alla prima.
      const { data, error } = await client.rpc(RPC_RECENSIONI_PUBBLICHE, {
        p_user_id: userId,
        p_limit: opzioni?.limite ?? RECENSIONI_PER_PAGINA,
        p_offset: opzioni?.offset ?? 0,
      });

      if (error) {
        segnalaErrore("lettura delle recensioni pubbliche", error);
        return { ok: false, error: RECENSIONI_FALLITE };
      }

      const righe = Array.isArray(data) ? data : [];
      return {
        ok: true,
        data: righe
          .filter((r): r is Record<string, unknown> => typeof r === "object" && r !== null)
          .map(mappaRecensionePubblica),
      };
    },

    async cantinaPubblica(
      userId: string,
      opzioni?: { limite?: number; offset?: number },
    ): Promise<Result<BottigliaCantinaPubblica[]>> {
      if (!client) return { ok: false, error: NOT_CONFIGURED_ERROR };
      if (!UUID.test(userId)) return { ok: true, data: [] };

      // Stessa divisione del lavoro delle recensioni: il limite parte da qui
      // come preferenza, ma è la funzione SQL a tagliarlo a 48 e a riportare a
      // zero un offset negativo. Ripetere il taglio qui darebbe due regole da
      // tenere allineate, e quella che conta è comunque l'altra.
      const { data, error } = await client.rpc(RPC_CANTINA_PUBBLICA, {
        p_user_id: userId,
        p_limit: opzioni?.limite ?? CANTINA_PER_PAGINA,
        p_offset: opzioni?.offset ?? 0,
      });

      if (error) {
        segnalaErrore("lettura della Cantina pubblica", error);
        return { ok: false, error: CANTINA_FALLITA };
      }

      // Zero righe non distingue «non ha bottiglie pubbliche» da «non è
      // visibile»: la funzione applica al proprietario la stessa regola di
      // `profilo_pubblico`, e i due casi arrivano qui identici. È lo stesso
      // silenzio deliberato della lettura del profilo.
      const righe = Array.isArray(data) ? data : [];
      return {
        ok: true,
        data: righe
          .filter((r): r is Record<string, unknown> => typeof r === "object" && r !== null)
          .map(mappaBottigliaCantinaPubblica),
      };
    },

    async valoreCantinaPubblica(userId: string): Promise<Result<ValoreCantinaPubblica>> {
      if (!client) return { ok: false, error: NOT_CONFIGURED_ERROR };
      // Un identificativo malformato non diventa un guasto: la porta chiusa è
      // già la risposta giusta, e non serve un errore PostgreSQL per darla.
      if (!UUID.test(userId)) return { ok: true, data: VALORE_NON_VISIBILE };

      // Un solo parametro, ed è tutto ciò che la funzione accetta: la guardia
      // SQL della 20260925220000 fallisce l'applicazione se la firma cresce.
      const { data, error } = await client.rpc(RPC_VALORE_CANTINA_PUBBLICA, {
        p_user_id: userId,
      });

      if (error) {
        segnalaErrore("lettura del valore della Cantina pubblica", error);
        return { ok: false, error: VALORE_FALLITO };
      }

      // `returns table` con una riga: PostgREST la consegna come array. Zero
      // righe non dovrebbe capitare — il ramo OFF restituisce comunque una riga
      // — ma se capita si chiude, non si inventa.
      const riga = Array.isArray(data) ? data[0] : data;
      if (typeof riga !== "object" || riga === null) {
        return { ok: true, data: VALORE_NON_VISIBILE };
      }

      return { ok: true, data: mappaValoreCantinaPubblica(riga as Record<string, unknown>) };
    },
  };
}
