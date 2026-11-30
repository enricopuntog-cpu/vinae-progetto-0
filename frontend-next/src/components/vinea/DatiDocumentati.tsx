// WI-020 — l'elenco dei dati documentati, uguale in scheda vino, annuncio e Cantina. Ogni voce porta la sua fonte, con
// la licenza e l'attribuzione registrate su quella fonte.

import type { DatoDocumentato } from "@/lib/wine-intelligence/dati-documentati";

function Collegamento({ url, children }: { url: string | null; children: string }) {
  return url ? (
    <a href={url} target="_blank" rel="noopener noreferrer nofollow" className="underline">
      {children}
    </a>
  ) : (
    <>{children}</>
  );
}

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
              {d.valore}{" "}
              <span className="text-[11px] text-muted-foreground">
                (fonte: <Collegamento url={d.fonteUrl}>{d.fonte}</Collegamento>)
              </span>
              <span className="block break-words text-[11px] text-muted-foreground" data-testid="attribuzione-dato">
                {d.licenza ? (
                  <>
                    Licenza: <Collegamento url={d.licenzaUrl}>{d.licenza}</Collegamento>
                  </>
                ) : (
                  "Licenza non indicata"
                )}
                {d.attribuzione ? ` · ${d.attribuzione}` : ""}
              </span>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
