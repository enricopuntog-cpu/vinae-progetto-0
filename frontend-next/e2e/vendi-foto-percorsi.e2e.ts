import type { Page } from "@playwright/test";
import { EMAIL, passwordFixture } from "./support/api";
import { contestoAutenticato, opzioniDelProgetto } from "./support/browser";
import { eseguiSql, ripristinaFixture } from "./support/db";
import { pngSintetico } from "./support/immagine";
import { attendiCaricamento } from "./support/pagina";
import { scriviSegreto } from "./support/segreti";
import { expect, test } from "./support/test";
import { etichettaCorsa, preparaBottigliaInCantina } from "./support/vino";

/**
 * WI-EXECUTION-02: quale strada prende una fotografia di `/vendi`, secondo come si arriva alla pagina.
 *
 * La foto va sulla route pubblica del sito (`/api/media-pubblici`) solo se l'URL porta `bottiglia=`; senza, va
 * nell'archivio privato di Cantina. `media-pubblici.e2e.ts` prova la route partendo dall'URL già completo; qui si
 * prova che il contesto sopravvive a come ci si arriva: dal pulsante della Cantina e dopo l'accesso.
 *
 * Il primo caso scrive la password nel modulo: trace, screenshot e video sono spenti per l'intero file, come in
 * `auth-critico.e2e.ts`.
 */
test.use({ trace: "off", screenshot: "off", video: "off" });

test.describe("Foto di /vendi secondo il percorso di arrivo @smoke @cross", () => {
  const nome = `Barolo E2E-PERCORSI ${etichettaCorsa()}`;
  let bottigliaId = "";

  test.beforeAll(async () => {
    ripristinaFixture(passwordFixture());
    bottigliaId = (await preparaBottigliaInCantina("venditore", { nome })).bottleUnitIds[0];
  });

  /** Consegna una foto al passo «Fotografie» e restituisce la risposta della route pubblica. */
  const caricaSullaRoutePubblica = async (page: Page) => {
    await expect(page.getByRole("heading", { name: "Fotografie", exact: true })).toBeVisible();
    const attesa = page.waitForResponse(
      (r) => new URL(r.url()).pathname === "/api/media-pubblici" && r.request().method() === "POST",
      { timeout: 45_000 },
    );
    await page.locator('input[type="file"]').first().setInputFiles({
      name: "fronte.png", mimeType: "image/png", buffer: pngSintetico(),
    });
    const risposta = await attesa;
    expect(risposta.status()).toBe(200);
    const esito = (await risposta.json()) as { ok: boolean; data?: string };
    expect(esito.ok).toBe(true);
    await expect(page.getByText("Fotografia caricata").first()).toBeVisible();
    return esito.data ?? "";
  };

  const statoManifest = (percorso: string): string =>
    eseguiSql(`select bucket || ' ' || stato from private.media_pubblici_upload where percorso = '${percorso}';`);

  test("chi arriva senza sessione torna, dopo l'accesso, alla stessa bottiglia da mettere in vendita", async ({ browser }, info) => {
    const destinazione = `/vendi?mode=sell&bottiglia=${bottigliaId}`;
    const contesto = await browser.newContext(opzioniDelProgetto(info));
    const page = await contesto.newPage();

    await page.goto(destinazione);
    await attendiCaricamento(page);
    await expect(page.getByRole("heading", { name: "Accedi per catalogare o vendere" })).toBeVisible();
    await page.getByRole("link", { name: "Crea un account" }).click();
    await expect(page).toHaveURL(/\/registrati\?/);
    expect(new URL(page.url()).searchParams.get("next")).toBe(destinazione);

    // Chi un account l'ha già passa da /registrati ad «Accedi»: la meta viaggia con il collegamento.
    await attendiCaricamento(page);
    await page.locator('main a[href^="/accedi"]').first().click();
    await expect(page).toHaveURL(/\/accedi\?/);
    await attendiCaricamento(page);
    await page.getByLabel("Email", { exact: true }).fill(EMAIL.venditore);
    await scriviSegreto(page.getByLabel("Password", { exact: true }), passwordFixture());
    await page.getByTestId("accedi-password").click();

    await expect(page).toHaveURL(new RegExp(`/vendi\\?mode=sell&bottiglia=${bottigliaId}$`));
    await attendiCaricamento(page);
    await expect(page.getByRole("heading", { name: "Vendi la tua bottiglia" })).toBeVisible();
    expect(statoManifest(await caricaSullaRoutePubblica(page))).toBe("annunci pubblicato");
    await contesto.close();
  });

  test("«Metti in vendita» dalla Cantina porta la bottiglia e la foto passa dalla route pubblica", async ({ browser, diagnostica }, info) => {
    const contesto = await contestoAutenticato(browser, "venditore", opzioniDelProgetto(info));
    const page = await contesto.newPage();
    diagnostica.osserva(page, "venditore");
    await page.goto("/cantina");
    await attendiCaricamento(page);
    await page.locator(`a[href="/vendi?mode=sell&bottiglia=${bottigliaId}"]`).first().click();
    await expect(page).toHaveURL(new RegExp(`bottiglia=${bottigliaId}`));
    await attendiCaricamento(page);
    expect(statoManifest(await caricaSullaRoutePubblica(page))).toBe("annunci pubblicato");
    await contesto.close();
  });

  test("catalogando senza vendere la foto resta nell'archivio privato, mai sulla route pubblica", async ({ browser, diagnostica }, info) => {
    const contesto = await contestoAutenticato(browser, "venditore", opzioniDelProgetto(info));
    const page = await contesto.newPage();
    diagnostica.osserva(page, "venditore");
    let chiamateRoutePubblica = 0;
    page.on("request", (r) => {
      if (new URL(r.url()).pathname === "/api/media-pubblici") chiamateRoutePubblica += 1;
    });
    await page.goto("/vendi?mode=catalog");
    await attendiCaricamento(page);
    await page.getByRole("button", { name: /Aggiungi alla cantina privata/ }).click();
    await page.getByRole("button", { name: /Continua/ }).click();
    await expect(page.getByRole("heading", { name: "Fotografie", exact: true })).toBeVisible();
    const attesa = page.waitForResponse(
      (r) => r.url().includes("/storage/v1/object/upload/sign/") && r.request().method() === "PUT",
      { timeout: 45_000 },
    );
    await page.locator('input[type="file"]').first().setInputFiles({
      name: "fronte.png", mimeType: "image/png", buffer: pngSintetico(),
    });
    const risposta = await attesa;
    expect(risposta.status()).toBe(200);
    expect(new URL(risposta.url()).pathname).not.toContain("/annunci/");
    await expect(page.getByText("Fotografia caricata").first()).toBeVisible();
    expect(chiamateRoutePubblica).toBe(0);
    await contesto.close();
  });
});
