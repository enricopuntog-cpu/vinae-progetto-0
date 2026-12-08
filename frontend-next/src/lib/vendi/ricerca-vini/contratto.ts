// WI-006B — contratto unico del risultato di ricerca, riusabile da vendita manuale, foto
// dell'etichetta, Cantina e Sommelier. È una PROIEZIONE del candidato valutato: distingue
// identità del vino, annata, formato, provenienza del dato, qualità della corrispondenza e
// ciò che la fonte non fornisce. Funzione pura, nessuna rete.
//
// Cosa NON contiene, di proposito:
//   • prezzi richiesti dai venditori → restano negli annunci (`public_listings`);
//   • prezzi di mercato osservati → restano nello storico prezzi esistente;
//   • dati della singola bottiglia (stato, condizione, note) → restano in `bottle_units`.
// Nessun valore stimato o inventato: ciò che manca è dichiarato in `nonDisponibile`.

import type { CandidatoCodice } from "@/lib/barcode/lookup";
import type {
  CandidatoValutato,
  EsitoCorrispondenza,
} from "@/lib/vendi/foto-etichetta/candidati";
import { UUID_SCHEDA } from "@/lib/wine-intelligence/codice-scheda";

/**
 * WI-EXECUTION-14 — un identificativo di una fonte esterna che punta all'identità (LWIN, GTIN). Non è obbligatorio
 * nessuno: un'identità nativa Vinea non ha identificativi esterni e non se ne inventano. `affidabilita` c'è solo dove
 * la fonte la dichiara (associazione del codice a barre: verificata da un curatore oppure solo dichiarata).
 */
export type IdentificativoEsterno = {
  schema: "lwin" | "gtin";
  valore: string;
  affidabilita?: "verificato" | "dichiarato";
};

/** Dati che nessuna fonte attuale fornisce; il catalogo canonico (LWIN) potrà colmarli. */
export type DatoNonDisponibile = "codice_lwin" | "alias" | "territorio_canonico";

export type RisultatoRicerca = {
  /** Identità del vino, senza annata né formato. */
  identita: {
    id: string;
    produttore: string;
    nome: string;
    regione: string | null;
    denominazione: string | null;
    tipo: string | null;
    /** LWIN-7 solo per i vini del catalogo canonico (proiezione pubblica approvata); altrimenti `null`. */
    codiceLwin: string | null;
    /**
     * WI-EXECUTION-14 — UUID dell'identità canonica (`catalog.wines`), c'è anche senza LWIN; `null` per i candidati
     * che non sono nel catalogo canonico (annunci, catalogo Vinea). È un'altra cosa dalla scheda `public.wines`
     * e dalla singola bottiglia: identifica il vino come concetto condiviso.
     */
    idCanonico: string | null;
  };
  /** Identificativi esterni noti per questa identità; vuoto quando nessuna fonte ne ha dichiarati. */
  identificativiEsterni: readonly IdentificativoEsterno[];
  annata: number | null;
  formato: string | null;
  provenienza: {
    /** Codice della fonte (`catalogo_vinea`, `annunci_vinea`, …). */
    fonte: string;
    /** Annunci pubblici attivi per questo vino; 0 = presente solo a catalogo. */
    annunciAttivi: number;
  };
  corrispondenza: {
    /** Esito del confronto con la domanda (deterministico, `valutaCandidati`). */
    esito: EsitoCorrispondenza;
    punteggio: number;
    /** Come l'ha trovato il server; `null` per le fonti senza ranking. */
    livelloServer: "identificativo" | "esatto" | "prefisso" | "testo" | "simile" | null;
  };
  nonDisponibile: readonly DatoNonDisponibile[];
  /** Attribuzione richiesta dalla licenza della fonte, solo per il catalogo canonico. */
  attribuzione?: { fonte: string | null; licenza: string | null; testo: string | null };
};

export function aRisultatoRicerca(c: CandidatoValutato): RisultatoRicerca {
  return {
    identita: {
      id: c.id,
      produttore: c.produttore,
      nome: c.nome,
      regione: c.regione,
      denominazione: c.denominazione,
      tipo: c.tipo,
      codiceLwin: c.canonico?.lwin7 ?? null,
      idCanonico: c.canonico && UUID_SCHEDA.test(c.id) ? c.id : null,
    },
    identificativiEsterni: c.canonico?.lwin7 ? [{ schema: "lwin", valore: c.canonico.lwin7 }] : [],
    annata: c.annata,
    formato: c.formato,
    provenienza: { fonte: c.fonte, annunciAttivi: c.annunci ?? 0 },
    corrispondenza: {
      esito: c.esito,
      punteggio: c.punteggio,
      livelloServer: c.corrispondenzaServer?.livello ?? null,
    },
    nonDisponibile: [
      // un'identità nativa (canonica senza LWIN) è nel catalogo ma il codice LWIN non c'è: non disponibile, non inventato
      ...(c.canonico?.lwin7 ? [] : (["codice_lwin"] as const)),
      "alias",
      ...(c.canonico?.territorio ? [] : (["territorio_canonico"] as const)),
    ],
    ...(c.canonico
      ? { attribuzione: { fonte: c.canonico.fonteNome, licenza: c.canonico.licenza, testo: c.canonico.attribuzione } }
      : {}),
  };
}

/**
 * WI-EXECUTION-14 — lo stesso contratto per il percorso del codice a barre (`vini_per_codice`). Il codice identifica
 * un'associazione, non un'annata né una bottiglia: il livello è «identificativo» e l'esito resta prudente («probabile»
 * se un curatore l'ha verificata, «possibile» se è solo dichiarata). Nessun punteggio inventato (0: non c'è confronto di testo).
 */
export function aRisultatoDaCodice(c: CandidatoCodice, gtin: string): RisultatoRicerca {
  return {
    identita: {
      id: c.vinoId ?? c.id,
      produttore: c.produttore,
      nome: c.nome,
      regione: null,
      denominazione: null,
      tipo: null,
      codiceLwin: null,
      idCanonico: c.vinoId && UUID_SCHEDA.test(c.vinoId) ? c.vinoId : null,
    },
    identificativiEsterni: [{ schema: "gtin", valore: gtin, affidabilita: c.affidabilita }],
    annata: c.annata,
    formato: c.formato,
    provenienza: { fonte: "codice_a_barre", annunciAttivi: 0 },
    corrispondenza: {
      esito: c.affidabilita === "verificato" ? "probabile" : "possibile",
      punteggio: 0,
      livelloServer: "identificativo",
    },
    nonDisponibile: ["codice_lwin", "alias", "territorio_canonico"],
  };
}
