import { passwordFixture } from "./support/api";
import { contestoAutenticato, opzioniDelProgetto } from "./support/browser";
import { creaCanonico, impostaProiezione } from "./support/canonico";
import { eseguiSql, ripristinaFixture } from "./support/db";
import { attendiCaricamento } from "./support/pagina";
import { expect, test } from "./support/test";
import { etichettaCorsa, leggiDalDatabase, preparaBottigliaInCantina, pubblicaAnnuncioVino } from "./support/vino";
import { PULITO, istantanea, proponiCollegamento, proponiDatoDaFonte, pulisciWi020, vinoCanonicoConAnnata, FONTE } from "./support/wi020";
import type { Page } from "@playwright/test";

/**
 * WI-020 · il Sommelier nel browser, ATTRAVERSO la sua vera Edge Function (ospitata sotto bun, perché lo stack E2E
 * esclude `edge-runtime`) con il gateway vero: ingresso, prenotazione del budget, consuntivo, arresto. Il fornitore AI
 * è SINTETICO: si controlla che cosa riceve. Annuncio, intera Cantina con consenso, revoca, revoca della fonte,
 * AI spenta. Dati, fonte, tariffa e tetti sono sintetici e vengono tolti.
 */

const OSPITE = "http://127.0.0.1:3199";
const TARIFFA = "wi020-e2e-fixture";

type Chiamata = { system: string; prompt: string };
const prova = async (corpo?: { aiAccesa?: boolean; azzera?: boolean }): Promise<{ chiamate: Chiamata[] }> => {
  const r = await fetch(`${OSPITE}/__prova`, corpo ? { method: "POST", body: JSON.stringify(corpo) } : undefined);
  return (await r.json()) as { chiamate: Chiamata[] };
};

const inoltraAllOspite = async (page: Page) => {
  await page.route("**/functions/v1/ai-sommelier", async (route) => {
    const richiesta = route.request();
    const risposta = await route.fetch({ url: `${OSPITE}/functions/v1/ai-sommelier`, headers: await richiesta.allHeaders() });
    await route.fulfill({ response: risposta });
  });
};

const apriTetti = (aperti: boolean) =>
  eseguiSql(aperti
    ? `update private.ai_budget_settings set richieste_giorno = 100, richieste_mese = 100, spesa_giorno_usd = 50, guasti_consecutivi = 0, aperto_fino_a = null;
       insert into private.ai_tariffe (provider, modello, versione, input_per_milione, output_per_milione, valida_dal, inserita_da)
       values ('openai', 'gpt-4.1-mini-2025-04-14', 'sintetica-wi020', 1, 4, now() - interval '1 minute', '${TARIFFA}');`
    // lo storico del Sommelier segue gli utenti con una cascata che la pulizia in modalità replica non esegue
    : `delete from public.sommelier_messaggi;
       delete from private.ai_chiamate; delete from private.ai_tariffe where inserita_da = '${TARIFFA}';
       -- anche gli ingressi: contano per la quota oraria dei nuovi account, che tre progetti di fila esauriscono
       delete from private.ai_porte; delete from private.ai_segnalazioni;
       update private.ai_budget_settings set richieste_giorno = null, richieste_mese = null, spesa_giorno_usd = null;`);

