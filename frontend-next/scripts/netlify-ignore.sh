#!/usr/bin/env bash
# Comando `ignore` di Netlify. Uscita 0 = il build NON parte; uscita diversa da 0 = il build parte.
# Non stampa mai il valore di una variabile.
#
# Fuori da Production il build è CHIUSO per difetto: un'anteprima del sito userebbe l'URL Supabase di Production, quindi
# dati reali, e se `SUPABASE_SERVICE_ROLE_KEY` è definita in tutti i contesti anche la chiave privilegiata nelle sue
# funzioni. Si riapre solo con `VINEA_NETLIFY_ANTEPRIME=consentite` nei contesti non Production, dopo aver ristretto la
# chiave a Production e puntato le anteprime a dati non reali. Anche allora, se la chiave arriva nel build, non parte.

if [ "${CONTEXT:-}" != "production" ]; then
  if [ "${VINEA_NETLIFY_ANTEPRIME:-}" != "consentite" ]; then
    echo "[netlify-ignore] anteprime chiuse per difetto (contesto: ${CONTEXT:-sconosciuto}): build annullato."
    exit 0
  fi
  if [ -n "${SUPABASE_SERVICE_ROLE_KEY:-}" ]; then
    echo "[netlify-ignore] una chiave privilegiata è visibile fuori da Production: build annullato."
    exit 0
  fi
fi

# Comportamento di prima: se dalla base non è cambiato nulla rispetto all'ultimo build, non si ricostruisce. Quando
# manca un riferimento precedente (primo build, riferimenti uguali) si costruisce.
if [ -n "${CACHED_COMMIT_REF:-}" ] && [ -n "${COMMIT_REF:-}" ] && [ "$CACHED_COMMIT_REF" != "$COMMIT_REF" ] \
  && git diff --quiet "$CACHED_COMMIT_REF" "$COMMIT_REF" -- . ../netlify.toml 2>/dev/null; then
  echo "[netlify-ignore] nessuna modifica al sito: build annullato."
  exit 0
fi
exit 1
