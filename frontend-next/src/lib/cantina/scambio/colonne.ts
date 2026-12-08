/**
 * WI-EXECUTION-11 E — colonne dell'inventario, riconoscimento delle intestazioni e validazione di una riga.
 *
 * Pura: nessun accesso a rete, database o provider. L'esito di una riga è una di due cose: i dati normalizzati pronti
 * per la porta autorevole della Cantina, oppure l'elenco dei problemi che l'utente deve correggere. Una cella che non
 * si capisce non viene mai indovinata.
 */

import { FORMATI, FORMATO_STANDARD, MAX_BOTTIGLIE_PER_AGGIUNTA } from "../gruppo";
import { LIMITI_FILE, iniziaConFormula, togliNeutralizzazione } from "./csv";

export const COLONNE = [
  "produttore",
  "nome",
  "annata",
  "regione",
  "paese",
  "tipo",
  "formato",
  "quantita",
  "costo",
  "data_acquisto",
] as const;
export type Colonna = (typeof COLONNE)[number];

/** Le colonne senza le quali una riga non descrive una bottiglia. */
export const COLONNE_OBBLIGATORIE: readonly Colonna[] = ["produttore", "nome", "annata"];

export const INTESTAZIONI_ESPORTAZIONE: Record<Colonna, string> = {
  produttore: "Produttore",
  nome: "Vino",
  annata: "Annata",
  regione: "Regione",
  paese: "Paese",
  tipo: "Tipo",
  formato: "Formato",
  quantita: "Quantità",
  costo: "Costo per bottiglia (EUR)",
  data_acquisto: "Data acquisto",
};

const ALIAS: Record<Colonna, string[]> = {
  produttore: ["produttore", "cantina", "azienda", "producer", "winery", "domaine", "estate", "maker"],
  nome: ["vino", "nome", "nome vino", "etichetta", "wine", "name", "cuvee", "denominazione"],
  annata: ["annata", "anno", "vintage", "year", "millesimo"],
  regione: ["regione", "region", "zona", "area"],
  paese: ["paese", "nazione", "country", "stato", "pays"],
  tipo: ["tipo", "tipologia", "type", "colore", "style", "categoria"],
  formato: ["formato", "format", "size", "capacita", "volume", "bottle size"],
  quantita: ["quantita", "qta", "qty", "quantity", "bottiglie", "pezzi", "numero", "n", "count"],
  costo: ["costo", "prezzo", "costo per bottiglia", "costo per bottiglia eur", "prezzo acquisto", "price", "cost", "paid"],
  data_acquisto: ["data acquisto", "data", "acquistato il", "acquired", "purchase date", "date", "data di acquisto"],
};

