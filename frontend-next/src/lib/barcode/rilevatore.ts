/**
 * WI-EXECUTION-11 / D — lettura locale di un codice a barre da una fotografia, SENZA dipendenze e SENZA rete.
 *
 * Usa `BarcodeDetector` del browser quando c'è (Chrome/Android, parte di Safari recente): l'immagine non lascia il
 * dispositivo. Dove manca (Firefox, WebKit più vecchi) la funzione è assente e resta l'inserimento manuale: nessuna
 * libreria pesante, nessun servizio a pagamento. Il valore letto non si fida: passa dal controllo GTIN come se fosse digitato.
 */

import { analizzaCodice } from "@/lib/barcode/gtin";

interface RilevatoreNativo {
  detect(sorgente: ImageBitmapSource): Promise<Array<{ rawValue?: string }>>;
}
type CostruttoreRilevatore = new (opzioni?: { formats?: string[] }) => RilevatoreNativo;
interface AmbienteRilevatore {
  BarcodeDetector?: CostruttoreRilevatore;
  createImageBitmap?: (immagine: Blob) => Promise<ImageBitmap>;
}

/** Formati GS1 di un vino: EAN-13, EAN-8, UPC-A e ITF (il codice dei cartoni, GTIN-14). */
const FORMATI = ["ean_13", "ean_8", "upc_a", "itf"];

export const rilevatoreDisponibile = (ambiente: AmbienteRilevatore = globalThis as unknown as AmbienteRilevatore): boolean =>
  typeof ambiente.BarcodeDetector === "function" && typeof ambiente.createImageBitmap === "function";

/** Il primo codice VALIDO letto nell'immagine, oppure `null` (nessun rilevatore, nessun codice, codice non valido, errore). */
export const leggiCodiceDaImmagine = async (
  immagine: Blob,
  ambiente: AmbienteRilevatore = globalThis as unknown as AmbienteRilevatore,
): Promise<string | null> => {
  if (!rilevatoreDisponibile(ambiente)) return null;
  try {
    const Rilevatore = ambiente.BarcodeDetector!;
    const bitmap = await ambiente.createImageBitmap!(immagine);
    const trovati = await new Rilevatore({ formats: FORMATI }).detect(bitmap);
    bitmap.close?.();
    for (const t of trovati) {
      if (typeof t.rawValue === "string" && analizzaCodice(t.rawValue).valido) return t.rawValue;
    }
    return null;
  } catch {
    // Un'immagine illeggibile o un rilevatore che fallisce non e un errore da mostrare: si prosegue a mano.
    return null;
  }
};
