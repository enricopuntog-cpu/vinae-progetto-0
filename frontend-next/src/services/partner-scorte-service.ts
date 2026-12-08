/**
 * Scorte commerciali del Partner (VP-C).
 *
 * L'inventario commerciale vive nelle stesse righe di `bottle_units` della
 * Cantina — un motore solo — ma con `inventario = 'commerciale'` e il Partner
 * accanto. Questo servizio legge SOLO quelle righe: le bottiglie personali del
 * titolare non compaiono, non si convertono e non si contano qui. Nessun
 * costo, valore o degustazione: è un catalogo, non una collezione.
 *
 * La scrittura passa da `scorte_partner_aggiungi`, che solo un Partner attivo
 * con account attivo può chiamare; il gruppo è vino + formato, come nella
 * Cantina, e ogni quantità è un conteggio di righe.
 */

import { codiceErrore } from "@/lib/errore-per-log";
import type { SupabaseClient } from "@supabase/supabase-js";
import { FORMATO_STANDARD, chiaveGruppo } from "@/lib/cantina/gruppo";
import { ESITI_CONSENSO_CATALOGO, type EsitoConsensoCatalogo, type EsitoLotto, type Result } from "@/services/types";
import { statoGeografiaDichiarata } from "@/lib/geografia/dichiarata";

export type GruppoScorte = {
  chiave: string;
  produttore: string;
  nome: string;
  annata: number;
  regione: string;
  tipo: string;
  formato: string;
  quantita: number;
  /** VP-D: le unità del gruppo, una per bottiglia, in ordine d'ingresso. */
  unitaIds: string[];
};

export type DatiNuoveScorte = {
  produttore: string;
  nome: string;
  annata: number;
  regione: string;
  /** WI-EXECUTION-11: codice ISO del Paese; senza, la regione deriva il paese solo se il suo nome è unico. */
  paese?: string;
  tipo: string;
  formato: string;
  quantita: number;
  idempotencyKey: string;
  /** WI-016: consenso esplicito di QUESTA richiesta a proporre i soli dati enologici al catalogo. */
  proponiAlCatalogo?: boolean;
};

type RigaScorta = {
  id: string;
  formato: string | null;
  wines:
    | { slug: string; produttore: string; nome: string; annata: number; regione: string; tipo: string }
    | { slug: string; produttore: string; nome: string; annata: number; regione: string; tipo: string }[]
    | null;
};

const ERRORE_LETTURA = "Le scorte non sono consultabili in questo momento.";
const ERRORE_SCRITTURA = "Non è stato possibile aggiungere le scorte. Riprova.";
/** Messaggi delle porte che si possono mostrare così come sono. */
const CODICI_LEGGIBILI = new Set(["P0001"]);

/** Raggruppa per vino e formato; puro, per poterlo provare senza rete. */
export function raggruppaScorte(righe: readonly RigaScorta[]): GruppoScorte[] {
  const gruppi = new Map<string, GruppoScorte>();
  for (const riga of righe) {
    const vino = Array.isArray(riga.wines) ? riga.wines[0] : riga.wines;
    if (!vino) continue;
    const formato = riga.formato ?? FORMATO_STANDARD;
    const chiave = chiaveGruppo(vino.slug, formato);
    const gruppo = gruppi.get(chiave);
    if (gruppo) {
      gruppo.quantita += 1;
      gruppo.unitaIds.push(riga.id);
    } else {
      gruppi.set(chiave, {
        chiave,
        produttore: vino.produttore,
        nome: vino.nome,
        annata: vino.annata,
        regione: vino.regione,
        tipo: vino.tipo,
        formato,
        quantita: 1,
        unitaIds: [riga.id],
      });
    }
  }
  return [...gruppi.values()].sort(
    (a, b) =>
      a.produttore.localeCompare(b.produttore) ||
      a.nome.localeCompare(b.nome) ||
      b.annata - a.annata ||
      a.formato.localeCompare(b.formato),
  );
}