/** Minuscole, senza accenti né punteggiatura: «Quantità (n.)» e «quantita n» sono la stessa intestazione. */
export function normalizzaTesto(valore: string): string {
  return valore
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export type Mappatura = Partial<Record<Colonna, number>>;

/**
 * Un'intestazione per colonna: la prima corrispondenza esatta con un alias, altrimenti nessuna. Una colonna del file
 * non è assegnata a due campi. Non si fa corrispondenza «approssimata»: l'utente corregge la mappatura a mano.
 */
export function riconosciColonne(intestazioni: readonly string[]): Mappatura {
  const mappa: Mappatura = {};
  const usate = new Set<number>();
  for (const colonna of COLONNE) {
    const alias = new Set(ALIAS[colonna].map(normalizzaTesto));
    const indice = intestazioni.findIndex((h, i) => !usate.has(i) && alias.has(normalizzaTesto(h)));
    if (indice >= 0) {
      mappa[colonna] = indice;
      usate.add(indice);
    }
  }
  return mappa;
}

export function colonneMancanti(mappa: Mappatura): Colonna[] {
  return COLONNE_OBBLIGATORIE.filter((c) => mappa[c] === undefined);
}

/** Verifica una mappatura scelta a mano: indici nel file, nessuna colonna usata due volte. */
export function mappaturaValida(mappa: Mappatura, numeroColonne: number): boolean {
  const indici = Object.values(mappa).filter((v): v is number => v !== undefined);
  if (indici.some((i) => !Number.isInteger(i) || i < 0 || i >= numeroColonne)) return false;
  return new Set(indici).size === indici.length && colonneMancanti(mappa).length === 0;
}

// -------------------------------------------------------------------------------------------------- valori

export const TIPI = ["Rosso", "Bianco", "Bollicine", "Rosato", "Dolce"] as const;
export type TipoVino = (typeof TIPI)[number];

const TIPO_PER_ALIAS: Record<string, TipoVino> = {
  rosso: "Rosso", red: "Rosso", rouge: "Rosso", tinto: "Rosso", rot: "Rosso",
  bianco: "Bianco", white: "Bianco", blanc: "Bianco", blanco: "Bianco", weiss: "Bianco",
  bollicine: "Bollicine", spumante: "Bollicine", sparkling: "Bollicine", champagne: "Bollicine", franciacorta: "Bollicine",
  prosecco: "Bollicine", cava: "Bollicine", cremant: "Bollicine", "metodo classico": "Bollicine",
  rosato: "Rosato", rose: "Rosato", rosado: "Rosato",
  dolce: "Dolce", sweet: "Dolce", passito: "Dolce", liquoroso: "Dolce", "vino dolce": "Dolce",
};

export function leggiTipo(cella: string): TipoVino | null {
  return TIPO_PER_ALIAS[normalizzaTesto(cella)] ?? null;
}

const FORMATO_PER_NOME: Record<string, string> = {
  split: "0,1875 L", piccolo: "0,1875 L",
  "mezza": "0,375 L", half: "0,375 L", "mezza bottiglia": "0,375 L",
  standard: "0,75 L", bordolese: "0,75 L",
  magnum: "1,5 L",
  "doppio magnum": "3 L", jeroboam: "3 L",
  rehoboam: "4,5 L",
  imperiale: "6 L", imperial: "6 L", methuselah: "6 L",
  salmanazar: "9 L", balthazar: "12 L", nabucodonosor: "15 L", nebuchadnezzar: "15 L",
};

/** Accetta «0,75», «0.75 l», «75 cl», «750 ml», «Magnum»; restituisce il formato canonico o null. */
export function leggiFormato(cella: string): string | null {
  const t = normalizzaTesto(cella);
  if (t === "") return FORMATO_STANDARD;
  if (FORMATO_PER_NOME[t]) return FORMATO_PER_NOME[t]!;
  const m = /^(\d+(?:[.,]\d+)?)\s*(ml|cl|l|lt|litri|litro)?$/.exec(cella.trim().toLowerCase().replace(/\s+/g, " "));
  if (!m) return null;
  let litri = Number(m[1]!.replace(",", "."));
  const unita = m[2] ?? (litri >= 100 ? "ml" : litri >= 10 && litri < 100 ? "cl" : "l");
  if (unita === "ml") litri /= 1000;
  else if (unita === "cl") litri /= 100;
  const canonico = (FORMATI as readonly string[]).find((f) => Math.abs(Number(f.replace(" L", "").replace(",", ".")) - litri) < 1e-9);
  return canonico ?? null;
}

/** «12,50», «12.50», «€ 1.200,00» → centesimi interi; vuoto → null (sconosciuto, mai zero inventato). */
export function leggiCostoCentesimi(cella: string): { ok: true; valore: number | null } | { ok: false } {
  const t = cella.trim().replace(/[€\s]|eur/gi, "");
  if (t === "") return { ok: true, valore: null };
  let numero: string;
  if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(t)) numero = t.replace(/\./g, "").replace(",", ".");
  else if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(t)) numero = t.replace(/,/g, "");
  else if (/^\d+([.,]\d{1,2})?$/.test(t)) numero = t.replace(",", ".");
  else return { ok: false };
  const centesimi = Math.round(Number(numero) * 100);
  if (!Number.isFinite(centesimi) || centesimi < 0 || centesimi > 10_000_000) return { ok: false };
  return { ok: true, valore: centesimi };
}

