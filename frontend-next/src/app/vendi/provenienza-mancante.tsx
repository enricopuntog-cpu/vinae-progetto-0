"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { getSupabaseClient } from "@/lib/supabase/client";
import { regioniDelPaese, type Geografia } from "@/lib/geografia/geografia";
import { creaProvenienzaService, messaggioProvenienza } from "@/services/provenienza-service";
import { creaWineRegionsService } from "@/services/wine-regions-service";
import { SelettorePaese } from "@/app/vendi/provenienza";

/**
 * WI-EXECUTION-11 / A.6 — una bottiglia già in Cantina senza Paese e Regione non si può mettere in vendita, e il motivo si
 * dice prima di compilare l'annuncio (il database lo rifiuterebbe comunque). La Cantina personale resta intatta: qui si
 * completa soltanto il dato mancante, dalla stessa tassonomia della Cantina.
 */
export function ProvenienzaMancante({
  wineSlug,
  onSalvata,
}: {
  wineSlug: string;
  onSalvata: () => void | Promise<void>;
}) {
  const [geo, setGeo] = useState<Geografia | null>(null);
  const [paese, setPaese] = useState("");
  const [regione, setRegione] = useState("");
  const [inCorso, setInCorso] = useState(false);

  useEffect(() => {
    let attivo = true;
    void creaWineRegionsService(getSupabaseClient())
      .geografia()
      .then((esito) => {
        if (attivo && esito.ok) setGeo(esito.data);
      });
    return () => {
      attivo = false;
    };
  }, []);

  const regioni = geo ? regioniDelPaese(geo, paese) : [];
  const pronta = Boolean(paese) && regioni.some((r) => r.nome === regione);

  const salva = async () => {
    if (!pronta || inCorso) return;
    setInCorso(true);
    try {
      const esito = await creaProvenienzaService(getSupabaseClient()).completa(wineSlug, paese, regione);
      if (!esito.ok) {
        toast.error(esito.error);
        return;
      }
      toast.info(messaggioProvenienza(esito.data));
      await onSalvata();
    } finally {
      setInCorso(false);
    }
  };

  return (
    <div
      className="space-y-3 rounded-2xl border border-amber-300/60 bg-amber-50/60 p-4 text-sm"
      data-testid="provenienza-mancante"
      role="region"
      aria-label="Provenienza mancante"
    >
      <p className="font-medium">Manca la provenienza di questa bottiglia</p>
      <p className="text-xs text-muted-foreground">
        Per metterla in vendita servono Paese e Regione dell&apos;elenco. La bottiglia resta nella tua Cantina: indica solo
        da dove viene. Se la scheda del vino l&apos;ha creata un altro utente, la tua indicazione resta una nota personale e
        la scheda condivisa non cambia.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="provenienza-mancante-paese">Paese</Label>
          <SelettorePaese
            id="provenienza-mancante-paese"
            geo={geo}
            valore={paese}
            onScegli={(iso) => {
              setPaese(iso);
              setRegione("");
            }}
            segnaposto={geo ? "Scegli il Paese" : "Caricamento…"}
            ammettiNonIdentificato={false}
          />
        </div>
        <div className="space-y-1">
          <Label>Regione</Label>
          <Select
            key={paese || "nessuno"}
            value={regione || undefined}
            onValueChange={setRegione}
            disabled={regioni.length === 0}
          >
            <SelectTrigger aria-label="Regione vinicola">
              <SelectValue placeholder={!paese ? "Scegli prima il Paese" : regioni.length === 0 ? "Nessuna regione in elenco" : "Scegli la regione"} />
            </SelectTrigger>
            <SelectContent>
              {regioni.map((r) => (
                <SelectItem key={r.nome} value={r.nome}>
                  {r.nome}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
      <Button type="button" size="sm" disabled={!pronta || inCorso} onClick={salva} className="bg-bordeaux hover:bg-bordeaux/90">
        Salva la provenienza
      </Button>
    </div>
  );
}
