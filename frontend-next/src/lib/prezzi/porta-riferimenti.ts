// WI-EXECUTION-15 / C-D-E — letture dei riferimenti economici dal database: `prezzi_vino_riferimenti` (una scheda) e
// `prezzi_cantina_riferimenti` (la Cantina in lotti, UNA richiesta per al più 25 vini distinti, mai una per bottiglia).
// Le porte sono SPENTE per difetto e restituiscono solo storico già pubblico più osservazioni esterne attribuibili tramite
// un collegamento canonico approvato. Qui si accetta ogni riga con un elenco CHIUSO di campi (una riga con un campo in più
// si scarta intera) e si calcola con il modulo puro `valutaRiferimenti`.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Result } from "@/services/types";
import { codiceErrore } from "@/lib/errore-per-log";
import {
  CATEGORIE_RIFERIMENTO,
  valutaRiferimenti,
  type OsservazioneRiferimento,
  type RiferimentiBottiglia,
  type SoggettoRiferimenti,
} from "./riferimenti";

const CAMPI = [
  "id",
  "categoria",
  "centesimi",
  "valuta",
  "osservatoIl",
  "fonte",
  "vinoId",
  "annata",
  "nonMillesimato",
  "formatoMl",
  "lottoBottiglie",
  "imposteIncluse",
  "commissioniAstaCents",
  "spedizioneCents",
  "condizione",
  "condizioneBase",
  "evento",
] as const;

const testo = (v: unknown, massimo = 120): v is string => typeof v === "string" && v.length > 0 && v.length <= massimo;
const interoONullo = (v: unknown): boolean => v === null || Number.isInteger(v);
const testoONullo = (v: unknown, massimo = 120): boolean => v === null || testo(v, massimo);

export function accettaRiferimento(riga: unknown): OsservazioneRiferimento | null {
  if (!riga || typeof riga !== "object" || Array.isArray(riga)) return null;
  const r = riga as Record<string, unknown>;
  if (Object.keys(r).some((k) => !(CAMPI as readonly string[]).includes(k))) return null;
  if (
    !testo(r.id) ||
    !(CATEGORIE_RIFERIMENTO as readonly string[]).includes(r.categoria as string) ||
    !Number.isInteger(r.centesimi) ||
    (r.centesimi as number) <= 0 ||
    typeof r.valuta !== "string" ||
    !/^[a-z]{3}$/.test(r.valuta) ||
    !testo(r.osservatoIl, 40) ||
    Number.isNaN(Date.parse(r.osservatoIl)) ||
    !testo(r.fonte) ||
    !testo(r.vinoId) ||
    !interoONullo(r.annata) ||
    typeof r.nonMillesimato !== "boolean" ||
    !interoONullo(r.formatoMl) ||
    !interoONullo(r.lottoBottiglie) ||
    !(r.imposteIncluse === null || typeof r.imposteIncluse === "boolean") ||
    !interoONullo(r.commissioniAstaCents) ||
    !interoONullo(r.spedizioneCents) ||
    !testoONullo(r.condizione, 40) ||
    !(r.condizioneBase === null || r.condizioneBase === "documentata" || r.condizioneBase === "dichiarata") ||
    !testoONullo(r.evento)
  ) {
    return null;
  }
  return r as unknown as OsservazioneRiferimento;
}

type Soggetto = SoggettoRiferimenti & { nonMillesimato?: boolean };
type VoceGrezza = {
  soggetto?: Soggetto | null;
  collegamento?: unknown;
  nonCorrispondenti?: unknown;
  osservazioni?: unknown[];
};
type PortaGrezza = VoceGrezza & { abilitata?: unknown; esternaAbilitata?: unknown; internaAbilitata?: unknown; voci?: unknown };

export type EsitoRiferimenti =
  | { stato: "spenta" }
  | {
      stato: "valutata";
      riferimenti: RiferimentiBottiglia;
      /** Righe rifiutate dall'elenco chiuso dei campi. */
      scartate: number;
      /** Osservazioni esterne di un'altra annata o formato dello stesso vino: contate, non usate. */
      nonCorrispondenti: number;
      /** Vero se la riga applicativa ha un collegamento canonico approvato (senza, non arriva nessuna osservazione esterna). */
      collegamento: boolean;
      esternaAbilitata: boolean;
    };

const ERRORE = "I riferimenti di prezzo non sono disponibili in questo momento.";
const SENZA_SOGGETTO: SoggettoRiferimenti = { vinoId: "", annata: null, formatoMl: null, valuta: "eur" };
/** La porta non esiste in un database più vecchio: il chiamante ripiega sulla porta precedente. */
export const PORTA_ASSENTE = Symbol("porta_assente");

const mancante = (e: { code?: string; message?: string } | null): boolean =>
  !!e && (e.code === "PGRST202" || e.code === "42883" || /could not find the function/i.test(e.message ?? ""));

