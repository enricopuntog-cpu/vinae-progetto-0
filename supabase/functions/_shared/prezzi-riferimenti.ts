// WI-EXECUTION-15 / D — riferimenti economici di UNA bottiglia, da più fonti, in blocchi SEPARATI. Modulo PURO: niente database,
// rete, orologio implicito o AI. Il calcolo delle soglie, della mediana e dei quartili resta in un solo posto: `valutaPrezzo`
// (regola `realizzati-v1`, invariata) per la stima dalle vendite concluse; qui si aggiungono soltanto riferimenti che NON sono
// vendite e non vengono mai mescolati con essa.
//
// Regole non negoziabili:
// - cinque categorie, cinque significati: vendite concluse (stima), retail pubblicato, ingrosso, prezzi richiesti, risultati
//   d'asta. Nessuna si somma, si media o si «converte» in un'altra; un blocco vuoto resta vuoto, mai zero;
// - stesso vino, STESSA annata esatta, stesso formato e stessa valuta, dentro la finestra: tutto il resto è escluso con il suo
//   motivo (contato, non nascosto). Nessun coefficiente per condizione, formato o annata;
// - l'importo è quello del LOTTO osservato: per bottiglia si divide per le bottiglie del lotto. Il lotto manca solo dove un
//   prezzo è per natura unitario (annuncio, listino al pubblico, vendita Vinea); per asta, ingrosso e transazione, senza lotto
//   l'osservazione è esclusa: dividere per un lotto supposto sarebbe inventare;
// - le commissioni d'asta e la spedizione si mostrano a parte e non entrano mai nel prezzo; le commissioni Vinea non sono
//   nel valore del vino;
// - duplicati: si fondono SOLO con una prova (stessa chiave d'evento documentata dalla fonte). Un evento con importi diversi
//   fra fonti è un conflitto e si esclude. Coincidenze senza prova (stessa categoria, importo e giorno da fonti diverse) non si
//   fondono nei valori ma contano UNA volta sola per le soglie: non gonfiano l'affidabilità;
// - il costo personale arriva solo dalla Cantina del proprietario, si mostra da solo e non entra in alcun calcolo.

import { quantile, REGOLE_VALUTAZIONE, valutaPrezzo, type OsservazionePrezzo, type Valutazione } from "./prezzi-valutazione.ts";

export const CATEGORIE_RIFERIMENTO = [
  "vendita_vinea",
  "richiesto_vinea",
  "richiesto_privato",
  "retail_pubblicato",
  "wholesale",
  "asta_aggiudicata",
  "transazione_conclusa",
] as const;
export type CategoriaRiferimento = (typeof CATEGORIE_RIFERIMENTO)[number];

export type OsservazioneRiferimento = {
  /** Identificativo opaco (serve a non contarla due volte). */
  id: string;
  categoria: CategoriaRiferimento;
  /** Importo del LOTTO osservato, in centesimi. */
  centesimi: number;
  valuta: string;
  osservatoIl: string;
  fonte: string;
  vinoId: string;
  annata: number | null;
  nonMillesimato: boolean;
  formatoMl: number | null;
  lottoBottiglie: number | null;
  imposteIncluse: boolean | null;
  commissioniAstaCents: number | null;
  spedizioneCents: number | null;
  condizione: string | null;
  condizioneBase: "documentata" | "dichiarata" | null;
  /** Presente solo se la fonte documenta che due righe sono lo stesso evento. */
  evento: string | null;
};

export type SoggettoRiferimenti = { vinoId: string; annata: number | null; formatoMl: number | null; valuta: string };

export const REGOLE_RIFERIMENTI = {
  versione: "riferimenti-v1",
  /** Osservazioni distinte minime perché un riferimento (non una stima) mostri un valore centrale. */
  minimoRiferimento: 3,
  finestraGiorni: REGOLE_VALUTAZIONE.finestraGiorni,
  risultatiAstaMostrati: 5,
} as const;

export type MotivoEsclusione =
  | "altro_vino"
  | "annata_diversa"
  | "formato_diverso"
  | "valuta_diversa"
  | "fuori_finestra"
  | "importo_non_valido"
  | "lotto_non_indicato"
  | "imposte_non_confrontabili"
  | "evento_in_conflitto";

export type BloccoRiferimento =
  | { stato: "assente" }
  | { stato: "insufficiente"; conteggio: number; minimo: number }
  | {
      stato: "disponibile";
      medianaCents: number;
      minimoCents: number;
      massimoCents: number;
      conteggio: number;
      fonti: number;
      periodo: { dal: string; al: string };
      /** Solo retail e ingrosso: la base dichiarata delle imposte, mai mescolata. */
      imposte?: "incluse" | "escluse";
    };

