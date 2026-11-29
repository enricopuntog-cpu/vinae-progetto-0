import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import { codiceErrore } from "@/lib/errore-per-log";
import { MAX_BYTE_FOTO_VINO, preparaUploadServer } from "@/lib/images/prepara-upload-server";
import type { Result } from "@/services/types";

export type BucketMediaPubblici = "annunci" | "partner-vetrine";
export const BUCKET_INGRESSO = "media-pubblici-ingresso";
export const ERRORE_MEDIA = "Il caricamento non è disponibile. Riprova o aggiorna la pagina.";

export type ClientMediaPubblici = SupabaseClient & {
  eliminaOggetto: (bucket: BucketMediaPubblici | typeof BUCKET_INGRESSO, percorso: string) => Promise<boolean>;
};

const MAX_BYTE_PARTNER = 2 * 1024 * 1024;
const FORMATI_ANNUNCI = new Set(["image/jpeg", "image/png", "image/webp", "image/avif"]);

export function supportaMedia(bucket: BucketMediaPubblici, mime: string, dimensione: number): boolean {
  return Number.isInteger(dimensione) && dimensione > 0 && (
    bucket === "annunci" ? dimensione <= MAX_BYTE_FOTO_VINO && FORMATI_ANNUNCI.has(mime)
      : bucket === "partner-vetrine" && dimensione <= MAX_BYTE_PARTNER && mime === "image/webp"
  );
}

export function clientMediaPubblici(): ClientMediaPubblici | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  const client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, {
        ...init,
        signal: AbortSignal.timeout(12_000),
      })) as typeof fetch,
    },
  });
  return Object.assign(client, {
    async eliminaOggetto(bucket: BucketMediaPubblici | typeof BUCKET_INGRESSO, percorso: string) {
      const nome = percorso.split("/").map(encodeURIComponent).join("/");
      // Il DELETE singolo attende la rimozione della versione individuata
      // da Storage. Il DELETE batch può mascherare errori parziali del backend.
      try {
        const risposta = await fetch(new URL(`/storage/v1/object/${bucket}/${nome}`, url), {
          method: "DELETE",
          headers: { apikey: key, Authorization: `Bearer ${key}` },
          redirect: "error",
          signal: AbortSignal.timeout(12_000),
        });
        return risposta.status === 200;
      } catch {
        return false;
      }
    },
  });
}

export function mediaFallita<T>(errore: unknown): Result<T> {
  if (errore) console.error("[media-pubblici]", codiceErrore(errore));
  return { ok: false, error: ERRORE_MEDIA };
}

export async function rimuoviMediaPubblici(
  client: ClientMediaPubblici, uid: string, bucket: BucketMediaPubblici, percorsi: string[] | null,
): Promise<boolean> {
  const { data, error } = await client.rpc("media_pubblici_prepara_rimozione", {
    p_titolare: uid, p_bucket: bucket, p_percorsi: percorsi,
  });
  if (error || !Array.isArray(data)) return false;
  if (data.length === 0) return true;
  const rimossi = await rimuoviSingolarmente(client, bucket, data);
  if (rimossi.length === 0) return false;
  const chiusura = await client.rpc("media_pubblici_chiude_rimozione", { p_bucket: bucket, p_percorsi: rimossi });
  return !chiusura.error && rimossi.length === data.length;
}

async function rimuoviSingolarmente(
  client: ClientMediaPubblici, bucket: BucketMediaPubblici | typeof BUCKET_INGRESSO, percorsi: string[],
): Promise<string[]> {
  const esiti = await Promise.all(percorsi.map((percorso) => client.eliminaOggetto(bucket, percorso)));
  return percorsi.filter((_, indice) => esiti[indice]);
}

async function recuperaIngressi(client: ClientMediaPubblici, ingresso: string | null): Promise<void> {
  const recupero = crypto.randomUUID();
  const { data, error } = await client.rpc("media_pubblici_recupera_ingressi", {
    p_recupero: recupero, p_titolare: null, p_ingresso: ingresso,
  });
  if (error) throw error;
  if (!Array.isArray(data) || data.length === 0) return;
  const rimossi = await rimuoviSingolarmente(client, BUCKET_INGRESSO, data);
  if (rimossi.length < data.length) console.warn("[media-pubblici] rimozione ingresso da riconciliare");
  if (rimossi.length === 0) return;
  const chiusura = await client.rpc("media_pubblici_chiude_ingresso", {
    p_recupero: recupero, p_rimossi: rimossi,
  });
  if (chiusura.error) throw chiusura.error;
}

export async function prenotaMediaPubblico(
  client: ClientMediaPubblici,
  uid: string,
  bucket: BucketMediaPubblici,
  partner: string | null,
  richiesta: string,
  mime: string,
  ricezione: boolean,
): Promise<Result<{ percorso: string; pubblicato: boolean }>> {
  // Per richiesta si recupera al massimo un lotto. Le rimozioni fallite
  // ricompaiono alla richiesta successiva e continuano a contare nella quota.
  try {
    await recuperaIngressi(client, null);
    if (!await rimuoviMediaPubblici(client, uid, bucket, null)) {
      console.warn("[media-pubblici] recupero media da ripetere");
    }
  } catch (error) {
    console.warn("[media-pubblici] recupero ingressi da ripetere", codiceErrore(error));
  }

  const { data, error } = await client.rpc("media_pubblici_prenota", {
    p_titolare: uid, p_bucket: bucket, p_partner: partner, p_richiesta: richiesta, p_mime: mime,
    p_ricezione: ricezione,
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
  client: ClientMediaPubblici,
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
  client: ClientMediaPubblici,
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
      if (!sorgenteCantina) await recuperaIngressi(client, ingresso);
    } catch (err) {
      console.warn("[media-pubblici] riconciliazione da ripetere", codiceErrore(err));
    }
  }

  if (pubblicato) return { ok: true, data: percorso };
  return valido ? mediaFallita(null) : { ok: false, error: "La fotografia non è leggibile nel formato indicato." };
}

