"use client";

import { useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import {
  normalizzaGeo,
  PAESE_NON_IDENTIFICATO,
  REGIONE_NON_PRESENTE,
  type Geografia,
  type Regione,
} from "@/lib/geografia/geografia";
import {
  MAX_REGIONE_DICHIARATA,
  valoreSelectPaese,
  valoreSelectRegione,
  type SelezioneProvenienza,
  type Validita,
} from "@/lib/geografia/selezione";
import { CAMPO_ID, Field } from "@/app/vendi/field";

export type StatoGeografia =
  | { stato: "non_richiesto" }
  | { stato: "caricamento" }
  | { stato: "disponibile"; geo: Geografia }
  | { stato: "errore"; messaggio: string };

type Props = {
  geografia: StatoGeografia;
  selezione: SelezioneProvenienza;
  regioni: readonly Regione[];
  validita: Validita;
  vendita: boolean;
  onPaese: (valore: string) => void;
  onRegione: (valore: string) => void;
  onDichiarata: (testo: string) => void;
  onRiprova: () => void;
};

/**
 * WI-EXECUTION-09 — Paese di provenienza e Regione vinicola, in due selettori
 * dipendenti. Mostra i due campi come frammento: è il wizard a decidere dove stanno
 * nella griglia (Regione direttamente sotto Paese su desktop, uno dopo l'altro su
 * mobile). Stile, tipografia e componenti sono quelli del wizard: `Select`, `Field`,
 * `Input`; il solo componente in più è il Paese ricercabile (Popover + Command, già
 * presenti), perché 101 voci non si scorrono.
 *
 * Nessun valore nascosto: cambiare paese azzera la regione (lo fa `scegliPaese`), e
 * le due uscite esplicite — «Paese non identificato», «Regione non presente» —
 * sono voci della tendina, non territori.
 */
export function CampiProvenienza({
  geografia,
  selezione,
  regioni,
  validita,
  vendita,
  onPaese,
  onRegione,
  onDichiarata,
  onRiprova,
}: Props) {
  const geo = geografia.stato === "disponibile" ? geografia.geo : null;
  const inCaricamento = geografia.stato === "caricamento";
  const inErrore = geografia.stato === "errore";

  const senzaElencoRegioni = Boolean(selezione.paese) && geo !== null && regioni.length === 0;
  const regioneDisabilitata = !geo || !selezione.paese || senzaElencoRegioni;
  const mostraDichiarata =
    selezione.regioneNonPresente || selezione.paeseNonIdentificato || senzaElencoRegioni;
  // Il requisito di vendita, detto prima che qualcuno arrivi all'ultimo passo.
  const mancaPerVendere =
    (selezione.regioneNonPresente || selezione.paeseNonIdentificato || senzaElencoRegioni) && !selezione.regione;

  const segnapostoRegione = inCaricamento
    ? "Caricamento…"
    : inErrore
      ? "Elenco non disponibile"
      : !selezione.paese
      ? selezione.paeseNonIdentificato
        ? "Non disponibile senza Paese"
        : "Scegli prima il Paese"
      : "Scegli una Regione";

  return (
    <>
      <Field label="Paese di provenienza" htmlFor={CAMPO_ID.paese} className="md:col-start-2 md:row-start-2">
        <SelettorePaese
          id={CAMPO_ID.paese}
          geo={geo}
          valore={valoreSelectPaese(selezione)}
          onScegli={onPaese}
          segnaposto={inCaricamento ? "Caricamento…" : inErrore ? "Elenco non disponibile" : "Scegli il Paese"}
        />
        {inCaricamento ? (
          <p className="text-[11px] text-muted-foreground">Carico l&apos;elenco dei paesi e delle regioni…</p>
        ) : null}
        {inErrore ? (
          <div className="flex flex-wrap items-center gap-2" role="alert">
            <p className="text-[11px] text-destructive">{geografia.messaggio}</p>
            <Button type="button" variant="outline" size="sm" className="h-7 text-xs" onClick={onRiprova}>
              Riprova
            </Button>
          </div>
        ) : null}
      </Field>

      <Field label="Regione vinicola" htmlFor={CAMPO_ID.regione} className="md:col-start-2 md:row-start-3">
        <Select
          // Un paese diverso è un elenco diverso: rimontare evita che la tendina
          // conservi la voce del paese precedente.
          key={selezione.paese || (selezione.paeseNonIdentificato ? "ni" : "nessuno")}
          value={valoreSelectRegione(selezione) || undefined}
          onValueChange={onRegione}
          disabled={regioneDisabilitata}
        >
          <SelectTrigger id={CAMPO_ID.regione} aria-required="true">
            <SelectValue placeholder={senzaElencoRegioni ? "Nessuna regione in elenco" : segnapostoRegione} />
          </SelectTrigger>
          {geo && selezione.paese && regioni.length > 0 ? (
            <SelectContent>
              {regioni.map((r) => (
                <SelectItem key={r.nome} value={r.nome}>
                  {r.nome}
                </SelectItem>
              ))}
              <SelectSeparator />
              <SelectItem value={REGIONE_NON_PRESENTE}>Regione non presente / non la so</SelectItem>
            </SelectContent>
          ) : null}
        </Select>

        {senzaElencoRegioni ? (
          <p className="text-[11px] text-muted-foreground">
            Per questo Paese non c&apos;è ancora un elenco di regioni: puoi continuare con il solo Paese.
          </p>
        ) : null}

        {mostraDichiarata ? (
          <div className="space-y-1">
            <label htmlFor={CAMPO_ID.regioneDichiarata} className="text-[11px] text-muted-foreground">
              Come la chiami tu? (facoltativo)
            </label>
            <Input
              id={CAMPO_ID.regioneDichiarata}
              value={selezione.regioneDichiarata}
              onChange={(e) => onDichiarata(e.target.value)}
              maxLength={MAX_REGIONE_DICHIARATA}
              placeholder="Es. la zona o la denominazione, come la conosci"
              autoComplete="off"
            />
            <p className="text-[11px] text-muted-foreground">
              Resta una tua nota: non diventa una regione dell&apos;elenco.
            </p>
          </div>
        ) : null}

        {mancaPerVendere ? (
          <p className="text-[11px] text-muted-foreground" data-testid="provenienza-per-vendere">
            Potrai tenerla nella tua Cantina; per metterla in vendita serviranno Paese e Regione dell&apos;elenco.
          </p>
        ) : null}
        {/* Il perché «Continua» è spento, sempre detto (anche in Cantina, dove il pulsante resta disabilitato e
            nessun toast parte): zona viva per chi usa uno screen reader. */}
        <div role="status" aria-live="polite">
          {geo && !validita.valida && validita.motivo ? (
            <p
              className={cn("text-[11px]", vendita ? "text-destructive" : "text-muted-foreground")}
              data-testid="provenienza-motivo"
            >
              {validita.motivo}
            </p>
          ) : null}
        </div>
      </Field>
    </>
  );
}

const ID_ELENCO_PAESI = "vendi-paese-elenco";

/** Le stesse classi del `SelectTrigger`: il Paese ricercabile ha l'aspetto degli altri selettori. */
const TRIGGER =
  "flex h-9 w-full items-center justify-between whitespace-nowrap rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-sm ring-offset-background cursor-pointer focus:outline-none focus:ring-1 focus:ring-ring disabled:cursor-not-allowed disabled:opacity-50 [&>span]:line-clamp-1";

/** Esportato: il flusso Partner usa lo stesso selettore (WI-EXECUTION-11), con `ammettiNonIdentificato={false}`. */
export function SelettorePaese({
  geo,
  valore,
  onScegli,
  segnaposto,
  id = CAMPO_ID.paese,
  ammettiNonIdentificato = true,
}: {
  /** `null` finche l'elenco non e stato letto: il campo c'e, ma non si apre. */
  geo: Geografia | null;
  valore: string;
  onScegli: (valore: string) => void;
  segnaposto: string;
  id?: string;
  /** Il Partner non può non conoscere il Paese del prodotto che mette in catalogo. */
  ammettiNonIdentificato?: boolean;
}) {
  const [aperto, setAperto] = useState(false);
  const etichetta =
    valore === PAESE_NON_IDENTIFICATO
      ? "Paese non identificato"
      : (geo?.paesi.find((p) => p.iso === valore)?.nome ?? null);

  const scegli = (v: string) => {
    onScegli(v);
    setAperto(false);
  };

  return (
    <Popover open={aperto && geo !== null} onOpenChange={setAperto}>
      <PopoverTrigger asChild>
        <button
          type="button"
          id={id}
          role="combobox"
          aria-expanded={aperto}
          aria-controls={aperto ? ID_ELENCO_PAESI : undefined}
          aria-required="true"
          aria-haspopup="dialog"
          disabled={geo === null}
          className={cn(TRIGGER, !etichetta && "text-muted-foreground")}
        >
          <span>{etichetta ?? segnaposto}</span>
          <ChevronDown className="h-4 w-4 opacity-50" />
        </button>
      </PopoverTrigger>
      <PopoverContent id={ID_ELENCO_PAESI} align="start" className="w-[var(--radix-popover-trigger-width)] min-w-[16rem] p-0">
        {/* Il confronto è quello del database: senza accenti né maiuscole, anche sugli alias («Germany» trova Germania). */}
        <Command
          filter={(voce, ricerca) => (normalizzaGeo(voce).includes(normalizzaGeo(ricerca)) ? 1 : 0)}
        >
          <CommandInput placeholder="Cerca un paese…" aria-label="Cerca un paese" />
          <CommandList>
            <CommandEmpty>Nessun paese trovato.</CommandEmpty>
            <CommandGroup>
              {(geo?.paesi ?? []).map((p) => (
                <CommandItem
                  key={p.iso}
                  value={`${p.nome} ${p.alias.join(" ")} ${p.iso}`}
                  onSelect={() => scegli(p.iso)}
                >
                  <Check className={cn("mr-2 h-4 w-4", valore === p.iso ? "opacity-100" : "opacity-0")} />
                  {p.nome}
                </CommandItem>
              ))}
            </CommandGroup>
            {ammettiNonIdentificato ? (
              <CommandGroup>
                <CommandItem
                  forceMount
                  value="paese non identificato non so non lo so"
                  onSelect={() => scegli(PAESE_NON_IDENTIFICATO)}
                >
                  <Check
                    className={cn("mr-2 h-4 w-4", valore === PAESE_NON_IDENTIFICATO ? "opacity-100" : "opacity-0")}
                  />
                  Paese non identificato
                </CommandItem>
              </CommandGroup>
            ) : null}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
