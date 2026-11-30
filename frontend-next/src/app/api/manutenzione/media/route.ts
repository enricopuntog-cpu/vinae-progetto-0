import { autorizzaManutenzione, recuperaMediaSenzaTraffico } from "@/lib/images/manutenzione-media";
import { clientMediaPubblici } from "@/lib/images/media-pubblici-server";

export const runtime = "nodejs";

const risposta = (corpo: unknown, status: number) =>
  Response.json(corpo, { status, headers: { "Cache-Control": "no-store" } });

/** WI-019: spenta per difetto (404). Restituisce soli conteggi. */
export async function POST(request: Request): Promise<Response> {
  const accesso = autorizzaManutenzione(request);
  if (accesso === "spenta") return risposta({ errore: "non_trovato" }, 404);
  if (accesso === "negata") return risposta({ errore: "non_autorizzato" }, 401);
  const client = clientMediaPubblici();
  const esito = client ? await recuperaMediaSenzaTraffico(client) : null;
  return esito ? risposta(esito, 200) : risposta({ errore: "non_disponibile" }, 503);
}
