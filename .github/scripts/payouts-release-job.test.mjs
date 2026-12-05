import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runPayoutsRelease } from "./payouts-release-job.mjs";

const ENV = {
  PAYOUTS_SCHEDULER_ENABLED: "true",
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_ANON_KEY: "header.payload.signature",
  SUPABASE_SERVICE_ROLE_KEY: "must-not-leave-the-runner",
  PAYOUTS_JOB_TOKEN: "job-token-test-only",
  PAYOUTS_BATCH_LIMIT: "50",
  PAYOUTS_REQUEST_TIMEOUT_MS: "1000",
};

const vietaFetch = () => {
  throw new Error("La richiesta non doveva essere eseguita");
};

/** Esegue il runner catturando stdout e stderr, per provare cosa finisce nei log. */
const conLogCatturati = async (opzioni) => {
  const righe = [];
  const originali = { log: console.log, error: console.error };
  console.log = (...args) => righe.push(args.join(" "));
  console.error = (...args) => righe.push(args.join(" "));
  try {
    return { risultato: await runPayoutsRelease(opzioni), log: righe.join("\n") };
  } finally {
    Object.assign(console, originali);
  }
};

const payload = (overrides = {}) => ({
  payments_enabled: true,
  batch_limit: 50,
  trasferiti: 2,
  gia_trasferiti: 1,
  bloccati: 0,
  falliti: 0,
  prelievi_falliti: 0,
  rimborsi_accessori_falliti: 0,
  auto_rilasciati: 3,
  trattenuti_scaduti_oltre_24h: 0,
  ...overrides,
});

test("invia soltanto anon key, job token e batch attesi", async () => {
  let captured;
  const fetchImpl = async (url, options) => {
    captured = { url: String(url), options };
    return Response.json(payload());
  };

  await runPayoutsRelease({ env: ENV, fetchImpl });

  assert.equal(captured.url, "https://example.supabase.co/functions/v1/payouts-release");
  assert.equal(captured.options.headers.apikey, ENV.SUPABASE_ANON_KEY);
  assert.equal(captured.options.headers.Authorization, `Bearer ${ENV.SUPABASE_ANON_KEY}`);
  assert.equal(captured.options.headers["x-vinea-job-token"], ENV.PAYOUTS_JOB_TOKEN);
  assert.deepEqual(JSON.parse(captured.options.body), { limit: 50 });
  assert.equal(JSON.stringify(captured.options.headers).includes(ENV.SUPABASE_SERVICE_ROLE_KEY), false);
});

test("INFRA-01: la publishable key viaggia nel solo apikey, mai come Bearer", async () => {
  let captured;
  const env = { ...ENV, SUPABASE_ANON_KEY: "sb_publishable_sintetica_del_test" };
  await runPayoutsRelease({
    env,
    fetchImpl: async (url, options) => {
      captured = options;
      return Response.json(payload());
    },
  });
  assert.equal(captured.headers.apikey, env.SUPABASE_ANON_KEY);
  assert.equal("Authorization" in captured.headers, false);
  assert.equal(captured.headers["x-vinea-job-token"], env.PAYOUTS_JOB_TOKEN);
});

test("INFRA-01: una secret key al posto di quella pubblica ferma il job prima di ogni richiesta", async () => {
  const env = { ...ENV, SUPABASE_ANON_KEY: "sb_secret_sintetica_del_test" };
  const errore = await conLogCatturati({ env, fetchImpl: vietaFetch }).then(
    () => null,
    (e) => e,
  );
  assert.match(String(errore?.message), /Configurazione non valida: SUPABASE_ANON_KEY/);
  assert.equal(String(errore?.message).includes(env.SUPABASE_ANON_KEY), false);
});

test("accetta il controllo sicuro con PAYMENTS_ENABLED disattivato", async () => {
  const result = await runPayoutsRelease({
    env: ENV,
    fetchImpl: async () =>
      Response.json(
        payload({
          payments_enabled: false,
          trasferiti: 0,
          gia_trasferiti: 0,
          bloccati: 0,
          auto_rilasciati: 0,
        }),
      ),
  });
  assert.equal(result.stato, "eseguito");
  assert.equal(result.payload.payments_enabled, false);
});

