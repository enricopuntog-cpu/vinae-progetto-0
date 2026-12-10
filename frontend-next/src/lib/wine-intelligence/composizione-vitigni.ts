// WI-EXECUTION-19 / B — la composizione dei vitigni DOCUMENTATA da una fonte, come la restituisce il server (scheda canonica e vino
// collegato). Il server consegna solo composizioni accettate da un curatore, di fonti ancora autorizzate e il cui record non è stato
// ritirato: qui non si deduce, non si completa e non si sostituisce nulla. Una percentuale c'è solo se la fonte la dichiara. Il vitigno
// del dizionario («Nebbiolo») e ciò che la fonte ha scritto («Spanna») restano due cose distinte.

export type VitignoDocumentato = {
  /** Come l'ha scritto la fonte. */
  dichiarato: string;
  /** Il vitigno del dizionario del catalogo; `null` = la fonte lo nomina ma il dizionario non lo conosce (nessun sinonimo inventato). */
  vitigno: string | null;
  /** 0–100, solo se la fonte la documenta. */
  percentuale: number | null;
};

export type ComposizioneVitigni = {
  /** `annata` = valida per quell'annata; `vino` = dichiarata per il vino in generale. Mai l'una al posto dell'altra. */
  livello: "vino" | "annata";
  anno: number | null;
  vitigni: VitignoDocumentato[];
  fonte: string;
  licenza: string | null;
  attribuzione: string | null;
};

const MAX_COMPOSIZIONI = 20;
const MAX_VITIGNI = 20;
const MAX_TESTO = 200;

const pulito = (v: unknown): string =>
  typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_TESTO) : "";

export function leggiComposizioniVitigni(grezzo: unknown): ComposizioneVitigni[] {
  if (!Array.isArray(grezzo)) return [];
  const risultato: ComposizioneVitigni[] = [];
  for (const voce of grezzo.slice(0, MAX_COMPOSIZIONI)) {
    const c = voce as Record<string, unknown> | null;
    if (!c || typeof c !== "object") continue;
    const livello = c.livello === "annata" ? "annata" : c.livello === "vino" ? "vino" : null;
    const fonte = pulito(c.fonte);
    // senza fonte dichiarata non è «documentata»; un livello sconosciuto non si interpreta
    if (!livello || !fonte || !Array.isArray(c.vitigni)) continue;
    const anno = Number.isInteger(c.anno) ? (c.anno as number) : null;
    if (livello === "annata" && anno === null) continue;
    const vitigni: VitignoDocumentato[] = [];
    for (const v of (c.vitigni as unknown[]).slice(0, MAX_VITIGNI)) {
      const x = v as Record<string, unknown> | null;
      const dichiarato = pulito(x?.dichiarato);
      if (!dichiarato) continue;
      const p = x?.percentuale;
      vitigni.push({
        dichiarato,
        vitigno: pulito(x?.vitigno) || null,
        percentuale: typeof p === "number" && Number.isFinite(p) && p > 0 && p <= 100 ? p : null,
      });
    }
    if (vitigni.length === 0) continue;
    risultato.push({
      livello,
      anno: livello === "annata" ? anno : null,
      vitigni,
      fonte,
      licenza: pulito(c.licenza) || null,
      attribuzione: pulito(c.attribuzione) || null,
    });
  }
  return risultato;
}

/** Forma senza accenti né punteggiatura, per dire se «dichiarato» e «vitigno» sono lo stesso nome. */
const forma = (t: string): string =>
  t.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/[^a-z0-9]+/g, " ").trim();

export function stessoNome(v: VitignoDocumentato): boolean {
  return v.vitigno !== null && forma(v.vitigno) === forma(v.dichiarato);
}
