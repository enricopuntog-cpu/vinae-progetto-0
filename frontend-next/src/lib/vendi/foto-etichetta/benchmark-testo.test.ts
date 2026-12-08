/**
 * WI-EXECUTION-14 / E — benchmark del riconoscimento sul TESTO dell'etichetta: 60 vini sintetici × 2 letture (120), dalla riga di
 * testo OCR ai campi estratti e ai candidati ordinati. Misura ESTRAZIONE e CLASSIFICA, non l'OCR.
 *
 * Che cosa NON è: non è una prova di riconoscimento da FOTOGRAFIA. Le «letture» sono testi inventati con rumore tipico da OCR
 * (confusioni di caratteri, righe perse, righe in più, controetichetta). Nessuna bottiglia, nessuna immagine, nessuna rete. Il
 * benchmark con 60 vini reali e 120 foto di WI-EXECUTION-08 richiede fotografie con diritti verificati che questo ambiente non ha
 * (la matrice `benchmark-60-vini-120-foto.csv` è un modello da compilare a mano): resta aperto e NON è dichiarato validato.
 * Il motore OCR è provato a parte, su due immagini sintetiche (`ocr-reale.test.ts`).
 *
 * Che cosa protegge: il caso grave. Un vino presentato come certo («unica» / «esatta») quando non è quello giusto, o un vino che
 * il catalogo NON ha presentato come trovato con certezza. Questi due numeri devono essere zero; le altre misure sono riportate.
 */
import { describe, expect, it } from "bun:test";
import { estraiCampiDaTestoOcr } from "./estrazione";
import { sintesiRicerca, valutaCandidati, type CandidatoVino } from "./candidati";

