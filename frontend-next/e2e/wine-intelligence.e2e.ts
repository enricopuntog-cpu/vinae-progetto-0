import sharp from "sharp";
import { accedi, passwordFixture, rpc } from "./support/api";
import { contestoAutenticato, opzioniDelProgetto } from "./support/browser";
import { LWIN_SINGOLO, PRODUTTORE_CANONICO, creaCanonico, impostaProiezione } from "./support/canonico";
import { eseguiSql, ripristinaFixture } from "./support/db";
import { attendiCaricamento, problemiAccessibilita, senzaScorrimentoOrizzontale } from "./support/pagina";
import { expect, test } from "./support/test";
import { scegliProvenienza } from "./support/provenienza";
import {
  etichettaCorsa,
  leggiDalDatabase,
  preparaBottigliaInCantina,
  pubblicaAnnuncioVino,
  type AnnuncioVino,
  type BottigliaPreparata,
} from "./support/vino";
import {
  FONTE,
  PULITO,
  decidiPropostaDaCuratore,
  fotografaBottiglia,
  interruttoreStima,
  interruttoriVerifica,
  istantanea,
  proponiCollegamento,
  proponiDatoDaFonte,
  pulisciWi020,
  rimuoviFotoSintetiche,
  slugDelVino,
  vinoCanonicoConAnnata,
} from "./support/wi020";
import { apriIdentificazione, cerca } from "./support/wizard-ricerca";
import type { Browser, Page, TestInfo } from "@playwright/test";

/**
 * WI-020 · la Wine Intelligence collegata, vista dai suoi consumer veri: scheda vino, fonti e attribuzione, mercato,
 * annuncio, creazione di bottiglia e annuncio, Cantina (elenco e 3D), curatore, pratica di autenticità con la foto
 * consensata, visione e lettura del revisore, ritiro, revoche e «dati insufficienti». Auth, PostgREST, Storage,
 * database, build di produzione e OCR sono quelli veri dello stack E2E dedicato. Dati e fonte sono SINTETICI.
 * Il Sommelier ha una suite sua (`*.sommelier.ts`): richiede l'interfaccia AI accesa in una build separata.
 */

/** Pixel del colore dell'anello di selezione (#B59A63, materiale senza luci): assenti se la scena resta sospesa. */
const pixelDellaScena = async (png: Buffer): Promise<number> => {
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let n = 0;
  for (let i = 0; i < data.length; i += info.channels) {
    const [r, g, b] = [data[i]!, data[i + 1]!, data[i + 2]!];
    if (r > 135 && g > 110 && b < 125 && r - b > 45) n += 1;
  }
  return n;
};