test("fallisce su risposta HTTP non 2xx senza leggere il corpo", async () => {
  let bodyRead = false;
  const response = new Response("token-che-non-deve-finire-nei-log", { status: 503 });
  response.json = async () => {
    bodyRead = true;
    return {};
  };
  await assert.rejects(
    runPayoutsRelease({ env: ENV, fetchImpl: async () => response }),
    /HTTP 503/,
  );
  assert.equal(bodyRead, false);
});

test("fallisce su payload inatteso", async () => {
  await assert.rejects(
    runPayoutsRelease({ env: ENV, fetchImpl: async () => Response.json({ ok: true }) }),
    /Payload inatteso/,
  );
});

test("fallisce se un rilascio non riesce", async () => {
  await assert.rejects(
    runPayoutsRelease({ env: ENV, fetchImpl: async () => Response.json(payload({ falliti: 1 })) }),
    /Rilasci falliti: 1/,
  );
});

for (const [field, message] of [
  ["prelievi_falliti", /Prelievi falliti: 1/],
  ["rimborsi_accessori_falliti", /Rimborsi Accessori falliti: 1/],
]) {
  test(`${field}: fallisce il job quando il contatore è positivo`, async () => {
    await assert.rejects(
      runPayoutsRelease({
        env: ENV,
        fetchImpl: async () => Response.json(payload({ [field]: 1 })),
      }),
      message,
    );
  });

  test(`${field}: richiede zero con pagamenti disattivati`, async () => {
    await assert.rejects(
      runPayoutsRelease({
        env: ENV,
        fetchImpl: async () => Response.json(payload({
          payments_enabled: false,
          trasferiti: 0,
          gia_trasferiti: 0,
          auto_rilasciati: 0,
          [field]: 1,
        })),
      }),
      /Payload inatteso/,
    );
  });

  test(`${field}: rifiuta contatori assenti o invalidi`, async () => {
    for (const value of [undefined, -1, 1.5, "1"]) {
      await assert.rejects(
        runPayoutsRelease({
          env: ENV,
          fetchImpl: async () => Response.json(payload({ [field]: value })),
        }),
        /Payload inatteso/,
      );
    }
  });
}

test("fallisce se restano ordini trattenuti e scaduti da oltre 24 ore", async () => {
  await assert.rejects(
    runPayoutsRelease({
      env: ENV,
      fetchImpl: async () => Response.json(payload({ trattenuti_scaduti_oltre_24h: 2 })),
    }),
    /Sanita scheduler fallita: 2/,
  );
});

test("fallisce al timeout", async () => {
  const env = { ...ENV, PAYOUTS_REQUEST_TIMEOUT_MS: "10" };
  // `AbortSignal.timeout()` usa un timer unref'd: da solo non tiene vivo
  // l'event loop. Qui la promessa della finta fetch e' l'unico lavoro pendente,
  // quindi su Node 22 il loop si svuota prima dell'abort e il test resta
  // appeso. Un timer di appoggio ref'd, spento appena l'abort arriva, tiene
  // vivo il loop senza toccare la logica del runner; se l'abort non arrivasse
  // piu' la promessa viene rifiutata con un messaggio diverso e
  // l'asserzione sotto fallisce invece di bloccarsi.
  const fetchImpl = async (_url, { signal }) =>
    new Promise((_resolve, reject) => {
      const attesaAbort = setTimeout(
        () => reject(new Error("L'abort non e' mai arrivato")),
        1000,
      );
      signal.addEventListener(
        "abort",
        () => {
          clearTimeout(attesaAbort);
          reject(signal.reason);
        },
        { once: true },
      );
    });

  await assert.rejects(runPayoutsRelease({ env, fetchImpl }), /Timeout dopo 10 ms/);
});

test("rifiuta batch fuori limite prima della richiesta", async () => {
  const env = { ...ENV, PAYOUTS_BATCH_LIMIT: "501" };
  await assert.rejects(
    runPayoutsRelease({ env, fetchImpl: async () => Response.json(payload()) }),
    /PAYOUTS_BATCH_LIMIT/,
  );
});

// --- Gate dello scheduler -----------------------------------------------
//
// Il gate precede la configurazione: da spento non serve nessun secret, quindi
// gli scenari negativi girano con l'ambiente vuoto oltre alla sola variabile.

test("senza la variabile non esegue nessuna invocazione", async () => {
  const { PAYOUTS_SCHEDULER_ENABLED: _assente, ...env } = ENV;
  const result = await runPayoutsRelease({ env, fetchImpl: vietaFetch });
  assert.equal(result.stato, "disabilitato");
});

