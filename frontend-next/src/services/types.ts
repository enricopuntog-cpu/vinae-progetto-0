import type {
  ElencoPostVenditaAdmin,
  IntentoOrfanoAdmin,
  PostVenditaAccessorio,
  RimborsoDovutoAdmin,
} from "@/lib/accessori-postvendita/postvendita";
/**
 * Contratti servizio (solo interfacce per i domini ancora mock).
 * I tipi di dominio vivono in src/data/*.ts — qui riesportiamo solo le firme.
 *
 * AuthService è l'eccezione: dalla Fase 5a ha un'implementazione reale
 * (src/services/auth-service.ts, Supabase Auth) invece di restare uno stub.
 * L'interfaccia qui sotto è stata estesa rispetto alla versione originale di
 * frontend/src/services/types.ts con `username` in `registra()` (già
 * raccolto dal form di registrazione, necessario per popolare profiles.username)
 * e con `inviaMagicLink`, non previsto nella bozza originale.
 */

import type {
  Report,
  ReportStatus,
  ReportTargetType,
  ModAction,
  AuditEntry,
} from "@/data/moderation";
import type { Esperienza } from "@/data/onboarding";
import type {
  CellarBottle,
  StorageEnvironment,
  StorageModule,
  WineVintageMeta,
} from "@/data/cellar";
import type { Wine } from "@/data/wines";
import type {
  CategoriaAccessorio,
  CategoriaAdmin,
  DatiCategoriaAccessorio,
  DatiSchedaAccessorio,
  SchedaAccessorio,
  SchedaAccessorioAdmin,
  StatoAccessorio,
  StatoAmministrativo,
} from "@/lib/accessori/accessori";
import type {
  AnnuncioAccessorio,
  DatiAnnuncioAccessorio,
  PreventivoAnnuncioAccessori,
  StatoAnnuncioAccessorio,
  StatoInterruttoreAnnunci,
  StatoVenditaAccessori,
} from "@/lib/accessori-vendita/annunci-accessori";
import type {
  AzioneModerazione,
  CategoriaPubblicazione,
  DettaglioAnnuncioAdmin,
  FiltroAnnunciAdmin,
  RigaAnnuncioAdmin,
} from "@/lib/accessori-vendita/annunci-moderazione";
import type { AnnuncioPubblico } from "@/lib/accessori-vendita/annunci-pubblici";
import type { DestinazioneLogistica, StimaLogistica } from "@/lib/accessori-spedizione/stima";
import type { DisponibilitaAccessorio, OrdineAccessorio } from "@/lib/accessori-ordini/ordine";
import type {
  AccessorioPersonale,
  AccessorioPubblico,
  CategoriaTassonomia,
  DatiAccessorioPersonale,
  StatoCantinaAccessori,
  StatoInterruttoriCantina,
  VisibilitaAccessorio,
} from "@/lib/cantina-accessori/cantina-accessori";
import type { CodiceErroreAuth } from "@/lib/auth/errori-auth";
import type { ContestoRitornoAuth } from "@/lib/auth/ritorno-auth";
import type { QuestionnaireState } from "@/lib/market-validation/questionnaire";
import type { MetodiRiautenticazione } from "@/lib/auth/riautenticazione";
import type {
  ConfezioneOriginaleTipo,
  HandoffVenditore,
} from "@/lib/vendi/logistica-annuncio";

export type Result<T, E = string> = { ok: true; data: T } | { ok: false; error: E };

// ---- Market Validation -------------------------------------------------
export type MarketValidationParticipantCode = `V${number}`;

export type MarketValidationEventName =
  | "beta_started"
  | "marketplace_viewed"
  | "demo_listing_viewed"
  | "favorite_added"
  | "checkout_started"
  | "shipping_cost_viewed"
  | "checkout_beta_completed"
  | "sell_started"
  | "sell_photo_selected"
  | "sell_completed"
  | "ai_preview_viewed"
  | "ai_interest_clicked"
  | "club_viewed"
  | "cellar_viewed"
  | "beta_completed";

export type MarketValidationPriceBand = "15–30" | "30–60" | "60–100" | "100–200" | "200+";
export type MarketValidationDeviceCategory = "mobile" | "tablet" | "desktop";

export type MarketValidationEventMetadata = Readonly<{
  demo_listing_id?: `mv_demo_${string}`;
  price_cents?: number;
  price_band?: MarketValidationPriceBand;
  device_category?: MarketValidationDeviceCategory;
}>;

export type MarketValidationSession = Readonly<{
  sessionId: string;
  participantCode: MarketValidationParticipantCode;
  capability: string;
  startedAt: string;
  resumed: boolean;
}>;

/** Contratto esclusivo MV: nessuna porta commerciale entra in questa interfaccia. */
export interface MarketValidationService {
  startOrResume(
    participantCode: MarketValidationParticipantCode,
    capability: string,
  ): Promise<Result<MarketValidationSession>>;
  recordEvent(
    session: MarketValidationSession,
    eventName: Exclude<MarketValidationEventName, "beta_started">,
    metadata?: MarketValidationEventMetadata,
  ): Promise<Result<{ eventId: string }>>;
}

export type MarketValidationQuestionnaireState = QuestionnaireState;

/** Contratto QV2: sessioni chiuse e post completion restano leggibili/compilabili
 * per un periodo limitato; nessun grant tabella, nessun participant_code
 * scelto dal client. Nessuna porta commerciale entra in questa interfaccia. */
export interface MarketValidationQuestionnaireService {
  startOrResume(capability: string): Promise<
    Result<{
      session: MarketValidationSession;
      state: MarketValidationQuestionnaireState;
    }>
  >;
  read(
    sessionId: string,
    capability: string,
  ): Promise<
    Result<{
      state: MarketValidationQuestionnaireState;
    }>
  >;
  answer(
    sessionId: string,
    capability: string,
    question: string,
    answer: unknown,
  ): Promise<Result<{ answer_key: string }>>;
  finishPre(
    sessionId: string,
    capability: string,
  ): Promise<Result<unknown>>;
  finishPost(
    sessionId: string,
    capability: string,
  ): Promise<Result<unknown>>;
}

// ---- Auth --------------------------------------------------------------
// Google e Facebook aggiunti in Fase 5b. Client ID/Secret vivono solo nella
// dashboard Supabase: qui si nomina soltanto il provider.
export type OAuthProvider = "google" | "facebook";

/**
 * Il canale d'errore dei flussi di ingresso porta un **codice** e non un testo
 * (D5). Prima portava `error.message` di Supabase, che le pagine mostravano
 * così com'era: inglese, tecnico, e a volte con dettagli di configurazione
 * dentro. Il codice si valida e non trasporta nulla; le parole le sceglie
 * `lib/auth/errori-auth`. Restano `string` soltanto i canali che nessuna
 * superficie mostra all'utente, come `ruoliProfilo`.
 */
export type ResultAuth<T> = Result<T, CodiceErroreAuth>;

/** Vedi `AuthService.inviaRecuperoPassword`. */
export type OpzioniRecuperoPassword = {
  /** L'indirizzo è quello della sessione aperta, non uno digitato. */
  readonly indirizzoDellaSessione?: boolean;
};

export interface AuthService {
  /**
   * Una registrazione riuscita ha tre esiti distinti, non due:
   *
   * - `sessioneAttiva: true` — sessione già aperta, l'utente è dentro.
   * - `sessioneAttiva: false` + `confermaEmailRichiesta: true` — utente creato
   *   ma inattivo finché non clicca il link di conferma ricevuto per email.
   * - `sessioneAttiva: false` + `confermaEmailRichiesta: false` — email già
   *   confermata d'ufficio (auto-conferma attiva sul progetto) ma signUp non
   *   ha restituito una sessione. Caso realmente osservato sul progetto in
   *   uso: l'account è immediatamente utilizzabile, quindi mostrare
   *   "controlla la posta" sarebbe fuorviante e bloccherebbe l'utente su uno
   *   schermo che aspetta un'email che non arriverà mai.
   */
  registra(
    input: {
      email: string;
      password: string;
      dataNascita: string;
      username: string;
    },
    contesto?: ContestoRitornoAuth,
  ): Promise<ResultAuth<{ userId: string; sessioneAttiva: boolean; confermaEmailRichiesta: boolean }>>;
  verificaEmail(tokenHash: string): Promise<ResultAuth<void>>;
  login(email: string, password: string): Promise<ResultAuth<{ userId: string }>>;
  inviaMagicLink(email: string, contesto?: ContestoRitornoAuth): Promise<ResultAuth<void>>;
  /**
   * Chiede a Supabase il link che apre una sessione di recupero.
   *
   * Serve tre casi che sono lo stesso gesto tecnico: "password dimenticata" di
   * un account email/password, la prima password di un account nato con Google
   * — che una password non ce l'ha mai avuta, e a cui quindi non si può
   * chiedere quella vecchia — e il cambio password dall'area account.
   *
   * Supabase risponde 200 per un'email sconosciuta ma può fallire SOLO per una
   * registrata (intervallo minimo, budget email, SMTP: R-AUTH-01). Per questo,
   * di default, un errore che dipende dall'account diventa `ok: true` e la
   * superficie mostra la frase neutra; `ok: false` resta per i guasti decisi
   * prima della ricerca dell'account (rete, limite per origine, CAPTCHA,
   * formato). Solo chi chiede il link per l'indirizzo della PROPRIA sessione
   * passa `indirizzoDellaSessione` e riceve l'errore vero, che non gli insegna
   * nulla di nuovo.
   */
  inviaRecuperoPassword(email: string, opzioni?: OpzioniRecuperoPassword): Promise<ResultAuth<void>>;
  /**
   * Imposta la password dell'utente **della sessione corrente**.
   *
   * Non riceve né userId né vecchia password: l'identità è quella della
   * sessione aperta dal link di recupero, che è l'unica prova che serve e
   * l'unica che un account nato con Google possa produrre. Una vecchia
   * password chiesta qui sarebbe una domanda senza risposta per metà degli
   * account.
   */
  aggiornaPasswordNuova(password: string): Promise<ResultAuth<void>>;
  /**
   * Avvia il flusso OAuth. Non ritorna una sessione: il browser viene
   * reindirizzato al provider e rientra su /auth/callback, che completa lo
   * scambio del code. Un esito `ok` significa solo "redirect avviato".
   *
   * `contesto` è ciò che deve sopravvivere al giro dal provider — superficie di
   * partenza e destinazione richiesta — e viaggia nel `redirectTo`, l'unico
   * canale che il provider ci restituisce. Vedi `lib/auth/ritorno-auth`.
   */
  accediConOAuth(provider: OAuthProvider, contesto?: ContestoRitornoAuth): Promise<ResultAuth<void>>;
  signInWithGoogle(contesto?: ContestoRitornoAuth): Promise<ResultAuth<void>>;
  signInWithFacebook(contesto?: ContestoRitornoAuth): Promise<ResultAuth<void>>;
  logout(): Promise<void>;
  utenteCorrente(): Promise<{ userId: string; email: string | null } | null>;
  /**
   * Step-up auth: con quali prove l'utente **della sessione corrente** può
   * rifare l'accesso. Letto dalle identità collegate all'account tramite
   * `getUser()`, che le chiede al server invece di fidarsi del token locale.
   * `null` se non c'è una sessione.
   */
  metodiRiautenticazione(): Promise<MetodiRiautenticazione | null>;
  /**
   * Rifà l'accesso con la password dell'utente **della sessione corrente**:
   * l'email la prende dalla sessione, non dal chiamante. Un accesso riuscito
   * apre una sessione nuova, ed è la nascita di quella sessione che il
   * database misura prima di un prelievo.
   */
  riautenticaConPassword(password: string): Promise<ResultAuth<void>>;
  /** Ruoli della sola riga corrente, filtrati dalla RLS su `user_roles`. */
  ruoliProfilo(userId: string): Promise<Result<string[]>>;
  // Lettura e scrittura del profilo NON stanno più qui: appartengono a
  // `ProfileService`. Le tre firme precedenti — `dataNascitaProfilo`,
  // `nomeProfilo`, `salvaDataNascita` — leggevano e scrivevano pezzi della
  // stessa riga di `public.profiles` da un servizio il cui dominio è
  // l'autenticazione, e prendevano un `userId` in ingresso. Tenerle avrebbe
  // lasciato due porte sulla stessa tabella, che è esattamente ciò che la
  // regola «un solo scrittore autorevole per dominio» esclude.
}

// ---- Profili ---------------------------------------------------------------
/**
 * Che cosa di questa persona è stato **accertato**, in contrapposizione a che
 * cosa ha dichiarato. Tutto il resto di `ProfiloCorrente` — nome, città, bio,
 * esperienza, perfino `dob` — è dichiarazione: l'utente lo scrive e nessuno lo
 * controlla. Questi tre booleani no.
 *
 * I tre campi hanno **tre sorgenti diverse** e non vanno mai fatti collassare:
 *
 * - `emailConfermata` viene da `auth.users.email_confirmed_at`, che appartiene
 *   a Supabase Auth. Non è copiato in nessuna tabella di questo progetto,
 *   perché un fatto con due scrittori prima o poi ne ha due versioni. Prova che
 *   qualcuno controlla quella casella di posta, e nient'altro.
 * - `identitaVerificata` e `venditoreVerificato` vengono da
 *   `public.my_certifications` (migrazione 20260825120000), che a sua volta li
 *   deriva da certificazioni forti **non scadute**. L'utente non può
 *   scriverle: non ha alcun privilegio sulla tabella e un trigger rifiuta
 *   comunque ogni riga emessa dalla stessa sessione che ne è oggetto.
 *
 * Che l'email sia confermata non rende vera nessuna delle altre due, e
 * `venditoreVerificato` richiede `identitaVerificata`. Oggi, in produzione,
 * le ultime due sono `false` per tutti: nessun percorso di verifica identità
 * esiste ancora, e questo tipo non ne inventa uno.
 */
export type CertificazioniProfilo = {
  emailConfermata: boolean;
  identitaVerificata: boolean;
  venditoreVerificato: boolean;
};

/**
 * Il profilo dell'utente collegato, come lo espone `public.profiles`, più le
 * sue certificazioni.
 *
 * `dob` può essere `null`: è la finestra fra il primo accesso OAuth e la
 * dichiarazione dell'età raccolta da /completa-profilo (migrazione
 * 20260728073915_oauth_profile_without_dob.sql). Anche quando c'è, resta una
 * dichiarazione — non è un accertamento d'identità, e non alimenta
 * `certificazioni`.
 */
export type ProfiloCorrente = {
  userId: string;
  email: string | null;
  username: string;
  bio: string;
  citta: string;
  provincia: string;
  esperienza: Esperienza;
  avatarUrl: string;
  dob: string | null;
  certificazioni: CertificazioniProfilo;
};

/** Solo i campi che l'utente può cambiare di sé. */
export type ProfiloModifica = Partial<{
  username: string;
  bio: string;
  citta: string;
  provincia: string;
  esperienza: Esperienza;
  avatarUrl: string;
  dob: string;
}>;

/**
 * Lettura e scrittura del **proprio** profilo.
 *
 * NESSUN `userId` IN FIRMA, ed è un vincolo e non uno stile. La riga da leggere
 * o scrivere è sempre quella di `auth.uid()`: l'identificativo viene risolto
 * dentro l'implementazione a partire dalla sessione, e la policy
 * `profiles_update_own` lo impone comunque lato database. Un parametro qui non
 * allargherebbe niente — la RLS lo respingerebbe — ma suggerirebbe una capacità
 * che non esiste, e prima o poi qualcuno proverebbe a usarla.
 *
 * Questa interfaccia SOSTITUISCE la versione dimostrativa precedente, che aveva
 * `get(userId)`/`update(userId, …)` su `ProfiloUtente` di `data/onboarding.ts` e
 * **nessuna implementazione di alcun tipo** — stessa situazione trovata dalla
 * Fase 10 con `AiService`, e stessa soluzione: il contratto reale prende il
 * posto della bozza invece di affiancarla. `stati()` e `aggiornaObiettivi()`
 * descrivevano stati (identità, venditore) che nel percorso Supabase non
 * esistevano: reggerli qui avrebbe promesso dati che nessuno scriveva.
 *
 * Quegli stati adesso esistono, e stanno in `ProfiloCorrente.certificazioni` —
 * in **lettura e basta**. Non sono tornati come metodi perché non c'è niente da
 * chiamare: l'utente non può chiedere, avviare né modificare una propria
 * certificazione, e un metodo qui suggerirebbe il contrario.
 */
export interface ProfileService {
  leggiProfiloCorrente(): Promise<Result<ProfiloCorrente | null>>;
  aggiornaProfiloCorrente(patch: ProfiloModifica): Promise<Result<ProfiloCorrente>>;
  caricaFotoAvatar(file: File): Promise<Result<string>>;
  eliminaFotoAvatar(percorso: string): Promise<Result<void>>;
}

// ---- Qualifiche professionali della persona collegata ----------------------

export type QualificaProfessionaleStato =
  | "bozza"
  | "inviata"
  | "approvata"
  | "rifiutata"
  | "ritirata";

export type QualificaProfessionaleInput = {
  titolo: string;
  enteEmittente: string;
  paese: string | null;
  credentialReference: string | null;
  issuedOn: string | null;
  expiresOn: string | null;
};

/**
 * Il metadato di una prova, **owner-only**. `storagePath` arriva qui perché
 * togliere un documento da una bozza richiede due gesti — la riga di metadato
 * e l'oggetto nel bucket privato — e il secondo ha bisogno del percorso. Non
 * è un URL: il bucket è privato, e il percorso non compare in nessuna
 * proiezione pubblica.
 */
export type QualificaDocumento = {
  id: string;
  storagePath: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
};

export type QualificaProfessionale = QualificaProfessionaleInput & {
  id: string;
  stato: QualificaProfessionaleStato;
  submittedAt: string | null;
  reviewedAt: string | null;
  createdAt: string;
  documenti: QualificaDocumento[];
  /** Approvata e non scaduta: la stessa regola che accende la spunta pubblica. */
  valida: boolean;
};

/**
 * Superficie owner-only del dominio professionale. Non contiene e non accetta
 * verdetti: approvazione e rifiuto appartengono esclusivamente alla porta
 * fidata del database. `CertificazioniProfilo` e `seller_verificato` restano
 * contratti legacy distinti e non alimentano questo lifecycle.
 */
export interface ProfessionalQualificationService {
  elenco(): Promise<Result<QualificaProfessionale[]>>;
  crea(input: QualificaProfessionaleInput): Promise<Result<string>>;
  aggiorna(id: string, input: QualificaProfessionaleInput): Promise<Result<void>>;
  caricaDocumento(qualificationId: string, file: File): Promise<Result<void>>;
  eliminaDocumento(documento: QualificaDocumento): Promise<Result<void>>;
  invia(id: string): Promise<Result<QualificaProfessionaleStato>>;
  ritira(id: string): Promise<Result<QualificaProfessionaleStato>>;
  /**
   * Elimina una bozza: prima gli oggetti Storage, poi la riga. Riceve la
   * qualifica intera e non il solo identificativo perché i percorsi degli
   * oggetti da rimuovere sono quelli già letti in `documenti` — il servizio non
   * ne cerca altri, e il database non li restituisce a nessun'altra proiezione.
   */
  elimina(qualifica: QualificaProfessionale): Promise<Result<void>>;
}

