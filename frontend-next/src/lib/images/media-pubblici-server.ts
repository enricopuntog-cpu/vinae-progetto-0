import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import { codiceErrore } from "@/lib/errore-per-log";
import { ERRORE_MEDIA, MAX_BYTE_PARTNER, type BucketMediaPubblici } from "@/lib/images/media-pubblici";
import { MAX_BYTE_FOTO_VINO, preparaUploadServer } from "@/lib/images/prepara-upload-server";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import type { Result } from "@/services/types";

export type ClientMediaPubblici = SupabaseClient & {
  eliminaOggetto: (bucket: BucketMediaPubblici, percorso: string) => Promise<boolean>;
};

export function clientMediaPubblici(): ClientMediaPubblici | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  const client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, {
        ...init,
        redirect: "error",
        signal: AbortSignal.timeout(5_000),
      })) as typeof fetch,
    },
  });
  return Object.assign(client, {
    async eliminaOggetto(bucket: BucketMediaPubblici, percorso: string) {
      const nome = percorso.split("/").map(encodeURIComponent).join("/");
      // Il DELETE singolo attende la rimozione della versione individuata
      // da Storage. Una risposta persa o un 404 lasciano l'impegno aperto.
      try {
        const risposta = await fetch(new URL(`/storage/v1/object/${bucket}/${nome}`, url), {
          method: "DELETE",
          headers: { apikey: key, Authorization: `Bearer ${key}` },
          redirect: "error",
          signal: AbortSignal.timeout(5_000),
        });
        return risposta.status === 200;
      } catch {
        return false;
      }
    },
  });
}

export async function utenteMedia(signal?: AbortSignal) {
  const sessione = await getSupabaseServerClient(signal);
  const utente = sessione ? (await sessione.auth.getUser()).data.user : null;
  return utente ? { uid: utente.id, client: clientMediaPubblici() } : null;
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
  if (data.length > 0) {
    const esiti = await Promise.all(data.map((percorso) => client.eliminaOggetto(bucket, percorso)));
    const rimossi = data.filter((_, indice) => esiti[indice]);
    if (rimossi.length < data.length) console.warn("[media-pubblici] rimozione da riconciliare");
    if (rimossi.length === 0) return false;
    const chiudi = () => client.rpc("media_pubblici_chiude_rimozione", { p_bucket: bucket, p_percorsi: rimossi });
    let chiusura = await chiudi();
    // La conferma del DELETE vive solo qui: persa la chiusura, un nuovo DELETE
    // risponderebbe 404 e l'impegno resterebbe all'operatore. La RPC è idempotente.
    if (chiusura.error) chiusura = await chiudi();
    if (chiusura.error || rimossi.length < data.length) return false;
  }
  if (percorsi === null) return true;
  const verifica = await client.rpc("media_pubblici_rimozione_pendente", {
    p_titolare: uid, p_bucket: bucket, p_percorsi: percorsi,
  });
  return !verifica.error && verifica.data === false;
}

export async function prenotaMediaPubblico(
  client: ClientMediaPubblici,
  uid: string,
  bucket: BucketMediaPubblici,
  partner: string | null,
  richiesta: string,
  mime: string,
): Promise<Result<{ percorso: string; pubblicato: boolean }>> {
  const { data, error } = await client.rpc("media_pubblici_prenota", {
    p_titolare: uid, p_bucket: bucket, p_partner: partner, p_richiesta: richiesta, p_mime: mime,
  });
  if (error?.code === "rate_limit_exceeded") {
    return { ok: false, error: "Hai caricato molte fotografie. Riprova fra poco." };
  }
  if (error?.code === "42501") return { ok: false, error: "Caricamento non autorizzato." };
  if (error) return mediaFallita(error);
  if (data?.stato === "quota") {
    return { ok: false, error: "Hai raggiunto la quota di fotografie per questa sezione." };
  }
  if (data?.stato === "occupato") {
    return { ok: false, error: "Ci sono altri caricamenti in corso. Riprova fra poco." };
  }
  if (data?.stato === "storage_sospeso") {
    console.warn("[media-pubblici] ammissione sospesa per impegni Storage");
    return mediaFallita(null);
  }
  if (typeof data?.percorso !== "string" || !["riservato", "pubblicato"].includes(data.stato)) {
    return mediaFallita(null);
  }
  return { ok: true, data: { percorso: data.percorso, pubblicato: data.stato === "pubblicato" } };
}

let decodificaAttiva = false;

async function ricodificaMedia(file: Blob, mime: string, massimo: number): Promise<Buffer | null> {
  decodificaAttiva = true;
  try {
    return await preparaUploadServer(file, mime, massimo);
  } finally {
    decodificaAttiva = false;
  }
}

export async function pubblicaMedia(
  client: ClientMediaPubblici,
  uid: string,
  bucket: BucketMediaPubblici,
  percorso: string,
  sorgente: () => Promise<Blob | null>,
  signal?: AbortSignal,
): Promise<Result<string>> {
  const { data, error } = await client.rpc("media_pubblici_inizia", {
    p_titolare: uid, p_bucket: bucket, p_percorso: percorso, p_usa_ingresso: false,
  });
  if (error) return mediaFallita(error);
  if (data?.stato === "pubblicato") return { ok: true, data: percorso };
  if (data?.stato === "occupato") {
    // La prenotazione di questa richiesta non servirà: lasciarla scadere
    // occuperebbe per 25 secondi uno dei due posti del titolare.
    await client.rpc("media_pubblici_esito", { p_bucket: bucket, p_percorso: percorso });
    return { ok: false, error: "La verifica delle foto è occupata. Riprova fra poco." };
  }
  if (data?.stato !== "in_validazione" || typeof data.mime !== "string") {
    return { ok: false, error: "Il caricamento non è completo o è scaduto. Seleziona di nuovo il file." };
  }

  let valido = false;
  let pubblicato = false;
  try {
    signal?.throwIfAborted();
    const file = await sorgente();
    if (file) {
      if (decodificaAttiva) return { ok: false, error: "La verifica delle foto è occupata. Riprova fra poco." };
      const bytes = await ricodificaMedia(file, data.mime,
        bucket === "annunci" ? MAX_BYTE_FOTO_VINO : MAX_BYTE_PARTNER);
      if (bytes) {
        valido = true;
        signal?.throwIfAborted();
        const validazione = await client.rpc("media_pubblici_valida", {
          p_bucket: bucket, p_percorso: percorso, p_byte: bytes.length,
        });
        if (validazione.error) throw validazione.error;
        if (validazione.data === true) {
          // Dopo il passaggio atomico al budget Storage inviamo al massimo
          // una scrittura. Il manifest al commit decide anche a risposta persa.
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
    const esito = await client.rpc("media_pubblici_esito", { p_bucket: bucket, p_percorso: percorso });
    if (esito.error) console.warn("[media-pubblici] riconciliazione da ripetere", codiceErrore(esito.error));
    pubblicato = esito.data === true;
  }

  if (pubblicato) return { ok: true, data: percorso };
  return valido ? mediaFallita(null) : { ok: false, error: "La fotografia non è leggibile nel formato indicato." };
}
