"use client";

// WI-020 — tutto ciò che il proprietario può ancora ritirare: richieste di verifica aperte e foto consensate anche di
// pratiche chiuse. Non dipende dagli interruttori delle verifiche, dalle sospensioni né dalla bottiglia mostrata:
// ritirare un consenso deve essere sempre possibile. Senza nulla da ritirare non compare.

import { useCallback, useEffect, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Button } from "@/components/ui/button";
import { leggiConsensiMiei, ritiraPratica, type ConsensoVerifica } from "@/lib/autenticita/pratica";

export function ConsensiVerifica({ client }: { client: SupabaseClient }) {
  const [consensi, setConsensi] = useState<ConsensoVerifica[]>([]);
  const [inCorso, setInCorso] = useState<string | null>(null);
  const [errore, setErrore] = useState<string | null>(null);

  const rileggi = useCallback(() => leggiConsensiMiei(client).then(setConsensi), [client]);
  useEffect(() => {
    let annullato = false;
    void leggiConsensiMiei(client).then((r) => {
      if (!annullato) setConsensi(r);
    });
    return () => {
      annullato = true;
    };
  }, [client]);

  if (!consensi.length) return null;
  return (
    <section className="rounded-2xl border border-border bg-card p-3 text-xs" data-testid="verifica-consensi">
      <h2 className="font-semibold">Le tue richieste di verifica e i consensi attivi</h2>
      <ul className="mt-1 space-y-1">
        {consensi.map((c) => (
          <li key={c.id} className="flex flex-wrap items-center justify-between gap-2">
            <span>
              {c.produttore} — {c.nome} {c.annata ?? ""}
              <span className="text-muted-foreground">
                {" "}
                · richiesta {c.stato === "chiusa" ? "chiusa" : "aperta"} dal {new Date(c.apertaIl).toLocaleDateString("it-IT")}
                {c.consensoFotoIl ? " · con una foto allegata" : ""}
              </span>
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={inCorso !== null}
              onClick={async () => {
                setInCorso(c.id);
                setErrore(null);
                const r = await ritiraPratica(client, c.id);
                if (r.ok) await rileggi();
                else setErrore(r.error);
                setInCorso(null);
              }}
            >
              Ritira
            </Button>
          </li>
        ))}
      </ul>
      <p className="mt-1 text-muted-foreground">
        Ritirando si chiude la richiesta, si revoca il consenso sulla foto e si eliminano le informazioni lette da essa.
      </p>
      {errore ? (
        <p role="alert" className="text-destructive">
          {errore}
        </p>
      ) : null}
    </section>
  );
}
