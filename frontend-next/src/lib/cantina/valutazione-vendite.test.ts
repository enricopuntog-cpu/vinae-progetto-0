import { describe, expect, it } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { valutaCantinaDaVendite } from "./valutazione-vendite";
import { calcolaAnaliticaPortafoglio, type PosizionePortafoglioRow, type VoceCantina } from "./portfolio";
import { chiaveVoce, leggiRiferimentiCantina, type EsitoRiferimenti } from "@/lib/prezzi/porta-riferimenti";
import { valutaRiferimenti, type OsservazioneRiferimento } from "@/lib/prezzi/riferimenti";

const ADESSO = new Date("2026-12-09T12:00:00Z");
const S = (vinoId: string) => ({ vinoId, annata: 2018, formatoMl: 750, valuta: "eur" });
const vendita = (vinoId: string, i: number, centesimi: number, quando = "2026-11-01T10:00:00Z"): OsservazioneRiferimento => ({
  id: `${vinoId}-${i}`, categoria: "transazione_conclusa", centesimi, valuta: "eur", osservatoIl: quando, fonte: `casa-${i}`, vinoId,
  annata: 2018, nonMillesimato: false, formatoMl: 750, lottoBottiglie: 1, imposteIncluse: null, commissioniAstaCents: null,
  spedizioneCents: null, condizione: null, condizioneBase: null, evento: null,
});
const esito = (vinoId: string, prezzi: number[], collegamento = true, quando?: string): EsitoRiferimenti => ({
  stato: "valutata",
  riferimenti: valutaRiferimenti(S(vinoId), prezzi.map((p, i) => ({ ...vendita(vinoId, i, p, quando), osservatoIl: quando ?? `2026-11-0${(i % 9) + 1}T10:00:00Z` })), ADESSO),
  scartate: 0,
  nonCorrispondenti: 0,
  collegamento,
  esternaAbilitata: true,
});
const voce = (slug: string, bottiglie: number, conCosto = 0, costo = 0): VoceCantina => ({
  wineSlug: slug, formato: "0,75 L", bottiglie, bottiglieConCosto: conCosto, costoNotoCents: costo,
});
const chiave = (slug: string) => chiaveVoce({ slug, formato: "0,75 L" });
const cinque = [10000, 12000, 11000, 15000, 13000]; // mediana 12000

describe("WI-EXECUTION-15 E — valutazione della Cantina dalle vendite concluse", () => {
  it("nessuna bottiglia valutabile: nessun valore, mai zero; copertura non disponibile", () => {
    const v = valutaCantinaDaVendite([voce("a", 3)], new Map([[chiave("a"), esito("a", [10000, 12000])]]));
    expect(v.valoreCents).toBeNull();
    expect(v.copertura).toBe("non_disponibile");
    expect(v.bottiglieNonValutabili).toBe(3);
    expect(v.nonValutabili.dati_insufficienti).toBe(3);
    expect(v.confronto.differenzaCents).toBeNull();
  });

  it("copertura parziale: vale solo la parte valutata; le altre non valgono zero e non si estrapolano", () => {
    const v = valutaCantinaDaVendite(
      [voce("a", 2), voce("b", 3), voce("c", 1)],
      new Map([[chiave("a"), esito("a", cinque)], [chiave("b"), esito("b", [1])], [chiave("c"), esito("c", [], false)]]),
    );
    expect(v.valoreCents).toBe(24000);
    expect(v.bottiglieValutate).toBe(2);
    expect(v.bottiglieNonValutabili).toBe(4);
    expect(v.copertura).toBe("parziale");
    expect(v.nonValutabili).toEqual({ dati_insufficienti: 3, non_collegato: 1 });
    expect(v.viniValutati).toBe(1);
    expect(v.storico).toBe("non_disponibile");
  });

  it("copertura completa solo se tutte le bottiglie sono valutate", () => {
    const v = valutaCantinaDaVendite([voce("a", 2), voce("b", 1)], new Map([[chiave("a"), esito("a", cinque)], [chiave("b"), esito("b", cinque)]]));
    expect(v.copertura).toBe("completa");
    expect(v.valoreCents).toBe(36000);
  });

  it("il confronto col costo vale sulle stesse bottiglie: costo di bottiglie non valutate o valore senza costo non entrano", () => {
    // a: 2 bottiglie valutate, 1 con costo 8000; b: 4 bottiglie NON valutabili con costo 40000
    const v = valutaCantinaDaVendite(
      [voce("a", 2, 1, 8000), voce("b", 4, 4, 40000)],
      new Map([[chiave("a"), esito("a", cinque)], [chiave("b"), esito("b", [])]]),
    );
    expect(v.confronto).toEqual({ bottiglie: 1, valoreCents: 12000, costoCents: 8000, differenzaCents: 4000, percentuale: 50 });
    expect(v.valoreCents).toBe(24000);
  });

  it("costo zero noto: confronto valido, percentuale non definita; senza costo noto: nessuna differenza", () => {
    const zero = valutaCantinaDaVendite([voce("a", 1, 1, 0)], new Map([[chiave("a"), esito("a", cinque)]]));
    expect(zero.confronto).toMatchObject({ differenzaCents: 12000, percentuale: null });
    const senza = valutaCantinaDaVendite([voce("a", 1, 0, 0)], new Map([[chiave("a"), esito("a", cinque)]]));
    expect(senza.confronto.differenzaCents).toBeNull();
  });

  it("l'ultima vendita è la più recente fra le stime usate", () => {
    const v = valutaCantinaDaVendite(
      [voce("a", 1), voce("b", 1)],
      new Map([[chiave("a"), esito("a", cinque, true, "2026-09-01T10:00:00Z")], [chiave("b"), esito("b", cinque, true, "2026-11-20T10:00:00Z")]]),
    );
    expect(v.ultimaVenditaAl).toBe("2026-11-20T10:00:00Z");
  });

  it("voci non lette (lotto fallito) e porta spenta sono dichiarate, non azzerate", () => {
    const v = valutaCantinaDaVendite([voce("a", 2), voce("b", 1)], new Map<string, EsitoRiferimenti>([[chiave("a"), { stato: "spenta" }]]), true);
    expect(v.nonValutabili).toEqual({ spenta: 2, non_letto: 1 });
    expect(v.lettureIncomplete).toBe(true);
    expect(v.copertura).toBe("non_disponibile");
  });

  it("senza posizioni: tutto a zero noto di bottiglie, nessun valore", () => {
    const v = valutaCantinaDaVendite([], new Map());
    expect(v).toMatchObject({ bottiglie: 0, valoreCents: null, copertura: "non_disponibile" });
  });
});

