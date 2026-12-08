import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { accedi, passwordFixture, rpc } from "./support/api";
import { contestoAutenticato, opzioniDelProgetto } from "./support/browser";
import { ripristinaFixture } from "./support/db";
import { attendiCaricamento, problemiAccessibilita, senzaScorrimentoOrizzontale } from "./support/pagina";
import { expect, test } from "./support/test";
import { etichettaCorsa, leggiDalDatabase } from "./support/vino";

/**
 * WI-EXECUTION-12 D · esporta e importa la Cantina in CSV da `/cantina`, sulla porta REALE `cellar_bottiglie_aggiungi`
 * dello stack isolato: modello, caricamento, anteprima con stati, conferma, inserimento, rilancio dello stesso file
 * (replay, niente doppioni), stop e ripresa, esportazione, isolamento fra utenti e limite di ritmo del database.
 * Gli utenti sono sintetici (`@e2e-12zk.test`); nessun annuncio e nessuna pubblicazione nascono da un'importazione.
 */

const INTESTAZIONE = "Produttore;Vino;Annata;Regione;Paese;Tipo;Formato;Quantità;Costo per bottiglia (EUR);Data acquisto";

const apri = async (page: Page) => {
  await page.goto("/cantina");
  await attendiCaricamento(page);
  await page.getByTestId("scambio-cantina-dettagli").locator("summary").click();
};

const carica = async (page: Page, nome: string, righe: string[]) => {
  await page.getByLabel("File CSV da importare").setInputFiles({
    name: nome,
    mimeType: "text/csv",
    buffer: Buffer.from([INTESTAZIONE, ...righe].join("\r\n"), "utf8"),
  });
};

const contaBottiglie = (proprietario: string, prefisso: string): number =>
  Number(
    leggiDalDatabase(
      `select count(*) from public.bottle_units bu join public.wines w on w.id = bu.wine_id join auth.users u on u.id = bu.owner_id where u.email = '${proprietario}' and w.nome like '${prefisso}%' and bu.deleted_at is null;`,
    ),
  );

