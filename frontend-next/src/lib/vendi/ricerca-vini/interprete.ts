// WI-EXECUTION-14 / C — interprete DETERMINISTICO di una descrizione libera («un rosso toscano», «spumante italiano»).
//
// Non è un modello e non chiama nulla: è una tabella chiusa di parole italiane. Separa SEMPRE cinque cose, perché l'utente
// deve poter vedere che cosa è stato davvero usato per cercare:
//   • vincoli espliciti — colore, stile, luoghi, annata, non millesimato, formato, denominazione: la ricerca li pretende tutti (mai
//     ignorati per «produrre risultati»); più luoghi sono alternative fra loro (OR), tutti i vincoli valgono insieme. Annata, non
//     millesimato e formato valgono sulla STESSA annata registrata del vino: un vino senza quell'annata/formato registrato non risponde;
//   • equivalenze — il termine detto e ciò che il catalogo cerca («toscano» → Toscana, «bollicine» → spumante);
//   • parole del nome — cercano nel nome (produttore + vino): OBBLIGATORIE se sono l'unico criterio, altrimenti solo ORDINANO
//     (alzano la riga in classifica, non escludono);
//   • preferenze dichiarate non applicate — un formato ambiguo (jéroboam, split) o più annate/denominazioni nella stessa richiesta:
//     il motore ne applica una sola, quindi non si sceglie al posto dell'utente;
//   • vitigno (WI-EXECUTION-19) — solo se la parola è nel dizionario chiuso del catalogo (lo stesso del server, sinonimi compresi): diventa il
//     vincolo `p_vitigno` e vale sulla composizione DOCUMENTATA da una fonte, mai sul nome del vino. Una parola che è anche una
//     denominazione o un luogo («brunello», «calabrese»), o che precede «di/d'» («Greco di Tufo», «Nebbiolo d'Alba»), NON diventa un
//     vincolo di vitigno: si applica la denominazione o il luogo, o la parola resta del nome, e l'ambiguità è detta. Un vitigno fuori
//     dal dizionario («Riesling») o il dizionario non disponibile restano dichiarati e cercati solo come parola del nome;
//   • concetti non interpretabili — gusto, abbinamento, prezzo, ecc.: il catalogo non li documenta, quindi non diventano filtri e non
//     producono corrispondenze. Sono detti, mai nascosti.
// Nessun attributo viene inventato: ciò che qui non è nella tabella resta una parola del nome o un concetto dichiarato.

import type { IndiceVitigni } from "./vitigni";

export type Colore = "red" | "white" | "rose";
export type Stile = "still" | "sparkling" | "fortified";

export type Equivalenza = { da: string; a: string };
export type Preferenza = { tipo: "annata" | "formato" | "denominazione"; valore: string };

export type Interpretazione = {
  /** La descrizione come scritta dall'utente (ritagliata). */
  testo: string;
  vincoli: {
    colore: Colore | null;
    stile: Stile | null;
    luoghi: string[];
    parole: string[];
    /** Anno esatto (1950–2049) che il vino deve avere REGISTRATO. */
    annata: number | null;
    /** Vero se la richiesta dice «non millesimato»: il vino deve avere registrata un'annata NV. Mai insieme a `annata`. */
    nonMillesimato: boolean;
    /** Volume della bottiglia in millilitri (750, 1500…), sulla stessa annata registrata. */
    formatoMl: number | null;
    /** Denominazione (attributo del vino o parola del nome), nella forma con cui il catalogo la riporta. */
    denominazione: string | null;
    /** Vitigno del dizionario (nome canonico), da cercare nella composizione documentata. Mai una parola fuori dal dizionario. */
    vitigno: string | null;
  };
  equivalenze: Equivalenza[];
  preferenze: Preferenza[];
  nonInterpretabili: string[];
  /** Vero se c'è almeno un vincolo o una parola da cercare: altrimenti non si chiama il server. */
  eseguibile: boolean;
};

export const LUNGHEZZA_MASSIMA_DESCRIZIONE = 120;
const MAX_LUOGHI = 5;
const MAX_PAROLE = 4;
const LUNGHEZZA_MINIMA_PAROLA = 3;

