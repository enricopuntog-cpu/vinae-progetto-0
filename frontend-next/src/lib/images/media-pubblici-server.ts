import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import { codiceErrore } from "@/lib/errore-per-log";
import { MAX_BYTE_FOTO_VINO, preparaUploadServer } from "@/lib/images/prepara-upload-server";
import type { Result } from "@/services/types";

export type BucketMediaPubblici = "annunci" | "partner-vetrine";
export const BUCKET_INGRESSO = "media-pubblici-ingresso";
export const ERRORE_MEDIA = "Il caricamento non è disponibile. Riprova o aggiorna la pagina.";

const MAX_BYTE_PARTNER = 2 * 1024 * 1024;
const FORMATI_ANNUNCI = new Set(["image/jpeg", "image/png", "image/webp", "image/avif"]);

export function supportaMedia(bucket: BucketMediaPubblici, mime: string, dimensione: number): boolean {
  return Number.isInteger(dimensione) && dimensione > 0 && (
    bucket === "annunci" ? dimensione <= MAX_BYTE_FOTO_VINO && FORMATI_ANNUNCI.has(mime)
      : bucket === "partner-vetrine" && dimensione <= MAX_BYTE_PARTNER && mime === "image/webp"
  );
}

export function clientMediaPubblici(): SupabaseClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, {
        ...init,
        signal: AbortSignal.timeout(12_000),
      })) as typeof fetch,
    },
  });
}

export function mediaFallita<T>(errore: unknown): Result<T> {
  if (errore) console.error("[media-pubblici]", codiceErrore(errore));
  return { ok: false, error: ERRORE_MEDIA };
}

export async function rimuoviMediaPubblici(
  client: SupabaseClient, uid: string, bucket: BucketMediaPubblici, percorsi: string[] | null,
): Promise<boolean> {
  const { data, error } = await client.rpc("media_pubblici_prepara_rimozione", {
    p_titolare: uid, p_bucket: bucket, p_percorsi: percorsi,
  });
  if (error || !Array.isArray(data)) return false;
  if (data.length === 0) return true;
  const rimozione = await client.storage.from(bucket).remove(data);
  if (rimozione.error) return false;
  const chiusura = await client.rpc("media_pubblici_chiude_rimozione", { p_bucket: bucket, p_percorsi: data });
  return !chiusura.error;
}

async function rimuoviIngressi(client: SupabaseClient, percorsi: string[]): Promise<void> {
  if (percorsi.length === 0) return;
  const rimozione = await client.storage.from(BUCKET_INGRESSO).remove(percorsi);
  if (rimozione.error) throw rimozione.error;
  const chiusura = await client.rpc("media_pubblici_chiude_ingresso", { p_percorsi: percorsi });
  if (chiusura.error) throw chiusura.error;
}

export async function prenotaMediaPubblico(
  client: SupabaseClient,
  uid: string,
  bucket: BucketMediaPubblici,
  partner: string | null,
  richiesta: string,
  mime: string,
): Promise<Result<{ percorso: string; pubblicato: boolean }>> {
  // Per richiesta si recupera al massimo un lotto. Le rimozioni fallite
  // ricompaiono alla richiesta successiva e continuano a contare nella quota.
  try {
    const { data, error } = await client.rpc("media_pubblici_ingresso_scaduto", { p_titolare: null });
    if (error) throw error;
    if (Array.isArray(data)) await rimuoviIngressi(client, data);
    if (!await rimuoviMediaPubblici(client, uid, bucket, null)) {
      console.warn("[media-pubblici] recupero media da ripetere");
    }
  } catch (error) {
    console.warn("[media-pubblici] recupero ingressi da ripetere", codiceErrore(error));
  }

  const { data, error } = await client.rpc("media_pubblici_prenota", {
    p_titolare: uid, p_bucket: bucket, p_partner: partner, p_richiesta: richiesta, p_mime: mime,
  });
  if (error) return mediaFallita(error);
  if (data?.stato === "quota") {
    return { ok: false, error: "Hai raggiunto la quota di fotografie per questa sezione." };
  }
  if (data?.stato === "occupato") {
    return { ok: false, error: "Ci sono altri caricamenti in corso. Riprova fra poco." };
  }
  if (typeof data?.percorso !== "string" || !["riservato", "pubblicato"].includes(data.stato)) {
    return mediaFallita(null);
  }
  return { ok: true, data: { percorso: data.percorso, pubblicato: data.stato === "pubblicato" } };
}

let decodificaAttiva = false;

export async function pubblicaMedia(
  client: SupabaseClient,
  uid: string,
  bucket: BucketMediaPubblici,
  percorso: string,
  sorgenteCantina?: () => Promise<Blob | null>,
): Promise<Result<string>> {
  if (decodificaAttiva) return { ok: false, error: "La verifica delle foto è occupata. Riprova fra poco." };
  decodificaAttiva = true;
  try {
    return await validaEPubblica(client, uid, bucket, percorso, sorgenteCantina);
  } finally {
    decodificaAttiva = false;
  }
}

async function validaEPubblica(
  client: SupabaseClient,
  uid: string,
  bucket: BucketMediaPubblici,
  percorso: string,
  sorgenteCantina?: () => Promise<Blob | null>,
): Promise<Result<string>> {
  const ingresso = `${bucket}/${percorso}`;
  const { data, error } = await client.rpc("media_pubblici_inizia", {
    p_titolare: uid, p_bucket: bucket, p_percorso: percorso, p_usa_ingresso: !sorgenteCantina,
  });
  if (error) return mediaFallita(error);
  if (data?.stato === "pubblicato") return { ok: true, data: percorso };
  if (data?.stato === "occupato") {
    return { ok: false, error: "La verifica delle foto è occupata. Riprova fra poco." };
  }
  if (data?.stato !== "in_validazione" || typeof data.mime !== "string") {
    return { ok: false, error: "Il caricamento non è completo o è scaduto. Seleziona di nuovo il file." };
  }

  let valido = false;
  let pubblicato = false;
  try {
    const file = sorgenteCantina ? await sorgenteCantina()
      : (await client.storage.from(BUCKET_INGRESSO).download(ingresso)).data;
    if (file) {
      const bytes = await preparaUploadServer(file, data.mime,
        bucket === "annunci" ? MAX_BYTE_FOTO_VINO : MAX_BYTE_PARTNER);
      if (bytes) {
        valido = true;
        const validazione = await client.rpc("media_pubblici_valida", {
          p_bucket: bucket, p_percorso: percorso, p_byte: bytes.length,
        });
        if (validazione.error) throw validazione.error;
        if (validazione.data === true) {
          const upload = await client.storage.from(bucket).upload(percorso, bytes, {
            contentType: data.mime, upsert: false,
          });
          if (upload.error) console.warn("[media-pubblici] risposta Storage", codiceErrore(upload.error));
        }
      }
    }
  } catch (err) {
    console.warn("[media-pubblici] pubblicazione da verificare", codiceErrore(err));
  } finally {
    try {
      const esito = await client.rpc("media_pubblici_esito", { p_bucket: bucket, p_percorso: percorso });
      if (esito.error) throw esito.error;
      pubblicato = esito.data === true;
      if (!sorgenteCantina) await rimuoviIngressi(client, [ingresso]);
    } catch (err) {
      console.warn("[media-pubblici] riconciliazione da ripetere", codiceErrore(err));
    }
  }

  if (pubblicato) return { ok: true, data: percorso };
  return valido ? mediaFallita(null) : { ok: false, error: "La fotografia non è leggibile nel formato indicato." };
}

