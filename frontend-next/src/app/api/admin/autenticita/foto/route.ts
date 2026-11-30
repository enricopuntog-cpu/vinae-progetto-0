import { gestisciRichiestaVisione } from "@/lib/autenticita/richiesta-visione";

export const runtime = "nodejs";

/** WI-020: la foto consensata di una pratica, per il revisore. Spenta nel database per difetto (409). */
export async function POST(request: Request): Promise<Response> {
  return gestisciRichiestaVisione(request);
}
