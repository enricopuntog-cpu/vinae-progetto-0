-- WI-EXECUTION-17 (griglia wi017b): matching internazionale ATTENDIBILE. Difetti verificati dal CTO su `catalog.source_record_match`:
--   (1) un LWIN con produttore coerente era CONFERMATO senza verificare il nome del vino;
--   (2) il paese non si confrontava sul catalogo canonico (solo sulla fonte LWIN);
--   (3) `producer_name_relation` dava 'same' a ogni inclusione di 2+ parole («Château Latour» ⊂ «Château Latour Martillac»);
--   (4) senza LWIN l'identità non si confrontava con la fonte LWIN in staging (nascevano «nuove identità» già presenti in LWIN);
--   (5) i GTIN già associati si leggevano senza guardare revoca, fonte autorizzata e identità vigente.
-- Fonti SINTETICHE dentro la transazione. Solo stack locale. Chiusa da ROLLBACK. Output: `id, descrizione, passed, detail`.

begin;

\set ON_ERROR_STOP on

do $$
begin
  if exists (select 1 from auth.users where email is null or email not like '%.test') then
    raise exception 'Guard wi017b: il database contiene utenti reali, griglia rifiutata.';
  end if;
  if (select count(*) from catalog.wines) <> 0 then
    raise exception 'Guard wi017b: il catalogo canonico non e vuoto, griglia rifiutata.';
  end if;
end $$;

create temp table esiti (id integer primary key, descrizione text not null, passed boolean not null, detail text not null) on commit drop;
create temp table ctx (k text primary key, v text not null) on commit drop;
create function pg_temp.rec(p_id integer, p_desc text, p_ok boolean, p_detail text default '')
returns void language sql as $f$ insert into esiti values (p_id, p_desc, coalesce(p_ok, false), coalesce(p_detail, '')) $f$;
create function pg_temp.c(p_k text) returns text language sql as $f$ select v from ctx where k = p_k $f$;
create function pg_temp.h(p_x text) returns text language sql as $f$ select md5(p_x) || md5(p_x || 'x') $f$;

-- record nel formato del contratto `vinea-source-record/v1`
create function pg_temp.pl(p_kind text, p_prod text, p_wine text, p_lwin text, p_country text, p_barcodes jsonb default '[]'::jsonb)
returns jsonb language sql as $f$
  select jsonb_build_object('contract', 'vinea-source-record/v1', 'source_code', 'SINT-M', 'external_id', 'x', 'record_kind', p_kind,
    'producer', jsonb_build_object('external_id', null, 'name', p_prod),
    'wine', jsonb_build_object('name', p_wine, 'display_name', null, 'lwin7', p_lwin, 'lwin_aliases', '[]'::jsonb),
    'geography', jsonb_build_object('country', p_country, 'region', null),
    'classification', jsonb_build_object('designation', null), 'barcodes', p_barcodes)
$f$;
create function pg_temp.srow(p_kind text, p_ext text, p_payload jsonb, p_country text default 'Italy') returns jsonb language sql as $f$
  select jsonb_build_object('external_id', p_ext, 'status', case p_kind when 'commercial_product' then 'listed' else 'active' end,
    'scope', 'wine', 'country', p_country, 'region', null, 'payload', p_payload, 'raw', '{}'::jsonb, 'content_hash', pg_temp.h(p_ext || p_payload::text))
$f$;
create function pg_temp.lrow(p_lwin text, p_prod text, p_wine text, p_country text) returns jsonb language sql as $f$
  select jsonb_build_object('external_id', p_lwin, 'status', 'Live', 'scope', 'wine', 'country', p_country, 'region', null,
    'payload', jsonb_build_object('producer_name', p_prod, 'wine', p_wine), 'raw', '{}'::jsonb, 'content_hash', pg_temp.h('lw' || p_lwin || coalesce(p_wine, '') || p_country))
$f$;
create function pg_temp.m(p_ext text) returns jsonb language sql as $f$ select catalog.source_record_match('SINT-M', p_ext) $f$;

insert into catalog.sources (code, name, authorization_status, trust_tier) values ('SINT-M', 'Fonte sintetica matching', 'authorized', 3);

do $$
declare
  v_run uuid;
  v_prod uuid;
  v_wine uuid;
  v_terr bigint;
