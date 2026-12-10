#!/usr/bin/env bun
// WI-EXECUTION-18 [D] — un canale SIMULATO per provare la consegna delle notifiche senza alcun canale reale.
// Usa il piano e la consegna veri di tools/company-brain/lib/notifiche.mjs e la porta vera `brain.notifica_recapitata`,
// ma il «canale» è una funzione locale: nessuna rete, nessun fornitore. Solo prove (loopback): rifiuta ogni altro host.
//
//   VINEA_NOTIFY_DATABASE_URL=… bun supabase/tests/wi018d_canale_simulato.mjs ok|fallisce [minuti_in_piu]
// Uscita: una riga JSON con il piano (tipo/severità) e l'esito della consegna.
import { opzioniConnessione } from "../../tools/company-brain/lib/connessione.mjs";
import { consegna, pianificaNotifiche } from "../../tools/company-brain/lib/notifiche.mjs";

const url = process.env.VINEA_NOTIFY_DATABASE_URL ?? "";
if (!/@(127\.0\.0\.1|localhost):/.test(url)) {
  console.log(JSON.stringify({ esito: "rifiutato", motivo: "solo_loopback" }));
  process.exit(2);
}
const connessione = opzioniConnessione(url);
if (!connessione.ok) {
  console.log(JSON.stringify({ esito: "rifiutato", motivo: connessione.motivo }));
  process.exit(2);
}
const modo = process.argv[2] === "fallisce" ? "fallisce" : "ok";
const sql = new Bun.SQL({ ...connessione.opzioni, max: 1, connectionTimeout: 15 });
try {
  const [riga] = await sql`select brain.notifiche_incidenti()::text as casi`;
  const piano = pianificaNotifiche(JSON.parse(riga.casi), new Date());
  let n = 0;
  const canale = {
    nome: "simulato",
    // un canale che non conferma la consegna non produce recapiti: il giro successivo ritenta
    invia: async () => (modo === "ok" ? { consegnata: true, riferimento: `simulato:${Date.now()}:${++n}` } : { consegnata: false }),
  };
  const registra = async (r) => {
    const [x] = await sql`select brain.notifica_recapitata(${r.incidente}::uuid, ${r.severita}::text, ${r.tipo}::text,
      ${r.canale}::text, ${r.riferimento}::text) as registrato`;
    return x.registrato;
  };
  const esito = await consegna(piano, canale, registra);
  console.log(JSON.stringify({ esito: "simulato", piano: piano.map((m) => `${m.tipo}:${m.severita}`), consegna: esito }));
} finally {
  await sql.end();
}