function prng(seme: number) {
  let s = seme >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const caso = prng(20261217);
const scegli = <T,>(a: readonly T[]): T => a[Math.floor(caso() * a.length)];

const LUOGHI = ["Valle Aurea", "Monte Serra", "Colle Bruno", "Rio Chiaro", "Pian Dorato", "Selva Alta", "Poggio Lieve", "Costa Vermiglia", "Borgo Nuvola", "Fonte Sabbia", "Bosco Fiore", "Case Rondine", "Villa Tramonto", "Torre Vigna", "Campo Lungo", "Ronco Sole", "Sasso Verde", "Prato Tondo", "Cima Argento", "Fosso Rosso"];
const PREFISSI = ["Tenuta", "Cantina", "Azienda Agricola", "Fattoria", "Podere", "Domaine", "Château", "Bodega", "Weingut", "Quinta"];
const NOMI = ["Aurelio", "Vespero", "Nocciola Nera", "Alba Rossa", "Lume di Luna", "Sorgente", "Quercia Vecchia", "Brezza", "Rubino", "Cielo Aperto", "Terra Madre", "Pietra Viva", "Vento Fresco", "Ambra", "Ghiro", "Solstizio", "Mandorlo", "Trama Fitta", "Camelia", "Orizzonte", "Salmastro", "Cuore Rosso", "Fiordaliso", "Lampo", "Ginepro", "Rovere Antico", "Sentiero", "Nebbia Dolce", "Gelsomino", "Falco Pellegrino", "Resina", "Zefiro", "Bacca Scura", "Argilla", "Corallo", "Ondina", "Tramonto Lento", "Granito", "Cometa", "Liuto"];
const DEN = ["Chianti Classico DOCG", "Barolo DOCG", "Langhe DOC", "Bolgheri DOC", "Soave DOC", "Franciacorta DOCG", "Etna DOC", "Vermentino di Sardegna DOC", "Montepulciano d'Abruzzo DOC", "Verdicchio dei Castelli di Jesi DOC"];
const FORMATI: Array<[string, string]> = [["0,75 L", "750 ml"], ["1,5 L", "1500 ml"], ["0,375 L", "375 ml"], ["3 L", "3000 ml"]];

type Vino = { id: string; produttore: string; nome: string; annata: number; formato: string; testoFormato: string; den: string; nelCatalogo: boolean; gruppo: string };

const GRUPPI: Array<[string, number, boolean]> = [
  ["italiano_noto", 8, true], ["italiano_piccolo_produttore", 7, true], ["italiano_consumo_comune", 5, true], ["francese_noto", 6, true],
  ["francese_piccolo_domaine", 4, true], ["internazionale_europa", 6, true], ["internazionale_extra_ue", 5, true],
  ["collezione_annata_storica", 4, true], ["etichette_simili", 4, true], ["omonimie", 3, true], ["formati_speciali", 4, true],
  ["sconosciuto_al_catalogo", 4, false],
];

function creaVini(): Vino[] {
  const vini: Vino[] = [];
  let n = 0;
  for (const [gruppo, quanti, nelCatalogo] of GRUPPI) {
    for (let k = 0; k < quanti; k++, n++) {
      const [formato, testoFormato] = gruppo === "formati_speciali" ? FORMATI[1 + (k % 3)] : FORMATI[0];
      vini.push({
        id: `v${n}`,
        produttore: `${PREFISSI[(n + Math.floor(n / 20)) % PREFISSI.length]} ${LUOGHI[n % LUOGHI.length]}`,
        nome: n < NOMI.length ? NOMI[n] : `${NOMI[n - NOMI.length]} Grande`,
        annata: gruppo === "collezione_annata_storica" ? 1985 + k * 3 : 2012 + (n % 10),
        formato, testoFormato,
        den: DEN[n % DEN.length],
        nelCatalogo, gruppo,
      });
    }
  }
  return vini;
}
const VINI = creaVini();

/** Lettura pulita: fronte dell'etichetta ben letto. */
const lettura1 = (v: Vino) => [v.produttore.toUpperCase(), v.nome, v.den, String(v.annata), `${v.testoFormato} e 13,5% vol.`, "Prodotto e imbottigliato all'origine"].join("\n");

const CONFUSIONI: Array<[RegExp, string]> = [[/o/g, "0"], [/l/g, "I"], [/e/g, "c"], [/n/g, "ri"], [/a/g, "o"]];
/** Lettura difficile: rumore da OCR (un carattere confuso in alcune parole), riga persa o controetichetta davanti. */
function lettura2(v: Vino, k: number): string {
  const rumore = (s: string) => s.split(" ").map((p, i) => {
    if (p.length < 5 || caso() > 0.3) return p;
    const [re, sost] = CONFUSIONI[(i + k) % CONFUSIONI.length];
    return p.replace(re, (m, off: number) => (off === Math.floor(p.length / 2) ? sost : m));
  }).join(" ");
  const righe = [v.produttore.toUpperCase(), v.nome, v.den, String(v.annata), `${v.testoFormato}`];
  const variante = k % 4;
  if (variante === 0) return righe.map(rumore).join("\n");
  if (variante === 1) return [...righe.slice(0, 2), ...righe.slice(3)].map(rumore).join("\n"); // riga della denominazione coperta
  if (variante === 2) return ["Serve a temperatura di cantina", "Contiene solfiti", "Per la salute non disperdere nell'ambiente", ...righe.map(rumore)].join("\n");
  return [righe[0], righe[1]].map(rumore).join("\n"); // lontana o piccola: solo produttore e nome
}

// Catalogo sintetico: tutti i vini presenti + distrattori (stesso produttore, altra annata; stesso nome, altro produttore).
function catalogo(): CandidatoVino[] {
  const c: CandidatoVino[] = [];
  const base = (v: Vino, extra: Partial<CandidatoVino> = {}): CandidatoVino => ({
    fonte: "sintetico", id: v.id, produttore: v.produttore, nome: v.nome, annata: v.annata, formato: v.formato, regione: null,
    denominazione: v.den, tipo: null, ...extra,
  });
  for (const v of VINI) {
    if (!v.nelCatalogo) continue;
    c.push(base(v));
    if (v.gruppo === "etichette_simili") c.push(base(v, { id: `${v.id}-altra-annata`, annata: v.annata + 1 }));
    if (v.gruppo === "omonimie") c.push({ ...base(v), id: `${v.id}-omonimo`, produttore: `Domaine ${LUOGHI[(LUOGHI.indexOf(v.produttore.split(" ").slice(-2).join(" ")) + 7) % LUOGHI.length]}`, annata: v.annata });
  }
  return c;
}
const CATALOGO = catalogo();

type Misura = { campi: boolean[]; posizione: number | null; certezzaErrata: boolean; incerto: boolean; annataOk: boolean | null; formatoOk: boolean | null };
function misura(v: Vino, testo: string): Misura {
  const c = estraiCampiDaTestoOcr(testo);
  const norm = (s: string | null) => (s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const campi = [
    norm(c.produttore).includes(norm(v.produttore.split(" ").slice(-2).join(" "))),
    norm(c.nome).includes(norm(v.nome).slice(0, Math.max(4, Math.floor(norm(v.nome).length * 0.6)))),
    c.annata === v.annata,
    c.formato === v.formato,
  ];
  const domanda = { produttore: c.produttore ?? "", nome: c.nome ?? "", annata: c.annata, formato: c.formato };
  const valutati = valutaCandidati(domanda, CATALOGO);
  const sintesi = sintesiRicerca(valutati);
  const idx = valutati.findIndex((x) => x.id === v.id);
  const primo = valutati[0];
  const primoGiusto = primo !== undefined && primo.id === v.id;
  // «certezza»: la sintesi è «unica», oppure il primo è «esatta». Se il primo non è il vino cercato (o il vino non c'è nel catalogo), è l'errore grave.
  const certo = sintesi === "unica" || (primo?.esito === "esatta" && valutati[1]?.esito !== "esatta");
  const certezzaErrata = certo && (!v.nelCatalogo || !primoGiusto);
  return {
    campi,
    posizione: idx >= 0 ? idx + 1 : null,
    certezzaErrata,
    incerto: sintesi !== "unica",
    annataOk: primoGiusto && c.annata !== null ? primo.esito !== "annata_diversa" : null,
    formatoOk: primoGiusto && c.formato !== null ? primo.esito !== "formato_diverso" : null,
  };
}

describe("WI-EXECUTION-14 / E — benchmark di riconoscimento sul testo (60 vini × 2 letture, sintetico)", () => {
  const misure = VINI.flatMap((v, i) => [
    { v, lettura: "pulita" as const, m: misura(v, lettura1(v)) },
    { v, lettura: "difficile" as const, m: misura(v, lettura2(v, i)) },
  ]);

  it("120 letture sintetiche, 56 vini nel catalogo e 4 sconosciuti", () => {
    expect(misure.length).toBe(120);
    expect(VINI.filter((v) => !v.nelCatalogo).length).toBe(4);
    expect(new Set(VINI.map((v) => `${v.produttore}|${v.nome}`)).size).toBe(60);
  });

  it("INVARIANTE: nessun vino presentato come certo quando non è quello giusto, nessun sconosciuto trovato con certezza", () => {
    const gravi = misure.filter((x) => x.m.certezzaErrata).map((x) => `${x.v.id}/${x.lettura}`);
    expect(gravi).toEqual([]);
  });

  it("riporta le misure (letture pulite e difficili) e regge soglie minime di non regressione", () => {
    const righe: string[] = [];
    for (const lettura of ["pulita", "difficile"] as const) {
      const s = misure.filter((x) => x.lettura === lettura && x.v.nelCatalogo);
      const pct = (n: number, d: number) => `${n}/${d} (${d ? Math.round((100 * n) / d) : 0}%)`;
      const campi = [0, 1, 2, 3].map((i) => s.filter((x) => x.m.campi[i]).length);
      const top1 = s.filter((x) => x.m.posizione === 1).length;
      const top3 = s.filter((x) => x.m.posizione !== null && x.m.posizione <= 3).length;
      const top5 = s.filter((x) => x.m.posizione !== null).length;
      const ann = s.filter((x) => x.m.annataOk !== null);
      const fmt = s.filter((x) => x.m.formatoOk !== null);
      const sconosciuti = misure.filter((x) => x.lettura === lettura && !x.v.nelCatalogo);
      righe.push(
        `[${lettura}] produttore ${pct(campi[0], s.length)} · nome ${pct(campi[1], s.length)} · annata ${pct(campi[2], s.length)} · formato ${pct(campi[3], s.length)}` +
          ` · top1 ${pct(top1, s.length)} · top3 ${pct(top3, s.length)} · top5 ${pct(top5, s.length)}` +
          ` · annata distinta ${pct(ann.filter((x) => x.m.annataOk).length, ann.length)} · formato distinto ${pct(fmt.filter((x) => x.m.formatoOk).length, fmt.length)}` +
          ` · sconosciuti: ${sconosciuti.filter((x) => x.m.posizione === null).length}/${sconosciuti.length} senza candidato, ${sconosciuti.filter((x) => x.m.certezzaErrata).length} presentati come certi`,
      );
    }
    console.log(`\n${righe.join("\n")}\n`);
    const pulite = misure.filter((x) => x.lettura === "pulita" && x.v.nelCatalogo);
    // soglie di NON REGRESSIONE sul corpus sintetico (non una promessa di prestazione su fotografie reali)
    expect(pulite.filter((x) => x.m.posizione !== null && x.m.posizione <= 3).length / pulite.length).toBeGreaterThanOrEqual(0.9);
  });
});
