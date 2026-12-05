// Rilascio dei fondi trattenuti. Due sorgenti, una sola strada:
//
//   1. `ordine_auto_rilascio_esegui` reclama gli ordini la cui finestra di
//      verifica è scaduta e li porta a "rilascio deciso";
//   2. `payout_coda` restituisce tutto ciò che attende un Transfer — sia gli
//      auto-rilasciati appena reclamati sia quelli confermati a mano dal
//      compratore.
//
// Non esistono due percorsi di rilascio: la conferma del compratore e la
// scadenza producono lo stesso stato, e da lì in poi il codice è uno. Una
// seconda strada sarebbe una seconda occasione di pagare due volte.
//
// Nessuna decisione vive qui. Se un ordine sia rilasciabile lo stabilisce
// `payout_prepara`, in transazione, guardando contestazione, incasso, rimborsi
// e abilitazione del venditore. Questa function esegue e riferisce.
//
// Da D1 la coda degli ordini non è più l'unica sorgente. I proventi di una
// vendita nuova NON entrano più qui: il rilascio li rende disponibili nel saldo
// Vinea del venditore, e `payout_coda` li esclude proprio guardando quel fatto.
// Ciò che resta nella prima coda sono gli ordini precedenti a quella
// contabilità. La seconda coda è quella dei PRELIEVI: soldi che escono da Vinea
// perché qualcuno lo ha chiesto, mai perché il tempo è passato.
//
// Le due code condividono lo stesso `TransferProvider`, deliberatamente. Un
// secondo esecutore di bonifici sarebbe un secondo posto in cui sbagliare la
// chiave di idempotenza, ed è esattamente l'errore che paga due volte.
//
// La schedulazione vive in GitHub Actions. Con `PAYMENTS_ENABLED=false` la
// function autentica il job e misura soltanto la coda scaduta: non reclama
// ordini e non chiama il provider, così lo scheduler può essere verificato prima
// di abilitare i pagamenti.

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { RefundProvider, TransferProvider } from "../_shared/payment-provider.ts";
import { chiaveServizio } from "../_shared/chiave-servizio.ts";
import { creaStripeRefundProvider, creaStripeTransferProvider } from "./providers/stripe.ts";

type Preparazione = {
  esito: "da_trasferire" | "gia_trasferito" | "bloccato" | "non_dovuto";
  payout_id?: string;
  order_id?: string;
  provider?: string;
  destination_account_id?: string;
  amount_cents?: number;
  currency?: string;
  idempotency_key?: string;
  motivo?: string;
};

type PreparazionePrelievo = {
  esito: "da_trasferire" | "gia_trasferito" | "bloccato" | "non_dovuto";
  withdrawal_id?: string;
  provider?: string;
  destination_account_id?: string;
  amount_cents?: number;
  currency?: string;
  idempotency_key?: string;
  motivo?: string;
};

type Esito = {
  payments_enabled: boolean;
  batch_limit: number;
  trasferiti: number;
  gia_trasferiti: number;
  bloccati: number;
  falliti: number;
  auto_rilasciati: number;
  trattenuti_scaduti_oltre_24h: number;
  prelievi_trasferiti: number;
  prelievi_bloccati: number;
  prelievi_falliti: number;
  /** Prelievi di questa esecuzione il cui Transfer può essere partito senza che lo sappiamo. */
  prelievi_incerti: number;
  /** Prelievi `in_corso` rimasti orfani (esecutore morto) e portati a `esito_incerto`. */
  prelievi_orfani_marcati: number;
  /** Stock: prelievi in `esito_incerto` di qualunque età, finché nessuno li riconcilia. */
  prelievi_incerti_aperti: number;
  /** Transfer di ordini di questa esecuzione il cui esito non è provato: l'ordine resta `in_corso`. */
  payout_incerti: number;
  /** Stock (`payout_sanita`): ordini `fallito` e `in_corso` fermi; nessuna coda li ripropone. */
  payout_ordini_falliti: number;
  payout_ordini_fermi: number;
  /** Stock: ordini rimborsati, anche in parte, il cui Transfer risulta riuscito. Denaro uscito due volte. */
  payout_rimborsati_con_transfer: number;
  /** Stock: più Transfer per un ordine, o Transfer su un ordine contestato o già accreditato nel saldo. */
  payout_in_conflitto: number;
  /** Stock: rimborsi Accessori ambigui o falliti oltre la finestra di idempotenza, non più ritentati. */
  rimborsi_accessori_da_riconciliare: number;
  ricavi_accessori_rilasciati: number;
  rimborsi_accessori_inviati: number;
  rimborsi_accessori_bloccati: number;
  rimborsi_accessori_falliti: number;
};

