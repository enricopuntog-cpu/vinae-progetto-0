-- WI-EXECUTION-12 / Fase E (griglia wi012e): identità canonica MULTI-FONTE, provata con fonti SINTETICHE.
--
-- Un solo catalogo canonico (`catalog.wines`). Una fonte che non è LWIN dà identità native (origin 'manual', lwin7 null)
-- attraverso lo staging generico, una regola di ingresso APPROVATA e la porta `source_wine_resolve`; l'anteprima non
-- scrive. Prova inoltre che l'impronta della logica di promozione LWIN (`lwin-conservative-v1`) è identica a quella del
-- candidato storico: questa fase non tocca nessuna delle funzioni né dei trigger che la compongono.
--
-- Nessuna fonte reale: `SINT-MULTI` e `SINT-NONAUTH` esistono solo dentro la transazione. ELID, BC Liquor e TTB non
-- compaiono. SOLO stack Supabase locale/effimero. Tutto chiuso da ROLLBACK. Output: `id, descrizione, passed, detail`.

begin;

\set ON_ERROR_STOP on

do $$
begin
  if exists (select 1 from auth.users where email is null or email not like '%.test') then
    raise exception 'Guard wi012e: il database contiene utenti reali, griglia rifiutata.';
  end if;
  if (select count(*) from catalog.wines) <> 0 or (select count(*) from catalog.source_records) <> 0 then
    raise exception 'Guard wi012e: il catalogo canonico non e vuoto, griglia rifiutata.';
  end if;
end $$;

create temp table esiti (id integer primary key, descrizione text not null, passed boolean not null, detail text not null)
  on commit drop;
create temp table ctx (k text primary key, v text not null) on commit drop;

create function pg_temp.rec(p_id integer, p_desc text, p_ok boolean, p_detail text default '')
returns void language sql as $f$ insert into esiti values (p_id, p_desc, coalesce(p_ok, false), coalesce(p_detail, '')) $f$;

create function pg_temp.c(p_k text) returns text language sql as $f$ select v from ctx where k = p_k $f$;
create function pg_temp.h(p_x text) returns text language sql as $f$ select md5(p_x) || md5(p_x || 'x') $f$;

-- ===================================================================================================
-- Fonti sintetiche, produttori e un'identità LWIN preesistente (via il percorso ufficiale di assegnazione)
-- ===================================================================================================
insert into catalog.sources (code, name, authorization_status, trust_tier) values
  ('SINT-MULTI', 'Fonte sintetica autorizzata', 'authorized', 3),
  ('SINT-NONAUTH', 'Fonte sintetica non verificata', 'unverified', 3);

insert into ctx select 'pa', catalog.add_manual_producer('Produttore Sintetico A', null, 'wi012e', 'wi012e')::text;
insert into ctx select 'pb', catalog.add_manual_producer('Produttore Sintetico B', null, 'wi012e', 'wi012e')::text;

-- l'identità LWIN: un record LWIN sintetico e il vino nativo a cui viene assegnato (percorso WI-011, invariato)
do $$
declare
  v_run uuid;
  v_wine uuid;
begin
  v_run := (catalog.begin_import_run('LIVEX-LWIN7', repeat('e', 64), 'sint-lwin.xlsx', 1, 'wi012e') ->> 'run_id')::uuid;
  perform catalog.stage_source_records(v_run, jsonb_build_array(jsonb_build_object(
    'external_id', '1234567', 'status', 'Live', 'scope', 'wine', 'country', 'Italy', 'region', 'Toscana',
    'payload', jsonb_build_object('display_name', 'Sintetico LWIN'), 'raw', '{}'::jsonb, 'content_hash', pg_temp.h('lwin'))));
  perform catalog.finish_import_run(v_run, 1, '{"test":true,"data_rows":1}');
  v_wine := catalog.add_manual_wine(pg_temp.c('pa')::uuid, 'Vino Con Lwin', null, null, null, null, null, null, 'wi012e', 'wi012e');
  perform catalog.assign_official_lwin(v_wine, '1234567', 'wi012e', 'wi012e');
  insert into ctx values ('wine_lwin', v_wine::text);
end $$;

-- ===================================================================================================
-- 1. Fonte non autorizzata: l'import è rifiutato e l'anteprima la dichiara bloccata
-- ===================================================================================================
do $$
declare v_ok boolean := false; v_prev jsonb;
begin
  begin perform catalog.begin_import_run('SINT-NONAUTH', repeat('a', 64), 'x.csv', 1, 'wi012e');
  exception when insufficient_privilege then v_ok := true; end;
  v_prev := catalog.source_wine_preview('SINT-NONAUTH', 'X-1', pg_temp.c('pa')::uuid, 'Qualsiasi');
  perform pg_temp.rec(1, 'una fonte non autorizzata non importa nulla e non dà identità',
    v_ok and v_prev ->> 'decision' = 'blocked' and v_prev ->> 'reason' = 'source_not_authorized', v_prev::text);
end $$;

-- ===================================================================================================
-- 2. Staging generico della fonte autorizzata (senza LWIN) e regola in bozza
-- ===================================================================================================
do $$
declare
  v_run uuid;
  v_ok boolean := false;
  v_prev jsonb;
  v_rec bigint;
