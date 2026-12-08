"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { analizzaCodice, messaggioCodice } from "@/lib/barcode/gtin";
import {
  etichettaCandidato,
  risolviCodice,
  type CandidatoCodice,
  type PortaCodici,
  type RisoluzioneCodice,
} from "@/lib/barcode/lookup";
import { leggiCodiceDaImmagine, rilevatoreDisponibile } from "@/lib/barcode/rilevatore";

/**
 * WI-EXECUTION-11 / D — «Hai il codice a barre?». Inserimento manuale (cifre come stampate, anche con gli zeri iniziali),
 * ricerca per codice dalla porta iniettata, elenco dei risultati da confermare e, sempre, la via d'uscita: compilare a mano
 * o leggere l'etichetta. La fotocamera c'è solo dove il browser sa leggere i codici (nessuna libreria, nessun invio).
 * Il componente non scrive nulla: restituisce al chiamante la scelta dell'utente.
 */
export function LookupCodiceBarre({
  porta,
  onScelto,
  onManuale,
  onOcr,
}: {
  porta: PortaCodici;
  /** L'utente ha confermato un candidato: il chiamante decide che cosa precompilare. */
  onScelto: (candidato: CandidatoCodice, codiceGrezzo: string) => void;
  onManuale: (codiceGrezzo: string | null) => void;
  /** Assente: il pulsante «Leggi l'etichetta» non compare. */
  onOcr?: () => void;
}) {
  const idCampo = useId();
  const [testo, setTesto] = useState("");
  const [toccato, setToccato] = useState(false);
  const [inCorso, setInCorso] = useState(false);
  const [esito, setEsito] = useState<RisoluzioneCodice | null>(null);
  const [fotocamera, setFotocamera] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  // Numero dell'ultima ricerca richiesta: la risposta di una ricerca superata (codice cambiato nel frattempo) si scarta.
  const ultima = useRef(0);

  // Il rilevatore dipende dal browser: si decide dopo il montaggio, per non divergere dal rendering del server.
  useEffect(() => setFotocamera(rilevatoreDisponibile()), []);

  const analisi = analizzaCodice(testo);
  const errore = toccato && testo.trim() !== "" ? messaggioCodice(analisi) : null;

  const cerca = async (daCercare: string) => {
    if (inCorso) return;
    const numero = ++ultima.current;
    setInCorso(true);
    setEsito(null);
    try {
      const risultato = await risolviCodice(daCercare, porta);
      if (numero === ultima.current) setEsito(risultato);
    } finally {
      if (numero === ultima.current) setInCorso(false);
    }
  };

  const daFoto = async (file: File | undefined) => {
    if (!file) return;
    const letto = await leggiCodiceDaImmagine(file);
    if (letto) {
      setTesto(letto);
      setToccato(true);
      await cerca(letto);
    } else {
      setEsito({
        codice: analizzaCodice(""),
        candidati: [],
        azione: "manuale_o_ocr",
        messaggio: "Non sono riuscito a leggere il codice dalla foto: scrivilo a mano o compila i dati.",
      });
    }
  };

  return (
    <section className="space-y-3 rounded-2xl border border-border bg-card p-4" aria-label="Ricerca per codice a barre" data-testid="lookup-codice-barre">
      <div className="space-y-1">
        <Label htmlFor={idCampo}>Codice a barre (facoltativo)</Label>
        <div className="flex gap-2">
          <Input
            id={idCampo}
            value={testo}
            inputMode="numeric"
            autoComplete="off"
            placeholder="Es. 4006381333931"
            aria-invalid={errore ? true : undefined}
            aria-describedby={errore ? `${idCampo}-errore` : undefined}
            onChange={(e) => {
              setTesto(e.target.value);
              ultima.current += 1; // una ricerca in volo per il testo precedente non vale più
              setInCorso(false);
              setEsito(null);
            }}
            onBlur={() => setToccato(true)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                setToccato(true);
                void cerca(testo);
              }
            }}
          />
          <Button
            type="button"
            variant="outline"
            disabled={inCorso || !analisi.valido}
            onClick={() => void cerca(testo)}
          >
            {inCorso ? "Cerco…" : "Cerca"}
          </Button>
        </div>
        {errore ? (
          <p id={`${idCampo}-errore`} role="alert" className="text-xs text-destructive">
            {errore}
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">
            Le cifre sotto le barre, anche con gli zeri iniziali. La ricerca propone un vino: lo confermi tu.
          </p>
        )}
      </div>

      {fotocamera ? (
        <div>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            capture="environment"
            className="sr-only"
            aria-label="Fotografa il codice a barre"
            tabIndex={-1}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = ""; // permette di riselezionare la stessa foto
              void daFoto(file);
            }}
          />
          <Button type="button" variant="ghost" size="sm" onClick={() => fileRef.current?.click()}>
            Inquadra il codice
          </Button>
        </div>
      ) : null}

      {esito ? (
        <div className="space-y-2" role="status">
          {esito.messaggio ? <p className="text-sm">{esito.messaggio}</p> : null}
          {esito.candidati.length > 0 ? (
            <ul className="space-y-2">
              {esito.candidati.map((c) => (
                <li key={c.id} className="flex items-center justify-between gap-3 rounded-lg border border-border p-3 text-sm">
                  <span>
                    {etichettaCandidato(c)}
                    {c.affidabilita === "dichiarato" ? (
                      <span className="ml-2 text-xs text-muted-foreground">indicato da un utente, non verificato</span>
                    ) : null}
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    aria-label={`${esito.azione === "conferma" ? "È questo" : "Scelgo questo"}: ${etichettaCandidato(c)}`}
                    disabled={c.entita === "confezione"}
                    onClick={() => onScelto(c, esito.codice.valido ? esito.codice.grezzo : testo)}
                  >
                    {esito.azione === "conferma" ? "È questo" : "Scelgo questo"}
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={() => onManuale(analisi.valido ? analisi.grezzo : null)}>
          Compila a mano
        </Button>
        {onOcr ? (
          <Button type="button" variant="ghost" size="sm" onClick={onOcr}>
            Leggi l&apos;etichetta
          </Button>
        ) : null}
      </div>
    </section>
  );
}
