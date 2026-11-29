import { describe, expect, it } from "bun:test";
import sharp from "sharp";
import { preparaUploadServer } from "./prepara-upload-server";

const foto = () => sharp({
  create: { width: 30, height: 20, channels: 3, background: "#663344" },
});
const file = (byte: Buffer, type: string) => new Blob([new Uint8Array(byte)], { type });

describe("preparazione della foto prima della pubblicazione", () => {
  it.each(["jpeg", "png", "webp", "avif"] as const)("decodifica e ricodifica %s", async (formato) => {
    const byte = await foto().toFormat(formato).toBuffer();
    const mime = `image/${formato}`;
    const esito = await preparaUploadServer(file(byte, mime), mime);
    expect(esito).not.toBeNull();
    expect((await sharp(esito!).metadata()).width).toBe(30);
  });

  it("rifiuta formato incoerente e byte oltre soglia", async () => {
    const byte = await foto().png().toBuffer();
    expect(await preparaUploadServer(file(byte, "image/jpeg"), "image/jpeg")).toBeNull();
    expect(await preparaUploadServer(file(byte, "image/png"), "image/png", byte.length - 1)).toBeNull();
  });

  it("rifiuta un PNG con lato fuori limite prima di elaborarne i pixel", async () => {
    const byte = await sharp({ create: { width: 12_001, height: 2, channels: 3, background: "#663344" } }).png().toBuffer();
    expect(await preparaUploadServer(file(byte, "image/png"), "image/png")).toBeNull();
  });

  it("rifiuta dati compressi corrotti con intestazione e coda plausibili", async () => {
    const byte = await foto().png().toBuffer();
    const chunk = byte.indexOf("IDAT", 16, "ascii");
    expect(chunk).toBeGreaterThan(16);
    byte[chunk + 4] = 0;
    expect(await preparaUploadServer(file(byte, "image/png"), "image/png")).toBeNull();
  });

  it("rimuove EXIF e applica l'orientamento prima della pubblicazione", async () => {
    const byte = await foto().withMetadata({ orientation: 6 }).jpeg().toBuffer();
    expect((await sharp(byte).metadata()).exif).toBeDefined();
    const esito = await preparaUploadServer(file(byte, "image/jpeg"), "image/jpeg");
    const info = await sharp(esito!).metadata();
    expect([info.width, info.height]).toEqual([20, 30]);
    expect(info.exif).toBeUndefined();
  });
});
