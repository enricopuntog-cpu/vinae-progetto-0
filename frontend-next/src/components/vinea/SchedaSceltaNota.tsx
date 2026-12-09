// WI-020 — nel wizard: dice quale scheda del catalogo accompagnerà la bottiglia e che cosa NON succede da sola.
// WI-EXECUTION-14 — dice anche da dove arriva la scelta (ricerca, etichetta, codice a barre) e, se produttore o nome
// sono cambiati, che la scelta è decaduta: l'utente lo vede, non lo scopre al salvataggio.

import Link from "next/link";
import type { OrigineScheda, SchedaScelta } from "@/lib/vendi/scheda-scelta";

const DA_DOVE: Record<OrigineScheda, string> = {
  ricerca: "scelta dalla ricerca nel catalogo",
  etichetta: "trovata dalla lettura dell'etichetta e confermata da te",
  codice_barre: "trovata dal codice a barre e confermata da te",
};

export function SchedaSceltaNota({
  scheda,
  proposta = false,
  decaduta = false,
}: {
  scheda: SchedaScelta;
  proposta?: boolean;
  decaduta?: boolean;
}) {
  if (decaduta) {
    return (
      <div className="rounded-2xl border border-border bg-muted/40 p-3 text-xs" data-testid="scheda-scelta-decaduta" role="status">
        <p>
          La scheda del catalogo <b>{scheda.produttore} — {scheda.nome}</b> non è più collegata: hai cambiato produttore o
          nome.
        </p>
        <p className="mt-1 text-muted-foreground">
          I dati che hai scritto restano tuoi e la bottiglia si salva senza collegamento. Per ricollegarla, cerca di nuovo
          nel catalogo o rimetti il nome della scheda.
        </p>
      </div>
    );
  }
  return (
    <div className="rounded-2xl border border-oro/40 bg-oro/10 p-3 text-xs" data-testid="scheda-scelta">
      <p>
        Scheda del catalogo scelta:{" "}
        <b>
          {scheda.produttore} — {scheda.nome}
        </b>
        {scheda.origine ? ` (${DA_DOVE[scheda.origine]})` : ""}.{" "}
        <Link href={`/vino-catalogo/${scheda.codice}`} target="_blank" className="underline">
          Apri la scheda
        </Link>
      </p>
      <p className="mt-1 text-muted-foreground">
        Resterà una tua scelta privata su questa bottiglia: non è un collegamento verificato e non modifica la scheda
        condivisa. Il collegamento verificato lo decide un curatore
        {proposta ? ": se invii la proposta al catalogo, la riceve insieme ai dati del vino" : ""}. Se cambi produttore
        o nome, la scelta decade.
      </p>
      <p className="mt-1 text-muted-foreground">
        La scheda riguarda il vino, non una specifica annata o un formato: annata e formato restano quelli che hai scritto.
      </p>
    </div>
  );
}
