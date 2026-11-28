import { describe, expect, it } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import sharp from "sharp";

import { BUCKET_INGRESSO, pubblicaMedia, supportaMedia } from "@/lib/images/media-pubblici-server";

const MIME = "image/jpeg";
const PERCORSO = "proprietario/immagine.jpg";

function banco(file: Blob, pubblicato = false) {
  const chiamate: string[] = [];
  let bytes: Buffer | undefined;
  const client = {
    rpc: async (name: string) => {
      chiamate.push(name);
      if (name === "media_pubblici_inizia") {
        return { data: pubblicato ? { stato: "pubblicato" } : { stato: "in_validazione", mime: MIME } };
      }
      if (name === "media_pubblici_valida") return { data: true };
      if (name === "media_pubblici_esito") return { data: bytes !== undefined };
      return { data: null };
    },
    storage: {
      from: (bucket: string) => ({
        download: async (key: string) => {
          chiamate.push(`download:${bucket}/${key}`);
          return { data: file };
        },
        upload: async (key: string, payload: Buffer, options: { upsert: boolean }) => {
          chiamate.push(`upload:${bucket}/${key}`);
          expect(options.upsert).toBe(false);
          bytes = payload;
          // I byte possono essere stati accettati mentre si perde la risposta.
          return { error: { statusCode: "503" } };
        },
        remove: async () => {
          chiamate.push(`remove:${bucket}`);
          return { error: null };
        },
      }),
    },
  } as unknown as SupabaseClient;
  return { client, chiamate, risultato: () => bytes };
}

describe("pubblicazione media con ingresso privato", () => {
  it("conferma la pubblicazione dopo una risposta Storage incerta e pubblica i byte senza EXIF", async () => {
    const jpeg = await sharp({ create: { width: 3, height: 2, channels: 3, background: "black" } })
      .withExif({ IFD0: { Artist: "fixture" } }).jpeg().toBuffer();
    const { client, chiamate, risultato } = banco(new Blob([new Uint8Array(jpeg)], { type: MIME }));

    expect(await pubblicaMedia(client, "proprietario", "annunci", PERCORSO))
      .toEqual({ ok: true, data: PERCORSO });
    expect(chiamate).toEqual([
      "media_pubblici_inizia", `download:${BUCKET_INGRESSO}/annunci/${PERCORSO}`,
      "media_pubblici_valida", `upload:annunci/${PERCORSO}`, "media_pubblici_esito",
      `remove:${BUCKET_INGRESSO}`, "media_pubblici_chiude_ingresso",
    ]);
    expect((await sharp(risultato()!).metadata()).exif).toBeUndefined();
  });

  it("rifiuta byte incompatibili e libera l'ingresso senza dichiararli validi", async () => {
    const { client, chiamate, risultato } = banco(new Blob(["testo sintetico"], { type: MIME }));
    expect((await pubblicaMedia(client, "proprietario", "annunci", PERCORSO)).ok).toBe(false);
    expect(risultato()).toBeUndefined();
    expect(chiamate).toEqual([
      "media_pubblici_inizia", `download:${BUCKET_INGRESSO}/annunci/${PERCORSO}`,
      "media_pubblici_esito", `remove:${BUCKET_INGRESSO}`, "media_pubblici_chiude_ingresso",
    ]);
  });

  it("un replay già pubblicato non scarica, decodifica o sovrascrive il file", async () => {
    const { client, chiamate } = banco(new Blob(), true);
    expect(await pubblicaMedia(client, "proprietario", "annunci", PERCORSO))
      .toEqual({ ok: true, data: PERCORSO });
    expect(chiamate).toEqual(["media_pubblici_inizia"]);
  });

  it("mantiene i limiti distinti di Annunci e Partner", () => {
    expect(supportaMedia("annunci", "image/avif", 5 * 1024 ** 2)).toBe(true);
    expect(supportaMedia("annunci", "image/avif", 5 * 1024 ** 2 + 1)).toBe(false);
    expect(supportaMedia("partner-vetrine", "image/avif", 50)).toBe(false);
    expect(supportaMedia("partner-vetrine", "image/webp", 2 * 1024 ** 2)).toBe(true);
    expect(supportaMedia("partner-vetrine", "image/webp", 2 * 1024 ** 2 + 1)).toBe(false);
  });
});

