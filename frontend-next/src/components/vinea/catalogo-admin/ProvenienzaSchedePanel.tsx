"use client";

// WI-EXECUTION-12 — curatela della provenienza (Paese e Regione) delle SCHEDE UTENTE condivise. Dentro il pannello del
// catalogo, con le stesse porte `catalogo_admin_*`: nessun secondo pannello. Una scheda incompleta o dichiarata in modo
// discordante non deve restare bloccata per sempre: il curatore la completa o la corregge, con motivo obbligatorio e
// traccia prima/dopo. Correggere la scheda utente NON cambia l'identità canonica del catalogo (è un'altra operazione, in
// «Catalogo»): qui non esiste nessun pulsante che aggiorni entrambe.

import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  PER_PAGINA,
  type FiltroProvenienza,
  type SchedaProvenienza,
  type ServiziCatalogoAdmin,
} from "@/lib/catalogo-admin/catalogo-admin";
import { regioniDelPaese, type Geografia } from "@/lib/geografia/geografia";
import { getSupabaseClient } from "@/lib/supabase/client";
import { creaWineRegionsService } from "@/services/wine-regions-service";
import { Campo, Esito, Letto, Scelta, useLettura } from "./comune";

const FILTRI: [string, string][] = [
  ["da_risolvere", "Da risolvere"],
  ["incomplete", "Provenienza incompleta"],
  ["discordanti", "Dichiarazioni discordanti"],
];

export function ProvenienzaSchedePanel({ servizi }: { servizi: ServiziCatalogoAdmin }) {
  const [filtro, setFiltro] = useState<FiltroProvenienza>("da_risolvere");
  const [pagina, setPagina] = useState(1);
  const { esito, ricarica } = useLettura(() => servizi.schedeProvenienza(filtro, pagina), `${filtro}|${pagina}`);
  const geografia = useLettura(
    () => creaWineRegionsService(getSupabaseClient()).geografia(),
    "geografia",
  );
  return (
    <div className="space-y-3" data-testid="provenienza-schede">
      <p className="text-sm text-muted-foreground">
        Schede create dagli utenti con bottiglie in Cantina. Le dichiarazioni sono dei soli utenti che hanno dato il consenso al
        catalogo e non sono verificate. Correggere qui cambia la scheda utente condivisa, non l&apos;identità canonica.
      </p>
      <Scelta
        etichetta="Filtro"
        valore={filtro}
        onCambio={(v) => {
          setFiltro(v as FiltroProvenienza);
          setPagina(1);
        }}
        opzioni={FILTRI}
      />
      <Letto esito={geografia.esito} ricarica={geografia.ricarica}>
        {(geo) => (
          <Letto esito={esito} ricarica={ricarica}>
            {(d) => (
              <>
                <p className="text-sm text-muted-foreground" data-testid="provenienza-totale">
                  {d.totale} schede
                </p>
                <ul className="space-y-3">
                  {d.righe.map((s) => (
                    <li key={s.id}>
                      <Scheda servizi={servizi} scheda={s} geo={geo} dopo={ricarica} />
                    </li>
                  ))}
                </ul>
                <div className="flex gap-2">
                  <Button type="button" size="sm" variant="outline" disabled={pagina <= 1} onClick={() => setPagina(pagina - 1)}>
                    Precedenti
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={pagina * PER_PAGINA >= d.totale}
                    onClick={() => setPagina(pagina + 1)}
                  >
                    Successive
                  </Button>
                </div>
              </>
            )}
          </Letto>
        )}
      </Letto>
    </div>
  );
}

function Scheda({
  servizi,
  scheda,
  geo,
  dopo,
}: {
  servizi: ServiziCatalogoAdmin;
  scheda: SchedaProvenienza;
  geo: Geografia;
  dopo: () => void;
}) {
  const [paese, setPaese] = useState(scheda.paese ?? "");
  const [regione, setRegione] = useState(scheda.regione ?? "");
  const [nota, setNota] = useState("");
  const [errore, setErrore] = useState<string | null>(null);
  const [messaggio, setMessaggio] = useState<string | null>(null);
  const [inCorso, setInCorso] = useState(false);
  const regioni = useMemo(() => regioniDelPaese(geo, paese), [geo, paese]);

  const pronto = paese !== "" && regione !== "" && nota.trim().length >= 10 && !inCorso;

  async function correggi() {
    setInCorso(true);
    setErrore(null);
    setMessaggio(null);
    const esito = await servizi.correggiProvenienza(scheda.id, paese, regione, nota.trim());
    setInCorso(false);
    if (!esito.ok) {
      setErrore(esito.error);
      return;
    }
    setMessaggio(
      esito.data.annunci_in_corso > 0
        ? `Provenienza aggiornata. Gli ${esito.data.annunci_in_corso} annunci in corso restano invariati.`
        : "Provenienza aggiornata.",
    );
    dopo();
  }

  return (
    <article className="space-y-2 rounded-xl border border-border bg-card p-3 text-sm" data-testid="provenienza-scheda">
      <header>
        <h3 className="font-semibold">
          {scheda.produttore} — {scheda.nome} {scheda.annata}
        </h3>
        <p className="text-xs text-muted-foreground">
          {scheda.incompleta
            ? "Provenienza incompleta"
            : `Scheda: ${scheda.paese_nome ?? scheda.paese} · ${scheda.regione}`}
          {" · "}
          {scheda.possessori} possessori · {scheda.annunci_in_corso} annunci in corso
        </p>
      </header>

      {scheda.dichiarazioni.length > 0 ? (
        <div>
          <p className="text-xs font-medium">Dichiarazioni degli utenti (con consenso, non verificate)</p>
          <ul className="text-xs">
            {scheda.dichiarazioni.map((d) => (
              <li key={`${d.proposta}-${d.paese}-${d.regione}`}>
                {d.paese}
                {d.regione ? ` · ${d.regione}` : ""} — {d.invii} {d.invii === 1 ? "utente" : "utenti"}
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">Nessuna dichiarazione con consenso.</p>
      )}

      <div className="grid gap-2 sm:grid-cols-2">
        <Scelta
          etichetta="Paese"
          valore={paese}
          onCambio={(v) => {
            setPaese(v);
            setRegione("");
          }}
          opzioni={[["", "Scegli il Paese"], ...geo.paesi.map((p): [string, string] => [p.iso, p.nome])]}
        />
        <Scelta
          etichetta="Regione"
          valore={regione}
          onCambio={setRegione}
          opzioni={[["", paese ? "Scegli la Regione" : "Prima il Paese"], ...regioni.map((r): [string, string] => [r.nome, r.nome])]}
        />
      </div>
      <Campo etichetta="Motivo (almeno 10 caratteri, resta nel registro)" valore={nota} onCambio={setNota} massimo={500} />
      <div className="flex items-center gap-2">
        <Button type="button" size="sm" disabled={!pronto} onClick={() => void correggi()}>
          Correggi la scheda utente
        </Button>
        <Esito errore={errore} messaggio={messaggio} />
      </div>
    </article>
  );
}
