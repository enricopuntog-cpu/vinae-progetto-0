import type { NextConfig } from "next";
import { SECURITY_HEADERS } from "./src/lib/security-headers";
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
  // Solo il vecchio host pubblico: le anteprime conservano il proprio URL.
  redirects: async () => [{
    source: "/:path*",
    has: [{ type: "host", value: "timely-lokum-43a12e.netlify.app" }],
    destination: "https://vineawineclub.com/:path*",
    permanent: true,
  }],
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
  ],
};

export default nextConfig;