begin
  -- 2a. un record senza identificativo è rifiutato dallo staging
  v_run := (catalog.begin_import_run('SINT-MULTI', repeat('b', 64), 'multi-1.csv', 8, 'wi012e') ->> 'run_id')::uuid;
  begin
    perform catalog.stage_source_records(v_run, jsonb_build_array(jsonb_build_object(
      'status', 'Live', 'scope', 'wine', 'payload', '{}'::jsonb, 'raw', '{}'::jsonb, 'content_hash', pg_temp.h('senza id'))));
  exception when not_null_violation or check_violation or invalid_parameter_value then v_ok := true; end;
  perform pg_temp.rec(2, 'un record senza identificativo è rifiutato dallo staging', v_ok);

  -- 2b. staging reale di sei record, nessun LWIN
  perform catalog.stage_source_records(v_run, jsonb_build_array(
    jsonb_build_object('external_id', 'S-001', 'status', 'Live', 'scope', 'wine', 'country', 'France', 'region', 'Borgogna', 'payload', jsonb_build_object('name', 'Cuvée Sintetica'), 'raw', '{}'::jsonb, 'content_hash', pg_temp.h('S-001')),
    jsonb_build_object('external_id', 'S-002', 'status', 'Live', 'scope', 'wine', 'country', 'Italy', 'region', 'Toscana', 'payload', jsonb_build_object('name', 'Vino Con Lwin'), 'raw', '{}'::jsonb, 'content_hash', pg_temp.h('S-002')),
    jsonb_build_object('external_id', 'S-003', 'status', 'Live', 'scope', 'wine', 'country', 'France', 'region', 'Borgogna', 'payload', jsonb_build_object('name', 'Cuvee  Sintetica'), 'raw', '{}'::jsonb, 'content_hash', pg_temp.h('S-003')),
    jsonb_build_object('external_id', 'S-004', 'status', 'Live', 'scope', 'other', 'payload', '{}'::jsonb, 'raw', '{}'::jsonb, 'content_hash', pg_temp.h('S-004')),
    jsonb_build_object('external_id', 'S-005', 'status', 'Live', 'scope', 'wine', 'country', 'France', 'region', 'Borgogna', 'payload', jsonb_build_object('name', 'Cuvée Sintetica'), 'raw', '{}'::jsonb, 'content_hash', pg_temp.h('S-005')),
    jsonb_build_object('external_id', 'S-006', 'status', 'Live', 'scope', 'wine', 'payload', jsonb_build_object('name', 'Altro Vino'), 'raw', '{}'::jsonb, 'content_hash', pg_temp.h('S-006')),
    jsonb_build_object('external_id', 'S-007', 'status', 'Live', 'scope', 'wine', 'payload', '{}'::jsonb, 'raw', '{}'::jsonb, 'content_hash', pg_temp.h('S-007')),
    jsonb_build_object('external_id', 'S-008', 'status', 'Live', 'scope', 'wine', 'payload', '{}'::jsonb, 'raw', '{}'::jsonb, 'content_hash', pg_temp.h('S-008'))));
  perform catalog.finish_import_run(v_run, 8, '{"test":true,"data_rows":8}');
  select count(*) into v_rec from catalog.source_records r join catalog.sources s on s.id = r.source_id where s.code = 'SINT-MULTI';
  perform pg_temp.rec(3, 'lo staging generico accoglie una fonte non LWIN: otto record di fonte, nessun vino creato', v_rec = 8 and (select count(*) from catalog.wines) = 1,
    'record=' || v_rec);

  -- 2c. regola in bozza: non fa entrare nulla
  perform catalog.source_rule_register('SINT-MULTI', 'v1', 'regola sintetica di prova', 'wi012e');
  v_prev := catalog.source_wine_preview('SINT-MULTI', 'S-001', pg_temp.c('pa')::uuid, 'Cuvée Sintetica');
  v_ok := false;
  begin perform catalog.source_wine_resolve('SINT-MULTI', 'S-001', 'create', pg_temp.c('pa')::uuid, 'Cuvée Sintetica', null, null, null, null, null, null, null, 'prova', 'wi012e');
  exception when insufficient_privilege then v_ok := true; end;
  perform pg_temp.rec(4, 'con la regola in bozza l''anteprima è bloccata e la porta rifiuta (nessun vino creato)',
    v_prev ->> 'reason' = 'rule_not_approved' and v_ok and (select count(*) from catalog.wines) = 1, v_prev::text);

  perform catalog.source_rule_approve('SINT-MULTI', 'v1', 'wi012e');
end $$;

-- ===================================================================================================
-- 3. Anteprima senza scritture, con la prova del record
-- ===================================================================================================
do $$
declare
  v_ev0 bigint := (select count(*) from catalog.canonical_events);
  v_w0 bigint := (select count(*) from catalog.wines);
  v_e0 bigint := (select count(*) from catalog.external_identifiers);
  v_f0 bigint := (select count(*) from catalog.import_findings);
  v_prev jsonb;
begin
  v_prev := catalog.source_wine_preview('SINT-MULTI', 'S-001', pg_temp.c('pa')::uuid, 'Cuvée Sintetica');
  perform pg_temp.rec(5, 'l''anteprima propone di creare l''identità con la prova del record e non scrive nulla',
    v_prev ->> 'decision' = 'create_identity'
      and (v_prev -> 'evidence' ->> 'content_hash') = pg_temp.h('S-001')
      and (v_prev -> 'evidence' ->> 'source') = 'SINT-MULTI'
      and (select count(*) from catalog.canonical_events) = v_ev0 and (select count(*) from catalog.wines) = v_w0
      and (select count(*) from catalog.external_identifiers) = v_e0 and (select count(*) from catalog.import_findings) = v_f0,
    v_prev::text);
end $$;

-- ===================================================================================================
-- 4. Nuova identità non LWIN, idempotenza
-- ===================================================================================================
do $$
declare
  r1 jsonb; r2 jsonb; v_wine uuid; w catalog.wines%rowtype;
begin
  r1 := catalog.source_wine_resolve('SINT-MULTI', 'S-001', 'create', pg_temp.c('pa')::uuid, 'Cuvée Sintetica', 'Rosso', null, null, null, null, null, null, 'prima voce', 'wi012e');
  v_wine := (r1 ->> 'wine_id')::uuid;
  insert into ctx values ('wine_s001', v_wine::text);
  select * into w from catalog.wines where id = v_wine;
  perform pg_temp.rec(6, 'nasce un''identità nativa SENZA LWIN (origin manual, lwin7 null), con provenienza nella nota',
    r1 ->> 'state' = 'created' and w.origin = 'manual' and w.lwin7 is null and w.lwin_assigned_record_id is null
      and w.provenance_note like '%SINT-MULTI S-001%' and w.status = 'active', r1::text);
  perform pg_temp.rec(7, 'l''identificativo esterno è registrato con la prova (hash e revisione del record) ed è attivo',
    exists (select 1 from catalog.external_identifiers e where e.wine_id = v_wine and e.how = 'created' and e.status = 'active'
              and e.evidence ->> 'content_hash' = pg_temp.h('S-001') and (e.evidence ->> 'revision')::int = 1));

  r2 := catalog.source_wine_resolve('SINT-MULTI', 'S-001', 'create', pg_temp.c('pa')::uuid, 'Cuvée Sintetica', 'Rosso', null, null, null, null, null, null, 'ripetizione', 'wi012e');
  perform pg_temp.rec(8, 'ripetere la stessa risoluzione è idempotente: nessun secondo vino, nessun secondo identificativo',
    r2 ->> 'state' = 'already_linked' and (r2 ->> 'replay')::boolean and r2 ->> 'wine_id' = v_wine::text
      and (select count(*) from catalog.wines where name_key = catalog.fold_text('Cuvée Sintetica')) = 1
      and (select count(*) from catalog.external_identifiers where wine_id = v_wine) = 1, r2::text);
end $$;

-- ===================================================================================================
-- 5. Collegamento a un'identità LWIN preesistente, conflitto
-- ===================================================================================================
do $$
declare
  r jsonb; v_ok boolean := false; v_wine uuid := pg_temp.c('wine_lwin')::uuid; v_n bigint := (select count(*) from catalog.wines);
begin
  r := catalog.source_wine_resolve('SINT-MULTI', 'S-002', 'link', null, null, null, null, null, null, null, null, v_wine, 'stesso vino della fonte LWIN', 'wi012e');
  perform pg_temp.rec(9, 'un record di un''altra fonte si collega a un''identità LWIN esistente senza crearne una nuova e senza toccarne il LWIN',
    r ->> 'state' = 'linked' and (select count(*) from catalog.wines) = v_n
      and (select lwin7 from catalog.wines where id = v_wine) = '1234567'
      and exists (select 1 from catalog.external_identifiers e where e.wine_id = v_wine and e.how = 'linked' and e.status = 'active'), r::text);

  -- conflitto: lo stesso record non può identificare un altro vino
  begin
    perform catalog.source_wine_resolve('SINT-MULTI', 'S-002', 'link', null, null, null, null, null, null, null, null, pg_temp.c('wine_s001')::uuid, 'conflitto', 'wi012e');
  exception when unique_violation then v_ok := true; end;
  perform pg_temp.rec(10, 'lo stesso record di fonte non può identificare due vini: conflitto rifiutato', v_ok);
