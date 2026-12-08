// WI-EXECUTION-14 / C — interprete DETERMINISTICO di una descrizione libera («un rosso toscano», «spumante italiano»).
//
// Non è un modello e non chiama nulla: è una tabella chiusa di parole italiane. Separa SEMPRE cinque cose, perché l'utente
// deve poter vedere che cosa è stato davvero usato per cercare:
//   • vincoli espliciti — colore, stile, luoghi: la ricerca li pretende tutti (mai ignorati per «produrre risultati»); più luoghi
//     sono alternative fra loro (OR), colore/stile/luogo valgono insieme;
//   • equivalenze — il termine detto e ciò che il catalogo cerca («toscano» → Toscana, «bollicine» → spumante);
//   • parole del nome — cercano nel nome (produttore + vino): OBBLIGATORIE se sono l'unico criterio, altrimenti solo ORDINANO
//     (alzano la riga in classifica, non escludono);
//   • preferenze dichiarate — annata e formato: il catalogo canonico non li ha, quindi NON filtrano;
//   • concetti non interpretabili — vitigno, gusto, abbinamento, prezzo, ecc.: il catalogo non li documenta, quindi non
//     diventano filtri e non producono corrispondenze. Sono detti, mai nascosti.
// Nessun attributo viene inventato: ciò che qui non è nella tabella resta una parola del nome o un concetto dichiarato.

export type Colore = "red" | "white" | "rose";
export type Stile = "still" | "sparkling" | "fortified";

export type Equivalenza = { da: string; a: string };
export type Preferenza = { tipo: "annata" | "formato"; valore: string };

export type Interpretazione = {
  /** La descrizione come scritta dall'utente (ritagliata). */
  testo: string;
  vincoli: {
    colore: Colore | null;
    stile: Stile | null;
    luoghi: string[];
    parole: string[];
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

const FORMATI: Record<string, string> = {
  magnum: "magnum (1,5 l)",
  jeroboam: "jéroboam",
  mezza: "mezza bottiglia",
  mezzo: "mezza bottiglia",
  split: "piccola bottiglia",
};

// Parole che non portano informazione: articoli, preposizioni, verbi della richiesta, «vino».
const VUOTE = new Set([
  "un", "uno", "una", "il", "lo", "la", "i", "gli", "le", "di", "del", "dello", "della", "dei", "degli", "delle", "da", "dal",
  "in", "nel", "nella", "con", "per", "su", "tra", "fra", "che", "e", "ed", "o", "ma", "a", "al", "alla", "ai", "alle", "sono",
  "vino", "vini", "cerco", "cerca", "cercare", "voglio", "vorrei", "mi", "serve", "tipo", "bottiglia", "bottiglie", "trovami",
  "produttore", "cantina", "etichetta", "qualcosa", "qualche", "molto", "poco", "piu", "meno", "anche", "senza",
  // preposizioni articolate e apostrofate: l'apostrofo diventa uno spazio, quindi «dell'Etna» lascia «dell» (e «Etna»)
  "dell", "nell", "dall", "all", "sull", "sul", "sulla", "sui", "negli", "nei", "nelle", "dai", "dagli", "dalle", "dalla", "quest", "quell",
]);

// Misure scritte attaccate («75cl», «750ml», «1,5l» → «1 5l»): sono un formato, non una parola del nome.
const MISURA = /^\d+(cl|ml|l|lt)$/;

const ANNATA = /^(19[5-9]\d|20[0-4]\d)$/;

export function interpretaDomanda(grezzo: string): Interpretazione {
  const testo = grezzo.trim().slice(0, LUNGHEZZA_MASSIMA_DESCRIZIONE);
  const parole = normalizzaParole(testo);

  let colore: Colore | null = null;
  let conflittoColore = false;
  let stile: Stile | null = null;
  let conflittoStile = false;
  const luoghi: string[] = [];
  const equivalenze: Equivalenza[] = [];
  const preferenze: Preferenza[] = [];
  const nonInterpretabili: string[] = [];
  const paroleNome: string[] = [];

  const aggiungiUnica = (lista: string[], v: string) => {
    if (!lista.includes(v)) lista.push(v);
  };
  const aggiungiEquivalenza = (da: string, a: string) => {
    if (da !== a && !equivalenze.some((e) => e.da === da && e.a === a)) equivalenze.push({ da, a });
  };

  let i = 0;
  while (i < parole.length) {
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
      i += luogo.usate;
      continue;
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
      if (!preferenze.some((x) => x.tipo === "annata" && x.valore === p)) preferenze.push({ tipo: "annata", valore: p });
      continue;
    }
    const f = FORMATI[p];
    if (f) {
      if (!preferenze.some((x) => x.tipo === "formato" && x.valore === f)) preferenze.push({ tipo: "formato", valore: f });
      continue;
    }
    if (MISURA.test(p)) {
      if (!preferenze.some((x) => x.tipo === "formato" && x.valore === p)) preferenze.push({ tipo: "formato", valore: p });
      continue;
    }
    const concetto = INDICE_CONCETTI.get(p);
    if (concetto) {
      // Il vitigno non è un attributo del catalogo (LWIN-7 non lo fornisce): la parola si cerca SOLO come parola del nome,
      // perché spesso fa parte del nome del vino, e l'utente lo legge così. Gli altri concetti non producono nulla.
      if (concetto === "vitigno") {
        aggiungiUnica(nonInterpretabili, `vitigno «${p}»: il catalogo non lo documenta, cercato solo come parola del nome`);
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

  const vincoli = {
    colore,
    stile,
    luoghi: luoghi.slice(0, MAX_LUOGHI),
    parole: paroleNome.slice(0, MAX_PAROLE),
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
    eseguibile: Boolean(vincoli.colore || vincoli.stile || vincoli.luoghi.length > 0 || vincoli.parole.length > 0),
  };
}
