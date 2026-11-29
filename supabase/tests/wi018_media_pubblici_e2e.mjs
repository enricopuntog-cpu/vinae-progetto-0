import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { crc32 } from "node:zlib";

// Fixture esclusivamente su uno stack effimero. Le credenziali non appaiono nel log.
const { E2E_SUPABASE_URL, E2E_ANON_KEY, E2E_SERVICE_KEY, WI018_FIXTURE_FILE, E2E_DB_URL, WI018_PSQL_CONTAINER } = process.env;
const endpoint = new URL(E2E_SUPABASE_URL);
assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname));
assert.ok(E2E_ANON_KEY && E2E_SERVICE_KEY && !endpoint.href.includes("pijnmcllmfgjmgsvtcej"));

function request(path, { method = "GET", token = E2E_ANON_KEY, body, mime, headers = {} } = {}) {
  return fetch(new URL(path, endpoint), {
    method, signal: AbortSignal.timeout(10_000),
    headers: {
      apikey: token === E2E_SERVICE_KEY ? E2E_SERVICE_KEY : E2E_ANON_KEY,
      Authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { "Content-Type": mime ?? "application/json" }),
      ...headers,
    },
    body: body === undefined || mime ? body : JSON.stringify(body),
  });
}

async function ok(response, label) {
  assert.ok(response.ok, `${label}: HTTP ${response.status}`);
  return response;
}
function negato(response, label) {
  assert.ok([400, 401, 403, 404].includes(response.status), `${label}: HTTP ${response.status}`);
}
const rpc = (name, body, token = E2E_SERVICE_KEY) =>
  request(`/rest/v1/rpc/media_pubblici_${name}`, { method: "POST", body, token });
const foto = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVQImWPo1DDr1DBjgFAAGp4DnSlYQw4AAAAASUVORK5CYII=", "base64");
const fotoWebp = Buffer.from("UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA=", "base64");
const nomeBucket = "annunci";
const bucketIngresso = "media-pubblici-ingresso";
const mime = "image/png";
const marker = randomUUID().slice(0, 8);
const fixture = [];
let prove = 0;
const pass = (label) => { prove += 1; console.log(`PASS ${label}`); };

async function utente(nome) {
  const email = `wi018-${nome}-${marker}@e2e-12g.test`;
  const password = randomUUID();
  const creazione = await ok(await request("/auth/v1/admin/users", {
    method: "POST", token: E2E_SERVICE_KEY,
    body: { email, password, email_confirm: true, user_metadata: { username: `wi018-${nome}-${marker}`, dob: "1980-01-01" } },
  }), "fixture Auth");
  const { id } = await creazione.json();
  const riga = { id, email, percorsi: [] };
  fixture.push(riga);
  const login = await ok(await request("/auth/v1/token?grant_type=password", {
    method: "POST", body: { email, password },
  }), "login fixture");
  riga.jwt = (await login.json()).access_token;
  return riga;
}

function upload(bucket, key, token, method = "POST", headers) {
  return request(`/storage/v1/object/${bucket}/${key}`, { method, token, body: foto, mime, headers });
}
function firma(bucket, key, token) {
  return request(`/storage/v1/object/upload/sign/${bucket}/${key}`, { method: "POST", token, body: {} });
}
function pubblico(bucket, key) {
  return request(`/storage/v1/object/public/${bucket}/${key}`);
}
async function prenota({ id }, richiesta = randomUUID(), ricezione = false) {
  const risposta = await ok(await rpc("prenota", {
    p_titolare: id, p_bucket: nomeBucket, p_partner: null, p_richiesta: richiesta, p_mime: mime,
    p_ricezione: ricezione,
  }), "prenotazione");
  return risposta.json();
}