export type RisultatoAsta = {
  /** Aggiudicazione per bottiglia (importo del lotto / bottiglie del lotto). */
  aggiudicazioneCents: number;
  /** Commissioni dell'acquirente PER BOTTIGLIA, a parte: mai sommate al prezzo. Nullo se non dichiarate. */
  commissioniCents: number | null;
  lottoBottiglie: number;
  osservatoIl: string;
  fonte: string;
  condizione: string | null;
};

export type BloccoAste =
  | { stato: "assente" }
  | {
      stato: "disponibile";
      conteggio: number;
      /** Solo con almeno `minimoRiferimento` risultati distinti: sotto, si mostrano i fatti, non una sintesi. */
      medianaCents: number | null;
      minimoCents: number;
      massimoCents: number;
      ultimi: RisultatoAsta[];
    };

export type RiferimentiBottiglia = {
  regola: string;
  /** La stima dalle vendite concluse: regola `realizzati-v1`, invariata. */
  realizzato: Valutazione;
  retail: BloccoRiferimento;
  ingrosso: BloccoRiferimento;
  richiesti: BloccoRiferimento;
  aste: BloccoAste;
  /** Costo di acquisto dichiarato dal proprietario: privato, mostrato da solo, mai confrontato qui. */
  costoPersonale: { centesimi: number; valuta: string } | null;
  escluse: Partial<Record<MotivoEsclusione, number>>;
  duplicati: { provati: number; possibili: number };
  /** Condizioni dichiarate fra le vendite concluse del campione: un fatto, mai un coefficiente. */
  condizioni: Record<string, number>;
  condizioniEterogenee: boolean;
  /** Vero se nessuna delle fonti ha prodotto alcun riferimento. */
  nessunDato: boolean;
};

type Normalizzata = { o: OsservazioneRiferimento; perBottigliaCents: number; lotto: number; giorno: string };

const GIORNO_MS = 86_400_000;
/** Categorie dove il prezzo è, per natura, per una bottiglia sola quando il lotto non è indicato. */
/** Tetto dell'importo accettato (1e11 centesimi, quanto ammette il database): oltre, il dato non è credibile. */
const IMPORTO_MASSIMO_CENTS = 100_000_000_000;
const classeDi = (c: CategoriaRiferimento): string =>
  c === "vendita_vinea" || c === "transazione_conclusa" ? "realizzato" : c === "richiesto_vinea" || c === "richiesto_privato" ? "richiesto" : c;
const UNITARIE: ReadonlySet<CategoriaRiferimento> = new Set(["richiesto_vinea", "richiesto_privato", "retail_pubblicato", "vendita_vinea"]);

const mediana = (valori: readonly number[]): number => quantile([...valori].sort((a, b) => a - b), 0.5);

function blocco(
  voci: readonly Normalizzata[],
  imposte?: "incluse" | "escluse",
): BloccoRiferimento {
  if (voci.length === 0) return { stato: "assente" };
  if (voci.length < REGOLE_RIFERIMENTI.minimoRiferimento) {
    return { stato: "insufficiente", conteggio: voci.length, minimo: REGOLE_RIFERIMENTI.minimoRiferimento };
  }
  const prezzi = voci.map((v) => v.perBottigliaCents).sort((a, b) => a - b);
  const date = voci.map((v) => v.o.osservatoIl).sort((a, b) => Date.parse(a) - Date.parse(b));
  return {
    stato: "disponibile",
    medianaCents: quantile(prezzi, 0.5),
    minimoCents: prezzi[0]!,
    massimoCents: prezzi[prezzi.length - 1]!,
    conteggio: voci.length,
    fonti: new Set(voci.map((v) => v.o.fonte)).size,
    periodo: { dal: date[0]!, al: date[date.length - 1]! },
    ...(imposte ? { imposte } : {}),
  };
}

