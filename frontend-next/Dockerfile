# INFRA-01 — immagine del sito `frontend-next` (Next.js standalone) per Railway. Procedura: docs/RAILWAY_CLOUDFLARE.md.
# Contesto di build: la sola cartella `frontend-next/` (su Railway: Root Directory = frontend-next).
#
#   docker build -t vinea-web frontend-next
#
# REGOLA SUI SEGRETI. Una build Docker su Railway vede una variabile del servizio solo se è dichiarata con `ARG`.
# Qui si dichiarano ESCLUSIVAMENTE variabili `NEXT_PUBLIC_*`, che finiscono comunque nel bundle del browser. Le chiavi
# server (Supabase secret key, Stripe, token) non hanno un `ARG` e arrivano solo al processo in esecuzione.
# `src/lib/infra/container-contratto.test.ts` impedisce di aggiungerne.
#
# Immagini base fissate per digest: si aggiornano di proposito, con una PR.

FROM oven/bun:1.3.14-debian@sha256:9dba1a1b43ce28c9d7931bfc4eb00feb63b0114720a0277a8f939ae4dfc9db6f AS bun

FROM node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS build
WORKDIR /app
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
# `next build` gira con Node 22 (come nel runtime e come finora su Netlify); Bun installa dal lockfile ed esegue lo script.
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .

# Valori pubblici, incorporati nel bundle in fase di build. Assenti = non definiti = superficie spenta.
ARG NEXT_PUBLIC_SUPABASE_URL
ARG NEXT_PUBLIC_SUPABASE_ANON_KEY
ARG NEXT_PUBLIC_AUTH_TURNSTILE_SITE_KEY
ARG NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY
ARG NEXT_PUBLIC_PHASE_7_PAYMENTS_ENABLED
ARG NEXT_PUBLIC_PAYMENT_ACTIONS_ENABLED
ARG NEXT_PUBLIC_PACKAGING_ENABLED
ARG NEXT_PUBLIC_AI_UI_ENABLED
ARG NEXT_PUBLIC_AI_ACTIONS_ENABLED
ARG NEXT_PUBLIC_DEMO_UI_ENABLED
ARG NEXT_PUBLIC_CLUBS_ENABLED
ARG NEXT_PUBLIC_ACCESSORI_ENABLED
ARG NEXT_PUBLIC_ACCESSORI_NAV_MOBILE
ARG NEXT_PUBLIC_MARKET_VALIDATION_ENABLED

ENV NEXT_TELEMETRY_DISABLED=1 VINEA_BUILD_STANDALONE=true
# Prima di incorporare i valori: nessuna credenziale server in una variabile pubblica.
RUN node scripts/controlla-variabili-pubbliche.mjs
RUN bun run build

FROM node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS runtime
WORKDIR /app
# `HOSTNAME` va dichiarato: Docker lo valorizza con l'id del contenitore e `server.js` ci si legherebbe. `::` ascolta in
# IPv6 e IPv4, e la rete privata di Railway può essere soltanto IPv6.
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=:: PORT=3000

# Il codice resta di root e in sola lettura per il processo; scrivibile è la sola cache di Next (immagini ottimizzate).
COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
COPY --from=build /app/public ./public
RUN mkdir -p .next/cache && chown -R node:node .next/cache

USER node
EXPOSE 3000
# Railway usa il proprio healthcheck (`/api/health`); questo serve a `docker run` e al collaudo.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
# Forma esecuzione: Node è il processo 1 e riceve SIGTERM, quindi Next termina le richieste e i lavori `after()`.
CMD ["node", "server.js"]
