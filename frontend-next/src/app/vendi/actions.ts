"use server";

import { after } from "next/server";
import { eUuidValido } from "@/lib/listing/foto-riusabile";
import { codiceErrore } from "@/lib/errore-per-log";
import { MAX_BYTE_FOTO_VINO } from "@/lib/images/prepara-upload-server";
import { MAX_FOTO } from "@/lib/annunci/foto-modifica";
import { clientMediaPubblici, prenotaMediaPubblico, pubblicaMedia, rimuoviMediaPubblici } from "@/lib/images/media-pubblici-server";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { BUCKET_CANTINA } from "@/services/cellar-service";
import { BUCKET_ANNUNCI } from "@/services/listing-service";
import type { Result } from "@/services/types";

/** Deve restare allineato con `allowed_mime_types` di entrambi i bucket. */
const ESTENSIONI: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/avif": "avif",
};

/** Deve restare allineato con `file_size_limit` di entrambi i bucket. */
const DIMENSIONE_MASSIMA = MAX_BYTE_FOTO_VINO;

export type UsoFoto = "annuncio" | "cantina";
export type UploadFirmato = { bucket: string; percorso: string; token: string };

export async function firmaUploadFoto(
  mime: string,
  dimensione: number,
  uso: UsoFoto,
): Promise<Result<UploadFirmato>> {
  // Il vecchio bundle può ancora caricare in Cantina, che resta privata.
  if (uso !== "cantina") {
    return { ok: false, error: "Aggiorna la pagina per caricare fotografie pubbliche." };
  }
  const client = await getSupabaseServerClient();
  if (!client) {
    return { ok: false, error: "Connessione a Supabase non configurata." };
  }

  const { data: utente, error: erroreUtente } = await client.auth.getUser();
  if (erroreUtente || !utente.user) {
    return { ok: false, error: "Devi accedere per caricare una fotografia." };
  }

  const estensione = ESTENSIONI[mime];
  if (!estensione) {
    return { ok: false, error: "Formato non supportato: usa JPEG, PNG, WebP o AVIF." };
  }
  if (!Number.isFinite(dimensione) || dimensione <= 0 || dimensione > DIMENSIONE_MASSIMA) {
    return { ok: false, error: "La fotografia non può superare 5 MB." };
  }

  const percorso = `${utente.user.id}/${crypto.randomUUID()}.${estensione}`;
  const bucket = BUCKET_CANTINA;

  const { data, error } = await client.storage
    .from(bucket)
    .createSignedUploadUrl(percorso);

  if (error || !data) {
    console.error("[vendi] firma upload fallita:", codiceErrore(error));
    return { ok: false, error: "Non è stato possibile preparare il caricamento. Riprova." };
  }

  return { ok: true, data: { bucket, percorso, token: data.token } };
}

// ---------------------------------------------------------------------------
// Riuso di quello che la bottiglia ha già
// ---------------------------------------------------------------------------

/** Una fotografia pronta per lo step Foto: percorso in `annunci` più anteprima. */
export type FotoRiusata = { percorso: string; anteprima: string };

export type RiusoDaCantina = {
  foto: FotoRiusata[];
  fotoDisponibili: number;
  /**
   * Il prezzo dell'ultimo annuncio di questa bottiglia, se ce n'è stato uno.
   * Serve a proporlo invece di chiederlo a vuoto — chi rimette in vendita una
   * bottiglia tolta dalla vendita un prezzo l'aveva già fatto. Va **confermato**
   * dal venditore, non applicato in silenzio: è passato del tempo, e un prezzo
   * ereditato senza che nessuno lo guardi è peggio di un campo vuoto.
   */
  prezzoCentsPrecedente: number | null;
};

/**
 * Legge solo foto della bottiglia visibile al proprietario tramite le sue RLS.
 * La lettura iniziale restituisce soltanto disponibilità e prezzo.
 * La copia pubblica richiede che il titolare scelga di riusare le foto.
 */
