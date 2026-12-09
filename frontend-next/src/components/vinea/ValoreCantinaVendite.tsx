"use client";

// WI-EXECUTION-15 / E — valore della Cantina dalle VENDITE CONCLUSE. Blocco a parte, SPENTO per difetto (senza il sì della porta
// del database non compare) e chiesto con un gesto: la lettura è protetta e costa, e non parte a ogni apertura della pagina.
// Il valore è quello della sola parte valutabile; le altre bottiglie non valgono zero e si dice quante sono e perché.

import { useMemo, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Button } from "@/components/ui/button";
import { getSupabaseClient } from "@/lib/supabase/client";
import type { AnaliticaPortafoglio } from "@/lib/cantina/portfolio";
import { NON_DISPONIBILE, euro } from "@/lib/cantina/presentazione";
import { valutaCantinaDaVendite, type MotivoNonValutabile, type ValutazioneCantinaVendite } from "@/lib/cantina/valutazione-vendite";
import { leggiRiferimentiCantina, PORTA_ASSENTE } from "@/lib/prezzi/porta-riferimenti";
import { useStimaDisponibile } from "./StimaPrezzoVino";

const MOTIVI: Record<MotivoNonValutabile, string> = {
  dati_insufficienti: "vendite concluse comparabili insufficienti",
  non_collegato: "vino non ancora collegato al catalogo",
  non_letto: "lettura non riuscita",
  spenta: "valutazione non attiva",
};

const dataBreve = (iso: string) => new Date(iso).toLocaleDateString("it-IT", { day: "2-digit", month: "short", year: "numeric" });

export function RisultatoValoreVendite({ v }: { v: ValutazioneCantinaVendite }) {
  const motivi = Object.entries(v.nonValutabili).filter(([, n]) => (n ?? 0) > 0) as [MotivoNonValutabile, number][];
  const pct = v.confronto.percentuale === null ? null : `${v.confronto.percentuale >= 0 ? "+" : ""}${v.confronto.percentuale.toFixed(1).replace(".", ",")}%`;
  return (
    <div role="status" data-testid="valore-vendite-esito" className="space-y-2 text-sm">
      <p className="font-serif text-3xl text-bordeaux" data-testid="valore-vendite-valore">
        {v.valoreCents === null ? NON_DISPONIBILE : euro(v.valoreCents)}
      </p>
      <p className="text-muted-foreground" data-testid="valore-vendite-copertura">
        {v.copertura === "non_disponibile"
          ? `Nessuna delle ${v.bottiglie} bottiglie ha abbastanza vendite concluse comparabili.`
          : v.copertura === "completa"
            ? `Su tutte le ${v.bottiglie} bottiglie.`
            : `Solo sulle ${v.bottiglieValutate} bottiglie valutabili di ${v.bottiglie} (${v.viniValutati} vini di ${v.vini}): le altre non valgono zero, non sono valutabili.`}
      </p>
      {motivi.length > 0 ? (
        <p className="text-xs text-muted-foreground" data-testid="valore-vendite-motivi">
          Non valutabili: {motivi.map(([m, n]) => `${n} (${MOTIVI[m]})`).join(", ")}.
        </p>
      ) : null}
      <p className="text-xs" data-testid="valore-vendite-confronto">
        {v.confronto.differenzaCents === null ? (
          <span className="text-muted-foreground">Nessuna bottiglia ha insieme una valutazione e un costo noto: nessun confronto.</span>
        ) : (
          <>
            Rispetto al costo noto, sulle stesse {v.confronto.bottiglie} {v.confronto.bottiglie === 1 ? "bottiglia" : "bottiglie"}: <b>{euro(v.confronto.differenzaCents)}</b>
            {pct ? ` (${pct})` : ""}. <span className="text-muted-foreground">Valore {euro(v.confronto.valoreCents)} contro costo {euro(v.confronto.costoCents)}.</span>
          </>
        )}
      </p>
      <p className="text-xs text-muted-foreground" data-testid="valore-vendite-data">
        {v.ultimaVenditaAl ? `Ultima vendita considerata: ${dataBreve(v.ultimaVenditaAl)}. ` : ""}
        Storico di questa stima non disponibile.
        {v.lettureIncomplete ? " Alcune letture non sono riuscite: riprova." : ""}
      </p>
      <p className="text-xs text-muted-foreground">
        Mediana delle vendite concluse comparabili (stesso vino, annata e formato) per ogni vino, con almeno 5 vendite: niente prezzi richiesti, listini o aste.
        Non tiene conto delle condizioni di ogni bottiglia. Non è una perizia né un&apos;offerta.
      </p>
    </div>
  );
}

export function ValoreCantinaVendite({ analitica, client: clientIniettato }: { analitica: AnaliticaPortafoglio | null; client?: SupabaseClient | null }) {
  const client = useMemo(() => (clientIniettato === undefined ? getSupabaseClient() : clientIniettato), [clientIniettato]);
  const disponibile = useStimaDisponibile(client);
  const [stato, setStato] = useState<{ v: ValutazioneCantinaVendite | null; errore: string | null; inCorso: boolean }>({ v: null, errore: null, inCorso: false });
  if (!client || !disponibile || !analitica || analitica.voci.length === 0) return null;

  const valuta = async () => {
    setStato({ v: null, errore: null, inCorso: true });
    const letto = await leggiRiferimentiCantina(
      client,
      analitica.voci.map((x) => ({ slug: x.wineSlug, formato: x.formato })),
      new Date(),
    );
    if (letto === PORTA_ASSENTE) return setStato({ v: null, errore: "La valutazione non è disponibile in questo momento.", inCorso: false });
    if (!letto.ok) return setStato({ v: null, errore: letto.error, inCorso: false });
    setStato({ v: valutaCantinaDaVendite(analitica.voci, letto.data.esiti, letto.data.incomplete), errore: null, inCorso: false });
  };

  return (
    <section aria-labelledby="valore-vendite" className="rounded-3xl border border-border bg-card p-5 md:p-6" data-testid="valore-vendite">
      <h2 id="valore-vendite" className="text-xs uppercase tracking-[0.2em] text-muted-foreground">
        Valore dalle vendite concluse
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        Una stima per bottiglia dalle vendite concluse comparabili: separata dal riferimento Vinea sui prezzi richiesti qui sopra.
      </p>
      <div className="mt-3">
        <Button type="button" size="sm" variant="outline" disabled={stato.inCorso} onClick={() => void valuta()}>
          {stato.inCorso ? "Calcolo…" : "Valuta la cantina"}
        </Button>
      </div>
      <div className="mt-3">
        {stato.v ? <RisultatoValoreVendite v={stato.v} /> : null}
        {stato.errore ? (
          <p role="alert" className="text-sm text-destructive">
            {stato.errore}
          </p>
        ) : null}
      </div>
    </section>
  );
}