export function valutaRiferimenti(
  soggetto: SoggettoRiferimenti,
  osservazioni: readonly OsservazioneRiferimento[],
  adesso: Date,
  costoPersonale: { centesimi: number; valuta: string } | null = null,
): RiferimentiBottiglia {
  const escluse: Partial<Record<MotivoEsclusione, number>> = {};
  const escludi = (m: MotivoEsclusione) => void (escluse[m] = (escluse[m] ?? 0) + 1);
  const limite = adesso.getTime() - REGOLE_RIFERIMENTI.finestraGiorni * GIORNO_MS;

  // 1. identità, annata esatta, formato, valuta, finestra, importo, lotto: l'osservazione o è di QUESTA bottiglia o è esclusa
  const viste = new Set<string>();
  const comparabili: Normalizzata[] = [];
  for (const o of osservazioni) {
    const chiave = `${o.categoria}|${o.fonte}|${o.id}`;
    if (viste.has(chiave)) continue;
    viste.add(chiave);
    if (o.vinoId !== soggetto.vinoId) {
      escludi("altro_vino");
      continue;
    }
    if (soggetto.annata === null || soggetto.formatoMl === null || o.nonMillesimato || o.annata !== soggetto.annata) {
      escludi("annata_diversa");
      continue;
    }
    if (o.formatoMl !== soggetto.formatoMl) {
      escludi("formato_diverso");
      continue;
    }
    if (o.valuta !== soggetto.valuta) {
      escludi("valuta_diversa");
      continue;
    }
    const quando = Date.parse(o.osservatoIl);
    if (!Number.isFinite(quando) || quando < limite || quando > adesso.getTime()) {
      escludi("fuori_finestra");
      continue;
    }
    if (!Number.isSafeInteger(o.centesimi) || o.centesimi <= 0 || o.centesimi > IMPORTO_MASSIMO_CENTS) {
      escludi("importo_non_valido");
      continue;
    }
    let lotto = o.lottoBottiglie;
    if (lotto === null) {
      if (!UNITARIE.has(o.categoria)) {
        escludi("lotto_non_indicato");
        continue;
      }
      lotto = 1;
    }
    if (!Number.isSafeInteger(lotto) || lotto < 1) {
      escludi("importo_non_valido");
      continue;
    }
    const perBottigliaCents = Math.round(o.centesimi / lotto);
    // un importo che per bottiglia arrotonda a zero non è rappresentabile: fuori, mai uno zero
    if (perBottigliaCents < 1) {
      escludi("importo_non_valido");
      continue;
    }
    comparabili.push({ o, perBottigliaCents, lotto, giorno: o.osservatoIl.slice(0, 10) });
  }

  // 2. duplicati PROVATI: stessa chiave d'evento. Stessi importi = un evento; importi diversi = conflitto, fuori tutti
  let provati = 0;
  const perEvento = new Map<string, Normalizzata[]>();
  const senzaEvento: Normalizzata[] = [];
  for (const n of comparabili) {
    if (n.o.evento) perEvento.set(n.o.evento, [...(perEvento.get(n.o.evento) ?? []), n]);
    else senzaEvento.push(n);
  }
  const distinte: Normalizzata[] = [...senzaEvento];
  for (const gruppo of perEvento.values()) {
    const uguali = gruppo.every((g) => g.o.categoria === gruppo[0]!.o.categoria && g.perBottigliaCents === gruppo[0]!.perBottigliaCents);
    if (!uguali) {
      for (let i = 0; i < gruppo.length; i += 1) escludi("evento_in_conflitto");
      continue;
    }
    // il rappresentante è deterministico: id più piccolo, poi fonte
    const [primo] = [...gruppo].sort((a, b) => (a.o.id < b.o.id ? -1 : a.o.id > b.o.id ? 1 : a.o.fonte < b.o.fonte ? -1 : 1));
    distinte.push(primo!);
    provati += gruppo.length - 1;
  }

  // 3. coincidenze SENZA prova: fonti diverse, stessa categoria, importo, giorno e lotto. Non si fondono nei valori ma contano una volta
  const cluster = new Map<string, Normalizzata[]>();
  for (const n of distinte) {
    // la CLASSE e non la categoria: la stessa vendita riportata come vendita Vinea e come transazione conclusa è una sola
    const k = `${classeDi(n.o.categoria)}|${n.perBottigliaCents}|${n.giorno}|${n.lotto}`;
    cluster.set(k, [...(cluster.get(k) ?? []), n]);
  }
  let possibili = 0;
  // per le soglie si usa un solo rappresentante per cluster con fonti diverse; stessa fonte = vendite distinte e legittime
  const perSoglia: Normalizzata[] = [];
  for (const gruppo of cluster.values()) {
    const perFonte = new Map<string, Normalizzata[]>();
    for (const n of gruppo) perFonte.set(n.o.fonte, [...(perFonte.get(n.o.fonte) ?? []), n]);
    if (perFonte.size > 1) {
      possibili += gruppo.length - [...perFonte.values()].reduce((max, v) => Math.max(max, v.length), 0);
      // si tengono le righe della fonte più numerosa del cluster (ordine deterministico per nome)
      const migliore = [...perFonte.entries()].sort((a, b) => b[1].length - a[1].length || (a[0] < b[0] ? -1 : 1))[0]![1];
      perSoglia.push(...migliore);
    } else {
      perSoglia.push(...gruppo);
    }
  }

  const per = (cat: readonly CategoriaRiferimento[]) => perSoglia.filter((n) => cat.includes(n.o.categoria));

  // 4. stima dalle vendite concluse: il motore invariato; il lotto è già diviso, l'osservazione porta il prezzo per bottiglia
  const realizzatiRighe = per(["vendita_vinea", "transazione_conclusa"]);
  const comePrezzo: OsservazionePrezzo[] = realizzatiRighe.map((n) => ({
    id: n.o.id,
    tipo: "realizzato",
    centesimi: n.perBottigliaCents,
    valuta: n.o.valuta,
    osservatoIl: n.o.osservatoIl,
    fonte: n.o.fonte,
    vinoId: n.o.vinoId,
    annata: n.o.annata,
    formatoMl: n.o.formatoMl,
    condizione: n.o.condizione,
  }));
  const richiestiRighe = per(["richiesto_vinea", "richiesto_privato"]);
  const base = valutaPrezzo(soggetto, comePrezzo, adesso);
  const realizzato: Valutazione = { ...base, richiestiConsiderati: richiestiRighe.length };

  // senza prototipo: le etichette di condizione vengono da una fonte e «constructor» non deve trovare una funzione
  const condizioni: Record<string, number> = Object.create(null);
  for (const n of realizzatiRighe) {
    const c = n.o.condizione ?? "non dichiarata";
    condizioni[c] = (condizioni[c] ?? 0) + 1;
  }

  // 5. riferimenti: ognuno solo con la propria categoria e, dove conta, la propria base d'imposta
  const retailTutte = per(["retail_pubblicato"]);
  const retailOk = retailTutte.filter((n) => n.o.imposteIncluse === true);
  for (let i = retailTutte.length - retailOk.length; i > 0; i -= 1) escludi("imposte_non_confrontabili");
  const ingrossoTutte = per(["wholesale"]);
  const ingrossoOk = ingrossoTutte.filter((n) => n.o.imposteIncluse === false);
  for (let i = ingrossoTutte.length - ingrossoOk.length; i > 0; i -= 1) escludi("imposte_non_confrontabili");

  const righeAste = per(["asta_aggiudicata"]).sort((a, b) => Date.parse(b.o.osservatoIl) - Date.parse(a.o.osservatoIl));
  const aste: BloccoAste =
    righeAste.length === 0
      ? { stato: "assente" }
      : {
          stato: "disponibile",
          conteggio: righeAste.length,
          medianaCents: righeAste.length >= REGOLE_RIFERIMENTI.minimoRiferimento ? mediana(righeAste.map((n) => n.perBottigliaCents)) : null,
          minimoCents: Math.min(...righeAste.map((n) => n.perBottigliaCents)),
          massimoCents: Math.max(...righeAste.map((n) => n.perBottigliaCents)),
          ultimi: righeAste.slice(0, REGOLE_RIFERIMENTI.risultatiAstaMostrati).map((n) => ({
            aggiudicazioneCents: n.perBottigliaCents,
            commissioniCents: n.o.commissioniAstaCents === null ? null : Math.round(n.o.commissioniAstaCents / n.lotto),
            lottoBottiglie: n.lotto,
            osservatoIl: n.o.osservatoIl,
            fonte: n.o.fonte,
            condizione: n.o.condizione,
          })),
        };

  const retail = blocco(retailOk, "incluse");
  const ingrosso = blocco(ingrossoOk, "escluse");
  const richiesti = blocco(richiestiRighe);
  const nessunDato =
    realizzatiRighe.length === 0 &&
    retail.stato === "assente" &&
    ingrosso.stato === "assente" &&
    richiesti.stato === "assente" &&
    aste.stato === "assente";

  return {
    regola: REGOLE_RIFERIMENTI.versione,
    realizzato,
    retail,
    ingrosso,
    richiesti,
    aste,
    costoPersonale:
      costoPersonale &&
      Number.isSafeInteger(costoPersonale.centesimi) &&
      costoPersonale.centesimi >= 0 &&
      costoPersonale.valuta === soggetto.valuta
        ? costoPersonale
        : null,
    escluse,
    duplicati: { provati, possibili },
    condizioni,
    condizioniEterogenee: Object.keys(condizioni).length > 1,
    nessunDato,
  };
}
