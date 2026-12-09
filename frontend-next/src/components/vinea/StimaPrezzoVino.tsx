"use client";

// WI-016 — stima dalle vendite concluse, per la scheda del vino e per la Cantina. SPENTA per difetto: senza il sì della
// porta del database il comando non compare. La stima si chiede con un gesto, non a ogni scheda dell'elenco.

import { useEffect, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Button } from "@/components/ui/button";
import { leggiStimaUtente, stimaUtenteDisponibile, type EsitoStimaUtente } from "@/lib/prezzi/porta-utente";
import { leggiRiferimentiBottiglia, PORTA_ASSENTE, riferimentiDisponibili, type EsitoRiferimenti } from "@/lib/prezzi/porta-riferimenti";
import { RiferimentiPrezzoBlocchi } from "./RiferimentiPrezzoBlocchi";

/** Una domanda sola, e solo con una sessione: la porta non è eseguibile da un visitatore. */
export function useStimaDisponibile(client: SupabaseClient | null): boolean {
  const [disponibile, setDisponibile] = useState(false);
  useEffect(() => {
    if (!client) return;
    let annullato = false;
    void client.auth.getSession().then(async ({ data }) => {
      // la porta dei riferimenti multi-fonte è la nuova; un database più vecchio ripiega sulla porta precedente
      let attiva = false;
      if (data.session) {
        const nuova = await riferimentiDisponibili(client);
        attiva = nuova === PORTA_ASSENTE ? await stimaUtenteDisponibile(client) : nuova;
      }
      if (!annullato) setDisponibile(attiva);
    });
    return () => {
      annullato = true;
    };
  }, [client]);
  return disponibile;
}

const euro = (centesimi: number) => (centesimi / 100).toLocaleString("it-IT", { style: "currency", currency: "EUR" });

/** «Ottimo 3, non dichiarata 2»: un fatto sul campione, mai un coefficiente. */
const descriviCondizioni = (condizioni: Extract<EsitoStimaUtente, { stato: "valutata" }>["condizioni"]): string =>
  Object.entries(condizioni)
    .map(([chiave, quante]) => `${chiave === "non_dichiarata" ? "non dichiarata" : chiave} ${quante}`)
    .join(", ");

export function EsitoStima({ esito }: { esito: EsitoStimaUtente }) {
  if (esito.stato === "spenta") return null;
  const v = esito.valutazione;
  return (
    <div role="status" className="rounded-xl border border-border bg-card p-3 text-xs">
      {v.esito === "stima" ? (
        <p>
          Vendite concluse comparabili: mediana <b>{euro(v.medianaCents)}</b> (metà fra {euro(v.quartileBassoCents)} e{" "}
          {euro(v.quartileAltoCents)}), {v.comparabili} vendite, incertezza {v.incertezza}.
        </p>
      ) : (
        <p>
          Dati insufficienti: {v.comparabili} vendite concluse comparabili. Non mostriamo un prezzo quando non ci sono
          abbastanza vendite.
        </p>
      )}
      {Object.keys(esito.condizioni ?? {}).length > 0 ? (
        <p className="mt-1" data-testid="condizioni-vendite">
          Condizione dichiarata dal venditore nelle vendite del periodo: {descriviCondizioni(esito.condizioni)}.
        </p>
      ) : null}
      <p className="mt-1 text-muted-foreground">
        I prezzi richiesti negli annunci non sono vendite e non entrano nel calcolo. Non tiene conto delle condizioni di questa bottiglia. Non è una perizia né
        un&apos;offerta.
      </p>
    </div>
  );
}

export function StimaPrezzoVino({
  client,
  disponibile,
  wineSlug,
  formato,
  costoPersonaleCents = null,
}: {
  client: SupabaseClient | null;
  disponibile: boolean;
  wineSlug: string;
  formato: string;
  /** Costo d'acquisto del proprietario (solo dalla sua Cantina): si mostra da solo, non entra in nessun calcolo. */
  costoPersonaleCents?: number | null;
}) {
  // la chiave lega l'esito al vino mostrato: cambiando scheda la stima di prima non resta a schermo
  const chiave = `${wineSlug}|${formato}`;
  const [letta, setLetta] = useState<{
    chiave: string;
    esito: EsitoStimaUtente | null;
    riferimenti: Extract<EsitoRiferimenti, { stato: "valutata" }> | null;
    errore: string | null;
  } | null>(null);
  const [inCorso, setInCorso] = useState(false);
  if (!client || !disponibile) return null;
  const mostrata = letta?.chiave === chiave ? letta : null;

  const chiedi = async () => {
    setInCorso(true);
    const adesso = new Date();
    const costo = costoPersonaleCents === null ? null : { centesimi: costoPersonaleCents, valuta: "eur" };
    const nuova = await leggiRiferimentiBottiglia(client, wineSlug, formato, adesso, costo);
    if (nuova !== PORTA_ASSENTE) {
      setLetta({
        chiave,
        esito: nuova.ok && nuova.data.stato === "spenta" ? { stato: "spenta" } : null,
        riferimenti: nuova.ok && nuova.data.stato === "valutata" ? nuova.data : null,
        errore: nuova.ok ? null : nuova.error,
      });
    } else {
      const r = await leggiStimaUtente(client, wineSlug, formato, adesso);
      setLetta({ chiave, esito: r.ok ? r.data : null, riferimenti: null, errore: r.ok ? null : r.error });
    }
    setInCorso(false);
  };

  return (
    <div className="space-y-2" data-testid="stima-prezzo">
      <Button type="button" size="sm" variant="outline" disabled={inCorso} onClick={() => void chiedi()}>
        {inCorso ? "Calcolo…" : "Stima dalle vendite concluse"}
      </Button>
      {mostrata?.riferimenti ? (
        <RiferimentiPrezzoBlocchi
          r={mostrata.riferimenti.riferimenti}
          collegamento={mostrata.riferimenti.collegamento}
          esternaAbilitata={mostrata.riferimenti.esternaAbilitata}
        />
      ) : null}
      {mostrata?.esito ? <EsitoStima esito={mostrata.esito} /> : null}
      {mostrata?.errore ? (
        <p role="alert" className="text-xs text-destructive">
          {mostrata.errore}
        </p>
      ) : null}
    </div>
  );
}