// ---- Profilo pubblico di un'altra persona ----------------------------------
/**
 * Ciò che di una persona può vedere chiunque, e nient'altro.
 *
 * NON È `ProfiloCorrente` CON MENO CAMPI, ed è la distinzione che tiene in piedi
 * il tipo. `ProfiloCorrente` descrive la propria riga — include `email`, include
 * `dob`, include `certificazioni` — e la RLS garantisce che sia la propria.
 * Questo tipo descrive la riga di qualcun altro: i campi qui sotto sono
 * l'elenco chiuso che `public.profilo_pubblico(uuid)` restituisce, e non esiste
 * un campo in più che il database sappia dare. Derivarlo con un `Omit<>` da
 * `ProfiloCorrente` avrebbe legato la superficie pubblica a quella privata: il
 * giorno in cui la seconda cresce, la prima crescerebbe con lei.
 *
 * È UN PROFILO UTENTE, NON UN PROFILO VENDITORE. Non ha un conteggio di annunci,
 * non ha un ruolo, non ha nulla che dipenda dall'aver mai venduto: chi scrive
 * soltanto nel Club ha questo profilo esattamente come chi vende. Gli annunci
 * attivi si chiedono a parte, e la risposta `[]` è normale.
 *
 * L'UNICO SEGNALE DI FIDUCIA è `professionistaVerificato`, e ha una sola
 * sorgente: almeno una qualifica professionale **approvata e non scaduta**. Non
 * c'è `rating`, non ci sono `valutazioni`, non c'è nessun altro badge.
 * `public_listings.seller_verificato` dice un'altra cosa, resta dov'è e non va
 * portato qui; nemmeno `ProfiloCorrente.certificazioni`, che è un contratto
 * legacy distinto, alimenta questa spunta.
 */
export type ProfiloPubblico = {
  /**
   * La chiave stabile, ed è quella che le superfici sorgente già pubblicano:
   * `public_listings.seller_id`, `public_club_posts.autore_id`,
   * `public_club_post_risposte.autore_id`. Non lo username, che l'interessato
   * può cambiare da /account.
   */
  userId: string;
  username: string;
  bio: string;
  citta: string;
  provincia: string;
  esperienza: Esperienza;
  /**
   * Riferimento, non URL: `<uid>/<uuid>.webp` oppure il percorso di un preset.
   * Va passato a `risolviAvatarPersona(avatarUrl, userId)` — o direttamente ad
   * `AvatarPersona` — che verifica la cartella e ricompone l'indirizzo. Stringa
   * vuota quando il valore memorizzato non supera quella verifica.
   */
  avatarUrl: string;
  /**
   * Vero quando esiste almeno una qualifica approvata e non scaduta. Calcolato
   * dal database dalla stessa vista che produce `qualificheProfessionali`:
   * regola scritta in un posto solo. Una qualifica scaduta non lo accende.
   */
  professionistaVerificato: boolean;
  /**
   * I soli badge pubblici. `[]` è una risposta normale — la maggior parte delle
   * persone non ha qualifiche — e non va sostituita da un segnaposto.
   */
  qualificheProfessionali: QualificaProfessionalePubblica[];
  /**
   * Quante recensioni ha ricevuto. Sempre un numero, `0` compreso: «nessuna
   * recensione» è un fatto misurato e va detto.
   *
   * Non ha nulla a che vedere con `professionistaVerificato`. Una qualifica
   * professionale è un titolo verificato da un ente; la reputazione è il
   * giudizio di chi ha comprato. Sono due segnali distinti, con due sorgenti
   * distinte, e nessuno dei due va derivato dall'altro.
   */
  recensioniTotali: number;
  /**
   * Le quattro medie, oppure `null` quando non c'è nessuna recensione.
   *
   * `null` e non un oggetto di zeri, ed è la ragione per cui questo campo non è
   * `MedieRecensioni` liscio: una media di zero su cinque è un giudizio
   * pessimo, e mostrarlo a chi non è mai stato recensito significherebbe
   * affermare qualcosa che nessuno ha misurato. Chi rende questo campo deve
   * ramificare sull'assenza, non stamparne il valore.
   */
  recensioniMedie: MedieRecensioni | null;
};

/**
 * Le medie di reputazione, calcolate dal database. Numeri già arrotondati a due
 * decimali alla sorgente: non vanno ricalcolati qui, perché il browser ha al
 * massimo una pagina di recensioni e la media di dieci righe non è la media di
 * tutte.
 */
export type MedieRecensioni = {
  voto: number;
  conformita: number;
  imballaggio: number;
  comunicazione: number;
};

/**
 * La allowlist pubblica di una qualifica, e nient'altro. L'identificativo non
 * c'è: sarebbe una chiave verso righe private senza aggiungere nulla a chi
 * legge. Non ci sono, e non devono mai comparire, `credential_reference`, i
 * documenti (id, percorso, bucket, tipo, dimensione) né alcun dato della
 * verifica (fornitore, modello, confidenza, risposta grezza, ragionamento).
 */
export type QualificaProfessionalePubblica = {
  titolo: string;
  enteEmittente: string;
  paese: string | null;
  issuedOn: string | null;
  expiresOn: string | null;
};

/**
 * Una recensione come la vede chiunque, e l'elenco è chiuso.
 *
 * Non c'è `orderId`, e non è un campo dimenticato: la vista sorgente non lo
 * contiene, quindi non esiste un filtro da ricordarsi di applicare qui. Con
 * esso restano fuori prezzi, commissioni, indirizzi, pagamenti, rimborsi,
 * payout e contestazioni — tutto ciò che sta sull'ordine e non riguarda chi
 * legge un profilo.
 *
 * L'autore compare solo con i tre campi che il contratto del profilo pubblico
 * già espone. Nessuna email, nessun dato privato.
 */
export type RecensionePubblica = {
  id: string;
  voto: number;
  conformita: number;
  imballaggio: number;
  comunicazione: number;
  testo: string | null;
  createdAt: string;
  autore: { userId: string; username: string; avatarUrl: string };
  /**
   * La replica del destinatario, se l'ha scritta. Al massimo una: il database
   * ha una UNIQUE sulla recensione, quindi la forma «discussione» non è
   * raggiungibile e questo campo non diventerà mai un array.
   */
  risposta: { testo: string; createdAt: string } | null;
};

/**
 * Una bottiglia che il proprietario ha deciso di mostrare sul proprio profilo.
 *
 * NON È UN ANNUNCIO E NON È UNA `CellarBottle`, ed è la distinzione che tiene
 * in piedi il tipo. Un annuncio (`Wine`) ha un prezzo, una condizione, una
 * disponibilità: sono i termini di una vendita, e una bottiglia esposta in
 * Cantina può non essere in vendita affatto. Una `CellarBottle` è invece la
 * riga privata del proprietario — note personali, posizione nello scaffale,
 * costo d'acquisto — e quasi nulla di ciò che contiene è pubblicabile.
 *
 * I campi qui sotto sono l'elenco chiuso che
 * `public.cantina_pubblica_profilo(uuid, int, int)` restituisce. Non c'è un
 * campo in più che il database sappia dare: niente `note_personali`, niente
 * `apertura_pianificata`, niente override, niente `acquisition_cost_cents`,
 * niente ambienti, moduli o slot. Derivarlo con un `Omit<>` da `CellarBottle`
 * avrebbe legato la superficie pubblica a quella privata.
 */
export type BottigliaCantinaPubblica = {
  /** `bottle_units.id`: chiave di rendering, non un indirizzo raggiungibile. */
  id: string;
  wineSlug: string;
  produttore: string;
  nome: string;
  annata: number;
  regione: string;
  denominazione: string;
  tipo: Wine["tipo"];
  formato: string;
  /**
   * `chiusa` oppure `aperta`. Una bottiglia consumata non arriva qui: la
   * funzione SQL la esclude, come esclude quelle rimosse e quelle cedute.
   */
  stato: "chiusa" | "aperta";
  /**
   * L'annuncio attivo di questa stessa bottiglia, se c'è.
   *
   * Porta due cose sole — l'indirizzo dell'annuncio e la sua immagine — e
   * deliberatamente **non** il prezzo: prezzo e disponibilità hanno una
   * sorgente, `public_listings`, e la sezione «Annunci attivi» del profilo la
   * legge già. Inventarli qui vorrebbe dire mostrare due volte lo stesso fatto
   * con due strade diverse per sbagliarlo.
   */
  annuncio: { slug: string; href: string } | null;
  /**
   * L'immagine da mostrare: quella dell'annuncio attivo quando esiste, il
   * segnaposto Vinea altrimenti. Le fotografie caricate in Cantina stanno nel
   * bucket privato `cantina` e non passano di qui.
   */
  immagine: string;
};

/**
 * Un punto dello storico del valore pubblico.
 *
 * `valoreCents` è **nullable** e non lo è per pignoleria: un istante in cui
 * nessuna posizione ha un riferimento noto produce `sum(...) = NULL`, che vuol
 * dire «non misurabile», non «zero euro». `PuntoValorePortafoglio` — il punto
 * della Cantina privata — ha invece `valoreCents: number`, e appiattire i due
 * tipi in uno avrebbe costretto la porta pubblica a dichiarare uno zero che il
 * database non ha mai detto.
 */
export type PuntoValoreCantinaPubblica = {
  /** L'istante di uno snapshot D3 realmente osservato, in ISO 8601. */
  at: string;
  /** Somma delle mediane note a quell'istante; `null` quando nessuna lo è. */
  valoreCents: number | null;
  coperte: number;
  scoperte: number;
};

/**
 * Il valore di riferimento della Cantina pubblica di una persona.
 *
 * ALLOWLIST AUTONOMA. È l'elenco chiuso che
 * `public.cantina_pubblica_valore(uuid)` restituisce, riscritto qui a mano e
 * **non** derivato con `Omit<>`/`Pick<>` da `AnaliticaPortafoglio`: quella è la
 * contabilità del proprietario — capitale noto, incassi trasferiti,
 * performance, posizioni con costo — e un tipo derivato avrebbe fatto entrare
 * un campo nuovo nella superficie pubblica appena qualcuno lo aggiunge alla
 * privata. Qui un campo nuovo deve essere scritto a mano, cioè deciso.
 *
 * Semantica da non reinterpretare in frontend:
 *
 * - `visibile === false` è la forma OFF, ed è la stessa per preferenza
 *   disattivata, profilo non pubblico e identificativo sconosciuto. Gli
 *   aggregati non esistono: non sono zero;
 * - quando è `true`, gli aggregati riguardano **soltanto** la collezione
 *   esposta adesso. La sorgente economica sono le mediane D3: nessun costo
 *   d'acquisto, nessun capitale, nessun incasso, nessuna performance;
 * - `serie` è il valore nel tempo della collezione **attualmente** esposta,
 *   valutata su snapshot reali. Non ricostruisce quali bottiglie fossero
 *   pubbliche in passato, e presentarla come «la Cantina di allora» sarebbe
 *   falso.
 */
export type ValoreCantinaPubblica = {
  visibile: boolean;
  generatoAt: string | null;
  /** Somma delle mediane note; `null` quando nessuna bottiglia ha riferimento. */
  valoreRiferimentoCents: number | null;
  bottigliePubbliche: number | null;
  bottiglieConRiferimento: number | null;
  copertura: "completa" | "parziale" | "non_disponibile" | null;
  serie: PuntoValoreCantinaPubblica[];
};

/**
 * La lettura pubblica di un profilo altrui. Sola lettura: non esiste, e non
 * deve esistere, un metodo che scriva la riga di un'altra persona.
 *
 * NESSUN METODO DI ELENCO. Non c'è un `cerca`, non c'è un `elenco`, non c'è una
 * directory di persone — e non è un pezzo mancante da aggiungere dopo: il
 * database non ha una porta che li renda scrivibili, perché la proiezione
 * pubblica sta nello schema `private` e l'unico accesso è una funzione che
 * prende un identificativo e restituisce al massimo una riga.
 */
export interface PublicProfileService {
  /**
   * Tre esiti distinti, e vanno tenuti distinti:
   *
   * - `{ ok: true, data: ProfiloPubblico }` — trovato e visibile;
   * - `{ ok: true, data: null }` — non trovato **oppure** non visibile. I due
   *   casi sono deliberatamente indistinguibili: il database restituisce zero
   *   righe per una persona inesistente e per una rimossa, e distinguerli in
   *   superficie rivelerebbe uno stato di moderazione che non è pubblico;
   * - `{ ok: false, error }` — la lettura è fallita. Diverso da `null`, perché
   *   «questo profilo non c'è» e «non sono riuscito a leggerlo» sono due
   *   messaggi diversi per chi guarda, e trattare il secondo come il primo
   *   trasformerebbe un guasto di rete in una pagina «non trovato».
   */
  profilo(userId: string): Promise<Result<ProfiloPubblico | null>>;
  /**
   * Gli annunci attivi di quella persona, da `public_listings`. Sezione
   * eventuale: `[]` è una risposta normale e non un errore, perché il profilo
   * pubblico esiste anche per chi non ha mai venduto nulla.
   */
  annunciAttivi(userId: string): Promise<Result<Wine[]>>;
  /**
   * Una pagina di recensioni ricevute da quella persona.
   *
   * È separata da `profilo` perché è paginata, per la stessa ragione per cui lo
   * sono gli annunci attivi: il riepilogo — quante e con che media — sta nella
   * riga del profilo e arriva in una chiamata sola, l'elenco cresce e si legge
   * a blocchi. Chi ha zero annunci può avere reputazione: le due sezioni sono
   * indipendenti.
   */
  recensioni(
    userId: string,
    opzioni?: { limite?: number; offset?: number },
  ): Promise<Result<RecensionePubblica[]>>;
  /**
   * Una pagina della Cantina pubblica di quella persona.
   *
   * STA QUI E NON IN `CellarService`, ed è una separazione di dominio, non di
   * comodo. `CellarService.carica()` legge la **propria** Cantina: passa per
   * `bottle_units_select_own`, porta note personali, posizioni, costi, e non
   * accetta — né deve accettare — un identificativo di proprietario. Questa
   * lettura è l'opposto: chiede di qualcun altro e riceve la sola allowlist
   * pubblica, da una funzione che il proprietario non controlla.
   *
   * `[]` è una risposta normale: la maggior parte delle persone non ha
   * dichiarato pubblica nessuna bottiglia, e chi non ne ha dichiarata nessuna è
   * indistinguibile da chi non ha una Cantina. È voluto.
   */
  cantinaPubblica(
    userId: string,
    opzioni?: { limite?: number; offset?: number },
  ): Promise<Result<BottigliaCantinaPubblica[]>>;
  /**
   * Il valore di riferimento della Cantina pubblica di quella persona.
   *
   * STA QUI, accanto a `cantinaPubblica`, per la stessa ragione: chiede di
   * qualcun altro. `CellarService.analitica()` legge la contabilità **propria**
   * e non accetta un identificativo di proprietario; usarla per il valore di un
   * terzo sarebbe sia impossibile sia sbagliato di dominio.
   *
   * `{ ok: true, data: { visibile: false, ... } }` è la risposta normale per chi
   * non ha attivato la preferenza, e la pagina non deve distinguerla da «questa
   * persona non esiste»: la porta pubblica restituisce la stessa riga chiusa per
   * entrambe, e la discrezione del proprietario dipende da quel silenzio.
   */
  valoreCantinaPubblica(userId: string): Promise<Result<ValoreCantinaPubblica>>;
}

// ---- Segui una Cantina -----------------------------------------------------
//
// Si segue **la Cantina**, non la persona: il nome dei tipi lo dice perché è una
// decisione di prodotto e non un dettaglio. Un `UserFollow` generico inviterebbe
// il giorno dopo a seguire un venditore o un Club dagli stessi contratti.
//
// Il grafo è privato in entrambe le direzioni. Non esiste — qui e nel database —
// una forma che risponda «chi segue questa Cantina» o «quante persone la
// seguono»: `private.cellar_follows` non è raggiungibile da PostgREST, e la porta
// dell'elenco non accetta alcun identificativo di utente.

/**
 * Una Cantina che il chiamante segue, nell'elenco «Le mie Cantine».
 *
 * Sono i soli dati **già pubblici** del proprietario, come li restituisce
 * `cantine_seguite_page`. Non esiste qui, e non deve nascere, un campo per il
 * valore della Cantina, per il costo di una bottiglia, per lo stato di
 * moderazione, per l'email o per un conteggio di follower: quella funzione non li
 * seleziona, e questo tipo è il secondo posto in cui la stessa assenza è scritta.
 */
export type CantinaSeguita = {
  ownerId: string;
  username: string;
  avatarUrl: string;
  citta: string;
  provincia: string;
  /** Quando il chiamante ha iniziato a seguirla: metà del cursore di pagina. */
  followedAt: string;
  /**
   * Quante bottiglie pubbliche ha oggi quella Cantina.
   *
   * `0` è un valore legittimo e non un dato mancante: una Cantina pubblica ancora
   * vuota resta seguibile ed elencata, perché aspettare la prima pubblicazione è
   * uno dei motivi per seguirla.
   */
  bottigliePubbliche: number;
};

/**
 * Il cursore di «Le mie Cantine»: le due componenti insieme o nessuna.
 *
 * È un oggetto e non due parametri sciolti perché `cantine_seguite_page` rifiuta
 * con `22023` un istante senza il suo identificativo — l'ordinamento è
 * `(created_at desc, owner_id desc)` e metà chiave non individua una riga. Un
 * tipo che non permette di scrivere quel caso è più solido di un controllo che lo
 * intercetta. Stessa disciplina di `PageCursor` nella Fase 8.
 */
export type CursoreCantinaSeguita = {
  readonly followedAt: string;
  readonly ownerId: string;
};

/**
 * Le quattro porte del follower, viste dal client.
 *
 * NESSUN METODO ACCETTA UN FOLLOWER. Il follower è `auth.uid()` dentro il corpo
 * `security definer` delle funzioni, quindi non è un parametro di questa
 * interfaccia: non esiste la forma «segui questa Cantina a nome di qualcun
 * altro», e non esiste la forma «dimmi le Cantine seguite da qualcun altro».
 */
export interface CellarFollowService {
  /**
   * Seguo io la Cantina di questo profilo?
   *
   * `false` copre insieme «non la seguo», «quel profilo non è raggiungibile» e
   * «quell'identificativo non è un identificativo»: la porta risponde allo stesso
   * modo per tutti e tre, così non diventa un oracolo sugli stati di moderazione.
   */
  stato(ownerId: string): Promise<Result<boolean>>;
  /**
   * Inizia a seguire. Idempotente: seguire due volte non crea due righe e non
   * muove `followedAt`. Restituisce lo stato finale dichiarato dal database, non
   * un successo presunto dal client.
   */
  segui(ownerId: string): Promise<Result<boolean>>;
  /**
   * Smette di seguire. Idempotente, e ammessa anche quando il proprietario non è
   * più pubblico: togliere una relazione riduce l'esposizione, quindi non è
   * chiusa dietro le condizioni che proteggono una scrittura nuova.
   */
  smetti(ownerId: string): Promise<Result<boolean>>;
  /**
   * L'elenco delle Cantine seguite dal solo chiamante, una pagina per volta.
   *
   * Senza cursore è la prima pagina. Non esiste un conteggio totale, e non va
   * aggiunto: la pagina successiva si scopre chiedendo una riga in più, non
   * interrogando due volte una relazione che cambia.
   */
  pagina(opzioni?: {
    cursore?: CursoreCantinaSeguita | null;
    limite?: number;
  }): Promise<Result<CantinaSeguita[]>>;
}

// ---- Regioni canoniche -----------------------------------------------------

