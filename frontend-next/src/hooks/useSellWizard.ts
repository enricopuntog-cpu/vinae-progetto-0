"use client";

import { codiceErrore } from "@/lib/errore-per-log";
import { messaggioEsitoProposta, origineConsenso, proposteDisponibiliPerNuovoVino } from "@/lib/cantina/proposta-catalogo";
import { messaggioGeografiaDichiarata } from "@/lib/geografia/dichiarata";
import {
  indicazioneProposta,
  salvaSchedaDellaBottiglia,
  schedaAncoraValida,
  schedaDaCandidato,
  schedaDaCodice,
  schedaDecaduta,
  type SchedaScelta,
} from "@/lib/vendi/scheda-scelta";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { firmaUploadFoto, riusaFotoDellaBottiglia } from "@/app/vendi/actions";
import { caricaMediaPubblico } from "@/lib/images/carica-media-pubblico";
import { getSupabaseClient } from "@/lib/supabase/client";
import { creaPortaCatalogo } from "@/lib/barcode/porta-catalogo";
import type { CandidatoCodice } from "@/lib/barcode/lookup";
import { createCellarService } from "@/services/cellar-service";
import { createListingService } from "@/services/listing-service";
import { creaWineRegionsService } from "@/services/wine-regions-service";
import { createSupabaseAiService } from "@/services/phase10/supabase-ai-service";
import { campiDaSuggerimento } from "@/lib/phase10/catalogazione";
import { regioniDelPaese, type Geografia } from "@/lib/geografia/geografia";
import {
  datiProvenienza,
  impostaRegioneDichiarata,
  MAX_REGIONE_DICHIARATA,
  scegliPaese,
  scegliRegione,
  validitaProvenienza,
  type SelezioneProvenienza,
} from "@/lib/geografia/selezione";
import { creaMotoreRicerca } from "@/lib/vendi/ricerca-vini/rpc";
import { cercaPerCaratteristiche, type CercaPerCaratteristiche } from "@/lib/vendi/ricerca-vini/caratteristiche";
import { leggiDizionarioVitigni, type IndiceVitigni } from "@/lib/vendi/ricerca-vini/vitigni";
import { campiWizardDaConferma } from "@/lib/vendi/foto-etichetta/applica";
import type { CampiConfermati } from "@/hooks/useFotoEtichetta";
import type { CandidatoVino } from "@/lib/vendi/foto-etichetta/candidati";
import {
  smartSellPriceDaLettura,
  type SmartSellPrice,
} from "@/lib/price-intelligence/smart-sell-price";
import { euroDaCents, richiedeConfermaPrezzoPrecedente } from "@/lib/vendi/prezzo";
import { acquisizioneDaCampi } from "@/lib/vendi/acquisizione";
import {
  ammetteFotoConfezione,
  logisticaCompleta,
  messaggioLogisticaMancante,
  normalizzaLogistica,
  pubblicaConLogistica,
  salvaLogisticaBozza,
  MAX_FOTO_CONFEZIONE,
  type ConfezioneOriginaleTipo,
  type HandoffVenditore,
  type StatoLogisticaWizard,
} from "@/lib/vendi/logistica-annuncio";
import { MAX_FOTO } from "@/lib/annunci/foto-modifica";
import { AI_UI, AZIONI_IA_ABILITATE } from "@/config/features";
import {
  FORMATO_STANDARD,
  MAX_BOTTIGLIE_PER_AGGIUNTA,
  MAX_BOTTIGLIE_PER_ANNUNCIO,
  etichettaBottiglie,
  formatoValido,
  nuovaChiaveIdempotenza,
  quantitaDaTesto,
} from "@/lib/cantina/gruppo";
import type {
  CatalogazioneSuggerimento,
  DatiNuovaBottiglia,
  DatiVenditaDaCantina,
} from "@/services/types";
import type { Wine } from "@/data/wines";

export type Modalita = "privata" | "pubblica" | "vendita";

/**
 * Una fotografia caricata: `percorso` è ciò che finisce in
 * `listings.immagini`, `anteprima` è l'URL locale (blob:) usato solo per
 * mostrarla nel wizard prima che l'annuncio esista.
 */
export type FotoCaricata = { percorso: string; anteprima: string };

type SellWizardOptions = {
  initialMode: Modalita;
  /** WI-015: sessione reale presente; senza, nessuna porta del catalogo si interroga. */
  autenticato?: boolean;
  onNavigate: (path: string) => void;
  /**
   * Unità già in cantina che si sta mettendo in vendita (Fase 6c-2), presa da
   * `?bottiglia=` e passata dal pulsante "Metti in vendita" della cantina.
   * Quando c'è, il wizard non descrive più un vino: lo ha già.
   */
  bottleUnitId?: string | null;
  /**
   * L'identità reale del vino dell'unità che si sta vendendo, per Smart Sell
   * Price: la chiave con cui due annunci sono lo stesso vino e il formato
   * esatto della bottiglia.
   *
   * Arriva dalla pagina e non si ricava qui: il vino dell'unità vive nello
   * store della Cantina, che la pagina ha già letto. Chiederlo di nuovo da
   * dentro il wizard sarebbe una seconda lettura per righe già in memoria.
   *
   * `null` finché la Cantina non è arrivata, o quando non si sta vendendo.
   */
  identitaVino?: { wineKey: string; formato: string } | null;
  /**
   * Da chiamare quando il wizard ha cambiato la cantina, cioè quando ha coniato
   * una bottiglia nuova o cambiato lo stato di un annuncio.
   *
   * Serve perché il wizard scrive attraverso `ListingService` mentre la cantina
   * la tiene lo store: senza avviso, chi crea una bottiglia e viene riportato in
   * cantina non la troverebbe fino al ricaricamento della pagina. In `frontend/`
   * il problema non esiste perché lì la pubblicazione è un toast che non scrive
   * nulla e la cantina non cambia mai.
   */
  onCantinaCambiata?: () => void | Promise<void>;
  /**
   * VP-C. Le bottiglie libere dello stesso gruppo (vino + formato) di
   * `bottleUnitId`, con quella per prima: sono le sole che il venditore può
   * mettere nello stesso annuncio. Il database riverifica che siano identiche,
   * proprie, chiuse e non impegnate.
   */
  unitaVendibili?: string[];
  /**
   * WI-EXECUTION-11: la scheda della bottiglia scelta ha Paese e Regione. `false` = per vendere manca la provenienza: il
   * wizard lo dice prima e non pubblica (il database comunque rifiuterebbe). Si può ancora salvare una bozza.
   */
  provenienzaCompleta?: boolean;
};

const VENDITA_STEPS = [
  "Modalità",
  "Foto",
  "Identificazione",
  "Condizioni",
  "Provenienza",
  "Prezzo",
  "Consegna",
  "Anteprima",
];

const CATALOGAZIONE_STEPS = [
  "Modalità",
  "Foto",
  "Identificazione",
  "Condizioni",
  "Provenienza",
  "Anteprima",
];

