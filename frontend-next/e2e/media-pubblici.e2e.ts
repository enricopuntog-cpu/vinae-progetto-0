import { randomBytes } from "node:crypto";
import type { Page, TestInfo } from "@playwright/test";
import { passwordFixture } from "./support/api";
import { contestoAutenticato, opzioniDelProgetto } from "./support/browser";
import { eseguiSql, ripristinaFixture } from "./support/db";
import { pngDaPixel, pngSintetico } from "./support/immagine";
import { attendiCaricamento } from "./support/pagina";
import { attivaPartner } from "./support/partner";
import { risolviBersaglio } from "./support/stack";
import { expect, test } from "./support/test";
import { etichettaCorsa, preparaBottigliaInCantina } from "./support/vino";

/**
 * WI-018: il caricamento delle foto pubbliche dall'interfaccia vera, su Chromium
 * desktop, Chromium 375 px e WebKit. Dal wizard il file passa dalla route dello
 * stesso sito, il server lo ricodifica e il manifest segue il commit di Storage.
 */
test.describe("Foto pubbliche dal wizard /vendi @smoke @cross", () => {
  const nome = `Barolo E2E-MEDIA ${etichettaCorsa()}`;
  let bottigliaId = "";

  test.beforeAll(async () => {
    ripristinaFixture(passwordFixture());
    bottigliaId = (await preparaBottigliaInCantina("venditore", { nome })).bottleUnitIds[0];
  });

  /** Porta il wizard al passo delle fotografie e consegna il file al suo selettore. */
  const caricaDalWizard = async (page: Page, file: { name: string; mimeType: string; buffer: Buffer }) => {
    await page.goto(`/vendi?mode=sell&bottiglia=${bottigliaId}`);
    await attendiCaricamento(page);
    const titolo = page.getByRole("heading", { name: "Fotografie", exact: true });
    if (!(await titolo.isVisible())) await page.getByRole("button", { name: /Continua/ }).click();
    await expect(titolo).toBeVisible();
    const attesa = page.waitForResponse(
      (r) => new URL(r.url()).pathname === "/api/media-pubblici" && r.request().method() === "POST",
      { timeout: 45_000 },
    );
    await page.locator('input[type="file"]').first().setInputFiles(file);
    return attesa;
  };

  /** Il manifest è confermato e l'oggetto pubblico ha i byte ricodificati dal server. */
  const verificaPubblicata = async (percorso: string, info: TestInfo) => {
    expect(percorso).toMatch(/^[0-9a-f-]{36}\/[0-9a-f-]{36}\.(png|webp|jpg)$/);
    expect(eseguiSql(
      `select stato || ' ' || uscita_incerta || ' ' || (versione is not null) from private.media_pubblici_upload where percorso = '${percorso}';`,
    )).toBe("pubblicato false true");
    const risposta = await fetch(`${risolviBersaglio().apiUrl}/storage/v1/object/public/annunci/${percorso}`);
    expect(risposta.status, info.project.name).toBe(200);
    return { tipo: risposta.headers.get("content-type"), byte: (await risposta.arrayBuffer()).byteLength };
  };

  test("una foto piccola passa dal server e viene pubblicata ricodificata", async ({ browser, diagnostica }, info) => {
    const contesto = await contestoAutenticato(browser, "venditore", opzioniDelProgetto(info));
    const page = await contesto.newPage();
    diagnostica.osserva(page, "venditore");
    const risposta = await caricaDalWizard(page, { name: "fronte.png", mimeType: "image/png", buffer: pngSintetico() });
    expect(risposta.status()).toBe(200);
    const esito = (await risposta.json()) as { ok: boolean; data?: string };
    expect(esito.ok).toBe(true);
    await expect(page.getByText("Fotografia caricata").first()).toBeVisible();
    const oggetto = await verificaPubblicata(esito.data ?? "", info);
    expect(oggetto.tipo).toBe("image/png");
    await contesto.close();
  });

  test("una foto fra 4 e 5 MiB si adatta nel browser e viene pubblicata", async ({ browser, diagnostica }, info) => {
    // Pixel casuali: il PNG non si comprime e supera la soglia di ricezione.
    const grande = pngDaPixel(1200, 1200, randomBytes(1200 * 1200 * 3));
    expect(grande.length).toBeGreaterThan(4 * 1024 * 1024);
    expect(grande.length).toBeLessThanOrEqual(5 * 1024 * 1024);
    const contesto = await contestoAutenticato(browser, "venditore", opzioniDelProgetto(info));
    const page = await contesto.newPage();
    diagnostica.osserva(page, "venditore");
    const risposta = await caricaDalWizard(page, { name: "grande.png", mimeType: "image/png", buffer: grande });
    expect(risposta.status()).toBe(200);
    const esito = (await risposta.json()) as { ok: boolean; data?: string };
    expect(esito.ok).toBe(true);
    const oggetto = await verificaPubblicata(esito.data ?? "", info);
    // Il browser sceglie il formato che sa codificare; al server arriva entro i 4 MiB.
    expect(["image/webp", "image/jpeg"]).toContain(oggetto.tipo);
    await contesto.close();
  });

  test("senza codifica WebP, come in Safari, la foto fra 4 e 5 MiB si pubblica in JPEG", async ({ browser, diagnostica }, info) => {
    const grande = pngDaPixel(1200, 1200, randomBytes(1200 * 1200 * 3));
    const contesto = await contestoAutenticato(browser, "venditore", opzioniDelProgetto(info));
    // La WebKit di Playwright sa codificare WebP, Safari no: per un tipo che
    // non codifica, `toBlob` restituisce PNG. Qui si riproduce quel contratto.
    await contesto.addInitScript(() => {
      const originale = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function (esito, tipo, qualita) {
        originale.call(this, esito, tipo === "image/webp" ? "image/png" : tipo, qualita);
      };
    });
    const page = await contesto.newPage();
    diagnostica.osserva(page, "venditore");
    const risposta = await caricaDalWizard(page, { name: "grande.png", mimeType: "image/png", buffer: grande });
    expect(risposta.status()).toBe(200);
    const esito = (await risposta.json()) as { ok: boolean; data?: string };
    expect(esito.ok).toBe(true);
    expect((await verificaPubblicata(esito.data ?? "", info)).tipo).toBe("image/jpeg");
    await contesto.close();
  });
});

