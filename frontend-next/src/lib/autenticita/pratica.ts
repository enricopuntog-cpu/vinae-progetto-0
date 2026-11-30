// WI-020 — letture e scritture della pratica di verifica dal lato del proprietario. Regole e consenso stanno nel
// database; qui solo la forma delle risposte e messaggi senza dettagli interni.

import type { SupabaseClient } from "@supabase/supabase-js";
import { codiceErrore } from "@/lib/errore-per-log";

export const STATI_PRATICA = {
  aperta: "Richiesta ricevuta: una persona la esaminerà.",
  in_verifica: "Una persona sta verificando le informazioni.",
  documenti_richiesti: "Servono documenti o informazioni in più: Vinea non ha ancora un invio documenti in questa pagina.",
  chiusa: "La richiesta è chiusa.",
} as const;
export type StatoPratica = keyof typeof STATI_PRATICA;

export type PraticaMia = {
  id: string;
  stato: StatoPratica;
  segnali: string[];
  foto: { consensoIl: string; integra: boolean; analizzata: boolean } | null;
};

export type FotoBottiglia = { percorso: string; anteprima: string | null };

export type ConsensoVerifica = {
  id: string;
  stato: string;
  apertaIl: string;
  consensoFotoIl: string | null;
  produttore: string;
  nome: string;
  annata: number | null;
};

/** Ciò che il proprietario può ancora ritirare; vuoto anche se la porta non risponde. */
export async function leggiConsensiMiei(client: SupabaseClient): Promise<ConsensoVerifica[]> {
  try {
    const { data, error } = await client.rpc("cellar_verifica_autenticita_consensi");
    if (error || !Array.isArray(data)) return [];
    return (data as Record<string, unknown>[]).flatMap((r) =>
      typeof r.id === "string" && typeof r.stato === "string" && typeof r.aperta_il === "string"
        ? [{
            id: r.id, stato: r.stato, apertaIl: r.aperta_il,
            consensoFotoIl: typeof r.consenso_foto_il === "string" ? r.consenso_foto_il : null,
            produttore: String(r.produttore ?? ""), nome: String(r.nome ?? ""),
            annata: Number.isInteger(r.annata) ? (r.annata as number) : null,
          }]
        : []);
  } catch (errore) {
    console.error("[verifica-bottiglia] consensi non letti:", codiceErrore(errore));
    return [];
  }
}

type Esito = { ok: true } | { ok: false; error: string };

/** `undefined` = lettura non riuscita (o porta assente); `null` = nessuna pratica. */
export async function leggiPraticaMia(client: SupabaseClient, bottleUnitId: string): Promise<PraticaMia | null | undefined> {
  try {
    const { data, error } = await client.rpc("cellar_verifica_autenticita_mia", { p_bottle_unit_id: bottleUnitId });
    if (error) return undefined;
    if (data === null) return null;
    const r = data as Record<string, unknown>;
    if (typeof r.id !== "string" || typeof r.stato !== "string" || !Object.hasOwn(STATI_PRATICA, r.stato)) return undefined;
    const f = r.foto as Record<string, unknown> | null | undefined;
    return {
      id: r.id,
      stato: r.stato as StatoPratica,
      segnali: Array.isArray(r.segnali) ? r.segnali.filter((s): s is string => typeof s === "string") : [],
      foto: f && typeof f.consenso_il === "string"
        ? { consensoIl: f.consenso_il, integra: f.integra === true, analizzata: f.analizzata === true }
        : null,
    };
  } catch (errore) {
    console.error("[verifica-bottiglia] lettura non riuscita:", codiceErrore(errore));
    return undefined;
  }
}

/** Le foto private della bottiglia, solo se la verifica delle foto è accesa; altrimenti l'elenco è vuoto. */
export async function fotoDellaBottiglia(client: SupabaseClient, bottleUnitId: string): Promise<FotoBottiglia[]> {
  try {
    const attiva = await client.rpc("cellar_verifica_autenticita_foto_disponibile");
    if (attiva.error || attiva.data !== true) return [];
    const bottiglia = await client.from("bottle_units").select("immagini").eq("id", bottleUnitId).maybeSingle();
    const percorsi = (bottiglia.data as { immagini?: unknown } | null)?.immagini;
    if (bottiglia.error || !Array.isArray(percorsi)) return [];
    return await Promise.all(
      percorsi.filter((p): p is string => typeof p === "string").slice(0, 8).map(async (percorso) => {
        const firmata = await client.storage.from("cantina").createSignedUrl(percorso, 300);
        return { percorso, anteprima: firmata.data?.signedUrl ?? null };
      }),
    );
  } catch (errore) {
    console.error("[verifica-bottiglia] foto non disponibili:", codiceErrore(errore));
    return [];
  }
}

/** SHA-256 in esadecimale dei byte che il proprietario sta consensando; `null` se il file non si legge. */
async function improntaFotoPrivata(client: SupabaseClient, percorso: string): Promise<string | null> {
  try {
    const { data, error } = await client.storage.from("cantina").download(percorso);
    if (error || !data) return null;
    const digest = await crypto.subtle.digest("SHA-256", await data.arrayBuffer());
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  } catch (errore) {
    console.error("[verifica-bottiglia] impronta non calcolata:", codiceErrore(errore));
    return null;
  }
}

export async function allegaFoto(client: SupabaseClient, richiesta: string, percorso: string): Promise<Esito> {
  const fallita: Esito = { ok: false, error: "Non è stato possibile allegare la foto. Riprova più tardi." };
  // il consenso vale per questi byte: senza impronta non si invia nulla
  const impronta = await improntaFotoPrivata(client, percorso);
  if (!impronta) return fallita;
  const { data, error } = await client.rpc("cellar_verifica_autenticita_foto_allega", {
    p_richiesta: richiesta, p_percorso: percorso, p_consenso: true, p_sha256: impronta,
  });
  return !error && (data === "allegata" || data === "gia_allegata") ? { ok: true } : fallita;
}

export async function ritiraPratica(client: SupabaseClient, richiesta: string): Promise<Esito> {
  const { data, error } = await client.rpc("cellar_verifica_autenticita_ritira", { p_richiesta: richiesta });
  return !error && (data === "ritirata" || data === "gia_chiusa")
    ? { ok: true }
    : { ok: false, error: "Non è stato possibile ritirare la richiesta. Riprova." };
}
