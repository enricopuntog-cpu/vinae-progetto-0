import { plugin } from "bun";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";

/**
 * WI-EXECUTION-06, fase D — la Edge Function `payouts-release` eseguita davvero, con database e Stripe finti.
 *
 * Importa `index.ts` (non ne legge il sorgente): `Deno`, `fetch` e il client Supabase sono sostituiti da finti
 * deterministici. Nessuna rete, nessuna credenziale reale. Le decisioni del database (reclamo unico, blocco,
 * conteggi) sono provate dalle griglie `wipay01`; qui si prova che cosa la funzione chiede e che cosa riferisce.
 */

type Rpc = { data?: unknown; error?: { code: string } | null };
type Chiamata = { nome: string; args: Record<string, unknown> | undefined };

let rpcRisposte: Record<string, Rpc> = {};
let rpcChiamate: Chiamata[] = [];
let stripe: () => Response | Promise<Response>;
let chiamateStripe = 0;
let env: Record<string, string> = {};
let handler: (r: Request) => Promise<Response>;

const conteggio = () => {
  const q = {
    select: () => q,
    eq: () => q,
    lt: () => q,
    then: (ok: (v: unknown) => unknown) => Promise.resolve({ count: 0, error: null }).then(ok),
  };
  return q;
};

// Modulo virtuale: la Edge Function vive fuori da `frontend-next/` e da lì il pacchetto non si risolve.
plugin({
  name: "supabase-finto",
  setup(build) {
    build.module("@supabase/supabase-js", () => ({
      loader: "object",
      exports: {
        createClient: () => ({
          from: conteggio,
          rpc: async (nome: string, args?: Record<string, unknown>) => {
            rpcChiamate.push({ nome, args });
            return { data: null, error: null, ...(rpcRisposte[nome] ?? {}) };
          },
        }),
      },
    }));
  },
});

const g = globalThis as unknown as { Deno?: unknown };
const fetchOriginale = globalThis.fetch;
const denoOriginale = g.Deno;

const SANITA_PULITA = {
  ordini_payout_falliti: 0,
  ordini_payout_fermi: 0,
  ordini_rimborsati_con_transfer: 0,
  ordini_payout_in_conflitto: 0,
  rimborsi_accessori_da_riconciliare: 0,
};

beforeAll(async () => {
  g.Deno = {
    env: { get: (k: string) => env[k] },
    serve: (h: (r: Request) => Promise<Response>) => {
      handler = h;
    },
  };
  // Specificatore calcolato: è codice Deno e non entra nel typecheck di Bun/Next.
  const percorso = "../../../../supabase/functions/payouts-release/index.ts";
  await import(percorso);
});

afterAll(() => {
  globalThis.fetch = fetchOriginale;
  g.Deno = denoOriginale;
});

beforeEach(() => {
  env = {
    PAYOUTS_JOB_TOKEN: "token-finto",
    SUPABASE_URL: "http://localhost:1",
    SUPABASE_SERVICE_ROLE_KEY: "chiave-finta",
    STRIPE_SECRET_KEY: "sk_test_finta",
    PAYMENTS_ENABLED: "true",
  };
  rpcChiamate = [];
  chiamateStripe = 0;
  stripe = () => Response.json({ id: "tr_finto_1" });
  globalThis.fetch = (async () => {
    chiamateStripe += 1;
    return stripe();
  }) as unknown as typeof fetch;
  rpcRisposte = {
    ordine_auto_rilascio_esegui: { data: [] },
    payout_coda: { data: ["ordine-1"] },
    payout_prepara: {
      data: {
        esito: "da_trasferire",
        payout_id: "payout-1",
        order_id: "ordine-1",
        destination_account_id: "acct_finto",
        amount_cents: 4500,
        currency: "eur",
        idempotency_key: "vinea-payout-ordine1",
      },
    },
    payout_registra_esito: { data: "transferred" },
    prelievo_in_corso_scaduti_marca: { data: 0 },
    prelievo_coda: { data: [] },
    accessori_ricavo_rilascio_esegui: { data: [] },
    accessori_rimborso_coda: { data: [] },
    payout_sanita: { data: SANITA_PULITA },
  };
});

const invoca = async () => {
  const risposta = await handler(
    new Request("http://localhost/payouts-release", {
      method: "POST",
      headers: { "x-vinea-job-token": "token-finto" },
      body: "{}",
    }),
  );
  return { status: risposta.status, corpo: (await risposta.json()) as Record<string, unknown> };
};

const chiamata = (nome: string) => rpcChiamate.filter((c) => c.nome === nome);

