-- WI-DATA-03 - gradazione alcolica da un file Partner: la porta di curatela gia' esistente, sul SOLO banco locale.
--
-- Il generatore di proposte non trasforma `alcohol_pct` in rivendicazioni. Questo file le propone attraverso
-- `catalog.propose_attribute_claim`, con il ruolo `catalog_curator`, sull'annata che il record stesso dichiara. Nulla nasce
-- accettato: ogni proposta si decide con `catalog.review_attribute_claim`.
--
-- Si rifiuta di girare: su un database con utenti reali; senza la migration `20261225100000_wi_partner_release_01_a_sostegno_gradazione`
-- (altrimenti una gradazione superata dalla fonte resterebbe leggibile); per un codice che non sia `PARTNER-...`.
--
-- Uso (dopo `stage`, le decisioni sui vini e `catalog.source_proposals_reexamine`):
--   docker cp tools/wine-catalog/partner-gradazione.sql <contenitore-db>:/tmp/g.sql
--   docker exec <contenitore-db> psql -U postgres -d postgres -v codice=PARTNER-XXX -v attore=nome -f /tmp/g.sql
\set ON_ERROR_STOP 1
\pset pager off

select (:'codice' ~ '^PARTNER-[A-Z0-9][A-Z0-9_-]{0,50}$') as codice_ok \gset
\if :codice_ok
\else
  do $$ begin raise exception 'il codice deve essere quello di una fonte PARTNER-...'; end $$;
\endif

do $porte$
begin
  if exists (select 1 from auth.users where email is null or email not like '%.test') then
    raise exception 'il database contiene utenti reali: non e'' un banco isolato, nessuna proposta';
  end if;
  if to_regprocedure('catalog.source_alcohol_record_supports(bigint,uuid,numeric)') is null
     or position('source_alcohol_claim_live' in pg_get_functiondef('private.vino_canonico_documentazione(uuid,uuid)'::regprocedure)) = 0 then
    raise exception 'gradazione bloccata: il database non ha la migration 20261225100000 (sostegno corrente della gradazione)';
  end if;
end $porte$;

set role catalog_curator;

create temp view gradazioni_dichiarate as
  select sr.external_id, w.name as vino, v.id as vintage_id, v.vintage_year,
         (sr.payload -> 'attributes' ->> 'alcohol_pct')::numeric as alcohol_pct, sr.id as source_record_id, sr.source_id,
         catalog.source_alcohol_record_supports(sr.id, v.id, (sr.payload -> 'attributes' ->> 'alcohol_pct')::numeric) as sostenuta
    from catalog.sources s
    join catalog.source_records sr on sr.source_id = s.id and sr.removed_from_source_at is null and sr.payload -> 'attributes' ? 'alcohol_pct'
    join catalog.external_identifiers e on e.source_id = s.id and e.scheme = 'source_record' and e.value = sr.external_id and e.status = 'active'
    join catalog.wines w on w.id = catalog.wine_effective(e.wine_id) and w.status = 'active'
    join catalog.wine_vintages v on v.wine_id = w.id
     and (v.vintage_year = (sr.payload -> 'vintage' ->> 'year')::int
          or (v.is_non_vintage and coalesce((sr.payload -> 'vintage' ->> 'non_vintage')::boolean, false)))
   where s.code = :'codice' and s.authorization_status = 'authorized';

\echo '1) Record che non sostengono un valore unico (formati discordi o codice riga riusato): NON si propongono, chiedere al produttore'
select vino, vintage_year, string_agg(external_id || '=' || alcohol_pct, ', ' order by external_id) as valori
  from gradazioni_dichiarate where not sostenuta group by vintage_id, vino, vintage_year order by 1, 2;

-- un'altra fonte che ha gia' una gradazione accettata e leggibile conserva il suo sostegno: accettarne una nuova la supererebbe
create temp view altre_fonti as
  select c.vintage_id, c.source_id as altra, s.code as fonte, (c.value #>> '{}')::numeric as valore
    from catalog.attribute_claims c join catalog.sources s on s.id = c.source_id and s.authorization_status = 'authorized'
   where c.attribute_key = 'alcohol_pct' and c.status = 'accepted' and catalog.source_alcohol_claim_live(c.id);

\echo '2) Annate gia'' coperte da un''altra fonte: NON si propongono (decide il curatore)'
select distinct g.vino, g.vintage_year, g.alcohol_pct as produttore, a.fonte, a.valore as altra_fonte
  from gradazioni_dichiarate g join altre_fonti a on a.vintage_id = g.vintage_id and a.altra <> g.source_id
 where g.sostenuta order by 1, 2;

\echo '3) Proposte create ora (una per annata)'
with una as (
  select distinct on (g.vintage_id) g.* from gradazioni_dichiarate g
   where g.sostenuta and not exists (select 1 from altre_fonti a where a.vintage_id = g.vintage_id and a.altra <> g.source_id)
   order by g.vintage_id, g.external_id)
select g.vino, g.vintage_year, g.alcohol_pct,
       catalog.propose_attribute_claim('alcohol_pct', 'vintage', g.vintage_id, to_jsonb(g.alcohol_pct), g.source_id, g.source_record_id,
         'gradazione dichiarata dal produttore, record ' || g.external_id, :'attore') as claim_id
  from una g
 where not exists (select 1 from catalog.attribute_claims c where c.attribute_key = 'alcohol_pct' and c.vintage_id = g.vintage_id
                    and c.source_id = g.source_id and (c.value #>> '{}')::numeric = g.alcohol_pct
                    -- respinto dal curatore: la stessa fonte non ripropone lo stesso valore
                    and (c.status = 'rejected' or catalog.source_alcohol_claim_live(c.id)
                         or (c.status = 'proposed'
                             and catalog.source_alcohol_record_supports(c.source_record_id, c.vintage_id, g.alcohol_pct))))
 order by 1, 2;

\echo '4) Rivendicazioni della fonte che il record non sostiene piu'' (non leggibili; le «proposed» vanno rifiutate)'
select c.id as claim_id, c.status, sr.external_id, w.name as vino, v.vintage_year, c.value as valore,
       case when sr.removed_from_source_at is not null then 'record ritirato'
            else 'ora dichiarata: ' || coalesce(sr.payload -> 'attributes' ->> 'alcohol_pct', 'nessuna') end as motivo
  from catalog.attribute_claims c
  join catalog.sources s on s.id = c.source_id and s.code = :'codice'
  join catalog.source_records sr on sr.id = c.source_record_id
  join catalog.wine_vintages v on v.id = c.vintage_id
  join catalog.wines w on w.id = v.wine_id
 where c.attribute_key = 'alcohol_pct' and c.status in ('proposed', 'accepted')
   and not catalog.source_alcohol_record_supports(c.source_record_id, c.vintage_id, (c.value #>> '{}')::numeric)
 order by 1;

reset role;