test("con la variabile a false non esegue nessuna invocazione", async () => {
  const result = await runPayoutsRelease({
    env: { ...ENV, PAYOUTS_SCHEDULER_ENABLED: "false" },
    fetchImpl: vietaFetch,
  });
  assert.equal(result.stato, "disabilitato");
});

test("da spento non richiede nessun secret e termina pulito", async () => {
  const { risultato, log } = await conLogCatturati({
    env: { PAYOUTS_SCHEDULER_ENABLED: "" },
    fetchImpl: vietaFetch,
  });
  assert.equal(risultato.stato, "disabilitato");
  assert.match(log, /disabilitato/);
  assert.doesNotMatch(log, /Configurazione mancante/);
});

test("soltanto il valore esatto true abilita il release job", async () => {
  for (const valore of ["", "false", "0", "TRUE", "True", " true", "true ", "yes", "1"]) {
    const result = await runPayoutsRelease({
      env: { ...ENV, PAYOUTS_SCHEDULER_ENABLED: valore },
      fetchImpl: vietaFetch,
    });
    assert.equal(result.stato, "disabilitato", `"${valore}" non deve abilitare lo scheduler`);
  }

  const abilitato = await runPayoutsRelease({
    env: ENV,
    fetchImpl: async () => Response.json(payload()),
  });
  assert.equal(abilitato.stato, "eseguito");
});

test("abilitato con configurazione mancante fallisce invece di tacere", async () => {
  for (const mancante of ["SUPABASE_URL", "SUPABASE_ANON_KEY", "PAYOUTS_JOB_TOKEN"]) {
    const env = { ...ENV, [mancante]: "" };
    await assert.rejects(
      runPayoutsRelease({ env, fetchImpl: vietaFetch }),
      new RegExp(`Configurazione mancante: ${mancante}`),
    );
  }
});

test("il workflow passa il gate come variabile e non espone la service role", () => {
  const workflow = readFileSync(
    fileURLToPath(new URL("../workflows/payouts-auto-release.yml", import.meta.url)),
    "utf8",
  );

  assert.match(workflow, /PAYOUTS_SCHEDULER_ENABLED: \$\{\{ vars\.PAYOUTS_SCHEDULER_ENABLED \}\}/);
  assert.match(workflow, /SUPABASE_ANON_KEY: \$\{\{ secrets\.SUPABASE_ANON_KEY \}\}/);
  assert.equal(/service_role/i.test(workflow), false);
  assert.equal(workflow.includes("SUPABASE_SERVICE_ROLE_KEY"), false);
});

test("nessun valore di secret finisce nei log, acceso o spento", async () => {
  const segreti = [ENV.SUPABASE_ANON_KEY, ENV.PAYOUTS_JOB_TOKEN, ENV.SUPABASE_SERVICE_ROLE_KEY];

  const spento = await conLogCatturati({
    env: { ...ENV, PAYOUTS_SCHEDULER_ENABLED: "false" },
    fetchImpl: vietaFetch,
  });
  const acceso = await conLogCatturati({
    env: ENV,
    fetchImpl: async () => Response.json(payload()),
  });

  for (const segreto of segreti) {
    assert.equal(spento.log.includes(segreto), false);
    assert.equal(acceso.log.includes(segreto), false);
  }
});

test("VPM-FIN-001: fallisce finche esistono prelievi con esito incerto da riconciliare", async () => {
  await assert.rejects(
    runPayoutsRelease({
      env: ENV,
      fetchImpl: async () => Response.json(payload({ prelievi_incerti_aperti: 2, prelievi_incerti: 1 })),
    }),
    /Prelievi con esito incerto da riconciliare: 2/,
  );
});

test("VPM-FIN-001: lo stock di incerti si segnala anche con i pagamenti spenti", async () => {
  await assert.rejects(
    runPayoutsRelease({
      env: ENV,
      fetchImpl: async () =>
        Response.json(
          payload({
            payments_enabled: false,
            trasferiti: 0,
            gia_trasferiti: 0,
            auto_rilasciati: 0,
            prelievi_incerti_aperti: 1,
          }),
        ),
    }),
    /Prelievi con esito incerto da riconciliare: 1/,
  );
});

