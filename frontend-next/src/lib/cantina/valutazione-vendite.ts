// WI-EXECUTION-15 / E — valutazione della Cantina dalle VENDITE CONCLUSE, per vino e formato. Modulo PURO.
//
// Regole non negoziabili:
// - una bottiglia vale quanto la stima `realizzati-v1` del suo vino, formato e annata (mediana di almeno 5 vendite comparabili);
//   senza stima NON vale zero e non si estrapola da altre bottiglie: è «non valutabile» e conta nella copertura;
// - il costo si confronta col valore SOLO sulle stesse bottiglie (valutate e con costo noto): mai il costo di tutte contro il
//   valore di alcune; un costo mancante non è zero;
// - la parte valutata è l'unico valore mostrato, con la sua copertura e la data dell'ultima vendita su cui si basa; non esiste
//   uno storico di questa stima (le osservazioni hanno data, ma nessuno snapshot la conserva): si dice, non si disegna;
// - le categorie non si mescolano: qui entrano le sole vendite concluse; richiesti, listini, ingrosso e aste restano nelle loro
//   schede e il riferimento di Cantina D3-A (prezzi richiesti) resta un'altra cosa, con il suo nome;
// - bottiglie consumate, cedute o eliminate non sono più nelle voci (le voci contengono solo le posizioni correnti).

import type { VoceCantina } from "./portfolio";
import { chiaveVoce, type EsitoRiferimenti } from "@/lib/prezzi/porta-riferimenti";

export type MotivoNonValutabile = "dati_insufficienti" | "non_collegato" | "non_letto" | "spenta";

export type ValutazioneCantinaVendite = {
  bottiglie: number;
  bottiglieValutate: number;
  bottiglieNonValutabili: number;
  vini: number;
  viniValutati: number;
  copertura: "completa" | "parziale" | "non_disponibile";
  /** Valore della SOLA parte valutata; \`null\` se nessuna bottiglia è valutabile (non zero). */
  valoreCents: number | null;
  /** Data dell\x27ultima vendita fra quelle su cui poggia la stima; \`null\` se nessuna. */
  ultimaVenditaAl: string | null;
  confronto: {
    bottiglie: number;
    valoreCents: number;
    costoCents: number;
    differenzaCents: number | null;
    percentuale: number | null;
  };
  nonValutabili: Partial<Record<MotivoNonValutabile, number>>;
  /** Vero se qualche lotto di richiesta è fallito: il quadro è incompleto per un errore, non per mancanza di dati. */
  lettureIncomplete: boolean;
  /** Lo storico di questa stima non esiste: nessuno snapshot la conserva. */
  storico: "non_disponibile";
};

export function valutaCantinaDaVendite(
  voci: readonly VoceCantina[],
  esiti: ReadonlyMap<string, EsitoRiferimenti>,
  lettureIncomplete = false,
): ValutazioneCantinaVendite {
  let bottiglie = 0;
  let valutate = 0;
  let viniValutati = 0;
  let valore = 0;
  let confrontoBottiglie = 0;
  let confrontoValore = 0;
  let confrontoCosto = 0;
  let ultima: string | null = null;
  const nonValutabili: Partial<Record<MotivoNonValutabile, number>> = {};
  const conta = (m: MotivoNonValutabile, n: number) => void (nonValutabili[m] = (nonValutabili[m] ?? 0) + n);

  for (const v of voci) {
    bottiglie += v.bottiglie;
    const esito = esiti.get(chiaveVoce({ slug: v.wineSlug, formato: v.formato }));
    if (!esito) {
      conta("non_letto", v.bottiglie);
      continue;
    }
    if (esito.stato === "spenta") {
      conta("spenta", v.bottiglie);
      continue;
    }
    const stima = esito.riferimenti.realizzato;
    if (stima.esito !== "stima") {
      conta(esito.collegamento || esito.riferimenti.nessunDato === false ? "dati_insufficienti" : "non_collegato", v.bottiglie);
      continue;
    }
    valutate += v.bottiglie;
    viniValutati += 1;
    valore += stima.medianaCents * v.bottiglie;
    if (ultima === null || Date.parse(stima.periodo.al) > Date.parse(ultima)) ultima = stima.periodo.al;
    // il confronto vale sulle sole bottiglie di questo gruppo che hanno un costo noto
    confrontoBottiglie += v.bottiglieConCosto;
    confrontoValore += stima.medianaCents * v.bottiglieConCosto;
    confrontoCosto += v.costoNotoCents;
  }

  const nonValutabiliTot = bottiglie - valutate;
  return {
    bottiglie,
    bottiglieValutate: valutate,
    bottiglieNonValutabili: nonValutabiliTot,
    vini: voci.length,
    viniValutati,
    copertura: valutate === 0 ? "non_disponibile" : nonValutabiliTot === 0 ? "completa" : "parziale",
    valoreCents: valutate === 0 ? null : valore,
    ultimaVenditaAl: ultima,
    confronto: {
      bottiglie: confrontoBottiglie,
      valoreCents: confrontoValore,
      costoCents: confrontoCosto,
      differenzaCents: confrontoBottiglie === 0 ? null : confrontoValore - confrontoCosto,
      percentuale: confrontoBottiglie === 0 || confrontoCosto <= 0 ? null : ((confrontoValore - confrontoCosto) / confrontoCosto) * 100,
    },
    nonValutabili,
    lettureIncomplete,
    storico: "non_disponibile",
  };
}
