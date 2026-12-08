import { eseguiSql } from "./db";
import { pngDaPixel } from "./immagine";
import { leggiDalDatabase } from "./vino";

/**
 * WI-EXECUTION-12 / F — fixture dei codici a barre per la prova browser + PostgREST sullo stack E2E dedicato.
 *
 * Il catalogo canonico dello stack è VUOTO e `catalog.*` non è raggiungibile dai ruoli API: le identità e i GTIN si
 * creano dal proprietario con le STESSE porte del curatore che userebbe la produzione (`add_manual_*`,
 * `set_native_publication`, `gtin_link`), così la prova copre anche la validazione, gli eventi e la visibilità vere. Dati
 * SINTETICI: i GTIN sono generati qui con cifra di controllo corretta (prefisso 999, nessun codice reale), le fonti hanno
 * codice `E2E-GTIN*`. Nulla accende la proiezione di Production né approva la regola LWIN.
 *
 * `rimuoviCodici` toglie SOLO ciò che nasce dalla fixture (fonti `E2E-GTIN*`, schede del suo produttore, eventi del suo
 * attore); poi `residuiCodici` verifica che nulla resti. `creaCodici` rifiuta di scrivere se il catalogo non è vuoto: mai dati altrui.
 * Solo stack effimero dedicato (`eseguiSql` verifica identità e possesso). Mai Production.
 */

export const PRODUTTORE_CODICI = "Cantina Codici E2E";
export const ATTORE = "e2e-codici";

/** GTIN-13 sintetico con cifra di controllo corretta: 999 + 9 cifre di `n`. */
export const gtin13 = (n: number): string => {
  const base = `999${String(n).padStart(9, "0")}`;
  let somma = 0;
  for (let i = 0; i < 12; i++) somma += Number(base[i]) * (i % 2 === 0 ? 1 : 3);
  return `${base}${(10 - (somma % 10)) % 10}`;
};

/** UPC-A (12 cifre) sintetico con cifra di controllo corretta: la sua chiave a 14 cifre inizia con due zeri. */
export const upcA = (n: number): string => {
  const base = `7${String(n).padStart(10, "0")}`;
  let somma = 0;
  for (let i = 0; i < 11; i++) somma += Number(base[i]) * (i % 2 === 0 ? 3 : 1);
  return `${base}${(10 - (somma % 10)) % 10}`;
};

/** Variante con cifra di controllo errata dello stesso codice. */
export const conControlloErrato = (codice: string): string => {
  const ultima = Number(codice.at(-1));
  return `${codice.slice(0, -1)}${(ultima + 1) % 10}`;
};

export interface CodiciFixture {
  corsa: string;
  /** Un solo risultato: vino, annata 2019, formato 0,75 L, verificato. */
  unico: string;
  /** Stesso codice su più annate e formati: scelta esplicita. */
  multiplo: string;
  /** UPC-A a 12 cifre: la chiave a 14 inizia con due zeri. */
  zeriIniziali: string;
  /** Valido ma non associato a nulla. */
  assente: string;
  /** Associazione ritirata (gtin_unlink). */
  ritirato: string;
  /** Associazione di una fonte poi revocata. */
  fonteRevocata: string;
  /** Associato a un'identità non pubblicata. */
  nonPubblicato: string;
  /** Un solo risultato, ma solo dichiarato (non verificato). */
  dichiarato: string;
  nomeUnico: string;
  nomeMultiplo: string;
}

const CORSA = /^[0-9a-f]{6}$/;

/** Residui della prova: righe delle tabelle toccate dalle porte del curatore (atteso "0 0 0 0 0 0 0" a catalogo pulito). */
export const RESIDUI_CODICI_ATTESI = "0 0 0 0 0 0 0";
export const residuiCodici = (): string =>
  leggiDalDatabase(
    `select concat_ws(' ', (select count(*) from catalog.wines), (select count(*) from catalog.producers),
       (select count(*) from catalog.external_identifiers), (select count(*) from catalog.wine_vintages),
       (select count(*) from catalog.wine_formats), (select count(*) from catalog.canonical_events),
       (select count(*) from catalog.sources where code like 'E2E-GTIN%'));`,
  );

