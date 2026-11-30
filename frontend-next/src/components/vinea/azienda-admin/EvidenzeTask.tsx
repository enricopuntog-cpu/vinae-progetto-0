// WI-020 — le evidenze che un agente ha allegato al task, leggibili da chi approva (prima se ne vedeva solo il numero).

import Link from "next/link";
import type { EvidenzaTask } from "@/lib/azienda-admin/azienda-admin";

const compatto = (v: unknown): string => (typeof v === "string" ? v : JSON.stringify(v) ?? "").slice(0, 600);

export function EvidenzeTask({ tipo, evidenze }: { tipo: string; evidenze: EvidenzaTask[] }) {
  const decisionePanelloCatalogo = tipo === "ricerca.verifica" || tipo === "catalogo.proposta";
  if (!evidenze.length && !decisionePanelloCatalogo) return null;
  return (
    <div className="text-xs" data-testid="evidenze-task">
      {evidenze.length ? (
        <details>
          <summary>Evidenze registrate ({evidenze.length})</summary>
          <ul className="mt-1 space-y-1">
            {evidenze.map((e, i) => (
              <li key={`${e.quando}-${i}`} className="break-words">
                <span className="font-semibold">{e.tipo}</span> · {e.registrata_da} ·{" "}
                {new Date(e.quando).toLocaleString("it-IT")}
                <br />
                <code>{compatto(e.dettaglio)}</code>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {decisionePanelloCatalogo ? (
        <p>
          La modifica dei dati si decide nel{" "}
          <Link href="/admin/catalogo" className="underline">
            pannello del catalogo
          </Link>
          : approvare il task non la esegue.
        </p>
      ) : null}
    </div>
  );
}