test.describe.serial("WI-020 · Wine Intelligence collegata @smoke @cross", () => {
  const corsa = etichettaCorsa();
  const NOME_COLLEGATO = `Collegato ${corsa}`;
  const NOME_LIBERO = `Libero ${corsa}`;
  const DATO = `Nebbiolo E2E ${corsa}`;
  let collegata: BottigliaPreparata;
  let libera: BottigliaPreparata;
  let annuncioCollegato: AnnuncioVino;
  let annuncioLibero: AnnuncioVino;
  let canonico: { vino: string; annata: string };

  test.beforeAll(async () => {
    ripristinaFixture(passwordFixture());
    expect(pulisciWi020()).toBe(PULITO);
    creaCanonico(corsa);
    canonico = vinoCanonicoConAnnata(2016);
    eseguiSql("update catalog.intake_settings set user_proposals_enabled = true;");
    collegata = await preparaBottigliaInCantina("venditore", { nome: NOME_COLLEGATO, quantita: 2, consensoCatalogo: "manuale" });
    libera = await preparaBottigliaInCantina("venditore", { nome: NOME_LIBERO, annata: 2018 });
    annuncioCollegato = await pubblicaAnnuncioVino("venditore", collegata.bottleUnitIds[0]!, 5200);
    annuncioLibero = await pubblicaAnnuncioVino("venditore", libera.bottleUnitIds[0]!, 4100);
    proponiDatoDaFonte(canonico.vino, DATO);
    proponiCollegamento(collegata.wineId, canonico.annata);
  });

  test.afterAll(async () => {
    await rimuoviFotoSintetiche();
    expect(pulisciWi020(), "nessun residuo e tutti gli interruttori spenti").toBe(PULITO);
  });

  const pagina = async (
    browser: Browser,
    ruolo: "venditore" | "altro" | "adminSenzaRilascio",
    info: TestInfo,
    diagnostica: { osserva: (p: Page, n: string) => void },
  ) => {
    const contesto = await contestoAutenticato(browser, ruolo, opzioniDelProgetto(info));
    const page = await contesto.newPage();
    diagnostica.osserva(page, ruolo);
    return { contesto, page };
  };

  const nelMercato = (page: Page, slug: string) => page.locator(`a[href="/annuncio/${slug}"]`).first();

  test("curatore: vede la provenienza, accetta il dato e attiva il collegamento", async ({ browser, diagnostica }, info) => {
    const { contesto, page } = await pagina(browser, "adminSenzaRilascio", info, diagnostica);
    await page.goto("/admin/catalogo");
    await attendiCaricamento(page);
    await page.getByRole("tab", { name: "Da decidere" }).click();
    const dato = page.locator("li").filter({ hasText: DATO });
    await dato.getByRole("button", { name: "Mostra provenienza" }).click();
    const provenienza = dato.locator('[data-testid^="provenienza-"]');
    await expect(provenienza).toContainText(FONTE.riferimento);
    await expect(provenienza).toContainText(FONTE.licenza);
    await istantanea(page, info, "01-curatore-provenienza");
    await dato.getByRole("button", { name: "Accetta" }).click();
    await expect(page.locator("li").filter({ hasText: DATO })).toHaveCount(0);
    const collegamento = page.locator("li").filter({ hasText: "App:" }).filter({ hasText: NOME_COLLEGATO });
    await collegamento.getByRole("button", { name: "Approva" }).click();
    await expect(collegamento).toHaveCount(0);
    expect(leggiDalDatabase("select concat_ws(' ', (select status from catalog.attribute_claims), (select status from catalog.wine_links));"))
      .toBe("accepted active");
    await contesto.close();
  });

  test("scheda vino: dato, fonte, licenza e attribuzione; il mercato filtra ai soli annunci collegati", async ({ browser, diagnostica }, info) => {
    impostaProiezione(true);
    const { contesto, page } = await pagina(browser, "altro", info, diagnostica);
    await page.goto(`/vino-catalogo/${canonico.vino}`);
    const scheda = page.getByTestId("scheda-catalogo");
    await expect(scheda).toContainText(PRODUTTORE_CANONICO);
    // WI-EXECUTION-19 B: il dato «grapes» non sta più nell'elenco generico: è la composizione dei vitigni, con fonte e licenza.
    const dati = scheda.getByTestId("composizione-vitigni");
    await expect(dati).toContainText(DATO);
    await expect(dati).toContainText(FONTE.nome);
    await expect(dati.getByTestId("composizione-vitigni-fonte")).toContainText(FONTE.attribuzione);
    await expect(dati.getByTestId("composizione-vitigni-fonte")).toContainText(`Licenza: ${FONTE.licenza}`);
    await expect(scheda).toContainText("prezzo richiesto");
    await expect(scheda).not.toContainText(FONTE.riferimento);
    expect(await problemiAccessibilita(page)).toEqual([]);
    expect(await senzaScorrimentoOrizzontale(page)).toBe(true);
    await istantanea(page, info, "02-scheda-vino-dati-e-fonti");

    await scheda.getByRole("link", { name: /Vedi nel mercato gli annunci collegati/ }).click();
    await expect(page.getByTestId("filtro-vino-catalogo")).toContainText("Solo gli annunci collegati");
    await expect(nelMercato(page, annuncioCollegato.slug)).toBeVisible();
    await expect(page.locator(`a[href="/annuncio/${annuncioLibero.slug}"]`)).toHaveCount(0);
    await istantanea(page, info, "03-mercato-filtrato-per-vino");
    await page.getByRole("button", { name: "Mostra tutto il mercato" }).click();
    await expect(nelMercato(page, annuncioLibero.slug)).toBeVisible();

    // annata e formato sono quelli delle bottiglie offerte
    await page.getByTestId("esplora-filters-btn").click();
    await page.getByTestId("filtro-annata").getByRole("button", { name: "2018", exact: true }).click();
    await expect(page.getByTestId("filtro-formato").getByRole("button", { name: "0,75 L" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(nelMercato(page, annuncioLibero.slug)).toBeVisible();
    await expect(page.locator(`a[href="/annuncio/${annuncioCollegato.slug}"]`)).toHaveCount(0);
    await contesto.close();
  });

  test("annuncio: il collegato mostra i dati del vino; quello non collegato resta com'era", async ({ browser, diagnostica }, info) => {
    const { contesto, page } = await pagina(browser, "altro", info, diagnostica);
    await page.goto(`/annuncio/${annuncioCollegato.slug}`);
    const collegato = page.getByTestId("vino-collegato");
    await expect(collegato).toContainText(DATO);
    await expect(collegato).toContainText("non questa singola bottiglia");
    await istantanea(page, info, "04-annuncio-collegato");
    await page.goto(`/annuncio/${annuncioLibero.slug}`);
    await attendiCaricamento(page);
    await expect(page.getByRole("heading", { level: 1 })).toContainText(NOME_LIBERO);
    await page.waitForLoadState("networkidle");
    await expect(page.getByTestId("vino-collegato")).toHaveCount(0);
    await contesto.close();
  });

  test("creazione dell'annuncio: la bottiglia scelta porta con sé l'identità verificata", async ({ browser, diagnostica }, info) => {
    const { contesto, page } = await pagina(browser, "venditore", info, diagnostica);
    await page.goto(`/vendi?mode=sell&bottiglia=${collegata.bottleUnitIds[1]}`);
    await expect(page.getByRole("heading", { name: "Fotografie", exact: true })).toBeVisible();
    await page.getByRole("button", { name: /Continua/ }).click();
    await expect(page.getByRole("heading", { name: "Identificazione", exact: true })).toBeVisible();
    await expect(page.getByTestId("vino-collegato")).toContainText(DATO);
    await istantanea(page, info, "05-crea-annuncio-identita");
    await contesto.close();
  });

  test("Cantina: dati dal catalogo su richiesta, esito della proposta e pannello 3D", async ({ browser, diagnostica }, info) => {
    await decidiPropostaDaCuratore(NOME_COLLEGATO, canonico.vino);
    const { contesto, page } = await pagina(browser, "venditore", info, diagnostica);
    await page.goto("/cantina");
    await attendiCaricamento(page);
    const gruppo = page.locator('[id^="gruppo-"]').filter({ hasText: NOME_COLLEGATO }).first();
    await gruppo.getByRole("button", { name: "Dati dal catalogo" }).click();
    await expect(gruppo.getByTestId("vino-collegato")).toContainText(DATO);
    const altro = page.locator('[id^="gruppo-"]').filter({ hasText: NOME_LIBERO }).first();
    await altro.getByRole("button", { name: "Dati dal catalogo" }).click();
    await expect(altro).toContainText("non c'è ancora un collegamento verificato");
    const proposte = page.getByTestId("proposte-inviate");
    await proposte.locator("summary").click();
    const voce = proposte.locator("li").filter({ hasText: NOME_COLLEGATO });
    await expect(voce).toContainText("Accolta");
    await expect(voce).toContainText("il tuo vino è collegato alla scheda");
    await expect(voce.getByRole("link", { name: "Apri la scheda del catalogo" }))
      .toHaveAttribute("href", `/vino-catalogo/${canonico.vino}`);
    await istantanea(page, info, "06-cantina-dati-ed-esito");

    // 3D: la posizione si crea con le porte vere e la bottiglia si sceglie dalla ricerca, senza cliccare sul canvas
    const venditore = await accedi("venditore");
    const ambiente = await rpc("cellar_ambiente_crea",
      { p_nome: `Cantina ${corsa}`, p_forma: "parete_lineare", p_tema: "classica", p_righe: 4, p_colonne: 4 }, venditore);
    expect(ambiente.ok, `ambiente: HTTP ${ambiente.status}`).toBe(true);
    const modulo = leggiDalDatabase(
      `select m.id from public.cellar_modules m join public.cellar_environments e on e.id = m.environment_id where e.nome = 'Cantina ${corsa}';`);
    // si collocano ENTRAMBE le unità: la ricerca mostra un risultato per bottiglia e il loro ordine non è garantito
    for (const [colonna, unita] of collegata.bottleUnitIds.entries()) {
      const posta = await rpc("cellar_posiziona",
        { p_bottle_unit_id: unita, p_module_id: modulo, p_riga: 0, p_colonna: colonna }, venditore);
      expect(posta.ok, `posizione: HTTP ${posta.status}`).toBe(true);
    }
    // prima di ricaricare: una lettura in volo annullata dalla navigazione risulterebbe un errore di pagina
    await page.waitForLoadState("networkidle");
    await page.reload();
    await attendiCaricamento(page);
    // La scena non deve chiedere nulla fuori da Vinea: il testo 3D di drei scaricava i caratteri da un CDN che la CSP
    // blocca, e la sospensione senza fine lasciava il canvas nero (nessuno scaffale, nessuna bottiglia).
    const richiesteEsterne: string[] = [];
    contesto.on("request", (r) => {
      if (new URL(r.url()).hostname === "cdn.jsdelivr.net") richiesteEsterne.push(r.url());
    });
    // il solo avviso di WebGL della macchina di prova resta ammesso: nessun errore di pagina
    diagnostica.ammetti("GL Driver Message");
    await page.getByTestId("cantina-view-3d").click();
    await page.getByPlaceholder("Produttore, vino, annata…").fill(NOME_COLLEGATO);
    await page.getByRole("button").filter({ hasText: NOME_COLLEGATO }).first().click();
    const pannello = page.getByTestId("bottiglia-selezionata");
    await expect(pannello).toContainText(NOME_COLLEGATO);
    await expect(pannello.getByRole("link", { name: "Apri annuncio" }))
      .toHaveAttribute("href", `/annuncio/${annuncioCollegato.slug}`);
    await pannello.getByRole("button", { name: "Dati dal catalogo" }).click();
    await expect(pannello.getByTestId("vino-collegato")).toContainText(DATO);
    // WebGL effettivo: canvas dimensionato e pixel dorati dell'anello di selezione, disegnato SOLO insieme allo scaffale
    const tela = page.locator("canvas").first();
    await tela.scrollIntoViewIfNeeded();
    const riquadro = (await tela.boundingBox())!;
    expect(Math.min(riquadro.width, riquadro.height), "canvas dimensionato").toBeGreaterThan(250);
    await expect.poll(async () => pixelDellaScena(await tela.screenshot()), { message: "scaffale e selezione disegnati" })
      .toBeGreaterThan(40);
    await expect(page.getByTestId("cantina-3d-modulo")).toContainText("modulo principale");
    await istantanea(page, info, "07-cantina-3d-bottiglia-selezionata");
    expect(richiesteEsterne, "richieste della scena verso un CDN").toEqual([]);
    await contesto.close();
  });

  test("wizard: la scheda scelta resta con la bottiglia, il LWIN va al curatore e la condizione si dichiara", async ({ browser, diagnostica }, info) => {
    const { contesto, page } = await apriIdentificazione(browser, "venditore", info, diagnostica);
    await cerca(page, PRODUTTORE_CANONICO, `Singolo ${corsa}`);
    const candidati = page.getByTestId("ricerca-manuale-candidati");
    await candidati.locator("label", { hasText: `LWIN ${LWIN_SINGOLO}` }).first().click();
    await page.getByRole("button", { name: "Usa questo vino" }).click();
    const nota = page.getByTestId("scheda-scelta");
    await expect(nota).toContainText("scelta privata");
    // cambiando il nome la scelta decade, tornando al nome della scheda ritorna: nessun abbinamento per somiglianza
    const nomeScelto = await page.getByLabel("Nome / Etichetta", { exact: true }).inputValue();
    await page.getByLabel("Nome / Etichetta", { exact: true }).fill(`${nomeScelto} Riserva`);
    await expect(nota).toHaveCount(0);
    await page.getByLabel("Nome / Etichetta", { exact: true }).fill(nomeScelto);
    await expect(nota).toBeVisible();
    await istantanea(page, info, "08-wizard-scheda-scelta");
    await page.getByLabel("Annata", { exact: true }).fill("2016");
    await scegliProvenienza(page, "Italia", "Piemonte");
    const continua = page.getByRole("button", { name: /Continua/ });
    await continua.click();
    await expect(page.getByTestId("condizione-dichiarata")).toContainText("condizione proposta");
    await page.getByRole("button", { name: "Ottimo", exact: true }).click();
    await expect(page.getByTestId("condizione-dichiarata")).toContainText("Hai scelto tu");
    await continua.click();
    await continua.click();
    await page.getByTestId("wizard-proposta-consenso").check();
    await page.getByRole("button", { name: "Aggiungi alla cantina privata", exact: true }).click();
    await page.waitForURL("**/cantina");
    await expect
      .poll(() => leggiDalDatabase(
        `select concat_ws(' ', (select count(*) from public.wine_catalog_selections where lwin7 = '${LWIN_SINGOLO}'),
           (select count(*) from catalog.contributions where identity ->> 'lwin7' = '${LWIN_SINGOLO}'),
           (select count(*) from catalog.wine_links where status = 'active'));`))
      .toBe("1 1 1");
    await contesto.close();
  });

  test("dati insufficienti: la stima lo dichiara, senza un prezzo", async ({ browser, diagnostica }, info) => {
    interruttoreStima(true);
    const { contesto, page } = await pagina(browser, "altro", info, diagnostica);
    await page.goto(`/annuncio/${annuncioCollegato.slug}`);
    await page.getByRole("button", { name: "Stima dalle vendite concluse" }).click();
    const stima = page.getByTestId("stima-prezzo");
    await expect(stima).toContainText("Dati insufficienti");
    await expect(stima).toContainText("Non tiene conto delle condizioni");
    await expect(stima).not.toContainText("mediana");
    await istantanea(page, info, "09-stima-dati-insufficienti");
    interruttoreStima(false);
    await contesto.close();
  });

  test("riferimenti di mercato multi-fonte: blocchi distinti, nessun prezzo imposto, nessun residuo (WI-EXECUTION-15)", async ({ browser, diagnostica }, info) => {
    const annata = Number(leggiDalDatabase(`select annata from public.wines where id = '${collegata.wineId}';`));
    // il caso è autonomo: se il curatore non ha ancora attivato il collegamento proposto, lo attiva qui (stessa porta del catalogo)
    eseguiSql("select catalog.review_wine_link(l.id, 'activate', 'wi015e2e') from catalog.wine_links l where l.status = 'proposed';");
    expect(leggiDalDatabase("select count(*) from catalog.wine_links where status = 'active';")).toBe("1");
    const vino = canonico.vino;
    eseguiSql(`insert into catalog.sources (code, name, license, authorization_status, trust_tier, verified_at)
      values ('WI015E2E', 'Fonte sintetica WI-015 E2E', 'Uso di prova (fixture sintetica)', 'authorized', 2, current_date)
      on conflict (code) do nothing;
      update private.prezzi_settings set valutazione_utenti_enabled = true, riferimenti_multifonte_enabled = true;
      do $$
      declare i int;
      begin
        set local role catalog_curator;
        perform catalog.source_purpose_set('wi015e2e', 'WI015E2E', p, true, 'prova E2E sintetica')
          from unnest(array['prezzi_transazioni', 'prezzi_retail', 'prezzi_asta']) p;
        reset role;
        set local role catalog_loader;
        for i in 1..5 loop
          perform catalog.price_observation_register('wi015e2e', jsonb_build_object('fonte', 'WI015E2E', 'id_osservazione', 't' || i,
            'categoria', 'transazione_conclusa', 'vino_id', '${vino}', 'annata', ${annata}, 'formato_ml', 750, 'valuta', 'eur',
            'importo_cents', 20000 + i * 1000, 'evidenza', 'ev:t' || i, 'osservato_il', now() - interval '12 days'));
        end loop;
        for i in 1..3 loop
          perform catalog.price_observation_register('wi015e2e', jsonb_build_object('fonte', 'WI015E2E', 'id_osservazione', 'r' || i,
            'categoria', 'retail_pubblicato', 'vino_id', '${vino}', 'annata', ${annata}, 'formato_ml', 750, 'valuta', 'eur',
            'importo_cents', 26000 + i * 1000, 'imposte_incluse', true, 'evidenza', 'ev:r' || i, 'osservato_il', now() - interval '8 days'));
          perform catalog.price_observation_register('wi015e2e', jsonb_build_object('fonte', 'WI015E2E', 'id_osservazione', 'a' || i,
            'categoria', 'asta_aggiudicata', 'vino_id', '${vino}', 'annata', ${annata}, 'formato_ml', 750, 'valuta', 'eur',
            'importo_cents', 120000 + i * 1000, 'bottiglie_lotto', 6, 'commissioni_asta_cents', 15000, 'imposte_incluse', false,
            'evidenza', 'ev:a' || i, 'osservato_il', now() - interval '5 days'));
        end loop;
        reset role;
      end $$;`);
    try {
      const { contesto, page } = await pagina(browser, "altro", info, diagnostica);
      await page.goto(`/annuncio/${annuncioCollegato.slug}`);
      await page.getByRole("button", { name: "Stima dalle vendite concluse" }).click();
      const blocchi = page.getByTestId("riferimenti-prezzo");
      await expect(blocchi).toBeVisible();
      // categorie distinte, ognuna col suo nome: la stima è da vendite, il listino e l'asta no
      await expect(blocchi.getByTestId("blocco-realizzato")).toContainText("5");
      await expect(blocchi.getByTestId("blocco-retail")).toContainText("non vendite");
      await expect(blocchi.getByTestId("blocco-aste")).toContainText("commissioni");
      await expect(blocchi.getByTestId("blocco-ingrosso")).toHaveCount(0);
      // sola lettura: nessun gesto per applicare un prezzo
      await expect(page.getByRole("button", { name: /usa (questo )?prezzo/i })).toHaveCount(0);
      expect(await senzaScorrimentoOrizzontale(page)).toBe(true);
      await istantanea(page, info, "09b-riferimenti-multifonte");
      await contesto.close();
    } finally {
      eseguiSql(`begin;
        set local session_replication_role = replica;
        delete from catalog.price_observations where source_id = (select id from catalog.sources where code = 'WI015E2E');
        delete from catalog.source_purposes where source_id = (select id from catalog.sources where code = 'WI015E2E');
        delete from catalog.sources where code = 'WI015E2E';
        set local session_replication_role = origin;
        update private.prezzi_settings set valutazione_utenti_enabled = false, riferimenti_multifonte_enabled = false;
        commit;`);
    }
    expect(leggiDalDatabase("select concat_ws(' ', (select count(*) from catalog.price_observations), (select count(*) from catalog.source_purposes));")).toBe("0 0");
  });

  test("autenticità: pratica, una foto consensata, visione e lettura del revisore sulla stessa versione", async ({ browser, diagnostica }, info) => {
    interruttoriVerifica(true, true);
    await fotografaBottiglia("venditore", libera.bottleUnitIds[0]!);
    const { contesto, page } = await pagina(browser, "venditore", info, diagnostica);
    await page.goto("/cantina");
    await attendiCaricamento(page);
    const gruppo = page.locator('[id^="gruppo-"]').filter({ hasText: NOME_LIBERO }).first();
    await gruppo.getByTestId("verifica-apri").first().click();
    const modulo = gruppo.getByTestId("verifica-bottiglia");
    await modulo.getByLabel("Livello, capsula o etichetta mi sembrano da controllare").check();
    await modulo.getByLabel(/Acconsento a inviare questi soli segnali/).check();
    await modulo.getByRole("button", { name: "Invia la richiesta" }).click();
    const praticaMia = gruppo.getByTestId("verifica-pratica");
    const scelta = praticaMia.getByTestId("verifica-foto-scelta");
    await scelta.getByRole("radio").first().check();
    await scelta.getByRole("checkbox").check();
    await scelta.getByRole("button", { name: "Allega la foto" }).click();
    await expect(praticaMia.getByTestId("verifica-foto-allegata")).toContainText("Non è ancora stata letta");
    // il consenso porta l'impronta dei byte che il browser ha scaricato
    expect(leggiDalDatabase("select sha256_consenso from private.autenticita_foto where revocata_il is null;"))
      .toMatch(/^8e7740e5/);
    await istantanea(page, info, "10-proprietario-foto-consensata");

    const revisore = await pagina(browser, "adminSenzaRilascio", info, diagnostica);
    await revisore.page.goto("/admin/azienda");
    await attendiCaricamento(revisore.page);
    await revisore.page.getByRole("tab", { name: "Verifiche e prezzi" }).click();
    const caso = revisore.page.getByTestId("verifiche-bottiglie").locator("li").filter({ hasText: NOME_LIBERO });
    await caso.getByRole("button", { name: "Mostra la foto" }).click();
    const foto = caso.getByRole("img", { name: "Foto consensata della bottiglia" });
    await expect(foto).toBeVisible();
    await expect.poll(() => foto.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);
    await expect(caso).toContainText("non ancora letta");
    await caso.getByRole("button", { name: "Leggi la foto" }).click();
    const evidenza = caso.getByTestId("evidenza-foto");
    await expect(evidenza).toContainText("Autenticità: non determinabile", { timeout: 60_000 });
    await expect(evidenza).toContainText("annata letta 2019");
    // la copia mostrata e le evidenze nascono dagli stessi byte
    if (!(await foto.isVisible())) await caso.getByRole("button", { name: "Mostra la foto" }).click();
    await expect(evidenza).toContainText("è la stessa versione delle evidenze");
    await istantanea(revisore.page, info, "11-revisore-foto-ed-evidenze");
    expect(leggiDalDatabase(
      "select concat_ws(' ', (select count(*) from private.autenticita_evidenze), (select (count(*) > 0)::text from brain.events where event_type = 'autenticita.visione'));"))
      .toBe("1 true");

    // il revisore chiude: il consenso resta ritirabile anche a funzioni SPENTE
    await revisore.page.getByLabel("Motivo o passo richiesto").fill("Verifica conclusa in prova");
    await caso.getByRole("button", { name: "Chiudi", exact: true }).click();
    await expect(caso).toContainText("chiusa");
    await expect(caso.getByRole("button", { name: "Mostra la foto" })).toHaveCount(0);
    interruttoriVerifica(false, false);
    // prima di ricaricare: una lettura in volo annullata dalla navigazione risulterebbe un errore di pagina
    await page.waitForLoadState("networkidle");
    await page.reload();
    await attendiCaricamento(page);
    const consensi = page.getByTestId("verifica-consensi");
    await expect(consensi).toContainText(NOME_LIBERO);
    await expect(consensi).toContainText("con una foto allegata");
    await istantanea(page, info, "12-ritiro-a-pratica-chiusa-e-funzioni-spente");
    await consensi.getByRole("button", { name: "Ritira" }).click();
    await expect(page.getByTestId("verifica-consensi")).toHaveCount(0);
    expect(leggiDalDatabase(
      "select concat_ws(' ', (select count(*) from private.autenticita_evidenze), (select count(*) from private.autenticita_foto where revocata_il is null));"))
      .toBe("0 0");

    // dopo il ritiro, e a funzioni di nuovo accese, la porta del revisore non consegna più nulla
    interruttoriVerifica(true, true);
    const richiesta = leggiDalDatabase("select id from private.autenticita_richieste order by created_at desc limit 1;");
    const dopo = await revisore.page.evaluate(async (richiestaId) => {
      const r = await fetch("/api/admin/autenticita/foto", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ richiestaId }),
      });
      return [r.status, r.headers.get("content-type") ?? ""];
    }, richiesta);
    expect(dopo[0]).toBe(409);
    expect(dopo[1]).toContain("application/json");
    diagnostica.ammetti("/api/admin/autenticita/foto", "status of 409");
    interruttoriVerifica(false, false);
    await revisore.contesto.close();
    await contesto.close();
  });

  test("revoca: fonte non più autorizzata e collegamento revocato tolgono i dati ai consumer", async ({ browser, diagnostica }, info) => {
    const { contesto, page } = await pagina(browser, "altro", info, diagnostica);
    eseguiSql(`update catalog.sources set authorization_status = 'revoked' where code = '${FONTE.codice}';`);
    await page.goto(`/vino-catalogo/${canonico.vino}`);
    await expect(page.getByTestId("scheda-catalogo")).toContainText(PRODUTTORE_CANONICO);
    await expect(page.getByTestId("scheda-catalogo")).not.toContainText(DATO);
    eseguiSql(`update catalog.sources set authorization_status = 'authorized' where code = '${FONTE.codice}';`);
    eseguiSql(`select catalog.review_wine_link((select id from catalog.wine_links where status = 'active'
      and public_wine_id = (select id from public.wines where slug = '${slugDelVino(collegata.wineId)}')), 'revoke', 'wi020-e2e');`);
    await page.goto(`/annuncio/${annuncioCollegato.slug}`);
    await expect(page.getByRole("heading", { level: 1 })).toContainText(NOME_COLLEGATO);
    await page.waitForLoadState("networkidle");
    await expect(page.getByTestId("vino-collegato")).toHaveCount(0);
    await page.goto(`/esplora?vino=${canonico.vino}`);
    await attendiCaricamento(page);
    // finché la sessione si verifica la pagina ha una copia di sfondo: alla fine l'avviso deve essere uno solo
    await expect(page.getByTestId("filtro-vino-catalogo")).toHaveCount(1);
    await expect(page.getByTestId("filtro-vino-catalogo")).toContainText("Solo gli annunci collegati");
    await expect(page.locator(`a[href="/annuncio/${annuncioCollegato.slug}"]`)).toHaveCount(0);
    impostaProiezione(false);
    await page.goto(`/esplora?vino=${canonico.vino}`);
    await attendiCaricamento(page);
    // finché la sessione si verifica la pagina ha una copia di sfondo: alla fine l'avviso deve essere uno solo
    await expect(page.getByTestId("filtro-vino-catalogo")).toHaveCount(1);
    await expect(page.getByTestId("filtro-vino-catalogo")).toContainText("non è disponibile");
    await istantanea(page, info, "13-revoca-e-catalogo-spento");
    await contesto.close();
  });
});
