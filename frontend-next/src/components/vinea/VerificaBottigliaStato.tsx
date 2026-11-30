"use client";

// WI-020 — la pratica di verifica vista dal proprietario: stato, una sola foto privata della bottiglia da far
// analizzare (consenso separato, solo se la funzione è accesa) e ritiro di richiesta e consenso. Nessun esito di
// autenticità esiste. La nota interna del revisore non arriva qui.

import { useCallback, useEffect, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Button } from "@/components/ui/button";
import { ETICHETTE_SEGNALE, type SegnaleAutenticita } from "@/lib/autenticita/analisi";
import { allegaFoto, fotoDellaBottiglia, ritiraPratica, STATI_PRATICA, type FotoBottiglia, type PraticaMia } from "@/lib/autenticita/pratica";

export function VerificaBottigliaStato({
  client,
  bottleUnitId,
  pratica,
  onCambio,
}: {
  client: SupabaseClient;
  bottleUnitId: string;
  pratica: PraticaMia;
  /** Rilegge la pratica dopo una scrittura. */
  onCambio: () => void;
}) {
  const [foto, setFoto] = useState<FotoBottiglia[] | null>(null);
  const [scelta, setScelta] = useState<string | null>(null);
  const [consenso, setConsenso] = useState(false);
  const [inCorso, setInCorso] = useState(false);
  const [errore, setErrore] = useState<string | null>(null);
  const puoAllegare = !pratica.foto;

  useEffect(() => {
    if (!puoAllegare) return;
    let annullato = false;
    void fotoDellaBottiglia(client, bottleUnitId).then((r) => {
      if (!annullato) setFoto(r);
    });
    return () => {
      annullato = true;
    };
  }, [client, bottleUnitId, puoAllegare]);

  const esegui = useCallback(
    async (azione: () => Promise<{ ok: true } | { ok: false; error: string }>) => {
      setInCorso(true);
      setErrore(null);
      const r = await azione();
      setInCorso(false);
      if (r.ok) onCambio();
      else setErrore(r.error);
    },
    [onCambio],
  );

  return (
    <div className="w-full space-y-2 rounded-xl border border-border bg-card p-3 text-xs" data-testid="verifica-pratica">
      <p className="font-semibold">Verifica di questa bottiglia</p>
      <p role="status">{STATI_PRATICA[pratica.stato]}</p>
      <p className="text-muted-foreground">
        Segnali inviati: {pratica.segnali.map((s) => ETICHETTE_SEGNALE[s as SegnaleAutenticita] ?? s).join(" · ")}. Nessuno
        stabilisce se la bottiglia è autentica.
      </p>

      {pratica.foto ? (
        <p data-testid="verifica-foto-allegata">
          Hai allegato una foto il {new Date(pratica.foto.consensoIl).toLocaleDateString("it-IT")}.{" "}
          {!pratica.foto.integra
            ? "Il file è cambiato o è stato rimosso: non sarà analizzato."
            : pratica.foto.analizzata
              ? "È stata letta per cercare incongruenze; la valutazione resta a una persona."
              : "Non è ancora stata letta."}
        </p>
      ) : foto && foto.length > 0 ? (
        <fieldset className="space-y-2" data-testid="verifica-foto-scelta">
          <legend>Allega una foto dell&apos;etichetta fra quelle private di questa bottiglia (facoltativo)</legend>
          <div className="flex flex-wrap gap-2">
            {foto.map((f, i) => (
              <label key={f.percorso} className="flex flex-col items-center gap-1">
                {f.anteprima ? (
                  // eslint-disable-next-line @next/next/no-img-element -- URL firmato temporaneo di una foto privata
                  <img src={f.anteprima} alt={`Foto ${i + 1} della bottiglia`} className="h-20 w-20 rounded object-cover" />
                ) : null}
                <span className="flex items-center gap-1">
                  <input type="radio" name={`foto-${pratica.id}`} checked={scelta === f.percorso} onChange={() => setScelta(f.percorso)} />
                  Foto {i + 1}
                </span>
              </label>
            ))}
          </div>
          <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-0.5" checked={consenso} onChange={(e) => setConsenso(e.target.checked)} />
            <span>
              Acconsento a far leggere a Vinea questa sola foto per cercare incongruenze con ciò che ho dichiarato. Posso
              ritirare il consenso in ogni momento.
            </span>
          </label>
          <Button
            type="button"
            size="sm"
            disabled={!scelta || !consenso || inCorso}
            onClick={() => void esegui(() => allegaFoto(client, pratica.id, scelta as string))}
          >
            Allega la foto
          </Button>
        </fieldset>
      ) : null}

      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={inCorso}
        onClick={() => void esegui(() => ritiraPratica(client, pratica.id))}
      >
        Ritira la richiesta e il consenso
      </Button>
      {errore ? (
        <p role="alert" className="text-destructive">
          {errore}
        </p>
      ) : null}
    </div>
  );
}
