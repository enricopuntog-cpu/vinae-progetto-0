/**
 * WI-EXECUTION-11 · la lettura di `public_listings` ripiega senza `wine_paese` quando la migration `20261213110000` non è
 * ancora applicata (PostgREST risponde 42703). Il frontend in linea prima della migration non perde gli annunci.
 */
import { describe, expect, it } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { COLONNE_ANNUNCIO_PUBBLICO, COLONNE_SENZA_PAESE, colonnaMancante, createListingService } from "./listing-service";

type Risposta = { data: unknown; error: { code: string; message: string } | null };

/** Client finto: registra le colonne chieste e risponde con la prima risposta per la lista completa, la seconda per il ripiego. */
const clientFinto = (risposte: Risposta[]) => {
  const colonneChieste: string[] = [];
  let i = 0;
  const costruttore = (colonne: string) => {
    colonneChieste.push(colonne);
    const r = risposte[Math.min(i++, risposte.length - 1)]!;
    const q: Record<string, unknown> = {
      order: () => Promise.resolve(r),
      eq: () => q,
      maybeSingle: () => Promise.resolve(r),
    };
    return q;
  };
  const client = { from: () => ({ select: costruttore }) } as unknown as SupabaseClient;
  return { client, colonneChieste };
};

const ERRORE_COLONNA = { code: "42703", message: "column public_listings.wine_paese does not exist" };

describe("wine_paese: ripiego di lettura prima della migration", () => {
  it("COLONNE_SENZA_PAESE e la lista completa meno wine_paese, e nient'altro", () => {
    const tutte = COLONNE_ANNUNCIO_PUBBLICO.split(",");
    const senza = COLONNE_SENZA_PAESE.split(",");
    expect(tutte).toContain("wine_paese");
    expect(senza).not.toContain("wine_paese");
    expect(senza).toEqual(tutte.filter((c) => c !== "wine_paese"));
  });

  it("solo 42703 e una colonna mancante", () => {
    expect(colonnaMancante({ code: "42703" })).toBe(true);
    expect(colonnaMancante({ code: "42501" })).toBe(false);
    expect(colonnaMancante(null)).toBe(false);
  });

  it("elenco: su 42703 ritenta senza wine_paese e restituisce gli annunci (nessun Paese sulla riga)", async () => {
    const { client, colonneChieste } = clientFinto([{ data: null, error: ERRORE_COLONNA }, { data: [], error: null }]);
    const esito = await createListingService(client).elencoConEsito();
    expect(esito.ok).toBe(true);
    expect(colonneChieste).toEqual([COLONNE_ANNUNCIO_PUBBLICO, COLONNE_SENZA_PAESE]);
  });

  it("elenco: un altro errore non ritenta e resta un errore", async () => {
    const { client, colonneChieste } = clientFinto([{ data: null, error: { code: "42501", message: "permission denied" } }]);
    const esito = await createListingService(client).elencoConEsito();
    expect(esito.ok).toBe(false);
    expect(colonneChieste).toEqual([COLONNE_ANNUNCIO_PUBBLICO]);
  });

  it("dettaglio: su 42703 ritenta senza wine_paese; una lettura riuscita al primo colpo non ritenta", async () => {
    const ripiego = clientFinto([{ data: null, error: ERRORE_COLONNA }, { data: null, error: null }]);
    expect(await createListingService(ripiego.client).dettaglio("x")).toBeNull();
    expect(ripiego.colonneChieste).toEqual([COLONNE_ANNUNCIO_PUBBLICO, COLONNE_SENZA_PAESE]);

    const diretto = clientFinto([{ data: null, error: null }]);
    await createListingService(diretto.client).dettaglio("x");
    expect(diretto.colonneChieste).toEqual([COLONNE_ANNUNCIO_PUBBLICO]);
  });
});