begin
  -- fonte LWIN in staging (sintetica: solo nel bunker della transazione)
  v_run := (catalog.begin_import_run('LIVEX-LWIN7', pg_temp.h('lw'), 'sint-lwin.xlsx', 8, 'wi017b') ->> 'run_id')::uuid;
  perform catalog.stage_source_records(v_run, jsonb_build_array(
    pg_temp.lrow('2000001', 'Bertani', 'Amarone', 'Italy'),
    pg_temp.lrow('2000002', 'Château Latour', 'Les Forts', 'France'),
    pg_temp.lrow('2000003', 'Bertani', null, 'Italy'),
    pg_temp.lrow('2000004', 'Bertani', 'Valpolicella', 'Italy'),
    pg_temp.lrow('2000005', 'Château Latour Martillac', 'Latour Martillac Rouge', 'France'),
    pg_temp.lrow('2000006', 'Antinori', 'Tignanello', 'Italy'),
    pg_temp.lrow('2000007', 'Antinori', 'Tignanello', 'France'),
    pg_temp.lrow('1234567', 'Produttore Canonico', 'Vino Canonico', 'Italy')));
  perform catalog.finish_import_run(v_run, 8, '{"test":true,"data_rows":8}');
  perform catalog.source_rule_register('SINT-M', 'v1', 'regola sintetica di prova', 'wi017b');
  perform catalog.source_rule_approve('SINT-M', 'v1', 'wi017b');
  -- identità canonica con LWIN e un territorio (paese) dichiarato
  insert into catalog.territories (source_id, kind, name, name_key, natural_key)
    select id, 'country', 'Italy', 'italy', 'wi017b:italy' from catalog.sources where code = 'SINT-M' returning id into v_terr;
  v_prod := catalog.add_manual_producer('Produttore Canonico', null, 'wi017b', 'wi017b');
  v_wine := catalog.add_manual_wine(v_prod, 'Vino Canonico', null, null, null, null, null, v_terr, 'wi017b', 'wi017b');
  perform catalog.assign_official_lwin(v_wine, '1234567', 'wi017b', 'wi017b');
  insert into ctx values ('wine', v_wine::text), ('prod', v_prod::text);

  v_run := (catalog.begin_import_run('SINT-M', pg_temp.h('m'), 'sint-m.snap', 19, 'wi017b') ->> 'run_id')::uuid;
  perform catalog.stage_source_records(v_run, jsonb_build_array(
    pg_temp.srow('wine_identity', 'R01', pg_temp.pl('wine_identity', 'Bertani', 'Amarone', '2000001', 'Italy')),
    pg_temp.srow('wine_identity', 'R02', pg_temp.pl('wine_identity', 'Bertani', 'Chianti Classico', '2000001', 'Italy')),
    pg_temp.srow('wine_identity', 'R03', pg_temp.pl('wine_identity', 'Bertani', 'Qualcosa', '2000003', 'Italy')),
    pg_temp.srow('wine_identity', 'R04', pg_temp.pl('wine_identity', 'Bertani', 'Amarone Classico', '2000001', 'Italy')),
    pg_temp.srow('wine_identity', 'R05', pg_temp.pl('wine_identity', 'Château Latour Martillac', 'Les Forts', '2000002', 'France'), 'France'),
    pg_temp.srow('wine_identity', 'R06', pg_temp.pl('wine_identity', 'Antinori', 'Tignanello', null, 'Italy')),
    pg_temp.srow('wine_identity', 'R07', pg_temp.pl('wine_identity', 'Antinori', 'Tignanello', null, 'Germany'), 'Germany'),
    pg_temp.srow('wine_identity', 'R08', pg_temp.pl('wine_identity', 'Cantine Antinori', 'Tignanello', null, 'Italy')),
    pg_temp.srow('wine_identity', 'R09', pg_temp.pl('wine_identity', 'Bertani', 'Amarone', null, 'Italy')),
    pg_temp.srow('wine_identity', 'R10', pg_temp.pl('wine_identity', 'Bertani', 'Amarone', '2000001', 'France'), 'France'),
    pg_temp.srow('wine_identity', 'C1', pg_temp.pl('wine_identity', 'Produttore Canonico', 'Vino Canonico', '1234567', 'Italy')),
    pg_temp.srow('wine_identity', 'C2', pg_temp.pl('wine_identity', 'Produttore Canonico', 'Altro Vino Totale', '1234567', 'Italy')),
    pg_temp.srow('wine_identity', 'C3', pg_temp.pl('wine_identity', 'Produttore Canonico', 'Vino Canonico', '1234567', 'France'), 'France'),
    pg_temp.srow('wine_identity', 'C4', pg_temp.pl('wine_identity', 'Produttore Canonico', 'Vino Canonico Riserva', '1234567', 'Italy')),
    pg_temp.srow('commercial_product', 'P1', pg_temp.pl('commercial_product', null, null, null, 'Italy',
      '[{"raw":"4006381333931","key14":"04006381333931","valid":true}]'::jsonb)),
    pg_temp.srow('commercial_product', 'P2', pg_temp.pl('commercial_product', 'Antinori', 'Tignanello', '2000006', 'Italy')),
    pg_temp.srow('wine_identity', 'R11', pg_temp.pl('wine_identity', 'Domaine de la Romanée Conti', 'La Tâche', '2000001', 'France'), 'France'),
    pg_temp.srow('wine_identity', 'R12', pg_temp.pl('wine_identity', 'Antinori', 'Tignanello', '2000006', 'Italy')),
    pg_temp.srow('wine_identity', 'R13', pg_temp.pl('wine_identity', 'Frescobaldi', 'Vino Senza Controparte', null, 'Italy'))));
  perform catalog.finish_import_run(v_run, 19, '{"test":true,"data_rows":19}');
