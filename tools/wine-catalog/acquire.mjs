#!/usr/bin/env node
// WI-EXECUTION-16/17, WI-DATA-03 — acquisizione da fonti autorizzate (file dei produttori, ELID, BC Liquor), un solo comando. Involucro sottile: la logica sta in
// `acquisition/cli.mjs` (dipendenze iniettabili, provata senza rete e senza database).
//
//   node tools/wine-catalog/acquire.mjs fetch partner --file <file del produttore .csv|.xlsx> --profile <profilo.json> --root <cartella privata>
//        [--catalog-date AAAA-MM-GG] [--complete] [--delimiter virgola|puntoevirgola] [--encoding utf-8|windows-1252]
//   node tools/wine-catalog/acquire.mjs fetch elid --root <cartella privata> [--max 100] [--page 100] [--q <testo>] [--country-prefix IT] [--extend <snapshot>]
//   node tools/wine-catalog/acquire.mjs fetch bcl  --root <cartella privata> --url <file ufficiale .csv>
//   node tools/wine-catalog/acquire.mjs inspect <cartella snapshot>                                   (dry-run: nessuna scrittura)
//   node tools/wine-catalog/acquire.mjs measure <cartella snapshot> --lwin <file LWIN locale> [--out <file privato>]   (sola lettura)
//   VINEA_STAGING_DB_URL=<locale> bun tools/wine-catalog/acquire.mjs stage <cartella snapshot> [--allow-mass-removal] [--takeover]  (solo banco isolato)
//        (file produttore: l'ordine delle consegne lo decide il DATABASE nella porta di chiusura; l'import ordinario non accetta conferme)
//   VINEA_STAGING_DB_URL=<locale> bun tools/wine-catalog/acquire.mjs restore <cartella snapshot> --confirm-over <id consegna corrente> --reason "<motivo>" --actor "<chi decide>"
//        (ruolo curatore: decisione motivata, legata alla consegna corrente e a QUESTO contenuto, a uso singolo, 12 ore; poi si lancia stage senza opzioni)
//   VINEA_STAGING_DB_URL=<locale> bun tools/wine-catalog/acquire.mjs import-authorize|import-revoke <PARTNER-…> [--until <data ISO, max 90 giorni>] --reason "<motivo>" --actor "<chi decide>"
//        (autorizzazione TECNICA dell'import, distinta dall'autorizzazione legale della fonte)
//   CATALOG_DATABASE_URL=… CATALOG_CLOUD_IMPORT=enabled bun tools/wine-catalog/acquire.mjs stage-cloud <cartella snapshot> --target-ref <ref> [--allow-production] [--ca-file <CA>]
//        (percorso cloud, DISABILITATO di default: stesse condizioni di lwin-load.mjs; solo file di un produttore, max 20.000 record; su Production serve anche
//         CATALOG_PRODUCTION_APPROVAL, che nessun agente imposta. Vedi docs/wine-intelligence/WI_DATA_03_CANALE_PRODUTTORI.md §9)
//
// `fetch` scrive SOLO sul disco privato (fuori dal repository). `inspect` e `measure` non scrivono database. `stage` scrive lo
// staging di un database LOCALE e ISOLATO (URL solo da ambiente; la guardia verifica anche che non ci siano utenti reali).
// Ogni snapshot dichiara la COPERTURA: solo uno snapshot di cui è provata la completezza ritira per assenza (vedi coverage.mjs).
// Nessun comando promuove, pubblica o tocca Production. Uscita: una riga JSON con soli conteggi e codici.
import { runCli } from './acquisition/cli.mjs';
import { assertLocalDatabaseUrl } from './lib/paths.mjs';

const deps = {
  fetchImpl: fetch,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => Date.now(),
  env: process.env,
  async connectLocal(url, opts) {
    const { connectLocal } = await import('./lib/db-bun.mjs');
    return connectLocal(url, opts);
  },
  // percorso cloud (stage-cloud): TLS verificato (verify-full) con la CA da variabile o file, ruolo caricatore; mai raggiunto senza i controlli di cloud-target
  async connectCloud(url, { role, caFile }) {
    const { connectCloud } = await import('./lib/db-bun.mjs');
    const { loadCaPem } = await import('./lib/cloud-tls.mjs');
    const { readFileSync } = await import('node:fs');
    const caPem = loadCaPem({ caFile: caFile ?? null, envPem: process.env.CATALOG_DB_CA_PEM ?? null, readFile: (p) => readFileSync(p, 'utf8') });
    return connectCloud(url, { role, caPem });
  },
  // connessione con l'utente dell'URL, SOLO per la verifica del banco (lettura): mai per scrivere
  async connectAdmin(url) {
    assertLocalDatabaseUrl(url);
    if (typeof Bun === 'undefined' || typeof Bun.SQL !== 'function') throw new Error('il comando stage usa il client PostgreSQL di Bun: eseguire con `bun`.');
    const sql = new Bun.SQL({ url, max: 1 });
    return { async query(text, params = []) { return { rows: Array.from(await sql.unsafe(text, params)) }; }, close: () => sql.close() };
  },
};

// senza `process.exit`: su Windows con connessioni `fetch` ancora aperte farebbe fallire un'asserzione di libuv
const { code, body } = await runCli(process.argv.slice(2), deps);
console.log(JSON.stringify(body));
process.exitCode = code;
