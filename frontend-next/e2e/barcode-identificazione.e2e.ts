import { randomInt } from "node:crypto";
import { accedi, passwordFixture, rpc } from "./support/api";
import { contestoAutenticato, opzioniDelProgetto } from "./support/browser";
import { RESIDUI_CODICI_ATTESI, conControlloErrato, creaCodici, impostaFonteCodici, pngEan13, residuiCodici, rimuoviCodici, type CodiciFixture } from "./support/codici";
import { impostaProiezione } from "./support/canonico";
import { ripristinaFixture } from "./support/db";
import { attendiCaricamento } from "./support/pagina";
import { scegliProvenienza } from "./support/provenienza";
import { expect, test } from "./support/test";
import { etichettaCorsa, leggiDalDatabase } from "./support/vino";
import { istantanea } from "./support/wi020";
import { apriIdentificazione } from "./support/wizard-ricerca";
import type { Page } from "@playwright/test";

/**
 * WI-EXECUTION-12 / F · ricerca per codice a barre nel passo Identificazione di `/vendi`, con Auth, PostgREST, database
 * e browser veri dello stack E2E dedicato. I GTIN sono SINTETICI (prefisso 999, cifra di controllo valida) e le identità
 * nascono dalle porte del curatore (`gtin_link`), non da INSERT di comodo.
 *
 * - interruttore SPENTO: nessun risultato (RPC e wizard), anonimo rifiutato;
 * - ACCESO: un solo risultato da confermare («È questo»), che PRECOMPILA produttore, nome, annata e formato senza scrivere
 *   nulla; il salvataggio resta quello di sempre e la bottiglia entra davvero in Cantina; il catalogo non cambia;
 * - zeri iniziali (UPC-A a 12 cifre = EAN con zero) trovano lo stesso risultato; più annate/formati restano scelte
 *   esplicite, nessuna preselezionata; un'associazione solo dichiarata è dichiarata tale;
 * - codice assente, errato, associazione ritirata, fonte revocata, identità non pubblicata: nessuna proposta e la via
 *   manuale/OCR resta aperta (il vino si salva a mano);
 * - il codice non esce dall'origine dell'API locale; nessuna scrittura su tabelle;
 * - fotocamera: «Inquadra il codice» c'è solo dove il browser ha BarcodeDetector. Il rilevatore REALE legge un PNG
 *   sintetico di EAN-13 dove esiste; la prova con un rilevatore SIMULATO è dichiarata tale e non vale come fotocamera reale.
 *
 * Fixture e interruttori tornano ai valori di partenza (verificato in `afterAll`).
 */

const ORIGINE_API = new URL(process.env.E2E_SUPABASE_URL ?? "http://127.0.0.1:54321").origin;
const CAMPO_CODICE = "Codice a barre (facoltativo)";

const sezione = (page: Page) => page.getByTestId("lookup-codice-barre");
const cercaCodice = async (page: Page, codice: string) => {
  await sezione(page).getByLabel(CAMPO_CODICE).fill(codice);
  await sezione(page).getByRole("button", { name: "Cerca", exact: true }).click();
};
const esito = (page: Page) => sezione(page).getByRole("status");

/** Percorre il wizard fino all'aggiunta in Cantina privata (stesso giro degli altri spec del wizard). */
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

