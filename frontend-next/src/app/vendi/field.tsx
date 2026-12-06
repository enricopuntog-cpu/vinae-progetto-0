import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

/**
 * Identificatori stabili dei controlli del wizard `/vendi` (VPM-018-UX-A11Y-01,
 * R-A11Y-01). Ogni `Field` dichiara a quale controllo appartiene la sua
 * etichetta con `htmlFor`, e il controllo porta lo stesso `id`: la lettura dello
 * schermo e il tocco sull'etichetta non dipendono dal segnaposto. Gli id sono
 * costanti, non generati, perché il wizard vive una sola volta per pagina e i
 * casi nel browser li possono nominare.
 */
export const CAMPO_ID = {
  produttore: "vendi-produttore",
  nome: "vendi-nome",
  annata: "vendi-annata",
  paese: "vendi-paese",
  regione: "vendi-regione",
  regioneDichiarata: "vendi-regione-dichiarata",
  tipologia: "vendi-tipologia",
  formato: "vendi-formato",
  quantita: "vendi-quantita",
  conservazione: "vendi-conservazione",
  storia: "vendi-storia",
  prezzoAcquisto: "vendi-prezzo-acquisto",
  dataAcquisto: "vendi-data-acquisto",
  prezzo: "vendi-prezzo",
  disponibili: "vendi-disponibili",
} as const;

/** `htmlFor` è obbligatorio: un campo nuovo senza etichetta associata non compila. */
export function Field({
  label,
  htmlFor,
  children,
  className,
}: {
  label: string;
  htmlFor: string;
  children: React.ReactNode;
  /** Posizione nella griglia del wizard (es. Regione sotto Paese su desktop). */
  className?: string;
}) {
  return (
    <div className={cn("space-y-1.5", className)}>
      <Label htmlFor={htmlFor} className="text-xs uppercase tracking-wide text-muted-foreground">
        {label}
      </Label>
      {children}
    </div>
  );
}
