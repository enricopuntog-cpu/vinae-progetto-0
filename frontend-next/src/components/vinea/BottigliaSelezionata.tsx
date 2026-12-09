"use client";

// Il pannello della bottiglia scelta nella Cantina 3D. La scena non riceve dati di catalogo: usa solo bottiglie e vini
// dell'utente. Qui, e solo su richiesta, WI-020 aggiunge i dati documentati del VINO tramite un collegamento rivisto,
// distinti da ciò che l'utente ha scritto della SUA bottiglia.

import type { ReactNode } from "react";
import Link from "next/link";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Button } from "@/components/ui/button";
import { VinoCollegato } from "@/components/vinea/VinoCollegato";
import { StimaPrezzoVino } from "@/components/vinea/StimaPrezzoVino";
import type { Wine } from "@/data/wines";

export function BottigliaSelezionata({
  vino,
  posizione,
  catalogo,
  catalogoDisponibile,
  stimaDisponibile = false,
  children,
}: {
  vino: Pick<Wine, "nome" | "annata" | "produttore" | "regione" | "wineSlug" | "detailHref"> & Partial<Pick<Wine, "formato">>;
  posizione: ReactNode;
  catalogo: SupabaseClient | null;
  catalogoDisponibile: boolean;
  /** WI-EXECUTION-15: la porta dei riferimenti di prezzo è accesa (spenta per difetto). Si chiede con un gesto. */
  stimaDisponibile?: boolean;
  /** I comandi sulla bottiglia (spostamento). */
  children?: ReactNode;
}) {
  return (
    <div className="space-y-2 rounded-xl border border-border bg-card p-3" data-testid="bottiglia-selezionata">
      <div>
        <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Bottiglia selezionata</p>
        <p className="font-serif text-lg">
          {vino.nome} {vino.annata}
        </p>
        <p className="text-xs text-muted-foreground">
          {[vino.produttore, vino.regione].filter(Boolean).join(" · ")}
        </p>
        <p className="mt-2 text-xs">{posizione}</p>
      </div>
      {vino.wineSlug ? (
        // cambiando bottiglia la lettura riparte: i dati di un altro vino non restano a schermo
        <VinoCollegato key={vino.wineSlug} client={catalogo} wineSlug={vino.wineSlug} disponibile={catalogoDisponibile} />
      ) : null}
      {vino.wineSlug && vino.formato ? (
        <StimaPrezzoVino key={vino.wineSlug} client={catalogo} disponibile={stimaDisponibile} wineSlug={vino.wineSlug} formato={vino.formato} />
      ) : null}
      <div className="flex flex-wrap gap-2">
        {/* senza un annuncio non esiste una scheda da aprire: il collegamento non compare */}
        {vino.detailHref ? (
          <Button asChild size="sm" className="bg-bordeaux hover:bg-bordeaux/90">
            <Link href={vino.detailHref}>Apri annuncio</Link>
          </Button>
        ) : null}
        {children}
      </div>
    </div>
  );
}
