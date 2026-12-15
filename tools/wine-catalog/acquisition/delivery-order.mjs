// WI-DATA-03 / WI-PARTNER-RELEASE-01 — ordine delle consegne di un produttore: una consegna più vecchia non sovrascrive in
// silenzio una più recente.
//
// DAL RILASCIO B il controllo NON sta più qui: lo fa il database, dentro `catalog.partner_import_finish` (migration
// 20261225110000), sullo staging del tentativo e nella stessa transazione che applica la consegna. Questo modulo conserva solo
// ciò che serve al CLI: la validazione della data, l'impronta di contenuto (identica a quella che ricalcola il database: la usa
// il comando `restore` per legare la decisione alla consegna da applicare) e la traduzione del rifiuto del database
// (errcode VD001) in un esito leggibile.
import { sha256Hex } from './contract.mjs';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Data del catalogo: un giorno vero, non nel futuro (un refuso in avanti bloccherebbe tutte le consegne successive). */
export function validCatalogDate(value, now) {
  if (typeof value !== 'string' || !DAY.test(value)) return false;
  const t = Date.parse(`${value}T00:00:00Z`);
  if (Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== value) return false;
  return t <= now + 86_400_000;
}

/**
 * Impronta del CONTENUTO di una consegna (identificativi e contenuto dei record): non dipende dai byte del file.
 * L'ordine è quello dei byte UTF-8 (come `collate "C"` nel database), non quello delle unità UTF-16 di `sort()`.
 */
export const deliveryContentDigest = (rows) =>
  sha256Hex(rows.map((r) => `${r.external_id}:${r.content_hash}`).sort((a, b) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'))).join('\n'));

export class DeliveryRefused extends Error {
  constructor(detail) {
    super('consegna rifiutata: ordine delle consegne');
    this.detail = detail;
    this.ledger = 'rifiutata: ordine delle consegne';
  }
}

/** SQLSTATE del rifiuto di ordine/identità emesso da `catalog.partner_import_finish`. */
export const DELIVERY_REFUSAL_CODE = 'VD001';

/** Traduce l'errore del database in `DeliveryRefused` (o null se è un altro errore): il dettaglio è JSON, mai contenuti dei dati. */
export function deliveryRefusalFrom(e) {
  const code = e?.errno ?? e?.code ?? e?.sqlState;
  if (code !== DELIVERY_REFUSAL_CODE) return null;
  let detail;
  try {
    detail = typeof e.detail === 'string' ? JSON.parse(e.detail) : e.detail;
  } catch {
    detail = null;
  }
  return new DeliveryRefused(detail && typeof detail === 'object' ? detail : { cause: ['rifiuto_non_leggibile'] });
}
