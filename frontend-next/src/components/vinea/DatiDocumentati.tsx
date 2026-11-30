// WI-020 — l'elenco dei dati documentati, uguale in scheda vino, annuncio e Cantina. Ogni voce porta la sua fonte.

import type { DatoDocumentato } from "@/lib/wine-intelligence/dati-documentati";

export function DatiDocumentatiElenco({ dati, titolo = "Dati documentati" }: { dati: DatoDocumentato[]; titolo?: string }) {
  if (!dati.length) return null;
  return (
    <section className="rounded-2xl border border-border bg-card p-4 text-sm" data-testid="dati-documentati">
      <h2 className="text-xs font-semibold text-antracite">{titolo}</h2>
      <dl className="mt-1 space-y-1.5">
        {dati.map((d, i) => (
          <div key={`${d.attributo}-${d.annata ?? ""}-${i}`}>
            <dt className="text-[11px] text-muted-foreground">
              {d.etichetta}
              {d.annata ? ` · annata ${d.annata}` : ""}
            </dt>
            <dd>
              {d.valore} <span className="text-[11px] text-muted-foreground">(fonte: {d.fonte})</span>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
