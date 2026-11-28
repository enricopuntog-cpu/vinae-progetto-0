const SCRIPT_TURNSTILE = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
const SCADENZA_MS = 120_000;

type Turnstile = {
  ready(callback: () => void): void;
  render(contenitore: HTMLElement, opzioni: {
    sitekey: string;
    "response-field": false;
    callback: (token: string) => void;
    "error-callback": () => void;
    "expired-callback": () => void;
    "timeout-callback": () => void;
  }): string;
  remove(id: string): void;
};

type EsitoCaptcha = { ok: true; token?: string } | { ok: false; error: "verifica-anti-bot-non-riuscita" };
const NON_RIUSCITA = { ok: false, error: "verifica-anti-bot-non-riuscita" } as const;

let attiva = false;

function turnstile() {
  return (window as Window & { turnstile?: Turnstile }).turnstile;
}

/** Ogni invio usa un widget e un token nuovi. L'esito effettivo spetta a Supabase Auth. */
export async function richiediCaptchaAuth(sitekey = process.env.NEXT_PUBLIC_AUTH_TURNSTILE_SITE_KEY): Promise<EsitoCaptcha> {
  if (!sitekey) return { ok: true };
  if (typeof document === "undefined" || attiva) return NON_RIUSCITA;
  const chiave = sitekey;
  attiva = true;

  return new Promise((resolve) => {
    const dialogo = document.createElement("dialog");
    dialogo.className = "m-auto max-w-[calc(100vw-1rem)] rounded-xl bg-background p-3 text-foreground shadow-xl backdrop:bg-black/60 sm:p-6";
    dialogo.setAttribute("aria-label", "Verifica di sicurezza");

    const istruzioni = document.createElement("p");
    istruzioni.className = "mb-3";
    istruzioni.textContent = "Completa la verifica di sicurezza per continuare.";
    const contenitore = document.createElement("div");
    const annulla = document.createElement("button");
    annulla.type = "button";
    annulla.className = "mt-3 rounded-md border px-3 py-2 focus-visible:outline";
    annulla.textContent = "Annulla";
    dialogo.append(istruzioni, contenitore, annulla);

    let conclusa = false;
    let widget: string | undefined;
    let script: HTMLScriptElement | undefined;
    const focusPrecedente = document.activeElement;
    const scadenza = window.setTimeout(() => termina(), SCADENZA_MS);

    function termina(token?: string) {
      if (conclusa) return;
      conclusa = true;
      window.clearTimeout(scadenza);
      try {
        if (widget !== undefined) turnstile()?.remove(widget);
      } catch {
        // Anche un errore del provider durante la rimozione chiude il dialogo.
      } finally {
        script?.remove();
        dialogo.close();
        dialogo.remove();
        if (focusPrecedente instanceof HTMLElement) focusPrecedente.focus();
        attiva = false;
        resolve(token ? { ok: true, token } : NON_RIUSCITA);
      }
    }

    function monta() {
      const api = turnstile();
      if (!api) return termina();
      try {
        api.ready(() => {
          if (conclusa) return;
          try {
            widget = api.render(contenitore, {
              sitekey: chiave,
              "response-field": false,
              callback: (token) => termina(token),
              "error-callback": () => termina(),
              "expired-callback": () => termina(),
              "timeout-callback": () => termina(),
            });
            if (conclusa) api.remove(widget);
          } catch {
            termina();
          }
        });
      } catch {
        termina();
      }
    }

    annulla.addEventListener("click", () => termina());
    dialogo.addEventListener("cancel", (evento) => {
      evento.preventDefault();
      termina();
    });
    try {
      document.body.append(dialogo);
      dialogo.showModal();
      if (turnstile()) {
        monta();
      } else {
        script = document.createElement("script");
        script.src = SCRIPT_TURNSTILE;
        script.addEventListener("load", monta, { once: true });
        script.addEventListener("error", () => termina(), { once: true });
        document.head.append(script);
      }
    } catch {
      termina();
    }
  });
}
