"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Check,
  ArrowRight,
  ArrowLeft,
  Loader2,
  Sparkles,
  Archive,
  Eye,
  Tag,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { VinoCollegato } from "@/components/vinea/VinoCollegato";
import { SchedaSceltaNota } from "@/components/vinea/SchedaSceltaNota";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Progress } from "@/components/ui/progress";
import { useVinea, formatEUR } from "@/lib/vinea-store";
import {
  FORMATI,
  MAX_BOTTIGLIE_PER_AGGIUNTA,
  chiaveCantina,
  etichettaBottiglie,
  unitaVendibiliDelGruppo,
} from "@/lib/cantina/gruppo";
import { PARAMETRO_NEXT } from "@/lib/auth/ritorno-auth";
import { codaRitornoVendi } from "@/lib/vendi/ritorno-vendi";
import { useSellWizard, type Modalita } from "@/hooks/useSellWizard";
import { confidenzaPercento } from "@/lib/phase10/catalogazione";
import { AiTransparencyLabel } from "@/components/vinea/AiTransparencyLabel";
import { FotoGriglia } from "@/components/vinea/FotoGriglia";
import { MAX_FOTO } from "@/lib/annunci/foto-modifica";
import { FotoEtichettaPanel } from "./foto-etichetta-panel";
import { RicercaManuale } from "./ricerca-manuale";
import { RicercaCaratteristiche } from "./ricerca-caratteristiche";
import { LookupCodiceBarre } from "@/components/vinea/LookupCodiceBarre";
import { BetaActionNotice } from "@/components/vinea/BetaActionNotice";
import { BottleSelector } from "@/app/vendi/bottle-selector";
import { CAMPO_ID, Field } from "@/app/vendi/field";
import { CampiProvenienza } from "@/app/vendi/provenienza";
import { ProvenienzaMancante } from "@/app/vendi/provenienza-mancante";
import { SmartSellPricePanel } from "@/components/vinea/SmartSellPricePanel";
import { StimaPrezzoVino, useStimaDisponibile } from "@/components/vinea/StimaPrezzoVino";
import { chiaveVino } from "@/lib/price-intelligence/insights";
import {
  ammetteFotoConfezione,
  CONFEZIONI_ORIGINALI,
  DESCRIZIONE_HANDOFF,
  DISCLAIMER_IMBALLAGGIO,
  ETICHETTA_CONFEZIONE_ORIGINALE,
  ETICHETTA_HANDOFF,
  HANDOFF_CONSIGLIATO,
  HANDOFF_VENDITORE,
  MAX_FOTO_CONFEZIONE,
  NOTA_CONFEZIONE_PRODOTTO,
} from "@/lib/vendi/logistica-annuncio";
import { AI_UI } from "@/config/features";
import { IndirizzoRitiroVenditore } from "@/components/vinea/indirizzi/IndirizzoRitiroVenditore";

/**
 * /vendi portata da frontend/src/routes/vendi.tsx.
 *
 * Le differenze rispetto all'originale sono tutte dichiarate nel rapporto di
 * fase; le tre visibili qui:
 *
 * - il pannello "Assistente AI" del passo Identificazione è rientrato con la
 *   Fase 10c: chiama `ai-catalogo` tramite `AiService` invece del backend
 *   FastAPI, e manda il solo `hint` come faceva il legacy;
 * - il passo Foto carica davvero su Supabase Storage invece di mostrare un
 *   toast di demo;
 * - "Bottiglie in vendita" (VP-C): un annuncio offre una o più bottiglie
 *   identiche dello stesso gruppo, scelte fra quelle libere; aggiungendo in
 *   Cantina si indicano formato e quantità, e nascono N bottiglie distinte.
 *
 * L'accesso non è più deciso dal demo-switcher `ruolo` ma dalla sessione reale
 * Supabase: da questa fase il wizard scrive, e scrivere richiede un utente
 * vero, non un ruolo scelto da un menu.
 */
export default function VendiPageClient() {
  // Un wizard per bottiglia. Dal selettore della Cantina (`/vendi?mode=sell` →
  // `&bottiglia=…`) la rotta è la stessa e senza `key` il componente non si
  // rimonterebbe: passo, dati, foto, bozza e riuso resterebbero quelli di prima
  // («Passo 0 di 7», VPM-018-E2E-CRIT-01).
  const bottiglia = useSearchParams().get("bottiglia");
  return <WizardVendi key={bottiglia ?? "nuova"} />;
}

