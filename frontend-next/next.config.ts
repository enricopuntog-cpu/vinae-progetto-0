import type { NextConfig } from "next";
import { BRAND_HEADERS, SECURITY_HEADERS } from "./src/lib/security-headers";
import { FILE_RUNTIME_OCR } from "./src/lib/autenticita/runtime-ocr";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // Il worker di tesseract.js carica file dal disco: non va impacchettato.
  serverExternalPackages: ["tesseract.js"],
  // WI-020: l'analisi lato server delle foto è spenta, ma il suo runtime ospitato deve essere completo e verificabile.
  // Worker, core WASM e dati di lingua sono letti dal disco a runtime, quindi il tracciamento automatico non li vede.
  // `scripts/verifica-runtime-ocr.mjs` prova che i soli file tracciati bastano a leggere un'etichetta.
  outputFileTracingIncludes: {
    "/api/admin/autenticita/analisi": FILE_RUNTIME_OCR,
  },
  // INFRA-01: il server autonomo serve solo all'immagine Docker (lo imposta il Dockerfile). Netlify, la CI e le prove
  // con `next start` costruiscono come prima.
  ...(process.env.VINEA_BUILD_STANDALONE === "true" ? { output: "standalone" as const } : {}),
  redirects: async () => [
    // Solo il vecchio host pubblico: le anteprime conservano il proprio URL.
    {
      source: "/:path*",
      has: [{ type: "host", value: "timely-lokum-43a12e.netlify.app" }],
      destination: "https://vineawineclub.com/:path*",
      permanent: true,
    },
    // `www` verso il dominio principale: oggi lo fa il bordo di Netlify con un 301.
    {
      source: "/:path*",
      has: [{ type: "host", value: "www.vineawineclub.com" }],
      destination: "https://vineawineclub.com/:path*",
      statusCode: 301,
    },
  ],
  images: {
    remotePatterns: process.env.NEXT_PUBLIC_SUPABASE_URL
      ? [new URL("/storage/v1/object/public/annunci/**", process.env.NEXT_PUBLIC_SUPABASE_URL)]
      : [],
  },
  headers: async () => [
    {
      source: "/:path*",
      headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }, ...SECURITY_HEADERS],
    },
    // Dopo la regola generale: per la stessa chiave vince l'ultima.
    { source: "/brand/:path*", headers: [...BRAND_HEADERS] },
  ],
};

export default nextConfig;
