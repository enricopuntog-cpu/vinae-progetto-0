/**
 * Ospita sotto bun la VERA Edge Function `ai-sommelier`, con il VERO `@supabase/supabase-js` verso uno stack locale.
 * Lo usano la prova a due utenti (WI-004), la dimostrazione WI-020 e la prova browser del Sommelier. Di finto c'è solo
 * il guscio `Deno`; il fornitore AI lo intercetta il chiamante al confine di rete. NON è codice dell'applicazione.
 */
import { strict as assert } from "node:assert";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type GestoreEdge = (request: Request) => Promise<Response>;

const CONDIVISI = ["ai-cors", "chiave-servizio", "ai-provider", "ai-sicurezza", "sommelier-contesto", "sommelier-ricerca", "sommelier-economia-lettura"] as const;

/**
 * `env` resta del chiamante e si legge a ogni richiesta: cambiandolo si prova l'arresto senza ricaricare. Gli import
 * relativi sono riscritti verso i file del repository: nessuna copia della logica.
 */
export async function caricaSommelier(opzioni: {
  radice: string;
  frontendNext: string;
  env: Record<string, string | undefined>;
}): Promise<{ gestore: GestoreEdge; cartella: string }> {
  const { radice, frontendNext, env } = opzioni;
  const barre = (p: string) => p.replace(/\\/g, "/");
  const funzioni = (p: string) => barre(join(radice, "supabase/functions", p));
  const leggi = (p: string) => readFileSync(join(radice, "supabase/functions", p), "utf8");
  const cartella = mkdtempSync(join(tmpdir(), "vinea-sommelier-host-"));
  const supabaseJs = barre(Bun.resolveSync("@supabase/supabase-js", frontendNext));
  const riscrivi = (sorgente: string, prefisso: string) =>
    CONDIVISI.reduce(
      (s, nome) => s.replace(`"${prefisso}${nome}.ts"`, JSON.stringify(funzioni(`_shared/${nome}.ts`))),
      sorgente,
    );

  const gate = join(cartella, "ai-gate.ts");
  writeFileSync(gate, riscrivi(leggi("_shared/ai-gate.ts"), "./").replace('"@supabase/supabase-js"', JSON.stringify(supabaseJs)));
  const sorgente = riscrivi(leggi("ai-sommelier/index.ts"), "../_shared/")
    .replace('"../_shared/ai-gate.ts"', JSON.stringify(barre(gate)));
  assert.ok(!sorgente.includes('"../_shared/'), "import relativi non riscritti");
  writeFileSync(join(cartella, "index.ts"), sorgente);

  let gestore: GestoreEdge | undefined;
  (globalThis as unknown as { Deno: unknown }).Deno = {
    env: { get: (nome: string) => env[nome] },
    serve: (h: GestoreEdge) => {
      gestore = h;
    },
  };
  await import(join(cartella, "index.ts"));
  assert.ok(gestore, "la function non ha registrato il gestore");
  return { gestore, cartella };
}

export type FornitoreSintetico = {
  chiamate: { system: string; prompt: string }[];
  /** Testo che il fornitore finto restituisce. */
  risposta: string;
};

/**
 * Il fornitore AI di prova, al confine di rete: risponde in SSE con il consumo, come il vero con `include_usage`.
 * Restituisce `null` per ogni altro indirizzo, che resta al chiamante.
 */
export function rispostaSintetica(url: string, init: RequestInit | undefined, fornitore: FornitoreSintetico): Response | null {
  if (!url.startsWith("https://api.openai.com/")) return null;
  const corpo = JSON.parse(String(init?.body ?? "{}")) as { model: string; messages: { role: string; content: string }[] };
  fornitore.chiamate.push({
    system: corpo.messages.find((m) => m.role === "system")?.content ?? "",
    prompt: corpo.messages.find((m) => m.role === "user")?.content ?? "",
  });
  const pezzo = (dati: unknown) => `data: ${JSON.stringify(dati)}\n\n`;
  return new Response(
    pezzo({ model: corpo.model, choices: [{ delta: { content: fornitore.risposta } }] }) +
      pezzo({ model: corpo.model, choices: [], usage: { prompt_tokens: 321, completion_tokens: 45 } }) +
      "data: [DONE]\n\n",
    { status: 200, headers: { "Content-Type": "text/event-stream" } },
  );
}