test.describe.serial("Codici a barre nel wizard: catalogo canonico, conferma esplicita, nessuna scrittura @smoke @cross", () => {
  const corsa = etichettaCorsa();
  const numero = randomInt(1, 900_000_000);
  let f: CodiciFixture;

  const scritture = () =>
    leggiDalDatabase(
      `select concat_ws(' ', (select count(*) from catalog.wines), (select count(*) from catalog.producers),
         (select count(*) from catalog.external_identifiers), (select count(*) from catalog.wine_vintages),
         (select count(*) from catalog.wine_formats), (select count(*) from catalog.canonical_events),
         (select count(*) from public.listings));`,
    );

  test.beforeAll(() => {
    ripristinaFixture(passwordFixture());
    // Residuo di una corsa interrotta: si toglie SOLO ciò che è della fixture; poi il catalogo deve risultare vuoto
    // (altrimenti qualcuno ha lasciato dati altrui e la prova rifiuta di scrivere accanto).
    rimuoviCodici();
    expect(residuiCodici(), "il catalogo canonico dello stack deve essere vuoto prima della prova").toBe(RESIDUI_CODICI_ATTESI);
    f = creaCodici(corsa, numero);
  });

  test.afterAll(() => {
    expect(rimuoviCodici(), "catalogo, interruttore e fonti devono tornare ai valori di partenza").toBe(RESIDUI_CODICI_ATTESI);
  });

  test("interruttore SPENTO: nessun risultato dal codice; l'anonimo è rifiutato; il wizard propone la via manuale", async ({ browser, diagnostica }, info) => {
    impostaProiezione(false);
    const venditore = await accedi("venditore");
    const sessione = await rpc<unknown[]>("vini_per_codice", { p_codice: f.unico }, venditore);
    expect(sessione.ok, `RPC come utente identificato: HTTP ${sessione.status}`).toBe(true);
    expect(sessione.body).toEqual([]);
    const anonimo = await rpc("vini_per_codice", { p_codice: f.unico });
    expect(anonimo.ok).toBe(false);
    expect([401, 403]).toContain(anonimo.status);

    const prima = scritture();
    const { contesto, page } = await apriIdentificazione(browser, "venditore", info, diagnostica);
    await expect(sezione(page)).toBeVisible();
    await cercaCodice(page, f.unico);
    await expect(esito(page)).toContainText("Nessun vino associato a questo codice");
    await expect(esito(page).getByRole("button", { name: /È questo|Scelgo questo/ })).toHaveCount(0);
    // via d'uscita sempre aperta
    await expect(sezione(page).getByRole("button", { name: "Compila a mano" })).toBeVisible();
    await expect(sezione(page).getByRole("button", { name: "Leggi l'etichetta" })).toBeVisible();
    expect(scritture()).toBe(prima);
    await contesto.close();
  });

  test("ACCESO: un solo risultato da confermare, precompila senza scrivere; il salvataggio è quello di sempre e il catalogo non cambia", async ({ browser, diagnostica }, info) => {
    impostaProiezione(true);
    const venditore = await accedi("venditore");
    const diretta = await rpc<Array<{ entita: string; affidabilita: string; produttore: string; nome: string; annata: number; volume_ml: number }>>(
      "vini_per_codice",
      { p_codice: f.unico },
      venditore,
    );
    expect(diretta.ok).toBe(true);
    expect(diretta.body).toHaveLength(1);
    expect(diretta.body[0]).toMatchObject({ entita: "formato", affidabilita: "verificato", nome: f.nomeUnico, annata: 2019, volume_ml: 750 });

    const prima = scritture();
    const { contesto, page, richieste } = await apriIdentificazione(browser, "venditore", info, diagnostica);
    await cercaCodice(page, f.unico);
    const risultati = esito(page).getByRole("listitem");
    await expect(risultati).toHaveCount(1);
    await expect(risultati.first()).toContainText(f.nomeUnico);
    await expect(risultati.first()).toContainText("2019");
    await expect(risultati.first()).not.toContainText("non verificato");
    // La ricerca non ha applicato nulla: i campi sono ancora vuoti finché l'utente non conferma.
    await expect(page.getByLabel("Nome / Etichetta", { exact: true })).toHaveValue("");
    await istantanea(page, info, "codici-01-un-risultato");

    await risultati.first().getByRole("button", { name: "È questo" }).click();
    await expect(page.getByLabel("Produttore", { exact: true })).toHaveValue(/Cantina Codici E2E/);
    await expect(page.getByLabel("Nome / Etichetta", { exact: true })).toHaveValue(f.nomeUnico);
    await expect(page.getByLabel("Annata", { exact: true })).toHaveValue("2019");
    await expect(page.locator("#vendi-formato")).toContainText("0,75");
    expect(scritture(), "scegliere un candidato non scrive nulla").toBe(prima);
    // WI-EXECUTION-14: la conferma collega l'IDENTITÀ canonica (UUID, senza LWIN) come scelta personale, e lo dice.
    const nota = page.getByTestId("scheda-scelta");
    await expect(nota).toBeVisible();
    await expect(nota).toContainText("codice a barre");
    await expect(nota).toContainText("non è un collegamento verificato");
    await expect(nota).toContainText(f.nomeUnico);
    await istantanea(page, info, "codici-01b-scheda-collegata");

    // Il codice è uscito solo verso l'API locale, in POST sulla RPC, mai verso altre origini.
    const conCodice = richieste.filter((r) => r.url.includes(f.unico));
    expect(conCodice, "il codice non deve comparire negli URL").toEqual([]);
    const rpcCodici = richieste.filter((r) => /\/rest\/v1\/rpc\/vini_per_codice/.test(r.url));
    expect(rpcCodici.length).toBeGreaterThan(0);
    expect(rpcCodici.every((r) => r.metodo === "POST" && new URL(r.url).origin === ORIGINE_API)).toBe(true);
    expect(richieste.filter((r) => /\/rest\/v1\//.test(r.url) && !/\/rest\/v1\/rpc\//.test(r.url) && r.metodo !== "GET")).toEqual([]);
    expect(richieste.filter((r) => /\/functions\/v1\//.test(r.url))).toEqual([]);

    // Salvataggio reale: la geografia non viene dal codice, la sceglie l'utente.
    await scegliProvenienza(page, "Italia", "Piemonte");
    await aggiungiInCantina(page);
    expect(
      leggiDalDatabase(`select nome || '|' || annata || '|' || coalesce(paese,'-') || '/' || coalesce(regione,'-') from public.wines where nome = '${f.nomeUnico}';`),
    ).toBe(`${f.nomeUnico}|2019|IT/Piemonte`);
    expect(leggiDalDatabase(`select count(*) from public.bottle_units bu join public.wines w on w.id = bu.wine_id where w.nome = '${f.nomeUnico}';`)).toBe("1");
    // Nessun annuncio, nessun consenso al catalogo, nessuna modifica al catalogo canonico.
    expect(scritture()).toBe(prima);
    // WI-EXECUTION-14: la scelta personale è su UUID (nessun LWIN) e resta dopo la ricarica; non è un collegamento approvato.
    const scelta = `select count(*) from public.wine_catalog_selections s join public.wines w on w.id = s.wine_id
       where w.nome = '${f.nomeUnico}' and s.lwin7 is null and s.catalog_wine_id is not null;`;
    expect(leggiDalDatabase(scelta), "una scelta personale su UUID per la bottiglia salvata").toBe("1");
    await page.reload();
    await attendiCaricamento(page);
    expect(leggiDalDatabase(scelta), "la scelta sopravvive alla ricarica").toBe("1");
    await contesto.close();
  });

  test("zeri iniziali: l'UPC-A a 12 cifre e l'EAN con zero davanti sono lo stesso articolo", async ({ browser, diagnostica }, info) => {
    impostaProiezione(true);
    const venditore = await accedi("venditore");
    for (const forma of [f.zeriIniziali, `0${f.zeriIniziali}`, `00${f.zeriIniziali}`]) {
      const r = await rpc<Array<{ nome: string }>>("vini_per_codice", { p_codice: forma }, venditore);
      expect(r.ok).toBe(true);
      expect(r.body.map((x) => x.nome)).toEqual([f.nomeUnico]);
    }
    const { contesto, page } = await apriIdentificazione(browser, "venditore", info, diagnostica);
    await cercaCodice(page, f.zeriIniziali);
    await expect(esito(page).getByRole("listitem")).toHaveCount(1);
    await expect(esito(page).getByRole("listitem").first()).toContainText(f.nomeUnico);
    await contesto.close();
  });

  test("più annate e formati: scelta esplicita, nessuna preselezionata; l'associazione non verificata è dichiarata tale", async ({ browser, diagnostica }, info) => {
    impostaProiezione(true);
    const venditore = await accedi("venditore");
    const diretta = await rpc<Array<{ entita: string; affidabilita: string; annata: number | null; volume_ml: number | null }>>(
      "vini_per_codice",
      { p_codice: f.multiplo },
      venditore,
    );
    expect(diretta.ok).toBe(true);
    expect(diretta.body).toHaveLength(3);
    // i verificati vengono per primi
    expect(diretta.body.map((r) => r.affidabilita)).toEqual(["verificato", "verificato", "dichiarato"]);
    expect(diretta.body.filter((r) => r.entita === "annata")).toHaveLength(1);

    const prima = scritture();
    const { contesto, page } = await apriIdentificazione(browser, "venditore", info, diagnostica);
    await cercaCodice(page, f.multiplo);
    const risultati = esito(page).getByRole("listitem");
    await expect(risultati).toHaveCount(3);
    await expect(esito(page).getByText("indicato da un utente, non verificato")).toHaveCount(1);
    await expect(page.getByLabel("Nome / Etichetta", { exact: true })).toHaveValue("");
    await istantanea(page, info, "codici-02-piu-risultati");
    // Scelgo il Magnum 2019 (verificato): produttore, nome, annata e formato arrivano da quella riga e non dalle altre.
    const magnum = risultati.filter({ hasText: "1,5" });
    await expect(magnum).toHaveCount(1);
    await magnum.getByRole("button").click();
    await expect(page.getByLabel("Nome / Etichetta", { exact: true })).toHaveValue(f.nomeMultiplo);
    await expect(page.getByLabel("Annata", { exact: true })).toHaveValue("2019");
    await expect(page.locator("#vendi-formato")).toContainText("1,5");
    expect(scritture()).toBe(prima);
    await contesto.close();
  });

  test("assente, errato, ritirato, fonte revocata, identità non pubblicata: nessuna proposta e il vino si salva a mano", async ({ browser, diagnostica }, info) => {
    impostaProiezione(true);
    const venditore = await accedi("venditore");
    for (const [etichetta, codice] of [
      ["assente", f.assente],
      ["ritirato", f.ritirato],
      ["non pubblicato", f.nonPubblicato],
    ] as const) {
      const r = await rpc<unknown[]>("vini_per_codice", { p_codice: codice }, venditore);
      expect(r.ok, etichetta).toBe(true);
      expect(r.body, etichetta).toEqual([]);
    }
    // codice con cifra di controllo errata o ad uso interno: nessuna riga e nessun conteggio consumato
    expect((await rpc<unknown[]>("vini_per_codice", { p_codice: conControlloErrato(f.unico) }, venditore)).body).toEqual([]);
    expect((await rpc<unknown[]>("vini_per_codice", { p_codice: "2000000000008" }, venditore)).body).toEqual([]);

    // Fonte revocata: la riga sparisce; ripristinata torna (il caso è sensibile).
    impostaFonteCodici("revoked");
    const revocata = await rpc<unknown[]>("vini_per_codice", { p_codice: f.fonteRevocata }, venditore);
    expect(revocata.body).toEqual([]);
    impostaFonteCodici("authorized");
    const ripristinata = await rpc<unknown[]>("vini_per_codice", { p_codice: f.fonteRevocata }, venditore);
    expect(ripristinata.body).toHaveLength(1);
    impostaFonteCodici("revoked");

    const prima = scritture();
    const { contesto, page } = await apriIdentificazione(browser, "venditore", info, diagnostica);
    // codice errato: il campo lo dice e «Cerca» resta spento
    const campo = sezione(page).getByLabel(CAMPO_CODICE);
    await campo.fill(conControlloErrato(f.unico));
    await campo.blur();
    await expect(sezione(page).getByRole("alert")).toBeVisible();
    await expect(sezione(page).getByRole("button", { name: "Cerca", exact: true })).toBeDisabled();
    await istantanea(page, info, "codici-03-codice-errato");

    for (const codice of [f.assente, f.ritirato, f.nonPubblicato, f.fonteRevocata]) {
      await cercaCodice(page, codice);
      await expect(esito(page)).toContainText("Nessun vino associato a questo codice");
      await expect(esito(page).getByRole("listitem")).toHaveCount(0);
    }
    expect(scritture()).toBe(prima);

    // La via manuale: si compila a mano e il vino entra in Cantina senza alcuna associazione al codice.
    const nome = `Manuale dopo codice ${corsa}`;
    await sezione(page).getByRole("button", { name: "Compila a mano" }).click();
    await expect(page.getByLabel("Produttore", { exact: true })).toBeFocused();
    await page.getByLabel("Produttore", { exact: true }).fill("Cantina E2E-CRIT");
    await page.getByLabel("Nome / Etichetta", { exact: true }).fill(nome);
    await page.getByLabel("Annata", { exact: true }).fill("2017");
    await scegliProvenienza(page, "Italia", "Toscana");
    await aggiungiInCantina(page);
    expect(leggiDalDatabase(`select count(*) from public.wines where nome = '${nome}';`)).toBe("1");
    expect(scritture(), "il catalogo canonico non cambia con un salvataggio manuale").toBe(prima);
    impostaFonteCodici("authorized");
    await contesto.close();
  });

  test("errore o limite della ricerca: nessun risultato inventato e il wizard resta utilizzabile", async ({ browser, diagnostica }, info) => {
    impostaProiezione(true);
    const { contesto, page } = await apriIdentificazione(browser, "venditore", info, diagnostica);
    diagnostica.ammetti("/rpc/vini_per_codice", "status of 500", "Failed to load resource");
    await page.route("**/rest/v1/rpc/vini_per_codice", (route) => route.fulfill({ status: 500, contentType: "application/json", body: '{"message":"boom"}' }));
    await cercaCodice(page, f.unico);
    await expect(esito(page)).toContainText("non è disponibile ora");
    await expect(esito(page).getByRole("listitem")).toHaveCount(0);
    await expect(page.getByLabel("Nome / Etichetta", { exact: true })).toHaveValue("");
    await page.unroute("**/rest/v1/rpc/vini_per_codice");
    await cercaCodice(page, f.unico);
    await expect(esito(page).getByRole("listitem")).toHaveCount(1);
    await contesto.close();
  });

  test("fotocamera: il pulsante c'è solo dove c'è BarcodeDetector; il rilevatore reale legge un EAN-13 sintetico, altrimenti resta il manuale", async ({ browser, diagnostica }, info) => {
    impostaProiezione(true);
    const { contesto, page } = await apriIdentificazione(browser, "venditore", info, diagnostica);
    const reale = await page.evaluate(() => typeof (window as unknown as { BarcodeDetector?: unknown }).BarcodeDetector === "function");
    const inquadra = sezione(page).getByRole("button", { name: "Inquadra il codice" });
    if (!reale) {
      info.annotations.push({ type: "rilevatore", description: "ASSENTE in questo browser: solo inserimento manuale (nessuna fotocamera reale provata)" });
      await expect(inquadra).toHaveCount(0);
      await cercaCodice(page, f.unico);
      await expect(esito(page).getByRole("listitem")).toHaveCount(1);
      await contesto.close();
      return;
    }
    await expect(inquadra).toBeVisible();
    const png = pngEan13(f.unico.length === 13 ? f.unico : "0000000000000");
    await sezione(page).locator('input[type="file"]').setInputFiles({ name: "ean13-sintetico.png", mimeType: "image/png", buffer: png });
    const campo = sezione(page).getByLabel(CAMPO_CODICE);
    // Il rilevatore del browser decide: se legge, il campo si compila e parte la ricerca; se non legge, lo dice e resta il manuale.
    await expect.poll(async () => (await campo.inputValue()) !== "" || (await esito(page).count()) > 0, { timeout: 15_000 }).toBe(true);
    const letto = (await campo.inputValue()) === f.unico;
    info.annotations.push({
      type: "rilevatore",
      description: letto
        ? "REALE: BarcodeDetector del browser ha letto il PNG sintetico dell'EAN-13 (immagine di prova, non una fotocamera)"
        : "PRESENTE ma NON ha letto il PNG sintetico: resta il manuale",
    });
    if (letto) await expect(esito(page).getByRole("listitem")).toHaveCount(1);
    else await expect(esito(page)).toContainText(/Non sono riuscito a leggere|Nessun vino/);
    await contesto.close();
  });

  test("dopo la scelta, cambiare nome fa decadere il collegamento dichiarandolo; il dato dell'utente resta e il salvataggio non collega", async ({ browser, diagnostica }, info) => {
    impostaProiezione(true);
    const { contesto, page } = await apriIdentificazione(browser, "venditore", info, diagnostica);
    await cercaCodice(page, f.unico);
    await esito(page).getByRole("button", { name: "È questo" }).click();
    await expect(page.getByTestId("scheda-scelta")).toBeVisible();
    // annata e formato non sono l'identità: la scelta resta
    await page.getByLabel("Annata", { exact: true }).fill("2018");
    await expect(page.getByTestId("scheda-scelta")).toBeVisible();

    const nuovoNome = `${f.nomeUnico} modificato`;
    await page.getByLabel("Nome / Etichetta", { exact: true }).fill(nuovoNome);
    await expect(page.getByTestId("scheda-scelta")).toHaveCount(0);
    await expect(page.getByTestId("scheda-scelta-decaduta")).toContainText("non è più collegata");
    await expect(page.getByLabel("Nome / Etichetta", { exact: true })).toHaveValue(nuovoNome);
    await istantanea(page, info, "codici-04-scelta-decaduta");

    await scegliProvenienza(page, "Italia", "Piemonte");
    await aggiungiInCantina(page);
    expect(leggiDalDatabase(`select count(*) from public.wines where nome = '${nuovoNome}';`)).toBe("1");
    expect(
      leggiDalDatabase(`select count(*) from public.wine_catalog_selections s join public.wines w on w.id = s.wine_id where w.nome = '${nuovoNome}';`),
      "nessun collegamento per somiglianza di nome",
    ).toBe("0");
    await contesto.close();
  });

  test("SIMULATO: con un rilevatore finto che restituisce il codice, il flusso immagine → ricerca → conferma funziona (non è la fotocamera reale)", async ({ browser, diagnostica }, info) => {
    impostaProiezione(true);
    info.annotations.push({ type: "rilevatore", description: "SIMULATO (window.BarcodeDetector sostituito): prova la logica della UI, non una lettura reale" });
    const contesto = await contestoAutenticato(browser, "venditore", opzioniDelProgetto(info));
    const codice = f.unico;
    await contesto.addInitScript((valore) => {
      (window as unknown as { BarcodeDetector: unknown }).BarcodeDetector = class {
        async detect() {
          return [{ rawValue: valore }];
        }
      };
    }, codice);
    const page = await contesto.newPage();
    diagnostica.osserva(page, "venditore-simulato");
    await page.goto("/vendi");
    await attendiCaricamento(page);
    await page.getByRole("button", { name: /Aggiungi alla cantina privata/ }).click();
    const continua = page.getByRole("button", { name: /Continua/ });
    await continua.click();
    await continua.click();
    await expect(page.getByRole("heading", { name: "Identificazione", exact: true })).toBeVisible();
    await expect(sezione(page).getByRole("button", { name: "Inquadra il codice" })).toBeVisible();
    await sezione(page).locator('input[type="file"]').setInputFiles({ name: "x.png", mimeType: "image/png", buffer: pngEan13(codice) });
    await expect(sezione(page).getByLabel(CAMPO_CODICE)).toHaveValue(codice);
    await expect(esito(page).getByRole("listitem")).toHaveCount(1);
    await esito(page).getByRole("button", { name: "È questo" }).click();
    await expect(page.getByLabel("Nome / Etichetta", { exact: true })).toHaveValue(f.nomeUnico);
    await contesto.close();
  });
});
