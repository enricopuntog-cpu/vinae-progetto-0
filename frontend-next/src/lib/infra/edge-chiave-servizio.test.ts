/**
 * INFRA-01 — quale chiave privilegiata usano le Edge Function. La chiave nuova si adotta solo con un secret esplicito:
 * un merge distribuisce le function entro un minuto e non deve cambiare da solo la credenziale in uso.
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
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

// Le sei function VERE, eseguite: `Deno` e `@supabase/supabase-js` sono finti e registrano con quale chiave nasce il
// client amministrativo. Nessuna rete. Il gateway ospitato non è provato qui.
const FUNZIONI = ["ai-pairing", "ai-catalogo", "ai-sommelier", "connect-onboarding", "payments-checkout", "payouts-release"] as const;
type Funzione = (typeof FUNZIONI)[number];
type Gestore = (richiesta: Request) => Promise<Response>;

const ORIGINE = "http://localhost:3000";
const TOKEN_JOB = "job-token-finto-di-prova-lungo-32-caratteri";
const chiaviViste: string[] = [];
const globale = globalThis as unknown as { Deno?: unknown; __vineaClient?: (url: string, chiave: string) => unknown };

const clientFinto = (_url: string, chiave: string) => {
  chiaviViste.push(chiave);
  const interrogazione = {
    select: () => interrogazione,
    eq: () => interrogazione,
    lt: () => interrogazione,
    then: (risolvi: (esito: { count: number; error: null }) => unknown) => risolvi({ count: 0, error: null }),
  };
  return {
    // La sessione è rifiutata: la prova finisce subito dopo la nascita del client.
    auth: { getUser: async () => ({ data: { user: null }, error: { message: "no" } }) },
    from: () => interrogazione,
    // `payout_sanita`: il job dei payout la chiama anche a pagamenti spenti.
    rpc: async () => ({
      data: {
        ordini_payout_falliti: 0,
        ordini_payout_fermi: 0,
        ordini_rimborsati_con_transfer: 0,
        ordini_payout_in_conflitto: 0,
        rimborsi_accessori_da_riconciliare: 0,
      },
      error: null,
    }),
  };
};

async function carica(nome: Funzione, ambienteAttuale: () => Record<string, string>) {
  const cartella = mkdtempSync(join(tmpdir(), `vinea-edge-chiave-${nome}-`));
  const barre = (p: string) => p.replace(/\\/g, "/");
  const stub = barre(join(cartella, "supabase-stub.ts"));
  writeFileSync(stub, "export const createClient = (url: string, chiave: string) => (globalThis as any).__vineaClient(url, chiave);\n");
  const copiati = new Map<string, string>();
  // Copia la function e i moduli condivisi che usano supabase-js, riscrivendo gli import verso i file del repository.
  const copia = (percorso: string): string => {
    const gia = copiati.get(percorso);
    if (gia) return gia;
    const destinazione = barre(join(cartella, `${copiati.size}.ts`));
    copiati.set(percorso, destinazione);
    const sorgente = leggi(percorso)
      .replaceAll('"@supabase/supabase-js"', JSON.stringify(stub))
      .replace(/from "(\.{1,2}\/[^"]+)"/g, (_tutto, relativo: string) => {
        const assoluto = posix.join(posix.dirname(percorso), relativo);
        return `from ${JSON.stringify(assoluto.endsWith("_shared/ai-gate.ts") ? copia(assoluto) : barre(join(radice, assoluto)))}`;
      });
    writeFileSync(destinazione, sorgente);
    return destinazione;
  };
  const ingresso = copia(`supabase/functions/${nome}/index.ts`);

  let gestore: Gestore | undefined;
  const conDeno = async <T>(servi: (h: Gestore) => void, azione: () => Promise<T>): Promise<T> => {
    const prima = { Deno: globale.Deno, client: globale.__vineaClient };
    globale.Deno = { env: { get: (n: string) => ambienteAttuale()[n] }, serve: servi };
    globale.__vineaClient = clientFinto;
    try {
      return await azione();
    } finally {
      globale.Deno = prima.Deno;
      globale.__vineaClient = prima.client;
    }
  };
  await conDeno((h) => (gestore = h), () => import(ingresso));

  return {
    chiama: () =>
      conDeno(() => {}, () =>
        gestore!(
          new Request(`https://edge.test/functions/v1/${nome}`, {
            method: "POST",
            headers: {
              origin: ORIGINE,
              authorization: "Bearer token-utente-finto",
              "x-idempotency-key": "prova-chiave-0001",
              "x-vinea-job-token": TOKEN_JOB,
              "content-type": "application/json",
            },
            body: "{}",
          }),
        ),
      ),
    chiudi: () => rmSync(cartella, { recursive: true, force: true }),
  };
}

describe("compatibilità delle sei Edge Function con le chiavi API nuove", () => {
  // Gli interruttori accesi esistono solo in questo ambiente finto: servono a superare il cancello della function.
  const base: Record<string, string> = {
    SUPABASE_URL: "http://127.0.0.1:54321",
    SUPABASE_SERVICE_ROLE_KEY: LEGACY,
    SUPABASE_SECRET_KEYS: JSON.stringify({ default: NUOVA }),
    AI_ENABLED: "true",
    PAYMENTS_ENABLED: "true",
    PAYOUTS_JOB_TOKEN: TOKEN_JOB,
  };
  // Dopo il client: le function utente rifiutano la sessione finta; il job dei payout, che gira a pagamenti spenti,
  // arriva fino ai conteggi di sanità.
  const casi: Record<Funzione, { ambiente: Record<string, string>; stato: number }> = {
    "ai-pairing": { ambiente: {}, stato: 401 },
    "ai-catalogo": { ambiente: {}, stato: 401 },
    "ai-sommelier": { ambiente: {}, stato: 401 },
    "connect-onboarding": { ambiente: {}, stato: 401 },
    "payments-checkout": { ambiente: {}, stato: 401 },
    "payouts-release": { ambiente: { PAYMENTS_ENABLED: "false" }, stato: 200 },
  };

  it("l'elenco copre tutte le function del repository", () => {
    const presenti = readdirSync(join(radice, "supabase/functions")).filter(
      (nome) => nome !== "_shared" && statSync(join(radice, "supabase/functions", nome)).isDirectory(),
    );
    expect(presenti.sort()).toEqual([...FUNZIONI].sort());
  });

  for (const nome of FUNZIONI) {
    describe(nome, () => {
      let ambienteAttuale: Record<string, string> = {};
      let funzione: Awaited<ReturnType<typeof carica>>;
      beforeAll(async () => {
        funzione = await carica(nome, () => ambienteAttuale);
      });
      afterAll(() => funzione?.chiudi());

      const chiama = async (extra: Record<string, string>) => {
        ambienteAttuale = { ...base, ...casi[nome].ambiente, ...extra };
        chiaviViste.length = 0;
        return (await funzione.chiama()).status;
      };

      it("senza il flag il client nasce con la service_role di prima", async () => {
        expect(await chiama({})).toBe(casi[nome].stato);
        expect(chiaviViste).toEqual([LEGACY]);
      });

      it("con il flag il client nasce con la secret key nuova", async () => {
        expect(await chiama({ [FLAG_CHIAVI_NUOVE]: "true" })).toBe(casi[nome].stato);
        expect(chiaviViste).toEqual([NUOVA]);
      });

      it("con il flag e senza secret key risponde 503 e non crea alcun client", async () => {
        expect(await chiama({ [FLAG_CHIAVI_NUOVE]: "true", SUPABASE_SECRET_KEYS: "{}" })).toBe(503);
        expect(chiaviViste).toEqual([]);
      });
    });
  }
});