function calcola(
  voce: VoceGrezza,
  esternaAbilitata: boolean,
  adesso: Date,
  costoPersonale: { centesimi: number; valuta: string } | null,
): Extract<EsitoRiferimenti, { stato: "valutata" }> {
  let scartate = 0;
  const osservazioni: OsservazioneRiferimento[] = [];
  for (const riga of voce.osservazioni ?? []) {
    const o = accettaRiferimento(riga);
    if (o) osservazioni.push(o);
    else scartate += 1;
  }
  return {
    stato: "valutata",
    riferimenti: valutaRiferimenti(voce.soggetto ?? SENZA_SOGGETTO, osservazioni, adesso, costoPersonale),
    scartate,
    nonCorrispondenti: Number.isInteger(voce.nonCorrispondenti) ? (voce.nonCorrispondenti as number) : 0,
    collegamento: voce.collegamento === true,
    esternaAbilitata,
  };
}

/** Una domanda per sapere se mostrare il comando. Qualunque dubbio vale «no»; PORTA_ASSENTE = ripiega sulla precedente. */
export async function riferimentiDisponibili(client: SupabaseClient | null): Promise<boolean | typeof PORTA_ASSENTE> {
  if (!client) return false;
  try {
    const { data, error } = await client.rpc("prezzi_vino_riferimenti", { p_wine_slug: "", p_formato: "" });
    if (mancante(error)) return PORTA_ASSENTE;
    return !error && (data as PortaGrezza | null)?.abilitata === true;
  } catch (errore) {
    console.error("[riferimenti-prezzo] disponibilità non letta:", codiceErrore(errore));
    return false;
  }
}

export async function leggiRiferimentiBottiglia(
  client: SupabaseClient,
  wineSlug: string,
  formato: string,
  adesso: Date,
  costoPersonale: { centesimi: number; valuta: string } | null = null,
): Promise<Result<EsitoRiferimenti> | typeof PORTA_ASSENTE> {
  try {
    const { data, error } = await client.rpc("prezzi_vino_riferimenti", { p_wine_slug: wineSlug, p_formato: formato });
    if (mancante(error)) return PORTA_ASSENTE;
    if (error || !data) return { ok: false, error: ERRORE };
    const porta = data as PortaGrezza;
    if (porta.abilitata !== true) return { ok: true, data: { stato: "spenta" } };
    return { ok: true, data: calcola(porta, porta.esternaAbilitata === true, adesso, costoPersonale) };
  } catch (errore) {
    console.error("[riferimenti-prezzo] scheda non letta:", codiceErrore(errore));
    return { ok: false, error: ERRORE };
  }
}

export const DIMENSIONE_LOTTO_CANTINA = 25;
export type VoceCantina = { slug: string; formato: string };
export const chiaveVoce = (v: VoceCantina): string => `${v.slug}|${v.formato}`;

/**
 * Cantina: i vini DISTINTI (slug + formato) si chiedono in lotti di al più 25, un lotto = una richiesta, mai una per bottiglia.
 * L'esito è per chiave `slug|formato`; un vino senza storico né collegamento ha esito `valutata` con `nessunDato`.
 * Se un lotto fallisce, le sue voci mancano dall'esito e `incomplete` lo dice: nessun valore inventato.
 */
export async function leggiRiferimentiCantina(
  client: SupabaseClient,
  voci: readonly VoceCantina[],
  adesso: Date,
): Promise<Result<{ esiti: Map<string, EsitoRiferimenti>; incomplete: boolean; richieste: number }> | typeof PORTA_ASSENTE> {
  const distinte = [...new Map(voci.map((v) => [chiaveVoce(v), v])).values()];
  const esiti = new Map<string, EsitoRiferimenti>();
  let incomplete = false;
  let richieste = 0;
  for (let i = 0; i < distinte.length; i += DIMENSIONE_LOTTO_CANTINA) {
    const lotto = distinte.slice(i, i + DIMENSIONE_LOTTO_CANTINA);
    try {
      richieste += 1;
      const { data, error } = await client.rpc("prezzi_cantina_riferimenti", { p_voci: lotto });
      if (mancante(error)) return PORTA_ASSENTE;
      if (error || !data) {
        incomplete = true;
        continue;
      }
      const porta = data as PortaGrezza;
      if (porta.abilitata !== true) {
        for (const v of lotto) esiti.set(chiaveVoce(v), { stato: "spenta" });
        continue;
      }
      const lette = Array.isArray(porta.voci) ? (porta.voci as VoceGrezza[]) : [];
      if (lette.length !== lotto.length) {
        incomplete = true;
        continue;
      }
      lotto.forEach((v, indice) => {
        esiti.set(chiaveVoce(v), calcola(lette[indice]!, porta.esternaAbilitata === true, adesso, null));
      });
    } catch (errore) {
      console.error("[riferimenti-prezzo] lotto di Cantina non letto:", codiceErrore(errore));
      incomplete = true;
    }
  }
  if (distinte.length > 0 && esiti.size === 0 && incomplete) return { ok: false, error: ERRORE };
  return { ok: true, data: { esiti, incomplete, richieste } };
}