describe("WI-EXECUTION-15 E — ciclo di vita, formati e scala", () => {
  const riga = (p: Partial<PosizionePortafoglioRow>): PosizionePortafoglioRow => ({
    bottleUnitId: `b-${Math.random()}`, wineId: "w", wineSlug: "vino", produttore: "P", nome: "N", annata: 2018, tipo: "Rosso", formato: "0,75 L",
    stato: "in_cantina", acquiredAt: "2024-01-01T00:00:00Z", acquisizioneFonte: "manuale", costoManualeCents: null, ordineAcquistoId: null,
    acquistoPrezzoVenditoreCents: null, acquistoLordoCents: null, acquistoRimborsoCents: null, acquistoNettoCents: null, ordineVenditaId: null,
    venditaStato: null, venditaPayoutStato: null, venditaIncassoCents: null, venditaIncassoAt: null, cedutaAt: null, deletedAt: null,
    consumedAt: null, riferimentoCents: null, riferimentoComparabili: null, riferimentoAt: null, ...p,
  });
  const analitica = (posizioni: PosizionePortafoglioRow[]) => calcolaAnaliticaPortafoglio({ generatoAt: "2026-12-09T00:00:00Z", posizioni, storico: [] });

  it("le voci contengono solo posizioni correnti (consumate, cedute, eliminate escluse), raggruppate per vino e formato, con costi per posizione", () => {
    const a = analitica([
      riga({ costoManualeCents: 3000 }),
      riga({ costoManualeCents: null }),
      riga({ formato: "1,5 L", costoManualeCents: 9000 }),
      riga({ consumedAt: "2026-01-01T00:00:00Z", costoManualeCents: 1 }),
      riga({ cedutaAt: "2026-01-01T00:00:00Z", costoManualeCents: 1 }),
      riga({ deletedAt: "2026-01-01T00:00:00Z", costoManualeCents: 1 }),
    ]);
    expect(a.voci).toEqual([
      { wineSlug: "vino", formato: "0,75 L", bottiglie: 2, bottiglieConCosto: 1, costoNotoCents: 3000 },
      { wineSlug: "vino", formato: "1,5 L", bottiglie: 1, bottiglieConCosto: 1, costoNotoCents: 9000 },
    ]);
  });

  it("2.000 bottiglie su 200 vini: 8 richieste in lotti da 25, mai una per bottiglia; valutazione lineare", async () => {
    const posizioni = Array.from({ length: 2000 }, (_, i) => riga({ wineSlug: `vino-${i % 200}`, costoManualeCents: 5000 }));
    const a = analitica(posizioni);
    expect(a.voci).toHaveLength(200);
    const chiamate: unknown[] = [];
    const client = {
      rpc: async (_n: string, args: { p_voci: { slug: string; formato: string }[] }) => {
        chiamate.push(args);
        return {
          data: {
            abilitata: true,
            esternaAbilitata: true,
            voci: args.p_voci.map((v) => ({
              ...v,
              soggetto: S(v.slug),
              collegamento: true,
              nonCorrispondenti: 0,
              osservazioni: Number(v.slug.split("-")[1]) % 2 === 0 ? cinque.map((p, i) => ({ ...vendita(v.slug, i, p), vinoId: v.slug })) : [],
            })),
          },
          error: null,
        };
      },
    } as unknown as SupabaseClient;
    const t0 = performance.now();
    const letto = await leggiRiferimentiCantina(client, a.voci.map((v) => ({ slug: v.wineSlug, formato: v.formato })), ADESSO);
    if (typeof letto === "symbol" || !letto.ok) throw new Error("atteso ok");
    const v = valutaCantinaDaVendite(a.voci, letto.data.esiti, letto.data.incomplete);
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(chiamate).toHaveLength(8);
    expect(letto.data.richieste).toBe(8);
    expect(v.bottiglie).toBe(2000);
    expect(v.bottiglieValutate).toBe(1000);
    expect(v.valoreCents).toBe(1000 * 12000);
    expect(v.copertura).toBe("parziale");
    expect(v.confronto).toMatchObject({ bottiglie: 1000, valoreCents: 1000 * 12000, costoCents: 1000 * 5000 });
  });
});
