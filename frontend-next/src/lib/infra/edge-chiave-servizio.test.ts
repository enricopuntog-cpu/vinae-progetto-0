/**
 * INFRA-01 — quale chiave privilegiata usano le Edge Function. La chiave nuova si adotta solo con un secret esplicito:
 * un merge distribuisce le function entro un minuto e non deve cambiare da solo la credenziale in uso.
 */
import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { FLAG_CHIAVI_NUOVE, chiaveServizio } from "../../../../supabase/functions/_shared/chiave-servizio";

const radice = join(import.meta.dir, "..", "..", "..", "..");
const leggi = (percorso: string) => readFileSync(join(radice, percorso), "utf8").replace(/\r\n/g, "\n");

const LEGACY = "legacy-finta";
// I valori finti si compongono qui: nel sorgente non resta una stringa a forma di chiave, che la protezione dei push
// non potrebbe distinguere da una vera.
const finta = (coda: string) => ["sb", "secret", coda].join("_");
const NUOVA = finta("finta_del_test");
const ambiente = (valori: Record<string, string>) => (nome: string) => valori[nome];
const messaggio = (valori: Record<string, string>): string => {
  try {
    chiaveServizio(ambiente(valori));
  } catch (errore) {
    return (errore as Error).message;
  }
  throw new Error("doveva fallire");
};

describe("chiave di servizio delle Edge Function", () => {
  const entrambe = { SUPABASE_SERVICE_ROLE_KEY: LEGACY, SUPABASE_SECRET_KEYS: JSON.stringify({ default: NUOVA }) };

  it("senza il secret esplicito resta la service_role di oggi, anche se la chiave nuova esiste già", () => {
    expect(chiaveServizio(ambiente(entrambe))).toBe(LEGACY);
    for (const valore of ["", "false", "TRUE", "1", " true"]) {
      expect(chiaveServizio(ambiente({ ...entrambe, [FLAG_CHIAVI_NUOVE]: valore }))).toBe(LEGACY);
    }
  });

  it("con il secret esattamente `true` usa la secret key `default`", () => {
    expect(chiaveServizio(ambiente({ ...entrambe, [FLAG_CHIAVI_NUOVE]: "true" }))).toBe(NUOVA);
  });

  it("acceso e senza una secret key valida fallisce chiuso, senza ripiegare sulla legacy", () => {
    for (const SUPABASE_SECRET_KEYS of [undefined, "", "non-json", "{}", JSON.stringify({ altra: finta("x") }), '{"default":"eyJlegacy"}', '{"default":7}', "null"]) {
      const valori: Record<string, string> = { SUPABASE_SERVICE_ROLE_KEY: LEGACY, [FLAG_CHIAVI_NUOVE]: "true" };
      if (SUPABASE_SECRET_KEYS !== undefined) valori.SUPABASE_SECRET_KEYS = SUPABASE_SECRET_KEYS;
      expect(messaggio(valori)).toBe("Configurazione server mancante: SUPABASE_SECRET_KEYS");
    }
  });

  it("gli errori non riportano mai un valore", () => {
    const valore = finta("troncata_che_non_deve_comparire");
    expect(messaggio({ [FLAG_CHIAVI_NUOVE]: "true", SUPABASE_SECRET_KEYS: `{"default":"${valore}` })).not.toContain(valore);
    expect(messaggio({})).toBe("Configurazione server mancante: SUPABASE_SERVICE_ROLE_KEY");
  });

  it("il nome del secret non usa il prefisso riservato da Supabase", () => {
    expect(FLAG_CHIAVI_NUOVE.startsWith("SUPABASE_")).toBe(false);
  });

  it("nessuna function legge la chiave per conto proprio", () => {
    const file = (cartella: string): string[] =>
      readdirSync(join(radice, cartella)).flatMap((nome) => {
        const percorso = `${cartella}/${nome}`;
        if (statSync(join(radice, percorso)).isDirectory()) return file(percorso);
        return nome.endsWith(".ts") && nome !== "chiave-servizio.ts" ? [percorso] : [];
      });
    const dirette = file("supabase/functions").filter((p) => /SUPABASE_SERVICE_ROLE_KEY|SUPABASE_SECRET_KEYS/.test(leggi(p).replace(/^\s*\/\/.*$/gm, "")));
    expect(dirette).toEqual([]);
    for (const consumer of ["_shared/ai-gate.ts", "connect-onboarding/index.ts", "payments-checkout/index.ts", "payouts-release/index.ts"]) {
      expect(leggi(`supabase/functions/${consumer}`)).toContain("chiaveServizio((nome) => Deno.env.get(nome))");
    }
  });
});

describe("verify_jwt", () => {
  const stato = Object.fromEntries(
    [...leggi("supabase/config.toml").matchAll(/^\[functions\.([a-z-]+)\]\nverify_jwt = (true|false)$/gm)].map((m) => [m[1], m[2] === "true"]),
  );

  it("è spento per il solo rilascio payout, chiamato da uno scheduler con una chiave non JWT", () => {
    expect(stato).toEqual({
      "payments-checkout": true,
      "connect-onboarding": true,
      "payouts-release": false,
      "ai-pairing": true,
      "ai-catalogo": true,
      "ai-sommelier": true,
    });
  });

  it("in quella function il job token precede la lettura della chiave e ogni accesso al database", () => {
    const sorgente = leggi("supabase/functions/payouts-release/index.ts");
    const corpo = sorgente.slice(sorgente.indexOf("Deno.serve("));
    const rifiuto = corpo.indexOf('return json({ error: "Non autorizzato." }, 401)');
    expect(rifiuto).toBeGreaterThan(-1);
    expect(corpo.indexOf("!atteso || !tokenValido(ricevuto, atteso)")).toBeLessThan(rifiuto);
    for (const dopo of ["createClient(", "chiaveServizio(", ".rpc(", ".from(", "request.json", "leggiLimite("]) {
      const posizione = corpo.indexOf(dopo);
      if (posizione !== -1) expect(posizione).toBeGreaterThan(rifiuto);
    }
  });
});
