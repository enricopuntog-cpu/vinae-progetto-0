/**
 * Le regioni vinicole canoniche, in sola lettura.
 *
 * PERCHÉ ESISTE. La fondazione D2 crea una tassonomia unica in
 * `public.wine_regions` e vincola `wines.regione` a essa. Senza questo modulo
 * i consumatori — il selettore di `/vendi` e il filtro di `/esplora` — si
 * troverebbero davanti alla stessa scelta che ha prodotto il problema:
 * interrogare la tabella direttamente da una pagina, o ricablare l'ennesima
 * lista di stringhe. Il contratto è qui perché quella scelta non debba essere
 * rifatta.
 *
 * NON HA `"use client"`, per la stessa ragione di `public-profile-service`: il
 * client Supabase arriva da fuori (`creaWineRegionsService`), così che la lista
 * possa essere letta dal server nel rendere `/esplora` oppure nel browser dal
 * wizard di `/vendi`. Entrambe le strade sono ora percorse, ed è la ragione per
 * cui il client resta un argomento invece che un import.
 *
 * PERCHÉ UNA TABELLA E NON UNA RPC. La differenza con il profilo pubblico è
 * reale: lì la tabella di base non è leggibile e l'unica porta è una funzione;
 * qui il registro è pubblico per costruzione — tre colonne, nessun dato
 * personale, `SELECT` concesso ad `anon` e `authenticated` e nessun `INSERT`,
 * `UPDATE` o `DELETE` per nessuno dei due. Interporre una RPC non aggiungerebbe
 * una barriera, aggiungerebbe solo un livello.
 *
 * NIENTE LOGICA DI PRODOTTO. Non c'è `Tutte`, non c'è un valore predefinito,
 * non c'è un raggruppamento per macro-area e non c'è una traduzione. `Tutte` in
 * particolare è un pseudo-valore della UI di `/esplora`, non una regione: se
 * comparisse qui finirebbe prima o poi in un `INSERT`, e la chiave esterna lo
 * rifiuterebbe. Chi rende un menù lo antepone da sé.
 */

import { codiceErrore } from "@/lib/errore-per-log";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Geografia, Paese, Regione } from "@/lib/geografia/geografia";
import type { Result, WineRegionsService } from "./types";

/** Vedi `profile-service.ts`: chi compila un annuncio non installa il progetto. */
const NOT_CONFIGURED_ERROR = "Non è stato possibile leggere l'elenco delle regioni.";

const LETTURA_FALLITA = "Non è stato possibile leggere l'elenco delle regioni.";

/** Il registro canonico. Un nome solo, in un posto solo. */
const TABELLA = "wine_regions";

/**
 * `ordine` prima, `nome` come spareggio.
 *
 * `ordine` non è unico — la migrazione lascia un valore predefinito comune ai
 * nomi aggiunti in futuro — quindi da solo non definirebbe una sequenza: due
 * righe con lo stesso `ordine` potrebbero tornare in un verso oggi e nell'altro
 * domani, e un menù che cambia ordine da solo è un difetto che nessuno riesce a
 * riprodurre. Il secondo criterio rende la lettura deterministica.
 */
const ORDINE: ReadonlyArray<{ colonna: string; ascendente: boolean }> = [
  { colonna: "ordine", ascendente: true },
  { colonna: "nome", ascendente: true },
];

type RigaRegione = { nome: unknown };

const LETTURA_GEOGRAFIA_FALLITA = "Non è stato possibile leggere l'elenco dei paesi e delle regioni.";

type Riga = Record<string, unknown>;
const testo = (v: unknown): string | null => (typeof v === "string" && v.trim().length > 0 ? v : null);

/**
 * WI-EXECUTION-09: la tassonomia a due livelli (Paese → Regione vinicola) e i
 * suoi alias. Quattro tabelle pubbliche in sola lettura, una richiesta ciascuna;
 * nessuna RPC, nessuna scrittura. Un errore su una qualunque fa fallire l'intero
 * esito: un selettore costruito a metà (regioni senza i loro sinonimi) sembrerebbe
 * completo e non lo sarebbe.
 */