/**
 * La tassonomia delle regioni vinicole, in sola lettura.
 *
 * Esiste una sola sorgente — `public.wine_regions` — e da qui in avanti è
 * quella: il selettore di `/vendi`, il filtro di `/esplora` e qualunque
 * normalizzazione successiva devono leggere questa lista invece di ricablarne
 * una propria. La fondazione D2 la introduce e la lascia deliberatamente non
 * collegata: il cablaggio è il pacchetto dopo.
 *
 * Il contratto restituisce nomi già ordinati. L'ordine non è alfabetico ed è
 * una scelta del dato, non della UI: chi consuma questa lista la rende com'è.
 */
export interface WineRegionsService {
  /**
   * WI-EXECUTION-09: la tassonomia Paese → Regione vinicola, con gli alias, per il
   * selettore dipendente del wizard. Sola lettura; un guasto su una qualunque delle
   * quattro tabelle e un errore, non un elenco parziale.
   */
  geografia(): Promise<Result<import("@/lib/geografia/geografia").Geografia>>;

  /**
   * I nomi canonici, nell'ordine di presentazione stabilito dal registro.
   *
   * Un elenco vuoto non è una risposta normale — il registro è seminato dalla
   * migrazione e non è svuotabile da un client — quindi resta `Result`: chi
   * chiama deve poter distinguere «non ho potuto leggere» da «non c'è niente»,
   * invece di mostrare un menù a tendina vuoto come se fosse un fatto.
   */
  elenco(): Promise<Result<string[]>>;
}

// ---- Catalogo vini ---------------------------------------------------------
export interface WineCatalogService {
  cerca(query: string, filtri?: Record<string, unknown>): Promise<unknown[]>;
  dettaglio(id: string): Promise<unknown | null>;
  suggeriti(userId?: string): Promise<unknown[]>;
}

// ---- Cantina ---------------------------------------------------------------

/** Override personale della finestra di bevuta, come lo scrive DrinkWindow. */
export type OverrideFinestra = NonNullable<CellarBottle["override"]>;

/** Ciò che il configuratore raccoglie per creare un ambiente e il suo modulo. */
export interface DatiNuovoAmbiente {
  nome: string;
  forma: StorageEnvironment["shape"];
  tema: StorageEnvironment["theme"];
  righe: number;
  colonne: number;
}

/**
 * Tutto ciò che `/cantina` legge, in una struttura sola.
 *
 * `vini` ha una voce per vino distinto e non per bottiglia: le viste a griglia
 * e a elenco mostrano schede per vino, esattamente come in `frontend/`. Il
 * prezzo di ogni scheda viene dall'annuncio della bottiglia che la rappresenta
 * — nel catalogo `wines` un prezzo non esiste, perché appartiene all'annuncio.
 */
export interface DatiCantina {
  bottiglie: CellarBottle[];
  vini: Wine[];
  /** Metadati di bevuta indicizzati per slug del vino. */
  metaPerVino: Record<string, WineVintageMeta>;
  ambienti: StorageEnvironment[];
  moduli: StorageModule[];
  /**
   * WI-005B: annotazioni PERSONALI del proprietario, indicizzate per slug del vino. Private
   * (RLS del solo proprietario) e dichiarate, non certificate: non toccano mai i dati del catalogo.
   */
  notePerVino: Record<string, import("@/lib/cantina/note-personali").NotaPersonaleVino>;
}

/**
 * Le firme divergono dalla bozza di Fase 3
 * (`bottiglie(userId)`, `spostaBottiglia(bottleId, slotId)`, `apri(): void`)
 * per quattro ragioni emerse scrivendo la 6c-2:
 *
 * - **`userId` non è un parametro.** La RLS filtra già su `auth.uid()`:
 *   passarlo suggerisce di poter leggere la cantina di qualcun altro, cosa che
 *   il database rifiuta. Stessa correzione già fatta a `ListingService` in 6b.
 * - **`slotId` non esiste più.** Dalla 6c-1 una posizione libera non ha riga in
 *   `cellar_slots` e quindi non ha id: una posizione si nomina con
 *   (modulo, riga, colonna), che è la firma di `cellar_posiziona`. Serve anche
 *   il verso opposto, che nella bozza mancava.
 * - **Le letture stanno insieme.** `bottiglie`, `ambienti` e `moduli` vengono
 *   sempre usate nello stesso momento dalla stessa pagina; tre metodi separati
 *   diventerebbero tre andate e ritorni, e la pagina mostrerebbe gli scaffali
 *   prima delle bottiglie.
 * - **Le scritture ritornano `Result`.** `apri(): Promise<void>` non può
 *   fallire visibilmente; i messaggi delle funzioni SQL sono già in italiano ed
 *   è quello che l'interfaccia deve mostrare, come per `ListingService`.
 *
 * Le scritture che l'interfaccia esprime **per vino** (visibilità del prezzo,
 * override della finestra) prendono un elenco di bottiglie e non un vino: nella
 * 6c-1 quelle colonne stanno sull'unità, perché sono scelte personali. La
 * chiamante passa tutte le proprie unità di quel vino, così il comportamento
 * visibile resta quello di `frontend/`, dove l'indice è il vino.
 */
export interface CellarService {
  carica(): Promise<DatiCantina>;

  aggiungiBottiglia(
    dati: DatiNuovaBottiglia,
  ): Promise<Result<{ bottleUnitId: string; wineId: string }>>;
  /**
   * VP-C. Da 1 a 120 bottiglie identiche in una sola operazione: N righe di
   * `bottle_units` con lo stesso lotto. La chiave d'idempotenza la sceglie il
   * chiamante una volta per gesto: un nuovo tentativo con la stessa chiave
   * restituisce le stesse bottiglie (`replay`), non ne crea altre.
   */
  aggiungiBottiglie(dati: DatiNuoveBottiglie): Promise<Result<EsitoLotto>>;
  apri(bottleUnitId: string, nota?: string): Promise<Result<void>>;
  pianificaApertura(bottleUnitId: string, data: string): Promise<Result<void>>;
  colloca(
    bottleUnitId: string,
    moduleId: string,
    riga: number,
    colonna: number,
  ): Promise<Result<void>>;
  togliDallaPosizione(bottleUnitId: string): Promise<Result<void>>;
  impostaVisibilitaPrezzo(
    bottleUnitIds: string[],
    visibilita: CellarBottle["priceVisibility"],
  ): Promise<Result<void>>;
  /**
   * Mostra o toglie queste unità dalla Cantina pubblica del proprio profilo.
   *
   * Scrive `bottle_units.visibilita`, che dal 25 settembre 2026 ha una
   * conseguenza visibile: `public.cantina_pubblica_profilo(uuid, int, int)` la
   * legge. È l'unico modo di cambiarla dopo la creazione — il wizard di
   * aggiunta la sceglie una volta sola — e vale per la propria Cantina soltanto,
   * perché la policy `bottle_units_update_own` non conosce altre righe.
   */
  impostaVisibilitaCantina(
    bottleUnitIds: string[],
    visibilita: "privata" | "cantina_pubblica",
  ): Promise<Result<void>>;
  /**
   * WI-005B: salva (o sostituisce) le annotazioni personali sul vino indicato. Una nota senza
   * contenuto cancella la riga. Passa dalla sola funzione `cellar_nota_vino_salva`.
   */
  salvaNotaVino(
    wineSlug: string,
    nota: import("@/lib/cantina/note-personali").NotaPersonaleVino,
  ): Promise<Result<void>>;
  /** WI-005B: cancella le annotazioni personali sul vino indicato (idempotente). */
  eliminaNotaVino(wineSlug: string): Promise<Result<void>>;
  impostaOverrideFinestra(
    bottleUnitIds: string[],
    override: OverrideFinestra,
  ): Promise<Result<void>>;
  creaAmbiente(dati: DatiNuovoAmbiente): Promise<Result<void>>;
  /**
   * L'analitica owner-only del portafoglio: posizioni con costo, esborso,
   * incasso trasferito, ciclo di vita, riferimento corrente e storico del
   * riferimento dei propri vini. Lettura; non scrive. Niente anon, niente
   * parametri di proprietà: chi chiama è il proprietario.
   */
  analitica(): Promise<Result<import("@/lib/cantina/portfolio").AnaliticaPortafoglio>>;
  /**
   * Se il valore di riferimento compare nella propria Cantina pubblica.
   *
   * Preferenza owner-only: la riga vive in `private.cellar_public_settings`, che
   * non è una superficie PostgREST e non ha privilegi client. Le due sole porte
   * sono le RPC qui sotto, e nessuna delle due prende un identificativo di
   * proprietario — chi chiama **è** il proprietario, e non c'è un parametro con
   * cui nominare qualcun altro.
   *
   * `false` quando la riga non esiste: l'assenza è il default, e il default non
   * va indovinato in frontend.
   */
  leggiVisibilitaValorePubblico(): Promise<Result<boolean>>;
  /**
   * Accende o spegne quella preferenza. Idempotente.
   *
   * NON cambia la visibilità di nessuna bottiglia: espone il valore di
   * riferimento delle sole unità già `visibilita = cantina_pubblica`. Per
   * mostrare o togliere una bottiglia esiste `impostaVisibilitaCantina`, e
   * tenere le due cose separate è il punto: accendere il valore non pubblica
   * nulla di nuovo.
   */
  impostaVisibilitaValorePubblico(visibile: boolean): Promise<Result<boolean>>;
}

// ---- Annunci ---------------------------------------------------------------
/**
 * La parte in sola lettura del dominio annunci, separata dal resto perché è
 * l'unica che la Fase 6a implementa davvero (src/services/listing-service.ts,
 * su Supabase). Tenerla distinta evita l'alternativa peggiore: una classe che
 * dichiara `implements ListingService` e riempie di `throw new Error("non
 * implementato")` i metodi di scrittura, facendo sembrare disponibile ciò che
 * non lo è.
 *
 * `elenco()` restituisce `Wine[]` e non `unknown[]` come la bozza originale:
 * i componenti esistenti sono tipizzati su `Wine`, e l'adattatore ricompone
 * quella forma partendo dallo schema normalizzato. `dettaglio()` non era
 * previsto nella bozza — la pagina /annuncio/[id] ha bisogno di caricare un
 * singolo annuncio per slug senza scaricare l'intero elenco.
 */
export interface ListingReadService {
  /**
   * Lettura tollerante usata dalle pagine catalogo: un errore diventa un elenco
   * vuoto, così la pagina resta disponibile senza esporre dettagli tecnici.
   */
  elenco(): Promise<Wine[]>;
  /**
   * La stessa lettura, ma con l'esito distinto dall'elenco vuoto.
   *
   * Serve ai chiamanti per cui «nessuna riga» e «lettura fallita» producono due
   * messaggi diversi, come Smart Sell Price. L'errore resta mediato e non porta
   * mai il messaggio di PostgreSQL.
   */
  elencoConEsito(): Promise<Result<Wine[]>>;
  dettaglio(slug: string): Promise<Wine | null>;
}

/** Descrizione immessa da un utente per catalogare una propria bottiglia. */
export interface DatiVinoUtente {
  produttore: string;
  nome: string;
  annata: number;
  regione: string;
  tipo: Wine["tipo"];
}

/**
 * Aggiunta alla Cantina: non contiene il prezzo né i campi di un annuncio.
 *
 * I due fatti di acquisizione sono opzionali e sono altra cosa: descrivono da
 * dove viene la bottiglia, non a quanto la si vende. `null` significa
 * «sconosciuto» e non va mai inventato: uno zero qui è un dato scelto, non un
 * ripiego per un campo vuoto.
 */
export interface DatiNuovaBottiglia extends DatiVinoUtente {
  /**
   * WI-016: consenso di QUESTA richiesta a proporre i soli dati enologici al catalogo condiviso. Assente = nessun
   * consenso. Si registra nella stessa transazione che crea la bottiglia e non la condiziona mai.
   */
  propostaCatalogo?: "manuale" | "ocr";
  /**
   * WI-020: il LWIN-7 della scheda scelta dall'utente. Vale solo insieme al consenso: entra nella proposta come
   * candidata per il curatore e non crea alcun collegamento.
   */
  catalogoLwin7?: string;
  /**
   * WI-EXECUTION-15: l'UUID della scheda scelta quando non c'è un LWIN-7 (identità nativa, o codice a barre). Vale solo con il
   * consenso e solo come indicazione per il curatore: il database la rivalida e, se non regge, la proposta parte senza.
   */
  catalogoVinoId?: string;
  /**
   * WI-EXECUTION-09: codice ISO del paese di provenienza (`public.wine_countries`). Assente = non identificato.
   * Vale solo per la creazione a lotti; con una regione vuota il database lo conserva comunque.
   */
  paese?: string;
  /**
   * WI-EXECUTION-09: come la chiama l'utente quando la regione non è nell'elenco o non la conosce. Resta una nota
   * personale privata (e, col consenso, una proposta da rivedere): non diventa mai un territorio. Al massimo 80 caratteri.
   */
  regioneDichiarata?: string;
  visibilita: "privata" | "cantina_pubblica";
  /** Percorsi nel bucket privato `cantina`. */
  immagini: string[];
  /** In centesimi interi, se noto. `null` = non lo so. */
  acquisitionCostCents?: number | null;
  /** Timestamp dell'acquisto, se noto. `null` = non lo so. */
  acquiredAt?: string | null;
}

/** VP-C: aggiunta di N bottiglie identiche (stesso vino, annata e formato). */
export interface DatiNuoveBottiglie extends DatiNuovaBottiglia {
  formato: string;
  quantita: number;
  idempotencyKey: string;
}

/**
 * WI-EXECUTION-12 D: messaggio con cui il servizio segnala che il database ha rifiutato la scrittura per ritmo (HTTP 429,
 * `rate_limit_exceeded`). Non è un fallimento: l'importazione attende e riprova la stessa riga con la stessa chiave.
 */
export const ERRORE_LIMITE_RITMO = "Troppe operazioni ravvicinate: attendi qualche istante.";

/** Esito di un'aggiunta multipla: le righe nate, o quelle già nate (replay). */
export type EsitoLotto = {
  lottoId: string;
  wineId: string;
  formato: string;
  quantita: number;
  bottleUnitIds: string[];
  replay: boolean;
  /** WI-016: esito del consenso al catalogo, presente solo alla creazione con consenso. */
  catalogo?: EsitoConsensoCatalogo;
  /**
   * WI-EXECUTION-11: la provenienza che l'utente ha dichiarato non coincide con la scheda condivisa. Presente solo alla
   * creazione e solo in questi due casi; la scheda non è stata modificata.
   */
  geografia?: StatoGeografiaDichiarata;
};

/** `dichiarata`: la scheda condivisa è incompleta; `in_conflitto`: riporta un altro territorio. Mai una modifica alla scheda. */
export const STATI_GEOGRAFIA_DICHIARATA = ["dichiarata", "in_conflitto"] as const;
export type StatoGeografiaDichiarata = (typeof STATI_GEOGRAFIA_DICHIARATA)[number];

/** WI-016: elenco chiuso degli esiti che la porta della Cantina può restituire per il consenso. */
export const ESITI_CONSENSO_CATALOGO = ["ricevuta", "in_sospeso", "non_attiva", "non_valida", "limite", "non_registrata"] as const;
export type EsitoConsensoCatalogo = (typeof ESITI_CONSENSO_CATALOGO)[number];

/** VP-C: annuncio che offre più bottiglie identiche, al prezzo PER BOTTIGLIA. */
export interface DatiVenditaLotto extends DatiModificaAnnuncio {
  bottleUnitIds: string[];
}

/** VP-C: conteggi di un annuncio, ognuno un numero di bottiglie reali. */
export type QuantitaAnnuncio = {
  offerte: number;
  disponibili: number;
  riservate: number;
  vendute: number;
  ritirate: number;
};

/** Campi di contenuto di una vendita, sempre riferita a una bottle_unit. */
export interface DatiModificaAnnuncio {
  condizione: Wine["condizione"];
  conservazione: string;
  storia: string;
  /** In centesimi interi: mai un prezzo in euro come float. */
  prezzoCents: number;
  /** Percorsi dentro il bucket `annunci`, nella forma `<uid>/<uuid>.<est>`. */
  immagini: string[];
}

/**
 * Mettere in vendita una bottiglia che è già in cantina (Fase 6c-2).
 *
 * Non ha produttore, nome, annata, regione né tipologia: descrivono il vino,
 * che per un'unità esistente è già deciso e vive in `wines`. Il database li
 * legge dall'unità, e chiederli qui darebbe l'impressione che passandoli
 * diversi si possa rinominare un vino di catalogo — la stessa ragione per cui
 * `DatiModificaAnnuncio` non li contiene.
 */
export type DatiVenditaDaCantina = DatiModificaAnnuncio & { bottleUnitId: string };

/**
 * Lettura più scrittura.
 *
 * Le firme divergono dalla bozza di Fase 3 (`crea(input: unknown)`,
 * `aggiornaStato(id, stato)`, `richiediFoto`) per tre ragioni emerse
 * scrivendo la 6b:
 *
 * - `input: unknown` non è un contratto: il wizard raccoglie campi precisi e
 *   il database li valida uno per uno. `DatiNuovoAnnuncio` li nomina.
 * - `aggiornaStato(id, stato)` suggerisce che il chiamante scelga lo stato di
 *   arrivo. Non è così: ogni transizione ha precondizioni diverse e vive in
 *   una funzione SQL dedicata. Un metodo per transizione rende impossibile
 *   chiedere un passaggio che non esiste.
 * - `richiediFoto` è un'azione di moderazione (Fase 9), non del venditore, e
 *   resta fuori da qui finché quel dominio non arriva.
 *
 * Ogni scrittura ritorna `Result` e non lancia: il messaggio d'errore del
 * database è già in italiano e leggibile, ed è quello che il wizard mostra.
 */