/**
 * Wizard /vendi, portato da frontend/src/hooks/useSellWizard.ts.
 *
 * Quattro differenze rispetto all'originale, tutte conseguenza del fatto che
 * qui la pubblicazione scrive davvero:
 *
 * 1. `chiediSuggerimento` / `applicaSuggerimento` sono i vecchi `askListingAI`
 *    e `applyAiSuggestion`, rientrati con la Fase 10c: al posto della chiamata
 *    a /api/ai/listing-suggestion sul backend FastAPI c'è `AiService`
 *    sopra la Edge Function `ai-catalogo`. Il pannello manda solo `hint`; il
 *    campo `ocr_text` che la function accetta resta senza chiamante anche qui,
 *    esattamente come nel legacy (`backend/ai_routes.py:228` lo dichiara,
 *    `frontend/src/hooks/useSellWizard.ts:66` non lo manda), perché la cattura
 *    da fotografia è la 7.3a e ha una sessione di spec propria.
 * 2. Le fotografie si caricano sul serio: bucket privato `cantina` per la
 *    catalogazione, bucket pubblico `annunci` per la vendita.
 * 3. `pubblica` e `salvaBozza` sono asincroni e possono fallire: il messaggio
 *    che arriva dal database è già leggibile e viene mostrato così com'è.
 * 4. `sellerStatus` non è più un parametro. In frontend/ blocca la
 *    pubblicazione finché la verifica venditore non è completa; qui il ruolo
 *    `seller_enabled` non è applicato (decisione di Fase 6a) e
 *    /verifica-venditore non è ancora portata, quindi il blocco non avrebbe
 *    né una verifica da controllare né una pagina dove mandare l'utente.
 *
 * Dalla 6d-2a privata/pubblica creano direttamente una bottle_unit senza
 * annuncio; la vendita è raggiungibile solo dopo averne scelta una esistente.
 * `salvaBozza` seguito da `pubblica` non crea due annunci: l'id della bozza
 * resta in memoria e la pubblicazione riusa quello.
 */