export const creaCodici = (corsa: string, numero: number): CodiciFixture => {
  if (!CORSA.test(corsa)) throw new Error("Etichetta di corsa non valida.");
  if (residuiCodici() !== RESIDUI_CODICI_ATTESI) {
    throw new Error("Il catalogo canonico non è pulito: la prova dei codici non scrive su dati altrui.");
  }
  const f: CodiciFixture = {
    corsa,
    unico: gtin13(numero + 1),
    multiplo: gtin13(numero + 2),
    zeriIniziali: upcA(numero + 3),
    assente: gtin13(numero + 4),
    ritirato: gtin13(numero + 5),
    fonteRevocata: gtin13(numero + 6),
    nonPubblicato: gtin13(numero + 7),
    dichiarato: gtin13(numero + 8),
    nomeUnico: `Codice Unico ${corsa}`,
    nomeMultiplo: `Codice Multiplo ${corsa}`,
  };
  const attore = `'${ATTORE}'`;
  const link = (codice: string, vino: string, annata: string, formato: string, fonte: string, entita: string, verifica: string, nota: string) =>
    `perform catalog.gtin_link('${codice}', ${vino}, ${annata}, ${formato}, '${fonte}', null, '${entita}', '${verifica}', null, '${nota}', ${attore});`;
  eseguiSql(`begin;
  insert into catalog.sources (code, name, authorization_status, trust_tier) values
    ('E2E-GTIN', 'Fonte sintetica codici E2E', 'authorized', 3),
    ('E2E-GTIN-REV', 'Fonte sintetica da revocare E2E', 'authorized', 3);
  do $f$
  declare
    p uuid; w_u uuid; w_m uuid; w_np uuid;
    u19 uuid; u19f uuid; m19 uuid; m19a uuid; m19b uuid; m20 uuid;
  begin
    p := catalog.add_manual_producer('${PRODUTTORE_CODICI}', null, 'fixture e2e', ${attore});
    w_u := catalog.add_manual_wine(p, '${f.nomeUnico}', null, null, null, null, null, null, 'fixture e2e', ${attore});
    w_m := catalog.add_manual_wine(p, '${f.nomeMultiplo}', null, null, null, null, null, null, 'fixture e2e', ${attore});
    w_np := catalog.add_manual_wine(p, 'Codice Non Pubblicato ${corsa}', null, null, null, null, null, null, 'fixture e2e', ${attore});
    perform catalog.set_native_publication(w_u, true, null, ${attore});
    perform catalog.set_native_publication(w_m, true, null, ${attore});

    u19 := catalog.add_wine_vintage(w_u, 2019, false, null, null, null, 'fixture e2e', ${attore});
    u19f := catalog.add_wine_format(u19, 750, 1, null, null, null, null, 'fixture e2e', ${attore});
    m19 := catalog.add_wine_vintage(w_m, 2019, false, null, null, null, 'fixture e2e', ${attore});
    m19a := catalog.add_wine_format(m19, 750, 1, null, null, null, null, 'fixture e2e', ${attore});
    m19b := catalog.add_wine_format(m19, 1500, 1, null, null, null, null, 'fixture e2e', ${attore});
    m20 := catalog.add_wine_vintage(w_m, 2020, false, null, null, null, 'fixture e2e', ${attore});

    ${link(f.unico, "w_u", "u19", "u19f", "E2E-GTIN", "formato", "verified", "unico (e2e)")}
    ${link(f.multiplo, "w_m", "m19", "m19a", "E2E-GTIN", "formato", "verified", "multiplo A (e2e)")}
    ${link(f.multiplo, "w_m", "m19", "m19b", "E2E-GTIN", "formato", "verified", "multiplo B (e2e)")}
    ${link(f.multiplo, "w_m", "m20", "null::uuid", "E2E-GTIN", "annata", "declared", "multiplo C, non verificato (e2e)")}
    ${link(f.zeriIniziali, "w_u", "u19", "u19f", "E2E-GTIN", "formato", "verified", "UPC-A (e2e)")}
    ${link(f.dichiarato, "w_m", "m20", "null::uuid", "E2E-GTIN", "annata", "declared", "dichiarato (e2e)")}
    ${link(f.nonPubblicato, "w_np", "null::uuid", "null::uuid", "E2E-GTIN", "vino", "verified", "su identità non pubblicata (e2e)")}
    ${link(f.fonteRevocata, "w_u", "u19", "u19f", "E2E-GTIN-REV", "formato", "verified", "fonte da revocare (e2e)")}
    ${link(f.ritirato, "w_u", "u19", "u19f", "E2E-GTIN", "formato", "verified", "da ritirare (e2e)")}
    perform catalog.gtin_unlink((select id from catalog.external_identifiers where scheme = 'gtin' and value = catalog.gtin_key('${f.ritirato}')),
                                'ritirata nella prova (e2e)', ${attore});
  end $f$;
  commit;`);
  return f;
};

