import { afterAll, afterEach, beforeAll, describe, expect, it, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

const richieste: { options?: { captchaToken?: string } }[] = [];
const chiamata = mock((input) => {
  richieste.push(input);
  return Promise.resolve({ data: { user: { id: "utente-fixture" }, session: {} }, error: null });
});
mock.module("@/lib/supabase/client", () => ({
  getSupabaseClient: () => ({ auth: {
    signUp: chiamata,
    signInWithPassword: chiamata,
    signInWithOtp: chiamata,
    resetPasswordForEmail: (_email: string, options: object) => chiamata({ options }),
    getSession: async () => ({ data: { session: { user: { id: "utente-fixture", email: "utente@example.test" } } } }),
  } }),
}));

const { supabaseAuthService } = await import("@/services/auth-service");
const { richiediCaptchaAuth } = await import("./captcha-auth");
const nomeChiave = "NEXT_PUBLIC_AUTH_TURNSTILE_SITE_KEY";
const chiavePrecedente = process.env[nomeChiave];
const errore = { ok: false, error: "verifica-anti-bot-non-riuscita" } as const;
const credenziali = { email: "utente@example.test", password: "password-fixture", dataNascita: "1990-01-01", username: "fixture" };
const invii = [
  () => supabaseAuthService.registra(credenziali),
  () => supabaseAuthService.login(credenziali.email, credenziali.password),
  () => supabaseAuthService.inviaMagicLink(credenziali.email),
  () => supabaseAuthService.inviaRecuperoPassword(credenziali.email),
  () => supabaseAuthService.riautenticaConPassword(credenziali.password),
];

type CallbackWidget = {
  callback(token: string): void;
  "error-callback"(): void;
  "expired-callback"(): void;
};
let callbackWidget: CallbackWidget | undefined;
const rimuovi = mock(() => undefined);
function widgetFinto() {
  Object.assign(window, { turnstile: {
    ready: (azione: () => void) => azione(),
    render: (_elemento: HTMLElement, callback: CallbackWidget) => { callbackWidget = callback; return "fixture"; },
    remove: rimuovi,
  } });
}

beforeAll(() => GlobalRegistrator.register({ url: "https://vinea.test" }));
afterEach(() => {
  Reflect.deleteProperty(window, "turnstile");
  callbackWidget = undefined;
  richieste.length = 0;
  chiamata.mockClear();
  rimuovi.mockClear();
  if (chiavePrecedente === undefined) delete process.env[nomeChiave];
  else process.env[nomeChiave] = chiavePrecedente;
});
afterAll(async () => { await GlobalRegistrator.unregister(); });

describe("Turnstile per Supabase Auth", () => {
  it("resta spento senza chiave pubblica", async () => {
    delete process.env[nomeChiave];
    expect(await richiediCaptchaAuth()).toEqual({ ok: true });
    expect(document.querySelector("dialog")).toBeNull();
    expect(document.querySelector("script")).toBeNull();
  });

  it("propaga un token fresco per ciascun invio protetto, incluso il recupero", async () => {
    process.env[nomeChiave] = "chiave-fixture";
    widgetFinto();
    for (const [indice, invia] of invii.entries()) {
      const esito = invia();
      await Promise.resolve(); // riautenticazione legge prima la sessione
      expect(callbackWidget).toBeDefined();
      callbackWidget!.callback(`token-sintetico-${indice}`);
      expect((await esito).ok).toBe(true);
    }
    expect(richieste.map((input) => input.options?.captchaToken)).toEqual(invii.map((_, i) => `token-sintetico-${i}`));
    expect(rimuovi).toHaveBeenCalledTimes(invii.length);
  });

  it("rende il widget dopo il caricamento senza usare ready su uno script asincrono", async () => {
    Object.assign(window, { turnstile: {
      ready: () => { throw new Error("ready non disponibile per script asincrono"); },
      render: (_elemento: HTMLElement, callback: CallbackWidget) => {
        callback.callback("token-fixture");
        return "fixture";
      },
      remove: rimuovi,
    } });
    expect(await richiediCaptchaAuth("chiave-fixture")).toEqual({ ok: true, token: "token-fixture" });
  });

  it("chiude su scadenza e annulla l'invio al provider", async () => {
    process.env[nomeChiave] = "chiave-fixture";
    widgetFinto();
    const esito = supabaseAuthService.registra(credenziali);
    callbackWidget!["expired-callback"]();
    expect(await esito).toEqual(errore);
    expect(chiamata).not.toHaveBeenCalled();
    expect(document.querySelector("dialog")).toBeNull();
  });

  it("risponde a un guasto con un codice fisso e consente di riprovare", async () => {
    widgetFinto();
    const primo = richiediCaptchaAuth("chiave-fixture");
    callbackWidget!["error-callback"]();
    expect(await primo).toEqual(errore);
    const secondo = richiediCaptchaAuth("chiave-fixture");
    callbackWidget!.callback("token-fixture");
    expect(await secondo).toEqual({ ok: true, token: "token-fixture" });
  });

  it("offre un dialogo nominato e permette di annullare da tastiera", async () => {
    widgetFinto();
    const esito = richiediCaptchaAuth("chiave-fixture");
    const dialogo = document.querySelector("dialog")!;
    expect(dialogo.getAttribute("aria-label")).toBe("Verifica di sicurezza");
    expect(dialogo.querySelector("button")?.textContent).toBe("Annulla");
    dialogo.dispatchEvent(new Event("cancel", { cancelable: true }));
    expect(await esito).toEqual(errore);
    expect(document.querySelector("dialog")).toBeNull();
  });
});
