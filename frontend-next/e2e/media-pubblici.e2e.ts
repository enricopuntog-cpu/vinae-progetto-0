import { randomBytes } from "node:crypto";
import type { Page, TestInfo } from "@playwright/test";
import { passwordFixture } from "./support/api";
import { contestoAutenticato, opzioniDelProgetto } from "./support/browser";
import { eseguiSql, ripristinaFixture } from "./support/db";
import { pngDaPixel, pngSintetico } from "./support/immagine";
import { attendiCaricamento } from "./support/pagina";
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
});
