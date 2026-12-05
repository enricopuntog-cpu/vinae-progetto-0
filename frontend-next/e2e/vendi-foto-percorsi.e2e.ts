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

  test("se la classe non si legge, «Riprova» conserva bottiglia e modalità, e nient'altro", async ({ browser }, info) => {
    // WI-EXECUTION-03: il guasto è del server (`partner_me`), quindi si provoca nel database dedicato rinominando
    // la funzione; il ripristino è nel `finally`. La console resta fuori dalla diagnostica: qui l'errore è voluto.
    const contesto = await contestoAutenticato(browser, "venditore", opzioniDelProgetto(info));
    const page = await contesto.newPage();
    const destinazione = `/vendi?mode=sell&bottiglia=${bottigliaId}`;
    const urlPulito = new RegExp(`/vendi\\?mode=sell&bottiglia=${bottigliaId}$`);
    const avviso = page.getByTestId("classe-non-verificata");
    const riprova = avviso.getByRole("link", { name: "Riprova" });
    const wizard = page.getByRole("heading", { name: "Vendi la tua bottiglia" });
    let guasto = false;
    const rompi = () => {
      guasto = true; // prima dell'alter: il ripristino parte anche se il comando fallisce dopo averlo applicato
      eseguiSql("alter function public.partner_me() rename to partner_me_e2e_sospesa;");
    };
    const ripristina = () => {
      eseguiSql(`do $$ begin
        if to_regprocedure('public.partner_me_e2e_sospesa()') is not null then
          alter function public.partner_me_e2e_sospesa() rename to partner_me;
        end if;
      end $$;`);
      guasto = false;
    };

    try {
      rompi();
      await page.goto("/vendi?mode=sell&bottiglia=%2F%2Fevil.example&next=https%3A%2F%2Fevil.example");
      await expect(riprova).toHaveAttribute("href", "/vendi?mode=sell");

      await page.goto(`${destinazione}&next=%2F%2Fevil.example&utm_source=x`);
      await expect(riprova).toHaveAttribute("href", destinazione);
      await expect(wizard).toHaveCount(0);

      // Finché il guasto dura, riprovare interroga di nuovo il server e non apre il wizard.
      const nuovaLettura = page.waitForResponse((r) => new URL(r.url()).pathname === "/vendi");
      await riprova.click();
      expect((await nuovaLettura).status()).toBe(200);
      await expect(page).toHaveURL(urlPulito);
      await expect(avviso).toBeVisible();
      await expect(wizard).toHaveCount(0);

      ripristina();
      // La cache dello schema di PostgREST si ricarica in modo asincrono dopo il ripristino.
      await expect(async () => {
        if (await avviso.isVisible()) await riprova.click({ timeout: 2_000 });
        await expect(wizard).toBeVisible({ timeout: 2_000 });
      }).toPass({ timeout: 30_000 });
    } finally {
      if (guasto) ripristina();
    }
    await expect(page).toHaveURL(urlPulito);
    await attendiCaricamento(page);
    expect(statoManifest(await caricaSullaRoutePubblica(page))).toBe("annunci pubblicato");
    await contesto.close();

    // La meta conservata non concede nulla: la bottiglia di un altro resta rifiutata.
    const estraneo = await contestoAutenticato(browser, "altro", opzioniDelProgetto(info));
    const paginaEstraneo = await estraneo.newPage();
    await paginaEstraneo.goto(destinazione);
    await expect(paginaEstraneo.getByText("Questa bottiglia non è nella tua cantina.")).toBeVisible();
    await expect(paginaEstraneo.locator('input[type="file"]')).toHaveCount(0);
    await estraneo.close();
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
