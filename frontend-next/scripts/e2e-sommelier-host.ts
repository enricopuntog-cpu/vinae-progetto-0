/**
 * WI-020 — ospite di prova del Sommelier per la suite browser: la VERA Edge Function `ai-sommelier` sotto bun, con il
 * vero `@supabase/supabase-js` verso lo stack E2E (il cui `edge-runtime` è escluso) e un fornitore AI SINTETICO.
 * Accetta richieste solo da loopback e solo verso uno stack su loopback. NON è codice dell'applicazione.
 *
 * La suite inoltra qui le richieste del browser a `/functions/v1/ai-sommelier`; `/__prova` permette di leggere che cosa
 * è arrivato al fornitore e di spegnere o riaccendere l'AI.
 */
import { join } from "node:path";
import { caricaSommelier, rispostaSintetica, type FornitoreSintetico } from "../src/lib/wine-intelligence/sommelier-host";

const esigi = (nome: string): string => {
  const v = process.env[nome];
  if (!v) throw new Error(`${nome} mancante`);
  return v;
};
const LOOPBACK = ["127.0.0.1", "localhost", "[::1]"];
const API = esigi("SOMMELIER_HOST_SUPABASE_URL").replace(/\/$/, "");
if (!LOOPBACK.includes(new URL(API).hostname)) throw new Error("ospite del Sommelier: solo uno stack su loopback.");
const PORTA = Number(esigi("SOMMELIER_HOST_PORT"));

const fornitore: FornitoreSintetico = { chiamate: [], risposta: "Risposta del fornitore sintetico di prova." };
const fetchVero = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  const sintetica = rispostaSintetica(url, init, fornitore);
  if (sintetica) return sintetica;
  if (!LOOPBACK.includes(new URL(url).hostname)) throw new Error("rete non consentita: solo lo stack locale");
  return fetchVero(input as RequestInfo, init);
}) as typeof fetch;

const env: Record<string, string | undefined> = {
  AI_ENABLED: "true",
  AI_ALLOWED_ORIGINS: esigi("SOMMELIER_HOST_ORIGINE"),
  SUPABASE_URL: API,
  SUPABASE_SERVICE_ROLE_KEY: esigi("SOMMELIER_HOST_SERVICE_KEY"),
  AI_MODEL_CHAT: "gpt-4.1-mini-2025-04-14",
  OPENAI_API_KEY: "sk-SINTETICA-non-valida",
};
const frontendNext = join(import.meta.dir, "..");
const { gestore } = await caricaSommelier({ radice: join(frontendNext, ".."), frontendNext, env });

Bun.serve({
  hostname: "127.0.0.1",
  port: PORTA,
  async fetch(richiesta) {
    const percorso = new URL(richiesta.url).pathname;
    if (percorso === "/__salute") return new Response("ok");
    if (percorso === "/__prova") {
      if (richiesta.method === "POST") {
        const corpo = (await richiesta.json()) as { aiAccesa?: boolean; azzera?: boolean };
        if (typeof corpo.aiAccesa === "boolean") env.AI_ENABLED = corpo.aiAccesa ? "true" : "false";
        if (corpo.azzera) fornitore.chiamate.length = 0;
      }
      return Response.json({ chiamate: fornitore.chiamate, aiAccesa: env.AI_ENABLED === "true" });
    }
    if (percorso !== "/functions/v1/ai-sommelier") return new Response("non trovato", { status: 404 });
    return gestore(richiesta);
  },
});
console.log(`[sommelier-host] in ascolto su 127.0.0.1:${PORTA}`);