test.describe.serial("WI-020 · Sommelier attraverso la sua Edge Function", () => {
  const corsa = etichettaCorsa();
  const NOME = `Sommelier ${corsa}`;
  const DATO = `Sangiovese E2E ${corsa}`;
  let slugAnnuncio = "";

  test.beforeAll(async () => {
    ripristinaFixture(passwordFixture());
    expect(pulisciWi020()).toBe(PULITO);
    apriTetti(false);
    creaCanonico(corsa);
    const canonico = vinoCanonicoConAnnata(2016);
    const bottiglia = await preparaBottigliaInCantina("venditore", { nome: NOME, quantita: 2 });
    slugAnnuncio = (await pubblicaAnnuncioVino("venditore", bottiglia.bottleUnitIds[0]!, 5200)).slug;
    proponiDatoDaFonte(canonico.vino, DATO);
    proponiCollegamento(bottiglia.wineId, canonico.annata);
    // la revisione del curatore è provata nella suite principale: qui parte già decisa
    eseguiSql(`update catalog.attribute_claims set status = 'accepted', reviewed_by = 'wi020-e2e', reviewed_at = now();
      select catalog.review_wine_link((select id from catalog.wine_links where status = 'proposed'), 'activate', 'wi020-e2e');`);
    impostaProiezione(true);
    apriTetti(true);
    await prova({ aiAccesa: true, azzera: true });
  });

  test.afterAll(async () => {
    await prova({ aiAccesa: true, azzera: true });
    apriTetti(false);
    expect(pulisciWi020()).toBe(PULITO);
  });

  const invia = async (page: Page, testo: string) => {
    await page.getByTestId("sommelier-input").fill(testo);
    await page.getByTestId("sommelier-send").click();
  };

  test("sul vino di un annuncio il fornitore riceve il dato documentato con la fonte", async ({ browser, diagnostica }, info) => {
    const contesto = await contestoAutenticato(browser, "altro", opzioniDelProgetto(info));
    const page = await contesto.newPage();
    diagnostica.osserva(page, "altro");
    await inoltraAllOspite(page);
    await page.goto(`/annuncio/${slugAnnuncio}`);
    await attendiCaricamento(page);
    await page.getByTestId("sommelier-chiedi-vino").click();
    await expect(page.getByTestId("sommelier-panel")).toBeVisible();
    await invia(page, "Che vitigno è?");
    await expect(page.getByTestId("sommelier-messages")).toContainText("Risposta del fornitore sintetico");
    const [chiamata] = (await prova()).chiamate;
    expect(chiamata!.prompt).toContain(DATO);
    expect(chiamata!.prompt).toContain(FONTE.nome);
    expect(chiamata!.prompt).not.toContain(FONTE.riferimento);
    await istantanea(page, info, "20-sommelier-sul-vino");
    await contesto.close();
  });

  test("l'intera Cantina richiede il consenso; revocato, non viene più letta", async ({ browser, diagnostica }, info) => {
    await prova({ azzera: true });
    const contesto = await contestoAutenticato(browser, "venditore", opzioniDelProgetto(info));
    const page = await contesto.newPage();
    diagnostica.osserva(page, "venditore");
    await inoltraAllOspite(page);
    await page.goto("/cantina");
    await attendiCaricamento(page);
    await page.getByTestId("sommelier-chiedi-cantina").click();
    await expect(page.getByTestId("sommelier-consenso-richiesto")).toBeVisible();
    await page.getByTestId("sommelier-consenso-concedi").click();
    await expect(page.getByTestId("sommelier-consenso-attivo")).toBeVisible();
    await invia(page, "Cosa apro stasera?");
    await expect(page.getByTestId("sommelier-messages")).toContainText("Risposta del fornitore sintetico");
    const conConsenso = (await prova()).chiamate.at(-1)!;
    expect(conConsenso.prompt).toContain(NOME);
    expect(conConsenso.prompt).toContain('"datiCatalogo"');
    expect(conConsenso.prompt).toContain(DATO);
    await istantanea(page, info, "21-sommelier-cantina-con-consenso");

    await page.getByTestId("sommelier-consenso-revoca").click();
    await invia(page, "E domani cosa apro?");
    await expect.poll(async () => (await prova()).chiamate.length).toBe(2);
    expect((await prova()).chiamate.at(-1)!.prompt).not.toContain('"datiCatalogo"');
    expect((await prova()).chiamate.at(-1)!.prompt).not.toContain("<<<DATI_VINEA");

    // A pannello chiuso: la scheda in Cantina senza foto mostra il ripiego. L'immagine è lazy e il pannello aperto blocca
    // lo scorrimento, quindi nelle istantanee a pagina intera può comparire come riquadro ancora vuoto.
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("sommelier-panel")).toBeHidden();
    const foto = page.locator('[data-testid^="wine-card-link-"] img').first();
    // scroll esplicito: su WebKit `scrollIntoViewIfNeeded` non muove una scheda con `content-visibility: auto`
    await foto.evaluate((img) => img.scrollIntoView({ block: "center" }));
    await expect.poll(() => foto.evaluate((img: HTMLImageElement) => (img.complete ? img.naturalWidth : 0)),
      { message: "la foto della scheda si carica" }).toBeGreaterThan(0);
    await istantanea(page, info, "23-scheda-cantina-foto");
    await contesto.close();
  });

  test("consensi economici (WI-EXECUTION-19 C): spenti per difetto; il costo solo per la Cantina, con consenso e con le informazioni di mercato", async ({ browser, diagnostica }, info) => {
    await prova({ azzera: true });
    // Vino di un annuncio: le informazioni di mercato si possono dare, il costo di acquisto mai.
    const altro = await contestoAutenticato(browser, "altro", opzioniDelProgetto(info));
    const paginaAnnuncio = await altro.newPage();
    diagnostica.osserva(paginaAnnuncio, "altro");
    await inoltraAllOspite(paginaAnnuncio);
    await paginaAnnuncio.goto(`/annuncio/${slugAnnuncio}`);
    await attendiCaricamento(paginaAnnuncio);
    await paginaAnnuncio.getByTestId("sommelier-chiedi-vino").click();
    await expect(paginaAnnuncio.getByTestId("sommelier-mercato-economia")).not.toBeChecked();
    await expect(paginaAnnuncio.getByTestId("sommelier-mercato-costo")).toHaveCount(0);
    await altro.close();

    // Cantina: senza consenso nessun interruttore; con consenso entrambi spenti, il costo bloccato finché le informazioni di mercato sono spente.
    const contesto = await contestoAutenticato(browser, "venditore", opzioniDelProgetto(info));
    const page = await contesto.newPage();
    diagnostica.osserva(page, "venditore");
    await inoltraAllOspite(page);
    await page.goto("/cantina");
    await attendiCaricamento(page);
    await page.getByTestId("sommelier-chiedi-cantina").click();
    await expect(page.getByTestId("sommelier-consenso-richiesto")).toBeVisible();
    await expect(page.getByTestId("sommelier-mercato")).toHaveCount(0);
    await page.getByTestId("sommelier-consenso-concedi").click();
    await expect(page.getByTestId("sommelier-consenso-attivo")).toBeVisible();
    const economia = page.getByTestId("sommelier-mercato-economia");
    const costo = page.getByTestId("sommelier-mercato-costo");
    await expect(economia).not.toBeChecked();
    await expect(costo).not.toBeChecked();
    await expect(costo).toBeDisabled();
    await economia.check();
    await expect(costo).toBeEnabled();
    await costo.check();
    await expect(costo).toBeChecked();
    // Spegnere le informazioni di mercato blocca di nuovo il costo.
    await economia.uncheck();
    await expect(costo).toBeDisabled();
    // Revocare il consenso alla Cantina toglie gli interruttori economici.
    await page.getByTestId("sommelier-consenso-revoca").click();
    await expect(page.getByTestId("sommelier-mercato")).toHaveCount(0);
    await contesto.close();
  });

  test("fonte revocata: il dato non arriva più; AI spenta: nulla raggiunge il fornitore e l'utente lo sa", async ({ browser, diagnostica }, info) => {
    eseguiSql(`update catalog.sources set authorization_status = 'revoked' where code = '${FONTE.codice}';`);
    await prova({ azzera: true });
    const contesto = await contestoAutenticato(browser, "altro", opzioniDelProgetto(info));
    const page = await contesto.newPage();
    diagnostica.osserva(page, "altro");
    // il rifiuto del server è l'esito atteso di questo caso
    diagnostica.ammetti("/functions/v1/ai-sommelier", "status of 503", "[Phase10] ai-sommelier fallita");
    await inoltraAllOspite(page);
    await page.goto(`/annuncio/${slugAnnuncio}`);
    await attendiCaricamento(page);
    await page.getByTestId("sommelier-chiedi-vino").click();
    await invia(page, "Che vitigno è, adesso?");
    await expect(page.getByTestId("sommelier-messages")).toContainText("Risposta del fornitore sintetico");
    expect((await prova()).chiamate.at(-1)!.prompt).not.toContain(DATO);

    await prova({ aiAccesa: false, azzera: true });
    await invia(page, "E il servizio?");
    await expect(page.getByTestId("sommelier-messages")).toContainText("⚠️");
    expect((await prova()).chiamate).toEqual([]);
    await istantanea(page, info, "22-sommelier-ai-spenta");
    expect(Number(leggiDalDatabase("select count(*) from private.ai_chiamate where conclusa_il is null;"))).toBe(0);
    await contesto.close();
  });
});