export function useSellWizard({
  initialMode,
  autenticato = false,
  onNavigate,
  bottleUnitId,
  identitaVino,
  onCantinaCambiata,
  unitaVendibili,
  provenienzaCompleta = true,
}: SellWizardOptions) {
  const daCantina = Boolean(bottleUnitId);
  // Una bottiglia già in cantina è per definizione da vendere: "cantina
  // privata" e "cantina pubblica" sono scelte che si fanno catalogandola, e
  // rifarle qui vorrebbe dire poterla togliere dalla vendita da un passo che
  // in frontend/ non fa quel lavoro.
  const [modalita, setModalita] = useState<Modalita>(daCantina ? "vendita" : initialMode);
  // Con la bottiglia già scelta il passo "Modalità" non ha nulla da chiedere e
  // si parte dal secondo. Gli indici dei passi restano quelli di prima: cambia
  // il punto di partenza, non la numerazione interna.
  const primoPasso = daCantina ? 1 : 0;
  const [step, setStep] = useState(primoPasso);
  const [d, setD] = useState({
    produttore: "",
    nome: "",
    annata: "",
    // WI-EXECUTION-09: Paese (codice ISO) → Regione vinicola. Le due uscite esplicite
    // («paese non identificato», «regione non presente») sono flag a parte e
    // `regioneDichiarata` è il testo facoltativo di chi non trova la regione.
    paese: "",
    regione: "",
    regioneDichiarata: "",
    tipo: "Rosso",
    condizione: "Perfetto",
    conservazione: "",
    storia: "",
    prezzo: "",
    // VP-C: bottiglie in vendita in questo annuncio (dal gruppo scelto) e,
    // aggiungendo in Cantina, quante bottiglie identiche e in quale formato.
    disponibili: "1",
    quantita: "1",
    formato: FORMATO_STANDARD as string,
    // I due fatti di acquisizione restano testo finché non si cataloga: la
    // conversione è nel modulo dedicato, perché lo sbaglio possibile qui è
    // invisibile — trasformare «non lo so» in un costo noto di zero.
    prezzoAcquisto: "",
    dataAcquisto: "",
  });
  const set = (k: keyof typeof d) => (v: string) => setD((s) => ({ ...s, [k]: v }));
  // WI-020: la condizione proposta non è una dichiarazione. Lo diventa solo quando il venditore la sceglie.
  const [condizioneDichiarata, setCondizioneDichiarata] = useState(false);
  const dichiaraCondizione = (v: string) => {
    set("condizione")(v);
    setCondizioneDichiarata(true);
  };

  // Una chiave per gesto: un nuovo tentativo dopo una risposta persa riusa la
  // stessa e il database restituisce le stesse bottiglie invece di crearne
  // altre. Si rinnova solo dopo un'aggiunta riuscita.
  const chiaveAggiunta = useRef(nuovaChiaveIdempotenza("cantina"));
  const vendibili = useMemo(() => {
    if (!bottleUnitId) return [];
    const elenco = unitaVendibili && unitaVendibili.length > 0 ? unitaVendibili : [bottleUnitId];
    return elenco[0] === bottleUnitId ? elenco : [bottleUnitId, ...elenco.filter((id) => id !== bottleUnitId)];
  }, [bottleUnitId, unitaVendibili]);
  const maxInVendita = Math.max(1, Math.min(vendibili.length, MAX_BOTTIGLIE_PER_ANNUNCIO));

  const [foto, setFoto] = useState<FotoCaricata[]>([]);
  const [fotoInCorso, setFotoInCorso] = useState(false);

  // -- Logistica dell'annuncio (passo Consegna) -------------------------------
  //
  // Tre stati separati e nessun valore iniziale diverso da `null`. Il drop-off
  // è consigliato a schermo, non preselezionato: la colonna nasce NULL apposta,
  // e una scelta scritta senza che nessuno l'abbia fatta resterebbe comunque
  // sull'annuncio.
  const [confezioneOriginaleTipo, setConfezioneOriginaleTipo] =
    useState<ConfezioneOriginaleTipo | null>(null);
  // Le fotografie della confezione sono un secondo array, mai `foto`: mescolarle
  // metterebbe l'immagine di un cofanetto nella galleria della bottiglia, dove
  // si legge come una bottiglia in più, e le manderebbe in `listings.immagini`.
  const [fotoConfezione, setFotoConfezione] = useState<FotoCaricata[]>([]);
  const [fotoConfezioneInCorso, setFotoConfezioneInCorso] = useState(false);
  const [handoffVenditore, setHandoffVenditore] = useState<HandoffVenditore | null>(null);
  const [inviando, setInviando] = useState(false);
  // Id della bozza già creata su Supabase, se c'è.
  const [bozzaId, setBozzaId] = useState<string | null>(null);

  // -- Riuso di quello che la bottiglia ha già -------------------------------
  //
  // Una bottiglia catalogata ha già le sue fotografie, nel bucket privato
  // `cantina`. Prima di questa modifica lo step Foto partiva vuoto e il
  // venditore ricaricava tutto da capo — e chi non lo faceva pubblicava un
  // annuncio senza immagini, che è la ragione per cui la scheda pubblica
  // mostrava il segnaposto mentre in Cantina la stessa bottiglia si vedeva:
  // `rigaAVino()` ripiega sulle foto di cantina quando l'annuncio non ne ha,
  // la vista pubblica no.
  const [riusoInCorso, setRiusoInCorso] = useState(daCantina);
  const [fotoCantinaDisponibili, setFotoCantinaDisponibili] = useState(0);
  const [prezzoPrecedente, setPrezzoPrecedente] = useState<number | null>(null);
  const [prezzoConfermato, setPrezzoConfermato] = useState(false);
  // «L'utente ha scelto un prezzo», che non è «nel campo c'è un prezzo».
  // Il precompilato dell'annuncio precedente non lo accende (lo scrive
  // l'effetto qui sotto con `setD`, non `impostaPrezzo`); digitare o applicare
  // il suggerimento sì. Vedi `richiedeConfermaPrezzoPrecedente`.
  const [prezzoSceltoDaUtente, setPrezzoSceltoDaUtente] = useState(false);
  // Marcatore di "già chiesto" in un ref e non in state: in state il setState
  // provoca un render, il render rifà l'effetto perché il marcatore è fra le
  // sue dipendenze, e la pulizia annulla la richiesta appena partita. È la
  // stessa lezione della 10c sul pannello Sommelier.
  const riusoChiesto = useRef(false);

  useEffect(() => {
    if (!bottleUnitId || riusoChiesto.current) return;
    riusoChiesto.current = true;

    let attivo = true;
    void riusaFotoDellaBottiglia(bottleUnitId)
      .then((esito) => {
        if (!attivo) return;
        if (!esito.ok) {
          // Non è un errore che ferma la vendita: si può sempre caricare a
          // mano. Lo si dice e si va avanti.
          toast.error(esito.error);
          return;
        }
        setFotoCantinaDisponibili(esito.data.fotoDisponibili);
        if (esito.data.prezzoCentsPrecedente !== null) {
          setPrezzoPrecedente(esito.data.prezzoCentsPrecedente);
          setD((s) => (s.prezzo ? s : { ...s, prezzo: String(esito.data.prezzoCentsPrecedente! / 100) }));
        }
      })
      .finally(() => {
        if (attivo) setRiusoInCorso(false);
      });

    return () => {
      attivo = false;
    };
  }, [bottleUnitId]);

  const usaFotoCantina = useCallback(async () => {
    const libere = MAX_FOTO - foto.length;
    if (!bottleUnitId || riusoInCorso || fotoInCorso || libere < 1) return;
    setRiusoInCorso(true);
    try {
      const esito = await riusaFotoDellaBottiglia(bottleUnitId, libere);
      if (!esito.ok || esito.data.foto.length === 0) {
        toast.error(esito.ok ? "Non è stato possibile riusare le fotografie." : esito.error);
        return;
      }
      setFoto((attuali) => [...esito.data.foto, ...attuali]);
      setFotoCantinaDisponibili(0);
    } catch {
      toast.error("Non è stato possibile riusare le fotografie. Riprova.");
    } finally {
      setRiusoInCorso(false);
    }
  }, [bottleUnitId, foto.length, fotoInCorso, riusoInCorso]);

  const supabase = useMemo(() => getSupabaseClient(), []);
  const listingService = useMemo(() => createListingService(supabase), [supabase]);
  const cellarService = useMemo(() => createCellarService(supabase), [supabase]);
  const wineRegionsService = useMemo(() => creaWineRegionsService(supabase), [supabase]);

  // La geografia (Paese → Regione, con gli alias) si legge una volta per visita. Un
  // errore di rete NON è una regione sconosciuta: lo stato `errore` blocca la scelta
  // e offre di riprovare, invece di far salvare una bottiglia «senza territorio». La
  // promise nel ref garantisce una sola lettura per tentativo anche quando React
  // riesegue l'effetto in sviluppo; `tentativoGeografia` è il solo modo di rifarla.
  const [geografia, setGeografia] = useState<
    | { stato: "non_richiesto" }
    | { stato: "caricamento" }
    | { stato: "disponibile"; geo: Geografia }
    | { stato: "errore"; messaggio: string }
  >(daCantina ? { stato: "non_richiesto" } : { stato: "caricamento" });
  const [tentativoGeografia, setTentativoGeografia] = useState(0);
  const richiestaGeografia = useRef<{
    tentativo: number;
    promessa: ReturnType<typeof wineRegionsService.geografia>;
  } | null>(null);

  useEffect(() => {
    if (daCantina) return;

    if (richiestaGeografia.current?.tentativo !== tentativoGeografia) {
      richiestaGeografia.current = { tentativo: tentativoGeografia, promessa: wineRegionsService.geografia() };
    }
    let attivo = true;

    void richiestaGeografia.current.promessa
      .then((esito) => {
        if (!attivo) return;
        setGeografia(
          esito.ok
            ? { stato: "disponibile", geo: esito.data }
            : { stato: "errore", messaggio: esito.error },
        );
      })
      .catch((errore: unknown) => {
        console.error("[vendi] lettura geografia fallita:", codiceErrore(errore));
        if (attivo) {
          setGeografia({
            stato: "errore",
            messaggio: "Non è stato possibile leggere l'elenco dei paesi e delle regioni.",
          });
        }
      });

    return () => {
      attivo = false;
    };
  }, [daCantina, wineRegionsService, tentativoGeografia]);

  const riprovaGeografia = useCallback(() => {
    setGeografia({ stato: "caricamento" });
    setTentativoGeografia((n) => n + 1);
  }, []);

  const geo = useMemo<Geografia | null>(
    () => (geografia.stato === "disponibile" ? geografia.geo : null),
    [geografia],
  );
  // Un geo vuoto è comunque un oggetto valido per i moduli puri: i suggerimenti non
  // trovano nulla e non inventano nulla finché la geografia non è letta.
  // Le due uscite esplicite non sono un paese né una regione: stanno in flag a parte
  // e valgono solo mentre il valore corrispondente è vuoto.
  const [paeseNonIdentificato, setPaeseNonIdentificato] = useState(false);
  const [regioneNonPresente, setRegioneNonPresente] = useState(false);
  // Una scelta esplicita («Paese non identificato», «Regione non presente») non si sovrascrive in silenzio con un
  // suggerimento OCR/AI/catalogo: con un'uscita attiva la geografia non partecipa alla precompilazione.
  const geoPerSuggerimenti = useMemo<Geografia>(
    () => (geo && !(paeseNonIdentificato || regioneNonPresente) ? geo : { paesi: [], regioni: [] }),
    [geo, paeseNonIdentificato, regioneNonPresente],
  );
  const selezione = useMemo<SelezioneProvenienza>(
    () => ({
      paese: d.paese,
      regione: d.regione,
      paeseNonIdentificato: paeseNonIdentificato && !d.paese,
      regioneNonPresente: regioneNonPresente && !d.regione,
      regioneDichiarata: d.regioneDichiarata,
    }),
    [d.paese, d.regione, d.regioneDichiarata, paeseNonIdentificato, regioneNonPresente],
  );
  const applicaSelezione = useCallback((prossima: SelezioneProvenienza) => {
    setD((s) => ({ ...s, paese: prossima.paese, regione: prossima.regione, regioneDichiarata: prossima.regioneDichiarata }));
    setPaeseNonIdentificato(prossima.paeseNonIdentificato);
    setRegioneNonPresente(prossima.regioneNonPresente);
  }, []);
  const scegliPaeseWizard = useCallback(
    (valore: string) => applicaSelezione(scegliPaese(selezione, valore)),
    [applicaSelezione, selezione],
  );
  const scegliRegioneWizard = useCallback(
    (valore: string) => applicaSelezione(scegliRegione(selezione, valore)),
    [applicaSelezione, selezione],
  );
  const impostaRegioneDichiarataWizard = useCallback(
    (testo: string) => applicaSelezione(impostaRegioneDichiarata(selezione, testo.slice(0, MAX_REGIONE_DICHIARATA))),
    [applicaSelezione, selezione],
  );
  const regioniDelPaeseScelto = useMemo(() => (geo ? regioniDelPaese(geo, d.paese) : []), [geo, d.paese]);
  const validitaGeografica = useMemo(
    () => validitaProvenienza(geo, selezione, { vendita: modalita === "vendita" }),
    [geo, selezione, modalita],
  );
  const regioneValida = daCantina || validitaGeografica.valida;

  const aiService = useMemo(
    () =>
      AI_UI.catalogazione && AZIONI_IA_ABILITATE
        ? createSupabaseAiService(getSupabaseClient())
        : null,
    [],
  );

  // Assistente AI del passo Identificazione (10c).
  const [aiHint, setAiHint] = useState("");
  const [aiSuggerimento, setAiSuggerimento] = useState<CatalogazioneSuggerimento | null>(null);
  const [aiInCorso, setAiInCorso] = useState(false);
  const [aiErrore, setAiErrore] = useState<string | null>(null);
  const [aiBloccata, setAiBloccata] = useState(false);

  const aggiornaAiHint = useCallback((valore: string) => {
    setAiHint(valore);
    setAiBloccata(false);
    setAiErrore(null);
  }, []);

  const chiediSuggerimento = useCallback(async () => {
    const hint = aiHint.trim();
    if (!hint || aiInCorso) return;
    if (!AZIONI_IA_ABILITATE || !aiService) {
      setAiBloccata(true);
      setAiErrore(null);
      return;
    }
    setAiInCorso(true);
    setAiBloccata(false);
    setAiErrore(null);
    try {
      const esito = await aiService.catalogazione({ hint });
      if (esito.ok) {
        setAiSuggerimento(esito.data);
      } else {
        // Il messaggio arriva già mediato: la Edge Function non lascia mai
        // uscire quello del fornitore (7.5), e l'adapter traduce gli stati che
        // il gateway restituisce senza corpo.
        setAiErrore(esito.error);
        setAiSuggerimento(null);
      }
    } finally {
      setAiInCorso(false);
    }
  }, [aiHint, aiInCorso, aiService]);

  const applicaSuggerimento = useCallback(() => {
    if (!aiSuggerimento) return;
    setD((s) => ({
      ...s,
      ...campiDaSuggerimento(aiSuggerimento, s, geoPerSuggerimenti),
    }));
    toast.success(
      geo
        ? "Suggerimenti AI applicati"
        : "Suggerimenti AI applicati, tranne Paese e Regione: l'elenco non è ancora disponibile. Sceglili tu.",
    );
  }, [aiSuggerimento, geo, geoPerSuggerimenti]);

  // -- Fotografa l'etichetta (WI-002) -----------------------------------------
  //
  // Il percorso vive in `useFotoEtichetta`; qui ci sono solo i tre punti di
  // contatto con il wizard. I candidati arrivano dal motore di ricerca (WI-006B: RPC `vini_cerca`, ordinata per pertinenza sul server, con ripiego sulla ricerca limitata lato
  // database (WI-006A: catalogo visibile all'utente + annunci pubblici), la
  // stessa che serve la ricerca manuale; la sorgente è sostituibile.
  const sorgenteEtichetta = useMemo(() => creaMotoreRicerca(supabase), [supabase]);

  // WI-015 — proposta al catalogo di un vino NUOVO: solo con le proposte accese e con consenso esplicito per questa
  // aggiunta. La bozza e la lettura OCR non confermata non producono nulla.
  const [proposteAttive, setProposteAttive] = useState(false);
  const [consensoCatalogo, setConsensoCatalogo] = useState(false);
  const daEtichettaConfermata = useRef(false);
  useEffect(() => {
    let vivo = true;
    void proposteDisponibiliPerNuovoVino(supabase, { autenticato, daCantina: Boolean(bottleUnitId) }).then((v) => {
      if (vivo) setProposteAttive(v);
    });
    return () => {
      vivo = false;
    };
  }, [supabase, autenticato, bottleUnitId]);

  // WI-020: la scheda del catalogo scelta sopravvive finché produttore e nome restano i suoi
  const [schedaScelta, setSchedaScelta] = useState<SchedaScelta | null>(null);
  const schedaValida = schedaAncoraValida(schedaScelta, d);
  // WI-EXECUTION-14: se produttore o nome cambiano la scelta decade, ma non in silenzio e senza perdere i dati personali
  const schedaPersa = schedaDecaduta(schedaScelta, d);

  const applicaEtichetta = useCallback(
    (confermati: CampiConfermati, candidato: CandidatoVino | null) => {
      daEtichettaConfermata.current = true;
      setSchedaScelta(schedaDaCandidato(candidato, "etichetta"));
      setD((s) => ({ ...s, ...campiWizardDaConferma(confermati, candidato, s, geoPerSuggerimenti) }));
      toast.success(
        geo ? "Dati dell'etichetta applicati ai campi" : "Dati dell'etichetta applicati, tranne Paese e Regione: l'elenco non è ancora disponibile.",
      );
    },
    [geo, geoPerSuggerimenti],
  );

  // Ricerca manuale (WI-006A): stessi dati confermati, stesso adattamento ai campi.
  const applicaRicercaManuale = useCallback(
    (confermati: CampiConfermati, candidato: CandidatoVino) => {
      setSchedaScelta(schedaDaCandidato(candidato, "ricerca"));
      setD((s) => ({ ...s, ...campiWizardDaConferma(confermati, candidato, s, geoPerSuggerimenti) }));
      toast.success(
        geo ? "Dati del vino applicati ai campi" : "Dati del vino applicati, tranne Paese e Regione: l'elenco non è ancora disponibile.",
      );
    },
    [geo, geoPerSuggerimenti],
  );

  // WI-EXECUTION-14 / C — ricerca per caratteristiche: la RPC è concessa solo agli utenti con sessione. Il risultato entra nel wizard
  // con `applicaRicercaManuale` (stessa scelta PERSONALE della ricerca per nome).
  const cercaCaratteristiche = useMemo<CercaPerCaratteristiche | null>(
    () => (supabase && autenticato ? (interpretazione, segnale) => cercaPerCaratteristiche(supabase, interpretazione, segnale) : null),
    [supabase, autenticato],
  );
  // WI-EXECUTION-19 / B — il dizionario dei vitigni è quello del catalogo (porta `vitigni_dizionario`), mai una copia nel frontend
  const dizionarioVitigni = useMemo<(() => Promise<IndiceVitigni | null>) | null>(
    () => (supabase && autenticato ? () => leggiDizionarioVitigni(supabase) : null),
    [supabase, autenticato],
  );

  // WI-EXECUTION-12 / F — codice a barre: la porta è il catalogo canonico (RPC `vini_per_codice`), solo per l'utente
  // autenticato. Scegliere un candidato PRECOMPILA i campi con ciò che l'associazione dichiara (produttore, nome, annata e
  // formato se presenti). WI-EXECUTION-14: se l'associazione porta a un'identità canonica (UUID) la scelta diventa la stessa scelta
  // PERSONALE della ricerca per nome e dell'etichetta (`cellar_catalogo_scegli` al salvataggio): anche senza LWIN, mai un collegamento
  // verificato, mai una modifica della scheda condivisa. Senza UUID resta una precompilazione.
  const portaCodici = useMemo(() => (supabase && autenticato ? creaPortaCatalogo(supabase) : null), [supabase, autenticato]);
  const applicaCodiceBarre = useCallback(
    (candidato: CandidatoCodice) => {
      setSchedaScelta(schedaDaCodice(candidato));
      setD((s) => ({
        ...s,
        ...campiWizardDaConferma(
          {
            produttore: candidato.produttore,
            nome: candidato.nome,
            annata: candidato.annata ? String(candidato.annata) : "",
            denominazione: "",
            formato: candidato.formato ?? "",
          },
          null,
          s,
          geoPerSuggerimenti,
        ),
      }));
      toast.success("Dati del vino applicati dal codice a barre. Controllali e completa i campi mancanti.");
    },
    [geoPerSuggerimenti],
  );

  // Riusa l'interfaccia di `ai-catalogo`; esiste solo con le azioni AI accese e
  // parte solo da un gesto esplicito dell'utente nel pannello.
  const assistenzaAiEtichetta = useMemo(
    () => (aiService ? { chiedi: (ocrText: string) => aiService.catalogazione({ ocrText }) } : null),
    [aiService],
  );

  const isVendita = modalita === "vendita";

  // -- Smart Sell Price -------------------------------------------------------
  //
  // Il suggerimento del passo Prezzo. Il calcolo non è qui: è la composizione
  // 1B in `@/lib/price-intelligence/smart-sell-price`, che riusa soglia,
  // mediana, filtro vino/formato, deduplica e copertura senza riscriverli.
  // Qui c'è solo la lettura che gliela fornisce.
  //
  // La sorgente è `ListingService.elencoConEsito()`, cioè `public_listings`:
  // annunci pubblici e attivi, con il filtro `stato = 'attivo'` dentro la vista.
  // L'esito esplicito impedisce di raccontare «zero comparabili» quando invece
  // è fallita la lettura. Lo storico prezzi NON viene letto — il suggerimento
  // nasce dai comparabili ASKING correnti, come la 1B ha deciso, e le vendite non
  // hanno da qui una strada per entrare.
  const wineKeyVino = identitaVino?.wineKey ?? null;
  const formatoVino = identitaVino?.formato ?? null;
  const chiaveSmartPrice =
    isVendita && wineKeyVino && formatoVino
      ? JSON.stringify([wineKeyVino, formatoVino])
      : null;
  const [smartPriceLetto, setSmartPriceLetto] = useState<{
    chiave: string;
    suggerimento: SmartSellPrice;
  } | null>(null);

  useEffect(() => {
    // Una bottiglia non ancora risolta sul catalogo non ha una chiave con cui
    // confrontare gli annunci. Senza client non c'è invece una lettura riuscita.
    // In entrambi i casi lo stato derivato sotto è `non_disponibile` e il campo
    // manuale resta utilizzabile, senza setState sincroni dentro l'effetto.
    if (!chiaveSmartPrice || !wineKeyVino || !formatoVino || !supabase) return;

    let attivo = true;

    void (async () => {
      try {
        const esito = await listingService.elencoConEsito();
        if (!attivo) return;

        // Nessun numero di ripiego e nessun blocco su errore: il passo Prezzo
        // resta utilizzabile a mano. Il mapper distingue l'errore dall'elenco
        // davvero vuoto senza copiare nell'interfaccia il dettaglio PostgREST.
        setSmartPriceLetto({
          chiave: chiaveSmartPrice,
          suggerimento: smartSellPriceDaLettura({
            esito,
            wineKey: wineKeyVino,
            formato: formatoVino,
          }),
        });
      } catch (errore) {
        // Copre errori inattesi del trasporto senza trasformarli in «zero
        // comparabili» e senza impedire l'inserimento manuale.
        console.error("[vendi] comparabili non disponibili:", codiceErrore(errore));
        if (attivo) {
          setSmartPriceLetto({
            chiave: chiaveSmartPrice,
            suggerimento: { stato: "non_disponibile" },
          });
        }
      }
    })();

    return () => {
      attivo = false;
    };
  }, [chiaveSmartPrice, wineKeyVino, formatoVino, listingService, supabase]);

  // La chiave impedisce che il risultato della bottiglia precedente resti
  // visibile mentre cambia vino o formato. `null` rappresenta solo la lettura in
  // corso; le condizioni in cui non si può leggere sono terminali e manuali.
  const smartPrice = useMemo<SmartSellPrice | null>(
    () =>
      !isVendita
        ? null
        : !chiaveSmartPrice || !supabase
          ? { stato: "non_disponibile" }
          : smartPriceLetto?.chiave === chiaveSmartPrice
            ? smartPriceLetto.suggerimento
            : null,
    [isVendita, chiaveSmartPrice, smartPriceLetto, supabase],
  );
  const smartPriceInCorso = Boolean(
    chiaveSmartPrice && supabase && smartPriceLetto?.chiave !== chiaveSmartPrice,
  );

  /**
   * Il prezzo lo scrive l'utente, sempre: digitandolo o applicando il
   * suggerimento. Entrambe le vie passano di qui, ed entrambe valgono come
   * scelta esplicita — è ciò che spegne la conferma del prezzo precedente.
   */
  const impostaPrezzo = useCallback((valore: string) => {
    setPrezzoSceltoDaUtente(true);
    setD((s) => ({ ...s, prezzo: valore }));
  }, []);

  /** L'unico punto in cui il suggerimento entra nel campo prezzo. */
  const usaPrezzoSuggerito = useCallback(() => {
    if (!smartPrice || smartPrice.stato !== "suggerito") return;
    impostaPrezzo(euroDaCents(smartPrice.medianaCents));
    toast.success("Prezzo suggerito applicato");
  }, [smartPrice, impostaPrezzo]);

  const prezzoPrecedenteDaConfermare =
    prezzoPrecedente !== null && !prezzoSceltoDaUtente;
  const confermaPrezzoRichiesta = richiedeConfermaPrezzoPrecedente({
    prezzoPrecedenteCents: prezzoPrecedente,
    sceltaEsplicita: prezzoSceltoDaUtente,
    confermato: prezzoConfermato,
  });

  const steps = isVendita ? VENDITA_STEPS : CATALOGAZIONE_STEPS;
  /** Quanti passi vede davvero l'utente, e a quale è arrivato. */
  const passiVisibili = steps.length - primoPasso;
  const numeroPasso = step - primoPasso + 1;
  const progress = (numeroPasso / passiVisibili) * 100;
  /**
   * Il passo si riconosce dal nome, non da un indice: i due elenchi hanno
   * lunghezze diverse e un passo aggiunto prima di questo sposterebbe in
   * silenzio il guard su una schermata che non ha una Regione.
   */
  const suIdentificazione = steps[step] === "Identificazione";
  const suConsegna = steps[step] === "Consegna";

  /** Lo stato del passo Consegna nella forma che il modulo puro sa leggere. */
  const statoLogistica = useMemo<StatoLogisticaWizard>(
    () => ({
      confezioneOriginaleTipo,
      fotoConfezione: fotoConfezione.map((f) => f.percorso),
      handoffVenditore,
    }),
    [confezioneOriginaleTipo, fotoConfezione, handoffVenditore],
  );
  const logisticaDichiarata = logisticaCompleta(statoLogistica);

  // Il guard sta fuori dall'updater di `setStep`: un updater deve essere puro,
  // e React lo riesegue in sviluppo — un `toast` al suo interno comparirebbe
  // due volte.
  const next = useCallback(() => {
    if (riusoInCorso) return;
    if (suIdentificazione && !regioneValida) {
      toast.error(validitaGeografica.motivo ?? "Scegli Paese e Regione prima di continuare.");
      return;
    }
    if (suIdentificazione && !daCantina) {
      if (!formatoValido(d.formato)) {
        toast.error("Scegli il formato della bottiglia.");
        return;
      }
      if (quantitaDaTesto(d.quantita, MAX_BOTTIGLIE_PER_AGGIUNTA) === null) {
        toast.error(`Indica quante bottiglie aggiungi: da 1 a ${MAX_BOTTIGLIE_PER_AGGIUNTA}.`);
        return;
      }
    }
    if (steps[step] === "Prezzo" && quantitaDaTesto(d.disponibili, maxInVendita) === null) {
      toast.error(`Puoi mettere in vendita da 1 a ${maxInVendita} bottiglie di questo gruppo.`);
      return;
    }
    // Le due domande del passo Consegna si rispondono prima dell'Anteprima
    // perché senza dichiarazione la pubblicazione verrebbe rifiutata dal
    // database: bloccare qui mostra che cosa manca mentre è ancora a schermo,
    // invece di far arrivare un errore all'ultimo pulsante. Le fotografie no:
    // sono facoltative, e "nessuna confezione originale" è una risposta valida.
    if (suConsegna) {
      const manca = messaggioLogisticaMancante(statoLogistica);
      if (manca) {
        toast.error(manca);
        return;
      }
    }
    setStep((corrente) => Math.min(steps.length - 1, corrente + 1));
  }, [
    regioneValida,
    validitaGeografica.motivo,
    statoLogistica,
    suConsegna,
    suIdentificazione,
    steps,
    step,
    daCantina,
    d.formato,
    d.quantita,
    d.disponibili,
    maxInVendita,
    riusoInCorso,
  ]);
  const prev = useCallback(() => setStep((s) => Math.max(primoPasso, s - 1)), [primoPasso]);

  const caricaFoto = useCallback(async (file: File): Promise<boolean> => {
    // Stesso tetto e stessa guardia della griglia: vale anche per chi chiama da fuori (WI-002).
    if (fotoInCorso || foto.length >= MAX_FOTO) {
      toast.error("Hai già raggiunto il numero massimo di foto.");
      return false;
    }
    const client = getSupabaseClient();
    if (!client) {
      // Il nome del provider non aiuta chi sta caricando una foto: la sola cosa
      // vera e utile è che adesso non si può, e che non dipende dalla foto.
      toast.error("Il caricamento delle foto non è disponibile in questo momento.");
      return false;
    }

    setFotoInCorso(true);
    try {
      let percorso: string;
      if (daCantina) {
        const caricata = await caricaMediaPubblico("annunci", file);
        if (!caricata.ok) {
          toast.error(caricata.error);
          return false;
        }
        percorso = caricata.data;
      } else {
        const firma = await firmaUploadFoto(file.type, file.size, "cantina");
        if (!firma.ok) {
          toast.error(firma.error);
          return false;
        }
        const { error } = await client.storage.from(firma.data.bucket)
          .uploadToSignedUrl(firma.data.percorso, firma.data.token, file);
        if (error) {
          console.error("[vendi] upload privato fallito:", codiceErrore(error));
          toast.error("Caricamento non riuscito. Riprova.");
          return false;
        }
        percorso = firma.data.percorso;
      }
      setFoto((f) => [...f, { percorso, anteprima: URL.createObjectURL(file) }]);
      toast.success("Fotografia caricata");
      return true;
    } finally {
      setFotoInCorso(false);
    }
  }, [daCantina, foto.length, fotoInCorso]);

  const rimuoviFoto = useCallback((indice: number) => {
    setFoto((f) => {
      const uscente = f[indice];
      // L'oggetto resta nel bucket: cancellarlo richiederebbe una scrittura
      // aggiuntiva a ogni ripensamento, e un file mai referenziato da nessun
      // annuncio non è raggiungibile se non da chi ne conosce già l'URL. La
      // pulizia dei file orfani è manutenzione, non parte di questa fase.
      //
      // Solo le anteprime `blob:` vanno revocate. Quelle riusate dalla cantina
      // sono URL pubblici del bucket `annunci`: revocarle non fa danno ma non
      // significa niente, e il controllo dice a chi legge che le due specie di
      // anteprima esistono davvero.
      if (uscente?.anteprima.startsWith("blob:")) URL.revokeObjectURL(uscente.anteprima);
      return f.filter((_, i) => i !== indice);
    });
  }, []);

  /**
   * Il tipo di confezione, e ciò che il suo cambio comporta.
   *
   * Tornare a «nessuna confezione originale» svuota le fotografie già scelte:
   * non è una pulizia di cortesia, è l'unica forma che la funzione SQL accetta,
   * che rifiuta con `22023` un array non vuoto senza un tipo reale. Gli oggetti
   * restano nel bucket, come per le fotografie della bottiglia: la pulizia dei
   * file orfani resta manutenzione, non un effetto del ripensamento.
   */
  const impostaConfezioneOriginaleTipo = useCallback((tipo: ConfezioneOriginaleTipo) => {
    setConfezioneOriginaleTipo(tipo);
    if (!ammetteFotoConfezione(tipo)) {
      setFotoConfezione((attuali) => {
        for (const uscente of attuali) {
          if (uscente.anteprima.startsWith("blob:")) URL.revokeObjectURL(uscente.anteprima);
        }
        return [];
      });
    }
  }, []);

  /** Le fotografie della confezione usano la stessa validazione delle foto pubbliche. */
  const caricaFotoConfezione = useCallback(async (file: File) => {
    const client = getSupabaseClient();
    if (!client) {
      toast.error("Il caricamento delle foto non è disponibile in questo momento.");
      return;
    }

    // Il tetto è anche della funzione SQL (`cardinality > 4`): fermarsi qui
    // evita di caricare un oggetto che la dichiarazione poi rifiuterebbe.
    if (fotoConfezione.length >= MAX_FOTO_CONFEZIONE) {
      toast.error(`Puoi caricare al massimo ${MAX_FOTO_CONFEZIONE} fotografie della confezione.`);
      return;
    }

    setFotoConfezioneInCorso(true);
    try {
      const caricata = await caricaMediaPubblico("annunci", file);
      if (!caricata.ok) {
        toast.error(caricata.error);
        return;
      }
      setFotoConfezione((f) => [
        ...f,
        { percorso: caricata.data, anteprima: URL.createObjectURL(file) },
      ]);
      toast.success("Fotografia caricata");
    } finally {
      setFotoConfezioneInCorso(false);
    }
  }, [fotoConfezione.length]);

  const rimuoviFotoConfezione = useCallback((indice: number) => {
    setFotoConfezione((f) => {
      const uscente = f[indice];
      if (uscente?.anteprima.startsWith("blob:")) URL.revokeObjectURL(uscente.anteprima);
      return f.filter((_, i) => i !== indice);
    });
  }, []);

  const datiVendita = useCallback((): DatiVenditaDaCantina | null => {
    if (!bottleUnitId) return null;
    return {
      bottleUnitId,
      condizione: d.condizione as Wine["condizione"],
      conservazione: d.conservazione.trim(),
      storia: d.storia.trim(),
      // Da euro digitati a centesimi interi. Math.round evita che 24.99 * 100
      // diventi 2498.9999999999995 e poi 2498 per troncamento.
      prezzoCents: Math.round(Number(d.prezzo) * 100),
      immagini: foto.map((f) => f.percorso),
    };
  }, [d, foto, bottleUnitId]);

  const datiBottiglia = useCallback((): DatiNuovaBottiglia => {
    return {
      produttore: d.produttore.trim(),
      nome: d.nome.trim(),
      annata: Number(d.annata),
      // WI-EXECUTION-09: valori canonici o vuoti. «Regione non presente» e «Paese non
      // identificato» non arrivano mai al database come testo: sono assenza.
      ...(() => {
        const p = datiProvenienza(selezione);
        return {
          regione: p.regione,
          ...(p.paese ? { paese: p.paese } : {}),
          ...(p.regioneDichiarata ? { regioneDichiarata: p.regioneDichiarata } : {}),
        };
      })(),
      tipo: d.tipo as Wine["tipo"],
      visibilita: modalita === "pubblica" ? "cantina_pubblica" : "privata",
      immagini: foto.map((f) => f.percorso),
      // Assenza e zero restano distinti fino alla RPC: il prezzo dell'annuncio
      // non c'entra, e un campo vuoto non è un costo noto di zero.
      ...acquisizioneDaCampi({
        prezzoEuro: d.prezzoAcquisto,
        data: d.dataAcquisto,
      }),
    };
  }, [d, foto, modalita, selezione]);

  /** Crea la bozza se non esiste ancora, e ne restituisce id e slug. */
  const assicuraBozza = useCallback(async () => {
    if (bozzaId) return { id: bozzaId, slug: null as string | null };

    const dati = datiVendita();
    if (!dati) {
      toast.error("Scegli una bottiglia dalla Cantina prima di metterla in vendita.");
      return null;
    }

    // VP-C: più bottiglie dello stesso gruppo vanno nello stesso annuncio, al
    // prezzo per bottiglia; con una sola resta la porta di sempre.
    const quante = quantitaDaTesto(d.disponibili, maxInVendita) ?? 1;
    const esito =
      quante > 1
        ? await listingService.creaLotto({ ...dati, bottleUnitIds: vendibili.slice(0, quante) })
        : await listingService.crea(dati);
    if (!esito.ok) {
      toast.error(esito.error);
      return null;
    }
    setBozzaId(esito.data.id);
    if (condizioneDichiarata) {
      const dichiarata = await listingService.dichiaraCondizione(esito.data.id, dati.condizione);
      // non blocca la pubblicazione: senza dichiarazione la condizione resta sull'annuncio, non nello storico prezzi
      if (!dichiarata.ok) console.error("[vendi] dichiarazione della condizione non registrata");
    }
    // La cantina è appena cambiata: o è nata una bottiglia, o una che c'era ha
    // ora un annuncio.
    await onCantinaCambiata?.();
    return { id: esito.data.id, slug: esito.data.slug as string | null };
  }, [bozzaId, datiVendita, listingService, onCantinaCambiata, d.disponibili, maxInVendita, vendibili, condizioneDichiarata]);

  const aggiungiInCantina = useCallback(async () => {
    const quantita = quantitaDaTesto(d.quantita, MAX_BOTTIGLIE_PER_AGGIUNTA);
    if (quantita === null || !formatoValido(d.formato)) {
      toast.error("Controlla quantità e formato prima di aggiungere.");
      return false;
    }
    // VP-C: N bottiglie identiche in una sola operazione atomica. Restano N
    // righe, ognuna con la sua posizione, le sue note e la sua degustazione.
    const consensoDato = proposteAttive && consensoCatalogo;
    const esito = await cellarService.aggiungiBottiglie({
      ...datiBottiglia(),
      formato: d.formato,
      quantita,
      idempotencyKey: chiaveAggiunta.current,
      // WI-016: il consenso entra nella stessa transazione che crea le bottiglie; il server non le condiziona mai.
      ...(consensoDato ? { propostaCatalogo: origineConsenso(daEtichettaConfermata.current) } : {}),
      // la scheda scelta (LWIN-7 oppure UUID, con o senza LWIN) accompagna il consenso come indicazione per il curatore
      ...(consensoDato ? (indicazioneProposta(schedaValida) ?? {}) : {}),
    });
    if (!esito.ok) {
      toast.error(esito.error);
      return false;
    }
    // la bottiglia è già salva: la scelta della scheda è un passo a parte, personale e reversibile
    if (schedaValida && supabase && !(await salvaSchedaDellaBottiglia(supabase, esito.data.wineId, schedaValida.codice))) {
      toast.info("La bottiglia è in Cantina. La scheda scelta non è stata salvata: puoi sceglierla dalla Cantina.");
    }
    chiaveAggiunta.current = nuovaChiaveIdempotenza("cantina");
    const avvisoCatalogo = messaggioEsitoProposta(esito.data.catalogo, {
      richiesta: consensoDato,
      ripetuta: esito.data.replay,
    });
    if (avvisoCatalogo) toast.info(avvisoCatalogo);
    const avvisoGeografia = messaggioGeografiaDichiarata(esito.data.geografia);
    if (avvisoGeografia) toast.info(avvisoGeografia);
    await onCantinaCambiata?.();
    const quante = etichettaBottiglie(esito.data.quantita);
    toast.success(
      modalita === "pubblica"
        ? `${quante} nella cantina pubblica`
        : `${quante} nella tua cantina privata`,
    );
    onNavigate("/cantina");
    return true;
  }, [cellarService, datiBottiglia, modalita, onCantinaCambiata, onNavigate, d.quantita, d.formato, proposteAttive, consensoCatalogo, schedaValida, supabase]);

  const pubblica = useCallback(async () => {
    if (riusoInCorso) return;
    if (isVendita && daCantina && !provenienzaCompleta) {
      toast.error("Per mettere in vendita questa bottiglia servono Paese e Regione: completa la provenienza qui sopra.");
      return;
    }
    if (!isVendita) {
      setInviando(true);
      try {
        await aggiungiInCantina();
      } finally {
        setInviando(false);
      }
      return;
    }

    // Un prezzo ereditato da un annuncio precedente non si pubblica finché il
    // venditore non lo guarda. Il campo è già compilato — il lavoro che si
    // risparmia resta risparmiato — ma la conferma è un gesto suo, perché fra
    // il vecchio annuncio e questo può essere passato molto tempo.
    //
    // «Guardarlo» però include averlo cambiato: chi ha digitato un altro
    // numero o ha applicato il suggerimento ha già scelto, e chiedergli di
    // confermare il vecchio prezzo sarebbe chiedergli di confermare un numero
    // che non è più nel campo.
    if (confermaPrezzoRichiesta) {
      toast.error("Conferma il prezzo prima di pubblicare.");
      return;
    }

    // La stessa condizione del passo Consegna, ripetuta qui perché il pulsante
    // "Pubblica" vive sull'Anteprima: chi ci è arrivato prima di rispondere —
    // tornando indietro e cambiando una scelta — riceverebbe altrimenti il
    // rifiuto del database al posto della domanda rimasta aperta.
    const manca = messaggioLogisticaMancante(statoLogistica);
    if (manca) {
      toast.error(manca);
      return;
    }

    setInviando(true);
    try {
      const bozza = await assicuraBozza();
      if (!bozza) return;

      // Bozza → dichiarazione → pubblicazione, in quest'ordine e in serie.
      // Entrambe le porte verso `attivo` pretendono le due dichiarazioni sulla
      // riga, quindi pubblicare prima fallirebbe sempre e in parallelo
      // fallirebbe a volte. Se la dichiarazione non riesce, `listing_pubblica`
      // non viene nemmeno chiamata: l'annuncio resta bozza e nessuno annuncia
      // una pubblicazione che non è avvenuta.
      const esito = await pubblicaConLogistica({
        listingId: bozza.id,
        dichiarazione: normalizzaLogistica(statoLogistica),
        dichiaraLogistica: listingService.dichiaraLogistica,
        pubblica: listingService.pubblica,
      });
      if (!esito.ok) {
        toast.error(esito.error);
        return;
      }

      toast.success("Annuncio pubblicato");
      // La bottiglia passa a "in vendita": lo stato che la cantina mostra è
      // derivato dagli annunci, quindi va riletto.
      await onCantinaCambiata?.();
      // Ritorno in cantina, come in frontend/. In 6b si andava all'annuncio
      // appena creato perché /cantina non era ancora stata portata: quella
      // divergenza, dichiarata allora, si chiude qui.
      onNavigate("/cantina");
    } finally {
      setInviando(false);
    }
  }, [
    aggiungiInCantina,
    assicuraBozza,
    daCantina,
    provenienzaCompleta,
    isVendita,
    onNavigate,
    listingService,
    onCantinaCambiata,
    confermaPrezzoRichiesta,
    statoLogistica,
    riusoInCorso,
  ]);

  const salvaBozza = useCallback(async () => {
    if (riusoInCorso) return;
    if (!isVendita) {
      setInviando(true);
      try {
        await aggiungiInCantina();
      } finally {
        setInviando(false);
      }
      return;
    }

    setInviando(true);
    try {
      const bozza = await assicuraBozza();
      if (!bozza) return;

      // Una bozza resta salvabile incompleta — è il senso di «ci torno dopo» —
      // ma ciò che è già stato scelto va scritto, altrimenti chi riapre la
      // bozza trova il passo vuoto e crede di non averlo mai toccato. La
      // normalizzazione toglie le fotografie quando il tipo non le ammette:
      // non si costruisce uno stato che il database rifiuterebbe.
      const logistica = await salvaLogisticaBozza({
        listingId: bozza.id,
        stato: statoLogistica,
        dichiaraLogistica: listingService.dichiaraLogistica,
      });
      if (!logistica.ok) {
        // Non si dice "Bozza salvata": l'annuncio esiste, la dichiarazione no,
        // e un successo pieno qui sarebbe un successo finto.
        toast.error(logistica.error);
        return;
      }

      toast.success("Bozza salvata");
      // Anche una bozza è visibile in cantina: la bottiglia esiste, e compare
      // fra le proprie senza il distintivo "In vendita" finché non si pubblica.
      // In 6b non c'era una pagina dove mandare l'utente e si restava qui.
      onNavigate("/cantina");
    } finally {
      setInviando(false);
    }
  }, [aggiungiInCantina, assicuraBozza, isVendita, listingService, onNavigate, statoLogistica, riusoInCorso]);

  return {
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
    geo,
    riprovaGeografia,
    selezione,
    regioniDelPaeseScelto,
    scegliPaese: scegliPaeseWizard,
    scegliRegione: scegliRegioneWizard,
    impostaRegioneDichiarata: impostaRegioneDichiarataWizard,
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
    impostaHandoffVenditore: setHandoffVenditore,
    logisticaDichiarata,
    riusoInCorso,
    fotoCantinaDisponibili,
    usaFotoCantina,
    prezzoPrecedente,
    prezzoPrecedenteDaConfermare,
    prezzoConfermato,
    setPrezzoConfermato,
    confermaPrezzoRichiesta,
    inviando,
    bozzaId,
    pubblica,
    salvaBozza,
    aiHint,
    setAiHint: aggiornaAiHint,
    aiSuggerimento,
    aiInCorso,
    aiErrore,
    aiBloccata,
    chiediSuggerimento,
    applicaSuggerimento,
    sorgenteEtichetta,
    applicaEtichetta,
    applicaRicercaManuale,
    cercaCaratteristiche,
    dizionarioVitigni,
    portaCodici,
    applicaCodiceBarre,
    schedaScelta: schedaValida,
    schedaPersa,
    condizioneDichiarata,
    dichiaraCondizione,
    supabase,
    proposteAttive,
    consensoCatalogo,
    setConsensoCatalogo,
    assistenzaAiEtichetta,
  };
}
