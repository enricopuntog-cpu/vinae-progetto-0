// WI-DATA-03 — ordine delle consegne di un produttore: una consegna più vecchia non sovrascrive in silenzio una più recente.
//
// L'ordine si dimostra con la data che il PRODUTTORE dà al suo catalogo (`--catalog-date`), registrata nel manifest dello
// snapshot; l'ora dell'acquisizione locale non prova nulla. La memoria di ciò che è già stato applicato è il registro dei
// tentativi del database (`catalog.import_runs.counts`), quindi resiste a un rilancio del comando. Il controllo si esegue
// DOPO `begin_import_run`, mentre la fonte è riservata a questo tentativo: un altro staging non può inserirsi fra il
// controllo e la scrittura.
//
// Se l'ordine non è dimostrabile (o dimostra che la consegna è vecchia) serve la decisione dell'operatore, legata alla
// consegna corrente (`--confirm-over <id>`) e motivata: lo stesso comando non vale più dopo un'altra consegna.
import { sha256Hex } from './contract.mjs';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const asJson = (v) => (typeof v === 'string' ? JSON.parse(v) : v);

/** Data del catalogo: un giorno vero, non nel futuro (un refuso in avanti bloccherebbe tutte le consegne successive). */
export function validCatalogDate(value, now) {
  if (typeof value !== 'string' || !DAY.test(value)) return false;
  const t = Date.parse(`${value}T00:00:00Z`);
  if (Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== value) return false;
  return t <= now + 86_400_000;
}

/** Impronta del CONTENUTO di una consegna (identificativi e contenuto dei record): non dipende dai byte del file. */
export const deliveryContentDigest = (rows) =>
  sha256Hex(rows.map((r) => `${r.external_id}:${r.content_hash}`).sort().join('\n'));

export class DeliveryRefused extends Error {
  constructor(detail) {
    super('consegna rifiutata: ordine delle consegne');
    this.detail = detail;
    this.ledger = 'rifiutata: ordine delle consegne';
  }
}

async function history(db, sourceCode) {
  const res = await db.query(
    `select r.id::text as run_id, r.counts -> 'partner_delivery' as delivery
       from catalog.import_runs r join catalog.sources s on s.id = r.source_id
      where s.code = $1 and r.status = 'succeeded' order by r.seq desc`,
    [sourceCode],
  );
  return res.rows.map((r) => ({ run_id: r.run_id, delivery: r.delivery == null ? null : asJson(r.delivery) }));
}

/**
 * Record che con questa consegna tornerebbero indietro (vale anche per un file vecchio ritoccato): a un contenuto già superato,
 * oppure ritirati che ricompaiono identici (il ritiro non cambia l'impronta, quindi il primo criterio non li vede).
 */
async function revertedRecords(db, sourceCode, rows) {
  const res = await db.query(
    `select count(*) filter (where r.content_hash <> b.content_hash
              and exists (select 1 from catalog.source_record_events e where e.source_record_id = r.id and e.old_hash = b.content_hash))::int as n,
            count(*) filter (where r.removed_from_source_at is not null and r.content_hash = b.content_hash)::int as ritirati
       from jsonb_to_recordset(($2::text)::jsonb) as b(external_id text, content_hash text)
       join catalog.sources s on s.code = $1
       join catalog.source_records r on r.source_id = s.id and r.external_id = b.external_id`,
    [sourceCode, JSON.stringify(rows.map((r) => ({ external_id: r.external_id, content_hash: r.content_hash })))],
  );
  return { reverted: Number(res.rows[0]?.n ?? 0), returned: Number(res.rows[0]?.ritirati ?? 0) };
}

/**
 * Restituisce ciò che il riepilogo del tentativo deve conservare (`partner_delivery`); lancia `DeliveryRefused` se serve una
 * decisione che non c'è o che non si riferisce alla consegna corrente. `catalogDate` = quella del manifest (o null).
 */
export async function checkDeliveryOrder(db, { sourceCode, catalogDate, rows, confirmOver = null, reason = null }) {
  const contentSha = deliveryContentDigest(rows);
  const applied = await history(db, sourceCode);
  const record = (decision) => ({ partner_delivery: { catalog_date: catalogDate ?? null, content_sha256: contentSha, decision } });
  if (applied.length === 0) return record(null);

  const current = applied[0];
  const sameAsCurrent = current.delivery?.content_sha256 === contentSha;
  const newest = applied.map((a) => a.delivery?.catalog_date).filter(Boolean).sort().at(-1) ?? null;
  const motives = [];
  if (!catalogDate) motives.push('data_catalogo_assente');
  else if (!newest) motives.push('consegna_precedente_senza_data');
  else if (catalogDate < newest) motives.push('data_catalogo_precedente');
  else if (catalogDate === newest && !sameAsCurrent) motives.push('stessa_data_contenuto_diverso');
  if (!sameAsCurrent && applied.some((a) => a.delivery?.content_sha256 === contentSha)) motives.push('contenuto_gia_superato');
  const { reverted, returned } = await revertedRecords(db, sourceCode, rows);
  if (reverted > 0) motives.push('record_tornano_a_valori_precedenti');
  if (returned > 0) motives.push('record_ritirati_che_ricompaiono');
  if (motives.length === 0) return record(null);

  const why = typeof reason === 'string' ? reason.replace(/\s+/g, ' ').trim().slice(0, 200) : '';
  if (confirmOver === current.run_id && why !== '') return record({ over_run: current.run_id, reason: why, motives });
  throw new DeliveryRefused({
    cause: motives,
    data_catalogo: catalogDate ?? null,
    consegna_corrente: { id: current.run_id, data_catalogo: current.delivery?.catalog_date ?? null },
    record_che_tornano_indietro: reverted,
    record_che_ricompaiono: returned,
    ...(confirmOver !== null ? { conferma: confirmOver !== current.run_id ? 'non_corrisponde_alla_consegna_corrente' : 'manca_il_motivo' } : {}),
    per_procedere: 'verificare l\'ordine con il produttore; solo se la consegna va applicata: --confirm-over <id della consegna corrente> --reason "<motivo>"',
  });
}