type PreparazioneRimborso = {
  esito: "da_rimborsare" | "gia_inviato" | "bloccato" | "non_dovuto";
  rimborso_id?: string;
  payment_intent_id?: string;
  amount_cents?: number;
  currency?: string;
  idempotency_key?: string;
  motivo?: string;
};

type LimiteInput = { limit?: unknown };

const json = (body: unknown, status: number): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const env = (name: string): string => {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Configurazione server mancante: ${name}`);
  return value;
};

/**
 * Confronto a tempo costante fra il token del job e quello configurato. Un
 * confronto con `===` su stringhe di lunghezza diversa esce subito, e la
 * differenza di tempo è misurabile da chi prova a indovinare.
 */
const tokenValido = (ricevuto: string, atteso: string): boolean => {
  if (ricevuto.length !== atteso.length) return false;
  let differenza = 0;
  for (let i = 0; i < ricevuto.length; i += 1) {
    differenza |= ricevuto.charCodeAt(i) ^ atteso.charCodeAt(i);
  }
  return differenza === 0;
};

const provider: TransferProvider = creaStripeTransferProvider();
const rimborsiProvider: RefundProvider = creaStripeRefundProvider();

const leggiLimite = async (request: Request, fallback: number): Promise<number> => {
  const testo = await request.text();
  if (!testo.trim()) return fallback;

  let parsed: unknown;
  try {
    parsed = JSON.parse(testo) as unknown;
  } catch {
    throw new Error("payload_non_valido");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("payload_non_valido");
  }
  const input = parsed as LimiteInput;

  if (input.limit === undefined) return fallback;
  if (
    typeof input.limit !== "number" ||
    !Number.isInteger(input.limit) ||
    input.limit < 1 ||
    input.limit > 500
  ) {
    throw new Error("limite_non_valido");
  }
  return input.limit;
};

const contaTrattenutiScaduti = async (supabase: SupabaseClient): Promise<number> => {
  const soglia = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const { count, error } = await supabase
    .from("orders")
    .select("id", { count: "exact", head: true })
    .eq("payout_stato", "trattenuto")
    .lt("auto_rilascio_scadenza", soglia);

  if (error || count === null) {
    console.error("[payouts-release] controllo sanita fallito", { code: error?.code });
    throw new Error("sanita_non_disponibile");
  }
  return count;
};

/**
 * Quanti prelievi attendono ancora una riconciliazione. È uno STOCK, non un evento: un incerto esce
 * dalla coda dopo la finestra di idempotenza e nessuna esecuzione lo tocca più, ma i suoi centesimi
 * restano impegnati. Contarlo a ogni giro (anche con i pagamenti spenti) è ciò che impedisce che un
 * blocco di fondi diventi silenzioso.
 */
const contaPrelieviIncerti = async (supabase: SupabaseClient): Promise<number> => {
  const { count, error } = await supabase
    .from("balance_withdrawals")
    .select("id", { count: "exact", head: true })
    .eq("stato", "esito_incerto");

  if (error || count === null) {
    console.error("[payouts-release] conteggio prelievi incerti fallito", { code: error?.code });
    throw new Error("sanita_non_disponibile");
  }
  return count;
};

/** Ciò che nessuna esecuzione chiuderà da sola: contato a ogni giro, anche con i pagamenti spenti. */
const leggiSanitaPayout = async (supabase: SupabaseClient, esito: Esito): Promise<void> => {
  const { data, error } = await supabase.rpc("payout_sanita");
  const conteggi = data as Record<string, unknown> | null;
  const campi = [
    ["payout_ordini_falliti", "ordini_payout_falliti"],
    ["payout_ordini_fermi", "ordini_payout_fermi"],
    ["payout_rimborsati_con_transfer", "ordini_rimborsati_con_transfer"],
    ["payout_in_conflitto", "ordini_payout_in_conflitto"],
    ["rimborsi_accessori_da_riconciliare", "rimborsi_accessori_da_riconciliare"],
  ] as const;
  if (error || !conteggi || campi.some(([, nome]) => !Number.isInteger(conteggi[nome]))) {
    console.error("[payouts-release] sanita dei payout non disponibile", { code: error?.code });
    throw new Error("sanita_non_disponibile");
  }
  for (const [campo, nome] of campi) esito[campo] = conteggi[nome] as number;
};

const rilascia = async (
  supabase: SupabaseClient,
  orderId: string,
  esito: Esito,
): Promise<void> => {
  const { data, error } = await supabase.rpc("payout_prepara", { p_order_id: orderId });
  if (error) {
    console.error("[payouts-release] preparazione fallita", { orderId, code: error.code });
    esito.falliti += 1;
    return;
  }

  const preparazione = data as Preparazione;
  if (preparazione.esito === "gia_trasferito") {
    esito.gia_trasferiti += 1;
    return;
  }
  if (preparazione.esito !== "da_trasferire") {
    // 'bloccato' e 'non_dovuto' non sono errori: sono la risposta corretta per
    // un ordine contestato, rimborsato o con il venditore non ancora abilitato.
    esito.bloccati += 1;
    return;
  }

  const transfer = await provider.creaTransfer({
    orderId: preparazione.order_id!,
    destinationAccountId: preparazione.destination_account_id!,
    amountCents: preparazione.amount_cents!,
    currency: preparazione.currency!,
    idempotencyKey: preparazione.idempotency_key!,
  });

  const { data: registrazione, error: registrazioneError } = await supabase.rpc(
    "payout_registra_esito",
    {
      p_payout_id: preparazione.payout_id,
      p_ok: transfer.ok,
      p_provider_transfer_id: transfer.ok ? transfer.data.transferId : null,
      p_errore: transfer.ok ? null : transfer.error,
      // Solo un rifiuto PROVATO. L'assenza di classificazione è un'incertezza.
      p_rifiutato: !transfer.ok && transfer.esito === "rifiutato",
    },
  );
  if (registrazioneError) {
    // Il denaro può essere partito senza che il nostro stato lo registri. L'ordine resta
    // `in_corso`: nessuna coda lo ripropone, non si contesta e `payout_sanita` lo conta
    // finché qualcuno non lo verifica presso il fornitore.
    console.error("[payouts-release] registrazione esito fallita", {
      orderId,
      payoutId: preparazione.payout_id,
      code: registrazioneError.code,
    });
    esito.falliti += 1;
    return;
  }

  if (registrazione === "conflict") {
    // Il database aveva già un altro Transfer per questo ordine: il denaro può essere uscito due volte.
    console.error("[payouts-release] ANOMALIA: secondo Transfer sullo stesso ordine", {
      orderId,
      payoutId: preparazione.payout_id,
    });
    esito.falliti += 1;
    return;
  }
  if (transfer.ok) {
    esito.trasferiti += 1;
    return;
  }
  if (registrazione === "uncertain") {
    console.error("[payouts-release] esito del trasferimento incerto: ordine fermo", {
      orderId,
      errore: transfer.error,
    });
    esito.payout_incerti += 1;
    return;
  }
  // `failed` e anche `ignored` (blocco intervenuto mentre il Transfer era in volo): mai in silenzio.
  esito.falliti += 1;
};

/**
 * Esecuzione di un prelievo richiesto. Stessa forma del rilascio di un ordine e
 * stesso provider; cambia soltanto che cosa autorizza l'uscita del denaro.
 *
 * Nessun fallimento restituisce i centesimi allo spendibile. Un timeout, un 5xx o una risposta
 * illeggibile NON provano che il Transfer non sia partito: il database lo registra come
 * `esito_incerto` (non annullabile) e lo risolve con un ritentativo con la STESSA chiave entro la
 * finestra di idempotenza, oppure con una riconciliazione verificata. Solo un rifiuto che il
 * provider prova (`esito: "rifiutato"`) lascia il prelievo `fallito` e annullabile dal titolare.
 */
const preleva = async (
  supabase: SupabaseClient,
  withdrawalId: string,
  esito: Esito,
): Promise<void> => {
  const { data, error } = await supabase.rpc("prelievo_prepara", {
    p_withdrawal_id: withdrawalId,
  });
  if (error) {
    console.error("[payouts-release] preparazione prelievo fallita", {
      withdrawalId,
      code: error.code,
    });
    esito.prelievi_falliti += 1;
    return;
  }

  const preparazione = data as PreparazionePrelievo;
  if (preparazione.esito === "gia_trasferito") {
    esito.gia_trasferiti += 1;
    return;
  }
  if (preparazione.esito !== "da_trasferire") {
    // 'saldo_insufficiente' finisce qui: una rettifica di rimborso ha reso il
    // saldo incapiente e il bonifico non parte. Non è un errore da ritentare
    // subito, è un debito da riassorbire.
    esito.prelievi_bloccati += 1;
    return;
  }

  const transfer = await provider.creaTransfer({
    orderId: preparazione.withdrawal_id!,
    destinationAccountId: preparazione.destination_account_id!,
    amountCents: preparazione.amount_cents!,
    currency: preparazione.currency!,
    idempotencyKey: preparazione.idempotency_key!,
  });

  const { data: registrazione, error: registrazioneError } = await supabase.rpc(
    "prelievo_registra_esito",
    {
      p_withdrawal_id: preparazione.withdrawal_id,
      p_ok: transfer.ok,
      p_provider_transfer_id: transfer.ok ? transfer.data.transferId : null,
      p_errore: transfer.ok ? null : transfer.error,
      // Solo un rifiuto PROVATO. L'assenza di classificazione è un'incertezza.
      p_rifiutato: !transfer.ok && transfer.esito === "rifiutato",
    },
  );
  if (registrazioneError) {
    // Il Transfer può essere partito senza che lo stato lo registri. Il prelievo resta `in_corso`:
    // non è annullabile, e la marcatura degli orfani lo porta a `esito_incerto`.
    console.error("[payouts-release] registrazione prelievo fallita", {
      withdrawalId,
      code: registrazioneError.code,
    });
    esito.prelievi_falliti += 1;
    return;
  }

  if (transfer.ok) {
    if (registrazione === "non_dovuto") {
      // Un Transfer esiste per un prelievo annullato: non deve poter accadere (l'annullamento è
      // rifiutato su in_corso e su esito_incerto) e va gestito a mano. Mai in silenzio.
      console.error("[payouts-release] ANOMALIA: Transfer riuscito su un prelievo non dovuto", {
        withdrawalId,
        transferId: transfer.data.transferId,
      });
      esito.prelievi_falliti += 1;
      return;
    }
    esito.prelievi_trasferiti += 1;
    return;
  }

  if (registrazione === "uncertain") {
    console.error("[payouts-release] esito del trasferimento incerto: prelievo bloccato", {
      withdrawalId,
      errore: transfer.error,
    });
    esito.prelievi_incerti += 1;
    return;
  }
  esito.prelievi_falliti += 1;
};

/**
 * Esecuzione di un rimborso Accessori (VPM-015B5C). Stessa forma del rilascio e
 * dello stesso scheduler: nessuna decisione vive qui. `accessori_rimborso_prepara`
 * decide (importo dal database, chiave stabile, residuo rimborsabile) e questa
 * funzione esegue e riferisce.
 *
 * "Accettato dal fornitore" è registrato come `inviato`, MAI come eseguito:
 * l'esecuzione la conferma solo il webhook firmato `charge.refunded`. Un
 * timeout lascia il rimborso ritentabile con la stessa chiave: il fornitore
 * restituisce lo stesso rimborso invece di crearne un secondo.
 */
const rimborsa = async (
  supabase: SupabaseClient,
  rimborsoId: string,
  esito: Esito,
): Promise<void> => {
  const { data, error } = await supabase.rpc("accessori_rimborso_prepara", { p_id: rimborsoId });
  if (error) {
    console.error("[payouts-release] preparazione rimborso fallita", { rimborsoId, code: error.code });
    esito.rimborsi_accessori_falliti += 1;
    return;
  }
  const preparazione = data as PreparazioneRimborso;
  if (preparazione.esito === "gia_inviato") return;
  if (preparazione.esito !== "da_rimborsare") {
    esito.rimborsi_accessori_bloccati += 1;
    return;
  }

  const rimborso = await rimborsiProvider.creaRimborso({
    paymentIntentId: preparazione.payment_intent_id!,
    amountCents: preparazione.amount_cents!,
    currency: preparazione.currency!,
    idempotencyKey: preparazione.idempotency_key!,
    refundRef: preparazione.rimborso_id!,
  });

  const { error: registrazioneError } = await supabase.rpc("accessori_rimborso_registra_esito", {
    p_id: preparazione.rimborso_id,
    p_ok: rimborso.ok,
    p_provider_refund_id: rimborso.ok ? rimborso.data.refundId : null,
    p_errore: rimborso.ok ? null : rimborso.error,
  });
  if (registrazioneError) {
    // Il rimborso può essere partito senza che il nostro stato lo registri: la
    // chiave è stabile, quindi il prossimo giro riceve lo stesso rimborso.
    console.error("[payouts-release] registrazione rimborso fallita", {
      rimborsoId,
      code: registrazioneError.code,
    });
    esito.rimborsi_accessori_falliti += 1;
    return;
  }
  if (rimborso.ok) esito.rimborsi_accessori_inviati += 1;
  else esito.rimborsi_accessori_falliti += 1;
};

Deno.serve(async (request) => {
  if (request.method !== "POST") return json({ error: "Metodo non consentito." }, 405);

  // Nessuna origine CORS: non è un endpoint del browser. Il chiamante è uno
  // scheduler e `verify_jwt` è spento (la publishable key non è un JWT):
  // questo confronto del token dedicato è L'UNICA autorizzazione e precede
  // ogni lettura di chiavi e dati. La chiave privilegiata resta nel server.
  const atteso = Deno.env.get("PAYOUTS_JOB_TOKEN") ?? "";
  const ricevuto = request.headers.get("x-vinea-job-token") ?? "";
  if (!atteso || !tokenValido(ricevuto, atteso)) {
    return json({ error: "Non autorizzato." }, 401);
  }

  let supabase: SupabaseClient;
  try {
    supabase = createClient(env("SUPABASE_URL"), chiaveServizio((nome) => Deno.env.get(nome)), {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  } catch {
    return json({ error: "Configurazione server incompleta." }, 503);
  }

  const fallbackConfigurato = Number(Deno.env.get("PAYOUTS_BATCH_LIMIT") ?? "50");
  const fallbackValido = Number.isInteger(fallbackConfigurato) &&
    fallbackConfigurato >= 1 && fallbackConfigurato <= 500;
  const fallbackLimite = fallbackValido ? fallbackConfigurato : 50;
  let limite: number;
  try {
    limite = await leggiLimite(request, fallbackLimite);
  } catch {
    return json({ error: "Payload non valido." }, 400);
  }

  const esito: Esito = {
    payments_enabled: Deno.env.get("PAYMENTS_ENABLED") === "true",
    batch_limit: limite,
    trasferiti: 0,
    gia_trasferiti: 0,
    bloccati: 0,
    falliti: 0,
    auto_rilasciati: 0,
    trattenuti_scaduti_oltre_24h: 0,
    prelievi_trasferiti: 0,
    prelievi_bloccati: 0,
    prelievi_falliti: 0,
    prelievi_incerti: 0,
    prelievi_orfani_marcati: 0,
    prelievi_incerti_aperti: 0,
    payout_incerti: 0,
    payout_ordini_falliti: 0,
    payout_ordini_fermi: 0,
    payout_rimborsati_con_transfer: 0,
    payout_in_conflitto: 0,
    rimborsi_accessori_da_riconciliare: 0,
    ricavi_accessori_rilasciati: 0,
    rimborsi_accessori_inviati: 0,
    rimborsi_accessori_bloccati: 0,
    rimborsi_accessori_falliti: 0,
  };

  if (!esito.payments_enabled) {
    try {
      esito.trattenuti_scaduti_oltre_24h = await contaTrattenutiScaduti(supabase);
      esito.prelievi_incerti_aperti = await contaPrelieviIncerti(supabase);
      await leggiSanitaPayout(supabase, esito);
    } catch {
      return json({ error: "Controllo di sanita non disponibile." }, 502);
    }
    return json(esito, 200);
  }

  const { data: autoRilasciati, error: autoError } = await supabase.rpc(
    "ordine_auto_rilascio_esegui",
    { p_limit: limite },
  );
  if (autoError) {
    console.error("[payouts-release] auto-rilascio fallito", { code: autoError.code });
    return json({ error: "Rilascio non disponibile." }, 502);
  }
  esito.auto_rilasciati = (autoRilasciati as string[] | null)?.length ?? 0;

  const { data: coda, error: codaError } = await supabase.rpc("payout_coda", {
    p_limit: limite,
  });
  if (codaError) {
    console.error("[payouts-release] lettura coda fallita", { code: codaError.code });
    return json({ error: "Rilascio non disponibile." }, 502);
  }

  // In sequenza e non in parallelo: ogni `payout_prepara` prende un lock sulla
  // riga dell'ordine, e un ventaglio di richieste concorrenti otterrebbe solo
  // più contesa sullo stesso pool di connessioni.
  for (const orderId of (coda as string[] | null) ?? []) {
    await rilascia(supabase, orderId, esito);
  }

  // Un esecutore morto fra il Transfer e la registrazione lascia un prelievo `in_corso` che nessun
  // altro percorso tocca. Dopo la soglia lo si porta a `esito_incerto`: non annullabile, non
  // liberato, e visibile nello stock che il job schedulato segnala.
  const { data: orfani, error: orfaniError } = await supabase.rpc(
    "prelievo_in_corso_scaduti_marca",
    { p_minuti: 15 },
  );
  if (orfaniError) {
    console.error("[payouts-release] marcatura orfani fallita", { code: orfaniError.code });
    return json({ error: "Rilascio non disponibile." }, 502);
  }
  esito.prelievi_orfani_marcati = typeof orfani === "number" ? orfani : 0;

  const { data: codaPrelievi, error: prelieviError } = await supabase.rpc("prelievo_coda", {
    p_limit: limite,
  });
  if (prelieviError) {
    console.error("[payouts-release] lettura coda prelievi fallita", {
      code: prelieviError.code,
    });
    return json({ error: "Rilascio non disponibile." }, 502);
  }
  for (const withdrawalId of (codaPrelievi as string[] | null) ?? []) {
    await preleva(supabase, withdrawalId, esito);
  }

  // Accessori (VPM-015B5C): rilascio del ricavo nel saldo Vinea (stesso libro del
  // vino, nessun Transfer) e rimborsi. Le decisioni stanno nel database.
  const { data: ricavi, error: ricaviError } = await supabase.rpc("accessori_ricavo_rilascio_esegui", {
    p_limit: limite,
  });
  if (ricaviError) {
    console.error("[payouts-release] rilascio ricavi Accessori fallito", { code: ricaviError.code });
    return json({ error: "Rilascio non disponibile." }, 502);
  }
  esito.ricavi_accessori_rilasciati = (ricavi as string[] | null)?.length ?? 0;

  const { data: codaRimborsi, error: rimborsiError } = await supabase.rpc("accessori_rimborso_coda", {
    p_limit: limite,
  });
  if (rimborsiError) {
    console.error("[payouts-release] lettura coda rimborsi fallita", { code: rimborsiError.code });
    return json({ error: "Rilascio non disponibile." }, 502);
  }
  for (const rimborsoId of (codaRimborsi as string[] | null) ?? []) {
    await rimborsa(supabase, rimborsoId, esito);
  }

  try {
    esito.trattenuti_scaduti_oltre_24h = await contaTrattenutiScaduti(supabase);
    esito.prelievi_incerti_aperti = await contaPrelieviIncerti(supabase);
    await leggiSanitaPayout(supabase, esito);
  } catch {
    return json({ error: "Controllo di sanita non disponibile." }, 502);
  }

  return json(esito, 200);
});