export interface ListingService extends ListingReadService {
  /**
   * Crea un annuncio in bozza esclusivamente da una bottle_unit già presente
   * in Cantina. La catalogazione privata/pubblica appartiene a CellarService.
   */
  crea(dati: DatiVenditaDaCantina): Promise<Result<{ id: string; slug: string }>>;
  /**
   * VP-C. Bozza che offre le bottiglie indicate (1-120, identiche, proprie,
   * chiuse, in nessun altro annuncio in corso): `listing_crea_lotto`. Il prezzo
   * è per bottiglia. Con una bottiglia sola equivale a `crea`.
   */
  creaLotto(dati: DatiVenditaLotto): Promise<Result<{ id: string; slug: string }>>;
  /**
   * VP-C. Bottiglie in vendita di un proprio annuncio: mai sotto quelle
   * prenotate. Aumentando, il database aggiunge bottiglie identiche libere
   * della propria Cantina. Restituisce i conteggi aggiornati.
   */
  impostaQuantita(id: string, quantita: number): Promise<Result<QuantitaAnnuncio>>;
  /** VP-C. Conteggi di ogni proprio annuncio, per id di annuncio. */
  quantitaMie(): Promise<Result<Record<string, QuantitaAnnuncio>>>;
  /**
   * L'annuncio letto dal suo proprietario, in **qualunque** stato, incluso uno
   * che la vista pubblica non restituisce più. Non prende un identificativo di
   * utente in nessuna posizione: la riga è quella di `auth.uid()`, risolta
   * dalla sessione dentro il servizio, ed è la RLS a deciderlo.
   *
   * Il tipo di ritorno vive in `listing-service.ts` e non qui perché nomina
   * `ListingStato`, che è l'enum del database: metterlo in questo file
   * significherebbe che i mock debbano conoscere gli stati reali.
   */
  mioAnnuncio(idOrSlug: string): Promise<import("./listing-service").AnnuncioProprietario | null>;
  /**
   * Gli annunci di chi chiede, in qualunque stato, dal più recente. Come
   * `mioAnnuncio` non prende un identificativo di utente: la sessione lo
   * risolve dentro il servizio. Un errore di lettura torna `[]` e non lo
   * propaga, come `elenco()`.
   */
  mieiAnnunci(): Promise<import("./listing-service").AnnuncioProprietario[]>;
  /**
   * La stessa lettura di `mieiAnnunci()`, con l'esito ancora distinguibile.
   * Serve a chi trasformerebbe quel `[]` in un numero mostrato — un conteggio
   * di annunci attivi — dove un errore di lettura diventerebbe uno zero falso.
   */
  mieiAnnunciConEsito(): Promise<Result<import("./listing-service").AnnuncioProprietario[]>>;
  aggiorna(id: string, dati: Partial<DatiModificaAnnuncio>): Promise<Result<void>>;
  /**
   * Dichiara confezione originale e modalità di consegna alla rete logistica.
   *
   * Non è un `aggiorna()` con tre campi in più. Quelle tre colonne non sono nel
   * GRANT per colonna di `authenticated`: l'unica porta è
   * `public.listing_logistica_dichiara`, che verifica `auth.uid()`, la
   * proprietà della riga, lo stato dell'annuncio, i valori ammessi, il tetto di
   * quattro fotografie e l'esistenza di ciascun oggetto nel bucket `annunci`.
   * Un UPDATE diretto tornerebbe indietro con zero righe modificate e nessun
   * errore, cioè il peggiore dei modi di non funzionare.
   *
   * Non prende un `seller_id`: il venditore è la sessione, e passarlo
   * suggerirebbe di poter dichiarare per conto di un altro.
   *
   * Va chiamata PRIMA di `pubblica()`: senza entrambe le dichiarazioni la
   * transizione verso `attivo` rifiuta l'annuncio.
   */
  /**
   * WI-020: il venditore ha SCELTO la condizione (non è il valore proposto). Non cambia l'annuncio: registra che
   * la condizione attuale è una sua dichiarazione, l'unica che entra nello storico dei prezzi.
   */
  dichiaraCondizione(listingId: string, condizione: Wine["condizione"]): Promise<Result<void>>;
  dichiaraLogistica(
    listingId: string,
    dichiarazione: {
      confezioneOriginaleTipo: ConfezioneOriginaleTipo | null;
      /** Percorsi nel bucket `annunci`, mai URL: al massimo quattro. */
      confezioneOriginaleFoto: string[];
      handoffVenditore: HandoffVenditore | null;
    },
  ): Promise<Result<void>>;
  pubblica(id: string): Promise<Result<void>>;
  sospendi(id: string, motivo?: string): Promise<Result<void>>;
  scadi(id: string): Promise<Result<void>>;
}

// ---- Proposte & Ordini -----------------------------------------------------
export type ProposalStatus =
  | "inviata"
  | "controproposta"
  | "accettata"
  | "rifiutata"
  | "scaduta"
  | "convertita";

export type ProposalRecord = {
  id: string;
  listing_id: string;
  buyer_id: string;
  seller_id: string;
  prezzo_richiesto_cents: number;
  prezzo_proposto_cents: number;
  controproposta_cents: number | null;
  stato: ProposalStatus;
  scadenza: string;
  created_at: string;
  updated_at: string;
};

export type OrderStatus =
  | "in_attesa_pagamento"
  | "pagato"
  | "in_preparazione"
  | "spedito"
  | "consegnato"
  | "verifica"
  | "completato"
  | "contestato"
  | "rimborsato"
  | "annullato";
export type OrderDeliveryMode = "consegna_mano" | "spedizione";

/**
 * Stato del trasferimento verso il venditore (Fase 7b). È **ortogonale** a
 * `OrderStatus`, non una sua estensione: un ordine `completato` può avere il
 * Transfer ancora da creare, in corso o fallito. Rispecchia l'enum
 * `public.payout_stato`: i due elenchi vanno cambiati insieme.
 */
export type PayoutStatus =
  | "trattenuto"
  | "in_attesa"
  | "in_corso"
  | "trasferito"
  | "bloccato"
  | "fallito";

export type OrderRecord = {
  id: string;
  listing_id: string;
  proposal_id: string | null;
  buyer_id: string;
  seller_id: string;
  seller_bottle_unit_id: string;
  buyer_bottle_unit_id: string | null;
  stato: OrderStatus;
  delivery_mode: OrderDeliveryMode;
  /**
   * Quanto incassa il venditore. La commissione sta sopra, non dentro. Da VP-C
   * è il subtotale dell'ordine: `prezzo_unitario_cents × quantita`.
   */
  prezzo_cents: number;
  /** VP-C: bottiglie dell'ordine (1 per ogni ordine anteriore). */
  quantita?: number;
  /** VP-C: prezzo per bottiglia congelato alla prenotazione. */
  prezzo_unitario_cents?: number;
  /**
   * I tre parametri congelati alla creazione. Non si rileggono dalla
   * configurazione corrente, e ci sono tutti e tre perché il risultato da solo
   * non spiegherebbe più un ordine vecchio una volta cambiato il listino.
   */
  margine_obiettivo_bps: number;
  riferimento_stripe_percentuale_bps: number;
  riferimento_stripe_fisso_cents: number;
  /** Il rincaro risultante. La percentuale effettiva si deriva, non si legge. */
  commissione_cents: number;
  /**
   * VP-D: classe economica del venditore decisa dal database alla creazione e
   * congelata: spiega il margine (privati 800 bps, Partner 1500 bps).
   */
  venditore_classe?: ClasseVenditore;
  /**
   * Base di mercato: `prezzo + commissione`. Colonna generata. L'imballaggio
   * **non** entra qui, mai — è ciò che tiene intatta la formula del rincaro e
   * la riconciliazione della 7b.
   */
  totale_cents: number;
  payout_stato: PayoutStatus;
  consegnato_at: string | null;
  auto_rilascio_scadenza: string | null;
  ricezione_confermata_at: string | null;
  contestato_at: string | null;
  contestazione_motivo: string | null;
  currency: "eur";
  reservation_expires_at: string;
  paid_at: string | null;
  created_at: string;
  updated_at: string;

  // ---- Fase 7c ----
  preparazione_avviata_at: string | null;
  spedito_at: string | null;
  corriere: string | null;
  tracking_number: string | null;
  imballaggio_checklist: VoceChecklist[];
  /**
   * Proiezione di compatibilità delle sole prove CORRENTI, riscritta dal
   * database a ogni registrazione. Dalla WP3 non è più una colonna che il
   * client possa popolare: mandare una stringa qualsiasi non crea una prova.
   */
  imballaggio_foto: string[];
  /** Il metodo dichiarato dal venditore sull'annuncio, congelato alla creazione. */
  imballaggio_codice: string | null;
  imballaggio_provider: string | null;
  imballaggio_etichetta: string | null;
  imballaggio_cents: number;
  /** Punto fisico, scelto dopo il pagamento. Non ha prezzo. */
  imballaggio_punto_id: string | null;
  imballaggio_punto_nome: string | null;
  imballaggio_scelto_at: string | null;
  /**
   * Quanto viene davvero addebitato: `prezzo + commissione + imballaggio`.
   * Seconda colonna generata, ed è questo il numero della riga `payments`.
   */
  addebito_totale_cents: number;

  // ---- WP6B: cancello di preparazione ----
  /**
   * Istante in cui la preparazione è risultata conforme: sei voci canoniche,
   * entrambe le prove correnti e rotta pronta. `null` finché uno dei requisiti
   * manca; una riapertura strutturale lo azzera prima di correggere le prove.
   * Il database è l'autorità, l'interfaccia lo rispecchia soltanto.
   */
  preparazione_confermata_at: string | null;
};

/**
 * I due tipi obbligatori di prova fotografica della preparazione:
 * `interno_pre_chiusura` documenta l'imballaggio ancora aperto e
 * `collo_finale` il pacco chiuso. Devono essere entrambe correnti.
 */
export type ShippingEvidenceKind = "collo_finale" | "interno_pre_chiusura";

/**
 * Una prova CORRENTE. `url` è una URL firmata a scadenza breve, prodotta al
 * momento della lettura: il bucket è privato e nel database non c'è nessuna
 * URL persistente.
 */
export type ShippingEvidence = {
  evidence_kind: ShippingEvidenceKind;
  created_at: string;
  url: string;
};

export type PaymentStatus =
  | "checkout_pending"
  | "processing"
  | "paid"
  | "failed"
  | "expired"
  | "partially_refunded"
  | "refunded";

export type PaymentRecord = {
  id: string;
  order_id: string;
  stato: PaymentStatus;
  amount_cents: number;
  amount_refunded_cents: number;
  currency: "eur";
  created_at: string;
  updated_at: string;
};

export interface ProposalService {
  invia(listingId: string, prezzoCents: number): Promise<Result<ProposalRecord>>;
  controproposta(id: string, prezzoCents: number): Promise<Result<ProposalRecord>>;
  accetta(id: string): Promise<Result<ProposalRecord>>;
  rifiuta(id: string): Promise<Result<void>>;
  mie(): Promise<Result<ProposalRecord[]>>;
}

/**
 * Come per `ListingService`, un metodo per transizione e non un
 * `aggiornaStato(id, stato)`: ogni passaggio ha precondizioni diverse e vive in
 * una funzione SQL dedicata, quindi chiedere una transizione che non esiste
 * dev'essere impossibile da scrivere.
 *
 * Nessun metodo di rilascio: il Transfer non è un'azione dell'interfaccia. Il
 * compratore conferma, e il rilascio lo esegue il job server-side — se una
 * schermata potesse chiederlo, il denaro dipenderebbe da chi apre una pagina.
 */
export interface OrderService {
  acquisti(): Promise<Result<OrderRecord[]>>;
  vendite(): Promise<Result<OrderRecord[]>>;
  get(id: string): Promise<Result<OrderRecord | null>>;
  /**
   * Solo il venditore, da `pagato`. Idempotente: riaprire la preparazione
   * aggiorna la checklist e non riscrive l'istante di avvio, che è ciò che
   * distingue il seller status «nuovo» da «da_preparare».
   */
  preparaSpedizione(
    id: string,
    checklist: VoceChecklist[],
    foto?: string[],
  ): Promise<Result<OrderRecord>>;
  /**
   * Prepara la fotografia (ridimensionamento e ricodifica in WebP, che è anche
   * ciò che elimina EXIF e GPS), la carica nel bucket privato e la registra
   * come prova CORRENTE del suo tipo. Una prova precedente dello stesso tipo
   * non viene cancellata: diventa sostituita. Ritorna `true` se ha sostituito
   * qualcosa.
   *
   * Il percorso non torna al chiamante e non va mostrato: l'interfaccia lavora
   * su URL firmate a scadenza breve.
   */
  registraProvaSpedizione(
    id: string,
    kind: ShippingEvidenceKind,
    file: File,
  ): Promise<Result<{ replaced: boolean }>>;
  /** Le sole prove correnti dell'ordine, già firmate. Solo il venditore. */
  proveSpedizione(id: string): Promise<Result<ShippingEvidence[]>>;
  /**
   * Solo il venditore, solo da `in_preparazione` e solo con la preparazione
   * confermata. Dalla WP3 `pagato` non è più uno stato di partenza ammesso.
   */
  segnaSpedito(id: string, corriere: string, trackingNumber: string): Promise<Result<OrderRecord>>;
  /** Solo il venditore. Fa partire la finestra di verifica. */
  segnaConsegnato(id: string): Promise<Result<OrderRecord>>;
  /** Solo il compratore. Libera i fondi trattenuti. Idempotente. */
  confermaRicezione(id: string): Promise<Result<OrderRecord>>;
  /**
   * Nessun `contesta` qui, dalla Fase 7c: aprire una contestazione significa
   * anche creare il fascicolo con descrizione e foto, e la porta è
   * `DisputeService.apri`. La RPC `ordine_contesta` della 7b resta il motore
   * interno, ma il suo `execute` è stato revocato ad `authenticated` proprio
   * perché lato client resti una sola strada.
   */
}

// ---- Pagamenti -------------------------------------------------------------

/**
 * Ciò che serve al browser per montare **un solo** componente di pagamento.
 *
 * `clientSecret` non è un URL: i metodi disponibili (carta, wallet, PayPal,
 * Satispay) sono capability configurate sull'account presso il fornitore, non
 * flussi separati da costruire. `checkoutUrl` resta per un fornitore che offra
 * soltanto una pagina ospitata.
 *
 * La scomposizione arriva dal server ed è quella congelata sull'ordine: il
 * browser la mostra e non la ricalcola.
 *
 * Da D1 il totale può essere coperto in parte o del tutto dal saldo Vinea del
 * compratore: `saldoApplicatoCents` e `importoProviderCents` sono le due metà
 * decise dal server, e `saldoOnly` dice che non esiste nessun pagamento da
 * montare perché il saldo ha coperto tutto. In quel caso `clientSecret` e
 * `checkoutUrl` sono entrambi `null` per costruzione, non per errore.
 */
export type CheckoutAperto = {
  clientSecret: string | null;
  checkoutUrl: string | null;
  orderId: string;
  amountCents: number;
  prezzoVenditoreCents: number | null;
  commissioneCents: number | null;
  margineObiettivoBps: number | null;
  riferimentoStripePercentualeBps: number | null;
  riferimentoStripeFissoCents: number | null;
  currency: string;
  saldoApplicatoCents: number;
  importoProviderCents: number;
  saldoOnly: boolean;
};

export interface PaymentService {
  creaCheckout(input: {
    listingId: string;
    proposalId?: string;
    deliveryMode: OrderDeliveryMode;
    idempotencyKey: string;
    /**
     * Un'intenzione, non un importo: quanto saldo si applichi lo decide il
     * server come min(spendibile, totale) dentro la transazione di
     * prenotazione. Il browser non ha un campo importo da poter sbagliare.
     */
    usaSaldo?: boolean;
    /** VP-C: bottiglie dello stesso annuncio; assente = 1. */
    quantita?: number;
  }): Promise<Result<CheckoutAperto>>;
  perOrdine(orderId: string): Promise<Result<PaymentRecord | null>>;
}

// ---- Saldo Vinea (D1) -------------------------------------------------------
//
// Il saldo è contabilità autoritativa del database, non un numero derivato dal
// browser. Il client legge soltanto dalla porta `balance_riepilogo` e scrive
// soltanto attraverso le due porte dei prelievi: nessuna lettura diretta delle
// tabelle, nessuna scrittura sul ledger.

/** I tipi di movimento esposti da `balance_riepilogo`, nell'ordine del dominio. */
export type MovimentoSaldoTipo =
  | "vendita_pending"
  | "vendita_disponibile"
  | "vendita_storno"
  | "rettifica_rimborso"
  | "acquisto_prenotato"
  | "acquisto_addebito"
  | "acquisto_rilascio"
  | "acquisto_rimborso"
  | "prelievo_prenotato"
  | "prelievo_eseguito"
  | "prelievo_annullato";

export type MovimentoSaldo = {
  id: string;
  tipo: MovimentoSaldoTipo;
  deltaPendingCents: number;
  deltaAvailableCents: number;
  deltaReservedCents: number;
  createdAt: string;
};

export type PrelievoSaldoStato =
  | "richiesto"
  | "in_corso"
  /** Il trasferimento può essere già partito senza che il sistema lo sappia: bloccato e in verifica. */
  | "esito_incerto"
  | "trasferito"
  | "fallito"
  | "annullato";

export type PrelievoSaldo = {
  id: string;
  stato: PrelievoSaldoStato;
  amountCents: number;
  createdAt: string;
  transferredAt: string | null;
};

/**
 * La fotografia del proprio conto. `spendableCents` è già il disponibile meno
 * l'impegnato, calcolato dal server: chi lo mostra non deve rifare la sottrazione.
 */
export type SaldoVinea = {
  currency: "eur";
  pendingCents: number;
  availableCents: number;
  reservedCents: number;
  spendableCents: number;
  movimenti: MovimentoSaldo[];
  prelievi: PrelievoSaldo[];
};

export type PrelievoRichiesto = {
  id: string;
  stato: PrelievoSaldoStato;
  amountCents: number;
  createdAt: string;
};

/**
 * Il database ha rifiutato un prelievo nuovo perché la sessione non è stata
 * aperta negli ultimi 15 minuti (403 `reauth_required`). Non è un errore da
 * mostrare e basta: chi chiama deve far confermare l'identità e ripetere la
 * STESSA richiesta, chiave di idempotenza compresa.
 */
export type RiautenticazioneRichiesta = { ok: false; error: string; riautenticazione: true };

export interface BalanceService {
  /** Saldo e storia del solo titolare autenticato. */
  riepilogo(limiteMovimenti?: number): Promise<Result<SaldoVinea>>;
  /**
   * Impegna i centesimi e accoda il bonifico. L'importo è l'unica scelta del
   * chiamante; la destinazione la conosce soltanto il server.
   *
   * `idempotencyKey` è obbligatoria: senza, un secondo click o un ritentativo
   * dopo un errore di rete aprirebbe un secondo prelievo. Chi ritenta la stessa
   * richiesta deve rimandare la stessa chiave, e riceverà lo stesso prelievo.
   */
  richiediPrelievo(
    amountCents: number,
    idempotencyKey: string,
  ): Promise<Result<PrelievoRichiesto> | RiautenticazioneRichiesta>;
  /** Scioglie la prenotazione di un prelievo ancora fermo in coda. */
  annullaPrelievo(withdrawalId: string): Promise<Result<void>>;
}

// ---- Incassi del venditore -------------------------------------------------

export type SellerPayoutAccount = {
  id: string;
  seller_id: string;
  provider: string;
  charges_enabled: boolean;
  payouts_enabled: boolean;
  details_submitted: boolean;
  requisiti_pendenti: string[];
  disabled_reason: string | null;
  created_at: string;
  updated_at: string;
};

/**
 * Il dominio che chiude il debito `seller_enabled` della Fase 6a.
 *
 * Non c'è alcun metodo per *abilitare* un venditore, e l'assenza è il punto:
 * `charges_enabled` e `payouts_enabled` arrivano solo da un evento firmato dal
 * fornitore, e da lì un trigger deriva il ruolo. Un'interfaccia può avviare
 * l'onboarding e leggere lo stato, non decretarne l'esito.
 */
export interface SellerPayoutService {
  /** Apre o riprende l'onboarding ospitato e restituisce il link. */
  avviaOnboarding(): Promise<Result<{ onboardingUrl: string; expiresAt: string | null }>>;
  /** Stato del proprio account, o `null` se l'onboarding non è mai partito. */
  mioAccount(): Promise<Result<SellerPayoutAccount | null>>;
}

// ---- Configurazione di mercato ---------------------------------------------

/**
 * VP-D: classe economica del venditore, decisa dal database (stato Partner e
 * classe d'inventario dell'annuncio), mai dal client. Privati 800 bps, Partner
 * 1500 bps, stessa formula.
 */
export type ClasseVenditore = "privato" | "partner";

/** La configurazione corrente di una classe, dalla vista pubblica a colonne chiuse. */
export type MarketplaceConfigPubblica = {
  margine_obiettivo_bps: number;
  riferimento_stripe_percentuale_bps: number;
  riferimento_stripe_fisso_cents: number;
  auto_rilascio_giorni: number;
  classe_venditore: ClasseVenditore;
};

