-- Completezza degli attributi del catalogo canonico promosso e dei record di fonte (sola lettura, nessuna scrittura).
-- Misura quanti vini hanno ciascun dato DOCUMENTATO nel database: non inferisce nulla dal nome. Uso: psql -X -q -f completezza.sql
\pset format unaligned
\pset tuples_only on
select 'CANONICO vini_attivi|' || count(*) from catalog.wines where status = 'active';
with w as (select * from catalog.wines where status = 'active')
select 'CANONICO ' || k || '|' || n from (
  select 'produttore' as k, count(*) as n from w join catalog.producers p on p.id = w.producer_id where length(btrim(p.name)) > 0
  union all select 'nome', count(*) from w where length(btrim(name)) > 0
  union all select 'paese (produttore)', count(*) from w join catalog.producers p on p.id = w.producer_id where p.country_territory_id is not null
  union all select 'territorio collegato (qualunque livello)', count(*) from w where territory_id is not null
  union all select 'territorio a livello regione o sotto-regione', count(*) from w join catalog.territories t on t.id = w.territory_id where t.kind in ('region','sub_region')
  union all select 'territorio a livello sotto-regione', count(*) from w join catalog.territories t on t.id = w.territory_id where t.kind = 'sub_region'
  union all select 'denominazione', count(*) from w where designation is not null and btrim(designation) <> ''
  union all select 'classificazione', count(*) from w where classification is not null and btrim(classification) <> ''
  union all select 'colore', count(*) from w where colour is not null and btrim(colour) <> ''
  union all select 'tipo (wine_type)', count(*) from w where wine_type is not null and btrim(wine_type) <> ''
  union all select 'sottotipo (fermo/spumante...)', count(*) from w where sub_type is not null and btrim(sub_type) <> ''
  union all select 'LWIN-7', count(*) from w where lwin7 is not null
  union all select 'vitigni (rivendicazioni accettate)', count(distinct a.wine_id) from catalog.attribute_claims a where a.attribute_key in ('grapes') and a.status = 'accepted' and a.wine_id is not null
  union all select 'annate registrate', count(distinct v.wine_id) from catalog.wine_vintages v
  union all select 'formati registrati', count(distinct v.wine_id) from catalog.wine_formats f join catalog.wine_vintages v on v.id = f.vintage_id
  union all select 'identificativi esterni attivi (GTIN, ELID...)', count(distinct wine_id) from catalog.external_identifiers where status = 'active' and wine_id is not null
  union all select 'schede tecniche (finestra, gradazione, note...)', count(distinct a.wine_id) from catalog.attribute_claims a where a.attribute_key in ('drinking_window','aging_potential_years','service_temperature_c','tasting_notes','alcohol_pct','food_pairings') and a.status = 'accepted' and a.wine_id is not null
  union all select 'riferimenti economici', count(distinct wine_id) from catalog.price_observations
) q order by 1;
select 'CANONICO produttori_attivi|' || count(*) from catalog.producers where status = 'active';
select 'CANONICO paesi_distinti|' || count(distinct country_territory_id) from catalog.producers where status = 'active';
select 'CANONICO alias_combined|' || count(*) from catalog.entity_aliases where kind = 'combined_lwin';
select 'CANONICO produttori_con_1_vino|' || count(*) from (select producer_id from catalog.wines where status='active' group by 1 having count(*) = 1) x;
select 'CANONICO produttori_con_10+_vini|' || count(*) from (select producer_id from catalog.wines where status='active' group by 1 having count(*) >= 10) x;
select 'CANONICO max_vini_per_produttore|' || max(c) from (select count(*) c from catalog.wines where status='active' group by producer_id) x;
with k as (select lower(btrim(name)) k from catalog.grape_varieties union select lower(btrim(key)) from catalog.grape_synonyms)
select 'CANONICO nomi_uguali_a_un_vitigno_o_sinonimo|' || count(*) from catalog.wines w join k on k.k = lower(btrim(w.name)) where w.status = 'active';
with k as (select lower(btrim(name)) k from catalog.grape_varieties union select lower(btrim(key)) from catalog.grape_synonyms)
select 'CANONICO nomi_che_contengono_un_vitigno_come_parola|' || count(distinct w.id) from catalog.wines w join k on ' ' || lower(w.name) || ' ' like '% ' || k.k || ' %' where w.status = 'active';
select 'CANONICO wine_type|' || coalesce(wine_type,'(vuoto)') || ' ' || count(*) from catalog.wines where status='active' group by wine_type order by count(*) desc;
select 'CANONICO colore|' || coalesce(colour,'(vuoto)') || ' ' || count(*) from catalog.wines where status='active' group by colour order by count(*) desc limit 8;
select 'CANONICO sottotipo|' || coalesce(sub_type,'(vuoto)') || ' ' || count(*) from catalog.wines where status='active' group by sub_type order by count(*) desc limit 8;
select 'CANONICO designation top|' || coalesce(designation,'(vuoto)') || ' ' || count(*) from catalog.wines where status='active' group by designation order by count(*) desc limit 8;
select 'CANONICO classification top|' || coalesce(classification,'(vuoto)') || ' ' || count(*) from catalog.wines where status='active' group by classification order by count(*) desc limit 6;
select 'CANONICO paesi top|' || t.name || ' ' || count(*) from catalog.wines w join catalog.producers p on p.id = w.producer_id join catalog.territories t on t.id = p.country_territory_id where w.status='active' group by t.name order by count(*) desc limit 10;
-- livello record di fonte (tutto il file importato)
select 'FONTE ' || k || '|' || n from (
  select 'record totali' as k, count(*) as n from catalog.source_records
  union all select 'stato Live', count(*) from catalog.source_records where status = 'Live'
  union all select 'Live in ambito vino', count(*) from catalog.source_records where status = 'Live' and scope = 'wine'
  union all select 'Live vino senza regione', count(*) from catalog.source_records where status = 'Live' and scope = 'wine' and (region is null or btrim(region) = '')
  union all select 'Live vino senza paese', count(*) from catalog.source_records where status = 'Live' and scope = 'wine' and (country is null or btrim(country) = '')
  union all select 'Live vino senza nome del vino', count(*) from catalog.source_records where status = 'Live' and scope = 'wine' and coalesce(btrim(payload->>'wine'), btrim(raw->>'WINE'), '') in ('', 'NA')
  union all select 'Live vino senza produttore', count(*) from catalog.source_records where status = 'Live' and scope = 'wine' and coalesce(btrim(payload->>'producer_name'), btrim(raw->>'PRODUCER_NAME'), '') in ('', 'NA')
  union all select 'Live vino con denominazione', count(*) from catalog.source_records where status = 'Live' and scope = 'wine' and coalesce(btrim(raw->>'DESIGNATION'), '') not in ('', 'NA')
  union all select 'Live vino con classificazione', count(*) from catalog.source_records where status = 'Live' and scope = 'wine' and coalesce(btrim(raw->>'CLASSIFICATION'), '') not in ('', 'NA')
  union all select 'Live vino con colore', count(*) from catalog.source_records where status = 'Live' and scope = 'wine' and coalesce(btrim(raw->>'COLOUR'), '') not in ('', 'NA')
  union all select 'Live vino con sottotipo', count(*) from catalog.source_records where status = 'Live' and scope = 'wine' and coalesce(btrim(raw->>'SUB_TYPE'), '') not in ('', 'NA')
  union all select 'Live vino con prima annata', count(*) from catalog.source_records where status = 'Live' and scope = 'wine' and coalesce(btrim(raw->>'FIRST_VINTAGE'), '') not in ('', 'NA', '0')
) q order by 1;
select 'FONTE chiavi raw|' || string_agg(k, ',') from (select distinct jsonb_object_keys(raw) k from catalog.source_records limit 40) x;
