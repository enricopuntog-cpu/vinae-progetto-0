"use client";

// WI-020 — per il revisore: la foto consensata di una pratica, la richiesta di lettura e le evidenze prodotte. Sono
// segnali da valutare, mai un esito di autenticità.

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { ETICHETTE_SEGNALE, type SegnaleAutenticita } from "@/lib/autenticita/analisi";
import type { FotoPratica } from "@/lib/azienda-admin/controllo";

export const MESSAGGI_ANALISI: Record<string, string> = {
  non_attiva: "La verifica delle foto è spenta.",
  foto_non_disponibile: "La foto non è più analizzabile: consenso ritirato, file cambiato o pratica chiusa.",
  non_piu_valida: "La foto è cambiata o il consenso è stato ritirato durante la lettura: nulla è stato registrato.",
  acquisizione_disattivata: "Lettura e visione di fotografie reali sono spente nel codice: sono ammesse solo le fixture di prova.",
  file_rifiutato: "Il file non è un'immagine analizzabile.",
  ocr_non_disponibile: "La lettura automatica non è disponibile. Si può riprovare.",
  analisi_in_corso: "C'è già un'analisi in corso. Riprova fra poco.",
};
const NON_RIUSCITA = "Analisi non riuscita. Riprova.";
const VISIONE_NON_RIUSCITA = "Non è stato possibile mostrare la foto. Riprova.";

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

export type FotoMostrata = { copia: Blob; sha256: string };

/** La copia per il revisore: arriva dalla route autorizzata e non passa mai da un URL pubblico o firmato. */
export async function chiediFoto(richiestaId: string, invia: typeof fetch = fetch): Promise<FotoMostrata | string> {
  try {
    const r = await invia("/api/admin/autenticita/foto", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ richiestaId }),
      cache: "no-store",
    });
    if (r.ok) {
      const sha256 = r.headers.get("x-vinea-sha256") ?? "";
      return r.headers.get("content-type") === "image/jpeg" && /^[0-9a-f]{64}$/.test(sha256)
        ? { copia: await r.blob(), sha256 }
        : VISIONE_NON_RIUSCITA;
    }
    const corpo = (await r.json().catch(() => ({}))) as { stato?: string };
    return MESSAGGI_ANALISI[corpo.stato ?? ""] ?? VISIONE_NON_RIUSCITA;
  } catch {
    return VISIONE_NON_RIUSCITA;
  }
}

function VisioneFoto({ richiestaId, improntaLetta, invia }: {
  richiestaId: string;
  /** Impronta dei byte da cui nascono le evidenze mostrate, se ce ne sono. */
  improntaLetta: string | null;
  invia?: typeof fetch;
}) {
  const [foto, setFoto] = useState<{ url: string; sha256: string } | null>(null);
  const [inCorso, setInCorso] = useState(false);
  const [errore, setErrore] = useState<string | null>(null);
  // l'indirizzo locale vive solo finché la foto è aperta
  useEffect(() => (foto ? () => URL.revokeObjectURL(foto.url) : undefined), [foto]);

  return (
    <div className="space-y-1">
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={inCorso}
        aria-expanded={foto !== null}
        onClick={async () => {
          setErrore(null);
          if (foto) return setFoto(null);
          setInCorso(true);
          const r = await chiediFoto(richiestaId, invia);
          setInCorso(false);
          if (typeof r === "string") setErrore(r);
          else setFoto({ url: URL.createObjectURL(r.copia), sha256: r.sha256 });
        }}
      >
        {inCorso ? "Apertura…" : foto ? "Chiudi la foto" : "Mostra la foto"}
      </Button>
      {foto ? (
        <figure className="space-y-1">
          {/* eslint-disable-next-line @next/next/no-img-element -- blob locale di una foto privata, mai ottimizzata */}
          <img src={foto.url} alt="Foto consensata della bottiglia" className="max-h-96 w-auto max-w-full rounded-lg" />
          <figcaption>
            Copia ridotta e senza metadati. Impronta dell&apos;originale {foto.sha256.slice(0, 12)}…
            {improntaLetta === null
              ? " · non ancora letta."
              : improntaLetta === foto.sha256
                ? " · è la stessa versione delle evidenze."
                : " · le evidenze riguardano una versione diversa: non usarle per questa foto."}
          </figcaption>
        </figure>
      ) : null}
      {errore ? (
        <p role="alert" className="text-destructive">
          {errore}
        </p>
      ) : null}
    </div>
  );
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
        <VisioneFoto richiestaId={richiestaId} improntaLetta={foto.evidenza?.sha256 ?? null} invia={invia} />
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
