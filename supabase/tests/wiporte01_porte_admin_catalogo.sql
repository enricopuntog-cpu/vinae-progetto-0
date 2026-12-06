-- WI porte amministrative a catalogo pieno (griglia wiporte01): il tetto di tempo e l'indice restano al loro posto.
--
-- La regressione possibile è silenziosa: un `create or replace` successivo di una delle due porte senza la clausola
-- `set` azzera il suo `statement_timeout`, il pannello torna a 8 secondi e nessun'altra griglia se ne accorge. Le righe
-- lette a piena scala le asserisce il banco della promozione (`tools/wine-catalog/bench/promozione/amministrazione.sql`).
-- Sola lettura del catalogo di sistema.

select caso, descrizione, ok from (
  select 'wiporte01-1' as caso, 'il pannello Controllo ha il proprio statement_timeout di 45 s' as descrizione,
         coalesce((select p.proconfig @> array['statement_timeout=45s'] from pg_proc p
                    where p.oid = to_regprocedure('public.azienda_admin_controllo()')), false) as ok
  union all
  select 'wiporte01-2', 'l''aggiornamento LWIN ha il proprio statement_timeout di 45 s',
         coalesce((select p.proconfig @> array['statement_timeout=45s'] from pg_proc p
                    where p.oid = to_regprocedure('public.catalogo_admin_aggiornamento()')), false)
  union all
  select 'wiporte01-3', 'le due porte restano senza search_path implicito',
         (select count(*) = 2 from pg_proc p
           where p.oid in (to_regprocedure('public.azienda_admin_controllo()'),
                           to_regprocedure('public.catalogo_admin_aggiornamento()'))
             and p.proconfig @> array['search_path=""'])
  union all
  select 'wiporte01-4', 'l''indice parziale sulle righe di fonte non Live o rimosse esiste ed è valido',
         coalesce((select i.indisvalid
                          and pg_get_indexdef(i.indexrelid) like '%(id) INCLUDE (source_id, external_id, status, removed_from_source_at)%'
                          and pg_get_expr(i.indpred, i.indrelid) = '((status <> ''Live''::text) OR (removed_from_source_at IS NOT NULL))'
                     from pg_index i where i.indexrelid = to_regclass('catalog.source_records_fuori_live_idx')), false)
) casi
order by caso;