export interface MarketplaceConfigService {
  /**
   * La riga corrente della classe indicata, o `null` se la classe non ne ha
   * una: nessun ripiego su un'altra classe. Il preventivo di un annuncio non
   * passa da qui ma da `listing_preventivo`, che sceglie la classe da sé.
   */
  corrente(classe: ClasseVenditore): Promise<Result<MarketplaceConfigPubblica | null>>;
}

// ---- Provider di incasso ---------------------------------------------------
// `PaymentService` è ciò che la UI chiama; `PaymentProvider` è ciò che il server
// usa per parlare con l'incasso. Sono due livelli distinti e non vanno fusi.
// Il modello è `AIProvider` in backend/ai_provider.py — un contratto che non
// nomina il fornitore — non `StripeGatewayProtocol` in backend/stripe_service.py,
// che è una cucitura per sostituire l'SDK e non il provider.

/** Riferimento opaco a una transazione presso il provider. */
export type ProviderPaymentRef = {
  provider: string;
  sessionId: string;
  intentId?: string | null;
};

/**
 * Tutto risolto server-side: nessun campo di questo tipo arriva dal client.
 * Gli identificativi sono di dominio Vinea, non del fornitore: sta all'adapter
 * decidere come trasportarli.
 *
 * Rispecchia `CheckoutRequest` in supabase/functions/_shared/payment-provider.ts,
 * che vive nel runtime Deno e non puo' importare da qui: i due vanno cambiati
 * insieme.
 */
export type CheckoutRequest = {
  orderId: string;
  buyerId: string;
  listingId: string;
  descrizione: string;
  amountCents: number;
  currency: string;
  successUrl: string;
  cancelUrl: string;
  idempotencyKey: string;
  expiresAt: string | null;
  /** Dominio proprietario dell'incasso (assente = vino). */
  dominio?: "accessori";
};

export type CheckoutHandle = {
  ref: ProviderPaymentRef;
  redirectUrl: string;
};

/**
 * Tassonomia interna degli esiti: non è il vocabolario di nessun provider.
 * Questi identificatori sono anche il contratto verso la RPC
 * `payment_apply_provider_event`, che ramifica su di essi e non sui nomi
 * evento del provider. Aggiungere un caso qui è un cambio di schema.
 */
export type PaymentOutcomeKind =
  | "pending"
  | "authorized"
  | "settled"
  | "failed"
  | "expired"
  | "refunded";

export type PaymentOutcome =
  | { kind: "pending" }
  | { kind: "authorized" }
  | { kind: "settled"; amountCents: number; currency: string; settledAt: string }
  | { kind: "failed"; reason: string }
  | { kind: "expired" }
  | { kind: "refunded"; refundedCents: number; fully: boolean };

/**
 * Evento tradotto dal provider. I campi `declared*` sono dichiarazioni del
 * provider da riverificare server-side contro l'ordine: non sono verità.
 */
export type ProviderEvent = {
  id: string;
  occurredAt: string;
  ref: ProviderPaymentRef;
  outcome: PaymentOutcome;
  declaredAmountCents: number;
  declaredCurrency: string;
  orderRef: string | null;
};

export interface PaymentProvider {
  readonly id: string;
  /** Apre la sessione di checkout presso il provider. */
  apriCheckout(input: CheckoutRequest): Promise<Result<CheckoutHandle>>;
  /** Interroga il provider sullo stato di una transazione. */
  statoPagamento(ref: ProviderPaymentRef): Promise<Result<PaymentOutcome>>;
  /**
   * Verifica la firma e traduce l'evento. Riceve il raw body, non un oggetto
   * già deserializzato: la verifica di firma è sui byte trasmessi.
   * Traduce e basta — non decide e non scrive stato: la transizione resta
   * nella RPC, che riconfronta importo, valuta e ordine.
   */
  interpretaEvento(input: {
    rawBody: string;
    headers: Headers;
    secret: string;
  }): Promise<Result<ProviderEvent>>;
}

// ---- Fase 7c: consegna, tracking, contestazione, recensione ----------------

/**
 * Stato dell'ordine visto dal **venditore**. Non è una colonna: si deriva da
 * `OrderRecord` con `sellerStatusDaOrdine`, che rispecchia la funzione SQL
 * `public.order_seller_stato`. Due colonne di stato sulla stessa riga sono due
 * scritture da tenere allineate, e prima o poi divergono.
 *
 * Rispecchia `SellerOrderStatus` in frontend/src/data/orders.ts: i due elenchi
 * vanno cambiati insieme.
 */
export type SellerOrderStatus =
  | "nuovo"
  | "da_preparare"
  | "da_spedire"
  | "spedito"
  | "consegnato"
  | "completato"
  | "contestato"
  | "rimborsato"
  | "annullato";

/** Rispecchia `public.tracking_event_tipo`. */
export type TrackingEventTipo = "info" | "spedizione" | "consegna" | "problema" | "sistema";

export type TrackingEventRecord = {
  id: number;
  order_id: string;
  tipo: TrackingEventTipo;
  titolo: string;
  descrizione: string | null;
  luogo: string | null;
  created_at: string;
};

/** Rispecchia `public.dispute_stato`. */
export type DisputeStato = "aperta" | "in_valutazione" | "rimborsata" | "risolta" | "respinta";
export type DisputeSellerResponseKind = "accetta" | "contesta" | "propone_soluzione";
export type DisputeLifecycleStatus =
  | "attesa_venditore" | "risposta_venditore" | "documentazione_completa"
  | "in_revisione" | "risolta_acquirente" | "risolta_venditore"
  | "accordo" | "respinta" | "cancellata";
export type DisputeResolutionKind =
  | "favore_acquirente" | "favore_venditore" | "accordo" | "respinta" | "cancellata";
export type DisputeEventKind =
  | "aperta" | "risposta_venditore" | "presa_in_carico" | "risolta"
  | "revisione_iniziata" | "decisione_registrata" | "decisione_corretta";
export type DisputeActorKind = "compratore" | "venditore" | "admin" | "sistema";

/**
 * Il fascicolo della contestazione. `risolta_da` non c'è, e l'assenza è
 * deliberata: la colonna esiste ma resta fuori dal `GRANT`, perché chi ha
 * deciso la pratica è dato di moderazione e non informazione dovuta alle parti.
 */
export type DisputeRecord = {
  id: string;
  order_id: string;
  aperta_da: string;
  motivo: string;
  descrizione: string;
  foto: string[];
  stato: DisputeStato;
  esito_nota: string | null;
  apertura_at: string;
  chiusura_at: string | null;
  venditore_scadenza_at: string;
  venditore_risposta_tipo: DisputeSellerResponseKind | null;
  venditore_risposta: string | null;
  venditore_foto: string[];
  venditore_risposta_at: string | null;
  documentazione_completa_at: string | null;
  lifecycle_status: DisputeLifecycleStatus;
  review_started_at: string | null;
  resolution_kind: DisputeResolutionKind | null;
  resolution_note: string | null;
  resolved_at: string | null;
  resolution_version: number;
};

export type DisputeEventRecord = {
  id: number | string;
  dispute_id: string;
  actor_kind: DisputeActorKind;
  event_kind: DisputeEventKind;
  detail: Record<string, unknown>;
  created_at: string;
};

export type OrderReviewRecord = {
  id: string;
  order_id: string;
  autore_id: string;
  destinatario_id: string;
  voto: number;
  conformita: number;
  imballaggio: number;
  comunicazione: number;
  testo: string | null;
  created_at: string;
};

/** Una voce della checklist di imballaggio, come la salva il venditore. */
export type VoceChecklist = { id: string; label: string; done: boolean };

export interface TrackingService {
  /** Timeline di un ordine, dal più vecchio al più recente. */
  perOrdine(orderId: string): Promise<Result<TrackingEventRecord[]>>;
}

/**
 * Nessun metodo di risoluzione, e l'assenza è il punto: in `frontend/` il
 * pannello mostrava a entrambe le parti tre bottoni che chiudevano la pratica,
 * sotto la scritta «Azioni demo». Era impalcatura, non un modello di permessi.
 * `ordine_contestazione_risolvi` esiste ma non ha alcun `GRANT` verso
 * `authenticated`: è back-office, e non può essere chiamata da qui.
 */
export interface DisputeService {
  apri(input: {
    orderId: string;
    motivo: string;
    descrizione: string;
    foto?: string[];
  }): Promise<Result<OrderRecord>>;
  perOrdine(orderId: string): Promise<Result<DisputeRecord | null>>;
  eventi(disputeId: string): Promise<Result<DisputeEventRecord[]>>;
  caricaProva(orderId: string, file: File): Promise<Result<string>>;
  eliminaProve(paths: string[]): Promise<Result<void>>;
  rispondiVenditore(input: {
    orderId: string;
    tipo: DisputeSellerResponseKind;
    risposta: string;
    foto?: string[];
  }): Promise<Result<void>>;
}

/**
 * L'ammissibilità di un ordine alla recensione, come la calcola il server.
 *
 * Il browser non ricostruisce questa regola, e da D9 non ne conserva nemmeno
 * una versione «di presentazione»: la funzione locale che guardava lo stato
 * dell'ordine è stata rimossa da `lib/orders/seller-status`. Una seconda
 * definizione della stessa regola è una regola che può divergere dalla prima, e
 * la prima è `private.recensione_ammessa`.
 */
export type EleggibilitaRecensione = {
  orderId: string;
  eligible: boolean;
  alreadyReviewed: boolean;
  reviewId: string | null;
  /**
   * Perché non è recensibile, in forma grossolana: `recensibile`,
   * `gia_recensito`, `contestato`, `non_concluso`. Sono i quattro valori che il
   * database produce, e nessuno di essi è un dato che il compratore non abbia
   * già sulla propria riga d'ordine.
   */
  motivo: MotivoEleggibilita;
};

export type MotivoEleggibilita =
  | "recensibile"
  | "gia_recensito"
  | "contestato"
  | "non_concluso";

/** La replica del destinatario, come la restituisce il database. */
export type OrderReviewRispostaRecord = {
  id: string;
  review_id: string;
  autore_id: string;
  testo: string;
  created_at: string;
};

export interface ReviewService {
  invia(input: {
    orderId: string;
    voto: number;
    conformita: number;
    imballaggio: number;
    comunicazione: number;
    testo?: string | null;
  }): Promise<Result<OrderReviewRecord>>;
  perOrdine(orderId: string): Promise<Result<OrderReviewRecord | null>>;
  /**
   * L'ammissibilità di **tutti** gli ordini di chi chiama, in una lettura sola.
   *
   * Non prende un identificativo, e l'assenza è deliberata due volte: non c'è
   * modo di chiedere l'ordine di qualcun altro, e la pagina `/acquisti` non fa
   * una chiamata per riga. Chi ha bisogno di un singolo ordine cerca la sua
   * voce nell'elenco.
   */
  eleggibilita(): Promise<Result<EleggibilitaRecensione[]>>;
  /**
   * La replica del destinatario. Il chiamante non passa la propria identità: il
   * database legge `destinatario_id` dalla recensione e rifiuta chiunque altro,
   * compreso l'autore della recensione stessa.
   */
  rispondi(input: {
    reviewId: string;
    testo: string;
  }): Promise<Result<OrderReviewRispostaRecord>>;
  /** La replica associata a una recensione, se esiste. */
  rispostaPerRecensione(
    reviewId: string,
  ): Promise<Result<OrderReviewRispostaRecord | null>>;
}

// ---- Fase 7c: imballaggio ---------------------------------------------------

/** Come la bottiglia entra nella rete logistica. Vocabolario Vinea, non di un fornitore. */
export type PackagingModalita = "kit_a_domicilio" | "centro_partner" | "punto_quartiere";

/**
 * Un punto fisico dove consegnare la bottiglia. In Fase 7c i dati sono
 * inventati e le coordinate non corrispondono a nulla: questo tipo è la forma
 * che un fornitore vero dovrà riempire, non un indirizzario Vinea.
 */
export type PackagingPoint = {
  id: string;
  nome: string;
  indirizzo: string;
  cap: string;
  citta: string;
  provincia: string;
  /** Finte in Fase 7c. Presenti perché una mappa vera le chiederà. */
  lat: number | null;
  lon: number | null;
  /** Metri in linea d'aria dal riferimento richiesto. Finta in Fase 7c. */
  distanzaMetri: number | null;
  orari: string | null;
};

/**
 * Un'opzione di consegna alla rete logistica. `prezzoCents` è **indicativo per
 * il browser**: l'importo che finisce sull'ordine lo rilegge il server da
 * `packaging_options` al momento della prenotazione. Il client non manda mai
 * un prezzo.
 */
export type PackagingOption = {
  codice: string;
  provider: string;
  modalita: PackagingModalita;
  etichetta: string;
  descrizione: string | null;
  prezzoCents: number;
  /** Se true, la scelta non è completa senza un `PackagingPoint`. */
  richiedePunto: boolean;
};

/** Che cosa resta congelato sull'ordine dopo la scelta. */
export type PackagingSelection = {
  codice: string | null;
  provider: string | null;
  etichetta: string | null;
  prezzoCents: number;
  puntoId: string | null;
  puntoNome: string | null;
  sceltoAt: string | null;
};

/**
 * Ciò che l'interfaccia chiama. Non conosce alcun fornitore e non decide alcun
 * prezzo: chiede il listino per mostrarlo, registra una dichiarazione per
 * codice sull'annuncio, e dopo il pagamento registra il punto fisico — che non
 * ha prezzo e quindi non muove alcun importo.
 */
export interface PackagingService {
  /** Il listino corrente, dalla vista pubblica a colonne chiuse. */
  opzioni(): Promise<Result<PackagingOption[]>>;
  /** Punti disponibili per un'opzione, vicino a un riferimento geografico. */
  punti(input: {
    codice: string;
    cap: string | null;
  }): Promise<Result<PackagingPoint[]>>;
  /**
   * Il venditore dichiara il metodo sull'annuncio. Nessun prezzo fra i
   * parametri: lo risolve `order_checkout_reserve` dalla versione corrente.
   */
  dichiaraSuAnnuncio(listingId: string, codice: string | null): Promise<Result<void>>;
  /** Il venditore sceglie il punto fisico, dopo il pagamento. Non tocca importi. */
  scegliPunto(input: {
    orderId: string;
    puntoId: string;
    puntoNome: string;
  }): Promise<Result<OrderRecord>>;
}

/**
 * Ciò che il **server** userà per parlare con la rete logistica. Un fornitore
 * vero implementa questo, non `PackagingService`. Il modello è `AIProvider` in
 * backend/ai_provider.py — un contratto che non nomina il fornitore — e la
 * stessa distinzione a due livelli di `PaymentService` / `PaymentProvider`.
 *
 * In Fase 7c l'unica implementazione è `FakePackagingProvider` e vive nel
 * browser, perché non esiste alcuna chiamata esterna da nascondere dietro una
 * Edge Function. Quando il fornitore sarà vero, l'implementazione si sposta
 * dietro una Edge Function e questa interfaccia non cambia.
 */
export interface PackagingProvider {
  readonly id: string;
  opzioniDisponibili(input: {
    near: { cap: string; citta: string; provincia: string } | null;
    formato: string | null;
    quantita: number;
  }): Promise<Result<PackagingOption[]>>;
  puntiVicini(input: { codice: string; cap: string | null }): Promise<Result<PackagingPoint[]>>;
  /**
   * Conferma la scelta presso il fornitore. In Fase 7c non fa nulla di remoto e
   * restituisce un riferimento inventato. Esiste già ora perché un fornitore
   * vero emette qui un identificativo di ritiro, e aggiungerlo dopo
   * significherebbe cambiare la firma dell'unico punto di integrazione.
   */
  prenota(input: {
    codice: string;
    puntoId: string | null;
    riferimentoOrdine: string;
  }): Promise<Result<{ provider: string; prenotazioneId: string }>>;
}

// ---- Messaggi --------------------------------------------------------------
export type PageCursor = {
  createdAt: string;
  id: string;
};

export type RealtimeState =
  | "idle"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "offline"
  | "error";

export type ConversationParticipant = {
  userId: string;
  username: string;
  avatarUrl: string;
};

export type ConversationSummary = {
  id: string;
  listingId: string;
  listingSlug: string;
  listingPriceCents: number;
  orderId: string | null;
  orderStatus: string | null;
  counterpart: ConversationParticipant;
  wineName: string;
  wineImage: string;
  writable: boolean;
  lastMessageId: string | null;
  lastMessageAt: string | null;
  lastMessagePreview: string | null;
  unreadCount: number;
  activityAt: string;
  createdAt: string;
};

export type ConversationPage = {
  items: ConversationSummary[];
  nextCursor: PageCursor | null;
};

export type Message = {
  id: string;
  conversationId: string;
  senderId: string | null;
  kind: "user" | "system";
  body: string;
  createdAt: string;
};

export type MessagePage = {
  items: Message[];
  nextCursor: PageCursor | null;
};

export type OpenConversationInput =
  | { listingId: string; orderId?: never }
  | { listingId?: never; orderId: string };

export type SendMessageInput = {
  conversationId: string;
  text: string;
  idempotencyKey: string;
};

export interface MessagingService {
  conversazioni(cursor?: PageCursor, limit?: number): Promise<Result<ConversationPage>>;
  messaggi(
    conversationId: string,
    cursor?: PageCursor,
    limit?: number,
  ): Promise<Result<MessagePage>>;
  apri(input: OpenConversationInput): Promise<Result<{ conversationId: string }>>;
  invia(input: SendMessageInput): Promise<Result<Message>>;
  segnaLetti(conversationId: string, messageId?: string): Promise<Result<void>>;
}

// ---- Club — Fase 12a -------------------------------------------------------
//
// Questo blocco sostituisce uno stub che stava qui da prima della Fase 12: gli
// stessi quattro metodi, ma con `unknown[]`, `unknown | null` e `void`, cioe
// senza un tipo di ritorno e senza un ramo d'errore. Era il segnaposto di un
// dominio che viveva nello store demo, non un contratto.
//
// La forma e quella della convenzione Result delle Fasi 7 e 8, non le promesse
// nude di ModerationService: quella e piu vecchia della convenzione, non un
// modello da seguire.
//
// Nessun metodo prende un `userId`, in nessuna posizione. Non e una
// preferenza di stile: `club_memberships.user_id` arriva da `DEFAULT
// auth.uid()` e non e nel grant di INSERT, quindi un parametro del genere non
// avrebbe nemmeno un posto in cui finire.

export type ClubPostingMode = "OPEN" | "OWNER_ONLY";
export type ClubAccessType = "aperto" | "chiuso";
export type ClubMembershipRequestStatus = "in_attesa" | "approvata" | "rifiutata" | "annullata";

export type Club = {
  slug: string;
  nome: string;
  // I quattro assi di filtro sono opzionali: un club per tipologia non ha un
  // territorio, uno per territorio non ha un produttore.
  territorio: string | null;
  denominazione: string | null;
  produttore: string | null;
  tipologia: string | null;
  descrizione: string;
  regole: string[];
  // Conteggio calcolato dalla vista: `club_memberships` non e leggibile oltre
  // le righe proprie, quindi il client non ha modo di derivarlo da se.
  membri: number;
  // Stato del solo chiamante. Per un visitatore anonimo e sempre `false`.
  seguito: boolean;
  // Proprietario del club: null per i club di sistema/legacy. La vista lo
  // espone in lettura ma non e scrivibile dal client: lo assegna la RPC.
  ownerId: string | null;
  ownerUsername: string | null;
  // OPEN: tutti gli abilitati scrivono. OWNER_ONLY: solo il proprietario crea
  // post e risposte; lettura, follow, like e moderazione invariati.
  postingMode: ClubPostingMode;
  // Percorso nel bucket club-covers (<uid>/<uuid>.webp), non un URL. Null se il
  // club usa la UI generica. L'URL si ricompone da configurazione fidata.
  coverImage: string | null;
  // Se il club e del chiamante. La UI ci decide se mostrare il composer nei
  // club OWNER_ONLY. Per un anonimo e sempre `false`.
  mio: boolean;
  accessType: ClubAccessType;
  requirements: string | null;
  membershipRequestStatus: ClubMembershipRequestStatus | null;
  createdAt: string;
};

