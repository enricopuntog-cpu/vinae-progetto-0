// WI-019 — cancellazione reale, arresto controllato e taglio forzato: regole pure, senza database e senza rete.
// La prova con processi, segnali e PostgreSQL veri sta in supabase/tests/wi019_runtime.sh.
import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as pausa } from "node:timers/promises";
import { arrestoControllato, conScadenza, dbAnnullabile } from "../lib/annullamento.mjs";
import { eseguiLotto } from "../lib/worker.mjs";

/** Database finto: `context` resta in volo finche qualcuno non lo annulla nel «server». */
function banco({ blocca = "context", coda = 3, sordo = 0 } = {}) {
  const chiamate = [];
  let annulla = () => {};
  let ignorati = sordo;
  const attesa = (nome) => {
    chiamate.push(nome);
    if (nome !== blocca) return Promise.resolve();
    return new Promise((_, rifiuta) => {
      annulla = () => rifiuta(Object.assign(new Error("cancellata"), { errno: "57014" }));
    });
  };
  let rimasti = coda;
  const db = {
    claim: async () => {
      await attesa("claim");
      if (rimasti-- <= 0) return null;
      return { task_id: `t${rimasti}`, lease_token: "l", task_type: "prova" };
    },
    context: async () => {
      await attesa("context");
      return {};
    },
    evidence: () => attesa("evidence"),
    spawn: () => attesa("spawn"),
    closeIfAllowed: () => attesa("closeIfAllowed"),
    finish: async (_t, _l, successo) => {
      chiamate.push(`finish:${successo}`);
      return successo ? "in_approvazione" : "in_attesa";
    },
  };
  return {
    db,
    chiamate,
    annullaNelServer: async () => {
      chiamate.push("cancel");
      // un annullamento arrivato prima che la query sia in esecuzione non ha effetto
      if (ignorati-- > 0) return;
      annulla();
    },
  };
}
const analisi = { prova: () => ({ evidenze: [], proposta: { azione: "nessuna" } }) };

test("l'abbandono annulla la query in volo nel server e restituisce il task", async () => {
  const { db, chiamate, annullaNelServer } = banco();
  const stop = new AbortController();
  const lotto = eseguiLotto(dbAnnullabile(db, stop.signal, annullaNelServer, { ripetiMs: 10 }), 3,
    { analisi, segnale: stop.signal });
  await pausa(20);
  stop.abort();
  const giri = await lotto;
  assert.deepEqual(giri.map((g) => g.esito), ["interrotto"]);
  assert.deepEqual(chiamate, ["claim", "context", "cancel", "finish:false"]);
});

test("un annullamento arrivato troppo presto si ripete; la restituzione del task non viene mai annullata", async () => {
  const { db, chiamate, annullaNelServer } = banco({ sordo: 2 });
  const stop = new AbortController();
  const lotto = eseguiLotto(dbAnnullabile(db, stop.signal, annullaNelServer, { ripetiMs: 10 }), 1,
    { analisi, segnale: stop.signal });
  await pausa(20);
  stop.abort();
  await lotto;
  assert.equal(chiamate.filter((c) => c === "cancel").length, 3);
  await pausa(40);
  assert.equal(chiamate.at(-1), "finish:false");
});

test("dopo l'abbandono non si prende altro e non parte nessun passo nuovo", async () => {
  const { db, chiamate, annullaNelServer } = banco({ blocca: null });
  const stop = new AbortController();
  stop.abort();
  assert.deepEqual(await eseguiLotto(dbAnnullabile(db, stop.signal, annullaNelServer), 3,
    { analisi, segnale: stop.signal }), []);
  assert.deepEqual(chiamate, []);
});

test("alla richiesta di arresto il task in corso finisce e il successivo non si prende", async () => {
  const { db, chiamate, annullaNelServer } = banco({ blocca: null });
  let attivo = true;
  const giri = await eseguiLotto(
    dbAnnullabile({ ...db, context: async () => { attivo = false; return db.context(); } },
      new AbortController().signal, annullaNelServer),
    3, { analisi, continua: () => attivo });
  assert.deepEqual(giri.map((g) => g.esito), ["in_approvazione"]);
  assert.equal(chiamate.filter((c) => c === "claim").length, 1);
});

test("arresto controllato: prima la grazia, poi l'annullamento, poi il taglio forzato", async () => {
  const eventi = [];
  const arresto = arrestoControllato({ graziaMs: 20, duroMs: 20, tagliaDuro: () => eventi.push("duro") });
  arresto.segnale.addEventListener("abort", () => eventi.push("annulla"));
  assert.equal(arresto.richiesto(), false);
  arresto.richiedi();
  arresto.richiedi();
  assert.equal(arresto.richiesto(), true);
  assert.deepEqual(eventi, []);
  await pausa(70);
  assert.deepEqual(eventi, ["annulla", "duro"]);
});

test("arresto controllato: se il lavoro finisce nella grazia non si annulla e non si taglia", async () => {
  const eventi = [];
  const arresto = arrestoControllato({ graziaMs: 30, duroMs: 30, tagliaDuro: () => eventi.push("duro") });
  arresto.richiedi();
  arresto.concluso();
  await pausa(80);
  assert.equal(arresto.segnale.aborted, false);
  assert.deepEqual(eventi, []);
});

test("la scadenza del lotto annulla; un lavoro sordo all'annullamento viene tagliato", async () => {
  const tagli = [];
  const esito = await conScadenza(
    (segnale) => new Promise((risolvi) => segnale.addEventListener("abort", () => risolvi("annullato"))),
    { scadenzaMs: 10, duroMs: 200, esterno: new AbortController().signal, tagliaDuro: () => tagli.push("duro") });
  assert.equal(esito, "annullato");
  await pausa(250);
  assert.deepEqual(tagli, []);
  await Promise.race([
    conScadenza(() => new Promise(() => {}),
      { scadenzaMs: 10, duroMs: 20, esterno: new AbortController().signal, tagliaDuro: () => tagli.push("duro") }),
    pausa(80),
  ]);
  assert.deepEqual(tagli, ["duro"]);
});
