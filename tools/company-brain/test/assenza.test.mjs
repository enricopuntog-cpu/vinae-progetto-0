// WI-EXECUTION-19 D — il contratto del controllo di assenza, simulato. Nessuna rete e nessun orologio reale.
import test from "node:test";
import assert from "node:assert/strict";
import { avvisiNelTempo, CONTROLLO_OSSERVATORE, STATI, statoControllo } from "../lib/assenza.mjs";
import { presenzaSeVerde } from "../lib/presenza.mjs";
import { valutaHeartbeat } from "../lib/osservatore.mjs";

const M = 60_000;
const T0 = Date.UTC(2026, 11, 10, 8, 0, 0);
const C = CONTROLLO_OSSERVATORE;

test("un controllo mai visto non è verde: in attesa", () => {
  assert.equal(statoControllo(C, [], T0).stato, STATI.attesa);
});

test("finestra: ok entro 30 minuti, tolleranza fino a 60, assente oltre", () => {
  assert.equal(statoControllo(C, [T0], T0 + 30 * M).stato, STATI.ok);
  assert.equal(statoControllo(C, [T0], T0 + 31 * M).stato, STATI.tolleranza);
  assert.equal(statoControllo(C, [T0], T0 + 60 * M).stato, STATI.tolleranza);
  assert.equal(statoControllo(C, [T0], T0 + 61 * M).stato, STATI.assente);
});

test("scheduler e osservatore entrambi fermi: nessun segnale, un solo avviso di assenza, nessun avviso ripetuto", () => {
  const avvisi = avvisiNelTempo(C, [T0], T0, T0 + 6 * 60 * M);
  assert.deepEqual(avvisi, [{ al: T0 + 61 * M, tipo: "assenza" }]);
});

test("il ritorno del segnale chiude l'episodio; una nuova assenza è un nuovo avviso", () => {
  const segnali = [T0, T0 + 200 * M];
  const avvisi = avvisiNelTempo(C, segnali, T0, T0 + 400 * M);
  assert.deepEqual(avvisi.map((a) => a.tipo), ["assenza", "ripresa", "assenza"]);
  assert.equal(avvisi[0].al, T0 + 61 * M);
  assert.equal(avvisi[1].al, T0 + 200 * M);
  assert.equal(avvisi[2].al, T0 + 200 * M + 61 * M);
});

test("un ritardo del cron dentro la tolleranza non avvisa", () => {
  const segnali = [T0, T0 + 55 * M, T0 + 110 * M];
  assert.deepEqual(avvisiNelTempo(C, segnali, T0, T0 + 140 * M), []);
});

test("un giro saltato da Railway (un periodo perso) resta dentro la tolleranza; due di fila no", () => {
  assert.deepEqual(avvisiNelTempo(C, [T0, T0 + 60 * M], T0, T0 + 90 * M), []);
  assert.equal(avvisiNelTempo(C, [T0, T0 + 90 * M], T0, T0 + 150 * M).length, 2);
});

test("segnali a raffica o duplicati non cambiano nulla; contano solo i validi", () => {
  const a = statoControllo(C, [T0, T0, T0, T0 + M], T0 + 20 * M);
  assert.equal(a.stato, STATI.ok);
  assert.equal(a.minutiDalSegnale, 19);
});

test("orologio sballato: un segnale nel futuro non vale come presenza e si dichiara", () => {
  const r = statoControllo(C, [T0 + 5 * 60 * M], T0 + 90 * M);
  assert.equal(r.stato, STATI.attesa);
  assert.deepEqual(r.anomalie, ["segnale_nel_futuro"]);
  const mista = statoControllo(C, [T0, T0 + 5 * 60 * M], T0 + 90 * M);
  assert.equal(mista.stato, STATI.assente);
  assert.deepEqual(mista.anomalie, ["segnale_nel_futuro"]);
  assert.deepEqual(statoControllo(C, [Number.NaN], T0).anomalie, ["segnale_illeggibile"]);
});

test("a osservatore rosso il segnale NON parte: dopo periodo e tolleranza l'assenza avvisa (guasto vero o monitor muto, stesso allarme)", async () => {
  const rosso = valutaHeartbeat({ minuti_dall_ultimo_giro_pianificato: 400, minuti_dall_ultima_sentinel: 10, sentinel_non_eseguiti: 0, agenti_senza_battito: 0 });
  assert.equal(rosso.verde, false);
  let chiamate = 0;
  const fetchImpl = async () => { chiamate += 1; return new Response("OK"); };
  assert.equal(await presenzaSeVerde(rosso.verde, { env: { VINEA_PRESENZA_URL: "https://presenza.test/p/x" }, fetchImpl }), "non_dovuta");
  assert.equal(chiamate, 0);
  const verde = valutaHeartbeat({ minuti_dall_ultimo_giro_pianificato: 5, minuti_dall_ultima_sentinel: 10, sentinel_non_eseguiti: 0, agenti_senza_battito: 0 });
  assert.equal(await presenzaSeVerde(verde.verde, { env: { VINEA_PRESENZA_URL: "https://presenza.test/p/x" }, fetchImpl }), "consegnato");
  assert.equal(chiamate, 1);
});

test("un invio non consegnato è un'assenza per il controllo, e l'indirizzo non entra mai nell'esito", async () => {
  const SEGRETO = "https://presenza.test/p/segreto-sintetico-19d";
  const esito = await presenzaSeVerde(true, { env: { VINEA_PRESENZA_URL: SEGRETO }, fetchImpl: async () => { throw new Error(SEGRETO); } });
  assert.equal(esito, "non_consegnato");
  assert.equal(JSON.stringify(esito).includes("segreto"), false);
});

test("l'indirizzo del segnale non compare in nessuna uscita (console), e la richiesta rifiuta i reindirizzamenti", async () => {
  const SEGRETO = "https://presenza.test/p/segreto-sintetico-19d-uscite";
  const uscite = [];
  const orig = { log: console.log, error: console.error, warn: console.warn };
  console.log = console.error = console.warn = (...a) => uscite.push(a.map(String).join(" "));
  let opzioni;
  try {
    await presenzaSeVerde(true, { env: { VINEA_PRESENZA_URL: SEGRETO }, fetchImpl: async (_u, o) => { opzioni = o; throw new Error(`rete giù verso ${SEGRETO}`); } });
  } finally { Object.assign(console, orig); }
  assert.equal(uscite.some((u) => u.includes("segreto-sintetico")), false);
  assert.equal(opzioni?.redirect, "error");
});

test("zero segnali per sempre: il controllo resta in attesa e NON avvisa (va provato il primo segnale all'attivazione)", () => {
  assert.equal(statoControllo(CONTROLLO_OSSERVATORE, [], 1000).stato, "in_attesa");
  assert.deepEqual(avvisiNelTempo(CONTROLLO_OSSERVATORE, [], 0, 24 * 60), []);
});

test("avvisiNelTempo rifiuta un intervallo non numerico e accetta le date", () => {
  assert.throws(() => avvisiNelTempo(CONTROLLO_OSSERVATORE, [], "x", 10), TypeError);
  assert.deepEqual(avvisiNelTempo(CONTROLLO_OSSERVATORE, [], new Date(0), new Date(5 * 60_000)), []);
});

test("osservatore non configurato (uscita 2) o senza indirizzo: nessun segnale, quindi nessun falso verde", async () => {
  assert.equal(await presenzaSeVerde(true, { env: {}, fetchImpl: async () => { throw new Error("non deve partire"); } }), "non_configurato");
});