describe("payouts-release (esecuzione con database e Stripe finti)", () => {
  it("con i pagamenti spenti non prepara e non trasferisce, ma riferisce gli irrisolti", async () => {
    env.PAYMENTS_ENABLED = "false";
    rpcRisposte.payout_sanita = {
      data: {
        ordini_payout_falliti: 2,
        ordini_payout_fermi: 1,
        ordini_rimborsati_con_transfer: 4,
        ordini_payout_in_conflitto: 5,
        rimborsi_accessori_da_riconciliare: 3,
      },
    };
    const { status, corpo } = await invoca();
    expect(status).toBe(200);
    expect(corpo).toMatchObject({
      payments_enabled: false,
      trasferiti: 0,
      payout_ordini_falliti: 2,
      payout_ordini_fermi: 1,
      payout_rimborsati_con_transfer: 4,
      payout_in_conflitto: 5,
      rimborsi_accessori_da_riconciliare: 3,
    });
    expect(rpcChiamate.map((c) => c.nome)).toEqual(["payout_sanita"]);
    expect(chiamateStripe).toBe(0);
  });

  it("un Transfer riuscito è chiesto una volta e registrato", async () => {
    const { corpo } = await invoca();
    expect(corpo).toMatchObject({ trasferiti: 1, falliti: 0, payout_incerti: 0 });
    expect(chiamateStripe).toBe(1);
    expect(chiamata("payout_registra_esito")[0].args).toMatchObject({ p_ok: true, p_rifiutato: false });
  });

  it("un rifiuto provato viaggia come rifiuto e conta fra i falliti", async () => {
    stripe = () => Response.json({ error: { type: "invalid_request_error", code: "x" } }, { status: 400 });
    rpcRisposte.payout_registra_esito = { data: "failed" };
    const { corpo } = await invoca();
    expect(corpo).toMatchObject({ trasferiti: 0, falliti: 1, payout_incerti: 0 });
    expect(chiamata("payout_registra_esito")[0].args).toMatchObject({ p_ok: false, p_rifiutato: true });
  });

  it("risposta persa: esito incerto, nessuna prova di rifiuto e nessun secondo Transfer", async () => {
    stripe = () => {
      throw new Error("connessione interrotta");
    };
    rpcRisposte.payout_registra_esito = { data: "uncertain" };
    const { corpo } = await invoca();
    expect(corpo).toMatchObject({ trasferiti: 0, falliti: 0, payout_incerti: 1 });
    expect(chiamateStripe).toBe(1);
    expect(chiamata("payout_registra_esito")).toHaveLength(1);
    expect(chiamata("payout_registra_esito")[0].args).toMatchObject({ p_ok: false, p_rifiutato: false });
  });

  it("un ordine reclamato da un altro esecutore o contestato non arriva a Stripe", async () => {
    rpcRisposte.payout_prepara = { data: { esito: "bloccato", motivo: "esecuzione_in_corso" } };
    const { corpo } = await invoca();
    expect(corpo).toMatchObject({ bloccati: 1, trasferiti: 0 });
    expect(chiamateStripe).toBe(0);
    expect(chiamata("payout_registra_esito")).toHaveLength(0);
  });

  it("un esito ignorato dal database (blocco intervenuto) non passa per sano", async () => {
    stripe = () => new Response("errore", { status: 500 });
    rpcRisposte.payout_registra_esito = { data: "ignored" };
    const { corpo } = await invoca();
    expect(corpo).toMatchObject({ falliti: 1, payout_incerti: 0 });
  });

  it("se la registrazione non riesce, il giro lo dichiara", async () => {
    rpcRisposte.payout_registra_esito = { error: { code: "XX000" } };
    const { corpo } = await invoca();
    expect(corpo).toMatchObject({ falliti: 1, trasferiti: 0 });
  });

  it("un secondo Transfer sullo stesso ordine (conflitto) non passa per riuscito", async () => {
    rpcRisposte.payout_registra_esito = { data: "conflict" };
    const { corpo } = await invoca();
    expect(corpo).toMatchObject({ trasferiti: 0, falliti: 1 });
    expect(chiamateStripe).toBe(1);
    expect(chiamata("payout_registra_esito")).toHaveLength(1);
  });

  it("con un database che non conta i conflitti non risponde con un successo", async () => {
    env.PAYMENTS_ENABLED = "false";
    rpcRisposte.payout_sanita = { data: { ...SANITA_PULITA, ordini_payout_in_conflitto: undefined } };
    expect((await invoca()).status).toBe(502);
  });

  it("senza il controllo di sanità non risponde con un successo", async () => {
    env.PAYMENTS_ENABLED = "false";
    rpcRisposte.payout_sanita = { error: { code: "PGRST202" } };
    expect((await invoca()).status).toBe(502);
  });
});
