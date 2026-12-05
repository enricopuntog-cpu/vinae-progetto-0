// Issue #322 — segnale di presenza verso un controllo di mancata esecuzione esterno. Nessuna rete: fetch finta.
import test from "node:test";
import assert from "node:assert/strict";
import { presenzaSeVerde, segnalaPresenza } from "../lib/presenza.mjs";

const URL_SINTETICA = "https://presenza.test/ping/segreto-sintetico-del-test";

const registra = (risposta = () => new Response("OK", { status: 200 })) => {
  const chiamate = [];
  const fetchImpl = async (url, opzioni) => {
    chiamate.push({ url: String(url), opzioni });
    return risposta();
  };
  return { chiamate, fetchImpl };
};

test("senza indirizzo non parte nessuna richiesta", async () => {
  const { chiamate, fetchImpl } = registra();
  assert.equal(await segnalaPresenza({ env: {}, fetchImpl }), "non_configurato");
  assert.equal(await segnalaPresenza({ env: { VINEA_PRESENZA_URL: "  " }, fetchImpl }), "non_configurato");
  assert.equal(chiamate.length, 0);
});

test("indirizzo non https, con credenziali o illeggibile: rifiutato senza richiesta", async () => {
  const { chiamate, fetchImpl } = registra();
  for (const cattivo of ["http://presenza.test/ping", "non-un-indirizzo", "https://utente:parola@presenza.test/p", "ftp://presenza.test/p"]) {
    assert.equal(await segnalaPresenza({ env: { VINEA_PRESENZA_URL: cattivo }, fetchImpl }), "rifiutato", cattivo);
  }
  assert.equal(chiamate.length, 0);
});

test("il segnale è una GET senza corpo né intestazioni, con scadenza e senza seguire reindirizzamenti", async () => {
  const { chiamate, fetchImpl } = registra();
  assert.equal(await segnalaPresenza({ env: { VINEA_PRESENZA_URL: URL_SINTETICA }, fetchImpl }), "consegnato");
  assert.equal(chiamate.length, 1);
  const [{ url, opzioni }] = chiamate;
  assert.equal(url, URL_SINTETICA);
  assert.equal(opzioni.method, "GET");
  assert.equal(opzioni.body, undefined);
  assert.equal(opzioni.headers, undefined);
  assert.equal(opzioni.redirect, "error");
  assert.ok(opzioni.signal instanceof AbortSignal);
});

test("risposta non riuscita o errore di rete: non consegnato, e l'indirizzo non esce da nessuna parte", async () => {
  const righe = [];
  const originali = { log: console.log, error: console.error, warn: console.warn };
  console.log = console.error = console.warn = (...a) => righe.push(a.join(" "));
  try {
    const rifiuto = registra(() => new Response("no", { status: 500 }));
    assert.equal(await segnalaPresenza({ env: { VINEA_PRESENZA_URL: URL_SINTETICA }, fetchImpl: rifiuto.fetchImpl }), "non_consegnato");
    const guasto = async () => { throw new Error(`connessione a ${URL_SINTETICA} fallita`); };
    assert.equal(await segnalaPresenza({ env: { VINEA_PRESENZA_URL: URL_SINTETICA }, fetchImpl: guasto }), "non_consegnato");
  } finally {
    Object.assign(console, originali);
  }
  assert.equal(righe.join("\n").includes("segreto-sintetico"), false);
});

test("si segnala la presenza solo a esito verde", async () => {
  const { chiamate, fetchImpl } = registra();
  const env = { VINEA_PRESENZA_URL: URL_SINTETICA };
  assert.equal(await presenzaSeVerde(false, { env, fetchImpl }), "non_dovuta");
  assert.equal(chiamate.length, 0);
  assert.equal(await presenzaSeVerde(true, { env, fetchImpl }), "consegnato");
  assert.equal(chiamate.length, 1);
});
