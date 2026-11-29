import { describe, expect, it } from "bun:test";
import sharp from "sharp";

import { pubblicaMedia, rimuoviMediaPubblici, type ClientMediaPubblici } from "@/lib/images/media-pubblici-server";

const MIME = "image/jpeg";
const PERCORSO = "proprietario/immagine.jpg";

function banco({
  replay = false, valida = true, committa = true, elimina = false, differita = false,
}: { replay?: boolean; valida?: boolean; committa?: boolean; elimina?: boolean; differita?: boolean } = {}) {
  const chiamate: string[] = [];
  let bytes: Buffer | undefined;
  const client = {
    rpc: async (name: string, args: Record<string, unknown>) => {
      chiamate.push(name);
      if (name === "media_pubblici_inizia") {
        expect(args.p_usa_ingresso).toBe(false);
        return { data: replay ? { stato: "pubblicato" } : { stato: "in_validazione", mime: MIME } };
      }
      if (name === "media_pubblici_valida") return { data: valida };
      if (name === "media_pubblici_esito") return { data: committa && bytes !== undefined };
      if (name === "media_pubblici_prepara_rimozione") return { data: differita ? [] : [PERCORSO] };
      if (name === "media_pubblici_rimozione_pendente") return { data: differita };
      if (name === "media_pubblici_chiude_rimozione") expect(args.p_percorsi).toEqual([PERCORSO]);
      return { data: null };
    },
    eliminaOggetto: async (bucket: string, percorso: string) => {
      expect(percorso).toBe(PERCORSO);
      chiamate.push(`remove:${bucket}`);
      return elimina;
    },
    storage: {
      from: (bucket: string) => ({
        upload: async (key: string, payload: Buffer, options: { upsert: boolean }) => {
          chiamate.push(`upload:${bucket}/${key}`);
          expect(options.upsert).toBe(false);
          bytes = payload;
          if (!committa) throw new DOMException("timeout", "TimeoutError");
          // Simula commit riuscito con risposta non consegnata al server.
          return { error: { statusCode: "503" } };
        },
      }),
    },
  } as unknown as ClientMediaPubblici;
  return { client, chiamate, risultato: () => bytes };
}

async function foto() {
  const jpeg = await sharp({ create: { width: 3, height: 2, channels: 3, background: "black" } })
    .withExif({ IFD0: { Artist: "fixture" } }).jpeg().toBuffer();
  return new Blob([new Uint8Array(jpeg)], { type: MIME });
}