/** La fonte della prova viene revocata / ripristinata (nessun'altra fonte si tocca). */
export const impostaFonteCodici = (stato: "authorized" | "revoked"): void => {
  eseguiSql(`update catalog.sources set authorization_status = '${stato}' where code = 'E2E-GTIN-REV';`);
};

/** Ripristino idempotente: toglie ogni riga creata e ritorna i residui (atteso `RESIDUI_CODICI_ATTESI`). */
export const rimuoviCodici = (): string => {
  eseguiSql(`begin;
  set local session_replication_role = replica;
  update catalog.public_projection_settings set enabled = false;
  -- Solo ciò che nasce dalla fixture: identificatori delle sue fonti o delle sue schede, le schede del suo produttore, gli
  -- eventi del suo attore e le sue fonti. Nient'altro si tocca.
  delete from catalog.external_identifiers where source_id in (select id from catalog.sources where code like 'E2E-GTIN%')
     or wine_id in (select w.id from catalog.wines w join catalog.producers p on p.id = w.producer_id where p.name = '${PRODUTTORE_CODICI}');
  delete from catalog.wine_formats where vintage_id in (select v.id from catalog.wine_vintages v join catalog.wines w on w.id = v.wine_id
    join catalog.producers p on p.id = w.producer_id where p.name = '${PRODUTTORE_CODICI}');
  delete from catalog.wine_vintages where wine_id in (select w.id from catalog.wines w join catalog.producers p on p.id = w.producer_id where p.name = '${PRODUTTORE_CODICI}');
  delete from catalog.wines where producer_id in (select id from catalog.producers where name = '${PRODUTTORE_CODICI}');
  delete from catalog.producers where name = '${PRODUTTORE_CODICI}';
  delete from catalog.canonical_events where actor like '%${ATTORE}%';
  delete from catalog.sources where code like 'E2E-GTIN%';
  commit;`);
  return residuiCodici();
};

/* ------------------------------------------------------------------------------------------------------------- */
/* Immagine sintetica di un EAN-13 (barre vere, nessun file nel repository)                                      */
/* ------------------------------------------------------------------------------------------------------------- */

const L = ["0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011", "0110111", "0001011"];
const G = ["0100111", "0110011", "0011011", "0100001", "0011101", "0111001", "0000101", "0010001", "0001001", "0010111"];
const R = ["1110010", "1100110", "1101100", "1000010", "1011100", "1001110", "1010000", "1000100", "1001000", "1110100"];
const PARITA = ["LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL"];

/** Sequenza di moduli (0/1) di un EAN-13 con le zone di quiete. */
export const moduliEan13 = (codice: string): string => {
  if (!/^\d{13}$/.test(codice)) throw new Error("Serve un EAN-13 di 13 cifre.");
  const prima = Number(codice[0]);
  let moduli = "101";
  for (let i = 0; i < 6; i++) moduli += (PARITA[prima][i] === "L" ? L : G)[Number(codice[i + 1])];
  moduli += "01010";
  for (let i = 0; i < 6; i++) moduli += R[Number(codice[i + 7])];
  return `${moduli}101`;
};

/** PNG in bianco e nero con le barre dell'EAN-13, grande abbastanza per un rilevatore reale. */
export const pngEan13 = (codice: string, modulo = 4, altezza = 160, quiete = 12): Buffer => {
  const moduli = moduliEan13(codice);
  const larghezza = (moduli.length + quiete * 2) * modulo;
  const riga = Buffer.alloc(larghezza * 3, 0xff);
  for (let m = 0; m < moduli.length; m++) {
    if (moduli[m] !== "1") continue;
    for (let k = 0; k < modulo; k++) {
      const x = (m + quiete) * modulo + k;
      riga[x * 3] = 0;
      riga[x * 3 + 1] = 0;
      riga[x * 3 + 2] = 0;
    }
  }
  const bianca = Buffer.alloc(larghezza * 3, 0xff);
  const margine = 24;
  const righe = [...Array(margine).fill(bianca), ...Array(altezza).fill(riga), ...Array(margine).fill(bianca)];
  return pngDaPixel(larghezza, altezza + margine * 2, Buffer.concat(righe));
};
