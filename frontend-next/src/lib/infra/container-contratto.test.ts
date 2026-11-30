/**
 * INFRA-01 — contratto dell'immagine del sito. Su Railway una build Docker vede una variabile del servizio solo se è
 * dichiarata con `ARG`: l'elenco degli `ARG` è quindi il confine fra valori pubblici e segreti. Il comportamento del
 * contenitore in esecuzione lo prova `.github/scripts/container-smoke.mjs`.
 */
import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { pubblicheConSegreto } from "../../../scripts/controlla-variabili-pubbliche.mjs";

const app = join(import.meta.dir, "..", "..", "..");
const leggi = (percorso: string) => readFileSync(join(app, percorso), "utf8").replace(/\r\n/g, "\n");
const dockerfile = leggi("Dockerfile");
const istruzioni = dockerfile.split("\n").filter((r) => r.trim() && !r.trimStart().startsWith("#"));
const argomenti = istruzioni.filter((r) => r.startsWith("ARG ")).map((r) => r.slice(4).trim());

const sorgenti = (cartella: string): string[] =>
  readdirSync(join(app, cartella)).flatMap((nome) => {
    const percorso = `${cartella}/${nome}`;
    if (statSync(join(app, percorso)).isDirectory()) return sorgenti(percorso);
    return /\.tsx?$/.test(nome) && !/\.(test|stack)\.tsx?$/.test(nome) ? [percorso] : [];
  });

const pubblicheUsate = (): string[] => {
  const nomi = new Set<string>();
  for (const file of [...sorgenti("src"), "next.config.ts"]) {
    for (const [nome] of leggi(file).matchAll(/NEXT_PUBLIC_[A-Z0-9_]*[A-Z0-9]/g)) nomi.add(nome);
  }
  return [...nomi].sort();
};

describe("immagine del sito: confine dei segreti", () => {
  it("si dichiarano solo variabili pubbliche, senza valori predefiniti", () => {
    expect(argomenti.length).toBeGreaterThan(0);
    for (const argomento of argomenti) expect(argomento).toMatch(/^NEXT_PUBLIC_[A-Z0-9_]+$/);
  });

  it("ogni variabile pubblica letta dal sito è dichiarata: assente sarebbe spenta in silenzio", () => {
    expect(pubblicheUsate().filter((nome) => !argomenti.includes(nome))).toEqual([]);
  });

  it("non resta dichiarata una variabile pubblica che nessuno legge", () => {
    const usate = pubblicheUsate();
    expect(argomenti.filter((nome) => !usate.includes(nome))).toEqual([]);
  });

  it("nessuna istruzione nomina una chiave o un token", () => {
    for (const riga of istruzioni) {
      expect(riga).not.toMatch(/SERVICE_ROLE|SECRET|_TOKEN|PASSWORD|API_KEY|STRIPE_(?!PUBLISHABLE)/);
    }
  });

  it("segreti locali e artefatti restano fuori dal contesto di build", () => {
    const esclusi = leggi(".dockerignore").split("\n");
    for (const voce of [".env*", "**/.env*", "*.pem", "node_modules", ".next", "e2e", "**/*.test.ts", "**/*.test.tsx"]) {
      expect(esclusi).toContain(voce);
    }
    expect(esclusi.filter((r) => r.startsWith("!"))).toEqual([]);
  });
});

describe("immagine del sito: valori nelle variabili pubbliche", () => {
  const jwt = (role: string) => `e30.${Buffer.from(JSON.stringify({ role })).toString("base64url")}.firma-finta`;

  it("publishable, anon legacy, URL e flag passano", () => {
    expect(pubblicheConSegreto({
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "sb_publishable_finta",
      NEXT_PUBLIC_SUPABASE_URL: "https://progetto.supabase.invalid",
      NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: "pk_test_finta",
      NEXT_PUBLIC_CLUBS_ENABLED: "false",
      ALTRA_ANON: jwt("anon"),
      SUPABASE_SERVICE_ROLE_KEY: "sb_secret_finta_nel_posto_giusto",
    })).toEqual([]);
    expect(pubblicheConSegreto({ NEXT_PUBLIC_SUPABASE_ANON_KEY: jwt("anon") })).toEqual([]);
  });

  it("secret key, service_role legacy e chiavi server di Stripe si fermano, anche fra virgolette", () => {
    for (const valore of ["sb_secret_finta", '  "sb_secret_finta" ', jwt("service_role"), "sk_test_finta", "sk_live_finta", "rk_live_finta", "whsec_finta"]) {
      expect(pubblicheConSegreto({ NEXT_PUBLIC_SUPABASE_ANON_KEY: valore })).toEqual(["NEXT_PUBLIC_SUPABASE_ANON_KEY"]);
    }
  });

  it("il controllo gira prima della build che incorpora i valori", () => {
    const controllo = dockerfile.indexOf("RUN node scripts/controlla-variabili-pubbliche.mjs");
    expect(controllo).toBeGreaterThan(-1);
    expect(controllo).toBeLessThan(dockerfile.indexOf("RUN bun run build"));
  });
});

describe("immagine del sito: runtime", () => {
  const runtime = dockerfile.slice(dockerfile.indexOf(" AS runtime"));

  it("immagini base fissate per digest, Node 22 e Bun 1.3.14", () => {
    const basi = istruzioni.filter((r) => r.startsWith("FROM "));
    expect(basi.length).toBe(3);
    for (const riga of basi) expect(riga).toMatch(/^FROM \S+@sha256:[0-9a-f]{64} AS \w+$/);
    expect(basi[0]).toContain("oven/bun:1.3.14-debian@");
    expect(basi[1]).toContain("node:22-bookworm-slim@");
    expect(basi[2]!.split(" ")[1]).toBe(basi[1]!.split(" ")[1]);
  });

  it("utente non root, Node come processo 1, ascolto su ogni interfaccia IPv6 e IPv4", () => {
    expect(runtime).toContain("\nUSER node\n");
    expect(runtime).toContain('CMD ["node", "server.js"]');
    expect(runtime).toContain("HOSTNAME=::");
  });

  it("il codice dell'immagine non appartiene all'utente del processo: scrivibile è la sola cache", () => {
    expect(runtime).not.toContain("--chown");
    expect(runtime.match(/chown[^\n]*/g)).toEqual(["chown -R node:node .next/cache"]);
  });

  it("il server autonomo si produce solo per il contenitore", () => {
    expect(dockerfile).toContain("VINEA_BUILD_STANDALONE=true");
    expect(leggi("next.config.ts")).toContain(
      'process.env.VINEA_BUILD_STANDALONE === "true" ? { output: "standalone" as const } : {}',
    );
  });

  it("le dipendenze si installano dal lockfile", () => {
    expect(dockerfile).toContain("bun install --frozen-lockfile");
  });
});
