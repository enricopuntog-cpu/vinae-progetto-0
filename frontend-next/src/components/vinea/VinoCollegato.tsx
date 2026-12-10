"use client";

// WI-020 — dati del catalogo per il vino di un annuncio (in automatico) o della Cantina (con un gesto, per non fare una
// richiesta per ogni scheda dell'elenco). Senza un collegamento rivisto non compare nulla.

import Link from "next/link";
import { useEffect, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Button } from "@/components/ui/button";
import { ComposizioneVitigniElenco } from "@/components/vinea/ComposizioneVitigni";
import { DatiDocumentatiElenco } from "@/components/vinea/DatiDocumentati";
import { leggiVinoCollegato, type DatiVinoCollegato } from "@/lib/wine-intelligence/vino-collegato";

type Letta = { slug: string; dati: DatiVinoCollegato | null };

export function VinoCollegato({
  client,
  wineSlug,
  automatico = false,
  disponibile = true,
}: {
  client: SupabaseClient | null;
  wineSlug: string;
  automatico?: boolean;
  /** Il catalogo è consultabile: in Cantina evita un comando che non risponderebbe nulla. */
  disponibile?: boolean;
}) {
  // la lettura resta legata allo slug: cambiando vino i dati di prima non restano a schermo
  const [letta, setLetta] = useState<Letta | null>(null);
  const [inCorso, setInCorso] = useState(false);

  useEffect(() => {
    if (!automatico) return;
    let annullato = false;
    void leggiVinoCollegato(client, wineSlug).then((dati) => {
      if (!annullato) setLetta({ slug: wineSlug, dati });
    });
    return () => {
      annullato = true;
    };
  }, [automatico, client, wineSlug]);

  if (!client || !disponibile) return null;
  const mostrata = letta?.slug === wineSlug ? letta : null;

  if (mostrata?.dati) {
    return (
      <div className="space-y-2" data-testid="vino-collegato">
        <ComposizioneVitigniElenco composizioni={mostrata.dati.composizioni} titolo="Composizione dei vitigni documentata dal catalogo" />
        <DatiDocumentatiElenco dati={mostrata.dati.dati} titolo="Dati documentati dal catalogo" />
        <p className="text-xs text-muted-foreground">
          <Link href={`/vino-catalogo/${mostrata.dati.codice}`} className="underline">
            Scheda del catalogo
          </Link>
          . Descrivono il vino, non questa singola bottiglia.
        </p>
      </div>
    );
  }
  if (automatico) return null;
  if (mostrata) {
    return (
      <p role="status" className="text-xs text-muted-foreground">
        Per questo vino non c&apos;è ancora un collegamento verificato con il catalogo.
      </p>
    );
  }
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      disabled={inCorso}
      onClick={() => {
        setInCorso(true);
        void leggiVinoCollegato(client, wineSlug).then((dati) => {
          setLetta({ slug: wineSlug, dati });
          setInCorso(false);
        });
      }}
    >
      Dati dal catalogo
    </Button>
  );
}
