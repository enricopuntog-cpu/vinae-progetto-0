"use client";

// WI-EXECUTION-14 / C — «Descrivi il vino» nel passo Identificazione: ricerca per caratteristiche strutturate sul catalogo
// canonico (colore, stile, luogo, annata, non millesimato, formato, denominazione, vitigno, parole del nome). Non è una ricerca vettoriale e non cerca nella tua Cantina né negli annunci.
//
// L'interfaccia dice SEMPRE che cosa è stato capito e che cosa no: i vincoli usati, le equivalenze (es. «toscano» → Toscana), le
// preferenze che il motore non applica (formato ambiguo, più annate) e i concetti non documentati (gusto, abbinamento, prezzo…). Il vitigno è un
// vincolo solo se è nel dizionario del catalogo: vale sulla composizione documentata da una fonte, mai sul nome del vino.
// I dati entrano nel wizard solo con «Usa questo vino» e come SCELTA PERSONALE (stessa porta della ricerca per nome): nessun
// vino viene creato, modificato o fuso, nessun collegamento verificato.

import { useEffect, useId, useRef, useState } from "react";
import { Loader2, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { CandidatoVino } from "@/lib/vendi/foto-etichetta/candidati";
import type { CercaPerCaratteristiche, RisultatoCaratteristiche } from "@/lib/vendi/ricerca-vini/caratteristiche";
import {
  LUNGHEZZA_MASSIMA_DESCRIZIONE,
  interpretaDomanda,
  type Interpretazione,
} from "@/lib/vendi/ricerca-vini/interprete";
import type { IndiceVitigni } from "@/lib/vendi/ricerca-vini/vitigni";
import type { CampiConfermati } from "@/hooks/useFotoEtichetta";

type Props = {
  cerca: CercaPerCaratteristiche;
  /** Dizionario dei vitigni del catalogo. Assente o `null` = non disponibile: nessun vitigno diventa un vincolo, e lo si dice. */
  dizionario?: () => Promise<IndiceVitigni | null>;
  applica: (campi: CampiConfermati, candidato: CandidatoVino) => void;
};

type Stato =
  | { fase: "ferma" }
  | { fase: "in_corso" }
  | { fase: "errore"; messaggio: string }
  | { fase: "fatta"; interpretazione: Interpretazione; risultati: RisultatoCaratteristiche[] };

const LUOGO = (c: CandidatoVino): string =>
  [c.canonico?.territorio ?? c.regione, c.canonico?.paese, c.denominazione].filter(Boolean).join(", ");

/** Ciò che è stato capito, in chiaro: nulla di ciò che compare qui viene usato senza essere mostrato. */
export function SintesiInterpretazione({ i }: { i: Interpretazione }) {
  const usati: string[] = [
    ...(i.vincoli.colore ? [`colore ${{ red: "rosso", white: "bianco", rose: "rosato" }[i.vincoli.colore]}`] : []),
    ...(i.vincoli.stile ? [`stile ${{ still: "fermo", sparkling: "spumante", fortified: "liquoroso" }[i.vincoli.stile]}`] : []),
    ...i.vincoli.luoghi.map((l) => `luogo ${l}`),
    ...(i.vincoli.annata !== null ? [`annata ${i.vincoli.annata}`] : []),
    ...(i.vincoli.nonMillesimato ? ["non millesimato"] : []),
    ...(i.vincoli.formatoMl !== null ? [`formato ${i.vincoli.formatoMl} ml`] : []),
    ...(i.vincoli.denominazione !== null ? [`denominazione ${i.vincoli.denominazione}`] : []),
    ...(i.vincoli.vitigno !== null ? [`vitigno ${i.vincoli.vitigno} (come documentato da una fonte, non dal nome)`] : []),
  ];
  // Con colore, stile o luogo le parole del nome NON escludono: il database le usa per ordinare. Da sole sono obbligatorie.
  const strutturati = usati.length > 0;
  const parole = i.vincoli.parole.map((p) => `«${p}»`);
  if (!strutturati) usati.push(...i.vincoli.parole.map((p) => `nel nome «${p}»`));
  return (
    <div className="mt-2 space-y-1 text-[11px] text-muted-foreground" data-testid="ricerca-caratteristiche-interpretazione">
      <p>
        <b className="text-foreground">Cerco:</b> {usati.length > 0 ? usati.join(" · ") : "nulla che il catalogo possa filtrare"}.
        {usati.length > 0 ? " Ogni vino mostrato li rispetta tutti." : ""}
      </p>
      {strutturati && parole.length > 0 ? (
        <p data-testid="ricerca-caratteristiche-parole-ordinano">
          <b className="text-foreground">Preferisco nel nome:</b> {parole.join(", ")} — non escludono nessun vino: i vini che le contengono
          vengono prima.
        </p>
      ) : null}
      {i.equivalenze.length > 0 ? (
        <p data-testid="ricerca-caratteristiche-equivalenze">
          <b className="text-foreground">Ho letto così:</b> {i.equivalenze.map((e) => `«${e.da}» come ${e.a}`).join(", ")}.
        </p>
      ) : null}
      {i.preferenze.length > 0 ? (
        <p data-testid="ricerca-caratteristiche-preferenze">
          <b className="text-foreground">Non applicato:</b>{" "}
          {i.preferenze.map((p) => `${p.tipo} ${p.valore}`).join(", ")} — il valore non è univoco o il motore non lo applica, quindi non
          filtra; lo scegli tu nei campi.
        </p>
      ) : null}
      {i.nonInterpretabili.length > 0 ? (
        <p data-testid="ricerca-caratteristiche-non-interpretabili">
          <b className="text-foreground">Non posso usarlo per cercare:</b> {i.nonInterpretabili.join("; ")}.
        </p>
      ) : null}
    </div>
  );
}

export function RicercaCaratteristiche({ cerca, applica, dizionario }: Props) {
  const base = useId();
  const [testo, setTesto] = useState("");
  const [stato, setStato] = useState<Stato>({ fase: "ferma" });
  const [cercato, setCercato] = useState<string | null>(null);
  const [selezionato, setSelezionato] = useState<string | null>(null);
  const [applicato, setApplicato] = useState(false);
  const generazione = useRef(0);
  const controllo = useRef<AbortController | null>(null);

  // allo smontaggio la richiesta in corso si annulla: nessun aggiornamento di stato dopo la chiusura del passo
  useEffect(
    () => () => {
      generazione.current += 1;
      controllo.current?.abort();
    },
    [],
  );

  const puoCercare = testo.trim().length > 0;
  const superata = stato.fase === "fatta" && cercato !== testo.trim();

  const avvia = async () => {
    const descrizione = testo.trim();
    const mia = ++generazione.current;
    controllo.current?.abort();
    const ctl = new AbortController();
    controllo.current = ctl;
    setCercato(descrizione);
    setApplicato(false);
    setSelezionato(null);
    // il dizionario dei vitigni si legge una volta e si riusa; se non risponde, la richiesta prosegue senza vincolo di vitigno (dichiarato)
    const indice = dizionario ? await dizionario().catch(() => null) : null;
    if (mia !== generazione.current) return;
    const interpretazione = interpretaDomanda(descrizione, indice);
    if (!interpretazione.eseguibile) {
      // Niente da chiedere al server: lo si dice, senza consumare il limite di frequenza.
      setStato({ fase: "fatta", interpretazione, risultati: [] });
      return;
    }
    setStato({ fase: "in_corso" });
    const esito = await cerca(interpretazione, ctl.signal).catch(() => ({ ok: false as const, error: "Ricerca non riuscita." }));
    if (mia !== generazione.current) return;
    setStato(esito.ok ? { fase: "fatta", interpretazione, risultati: esito.data } : { fase: "errore", messaggio: esito.error });
  };

  const scelto = stato.fase === "fatta" ? (stato.risultati.find((r) => r.candidato.id === selezionato) ?? null) : null;

  return (
    <section
      className="rounded-2xl border border-border bg-card p-4"
      aria-labelledby={`${base}-titolo`}
      data-testid="ricerca-caratteristiche"
    >
      <h3 id={`${base}-titolo`} className="font-serif text-base leading-tight">
        Descrivi il vino
      </h3>
      <p className="text-[11px] text-muted-foreground">
        Scrivi cosa cerchi, per esempio «rosso toscano» o «spumante francese». Cerco per colore, stile, luogo, annata, formato, denominazione e parole del nome tra le
        schede del catalogo Vinea. Non cerco per gusto, prezzo o abbinamento: il catalogo non li ha.
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Input
          value={testo}
          maxLength={LUNGHEZZA_MASSIMA_DESCRIZIONE}
          onChange={(e) => setTesto(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && puoCercare && stato.fase !== "in_corso") {
              e.preventDefault();
              void avvia();
            }
          }}
          placeholder="Es. rosso toscano"
          aria-label="Descrivi il vino che cerchi"
          className="min-w-0 flex-1"
          data-testid="ricerca-caratteristiche-input"
        />
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!puoCercare || stato.fase === "in_corso"}
          onClick={() => void avvia()}
          data-testid="ricerca-caratteristiche-cerca-btn"
        >
          {stato.fase === "in_corso" ? (
            <>
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Cerco…
            </>
          ) : (
            <>
              <Sparkles className="h-3.5 w-3.5" /> Cerca per descrizione
            </>
          )}
        </Button>
      </div>

      {superata ? (
        <p role="status" className="mt-2 text-xs text-muted-foreground" data-testid="ricerca-caratteristiche-superata">
          La descrizione è cambiata dopo la ricerca: cerca di nuovo per vedere i vini corrispondenti.
        </p>
      ) : null}

      {!superata && stato.fase === "errore" ? (
        <p role="alert" className="mt-2 text-xs text-destructive" data-testid="ricerca-caratteristiche-errore">
          {stato.messaggio} Puoi continuare a compilare a mano.
        </p>
      ) : null}

      {!superata && stato.fase === "fatta" ? (
        <>
          <SintesiInterpretazione i={stato.interpretazione} />
          {stato.risultati.length === 0 ? (
            <p className="mt-2 text-xs" data-testid="ricerca-caratteristiche-nessuno-trovato">
              {stato.interpretazione.eseguibile
                ? "Nessuna scheda del catalogo rispetta questi vincoli. Non ho allargato la ricerca. Il catalogo può anche essere ancora vuoto o non attivo: continua a compilare a mano."
                : "Con questa descrizione non c'è nulla da cercare nel catalogo. Aggiungi un colore, un luogo o una parola del nome."}
            </p>
          ) : (
            <fieldset className="mt-2 space-y-2" data-testid="ricerca-caratteristiche-risultati">
              <legend className="text-[11px] text-muted-foreground">
                Schede del catalogo che rispettano la descrizione. Sceglile solo se è davvero il tuo vino.
              </legend>
              {stato.risultati.map(({ candidato: c, motivi }) => (
                <label
                  key={c.id}
                  className="flex cursor-pointer items-start gap-2 rounded-xl border border-border p-2 text-xs has-[:checked]:border-bordeaux"
                  data-testid={`ricerca-caratteristiche-risultato-${c.id}`}
                >
                  <input
                    type="radio"
                    name={`${base}-risultato`}
                    className="mt-0.5"
                    checked={selezionato === c.id}
                    onChange={() => {
                      setSelezionato(c.id);
                      setApplicato(false);
                    }}
                  />
                  <span>
                    <b>{c.produttore}</b> — {c.nome}
                    <span className="text-muted-foreground">
                      {c.canonico?.lwin7 ? ` · LWIN ${c.canonico.lwin7}` : " · Scheda Vinea senza codice LWIN"}
                    </span>
                    <br />
                    <span className="text-muted-foreground">
                      {LUOGO(c) || "Luogo non indicato"}
                      {motivi.length > 0 ? ` · Corrisponde per: ${motivi.join(", ")}` : ""}
                    </span>
                    {c.canonico?.fonteNome ? (
                      <span className="block text-[10px] text-muted-foreground">
                        {c.canonico.attribuzione ?? [c.canonico.fonteNome, c.canonico.licenza].filter(Boolean).join(" — ")}
                      </span>
                    ) : null}
                  </span>
                </label>
              ))}
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  className="rounded-full bg-bordeaux hover:bg-bordeaux/90"
                  disabled={!scelto}
                  onClick={() => {
                    if (!scelto) return;
                    applica(
                      {
                        produttore: scelto.candidato.produttore,
                        nome: scelto.candidato.nome,
                        annata: "",
                        denominazione: "",
                        formato: "",
                      },
                      scelto.candidato,
                    );
                    setApplicato(true);
                  }}
                  data-testid="ricerca-caratteristiche-usa-btn"
                >
                  Usa questo vino
                </Button>
                {applicato ? (
                  <span role="status" className="text-xs text-muted-foreground" data-testid="ricerca-caratteristiche-applicato">
                    Dati del vino scelto applicati ai campi. Puoi ancora modificarli.
                  </span>
                ) : null}
              </div>
            </fieldset>
          )}
        </>
      ) : null}
    </section>
  );
}
