import { readFileSync } from "node:fs";
import path from "node:path";
import type { Page, TestInfo } from "@playwright/test";
import { accedi, rpc, type Ruolo } from "./api";
import { CATALOGO_PULITO, LWIN_SINGOLO, impostaProiezione, rimuoviCanonico } from "./canonico";
import { eseguiSql } from "./db";
import { chiaveServizioE2E, risolviBersaglio } from "./stack";
import { leggiDalDatabase, uuid } from "./vino";

/**
 * WI-020 · fixture comune delle prove browser della Wine Intelligence: un vino canonico con LWIN (fixture WI-007), una
 * fonte SINTETICA autorizzata, la foto sintetica versionata e la pulizia di tutto ciò che queste prove creano.
 * Tutto vive nello stack E2E dedicato; ogni interruttore torna spento e il residuo si controlla.
 */

export const FONTE = {
  codice: "WI020-E2E",
  nome: "Consorzio sintetico E2E",
  licenza: "Fixture sintetica, solo per prova",
  licenzaUrl: "https://fonte.e2e.test/licenza",
  attribuzione: "Dati: Consorzio sintetico E2E",
  url: "https://fonte.e2e.test/",
  riferimento: "https://fonte.e2e.test/scheda/1",
} as const;

export const FOTO_SINTETICA = path.resolve(
  __dirname,
  "../../src/lib/vendi/foto-etichetta/__fixtures__/etichetta-di-prova.png",
);

/** Il vino canonico singolo della fixture WI-007, con l'annata richiesta. */
export const vinoCanonicoConAnnata = (anno: number): { vino: string; annata: string } => {
  const vino = uuid(leggiDalDatabase(`select id from catalog.wines where lwin7 = '${LWIN_SINGOLO}';`));
  eseguiSql(`select private.catalog_admin_annata('${vino}', ${anno}, false, 'fixture WI-020 E2E', 'wi020-e2e');`);
  const annata = uuid(
    leggiDalDatabase(`select id from catalog.wine_vintages where wine_id = '${vino}' and vintage_year = ${anno};`),
  );
  return { vino, annata };
};

/** Fonte sintetica con licenza e attribuzione, e un dato di ricerca ancora da decidere. */
export const proponiDatoDaFonte = (vino: string, valore: string): void => {
  eseguiSql(`insert into catalog.sources (code, name, license, license_url, attribution_text, url, authorization_status, trust_tier, verified_at)
    values ('${FONTE.codice}', '${FONTE.nome}', '${FONTE.licenza}', '${FONTE.licenzaUrl}', '${FONTE.attribuzione}', '${FONTE.url}', 'authorized', 2, current_date)
    on conflict (code) do nothing;
    select catalog.research_submit('${FONTE.codice}', 'wine', '${vino}'::uuid, 'grapes', '["${valore}"]'::jsonb,
      '${FONTE.riferimento}', now(), 4, 'wi020-e2e');`);
};

/** Un collegamento solo PROPOSTO fra il vino di una bottiglia e l'annata canonica: lo attiva il curatore. */
export const proponiCollegamento = (wineId: string, annata: string): void => {
  eseguiSql(`select catalog.propose_wine_link('${uuid(wineId)}'::uuid,
    (select slug from public.wines where id = '${uuid(wineId)}'), '${uuid(annata)}'::uuid, 'manual', 'wi020-e2e');`);
};

export const slugDelVino = (wineId: string): string =>
  leggiDalDatabase(`select slug from public.wines where id = '${uuid(wineId)}';`);

/** Carica la foto sintetica nella cartella privata del proprietario, con la sua sessione, e la lega alla bottiglia. */
export const fotografaBottiglia = async (ruolo: Ruolo, bottleUnitId: string): Promise<string> => {
  const sessione = await accedi(ruolo);
  const { apiUrl, anonKey } = risolviBersaglio();
  const percorso = `${sessione.id}/wi020-${uuid(bottleUnitId)}.png`;
  const risposta = await fetch(`${apiUrl}/storage/v1/object/cantina/${percorso}`, {
    method: "POST",
    headers: { apikey: anonKey, Authorization: `Bearer ${sessione.token}`, "Content-Type": "image/png" },
    body: new Uint8Array(readFileSync(FOTO_SINTETICA)),
  });
  if (!risposta.ok) throw new Error(`Foto sintetica non caricata: HTTP ${risposta.status}`);
  eseguiSql(`update public.bottle_units set immagini = array['${percorso}'] where id = '${uuid(bottleUnitId)}';`);
  return percorso;
};