/** «2021-03-05» o «05/03/2021» → data ISO; vuoto → null; una data impossibile o futura è un errore. */
export function leggiData(cella: string, oggi: Date): { ok: true; valore: string | null } | { ok: false } {
  const t = cella.trim();
  if (t === "") return { ok: true, valore: null };
  let a: number, m: number, g: number;
  let r = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  if (r) [a, m, g] = [Number(r[1]), Number(r[2]), Number(r[3])];
  else if ((r = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(t))) [g, m, a] = [Number(r[1]), Number(r[2]), Number(r[3])];
  else return { ok: false };
  const d = new Date(Date.UTC(a, m - 1, g));
  if (d.getUTCFullYear() !== a || d.getUTCMonth() !== m - 1 || d.getUTCDate() !== g) return { ok: false };
  if (a < 1900 || d.getTime() > oggi.getTime() + 24 * 3600 * 1000) return { ok: false };
  return { ok: true, valore: `${String(a).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(g).padStart(2, "0")}` };
}

const PAESI_PER_NOME: Record<string, string> = {
  italia: "IT", italy: "IT", francia: "FR", france: "FR", spagna: "ES", spain: "ES", espana: "ES",
  germania: "DE", germany: "DE", deutschland: "DE", portogallo: "PT", portugal: "PT",
  "stati uniti": "US", usa: "US", "united states": "US", argentina: "AR", cile: "CL", chile: "CL",
  australia: "AU", "nuova zelanda": "NZ", "new zealand": "NZ", austria: "AT", svizzera: "CH", switzerland: "CH",
  grecia: "GR", greece: "GR", ungheria: "HU", hungary: "HU", slovenia: "SI", croazia: "HR", croatia: "HR",
  "sud africa": "ZA", "south africa": "ZA", giappone: "JP", japan: "JP", canada: "CA", libano: "LB", lebanon: "LB",
};

/** Un codice ISO a due lettere o un nome noto. Sconosciuto → null: la cella non si usa e la riga lo dice. */
export function leggiPaese(cella: string): string | null {
  const t = cella.trim();
  if (/^[A-Za-z]{2}$/.test(t)) return t.toUpperCase();
  return PAESI_PER_NOME[normalizzaTesto(t)] ?? null;
}

// -------------------------------------------------------------------------------------------------- riga

export type RigaNormalizzata = {
  produttore: string;
  nome: string;
  annata: number;
  regione: string;
  paese?: string;
  tipo: TipoVino;
  formato: string;
  quantita: number;
  acquisitionCostCents: number | null;
  acquiredAt: string | null;
};

export type ProblemaRiga = { colonna: Colonna; codice: string; messaggio: string };

export type EsitoRiga =
  | { ok: true; riga: RigaNormalizzata; avvisi: ProblemaRiga[] }
  | { ok: false; problemi: ProblemaRiga[] };

function cella(r: readonly string[], mappa: Mappatura, c: Colonna): string {
  const i = mappa[c];
  return i === undefined ? "" : (r[i] ?? "");
}

/**
 * Valida una riga di dati. `oggi` è un parametro perché la data non sia letta dall'orologio dentro una funzione pura.
 * Le celle di testo libero (produttore, nome, regione) non possono iniziare con un carattere di formula: il file è
 * ambiguo e la scelta spetta a chi lo ha scritto.
 */