test.describe.serial("Importazione ed esportazione della Cantina in CSV @cross", () => {
  const corsa = etichettaCorsa();
  const nome = (n: string) => `Import ${corsa} ${n}`;
  const PREFISSO = `Import ${corsa}`;
  const EMAIL_ALTRO = "u03@e2e-12zk.test";

  test.beforeAll(() => {
    ripristinaFixture(passwordFixture());
  });

  test("modello, anteprima con stati, conferma e inserimento: privato, senza annunci", async ({ browser, diagnostica }, info) => {
    const contesto = await contestoAutenticato(browser, "altro", opzioniDelProgetto(info));
    const page = await contesto.newPage();
    diagnostica.osserva(page, "altro");
    await apri(page);

    // Modello: si scarica ed è importabile così com'è.
    const [scaricamento] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Scarica il modello" }).click()]);
    const modello = readFileSync(await scaricamento.path(), "utf8");
    expect(modello).toContain("Produttore;Vino;Annata");
    expect(scaricamento.suggestedFilename()).toBe("modello-cantina-vinea.csv");

    await carica(page, "cantina.csv", [
      `Gaja;${nome("Barolo")};2016;Piemonte;IT;Rosso;0,75 L;3;100,00;2024-01-01`,
      `Gaja;${nome("Barolo")};2016;;;Rosso;;1;;`, // doppione nel file
      `Gaja;${nome("Rotto")};xx;;;Rosso;;;;`, // annata non valida
      `Jacquesson;${nome("Cuvée")};2012;Champagne;FR;Bollicine;1,5 L;2;;`,
      `Sassicaia;${nome("Sassicaia")};2019;Toscana;IT;Rosso;;1;;`,
    ]);
    await expect(page.getByText("3 righe pronte, 1 da correggere, 1 doppioni nel file, 0 già in Cantina.")).toBeVisible();
    await expect(page.getByRole("row", { name: /Da correggere/ })).toContainText("annata");
    expect(await senzaScorrimentoOrizzontale(page), "scorrimento orizzontale in /cantina").toBe(true);
    await info.attach(`scambio-anteprima-${info.project.name}.png`, { body: await page.getByTestId("scambio-cantina").screenshot(), contentType: "image/png" });

    // Prima della conferma non è stato scritto nulla.
    expect(contaBottiglie(EMAIL_ALTRO, PREFISSO)).toBe(0);

    await page.getByRole("button", { name: "Importa 6 bottiglie" }).click();
    await expect(page.getByTestId("scambio-rapporto")).toContainText("Aggiunte 6 bottiglie in 3 righe", { timeout: 30_000 });
    await expect(page.getByTestId("scambio-rapporto")).toContainText("2 non importate"); // 1 doppione + 1 da correggere
    await info.attach(`scambio-rapporto-${info.project.name}.png`, { body: await page.getByTestId("scambio-cantina").screenshot(), contentType: "image/png" });

    // Database: bottiglie private, quantità e formati come nel file, nessun annuncio.
    expect(contaBottiglie(EMAIL_ALTRO, PREFISSO)).toBe(6);
    expect(
      leggiDalDatabase(
        `select count(*) from public.bottle_units bu join public.wines w on w.id = bu.wine_id where w.nome like '${PREFISSO}%' and (bu.visibilita <> 'privata' or bu.formato not in ('0,75 L','1,5 L'));`,
      ),
    ).toBe("0");
    expect(leggiDalDatabase(`select count(*) from public.listings l join public.bottle_units bu on bu.id = l.bottle_unit_id join public.wines w on w.id = bu.wine_id where w.nome like '${PREFISSO}%';`)).toBe("0");
    expect(leggiDalDatabase(`select count(*) from public.bottle_units bu join public.wines w on w.id = bu.wine_id where w.nome like '${PREFISSO}%' and bu.formato = '1,5 L';`)).toBe("2");

    // La Cantina si è ricaricata da sola: le schede nuove compaiono senza ricaricare la pagina.
    await expect(page.getByText(nome("Sassicaia")).first()).toBeVisible();
    expect(await problemiAccessibilita(page)).toEqual([]);
    await contesto.close();
  });

  test("lo stesso file rilanciato non crea doppioni: replay, niente bottiglie in più", async ({ browser, diagnostica }, info) => {
    const contesto = await contestoAutenticato(browser, "altro", opzioniDelProgetto(info));
    const page = await contesto.newPage();
    diagnostica.osserva(page, "altro");
    await apri(page);
    await carica(page, "cantina.csv", [
      `Gaja;${nome("Barolo")};2016;Piemonte;IT;Rosso;0,75 L;3;100,00;2024-01-01`,
      `Gaja;${nome("Barolo")};2016;;;Rosso;;1;;`,
      `Gaja;${nome("Rotto")};xx;;;Rosso;;;;`,
      `Jacquesson;${nome("Cuvée")};2012;Champagne;FR;Bollicine;1,5 L;2;;`,
      `Sassicaia;${nome("Sassicaia")};2019;Toscana;IT;Rosso;;1;;`,
    ]);
    // Ora le tre righe sono già in Cantina: l'anteprima lo dice e non le seleziona.
    await expect(page.getByText("0 righe pronte, 1 da correggere, 1 doppioni nel file, 3 già in Cantina.")).toBeVisible();
    await expect(page.getByRole("button", { name: /^Importa 0 bottiglie$/ })).toBeDisabled();
    // L'utente le include di proposito: l'importazione è la stessa, quindi il database risponde replay.
    for (const n of [2, 5, 6]) await page.getByLabel(`Includi la riga ${n}`).check();
    await page.getByRole("button", { name: "Importa 6 bottiglie" }).click();
    await expect(page.getByTestId("scambio-rapporto")).toContainText("Aggiunte 0 bottiglie in 0 righe", { timeout: 30_000 });
    await expect(page.getByTestId("scambio-rapporto")).toContainText("3 righe erano già state importate da questo stesso file e non sono state ripetute");
    expect(contaBottiglie(EMAIL_ALTRO, PREFISSO)).toBe(6);
    await contesto.close();
  });

  test("stop controllato e ripresa: le righe già entrate non si ripetono", async ({ browser, diagnostica }, info) => {
    const contesto = await contestoAutenticato(browser, "altro", opzioniDelProgetto(info));
    const page = await contesto.newPage();
    diagnostica.osserva(page, "altro");
    // Rallenta la porta (solo il tempo di risposta, mai l'esito) per poter fermare l'importazione a metà.
    await page.route("**/rest/v1/rpc/cellar_bottiglie_aggiungi", async (route) => {
      await new Promise((r) => setTimeout(r, 700));
      await route.continue();
    });
    await apri(page);
    const prefisso = `Ripresa ${corsa}`;
    const righe = Array.from({ length: 8 }, (_, i) => `Produttore ${i};${prefisso} ${i};2018;Toscana;IT;Rosso;;1;;`);
    await carica(page, "ripresa.csv", righe);
    await expect(page.getByText("8 righe pronte")).toBeVisible();
    await page.getByRole("button", { name: "Importa 8 bottiglie" }).click();
    await expect(page.getByTestId("scambio-avanzamento")).toBeVisible();
    await expect(page.getByTestId("scambio-avanzamento")).toContainText(/[1-9] di 8 righe trattate/);
    await page.getByTestId("scambio-ferma").click();
    await expect(page.getByTestId("scambio-rapporto")).toContainText("Hai fermato l'importazione", { timeout: 30_000 });
    const dopoStop = contaBottiglie(EMAIL_ALTRO, prefisso);
    expect(dopoStop).toBeGreaterThan(0);
    expect(dopoStop).toBeLessThan(8);

    // Ripresa: lo stesso file con le stesse colonne. Le righe già entrate sono ora «già in Cantina» e non si ripropongono.
    await page.unroute("**/rest/v1/rpc/cellar_bottiglie_aggiungi");
    await carica(page, "ripresa.csv", righe);
    await expect(page.getByText(`${8 - dopoStop} righe pronte`)).toBeVisible();
    await page.getByRole("button", { name: new RegExp(`^Importa ${8 - dopoStop} bottigli`) }).click();
    await expect(page.getByTestId("scambio-rapporto")).toContainText(`Aggiunte ${8 - dopoStop} bottiglie`, { timeout: 30_000 });
    expect(contaBottiglie(EMAIL_ALTRO, prefisso)).toBe(8);
    await contesto.close();
  });

  test("esportazione: solo ciò che è della Cantina, e il file rientra senza perdere i dati", async ({ browser, diagnostica }, info) => {
    const contesto = await contestoAutenticato(browser, "altro", opzioniDelProgetto(info));
    const page = await contesto.newPage();
    diagnostica.osserva(page, "altro");
    await apri(page);
    const [scaricamento] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Esporta la mia Cantina" }).click()]);
    const testo = readFileSync(await scaricamento.path(), "utf8");
    expect(testo.startsWith("﻿")).toBe(true);
    expect(testo).toContain(nome("Barolo"));
    expect(testo).toContain("100,00");
    expect(testo).toContain("1,5 L");
    expect(testo).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/); // nessun identificativo interno

    // Rientro controllato: il file esportato si legge e tutte le sue righe sono già in Cantina.
    await page.getByLabel("File CSV da importare").setInputFiles({ name: "export.csv", mimeType: "text/csv", buffer: Buffer.from(testo, "utf8") });
    await expect(page.getByText(/0 righe pronte, 0 da correggere, 0 doppioni nel file, \d+ già in Cantina\./)).toBeVisible();
    await expect(page.getByRole("button", { name: /^Importa 0 bottiglie$/ })).toBeDisabled();
    await contesto.close();
  });

  test("isolamento: un altro utente non vede né esporta le bottiglie importate", async ({ browser, diagnostica }, info) => {
    const contesto = await contestoAutenticato(browser, "venditore", opzioniDelProgetto(info));
    const page = await contesto.newPage();
    diagnostica.osserva(page, "venditore");
    await apri(page);
    await expect(page.locator("body")).not.toContainText(corsa);
    const bottoneEsporta = page.getByRole("button", { name: "Esporta la mia Cantina" });
    if (await bottoneEsporta.isEnabled()) {
      const [scaricamento] = await Promise.all([page.waitForEvent("download"), bottoneEsporta.click()]);
      expect(readFileSync(await scaricamento.path(), "utf8")).not.toContain(corsa);
    }
    await contesto.close();
  });
});

