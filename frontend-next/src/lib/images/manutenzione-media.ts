import { createHash, timingSafeEqual } from "node:crypto";

import { codiceErrore } from "@/lib/errore-per-log";
import { eBucketPubblico } from "@/lib/images/media-pubblici";
import { rimuoviMediaPubblici, type ClientMediaPubblici } from "@/lib/images/media-pubblici-server";

/**
 * WI-019: il recupero delle foto non associate di WI-018 parte quando lo stesso
 * titolare carica di nuovo. Questa porta lo esegue anche senza traffico, con le
 * stesse funzioni. La chiave di servizio resta nel server dell'app: chi la
 * chiama ha soltanto un token che chiede «recupera un lotto».
 */
type AmbienteManutenzione = {
  readonly MEDIA_MAINTENANCE_ENABLED?: string | undefined;
  readonly MEDIA_MAINTENANCE_TOKEN?: string | undefined;
};

const impronta = (valore: string) => createHash("sha256").update(valore).digest();

/** Spenta per difetto: il flag è esattamente `true` e il token ha almeno 32 caratteri. */
export function autorizzaManutenzione(
  request: Request,
  ambiente: AmbienteManutenzione = {
    MEDIA_MAINTENANCE_ENABLED: process.env.MEDIA_MAINTENANCE_ENABLED,
    MEDIA_MAINTENANCE_TOKEN: process.env.MEDIA_MAINTENANCE_TOKEN,
  },
): "spenta" | "negata" | "ammessa" {
  const token = ambiente.MEDIA_MAINTENANCE_TOKEN ?? "";
  if (ambiente.MEDIA_MAINTENANCE_ENABLED !== "true" || token.length < 32) return "spenta";
  // Confronto a tempo costante fra impronte di lunghezza fissa.
  return timingSafeEqual(impronta(request.headers.get("authorization") ?? ""), impronta(`Bearer ${token}`))
    ? "ammessa" : "negata";
}

export type EsitoRecupero = { candidati: number; riusciti: number; falliti: number };

/** `null` se l'elenco non si legge. I titolari non tentati per tempo restano al giro successivo. */
export async function recuperaMediaSenzaTraffico(
  client: ClientMediaPubblici,
  { limite = 20, tempoMassimoMs = 12_000, adesso = Date.now }: {
    limite?: number; tempoMassimoMs?: number; adesso?: () => number;
  } = {},
): Promise<EsitoRecupero | null> {
  // Un titolare può impiegare circa 20 s fra claim, DELETE e chiusura, ognuno con scadenza di 5 s: se ne avvia uno
  // solo entro il limite, così la funzione non viene terminata fra un DELETE confermato e la sua chiusura.
  const scadenza = adesso() + tempoMassimoMs;
  const { data, error } = await client.rpc("media_pubblici_da_recuperare", { p_limite: limite });
  if (error || !Array.isArray(data)) {
    console.error("[manutenzione-media] elenco non leggibile", codiceErrore(error));
    return null;
  }
  const esito: EsitoRecupero = { candidati: data.length, riusciti: 0, falliti: 0 };
  for (const riga of data as { titolare: string; bucket: string }[]) {
    if (adesso() > scadenza) break;
    const riuscito = eBucketPubblico(riga.bucket)
      && await rimuoviMediaPubblici(client, riga.titolare, riga.bucket, null).catch(() => false);
    if (riuscito) esito.riusciti += 1;
    else esito.falliti += 1;
  }
  return esito;
}