/** Minuscolo, senza accenti, senza punteggiatura: la stessa forma usata per confrontare le parole. */
export function normalizzaParole(testo: string): string[] {
  return testo
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/['’`]/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
}

const COLORI: Record<string, { colore: Colore; etichetta: string }> = {
  rosso: { colore: "red", etichetta: "rosso" },
  rossi: { colore: "red", etichetta: "rosso" },
  bianco: { colore: "white", etichetta: "bianco" },
  bianchi: { colore: "white", etichetta: "bianco" },
  rosato: { colore: "rose", etichetta: "rosato" },
  rosati: { colore: "rose", etichetta: "rosato" },
  rose: { colore: "rose", etichetta: "rosato" },
};

const STILI: Record<string, { stile: Stile; etichetta: string }> = {
  spumante: { stile: "sparkling", etichetta: "spumante" },
  spumanti: { stile: "sparkling", etichetta: "spumante" },
  bollicine: { stile: "sparkling", etichetta: "spumante" },
  fermo: { stile: "still", etichetta: "fermo" },
  fermi: { stile: "still", etichetta: "fermo" },
  liquoroso: { stile: "fortified", etichetta: "liquoroso" },
  liquorosi: { stile: "fortified", etichetta: "liquoroso" },
  fortificato: { stile: "fortified", etichetta: "liquoroso" },
  fortificati: { stile: "fortified", etichetta: "liquoroso" },
};

// Paesi e regioni nella forma ITALIANA con cui il database li conosce (tabelle di WI-009). La chiave è la forma normalizzata
// (anche più parole); l'aggettivo («toscano») e il nome («toscana») portano allo stesso luogo.
const LUOGHI: Array<{ nome: string; chiavi: string[] }> = [
  { nome: "Italia", chiavi: ["italia", "italiano", "italiani", "italiana", "italiane"] },
  { nome: "Francia", chiavi: ["francia", "francese", "francesi"] },
  { nome: "Spagna", chiavi: ["spagna", "spagnolo", "spagnoli", "spagnola", "spagnole"] },
  { nome: "Germania", chiavi: ["germania", "tedesco", "tedeschi", "tedesca", "tedesche"] },
  { nome: "Portogallo", chiavi: ["portogallo", "portoghese", "portoghesi"] },
  { nome: "Austria", chiavi: ["austria", "austriaco", "austriaci", "austriaca"] },
  { nome: "Svizzera", chiavi: ["svizzera", "svizzero", "svizzeri"] },
  { nome: "Grecia", chiavi: ["grecia"] },
  { nome: "Stati Uniti", chiavi: ["stati uniti", "usa", "americano", "americani", "americana"] },
  { nome: "Argentina", chiavi: ["argentina", "argentino", "argentini"] },
  { nome: "Cile", chiavi: ["cile", "cileno", "cileni", "cilena"] },
  { nome: "Australia", chiavi: ["australia", "australiano", "australiani", "australiana"] },
  { nome: "Nuova Zelanda", chiavi: ["nuova zelanda", "neozelandese", "neozelandesi"] },
  { nome: "Sudafrica", chiavi: ["sudafrica", "sud africa", "sudafricano", "sudafricani"] },
  { nome: "Abruzzo", chiavi: ["abruzzo", "abruzzese", "abruzzesi"] },
  { nome: "Basilicata", chiavi: ["basilicata", "lucano", "lucani"] },
  { nome: "Calabria", chiavi: ["calabria", "calabrese", "calabresi"] },
  { nome: "Campania", chiavi: ["campania", "campano", "campani"] },
  { nome: "Emilia-Romagna", chiavi: ["emilia romagna", "emiliano", "romagnolo", "emiliani"] },
  { nome: "Friuli-Venezia Giulia", chiavi: ["friuli venezia giulia", "friuli", "friulano", "friulani"] },
  { nome: "Lazio", chiavi: ["lazio", "laziale", "laziali"] },
  { nome: "Liguria", chiavi: ["liguria", "ligure", "liguri"] },
  { nome: "Lombardia", chiavi: ["lombardia", "lombardo", "lombardi"] },
  { nome: "Marche", chiavi: ["marche", "marchigiano", "marchigiani"] },
  { nome: "Molise", chiavi: ["molise", "molisano", "molisani"] },
  { nome: "Piemonte", chiavi: ["piemonte", "piemontese", "piemontesi"] },
  { nome: "Puglia", chiavi: ["puglia", "pugliese", "pugliesi"] },
  { nome: "Sardegna", chiavi: ["sardegna", "sardo", "sardi"] },
  { nome: "Sicilia", chiavi: ["sicilia", "siciliano", "siciliani"] },
  { nome: "Toscana", chiavi: ["toscana", "toscano", "toscani"] },
  { nome: "Trentino-Alto Adige", chiavi: ["trentino alto adige", "trentino", "altoatesino", "alto adige"] },
  { nome: "Umbria", chiavi: ["umbria", "umbro", "umbri"] },
  { nome: "Valle d'Aosta", chiavi: ["valle d aosta", "valdostano", "valdostani"] },
  { nome: "Veneto", chiavi: ["veneto", "veneti"] },
  { nome: "Bordeaux", chiavi: ["bordeaux", "bordolese"] },
  { nome: "Borgogna", chiavi: ["borgogna", "bourgogne", "burgundy"] },
  { nome: "Champagne", chiavi: ["champagne"] },
  { nome: "Alsazia", chiavi: ["alsazia", "alsaziano"] },
  { nome: "Loira", chiavi: ["loira"] },
  { nome: "Provenza", chiavi: ["provenza", "provenzale"] },
  { nome: "Rioja", chiavi: ["rioja"] },
  { nome: "California", chiavi: ["california", "californiano", "californiani"] },
  { nome: "Douro", chiavi: ["douro"] },
];

const INDICE_LUOGHI = new Map<string, string>();
for (const l of LUOGHI) for (const k of l.chiavi) INDICE_LUOGHI.set(k, l.nome);
const LUNGHEZZA_MASSIMA_LUOGO = Math.max(...[...INDICE_LUOGHI.keys()].map((k) => k.split(" ").length));

// Concetti che il catalogo canonico non documenta: dichiarati, mai filtri. Una voce per concetto, con l'etichetta mostrata.
const CONCETTI: Array<{ etichetta: string; parole: string[] }> = [
  {
    etichetta: "vitigno",
    parole: [
      "sangiovese", "nebbiolo", "barbera", "merlot", "cabernet", "sauvignon", "chardonnay", "pinot", "syrah", "shiraz",
      "malbec", "tempranillo", "grenache", "garnacha", "montepulciano", "primitivo", "aglianico", "vermentino",
      "trebbiano", "glera", "riesling", "grillo", "nerello", "corvina", "dolcetto", "verdicchio", "fiano", "greco",
      "moscato", "zinfandel", "carmenere", "gamay", "viognier", "chenin", "semillon", "gewurztraminer", "lambrusco",
    ],
  },
  {
    etichetta: "gusto",
    parole: [
      "secco", "dolce", "amabile", "fruttato", "corposo", "tannico", "elegante", "morbido", "leggero", "strutturato",
      "fresco", "minerale", "speziato", "intenso", "persistente", "sapido", "aromatico", "giovane", "complesso",
      "equilibrato", "pieno", "robusto", "profumato", "vellutato",
    ],
  },
  {
    etichetta: "abbinamento",
    parole: ["pesce", "carne", "formaggio", "formaggi", "pasta", "dessert", "aperitivo", "antipasto", "pizza", "risotto", "selvaggina", "abbinare", "abbinamento", "cena"],
  },
  {
    etichetta: "prezzo",
    parole: ["economico", "economici", "costoso", "costosi", "prezzo", "euro", "scontato", "pregiato", "lusso", "regalo"],
  },
  {
    etichetta: "invecchiamento",
    parole: ["invecchiato", "invecchiati", "stagionato", "affinato", "barrique", "riserva", "vecchio"],
  },
  { etichetta: "metodo biologico", parole: ["bio", "biologico", "biologici", "biodinamico", "naturale", "naturali"] },
  { etichetta: "effervescenza parziale (frizzante)", parole: ["frizzante", "frizzanti", "perlato"] },
];
const INDICE_CONCETTI = new Map<string, string>();
for (const c of CONCETTI) for (const p of c.parole) INDICE_CONCETTI.set(p, c.etichetta);

// Formati che hanno UN volume non ambiguo: diventano un vincolo. Jéroboam (3 l in Champagne, 4,5 l a Bordeaux) e «split» (187/200 ml) sono
// ambigui: restano preferenze dichiarate e NON filtrano.
const FORMATI_ML: Record<string, { ml: number; etichetta: string }> = {
  magnum: { ml: 1500, etichetta: "magnum (1,5 l)" },
  mezza: { ml: 375, etichetta: "mezza bottiglia (37,5 cl)" },
  mezzo: { ml: 375, etichetta: "mezza bottiglia (37,5 cl)" },
};
const FORMATI_AMBIGUI: Record<string, string> = {
  jeroboam: "jéroboam (il volume dipende dalla zona)",
  split: "piccola bottiglia (187 o 200 ml)",
};

// Denominazioni note, nella forma con cui il catalogo le riporta (attributo «denominazione» del vino o parte del nome). Tabella chiusa:
// una denominazione fuori da qui resta una parola del nome. Champagne, Rioja, Bordeaux… sono già luoghi.
const DENOMINAZIONI: Array<{ nome: string; chiavi: string[] }> = [
  { nome: "Barolo", chiavi: ["barolo"] },
  { nome: "Barbaresco", chiavi: ["barbaresco"] },
  { nome: "Chianti Classico", chiavi: ["chianti classico"] },
  { nome: "Chianti", chiavi: ["chianti"] },
  { nome: "Brunello di Montalcino", chiavi: ["brunello di montalcino"] },
  { nome: "Brunello", chiavi: ["brunello"] },
  { nome: "Amarone", chiavi: ["amarone"] },
  { nome: "Valpolicella", chiavi: ["valpolicella"] },
  { nome: "Prosecco", chiavi: ["prosecco"] },
  { nome: "Franciacorta", chiavi: ["franciacorta"] },
  { nome: "Soave", chiavi: ["soave"] },
  { nome: "Bolgheri", chiavi: ["bolgheri"] },
  { nome: "Etna", chiavi: ["etna"] },
  { nome: "Taurasi", chiavi: ["taurasi"] },
  { nome: "Pauillac", chiavi: ["pauillac"] },
  { nome: "Margaux", chiavi: ["margaux"] },
  { nome: "Pomerol", chiavi: ["pomerol"] },
  { nome: "Sauternes", chiavi: ["sauternes"] },
  { nome: "Chablis", chiavi: ["chablis"] },
  { nome: "Sancerre", chiavi: ["sancerre"] },
  { nome: "Hermitage", chiavi: ["hermitage"] },
  { nome: "Saint-Julien", chiavi: ["saint julien", "st julien"] },
  { nome: "Saint-Emilion", chiavi: ["saint emilion", "st emilion"] },
  { nome: "Chateauneuf-du-Pape", chiavi: ["chateauneuf du pape"] },
  { nome: "Ribera del Duero", chiavi: ["ribera del duero"] },
  { nome: "Priorat", chiavi: ["priorat"] },
];
const INDICE_DENOMINAZIONI = new Map<string, string>();
for (const d of DENOMINAZIONI) for (const k of d.chiavi) INDICE_DENOMINAZIONI.set(k, d.nome);
const LUNGHEZZA_MASSIMA_DENOMINAZIONE = Math.max(...[...INDICE_DENOMINAZIONI.keys()].map((k) => k.split(" ").length));

// Misure di volume scritte nel testo («75cl», «750 ml», «1,5 l», «0.75 litri»): estratte PRIMA della normalizzazione, perché la virgola
// decimale sparirebbe. Il volume diventa un formato in millilitri.
const MISURA_TESTO = /(\d+(?:[.,]\d+)?)\s*(cl|ml|lt|litri|litro|l)\b/giu;
function volumeMl(numero: string, unita: string): number | null {
  const n = Number.parseFloat(numero.replace(",", "."));
  if (!Number.isFinite(n) || n <= 0) return null;
  const u = unita.toLowerCase();
  const ml = u === "ml" ? n : u === "cl" ? n * 10 : n * 1000;
  const intero = Math.round(ml);
  return Math.abs(ml - intero) < 1e-6 && intero >= 50 && intero <= 100000 ? intero : null;
}

// Parole che non portano informazione: articoli, preposizioni, verbi della richiesta, «vino».
const VUOTE = new Set([
  "un", "uno", "una", "il", "lo", "la", "i", "gli", "le", "di", "del", "dello", "della", "dei", "degli", "delle", "da", "dal",
  "in", "nel", "nella", "con", "per", "su", "tra", "fra", "che", "e", "ed", "o", "ma", "a", "al", "alla", "ai", "alle", "sono",
  "vino", "vini", "cerco", "cerca", "cercare", "voglio", "vorrei", "mi", "serve", "tipo", "bottiglia", "bottiglie", "trovami",
  "produttore", "cantina", "etichetta", "qualcosa", "qualche", "molto", "poco", "piu", "meno", "anche", "senza",
  // preposizioni articolate e apostrofate: l'apostrofo diventa uno spazio, quindi «dell'Etna» lascia «dell» (e «Etna»)
  "dell", "nell", "dall", "all", "sull", "sul", "sulla", "sui", "negli", "nei", "nelle", "dai", "dagli", "dalle", "dalla", "quest", "quell",
]);

const ANNATA = /^(19[5-9]\d|20[0-4]\d)$/;

/**
 * @param vitigni il dizionario dei vitigni del catalogo (vedi `vitigni.ts`). `null` = non disponibile: nessun vitigno diventa un
 *   vincolo e la richiesta lo dichiara.
 */
export function interpretaDomanda(grezzo: string, vitigni: IndiceVitigni | null = null): Interpretazione {
  const testo = grezzo.trim().slice(0, LUNGHEZZA_MASSIMA_DESCRIZIONE);
  // misure di volume: estratte e tolte dal testo prima di separare le parole
  const volumi: Array<{ ml: number | null; scritto: string }> = [];
  const senzaMisure = testo.replace(MISURA_TESTO, (tutto, numero: string, unita: string) => {
    volumi.push({ ml: volumeMl(numero, unita), scritto: tutto.replace(/\s+/g, "") });
    return " ";
  });
  const parole = normalizzaParole(senzaMisure);

  let colore: Colore | null = null;
  let conflittoColore = false;
  let stile: Stile | null = null;
  let conflittoStile = false;
  const luoghi: string[] = [];
  const equivalenze: Equivalenza[] = [];
  const preferenze: Preferenza[] = [];
  const nonInterpretabili: string[] = [];
  const paroleNome: string[] = [];
  const annate: number[] = [];
  const formatiMl: Array<{ ml: number; etichetta: string }> = [];
  const denominazioni: string[] = [];
  const vitigniTrovati: string[] = [];
  let nonMillesimato = false;

  const aggiungiUnica = (lista: string[], v: string) => {
    if (!lista.includes(v)) lista.push(v);
  };
  const aggiungiEquivalenza = (da: string, a: string) => {
    if (da !== a && !equivalenze.some((e) => e.da === da && e.a === a)) equivalenze.push({ da, a });
  };
  // Una chiave di denominazione o di luogo che è anche un nome di vitigno («brunello», «calabrese»): vince la denominazione o il luogo,
  // il vitigno non si impone, e lo si dice.
  const dichiaraOmonimia = (chiave: string, comeCosa: string) => {
    const nome = vitigni?.chiavi.get(chiave);
    if (nome) aggiungiUnica(nonInterpretabili, `«${chiave}» è anche un vitigno (${nome}): applicato come ${comeCosa}, non come vitigno`);
  };

  let i = 0;
  while (i < parole.length) {
    // «non millesimato», «senza annata», «nv»
    if ((parole[i] === "non" && parole[i + 1] === "millesimato") || (parole[i] === "senza" && parole[i + 1] === "annata")) {
      nonMillesimato = true;
      aggiungiEquivalenza(parole.slice(i, i + 2).join(" "), "non millesimato");
      i += 2;
      continue;
    }
    if (parole[i] === "nv") {
      nonMillesimato = true;
      aggiungiEquivalenza("nv", "non millesimato");
      i += 1;
      continue;
    }
    // denominazioni di più parole: si prova prima la sequenza più lunga
    let denominazione: { nome: string; usate: number; testo: string } | null = null;
    for (let n = Math.min(LUNGHEZZA_MASSIMA_DENOMINAZIONE, parole.length - i); n >= 1 && !denominazione; n--) {
      const chiave = parole.slice(i, i + n).join(" ");
      const nome = INDICE_DENOMINAZIONI.get(chiave);
      if (nome) denominazione = { nome, usate: n, testo: chiave };
    }
    if (denominazione) {
      aggiungiUnica(denominazioni, denominazione.nome);
      // l'equivalenza si mostra solo se la forma del catalogo differisce da ciò che è stato scritto («st emilion» → Saint-Emilion)
      if (normalizzaParole(denominazione.nome).join(" ") !== denominazione.testo) aggiungiEquivalenza(denominazione.testo, `denominazione ${denominazione.nome}`);
      dichiaraOmonimia(denominazione.testo, "denominazione");
      i += denominazione.usate;
      continue;
    }
    // luoghi di più parole: si prova prima la sequenza più lunga
    let luogo: { nome: string; usate: number; testo: string } | null = null;
    for (let n = Math.min(LUNGHEZZA_MASSIMA_LUOGO, parole.length - i); n >= 1 && !luogo; n--) {
      const chiave = parole.slice(i, i + n).join(" ");
      const nome = INDICE_LUOGHI.get(chiave);
      if (nome) luogo = { nome, usate: n, testo: chiave };
    }
    if (luogo) {
      aggiungiUnica(luoghi, luogo.nome);
      aggiungiEquivalenza(luogo.testo, luogo.nome);
      dichiaraOmonimia(luogo.testo, "luogo");
      i += luogo.usate;
      continue;
    }
    // vitigno del dizionario: si prova prima la sequenza più lunga («cabernet sauvignon» prima di «cabernet»)
    if (vitigni) {
      let vitigno: { nome: string; usate: number; testo: string } | null = null;
      for (let n = Math.min(vitigni.paroleMassime, parole.length - i); n >= 1 && !vitigno; n--) {
        const chiave = parole.slice(i, i + n).join(" ");
        const nome = vitigni.chiavi.get(chiave);
        if (nome) vitigno = { nome, usate: n, testo: chiave };
      }
      if (vitigno) {
        const dopo = parole[i + vitigno.usate];
        if ((dopo === "di" || dopo === "d") && parole[i + vitigno.usate + 1] !== undefined) {
          // «Greco di Tufo», «Nebbiolo d'Alba»: nome di una denominazione. Non si sceglie al posto dell'utente: il vitigno non è un vincolo.
          aggiungiUnica(nonInterpretabili, `«${vitigno.testo} ${dopo} ${parole[i + vitigno.usate + 1]}»: può essere una denominazione e non il vitigno ${vitigno.nome}: nessun vitigno applicato, ${vitigno.testo} cercato solo come parola del nome`);
          for (const parola of vitigno.testo.split(" ")) if (parola.length >= LUNGHEZZA_MINIMA_PAROLA) aggiungiUnica(paroleNome, parola);
        } else {
          aggiungiUnica(vitigniTrovati, vitigno.nome);
          aggiungiEquivalenza(vitigno.testo, `vitigno ${vitigno.nome}`);
        }
        i += vitigno.usate;
        continue;
      }
    }

    const p = parole[i];
    i++;
    const c = COLORI[p];
    if (c) {
      if (colore && colore !== c.colore) conflittoColore = true;
      colore = c.colore;
      aggiungiEquivalenza(p, c.etichetta);
      continue;
    }
    const s = STILI[p];
    if (s) {
      if (stile && stile !== s.stile) conflittoStile = true;
      stile = s.stile;
      aggiungiEquivalenza(p, s.etichetta);
      continue;
    }
    if (ANNATA.test(p)) {
      if (!annate.includes(Number(p))) annate.push(Number(p));
      continue;
    }
    const f = FORMATI_ML[p];
    if (f) {
      if (!formatiMl.some((x) => x.ml === f.ml)) formatiMl.push(f);
      continue;
    }
    const ambiguo = FORMATI_AMBIGUI[p];
    if (ambiguo) {
      if (!preferenze.some((x) => x.tipo === "formato" && x.valore === ambiguo)) preferenze.push({ tipo: "formato", valore: ambiguo });
      continue;
    }
    const concetto = INDICE_CONCETTI.get(p);
    if (concetto) {
      // Il vitigno non è un attributo del catalogo (LWIN-7 non lo fornisce): la parola si cerca SOLO come parola del nome,
      // perché spesso fa parte del nome del vino, e l'utente lo legge così. Gli altri concetti non producono nulla.
      if (concetto === "vitigno") {
        aggiungiUnica(
          nonInterpretabili,
          vitigni
            ? `vitigno «${p}»: non individua un vitigno del dizionario del catalogo, cercato solo come parola del nome`
            : `vitigno «${p}»: dizionario dei vitigni non disponibile, cercato solo come parola del nome`,
        );
        aggiungiUnica(paroleNome, p);
      } else {
        aggiungiUnica(nonInterpretabili, `${concetto}: «${p}» (non documentato dal catalogo)`);
      }
      continue;
    }
    if (VUOTE.has(p) || p.length < LUNGHEZZA_MINIMA_PAROLA || /^\d+$/.test(p)) continue;
    aggiungiUnica(paroleNome, p);
  }

  // Colori o stili in contrasto: nessuno dei due diventa un filtro (non si sceglie al posto dell'utente), ma lo si dice.
  if (conflittoColore) {
    colore = null;
    nonInterpretabili.push("colori in contrasto: nessuno applicato");
  }
  if (conflittoStile) {
    stile = null;
    nonInterpretabili.push("stili in contrasto: nessuno applicato");
  }

  // misure di volume: un volume valido è un formato; uno non valido (es. «3 l» fuori dal catalogo non esiste, «0,3 cl») resta dichiarato
  for (const v of volumi) {
    if (v.ml === null) {
      if (!preferenze.some((x) => x.tipo === "formato" && x.valore === v.scritto)) preferenze.push({ tipo: "formato", valore: v.scritto });
    } else if (!formatiMl.some((x) => x.ml === v.ml)) {
      formatiMl.push({ ml: v.ml, etichetta: v.scritto });
    }
  }
  // Il motore applica UN'annata, UN formato, UNA denominazione. Più valori diversi nella stessa richiesta: nessuno si applica
  // (non si sceglie al posto dell'utente) e lo si dice.
  let annata: number | null = null;
  if (annate.length === 1) annata = annate[0];
  else if (annate.length > 1) nonInterpretabili.push(`più annate (${annate.join(", ")}): nessuna applicata`);
  let formatoMl: number | null = null;
  if (formatiMl.length === 1) formatoMl = formatiMl[0].ml;
  else if (formatiMl.length > 1) nonInterpretabili.push(`più formati (${formatiMl.map((x) => x.etichetta).join(", ")}): nessuno applicato`);
  let denominazioneScelta: string | null = null;
  if (denominazioni.length === 1) denominazioneScelta = denominazioni[0];
  else if (denominazioni.length > 1) nonInterpretabili.push(`più denominazioni (${denominazioni.join(", ")}): nessuna applicata`);
  let vitigno: string | null = null;
  if (vitigniTrovati.length === 1) vitigno = vitigniTrovati[0];
  else if (vitigniTrovati.length > 1) nonInterpretabili.push(`più vitigni (${vitigniTrovati.join(", ")}): nessuno applicato`);
  if (annata !== null && nonMillesimato) {
    annata = null;
    nonMillesimato = false;
    nonInterpretabili.push("annata e «non millesimato» insieme sono una contraddizione: nessuno dei due applicato");
  }

  const vincoli = {
    colore,
    stile,
    luoghi: luoghi.slice(0, MAX_LUOGHI),
    parole: paroleNome.slice(0, MAX_PAROLE),
    annata,
    nonMillesimato,
    formatoMl,
    denominazione: denominazioneScelta,
    vitigno,
  };
  if (luoghi.length > MAX_LUOGHI) nonInterpretabili.push(`troppi luoghi: usati i primi ${MAX_LUOGHI}`);
  if (paroleNome.length > MAX_PAROLE) nonInterpretabili.push(`troppe parole: usate le prime ${MAX_PAROLE}`);

  return {
    testo,
    vincoli,
    equivalenze: conflittoColore || conflittoStile
      ? equivalenze.filter((e) => !(conflittoColore && ["rosso", "bianco", "rosato"].includes(e.a)) && !(conflittoStile && ["spumante", "fermo", "liquoroso"].includes(e.a)))
      : equivalenze,
    preferenze,
    nonInterpretabili,
    eseguibile: Boolean(
      vincoli.colore || vincoli.stile || vincoli.luoghi.length > 0 || vincoli.parole.length > 0 || vincoli.annata !== null ||
        vincoli.nonMillesimato || vincoli.formatoMl !== null || vincoli.denominazione !== null || vincoli.vitigno !== null,
    ),
  };
}
