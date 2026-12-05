-- WI — porte amministrative a catalogo pieno. Nessun risultato cambia: un indice e due tetti di tempo.
--
-- Con il catalogo popolato, il pannello Controllo (che porta le sospensioni), l'aggiornamento LWIN e il worker Data
-- Quality uniscono i vini a `catalog.source_records`. Misura in Production del 5/12/2026, sola lettura: una scansione
-- sequenziale di quella tabella (circa 640 MB di heap) richiede 15,6 s, quasi il doppio degli 8 s che PostgREST concede
-- ad `authenticated`. Sul runner di CI le stesse porte stanno sotto 0,5 s, quindi il tempo del banco non lo mostrava.

-- Le sole righe che i rilievi cercano (6.727 su 212.894): il predicato coincide con quello di `brain.quality_findings()`
-- e del ramo «non più Live» di `catalog.update_summary()`.
create index source_records_fuori_live_idx on catalog.source_records (id)
  include (source_id, external_id, status, removed_from_source_at)
  where status <> 'Live' or removed_from_source_at is not null;

-- Il confronto degli attributi in `catalog.update_summary()` legge ogni record promosso e resta una scansione intera;
-- il pannello Controllo, con la cache fredda, legge comunque tutti i vini. PostgREST applica il `statement_timeout`
-- dichiarato sulla funzione (verificato su uno stack locale): vale per queste due porte, entrambe riservate al curatore.
alter function public.catalogo_admin_aggiornamento() set statement_timeout = '45s';
alter function public.azienda_admin_controllo() set statement_timeout = '45s';