export function validaRiga(r: readonly string[], mappa: Mappatura, oggi: Date): EsitoRiga {
  const problemi: ProblemaRiga[] = [];
  const avvisi: ProblemaRiga[] = [];
  const p = (colonna: Colonna, codice: string, messaggio: string) => problemi.push({ colonna, codice, messaggio });

  const testo = (c: Colonna, obbligatorio: boolean, max: number = LIMITI_FILE.lunghezzaCella): string => {
    const grezzo = cella(r, mappa, c);
    const v = togliNeutralizzazione(grezzo).replace(/\s+/g, " ").trim();
    if (iniziaConFormula(v) && grezzo === v) {
      p(c, "formula", "Il valore inizia con =, +, - o @ e potrebbe essere eseguito da un foglio di calcolo: riscrivilo senza.");
      return "";
    }
    if (obbligatorio && v === "") p(c, "obbligatorio", "Campo obbligatorio.");
    if (v.length > max) {
      p(c, "troppo_lungo", `Al massimo ${max} caratteri.`);
      return "";
    }
    return v;
  };

  const produttore = testo("produttore", true, 120);
  const nome = testo("nome", true, 160);
  const regione = testo("regione", false, 80);

  const rawAnnata = cella(r, mappa, "annata").trim();
  let annata = 0;
  if (/^(nv|n\.v\.|s\.a\.|senza annata|non millesimato)$/i.test(rawAnnata)) {
    p("annata", "non_millesimato", "I vini senza annata non sono ancora supportati dall'inserimento: aggiungili a mano.");
  } else if (/^\d{4}$/.test(rawAnnata) && Number(rawAnnata) >= 1800 && Number(rawAnnata) <= 2100) {
    annata = Number(rawAnnata);
    if (annata > oggi.getUTCFullYear() + 1) p("annata", "annata_futura", "L'annata è nel futuro.");
  } else {
    p("annata", "annata_non_valida", "L'annata deve essere un anno di quattro cifre tra 1800 e 2100.");
  }

  let tipo: TipoVino | null = null;
  const rawTipo = cella(r, mappa, "tipo").trim();
  if (rawTipo === "") p("tipo", "obbligatorio", "Indica il tipo: Rosso, Bianco, Bollicine, Rosato o Dolce.");
  else {
    tipo = leggiTipo(rawTipo);
    if (!tipo) p("tipo", "tipo_non_riconosciuto", `Tipo non riconosciuto: «${rawTipo.slice(0, 30)}».`);
  }

  const formato = leggiFormato(cella(r, mappa, "formato"));
  if (formato === null) p("formato", "formato_non_valido", "Formato non riconosciuto: usa ad esempio 0,75 L, 1,5 L o Magnum.");

  const rawQta = cella(r, mappa, "quantita").trim();
  let quantita = 1;
  if (rawQta !== "") {
    if (/^\d+$/.test(rawQta) && Number(rawQta) >= 1 && Number(rawQta) <= MAX_BOTTIGLIE_PER_AGGIUNTA) quantita = Number(rawQta);
    else p("quantita", "quantita_non_valida", `La quantità è un numero intero da 1 a ${MAX_BOTTIGLIE_PER_AGGIUNTA}.`);
  }

  const costo = leggiCostoCentesimi(cella(r, mappa, "costo"));
  if (!costo.ok) p("costo", "costo_non_valido", "Costo non valido: usa un importo come 12,50.");
  const data = leggiData(cella(r, mappa, "data_acquisto"), oggi);
  if (!data.ok) p("data_acquisto", "data_non_valida", "Data non valida o futura: usa AAAA-MM-GG o GG/MM/AAAA.");

  let paese: string | undefined;
  const rawPaese = cella(r, mappa, "paese").trim();
  if (rawPaese !== "") {
    const codice = leggiPaese(rawPaese);
    if (codice) paese = codice;
    else avvisi.push({ colonna: "paese", codice: "paese_non_riconosciuto", messaggio: `Paese non riconosciuto («${rawPaese.slice(0, 30)}»): la bottiglia viene aggiunta senza.` });
  }

  if (problemi.length > 0 || tipo === null || formato === null || !costo.ok || !data.ok) return { ok: false, problemi };
  return {
    ok: true,
    avvisi,
    riga: {
      produttore, nome, annata, regione, ...(paese ? { paese } : {}), tipo, formato, quantita,
      acquisitionCostCents: costo.valore,
      acquiredAt: data.valore,
    },
  };
}