function sql(testo) {
  const db = new URL(E2E_DB_URL);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(db.hostname) && !db.href.includes("pijnmcllmfgjmgsvtcej"));
  const argomenti = ["-XqAt", "-v", "ON_ERROR_STOP=1"];
  if (WI018_PSQL_CONTAINER) {
    assert.match(WI018_PSQL_CONTAINER, /^supabase_db_wi018_[a-z0-9_]+$/);
    return execFileSync("docker", ["exec", "-i", WI018_PSQL_CONTAINER, "psql", "-U", "postgres", ...argomenti], {
      input: testo, encoding: "utf8",
    }).trim();
  }
  return execFileSync("psql", [db.href, ...argomenti], { input: testo, encoding: "utf8" }).trim();
}

function uuid(valore) {
  assert.ok(typeof valore === "string" && /^[a-f0-9-]{36}$/.test(valore), "identificatore fixture non valido");
  return valore;
}

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

function identitaOggetto(bucket, key) {
  assert.ok([nomeBucket, "partner-vetrine"].includes(bucket) && /^[a-f0-9/-]+\.(png|webp)$/.test(key));
  return sql(`select id::text || ':' || version from storage.objects where bucket_id='${bucket}' and name='${key}';`);
}

function firmaValida(url, bucket, key) {
  assert.ok(typeof url === "string" && url.startsWith(`/object/upload/sign/${bucket}/${key}?`),
    "percorso firma fixture non valido");
  const token = new URL(url, endpoint).searchParams.get("token");
  const segmenti = token?.split(".");
  assert.ok(segmenti?.length === 3, "formato firma fixture non valido");
  const { exp } = JSON.parse(Buffer.from(segmenti[1], "base64url").toString());
  assert.ok(Number.isFinite(exp) && exp > Date.now() / 1000 + 30, "validità residua firma fixture insufficiente");
}

async function firmaDue(bucket, chiave, jwt) {
  const risposta = await ok(await firma(bucket, chiave, jwt), "emissione capacità Storage");
  const { url } = await risposta.json();
  firmaValida(url, bucket, chiave);
  return url;
}

function uploadFirmato(url, file, tipo) {
  return request("/storage/v1" + url, { method: "PUT", body: file, mime: tipo });
}

async function diniegoCausale(risposta, motivi, label) {
  assert.ok(!risposta.ok && risposta.status < 500, `${label}: HTTP ${risposta.status}`);
  const corpo = await risposta.json();
  assert.ok(motivi.some((motivo) => [corpo.message, corpo.error].includes(motivo)),
    `${label}: diagnosi della guardia assente`);
}

async function preparaCutover() {
  const proprietario = await utente("cutover");
  const admin = await utente("admin-cutover");
  const adminId = uuid(admin.id);
  sql(`insert into public.user_roles (user_id, role) values ('${adminId}', 'admin') on conflict do nothing;`);
  const invito = await ok(await request("/rest/v1/rpc/partner_admin_invito_crea", {
    method: "POST", token: admin.jwt, body: { p_email: proprietario.email },
  }), "invito Partner per la fixture");
  const { token: invitoToken } = await invito.json();
  assert.ok(typeof invitoToken === "string" && invitoToken.length > 0, "invito fixture mancante");
  const accettato = await ok(await request("/rest/v1/rpc/partner_invito_accetta", {
    method: "POST", token: proprietario.jwt, body: { p_token: invitoToken },
  }), "accettazione invito fixture");
  const partnerId = uuid(await accettato.json());

  const storico = [];
  for (const bucket of [nomeBucket, "partner-vetrine"]) {
    const partner = bucket === "partner-vetrine";
    const cartella = partner ? `${proprietario.id}/${partnerId}` : proprietario.id;
    const estensione = partner ? "webp" : "png";
    const file = partner ? fotoWebp : foto;
    const tipo = partner ? "image/webp" : mime;
    const percorso = `${cartella}/${randomUUID()}.${estensione}`;
    const esistente = `${cartella}/${randomUUID()}.${estensione}`;

    const urlPositivo = await firmaDue(bucket, esistente, proprietario.jwt);
    const url = await firmaDue(bucket, percorso, proprietario.jwt);
    await ok(await uploadFirmato(urlPositivo, file, tipo), "controllo positivo firma prima del cutover");
    const precedente = await ok(await pubblico(bucket, esistente), "pubblicazione effettiva del controllo positivo");
    assert.equal(hash(Buffer.from(await precedente.arrayBuffer())), hash(file));
    const identita = identitaOggetto(bucket, esistente);
    assert.ok(identita.includes(":") && identita.split(":").every(Boolean), "versione del controllo positivo mancante");
    storico.push({ bucket, percorso, esistente, url, identita });
    console.log(`PASS firma spendibile e oggetto leggibile prima del cutover: ${bucket}`);
  }
  writeFileSync(WI018_FIXTURE_FILE, JSON.stringify({ id: proprietario.id, partnerId, storico }), { mode: 0o600 });
}

