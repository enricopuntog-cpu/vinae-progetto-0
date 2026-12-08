"use client";

import { useMemo } from "react";
import { ScambioCantina } from "@/components/vinea/ScambioCantina";
import { chiaveCantina } from "@/lib/cantina/gruppo";
import { chiaveIdentita } from "@/lib/cantina/scambio/piano";
import type { RigaEsportazione } from "@/lib/cantina/scambio/esporta";
import { getSupabaseClient } from "@/lib/supabase/client";
import { useVinea } from "@/lib/vinea-store";
import { createCellarService } from "@/services/cellar-service";
import type { CellarBottle } from "@/data/cellar";
import type { Wine } from "@/data/wines";

/**
 * Le righe della Cantina dell'utente come righe di esportazione e le sue identità come chiavi di confronto.
 * Funzione pura: legge solo ciò che l'utente ha già nella propria Cantina (nessun prezzo di vendita, nessun id).
 * Una scheda senza bottiglie chiuse non è esportata: il file descrive ciò che si possiede, non lo storico.
 * Restano fuori: le bottiglie aperte o consumate (`quantita` 0) e quelle già VENDUTE (`saleStatus` «venduta»: escono dal
 * possesso quando l'annuncio chiude, anche se la bottiglia risulta ancora chiusa). Una bottiglia in vendita è ancora
 * dell'utente e si esporta. È un riepilogo per gruppo (vino, annata, formato), NON un backup: date d'acquisto, note,
 * posizioni e costi diversi fra le bottiglie dello stesso gruppo non entrano nel file e non rientrano con l'importazione.
 */
export function righeDaCantina(vini: readonly Wine[], bottiglie: readonly CellarBottle[]): { righe: RigaEsportazione[]; identita: Set<string> } {
  const righe: RigaEsportazione[] = [];
  const identita = new Set<string>();
  for (const w of vini) {
    const chiave = chiaveCantina(w);
    const delGruppo = bottiglie.filter((b) => b.wineVintageId === chiave && b.saleStatus !== "venduta");
    // L'identità conta anche se le bottiglie sono finite: ricomprare lo stesso vino non è un doppione "per caso".
    identita.add(chiaveIdentita({ produttore: w.produttore, nome: w.nome, annata: w.annata, formato: w.formato }));
    const quantita = delGruppo.reduce((s, b) => s + (b.quantita > 0 ? b.quantita : 0), 0);
    if (quantita <= 0) continue;
    const costi = new Set(delGruppo.filter((b) => b.quantita > 0).map((b) => b.acquisitionCostCents ?? null));
    const costo = costi.size === 1 ? [...costi][0]! : null;
    righe.push({
      produttore: w.produttore,
      nome: w.nome,
      annata: w.annata,
      regione: w.regione,
      ...(w.paese ? { paese: w.paese } : {}),
      tipo: w.tipo,
      formato: w.formato,
      quantita,
      acquisitionCostCents: costo,
    });
  }
  return { righe, identita };
}

/** `ScambioCantina` collegato alla Cantina vera: la porta è `cellar_bottiglie_aggiungi`, al termine la Cantina si ricarica. */
export function ScambioCantinaCollegato() {
  const { viniCantina, bottiglieCantina, ricaricaCantina } = useVinea();
  const porta = useMemo(() => createCellarService(getSupabaseClient()), []);
  const { righe, identita } = useMemo(() => righeDaCantina(viniCantina, bottiglieCantina), [viniCantina, bottiglieCantina]);
  return (
    <div data-testid="scambio-cantina">
      <ScambioCantina
        porta={porta}
        identitaEsistenti={identita}
        righeEsportazione={righe}
        onImportata={(r) => {
          if (r.importate > 0) void ricaricaCantina();
        }}
      />
    </div>
  );
}