end $$;

-- 1. relazione fra produttori --------------------------------------------------------------------------------------------------
select pg_temp.rec(1, 'producer_name_relation: l''inclusione con una parola DISTINTIVA in più non è «same» (Château Latour / Château Latour Martillac = variante da curatore)',
  catalog.producer_name_relation('Château Latour', 'Château Latour Martillac') = 'variant'
  and catalog.producer_name_relation('Château Latour Martillac', 'Château Latour') = 'variant',
  catalog.producer_name_relation('Château Latour', 'Château Latour Martillac'));
select pg_temp.rec(2, 'producer_name_relation: restano «same» uguaglianza e inclusione con sole parole d''impresa in più; «variant» e «different» invariati',
  catalog.producer_name_relation('Bertani', 'Bertani') = 'same'
  and catalog.producer_name_relation('Domaine de la Romanée Conti', 'Domaine Romanée Conti') = 'same'
  and catalog.producer_name_relation('Cantine Bertani', 'Cantine Bertani Spa') = 'same'
  and catalog.producer_name_relation('Bertani', 'Cantine Bertani') = 'variant'
  and catalog.producer_name_relation('Bertani', 'Antinori') = 'different', '');
select pg_temp.rec(3, 'wine_name_relation: uguale, variante (parola distintiva in più), diverso, sconosciuto',
  catalog.wine_name_relation('Amarone', 'amarone') = 'same' and catalog.wine_name_relation('Amarone', 'Amarone Classico') = 'variant'
  and catalog.wine_name_relation('Amarone', 'Chianti Classico') = 'different'
  and catalog.wine_name_relation(null, 'Amarone') = 'unknown' and catalog.wine_name_relation('', 'Amarone') = 'unknown', '');
select pg_temp.rec(4, 'country_key: alias dello stesso paese coincidono; paesi diversi no',
  catalog.country_key('USA') = catalog.country_key('United States of America') and catalog.country_key('UK') = catalog.country_key('Great Britain')
  and catalog.country_key('Italy') <> catalog.country_key('France') and catalog.country_key(null) is null, '');

-- 2. LWIN dichiarato (basi: fonte LWIN e canonico): produttore + NOME + PAESE ----------------------------------------------------
do $$
declare
  a jsonb := pg_temp.m('R01'); b jsonb := pg_temp.m('R02'); c jsonb := pg_temp.m('R03'); d jsonb := pg_temp.m('R04'); e jsonb := pg_temp.m('R05'); f jsonb := pg_temp.m('R10');
begin
  perform pg_temp.rec(5, 'LWIN + produttore + nome uguali + paese uguale: confermato (basis lwin_source)', a ->> 'decision' = 'lwin_confirmed' and a ->> 'name_relation' = 'same', a::text);
  perform pg_temp.rec(6, 'LWIN + stesso produttore ma NOME DEL VINO DIVERSO: conflitto, mai conferma', b ->> 'decision' = 'lwin_conflict' and b ->> 'name_relation' = 'different', b::text);
  perform pg_temp.rec(7, 'LWIN + produttore coerente ma nome non verificabile (LWIN senza nome): compatibile NON confermato',
    c ->> 'decision' = 'lwin_probable_variant' and c ->> 'name_relation' = 'unknown', c::text);
  perform pg_temp.rec(8, 'LWIN + nome variante (Amarone / Amarone Classico): compatibile non confermato', d ->> 'decision' = 'lwin_probable_variant' and d ->> 'name_relation' = 'variant', d::text);
  perform pg_temp.rec(9, 'LWIN + produttore variante per parola distintiva (Latour Martillac vs Latour): compatibile non confermato, mai confermato',
    e ->> 'decision' = 'lwin_probable_variant' and e ->> 'producer_relation' = 'variant', e::text);
  perform pg_temp.rec(10, 'LWIN + paese diverso dal record LWIN: conflitto', f ->> 'decision' = 'lwin_conflict' and f ->> 'country_relation' = 'different', f::text);