end $$;

-- ===================================================================================================
-- 6. Doppione possibile → curatela; omonimo di un altro produttore → vino distinto; record non vino; record mancante
-- ===================================================================================================
do $$
declare
  r jsonb; r2 jsonb; v_ok boolean := false; v_findings bigint; v_n bigint := (select count(*) from catalog.wines);
begin
  r := catalog.source_wine_resolve('SINT-MULTI', 'S-003', 'create', pg_temp.c('pa')::uuid, 'Cuvee  Sintetica', null, null, null, null, null, null, null, 'forse lo stesso', 'wi012e');
  r2 := catalog.source_wine_resolve('SINT-MULTI', 'S-003', 'create', pg_temp.c('pa')::uuid, 'Cuvee  Sintetica', null, null, null, null, null, null, null, 'ancora', 'wi012e');
  select count(*) into v_findings from catalog.import_findings f join catalog.sources s on s.id = f.source_id
   where s.code = 'SINT-MULTI' and f.kind = 'possible_duplicate' and f.external_id = 'S-003' and f.review_status = 'open';
  perform pg_temp.rec(11, 'stesso produttore e stesso nome (accenti e spazi esclusi): NON si crea, il possibile doppione va alla curatela una volta sola',
    r ->> 'state' = 'possible_duplicate' and r2 ->> 'state' = 'possible_duplicate' and v_findings = 1
      and (select count(*) from catalog.wines) = v_n
      and not exists (select 1 from catalog.external_identifiers e where e.value = 'S-003'), r::text);

  r := catalog.source_wine_resolve('SINT-MULTI', 'S-005', 'create', pg_temp.c('pb')::uuid, 'Cuvée Sintetica', null, null, null, null, null, null, null, 'omonimo di un altro produttore', 'wi012e');
  insert into ctx values ('wine_s005', r ->> 'wine_id');
  perform pg_temp.rec(12, 'lo stesso nome di un ALTRO produttore è un altro vino (omonimi distinti)',
    r ->> 'state' = 'created' and r ->> 'wine_id' <> pg_temp.c('wine_s001')
      and (select count(distinct producer_id) from catalog.wines where name_key = catalog.fold_text('Cuvée Sintetica')) = 2, r::text);

  begin perform catalog.source_wine_resolve('SINT-MULTI', 'S-004', 'create', pg_temp.c('pa')::uuid, 'Altro', null, null, null, null, null, null, null, 'non è un vino', 'wi012e');
  exception when invalid_parameter_value then v_ok := true; end;
  perform pg_temp.rec(13, 'un record fuori ambito vino è rifiutato', v_ok);

  v_ok := false;
  begin perform catalog.source_wine_resolve('SINT-MULTI', 'NON-ESISTE', 'create', pg_temp.c('pa')::uuid, 'Altro', null, null, null, null, null, null, null, 'manca', 'wi012e');
  exception when no_data_found then v_ok := true; when others then v_ok := sqlstate = 'P0002'; end;
  perform pg_temp.rec(14, 'un record di fonte inesistente è rifiutato', v_ok);

  v_ok := false;
  begin perform catalog.source_wine_resolve('SINT-MULTI', '', 'create', pg_temp.c('pa')::uuid, 'Altro', null, null, null, null, null, null, null, 'senza id', 'wi012e');
  exception when invalid_parameter_value then v_ok := true; end;
  perform pg_temp.rec(15, 'una risoluzione senza identificativo è rifiutata dalla porta', v_ok);
end $$;

-- ===================================================================================================
-- 7. Annate, formati, arricchimento con provenienza
-- ===================================================================================================
do $$
declare
  v_w uuid := pg_temp.c('wine_s001')::uuid; v1 uuid; v2 uuid; f1 uuid; f2 uuid; v_claim bigint; v_src uuid; v_rec bigint;
begin
  v1 := catalog.add_wine_vintage(v_w, 2019, false, null, null, null, 'wi012e', 'wi012e');
  v2 := catalog.add_wine_vintage(v_w, 2020, false, null, null, null, 'wi012e', 'wi012e');
  f1 := catalog.add_wine_format(v1, 750, 1, null, null, null, null, 'wi012e', 'wi012e');
  f2 := catalog.add_wine_format(v1, 1500, 1, null, null, null, null, 'wi012e', 'wi012e');
  perform pg_temp.rec(16, 'annate e formati restano distinti sotto la stessa identità nativa (nessun LWIN richiesto)',
    v1 <> v2 and f1 <> f2 and (select count(*) from catalog.wine_vintages where wine_id = v_w) = 2
      and (select lwin7 from catalog.wines where id = v_w) is null);

  select id into v_src from catalog.sources where code = 'SINT-MULTI';
  select id into v_rec from catalog.source_records where source_id = v_src and external_id = 'S-001';
  v_claim := catalog.propose_attribute_claim('service_temperature_c', 'wine', v_w, '16'::jsonb, v_src, v_rec, 'dichiarato dalla fonte sintetica', 'wi012e');
  perform pg_temp.rec(17, 'l''arricchimento entra come rivendicazione PROPOSTA con fonte e record: non sovrascrive l''identità',
    exists (select 1 from catalog.attribute_claims where id = v_claim and status = 'proposed' and source_id = v_src and source_record_id = v_rec)
      and (select name from catalog.wines where id = v_w) = 'Cuvée Sintetica');
end $$;

-- ===================================================================================================
-- 7b. Identificativi con schema: GTIN diverso dall'identificativo del record, coerenza vino/annata/formato, collegamenti
--     idempotenti; un'identità sostenuta da una sola fonte e una sostenuta da due (prova della revoca più sotto)
-- ===================================================================================================
insert into catalog.sources (code, name, authorization_status, trust_tier) values ('SINT-ALT', 'Seconda fonte sintetica', 'authorized', 3);
do $$
declare
  v_w uuid := pg_temp.c('wine_s001')::uuid; v_src uuid; v_rec bigint; v1 uuid; f1 uuid; f2 uuid; v_other_v uuid; v_ow uuid;
  v_ok boolean; v_run uuid; r jsonb; v_solo uuid; v_doppia uuid;
