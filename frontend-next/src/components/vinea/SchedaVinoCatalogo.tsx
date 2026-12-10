// WI-008 — la scheda autonoma di un vino del catalogo, anche senza annunci. Mostra solo ciò che la fonte fornisce e i
// dati documentati approvati (WI-020), e dichiara il resto come mancante: nessuna foto, valutazione o recensione. Non
// riusa `WineIntelligenceCard` di proposito: quella parte da un vino Vinea e completa con valori «stimati».
// Gli annunci compaiono solo se un collegamento canonico rivisto li lega a questa scheda: mai per somiglianza di nome.

import Link from "next/link";
import { ChiediAlSommelier } from "@/components/vinea/ChiediAlSommelier";
import { ComposizioneVitigniElenco } from "@/components/vinea/ComposizioneVitigni";
import { DatiDocumentatiElenco } from "@/components/vinea/DatiDocumentati";
import { formatEUR } from "@/lib/format";
import { contestoRicercaDaCandidato } from "@/lib/phase10/sommelier-contesto-ui";
import { ANNUNCI_IN_SCHEDA, type SchedaCanonica } from "@/lib/wine-intelligence/scheda-canonica";

const ETICHETTA_TERRITORIO: Record<string, string> = {
  region: "Regione",
  subregion: "Sottoregione",
  site: "Sito",
  country: "Paese",
};

export function SchedaVinoCatalogo({ scheda, codiceRichiesto }: { scheda: SchedaCanonica; codiceRichiesto: string }) {
  const territorio =
    scheda.territorio && scheda.territorio !== scheda.paese
      ? { etichetta: ETICHETTA_TERRITORIO[scheda.territorioTipo ?? ""] ?? "Territorio", valore: scheda.territorio }
      : null;
  const campi: { etichetta: string; valore: string | null }[] = [
    { etichetta: "Paese", valore: scheda.paese },
    ...(territorio ? [territorio] : [{ etichetta: "Territorio", valore: null }]),
    { etichetta: "Denominazione", valore: scheda.denominazione },
    { etichetta: "Tipologia (come nella fonte)", valore: scheda.tipo },
    { etichetta: "Colore (come nella fonte)", valore: scheda.colore },
  ];
  const documentati = new Set(scheda.datiDocumentati.map((d) => d.attributo));
  const mancanti = [
    ...campi.filter((c) => !c.valore).map((c) => c.etichetta),
    ...(scheda.annate.length ? [] : ["Annata"]),
    "Formato",
    ...(documentati.has("grapes") || scheda.composizioni.length > 0 ? [] : ["Vitigni"]),
    "Prezzo",
    "Fotografie",
    "Note e recensioni",
  ];
  const domanda = contestoRicercaDaCandidato({
    produttore: scheda.produttore,
    nome: scheda.nome,
    canonico: { codice: scheda.codice },
  });
  // Il codice richiesto è confluito altrove solo se non è né il codice né l'identità di questa scheda (WI-011).
  const richiesto = codiceRichiesto.toLowerCase();
  const confluito = richiesto !== scheda.codice.toLowerCase() && richiesto !== scheda.vinoId?.toLowerCase();
  return (
    <article className="mx-auto max-w-2xl space-y-4 p-4" data-testid="scheda-catalogo">
      <header>
        <p className="text-[11px] uppercase tracking-[0.2em] text-muted-foreground">Scheda del catalogo</p>
        <h1 className="font-serif text-2xl leading-tight">{scheda.nome}</h1>
        <p className="text-sm">
          {scheda.produttore}{" "}
          <span className="text-muted-foreground">{scheda.lwin7 ? `· LWIN ${scheda.lwin7}` : "· senza codice LWIN"}</span>
        </p>
        {confluito ? (
          <p className="text-xs text-muted-foreground" data-testid="scheda-catalogo-risolto">
            Il codice richiesto ({codiceRichiesto}) è confluito in questa scheda.
          </p>
        ) : null}
      </header>

      <dl className="grid gap-2 rounded-2xl border border-border bg-card p-4 text-sm sm:grid-cols-2">
        {campi
          .filter((c) => c.valore)
          .map((c) => (
            <div key={c.etichetta}>
              <dt className="text-[11px] text-muted-foreground">{c.etichetta}</dt>
              <dd>{c.valore}</dd>
            </div>
          ))}
      </dl>

      {scheda.annate.length ? (
        <p className="text-sm" data-testid="scheda-catalogo-annate">
          <span className="text-[11px] text-muted-foreground">Annate note: </span>
          {scheda.annate.map((a) => a ?? "senza annata").join(", ")}
        </p>
      ) : null}

      <ComposizioneVitigniElenco composizioni={scheda.composizioni} />
      <DatiDocumentatiElenco dati={scheda.datiDocumentati} />

      <section className="text-xs text-muted-foreground" data-testid="scheda-catalogo-mancanti">
        <h2 className="font-semibold text-antracite">Informazioni non disponibili</h2>
        <p>{mancanti.join(", ")}.</p>
      </section>

      <section className="text-xs text-muted-foreground" data-testid="scheda-catalogo-annunci">
        <h2 className="font-semibold text-antracite">Annunci</h2>
        {scheda.annunci.length ? (
          <>
            <ul className="mt-1 space-y-1 text-sm text-antracite">
              {scheda.annunci.slice(0, ANNUNCI_IN_SCHEDA).map((a) => (
                <li key={a.slug}>
                  <Link href={`/annuncio/${a.slug}`} className="underline">
                    {[a.annata ?? "senza annata", a.formato].filter(Boolean).join(" · ")} — prezzo richiesto{" "}
                    {formatEUR(a.prezzoCents / 100)}
                  </Link>
                </li>
              ))}
            </ul>
            <p>È il prezzo chiesto dal venditore, non una valutazione del vino.</p>
            <p>
              <Link href={`/esplora?vino=${scheda.codice}`} className="underline">
                Vedi nel mercato gli annunci collegati a questa scheda ({scheda.annunci.length})
              </Link>
            </p>
          </>
        ) : (
          <p>
            Nessun annuncio è collegato a questa scheda. Un nome uguale non basta a collegarlo.{" "}
            <Link href="/esplora" className="underline">
              Vai al mercato
            </Link>
            .
          </p>
        )}
      </section>

      {domanda ? (
        <ChiediAlSommelier contesto={domanda} etichetta="Chiedi al Sommelier" testId="scheda-catalogo-sommelier" />
      ) : null}

      <footer className="border-t border-border pt-3 text-[11px] text-muted-foreground">
        <p>
          Fonte: {[scheda.fonteNome, scheda.licenza].filter(Boolean).join(" — ") || "non dichiarata"}.
        </p>
        {scheda.attribuzione ? <p>{scheda.attribuzione}</p> : null}
      </footer>
    </article>
  );
}
