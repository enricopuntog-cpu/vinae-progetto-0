import type { Page } from "@playwright/test";
import { expect } from "./test";

/**
 * WI-EXECUTION-09 — Paese e Regione vinicola nel passo Identificazione di `/vendi`: due selettori dipendenti. Il
 * Paese è un campo ricercabile (si scrive per filtrare), la Regione è una tendina che si abilita dopo il Paese.
 */

/** Sceglie il paese scrivendone il nome nella ricerca: come fa chi ha 101 voci davanti. */
export async function scegliPaese(page: Page, nome: string): Promise<void> {
  await page.getByRole("combobox", { name: "Paese di provenienza" }).click();
  await page.getByPlaceholder("Cerca un paese…").fill(nome);
  await page.getByRole("option", { name: nome, exact: true }).click();
  await expect(page.getByRole("combobox", { name: "Paese di provenienza" })).toContainText(nome);
}

/** Sceglie la regione dall'elenco del paese già scelto. */
export async function scegliRegione(page: Page, nome: string): Promise<void> {
  await page.locator("#vendi-regione").click();
  await page.getByRole("option", { name: nome, exact: true }).click();
  await expect(page.locator("#vendi-regione")).toContainText(nome);
}

/** Paese e regione in un gesto solo. */
export async function scegliProvenienza(page: Page, paese: string, regione: string): Promise<void> {
  await scegliPaese(page, paese);
  await scegliRegione(page, regione);
}