async function verificaCutover() {
  const { id, partnerId, storico } = JSON.parse(readFileSync(WI018_FIXTURE_FILE, "utf8"));
  uuid(id);
  uuid(partnerId);
  assert.ok(Array.isArray(storico) && storico.length === 2);
  assert.deepEqual(storico.map((riga) => riga.bucket), [nomeBucket, "partner-vetrine"]);
  for (const { bucket, percorso, esistente, url, identita } of storico) {
    firmaValida(url, bucket, percorso);
    const partner = bucket === "partner-vetrine";
    const file = partner ? fotoWebp : foto;
    const tipo = partner ? "image/webp" : mime;
    const diversa = Buffer.from(partner
      ? "UklGRjoAAABXRUJQVlA4IC4AAADQAQCdASoDAAIAAUAmJaACdLoB+AADsAD+71Ev/iGej1Ml3/00jxpHjSPlNAAA"
      : "iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEElEQVQImWMQqZ4JQQxwFgBCVgbxsUgqkQAAAABJRU5ErkJggg==",
    "base64");
    assert.notEqual(hash(diversa), hash(file));
    await diniegoCausale(await uploadFirmato(url, file, tipo), ["Pubblicazione senza validazione."], "firma pre-cutover");
    negato(await pubblico(bucket, percorso), "lettura pubblica dopo il rifiuto");
    assert.equal(identitaOggetto(bucket, percorso), "", "metadato pubblico inatteso");

    await diniegoCausale(await request(`/storage/v1/object/${bucket}/${esistente}`, {
      method: "PUT", token: E2E_SERVICE_KEY, body: diversa, mime: tipo,
    }), ["Versione del media immutabile.", "Pubblicazione senza validazione."], "sostituzione storica");
    const dopo = await ok(await pubblico(bucket, esistente), "lettura storica dopo il cutover");
    assert.equal(hash(Buffer.from(await dopo.arrayBuffer())), hash(file));
    assert.equal(identitaOggetto(bucket, esistente), identita);

    const prenotazione = await (await ok(await rpc("prenota", {
      p_titolare: id, p_bucket: bucket, p_partner: partner ? partnerId : null,
      p_richiesta: randomUUID(), p_mime: tipo,
    }), "ammissione server post-cutover")).json();
    assert.equal(prenotazione.stato, "riservato");
    const key = prenotazione.percorso;
    assert.equal((await (await ok(await rpc("inizia", {
      p_titolare: id, p_bucket: bucket, p_percorso: key, p_usa_ingresso: false,
    }), "lease server post-cutover")).json()).stato, "in_validazione");
    assert.equal(await (await ok(await rpc("valida", {
      p_bucket: bucket, p_percorso: key, p_byte: diversa.length,
    }), "validazione server post-cutover")).json(), true);
    await ok(await request(`/storage/v1/object/${bucket}/${key}`, {
      method: "POST", token: E2E_SERVICE_KEY, body: diversa, mime: tipo,
    }), "percorso autorizzato post-cutover");
    const pubblicata = await ok(await pubblico(bucket, key), "lettura autorizzata post-cutover");
    assert.equal(hash(Buffer.from(await pubblicata.arrayBuffer())), hash(diversa));
    assert.equal(await (await ok(await rpc("esito", {
      p_bucket: bucket, p_percorso: key,
    }), "manifest post-cutover")).json(), true);
    pass(`diniego attribuito alla guardia, integrità storica, pubblicazione server: ${bucket}`);
  }
  assert.equal(prove, 2);
  console.log("WI-018 firme pre-cutover: 2/2");
}

