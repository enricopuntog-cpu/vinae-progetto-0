import { LWIN_GEMELLO_B, creaCanonico, impostaProiezione } from "./support/canonico";
import { eseguiSql, ripristinaFixture } from "./support/db";
import { expect, test } from "./support/test";
import { PULITO, proponiDatoDaFonte, pulisciWi020 } from "./support/wi020";
import { passwordFixture } from "./support/api";
import { etichettaCorsa, leggiDalDatabase } from "./support/vino";
import { apriIdentificazione } from "./support/wizard-ricerca";

/**
 * WI-ACTIVATION-01 · QA residua della Wine Intelligence (WI-EXECUTION-19 B/E): «Descrivi il vino» con un VITIGNO, nel browser vero
 * dello stack E2E dedicato (desktop, 375 px, WebKit). Il catalogo è acceso solo in prova; il vitigno vale solo sulla composizione
 * DOCUMENTATA da una fonte (qui sintetica), mai sul nome del vino; nessuna scrittura; tutto torna ai valori di partenza.
 */
test.describe.serial("Ricerca per vitigno nel wizard: composizione documentata, nessuna scrittura @smoke @cross", () => {
  const corsa = etichettaCorsa();

  test.beforeAll(() => {
    ripristinaFixture(passwordFixture());
    expect(pulisciWi020()).toBe(PULITO);
    creaCanonico(corsa);
    const vino = leggiDalDatabase(`select id from catalog.wines where lwin7 = '${LWIN_GEMELLO_B}';`).trim();
    proponiDatoDaFonte(vino, "Sangiovese");
    // la revisione del curatore è provata nella suite principale: qui il dato parte già accettato
    eseguiSql(`update catalog.attribute_claims set status = 'accepted', reviewed_by = 'wi-activation-01', reviewed_at = now();`);
    impostaProiezione(true);
  });

  test.afterAll(() => {
    expect(pulisciWi020(), "nessun residuo e tutti gli interruttori spenti").toBe(PULITO);
  });

  test("«sangiovese» trova la scheda con quella composizione documentata; un vitigno non documentato non allarga la ricerca", async ({
    browser,
    diagnostica,
  }, info) => {
    const prima = leggiDalDatabase(
      `select concat_ws(' ', (select count(*) from public.wines), (select count(*) from catalog.wines), (select count(*) from catalog.attribute_claims));`,
    );
    const { contesto, page, richieste } = await apriIdentificazione(browser, "venditore", info, diagnostica);
    await expect(page.getByTestId("ricerca-caratteristiche")).toBeVisible();

    await page.getByTestId("ricerca-caratteristiche-input").fill("sangiovese");
    await page.getByTestId("ricerca-caratteristiche-cerca-btn").click();
    const risultati = page.getByTestId("ricerca-caratteristiche-risultati");
    await expect(risultati).toBeVisible();
    await expect(risultati.locator("label")).toHaveCount(1);
    await expect(risultati).toContainText(`LWIN ${LWIN_GEMELLO_B}`);
    await expect(risultati).toContainText(/Vitigno/);
    await expect(page.getByTestId("ricerca-caratteristiche-interpretazione")).toContainText(/vitigno/i);

    // Un vitigno del dizionario che nessuna fonte documenta su queste schede: nessun risultato, nessun allargamento.
    await page.getByTestId("ricerca-caratteristiche-input").fill("nebbiolo");
    await page.getByTestId("ricerca-caratteristiche-cerca-btn").click();
    await expect(page.getByTestId("ricerca-caratteristiche-nessuno-trovato")).toBeVisible();
    await expect(page.getByTestId("ricerca-caratteristiche-risultati")).toHaveCount(0);

    // Solo POST sulle RPC, nessuna funzione edge, nessuna scrittura.
    expect(richieste.filter((r) => /\/rest\/v1\//.test(r.url) && !/\/rest\/v1\/rpc\//.test(r.url) && r.metodo !== "GET")).toEqual([]);
    expect(richieste.filter((r) => /\/functions\/v1\//.test(r.url))).toEqual([]);
    expect(
      leggiDalDatabase(
        `select concat_ws(' ', (select count(*) from public.wines), (select count(*) from catalog.wines), (select count(*) from catalog.attribute_claims));`,
      ),
    ).toBe(prima);
    await page.waitForLoadState("networkidle");
    await contesto.close();
  });
});
