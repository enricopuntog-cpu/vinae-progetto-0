import sharp from "sharp";
import { ispezionaStrutturaImmagine } from "@/lib/autenticita/immagini";

export const MAX_BYTE_FOTO_VINO = 5 * 1024 * 1024;
const MAX_PIXEL = 40_000_000;
const MAX_LATO = 12_000;
const FORMAT_BY_MIME = {
  "image/jpeg": "jpeg",
  "image/png": "png",
  "image/webp": "webp",
  "image/avif": "avif",
} as const;

type Mime = keyof typeof FORMAT_BY_MIME;
const eMime = (mime: string): mime is Mime => Object.hasOwn(FORMAT_BY_MIME, mime);

function eAvif(byte: Buffer): boolean {
  if (byte.length < 16 || byte.toString("ascii", 4, 8) !== "ftyp") return false;
  const fine = byte.readUInt32BE(0);
  if (fine < 16 || fine > Math.min(byte.length, 1024) || fine % 4 !== 0) return false;
  if (byte.toString("ascii", 8, 12) === "avif") return true;
  for (let offset = 16; offset < fine; offset += 4) {
    if (byte.toString("ascii", offset, offset + 4) === "avif") return true;
  }
  return false;
}

/**
 * Restituisce soltanto i byte ricodificati. L'auto-orientamento precede la
 * rimozione standard dei metadati. Il chiamante pubblica soltanto questo output.
 */
export async function preparaUploadServer(
  file: Blob, mime: string, maxByte = MAX_BYTE_FOTO_VINO,
): Promise<Buffer | null> {
  if (!eMime(mime) || file.type !== mime || file.size <= 0 || file.size > maxByte) return null;
  try {
    const byte = Buffer.from(await file.arrayBuffer());
    const formato = FORMAT_BY_MIME[mime];
    if (formato === "avif") {
      if (!eAvif(byte)) return null;
    } else if (!ispezionaStrutturaImmagine(byte, mime).ok) {
      return null;
    }
    const decoder = sharp(byte, { failOn: "warning", limitInputPixels: MAX_PIXEL });
    const info = await decoder.metadata();
    if (formato === "avif" ? info.format !== "heif" || info.compression !== "av1" : info.format !== formato) return null;
    if (!info.width || !info.height || Math.max(info.width, info.height) > MAX_LATO ||
        info.width * info.height > MAX_PIXEL || (info.pages ?? 1) !== 1) return null;
    const immagine = await decoder.autoOrient().timeout({ seconds: 5 }).toFormat(formato).toBuffer();
    return immagine.length <= maxByte ? immagine : null;
  } catch {
    return null;
  }
}