async function verificaRoute() {
  const app = new URL(process.env.WI018_APP_URL);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(app.hostname));
  const { id, partnerId } = JSON.parse(readFileSync(WI018_FIXTURE_FILE, "utf8"));
  const risposta = await ok(await request(`/auth/v1/admin/users/${uuid(id)}`, {
    token: E2E_SERVICE_KEY,
  }), "lettura identità sintetica");
  const { email } = await risposta.json();
  assert.ok(typeof email === "string" && /^wi018-cutover-[a-f0-9]+@e2e-12g\.test$/.test(email));
  const link = await ok(await request("/auth/v1/admin/generate_link", {
    method: "POST", token: E2E_SERVICE_KEY, body: { type: "magiclink", email },
  }), "token Auth sintetico senza invio email");
  const { hashed_token: tokenHash } = await link.json();
  assert.ok(typeof tokenHash === "string" && tokenHash.length > 0, "hash Auth sintetico mancante");
  const requireFrontend = createRequire(new URL("../../frontend-next/package.json", import.meta.url));
  const { createServerClient } = requireFrontend("@supabase/ssr");
  const cookies = new Map();
  const browser = createServerClient(endpoint.href, E2E_ANON_KEY, {
    cookies: {
      getAll: () => Array.from(cookies, ([name, value]) => ({ name, value })),
      setAll: (valori) => { for (const { name, value } of valori) cookies.set(name, value); },
    },
  });
  const sessione = await browser.auth.verifyOtp({ token_hash: tokenHash, type: "magiclink" });
  assert.ok(!sessione.error && cookies.size > 0, "sessione SSR fixture mancante");
  const cookie = Array.from(cookies, ([name, value]) => `${name}=${value}`).join("; ");

  function invia(bucket, richiesta, file, contentType, extra = {}) {
    const query = new URLSearchParams({ bucket, richiesta });
    if (bucket === "partner-vetrine") query.set("partner", uuid(partnerId));
    return fetch(new URL(`/api/media-pubblici?${query}`, app), {
      method: "POST", body: file, signal: AbortSignal.timeout(45_000),
      headers: { cookie, origin: app.origin, "sec-fetch-site": "same-origin", "content-type": contentType, ...extra },
    });
  }

  // File validi con overhead di metadati, alle soglie esatte del trasporto.
  // Il decoder conserva i pixel e scarta i metadati all'uscita.
  const testoPng = Buffer.alloc(4 * 1024 * 1024 - foto.length - 12, 0x61);
  testoPng.write("Comment\0");
  const chunkPng = Buffer.alloc(12);
  chunkPng.writeUInt32BE(testoPng.length);
  chunkPng.write("tEXt", 4);
  chunkPng.writeUInt32BE(crc32(Buffer.concat([chunkPng.subarray(4, 8), testoPng])), 8);
  const pngLimite = Buffer.concat([foto.subarray(0, -12), chunkPng.subarray(0, 8), testoPng,
    chunkPng.subarray(8), foto.subarray(-12)]);
  const webpLimite = Buffer.alloc(2 * 1024 * 1024);
  // JUNK è un chunk accessorio RIFF, privo di dati immagine.
  const webp = Buffer.from(fotoWebp);
  webp.copy(webpLimite);
  webpLimite.writeUInt32LE(webpLimite.length - 8, 4);
  webpLimite.write("JUNK", webp.length);
  webpLimite.writeUInt32LE(webpLimite.length - webp.length - 8, webp.length + 4);

  for (const bucket of [nomeBucket, "partner-vetrine"]) {
    const idRichiesta = randomUUID();
    const [file, tipo] = bucket === nomeBucket ? [pngLimite, mime] : [webpLimite, "image/webp"];
    const esito = await (await ok(await invia(bucket, idRichiesta, file, tipo), "Route Handler upload")).json();
    assert.ok(esito.ok && typeof esito.data === "string", "pubblicazione Route Handler mancante");
    const identita = identitaOggetto(bucket, esito.data);
    assert.ok(identita.includes(":"));
    const servita = await ok(await pubblico(bucket, esito.data), "lettura media della Route Handler");
    const filePubblicato = Buffer.from(await servita.arrayBuffer());
    assert.ok(filePubblicato.length > 0 && filePubblicato.length < file.length);
    const replay = await (await ok(await invia(bucket, idRichiesta, file, tipo), "replay Route Handler")).json();
    assert.equal(replay.data, esito.data);
    assert.equal(identitaOggetto(bucket, esito.data), identita);
    pass(`Route Handler al limite di trasporto, ricodifica e replay: ${bucket}`);
  }

  const richiesta = randomUUID();
  assert.equal((await invia(nomeBucket, richiesta, foto, mime, { origin: "https://esempio.test" })).status, 403);
  assert.equal((await invia(nomeBucket, richiesta, foto, mime, { cookie: "" })).status, 401);
  assert.equal((await invia(nomeBucket, richiesta, Buffer.alloc(4 * 1024 * 1024 + 1), mime)).status, 413);
  assert.equal((await invia(nomeBucket, richiesta, Buffer.from("non-immagine"), mime)).status, 422);
  const residuo = sql(`select count(*) from private.media_pubblici_upload where richiesta='${richiesta}';`);
  assert.equal(residuo, "0");
  pass("CSRF, autenticazione, dimensione e formato negati senza residui");
  assert.equal(prove, 3);
  console.log("WI-018 Route Handler locale: 3/3");

  if (process.env.WI018_CHROME_SMOKE === "1") {
    const { chromium, devices } = requireFrontend("playwright");
    const chrome = await chromium.launch({ channel: "chrome" });
    try {
      for (const dispositivo of ["Desktop Chrome", "Pixel 5"]) {
        const contesto = await chrome.newContext(devices[dispositivo]);
        try {
          await contesto.addCookies(Array.from(cookies, ([name, value]) => ({ name, value, url: app.origin })));
          const pagina = await contesto.newPage();
          await pagina.goto(new URL("/api/health", app).href);
          const esito = await pagina.evaluate(async ({ idRichiesta, base64 }) => {
            const file = Uint8Array.from(atob(base64), (byte) => byte.charCodeAt(0));
            const risposta = await fetch(`/api/media-pubblici?bucket=annunci&richiesta=${idRichiesta}`, {
              method: "POST", body: file, headers: { "Content-Type": "image/png" }, mode: "same-origin",
            });
            return { status: risposta.status, ok: (await risposta.json()).ok === true };
          }, { idRichiesta: randomUUID(), base64: foto.toString("base64") });
          assert.deepEqual(esito, { status: 200, ok: true });
          console.log(`PASS sessione browser e POST same-origin: ${dispositivo}`);
        } finally {
          await contesto.close();
        }
      }
    } finally {
      await chrome.close();
    }
    console.log("WI-018 Chrome locale desktop e mobile emulato: 2/2");
  }
}