begin
  select id into v_src from catalog.sources where code = 'SINT-MULTI';
  select id into v_rec from catalog.source_records where source_id = v_src and external_id = 'S-001';
  select id into v1 from catalog.wine_vintages where wine_id = v_w and vintage_year = 2019;
  select id into f1 from catalog.wine_formats where vintage_id = v1 and volume_ml = 750;
  select id into f2 from catalog.wine_formats where vintage_id = v1 and volume_ml = 1500;
  -- un'altra identità con una propria annata: serve a provare le associazioni incoerenti
  v_ow := catalog.add_manual_wine(pg_temp.c('pb')::uuid, 'Vino Di Controllo B', null, null, null, null, null, null, 'wi012e', 'wi012e');
  v_other_v := catalog.add_wine_vintage(v_ow, 2015, false, null, null, null, 'wi012e', 'wi012e');

  -- 28: il GTIN è un codice dichiarato dal record, diverso dal suo identificativo; il record deve solo appartenere alla fonte
  insert into catalog.external_identifiers (scheme, value, wine_id, vintage_id, format_id, source_id, source_record_id, how, evidence, linked_by)
    values ('gtin', '8000000000008', v_w, v1, f1, v_src, v_rec, 'linked', '{"nota":"gtin dichiarato dal record"}', 'wi012e');
  -- lo stesso GTIN può avere un'altra associazione legittima (altro formato): non è una chiave univoca dell'annata
  insert into catalog.external_identifiers (scheme, value, wine_id, vintage_id, format_id, source_id, source_record_id, how, evidence, linked_by)
    values ('gtin', '8000000000008', v_w, v1, f2, v_src, v_rec, 'linked', '{"nota":"stesso codice, altro formato"}', 'wi012e');
  perform pg_temp.rec(28, 'un GTIN diverso dall''identificativo del record è ammesso e può avere più associazioni legittime (formati diversi)',
    (select count(*) from catalog.external_identifiers where scheme = 'gtin' and value = '8000000000008' and status = 'active') = 2);

  -- 29: incoerenze rifiutate
  v_ok := true;
  begin insert into catalog.external_identifiers (scheme, value, wine_id, source_id, how, linked_by) values ('gtin', 'ABC12345', v_w, v_src, 'linked', 'wi012e'); v_ok := false;
  exception when check_violation then null; end;
  begin insert into catalog.external_identifiers (scheme, value, wine_id, vintage_id, source_id, how, linked_by) values ('gtin', '8000000000015', v_w, v_other_v, v_src, 'linked', 'wi012e'); v_ok := false;
  exception when check_violation then null; end;
  begin insert into catalog.external_identifiers (scheme, value, wine_id, format_id, source_id, how, linked_by) values ('gtin', '8000000000022', v_w, f1, v_src, 'linked', 'wi012e'); v_ok := false;
  exception when check_violation then null; end;
  begin insert into catalog.external_identifiers (scheme, value, wine_id, source_id, source_record_id, how, linked_by) values ('source_record', 'NON-COERENTE', v_w, v_src, v_rec, 'linked', 'wi012e'); v_ok := false;
  exception when check_violation then null; end;
  perform pg_temp.rec(29, 'GTIN malformato, annata di un altro vino, formato senza annata e record non coerente sono rifiutati', v_ok);

  -- 30: lo stesso collegamento attivo non si ripete (idempotenza), anche per il GTIN
  v_ok := false;
  begin insert into catalog.external_identifiers (scheme, value, wine_id, vintage_id, format_id, source_id, source_record_id, how, linked_by)
    values ('gtin', '8000000000008', v_w, v1, f1, v_src, v_rec, 'linked', 'wi012e');
  exception when unique_violation then v_ok := true; end;
  perform pg_temp.rec(30, 'lo stesso collegamento attivo (codice, identità, annata, formato, fonte) non si ripete', v_ok);

  -- identità sostenute: una da una sola fonte, una da due fonti (per la prova della revoca)
  v_run := (catalog.begin_import_run('SINT-ALT', repeat('e', 64), 'alt-1.csv', 1, 'wi012e') ->> 'run_id')::uuid;
  perform catalog.stage_source_records(v_run, jsonb_build_array(
    jsonb_build_object('external_id', 'ALT-8', 'status', 'Live', 'scope', 'wine', 'payload', '{}'::jsonb, 'raw', '{}'::jsonb, 'content_hash', pg_temp.h('ALT-8'))));
  perform catalog.finish_import_run(v_run, 1, '{"test":true,"data_rows":1}');
  perform catalog.source_rule_register('SINT-ALT', 'v1', 'regola sintetica della seconda fonte', 'wi012e');
  perform catalog.source_rule_approve('SINT-ALT', 'v1', 'wi012e');
  r := catalog.source_wine_resolve('SINT-MULTI', 'S-007', 'create', pg_temp.c('pb')::uuid, 'Vino Sostenuto Da Una Fonte', null, null, null, null, null, null, null, 'wi012e', 'wi012e');
  v_solo := (r ->> 'wine_id')::uuid;
  r := catalog.source_wine_resolve('SINT-MULTI', 'S-008', 'create', pg_temp.c('pb')::uuid, 'Vino Sostenuto Da Due Fonti', null, null, null, null, null, null, null, 'wi012e', 'wi012e');
  v_doppia := (r ->> 'wine_id')::uuid;
  perform catalog.source_wine_resolve('SINT-ALT', 'ALT-8', 'link', null, null, null, null, null, null, null, null, v_doppia, 'stessa identità, seconda fonte', 'wi012e');
  perform catalog.set_native_publication(v_solo, true, null, 'wi012e');
  perform catalog.set_native_publication(v_doppia, true, null, 'wi012e');
  -- una rivendicazione accettata dalla prima fonte sull'identità sostenuta da una sola fonte
  perform catalog.review_attribute_claim(
    catalog.propose_attribute_claim('service_temperature_c', 'wine', v_solo, '17'::jsonb, v_src,
      (select id from catalog.source_records where source_id = v_src and external_id = 'S-007'), 'dichiarato da SINT-MULTI', 'wi012e'),
    'accepted', 'wi012e');
  insert into ctx values ('wine_solo', v_solo::text), ('wine_doppia', v_doppia::text);
  perform pg_temp.rec(31, 'un''identità può essere sostenuta da due fonti (due identificativi attivi) senza duplicarsi',
    (select count(*) from catalog.external_identifiers where wine_id = v_doppia and status = 'active') = 2
      and (select count(*) from catalog.external_identifiers where wine_id = v_solo and status = 'active') = 1);
end $$;

-- ===================================================================================================
-- 8. I consumatori del catalogo non presuppongono LWIN
-- ===================================================================================================
do $$
declare v_w uuid := pg_temp.c('wine_s001')::uuid; v_found boolean; v_sheet jsonb;
begin
  select exists (select 1 from catalog.search_wines('Cuvée Sintetica', 10) s where s.wine_id = v_w and s.lwin7 is null) into v_found;
  v_sheet := catalog.wine_sheet(v_w);
  perform pg_temp.rec(18, 'la ricerca canonica e la scheda del vino funzionano per un''identità senza LWIN',
    v_found and v_sheet is not null, coalesce(left(v_sheet::text, 200), ''));
exception when others then
  perform pg_temp.rec(18, 'la ricerca canonica e la scheda del vino funzionano per un''identità senza LWIN', false, sqlerrm);
end $$;

