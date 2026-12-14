-- WI-DATA-03 - gradazione alcolica da un file Partner: la porta di curatela gia' esistente, sul SOLO banco locale.
--
-- Il generatore di proposte non trasforma `alcohol_pct` in rivendicazioni. Questo file le propone attraverso
-- `catalog.propose_attribute_claim`, sull'annata che il record stesso dichiara. Nulla nasce accettato: ogni proposta si
-- decide con `catalog.review_attribute_claim` (accettarne una nuova supera quella accettata prima per la stessa annata).
--
-- Uso (dopo `stage`, le decisioni sui vini e `catalog.source_proposals_reexamine`):
--   docker cp tools/wine-catalog/partner-gradazione.sql <contenitore-db>:/tmp/g.sql
--   docker exec <contenitore-db> psql -U postgres -d postgres -v codice=PARTNER-XXX -v attore=nome -f /tmp/g.sql
\set ON_ERROR_STOP 1
\pset pager off

create temp view gradazioni_dichiarate as
  select sr.external_id, w.name as vino, v.id as vintage_id, v.vintage_year,
         (sr.payload -> 'attributes' ->> 'alcohol_pct')::numeric as alcohol_pct, sr.id as source_record_id, sr.source_id
    from catalog.sources s
    join catalog.source_records sr on sr.source_id = s.id and sr.removed_from_source_at is null and sr.payload -> 'attributes' ? 'alcohol_pct'
    join catalog.external_identifiers e on e.source_id = s.id and e.scheme = 'source_record' and e.value = sr.external_id and e.status = 'active'
    join catalog.wines w on w.id = catalog.wine_effective(e.wine_id) and w.status = 'active'
    join catalog.wine_vintages v on v.wine_id = w.id
     and (v.vintage_year = (sr.payload -> 'vintage' ->> 'year')::int
          or (v.is_non_vintage and coalesce((sr.payload -> 'vintage' ->> 'non_vintage')::boolean, false)))
   where s.code = :'codice' and s.authorization_status = 'authorized';

\echo '1) Annate con valori diversi tra i record (NON si propongono: chiedere al produttore)'
select vino, vintage_year, string_agg(external_id || '=' || alcohol_pct, ', ' order by external_id) as valori
  from gradazioni_dichiarate group by vintage_id, vino, vintage_year having count(distinct alcohol_pct) > 1 order by 1, 2;

\echo '2) Proposte create ora (una per annata con un solo valore, non ancora proposto o accettato)'
with una as (
  select distinct on (g.vintage_id) g.* from gradazioni_dichiarate g
   where (select count(distinct x.alcohol_pct) from gradazioni_dichiarate x where x.vintage_id = g.vintage_id) = 1
   order by g.vintage_id, g.external_id)
select g.vino, g.vintage_year, g.alcohol_pct,
       catalog.propose_attribute_claim('alcohol_pct', 'vintage', g.vintage_id, to_jsonb(g.alcohol_pct), g.source_id, g.source_record_id,
         'gradazione dichiarata dal produttore, record ' || g.external_id, :'attore') as claim_id
  from una g
 where not exists (select 1 from catalog.attribute_claims c where c.attribute_key = 'alcohol_pct' and c.vintage_id = g.vintage_id
                    and c.source_id = g.source_id and c.status in ('proposed', 'accepted') and (c.value #>> '{}')::numeric = g.alcohol_pct)
 order by 1, 2;

\echo '3) Gradazioni accettate che il record non dichiara piu'' cosi'' (accettare la nuova proposta, o rifiutare a mano)'
select c.id as claim_id, sr.external_id, w.name as vino, v.vintage_year, c.value as accettata,
       case when sr.removed_from_source_at is not null then 'record ritirato'
            else 'ora dichiarata: ' || coalesce(sr.payload -> 'attributes' ->> 'alcohol_pct', 'nessuna') end as motivo
  from catalog.attribute_claims c
  join catalog.sources s on s.id = c.source_id and s.code = :'codice'
  join catalog.source_records sr on sr.id = c.source_record_id
  join catalog.wine_vintages v on v.id = c.vintage_id
  join catalog.wines w on w.id = v.wine_id
 where c.attribute_key = 'alcohol_pct' and c.status = 'accepted'
   and (sr.removed_from_source_at is not null or (sr.payload -> 'attributes' ->> 'alcohol_pct')::numeric is distinct from (c.value #>> '{}')::numeric)
 order by 1;
