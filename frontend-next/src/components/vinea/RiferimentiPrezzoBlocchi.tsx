"use client";

// WI-EXECUTION-15 / D — i riferimenti economici di UNA bottiglia, in blocchi separati. Ogni blocco dice cosa è (vendita
// conclusa, prezzo richiesto, listino, ingrosso, risultato d'asta, costo personale) e cosa NON è; nessuno si somma o si
// confronta con un altro, e nulla modifica il prezzo che il venditore sceglie.

import type { BloccoRiferimento, MotivoEsclusione, RiferimentiBottiglia } from "@/lib/prezzi/riferimenti";

const euro = (centesimi: number) => (centesimi / 100).toLocaleString("it-IT", { style: "currency", currency: "EUR" });
const data = (iso: string) => new Date(iso).toLocaleDateString("it-IT", { month: "short", year: "numeric" });

const MOTIVI: Record<MotivoEsclusione, string> = {
  altro_vino: "altro vino",
  annata_diversa: "annata diversa o non indicata",
  formato_diverso: "formato diverso o non indicato",
  valuta_diversa: "valuta diversa",
  fuori_finestra: "fuori dai 24 mesi",
  importo_non_valido: "importo non valido",
  lotto_non_indicato: "lotto non indicato",
  imposte_non_confrontabili: "imposte non confrontabili",
  evento_in_conflitto: "evento con importi in conflitto",
};

function Voce({
  titolo,
  testid,
  blocco,
  chi,
  nota,
}: {
  titolo: string;
  testid: string;
  blocco: BloccoRiferimento;
  chi: string;
  nota: string;
}) {
  if (blocco.stato === "assente") return null;
  return (
    <div data-testid={testid}>
      <p className="font-medium">{titolo}</p>
      {blocco.stato === "disponibile" ? (
        <p>
          Mediana <b>{euro(blocco.medianaCents)}</b> (da {euro(blocco.minimoCents)} a {euro(blocco.massimoCents)}), {blocco.conteggio} {chi}
          , {blocco.fonti === 1 ? "1 fonte" : `${blocco.fonti} fonti`}, {data(blocco.periodo.dal)}–{data(blocco.periodo.al)}.
          {blocco.imposte ? ` Imposte ${blocco.imposte}.` : ""} <span className="text-muted-foreground">{nota}</span>
        </p>
      ) : (
        <p className="text-muted-foreground">
          Solo {blocco.conteggio} {chi}: troppo pochi per un riferimento (ne servono {blocco.minimo}).
        </p>
      )}
    </div>
  );
}

export function RiferimentiPrezzoBlocchi({ r, collegamento, esternaAbilitata }: { r: RiferimentiBottiglia; collegamento: boolean; esternaAbilitata: boolean }) {
  const v = r.realizzato;
  const escluse = Object.entries(r.escluse).filter(([, n]) => (n ?? 0) > 0) as [MotivoEsclusione, number][];
  return (
    <div role="status" data-testid="riferimenti-prezzo" className="space-y-2 rounded-xl border border-border bg-card p-3 text-xs">
      <div data-testid="blocco-realizzato">
        <p className="font-medium">Stima dalle vendite concluse</p>
        {v.esito === "stima" ? (
          <p>
            Mediana <b>{euro(v.medianaCents)}</b> (metà fra {euro(v.quartileBassoCents)} e {euro(v.quartileAltoCents)}), {v.comparabili} vendite,
            incertezza {v.incertezza}.
          </p>
        ) : (
          <p className="text-muted-foreground">
            Dati insufficienti: {v.comparabili} vendite concluse comparabili (ne servono 5). Non mostriamo un prezzo quando non ci sono abbastanza vendite.
          </p>
        )}
        {r.condizioniEterogenee ? (
          <p className="text-muted-foreground" data-testid="condizioni-eterogenee">
            Le condizioni dichiarate nelle vendite sono diverse (
            {Object.entries(r.condizioni)
              .map(([c, n]) => `${c} ${n}`)
              .join(", ")}
            ): la stima non le pesa.
          </p>
        ) : null}
      </div>

      <Voce titolo="Prezzi richiesti" testid="blocco-richiesti" blocco={r.richiesti} chi="osservazioni di prezzo richiesto" nota="Sono richieste, non vendite." />
      <Voce titolo="Listino al pubblico" testid="blocco-retail" blocco={r.retail} chi="prezzi di listino" nota="Prezzi esposti, non vendite." />
      <Voce titolo="Ingrosso" testid="blocco-ingrosso" blocco={r.ingrosso} chi="prezzi all'ingrosso" nota="Prezzi fra operatori, non per il pubblico." />

      {r.aste.stato === "disponibile" ? (
        <div data-testid="blocco-aste">
          <p className="font-medium">Risultati d&apos;asta</p>
          {r.aste.medianaCents !== null ? (
            <p>
              Aggiudicazione mediana <b>{euro(r.aste.medianaCents)}</b> a bottiglia (da {euro(r.aste.minimoCents)} a {euro(r.aste.massimoCents)}),{" "}
              {r.aste.conteggio} risultati.
            </p>
          ) : null}
          <ul className="mt-1 space-y-0.5">
            {r.aste.ultimi.map((a, i) => (
              <li key={`${a.fonte}|${a.osservatoIl}|${i}`}>
                {euro(a.aggiudicazioneCents)} a bottiglia
                {a.lottoBottiglie > 1 ? ` (lotto da ${a.lottoBottiglie})` : ""}
                {a.commissioniCents !== null ? `, commissioni ${euro(a.commissioniCents)} a parte` : ""} — {a.fonte}, {data(a.osservatoIl)}
              </li>
            ))}
          </ul>
          <p className="text-muted-foreground">Prezzo di aggiudicazione: commissioni e spedizione non sono nel prezzo.</p>
        </div>
      ) : null}

      {r.costoPersonale ? (
        <div data-testid="blocco-costo-personale">
          <p className="font-medium">Il tuo costo</p>
          <p>
            Costo d&apos;acquisto indicato da te: <b>{euro(r.costoPersonale.centesimi)}</b>. <span className="text-muted-foreground">È privato e non è un prezzo di mercato.</span>
          </p>
        </div>
      ) : null}

      {r.nessunDato ? (
        <p data-testid="nessun-riferimento" className="text-muted-foreground">
          Nessun riferimento di mercato disponibile per questa bottiglia
          {esternaAbilitata && !collegamento ? ": il vino non è ancora collegato al catalogo, quindi non possiamo attribuirgli prezzi di altre fonti" : ""}.
        </p>
      ) : null}
      {escluse.length > 0 ? (
        <p className="text-muted-foreground" data-testid="riferimenti-esclusi">
          Non confrontabili e lasciati fuori: {escluse.map(([m, n]) => `${n} (${MOTIVI[m]})`).join(", ")}.
        </p>
      ) : null}
      {r.duplicati.provati + r.duplicati.possibili > 0 ? (
        <p className="text-muted-foreground" data-testid="riferimenti-duplicati">
          Righe che sembrano lo stesso evento contate una volta sola: {r.duplicati.provati} documentate, {r.duplicati.possibili} probabili.
        </p>
      ) : null}
      <p className="text-muted-foreground">
        Ogni categoria resta separata: non si sommano e non cambiano il prezzo che scegli tu. Non tiene conto delle condizioni di questa bottiglia. Non è una
        perizia né un&apos;offerta.
      </p>
    </div>
  );
}