// ---- Contenuti dei club (12b) -----------------------------------------------
//
// I sette valori sono quelli di PostTipo del mock
// (frontend/src/data/communities.ts:134-135), replicati qui perche il CHECK a
// database e questa unione devono dire la stessa cosa. A database e un CHECK e
// non un enum: sono etichette di filtro della UI, non gli stati di una
// macchina.
export type ClubPostTipo =
  | "discussione"
  | "domanda"
  | "degustazione"
  | "confronto"
  | "consiglio"
  | "sondaggio"
  | "annuncio";

// Il vino di cui un post parla, risolto dal server da `wine_id` oppure dalla
// bottiglia collegata. La vista NON pubblica l'identificativo della bottiglia:
// cio che l'autore rende pubblico e la bottiglia di cui parla, non la chiave
// con cui la sua cantina la nomina.
export type ClubPostVino = {
  slug: string;
  produttore: string;
  nome: string;
  annata: number;
};

// L'annuncio collegato, quando esiste ancora ed e ancora pubblico. E' `null`
// anche per un post che ne aveva uno: se nel frattempo e stato sospeso o
// venduto la vista non lo risolve piu, e il post resta leggibile senza.
export type ClubPostAnnuncio = {
  id: string;
  slug: string;
  prezzoCents: number;
};

export type ClubPost = {
  id: string;
  clubSlug: string;
  tipo: ClubPostTipo;
  titolo: string;
  corpo: string;
  autoreId: string;
  autoreUsername: string;
  autoreAvatarUrl: string | null;
  vino: ClubPostVino | null;
  annuncio: ClubPostAnnuncio | null;
  risposte: number;
  miPiace: number;
  // Stato del solo chiamante, come `seguito` su Club. Per un anonimo e sempre
  // `false`.
  piaciuto: boolean;
  // Se il post e del chiamante. La UI ci decide se offrire "Segnala": non si
  // segnala se stessi.
  mio: boolean;
  createdAt: string;
};

export type ClubPostRisposta = {
  id: string;
  postId: string;
  corpo: string;
  autoreId: string;
  autoreUsername: string;
  autoreAvatarUrl: string | null;
  mio: boolean;
  createdAt: string;
};

// I tre allegati sono facoltativi e nessuno di essi e verificato dal client:
// la bottiglia dev'essere dell'autore e l'annuncio dev'essere pubblico, e
// entrambe le cose le stabilisce un trigger a database. Qui sono opzionali
// perche la maggior parte dei post non ne ha.
export type NuovoClubPost = {
  clubSlug: string;
  tipo: ClubPostTipo;
  titolo: string;
  corpo: string;
  bottleUnitId?: string | null;
  wineId?: string | null;
  listingId?: string | null;
};

// Input di proposta di un club utente. Nessun ownerId: lo assegna il server
// (owner_id = auth.uid() dentro club_proposta_crea). coverImage e il percorso nel bucket
// club-covers gia caricato dal client, oppure null per la UI generica.
export type NuovoClub = {
  nome: string;
  descrizione: string;
  categoria: string;
  territorio?: string | null;
  accessType: ClubAccessType;
  requirements?: string | null;
  regole: string[];
  postingMode: ClubPostingMode;
  coverImage?: string | null;
};

export type ClubProposal = {
  slug: string;
  status: "in_attesa";
};

export interface ClubService {
  elenco(): Promise<Result<Club[]>>;
  // `null` e una risposta legittima e non un errore: lo slug non esiste.
  dettaglio(slug: string): Promise<Result<Club | null>>;
  // Invia una proposta via RPC; il Club diventa pubblico soltanto dopo la
  // revisione amministrativa.
  crea(input: NuovoClub): Promise<Result<ClubProposal>>;
  // Cover del club: carica un WebP gia preparato nel bucket club-covers sotto
  // la cartella del chiamante e restituisce il percorso (non un URL).
  // eliminaCover serve al cleanup quando la proposta fallisce dopo l'upload.
  caricaCoverClub(file: File): Promise<Result<string>>;
  eliminaCoverClub(percorso: string): Promise<Result<void>>;
  // Restituiscono il club riletto e non `void`: seguire cambia `membri`, che
  // e un conteggio del server. Farlo indovinare al client significa mostrare
  // un numero che diverge dal database al primo caso concorrente.
  segui(slug: string): Promise<Result<Club>>;
  smettiSegui(slug: string): Promise<Result<Club>>;

  // ---- 12b: contenuti ------------------------------------------------------
  // Nessuna di queste firme accetta un identificativo di utente, per la stessa
  // ragione delle quattro sopra: `autore_id` arriva da un DEFAULT del database
  // e non e nel grant di INSERT, quindi un parametro del genere non avrebbe
  // nemmeno un posto in cui finire.
  // Senza slug: le discussioni piu recenti di TUTTI i club, che e cosa mostrano
  // i due tab di /community. Con lo slug: quelle di un club solo. Un parametro
  // opzionale e non due metodi perche cambia un filtro, non la lettura.
  discussioni(clubSlug?: string): Promise<Result<ClubPost[]>>;
  creaDiscussione(input: NuovoClubPost): Promise<Result<ClubPost>>;
  risposte(postId: string): Promise<Result<ClubPostRisposta[]>>;
  creaRisposta(postId: string, corpo: string): Promise<Result<ClubPostRisposta>>;
  // Restituiscono il post riletto, non `void`: `miPiace` e un conteggio del
  // server, e farlo indovinare al client lo fa divergere al primo caso
  // concorrente. Stessa scelta gia fatta per `segui`.
  mettiLike(postId: string): Promise<Result<ClubPost>>;
  togliLike(postId: string): Promise<Result<ClubPost>>;
}

// ---- Notifiche -------------------------------------------------------------
// Destinazioni tipizzate: nel database vive il tipo piu l'identificativo, mai un
// URL. `cellar` porta al profilo di una Cantina pubblica seguita.
export type NotificationDestination =
  | { kind: "none" }
  | { kind: "conversation"; conversationId: string }
  | { kind: "listing"; listingId: string }
  | { kind: "order"; orderId: string }
  | { kind: "club"; clubSlug: string }
  | { kind: "cellar"; profileId: string };

export type Notification = {
  id: string;
  category: "marketplace" | "community" | "sistema";
  eventType: string;
  body: string;
  destination: NotificationDestination;
  readAt: string | null;
  createdAt: string;
};

export type NotificationPage = {
  items: Notification[];
  nextCursor: PageCursor | null;
};

export interface NotificationService {
  elenco(cursor?: PageCursor, limit?: number): Promise<Result<NotificationPage>>;
  nonLette(): Promise<Result<number>>;
  segnaLetta(id: string): Promise<Result<void>>;
  segnaTutteLette(): Promise<Result<number>>;
}

// ---- Moderazione -----------------------------------------------------------
export interface ModerationService {
  segnala(input: Omit<Report, "id" | "createdAt" | "stato">): Promise<Report>;
  segnalazioniUtente(userId: string): Promise<Report[]>;
  coda(): Promise<Report[]>;
  aggiornaStato(id: string, stato: ReportStatus, nota?: string): Promise<void>;
  eseguiAzione(
    target: { tipo: ReportTargetType; id: string },
    azione: ModAction,
    motivo: string,
  ): Promise<AuditEntry>;
  auditLog(): Promise<AuditEntry[]>;
}

// ---- AI — Fase 10 ----------------------------------------------------------
//
// Questo blocco sostituisce un'interfaccia `AiService` dimostrativa che stava
// qui da prima della Fase 10, con tre metodi — `identificaBottiglia`,
// `miglioraSfondo`, `suggerisciAbbinamento` — e nessuna implementazione, né
// mock né reale. Non descriveva il perimetro migrato: due dei tre metodi erano
// funzionalità che nel legacy non esistono (identificazione da foto, sfondo
// reale) e mancavano invece le due che esistono, la chat Sommelier e il
// suggerimento di catalogazione. Era una dichiarazione di intenti, non un
// contratto, e va corretta la nota che diceva il contrario: `AiService`
// esisteva, semplicemente descriveva un'altra cosa.
//
// Ciò che segue è il perimetro del checkpoint 10a + 10b: le tre funzionalità
// che il legacy ha davvero. `identificaBottiglia` e `miglioraSfondo` tornano
// con la 7.3a e la 7.13, che hanno una sessione di spec propria.
export type AiJobStatus =
  "in_attesa" | "in_elaborazione" | "completata" | "richiede_conferma" | "fallita";

/** Un vino proposto dall'abbinamento. */
export type AbbinamentoScelta = {
  /**
   * Identificativo di un annuncio di `public_listings`, non di un vino di
   * catalogo: con la decisione 7.8 i candidati li risolve il server, quindi un
   * identificativo proposto è dimostrabilmente un annuncio reale e pubblicato.
   * Nel JSON che il modello produce il campo si chiama ancora `wine_id`, perché
   * il prompt di sistema è quello del legacy e non è stato riscritto.
   */
  annuncioId: string;
  motivazione: string;
};

export type Abbinamento = {
  intro: string;
  scelte: AbbinamentoScelta[];
};

/** I nove campi di `ListingResponse` (`backend/ai_routes.py:232-241`). */
export type CatalogazioneSuggerimento = {
  nome: string;
  produttore: string;
  annata: number | null;
  denominazione: string;
  regione: string;
  tipologia: string;
  noteDegustazione: string;
  condizioniSuggerite: string;
  /** Sempre in [0,1]: fuori intervallo o assente vale 0. */
  confidence: number;
};

export type SommelierRuolo = "utente" | "sommelier";

export type SommelierMessaggio = {
  ruolo: SommelierRuolo;
  contenuto: string;
  createdAt: string;
};

export type SommelierEsito = {
  testo: string;
  /**
   * Vero quando lo stream è finito senza l'evento di chiusura. La decisione 7.7
   * lo tratta come **caso atteso** e non come errore raro: una Edge Function che
   * inoltra uno stream può essere troncata quando il worker viene ritirato, e
   * una risposta parziale è una risposta da tenere, non un guasto da mostrare.
   */
  troncato: boolean;
};

/**
 * WI-004 — il contesto che il client chiede al Sommelier. È una RICHIESTA, non un
 * dato: il browser non porta attributi, inventari né il proprietario; il server
 * rilegge tutto e ricava l'identità dal token.
 * - `vino`: l'annuncio realmente consultato (identificativo, dato pubblico);
 * - `cantina`: `consenso` è letteralmente `true`, per quella richiesta soltanto.
 */
export type RichiestaContestoSommelier =
  /** WI-EXECUTION-19 C: `economia` chiede al SERVER i riferimenti di mercato; il browser non porta mai un prezzo né un costo. */
  | { tipo: "vino"; annuncioId: string; economia?: boolean }
  /** WI-008: un vino del catalogo canonico scelto esplicitamente. Il server verifica il codice e rilegge i dati. */
  | { tipo: "ricerca"; produttore: string; nome: string; codice: string }
  /** `costo` (consenso al costo d'acquisto personale) ha senso solo con `economia`: lo impone `richiestaContestoServer`. */
  | { tipo: "cantina"; consenso: true; economia?: boolean; costo?: boolean };

export interface AiService {
  /** Abbinamento cibo-vino. Il catalogo lo risolve il server (7.8). */
  abbinamento(query: string): Promise<Result<Abbinamento>>;
  /** Suggerimento di catalogazione da testo. Almeno uno dei due campi. */
  catalogazione(
    input: { ocrText?: string; hint?: string },
  ): Promise<Result<CatalogazioneSuggerimento>>;
  /** Storico di una conversazione, già filtrato su (proprietario, sessione). */
  sommelierStorico(sessionId: string): Promise<Result<SommelierMessaggio[]>>;
  sommelierCancella(sessionId: string): Promise<Result<void>>;
  /**
   * Una battuta di conversazione. `onDelta` riceve i frammenti mano a mano;
   * l'esito finale dice se lo stream è arrivato in fondo.
   */
  sommelierChat(
    input: { sessionId: string; messaggio: string; contesto?: RichiestaContestoSommelier },
    onDelta: (delta: string) => void,
  ): Promise<Result<SommelierEsito>>;
}

// ---- Price Intelligence — Fase 1A (sola lettura) ----------------------------
//
// Il contratto della fondazione prezzi, e nient'altro che quello. La 1A
// raccoglie storia; la 1A NON la interpreta. Qui non compaiono - e non vanno
// aggiunti in questa fase - fascia di prezzo, tendenza, prezzo suggerito,
// punteggio di affidabilità, ranking o media: sono decisioni della 1B, e una
// firma che le anticipasse costringerebbe la 1B a nascere già vincolata a una
// forma scelta prima di avere i dati per sceglierla.
//
// Tre vincoli che chi tocca questo blocco deve rispettare:
//
//   * il contratto è AGNOSTICO RISPETTO ALLA FONTE. `fonte` è oggi un solo
//     valore, `vinea_interno`, perché oggi esiste una sola fonte. Il giorno in
//     cui la cabina autorizzasse un fornitore esterno, quel giorno si aggiunge
//     un'etichetta all'enum di dominio e questo tipo la riceve: nessuna firma
//     va riscritta, nessun chiamante va toccato. Fino ad allora il valore
//     unico non è un segnaposto da riempire, è la misura di quante fonti sono
//     accese;
//   * la lettura interna a Vinea NON dipende da alcun flag. Non esiste un
//     `PRICE_INTELLIGENCE_ENABLED` da consultare prima di chiamare `storico`:
//     lo storico dei prezzi Vinea è dato di Vinea e funziona sempre. I flag,
//     se un giorno serviranno, riguarderanno i fornitori esterni, non questo;
//   * il tipo NON contiene `sellerId`, `buyerId`, `orderId`, `listingId`, né
//     alcun identificativo di persona. Non per scelta di questo file: la vista
//     `public.wine_price_history` non li espone, e la tabella base non ha
//     grant per i ruoli client. Aggiungerli qui sarebbe impossibile prima
//     ancora che sbagliato.

/**
 * Che cosa dice un'osservazione. `richiesta` è un prezzo esposto in vetrina —
 * qualcuno lo chiede, nessuno l'ha ancora pagato. `vendita` è un prezzo
 * effettivamente pagato in una compravendita conclusa. Sono due informazioni
 * diverse e la 1B dovrà decidere se e come combinarle: mediarle senza deciderlo
 * significherebbe far scendere il mercato ogni volta che qualcuno vende, e
 * salire ogni volta che qualcuno sogna.
 */
export type PriceObservationTipo = "richiesta" | "vendita";

/** Da dove viene l'osservazione. Oggi Vinea, e soltanto Vinea. */
export type PriceObservationFonte = "vinea_interno";

/**
 * Una riga di storia, immutabile. Rispecchia esattamente le undici colonne di
 * `public.wine_price_history`.
 */
export type WinePriceObservation = {
  wineId: string;
  wineSlug: string;
  produttore: string;
  nome: string;
  annata: number;
  /**
   * Copiato sull'osservazione quando è nata, non letto in join al momento
   * della lettura: `wines.formato` è modificabile e non fa parte del vincolo
   * di unicità del catalogo, quindi una magnum e una 0,75 L possono essere la
   * stessa riga di catalogo. Un fatto avvenuto non si aggiorna.
   */
  formato: string;
  tipo: PriceObservationTipo;
  fonte: PriceObservationFonte;
  /** Intero positivo in centesimi. Mai un float, mai un prezzo formattato. */
  prezzoCents: number;
  /** Oggi sempre `"eur"`: il vincolo di riga non ammette altro. */
  valuta: string;
  /**
   * L'istante ECONOMICO, non quello in cui Vinea l'ha saputo. Per una vendita è
   * il momento del pagamento; per un backfill è il momento reale
   * dell'acquisizione, mai una data di pubblicazione usata all'indietro come
   * se fosse storia del prezzo.
   */
  observedAt: string;
};

export interface PriceIntelligenceService {
  /**
   * Storia grezza di un vino, dalla più recente alla più vecchia.
   *
   * `formato` è opzionale ma raramente omettibile per davvero: senza, la serie
   * mescola bottiglie di capienza diversa, e confrontare una magnum con una
   * 0,75 L non è un arrotondamento, è un altro mercato. Chi chiama senza
   * `formato` sta chiedendo TUTTA la storia del vino e deve saperlo.
   *
   * Non aggrega, non ordina per prezzo, non filtra i valori anomali e non
   * restituisce un intervallo: restituisce ciò che è stato osservato.
   */
  storico(input: WinePriceStoricoInput): Promise<Result<WinePriceObservation[]>>;
}

/**
 * Come si nomina il vino di cui si chiede la storia — Fase 1B.
 *
 * La 1A conosceva solo l'UUID, perché lo scriveva il database. Il primo
 * chiamante vero, `/annuncio/[id]`, non ce l'ha: il modello `Wine` porta
 * `wineSlug`, non `wineId`, e allargarlo per trasportare un UUID che serve a
 * una sola lettura significherebbe far pagare a WineCard, DrinkWindow e a ogni
 * altro consumatore di `Wine` il costo di una colonna che non useranno mai.
 *
 * Lo slug è una chiave altrettanto buona: `public.wine_price_history` espone
 * `wine_slug` fra le sue undici colonne e il catalogo lo tiene unico. Le due
 * forme sono alternative e non cumulative — `wineId?: never` sul ramo dello
 * slug esiste perché passarli entrambi non è una comodità, è un chiamante che
 * non sa quale dei due crede.
 */
export type WinePriceStoricoInput = {
  /**
   * Vedi `PriceIntelligenceService.storico`: omesso, la serie mescola capienze
   * diverse. Il confronto è esatto (a meno degli spazi ai bordi), perché la
   * stringa è scritta una volta dal catalogo e copiata verbatim
   * sull'osservazione: allentarlo è l'unico modo per far collassare due formati
   * davvero diversi in una serie sola.
   */
  formato?: string;
  limite?: number;
} & ({ wineId: string; wineSlug?: never } | { wineSlug: string; wineId?: never });

// ---- Logistica — WP6A ------------------------------------------------------
//
// Il dominio logistico vive in `private`: nessun ruolo client ha un `GRANT`
// sulle tabelle autoritative, e questi contratti descrivono soltanto ciò che
// le porte `SECURITY DEFINER` restituiscono. Un tipo qui non è un permesso:
// se il database non espone un campo, aggiungerlo a questi tipi non lo rende
// leggibile.

/** Le due estremità di una rotta. Generiche di proposito: niente nomi di
 * corriere, niente enum commerciali. */
export type LogisticsEndpointKind = "pudo" | "domicilio";

/**
 * Cosa il client può dire su un preventivo: la merce, l'imballaggio scelto e
 * la rotta. **Nessun importo logistico**: tariffa, IVA, buffer e commissione
 * li legge il motore dal database. `itemPriceCents` non fa eccezione — è una
 * simulazione finché non esiste un ordine, e la conferma lo riconcilia con
 * `orders.prezzo_cents` prima di legare i due.
 */
export type LogisticsQuoteInput = {
  itemPriceCents: number;
  packagingSku: string;
  originKind: LogisticsEndpointKind;
  destinationKind: LogisticsEndpointKind;
  /** Peso della merce; il motore ci somma il peso prudenziale dell'imballaggio. */
  weightG?: number;
  serviceLevel?: string;
};

