// WI-EXECUTION-19 / B — la composizione dei vitigni documentata, uguale in scheda canonica e vino collegato. Ogni composizione porta la
// sua fonte e il suo livello (annata o vino); le percentuali compaiono solo se la fonte le dichiara.

import { stessoNome, type ComposizioneVitigni } from "@/lib/wine-intelligence/composizione-vitigni";

export function ComposizioneVitigniElenco({ composizioni, titolo = "Composizione dei vitigni (documentata)" }: { composizioni: ComposizioneVitigni[]; titolo?: string }) {
  if (!composizioni.length) return null;
  return (
    <section className="rounded-2xl border border-border bg-card p-4 text-sm" data-testid="composizione-vitigni">
      <h2 className="text-xs font-semibold text-antracite">{titolo}</h2>
      <ul className="mt-1 space-y-2">
        {composizioni.map((c, i) => (
          <li key={`${c.livello}-${c.anno ?? ""}-${i}`} data-testid="composizione-vitigni-voce">
            <p className="text-[11px] text-muted-foreground">{c.livello === "annata" ? `Annata ${c.anno}` : "Vino, senza annata specifica"}</p>
            <ul>
              {c.vitigni.map((v, j) => (
                <li key={j}>
                  {v.vitigno ?? v.dichiarato}
                  {v.percentuale !== null ? ` ${v.percentuale}%` : ""}
                  {v.vitigno === null ? (
                    <span className="text-[11px] text-muted-foreground"> (nome dichiarato dalla fonte, non nel dizionario del catalogo)</span>
                  ) : !stessoNome(v) ? (
                    <span className="text-[11px] text-muted-foreground"> (la fonte scrive «{v.dichiarato}»)</span>
                  ) : null}
                </li>
              ))}
            </ul>
            <span className="block break-words text-[11px] text-muted-foreground" data-testid="composizione-vitigni-fonte">
              Fonte: {c.fonte}. {c.licenza ? `Licenza: ${c.licenza}` : "Licenza non indicata"}
              {c.attribuzione ? ` · ${c.attribuzione}` : ""}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
