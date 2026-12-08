"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { COLONNE, INTESTAZIONI_ESPORTAZIONE, COLONNE_OBBLIGATORIE, type Colonna, type Mappatura, mappaturaValida, riconosciColonne } from "@/lib/cantina/scambio/colonne";
import { LIMITI_FILE, scriviCsv } from "@/lib/cantina/scambio/csv";
import { esportaCantinaCsv, modelloImportazioneCsv, type RigaEsportazione } from "@/lib/cantina/scambio/esporta";
import {
  costruisciPiano,
  eseguiPiano,
  rapportoComeRighe,
  stimaAttesaMs,
  type Avanzamento,
  type EsitoPiano,
  type Piano,
  type PortaImportazione,
  type Rapporto,
  type StatoRiga,
} from "@/lib/cantina/scambio/piano";

const MESSAGGI_FILE: Record<string, string> = {
  vuoto: "Il file è vuoto.",
  troppo_grande: `Il file è troppo grande (massimo ${Math.round(LIMITI_FILE.byte / 1000)} kB).`,
  troppe_righe: `Il file ha troppe righe (massimo ${LIMITI_FILE.righeDati}). Dividilo in più file.`,
  troppe_colonne: `Il file ha troppe colonne (massimo ${LIMITI_FILE.colonne}).`,
  virgolette_non_chiuse: "Il file non è un CSV valido: c'è una virgoletta non chiusa.",
  solo_intestazione: "Il file contiene solo l'intestazione: aggiungi almeno una riga.",
  colonne_mancanti: "Non riconosciamo alcune colonne obbligatorie: indicale qui sotto.",
};

const ETICHETTA_STATO: Record<StatoRiga, string> = {
  pronta: "Pronta",
  da_correggere: "Da correggere",
  duplicata_nel_file: "Doppione nel file",
  gia_in_cantina: "Già in Cantina",
};

