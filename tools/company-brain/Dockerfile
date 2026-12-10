# WI-016 — esecutore minimo di UN worker del Company Brain (un contenitore, una credenziale, un agente).
# Predisposto e NON distribuito: nessun hosting è stato scelto. Il contenitore esegue un lotto e termina; la cadenza è
# dello schedulatore dell'ospite. Nessuna chiave amministrativa, nessuna chiamata AI, nessun file scritto.
#
#   docker build -f tools/company-brain/Dockerfile -t vinea-brain-worker .
#   docker run --rm --read-only --memory 256m --cpus 0.5 --pids-limit 128 --cap-drop ALL --security-opt no-new-privileges \
#     -e VINEA_WORKER_ENABLED=true -e VINEA_AGENT_DATABASE_URL -e VINEA_DB_CA_PEM vinea-brain-worker
#
# Esecuzione AUTONOMA (ospite senza schedulatore proprio): stessa immagine, un lotto ogni N minuti; il processo esce con
# codice 1 dopo tre giri falliti di fila, cosi l'ospite lo riavvia e avvisa.
#   docker run -d --restart on-failure:5 --stop-timeout 15 --read-only --memory 256m --cpus 0.5 --pids-limit 128 \
#     --cap-drop ALL --security-opt no-new-privileges -e VINEA_WORKER_ENABLED=true -e VINEA_AGENT_DATABASE_URL \
#     -e VINEA_DB_CA_PEM -e VINEA_WORKER_INTERVAL_MINUTES=15 \
#     --entrypoint bun vinea-brain-worker tools/company-brain/esecutore.mjs
# WI-019: l'URL deve usare la modalità sessione (porta 5432, anche tramite pooler): l'annullamento di un lavoro passa
# da pg_cancel_backend sul processo della stessa sessione, e un pooler a transazione non la conserva. `docker stop` ha
# bisogno di grazia (VINEA_WORKER_GRACE_SECONDS, 6) più 3 secondi.
FROM oven/bun:1.3.14-alpine
WORKDIR /app
COPY tools/company-brain/worker.mjs tools/company-brain/esecutore.mjs tools/company-brain/segnale.mjs tools/company-brain/osservatore.mjs tools/company-brain/verifica-ambiente.mjs tools/company-brain/
COPY tools/company-brain/lib tools/company-brain/lib
COPY tools/wine-catalog/lib/cloud-tls.mjs tools/wine-catalog/lib/
USER bun
ENTRYPOINT ["bun", "tools/company-brain/worker.mjs"]
CMD ["--max", "5"]