/** WI-018: l'editor della vetrina Partner, dal selettore al salvataggio, anche su WebKit. */
test.describe("Foto pubbliche dall'editor vetrina Partner @smoke @cross", () => {
  test.beforeAll(async () => {
    ripristinaFixture(passwordFixture());
    await attivaPartner("venditore", "1234567890");
  });

  const manifest = (percorso: string): string =>
    eseguiSql(`select stato || ' ' || uscita_incerta || ' ' || (versione is not null)
      from private.media_pubblici_upload where bucket = 'partner-vetrine' and percorso = '${percorso}';`);

  const carica = async (page: Page, idSelettore: string): Promise<string> => {
    const attesa = page.waitForResponse(
      (r) => new URL(r.url()).pathname === "/api/media-pubblici" && r.request().method() === "POST",
      { timeout: 45_000 },
    );
    await page.locator(`#${idSelettore}`).setInputFiles({
      name: `${idSelettore}.png`, mimeType: "image/png", buffer: pngSintetico(),
    });
    const risposta = await attesa;
    expect(risposta.status()).toBe(200);
    const esito = (await risposta.json()) as { ok: boolean; data?: string };
    expect(esito.ok).toBe(true);
    const percorso = esito.data ?? "";
    expect(percorso).toMatch(/^[0-9a-f-]{36}\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.webp$/);
    expect(manifest(percorso)).toBe("pubblicato false true");
    const pubblico = await fetch(`${risolviBersaglio().apiUrl}/storage/v1/object/public/partner-vetrine/${percorso}`);
    expect(pubblico.status).toBe(200);
    expect(pubblico.headers.get("content-type")).toBe("image/webp");
    return percorso;
  };

  const salva = async (page: Page) => {
    await page.getByRole("button", { name: "Salva vetrina" }).click();
    await expect(page.getByText("Vetrina salvata.")).toBeVisible();
  };

  test("carica logo, copertina e fotografia, salva, rilegge e sostituisce il logo", async ({ browser, diagnostica }, info) => {
    const contesto = await contestoAutenticato(browser, "venditore", opzioniDelProgetto(info));
    const page = await contesto.newPage();
    diagnostica.osserva(page, "partner");
    await page.goto("/partner");
    await attendiCaricamento(page);
    await expect(page.getByTestId("vetrina-editor")).toBeVisible();

    const logo = await carica(page, "vetrina-logo");
    await expect(page.getByAltText("Anteprima del logo")).toBeVisible();
    await carica(page, "vetrina-copertina");
    await carica(page, "vetrina-foto");
    await salva(page);

    await page.reload();
    await attendiCaricamento(page);
    for (const alt of ["Anteprima del logo", "Anteprima della copertina", "Anteprima della fotografia 1"]) {
      await expect(page.getByAltText(alt)).toBeVisible();
    }

    const nuovoLogo = await carica(page, "vetrina-logo");
    expect(nuovoLogo).not.toBe(logo);
    await salva(page);
    // Il file sostituito passa dalla porta di rimozione del server.
    await expect.poll(() => eseguiSql(
      `select count(*) from storage.objects where bucket_id = 'partner-vetrine' and name = '${logo}';`,
    )).toBe("0");
    expect(manifest(nuovoLogo)).toBe("pubblicato false true");
    await contesto.close();
  });
});