/**
 * Il preventivo come lo emette il motore. Le componenti restano **distinte**
 * per contratto: `marketplaceCommissionCents` è la commissione del
 * marketplace, non entra in nessuna voce logistica e non è compresa in
 * `buyerLogisticsTotalCents`. `sellerPickupDeductionCents` è una decurtazione
 * sul ricavo del venditore: non è un importo che l'acquirente paga.
 */
export type LogisticsQuote = {
  quoteId: string;
  packagingCents: number;
  packagingDistributionCents: number;
  transportStandardCents: number;
  technologyCents: number;
  otherTransactionalCents: number;
  logisticsBufferCents: number;
  buyerUpgradeCents: number;
  sellerPickupDeductionCents: number;
  buyerLogisticsTotalCents: number;
  realLogisticsCostCents: number;
  marketplaceCommissionCents: number;
  marketplaceMarginBps: number;
  currency: string;
  providerCode: string;
  serviceCode: string;
  weightG: number;
  volumeCm3: number;
  /** Versioni che hanno prodotto il numero: senza di queste il preventivo non
   * sarebbe ricostruibile a distanza di mesi. */
  packagingVersionId: string;
  rateVersionId: string;
  rateDestinationVersionId: string | null;
  rateOriginVersionId: string | null;
  quoteConfigVersionId: string;
  marketplaceConfigId: number;
  calculatedAt: string;
  expiresAt: string;
};

/** Rilettura del proprio preventivo: le stesse componenti più gli estremi e
 * lo stato di conferma. Owner-scoped nel database, non nella UI. */
export type LogisticsQuoteSnapshot = LogisticsQuote & {
  itemPriceCents: number;
  packagingSku: string;
  originKind: LogisticsEndpointKind;
  destinationKind: LogisticsEndpointKind;
  serviceLevel: string;
  confirmedOrderId: string | null;
  confirmedAt: string | null;
};

/** Esito della conferma. `alreadyConfirmed` distingue il replay idempotente
 * dalla prima conferma: nessuno dei due muove denaro. */
export type LogisticsQuoteConfirmation = {
  quoteId: string;
  confirmedOrderId: string;
  confirmedAt: string;
  alreadyConfirmed: boolean;
};

export interface LogisticsQuoteService {
  calcola(input: LogisticsQuoteInput): Promise<Result<LogisticsQuote>>;
  leggi(quoteId: string): Promise<Result<LogisticsQuoteSnapshot>>;
  /**
   * Lega un preventivo a un ordine e si ferma lì: non scrive su `orders`, non
   * tocca `payments`, `payouts` o `balance_*`. L'aggancio dal checkout è WP7.
   */
  conferma(quoteId: string, orderId: string): Promise<Result<LogisticsQuoteConfirmation>>;
}

// --- Configurazione (solo ruolo admin) --------------------------------------

export type LogisticsPackagingFormat =
  | "bottiglia_1"
  | "bottiglia_2"
  | "bottiglia_3"
  | "bottiglia_6"
  | "magnum_1_5l"
  | "bottiglia_12";

export type LogisticsPackagingSku = {
  id: string;
  sku: string;
  formato: LogisticsPackagingFormat;
  etichetta: string;
  lunghezzaMm: number;
  larghezzaMm: number;
  altezzaMm: number;
  pesoImballaggioG: number;
  pesoPrudenzialeG: number;
  providerCode: string | null;
  costoCents: number;
  vatBps: number;
  currency: string;
  active: boolean;
  effectiveFrom: string;
  effectiveTo: string | null;
};

export type LogisticsShippingRate = {
  id: string;
  providerCode: string;
  serviceCode: string;
  serviceLevel: string;
  originKind: LogisticsEndpointKind;
  destinationKind: LogisticsEndpointKind;
  minWeightG: number;
  maxWeightG: number;
  minVolumeCm3: number;
  maxVolumeCm3: number | null;
  baseRateCents: number;
  fuelSurchargeBps: number;
  vatBps: number;
  currency: string;
  active: boolean;
  effectiveFrom: string;
  effectiveTo: string | null;
};

export type LogisticsRateSurcharge = {
  id: string;
  rateId: string;
  code: string;
  label: string;
  amountCents: number;
  percentageBps: number;
  active: boolean;
};

export type LogisticsCostType =
  | "inbound"
  | "storage"
  | "picking"
  | "packing"
  | "packaging_distribution"
  | "monthly_fee"
  | "setup"
  | "technology";

export type LogisticsBillingUnit = "per_unit" | "per_order" | "per_month" | "fixed";

/** Dove finisce il costo dentro il preventivo. `null` significa «costo di
 * periodo»: resta nel modello economico e non viene spalmato su una spedizione. */
export type LogisticsQuoteComponent =
  | "packaging_distribution"
  | "technology"
  | "other_transactional";

export type LogisticsFulfillmentCost = {
  id: string;
  providerCode: string | null;
  costType: LogisticsCostType;
  billingUnit: LogisticsBillingUnit;
  amountCents: number;
  vatBps: number;
  minThreshold: number | null;
  maxThreshold: number | null;
  discountBps: number | null;
  quoteComponent: LogisticsQuoteComponent | null;
  currency: string;
  active: boolean;
  effectiveFrom: string;
  effectiveTo: string | null;
};

/** Il buffer logistico è separato dalla commissione del marketplace e può
 * valere zero. Non è una seconda copia dell'8%. */
export type LogisticsQuoteConfig = {
  id: string;
  bufferFixedCents: number;
  bufferBps: number;
  validitaSecondi: number;
  active: boolean;
  note: string | null;
  effectiveFrom: string;
  effectiveTo: string | null;
};

export type LogisticsPackKind = "single" | "fixed" | "mixed";

export type LogisticsPackLine = {
  id: string;
  sku: string;
  minQuantity: number;
  maxQuantity: number;
  defaultQuantity: number;
};

export type LogisticsPackDefinition = {
  id: string;
  code: string;
  label: string;
  packKind: LogisticsPackKind;
  minTotalUnits: number;
  maxTotalUnits: number | null;
  active: boolean;
  effectiveFrom: string;
  effectiveTo: string | null;
  lines: LogisticsPackLine[];
};

export type LogisticsPackagingStock = {
  id: string;
  sku: string;
  providerCode: string | null;
  availableQuantity: number;
  reservedQuantity: number;
  reorderPoint: number;
  reorderTarget: number;
};

export type LogisticsAdminConfig = {
  packagingSkus: LogisticsPackagingSku[];
  shippingRates: LogisticsShippingRate[];
  rateSurcharges: LogisticsRateSurcharge[];
  fulfillmentCosts: LogisticsFulfillmentCost[];
  quoteConfig: LogisticsQuoteConfig | null;
  packDefinitions: LogisticsPackDefinition[];
  packagingStock: LogisticsPackagingStock[];
};

/** Esito di un versionamento: la riga corrente è nuova, la precedente è
 * chiusa. Nessuna modifica in place dello storico. */
export type LogisticsVersionResult = {
  id: string;
  effectiveFrom: string;
};

export type LogisticsPackagingSkuInput = {
  sku: string;
  formato: LogisticsPackagingFormat;
  etichetta: string;
  lunghezzaMm: number;
  larghezzaMm: number;
  altezzaMm: number;
  pesoImballaggioG: number;
  pesoPrudenzialeG: number;
  providerCode?: string | null;
  costoCents: number;
  vatBps?: number;
  active?: boolean;
};

export type LogisticsRateSurchargeInput = {
  code: string;
  label: string;
  amountCents?: number;
  percentageBps?: number;
  active?: boolean;
};

export type LogisticsShippingRateInput = {
  providerCode: string;
  serviceCode: string;
  serviceLevel?: string;
  originKind: LogisticsEndpointKind;
  destinationKind: LogisticsEndpointKind;
  minWeightG?: number;
  maxWeightG: number;
  minVolumeCm3?: number;
  maxVolumeCm3?: number | null;
  baseRateCents: number;
  fuelSurchargeBps?: number;
  vatBps?: number;
  active?: boolean;
  surcharges?: LogisticsRateSurchargeInput[];
};

export type LogisticsFulfillmentCostInput = {
  providerCode?: string | null;
  costType: LogisticsCostType;
  billingUnit: LogisticsBillingUnit;
  amountCents: number;
  vatBps?: number;
  minThreshold?: number | null;
  maxThreshold?: number | null;
  discountBps?: number | null;
  quoteComponent?: LogisticsQuoteComponent | null;
  active?: boolean;
};

export type LogisticsQuoteConfigInput = {
  bufferFixedCents?: number;
  bufferBps?: number;
  validitaSecondi?: number;
  active?: boolean;
  note?: string | null;
};

export type LogisticsPackLineInput = {
  sku: string;
  minQuantity: number;
  maxQuantity: number;
  defaultQuantity: number;
};

export type LogisticsPackInput = {
  code: string;
  label: string;
  packKind: LogisticsPackKind;
  minTotalUnits: number;
  maxTotalUnits?: number | null;
  active?: boolean;
  lines?: LogisticsPackLineInput[];
};

export type LogisticsStockInput = {
  sku: string;
  providerCode?: string | null;
  availableQuantity?: number;
  reservedQuantity?: number;
  reorderPoint?: number;
  reorderTarget?: number;
};

/**
 * La configurazione si legge e si versiona soltanto da qui. Ogni metodo
 * corrisponde a una porta `SECURITY DEFINER` che verifica `auth.uid()` e il
 * ruolo `admin`: essere in una pagina admin non è un permesso, e questo
 * servizio non ne concede nessuno per conto proprio.
 */
export interface LogisticsConfigService {
  leggi(): Promise<Result<LogisticsAdminConfig>>;
  versionaPackaging(input: LogisticsPackagingSkuInput): Promise<Result<LogisticsVersionResult>>;
  versionaRate(input: LogisticsShippingRateInput): Promise<Result<LogisticsVersionResult>>;
  versionaCostoFulfillment(
    input: LogisticsFulfillmentCostInput,
  ): Promise<Result<LogisticsVersionResult>>;
  versionaQuoteConfig(input: LogisticsQuoteConfigInput): Promise<Result<LogisticsVersionResult>>;
  versionaPack(input: LogisticsPackInput): Promise<Result<LogisticsVersionResult>>;
  impostaStock(input: LogisticsStockInput): Promise<Result<{ id: string; sku: string }>>;
}

// ---- WP6B — Spedizione: contratto provider-neutral --------------------------
/**
 * `ShipmentProvider` è il contratto del **corriere**, e non va confuso con
 * `PackagingProvider` della 7c, che resta il fornitore dell'imballaggio: due
 * domini, due cataloghi, due cicli di vita. Un unico nome li avrebbe fatti
 * collassare alla prima implementazione.
 *
 * Qui dentro non compare nessun corriere per nome. `providerCode` e
 * `serviceCode` sono stringhe opache che arrivano dalla configurazione
 * versionata (WP6A) e attraversano questo strato senza essere interpretate: un
 * confronto fra `providerCode` e il nome di un corriere, in questo file o in
 * chi lo usa, sposterebbe nel codice una decisione commerciale che vive nei
 * dati e che cambia senza rilascio.
 *
 * Nessun fornitore reale è implementato. L'unico adattatore che esiste è
 * `createFakeShipmentProvider`, che non fa rete: la Beta assegna la rotta e
 * congela le prove, ma non compra ancora spedizioni.
 */

/**
 * La forma della **tratta**, non il corriere che la percorre. La Beta ne ammette
 * due sole: consegna del venditore a un punto della rete, oppure ritiro a
 * domicilio del venditore; la destinazione è sempre un punto di ritiro.
 *
 * `pudo_to_home` e `home_to_home` non esistono qui: non sono "non configurati",
 * sono fuori dal perimetro Beta, e un tipo che li nominasse inviterebbe a
 * scriverne il ramo.
 */
export type ShippingCapability = "pudo_to_pudo" | "home_to_pudo";

/**
 * Come il venditore consegna il collo alla rete, nella forma che serve al
 * provider. `modalita` riusa il vocabolario già dichiarato sull'annuncio
 * (`HandoffVenditore`) invece di aprirne un secondo: due elenchi delle stesse
 * due scelte divergono al primo cambiamento.
 */
export type SellerHandoff = {
  modalita: HandoffVenditore;
  /** Il punto scelto, quando la modalità è la consegna a un punto della rete. */
  pickupPointId: string | null;
};

/** Millimetri, sempre. L'unità è nel tipo perché un numero nudo si sbaglia. */
export type ParcelDimensions = {
  lunghezzaMm: number;
  larghezzaMm: number;
  altezzaMm: number;
};

export type ShipmentParcel = {
  dimensioni: ParcelDimensions;
  pesoG: number;
  /** Quanti colli: la Beta ne prevede uno, il contratto non lo impone. */
  quantita: number;
};

/**
 * Un punto della rete, dal lato del provider. `networkCode` distingue le reti
 * di uno stesso fornitore senza che questo strato sappia quali siano.
 */
export type PickupPoint = {
  id: string;
  providerCode: string;
  networkCode: string;
  nome: string;
  indirizzo: string;
  cap: string;
  citta: string;
  paese: string;
};

/** La rotta assegnata da Vinea: né il compratore né il venditore la scelgono. */
export type ShipmentRoute = {
  providerCode: string;
  serviceCode: string;
  capability: ShippingCapability;
  origine: SellerHandoff;
  destinazionePickupPointId: string;
};

export type ProviderShipmentQuote = {
  providerCode: string;
  serviceCode: string;
  /** Interi in centesimi: nessun float attraversa il confine del denaro. */
  importoCents: number;
  valuta: "EUR";
};

export type ProviderShipmentStato = "creata" | "annullata";

export type ProviderShipment = {
  shipmentId: string;
  providerCode: string;
  serviceCode: string;
  trackingNumber: string;
  stato: ProviderShipmentStato;
  creataAt: string;
};

/**
 * L'etichetta **generata dal fornitore**, presa e conservata così com'è.
 *
 * `pdfUrl` è il riferimento al documento; `zpl` esiste solo per le stampanti
 * termiche che lo accettano ed è facoltativo — `null` non è un guasto. Vinea non
 * ridisegna codici a barre né QR e non ritaglia l'etichetta: un barcode
 * rigenerato o tagliato è un collo che la rete rifiuta.
 */
export type ProviderLabel = {
  formato: ShipmentLabelFormat;
  pdfUrl: string;
  /** Riferimento opaco del fornitore, utile a ristampare senza ricreare. */
  reference: string;
  zpl: string | null;
};

/** I due soli fogli previsti: A4 210×297 mm e termica 100×150 mm. */
export type ShipmentLabelFormat = "a4" | "thermal_100x150";

export type ProviderTrackingStato =
  | "creata"
  | "in_transito"
  | "in_consegna"
  | "consegnata"
  | "giacenza"
  | "annullata";

export type ProviderTrackingEvent = {
  at: string;
  stato: ProviderTrackingStato;
  descrizione: string;
};

export type ProviderTrackingState = {
  shipmentId: string;
  stato: ProviderTrackingStato;
  eventi: ProviderTrackingEvent[];
};

export type ProofOfDelivery = {
  shipmentId: string;
  consegnataAt: string;
  /** Chi ha firmato, quando il fornitore lo dichiara. */
  firmatarioNome: string | null;
  documentoUrl: string | null;
};

/**
 * Il contratto del corriere. Ogni metodo torna un `Result`: un fornitore che
 * rifiuta non è un'eccezione del programma, è una risposta prevista, e lo strato
 * sopra la normalizza prima di mostrarla.
 */
export interface ShipmentProvider {
  /** I punti dove il compratore può ritirare. */
  listDestinationPickupPoints(input: {
    paese: string;
    cap: string;
    serviceCode: string;
  }): Promise<Result<PickupPoint[]>>;
  /** I punti dove il venditore può consegnare il collo. */
  listOriginDropoffPoints(input: {
    paese: string;
    cap: string;
    serviceCode: string;
  }): Promise<Result<PickupPoint[]>>;
  quoteShipment(input: {
    rotta: ShipmentRoute;
    collo: ShipmentParcel;
  }): Promise<Result<ProviderShipmentQuote>>;
  createShipment(input: {
    rotta: ShipmentRoute;
    collo: ShipmentParcel;
    riferimentoOrdine: string;
  }): Promise<Result<ProviderShipment>>;
  getLabel(input: {
    shipmentId: string;
    formato: ShipmentLabelFormat;
  }): Promise<Result<ProviderLabel>>;
  cancelShipment(input: { shipmentId: string }): Promise<Result<void>>;
  getTracking(input: { shipmentId: string }): Promise<Result<ProviderTrackingState>>;
  /** Il payload arriva non fidato: l'adattatore lo valida prima di tradurlo. */
  handleTrackingWebhook(input: {
    payload: unknown;
  }): Promise<Result<ProviderTrackingState>>;
  getProofOfDelivery(input: { shipmentId: string }): Promise<Result<ProofOfDelivery>>;
}

// ---- Vinea Partner — Blocco A ------------------------------------------
//
// Contratto delle porte `partner_*` (migrazione 20261011150000). Il client
// non decide nulla: identità, ruolo admin, transizioni e destinatario
// dell'invito li risolve il database. Nessuna condizione economica Partner
// passa da qui.

export type PartnerStato = "invitato" | "in_verifica" | "attivo" | "sospeso" | "revocato";

export type PartnerTipologia =
  | "enoteca"
  | "ristorazione"
  | "cantina_produttore"
  | "distribuzione"
  | "altro";

export type PartnerAzioneAdmin = "approva" | "restituisci" | "sospendi" | "riattiva" | "revoca";

export type PartnerInvitoStato = "valido" | "usato" | "revocato" | "scaduto";

/** Il Partner come lo vede il titolare (e l'amministrazione). */
export interface Partner {
  id: string;
  stato: PartnerStato;
  ragioneSociale: string | null;
  nomeCommerciale: string | null;
  partitaIva: string | null;
  paese: string;
  sedeIndirizzo: string | null;
  sedeCap: string | null;
  sedeCitta: string | null;
  sedeProvincia: string | null;
  emailCommerciale: string | null;
  tipologia: PartnerTipologia | null;
  inviatoVerificaAt: string | null;
  attivoDal: string | null;
  sospesoAt: string | null;
  revocatoAt: string | null;
  ultimoMotivo: string | null;
  createdAt: string;
  updatedAt: string;
  /** Revocato e non ancora riabilitato da Vinea: nessuna vendita, nemmeno privata. */
  venditeBloccate: boolean;
}

export interface PartnerAdmin extends Partner {
  titolareId: string;
  titolareEmail: string | null;
  titolareUsername: string | null;
  invitoEmail: string;
}

export interface PartnerDatiInput {
  ragioneSociale: string;
  nomeCommerciale: string;
  partitaIva: string;
  emailCommerciale: string;
  tipologia: PartnerTipologia | null;
  sedeIndirizzo: string;
  sedeCap: string;
  sedeCitta: string;
  sedeProvincia: string;
}

/** Un invito nell'elenco admin. Il token non c'è: esce una sola volta. */
export interface PartnerInvito {
  id: string;
  email: string;
  stato: PartnerInvitoStato;
  scadeAt: string;
  createdAt: string;
  usatoAt: string | null;
  revocatoAt: string | null;
  motivoRevoca: string | null;
  notaAdmin: string | null;
  partnerId: string | null;
}

export interface PartnerInvitoCreato {
  invitoId: string;
  email: string;
  token: string;
  scadeAt: string;
}