test("VPM-FIN-001: i nuovi contatori sono opzionali (Edge Function precedente) ma validati se presenti", async () => {
  const result = await runPayoutsRelease({
    env: ENV,
    fetchImpl: async () => Response.json(payload()),
  });
  assert.equal(result.stato, "eseguito");

  for (const valore of [-1, 1.5, "1", null]) {
    await assert.rejects(
      runPayoutsRelease({
        env: ENV,
        fetchImpl: async () => Response.json(payload({ prelievi_incerti_aperti: valore })),
      }),
      /Payload inatteso/,
    );
  }
});

test("VPM-FIN-001: zero incerti aperti non fa fallire il job", async () => {
  const result = await runPayoutsRelease({
    env: ENV,
    fetchImpl: async () => Response.json(payload({ prelievi_incerti_aperti: 0, prelievi_orfani_marcati: 0 })),
  });
  assert.equal(result.stato, "eseguito");
});

// Issue #322: un job verde non dice se la function è stata invocata. Il runner dichiara l'esito in un output chiuso,
// che il workflow trasforma in step leggibili come soli metadati (nome e conclusione), senza leggere log.
const esitoDichiarato = async (opzioni) => {
  const cartella = mkdtempSync(join(tmpdir(), "payouts-esito-"));
  const file = join(cartella, "output");
  writeFileSync(file, "");
  try {
    await conLogCatturati({ ...opzioni, env: { ...opzioni.env, GITHUB_OUTPUT: file } }).catch(() => {});
    return readFileSync(file, "utf8");
  } finally {
    rmSync(cartella, { recursive: true, force: true });
  }
};

test("#322: scheduler non autorizzato dichiara l'invocazione saltata", async () => {
  const env = { ...ENV, PAYOUTS_SCHEDULER_ENABLED: "false" };
  assert.equal(await esitoDichiarato({ env, fetchImpl: vietaFetch }), "esito=saltata\n");
});

test("#322: function invocata dichiara pagamenti spenti o accesi, senza altro", async () => {
  const spenti = payload({ payments_enabled: false, trasferiti: 0, gia_trasferiti: 0, auto_rilasciati: 0 });
  assert.equal(
    await esitoDichiarato({ env: ENV, fetchImpl: async () => Response.json(spenti) }),
    "esito=pagamenti_spenti\n",
  );
  assert.equal(
    await esitoDichiarato({ env: ENV, fetchImpl: async () => Response.json(payload()) }),
    "esito=pagamenti_accesi\n",
  );
});

test("#322: un'invocazione fallita non attesta alcun esito", async () => {
  for (const fetchImpl of [
    async () => new Response("no", { status: 500 }),
    async () => Response.json(payload({ falliti: 1 })),
    vietaFetch,
  ]) {
    assert.equal(await esitoDichiarato({ env: ENV, fetchImpl }), "");
  }
});

// Issue #322 — segnale di presenza: solo dopo un'invocazione riuscita e sana, mai al posto dell'esito.
const URL_PRESENZA = "https://presenza.test/ping/segreto-sintetico-del-test";
const conPresenza = (risposta, rispostaPresenza = () => new Response("OK")) => {
  const chiamate = [];
  const fetchImpl = async (url, options) => {
    chiamate.push(String(url));
    if (String(url) === URL_PRESENZA) return rispostaPresenza(options);
    return risposta();
  };
  return { chiamate, fetchImpl };
};

test("dopo un giro riuscito e sano parte un solo segnale di presenza, e l'indirizzo non finisce nei log", async () => {
  const { chiamate, fetchImpl } = conPresenza(() => Response.json(payload()));
  const env = { ...ENV, VINEA_PRESENZA_URL: URL_PRESENZA };
  const { risultato, log } = await conLogCatturati({ env, fetchImpl });
  assert.equal(risultato.stato, "eseguito");
  assert.equal(risultato.presenza, "consegnato");
  assert.equal(chiamate.filter((url) => url === URL_PRESENZA).length, 1);
  assert.equal(chiamate.at(-1), URL_PRESENZA);
  assert.match(log, /presenza=consegnato/);
  assert.equal(log.includes("segreto-sintetico"), false);
});

test("un segnale di presenza fallito non rende fallito il giro riuscito", async () => {
  const { fetchImpl } = conPresenza(() => Response.json(payload()), () => {
    throw new Error("rete assente");
  });
  const env = { ...ENV, VINEA_PRESENZA_URL: URL_PRESENZA };
  const { risultato } = await conLogCatturati({ env, fetchImpl });
  assert.equal(risultato.stato, "eseguito");
  assert.equal(risultato.presenza, "non_consegnato");
});

