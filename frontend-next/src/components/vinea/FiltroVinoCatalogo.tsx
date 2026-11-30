"use client";

// WI-020 — il mercato filtrato per un vino del catalogo. L'insieme degli annunci è quello della scheda
// (`vini_canonici_scheda`): solo annunci con un collegamento rivisto da un curatore, mai abbinati per nome. Gli annunci
// non collegati restano nel mercato senza filtro. Se la scheda non si può leggere, non si filtra «a occhio».

import Link from "next/link";
import { useEffect, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { leggiSchedaCanonica, type EsitoScheda } from "@/lib/wine-intelligence/scheda-canonica";

export type StatoFiltroVino =
  | { stato: "assente" }
  | { stato: "caricamento" }
  | { stato: "attivo"; codice: string; titolo: string; slug: ReadonlySet<string> }
  | { stato: "non_disponibile"; motivo: Exclude<EsitoScheda["stato"], "trovata"> };

export function useFiltroVinoCatalogo(client: SupabaseClient | null, codice: string | null): StatoFiltroVino {
  const [letto, setLetto] = useState<{ codice: string; esito: EsitoScheda } | null>(null);
  useEffect(() => {
    if (!codice) return;
    let annullato = false;
    void leggiSchedaCanonica(client, codice).then((esito) => {
      if (!annullato) setLetto({ codice, esito });
    });
    return () => {
      annullato = true;
    };
  }, [client, codice]);
  if (!codice) return { stato: "assente" };
  if (letto?.codice !== codice) return { stato: "caricamento" };
  if (letto.esito.stato !== "trovata") return { stato: "non_disponibile", motivo: letto.esito.stato };
  const { scheda } = letto.esito;
  return {
    stato: "attivo",
    codice: scheda.codice,
    titolo: `${scheda.produttore} — ${scheda.nome}`,
    slug: new Set(scheda.annunci.map((a) => a.slug)),
  };
}

const MOTIVI: Record<"assente" | "accesso" | "non_disponibile", string> = {
  assente: "Questa scheda del catalogo non è disponibile.",
  accesso: "Per filtrare per un vino del catalogo serve accedere.",
  non_disponibile: "Non è stato possibile leggere la scheda del catalogo. Riprova.",
};

export function AvvisoFiltroVino({ filtro, onRimuovi }: { filtro: StatoFiltroVino; onRimuovi: () => void }) {
  if (filtro.stato === "assente") return null;
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-oro/40 bg-oro/10 p-3 text-sm" role="status" data-testid="filtro-vino-catalogo">
      {filtro.stato === "caricamento" ? (
        <p>Lettura della scheda del catalogo…</p>
      ) : filtro.stato === "attivo" ? (
        <p>
          Solo gli annunci collegati alla scheda{" "}
          <Link href={`/vino-catalogo/${filtro.codice}`} className="font-medium underline">
            {filtro.titolo}
          </Link>
          . Un nome uguale non basta a collegarli.
        </p>
      ) : (
        <p>{MOTIVI[filtro.motivo]} Nessun annuncio viene filtrato per somiglianza.</p>
      )}
      <button type="button" className="rounded-full border border-border bg-card px-3 py-1 text-xs" onClick={onRimuovi}>
        Mostra tutto il mercato
      </button>
    </div>
  );
}
