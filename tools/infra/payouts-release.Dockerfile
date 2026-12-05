# Issue #322 — avviatore puntuale di `payouts-release` su un ospite fuori da GitHub e da Supabase.
# Predisposto e NON distribuito: nessun servizio è stato creato. Stesso runner del workflow GitHub: il contenitore fa
# un giro e termina, la cadenza è dello schedulatore dell'ospite. UN SOLO avviatore alla volta: prima di abilitare questo,
# la variabile GitHub PAYOUTS_SCHEDULER_ENABLED non deve valere "true" (docs/VPM_022C_OBS_01.md).
#
#   docker build -f tools/infra/payouts-release.Dockerfile -t vinea-payouts-avvio .
#   docker run --rm --read-only --cap-drop ALL --security-opt no-new-privileges \
#     -e PAYOUTS_SCHEDULER_ENABLED=true -e SUPABASE_URL -e SUPABASE_ANON_KEY -e PAYOUTS_JOB_TOKEN \
#     -e VINEA_PRESENZA_URL vinea-payouts-avvio
#
# `SUPABASE_ANON_KEY` è la chiave publishable (o anon): mai una secret key. Nessuna chiave amministrativa.
FROM node:22-alpine
WORKDIR /app
COPY .github/scripts/payouts-release-job.mjs .github/scripts/
COPY tools/company-brain/lib/presenza.mjs tools/company-brain/lib/
USER node
CMD ["node", ".github/scripts/payouts-release-job.mjs"]