export async function riusaFotoDellaBottiglia(
  bottleUnitId: string,
  numeroDaPubblicare = 0,
): Promise<Result<RiusoDaCantina>> {
  if (!eUuidValido(bottleUnitId) || !Number.isInteger(numeroDaPubblicare) ||
      numeroDaPubblicare < 0 || numeroDaPubblicare > MAX_FOTO) {
    return { ok: true, data: { foto: [], fotoDisponibili: 0, prezzoCentsPrecedente: null } };
  }

  const client = await getSupabaseServerClient();
  if (!client) {
    return { ok: false, error: "Connessione a Supabase non configurata." };
  }

  const { data: utente, error: erroreUtente } = await client.auth.getUser();
  if (erroreUtente || !utente.user) {
    return { ok: false, error: "Devi accedere per mettere in vendita una bottiglia." };
  }
  const uid = utente.user.id;

  const { data: bottiglia, error: erroreBottiglia } = await client
    .from("bottle_units")
    .select("immagini")
    .eq("id", bottleUnitId)
    .maybeSingle();

  if (erroreBottiglia) {
    console.error("[vendi] lettura bottiglia per riuso foto fallita:", codiceErrore(erroreBottiglia));
    return { ok: false, error: "Non è stato possibile leggere la bottiglia. Riprova." };
  }
  // Nessuna riga significa che non è sua: la RLS l'ha filtrata. Non è un
  // errore da mostrare, è semplicemente niente da riusare.
  if (!bottiglia) return { ok: true, data: { foto: [], fotoDisponibili: 0, prezzoCentsPrecedente: null } };

  const percorsiCantina = ((bottiglia.immagini as string[] | null) ?? []).filter((origine) => origine.startsWith(`${uid}/`));

  const foto: FotoRiusata[] = [];
  const media = numeroDaPubblicare > 0 ? clientMediaPubblici() : null;
  if (numeroDaPubblicare > 0 && !media) return { ok: false, error: "Il riuso delle fotografie non è disponibile." };
  if (media && percorsiCantina.length > 0) {
    after(async () => {
      if (!await rimuoviMediaPubblici(media, uid, BUCKET_ANNUNCI, null)) {
        console.warn("[media-pubblici] pulizia a lotti da riconciliare");
      }
    });
  }
  for (const origine of media ? percorsiCantina.slice(0, numeroDaPubblicare) : []) {
    const estensione = origine.split(".").pop()?.toLowerCase();
    const mime = Object.entries(ESTENSIONI).find(([, valore]) => valore === estensione)?.[0];
    if (!mime || !media) continue;

    const prenotazione = await prenotaMediaPubblico(
      media, uid, BUCKET_ANNUNCI, null, crypto.randomUUID(), mime,
    );
    if (!prenotazione.ok) continue;
    const { percorso } = prenotazione.data;
    const pubblicazione = await pubblicaMedia(media, uid, BUCKET_ANNUNCI, percorso, async () => {
      const { data, error } = await client.storage.from(BUCKET_CANTINA).download(origine);
      if (error) console.warn("[vendi] lettura foto privata fallita", codiceErrore(error));
      return data;
    });
    if (pubblicazione.ok) foto.push({ percorso, anteprima: urlPubblicoAnnunci(percorso) });
  }

  const { data: ultimo } = await client
    .from("listings")
    .select("prezzo_cents")
    .eq("bottle_unit_id", bottleUnitId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  return {
    ok: true,
    data: { foto, fotoDisponibili: percorsiCantina.length, prezzoCentsPrecedente: ultimo?.prezzo_cents ?? null },
  };
}

/**
 * L'URL pubblico di un oggetto di `annunci`. Ricalca `urlImmagine()` del
 * servizio invece di importarlo perché questo file gira sul server, dove
 * `NEXT_PUBLIC_SUPABASE_URL` c'è ma il modulo del servizio porterebbe con sé
 * mezzo client Supabase per una concatenazione di stringhe.
 */
function urlPubblicoAnnunci(percorso: string): string {
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!base) return percorso;
  return `${base}/storage/v1/object/public/${BUCKET_ANNUNCI}/${percorso}`;
}
