import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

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
const foto = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jGecAAAAASUVORK5CYII=", "base64");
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
async function prenota({ id }, richiesta = randomUUID(), ricezione = true) {
  const risposta = await ok(await rpc("prenota", {
    p_titolare: id, p_bucket: nomeBucket, p_partner: null, p_richiesta: richiesta, p_mime: mime,
    p_ricezione: ricezione,
  }), "prenotazione");
  return risposta.json();
}

async function preparaCutover() {
  const proprietario = await utente("cutover");
  const storico = [];
  for (const bucket of [nomeBucket, "partner-vetrine"]) {
    const partner = bucket === "partner-vetrine";
    const cartella = partner ? `${proprietario.id}/${randomUUID()}` : proprietario.id;
    const estensione = partner ? "webp" : "png";
    const percorso = `${cartella}/${randomUUID()}.${estensione}`;
    const esistente = `${cartella}/${randomUUID()}.${estensione}`;
    const token = partner ? E2E_SERVICE_KEY : proprietario.jwt;
    const risposta = await ok(await firma(bucket, percorso, token), "firma Storage prima del cutover");
    const { url } = await risposta.json();
    assert.ok(typeof url === "string" && url.startsWith("/object/upload/sign/"));
    await ok(await request(`/storage/v1/object/${bucket}/${esistente}`, {
      method: "POST", token: E2E_SERVICE_KEY, body: partner ? fotoWebp : foto,
      mime: partner ? "image/webp" : mime,
    }), "creazione media storico");
    storico.push({ bucket, percorso, esistente, url });
  }
  writeFileSync(WI018_FIXTURE_FILE, JSON.stringify({
    id: proprietario.id, jwt: proprietario.jwt, storico,
  }), { mode: 0o600 });
}

async function verificaCutover() {
  const { id, jwt, storico } = JSON.parse(readFileSync(WI018_FIXTURE_FILE, "utf8"));
  assert.ok(Array.isArray(storico) && storico.length === 2);
  assert.deepEqual(storico.map((riga) => riga.bucket), [nomeBucket, "partner-vetrine"]);
  for (const { bucket, percorso, esistente, url } of storico) {
    assert.ok(typeof url === "string" && url.startsWith(`/object/upload/sign/${bucket}/${percorso}?`));
    const partner = bucket === "partner-vetrine";
    const file = partner ? fotoWebp : foto;
    const tipo = partner ? "image/webp" : mime;
    negato(await request("/storage/v1" + url, { method: "PUT", body: file, mime: tipo }),
      "firma pre-cutover respinta");
    negato(await pubblico(bucket, percorso), "lettura pubblica dopo il rifiuto");
    const separatore = percorso.lastIndexOf("/");
    const nome = percorso.slice(separatore + 1);
    const elenco = await ok(await request(`/storage/v1/object/list/${bucket}`, {
      method: "POST", token: E2E_SERVICE_KEY,
      body: { prefix: percorso.slice(0, separatore), search: nome, limit: 10 },
    }), "verifica metadati dopo il rifiuto");
    assert.ok(!(await elenco.json()).some((riga) => riga.name === nome));
    const prima = await ok(await pubblico(bucket, esistente), "lettura media storico");
    assert.deepEqual(Buffer.from(await prima.arrayBuffer()), file);
    negato(await request(`/storage/v1/object/${bucket}/${esistente}`, {
      method: "PUT", token: jwt, body: file, mime: tipo,
    }), "sostituzione storica respinta");
    const dopo = await ok(await pubblico(bucket, esistente), "lettura dopo il rifiuto di sostituzione");
    assert.deepEqual(Buffer.from(await dopo.arrayBuffer()), file);
    pass(`firma precedente e lettura storica: ${bucket}`);
  }
  await ok(await request(`/auth/v1/admin/users/${id}`, { method: "DELETE", token: E2E_SERVICE_KEY }),
    "pulizia Auth del cutover");
  console.log("WI-018 firme pre-cutover: 2/2");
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
      p_ricezione: true,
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

    const recupero = randomUUID();
    assert.deepEqual(await (await ok(await rpc("recupera_ingressi", {
      p_recupero: recupero, p_titolare: proprietario.id, p_ingresso: ingresso,
    }), "claim recupero pubblicato")).json(), [ingresso]);
    await ok(await request(`/storage/v1/object/${bucketIngresso}/${ingresso}`, {
      method: "DELETE", token: E2E_SERVICE_KEY,
    }), "rimozione confermata ingresso");
    await ok(await rpc("chiude_ingresso", { p_recupero: recupero, p_rimossi: [ingresso] }), "liberazione quota ingresso");
    await ok(await rpc("chiude_ingresso", { p_recupero: recupero, p_rimossi: [ingresso] }), "replay chiusura ingresso");
    negato(await request("/storage/v1" + percorsoFirmato, { method: "PUT", body: foto, mime }),
      "la firma privata non riapre un ingresso rimosso");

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
  } finally {
    for (const { id, percorsi } of fixture) {
      for (const percorso of percorsi) {
        await ok(await rpc("esito", { p_bucket: nomeBucket, p_percorso: percorso }), "rilascio fixture");
      }
      if (percorsi.length) {
        const recupero = randomUUID();
        const daRimuovere = await (await ok(await rpc("recupera_ingressi", {
          p_recupero: recupero, p_titolare: id, p_ingresso: null,
        }), "claim ingressi fixture")).json();
        for (const ingresso of daRimuovere) {
          await ok(await request(`/storage/v1/object/${bucketIngresso}/${ingresso}`, {
            method: "DELETE", token: E2E_SERVICE_KEY,
          }), "pulizia ingresso");
        }
        await ok(await rpc("chiude_ingresso", { p_recupero: recupero, p_rimossi: daRimuovere }), "chiusura ingressi");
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

  assert.equal(prove, 7);
  console.log("WI-018 HTTP Storage corrente: 7/7");
}

const fase = process.argv[2];
if (fase === "--prepara-cutover" || fase === "--verifica-cutover") {
  assert.ok(WI018_FIXTURE_FILE, "Fixture pre-cutover obbligatoria");
  if (fase === "--prepara-cutover") await preparaCutover();
  else await verificaCutover();
} else {
  assert.equal(fase, undefined, "Fase Storage non riconosciuta");
  await verificaCorrente();
}