function WizardVendi() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { authUser, authLoading, bottiglieCantina, viniCantina, cantinaLoading, ricaricaCantina } =
    useVinea();
  const initialMode: Modalita = searchParams.get("mode") === "sell" ? "vendita" : "privata";
  // Bottiglia già in cantina, scelta dal pulsante "Metti in vendita" (6c-2).
  const bottleUnitId = searchParams.get("bottiglia");

  const bottiglia = bottleUnitId
    ? bottiglieCantina.find((b) => b.bottleId === bottleUnitId)
    : undefined;
  const vinoBottiglia = bottiglia
    ? viniCantina.find((w) => chiaveCantina(w) === bottiglia.wineVintageId)
    : undefined;
  // WI-EXECUTION-11: una bottiglia della Cantina senza Paese o Regione non si vende finché non li ha.
  const daCantinaSenzaProvenienza = Boolean(vinoBottiglia) && (!vinoBottiglia!.regione || !vinoBottiglia!.paese);
  // Le bottiglie libere dello stesso vino e formato, quella scelta per prima.
  const unitaVendibili = bottiglia
    ? unitaVendibiliDelGruppo(bottiglieCantina, bottiglia.wineVintageId, bottiglia.bottleId).map(
        (b) => b.bottleId,
      )
    : [];

  const {
    modalita,
    setModalita,
    step,
    steps,
    primoPasso,
    passiVisibili,
    numeroPasso,
    daCantina,
    progress,
    next,
    prev,
    isVendita,
    d,
    set,
    maxInVendita,
    geografia,
    riprovaGeografia,
    selezione,
    regioniDelPaeseScelto,
    scegliPaese,
    scegliRegione,
    impostaRegioneDichiarata,
    validitaGeografica,
    regioneValida,
    suIdentificazione,
    impostaPrezzo,
    smartPrice,
    smartPriceInCorso,
    usaPrezzoSuggerito,
    foto,
    fotoInCorso,
    caricaFoto,
    rimuoviFoto,
    confezioneOriginaleTipo,
    impostaConfezioneOriginaleTipo,
    fotoConfezione,
    fotoConfezioneInCorso,
    caricaFotoConfezione,
    rimuoviFotoConfezione,
    handoffVenditore,
    impostaHandoffVenditore,
    logisticaDichiarata,
    riusoInCorso,
    fotoCantinaDisponibili,
    usaFotoCantina,
    prezzoPrecedente,
    prezzoPrecedenteDaConfermare,
    prezzoConfermato,
    setPrezzoConfermato,
    inviando,
    pubblica,
    salvaBozza,
    aiHint,
    setAiHint,
    aiSuggerimento,
    aiInCorso,
    aiErrore,
    aiBloccata,
    sorgenteEtichetta,
    applicaEtichetta,
    applicaRicercaManuale,
    cercaCaratteristiche,
    dizionarioVitigni,
    portaCodici,
    applicaCodiceBarre,
    schedaScelta,
    schedaPersa,
    condizioneDichiarata,
    dichiaraCondizione,
    supabase,
    assistenzaAiEtichetta,
    proposteAttive,
    consensoCatalogo,
    setConsensoCatalogo,
    chiediSuggerimento,
    applicaSuggerimento,
  } = useSellWizard({
    initialMode,
    autenticato: Boolean(authUser),
    onNavigate: (path) => router.push(path),
    bottleUnitId,
    identitaVino: vinoBottiglia
      ? { wineKey: chiaveVino(vinoBottiglia), formato: vinoBottiglia.formato }
      : null,
    onCantinaCambiata: ricaricaCantina,
    unitaVendibili,
    provenienzaCompleta: !daCantinaSenzaProvenienza,
  });
  // la lettura dei riferimenti di mercato è spenta per difetto e si chiede con un gesto: qui solo il sì della porta
  const stimaDisponibile = useStimaDisponibile(authUser ? supabase : null);

  if (authLoading) {
    return (
      // `key`: non deve diventare il nodo della pagina che arriva dopo, o risulterebbe spostata.
      <div key="attesa" className="mx-auto max-w-lg py-16 text-center text-sm text-muted-foreground">
        <Loader2 className="mx-auto h-6 w-6 animate-spin text-bordeaux" />
        <p className="mt-3">Caricamento…</p>
      </div>
    );
  }

  // Senza sessione reale non c'è niente da catalogare né da vendere: il
  // venditore di un annuncio è sempre auth.uid(), mai un ruolo di demo.
  if (!authUser) {
    return (
      <div className="mx-auto max-w-lg space-y-4 rounded-3xl border border-border bg-card p-6 text-center md:p-10">
        <div className="mx-auto grid h-16 w-16 place-items-center rounded-full bg-bordeaux/10">
          <Tag className="h-8 w-8 text-bordeaux" />
        </div>
        <h1 className="font-serif text-2xl md:text-3xl">Accedi per catalogare o vendere</h1>
        <p className="text-sm text-muted-foreground">
          Serve un account per usare il wizard di vendita e la tua cantina.
        </p>
        <Button asChild className="bg-bordeaux hover:bg-bordeaux/90">
          {/*
            Con `?next=`: il wizard di vendita è il motivo per cui l'utente sta
            creando l'account, e farglielo ritrovare dopo la registrazione vale
            più che riportarlo alla Home.
          */}
          <Link href={`/registrati?${PARAMETRO_NEXT}=%2Fvendi${encodeURIComponent(codaRitornoVendi(searchParams))}`}>
            Crea un account
          </Link>
        </Button>
      </div>
    );
  }

  if (initialMode === "vendita" && !bottleUnitId) {
    if (cantinaLoading) {
      return (
        <div key="attesa" className="mx-auto max-w-lg py-16 text-center text-sm text-muted-foreground">
          <Loader2 className="mx-auto h-6 w-6 animate-spin text-bordeaux" />
          <p className="mt-3">Carico la Cantina…</p>
        </div>
      );
    }
    return <BottleSelector bottiglie={bottiglieCantina} vini={viniCantina} />;
  }

  // Bottiglia richiesta ma cantina non ancora letta: si aspetta invece di
  // mostrare "non è tua" a chi la possiede davvero.
  if (daCantina && cantinaLoading) {
    return (
      <div key="attesa" className="mx-auto max-w-lg py-16 text-center text-sm text-muted-foreground">
        <Loader2 className="mx-auto h-6 w-6 animate-spin text-bordeaux" />
        <p className="mt-3">Carico la bottiglia…</p>
      </div>
    );
  }

  // Id inventato, bottiglia di un altro, o unità cancellata. Il database la
  // rifiuterebbe comunque (`listing_crea_da_bottiglia` verifica la proprietà),
  // ma dirlo qui
  // evita di far compilare sei passi per poi negare alla fine.
  if (daCantina && !bottiglia) {
    return (
      <div className="mx-auto max-w-lg space-y-4 rounded-3xl border border-border bg-card p-6 text-center md:p-10">
        <div className="mx-auto grid h-16 w-16 place-items-center rounded-full bg-bordeaux/10">
          <Archive className="h-8 w-8 text-bordeaux" />
        </div>
        <h1 className="font-serif text-2xl md:text-3xl">Bottiglia non trovata</h1>
        <p className="text-sm text-muted-foreground">
          Questa bottiglia non è nella tua cantina. Scegline una dalla tua cantina, oppure
          aggiungine prima una nuova.
        </p>
        <div className="flex flex-wrap justify-center gap-2">
          <Button asChild className="bg-bordeaux hover:bg-bordeaux/90">
            <Link href="/cantina">Vai alla cantina</Link>
          </Button>
          <Button asChild variant="outline">
            <Link href="/vendi?mode=catalog">Aggiungi una bottiglia</Link>
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="relative mx-auto max-w-2xl space-y-6">
      {isVendita && daCantinaSenzaProvenienza && vinoBottiglia?.wineSlug ? (
        <ProvenienzaMancante wineSlug={vinoBottiglia.wineSlug} onSalvata={ricaricaCantina} />
      ) : null}
      <div>
        <h1 className="font-serif text-3xl md:text-4xl">
          {isVendita ? "Vendi la tua bottiglia" : "Aggiungi una bottiglia"}
        </h1>
        <p className="text-muted-foreground">
          {isVendita
            ? `Percorso guidato in ${passiVisibili} passi per pubblicare nel marketplace.`
            : `Catalogazione guidata: ${passiVisibili} passi, nessun obbligo di prezzo.`}
        </p>
      </div>

      <div>
        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <span>
            Passo {numeroPasso} di {passiVisibili}
          </span>
          <span>{steps[step]}</span>
        </div>
        <Progress value={progress} className="mt-2 h-2" />
      </div>

      <div className="rounded-2xl border border-border bg-card/95 p-6 backdrop-blur">
        {step === 0 && (
          <div className="space-y-4">
            <h2 className="font-serif text-2xl">Come vuoi usare questa bottiglia?</h2>
            <p className="text-sm text-muted-foreground">
              Puoi cambiare idea in qualsiasi momento.
            </p>
            <div className="grid gap-3">
              <ModeCard
                active={modalita === "privata"}
                onClick={() => setModalita("privata")}
                icon={Archive}
                titolo="Aggiungi alla cantina privata"
                sottotitolo="Solo tu la vedi. Nessun prezzo obbligatorio."
              />
              <ModeCard
                active={modalita === "pubblica"}
                onClick={() => setModalita("pubblica")}
                icon={Eye}
                titolo="Mostra nella cantina pubblica"
                sottotitolo="Appare sul tuo profilo, senza essere in vendita."
              />
              <ModeCard
                active={modalita === "vendita"}
                onClick={() => setModalita("vendita")}
                icon={Tag}
                titolo="Pubblica in vendita"
                sottotitolo="Attivi prezzo, spedizione e proposte."
              />
            </div>
          </div>
        )}

        {step === 1 && (
          <div className="space-y-5">
            <h2 className="font-serif text-2xl">Fotografie</h2>
            <p className="text-sm text-muted-foreground">
              Consigliate: fronte, retro, capsula, livello, fondo, confezione ed eventuali difetti.
            </p>

            {/*
              Una bottiglia che arriva dalla Cantina le fotografie le ha già.
              Dirlo qui evita la domanda che questo passo poneva prima senza
              volerlo — «le devo ricaricare tutte?» — a cui la risposta era sì,
              e chi non lo faceva pubblicava un annuncio senza immagini.
            */}
            {daCantina && riusoInCorso ? (
              <p className="text-sm text-muted-foreground">
                Recupero le fotografie che hai già scattato per questa bottiglia…
              </p>
            ) : null}

            {daCantina && fotoCantinaDisponibili > 0 ? (
              <div className="space-y-2">
                <p className="text-sm text-muted-foreground">Le foto riutilizzate avranno una copia pubblica.</p>
                <Button type="button" variant="outline" disabled={riusoInCorso || fotoInCorso || foto.length >= MAX_FOTO}
                  onClick={() => void usaFotoCantina()}>
                  Usa le foto della Cantina
                </Button>
              </div>
            ) : null}

            <FotoGriglia
              foto={foto}
              inCorso={fotoInCorso || riusoInCorso}
              onCarica={caricaFoto}
              onRimuovi={rimuoviFoto}
            />
          </div>
        )}

        {/*
          Identificazione, versione "bottiglia già in cantina".

          I cinque campi liberi spariscono e restano in sola lettura: descrivono
          il vino, che per un'unità esistente è già deciso e vive in `wines`,
          catalogo condiviso già collegato all'unità. Renderli modificabili
          suggerirebbe di poter correggere il vino da qui — la stessa ragione
          per cui in 6b `aggiorna` non li contiene.
        */}
        {step === 2 && daCantina && (
          <div className="space-y-4">
            <h2 className="font-serif text-2xl">Identificazione</h2>
            <p className="text-sm text-muted-foreground">
              Questa bottiglia è già nella tua cantina: il vino lo conosciamo.
            </p>

            <div className="flex items-start gap-4 rounded-2xl border border-oro/40 bg-oro/10 p-4">
              {vinoBottiglia && (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img
                  src={vinoBottiglia.immagini[0]}
                  alt=""
                  className="h-24 w-20 shrink-0 rounded-lg object-cover"
                />
              )}
              <div className="min-w-0 flex-1">
                <p className="text-xs uppercase tracking-wide text-salvia">
                  {vinoBottiglia?.produttore}
                </p>
                <p className="font-serif text-xl font-semibold">
                  {vinoBottiglia?.nome} {vinoBottiglia?.annata}
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {[vinoBottiglia?.regione, vinoBottiglia?.denominazione, vinoBottiglia?.tipo]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
                <p className="mt-2 text-[11px] text-muted-foreground">
                  Il vino non si modifica da qui: appartiene al catalogo condiviso.
                </p>
              </div>
            </div>
            {/* WI-020: l'identità verificata che l'annuncio erediterà; senza un collegamento rivisto non compare nulla */}
            {vinoBottiglia?.wineSlug ? (
              <VinoCollegato client={supabase} wineSlug={vinoBottiglia.wineSlug} automatico />
            ) : null}

            <Button asChild variant="outline" size="sm">
              <Link href="/cantina">Cambia bottiglia</Link>
            </Button>
          </div>
        )}

        {step === 2 && !daCantina && (
          <div className="space-y-4">
            <h2 className="font-serif text-2xl">Identificazione</h2>
            <p className="text-sm text-muted-foreground">
              Compila i campi che descrivono la bottiglia. Puoi modificare manualmente ogni campo.
            </p>

            {portaCodici ? (
              <LookupCodiceBarre
                porta={portaCodici}
                onScelto={(candidato) => applicaCodiceBarre(candidato)}
                onManuale={() => document.getElementById(CAMPO_ID.produttore)?.focus()}
                onOcr={() => document.getElementById("foto-etichetta-sezione")?.scrollIntoView({ block: "center" })}
              />
            ) : null}

            <div id="foto-etichetta-sezione">
            <FotoEtichettaPanel
              sorgente={sorgenteEtichetta}
              applica={applicaEtichetta}
              ai={assistenzaAiEtichetta}
              conservaFoto={caricaFoto}
            />
            </div>

            {AI_UI.catalogazione && (
              <div
                className="rounded-2xl border border-bordeaux/20 bg-gradient-to-br from-bordeaux/5 via-oro/10 to-transparent p-4"
                data-testid="ai-listing-panel"
              >
              <div className="flex items-center gap-2">
                <span className="grid h-9 w-9 place-items-center rounded-full bg-bordeaux text-crema">
                  <Sparkles className="h-4 w-4 text-oro" />
                </span>
                <div className="min-w-0">
                  <p className="font-serif text-base leading-tight">
                    Assistente <span className="gold-shimmer">AI</span>
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    Descrivi la bottiglia o incolla il testo dell&apos;etichetta
                  </p>
                  <AiTransparencyLabel superficie="catalogazione" />
                </div>
              </div>
              <textarea
                value={aiHint}
                onChange={(e) => setAiHint(e.target.value)}
                data-testid="ai-listing-hint-input"
                rows={2}
                // Stesso tetto del legacy e della function: `hint` ≤ 500
                // caratteri (`backend/ai_routes.py:229`).
                maxLength={500}
                placeholder="Es. 'Antinori Tignanello 2019, Toscana IGT, capsula intatta'"
                className="mt-3 w-full resize-y rounded-xl border border-border bg-card px-3 py-2 text-sm outline-none focus:border-bordeaux focus:ring-2 focus:ring-bordeaux/30"
              />
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  data-testid="ai-listing-ask-btn"
                  onClick={() => void chiediSuggerimento()}
                  disabled={aiInCorso || !aiHint.trim()}
                  className="rounded-full bg-bordeaux hover:bg-bordeaux/90"
                >
                  {aiInCorso ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" /> Analisi…
                    </>
                  ) : (
                    <>
                      <Sparkles className="h-3.5 w-3.5" /> Suggerisci con l&apos;AI
                    </>
                  )}
                </Button>
                {aiSuggerimento && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    data-testid="ai-listing-apply-btn"
                    onClick={applicaSuggerimento}
                  >
                    Applica ai campi
                  </Button>
                )}
                {aiSuggerimento && (
                  <span
                    className="text-[11px] text-muted-foreground"
                    data-testid="ai-listing-confidence"
                  >
                    Confidence: {confidenzaPercento(aiSuggerimento.confidence)}%
                  </span>
                )}
              </div>
              {aiErrore && (
                <p
                  className="mt-2 rounded-xl bg-destructive/10 px-3 py-2 text-xs text-destructive"
                  data-testid="ai-listing-error"
                >
                  {aiErrore}
                </p>
              )}
              {aiBloccata && <BetaActionNotice tipo="ia" className="mt-3" />}
              {aiSuggerimento && (
                <div
                  className="mt-3 grid gap-2 rounded-xl border border-border bg-card p-3 text-xs md:grid-cols-2"
                  data-testid="ai-listing-preview"
                >
                  <p>
                    <b>Produttore:</b> {aiSuggerimento.produttore || "—"}
                  </p>
                  <p>
                    <b>Nome:</b> {aiSuggerimento.nome || "—"}
                  </p>
                  <p>
                    <b>Annata:</b> {aiSuggerimento.annata ?? "—"}
                  </p>
                  <p>
                    <b>Regione:</b> {aiSuggerimento.regione || "—"}
                  </p>
                  <p>
                    <b>Tipologia:</b> {aiSuggerimento.tipologia || "—"}
                  </p>
                  <p>
                    <b>Denominazione:</b> {aiSuggerimento.denominazione || "—"}
                  </p>
                  {aiSuggerimento.noteDegustazione && (
                    <p className="md:col-span-2">
                      <b>Note:</b> {aiSuggerimento.noteDegustazione}
                    </p>
                  )}
                </div>
              )}
              </div>
            )}

            <RicercaManuale
              sorgente={sorgenteEtichetta}
              valori={{ produttore: d.produttore, nome: d.nome, annata: d.annata, formato: d.formato }}
              applica={applicaRicercaManuale}
            />

            {cercaCaratteristiche ? (
              <RicercaCaratteristiche cerca={cercaCaratteristiche} applica={applicaRicercaManuale} dizionario={dizionarioVitigni ?? undefined} />
            ) : null}

            {schedaScelta ? <SchedaSceltaNota scheda={schedaScelta} proposta={proposteAttive} /> : null}
            {!schedaScelta && schedaPersa ? <SchedaSceltaNota scheda={schedaPersa} decaduta /> : null}

            <div className="grid gap-3 md:grid-cols-2">
              <Field label="Produttore" htmlFor={CAMPO_ID.produttore}>
                <Input
                  id={CAMPO_ID.produttore}
                  value={d.produttore}
                  onChange={(e) => set("produttore")(e.target.value)}
                  placeholder="Es. Antinori"
                />
              </Field>
              <Field label="Nome / Etichetta" htmlFor={CAMPO_ID.nome}>
                <Input
                  id={CAMPO_ID.nome}
                  value={d.nome}
                  onChange={(e) => set("nome")(e.target.value)}
                  placeholder="Es. Tignanello"
                />
              </Field>
              <Field label="Annata" htmlFor={CAMPO_ID.annata}>
                <Input
                  id={CAMPO_ID.annata}
                  type="number"
                  value={d.annata}
                  onChange={(e) => set("annata")(e.target.value)}
                  placeholder="Es. 2019"
                />
              </Field>
              {/*
                WI-EXECUTION-09. Su desktop: Produttore | Nome, Annata | Paese, Tipologia | Regione
                vinicola (la Regione direttamente sotto il Paese, posizioni fissate nella griglia). Su
                mobile l'ordine è quello del documento: Paese e Regione restano adiacenti, poi Tipologia.
              */}
              <CampiProvenienza
                geografia={geografia}
                selezione={selezione}
                regioni={regioniDelPaeseScelto}
                validita={validitaGeografica}
                vendita={isVendita}
                onPaese={scegliPaese}
                onRegione={scegliRegione}
                onDichiarata={impostaRegioneDichiarata}
                onRiprova={riprovaGeografia}
              />
              <Field label="Tipologia" htmlFor={CAMPO_ID.tipologia} className="md:col-start-1 md:row-start-3">
                <Select value={d.tipo} onValueChange={set("tipo")}>
                  <SelectTrigger id={CAMPO_ID.tipologia}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {["Rosso", "Bianco", "Bollicine", "Rosato", "Dolce"].map((t) => (
                      <SelectItem key={t} value={t}>
                        {t}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              {!isVendita ? (
                <>
                  <Field label="Formato" htmlFor={CAMPO_ID.formato}>
                    <Select value={d.formato} onValueChange={set("formato")}>
                      <SelectTrigger id={CAMPO_ID.formato}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {FORMATI.map((f) => (
                          <SelectItem key={f} value={f}>
                            {f}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                  <Field label="Quante bottiglie" htmlFor={CAMPO_ID.quantita}>
                    <Input
                      id={CAMPO_ID.quantita}
                      type="number"
                      inputMode="numeric"
                      min={1}
                      max={MAX_BOTTIGLIE_PER_AGGIUNTA}
                      step={1}
                      value={d.quantita}
                      onChange={(e) => set("quantita")(e.target.value)}
                      aria-describedby="quantita-aiuto"
                    />
                    <p id="quantita-aiuto" className="text-[11px] text-muted-foreground">
                      Bottiglie identiche: stesso vino, annata e formato. Restano bottiglie
                      distinte, ognuna con la sua posizione e le sue note. Da 1 a{" "}
                      {MAX_BOTTIGLIE_PER_AGGIUNTA} per volta.
                    </p>
                  </Field>
                </>
              ) : null}
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="space-y-4">
            <h2 className="font-serif text-2xl">Condizioni</h2>
            <div className="grid grid-cols-3 gap-2">
              {["Perfetto", "Ottimo", "Buono"].map((c) => (
                <button
                  key={c}
                  type="button"
                  aria-pressed={d.condizione === c}
                  onClick={() => dichiaraCondizione(c)}
                  className={`rounded-xl border p-3 text-sm ${d.condizione === c ? "border-bordeaux bg-bordeaux/5" : "border-border"}`}
                >
                  <span className="block font-serif text-base">{c}</span>
                </button>
              ))}
            </div>
            <p className="text-xs text-muted-foreground" role="status" data-testid="condizione-dichiarata">
              {condizioneDichiarata
                ? "Hai scelto tu questa condizione: la dichiari per questa bottiglia."
                : "È la condizione proposta: sceglila, anche confermandola, per dichiararla tu."}
            </p>
          </div>
        )}

        {step === 4 && (
          <div className="space-y-4">
            <h2 className="font-serif text-2xl">Provenienza e conservazione</h2>
            <Field label="Come è stata conservata" htmlFor={CAMPO_ID.conservazione}>
              <Textarea
                id={CAMPO_ID.conservazione}
                value={d.conservazione}
                onChange={(e) => set("conservazione")(e.target.value)}
                placeholder="Cantina climatizzata a 14°C, umidità 70%, bottiglia sdraiata…"
              />
            </Field>
            <Field label="Racconta la sua storia (opzionale)" htmlFor={CAMPO_ID.storia}>
              <Textarea
                id={CAMPO_ID.storia}
                value={d.storia}
                onChange={(e) => set("storia")(e.target.value)}
                placeholder="Regalata da mio nonno, dalla verticale di famiglia…"
              />
            </Field>
            {!isVendita ? (
              <div className="grid gap-3 md:grid-cols-2">
                <Field label="Prezzo di acquisto per bottiglia (€, opzionale)" htmlFor={CAMPO_ID.prezzoAcquisto}>
                  <Input
                    id={CAMPO_ID.prezzoAcquisto}
                    type="number"
                    min="0"
                    step="0.01"
                    value={d.prezzoAcquisto}
                    onChange={(e) => set("prezzoAcquisto")(e.target.value)}
                    placeholder="Quanto l'hai pagata"
                  />
                </Field>
                <Field label="Data di acquisto (opzionale)" htmlFor={CAMPO_ID.dataAcquisto}>
                  <Input
                    id={CAMPO_ID.dataAcquisto}
                    type="date"
                    value={d.dataAcquisto}
                    onChange={(e) => set("dataAcquisto")(e.target.value)}
                  />
                </Field>
                <p className="text-[11px] text-muted-foreground md:col-span-2">
                  Servono solo a calcolare la performance della tua cantina. Se non li ricordi,
                  lasciali vuoti: Vinea non inventa il costo e puoi continuare lo stesso.
                </p>
              </div>
            ) : null}
          </div>
        )}

        {isVendita && step === 5 && (
          <div className="space-y-4">
            <h2 className="font-serif text-2xl">Prezzo</h2>
            <SmartSellPricePanel
              suggerimento={smartPrice}
              inCorso={smartPriceInCorso}
              onUsaPrezzo={usaPrezzoSuggerito}
            />
            {/* WI-EXECUTION-15: i riferimenti di mercato sono una lettura per chi decide, mai un prezzo imposto: il campo prezzo
                resta quello scelto dal venditore e nessun gesto qui lo modifica. */}
            {vinoBottiglia?.wineSlug ? (
              <StimaPrezzoVino
                client={supabase}
                disponibile={stimaDisponibile}
                wineSlug={vinoBottiglia.wineSlug}
                formato={vinoBottiglia.formato}
              />
            ) : null}
            {/*
              Il prezzo dell'annuncio precedente di questa bottiglia è già nel
              campo: chi rimette in vendita non lo ridigita. Ma non si pubblica
              finché non lo guarda — fra i due annunci può essere passato molto
              tempo, e un prezzo ereditato in silenzio è un prezzo che nessuno
              ha deciso.
            */}
            {prezzoPrecedenteDaConfermare && prezzoPrecedente !== null ? (
              <label className="flex items-start gap-2 rounded-xl border border-border bg-card p-3 text-sm">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={prezzoConfermato}
                  onChange={(e) => setPrezzoConfermato(e.target.checked)}
                />
                <span>
                  Il prezzo dell&apos;ultimo annuncio di questa bottiglia era{" "}
                  <b>{formatEUR(prezzoPrecedente / 100)}</b>, ed è quello che trovi qui sotto.
                  Confermo che è ancora corretto.
                </span>
              </label>
            ) : null}

            <div className="grid gap-3 md:grid-cols-2">
              <Field label="Prezzo per bottiglia (€)" htmlFor={CAMPO_ID.prezzo}>
                <Input
                  id={CAMPO_ID.prezzo}
                  type="number"
                  value={d.prezzo}
                  onChange={(e) => impostaPrezzo(e.target.value)}
                  placeholder="Inserisci il prezzo"
                />
              </Field>
              <Field label="Bottiglie in vendita" htmlFor={CAMPO_ID.disponibili}>
                <Input
                  id={CAMPO_ID.disponibili}
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={maxInVendita}
                  step={1}
                  value={d.disponibili}
                  onChange={(e) => set("disponibili")(e.target.value)}
                  disabled={maxInVendita <= 1}
                  aria-describedby="in-vendita-aiuto"
                />
                <p id="in-vendita-aiuto" className="text-[11px] text-muted-foreground">
                  {maxInVendita > 1
                    ? `Puoi offrire fino a ${maxInVendita} bottiglie identiche di questo gruppo nello stesso annuncio. Le altre restano in Cantina.`
                    : "In Cantina c'è una sola bottiglia libera di questo vino e formato."}{" "}
                  Per ora ogni acquisto è di una bottiglia alla volta.
                </p>
              </Field>
            </div>
          </div>
        )}

        {isVendita && step === 6 && (
          <div className="space-y-6">
            <h2 className="font-serif text-2xl">Consegna</h2>

            {/*
              Due domande distinte, e vale la pena dire perché non sono una
              sola. La prima riguarda il PRODOTTO: che cosa compra chi compra,
              cofanetto incluso o no. La seconda riguarda il TRASPORTO: come il
              pacco arriva al vettore. Un cofanetto originale non dice niente
              sul secondo, ed è l'equivoco che questo passo esiste per evitare.
            */}
            <section className="space-y-3">
              <div>
                <h3 className="font-serif text-lg">Come viene venduta la bottiglia?</h3>
                <p className="text-xs text-muted-foreground">{NOTA_CONFEZIONE_PRODOTTO}</p>
              </div>

              <div className="grid gap-2 sm:grid-cols-2">
                {CONFEZIONI_ORIGINALI.map((tipo) => (
                  <OpzioneLogistica
                    key={tipo}
                    active={confezioneOriginaleTipo === tipo}
                    onClick={() => impostaConfezioneOriginaleTipo(tipo)}
                    titolo={ETICHETTA_CONFEZIONE_ORIGINALE[tipo]}
                  />
                ))}
              </div>

              {/*
                Le fotografie compaiono solo quando una confezione c'è, e sono
                facoltative. Restano un array separato da quello della
                bottiglia: finiscono in `confezione_originale_foto`, non nella
                galleria.
              */}
              {ammetteFotoConfezione(confezioneOriginaleTipo) ? (
                <div className="space-y-2">
                  <p className="text-xs uppercase tracking-wide text-muted-foreground">
                    Fotografie della confezione (facoltative, fino a {MAX_FOTO_CONFEZIONE})
                  </p>
                  <FotoGriglia
                    foto={fotoConfezione}
                    inCorso={fotoConfezioneInCorso}
                    onCarica={caricaFotoConfezione}
                    onRimuovi={rimuoviFotoConfezione}
                    max={MAX_FOTO_CONFEZIONE}
                    descrizione="Fotografia della confezione originale"
                  />
                </div>
              ) : null}
            </section>

            <section className="space-y-3">
              <h3 className="font-serif text-lg">Come preferisci consegnare il pacco?</h3>

              <div className="grid gap-2">
                {HANDOFF_VENDITORE.map((modo) => (
                  <OpzioneLogistica
                    key={modo}
                    active={handoffVenditore === modo}
                    onClick={() => impostaHandoffVenditore(modo)}
                    titolo={ETICHETTA_HANDOFF[modo]}
                    sottotitolo={DESCRIZIONE_HANDOFF[modo]}
                    consigliato={modo === HANDOFF_CONSIGLIATO}
                  />
                ))}
              </div>
              {handoffVenditore === "ritiro_domicilio" ? <IndirizzoRitiroVenditore /> : null}
            </section>

            <p className="rounded-xl border border-border bg-secondary/50 p-3 text-xs text-muted-foreground">
              {DISCLAIMER_IMBALLAGGIO}
            </p>
          </div>
        )}

        {step === steps.length - 1 && (
          <div className="space-y-4">
            <h2 className="font-serif text-2xl">Anteprima</h2>
            <div className="space-y-2 rounded-xl bg-secondary p-4 text-sm">
              {/* Con una bottiglia già in cantina i campi liberi restano vuoti:
                  l'anteprima legge il vino dell'unità, che è ciò che finirà
                  davvero sull'annuncio. */}
              <p>
                <b>{(daCantina ? vinoBottiglia?.produttore : d.produttore) || "—"}</b>{" "}
                {daCantina ? vinoBottiglia?.nome : d.nome}{" "}
                {daCantina ? vinoBottiglia?.annata : d.annata}
              </p>
              <p>
                {(daCantina ? vinoBottiglia?.regione : d.regione) || "Regione non indicata"} •{" "}
                {daCantina ? vinoBottiglia?.tipo : d.tipo} • {d.condizione}
              </p>
              {isVendita ? (
                <>
                  <p className="font-serif text-2xl text-bordeaux">
                    {d.prezzo ? formatEUR(Number(d.prezzo)) : "—"}
                  </p>
                  <p className="text-xs text-muted-foreground" data-testid="anteprima-quantita">
                    {etichettaBottiglie(Number(d.disponibili) || 1)} ·{" "}
                    {vinoBottiglia?.formato ?? d.formato} · prezzo per bottiglia
                  </p>
                </>
              ) : (
                <>
                  <p className="text-xs text-muted-foreground" data-testid="anteprima-quantita">
                    {etichettaBottiglie(Number(d.quantita) || 1)} · {d.formato}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Modalità: {modalita === "privata" ? "cantina privata" : "cantina pubblica"} —
                    nessun prezzo pubblicato.
                  </p>
                </>
              )}
            </div>

            {proposteAttive && !isVendita && !daCantina ? (
              <label className="flex items-start gap-2 rounded-xl border border-border p-3 text-xs">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={consensoCatalogo}
                  onChange={(e) => setConsensoCatalogo(e.target.checked)}
                  data-testid="wizard-proposta-consenso"
                />
                <span>
                  Proponi anche questo vino al catalogo condiviso di Vinea: solo produttore, nome, annata, regione, tipo e
                  formato. Foto, note, prezzo di acquisto e quantità non vengono inviati; un curatore rivede la proposta.
                </span>
              </label>
            ) : null}

            {/*
              Il riepilogo della logistica è per il venditore, e include la
              consegna anche se quella scelta non sarà pubblica: non essere
              visibile a chi compra non vuol dire non doverla poter rileggere
              prima di pubblicare.
            */}
            {isVendita ? (
              <div className="space-y-1 rounded-xl border border-border p-4 text-sm">
                <p className="text-xs uppercase tracking-wide text-muted-foreground">Consegna</p>
                <p>
                  Confezione:{" "}
                  {confezioneOriginaleTipo
                    ? ETICHETTA_CONFEZIONE_ORIGINALE[confezioneOriginaleTipo]
                    : "—"}
                  {fotoConfezione.length > 0
                    ? ` — ${fotoConfezione.length} ${fotoConfezione.length === 1 ? "fotografia" : "fotografie"}`
                    : ""}
                </p>
                <p>
                  Consegna del pacco:{" "}
                  {handoffVenditore ? ETICHETTA_HANDOFF[handoffVenditore] : "—"}
                </p>
                {fotoConfezione.length > 0 ? (
                  <div className="flex flex-wrap gap-2 pt-2">
                    {fotoConfezione.map((f, i) => (
                      // Anteprime blob: locali, fuori dalla portata di next/image.
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        key={f.percorso}
                        src={f.anteprima}
                        alt={`Fotografia della confezione originale ${i + 1}`}
                        className="h-16 w-16 rounded-lg border border-border object-cover"
                      />
                    ))}
                  </div>
                ) : null}
                {!logisticaDichiarata ? (
                  <p className="pt-1 text-xs text-bordeaux">
                    Torna al passo Consegna: servono entrambe le risposte per pubblicare.
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>
        )}
      </div>

      {/* A 375 px: «Indietro» e «Salva bozza» affiancati, l'azione principale su una riga
          propria. Senza bozza «Continua» sta accanto a «Indietro»; l'ultimo passo ha sempre
          una riga propria, perché l'etichetta è lunga. Da sm in su, una riga sola. */}
      <div className="grid grid-cols-2 gap-2 sm:flex sm:justify-between">
        <Button variant="outline" onClick={prev} disabled={step === primoPasso || inviando}>
          <ArrowLeft className="h-4 w-4" /> Indietro
        </Button>
        <div className="contents sm:flex sm:gap-2">
          {isVendita && (
            <Button variant="ghost" onClick={salvaBozza} disabled={inviando || riusoInCorso}>
              Salva bozza
            </Button>
          )}
          {step < steps.length - 1 ? (
            <Button
              className={`${isVendita ? "col-span-2 " : ""}bg-bordeaux hover:bg-bordeaux/90`}
              onClick={next}
              disabled={riusoInCorso || (suIdentificazione && !regioneValida)}
            >
              Continua <ArrowRight className="h-4 w-4" />
            </Button>
          ) : (
            <Button
              className="col-span-2 bg-bordeaux hover:bg-bordeaux/90"
              onClick={pubblica}
              disabled={inviando || riusoInCorso || (isVendita && daCantinaSenzaProvenienza)}
            >
              {inviando && <Loader2 className="h-4 w-4 animate-spin" />}
              {isVendita
                ? "Pubblica annuncio"
                : modalita === "pubblica"
                  ? "Aggiungi alla cantina pubblica"
                  : "Aggiungi alla cantina privata"}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

function ModeCard({
  active,
  onClick,
  icon: Icon,
  titolo,
  sottotitolo,
}: {
  active: boolean;
  onClick: () => void;
  icon: LucideIcon;
  titolo: string;
  sottotitolo: string;
}) {
  return (
    <button
      onClick={onClick}
      className={`flex items-center gap-3 rounded-xl border p-4 text-left transition ${active ? "border-bordeaux bg-bordeaux/5" : "border-border hover:bg-secondary"}`}
    >
      <span
        className={`grid h-10 w-10 shrink-0 place-items-center rounded-full ${active ? "bg-bordeaux text-crema" : "bg-secondary text-bordeaux"}`}
      >
        <Icon className="h-5 w-5" />
      </span>
      <div className="min-w-0">
        <p className="font-serif text-lg font-semibold">{titolo}</p>
        <p className="text-xs text-muted-foreground">{sottotitolo}</p>
      </div>
      {active && <Check className="ml-auto h-5 w-5 text-bordeaux" />}
    </button>
  );
}

/**
 * Una scelta del passo Consegna.
 *
 * È un `<button>` con `aria-pressed`, non un riquadro cliccabile: la selezione
 * dev'essere raggiungibile da tastiera e udibile, e il bordo colorato da solo
 * non la direbbe a chi non distingue i colori. Per questo accanto all'opzione
 * scelta compare anche la spunta, come già fa `ModeCard`.
 *
 * `consigliato` è un suggerimento visivo e nient'altro: non preseleziona, non
 * cambia l'ordine, non decide al posto del venditore.
 */
function OpzioneLogistica({
  active,
  onClick,
  titolo,
  sottotitolo,
  consigliato = false,
}: {
  active: boolean;
  onClick: () => void;
  titolo: string;
  sottotitolo?: string;
  consigliato?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`flex w-full items-start gap-3 rounded-xl border p-3 text-left transition ${active ? "border-bordeaux bg-bordeaux/5" : "border-border hover:bg-secondary"}`}
    >
      <div className="min-w-0 space-y-1">
        <p className="flex flex-wrap items-center gap-2 font-medium">
          {titolo}
          {consigliato ? (
            <span className="rounded-full bg-secondary px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-bordeaux">
              Consigliato
            </span>
          ) : null}
        </p>
        {sottotitolo ? <p className="text-xs text-muted-foreground">{sottotitolo}</p> : null}
      </div>
      {active && <Check className="ml-auto h-5 w-5 shrink-0 text-bordeaux" />}
    </button>
  );
}