function scarica(nome: string, testo: string) {
  const url = URL.createObjectURL(new Blob([testo], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = nome;
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * WI-EXECUTION-11 / E — esporta e importa la Cantina in CSV. Importazione guidata: file → mappatura delle colonne →
 * anteprima con lo stato di ogni riga → conferma esplicita → rapporto. Non scrive nulla finché l'utente non conferma e
 * lo fa solo tramite la porta iniettata (`aggiungiBottiglie`): niente pubblicazione, niente proposte al catalogo,
 * nessuna cancellazione o sovrascrittura.
 */
export function ScambioCantina({
  porta,
  identitaEsistenti,
  righeEsportazione,
  onImportata,
}: {
  porta: PortaImportazione;
  identitaEsistenti?: ReadonlySet<string>;
  righeEsportazione: readonly RigaEsportazione[];
  onImportata?: (rapporto: Rapporto) => void;
}) {
  const idFile = useId();
  const [testo, setTesto] = useState<string | null>(null);
  const [mappaturaManuale, setMappaturaManuale] = useState<Mappatura | null>(null);
  const [incluse, setIncluse] = useState<ReadonlySet<number> | null>(null);
  const [inCorso, setInCorso] = useState(false);
  const [rapporto, setRapporto] = useState<Rapporto | null>(null);
  const [avanzamento, setAvanzamento] = useState<Avanzamento | null>(null);
  const [adesso, setAdesso] = useState(() => Date.now());
  const fermo = useRef<AbortController | null>(null);

  // Il conto alla rovescia dell'attesa per il limite di ritmo: un secondo alla volta, solo mentre si aspetta.
  const attesaFinoA = avanzamento?.attesaFinoA;
  useEffect(() => {
    if (!attesaFinoA) return;
    const id = setInterval(() => setAdesso(Date.now()), 1000);
    return () => clearInterval(id);
  }, [attesaFinoA]);

  const esito: EsitoPiano | null = useMemo(
    () => (testo === null ? null : costruisciPiano(testo, { ...(mappaturaManuale ? { mappatura: mappaturaManuale } : {}), ...(identitaEsistenti ? { giaInCantina: identitaEsistenti } : {}) })),
    [testo, mappaturaManuale, identitaEsistenti],
  );
  const piano: Piano | null = esito?.ok ? esito.piano : null;
  const scelte = useMemo(
    () => incluse ?? new Set(piano?.righe.filter((r) => r.stato === "pronta").map((r) => r.numero) ?? []),
    [incluse, piano],
  );
  const bottiglieScelte = piano ? piano.righe.filter((r) => scelte.has(r.numero) && r.riga).reduce((s, r) => s + r.riga!.quantita, 0) : 0;

  async function leggiFile(file: File | undefined) {
    setRapporto(null);
    setAvanzamento(null);
    setIncluse(null);
    setMappaturaManuale(null);
    if (!file) return setTesto(null);
    if (file.size > LIMITI_FILE.byte) return setTesto("x".repeat(LIMITI_FILE.byte + 1)); // senza leggerlo: lo rifiuta la lettura con il suo messaggio
    setTesto(await file.text());
  }

  async function conferma() {
    if (!piano || inCorso || bottiglieScelte === 0) return;
    setInCorso(true);
    setAvanzamento(null);
    const controllo = new AbortController();
    fermo.current = controllo;
    try {
      const r = await eseguiPiano(piano, porta, { incluse: scelte, segnale: controllo.signal, onAvanzamento: setAvanzamento });
      setRapporto(r);
      onImportata?.(r);
    } finally {
      fermo.current = null;
      setInCorso(false);
      setAvanzamento(null);
    }
  }

  const righeDaScrivere = piano ? piano.righe.filter((r) => scelte.has(r.numero) && r.riga && r.stato !== "da_correggere").length : 0;
  const attesaStimata = Math.round(stimaAttesaMs(righeDaScrivere) / 60_000);
  const secondiAttesa = attesaFinoA ? Math.max(0, Math.ceil((attesaFinoA - adesso) / 1000)) : 0;

  return (
    <section aria-labelledby={`${idFile}-titolo`} className="space-y-6">
      <div className="space-y-2">
        <h2 id={`${idFile}-titolo`} className="font-serif text-xl">Esporta e importa la Cantina</h2>
        <p className="text-sm text-muted-foreground">
          File CSV (si apre in Excel). Importare aggiunge bottiglie private alla tua Cantina: non pubblica nulla, non modifica né
          cancella ciò che hai già e non invia niente al catalogo condiviso.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" disabled={righeEsportazione.length === 0} onClick={() => scarica("cantina-vinea.csv", esportaCantinaCsv(righeEsportazione))}>
            Esporta la mia Cantina
          </Button>
          <Button type="button" variant="outline" onClick={() => scarica("modello-cantina-vinea.csv", modelloImportazioneCsv())}>
            Scarica il modello
          </Button>
        </div>
      </div>

      <div className="space-y-2">
        <Label htmlFor={idFile}>File CSV da importare</Label>
        <Input id={idFile} type="file" accept=".csv,text/csv" onChange={(e) => void leggiFile(e.target.files?.[0])} />
      </div>

      {esito && !esito.ok ? (
        <div role="alert" className="space-y-3 text-sm">
          <p>{MESSAGGI_FILE[esito.errore] ?? "Il file non si può leggere."}</p>
          {esito.errore === "colonne_mancanti" && esito.intestazioni ? (
            <MappaturaColonne intestazioni={esito.intestazioni} valore={mappaturaManuale ?? riconosciColonne(esito.intestazioni)} onCambia={setMappaturaManuale} />
          ) : null}
        </div>
      ) : null}

      {piano ? (
        <div className="space-y-4">
          <p className="text-sm" aria-live="polite">
            {piano.riepilogo.pronta} righe pronte, {piano.riepilogo.da_correggere} da correggere, {piano.riepilogo.duplicata_nel_file} doppioni nel file,{" "}
            {piano.riepilogo.gia_in_cantina} già in Cantina.
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <caption className="sr-only">Anteprima dell&apos;importazione</caption>
              <thead>
                <tr>
                  <th scope="col" className="p-2">Includi</th>
                  <th scope="col" className="p-2">Riga</th>
                  <th scope="col" className="p-2">Vino</th>
                  <th scope="col" className="p-2">Bottiglie</th>
                  <th scope="col" className="p-2">Stato</th>
                </tr>
              </thead>
              <tbody>
                {piano.righe.map((r) => (
                  <tr key={r.numero} className="border-t">
                    <td className="p-2">
                      <input
                        type="checkbox"
                        aria-label={`Includi la riga ${r.numero}`}
                        disabled={r.stato === "da_correggere"}
                        checked={scelte.has(r.numero)}
                        onChange={(e) => {
                          const n = new Set(scelte);
                          if (e.target.checked) n.add(r.numero);
                          else n.delete(r.numero);
                          setIncluse(n);
                        }}
                      />
                    </td>
                    <td className="p-2">{r.numero}</td>
                    <td className="p-2">{r.riga ? `${r.riga.produttore} — ${r.riga.nome} ${r.riga.annata}` : "—"}</td>
                    <td className="p-2">{r.riga ? `${r.riga.quantita} × ${r.riga.formato}` : "—"}</td>
                    <td className="p-2">
                      {ETICHETTA_STATO[r.stato]}
                      {r.problemi.length > 0 ? <span className="block text-destructive">{r.problemi.map((p) => p.messaggio).join(" ")}</span> : null}
                      {r.avvisi.length > 0 ? <span className="block text-muted-foreground">{r.avvisi.map((p) => p.messaggio).join(" ")}</span> : null}
                      {r.stato === "gia_in_cantina" ? <span className="block text-muted-foreground">Includerla aggiunge altre bottiglie a quelle che hai.</span> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {attesaStimata > 0 && !inCorso && !rapporto ? (
            <p className="text-sm text-muted-foreground" data-testid="scambio-stima">
              Per rispettare il limite di scritture dell&apos;app l&apos;importazione di {righeDaScrivere} righe richiede circa {attesaStimata}{" "}
              {attesaStimata === 1 ? "minuto" : "minuti"} di attesa. Puoi fermarla quando vuoi e riprenderla rilanciando lo stesso file: le righe già
              importate non si ripetono.
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" onClick={() => void conferma()} disabled={inCorso || bottiglieScelte === 0 || rapporto !== null}>
              {inCorso ? "Importazione in corso…" : `Importa ${bottiglieScelte} ${bottiglieScelte === 1 ? "bottiglia" : "bottiglie"}`}
            </Button>
            {inCorso ? (
              <Button type="button" variant="outline" onClick={() => fermo.current?.abort()} data-testid="scambio-ferma">
                Ferma l&apos;importazione
              </Button>
            ) : null}
          </div>
          {inCorso && avanzamento ? (
            <div role="status" aria-live="polite" className="space-y-1 text-sm" data-testid="scambio-avanzamento">
              <progress className="w-full" max={Math.max(1, avanzamento.totali)} value={avanzamento.fatte} aria-label="Avanzamento dell'importazione" />
              <p>
                {avanzamento.fatte} di {avanzamento.totali} righe trattate ({avanzamento.importate} aggiunte, {avanzamento.replay} già presenti, {avanzamento.fallite} non riuscite).
              </p>
              {attesaFinoA ? <p className="text-muted-foreground">In attesa per il limite di scritture: riprendo tra {secondiAttesa} s.</p> : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {piano && rapporto ? (
        <div role="status" className="space-y-2 text-sm">
          <p data-testid="scambio-rapporto">
            Aggiunte {rapporto.bottiglie} bottiglie in {rapporto.importate} righe
            {rapporto.replay > 0 ? `; ${rapporto.replay} righe erano già state importate da questo stesso file e non sono state ripetute` : ""}; {rapporto.fallite}{" "}
            non riuscite, {rapporto.saltate} non importate.
            {rapporto.fermataPer === "errori" ? " L'importazione si è fermata dopo troppi errori di fila." : ""}
            {rapporto.fermataPer === "ritmo" ? " L'importazione si è fermata perché il limite di scritture non si è liberato: riprova tra qualche minuto." : ""}
            {rapporto.fermataPer === "utente" ? " Hai fermato l'importazione." : ""}
            {rapporto.interrotta ? " Per riprendere, carica di nuovo lo stesso file con le stesse colonne: le righe già importate non si ripetono." : ""}
          </p>
          {rapporto.interrotta ? (
            <Button type="button" variant="outline" onClick={() => { setRapporto(null); setAvanzamento(null); }} data-testid="scambio-riprendi">
              Riprendi da dove si era fermata
            </Button>
          ) : null}
          {rapporto.fallite + rapporto.saltate > 0 ? (
            <Button type="button" variant="outline" onClick={() => scarica("rapporto-importazione.csv", scriviCsv(rapportoComeRighe(piano, rapporto)))}>
              Scarica il rapporto
            </Button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function MappaturaColonne({ intestazioni, valore, onCambia }: { intestazioni: string[]; valore: Mappatura; onCambia: (m: Mappatura) => void }) {
  const base = useId();
  const valida = mappaturaValida(valore, intestazioni.length);
  return (
    <fieldset className="space-y-2">
      <legend className="font-medium">Abbina le colonne del tuo file</legend>
      {COLONNE.map((c: Colonna) => (
        <div key={c} className="flex items-center gap-2">
          <Label htmlFor={`${base}-${c}`} className="w-48">
            {INTESTAZIONI_ESPORTAZIONE[c]}
            {COLONNE_OBBLIGATORIE.includes(c) ? " *" : ""}
          </Label>
          <select
            id={`${base}-${c}`}
            className="rounded-md border bg-background p-1"
            value={valore[c] ?? ""}
            onChange={(e) => {
              const n: Mappatura = { ...valore };
              if (e.target.value === "") delete n[c];
              else n[c] = Number(e.target.value);
              onCambia(n);
            }}
          >
            <option value="">— nessuna —</option>
            {intestazioni.map((h, i) => (
              <option key={i} value={i}>{h || `Colonna ${i + 1}`}</option>
            ))}
          </select>
        </div>
      ))}
      <p className="text-muted-foreground">{valida ? "Mappatura completa." : "Servono Produttore, Vino e Annata, ciascuna su una colonna diversa."}</p>
    </fieldset>
  );
}
