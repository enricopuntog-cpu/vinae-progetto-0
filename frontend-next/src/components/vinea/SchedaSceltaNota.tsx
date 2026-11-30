// WI-020 — nel wizard: dice quale scheda del catalogo accompagnerà la bottiglia e che cosa NON succede da sola.

import Link from "next/link";
import type { SchedaScelta } from "@/lib/vendi/scheda-scelta";

export function SchedaSceltaNota({ scheda, proposta }: { scheda: SchedaScelta; proposta: boolean }) {
  return (
    <div className="rounded-2xl border border-oro/40 bg-oro/10 p-3 text-xs" data-testid="scheda-scelta">
      <p>
        Scheda del catalogo scelta:{" "}
        <b>
          {scheda.produttore} — {scheda.nome}
        </b>
        .{" "}
        <Link href={`/vino-catalogo/${scheda.codice}`} target="_blank" className="underline">
          Apri la scheda
        </Link>
      </p>
      <p className="mt-1 text-muted-foreground">
        Resterà una tua scelta privata su questa bottiglia. Il collegamento verificato lo decide un curatore
        {proposta ? ": se invii la proposta al catalogo, la riceve insieme ai dati del vino" : ""}. Se cambi produttore
        o nome, la scelta decade.
      </p>
    </div>
  );
}