end $$;
do $$
declare
  a jsonb := pg_temp.m('C1'); b jsonb := pg_temp.m('C2'); c jsonb := pg_temp.m('C3'); d jsonb := pg_temp.m('C4');
begin
  perform pg_temp.rec(11, 'canonico: LWIN + produttore + nome + paese uguali: confermato', a ->> 'decision' = 'lwin_confirmed' and a ->> 'basis' = 'canonical', a::text);
  perform pg_temp.rec(12, 'canonico: stesso produttore ma NOME DIVERSO: conflitto (il difetto: prima confermato)', b ->> 'decision' = 'lwin_conflict' and b ->> 'basis' = 'canonical', b::text);
  perform pg_temp.rec(13, 'canonico: il PAESE si confronta anche sul catalogo canonico (territorio Italy vs record France): conflitto',
    c ->> 'decision' = 'lwin_conflict' and c ->> 'country_relation' = 'different', c::text);
  perform pg_temp.rec(14, 'canonico: nome variante (Vino Canonico / Vino Canonico Riserva): compatibile non confermato', d ->> 'decision' = 'lwin_probable_variant', d::text);
end $$;

-- 3. senza LWIN: l'identità si confronta anche con la fonte LWIN in staging -------------------------------------------------------
do $$
declare
  a jsonb := pg_temp.m('R06'); b jsonb := pg_temp.m('R07'); c jsonb := pg_temp.m('R08'); d jsonb := pg_temp.m('R09'); e jsonb := pg_temp.m('R13'); g jsonb := pg_temp.m('R12');
begin
  perform pg_temp.rec(15, 'senza LWIN: produttore + nome + paese uguali a un LWIN della fonte: identità GIÀ presente in LWIN, non una nuova candidata',
    a ->> 'decision' = 'lwin_identity_match' and a -> 'lwins' = '["2000006"]'::jsonb, a::text);
  perform pg_temp.rec(16, 'senza LWIN: lo stesso produttore e nome in un ALTRO paese (Tignanello Germany) non corrisponde: nuova candidata', b ->> 'decision' = 'new_identity_candidate', b::text);
  perform pg_temp.rec(17, 'senza LWIN: produttore variante (Cantine Antinori) + nome uguale: corrispondenza di identità, relazione dichiarata',
    c ->> 'decision' = 'lwin_identity_match' and c ->> 'producer_relation' = 'variant', c::text);
  perform pg_temp.rec(18, 'senza LWIN: Bertani + Amarone + Italy → LWIN 2000001 (non 2000003/2000004)', d ->> 'decision' = 'lwin_identity_match' and d -> 'lwins' = '["2000001"]'::jsonb, d::text);
  perform pg_temp.rec(19, 'senza LWIN: nessuna controparte in LWIN: nuova identità candidata (resta una candidata, non un vino)', e ->> 'decision' = 'new_identity_candidate', e::text);
  perform pg_temp.rec(20, 'LWIN dichiarato coerente (Antinori/Tignanello/Italy = 2000006): confermato', g ->> 'decision' = 'lwin_confirmed', g::text);
end $$;

-- 4. generatore: una corrispondenza con LWIN non diventa una proposta di «nuova identità» ----------------------------------------
do $$
declare
  g jsonb := catalog.source_proposals_generate('SINT-M', 100, 0, 'wi017b');
begin
  perform pg_temp.rec(21, 'generatore: le corrispondenze di identità con LWIN NON generano proposte (nessun doppione di LWIN); le candidate e i conflitti sì',
    (g -> 'classes' ->> 'lwin_identity_match')::int = 3 and (g -> 'classes' ->> 'new_identity_candidate')::int >= 2
    and not exists (select 1 from catalog.contribution_submissions s where s.source_ref in ('src:SINT-M:R06', 'src:SINT-M:R08', 'src:SINT-M:R09'))
    and exists (select 1 from catalog.contribution_submissions s where s.source_ref = 'src:SINT-M:R07'), g::text);
end $$;

-- 5. GTIN: associazioni vigenti, non revocate, di fonte autorizzata, sull'identità effettiva -----------------------------------------
do $$
declare
  v_wine uuid := pg_temp.c('wine')::uuid;
  v_link jsonb;
  v_before jsonb := pg_temp.m('P1');
  v_after jsonb;
  v_id bigint;
