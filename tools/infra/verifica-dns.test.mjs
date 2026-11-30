import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { confronta, eRecordDelSito, leggiZona } from "./verifica-dns.mjs";

const zona = leggiZona(readFileSync(new URL("./vineawineclub.com.zone", import.meta.url), "utf8"));
const posta = zona.filter((r) => !eRecordDelSito(r));

/** Risponde come una zona identica a quella versionata, con eventuali sostituzioni per `nome|tipo`. */
const server = (sostituzioni = {}) => async (nome, tipo) =>
  sostituzioni[`${nome}|${tipo}`] ?? zona.filter((r) => r.nome === nome && r.tipo === tipo).map((r) => r.valore);

const differenze = async (sostituzioni) =>
  (await confronta(posta, server(sostituzioni))).filter((e) => !e.ok).map((e) => `${e.nome}|${e.tipo}|${e.valore}`);

test("la zona versionata contiene posta Microsoft 365, Resend e pagina di stato", () => {
  const nomi = new Set(zona.map((r) => `${r.nome}|${r.tipo}`));
  for (const atteso of [
    "vineawineclub.com|MX", "vineawineclub.com|TXT", "autodiscover.vineawineclub.com|CNAME",
    "selector1._domainkey.vineawineclub.com|CNAME", "selector2._domainkey.vineawineclub.com|CNAME",
    "_dmarc.vineawineclub.com|TXT", "send.vineawineclub.com|CNAME", "rsend.vineawineclub.com|CNAME",
    "resend._domainkey.vineawineclub.com|TXT", "status.vineawineclub.com|CNAME",
  ]) assert.ok(nomi.has(atteso), atteso);
});

test("i soli record che il cutover può cambiare sono apice e www", () => {
  assert.deepEqual(zona.filter(eRecordDelSito).map((r) => r.nome), ["vineawineclub.com", "www.vineawineclub.com"]);
});

test("una zona identica non produce differenze", async () => {
  assert.deepEqual(await differenze({}), []);
});

test("un record di posta mancante si vede", async () => {
  assert.deepEqual(await differenze({ "selector2._domainkey.vineawineclub.com|CNAME": [] }), [
    "selector2._domainkey.vineawineclub.com|CNAME|selector2-vineawineclub-com._domainkey.vineawineclub.d-v1.dkim.mail.microsoft",
  ]);
});

test("un MX in più è una differenza anche se quello giusto c'è ancora", async () => {
  const esito = await differenze({
    "vineawineclub.com|MX": ["0 vineawineclub-com.mail.protection.outlook.com", "10 estraneo.example"],
  });
  assert.deepEqual(esito, ["vineawineclub.com|MX|esattamente 1"]);
});

test("un secondo SPF all'apice è una differenza", async () => {
  const txt = zona.filter((r) => r.nome === "vineawineclub.com" && r.tipo === "TXT").map((r) => r.valore);
  assert.deepEqual(await differenze({ "vineawineclub.com|TXT": [...txt, "v=spf1 -all"] }), [
    "vineawineclub.com|TXT|un solo SPF",
  ]);
});

test("un record di zona di forma ignota ferma la lettura", () => {
  assert.throws(() => leggiZona("@ A 192.0.2.1"), /non riconosciuta/);
});
