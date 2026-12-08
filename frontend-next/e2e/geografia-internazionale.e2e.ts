import { passwordFixture } from "./support/api";
import { ripristinaFixture } from "./support/db";
import { attendiCaricamento, senzaScorrimentoOrizzontale } from "./support/pagina";
import { scegliPaese, scegliRegione } from "./support/provenienza";
import { expect, test } from "./support/test";
import { PRODUTTORE_E2E, etichettaCorsa, leggiDalDatabase, preparaBottigliaInCantina, pubblicaAnnuncioVino } from "./support/vino";
import { istantanea } from "./support/wi020";
import { apriIdentificazione } from "./support/wizard-ricerca";
import type { Page } from "@playwright/test";

/**
 * WI-EXECUTION-09 · geografia internazionale nel wizard `/vendi`, con Auth, PostgREST, database e browser veri dello
 * stack E2E dedicato (nessun dato reale, nessuna fotografia personale):
 *
 * - il layout approvato dal founder (Produttore | Nome, Annata | Paese, Tipologia | Regione vinicola) su desktop, e
 *   su mobile Paese e Regione adiacenti;
 * - la Regione dipende dal Paese: chiusa finché il Paese manca, solo regioni compatibili, azzerata al cambio di Paese;
 * - un vino di Bordeaux, Mosella, Rioja, California, Mendoza e Australia entra davvero in Cantina e la scheda nel
 *   database porta paese e regione canonici;
 * - regione non presente e paese non identificato: la bottiglia resta nella Cantina personale, nessun territorio
 *   inventato, la dichiarazione dell'utente resta una nota privata.
 */

const etichetta = etichettaCorsa();

// Autonoma: la suite non dipende dagli spec che la precedono per avere gli utenti di prova.
test.beforeAll(() => {
  ripristinaFixture(passwordFixture());
});

const apriIdentificazioneSemplice = async (browser: Parameters<typeof apriIdentificazione>[0], info: Parameters<typeof apriIdentificazione>[2], diagnostica: Parameters<typeof apriIdentificazione>[3]) =>
  apriIdentificazione(browser, "venditore", info, diagnostica);

const riquadro = async (page: Page, selettore: string) => {
  const box = await page.locator(selettore).boundingBox();
  if (!box) throw new Error(`Geometria non disponibile: ${selettore}`);
  return box;
};

/**
 * Percorre il wizard fino all'aggiunta in Cantina privata. Ogni giro aspetta che compaia «Continua» o il pulsante
 * finale: subito dopo la scelta di una tendina Radix il resto della pagina è ancora `aria-hidden` e un conteggio
 * immediato direbbe zero pulsanti.
 */
const aggiungiInCantina = async (page: Page): Promise<void> => {
  const continua = page.getByRole("button", { name: /Continua/ });
  const finale = page.getByRole("button", { name: "Aggiungi alla cantina privata", exact: true });
  for (let passo = 0; passo < 8; passo++) {
    await expect(continua.or(finale)).toBeVisible();
    if (await finale.isVisible()) break;
    await continua.click();
  }
  await expect(finale).toBeVisible();
  await finale.click();
  await page.waitForURL(/\/cantina/);
};

const compila = async (page: Page, nome: string) => {
  await page.getByLabel("Produttore", { exact: true }).fill(PRODUTTORE_E2E);
  await page.getByLabel("Nome / Etichetta", { exact: true }).fill(nome);
  await page.getByLabel("Annata", { exact: true }).fill("2018");
};

const scheda = (nome: string): string =>
  leggiDalDatabase(`select coalesce(paese, '-') || '/' || coalesce(regione, '-') from public.wines where nome = '${nome}';`);

