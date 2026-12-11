-- WI-DATA-02 Fase D — riduzione del carico di curatela: classificazione DOCUMENTATA delle coppie «possibile duplicato» aperte e campione
-- deterministico stratificato. SOLA LETTURA (tabelle temporanee della sessione): nessuna fusione, nessuna decisione, nessuna modifica del
-- canonico; le regole sono PROPOSTE misurate, non attivazioni. Uso (banco locale): psql -X -q -f duplicati_campione.sql
-- Il sistema esistente è `catalog.duplicate_candidates` (rilevatore `detect_duplicate_candidates_internal`: stesso produttore effettivo e stessa
-- chiave del nome per i vini; stessa chiave del nome per i produttori). Qui si classifica soltanto ciò che il rilevatore ha già aperto.
\pset format unaligned
\pset tuples_only on
\set ON_ERROR_STOP on

-- Regole (in ordine di precedenza; la prima che si applica vince). `esito`: «distinti» = la regola PROPONE che i due vini non siano lo stesso
-- vino (il curatore resta l'unico a deciderlo); «umano» = serve una persona.
--  R1 alias         uno dei due LWIN è un alias Combined dell'altro vino             → umano (già documentato come alias: conferma, non fusione)
--  R2 colore/tipo   colore o tipo (Wine/Fortified) diversi, entrambi dichiarati        → distinti
--  R3 sottotipo     sottotipo diverso (Still/Sparkling/…), entrambi dichiarati         → distinti
--  R4 classificaz.  classificazione o denominazione diverse, entrambe dichiarate       → distinti
--  R5 territorio    territorio diverso e NON annidato (nessuno dei due è antenato dell'altro), entrambi dichiarati → distinti (conflitto geografico)
--  R5b annidato     un territorio contiene l'altro (es. Napa Valley / Diamond Mountain District): stessa zona a due livelli → umano
--  R4b cru asimmetr. classificazione legale (Premier Cru, Grand Cru, Erste Lage) dichiarata su UN solo lato, il resto uguale → distinti (denominazioni diverse per legge)
--  R6 esatta        nome, colore, tipo, sottotipo, denominazione, classificazione e territorio uguali → umano (possibile stesso vino con due LWIN)
--  R7 variante      stessa chiave del nome ma scrittura diversa (accenti, punteggiatura, maiuscole) con il resto uguale → umano
--  R8 ambigua       il resto (dati mancanti da un lato) → umano
create temp table anc as
with recursive r(c, a) as (select child_id, parent_id from catalog.territory_edges union select r.c, e.parent_id from r join catalog.territory_edges e on e.child_id = r.a)
select c, a from r;
create index on anc (c, a);
create temp table cp as
select d.id, 'vini'::text as tipo, d.wine_a as a, d.wine_b as b,
  wa.name as nome_a, wb.name as nome_b, wa.lwin7 as lwin_a, wb.lwin7 as lwin_b,
  case
    when exists (select 1 from catalog.entity_aliases e where e.kind = 'combined_lwin' and ((e.wine_id = wa.id and e.alias_key = wb.lwin7) or (e.wine_id = wb.id and e.alias_key = wa.lwin7))) then 'R1_alias'
    when wa.colour is not null and wb.colour is not null and wa.colour <> wb.colour
      or wa.wine_type is not null and wb.wine_type is not null and wa.wine_type <> wb.wine_type then 'R2_colore_tipo'
    when wa.sub_type is not null and wb.sub_type is not null and wa.sub_type <> wb.sub_type then 'R3_sottotipo'
    when wa.classification is not null and wb.classification is not null and wa.classification <> wb.classification
      or wa.designation is not null and wb.designation is not null and wa.designation <> wb.designation then 'R4_classificazione'
    when wa.territory_id is not null and wb.territory_id is not null and wa.territory_id <> wb.territory_id
         and exists (select 1 from anc x where (x.c = wa.territory_id and x.a = wb.territory_id) or (x.c = wb.territory_id and x.a = wa.territory_id)) then 'R5b_annidato'
    when wa.territory_id is not null and wb.territory_id is not null and wa.territory_id <> wb.territory_id then 'R5_territorio'
    when (wa.classification is null) <> (wb.classification is null) and coalesce(wa.classification, wb.classification) in ('Premier Cru', 'Grand Cru', 'Erste Lage')
         and wa.colour is not distinct from wb.colour and wa.wine_type is not distinct from wb.wine_type and wa.sub_type is not distinct from wb.sub_type
         and wa.territory_id is not distinct from wb.territory_id then 'R4b_cru_asimmetrico'
    when wa.name = wb.name and wa.colour is not distinct from wb.colour and wa.wine_type is not distinct from wb.wine_type and wa.sub_type is not distinct from wb.sub_type
         and wa.designation is not distinct from wb.designation and wa.classification is not distinct from wb.classification
         and wa.territory_id is not distinct from wb.territory_id then 'R6_esatta'
    when wa.name <> wb.name and wa.colour is not distinct from wb.colour and wa.wine_type is not distinct from wb.wine_type and wa.sub_type is not distinct from wb.sub_type
         and wa.designation is not distinct from wb.designation and wa.classification is not distinct from wb.classification
         and wa.territory_id is not distinct from wb.territory_id then 'R7_variante'
    else 'R8_ambigua'
  end as regola
from catalog.duplicate_candidates d
join catalog.wines wa on wa.id = d.wine_a join catalog.wines wb on wb.id = d.wine_b
where d.review_status = 'open' and d.wine_a is not null
union all
select d.id, 'produttori', d.producer_a, d.producer_b, pa.name, pb.name, null, null,
  case
    when pa.country_territory_id is not null and pb.country_territory_id is not null and pa.country_territory_id <> pb.country_territory_id then 'P1_paese_diverso'
    when exists (select 1 from catalog.entity_aliases e where e.producer_id in (pa.id, pb.id) and e.alias_key in (pa.name_key, pb.name_key) and e.kind <> 'combined_lwin') then 'P2_alias'
    when pa.name = pb.name then 'P3_esatta_stesso_paese'
    else 'P4_variante_stesso_paese'
  end
from catalog.duplicate_candidates d
join catalog.producers pa on pa.id = d.producer_a join catalog.producers pb on pb.id = d.producer_b
where d.review_status = 'open' and d.producer_a is not null;

select 'POPOLAZIONE ' || tipo || ' ' || regola || '|' || count(*) from cp group by tipo, regola order by tipo, regola;
select 'POPOLAZIONE TOTALE|' || count(*) from cp;
select 'POPOLAZIONE esito distinti (proposta)|' || count(*) from cp where regola in ('R2_colore_tipo','R3_sottotipo','R4_classificazione','R4b_cru_asimmetrico','R5_territorio','P1_paese_diverso');
select 'POPOLAZIONE esito umano|' || count(*) from cp where regola not in ('R2_colore_tipo','R3_sottotipo','R4_classificazione','R4b_cru_asimmetrico','R5_territorio','P1_paese_diverso');

-- Campione: al più 100 coppie, ordine per impronta stabile dentro ogni strato; quota per strato = 100 ripartito in parti uguali fra gli strati
-- presenti (gli strati piccoli sono presi interi, il resto è ridistribuito).
create temp table strati as select tipo, regola, count(*) n from cp group by 1, 2;
create temp table quota as
with s as (select tipo, regola, n, row_number() over (order by n, tipo, regola) rn, count(*) over () tot from strati)
select tipo, regola, n, least(n, ceil(100.0 / tot))::int as q from s;
create temp table campione as
select c.*, row_number() over (partition by c.tipo, c.regola order by md5(c.id::text || 'wi-data-02')) as r
from cp c;
delete from campione using quota q where q.tipo = campione.tipo and q.regola = campione.regola and campione.r > q.q;
-- portare a 100 esatti: se eccede, si tolgono le ultime per impronta
delete from campione where (tipo, regola, r) in (select tipo, regola, r from campione order by md5(id::text || 'x') offset 100);
select 'CAMPIONE totale|' || count(*) from campione;
select 'CAMPIONE ' || tipo || ' ' || regola || '|' || count(*) from campione group by tipo, regola order by 1;
\echo ---- coppie del campione
select 'COPPIA ' || c.tipo || ' ' || c.regola || ' | ' || c.nome_a || ' | ' || coalesce(c.nome_b, '') || ' | ' || coalesce(c.lwin_a, '') || '/' || coalesce(c.lwin_b, '')
  || case when c.tipo = 'vini' then ' | ' || concat_ws('/', wa.colour, wa.wine_type, wa.sub_type, wa.designation, wa.classification, ta.name) || ' vs ' || concat_ws('/', wb.colour, wb.wine_type, wb.sub_type, wb.designation, wb.classification, tb.name)
          else ' | ' || coalesce((select t.name from catalog.producers p join catalog.territories t on t.id = p.country_territory_id where p.id = c.a), '') || ' vs ' || coalesce((select t.name from catalog.producers p join catalog.territories t on t.id = p.country_territory_id where p.id = c.b), '') end
from campione c
left join catalog.wines wa on c.tipo = 'vini' and wa.id = c.a left join catalog.wines wb on c.tipo = 'vini' and wb.id = c.b
left join catalog.territories ta on ta.id = wa.territory_id left join catalog.territories tb on tb.id = wb.territory_id
order by c.tipo, c.regola, md5(c.id::text);
