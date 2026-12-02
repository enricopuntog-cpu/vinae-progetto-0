import type { Metadata } from "next";
import { connection } from "next/server";
import "./globals.css";
import { Providers } from "./providers";
import { VineaLayout } from "@/components/vinea/Layout";
import { anteprimaSocialVinea, VINEA_ICONS, VINEA_SITE_NAME } from "@/lib/brand/metadata";
import { readIncidentNotice } from "@/lib/incidents/notice";
import { LOCALE_PREDEFINITO } from "@/lib/mercato";
import { getSupabaseServerClient } from "@/lib/supabase/server";

const DESCRIZIONE = "Vinea è una web app italiana per catalogare una cantina personale.";

export const metadata: Metadata = {
  // `URL` la popola Netlify; altrove vale l'origine pubblica già decisa dal server per i redirect (INFRA-01).
  metadataBase: new URL(process.env.URL || process.env.AUTH_REDIRECT_ORIGIN || "http://localhost:3000"),
  title: VINEA_SITE_NAME,
  description: DESCRIZIONE,
  applicationName: VINEA_SITE_NAME,
  icons: VINEA_ICONS,
  ...anteprimaSocialVinea({ title: VINEA_SITE_NAME, description: DESCRIZIONE, path: "/" }),
  robots: {
    index: false,
    follow: false,
    googleBot: { index: false, follow: false },
  },
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // A per-request nonce cannot be reused from prerendered/cached HTML.
  await connection();
  const incidentNotice = await readIncidentNotice(await getSupabaseServerClient());
  return (
    <html lang={LOCALE_PREDEFINITO} className="h-full antialiased">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond:wght@500;600;700&family=Inter:wght@400;500;600;700&display=swap"
        />
      </head>
      <body className="min-h-full flex flex-col">
        <Providers>
          <VineaLayout incidentNotice={incidentNotice}>{children}</VineaLayout>
        </Providers>
      </body>
    </html>
  );
}
