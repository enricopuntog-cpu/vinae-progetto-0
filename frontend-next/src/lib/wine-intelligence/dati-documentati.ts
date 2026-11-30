// WI-020 — lettura dei dati documentati del catalogo: rivendicazioni ACCETTATE da una persona, di fonti ancora
// autorizzate. È la forma comune della scheda vino e del vino collegato ad annunci e Cantina. Elenco chiuso di
// attributi, valori solo testuali o numerici, mai riferimenti di ricerca (hanno diritti propri e restano al curatore).

export const ETICHETTE_ATTRIBUTO = {
  grapes: "Vitigni",
  alcohol_pct: "Gradazione (% vol)",
  tasting_notes: "Note di degustazione",
  drinking_window: "Finestra di beva",
  aging_potential_years: "Potenziale di invecchiamento (anni)",
  service_temperature_c: "Temperatura di servizio (°C)",
  food_pairings: "Abbinamenti",
  producer_website: "Sito del produttore",
  bottle_volume_note: "Nota sul formato",
} as const;
export type AttributoDocumentato = keyof typeof ETICHETTE_ATTRIBUTO;

export type DatoDocumentato = {
  attributo: AttributoDocumentato;
  etichetta: string;
  valore: string;
  fonte: string;
  annata: number | null;
  /** Come registrati sulla fonte di QUESTO dato. Assente = non registrato: nessun diritto di riuso è presunto. */
  licenza: string | null;
  licenzaUrl: string | null;
  attribuzione: string | null;
  fonteUrl: string | null;
};

const MAX_DATI = 20;
const MAX_VALORE = 300;

const pulito = (v: string): string => v.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_VALORE);

const semplice = (v: unknown): v is string | number => typeof v === "string" || (typeof v === "number" && Number.isFinite(v));

/** Testo leggibile di un valore JSON: elenco, scalare oppure intervallo «da/a»; ogni altra forma si scarta. */
function leggibile(v: unknown): string {
  if (Array.isArray(v)) return pulito(v.filter(semplice).join(", "));
  if (semplice(v)) return pulito(String(v));
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    const da = o.from ?? o.min ?? o.da;
    const a = o.to ?? o.max ?? o.a;
    if (semplice(da) && semplice(a)) return pulito(`${da}–${a}`);
  }
  return "";
}

const testo = (v: unknown): string | null => (typeof v === "string" && pulito(v) ? pulito(v) : null);

/** Solo indirizzi `https` senza credenziali: ciò che diventa un collegamento nella pagina. */
function indirizzo(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 500) return null;
  try {
    const u = new URL(v);
    return u.protocol === "https:" && !u.username && !u.password ? u.href : null;
  } catch {
    return null;
  }
}

export function leggiDatiDocumentati(grezzo: unknown): DatoDocumentato[] {
  if (!Array.isArray(grezzo)) return [];
  const dati: DatoDocumentato[] = [];
  for (const voce of grezzo.slice(0, MAX_DATI)) {
    const d = voce as Record<string, unknown> | null;
    const attributo = d?.attributo;
    if (typeof attributo !== "string" || !Object.hasOwn(ETICHETTE_ATTRIBUTO, attributo)) continue;
    const valore = leggibile(d!.valore);
    const fonte = typeof d!.fonte === "string" ? pulito(d!.fonte) : "";
    // senza fonte dichiarata un dato non è «documentato»
    if (!valore || !fonte) continue;
    dati.push({
      attributo: attributo as AttributoDocumentato,
      etichetta: ETICHETTE_ATTRIBUTO[attributo as AttributoDocumentato],
      valore,
      fonte,
      annata: Number.isInteger(d!.annata) ? (d!.annata as number) : null,
      licenza: testo(d!.licenza),
      licenzaUrl: indirizzo(d!.licenza_url),
      attribuzione: testo(d!.attribuzione),
      fonteUrl: indirizzo(d!.fonte_url),
    });
  }
  return dati;
}
