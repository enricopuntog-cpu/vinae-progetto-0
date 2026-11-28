import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

// Fixture esclusivamente su uno stack effimero. Le credenziali non appaiono nel log.
const { E2E_SUPABASE_URL, E2E_ANON_KEY, E2E_SERVICE_KEY, WI018_FIXTURE_FILE } = process.env;
const endpoint = new URL(E2E_SUPABASE_URL);
assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname));
assert.ok(E2E_ANON_KEY && E2E_SERVICE_KEY && !endpoint.href.includes("pijnmcllmfgjmgsvtcej"));

function request(path, { method = "GET", token = E2E_ANON_KEY, body, mime, headers = {} } = {}) {
  return fetch(new URL(path, endpoint), {
    method, signal: AbortSignal.timeout(10_000),
    headers: {
      apikey: token === E2E_SERVICE_KEY ? E2E_SERVICE_KEY : E2E_ANON_KEY,
      Authorization: `Bearer ${token}`,
      "Content-Type": mime ?? "application/json",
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
const foto = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jGecAAAAASUVORK5CYII=", "base64");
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
  const riga = { id, percorsi: [] };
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
async function prenota({ id }, richiesta = randomUUID()) {
  const risposta = await ok(await rpc("prenota", {
    p_titolare: id, p_bucket: nomeBucket, p_partner: null, p_richiesta: richiesta, p_mime: mime,
  }), "prenotazione");
  return risposta.json();
}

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

  if (WI018_FIXTURE_FILE) {
    const storico = JSON.parse(readFileSync(WI018_FIXTURE_FILE, "utf8"));
    const percorso = "/storage/v1" + storico.signedPath;
    negato(await request(percorso, { method: "PUT", body: foto, mime }), "firma pubblica preesistente");
    negato(await pubblico(nomeBucket, storico.path), "oggetto rifiutato con firma anteriore");
    await ok(await pubblico(nomeBucket, storico.existing), "lettura oggetto preesistente");
    negato(await upload(nomeBucket, storico.existing, storico.jwt, "PUT"), "sostituzione oggetto preesistente");
    pass("firma anteriore al cutover respinta e media storico leggibile");
  }

  const richiesta = randomUUID();
  const payload = {
    p_titolare: proprietario.id, p_bucket: nomeBucket, p_partner: null, p_richiesta: richiesta, p_mime: mime,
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
  const firmata = await ok(await firma(bucketIngresso, ingresso, E2E_SERVICE_KEY), "firma privata server");
  const { url: percorsoFirmato } = await firmata.json();
  await ok(await request("/storage/v1" + percorsoFirmato, { method: "PUT", body: foto, mime }), "upload privato firmato");
  negato(await request("/storage/v1" + percorsoFirmato, {
    method: "PUT", body: foto, mime, headers: { "x-upsert": "true" },
  }), "riuso della firma con upsert");
  negato(await pubblico(bucketIngresso, ingresso), "lettura pubblica file privato");
  negato(await request(`/storage/v1/object/authenticated/${bucketIngresso}/${ingresso}`,
    { token: altro.jwt }), "lettura privata cross-user");
  negato(await request(`/storage/v1/object/sign/${bucketIngresso}/${ingresso}`, {
    method: "POST", token: proprietario.jwt, body: { expiresIn: 60 },
  }), "firma di download per il mittente");
  pass("ingresso firmato monouso e file privato inaccessibile dai client");

  const claim = (id) => rpc("inizia", { p_titolare: id, p_bucket: nomeBucket, p_percorso: key, p_usa_ingresso: true });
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

  const interrotto = await prenota(proprietario);
  assert.equal(interrotto.stato, "riservato");
  proprietario.percorsi.push(interrotto.percorso);
  assert.equal(await (await ok(await rpc("esito", {
    p_bucket: nomeBucket, p_percorso: interrotto.percorso,
  }), "rilascio interrotto")).json(), false);
  negato(await firma(bucketIngresso, `${nomeBucket}/${interrotto.percorso}`, E2E_SERVICE_KEY), "firma dopo rilascio");
  negato(await upload(nomeBucket, interrotto.percorso, E2E_SERVICE_KEY), "pubblicazione dopo rilascio");
  pass("rilascio di un upload interrotto");

  const primo = await prenota(proprietario);
  assert.equal(primo.stato, "riservato");
  proprietario.percorsi.push(primo.percorso);
  const ultimi = await Promise.all([prenota(proprietario), prenota(proprietario)]);
  for (const x of ultimi) if (x.percorso) proprietario.percorsi.push(x.percorso);
  assert.deepEqual(ultimi.map((x) => x.stato).sort(), ["occupato", "riservato"]);
  pass("due richieste competono per l'ultima prenotazione disponibile");
} finally {
  for (const { id, percorsi } of fixture) {
    for (const percorso of percorsi) {
      await ok(await rpc("esito", { p_bucket: nomeBucket, p_percorso: percorso }), "rilascio fixture");
    }
    const ingressi = percorsi.map((p) => nomeBucket + "/" + p);
    if (ingressi.length) {
      await ok(await request(`/storage/v1/object/${bucketIngresso}`, {
        method: "DELETE", token: E2E_SERVICE_KEY, body: { prefixes: ingressi },
      }), "pulizia ingressi");
      await ok(await rpc("chiude_ingresso", { p_percorsi: ingressi }), "chiusura ingressi");
      const cancellabili = await (await ok(await rpc("prepara_rimozione", {
        p_titolare: id, p_bucket: nomeBucket, p_percorsi: percorsi,
      }), "quota rimozione")).json();
      if (cancellabili.length) {
        await ok(await request(`/storage/v1/object/${nomeBucket}`, {
          method: "DELETE", token: E2E_SERVICE_KEY, body: { prefixes: cancellabili },
        }), "pulizia oggetti");
        await ok(await rpc("chiude_rimozione", { p_bucket: nomeBucket, p_percorsi: cancellabili }), "chiusura rimozione");
      }
    }
    await ok(await request(`/auth/v1/admin/users/${id}`, { method: "DELETE", token: E2E_SERVICE_KEY }), "pulizia Auth");
  }
}

console.log(`WI-018 HTTP Storage: ${prove}/${WI018_FIXTURE_FILE ? 8 : 7}`);