async function verificaCorrente() {
  try {
    const proprietario = await utente("a");
    const altro = await utente("b");
    const vecchio = `${proprietario.id}/${randomUUID()}.png`;
    negato(await upload(nomeBucket, vecchio, proprietario.jwt), "scrittura pubblica da client precedenti");
    negato(await firma(nomeBucket, vecchio, proprietario.jwt), "nuova firma pubblica");
    negato(await upload("partner-vetrine", vecchio, proprietario.jwt), "scrittura diretta Partner");
    negato(await upload(bucketIngresso, `${nomeBucket}/${vecchio}`, proprietario.jwt), "ingresso senza firma");
    negato(await pubblico(nomeBucket, vecchio), "lettura dopo rifiuto");
    pass("ingressi diretti e nuove firme pubbliche chiusi");

    const richiesta = randomUUID();
    const payload = {
      p_titolare: proprietario.id, p_bucket: nomeBucket, p_partner: null, p_richiesta: richiesta, p_mime: mime,
      p_ricezione: false,
    };
    negato(await rpc("prenota", payload, proprietario.jwt), "RPC di servizio da authenticated");
    negato(await rpc("prenota", payload, E2E_ANON_KEY), "RPC di servizio da anon");
    const prenotazione = await prenota(proprietario, richiesta);
    assert.equal(prenotazione.stato, "riservato");
    const key = prenotazione.percorso;
    const ingresso = `${nomeBucket}/${key}`;
    proprietario.percorsi.push(key);
    negato(await upload(nomeBucket, key, E2E_SERVICE_KEY), "pubblicazione prima della validazione");
    negato(await pubblico(nomeBucket, key), "prenotazione senza oggetto pubblico");
    pass("prenotazione e privilegi RPC");

    negato(await firma(bucketIngresso, ingresso, proprietario.jwt), "firma privata da utente");
    negato(await firma(bucketIngresso, ingresso, E2E_SERVICE_KEY), "firma privata server dismessa");
    negato(await upload(bucketIngresso, ingresso, E2E_SERVICE_KEY), "scrittura privata server dismessa");
    negato(await pubblico(bucketIngresso, ingresso), "ingresso dismesso non leggibile");
    negato(await request(`/storage/v1/object/authenticated/${bucketIngresso}/${ingresso}`,
      { token: altro.jwt }), "ingresso non accessibile cross-user");
    negato(await request(`/storage/v1/object/sign/${bucketIngresso}/${ingresso}`, {
      method: "POST", token: proprietario.jwt, body: { expiresIn: 60 },
    }), "firma di download non disponibile");
    assert.equal((await rpc("prenota", { ...payload, p_ricezione: true })).ok, false);
    assert.equal((await rpc("inizia", {
      p_titolare: proprietario.id, p_bucket: nomeBucket, p_percorso: key, p_usa_ingresso: true,
    })).ok, false);
    pass("porte di ingresso dismesse per client e server");

    const claim = (id) => rpc("inizia", { p_titolare: id, p_bucket: nomeBucket, p_percorso: key, p_usa_ingresso: false });
    assert.equal((await (await ok(await claim(altro.id), "claim cross-user")).json()).stato, "scaduto");
    const claims = await Promise.all([claim(proprietario.id), claim(proprietario.id)]);
    const stati = await Promise.all(claims.map(async (r) => (await (await ok(r, "claim concorrente")).json()).stato));
    assert.deepEqual(stati.sort(), ["in_validazione", "occupato"]);
    negato(await pubblico(nomeBucket, key), "claim senza oggetto pubblico");
    pass("claim concorrenti e ownership");

    // Simuliamo il passo riservato al server che ha ricodificato la fixture.
    const validazione = { p_bucket: nomeBucket, p_percorso: key, p_byte: foto.length };
    negato(await rpc("valida", validazione, proprietario.jwt), "validazione dichiarata dal client");
    assert.equal(await (await ok(await rpc("valida", validazione), "validazione server")).json(), true);
    await ok(await upload(nomeBucket, key, E2E_SERVICE_KEY), "pubblicazione server");
    const esito = await ok(await rpc("esito", { p_bucket: nomeBucket, p_percorso: key }), "replay esito");
    assert.equal(await esito.json(), true);
    assert.deepEqual(await prenota(proprietario, richiesta), { stato: "pubblicato", percorso: key });
    const lettura = await ok(await pubblico(nomeBucket, key), "lettura pubblica media validato");
    assert.deepEqual(Buffer.from(await lettura.arrayBuffer()), foto);
    negato(await upload(nomeBucket, key, proprietario.jwt, "PUT"), "sostituzione client");
    negato(await upload(nomeBucket, key, E2E_SERVICE_KEY, "POST", { "x-upsert": "true" }), "sostituzione versione pubblicata");
    pass("pubblicazione, bytes, replay e immutabilità");

    const interrotto = await prenota(proprietario, randomUUID(), false);
    assert.equal(interrotto.stato, "riservato");
    proprietario.percorsi.push(interrotto.percorso);
    assert.equal(await (await ok(await rpc("esito", {
      p_bucket: nomeBucket, p_percorso: interrotto.percorso,
    }), "rilascio interrotto")).json(), false);
    negato(await firma(bucketIngresso, `${nomeBucket}/${interrotto.percorso}`, E2E_SERVICE_KEY), "firma dopo rilascio");
    negato(await upload(nomeBucket, interrotto.percorso, E2E_SERVICE_KEY), "pubblicazione dopo rilascio");
    pass("rilascio di un upload interrotto");

    const primo = await prenota(proprietario, randomUUID(), false);
    assert.equal(primo.stato, "riservato");
    proprietario.percorsi.push(primo.percorso);
    const ultimi = await Promise.all([
      prenota(proprietario, randomUUID(), false), prenota(proprietario, randomUUID(), false),
    ]);
    for (const x of ultimi) if (x.percorso) proprietario.percorsi.push(x.percorso);
    assert.deepEqual(ultimi.map((x) => x.stato).sort(), ["occupato", "riservato"]);
    pass("due richieste competono per l'ultima prenotazione disponibile");

    // Il server dell'app chiama le porte dei media da un solo indirizzo: oltre
    // le 60 richieste al minuto dell'hook PostgREST devono continuare a passare.
    // Le griglie SQL non attraversano PostgREST, quindi la prova sta qui.
    for (let i = 0; i < 61; i += 1) {
      await ok(await rpc("esito", { p_bucket: nomeBucket, p_percorso: `${randomUUID()}/assente.png` }),
        `porta media del server, chiamata ${i + 1}`);
    }
    pass("le porte media del server non condividono il limite per indirizzo");
  } finally {
    for (const { id, percorsi } of fixture) {
      for (const percorso of percorsi) {
        await ok(await rpc("esito", { p_bucket: nomeBucket, p_percorso: percorso }), "rilascio fixture");
      }
      if (percorsi.length) {
        const cancellabili = await (await ok(await rpc("prepara_rimozione", {
          p_titolare: id, p_bucket: nomeBucket, p_percorsi: percorsi,
        }), "quota rimozione")).json();
        if (cancellabili.length) {
          for (const percorso of cancellabili) {
            await ok(await request(`/storage/v1/object/${nomeBucket}/${percorso}`, {
              method: "DELETE", token: E2E_SERVICE_KEY,
            }), "pulizia singola confermata");
          }
          await ok(await rpc("chiude_rimozione", { p_bucket: nomeBucket, p_percorsi: cancellabili }), "chiusura rimozione");
        }
      }
      await ok(await request(`/auth/v1/admin/users/${id}`, { method: "DELETE", token: E2E_SERVICE_KEY }), "pulizia Auth");
    }
  }

  assert.equal(prove, 8);
  console.log("WI-018 HTTP Storage corrente: 8/8");
}

const fase = process.argv[2];
if (["--prepara-cutover", "--verifica-cutover", "--verifica-route"].includes(fase)) {
  assert.ok(WI018_FIXTURE_FILE, "Fixture pre-cutover obbligatoria");
  if (fase === "--prepara-cutover") await preparaCutover();
  else if (fase === "--verifica-cutover") await verificaCutover();
  else await verificaRoute();
} else {
  assert.equal(fase, undefined, "Fase Storage non riconosciuta");
  await verificaCorrente();
}
