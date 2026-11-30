import { gestisciRichiestaAnalisi } from "@/lib/autenticita/richiesta-analisi";

export const runtime = "nodejs";

/** WI-020: analisi della foto consensata di una pratica. Spenta nel database per difetto (409). */
export async function POST(request: Request): Promise<Response> {
  return gestisciRichiestaAnalisi(request);
}
