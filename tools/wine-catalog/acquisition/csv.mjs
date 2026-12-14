// WI-EXECUTION-16 — lettore CSV (RFC 4180) con limiti chiusi, per fonti non fidate.
// WI-DATA-03: il separatore è la virgola (difetto, invariato per le fonti esistenti) oppure il punto e virgola, scelto dal chiamante.
//
// Niente `eval`, niente interpretazione di formule o di intestazioni: ogni cella è TESTO. Le righe con un numero di celle
// diverso dall'intestazione sono scartate con un codice (mai riparate a occhio). I limiti rendono il lavoro prevedibile
// anche con un file ostile (campo gigante, quote non chiuso, milioni di righe).

export const CSV_LIMITS = Object.freeze({ max_bytes: 100 * 1024 * 1024, max_rows: 2_000_000, max_columns: 64, max_cell_chars: 4096 });

/**
 * Generatore di righe: `{ line, cells }` (line = numero della riga logica di partenza, da 1). Il testo è già decodificato
 * (UTF-8, BOM rimosso). Lancia `Error('csv_<codice>')` per i superamenti dei limiti e per le virgolette non chiuse.
 */
export function* parseCsv(text, limits = CSV_LIMITS, { delimiter = ',' } = {}) {
  if (delimiter !== ',' && delimiter !== ';') throw new Error('csv_bad_delimiter');
  if (typeof text !== 'string') throw new Error('csv_not_text');
  if (text.length > limits.max_bytes) throw new Error('csv_too_large');
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const n = text.length;
  let line = 1;
  let rows = 0;
  let cells = [];
  let cell = '';
  let quoted = false;
  let startedLine = 1;
  let any = false; // la riga corrente contiene almeno un carattere o un separatore

  const pushCell = () => {
    if (cell.length > limits.max_cell_chars) throw new Error('csv_cell_too_long');
    cells.push(cell);
    if (cells.length > limits.max_columns) throw new Error('csv_too_many_columns');
    cell = '';
  };

  while (i < n) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i += 1;
        continue;
      }
      if (c === '\n') line += 1;
      cell += c;
      if (cell.length > limits.max_cell_chars) throw new Error('csv_cell_too_long');
      i += 1;
      continue;
    }
    if (c === '"' && cell === '') {
      quoted = true;
      any = true;
      i += 1;
      continue;
    }
    if (c === delimiter) {
      any = true;
      pushCell();
      i += 1;
      continue;
    }
    if (c === '\r' || c === '\n') {
      if (c === '\r' && text[i + 1] === '\n') i += 1;
      i += 1;
      if (any || cell !== '' || cells.length > 0) {
        pushCell();
        rows += 1;
        if (rows > limits.max_rows) throw new Error('csv_too_many_rows');
        yield { line: startedLine, cells };
      }
      cells = [];
      any = false;
      line += 1;
      startedLine = line;
      continue;
    }
    any = true;
    cell += c;
    if (cell.length > limits.max_cell_chars) throw new Error('csv_cell_too_long');
    i += 1;
  }
  if (quoted) throw new Error('csv_unterminated_quote');
  if (any || cell !== '' || cells.length > 0) {
    pushCell();
    rows += 1;
    if (rows > limits.max_rows) throw new Error('csv_too_many_rows');
    yield { line: startedLine, cells };
  }
}
