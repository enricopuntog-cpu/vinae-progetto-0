import { defineConfig, devices } from "@playwright/test";
import base from "./playwright.config";
import { URL_APP, chiaveServizioE2E, risolviBersaglio } from "./e2e/support/stack";

/**
 * WI-020 — suite browser del Sommelier. Serve una build separata perché l'interfaccia AI è una variabile di BUILD che
 * la suite principale tiene spenta di proposito. Stesso stack E2E dedicato e stesse guardie; in più parte l'ospite di
 * prova della vera Edge Function, con un fornitore AI sintetico. Nessuna chiamata a pagamento: l'AI di Production e
 * quella della suite principale restano spente.
 *
 *   bun run e2e:sommelier
 */
const bersaglio = risolviBersaglio();
export const PORTA_OSPITE = 3199;
const server = Array.isArray(base.webServer) ? base.webServer[0]! : base.webServer!;

export default defineConfig({
  ...base,
  testMatch: "**/*.sommelier.ts",
  outputDir: "./e2e/artifacts/test-results-sommelier",
  reporter: [["list"], ["json", { outputFile: "./e2e/artifacts/results-sommelier.json" }]],
  projects: [
    { name: "chromium-desktop", use: { ...devices["Desktop Chrome"] } },
    { name: "chromium-mobile-375", use: { ...devices["Pixel 5"], viewport: { width: 375, height: 812 } } },
    { name: "webkit-desktop", use: { ...devices["Desktop Safari"] } },
  ],
  webServer: [
    {
      ...server,
      env: { ...server.env, NEXT_PUBLIC_AI_UI_ENABLED: "true", NEXT_PUBLIC_AI_ACTIONS_ENABLED: "true" },
    },
    {
      command: "bun scripts/e2e-sommelier-host.ts",
      url: `http://127.0.0.1:${PORTA_OSPITE}/__salute`,
      reuseExistingServer: false,
      timeout: 60_000,
      stdout: "pipe" as const,
      stderr: "pipe" as const,
      env: {
        SOMMELIER_HOST_PORT: String(PORTA_OSPITE),
        SOMMELIER_HOST_SUPABASE_URL: bersaglio.apiUrl,
        SOMMELIER_HOST_SERVICE_KEY: chiaveServizioE2E(),
        SOMMELIER_HOST_ORIGINE: URL_APP,
      },
    },
  ],
});
