/**
 * Header di sicurezza HTTP (security audit del 17 settembre 2026).
 *
 * Vivono in due posti, e servono entrambi: su Netlify le regole `[[headers]]`
 * di `netlify.toml` raggiungono solo i file statici serviti dalla CDN, non le
 * pagine rese dalla funzione Next.js — misurato sulla Deploy Preview della
 * PR #119, dove `/` non portava né X-Frame-Options né la CSP. Le pagine li
 * ricevono da `headers()` in `next.config.ts`, che legge questo elenco.
 * `security-headers.test.ts` impedisce alle due copie di divergere.
 *
 * Le pagine HTML ricevono dal Proxy una CSP completa enforcing con nonce.
 * Questo elenco mantiene il fallback per asset/API e il canale Report-Only;
 * la policy effettiva delle pagine è costruita in `csp.ts`.
 * Origini oltre a 'self': Supabase (REST/Auth/Storage via https, Realtime via
 * wss, immagini pubbliche e firmate del bucket), Google Fonts (foglio di stile
 * in `app/layout.tsx` e file dei font). Gli avatar pubblici passano soltanto
 * dallo Storage Supabase del progetto.
 */
const SUPABASE_ORIGIN = "pijnmcllmfgjmgsvtcej.supabase.co";

export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://js.stripe.com",
  "frame-src https://js.stripe.com https://hooks.stripe.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  `img-src 'self' data: blob: https://${SUPABASE_ORIGIN}`,
  "font-src 'self' data: https://fonts.gstatic.com",
  `connect-src 'self' https://${SUPABASE_ORIGIN} wss://${SUPABASE_ORIGIN} https://api.stripe.com`,
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
  "report-uri /api/security/csp-report",
  "report-to csp",
].join("; ");

/**
 * Asset pubblici del marchio (logo delle email, icone, card social): devono caricarsi anche fuori dal sito. Con CORP
 * `same-origin` i client che aprono le email in una WebView rifiutano il logo (misurato il 9 ottobre 2026). I file
 * hanno un suffisso di versione `-vN`, quindi la cache pubblica è sicura.
 */
export const BRAND_HEADERS: ReadonlyArray<{ key: string; value: string }> = [
  { key: "Cross-Origin-Resource-Policy", value: "cross-origin" },
  { key: "Cache-Control", value: "public, max-age=86400" },
];

// Fallback senza nonce per asset/API; il Proxy sostituisce la CSP delle pagine.
export const BASE_SECURITY_POLICY = "object-src 'none'; base-uri 'self'; frame-ancestors 'none'";

export const SECURITY_HEADERS: ReadonlyArray<{ key: string; value: string }> = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
  { key: "Content-Security-Policy-Report-Only", value: CONTENT_SECURITY_POLICY },
  { key: "Content-Security-Policy", value: BASE_SECURITY_POLICY },
  { key: "Reporting-Endpoints", value: 'csp="/api/security/csp-report"' },
];