export function creaScortePartnerService(client: SupabaseClient | null) {
  return {
    async elenco(): Promise<Result<GruppoScorte[]>> {
      if (!client) return { ok: false, error: ERRORE_LETTURA };
      const { data, error } = await client
        .from("bottle_units")
        .select("id, formato, wines!inner ( slug, produttore, nome, annata, regione, tipo )")
        .eq("inventario", "commerciale")
        .is("deleted_at", null)
        .is("ceduta_at", null)
        .order("created_at");
      if (error) {
        console.error("[ScortePartner] elenco fallito:", codiceErrore(error));
        return { ok: false, error: ERRORE_LETTURA };
      }
      return { ok: true, data: raggruppaScorte((data as unknown as RigaScorta[] | null) ?? []) };
    },

    /**
     * VP-D: le unità già offerte da un prodotto in corso (non ritirate), che
     * quindi non entrano in un prodotto nuovo. Una lettura fallita è un
     * errore: chi la usa non propone unità di cui non sa lo stato.
     */
    async occupate(): Promise<Result<Set<string>>> {
      if (!client) return { ok: false, error: ERRORE_LETTURA };
      const { data, error } = await client.rpc("cantina_unita_annunci");
      if (error || !Array.isArray(data)) {
        console.error("[ScortePartner] unità in vendita non lette:", error?.code ?? "forma");
        return { ok: false, error: ERRORE_LETTURA };
      }
      return {
        ok: true,
        data: new Set(
          (data as Array<{ bottle_unit_id?: unknown }>)
            .map((r) => r.bottle_unit_id)
            .filter((id): id is string => typeof id === "string"),
        ),
      };
    },

    async aggiungi(dati: DatiNuoveScorte): Promise<Result<EsitoLotto>> {
      if (!client) return { ok: false, error: ERRORE_SCRITTURA };
      const { data, error } = await client.rpc("scorte_partner_aggiungi", {
        p_produttore: dati.produttore,
        p_nome: dati.nome,
        p_annata: dati.annata,
        p_regione: dati.regione,
        p_tipo: dati.tipo,
        p_formato: dati.formato,
        p_quantita: dati.quantita,
        p_idempotency_key: dati.idempotencyKey,
        ...(dati.paese ? { p_paese: dati.paese } : {}),
        // WI-016: il parametro parte solo con il consenso; l'origine la accetta il server solo dalla porta Partner.
        ...(dati.proponiAlCatalogo ? { p_catalogo_consenso: "partner" } : {}),
      });
      if (error) {
        console.error("[ScortePartner] aggiunta fallita:", codiceErrore(error));
        return {
          ok: false,
          error: error.code && CODICI_LEGGIBILI.has(error.code) && error.message ? error.message : ERRORE_SCRITTURA,
        };
      }
      const esito = data as Partial<EsitoLotto> | null;
      if (
        !esito ||
        typeof esito.lottoId !== "string" ||
        typeof esito.quantita !== "number" ||
        !Array.isArray(esito.bottleUnitIds)
      ) {
        console.error("[ScortePartner] risposta malformata");
        return { ok: false, error: ERRORE_SCRITTURA };
      }
      return {
        ok: true,
        data: {
          lottoId: esito.lottoId,
          wineId: String(esito.wineId ?? ""),
          formato: String(esito.formato ?? dati.formato),
          quantita: esito.quantita,
          bottleUnitIds: esito.bottleUnitIds.map(String),
          replay: esito.replay === true,
          ...(ESITI_CONSENSO_CATALOGO.includes(esito.catalogo as EsitoConsensoCatalogo)
            ? { catalogo: esito.catalogo as EsitoConsensoCatalogo }
            : {}),
          ...(statoGeografiaDichiarata(esito) ? { geografia: statoGeografiaDichiarata(esito)! } : {}),
        },
      };
    },
  };
}