describe("pubblicazione media da ricezione effimera", () => {
  it("conferma il commit anche con risposta Storage persa e rimuove EXIF", async () => {
    const { client, chiamate, risultato } = banco();
    expect(await pubblicaMedia(client, "proprietario", "annunci", PERCORSO, foto))
      .toEqual({ ok: true, data: PERCORSO });
    expect(chiamate).toEqual([
      "media_pubblici_inizia", "media_pubblici_valida", `upload:annunci/${PERCORSO}`, "media_pubblici_esito",
    ]);
    expect((await sharp(risultato()!).metadata()).exif).toBeUndefined();
  });

  it("rifiuta byte incompatibili senza inviarli a Storage", async () => {
    const { client, chiamate, risultato } = banco();
    const sorgente = async () => new Blob(["testo sintetico"], { type: MIME });
    expect((await pubblicaMedia(client, "proprietario", "annunci", PERCORSO, sorgente)).ok).toBe(false);
    expect(risultato()).toBeUndefined();
    expect(chiamate).toEqual(["media_pubblici_inizia", "media_pubblici_esito"]);
  });

  it("chiude il lease quando la ricezione è interrotta", async () => {
    const { client, chiamate } = banco();
    expect((await pubblicaMedia(client, "proprietario", "annunci", PERCORSO, async () => null)).ok).toBe(false);
    expect(chiamate).toEqual(["media_pubblici_inizia", "media_pubblici_esito"]);
  });

  it("non invia una scrittura se il lease è scaduto o il breaker è intervenuto", async () => {
    const { client, chiamate } = banco({ valida: false });
    expect((await pubblicaMedia(client, "proprietario", "annunci", PERCORSO, foto)).ok).toBe(false);
    expect(chiamate).toEqual(["media_pubblici_inizia", "media_pubblici_valida", "media_pubblici_esito"]);
  });

  it("consulta il manifest dopo un timeout durante la scrittura, senza ripetere l'upload", async () => {
    const { client, chiamate } = banco({ committa: false });
    expect((await pubblicaMedia(client, "proprietario", "annunci", PERCORSO, foto)).ok).toBe(false);
    expect(chiamate).toEqual([
      "media_pubblici_inizia", "media_pubblici_valida", `upload:annunci/${PERCORSO}`, "media_pubblici_esito",
    ]);
  });

  it("un replay pubblicato non legge, decodifica o sovrascrive il file", async () => {
    const { client, chiamate } = banco({ replay: true });
    expect(await pubblicaMedia(client, "proprietario", "annunci", PERCORSO, async () => {
      throw new Error("La sorgente non deve essere letta");
    })).toEqual({ ok: true, data: PERCORSO });
    expect(chiamate).toEqual(["media_pubblici_inizia"]);
  });

  it("conserva il manifest per una rimozione incerta", async () => {
    const { client, chiamate } = banco();
    expect(await rimuoviMediaPubblici(client, "proprietario", "annunci", [PERCORSO])).toBe(false);
    expect(chiamate).toEqual(["media_pubblici_prepara_rimozione", "remove:annunci"]);
  });

  it("libera subito la prenotazione quando la verifica è occupata", async () => {
    const chiamate: string[] = [];
    const client = {
      rpc: async (name: string) => {
        chiamate.push(name);
        return { data: name === "media_pubblici_inizia" ? { stato: "occupato" } : false };
      },
    } as unknown as ClientMediaPubblici;
    expect((await pubblicaMedia(client, "proprietario", "annunci", PERCORSO, async () => {
      throw new Error("La sorgente non deve essere letta");
    })).ok).toBe(false);
    expect(chiamate).toEqual(["media_pubblici_inizia", "media_pubblici_esito"]);
  });

  it("ripete una sola volta la chiusura di un DELETE già confermato", async () => {
    for (const { guasti, atteso, chiusure } of [
      { guasti: 1, atteso: true, chiusure: 2 },
      { guasti: 2, atteso: false, chiusure: 2 },
    ]) {
      const { client, chiamate } = banco({ elimina: true });
      const originale = client.rpc.bind(client) as (n: string, a: Record<string, unknown>) => unknown;
      let falliti = 0;
      client.rpc = (async (name: string, args: Record<string, unknown>) => {
        const esito = await originale(name, args);
        return name === "media_pubblici_chiude_rimozione" && falliti++ < guasti
          ? { data: null, error: { code: "57014" } }
          : esito;
      }) as unknown as ClientMediaPubblici["rpc"];
      expect(await rimuoviMediaPubblici(client, "proprietario", "annunci", [PERCORSO])).toBe(atteso);
      expect(chiamate.filter((n) => n === "media_pubblici_chiude_rimozione")).toHaveLength(chiusure);
      // Il DELETE non si ripete: un 404 successivo non proverebbe l'assenza dei byte.
      expect(chiamate.filter((n) => n === "remove:annunci")).toHaveLength(1);
    }
  });

  it("segnala una rimozione differita e chiude soltanto quelle confermate", async () => {
    const differita = banco({ differita: true });
    expect(await rimuoviMediaPubblici(differita.client, "proprietario", "annunci", [PERCORSO])).toBe(false);
    expect(differita.chiamate).toEqual(["media_pubblici_prepara_rimozione", "media_pubblici_rimozione_pendente"]);
    const rimossa = banco({ elimina: true });
    expect(await rimuoviMediaPubblici(rimossa.client, "proprietario", "annunci", [PERCORSO])).toBe(true);
    expect(rimossa.chiamate).toEqual([
      "media_pubblici_prepara_rimozione", "remove:annunci", "media_pubblici_chiude_rimozione", "media_pubblici_rimozione_pendente",
    ]);
  });
});
