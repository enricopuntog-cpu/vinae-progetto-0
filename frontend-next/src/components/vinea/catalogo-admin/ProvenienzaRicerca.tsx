"use client";

// WI-020 — da dove viene un'informazione proposta, letta da chi deve deciderla: riferimenti, data di acquisizione,
// attendibilità e diritti. Si chiede con un gesto; un riferimento diventa un collegamento solo se è `https`.

import { useState } from "react";
import { Button } from "@/components/ui/button";
import type { RiferimentoRicerca } from "@/lib/catalogo-admin/catalogo-admin";
import type { Result } from "@/services/types";

export function ProvenienzaRicerca({
  leggi,
  rivendicazione,
}: {
  leggi: () => Promise<Result<Record<string, RiferimentoRicerca[]>>>;
  rivendicazione: number;
}) {
  const [riferimenti, setRiferimenti] = useState<RiferimentoRicerca[] | null>(null);
  const [errore, setErrore] = useState<string | null>(null);
  const [inCorso, setInCorso] = useState(false);

  if (riferimenti) {
    if (!riferimenti.length) {
      return <p className="text-xs text-muted-foreground">Nessuna provenienza di ricerca: proposta inserita a mano.</p>;
    }
    return (
      <ul className="mt-1 space-y-1 text-xs" data-testid={`provenienza-${rivendicazione}`}>
        {riferimenti.map((r) => (
          <li key={r.riferimento} className="break-words">
            {r.riferimento.startsWith("https://") ? (
              <a href={r.riferimento} target="_blank" rel="noreferrer noopener" className="underline">
                {r.riferimento}
              </a>
            ) : (
              r.riferimento
            )}
            <span className="text-muted-foreground">
              {" "}
              · acquisita il {new Date(r.acquisita).toLocaleDateString("it-IT")} · attendibilità {r.attendibilita}/5 ·
              diritti: {r.diritti} · inviata da {r.inviata_da}
            </span>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <div>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        disabled={inCorso}
        onClick={async () => {
          setInCorso(true);
          setErrore(null);
          const r = await leggi();
          if (r.ok) setRiferimenti(r.data[String(rivendicazione)] ?? []);
          else setErrore(r.error);
          setInCorso(false);
        }}
      >
        Mostra provenienza
      </Button>
      {errore ? (
        <p role="alert" className="text-xs text-destructive">
          {errore}
        </p>
      ) : null}
    </div>
  );
}
