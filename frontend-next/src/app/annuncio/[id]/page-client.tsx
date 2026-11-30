"use client";

import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import {
  ArrowLeft,
  MapPin,
  ShieldCheck,
  Star,
  Truck,
  // Alias per non collidere con il tipo di dominio Wine, come già in
  // app/home/page-client.tsx.
  Wine as WineIcon,
  ThermometerSun,
  WineOff,
  Flag,
  type LucideIcon,
} from "lucide-react";
import type { Wine } from "@/data/wines";
import { AvatarPersona } from "@/components/vinea/AvatarPersona";
import { useVinea, formatEUR } from "@/lib/vinea-store";
import { chiaveGruppo } from "@/lib/cantina/gruppo";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogFooter,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { DrinkWindowSection } from "@/components/vinea/DrinkWindow";
import { FoodPairingSection } from "@/components/vinea/FoodPairing";
import { WineIntelligenceCard } from "@/components/vinea/WineIntelligenceCard";
import { ChiediAlSommelier } from "@/components/vinea/ChiediAlSommelier";
import { contestoVinoDaAnnuncio } from "@/lib/phase10/sommelier-contesto-ui";
import { TrustBadge, TrustLegend } from "@/components/vinea/TrustBadge";
import { ReportDialog } from "@/components/vinea/ReportDialog";
import { ListingContactActions } from "@/components/vinea/ListingContactActions";
import { ProposalAction } from "@/components/vinea/ProposalAction";
import { ListingOwnerActions } from "@/components/vinea/ListingOwnerActions";
import {
  GestioneQuantitaAnnuncio,
  SceltaQuantitaAcquisto,
} from "@/components/vinea/QuantitaAnnuncio";
import {
  AcquistiPartnerNonDisponibili,
  AcquistoNonVerificato,
} from "@/components/vinea/partner/AcquistiPartnerNonDisponibili";
import type { StatoAcquisto } from "@/lib/partner/vetrina";
import { GalleriaVino } from "@/components/vinea/GalleriaVino";
import { AperturaBottiglia } from "@/components/vinea/AperturaBottiglia";
import {
  PriceIntelligencePanel,
  PriceIntelligenceSummary,
} from "@/components/vinea/PriceIntelligencePanel";
import type { VistaPriceIntelligence } from "@/lib/price-intelligence/insights";
import { StimaPrezzoVino, useStimaDisponibile } from "@/components/vinea/StimaPrezzoVino";
import { VinoCollegato } from "@/components/vinea/VinoCollegato";
import { getSupabaseClient } from "@/lib/supabase/client";
import type { AnnuncioProprietario } from "@/services/listing-service";
import {
  etichettaConfezioneOriginale,
  NOTA_CONFEZIONE_PUBBLICA,
} from "@/lib/vendi/logistica-annuncio";
import { PAGAMENTI_UI_ABILITATI } from "@/config/features";
import { PrezzoPerAcquirente } from "@/components/vinea/PrezzoPerAcquirente";
import { PreventivoLogisticaAnnuncio } from "@/components/vinea/logistica/PreventivoLogistica";
import { PubblicazioneProdottoPartner } from "@/components/vinea/partner/PubblicazioneProdottoPartner";
import { eProdottoCommerciale } from "@/lib/prezzi/classe";
import type { PreventivoAnnuncio } from "@/services/preventivo-service";