export const rimuoviFotoSintetiche = async (): Promise<void> => {
  const { apiUrl } = risolviBersaglio();
  const nomi = leggiDalDatabase("select name from storage.objects where bucket_id = 'cantina' and name like '%/wi020-%';")
    .split(/\s+/)
    .filter(Boolean);
  if (nomi.length === 0) return;
  const servizio = chiaveServizioE2E();
  const risposta = await fetch(`${apiUrl}/storage/v1/object/cantina`, {
    method: "DELETE",
    headers: { apikey: servizio, Authorization: `Bearer ${servizio}`, "Content-Type": "application/json" },
    body: JSON.stringify({ prefixes: nomi }),
  });
  if (!risposta.ok) throw new Error(`Foto sintetiche non rimosse: HTTP ${risposta.status}`);
};

export const interruttoriVerifica = (richieste: boolean, foto: boolean): void => {
  eseguiSql(`update private.autenticita_settings set richieste_enabled = ${richieste}, foto_enabled = ${foto};`);
};

export const interruttoreStima = (acceso: boolean): void => {
  eseguiSql(`update private.prezzi_settings set valutazione_utenti_enabled = ${acceso};`);
};

/** Residuo atteso dopo la pulizia: nessuna riga delle prove e ogni interruttore spento. */
export const PULITO = "0 0 0 0 0 false false false false";

/**
 * Toglie ciò che le prove WI-020 hanno creato (con i trigger sospesi solo in questa transazione), poi il catalogo
 * canonico della fixture WI-007. Ritorna la riga di controllo. Idempotente.
 */
export const pulisciWi020 = (): string => {
  eseguiSql(`begin;
  set local session_replication_role = replica;
  update private.autenticita_settings set richieste_enabled = false, foto_enabled = false;
  update private.prezzi_settings set valutazione_utenti_enabled = false;
  update catalog.intake_settings set user_proposals_enabled = false;
  update catalog.public_projection_settings set enabled = false;
  delete from private.autenticita_evidenze;
  delete from private.autenticita_foto;
  delete from private.autenticita_richieste;
  delete from public.wine_catalog_selections;
  delete from catalog.contribution_intents;
  delete from catalog.contribution_submissions;
  delete from catalog.contributions;
  delete from catalog.research_provenance;
  delete from catalog.attribute_claims;
  delete from catalog.wine_links;
  delete from catalog.wine_formats;
  delete from catalog.wine_vintages;
  delete from catalog.canonical_events;
  delete from catalog.sources where code = '${FONTE.codice}';
  delete from brain.task_dependencies;
  delete from brain.task_evidence;
  delete from brain.tasks;
  delete from brain.anomalies;
  delete from brain.sentinel_runs;
  delete from brain.events;
  delete from brain.suspensions;
  delete from private.rate_limit_buckets;
  commit;`);
  const canonico = rimuoviCanonico();
  if (canonico !== CATALOGO_PULITO) throw new Error(`Catalogo canonico non pulito: ${canonico}`);
  impostaProiezione(false);
  return leggiDalDatabase(
    `select concat_ws(' ', (select count(*) from private.autenticita_richieste), (select count(*) from private.autenticita_foto),
       (select count(*) from catalog.attribute_claims), (select count(*) from catalog.wine_links),
       (select count(*) from catalog.sources where code = '${FONTE.codice}'),
       (select richieste_enabled::text from private.autenticita_settings),
       (select foto_enabled::text from private.autenticita_settings),
       (select valutazione_utenti_enabled::text from private.prezzi_settings),
       (select enabled::text from catalog.public_projection_settings));`,
  );
};

export const decidiPropostaDaCuratore = async (nomeVino: string, vino: string): Promise<void> => {
  const curatore = await accedi("adminSenzaRilascio");
  const id = Number(leggiDalDatabase(`select id from catalog.contributions where identity ->> 'nome' = '${nomeVino}';`));
  const esito = await rpc(
    "catalogo_admin_proposta_decidi",
    { p_id: id, p_decisione: "collega", p_dati: { wine_id: vino, crea_annata: false }, p_nota: "Verificata in prova E2E" },
    curatore,
  );
  if (!esito.ok) throw new Error(`Proposta non decisa: HTTP ${esito.status}`);
};

/** Istantanea per la valutazione del founder; finisce nell'artefatto della suite. */
export const istantanea = async (page: Page, info: TestInfo, nome: string): Promise<void> => {
  // il velo «Verifica del profilo…» copre la pagina finché la sessione si controlla: la prova visiva si prende dopo
  await page.waitForFunction(() => !/Verifica del profilo/.test(document.body.innerText), undefined, { timeout: 20_000 });
  const file = path.resolve(__dirname, `../artifacts/wi020/${info.project.name}-${nome}.png`);
  await page.screenshot({ path: file, fullPage: true, animations: "disabled" });
  await info.attach(nome, { path: file, contentType: "image/png" });
};