test.describe("Geografia internazionale @cross", () => {
  test("layout e dipendenza: Regione sotto Paese, solo regioni compatibili, cambio paese azzera", async ({ browser, diagnostica }, info) => {
    const { contesto, page } = await apriIdentificazioneSemplice(browser, info, diagnostica);
    const larghezza = page.viewportSize()?.width ?? 1280;

    // --- geometria ---------------------------------------------------------------------------------------------
    const [produttore, nome, annata, paese, tipologia, regione] = await Promise.all(
      ["#vendi-produttore", "#vendi-nome", "#vendi-annata", "#vendi-paese", "#vendi-tipologia", "#vendi-regione"].map((s) => riquadro(page, s)),
    );
    if (larghezza >= 768) {
      expect(Math.abs(produttore.y - nome.y)).toBeLessThan(4);
      expect(Math.abs(annata.y - paese.y)).toBeLessThan(4);
      expect(annata.x).toBeLessThan(paese.x);
      expect(Math.abs(tipologia.y - regione.y)).toBeLessThan(4);
      expect(tipologia.x).toBeLessThan(regione.x);
      // la Regione sta direttamente sotto il Paese
      expect(Math.abs(regione.x - paese.x)).toBeLessThan(2);
      expect(regione.y).toBeGreaterThan(paese.y + paese.height);
      expect(regione.y - (paese.y + paese.height)).toBeLessThan(80);
    } else {
      // mobile: un campo per riga e i due geografici adiacenti, prima della Tipologia
      expect(annata.y).toBeLessThan(paese.y);
      expect(paese.y).toBeLessThan(regione.y);
      expect(regione.y).toBeLessThan(tipologia.y);
      expect(regione.y - (paese.y + paese.height)).toBeLessThan(80);
      expect(Math.abs(paese.x - regione.x)).toBeLessThan(2);
    }
    expect(await senzaScorrimentoOrizzontale(page)).toBe(true);
    await istantanea(page, info, "geografia-01-vuoto");

    // --- dipendenza -------------------------------------------------------------------------------------------
    await expect(page.locator("#vendi-regione")).toBeDisabled();
    await scegliPaese(page, "Francia");
    await expect(page.locator("#vendi-regione")).toBeEnabled();
    await page.locator("#vendi-regione").click();
    for (const attesa of ["Bordeaux", "Borgogna", "Champagne", "Alsazia", "Valle del Rodano"]) {
      await expect(page.getByRole("option", { name: attesa, exact: true })).toBeVisible();
    }
    await expect(page.getByRole("option", { name: "Toscana", exact: true })).toHaveCount(0);
    await expect(page.getByRole("option", { name: "Regione non presente / non la so" })).toBeVisible();
    await page.getByRole("option", { name: "Bordeaux", exact: true }).click();
    await expect(page.locator("#vendi-regione")).toContainText("Bordeaux");
    await istantanea(page, info, "geografia-02-francia-bordeaux");

    // cambio di paese: nessuna regione nascosta o incoerente
    await scegliPaese(page, "Germania");
    await expect(page.locator("#vendi-regione")).not.toContainText("Bordeaux");
    await expect(page.locator("#vendi-regione")).toContainText("Scegli una Regione");
    await page.locator("#vendi-regione").click();
    await expect(page.getByRole("option", { name: "Mosella", exact: true })).toBeVisible();
    await expect(page.getByRole("option", { name: "Rheingau", exact: true })).toBeVisible();
    await expect(page.getByRole("option", { name: "Bordeaux", exact: true })).toHaveCount(0);
    await page.keyboard.press("Escape");

    // le quattro regioni italiane che prima mancavano, e nessuna francese
    await scegliPaese(page, "Italia");
    await page.locator("#vendi-regione").click();
    for (const nuova of ["Basilicata", "Calabria", "Molise", "Valle d'Aosta", "Piemonte", "Toscana"]) {
      await expect(page.getByRole("option", { name: nuova, exact: true })).toBeVisible();
    }
    await expect(page.getByRole("option", { name: "Bordeaux", exact: true })).toHaveCount(0);
    await page.keyboard.press("Escape");

    // la ricerca del paese conosce anche il nome originale della fonte (alias): «Germany» trova Germania
    await page.getByRole("combobox", { name: "Paese di provenienza" }).click();
    await page.getByPlaceholder("Cerca un paese…").fill("Germany");
    await expect(page.getByRole("option", { name: "Germania", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await contesto.close();
  });

  test("senza paese non si prosegue, e il messaggio dice cosa fare", async ({ browser, diagnostica }, info) => {
    const { contesto, page } = await apriIdentificazioneSemplice(browser, info, diagnostica);
    await compila(page, `Senza paese ${etichetta}`);
    const continua = page.getByRole("button", { name: /Continua/ });
    // «Continua» resta spento e il motivo è scritto sotto la Regione, non solo in un toast.
    await expect(continua).toBeDisabled();
    await expect(page.getByTestId("provenienza-motivo")).toContainText("Scegli il Paese di provenienza");
    await scegliPaese(page, "Italia");
    await expect(continua).toBeDisabled();
    await expect(page.getByTestId("provenienza-motivo")).toContainText("Scegli la Regione vinicola");
    await scegliRegione(page, "Piemonte");
    await expect(continua).toBeEnabled();
    await expect(page.getByTestId("provenienza-motivo")).toHaveCount(0);
    await contesto.close();
  });
});

test.describe("Geografia internazionale: inserimento in Cantina", () => {
  const CASI: [string, string, string, string][] = [
    ["Italia", "Piemonte", "IT/Piemonte", "italiano"],
    ["Francia", "Bordeaux", "FR/Bordeaux", "bordeaux"],
    ["Francia", "Borgogna", "FR/Borgogna", "borgogna"],
    ["Germania", "Mosella", "DE/Mosella", "mosella"],
    ["Spagna", "Rioja", "ES/Rioja", "rioja"],
    ["Stati Uniti", "California", "US/California", "california"],
    ["Argentina", "Mendoza", "AR/Mendoza", "mendoza"],
    ["Australia", "South Australia", "AU/South Australia", "australia"],
  ];

  for (const [paese, regione, atteso, sigla] of CASI) {
    test(`un vino ${sigla} entra in Cantina: ${atteso}`, async ({ browser, diagnostica }, info) => {
      const nome = `Geo ${sigla} ${etichetta}`;
      const { contesto, page } = await apriIdentificazioneSemplice(browser, info, diagnostica);
      await compila(page, nome);
      await scegliPaese(page, paese);
      await scegliRegione(page, regione);
      await aggiungiInCantina(page);
      expect(scheda(nome)).toBe(atteso);
      await contesto.close();
    });
  }

  test("regione non presente: la bottiglia resta in Cantina, la regione non si inventa, la dichiarazione è una nota privata", async ({ browser, diagnostica }, info) => {
    const nome = `Geo regione ignota ${etichetta}`;
    const { contesto, page } = await apriIdentificazioneSemplice(browser, info, diagnostica);
    await compila(page, nome);
    await scegliPaese(page, "Italia");
    await page.locator("#vendi-regione").click();
    await page.getByRole("option", { name: "Regione non presente / non la so" }).click();
    await expect(page.locator("#vendi-regione")).toContainText("Regione non presente");
    await page.locator("#vendi-regione-dichiarata").fill("Colline di una zona che non trovo");
    await expect(page.getByTestId("provenienza-per-vendere")).toBeVisible();
    await istantanea(page, info, "geografia-03-regione-non-presente");
    await aggiungiInCantina(page);
    expect(scheda(nome)).toBe("IT/-");
    expect(
      leggiDalDatabase(
        `select coalesce(n.regione_dichiarata, 'nessuna nota') from public.wines w left join public.wine_personal_notes n on n.wine_id = w.id where w.nome = '${nome}';`,
      ),
    ).toBe("Colline di una zona che non trovo");
    expect(leggiDalDatabase(`select count(*) from public.wine_regions where nome ilike '%Colline di una zona%';`)).toBe("0");

    // la bottiglia è in Cantina e si riapre: la regione risulta non indicata
    await page.goto("/cantina");
    await attendiCaricamento(page);
    await expect(page.getByText(nome).first()).toBeVisible();
    await contesto.close();
  });

  test("paese non identificato: nessun paese e nessuna regione, la bottiglia è comunque nella Cantina personale", async ({ browser, diagnostica }, info) => {
    const nome = `Geo paese ignoto ${etichetta}`;
    const { contesto, page } = await apriIdentificazioneSemplice(browser, info, diagnostica);
    await compila(page, nome);
    await page.getByRole("combobox", { name: "Paese di provenienza" }).click();
    await page.getByRole("option", { name: "Paese non identificato" }).click();
    await expect(page.locator("#vendi-regione")).toBeDisabled();
    await istantanea(page, info, "geografia-04-paese-non-identificato");
    await aggiungiInCantina(page);
    expect(scheda(nome)).toBe("-/-");
    expect(leggiDalDatabase(`select count(*) from public.bottle_units b join public.wines w on w.id = b.wine_id where w.nome = '${nome}';`)).toBe("1");
    await contesto.close();
  });

  test("una regione nascosta incoerente non si salva: cambiando paese la scelta precedente non torna", async ({ browser, diagnostica }, info) => {
    const { contesto, page } = await apriIdentificazioneSemplice(browser, info, diagnostica);
    await scegliPaese(page, "Francia");
    await scegliRegione(page, "Bordeaux");
    await scegliPaese(page, "Italia");
    await scegliPaese(page, "Francia");
    await expect(page.locator("#vendi-regione")).not.toContainText("Bordeaux");
    await contesto.close();
  });
});

/**
 * WI-EXECUTION-11 · A.5 / A.6: la vendita di una bottiglia con provenienza incompleta si ferma prima del database
 * e si completa dalla porta autorizzata; Esplora filtra per Paese (URL compatibili con quelli esistenti).
 */
test.describe("Geografia dichiarata: vendita da Cantina e filtro per Paese @cross", () => {
  test("bottiglia con provenienza incompleta: la vendita è intercettata, si completa, poi si può procedere", async ({ browser, diagnostica }, info) => {
    const nome = `Geo da vendere ${etichetta}`;
    const { contesto, page } = await apriIdentificazioneSemplice(browser, info, diagnostica);
    await compila(page, nome);
    await page.getByRole("combobox", { name: "Paese di provenienza" }).click();
    await page.getByRole("option", { name: "Paese non identificato" }).click();
    await aggiungiInCantina(page);
    expect(scheda(nome)).toBe("-/-");

    const bottiglia = leggiDalDatabase(
      `select b.id from public.bottle_units b join public.wines w on w.id = b.wine_id where w.nome = '${nome}' limit 1;`,
    );
    await page.goto(`/vendi?mode=sell&bottiglia=${bottiglia}`);
    await attendiCaricamento(page);
    const pannello = page.getByTestId("provenienza-mancante");
    await expect(pannello).toBeVisible();
    await expect(pannello.getByRole("button", { name: "Salva la provenienza" })).toBeDisabled();
    await istantanea(page, info, "geografia-11-vendita-provenienza-mancante");

    await pannello.getByRole("combobox").first().click();
    await page.getByPlaceholder("Cerca un paese…").fill("Italia");
    await page.getByRole("option", { name: "Italia", exact: true }).click();
    await pannello.getByRole("combobox", { name: "Regione vinicola" }).click();
    await page.getByRole("option", { name: "Piemonte", exact: true }).click();
    await pannello.getByRole("button", { name: "Salva la provenienza" }).click();
    await expect(page.getByTestId("provenienza-mancante")).toHaveCount(0);
    // L'utente e il creatore della scheda: la scheda ora porta Paese e Regione canonici.
    expect(scheda(nome)).toBe("IT/Piemonte");
    await contesto.close();
  });

  test("Esplora: il filtro per Paese tiene solo gli annunci di quel Paese", async ({ browser, diagnostica }, info) => {
    const nome = `Geo esplora ${etichetta}`;
    const bottiglia = await preparaBottigliaInCantina("venditore", { nome });
    await pubblicaAnnuncioVino("venditore", bottiglia.bottleUnitIds[0]!, 4300);
    const { contesto, page } = await apriIdentificazioneSemplice(browser, info, diagnostica);
    await page.goto("/esplora?paese=IT");
    await attendiCaricamento(page);
    await expect(page.getByText(nome).first()).toBeVisible();
    await page.goto("/esplora?paese=FR");
    await attendiCaricamento(page);
    await expect(page.getByText(nome)).toHaveCount(0);
    await senzaScorrimentoOrizzontale(page);
    await contesto.close();
  });
});