-- 8b. La ricerca pubblica (solo dentro la transazione, con l'interruttore acceso e poi ripristinato dal ROLLBACK)
update catalog.public_projection_settings set enabled = true;
select catalog.set_native_publication(pg_temp.c('wine_s001')::uuid, true, 'pubblicazione di prova', 'wi012e') as _g \gset
select pg_temp.c('wine_s001') as ws \gset
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000e12","role":"authenticated"}', true) as _j \gset
set local role authenticated;
create temp table ricerca_pubblica on commit drop as
  select * from public.vini_canonici_cerca('Produttore Sintetico A', 'Cuvée Sintetica', 5, null);
create temp table ricerca_uuid on commit drop as
  select * from public.vini_canonici_cerca('', '', 5, :'ws');
reset role;
do $$
begin
  perform pg_temp.rec(27, 'la ricerca canonica pubblica trova un''identità nativa pubblicata senza LWIN, per nome e per UUID, senza inventare un codice',
    exists (select 1 from ricerca_pubblica r where r.vino_id = pg_temp.c('wine_s001')::uuid and r.lwin7 is null)
      and exists (select 1 from ricerca_uuid r where r.vino_id = pg_temp.c('wine_s001')::uuid and r.lwin7 is null),
    (select count(*) from ricerca_pubblica)::text || '/' || (select count(*) from ricerca_uuid)::text);
end $$;

-- ===================================================================================================
-- 9. Fusione autorizzata: l'identificativo segue l'identità vigente
-- ===================================================================================================
do $$
declare
  v_a uuid := pg_temp.c('wine_s001')::uuid; v_b uuid;
  v_cand bigint; r jsonb;
begin
  -- due identità dello STESSO produttore (le fusioni fra produttori diversi sono vietate dal catalogo)
  r := catalog.source_wine_resolve('SINT-MULTI', 'S-006', 'create', pg_temp.c('pa')::uuid, 'Altro Vino', null, null, null, null, null, null, null, 'seconda dichiarazione', 'wi012e');
  v_b := (r ->> 'wine_id')::uuid;
  v_cand := catalog.open_duplicate_candidate('wine', v_a, v_b, 'stesso vino dichiarato da due fonti (test)', 'wi012e');
  perform catalog.review_duplicate_candidate(v_cand, 'same', 'wi012e', 'stesso vino (test)');
  perform catalog.merge_canonical_entity(v_cand, case when v_a < v_b then 'a' else 'b' end, 'wi012e', 'fusione autorizzata (test)');
  insert into ctx values ('wine_s006', v_b::text);
  r := catalog.source_wine_resolve('SINT-MULTI', 'S-006', 'create', pg_temp.c('pa')::uuid, 'Altro Vino', null, null, null, null, null, null, null, 'dopo la fusione', 'wi012e');
  perform pg_temp.rec(19, 'dopo una fusione autorizzata l''identificativo risolve all''identità vigente, senza crearne una nuova',
    r ->> 'state' = 'already_linked' and r ->> 'effective_wine_id' = catalog.wine_effective(v_b)::text
      and exists (select 1 from catalog.wine_source_identifiers i where i.value = 'S-006' and i.effective_wine_id = catalog.wine_effective(v_b)
                    and i.effective_wine_id in (v_a, v_b)),
    r::text);
end $$;

-- ===================================================================================================
-- 10. Revoca della fonte
-- ===================================================================================================
do $$
declare
  r jsonb; v_prev jsonb; v_ok boolean := false; v_rows bigint := (select count(*) from catalog.external_identifiers);
begin
  r := catalog.source_revoke('SINT-MULTI', 'autorizzazione ritirata (test)', 'wi012e');
  v_prev := catalog.source_wine_preview('SINT-MULTI', 'S-006', pg_temp.c('pa')::uuid, 'Altro Vino');
  begin perform catalog.begin_import_run('SINT-MULTI', repeat('c', 64), 'multi-2.csv', 1, 'wi012e');
  exception when insufficient_privilege then v_ok := true; end;
  perform pg_temp.rec(20, 'la revoca della fonte revoca i suoi identificativi (le righe e le prove restano), chiude regola, import e nuove risoluzioni',
    (r ->> 'external_ids_revoked')::int >= 2
      and (select count(*) from catalog.external_identifiers) = v_rows
      and not exists (select 1 from catalog.external_identifiers e join catalog.sources s on s.id = e.source_id where s.code = 'SINT-MULTI' and e.status = 'active')
      and (select count(*) from catalog.external_identifiers e where e.status = 'revoked' and e.revoked_by = 'wi012e' and e.revoke_reason is not null and e.evidence <> '{}'::jsonb) = (r ->> 'external_ids_revoked')::int
      and v_prev ->> 'reason' = 'source_not_authorized' and v_ok
      and not exists (select 1 from catalog.source_ingest_rules ru join catalog.sources s2 on s2.id = ru.source_id where s2.code = 'SINT-MULTI' and ru.status = 'approved'), r::text);
  perform pg_temp.rec(21, 'le identità nate dalla fonte revocata restano attive ma finiscono nella coda di riesame',
    exists (select 1 from catalog.source_revocation_review where source_code = 'SINT-MULTI')
      and (select status from catalog.wines where id = pg_temp.c('wine_s001')::uuid) in ('active', 'merged')
      and (select lwin7 from catalog.wines where id = pg_temp.c('wine_lwin')::uuid) = '1234567');
end $$;

-- 10b. Effetti della revoca oltre gli identificativi: attributi superati, identità sostenuta da una sola fonte ritirata dalla
--      pubblicazione (non cancellata), identità sostenuta anche da un'altra fonte invariata, dati degli utenti intoccati
do $$
declare
  v_solo uuid := pg_temp.c('wine_solo')::uuid; v_doppia uuid := pg_temp.c('wine_doppia')::uuid;
begin
  perform pg_temp.rec(32, 'dopo la revoca gli attributi dichiarati dalla fonte non sono più verificati (superati) e la scheda non li mostra',
    not exists (select 1 from catalog.attribute_claims c join catalog.sources s on s.id = c.source_id
                 where s.code = 'SINT-MULTI' and c.status in ('proposed', 'accepted'))
      and exists (select 1 from catalog.attribute_claims c where c.wine_id = v_solo and c.status = 'superseded')
      and jsonb_array_length(coalesce(catalog.wine_sheet(v_solo) -> 'verified_attributes', '[]'::jsonb)) = 0);
  perform pg_temp.rec(33, 'l''identità sostenuta solo dalla fonte revocata è ritirata dalla pubblicazione ma NON cancellata; resta nella coda di riesame',
    (select native_published_at from catalog.wines where id = v_solo) is null
      and (select status from catalog.wines where id = v_solo) = 'active'
      and exists (select 1 from catalog.source_revocation_review where wine_id = v_solo));
  perform pg_temp.rec(34, 'l''identità sostenuta anche da un''altra fonte resta pubblicata e fuori dalla coda di riesame',
    (select native_published_at from catalog.wines where id = v_doppia) is not null
      and (select count(*) from catalog.external_identifiers where wine_id = v_doppia and status = 'active') = 1
      and not exists (select 1 from catalog.source_revocation_review where wine_id = v_doppia));
  perform pg_temp.rec(35, 'la revoca di una fonte non tocca l''identità LWIN né la fonte LWIN',
    (select count(*) from catalog.wines where lwin7 = '1234567') = 1
      and (select authorization_status from catalog.sources where code = 'LIVEX-LWIN7') <> 'revoked');
end $$;

-- ===================================================================================================
-- 10c. WI-EXECUTION-13: revoca SEQUENZIALE di più fonti. L'identità resta pubblicata finché una fonte autorizzata ha un
--      identificativo di RECORD attivo sulla sua identità vigente; quando l'ultima è revocata, si ritira (anche se la fonte
--      revocata per ultima l'aveva solo COLLEGATA). Un vino manuale pubblicato per altra via non si ritira mai.
-- ===================================================================================================
create function pg_temp.mksrc(p_code text, p_ids text[], p_ch text)
returns void language plpgsql as $f$
declare v_run uuid; v_id text; v_recs jsonb := '[]'::jsonb;
begin
  insert into catalog.sources (code, name, authorization_status, trust_tier) values (p_code, 'Fonte sintetica ' || p_code, 'authorized', 3);
  v_run := (catalog.begin_import_run(p_code, repeat(p_ch, 64), p_code || '.csv', cardinality(p_ids), 'wi012e') ->> 'run_id')::uuid;
  foreach v_id in array p_ids loop
    v_recs := v_recs || jsonb_build_array(jsonb_build_object('external_id', v_id, 'status', 'Live', 'scope', 'wine',
      'payload', '{}'::jsonb, 'raw', '{}'::jsonb, 'content_hash', pg_temp.h(p_code || v_id)));
  end loop;
  perform catalog.stage_source_records(v_run, v_recs);
  perform catalog.finish_import_run(v_run, cardinality(p_ids), format('{"test":true,"data_rows":%s}', cardinality(p_ids))::jsonb);
  perform catalog.source_rule_register(p_code, 'v1', 'regola sintetica', 'wi012e');
  perform catalog.source_rule_approve(p_code, 'v1', 'wi012e');
end $f$;

create function pg_temp.crea(p_src text, p_ext text, p_name text) returns uuid language sql as $f$
  select (catalog.source_wine_resolve(p_src, p_ext, 'create', pg_temp.c('pa')::uuid, p_name, null, null, null, null, null, null, null, 'creata (test 10c)', 'wi012e') ->> 'wine_id')::uuid
$f$;
create function pg_temp.collega(p_src text, p_ext text, p_wine uuid) returns void language sql as $f$
  select catalog.source_wine_resolve(p_src, p_ext, 'link', null, null, null, null, null, null, null, null, p_wine, 'collegata (test 10c)', 'wi012e')
$f$;
create function pg_temp.pub(p_wine uuid) returns boolean language sql as $f$
  select native_published_at is not null from catalog.wines where id = p_wine
$f$;

do $$
declare
  v_x uuid; v_y uuid; v_z uuid; v_m uuid; v_w1 uuid; v_w2 uuid; v_surv uuid; v_cand bigint; r jsonb;
  v_ok1 boolean; v_ok2 boolean; v_ok3 boolean; v_wines bigint; v_ids bigint;
begin
  -- 38: A crea, B collega; revoca di A (B resta) poi di B: all'ultima revoca l'identità si ritira, non si cancella
  perform pg_temp.mksrc('SINT-R1A', array['R1A-1'], 'a');
  perform pg_temp.mksrc('SINT-R1B', array['R1B-1'], 'b');
  v_x := pg_temp.crea('SINT-R1A', 'R1A-1', 'Revoca Sequenziale Alfa');
  perform pg_temp.collega('SINT-R1B', 'R1B-1', v_x);
  perform catalog.set_native_publication(v_x, true, null, 'wi012e');
  v_wines := (select count(*) from catalog.wines); v_ids := (select count(*) from catalog.external_identifiers);
  perform catalog.source_revoke('SINT-R1A', 'prima revoca (test 10c)', 'wi012e');
  v_ok1 := pg_temp.pub(v_x);
  r := catalog.source_revoke('SINT-R1B', 'seconda revoca (test 10c)', 'wi012e');
  perform pg_temp.rec(38, 'revoca sequenziale A poi B: dopo A l''identità resta pubblicata (B la sostiene), dopo B si ritira; non si cancella e va in riesame',
    v_ok1 and not pg_temp.pub(v_x) and (select status from catalog.wines where id = v_x) = 'active'
      and (r ->> 'native_unpublished')::int = 1
      and exists (select 1 from catalog.source_revocation_review where wine_id = v_x)
      and (select count(*) from catalog.wines) = v_wines and (select count(*) from catalog.external_identifiers) = v_ids,
    'dopoA=' || v_ok1::text || ' dopoB_pubblicata=' || pg_temp.pub(v_x)::text || ' ' || r::text);

  -- 39: ordine inverso (B poi A)
  perform pg_temp.mksrc('SINT-R2A', array['R2A-1'], 'a');
  perform pg_temp.mksrc('SINT-R2B', array['R2B-1'], 'b');
  v_y := pg_temp.crea('SINT-R2A', 'R2A-1', 'Revoca Sequenziale Beta');
  perform pg_temp.collega('SINT-R2B', 'R2B-1', v_y);
  perform catalog.set_native_publication(v_y, true, null, 'wi012e');
  perform catalog.source_revoke('SINT-R2B', 'revoca della fonte che collega (test 10c)', 'wi012e');
  v_ok1 := pg_temp.pub(v_y);
  perform catalog.source_revoke('SINT-R2A', 'revoca della fonte che ha creato (test 10c)', 'wi012e');
  perform pg_temp.rec(39, 'revoca in ordine inverso (B che collega, poi A che ha creato): resta pubblicata dopo B, si ritira dopo A',
    v_ok1 and not pg_temp.pub(v_y) and (select status from catalog.wines where id = v_y) = 'active');

  -- 40: tre fonti (A crea, B e C collegano): si ritira solo quando le ha perse tutte
  perform pg_temp.mksrc('SINT-R3A', array['R3A-1'], 'a');
  perform pg_temp.mksrc('SINT-R3B', array['R3B-1'], 'b');
  perform pg_temp.mksrc('SINT-R3C', array['R3C-1'], 'c');
  v_z := pg_temp.crea('SINT-R3A', 'R3A-1', 'Revoca Sequenziale Gamma');
  perform pg_temp.collega('SINT-R3B', 'R3B-1', v_z);
  perform pg_temp.collega('SINT-R3C', 'R3C-1', v_z);
  perform catalog.set_native_publication(v_z, true, null, 'wi012e');
  perform catalog.source_revoke('SINT-R3A', 'r (test 10c)', 'wi012e');
  perform catalog.source_revoke('SINT-R3B', 'r (test 10c)', 'wi012e');
  v_ok1 := pg_temp.pub(v_z);
  perform catalog.source_revoke('SINT-R3C', 'r (test 10c)', 'wi012e');
  perform pg_temp.rec(40, 'con tre fonti l''identità resta pubblicata finché ne resta una valida e si ritira alla terza revoca',
    v_ok1 and not pg_temp.pub(v_z));

  -- 41: vino creato a mano e pubblicato per altra via, poi collegato da due fonti: nessuna revoca lo ritira
  perform pg_temp.mksrc('SINT-R4A', array['R4A-1'], 'a');
  perform pg_temp.mksrc('SINT-R4B', array['R4B-1'], 'b');
  v_m := catalog.add_manual_wine(pg_temp.c('pa')::uuid, 'Vino Manuale Verificato Altrove', null, null, null, null, null, null, 'creato dal curatore (test 10c)', 'wi012e');
  perform catalog.set_native_publication(v_m, true, null, 'wi012e');
  perform pg_temp.collega('SINT-R4A', 'R4A-1', v_m);
  perform pg_temp.collega('SINT-R4B', 'R4B-1', v_m);
  perform catalog.source_revoke('SINT-R4A', 'r (test 10c)', 'wi012e');
  perform catalog.source_revoke('SINT-R4B', 'r (test 10c)', 'wi012e');
  perform pg_temp.rec(41, 'un vino manuale pubblicato per altra via e solo COLLEGATO a fonti non si ritira quando le fonti sono revocate',
    pg_temp.pub(v_m) and (select status from catalog.wines where id = v_m) = 'active');

  -- 42: identità fuse: A crea W1, B crea W2, fusione autorizzata; l'identità vigente segue le fusioni in entrambe le revoche
  perform pg_temp.mksrc('SINT-R5A', array['R5A-1'], 'a');
  perform pg_temp.mksrc('SINT-R5B', array['R5B-1'], 'b');
  v_w1 := pg_temp.crea('SINT-R5A', 'R5A-1', 'Revoca Fusione Uno');
  v_w2 := pg_temp.crea('SINT-R5B', 'R5B-1', 'Revoca Fusione Due');
  v_cand := catalog.open_duplicate_candidate('wine', v_w1, v_w2, 'stesso vino da due fonti (test 10c)', 'wi012e');
  perform catalog.review_duplicate_candidate(v_cand, 'same', 'wi012e', 'stesso vino (test 10c)');
  perform catalog.merge_canonical_entity(v_cand, case when v_w1 < v_w2 then 'a' else 'b' end, 'wi012e', 'fusione autorizzata (test 10c)');
  v_surv := catalog.wine_effective(v_w1);
  perform catalog.set_native_publication(v_surv, true, null, 'wi012e');
  perform catalog.source_revoke('SINT-R5A', 'r (test 10c)', 'wi012e');
  v_ok1 := pg_temp.pub(v_surv);
  perform catalog.source_revoke('SINT-R5B', 'r (test 10c)', 'wi012e');
  perform pg_temp.rec(42, 'identità fuse: dopo la prima revoca l''identità vigente resta pubblicata (l''altra fonte la sostiene), dopo la seconda si ritira',
    v_ok1 and not pg_temp.pub(v_surv) and catalog.wine_effective(v_w1) = catalog.wine_effective(v_w2) and v_surv = catalog.wine_effective(v_w2),
    'superstite=' || v_surv::text || ' pubblicata_dopo_prima=' || v_ok1::text);

  -- 43: storico e dati: nessun evento perso, nessuna riga cancellata, LWIN invariata
  -- 44: perdere solo un GTIN (nessun identificativo di record) non cambia il sostegno: un'identità ripubblicata di proposito
  --     dopo una revoca non si ritira di nuovo perché una fonte che la collegava per codice viene revocata
  perform pg_temp.mksrc('SINT-R6A', array['R6A-1'], 'a');
  perform pg_temp.mksrc('SINT-R6B', array['R6B-1'], 'b');
  v_x := pg_temp.crea('SINT-R6A', 'R6A-1', 'Revoca Ripubblicata Delta');
  perform catalog.set_native_publication(v_x, true, null, 'wi012e');
  perform catalog.gtin_link('9780306406157', v_x, null, null, 'SINT-R6B', null, 'vino', 'declared', null, 'codice dichiarato dalla seconda fonte (test 10c)', 'wi012e');
  perform catalog.source_revoke('SINT-R6A', 'r (test 10c)', 'wi012e');                 -- resta senza record: si ritira
  v_ok1 := not pg_temp.pub(v_x);
  perform catalog.set_native_publication(v_x, true, null, 'wi012e');                     -- decisione deliberata del curatore
  perform catalog.source_revoke('SINT-R6B', 'r (test 10c)', 'wi012e');                 -- aveva solo un GTIN
  perform pg_temp.rec(44, 'la revoca di una fonte che collegava l''identità solo per GTIN non ritira un''identità che il curatore ha ripubblicato di proposito',
    v_ok1 and pg_temp.pub(v_x));

  -- 45: la coda di riesame è del solo curatore
  perform pg_temp.rec(45, 'la coda di riesame delle revoche è leggibile dal solo curatore (né anon, né authenticated, né service_role)',
    has_table_privilege('catalog_curator', 'catalog.source_revocation_review', 'select')
      and not has_table_privilege('anon', 'catalog.source_revocation_review', 'select')
      and not has_table_privilege('authenticated', 'catalog.source_revocation_review', 'select')
      and not has_table_privilege('service_role', 'catalog.source_revocation_review', 'select')
      and not has_function_privilege('authenticated', 'catalog.source_revoke(text,text,text)', 'execute')
      and not has_function_privilege('anon', 'catalog.source_revoke(text,text,text)', 'execute')
      and not has_function_privilege('service_role', 'catalog.source_revoke(text,text,text)', 'execute'));

  -- 46: un vino scritto a mano e pubblicato per altra via che SUPERA una fusione con un'identità nata da una fonte non si ritira
  perform pg_temp.mksrc('SINT-R7A', array['R7A-1'], 'a');
  v_m := catalog.add_manual_wine(pg_temp.c('pa')::uuid, 'Vino Manuale Superstite Epsilon', null, null, null, null, null, null, 'creato dal curatore (test 10c)', 'wi012e');
  v_w1 := pg_temp.crea('SINT-R7A', 'R7A-1', 'Revoca Fusione Superstite');
  v_cand := catalog.open_duplicate_candidate('wine', v_m, v_w1, 'stesso vino (test 10c)', 'wi012e');
  perform catalog.review_duplicate_candidate(v_cand, 'same', 'wi012e', 'stesso vino (test 10c)');
  perform catalog.merge_canonical_entity(v_cand, case when v_m < v_w1 then 'a' else 'b' end, 'wi012e', 'fusione autorizzata (test 10c)');
  v_surv := catalog.wine_effective(v_w1);
  if v_surv = v_m then
    perform catalog.set_native_publication(v_m, true, null, 'wi012e');
    perform catalog.source_revoke('SINT-R7A', 'r (test 10c)', 'wi012e');
    perform pg_temp.rec(46, 'un vino manuale pubblicato per altra via che supera la fusione con un''identità nata da una fonte resta pubblicato alla revoca',
      pg_temp.pub(v_m), 'superstite=' || v_surv::text);
  else
    perform pg_temp.rec(46, 'un vino manuale pubblicato per altra via che supera la fusione con un''identità nata da una fonte resta pubblicato alla revoca',
      false, 'la fusione ha scelto come superstite l''identità nata dalla fonte (direzione non attesa)');
  end if;

  -- 43: storico e dati: nessun evento perso, nessuna riga cancellata, LWIN invariata
  perform pg_temp.rec(43, 'le revoche successive conservano lo storico (eventi, identificativi revocati con motivo e autore) e non toccano l''identità LWIN',
    (select count(*) from catalog.canonical_events where action = 'source_revoke') = 15
      and not exists (select 1 from catalog.external_identifiers e join catalog.sources s on s.id = e.source_id
                       where s.code ~ '^SINT-R[0-9][A-C]$' and (e.status <> 'revoked' or e.revoked_by is null or e.revoke_reason is null))
      and (select count(*) from catalog.wines where lwin7 = '1234567') = 1,
    'eventi=' || (select count(*) from catalog.canonical_events where action = 'source_revoke')::text);
end $$;

-- ===================================================================================================
-- 11. Append-only e guardie
-- ===================================================================================================
do $$
declare v_a boolean := false; v_b boolean := false; v_c boolean := false; v_d boolean := false;
begin
  begin delete from catalog.external_identifiers; exception when others then v_a := sqlstate = '55000'; end;
  begin update catalog.external_identifiers set value = 'Z' where id = (select min(id) from catalog.external_identifiers); exception when others then v_b := sqlstate = '55000'; end;
  begin update catalog.external_identifiers set status = 'active', revoked_at = null, revoked_by = null, revoke_reason = null where id = (select min(id) from catalog.external_identifiers); exception when others then v_c := sqlstate in ('55000', '42501'); end;
  begin delete from catalog.source_ingest_rules; exception when others then v_d := sqlstate = '55000'; end;
  perform pg_temp.rec(22, 'identificativi esterni e regole sono append-only: niente cancellazione, modifica o riattivazione di una revoca', v_a and v_b and v_c and v_d);
end $$;

-- ===================================================================================================
-- 12. Privilegi
-- ===================================================================================================
do $$
declare
  v_fn text[] := array[
    'catalog.source_rule_register(text,text,text,text)', 'catalog.source_rule_approve(text,text,text)',
    'catalog.source_wine_preview(text,text,uuid,text)',
    'catalog.source_wine_resolve(text,text,text,uuid,text,text,text,text,text,text,bigint,uuid,text,text)',
    'catalog.source_revoke(text,text,text)', 'catalog.wine_effective(uuid)'];
  f text; v_ok boolean := true;
begin
  foreach f in array v_fn loop
    if has_function_privilege('anon', f, 'execute') or has_function_privilege('authenticated', f, 'execute')
       or has_function_privilege('service_role', f, 'execute') or has_function_privilege('catalog_loader', f, 'execute')
       or not has_function_privilege('catalog_curator', f, 'execute') then
      v_ok := false;
    end if;
  end loop;
  perform pg_temp.rec(23, 'le porte multi-fonte sono del solo curatore: né anon, né authenticated, né service_role, né il caricatore', v_ok);
  perform pg_temp.rec(24, 'le tabelle nuove non sono leggibili dai ruoli client',
    not has_table_privilege('anon', 'catalog.external_identifiers', 'select') and not has_table_privilege('authenticated', 'catalog.external_identifiers', 'select')
      and not has_table_privilege('authenticated', 'catalog.source_ingest_rules', 'select')
      and not has_table_privilege('authenticated', 'catalog.wine_source_identifiers', 'select')
      and (select relrowsecurity from pg_class where oid = 'catalog.external_identifiers'::regclass)
      and (select relrowsecurity from pg_class where oid = 'catalog.source_ingest_rules'::regclass));
end $$;

-- ===================================================================================================
-- 13. Compatibilità LWIN: impronta e promozione invariate; nessuna fonte reale nuova
-- ===================================================================================================
do $$
begin
  perform pg_temp.rec(25, 'l''impronta della logica di promozione LWIN è identica a quella del candidato storico (64e03852…)',
    catalog.promotion_logic_fingerprint('lwin-conservative-v1') = '64e038526a78f44070a54498fd0ff607',
    coalesce(catalog.promotion_logic_fingerprint('lwin-conservative-v1'), 'null'));
  perform pg_temp.rec(26, 'la promozione LWIN resta spenta e nessuna fonte reale nuova è nata (niente ELID, BC Liquor, TTB)',
    not catalog.promotion_authorized()
      and not exists (select 1 from catalog.sources where code ~* '(elid|bc.?liquor|ttb)')
      and (select count(*) from catalog.wines where origin = 'promotion') = 0);
end $$;

-- 14. Il curatore LEGGE i collegamenti e le regole (policy di sola lettura): senza policy RLS vedrebbe zero righe
select count(*) as n_ident from catalog.external_identifiers \gset
select count(*) as n_regole from catalog.source_ingest_rules \gset
set local role catalog_curator;
select count(*) as nc_ident from catalog.external_identifiers \gset
select count(*) as nc_regole from catalog.source_ingest_rules \gset
select count(*) as nc_vista from catalog.wine_source_identifiers \gset
reset role;
select pg_temp.rec(36, 'il curatore legge identificativi esterni, regole e la vista dei collegamenti (policy di sola lettura, nessuna scrittura)',
  :nc_ident::bigint = :n_ident::bigint and :n_ident::bigint > 0 and :nc_regole::bigint = :n_regole::bigint and :nc_vista::bigint = :n_ident::bigint,
  :'nc_ident' || '/' || :'n_ident');

-- 15. Revisione indipendente: LWIN non si aggira con una regola di fonte; una regola si approva solo per una fonte autorizzata
do $$
declare v_ok boolean := true; v_ok2 boolean := true;
begin
  begin perform catalog.source_rule_register('LIVEX-LWIN7', 'wi012e-aggiro', 'tentativo di aggirare la promozione', 'wi012e'); v_ok := false;
  exception when invalid_parameter_value then null; end;
  begin perform catalog.source_rule_approve('LIVEX-LWIN7', 'wi012e-aggiro', 'wi012e'); v_ok := false;
  exception when invalid_parameter_value then null; end;
  insert into catalog.sources (code, name, authorization_status, trust_tier) values ('SINT-NONAUT', 'Fonte sintetica non autorizzata (regola)', 'unverified', 3);
  perform catalog.source_rule_register('SINT-NONAUT', 'v1', 'regola su fonte non autorizzata', 'wi012e');
  begin perform catalog.source_rule_approve('SINT-NONAUT', 'v1', 'wi012e'); v_ok2 := false;
  exception when insufficient_privilege then null; end;
  perform pg_temp.rec(37, 'LWIN non ha regole di fonte (source_has_own_path) e una regola non si approva per una fonte non autorizzata',
    v_ok and v_ok2 and not exists (select 1 from catalog.source_ingest_rules r join catalog.sources s on s.id = r.source_id
                                    where (s.code = 'LIVEX-LWIN7') or (s.code = 'SINT-NONAUT' and r.status = 'approved')));
end $$;

select id, descrizione, passed, detail from esiti order by id;

rollback;