begin
  perform pg_temp.rec(22, 'GTIN: nessuna associazione prima del collegamento', v_before -> 'barcodes' -> 0 -> 'linked_wines' = '[]'::jsonb, v_before::text);
  v_link := catalog.gtin_link('4006381333931', v_wine, null, null, 'SINT-M', 'P1', 'vino', 'verified', null, 'wi017b: associazione di prova', 'wi017b');
  v_id := (select e.id from catalog.external_identifiers e where e.scheme = 'gtin' and e.status = 'active');
  v_after := pg_temp.m('P1');
  perform pg_temp.rec(23, 'GTIN: l''associazione vigente compare con fonte, modo e presenza di evidenza',
    jsonb_array_length(v_after -> 'barcodes' -> 0 -> 'linked_wines') = 1 and v_after -> 'barcodes' -> 0 -> 'links' -> 0 ->> 'source' = 'SINT-M'
    and v_after -> 'barcodes' -> 0 -> 'links' -> 0 ? 'evidence_present', v_after::text);
  -- fonte che ha asserito il collegamento non più autorizzata: l'associazione non vale come prova
  update catalog.sources set authorization_status = 'restricted' where code = 'SINT-M';
  perform pg_temp.rec(24, 'GTIN: associazione di una fonte non più autorizzata: non è una prova vigente',
    coalesce(catalog.source_record_match('SINT-M', 'P1') ->> 'reason', 'x') = 'source_not_authorized', catalog.source_record_match('SINT-M', 'P1')::text);
  update catalog.sources set authorization_status = 'authorized' where code = 'SINT-M';
  perform catalog.gtin_unlink(v_id, 'wi017b: ritirata', 'wi017b');
  v_after := pg_temp.m('P1');
  perform pg_temp.rec(25, 'GTIN: associazione REVOCATA: non compare', v_after -> 'barcodes' -> 0 -> 'linked_wines' = '[]'::jsonb, v_after::text);
end $$;

-- 5b. WI-EXECUTION-17 D: un prodotto commerciale che porta produttore, vino, LWIN e paese di un'identità nota resta PROVA ----------------
do $$
declare
  v_m jsonb := pg_temp.m('P2');
begin
  perform pg_temp.rec(28, 'prodotto commerciale con produttore, vino, LWIN e paese noti (ostile): resta «product_evidence», mai conferma né identità',
    v_m ->> 'decision' = 'product_evidence', v_m::text);
  perform pg_temp.rec(29, 'prodotto commerciale: nessuna proposta, né contributo, né invio per il suo record',
    not exists (select 1 from catalog.contribution_submissions s where s.source_ref in ('src:SINT-M:P1', 'src:SINT-M:P2'))
    and not exists (select 1 from catalog.source_proposal_evidence e join catalog.source_records r on r.id = e.source_record_id where r.external_id in ('P1', 'P2')), '');
end $$;

-- 6. invarianti ---------------------------------------------------------------------------------------------------------------
select pg_temp.rec(26, 'impronta della promozione LWIN invariata e proiezione spenta',
  catalog.promotion_logic_fingerprint('lwin-conservative-v1') = '64e038526a78f44070a54498fd0ff607'
  and not exists (select 1 from catalog.public_projection_settings where enabled), coalesce(catalog.promotion_logic_fingerprint('lwin-conservative-v1'), 'null'));
select pg_temp.rec(27, 'ACL: le funzioni nuove e quelle riscritte non sono raggiungibili da anon, authenticated, service_role, caricatore; il curatore sì',
  not has_function_privilege('anon', 'catalog.source_record_match(text,text)', 'execute') and not has_function_privilege('authenticated', 'catalog.source_record_match(text,text)', 'execute')
  and not has_function_privilege('service_role', 'catalog.source_record_match(text,text)', 'execute') and has_function_privilege('catalog_curator', 'catalog.source_record_match(text,text)', 'execute')
  and not has_function_privilege('anon', 'catalog.wine_name_relation(text,text)', 'execute') and not has_function_privilege('authenticated', 'catalog.wine_name_relation(text,text)', 'execute')
  and has_function_privilege('catalog_curator', 'catalog.wine_name_relation(text,text)', 'execute')
  and not has_function_privilege('authenticated', 'catalog.country_key(text)', 'execute') and has_function_privilege('catalog_curator', 'catalog.country_key(text)', 'execute'), '');

select id, descrizione, passed, detail from esiti order by id;

rollback;