export interface PartnerService {
  /** `null` = nessun Partner per chi è collegato. */
  mio(): Promise<Result<Partner | null>>;
  accettaInvito(token: string): Promise<Result<string>>;
  aggiornaDati(dati: PartnerDatiInput): Promise<Result<Partner>>;
  inviaVerifica(): Promise<Result<PartnerStato>>;
}

// ---- Vinea Partner — Blocco B: vetrina --------------------------------
//
// Contratto delle porte `vetrina_partner_*` e `acquisto_da_venditore_disponibile`
// (migrazione 20261011200000). La vetrina pubblica è un elenco chiuso di
// campi: nessuna partita IVA, ragione sociale, indirizzo, email o stato
// amministrativo arriva fin qui, perché il database non li restituisce.

/** I contenuti curati dal titolare: testi e percorsi nel bucket `partner-vetrine`. */
export interface VetrinaPartnerContenuti {
  presentazione: string | null;
  descrizione: string | null;
  logoPath: string | null;
  copertinaPath: string | null;
  fotoPaths: string[];
}

/** La vetrina pubblica di un Partner attivo. */
export interface VetrinaPartnerPubblica extends VetrinaPartnerContenuti {
  partnerId: string;
  titolareId: string;
  nomeCommerciale: string;
  tipologia: PartnerTipologia | null;
  sedeCitta: string | null;
  sedeProvincia: string | null;
  paese: string;
  attivoDal: string | null;
  aggiornataAt: string | null;
}

/** La vetrina come la vede il titolare, in ogni stato del suo Partner. */
export interface VetrinaPartnerMia extends Omit<VetrinaPartnerPubblica, "nomeCommerciale"> {
  nomeCommerciale: string | null;
  stato: PartnerStato;
  /** Il server dice se può salvare: stato del Partner e dell'account. */
  modificabile: boolean;
  /** `<titolare>/<partner>`: l'unica cartella in cui la policy lascia caricare. */
  cartella: string;
}

export interface VetrinaPartnerService {
  /** `null` = nessun Partner per chi è collegato. */
  mia(): Promise<Result<VetrinaPartnerMia | null>>;
  salva(contenuti: VetrinaPartnerContenuti): Promise<Result<VetrinaPartnerMia>>;
  /** Carica un WebP già preparato nella cartella indicata; restituisce il percorso. */
  caricaMedia(cartella: string, file: Blob): Promise<Result<string>>;
  /**
   * Cancella file non più usati. Best effort: la policy rifiuta da sé un file
   * ancora in uso o di qualcun altro, e un residuo non è un errore per l'utente.
   */
  cancellaMedia(percorsi: string[]): Promise<void>;
}

export interface VetrinaPartnerPubblicaService {
  /** `null` = il profilo non è la vetrina di un Partner attivo. */
  perProfilo(userId: string): Promise<Result<VetrinaPartnerPubblica | null>>;
  /** Specchio del gate: `false` se il venditore è un Partner attivo o sospeso. */
  acquistoDisponibile(sellerId: string): Promise<Result<boolean>>;
  /** I Club approvati creati dal titolare, dalla vista pubblica dei Club. */
  clubDelTitolare(userId: string): Promise<Result<ClubDelTitolare[]>>;
  /**
   * VP-C. Prodotti commerciali pubblicati del Partner attivo
   * (`vetrina_partner_catalogo`), mai annunci personali del titolare. Vuoto
   * finché la vendita Partner (VP-D) non permette di pubblicarli.
   */
  catalogo(partnerId: string): Promise<Result<ProdottoVetrina[]>>;
}

/** Un prodotto del catalogo commerciale, al prezzo per bottiglia. */
export interface ProdottoVetrina {
  listingId: string;
  slug: string;
  produttore: string;
  nome: string;
  annata: number;
  formato: string;
  prezzoCents: number;
  disponibili: number;
}

export interface ClubDelTitolare {
  slug: string;
  nome: string;
  territorio: string | null;
}

export interface PartnerAdminService {
  creaInvito(input: {
    email: string;
    validitaGiorni: number;
    nota: string | null;
  }): Promise<Result<PartnerInvitoCreato>>;
  revocaInvito(invitoId: string, motivo: string | null): Promise<Result<void>>;
  inviti(): Promise<Result<PartnerInvito[]>>;
  partner(stato: PartnerStato | null): Promise<Result<PartnerAdmin[]>>;
  decidi(
    partnerId: string,
    azione: PartnerAzioneAdmin,
    motivo: string | null,
  ): Promise<Result<PartnerStato>>;
  /** Nuova abilitazione alle vendite private del titolare di un Partner revocato. */
  riabilitaVendite(partnerId: string, motivo: string): Promise<Result<void>>;
  /** Sospende gli annunci aperti del titolare; restituisce quanti. */
  sospendiAnnunci(partnerId: string, motivo: string): Promise<Result<number>>;
  /** Spegnimento di emergenza di `vendita_partner` (solo verso spento). */
  spegniVenditaPartner(motivo: string): Promise<Result<void>>;
}

// ---- Indirizzi e consegna (pre-lancio) -----------------------------------

/** Un indirizzo della rubrica del chiamante (solo Italia, deciso dal database). */
export interface Indirizzo {
  id: string;
  etichetta: string | null;
  destinatario: string;
  via: string;
  cap: string;
  citta: string;
  provincia: string;
  paese: string;
  telefono: string | null;
  note: string | null;
  predefinitoRitiro: boolean;
  predefinitoConsegna: boolean;
}

export interface IndirizzoInput {
  etichetta: string;
  destinatario: string;
  via: string;
  cap: string;
  citta: string;
  provincia: string;
  telefono: string;
  note: string;
  predefinitoRitiro: boolean;
  predefinitoConsegna: boolean;
}

/** Estremo di una spedizione come lo vede una parte dell'ordine. */
export interface EstremoSpedizione {
  tipo: "pudo" | "domicilio" | "sede";
  citta: string | null;
  provincia: string | null;
  /** Presente solo per l'indirizzo della parte che legge. */
  dettaglio: {
    destinatario: string;
    via: string;
    cap: string;
    paese: string;
    telefono: string | null;
    note: string | null;
  } | null;
}

export interface IndirizziOrdine {
  origine: EstremoSpedizione;
  destinazione: EstremoSpedizione;
  congelatoAt: string;
}

export interface IndirizziService {
  miei(): Promise<Result<Indirizzo[]>>;
  /** Crea (`id` nullo) o modifica un indirizzo proprio. */
  salva(id: string | null, dati: IndirizzoInput): Promise<Result<Indirizzo>>;
  archivia(id: string): Promise<Result<void>>;
  /** Destinazione letta dal checkout: punto di ritiro o un indirizzo proprio. */
  impostaConsegna(
    listingId: string,
    destinazione: "pudo" | "home",
    indirizzoId: string | null,
  ): Promise<Result<void>>;
  /** Indirizzi congelati di un ordine, con riservatezza per parte (`null` se assenti). */
  ordine(orderId: string): Promise<Result<IndirizziOrdine | null>>;
}

// ---- Accessori Vinea (VPM-015A) -------------------------------------------
// Catalogo e bozze, senza prezzo, ordini o pagamenti. Le letture dipendono da
// `anteprima`: `true` e riservato a un admin reale e lo applica il database.

export interface AccessoriLetturaService {
  categorie(anteprima: boolean): Promise<Result<CategoriaAccessorio[]>>;
  elenco(categoriaSlug: string | null, anteprima: boolean): Promise<Result<SchedaAccessorio[]>>;
  /** `null` = nessuna scheda visibile con quell'indirizzo. */
  dettaglio(slug: string, anteprima: boolean): Promise<Result<SchedaAccessorio | null>>;
  /**
   * URL firmate (a tempo) delle foto, indicizzate per percorso. Il bucket e
   * privato: i percorsi non firmabili dal chiamante mancano dal risultato.
   */
  urlImmagini(percorsi: readonly string[]): Promise<Result<Record<string, string>>>;
}

export interface AccessoriAdminService {
  /** Interruttore di visibilita pubblica e diritto di rilascio del chiamante. */
  stato(): Promise<Result<StatoAmministrativo>>;
  /**
   * Accende (solo con il ruolo di rilascio, deciso dal database) o spegne (ogni
   * admin) la visibilita pubblica. Il motivo e obbligatorio e registrato.
   */
  impostaVisibilita(attiva: boolean, motivo: string): Promise<Result<boolean>>;
  urlImmagini(percorsi: readonly string[]): Promise<Result<Record<string, string>>>;
  categorie(): Promise<Result<CategoriaAdmin[]>>;
  salvaCategoria(id: string | null, dati: DatiCategoriaAccessorio): Promise<Result<CategoriaAdmin>>;
  elenco(): Promise<Result<SchedaAccessorioAdmin[]>>;
  salva(id: string | null, dati: DatiSchedaAccessorio): Promise<Result<SchedaAccessorioAdmin>>;
  impostaStato(id: string, stato: StatoAccessorio): Promise<Result<SchedaAccessorioAdmin>>;
  impostaImmagini(id: string, percorsi: string[]): Promise<Result<SchedaAccessorioAdmin>>;
  caricaImmagine(accessorioId: string, file: Blob): Promise<Result<string>>;
  cancellaImmagini(percorsi: string[]): Promise<void>;
}

// ---- Cantina Accessori personale (VPM-015B1) ------------------------------
// Gli accessori posseduti dall'utente. Il proprietario non e mai un parametro:
// lo risolve `auth.uid()` nelle porte `cantina_accessori_*`. Nessun prezzo,
// annuncio, ordine o pagamento: esporre non significa vendere.

export interface CantinaAccessoriService {
  /** Se la sezione e usabile dal chiamante e se gli esposti sono visibili al pubblico. */
  stato(): Promise<Result<StatoCantinaAccessori>>;
  /** Tassonomia Vinea attiva per l'inserimento; indipendente dal catalogo commerciale. */
  categorie(): Promise<Result<CategoriaTassonomia[]>>;
  elenco(archiviati: boolean): Promise<Result<AccessorioPersonale[]>>;
  /** Crea (id nuovo scelto dal client: il tentativo e ripetibile) o aggiorna. Nasce privato. */
  salva(id: string, dati: DatiAccessorioPersonale): Promise<Result<AccessorioPersonale>>;
  impostaVisibilita(id: string, visibilita: VisibilitaAccessorio): Promise<Result<AccessorioPersonale>>;
  archivia(id: string, archivia: boolean): Promise<Result<AccessorioPersonale>>;
  /** Rimozione definitiva; ritenta la pulizia dei file ora non piu referenziati. */
  rimuovi(id: string): Promise<Result<void>>;
  impostaFoto(id: string, percorsi: string[]): Promise<Result<AccessorioPersonale>>;
  caricaFoto(proprietarioId: string, accessorioId: string, file: Blob): Promise<Result<string>>;
  cancellaFoto(percorsi: string[]): Promise<void>;
  /** URL firmate (a tempo) delle foto; i percorsi non firmabili mancano dal risultato. */
  urlFoto(percorsi: readonly string[]): Promise<Result<Record<string, string>>>;
}

export interface CantinaAccessoriPubblicaService {
  /** Gli accessori ESPOSTI di UN profilo noto. Vuoto con gli interruttori spenti. */
  perProfilo(
    userId: string,
    opzioni?: { limite?: number; offset?: number; anteprima?: boolean },
  ): Promise<Result<AccessorioPubblico[]>>;
  urlFoto(percorsi: readonly string[]): Promise<Result<Record<string, string>>>;
}

// ---- Annunci Accessori (VPM-015B2, VPM-015B3) ------------------------------
// Preparazione e pubblicazione automatica di un accessorio posseduto. Il
// venditore non e mai un parametro (lo risolve auth.uid()); classe, margine e
// parametri di pagamento sono del database. Nessun metodo acquista o ordina:
// pubblicato non e acquistabile e lo stato "attivo" non esiste; il contratto di
// test lo difende.

export interface AnnunciAccessoriService {
  stato(): Promise<Result<StatoVenditaAccessori>>;
  /** Gli annunci del chiamante: aperti (bozza, pubblicato, in moderazione) o ritirati. */
  elenco(ritirati: boolean): Promise<Result<AnnuncioAccessorio[]>>;
  /**
   * Pubblica senza approvazione preventiva, se interruttore, categoria e requisiti
   * lo consentono (li verifica il database). Non rende l'annuncio acquistabile.
   */
  pubblica(id: string): Promise<Result<AnnuncioAccessorio>>;
  /** Preventivo autorevole: prezzo e quantita sono le sole scelte del client. */
  preventivo(
    prezzoUnitarioCents: number,
    quantita: number,
    cantinaId?: string,
  ): Promise<Result<PreventivoAnnuncioAccessori>>;
  /**
   * Crea (id scelto dal client: il tentativo e ripetibile) o aggiorna una bozza,
   * corregge un annuncio con modifiche richieste o aggiorna in modo controllato
   * uno pubblicato (nuova versione dello snapshot).
   */
  salva(id: string, dati: DatiAnnuncioAccessorio): Promise<Result<AnnuncioAccessorio>>;
  /** Ritiro (sempre) e ritorno in bozza di un annuncio pubblicato. Mai uno stato acquistabile. */
  transizione(id: string, a: StatoAnnuncioAccessorio): Promise<Result<AnnuncioAccessorio>>;
}

/** La vetrina pubblica degli annunci pubblicati: sola lettura, nessun gesto d'acquisto. */
export interface AnnunciAccessoriPubbliciService {
  elenco(opzioni?: {
    categoriaSlug?: string | null;
    limite?: number;
    offset?: number;
  }): Promise<Result<AnnuncioPubblico[]>>;
  /** `null` = non esiste o non e visibile (stesso esito: non si rivela quale). */
  dettaglio(id: string): Promise<Result<AnnuncioPubblico | null>>;
  /** URL firmate (a tempo) delle foto di annunci visibili; le altre mancano dal risultato. */
  urlFoto(percorsi: readonly string[]): Promise<Result<Record<string, string>>>;
}

/**
 * Logistica Accessori (VPM-015B4). Il chiamante sceglie annuncio, quantità,
 * modalità di consegna e assicurazione; mai un importo, una tariffa o un
 * servizio. Nessun metodo ordina, paga o contatta un corriere.
 */
export interface AccessoriLogisticaService {
  /** Stima non persistita: stessa visibilità dell'annuncio. */
  stima(r: {
    annuncioId: string;
    quantita: number;
    destinazione?: DestinazioneLogistica;
    assicurazione?: boolean;
  }): Promise<Result<StimaLogistica>>;
  /** Congela il preventivo (solo utenti autenticati, solo punto di ritiro). */
  congela(r: {
    annuncioId: string;
    quantita: number;
    destinazione?: DestinazioneLogistica;
    assicurazione?: boolean;
  }): Promise<Result<StimaLogistica>>;
  /** Rilegge il proprio preventivo congelato. */
  leggi(preventivoId: string): Promise<Result<StimaLogistica>>;
}

/**
 * Ordini Accessori (VPM-015B5A). Il chiamante passa un preventivo congelato e
 * una chiave di idempotenza: prezzo, quantità, venditore, commissione e
 * logistica li decide il database. Nessun metodo paga, rimborsa o contatta un
 * corriere.
 */
export interface AccessoriOrdiniService {
  /** Pezzi ancora prenotabili di un annuncio visibile (anche per anonimi). */
  disponibilita(annuncioId: string): Promise<Result<DisponibilitaAccessorio>>;
  /** Prenota consumando il preventivo congelato. Idempotente per chiave. */
  crea(r: { preventivoId: string; chiave: string }): Promise<Result<OrdineAccessorio>>;
  /** Annulla la propria prenotazione non pagata. */
  annulla(ordineId: string): Promise<Result<OrdineAccessorio>>;
  leggi(ordineId: string): Promise<Result<OrdineAccessorio>>;
  elenca(ruolo: "acquisti" | "vendite"): Promise<Result<OrdineAccessorio[]>>;
}

/**
 * Post-vendita degli ordini Accessori (VPM-015B5C): contestazione, risposta del
 * venditore, decisione admin, consegna e reso. Nessun metodo porta un importo
 * economico dal browser se non la scelta dell admin di QUANTO rimborsare entro
 * il residuo che il database ricontrolla; nessun metodo esegue un rimborso o un
 * rilascio (lo fa il job del database).
 */
export interface AccessoriPostvenditaService {
  leggi(ordineId: string): Promise<Result<PostVenditaAccessorio>>;
  /** URL temporanei delle prove (bucket privato). */
  firmaProve(percorsi: string[]): Promise<string[]>;
  apriContestazione(r: { ordineId: string; motivo: string; descrizione: string; foto: File[] }): Promise<Result<void>>;
  rispondi(r: { ordineId: string; tipo: DisputeSellerResponseKind; risposta: string; foto: File[] }): Promise<Result<void>>;
  adminElenco(): Promise<Result<ElencoPostVenditaAdmin>>;
  /** Sola lettura: intenti di pagamento orfani non risolti (B1). Nessuna azione sul fornitore. */
  adminIntentiOrfani(): Promise<Result<IntentoOrfanoAdmin[]>>;
  /** Sola lettura: pagamenti incassati e non applicabili, in attesa di `charge.refunded` firmato. */
  adminRimborsiDovuti(): Promise<Result<RimborsoDovutoAdmin[]>>;
  adminDecidi(r: { ordineId: string; esito: "rimborsata" | "risolta" | "respinta"; importoCents: number | null; nota: string }): Promise<Result<void>>;
  adminConsegna(r: { ordineId: string; riferimento: string }): Promise<Result<void>>;
  adminReso(r: { ordineId: string; quantita: number; nota: string }): Promise<Result<void>>;
}

export interface AnnunciAccessoriAdminService {
  stato(): Promise<Result<StatoInterruttoreAnnunci>>;
  /** Preparazione. Accendere richiede il ruolo di rilascio (deciso dal database); spegnere, ogni admin. */
  imposta(attiva: boolean, motivo: string): Promise<Result<void>>;
  /** Pubblicazione. Accendere richiede il ruolo di rilascio; spegnere nasconde subito gli annunci. */
  impostaPubblicazione(attiva: boolean, motivo: string): Promise<Result<void>>;
  /** Categorie con il loro stato di approvazione alla pubblicazione. */
  categoriePubblicazione(): Promise<Result<CategoriaPubblicazione[]>>;
  /** Approvare richiede il ruolo di rilascio e una categoria vendibile; revocare, ogni admin. */
  impostaCategoriaPubblicabile(
    categoriaId: string,
    pubblicabile: boolean,
    motivo: string,
  ): Promise<Result<void>>;
  elencoModerazione(filtro: FiltroAnnunciAdmin): Promise<Result<RigaAnnuncioAdmin[]>>;
  dettaglioModerazione(id: string): Promise<Result<DettaglioAnnuncioAdmin | null>>;
  /** Provvedimento diretto: motivazione obbligatoria, registrata nell'audit; il venditore e avvisato. */
  modera(id: string, azione: AzioneModerazione, motivazione: string): Promise<Result<void>>;
  /** URL firmate delle foto degli annunci in moderazione (solo admin reale). */
  urlFoto(percorsi: readonly string[]): Promise<Result<Record<string, string>>>;
}

export interface CantinaAccessoriAdminService {
  stato(): Promise<Result<StatoInterruttoriCantina>>;
  /** Accendere richiede il ruolo di rilascio (deciso dal database); spegnere, ogni admin. */
  imposta(
    interruttore: "funzione" | "visibilita_pubblica",
    attivo: boolean,
    motivo: string,
  ): Promise<Result<void>>;
}
