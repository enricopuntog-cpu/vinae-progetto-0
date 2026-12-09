"use client";

import { lazy, Suspense, useMemo, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import dynamic from "next/dynamic";
import {
  LayoutGrid,
  List,
  PlusCircle,
  Tag,
  Eye,
  EyeOff,
  CalendarClock,
  Clock,
  Sparkles,
  Search,
  Box,
  Layers,
  Ruler,
  Loader2,
  TrendingDown,
  TrendingUp,
  UserRound,
  Pencil,
} from "lucide-react";
import type { Wine } from "@/data/wines";
import { WineCard } from "@/components/vinea/WineCard";
import { WineIntelligenceCard } from "@/components/vinea/WineIntelligenceCard";
import { ChiediAlSommelier } from "@/components/vinea/ChiediAlSommelier";
import { ConsigliCantina } from "@/components/vinea/ConsigliCantina";
import { NotaPersonaleDialog } from "@/components/vinea/NotaPersonaleDialog";
import { SelezioneCatalogoVino } from "@/components/vinea/SelezioneCatalogoVino";
import { useSelezioniCatalogo } from "@/hooks/useSelezioniCatalogo";
import { StimaPrezzoVino, useStimaDisponibile } from "@/components/vinea/StimaPrezzoVino";
import { ValoreCantinaVendite } from "@/components/vinea/ValoreCantinaVendite";
import { VinoCollegato } from "@/components/vinea/VinoCollegato";
import { BottigliaSelezionata } from "@/components/vinea/BottigliaSelezionata";
import { PropostaCatalogoVino } from "@/components/vinea/PropostaCatalogoVino";
import { ProposteInviate } from "@/components/vinea/ProposteInviate";
import { RichiestaVerificaBottiglia } from "@/components/vinea/RichiestaVerificaBottiglia";
import { ConsensiVerifica } from "@/components/vinea/ConsensiVerifica";
import { ancoraGruppo } from "@/lib/cantina/consigli";
import { chiaveVino } from "@/lib/price-intelligence/insights";
import { AperturaBottiglia } from "@/components/vinea/AperturaBottiglia";
import { CantinaAccessori } from "@/components/vinea/cantina-accessori/CantinaAccessori";
import { DettaglioGruppo, RiepilogoGruppoCantina } from "@/components/vinea/GruppoCantina";
import { Kpi } from "@/components/vinea/Layout";
import type { AnaliticaPortafoglio } from "@/lib/cantina/portfolio";
import {
  chiaveCantina,
  riepilogoGruppo,
  unitaVendibiliDelGruppo,
} from "@/lib/cantina/gruppo";
import {
  performanceConfrontabile,
  tendenzaCantina,
  voceConfrontoParte,
  voceCapitaleNoto,
  voceIncassiTrasferiti,
  vocePerformance,
  voceValoreRiferimento,
} from "@/lib/cantina/presentazione";
import { useVinea, type EsposizioneVino } from "@/lib/vinea-store";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { wineImages } from "@/lib/wine-images";
import { PARAMETRO_NEXT } from "@/lib/auth/ritorno-auth";
import {
  SHAPE_LABELS,
  THEME_LABELS,
  type CellarBottle,
  type EnvShape,
  type EnvTheme,
  type StorageSlot,
} from "@/data/cellar";
import { ConfineOpzionale } from "@/components/vinea/ConfineOpzionale";
import { ScambioCantinaCollegato } from "@/components/vinea/ScambioCantinaCollegato";
import { FindWineFromCellar } from "@/components/vinea/FoodPairing";
import { WineMetaProvider } from "@/lib/wine-meta-context";
import { slotsDaModuli } from "@/services/cellar-service";
import { useCellarOverview, useEnvironmentConfigurator } from "@/hooks/useCellar";

/**
 * /cantina portata da frontend/src/routes/cantina.tsx (1027 righe).
 *
 * Le differenze rispetto all'originale, tutte conseguenza dei dati reali e
 * nessuna di design:
 *
 * - **Serve una sessione.** In `frontend/` la cantina è un elenco costante
 *   uguale per tutti, visibile anche da sloggati. Una cantina vera appartiene a
 *   qualcuno.
 * - **"Metti in vendita" non è più un interruttore.** Nel mock accendeva un
 *   flag in memoria; qui mettere in vendita significa creare un annuncio, che è
 *   lavoro del wizard `/vendi`. Il pulsante ci porta, con la bottiglia scelta.
 *   Lo stato "In vendita" resta mostrato, ma derivato dagli annunci attivi.
 * - **La vista 3D si carica con `next/dynamic`** invece di `ClientOnly` +
 *   `React.lazy`: è l'equivalente App Router dello stesso rinvio, e il chunk
 *   Three.js resta fuori dal bundle finché non si sceglie la vista 3D.
 * - **Il valore non viene più dai prezzi degli annunci.** Il KPI «Valore
 *   annunci» sommava i prezzi richiesti delle bottiglie in vendita, che sono
 *   una domanda e non un valore, e ignorava tutto il resto della cantina. Al
 *   suo posto c'è la contabilità D3-B: riferimento Vinea, capitale, incassi e
 *   performance, letti da una sola RPC owner-only e mostrati solo per i fatti
 *   che esistono davvero.
 */
export default function CantinaPageClient({ conSessione = false }: { conSessione?: boolean }) {
  const { metaPerVino } = useVinea();
  return (
    <WineMetaProvider metaPerVino={metaPerVino}>
      <Cantina conSessione={conSessione} />
    </WineMetaProvider>
  );
}

// Il grafico porta con sé recharts: fuori dal bundle iniziale, come la vista 3D.
const ValoreNelTempo = lazy(() =>
  import("@/components/vinea/ValoreNelTempo").then((m) => ({ default: m.ValoreNelTempo })),
);

/**
 * L'immagine più grande della pagina, presente dal primo HTML per chi ha una sessione: sta
 * anche nel guscio di caricamento, con gli stessi pulsanti, così non si rimonta e non cambia
 * altezza all'arrivo dei dati. Con `eager` React la dichiara già in testa al documento: `preload`
 * darebbe lo stesso HTML e gli stessi tempi (misurato). I valori di `sizes` tengono conto del
 * gradiente scuro che la copre. `inAttesa` rende `inert` i pulsanti finché l'overlay dell'AgeGate è
 * presente: li copre alla vista, non alla tastiera.
 */
function EroeCantina({ inAttesa = false }: { inAttesa?: boolean }) {
  return (
    <section className="relative overflow-hidden rounded-3xl border border-border hero-glow">
      <Image
        src={wineImages.cellar}
        alt=""
        fill
        loading="eager"
        sizes="(max-width: 640px) 50vw, (max-width: 1152px) 100vw, 1152px"
        className="object-cover animate-ken-burns"
      />
      <div className="absolute inset-0 bg-gradient-to-r from-antracite/85 via-antracite/60 to-antracite/30" />
      <div className="hero-grain" aria-hidden />
      <div className="relative flex flex-col gap-4 p-6 text-crema md:flex-row md:items-end md:justify-between md:p-8">
        <div className="animate-fade-up">
          <p className="text-xs uppercase tracking-[0.3em] text-oro">Vinea Wine Club</p>
          <h1 className="mt-1 font-serif text-3xl md:text-4xl">
            La <span className="gold-shimmer">mia cantina</span>
          </h1>
          <p className="text-crema/85">Il tuo patrimonio in bottiglia, sempre a portata di mano.</p>
        </div>
        <div inert={inAttesa} className="flex flex-wrap gap-2 animate-fade-up" style={{ animationDelay: "120ms" }}>
          <Button asChild className="bg-oro text-antracite hover:bg-oro/90">
            <Link href="/vendi?mode=catalog">
              <PlusCircle className="h-4 w-4" /> Aggiungi bottiglia
            </Link>
          </Button>
          <Button asChild className="bg-bordeaux hover:bg-bordeaux/90">
            <Link href="/vendi?mode=sell">
              <Tag className="h-4 w-4" /> Metti in vendita
            </Link>
          </Button>
          <FindWineFromCellar />
        </div>
      </div>
    </section>
  );
}

// Il chunk Three.js resta fuori dal bundle iniziale e dal render sul server:
// `ssr: false` è l'equivalente del `import.meta.env.SSR` di frontend/.
const LazyCellar3D = dynamic(() => import("@/components/vinea/Cellar3D"), {
  ssr: false,
  loading: () => (
    <div className="grid h-full place-items-center text-crema/70">Carico la vista 3D…</div>
  ),
});

function Cantina({ conSessione }: { conSessione: boolean }) {
  const {
    authUser,
    authLoading,
    authStatoEta,
    cantinaLoading,
    inVendita,
    prezzoNascosto,
    togglePrezzoNascosto,
    esposizioneCantina,
    toggleCantinaPubblica,
    bottiglieCantina,
    viniCantina,
    ambienti,
    moduli,
    drinkWindowOverrides,
    notePersonaliVino,
    salvaNotaVino,
    eliminaNotaVino,
    reduceMotion,
    setReduceMotion,
    analitica,
    analiticaErrore,
    analiticaLoading,
    valorePubblicoVisibile,
    valorePubblicoErrore,
    valorePubblicoLoading,
    valorePubblicoSalvataggio,
    impostaValorePubblicoVisibile,
  } = useVinea();

  const {
    mie,
    idealiOra,
    daBerePresto,
    daAttendere,
    aperture,
    totBottiglie,
    totSlot,
    occSlot,
    nonCollocate,
    usoPct,
  } = useCellarOverview({
    bottiglieCantina,
    viniCantina,
    ambienti,
    moduli,
    drinkWindowOverrides,
  });

  const [view, setView] = useState<"grid" | "list" | "3d">("grid");
  const [threeDRequested, setThreeDRequested] = useState(false);
  // Filtro delle bottiglie: controllato dalla pagina perché «Vai alla bottiglia» dei consigli deve
  // poter mostrare «Tutte» quando la scheda non è nella vista attuale.
  const [filtro, setFiltro] = useState("tutte");
  // WI-005B: gruppo (chiave) il cui editor «Completa le informazioni» è aperto.
  const [chiaveInModifica, setChiaveInModifica] = useState<string | null>(null);

  const selectView = (nextView: "grid" | "list" | "3d") => {
    if (nextView === "3d") setThreeDRequested(true);
    setView(nextView);
  };


  /**
   * La bottiglia su cui agiscono i comandi della scheda. Con più bottiglie
   * dello stesso vino e formato (VP-C) è una chiusa e libera, se c'è: aprire o
   * vendere quella impegnata in un annuncio verrebbe comunque rifiutato.
   */
  const bottigliaDelVino = (wine: Wine) => {
    const chiave = chiaveCantina(wine);
    const delGruppo = bottiglieCantina.filter((b) => b.wineVintageId === chiave);
    return (
      unitaVendibiliDelGruppo(delGruppo, chiave)[0] ??
      delGruppo.find((b) => b.quantita > 0) ??
      delGruppo[0]
    );
  };

  // Stesse condizioni dell'AgeGate, che segue il profilo e non il caricamento della Cantina.
  const sottoOverlay = authLoading || (authUser !== null && authStatoEta !== "completo");

  if (authLoading || cantinaLoading) {
    // `key`: il blocco non deve diventare il nodo della griglia che arriva dopo, o la griglia
    // risulterebbe spostata invece che nuova.
    const attesa = (
      <div key="attesa" className="mx-auto max-w-lg py-16 text-center text-sm text-muted-foreground">
        <Loader2 className="mx-auto h-6 w-6 animate-spin text-bordeaux" />
        <p className="mt-3">Carico la tua cantina…</p>
      </div>
    );
    // Con una sessione la pagina sarà più alta dello schermo: lo spazio si riserva subito, così
    // il piè di pagina non attraversa la vista quando arrivano i dati. Un ospite non scarica
    // l'immagine di una pagina che non vedrà.
    return conSessione ? (
      <div className="min-h-dvh space-y-8">
        <EroeCantina inAttesa={sottoOverlay} />
        {attesa}
      </div>
    ) : (
      attesa
    );
  }

  // Una cantina è di qualcuno: senza sessione non c'è nulla da mostrare.
  if (!authUser) {
    return (
      <div className="mx-auto max-w-lg space-y-4 rounded-3xl border border-border bg-card p-6 text-center md:p-10">
        <div className="mx-auto grid h-16 w-16 place-items-center rounded-full bg-bordeaux/10">
          <Box className="h-8 w-8 text-bordeaux" />
        </div>
        <h1 className="font-serif text-2xl md:text-3xl">Accedi per vedere la tua cantina</h1>
        <p className="text-sm text-muted-foreground">
          Le bottiglie, gli ambienti e le posizioni sono tuoi: servono un account e una sessione
          aperta.
        </p>
        <Button asChild className="bg-bordeaux hover:bg-bordeaux/90">
          {/*
            Con `?next=`: la registrazione, la conferma via email e il giro
            Google riportano tutti qui, invece di lasciare l'utente sulla Home
            dopo essersi appena creato l'account per vedere la cantina.
          */}
          <Link href={`/registrati?${PARAMETRO_NEXT}=%2Fcantina`}>Crea un account</Link>
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      {/* Header con sfondo */}
      <EroeCantina inAttesa={sottoOverlay} />

      {/* Cantina: quante bottiglie e quanto spazio. Non dipende dall'analitica. */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
        <Kpi label="Bottiglie" value={String(totBottiglie)} />
        <Kpi
          label="Capacità utilizzata"
          value={`${usoPct}%`}
          hint={`${occSlot}/${totSlot} posti`}
        />
        <Kpi
          label="Salute cantina"
          value={saluteCantina(usoPct, nonCollocate.length)}
          hint="Indicatore orientativo locale"
        />
      </div>

      {/* WI-004: il Sommelier può rispondere sulle bottiglie che possiedi, ma solo
          se lo autorizzi dentro il pannello. Aprire non concede nulla. */}
      <div
        className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-card px-4 py-3"
        data-testid="sommelier-cantina-azione"
      >
        <p className="min-w-0 flex-1 text-sm text-muted-foreground">
          <span className="font-medium text-antracite">Sommelier della tua Cantina.</span> Chiedi cosa aprire
          stasera o cosa abbinare: la tua Cantina resta privata finché non lo autorizzi.
        </p>
        <ChiediAlSommelier
          contesto={{ tipo: "cantina", vuota: totBottiglie === 0 }}
          etichetta="Chiedi al Sommelier della mia Cantina"
          testId="sommelier-chiedi-cantina"
        />
      </div>

      {/* WI-005: una bottiglia da aprire, motivata, sui dati già caricati. Non ripete i
          contatori di questa pagina e non scrive nulla. */}
      <ConsigliCantina
        bottiglie={bottiglieCantina}
        vini={viniCantina}
        note={notePersonaliVino}
        onCompleta={setChiaveInModifica}
        onVaiAlGruppo={() => {
          setFiltro("tutte");
          if (view === "3d") setView("grid");
        }}
      />

      {/* WI-EXECUTION-12 D: esporta e importa la Cantina in CSV. Solo con una sessione reale: l'importazione scrive
          dalla porta autorevole e la Cantina dimostrativa non ha un database dietro. */}
      {authUser ? (
        <details className="rounded-2xl border border-border bg-card px-4 py-3" data-testid="scambio-cantina-dettagli">
          <summary className="cursor-pointer text-sm font-medium text-antracite">Importa o esporta la Cantina (CSV)</summary>
          <div className="pt-4">
            <ScambioCantinaCollegato />
          </div>
        </details>
      ) : null}

      {/* WI-005B: un solo editor per tutta la pagina, aperto dalla scheda o da «Completa i dati».
          Salvare riscrive le sole annotazioni PRIVATE del proprietario: il catalogo non cambia. */}
      <NotaPersonaleDialog
        vino={viniCantina.find((w) => chiaveCantina(w) === chiaveInModifica) ?? null}
        nota={
          notePersonaliVino[viniCantina.find((w) => chiaveCantina(w) === chiaveInModifica)?.wineSlug ?? ""]
        }
        open={chiaveInModifica !== null}
        onOpenChange={(aperto) => {
          if (!aperto) setChiaveInModifica(null);
        }}
        onSalva={salvaNotaVino}
        onElimina={eliminaNotaVino}
      />

      {/* Bottiglie: 3 viste */}
      <Tabs value={filtro} onValueChange={setFiltro}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <TabsList className="grid h-auto w-full grid-cols-2 bg-secondary sm:inline-flex sm:h-9 sm:w-auto">
            <TabsTrigger value="tutte">Tutte</TabsTrigger>
            <TabsTrigger value="pronte">Pronte da bere</TabsTrigger>
            <TabsTrigger value="vendita">In vendita</TabsTrigger>
            <TabsTrigger value="attesa">Da attendere</TabsTrigger>
          </TabsList>
          <div className="flex items-center gap-2">
            <ConfiguratorDialog />
            <div
              role="tablist"
              aria-label="Vista bottiglie"
              className="flex rounded-full border border-border bg-card p-1"
            >
              <ViewBtn active={view === "grid"} onClick={() => selectView("grid")} label="Griglia">
                <LayoutGrid className="h-4 w-4" />
              </ViewBtn>
              <ViewBtn active={view === "list"} onClick={() => selectView("list")} label="Elenco">
                <List className="h-4 w-4" />
              </ViewBtn>
              <ViewBtn active={view === "3d"} onClick={() => selectView("3d")} label="3D">
                <Box className="h-4 w-4" />
              </ViewBtn>
            </div>
          </div>
        </div>

        <TabsContent value="tutte" className="mt-4">
          {view === "3d" && threeDRequested ? (
            <View3D />
          ) : (
            <BottiglieView
              wines={mie}
              view={view === "3d" ? "grid" : view}
              inVendita={inVendita}
              prezzoNascosto={prezzoNascosto}
              togglePrezzo={togglePrezzoNascosto}
              esposizioneCantina={esposizioneCantina}
              toggleCantinaPubblica={toggleCantinaPubblica}
              bottigliaDelVino={bottigliaDelVino}
              onModificaInfo={setChiaveInModifica}
            />
          )}
        </TabsContent>
        <TabsContent value="pronte" className="mt-4">
          <BottiglieView
            wines={idealiOra.map((x) => x.wine)}
            view={view === "3d" ? "grid" : view}
            inVendita={inVendita}
            prezzoNascosto={prezzoNascosto}
            togglePrezzo={togglePrezzoNascosto}
            esposizioneCantina={esposizioneCantina}
            toggleCantinaPubblica={toggleCantinaPubblica}
            bottigliaDelVino={bottigliaDelVino}
            onModificaInfo={setChiaveInModifica}
          />
        </TabsContent>
        <TabsContent value="vendita" className="mt-4">
          <BottiglieView
            wines={mie.filter((w) => inVendita.has(chiaveCantina(w)))}
            view={view === "3d" ? "grid" : view}
            inVendita={inVendita}
            prezzoNascosto={prezzoNascosto}
            togglePrezzo={togglePrezzoNascosto}
            esposizioneCantina={esposizioneCantina}
            toggleCantinaPubblica={toggleCantinaPubblica}
            bottigliaDelVino={bottigliaDelVino}
            onModificaInfo={setChiaveInModifica}
          />
        </TabsContent>
        <TabsContent value="attesa" className="mt-4">
          <BottiglieView
            wines={daAttendere.map((x) => x.wine)}
            view={view === "3d" ? "grid" : view}
            inVendita={inVendita}
            prezzoNascosto={prezzoNascosto}
            togglePrezzo={togglePrezzoNascosto}
            esposizioneCantina={esposizioneCantina}
            toggleCantinaPubblica={toggleCantinaPubblica}
            bottigliaDelVino={bottigliaDelVino}
            onModificaInfo={setChiaveInModifica}
          />
        </TabsContent>
      </Tabs>

      {/* Accessori (VPM-015B1): sezione a parte, sotto le bottiglie e non al
          posto loro. Si mostra solo se la funzione è abilitata nel database;
          altrimenti non rende nulla. */}
      <CantinaAccessori />

      {/* Contabilità (D3-B): un blocco a parte perché può mancare da solo.
          Sta qui, dopo l'elenco, e non prima: chi apre la Cantina viene a
          vedere le proprie bottiglie, e il valore è la lettura che segue. Resta
          sopra «Cosa bere adesso», che è un consiglio e non un conto. */}
      <ContabilitaCantina
        analitica={analitica}
        errore={analiticaErrore}
        inCorso={analiticaLoading}
      />

      {/* WI-EXECUTION-15 E: la stima dalle vendite concluse, in un blocco a parte e spento per difetto. */}
      <ValoreCantinaVendite analitica={analitica} />

      {/* Subito sotto la contabilità, perché parla dello stesso numero: qui si
          decide se quel valore lo vede anche chi passa dal profilo. Blocco a
          parte e non una riga dentro la card: è una scelta, non una voce. */}
      <ValoreNellaCantinaPubblica
        attivo={valorePubblicoVisibile}
        errore={valorePubblicoErrore}
        inCorso={valorePubblicoLoading}
        inSalvataggio={valorePubblicoSalvataggio}
        onCambia={impostaValorePubblicoVisibile}
      />

      {/* Dashboard drink-window (icone) */}
      <section className="grid gap-3 md:grid-cols-4">
        <DashCard
          title="Cosa bere adesso"
          count={idealiOra.length}
          icon={Sparkles}
          tone="bordeaux"
          hint="Bottiglie pronte oggi"
        />
        <DashCard
          title="Da bere presto"
          count={daBerePresto.length}
          icon={Clock}
          tone="oro"
          hint="Entro pochi anni"
        />
        <DashCard
          title="Da attendere"
          count={daAttendere.length}
          icon={CalendarClock}
          tone="salvia"
          hint="Ancora in evoluzione"
        />
        <DashCard
          title="Aperture programmate"
          count={aperture.length}
          icon={CalendarClock}
          tone="antracite"
          hint="Data pianificata"
        />
      </section>

      {/* Cosa bere adesso — carosello in fondo */}
      {idealiOra.length > 0 && (
        <section>
          <div className="mb-3 flex items-end justify-between">
            <div>
              <p className="text-xs uppercase tracking-wide text-muted-foreground">
                Selezione della cantina
              </p>
              <h2 className="font-serif text-2xl">Cosa bere adesso</h2>
            </div>
          </div>
          <div className="flex gap-3 overflow-x-auto pb-2 md:grid md:grid-cols-4 md:overflow-visible">
            {idealiOra.slice(0, 6).map(({ wine }) => (
              <div key={wine.id} className="w-52 shrink-0 md:w-auto">
                <WineCard wine={wine} showSaleBadge hidePriceIfPrivate />
              </div>
            ))}
          </div>
        </section>
      )}

      <label className="flex items-center gap-2 text-xs text-muted-foreground">
        <input
          type="checkbox"
          checked={reduceMotion}
          onChange={(e) => setReduceMotion(e.target.checked)}
        />
        Riduci animazioni (disattiva l&apos;auto-rotazione della vista 3D)
      </label>
    </div>
  );
}

/**
 * La contabilità della cantina: valore di riferimento, capitale, incassi e
 * performance.
 *
 * Vive in un blocco suo e non fra i KPI di capienza per una ragione di
 * sostanza: arriva da un'altra lettura, con un altro privilegio, e può mancare
 * mentre le bottiglie ci sono. Se manca, questo riquadro lo dice e il resto
 * della pagina resta intero — nessun numero di denaro viene sostituito da uno
 * zero, e il messaggio del database non arriva mai fin qui.
 */
function ContabilitaCantina({
  analitica,
  errore,
  inCorso,
}: {
  analitica: AnaliticaPortafoglio | null;
  errore: string | null;
  inCorso: boolean;
}) {
  if (inCorso && !analitica) {
    return (
      <div className="rounded-2xl border border-border bg-card p-4 text-sm text-muted-foreground">
        <Loader2 className="mr-2 inline h-4 w-4 animate-spin text-bordeaux" />
        Calcolo il valore della cantina…
      </div>
    );
  }

  if (!analitica) {
    return (
      <div
        role="status"
        className="rounded-2xl border border-dashed border-border bg-card p-4 text-sm text-muted-foreground"
      >
        <p className="font-medium text-antracite">Contabilità non disponibile</p>
        <p className="mt-1">
          {errore ?? "Il valore della cantina non è consultabile in questo momento."} Le tue
          bottiglie restano tutte qui sotto.
        </p>
      </div>
    );
  }

  const valore = voceValoreRiferimento(analitica);
  const capitale = voceCapitaleNoto(analitica);
  const incassi = voceIncassiTrasferiti(analitica);
  const performance = vocePerformance(analitica);
  const parteConfrontabile = voceConfrontoParte(analitica);
  const tendenzaParte = tendenzaCantina(analitica);
  // La freccia esiste solo dove esiste il segno: senza un esborso noto la
  // performance non è zero, è un conto che non si può fare, e una freccia
  // piatta lo racconterebbe come un pareggio.
  const segno =
    analitica.performanceCents === null || !performanceConfrontabile(analitica)
      ? null
      : analitica.performanceCents >= 0
        ? "positivo"
        : "negativo";

  return (
    <section
      aria-labelledby="contabilita-cantina"
      className="overflow-hidden rounded-3xl border border-border bg-card"
    >
      <div className="flex flex-col gap-4 border-b border-border bg-gradient-to-br from-secondary/60 to-transparent p-5 sm:flex-row sm:items-end sm:justify-between md:p-6">
        <div className="min-w-0">
          <h2
            id="contabilita-cantina"
            className="text-xs uppercase tracking-[0.2em] text-muted-foreground"
          >
            Valore di riferimento Vinea
          </h2>
          {/* Il numero principale è uno solo, ed è grande quanto la sua
              importanza. Gli altri tre restano leggibili sotto, senza
              competere: prima non c'era differenza di peso fra un totale e il
              suo dettaglio. */}
          <p className="mt-2 break-words font-serif text-4xl leading-none text-bordeaux md:text-5xl">
            {valore.valore}
          </p>
          <p className="mt-2 text-sm text-muted-foreground">{valore.nota}</p>
        </div>
        {!segno && tendenzaParte && (
          <p
            data-testid="cantina-tendenza-parte"
            className={`inline-flex shrink-0 items-center gap-2 self-start rounded-full border px-3 py-1.5 text-sm sm:self-end ${
              tendenzaParte.segno === "positivo"
                ? "border-salvia/40 bg-salvia/10 text-antracite"
                : "border-bordeaux/30 bg-bordeaux/5 text-bordeaux"
            }`}
          >
            {tendenzaParte.segno === "positivo" ? (
              <TrendingUp className="h-4 w-4" aria-hidden />
            ) : (
              <TrendingDown className="h-4 w-4" aria-hidden />
            )}
            <span className="font-semibold">{tendenzaParte.valore}</span>
            <span className="text-xs text-muted-foreground">{tendenzaParte.nota}</span>
          </p>
        )}
        {segno && (
          <p
            data-testid="cantina-tendenza"
            className={`inline-flex shrink-0 items-center gap-2 self-start rounded-full border px-3 py-1.5 text-sm sm:self-end ${
              segno === "positivo"
                ? "border-salvia/40 bg-salvia/10 text-antracite"
                : "border-bordeaux/30 bg-bordeaux/5 text-bordeaux"
            }`}
          >
            {segno === "positivo" ? (
              <TrendingUp className="h-4 w-4" aria-hidden />
            ) : (
              <TrendingDown className="h-4 w-4" aria-hidden />
            )}
            <span className="font-semibold">{performance.valore}</span>
            <span className="text-xs text-muted-foreground">{performance.notaBreve ?? performance.nota}</span>
          </p>
        )}
      </div>

      <dl className="grid grid-cols-1 divide-y divide-border sm:grid-cols-2 sm:divide-x sm:divide-y-0 lg:grid-cols-4">
        {[
          { label: "Capitale noto", voce: capitale },
          { label: "Incassi trasferiti", voce: incassi },
          { label: "Performance netta", voce: performance },
          { label: "Differenza sulla parte confrontabile", voce: parteConfrontabile },
        ].map(({ label, voce }) => (
          <div key={label} className="p-5 md:p-6">
            <dt className="text-xs uppercase tracking-wide text-muted-foreground">{label}</dt>
            <dd className="mt-1 font-serif text-2xl text-antracite">{voce.valore}</dd>
            <dd className="mt-1 text-xs text-muted-foreground">{voce.nota}</dd>
          </div>
        ))}
      </dl>

      {/* Il grafico entra nella stessa cornice invece di aprirne una seconda:
          è la stessa contabilità vista nel tempo, non un altro riquadro. */}
      <div className="border-t border-border p-5 md:p-6">
        {/* Lo spazio del grafico è riservato solo quando il grafico ci sarà: da due punti in su. */}
        <ConfineOpzionale
          fallback={
            <p className="text-sm text-muted-foreground">
              Grafico non disponibile. Ricarica la pagina per riprovare.
            </p>
          }
        >
          <Suspense
            fallback={
              <div aria-busy="true" className={analitica.serieValore.length >= 2 ? "aspect-[16/9] w-full" : "h-16"} />
            }
          >
            <ValoreNelTempo serie={analitica.serieValore} incorniciato={false} />
          </Suspense>
        </ConfineOpzionale>
      </div>
    </section>
  );
}

/**
 * L'interruttore del valore nella propria Cantina pubblica.
 *
 * ## Che cosa accende, e che cosa non accende
 *
 * Accende una cosa sola: il valore di riferimento delle bottiglie **già**
 * esposte nel profilo. Non pubblica una bottiglia in più, non apre la Cantina
 * privata, non mostra costi d'acquisto né performance — quella contabilità non
 * ha una porta pubblica, e non è che qui venga filtrata: non esiste. La copia lo
 * dice invece di lasciarlo capire, perché è la domanda che si fa chi legge
 * «mostra pubblicamente il valore» e immagina di esporre tutto.
 *
 * ## Lo stato viene dal database
 *
 * Lo spento iniziale non è cablato qui: `inCorso` dice che la preferenza è in
 * arrivo, e finché è vero l'interruttore resta disabilitato invece di mostrare
 * un «no» che nessuno ha dato. Durante il salvataggio è ancora disabilitato, e
 * si muove solo quando il database ha confermato.
 *
 * ## Feedback non affidato al colore
 *
 * Il pallino Radix cambia posizione oltre che tinta, e accanto c'è sempre una
 * frase che dice lo stato a parole: chi non distingue i colori legge «Il valore
 * è visibile» o «Il valore non è visibile».
 */
function ValoreNellaCantinaPubblica({
  attivo,
  errore,
  inCorso,
  inSalvataggio,
  onCambia,
}: {
  attivo: boolean;
  errore: string | null;
  inCorso: boolean;
  inSalvataggio: boolean;
  onCambia: (visibile: boolean) => Promise<unknown>;
}) {
  const bloccato = inCorso || inSalvataggio;

  return (
    <section
      aria-labelledby="valore-profilo-pubblico"
      className="rounded-3xl border border-border bg-card p-5 md:p-6"
    >
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h2 id="valore-profilo-pubblico" className="font-serif text-2xl">
            Valore nella Cantina pubblica
          </h2>
          <p className="mt-2 text-sm text-muted-foreground">
            Puoi scegliere se mostrare ai visitatori il valore di riferimento e il suo
            andamento per le sole bottiglie che hai reso pubbliche.
          </p>
        </div>

        {/* L'interruttore non si restringe e non va a capo: a 375 px la colonna
            del testo si accorcia, questo resta un bersaglio intero. */}
        <div className="flex shrink-0 items-center gap-3">
          <Switch
            id="valore-profilo-pubblico-interruttore"
            checked={attivo}
            disabled={bloccato}
            onCheckedChange={(prossimo) => void onCambia(prossimo)}
          />
          <Label
            htmlFor="valore-profilo-pubblico-interruttore"
            className="cursor-pointer text-sm font-medium"
          >
            Mostra pubblicamente il valore della mia Cantina
          </Label>
        </div>
      </div>

      <p role="status" className="mt-4 text-sm">
        {inCorso ? (
          <span className="text-muted-foreground">
            <Loader2 className="mr-2 inline h-4 w-4 animate-spin text-bordeaux" />
            Leggo questa preferenza…
          </span>
        ) : inSalvataggio ? (
          <span className="text-muted-foreground">
            <Loader2 className="mr-2 inline h-4 w-4 animate-spin text-bordeaux" />
            Salvo questa preferenza…
          </span>
        ) : attivo ? (
          <span className="font-medium text-antracite">
            Il valore è visibile a chi apre la tua Cantina pubblica.
          </span>
        ) : (
          <span className="font-medium text-antracite">
            Il valore non è visibile: chi apre la tua Cantina pubblica vede solo le
            bottiglie.
          </span>
        )}
      </p>

      {errore && !inCorso && !inSalvataggio && (
        <p
          role="status"
          className="mt-3 rounded-xl border border-dashed border-border bg-secondary/40 p-3 text-sm text-muted-foreground"
        >
          {errore}
        </p>
      )}

      <p className="mt-3 text-xs text-muted-foreground">
        Questo interruttore non pubblica nessuna bottiglia in più: riguarda soltanto il
        valore di quelle che hai già scelto di mostrare nel profilo. Capitale, costi
        d&apos;acquisto e performance restano privati in ogni caso.
      </p>
    </section>
  );
}

function saluteCantina(usoPct: number, noLoc: number): string {
  if (noLoc > 3) return "Attenzione";
  if (usoPct > 85) return "Piena";
  if (usoPct > 40) return "Ottima";
  return "Spaziosa";
}

function DashCard({
  title,
  count,
  icon: Icon,
  tone,
  hint,
}: {
  title: string;
  count: number;
  icon: typeof Sparkles;
  tone: "bordeaux" | "oro" | "salvia" | "antracite";
  hint: string;
}) {
  const toneClass = {
    bordeaux: "bg-bordeaux text-crema",
    oro: "bg-oro/20 text-antracite",
    salvia: "bg-salvia/10 text-salvia-scuro",
    antracite: "bg-antracite text-crema",
  }[tone];
  return (
    <div className={`rounded-2xl p-4 ${toneClass}`}>
      <div className={`flex items-center gap-2 text-xs uppercase tracking-wide ${tone === "salvia" ? "" : "opacity-80"}`}>
        <Icon className="h-3.5 w-3.5" /> {title}
      </div>
      <p className="mt-1 font-serif text-3xl font-semibold">{count}</p>
      <p className={`text-xs ${tone === "salvia" ? "" : "opacity-75"}`}>{hint}</p>
    </div>
  );
}

function ViewBtn({
  active,
  onClick,
  label,
  children,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      aria-label={`Vista ${label}`}
      aria-pressed={active}
      data-testid={`cantina-view-${label.toLowerCase()}`}
      className={`grid h-8 w-8 place-items-center rounded-full transition ${active ? "bg-bordeaux text-crema" : ""}`}
    >
      {children}
    </button>
  );
}

function View3D() {
  const { ambienti, moduli, bottiglieCantina, viniCantina, reduceMotion, moveBottle, authUser } = useVinea();
  // solo per il pannello della bottiglia scelta: la scena non riceve dati di catalogo
  const catalogo = useSelezioniCatalogo(authUser?.userId ?? null);
  const stimaDisponibile3D = useStimaDisponibile(authUser?.userId ? catalogo.client : null);
  const [envId, setEnvId] = useState(ambienti[0]?.id ?? "");
  const [selected, setSelected] = useState<StorageSlot | null>(null);
  const [highlight, setHighlight] = useState<string | undefined>();
  const [q, setQ] = useState("");

  // Le posizioni libere non hanno riga nel database (scelta di 6c-1): si
  // ricavano dalla geometria dei moduli, esattamente come faceva `makeSlots()`
  // sui moduli mock.
  const slots = useMemo(
    () => slotsDaModuli(moduli, bottiglieCantina),
    [moduli, bottiglieCantina],
  );

  const nonCollocate = useMemo(
    () => bottiglieCantina.filter((b) => !b.storageLocationId),
    [bottiglieCantina],
  );

  const vinoDi = useMemo(() => {
    const m = new Map<string, Wine>();
    for (const w of viniCantina) m.set(chiaveCantina(w), w);
    return m;
  }, [viniCantina]);

  const risultati = useMemo(() => {
    if (!q.trim()) return [];
    const norm = q.toLowerCase();
    return bottiglieCantina
      .map((b) => {
        const w = vinoDi.get(b.wineVintageId);
        if (!w) return null;
        const match =
          w.nome.toLowerCase().includes(norm) ||
          w.produttore.toLowerCase().includes(norm) ||
          w.regione.toLowerCase().includes(norm) ||
          w.denominazione.toLowerCase().includes(norm) ||
          String(w.annata).includes(norm);
        if (!match) return null;
        return { wine: w, bottle: b };
      })
      .filter((x): x is { wine: Wine; bottle: (typeof bottiglieCantina)[number] } => !!x)
      .slice(0, 5);
  }, [q, bottiglieCantina, vinoDi]);

  const selBottle = selected?.bottleId
    ? bottiglieCantina.find((x) => x.bottleId === selected.bottleId)
    : undefined;
  const selWine = selBottle ? vinoDi.get(selBottle.wineVintageId) : undefined;
  const selModulo = selected ? moduli.find((m) => m.id === selected.moduleId) : undefined;

  const localizza = (b: (typeof bottiglieCantina)[number]) => {
    if (!b.storageLocationId) return;
    const slot = slots.find((s) => s.id === b.storageLocationId);
    if (!slot) return;
    const mod = moduli.find((m) => m.id === slot.moduleId);
    if (mod && mod.environmentId !== envId) setEnvId(mod.environmentId);
    setHighlight(slot.id);
    setSelected(slot);
    setQ("");
  };

  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
      <div className="relative aspect-square overflow-hidden rounded-2xl border border-border bg-antracite md:aspect-video">
        {ambienti.length === 0 ? (
          <div className="grid h-full place-items-center p-6 text-center text-sm text-crema/80">
            Non hai ancora un ambiente. Creane uno con &laquo;Configura cantina&raquo; per vedere la
            tua cantina in 3D.
          </div>
        ) : (
          <LazyCellar3D
            environments={ambienti}
            modules={moduli}
            slots={slots}
            bottiglie={bottiglieCantina}
            wines={viniCantina}
            activeEnvId={envId}
            onSelectSlot={(s) => {
              setSelected(s);
              if (s) setHighlight(s.id);
            }}
            highlightedSlotId={highlight}
            reduceMotion={reduceMotion}
          />
        )}
        {ambienti.length > 1 && (
          <div className="absolute left-3 top-3 rounded-full bg-antracite/70 p-1 text-xs text-crema">
            {ambienti.map((e) => (
              <button
                key={e.id}
                onClick={() => setEnvId(e.id)}
                className={`rounded-full px-3 py-1 ${envId === e.id ? "bg-bordeaux text-crema" : "text-crema/80"}`}
              >
                {e.name}
              </button>
            ))}
          </div>
        )}
      </div>

      <aside className="space-y-4">
        <div>
          <Label className="text-xs uppercase tracking-wide text-muted-foreground">
            Cerca una bottiglia nella cantina
          </Label>
          <div className="relative mt-1">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Produttore, vino, annata…"
              className="pl-10"
            />
          </div>
          {risultati.length > 0 && (
            <ul className="mt-2 space-y-1">
              {risultati.map((r) => (
                <li key={r.bottle.bottleId}>
                  <button
                    onClick={() => localizza(r.bottle)}
                    className="flex w-full items-center gap-2 rounded-lg border border-border bg-card p-2 text-left text-xs hover:bg-secondary/40"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={r.wine.immagini[0]} alt="" className="h-10 w-8 rounded object-cover" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-semibold">
                        {r.wine.nome} {r.wine.annata}
                      </p>
                      <p className="text-muted-foreground">{r.wine.produttore}</p>
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="rounded-xl border border-border bg-card p-3 text-xs">
          <p className="font-semibold">Filtri rapidi</p>
          <div className="mt-2 flex flex-wrap gap-1 text-[11px] text-muted-foreground">
            <span className="rounded-full bg-salvia/20 px-2 py-0.5">Pronte da bere</span>
            <span className="rounded-full bg-bordeaux/15 px-2 py-0.5 text-bordeaux">In vendita</span>
            <span className="rounded-full bg-antracite/10 px-2 py-0.5">Prezzo riservato</span>
            <span className="rounded-full bg-oro/25 px-2 py-0.5">Bere presto</span>
          </div>
        </div>

        {/*
          Bottiglie senza posizione.

          UNICA DEVIAZIONE DI QUESTA FASE, e non è un comando nuovo: è lo stesso
          "Sposta" che `frontend/` ha già, reso raggiungibile. Nei dati mock ogni
          bottiglia nasce con uno `storageLocationId`, quindi non esiste una
          bottiglia da collocare e il comando si raggiunge solo cliccando una
          bottiglia già nella scena. Su dati veri nessuna bottiglia nasce
          collocata — `listing_crea` non assegna posizioni — e senza questo
          elenco la prima collocazione non sarebbe raggiungibile da nessuna
          parte, cioè `cellar_posiziona` resterebbe una funzione senza porta.
          L'elenco esisteva già come dato: `nonCollocate` alimenta il KPI
          "Salute cantina" anche in `frontend/`.
        */}
        {nonCollocate.length > 0 && ambienti.length > 0 && (
          <div className="rounded-xl border border-oro/40 bg-oro/10 p-3 text-xs">
            <p className="font-semibold text-antracite">
              Da collocare ({nonCollocate.length})
            </p>
            <ul className="mt-2 space-y-1">
              {nonCollocate.slice(0, 8).map((b) => {
                const w = vinoDi.get(b.wineVintageId);
                return (
                  <li key={b.bottleId} className="flex items-center justify-between gap-2">
                    <span className="min-w-0 flex-1 truncate">
                      {w ? `${w.nome} ${w.annata}` : b.wineVintageId}
                    </span>
                    <MoveBottleButton
                      bottleId={b.bottleId}
                      etichetta="Colloca"
                      slots={slots}
                      moduli={moduli}
                      onMove={async (nuovo) => {
                        const esito = await moveBottle(b.bottleId, nuovo);
                        if (esito.ok) setHighlight(nuovo);
                        return esito.ok;
                      }}
                    />
                  </li>
                );
              })}
            </ul>
          </div>
        )}

        {selected && selWine ? (
          <BottigliaSelezionata
            vino={selWine}
            catalogo={catalogo.client}
            catalogoDisponibile={catalogo.stato.disponibile}
            stimaDisponibile={stimaDisponibile3D}
            posizione={
              <>
                {/* Con id reali il modulo è un UUID: si mostra l'etichetta, che è
                    ciò che l'utente ha scritto e riconosce. */}
                Posizione: modulo <b>{selModulo?.label ?? selected.moduleId}</b> · riga{" "}
                {selected.row + 1}, colonna {selected.column + 1}
              </>
            }
          >
            <MoveBottleButton
              bottleId={selected.bottleId!}
              slots={slots}
              moduli={moduli}
              onMove={async (nuovo) => {
                const esito = await moveBottle(selected.bottleId!, nuovo);
                if (esito.ok) setHighlight(nuovo);
                return esito.ok;
              }}
            />
          </BottigliaSelezionata>
        ) : selected ? (
          <div className="rounded-xl border border-dashed border-border bg-card p-3 text-xs text-muted-foreground">
            Slot libero — modulo {selModulo?.label ?? selected.moduleId}, riga {selected.row + 1},
            colonna {selected.column + 1}.
          </div>
        ) : (
          <div className="rounded-xl border border-dashed border-border bg-card p-3 text-xs text-muted-foreground">
            Clicca su una bottiglia nella scena 3D per vederne i dettagli.
          </div>
        )}
      </aside>
    </div>
  );
}

function MoveBottleButton({
  slots,
  moduli,
  onMove,
  etichetta = "Sposta",
}: {
  bottleId: string;
  slots: StorageSlot[];
  moduli: { id: string; label: string }[];
  onMove: (slotId: string) => Promise<boolean>;
  etichetta?: string;
}) {
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<string>("");
  const [inCorso, setInCorso] = useState(false);
  const liberi = slots.filter((s) => !s.bottleId);
  const etichettaModulo = (moduleId: string) =>
    moduli.find((m) => m.id === moduleId)?.label ?? moduleId;

  const conferma = async () => {
    setInCorso(true);
    const ok = await onMove(target);
    setInCorso(false);
    if (ok) setOpen(false);
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline">
          {etichetta}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="font-serif text-xl">{etichetta} bottiglia</DialogTitle>
        </DialogHeader>
        <Label>Nuova posizione</Label>
        <Select value={target} onValueChange={setTarget}>
          <SelectTrigger>
            <SelectValue placeholder="Seleziona uno slot libero" />
          </SelectTrigger>
          <SelectContent>
            {liberi.slice(0, 30).map((s) => (
              <SelectItem key={s.id} value={s.id}>
                {etichettaModulo(s.moduleId)} · r{s.row + 1} c{s.column + 1}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            Annulla
          </Button>
          <Button
            disabled={!target || inCorso}
            className="bg-bordeaux hover:bg-bordeaux/90"
            onClick={conferma}
          >
            Conferma
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function BottiglieView({
  wines: list,
  view,
  inVendita,
  prezzoNascosto,
  togglePrezzo,
  esposizioneCantina,
  toggleCantinaPubblica,
  bottigliaDelVino,
  onModificaInfo,
}: {
  wines: Wine[];
  view: "grid" | "list";
  inVendita: Set<string>;
  prezzoNascosto: Set<string>;
  togglePrezzo: (id: string) => Promise<unknown>;
  // Esposizione nel profilo, non prezzo e non vendita: sono tre scelte
  // separate, e la scheda le tiene separate anche nei comandi.
  esposizioneCantina: Record<string, EsposizioneVino>;
  toggleCantinaPubblica: (id: string) => Promise<unknown>;
  // Era ristretto a `{ bottleId }`, che bastava a comporre il link al wizard.
  // Il comando di apertura ha bisogno della bottiglia intera — stato e annuncio
  // che la blocca — e restringere qui significava solo nasconderli.
  bottigliaDelVino: (w: Wine) => CellarBottle | undefined;
  /** WI-005B: apre «Completa le informazioni» per il gruppo (chiave). */
  onModificaInfo: (chiave: string) => void;
}) {
  const { bottiglieCantina, notePersonaliVino, authUser } = useVinea();
  // WI-008: scheda del catalogo scelta dall'utente. Con il catalogo spento e nessuna scelta non compare nulla.
  const catalogo = useSelezioniCatalogo(authUser?.userId ?? null);
  // WI-016: una sola domanda per tutto l'elenco; spenta per difetto.
  const stimaDisponibile = useStimaDisponibile(authUser?.userId ? catalogo.client : null);
  if (list.length === 0) {
    return (
      <div className="rounded-2xl border border-dashed border-border bg-card p-10 text-center text-sm text-muted-foreground">
        Nessuna bottiglia in questo filtro.
      </div>
    );
  }
  return (
    <div
      className={
        view === "grid"
          ? "grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-4"
          : "grid gap-3 md:grid-cols-2"
      }
    >
      {list.map((w) => {
        const slug = chiaveCantina(w);
        const venduta = inVendita.has(slug);
        const delGruppo = bottiglieCantina.filter((b) => b.wineVintageId === slug);
        const riepilogo = riepilogoGruppo(delGruppo, slug);
        const libere = unitaVendibiliDelGruppo(delGruppo, slug).length;
        const esposta = esposizioneCantina[slug] ?? "nessuna";
        const bottiglia = bottigliaDelVino(w);
        const haNota = Boolean(w.wineSlug && notePersonaliVino[w.wineSlug]);
        return (
          <div key={w.id} id={ancoraGruppo(slug)} tabIndex={-1} className="scroll-mt-24 space-y-2 outline-none">
            {/* Lo stato viene dalla stessa bottiglia che i comandi qui sotto
                usano, e non da un aggregato sulle bottiglie di quel vino: se
                il badge dicesse «Aperta» guardando una bottiglia e il pulsante
                accanto dicesse «Apri questa bottiglia» guardandone un'altra, la
                scheda si contraddirebbe da sola. */}
            <WineCard
              wine={w}
              variant={view === "list" ? "list" : "grid"}
              showSaleBadge
              hidePriceIfPrivate
              statoBottiglia={bottiglia?.stato}
            />
            {/* VP-C: la scheda è un gruppo (vino + formato), le bottiglie restano
                righe. Il conteggio è di righe reali, mai un numero scritto. */}
            <RiepilogoGruppoCantina
              riepilogo={riepilogo}
              formato={w.formato}
              libere={libere}
            />
            {/* WI-003: stesso modello della scheda annuncio, in forma compatta.
                Legge i metadati dal WineMetaProvider già montato su questa
                pagina e la finestra personale dell'utente. */}
            <WineIntelligenceCard
              wine={w}
              wineId={chiaveVino(w)}
              conNotePersonali
              compatta
              schedaHref={w.detailHref}
            />
            {catalogo.client && w.wineSlug ? (
              <SelezioneCatalogoVino
                client={catalogo.client}
                wineSlug={w.wineSlug}
                produttore={w.produttore}
                nome={w.nome}
                disponibile={catalogo.stato.disponibile}
                scelta={catalogo.stato.scelte[w.wineSlug] ?? null}
                onCambio={(codice) => catalogo.cambia(w.wineSlug as string, codice)}
              />
            ) : null}
            {catalogo.client && w.wineSlug && catalogo.proposteAttive ? (
              <PropostaCatalogoVino
                client={catalogo.client}
                wineSlug={w.wineSlug}
                vino={{
                  produttore: w.produttore,
                  nome: w.nome,
                  annata: w.annata || null,
                  regione: w.regione,
                  denominazione: w.denominazione,
                  tipo: w.tipo,
                  formato: w.formato,
                }}
              />
            ) : null}
            {w.wineSlug ? (
              <VinoCollegato client={catalogo.client} wineSlug={w.wineSlug} disponibile={catalogo.stato.disponibile} />
            ) : null}
            {w.wineSlug ? (
              <StimaPrezzoVino
                client={catalogo.client}
                disponibile={stimaDisponibile}
                wineSlug={w.wineSlug}
                formato={w.formato}
              />
            ) : null}
            <div className="flex flex-wrap gap-2">
              {/* Nel mock questo era un interruttore su un insieme in memoria.
                  Mettere in vendita significa creare un annuncio: è il lavoro
                  del wizard, e ci si arriva con la bottiglia già scelta. Chi è
                  già in vendita ha un annuncio da aprire. */}
              <Link
                href={
                  venduta && libere === 0
                    ? `/annuncio/${w.id}`
                    : `/vendi?mode=sell${bottiglia ? `&bottiglia=${bottiglia.bottleId}` : ""}`
                }
                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                  venduta ? "border-bordeaux bg-bordeaux text-crema" : "border-border bg-card"
                }`}
              >
                <Tag className="h-3 w-3" />{" "}
                {venduta && libere === 0
                  ? "In vendita"
                  : venduta
                    ? "Vendine altre"
                    : "Metti in vendita"}
              </Link>
              <button
                onClick={() => void togglePrezzo(slug)}
                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                  prezzoNascosto.has(slug)
                    ? "border-antracite bg-antracite text-crema"
                    : "border-border bg-card"
                }`}
              >
                {prezzoNascosto.has(slug) ? (
                  <EyeOff className="h-3 w-3" />
                ) : (
                  <Eye className="h-3 w-3" />
                )}
                {prezzoNascosto.has(slug) ? "Prezzo riservato" : "Prezzo visibile"}
              </button>
              {/* Il solo posto da cui una bottiglia entra nella Cantina
                  pubblica del profilo, ed esce. Il testo dice dove finisce —
                  «nel mio profilo» — perché è quella la conseguenza visibile
                  per gli altri, e non il nome della colonna.

                  Tre stati e non due: la scheda è un vino, la visibilità è di
                  ogni bottiglia, e con più unità dello stesso vino lo stato
                  misto esiste davvero. `aria-pressed="mixed"` è il valore che
                  ARIA 1.2 prevede per dirlo; il titolo dice dove porta il
                  tocco, perché da misto porta a «tutte» e non a «nessuna». */}
              <button
                onClick={() => void toggleCantinaPubblica(slug)}
                aria-pressed={
                  esposta === "tutte" ? "true" : esposta === "alcune" ? "mixed" : "false"
                }
                title={
                  esposta === "alcune"
                    ? "Alcune tue bottiglie di questo vino sono nel profilo: mostrale tutte."
                    : undefined
                }
                data-testid="toggle-cantina-pubblica"
                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                  esposta === "tutte"
                    ? "border-salvia bg-salvia text-crema"
                    : esposta === "alcune"
                      ? "border-salvia bg-card text-salvia-scuro"
                      : "border-border bg-card"
                }`}
              >
                <UserRound className="h-3 w-3" aria-hidden />
                {esposta === "tutte"
                  ? "Visibile nel profilo"
                  : esposta === "alcune"
                    ? "Alcune bottiglie nel profilo"
                    : "Mostra nel mio profilo"}
              </button>
              {/* WI-005B: le informazioni che solo il proprietario conosce (abbinamenti
                  provati, servizio, annata o regione dichiarate). Private e non
                  certificate: il pulsante lo dice anche nel dialogo. */}
              {w.wineSlug ? (
              <button
                type="button"
                onClick={() => onModificaInfo(slug)}
                data-testid="cantina-completa-info"
                data-chiave={slug}
                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-bordeaux/40 ${
                  haNota ? "border-oro bg-oro/15" : "border-border bg-card"
                }`}
              >
                <Pencil className="h-3 w-3" aria-hidden />
                {haNota ? "Modifica le mie informazioni" : "Completa le informazioni"}
              </button>
              ) : null}
              {/* Da qui si apre una bottiglia, e da qui si torna a rileggere la
                  degustazione di una già aperta. Il comando esisteva solo sulla
                  scheda dell'annuncio, cioè nel posto dove si va per vendere e
                  non per bere. */}
              {bottiglia ? (
                <AperturaBottiglia bottiglia={bottiglia} nomeVino={w.nome} variante="compatto" />
              ) : null}
              {bottiglia && catalogo.client && catalogo.verificheAttive ? (
                <RichiestaVerificaBottiglia
                  client={catalogo.client}
                  bottleUnitId={bottiglia.bottleId}
                  produttore={w.produttore}
                  annata={w.annata || null}
                />
              ) : null}
            </div>
            {delGruppo.length > 1 ? (
              <DettaglioGruppo bottiglie={delGruppo} nomeVino={w.nome} />
            ) : null}
          </div>
        );
      })}
      {/* indipendente dagli interruttori delle verifiche: un consenso si deve poter ritirare sempre */}
      {catalogo.client && authUser ? (
        <div className="col-span-full">
          <ConsensiVerifica client={catalogo.client} />
        </div>
      ) : null}
      {catalogo.client && authUser ? (
        <div className="col-span-full">
          <ProposteInviate client={catalogo.client} utenteId={authUser.userId} />
        </div>
      ) : null}
    </div>
  );
}

function ConfiguratorDialog() {
  const { creaAmbiente } = useVinea();
  const [open, setOpen] = useState(false);
  const {
    name,
    setName,
    shape,
    setShape,
    theme,
    setTheme,
    rows,
    setRows,
    cols,
    setCols,
    capacitaStimata,
    inCorso,
    salva,
  } = useEnvironmentConfigurator({ creaAmbiente });

  const salvaEChiudi = async () => {
    const esito = await salva();
    if (esito.ok) setOpen(false);
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          <Layers className="h-3.5 w-3.5" /> Configura cantina
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle className="font-serif text-2xl">Configura la cantina</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div>
            <Label>Nome ambiente</Label>
            <Input value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div>
            <Label className="mb-1 block">Forma</Label>
            <div className="grid grid-cols-2 gap-2 md:grid-cols-3">
              {(Object.keys(SHAPE_LABELS) as EnvShape[]).map((k) => (
                <button
                  key={k}
                  onClick={() => setShape(k)}
                  className={`rounded-xl border p-3 text-left text-xs ${shape === k ? "border-bordeaux bg-bordeaux/5" : "border-border"}`}
                >
                  <p className="font-semibold">{SHAPE_LABELS[k]}</p>
                </button>
              ))}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label className="flex items-center gap-1">
                <Ruler className="h-3 w-3" /> Ripiani
              </Label>
              <Input
                type="number"
                value={rows}
                onChange={(e) => setRows(Math.max(1, Number(e.target.value)))}
              />
            </div>
            <div>
              <Label className="flex items-center gap-1">
                <Ruler className="h-3 w-3" /> Colonne
              </Label>
              <Input
                type="number"
                value={cols}
                onChange={(e) => setCols(Math.max(1, Number(e.target.value)))}
              />
            </div>
          </div>
          <div>
            <Label className="mb-1 block">Preset estetico</Label>
            <div className="flex flex-wrap gap-2">
              {(Object.keys(THEME_LABELS) as EnvTheme[]).map((k) => (
                <button
                  key={k}
                  onClick={() => setTheme(k)}
                  className={`rounded-full border px-3 py-1 text-xs ${theme === k ? "border-bordeaux bg-bordeaux text-crema" : "border-border"}`}
                >
                  {THEME_LABELS[k]}
                </button>
              ))}
            </div>
          </div>
          <p className="rounded-lg bg-secondary/50 p-2 text-[11px] text-muted-foreground">
            Capacità stimata: <b>{capacitaStimata}</b> posti. Le posizioni delle bottiglie esistenti
            non vengono modificate.
          </p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            Annulla
          </Button>
          <Button
            className="bg-bordeaux hover:bg-bordeaux/90"
            disabled={inCorso}
            onClick={salvaEChiudi}
          >
            Crea ambiente
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
