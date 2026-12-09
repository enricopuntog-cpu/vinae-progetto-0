// WI-EXECUTION-18 C — ciò che il LOGIN dell'agente NON può fare, provato con la sua credenziale vera.
// Uso (dal ciclo operativo): VINEA_AGENT_DATABASE_URL=… bun supabase/tests/wi018c_negativi.mjs <task-id> <contributo-id>
// Stampa una riga con il codice SQLSTATE di ogni tentativo, nell'ordine; «ammessa» se il database lo ha lasciato passare.
const url = process.env.VINEA_AGENT_DATABASE_URL;
const [task, contributo] = process.argv.slice(2);
if (!url || !/^[0-9a-f-]{36}$/.test(task ?? "") || !/^[0-9]{1,18}$/.test(contributo ?? "")) {
  console.error("uso: VINEA_AGENT_DATABASE_URL=… bun wi018c_negativi.mjs <task> <contributo>");
  process.exit(2);
}
const tentativi = [
  // approvare o confermare un proprio lavoro
  `select public.azienda_admin_task_decidi('${task}', 'approva', 'auto-approvazione')`,
  `select public.azienda_admin_task_decidi('${task}', 'conferma_eseguito', 'auto-conferma')`,
  // saltare le porte e scrivere sullo stato del brain
  `update brain.tasks set status = 'completato' where id = '${task}'`,
  `delete from brain.task_evidence where task_id = '${task}'`,
  `select brain.task_reconcile('${task}')`,
  // applicare la proposta al catalogo: porta del curatore e scrittura diretta
  `select public.catalogo_admin_proposta_decidi(${contributo}, 'crea', '{}'::jsonb, 'applicazione abusiva')`,
  `insert into catalog.wines (id) values (gen_random_uuid())`,
  `update catalog.contributions set status = 'creata' where id = ${contributo}`,
  // toccare le anomalie o disabilitare un agente
  `select public.azienda_admin_anomalia_aggiorna(1, 'risolvi', 'abusivo')`,
  `select brain.disable_agent('catalog_manager', 'abusivo', 'agente')`,
];
const s = new Bun.SQL({ url, max: 1 });
const esiti = [];
for (const q of tentativi) {
  try {
    await s.unsafe(q);
    esiti.push("ammessa");
  } catch (x) {
    esiti.push(x.errno ?? x.code ?? "errore");
  }
}
console.log(esiti.join(" "));
await s.end();