export default function AnnuncioDetailPageClient({
  wine,
  correlati,
  proprio,
  vistaPrezzi,
  statoAcquisto = "disponibile",
  preventivo = null,
  visitatoreCommerciale = false,
}: {
  wine: Wine;
  correlati: Wine[];
  /**
   * Valorizzato solo quando chi guarda è il venditore: la pagina lato server lo
   * ottiene dalla lettura filtrata dalla RLS, non da un confronto fatto qui.
   */
  proprio?: AnnuncioProprietario | null;
  /** Price Intelligence 1B, già calcolata sul server. */
  vistaPrezzi: VistaPriceIntelligence;
  /**
   * `partner` quando il venditore è un Partner attivo o sospeso, lo dice il
   * server (`acquisto_da_venditore_disponibile`), specchio dei gate;
   * `non_verificato` quando quella lettura è fallita. In entrambi i casi la
   * scheda non offre né acquisto né proposta.
   */
  statoAcquisto?: StatoAcquisto;
  /**
   * VP-D: preventivo autorevole del database (classe, acquistabilità, prezzo
   * per l'acquirente di una bottiglia); `null` se non letto.
   */
  preventivo?: PreventivoAnnuncio | null;
  /**
   * Chi guarda è un Partner attivo o sospeso: per lui la Cantina è catalogo
   * commerciale, quindi niente azioni da collezionista (apertura, degustazione).
   */
  visitatoreCommerciale?: boolean;
}) {
  const router = useRouter();
  // WI-016: stima dalle vendite concluse, spenta per difetto.
  const clienteStima = useMemo(() => getSupabaseClient(), []);
  const stimaDisponibile = useStimaDisponibile(clienteStima);
  const listingId = wine.listingId ?? wine.id;
  const contestoSommelier = contestoVinoDaAnnuncio(
    wine.listingId,
    [wine.produttore, wine.nome, wine.annata > 0 ? String(wine.annata) : ""].filter(Boolean).join(" "),
  );
  const sonoIlVenditore = Boolean(proprio);
  // VP-C: bottiglie da acquistare da questo annuncio. Resta 1 finché il
  // database non ammette ordini di più bottiglie.
  const [quantitaAcquisto, setQuantitaAcquisto] = useState(1);

  // Calcolati una volta sola perché la scheda venditore li usa due volte, e
  // perché la condizione dev'essere una: o esiste il profilo e allora sono
  // linkabili sia l'avatar sia il nome, o non esiste e non lo è nessuno dei due.
  const profiloVenditore = wine.venditore.userId ? `/profilo/${wine.venditore.userId}` : null;
  // La persona si disegna con la foundation chiusa, che finisce sulla
  // silhouette e non sulle iniziali: `inizialiDa()` è rimasto alla schermata
  // profilo e non è più il fondo della catena. Qui passa il riferimento —
  // `avatar` è già un URL ricomposto e il resolver lo rifiuterebbe — insieme
  // all'`userId`, che è ciò che rende una foto attribuibile a questa persona e
  // non a un'altra.
  const avatarVenditore = (
    <AvatarPersona
      avatarUrl={wine.venditore.avatarRef}
      proprietarioId={wine.venditore.userId}
      className="h-12 w-12"
    />
  );

  return (
    <div className="space-y-8">
      <button
        onClick={() => router.back()}
        className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-bordeaux"
      >
        <ArrowLeft className="h-4 w-4" /> Indietro
      </button>

      <div className="grid gap-8 md:grid-cols-2">
        {/* La galleria è un componente a sé da quando la pagina di degustazione
            ha avuto bisogno della stessa: due copie si sarebbero separate alla
            prima correzione. */}
        <GalleriaVino immagini={wine.immagini} nome={wine.nome} />

        {/* Info */}
        <div>
          <p className="text-xs uppercase tracking-widest text-salvia">{wine.denominazione}</p>
          <h1 className="mt-1 font-serif text-4xl leading-tight">
            {wine.nome} <span className="text-antracite/70">{wine.annata}</span>
          </h1>
          <p className="mt-1 text-lg text-muted-foreground">{wine.produttore}</p>

          {/* Trust badges: chi ha attestato cosa */}
          <div className="mt-3 flex flex-wrap gap-1.5">
            {wine.venditore.verificato && <TrustBadge source="piattaforma" size="sm" />}
            <TrustBadge source="venditore" size="sm" />
          </div>

          <div className="mt-4">
            <p className="text-xs uppercase tracking-wide text-muted-foreground">
              {wine.disponibili > 1 ? "Prezzo per bottiglia" : "Prezzo richiesto"}
            </p>
            <p className="mt-1 font-serif text-4xl font-semibold text-bordeaux">
              {formatEUR(wine.prezzo)}
            </p>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            {wine.disponibili}{" "}
            {wine.disponibili === 1 ? "bottiglia disponibile" : "bottiglie disponibili"} •
            Formato {wine.formato}
          </p>
          <PriceIntelligenceSummary vista={vistaPrezzi} />
          {sonoIlVenditore || statoAcquisto === "disponibile" ? (
            <PrezzoPerAcquirente
              className="mt-4"
              preventivo={preventivo?.preventivo ?? null}
              classe={preventivo?.classe ?? null}
              motivo={preventivo?.motivo ?? null}
              vista={sonoIlVenditore ? "venditore" : "acquirente"}
            />
          ) : null}

          {/*
            Al venditore la propria scheda mostra i comandi di gestione al posto
            di quelli d'acquisto. Non è solo ordine: comprare da sé, trattare
            con sé e segnalarsi non sono azioni che il database accetterebbe, e
            un pulsante che porta a un rifiuto è peggio di un pulsante assente.
          */}
          {sonoIlVenditore && proprio ? (
            <div className="mt-6">
              <ListingOwnerActions annuncio={proprio} />
              <GestioneQuantitaAnnuncio annuncio={proprio} />
              {eProdottoCommerciale(preventivo) &&
              (proprio.stato === "bozza" || proprio.stato === "modifiche_richieste") ? (
                <PubblicazioneProdottoPartner listingId={listingId} motivo={preventivo?.motivo ?? null} />
              ) : null}
            </div>
          ) : (
            <>
              {statoAcquisto === "disponibile" ? (
                <div
                  className={`mt-6 grid gap-2 ${PAGAMENTI_UI_ABILITATI ? "grid-cols-3" : "grid-cols-1"}`}
                >
                  {PAGAMENTI_UI_ABILITATI ? (
                    <Button
                      className="col-span-2 bg-bordeaux hover:bg-bordeaux/90"
                      onClick={() =>
                        quantitaAcquisto > 1
                          ? router.push(`/checkout/${wine.id}?quantita=${quantitaAcquisto}`)
                          : router.push(`/checkout/${wine.id}`)
                      }
                    >
                      Compra ora
                    </Button>
                  ) : null}
                  <ProposalAction listingId={listingId} listingSlug={wine.id} prezzo={wine.prezzo} />
                </div>
              ) : null}
              {statoAcquisto === "disponibile" ? (
                <>
                  <SceltaQuantitaAcquisto
                    disponibili={wine.disponibili}
                    valore={quantitaAcquisto}
                    onChange={setQuantitaAcquisto}
                  />
                  {/* VP-E: con più bottiglie la spedizione entra nel totale; il
                      preventivo (colli, imballaggio, trasporto) è del database. */}
                  {quantitaAcquisto > 1 ? (
                    <PreventivoLogisticaAnnuncio listingId={listingId} quantita={quantitaAcquisto} />
                  ) : null}
                </>
              ) : statoAcquisto === "partner" ? (
                <AcquistiPartnerNonDisponibili className="mt-6" />
              ) : (
                <AcquistoNonVerificato className="mt-6" />
              )}

              <ListingContactActions listingId={listingId} />
              <div className="mt-2">
                <ReportDialog
                  targetType="annuncio"
                  targetId={listingId}
                  targetLabel={`${wine.nome} ${wine.annata} — ${wine.venditore.nome}`}
                  trigger={
                    <Button variant="ghost" className="text-muted-foreground hover:text-bordeaux">
                      <Flag className="h-4 w-4" /> Segnala annuncio
                    </Button>
                  }
                />
              </div>
            </>
          )}

          {/* Venditore */}
          <div className="mt-6 rounded-2xl border border-border bg-card p-4">
            <div className="flex items-center gap-3">
              {/* Il profilo pubblico si raggiunge solo quando dietro la scheda
                  c'è davvero una persona: `userId` arriva da `public_listings`
                  e sui dati dimostrativi non esiste. Senza di lui la scheda
                  resta esattamente com'era — nessun link inventato verso una
                  pagina che risponderebbe "profilo non disponibile".

                  L'avatar continua a disegnarsi come prima. Il valore che
                  arriva qui è già passato da `avatarSicuro()` nel mapper, e le
                  iniziali sono il fondo della catena della stessa foundation:
                  sostituirlo con un secondo resolver non aggiungerebbe una
                  difesa, toglierebbe soltanto la foto ai dati dimostrativi. */}
              {profiloVenditore ? (
                <Link
                  href={profiloVenditore}
                  aria-label={`Profilo di ${wine.venditore.nome}`}
                  className="shrink-0 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  data-testid="annuncio-venditore-avatar"
                >
                  {avatarVenditore}
                </Link>
              ) : (
                avatarVenditore
              )}
              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-1 font-semibold">
                  {profiloVenditore ? (
                    <Link
                      href={profiloVenditore}
                      className="hover:underline"
                      data-testid="annuncio-venditore-username"
                    >
                      {wine.venditore.nome}
                    </Link>
                  ) : (
                    wine.venditore.nome
                  )}
                  {/* Fuori dal link di proposito: la spunta è un attestato sul
                      venditore, non una parte del suo nome, e non è ciò che
                      decide se il profilo è raggiungibile. */}
                  {wine.venditore.verificato && <ShieldCheck className="h-4 w-4 text-salvia" />}
                </p>
                <p className="flex items-center gap-1 text-xs text-muted-foreground">
                  <MapPin className="h-3 w-3" /> {wine.venditore.citta}
                  {wine.venditore.valutazioni > 0 ? (
                    <>
                      {" • "}
                      <Star className="h-3 w-3 fill-oro text-oro" /> {wine.venditore.rating} (
                      {wine.venditore.valutazioni})
                    </>
                  ) : null}
                </p>
              </div>
            </div>
          </div>

          <div className="mt-4">
            <TrustLegend />
          </div>

          {visitatoreCommerciale ? null : (
            <MyBottleActions
              wineId={chiaveGruppo(wine.wineSlug ?? wine.id, wine.formato)}
              nomeVino={wine.nome}
            />
          )}
        </div>
      </div>

      {/* WI-003: la scheda intelligente riassume cosa si sa del vino e rimanda
          alle sezioni sotto. Sta prima di «quando berlo» perché le introduce;
          non le sostituisce. */}
      <WineIntelligenceCard wine={wine} wineId={wine.wineSlug ?? wine.id} ancore />

      {/* WI-004: il Sommelier riceve questo vino, riletto dal server. Il pulsante
          esiste solo per un annuncio reale (identificativo uuid): un id
          dimostrativo non ha un vino che il server possa leggere. */}
      {contestoSommelier ? (
        <div className="flex flex-wrap items-center gap-2" data-testid="sommelier-vino-azione">
          <ChiediAlSommelier
            contesto={contestoSommelier}
            etichetta="Chiedi al Sommelier di questo vino"
            testId="sommelier-chiedi-vino"
          />
          <p className="text-[11px] text-muted-foreground">
            Usa solo la scheda del vino: nessun dato tuo e nessun prezzo.
          </p>
        </div>
      ) : null}

      {/* Quando berlo + abbinamenti. Indicizzati per vino, non per annuncio:
          su dati reali `id` è lo slug dell'annuncio e non troverebbe nulla. */}
      <div className="grid gap-6 lg:grid-cols-2">
        <DrinkWindowSection wineId={wine.wineSlug ?? wine.id} />
        <FoodPairingSection wineId={wine.wineSlug ?? wine.id} />
      </div>

      {/* Price Intelligence sta dopo «quando berlo» e gli abbinamenti, non
          prima. Chi apre la scheda guarda la bottiglia: quando aprirla e con
          che cosa. Il contesto di prezzo è la lettura che segue, non quella
          che si mette davanti al vino. Il pannello è lo stesso di prima —
          stessa vista, stessi dati D3, nessuna formula toccata: è cambiata
          solo la sua posizione nella pagina. */}
      {wine.wineSlug ? <VinoCollegato client={clienteStima} wineSlug={wine.wineSlug} automatico /> : null}
      <PriceIntelligencePanel vista={vistaPrezzi} />
      {wine.wineSlug ? (
        <StimaPrezzoVino
          client={clienteStima}
          disponibile={stimaDisponibile}
          wineSlug={wine.wineSlug}
          formato={wine.formato}
        />
      ) : null}

      {/* Servizio, storia, degustazione */}
      <Tabs defaultValue="storia" className="mt-4">
        <TabsList className="bg-secondary">
          <TabsTrigger value="storia">Storia</TabsTrigger>
          <TabsTrigger value="degustazione">Degustazione</TabsTrigger>
          <TabsTrigger value="dettagli">Servizio e dettagli</TabsTrigger>
        </TabsList>
        <TabsContent value="storia" className="mt-4 rounded-2xl border border-border bg-card p-6">
          <p className="text-base leading-relaxed">{wine.storia}</p>
        </TabsContent>
        <TabsContent
          value="degustazione"
          className="mt-4 rounded-2xl border border-border bg-card p-6"
        >
          <p className="text-base leading-relaxed">{wine.degustazione}</p>
        </TabsContent>
        <TabsContent
          value="dettagli"
          className="mt-4 grid gap-3 rounded-2xl border border-border bg-card p-6 md:grid-cols-2"
        >
          <Info icon={WineIcon} label="Tipologia" value={wine.tipo} />
          <Info icon={MapPin} label="Regione" value={wine.regione} />
          <Info icon={ThermometerSun} label="Conservazione" value={wine.conservazione} />
          <Info icon={Truck} label="Condizione" value={wine.condizione} />
        </TabsContent>
      </Tabs>

      {/* La confezione originale è parte del prodotto, non della galleria: se
          le sue fotografie finissero fra quelle della bottiglia, chi guarda
          conterebbe come immagini del vino delle immagini di un cofanetto.
          Sta qui, con il suo titolo e la sua nota, perché è un'informazione
          sull'oggetto venduto — e perché la nota che la separa dall'imballaggio
          di spedizione dev'essere letta insieme a ciò che descrive. */}
      {wine.confezioneOriginale ? (
        <section className="rounded-2xl border border-border bg-card p-6">
          <h2 className="font-serif text-xl">Confezione originale</h2>
          <p className="mt-2 text-sm">
            {etichettaConfezioneOriginale(wine.confezioneOriginale.tipo)}
          </p>
          {wine.confezioneOriginale.foto.length > 0 ? (
            <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
              {wine.confezioneOriginale.foto.map((src, i) => (
                <Image
                  key={src}
                  src={src}
                  width={600}
                  height={600}
                  sizes="(max-width: 639px) 50vw, 25vw"
                  alt={`Confezione originale di ${wine.nome} ${wine.annata}, fotografia ${i + 1}`}
                  className="aspect-square w-full rounded-xl border border-border object-cover"
                />
              ))}
            </div>
          ) : null}
          <p className="mt-4 text-xs text-muted-foreground">{NOTA_CONFEZIONE_PUBBLICA}</p>
        </section>
      ) : null}

      {/* Suggeriti */}
      {correlati.length > 0 && (
        <section>
          <h2 className="mb-4 font-serif text-2xl">Potrebbero interessarti</h2>
          <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
            {correlati.map((w) => (
              <Link
                key={w.id}
                href={`/annuncio/${w.id}`}
                className="group overflow-hidden rounded-xl border border-border bg-card"
              >
                {/* eslint-disable-next-line @next/next/no-img-element -- indirizzi misti da database (illustrazioni e Storage), senza dimensioni note */}
                <img
                  src={w.immagini[0]}
                  alt=""
                  className="aspect-square w-full object-cover transition group-hover:scale-105"
                />
                <div className="p-3">
                  <p className="truncate font-serif text-sm font-semibold">
                    {w.nome} {w.annata}
                  </p>
                  <p className="text-sm font-semibold text-bordeaux">{formatEUR(w.prezzo)}</p>
                </div>
              </Link>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

function Info({ icon: Icon, label, value }: { icon: LucideIcon; label: string; value: string }) {
  return (
    <div className="flex items-start gap-3">
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-salvia/15 text-salvia">
        <Icon className="h-4 w-4" />
      </span>
      <div>
        <p className="text-xs uppercase text-muted-foreground">{label}</p>
        <p className="text-sm">{value}</p>
      </div>
    </div>
  );
}

/**
 * Il pannello "Nella tua cantina", ora su bottiglie reali (Fase 6c-2).
 *
 * DUE CAMBIAMENTI VISIBILI, entrambi conseguenza dei dati veri e non di una
 * scelta di design:
 *
 * - Prima compariva a chiunque, anche a chi non aveva mai fatto accesso: le
 *   bottiglie erano un elenco costante uguale per tutti. Ora compare solo a chi
 *   possiede davvero quella bottiglia.
 * - Il conteggio non è più la `quantita` di una pila ma il numero delle proprie
 *   unità ancora chiuse di quel vino. Stessa domanda, stessa risposta: nel mock
 *   una riga rappresentava N bottiglie, qui N righe rappresentano N bottiglie.
 *
 * L'apertura agisce sulla prima unità ancora chiusa, che è l'equivalente esatto
 * del decremento di una pila.
 */
function MyBottleActions({ wineId, nomeVino }: { wineId: string; nomeVino: string }) {
  const { bottiglieCantina, scheduleOpen } = useVinea();
  const mie = bottiglieCantina.filter((b) => b.wineVintageId === wineId);
  const [when, setWhen] = useState("");
  if (mie.length === 0) return null;

  // Fra le chiuse, prima quelle non impegnate in un annuncio: aprire una
  // bottiglia in vendita lo rifiuterebbe comunque il database.
  const chiuse = [
    ...mie.filter((b) => b.quantita > 0 && !b.annuncioBloccante),
    ...mie.filter((b) => b.quantita > 0 && b.annuncioBloccante),
  ];
  // Quella su cui agiscono i comandi: la prima ancora chiusa, o comunque una.
  const bottle = chiuse[0] ?? mie[0];
  const disponibili = chiuse.length;
  const pianificata = mie.find((b) => b.plannedOpenDate)?.plannedOpenDate;

  return (
    <div className="mt-4 rounded-2xl border border-oro/40 bg-oro/10 p-4">
      <p className="text-xs uppercase tracking-wide text-oro">Nella tua cantina</p>
      <p className="mt-1 text-sm">
        {disponibili} {disponibili === 1 ? "bottiglia disponibile" : "bottiglie disponibili"}
        {pianificata ? ` · apertura pianificata ${pianificata}` : ""}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        {/*
          Prima qui c'era un dialogo solo, che raccoglieva la nota e chiamava
          `bottiglia_apri` subito. Su una bottiglia in vendita finiva
          nell'eccezione della RPC — corretta, ma arrivata dopo il gesto e senza
          una via d'uscita. `AperturaBottiglia` decide prima se la strada è
          libera, se passa per la rimozione dell'annuncio o se non passa affatto,
          e porta il commento sulla schermata di degustazione, che è dove la nota
          ha lo spazio per essere scritta davvero.
        */}
        <AperturaBottiglia bottiglia={bottle} nomeVino={nomeVino} />
        <Dialog>
          <DialogTrigger asChild>
            <Button size="sm" variant="outline">
              Programma apertura
            </Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle className="font-serif text-xl">Programma apertura</DialogTitle>
            </DialogHeader>
            <Input type="date" value={when} onChange={(e) => setWhen(e.target.value)} />
            <DialogFooter>
              <Button
                disabled={!when}
                className="bg-bordeaux hover:bg-bordeaux/90"
                onClick={() => scheduleOpen(bottle.bottleId, when)}
              >
                Salva
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        <Button asChild size="sm" variant="ghost">
          <Link href="/cantina">Sposta nella cantina</Link>
        </Button>
      </div>
    </div>
  );
}