test("nessun segnale di presenza se il giro fallisce, trova lavoro non sano o lo scheduler è spento", async () => {
  for (const rispostaFunzione of [
    () => new Response("no", { status: 502 }),
    () => Response.json(payload({ falliti: 1 })),
    () => Response.json(payload({ trattenuti_scaduti_oltre_24h: 2 })),
    () => Response.json(payload({ prelievi_incerti_aperti: 1 })),
  ]) {
    const { chiamate, fetchImpl } = conPresenza(rispostaFunzione);
    const env = { ...ENV, VINEA_PRESENZA_URL: URL_PRESENZA };
    await assert.rejects(conLogCatturati({ env, fetchImpl }));
    // Confronto per uguaglianza su ogni chiamata: nessuna è andata all'indirizzo del segnale.
    assert.equal(chiamate.filter((url) => url === URL_PRESENZA).length, 0);
  }
  const spento = conPresenza(vietaFetch);
  await conLogCatturati({
    env: { VINEA_PRESENZA_URL: URL_PRESENZA, PAYOUTS_SCHEDULER_ENABLED: "false" },
    fetchImpl: spento.fetchImpl,
  });
  assert.equal(spento.chiamate.length, 0);
});

test("senza VINEA_PRESENZA_URL il giro non fa richieste in più", async () => {
  const { chiamate, fetchImpl } = conPresenza(() => Response.json(payload()));
  const { risultato } = await conLogCatturati({ env: ENV, fetchImpl });
  assert.equal(risultato.presenza, "non_configurato");
  assert.equal(chiamate.length, 1);
});

// WI-EXECUTION-06, fase D: ciò che nessuna esecuzione chiude da sola non può sembrare sano.
const IRRISOLTI = [
  ["payout_incerti", /esito incerto/],
  ["payout_ordini_falliti", /Payout di ordini falliti/],
  ["payout_ordini_fermi", /Payout di ordini fermi/],
  ["payout_rimborsati_con_transfer", /Ordini rimborsati con Transfer/],
  ["payout_in_conflitto", /Payout di ordini in conflitto/],
  ["rimborsi_accessori_da_riconciliare", /Rimborsi Accessori da riconciliare/],
];

for (const [campo, messaggio] of IRRISOLTI) {
  test(`${campo} maggiore di zero rende rosso il giro, anche a pagamenti spenti, e zittisce il segnale`, async () => {
    const spenti = { payments_enabled: false, trasferiti: 0, gia_trasferiti: 0, auto_rilasciati: 0 };
    for (const base of [{}, spenti]) {
      const { chiamate, fetchImpl } = conPresenza(() => Response.json(payload({ ...base, [campo]: 1 })));
      const env = { ...ENV, VINEA_PRESENZA_URL: URL_PRESENZA };
      await assert.rejects(conLogCatturati({ env, fetchImpl }), messaggio);
      assert.equal(chiamate.filter((url) => url === URL_PRESENZA).length, 0);
    }
  });

  test(`${campo} a zero o assente resta sano; un valore non intero è un payload inatteso`, async () => {
    for (const extra of [{ [campo]: 0 }, {}]) {
      const { risultato } = await conLogCatturati({ env: ENV, fetchImpl: async () => Response.json(payload(extra)) });
      assert.equal(risultato.stato, "eseguito");
    }
    await assert.rejects(
      conLogCatturati({ env: ENV, fetchImpl: async () => Response.json(payload({ [campo]: "1" })) }),
      /Payload inatteso/,
    );
  });
}

// Un conflitto senza porta di chiusura resta per sempre: non deve nascondere ciò che arriva dopo.
test("più conteggi irrisolti compaiono tutti nello stesso errore", async () => {
  const fetchImpl = async () =>
    Response.json(payload({ payout_rimborsati_con_transfer: 1, payout_in_conflitto: 2, trattenuti_scaduti_oltre_24h: 3 }));
  await assert.rejects(conLogCatturati({ env: ENV, fetchImpl }), (errore) => {
    assert.match(errore.message, /Ordini rimborsati con Transfer riuscito: 1/);
    assert.match(errore.message, /Payout di ordini in conflitto da verificare: 2/);
    assert.match(errore.message, /3 ordini trattenuti oltre 24h/);
    return true;
  });
});
