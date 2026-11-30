// WI-020 — i file che l'analisi lato server delle foto legge dal disco a runtime. Il tracciamento automatico di Next non
// li vede (worker avviato per percorso, core WASM e dati di lingua aperti con `fs`), quindi vanno nella funzione per
// elenco esplicito. Solo le tre varianti LSTM: il motore usa il solo modello LSTM e le varianti storiche non servono.
// Nessun import: questo modulo è letto da `next.config.ts`.

const CORE = "./node_modules/tesseract.js-core";

export const VARIANTI_CORE_OCR = [
  "tesseract-core-lstm",
  "tesseract-core-simd-lstm",
  "tesseract-core-relaxedsimd-lstm",
] as const;

export const FILE_RUNTIME_OCR: string[] = [
  "./node_modules/tesseract.js/package.json",
  "./node_modules/tesseract.js/LICENSE.md",
  "./node_modules/tesseract.js/src/**/*.js",
  `${CORE}/package.json`,
  `${CORE}/LICENSE`,
  ...VARIANTI_CORE_OCR.flatMap((variante) => [`${CORE}/${variante}.js`, `${CORE}/${variante}.wasm`]),
  "./node_modules/@tesseract.js-data/ita/package.json",
  "./node_modules/@tesseract.js-data/ita/4.0.0_best_int/ita.traineddata.gz",
  // dipendenze caricate dal worker; `node-fetch` e `idb-keyval` non servono: Node 22 ha `fetch` e la cache è su disco
  "./node_modules/bmp-js/**/*",
  "./node_modules/is-url/**/*",
  "./node_modules/regenerator-runtime/**/*",
  "./node_modules/wasm-feature-detect/**/*",
  "./node_modules/zlibjs/**/*",
];

/** Versioni e licenze verificate: un aggiornamento le cambia e va riletto prima di accettarlo. */
export const COMPONENTI_RUNTIME_OCR = [
  { pacchetto: "tesseract.js", versione: "7.0.0", licenza: "Apache-2.0" },
  { pacchetto: "tesseract.js-core", versione: "7.0.0", licenza: "Apache-2.0" },
  { pacchetto: "@tesseract.js-data/ita", versione: "1.0.0", licenza: "MIT" },
  { pacchetto: "sharp", versione: "0.35.5", licenza: "Apache-2.0" },
] as const;