async function leggiGeografia(client: SupabaseClient): Promise<Result<Geografia>> {
  const leggi = async (relazione: string, colonne: string, ordini: readonly string[]) => {
    let query = client.from(relazione).select(colonne);
    for (const colonna of ordini) query = query.order(colonna, { ascending: true });
    const { data, error } = await query;
    if (error) {
      console.error(`[WineRegionsService] lettura ${relazione} fallita:`, codiceErrore(error));
      return null;
    }
    return ((data ?? []) as unknown as (Riga | null)[]).filter((r): r is Riga => !!r && typeof r === "object");
  };

  let esiti: (Riga[] | null)[];
  try {
    esiti = await Promise.all([
      leggi("wine_countries", "iso, nome", ["ordine", "nome"]),
      leggi("wine_country_aliases", "iso, alias", ["alias"]),
      leggi("wine_regions", "paese, nome", ["paese", "ordine", "nome"]),
      leggi("wine_region_aliases", "paese, nome, alias", ["alias"]),
    ]);
  } catch (errore) {
    console.error("[WineRegionsService] lettura geografia fallita:", codiceErrore(errore));
    return { ok: false, error: LETTURA_GEOGRAFIA_FALLITA };
  }
  const [righePaesi, aliasPaesi, righeRegioni, aliasRegioni] = esiti;
  if (!righePaesi || !aliasPaesi || !righeRegioni || !aliasRegioni) {
    return { ok: false, error: LETTURA_GEOGRAFIA_FALLITA };
  }

  const aliasDelPaese = new Map<string, string[]>();
  for (const r of aliasPaesi) {
    const iso = testo(r.iso);
    const alias = testo(r.alias);
    if (iso && alias) aliasDelPaese.set(iso, [...(aliasDelPaese.get(iso) ?? []), alias]);
  }
  const paesi: Paese[] = [];
  for (const r of righePaesi) {
    const iso = testo(r.iso);
    const nome = testo(r.nome);
    // Il codice ISO e maiuscolo per costruzione (CHECK nel database): altro non e un paese.
    if (iso && nome && /^[A-Z]{2}$/.test(iso)) paesi.push({ iso, nome, alias: aliasDelPaese.get(iso) ?? [] });
  }

  const aliasDellaRegione = new Map<string, string[]>();
  for (const r of aliasRegioni) {
    const paese = testo(r.paese);
    const nome = testo(r.nome);
    const alias = testo(r.alias);
    if (paese && nome && alias) {
      const chiave = `${paese}${nome}`;
      aliasDellaRegione.set(chiave, [...(aliasDellaRegione.get(chiave) ?? []), alias]);
    }
  }
  const regioni: Regione[] = [];
  for (const r of righeRegioni) {
    const paese = testo(r.paese);
    const nome = testo(r.nome);
    if (paese && nome) regioni.push({ paese, nome, alias: aliasDellaRegione.get(`${paese}${nome}`) ?? [] });
  }

  // Un registro dei paesi vuoto non e una risposta normale (lo semina la migrazione):
  // meglio un errore che un selettore vuoto presentato come un fatto.
  if (paesi.length === 0) return { ok: false, error: LETTURA_GEOGRAFIA_FALLITA };
  return { ok: true, data: { paesi, regioni } };
}

/** Il perimetro storico del flusso Partner: le regioni dell'Italia (ora venti) e Champagne. */
const FILTRO_PARTNER = "paese.eq.IT,and(paese.eq.FR,nome.eq.Champagne)";

export function creaWineRegionsService(client: SupabaseClient | null): WineRegionsService {
  return {
    async geografia(): Promise<Result<Geografia>> {
      if (!client) return { ok: false, error: LETTURA_GEOGRAFIA_FALLITA };
      return leggiGeografia(client);
    },

    async elenco(): Promise<Result<string[]>> {
      if (!client) return { ok: false, error: NOT_CONFIGURED_ERROR };

      // Le regioni italiane e Champagne, come prima della tassonomia mondiale: vedi `WineRegionsService.elenco`.
      let query = client.from(TABELLA).select("nome").or(FILTRO_PARTNER);
      for (const { colonna, ascendente } of ORDINE) {
        query = query.order(colonna, { ascending: ascendente });
      }

      const { data, error } = await query;

      if (error) {
        // Il dettaglio di PostgreSQL resta nei log: al chiamante arriva una
        // frase in italiano, mai il messaggio del database.
        console.error("[WineRegionsService] lettura regioni fallita:", codiceErrore(error));
        return { ok: false, error: LETTURA_FALLITA };
      }

      // `typeof === "string"` non è difensivismo: `select("nome")` è tipizzato
      // in modo lasco e una riga malformata renderebbe `undefined` dentro un
      // `string[]`, che il consumatore scoprirebbe solo al rendering.
      const nomi = ((data ?? []) as RigaRegione[])
        .map((riga) => riga.nome)
        .filter((nome): nome is string => typeof nome === "string" && nome.length > 0);

      return { ok: true, data: [...new Set(nomi)] };
    },
  };
}
