"use client";

// WI-020 — per il revisore: la foto consensata di una pratica, la richiesta di lettura e le evidenze prodotte. Sono
// segnali da valutare, mai un esito di autenticità.

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ETICHETTE_SEGNALE, type SegnaleAutenticita } from "@/lib/autenticita/analisi";
import type { FotoPratica } from "@/lib/azienda-admin/controllo";

export const MESSAGGI_ANALISI: Record<string, string> = {
  non_attiva: "La verifica delle foto è spenta.",
  foto_non_disponibile: "La foto non è più analizzabile: consenso ritirato, file cambiato o pratica chiusa.",
  non_piu_valida: "La foto è cambiata o il consenso è stato ritirato durante la lettura: nulla è stato registrato.",
  acquisizione_disattivata: "L'analisi di fotografie reali è spenta nel codice: sono ammesse solo le fixture di prova.",
  file_rifiutato: "Il file non è un'immagine analizzabile.",
  ocr_non_disponibile: "La lettura automatica non è disponibile. Si può riprovare.",
  analisi_in_corso: "C'è già un'analisi in corso. Riprova fra poco.",
};
const NON_RIUSCITA = "Analisi non riuscita. Riprova.";

const MANCANTI: Record<string, string> = {
  produttore_non_letto: "produttore non letto",
  annata_non_letta: "annata non letta",
};

export async function chiediAnalisi(richiestaId: string, invia: typeof fetch = fetch): Promise<string | null> {
  try {
    const r = await invia("/api/admin/autenticita/analisi", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ richiestaId }),
    });
    if (r.ok) return null;
    const corpo = (await r.json().catch(() => ({}))) as { stato?: string };
    return MESSAGGI_ANALISI[corpo.stato ?? ""] ?? NON_RIUSCITA;
  } catch {
    return NON_RIUSCITA;
  }
}

export function EvidenzaFoto({
  richiestaId,
  chiusa,
  foto,
  onAnalizzata,
  invia,
}: {
  richiestaId: string;
  chiusa: boolean;
  foto: FotoPratica | null | undefined;
  onAnalizzata: () => void;
  invia?: typeof fetch;
}) {
  const [inCorso, setInCorso] = useState(false);
  const [errore, setErrore] = useState<string | null>(null);
  if (!foto) return null;
  const e = foto.evidenza?.esito;
  return (
    <div className="mt-1 space-y-1 rounded-lg bg-muted/40 p-2" data-testid="evidenza-foto">
      <p>
        Foto consensata il {new Date(foto.consenso_il).toLocaleDateString("it-IT")}
        {foto.integra ? "" : " · il file è cambiato o è stato rimosso"}
      </p>
      {e ? (
        <>
          <p>
            Etichetta: produttore {e.lettura.produttore.replaceAll("_", " ")}, annata letta {e.lettura.annata_letta ?? "nessuna"}
            {" "}(confidenza OCR {e.lettura.confidenza}/100). Annuncio: {e.annuncio.replaceAll("_", " ")}.
          </p>
          <p>
            Segnali: {e.segnali.length ? e.segnali.map((s) => ETICHETTE_SEGNALE[s as SegnaleAutenticita] ?? s).join(" · ") : "nessuno"}
            {e.mancanti.length ? `. Mancano: ${e.mancanti.map((m) => MANCANTI[m] ?? m).join(", ")}` : ""}
            {e.qualita.sufficiente ? "" : `. Foto insufficiente: ${e.qualita.motivi.join(", ").replaceAll("_", " ")}`}
          </p>
          <p>
            {e.revisione_specialistica ? "Da rivedere con attenzione. " : ""}Autenticità: non determinabile. Impronta{" "}
            {foto.evidenza!.sha256.slice(0, 12)}…
          </p>
        </>
      ) : null}
      {!chiusa && foto.integra ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={inCorso}
          onClick={async () => {
            setInCorso(true);
            setErrore(null);
            const problema = await chiediAnalisi(richiestaId, invia);
            setInCorso(false);
            if (problema) setErrore(problema);
            else onAnalizzata();
          }}
        >
          {inCorso ? "Lettura in corso…" : e ? "Rileggi la foto" : "Leggi la foto"}
        </Button>
      ) : null}
      {errore ? (
        <p role="alert" className="text-destructive">
          {errore}
        </p>
      ) : null}
    </div>
  );
}