test.describe("Limite di ritmo del database (porta reale) @smoke", () => {
  test("oltre 30 scritture in una finestra: 429 `rate_limit_exceeded`; il replay di una chiave già entrata passa comunque", async () => {
    ripristinaFixture(passwordFixture());
    const sessione = await accedi("segnalante");
    const corsa = etichettaCorsa();
    const dati = (i: number) => ({
      p_produttore: "Ritmo E2E",
      p_nome: `Ritmo ${corsa} ${i}`,
      p_annata: 2017,
      p_regione: "Toscana",
      p_tipo: "Rosso",
      p_formato: "0,75 L",
      p_quantita: 1,
      p_idempotency_key: `ritmo-${corsa}-${i}`,
      p_visibilita: "privata",
      p_immagini: [],
      p_acquisition_cost_cents: null,
      p_acquired_at: null,
    });
    let primo429: number | null = null;
    let riuscite = 0;
    for (let i = 0; i < 36 && primo429 === null; i += 1) {
      const r = await rpc<{ code?: string }>("cellar_bottiglie_aggiungi", dati(i), sessione);
      if (r.ok) riuscite += 1;
      else if (r.status === 429) {
        primo429 = i;
        expect(r.body).toMatchObject({ code: "rate_limit_exceeded" });
      } else throw new Error(`Esito inatteso: HTTP ${r.status}`);
    }
    // La finestra è fissa al minuto: se è scattata a metà il numero di scritture riuscite può essere minore di 30, mai maggiore.
    expect(primo429, "il limite doveva scattare entro 36 scritture").not.toBeNull();
    expect(riuscite).toBeLessThanOrEqual(30);
    // Una riga già entrata risponde replay anche a limite raggiunto: riprendere un file non consuma quota.
    const replay = await rpc<{ replay?: boolean }>("cellar_bottiglie_aggiungi", dati(0), sessione);
    expect(replay.ok).toBe(true);
    expect(replay.body).toMatchObject({ replay: true });
  });
});
