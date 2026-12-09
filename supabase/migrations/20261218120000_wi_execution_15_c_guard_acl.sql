-- WI-EXECUTION-15 C: la funzione del trigger append-only di `catalog.price_observations` non deve essere eseguibile da nessun ruolo
-- (un trigger la invoca con i privilegi di chi scrive la riga). Correzione additiva: la migration 20261218110000 è già stata pubblicata
-- e non si riscrive. Stesso elenco di revoche delle altre guardie del catalogo.
revoke all on function catalog.price_observations_guard() from public, anon, authenticated, service_role, catalog_curator, catalog_loader;
