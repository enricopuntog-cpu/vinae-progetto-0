-- WI-EXECUTION-17 [C] (griglia wi017c): arricchimento dalla fonte al catalogo canonico, di punta in punta, su fonti SINTETICHE.
--
-- Prova: dati d'annata/NV/formato/tipo/denominazione nella proposta (solo se documentati), arricchimento di un'identità canonica
-- esistente (con LWIN) e creazione di un'identità SENZA LWIN dalla via multi-fonte, evidenza legata alla revisione del record,
-- riesame quando la fonte cambia / ritira / viene revocata, approvazione rifiutata se la proposta è superata, legame del record di
-- fonte all'identità decisa, nessuna scrittura sul canonico senza la decisione del curatore, impronta e proiezione invariate.
-- Nessuna fonte reale. SOLO stack Supabase locale/effimero. Tutto chiuso da ROLLBACK. Output: `id, descrizione, passed, detail`.

begin;

\set ON_ERROR_STOP on

do $$
begin
  if exists (select 1 from auth.users where email is null or email not like '%.test') then
    raise exception 'Guard wi017c: il database contiene utenti reali, griglia rifiutata.';
  end if;
  if (select count(*) from catalog.wines) <> 0 or exists (select 1 from catalog.contributions where status = 'aperta') then
    raise exception 'Guard wi017c: il catalogo canonico o la coda delle proposte non e vuoto, griglia rifiutata.';
  end if;
end $$;

create temp table esiti (id integer primary key, descrizione text not null, passed boolean not null, detail text not null) on commit drop;
create temp table fx (k text primary key, v text) on commit drop;

create function pg_temp.rec(p_id integer, p_desc text, p_ok boolean, p_detail text default '')
returns void language sql as $f$ insert into esiti values (p_id, p_desc, coalesce(p_ok, false), coalesce(p_detail, '')) $f$;
create function pg_temp.f(p_k text) returns text language sql as $f$ select v from fx where k = p_k $f$;
create function pg_temp.h(p_x text) returns text language sql as $f$ select md5(p_x) || md5(p_x || 'x') $f$;
create function pg_temp.come(p_ruolo text, p_uid uuid, p_sql text) returns text language plpgsql as $f$
declare v text;
begin
  perform set_config('request.jwt.claims', case when p_uid is null then '' else jsonb_build_object('sub', p_uid, 'role', p_ruolo)::text end, true);
  perform set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), true);
  begin
    execute format('set local role %I', p_ruolo);
    execute p_sql into v;
    reset role;
    perform set_config('request.jwt.claims', '', true);
    perform set_config('request.jwt.claim.sub', '', true);
    return 'OK:' || coalesce(v, '');
  exception when others then
    reset role;
    perform set_config('request.jwt.claims', '', true);
    perform set_config('request.jwt.claim.sub', '', true);
    return sqlstate;
  end;
end;
$f$;
create function pg_temp.admin(p_sql text) returns text language sql as $f$ select pg_temp.come('authenticated', pg_temp.f('admin')::uuid, p_sql) $f$;

-- record nel formato del contratto `vinea-source-record/v1`, con annata/formato/tipo
create function pg_temp.pl(p_ext text, p_prod text, p_wine text, p_lwin text default null, p_year integer default null, p_nv boolean default null,
                           p_basis text default 'explicit_field', p_ml integer default null, p_type text default null, p_desig text default null)
returns jsonb language sql as $f$
  select jsonb_build_object('contract', 'vinea-source-record/v1', 'source_code', 'SINT-C', 'external_id', p_ext, 'record_kind', 'wine_identity',
    'producer', jsonb_build_object('external_id', null, 'name', p_prod),
    'wine', jsonb_build_object('name', p_wine, 'display_name', null, 'lwin7', p_lwin, 'lwin_aliases', '[]'::jsonb),
    'geography', jsonb_build_object('country', 'Italy', 'region', 'Veneto'),
    'classification', jsonb_build_object('designation', p_desig, 'type', p_type),
    'vintage', jsonb_build_object('year', p_year, 'non_vintage', p_nv, 'basis', case when p_year is null and p_nv is null then null else p_basis end),
    'format', jsonb_build_object('volume_ml', p_ml, 'units_per_pack', null),
    'barcodes', '[]'::jsonb)
$f$;
create function pg_temp.srow(p_ext text, p_payload jsonb) returns jsonb language sql as $f$
  select jsonb_build_object('external_id', p_ext, 'status', 'active', 'scope', 'wine', 'country', 'Italy', 'region', 'Veneto',
    'payload', p_payload, 'raw', '{}'::jsonb, 'content_hash', pg_temp.h(p_ext || p_payload::text))
$f$;

-- ===================================================================================================
-- Fixture: fonte sintetica con regola approvata, fonte LWIN con 1 record, un'identità canonica con LWIN, un amministratore
-- ===================================================================================================
insert into auth.users (id, instance_id, aud, role, email, created_at)
values ('17c00000-0000-4000-8000-0000000000ad', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'admin@wi017c.test', now() - interval '60 days'),
       ('17c00000-0000-4000-8000-00000000000a', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'a@wi017c.test', now() - interval '60 days');
insert into public.user_roles (user_id, role) values ('17c00000-0000-4000-8000-0000000000ad', 'admin') on conflict do nothing;
insert into fx values ('admin', '17c00000-0000-4000-8000-0000000000ad'), ('utente', '17c00000-0000-4000-8000-00000000000a');
insert into catalog.sources (code, name, authorization_status, trust_tier) values ('SINT-C', 'Fonte sintetica arricchimento', 'authorized', 3);

do $$
declare v_run uuid; v_prod uuid; v_wine uuid;
begin
  v_run := (catalog.begin_import_run('LIVEX-LWIN7', repeat('f', 64), 'sint-lwin-c.xlsx', 1, 'wi017c') ->> 'run_id')::uuid;
  perform catalog.stage_source_records(v_run, jsonb_build_array(
    jsonb_build_object('external_id', '2000001', 'status', 'Live', 'scope', 'wine', 'country', 'Italy', 'region', 'Veneto',
      'payload', jsonb_build_object('producer_name', 'Produttore C', 'wine', 'Vino Canonico C'), 'raw', '{}'::jsonb, 'content_hash', pg_temp.h('lc1'))));
  perform catalog.finish_import_run(v_run, 1, '{"test":true,"data_rows":1}');
  v_prod := catalog.add_manual_producer('Produttore C', null, 'wi017c', 'wi017c');
  v_wine := catalog.add_manual_wine(v_prod, 'Vino Canonico C', null, null, null, null, null, null, 'wi017c', 'wi017c');
  perform catalog.assign_official_lwin(v_wine, '2000001', 'wi017c', 'wi017c');
  insert into fx values ('wine', v_wine::text);

  v_run := (catalog.begin_import_run('SINT-C', repeat('a', 64), 'sint-c-1.snapshot', 7, 'wi017c') ->> 'run_id')::uuid;
  perform catalog.stage_source_records(v_run, jsonb_build_array(
    -- C1: l'identità canonica con LWIN, con annata e formato dichiarati → arricchimento
    pg_temp.srow('C1', pg_temp.pl('C1', 'Produttore C', 'Vino Canonico C', '2000001', 2019, null, 'explicit_field', 750, 'Red')),
    -- C2: identità SENZA LWIN, produttore nuovo, annata, formato, tipo, denominazione → nuova identità dalla via multi-fonte
    pg_temp.srow('C2', pg_temp.pl('C2', 'Nuova Cantina C', 'Vino Nuovo C', null, 2020, null, 'explicit_field', 750, 'Red', 'DOCG')),
    -- C3: annata letta SOLO dal nome (non verificata): non deve viaggiare
    pg_temp.srow('C3', pg_temp.pl('C3', 'Cantina Terza C', 'Terzo Vino C 2018', null, 2018, null, 'name_suffix_unverified', 750)),
    -- C4: non millesimato dichiarato
    pg_temp.srow('C4', pg_temp.pl('C4', 'Cantina Quarta C', 'Spumante Quarto C', null, null, true, 'explicit_field', 750, 'Sparkling')),
    -- C5: confermato sull'identità canonica ma senza nulla da aggiungere
    pg_temp.srow('C5', pg_temp.pl('C5', 'Produttore C', 'Vino Canonico C', '2000001')),
    -- C6, C7: nuove identità che serviranno ai casi di riesame (fonte cambiata, fonte ritirata)
    pg_temp.srow('C6', pg_temp.pl('C6', 'Cantina Sesta C', 'Sesto Vino C', null, 2021, null, 'explicit_field', 750)),
    pg_temp.srow('C7', pg_temp.pl('C7', 'Cantina Settima C', 'Settimo Vino C', null, 2017, null, 'explicit_field', 1500))));
  perform catalog.finish_import_run(v_run, 7, '{"test":true,"data_rows":7}');
  perform catalog.source_rule_register('SINT-C', 'v1', 'regola sintetica di prova', 'wi017c');
  perform catalog.source_rule_approve('SINT-C', 'v1', 'wi017c');
end $$;

-- ===================================================================================================
-- 1. Generazione: dati documentati, arricchimento, niente di dedotto
-- ===================================================================================================
do $$
declare
  v_g jsonb;
  v_wines0 bigint := (select count(*) from catalog.wines);
  v_ident0 bigint := (select count(*) from catalog.external_identifiers);
  v_vint0 bigint := (select count(*) from catalog.wine_vintages);
begin
  v_g := catalog.source_proposals_generate('SINT-C', 100, 0, 'wi017c');
  insert into fx values ('gen', v_g::text);
  perform pg_temp.rec(1, 'prima corsa: 6 proposte (1 arricchimento dell''identità esistente, 5 nuove identità), C5 non porta nulla di nuovo',
    (v_g ->> 'proposals_created')::int = 6 and (v_g ->> 'enrichment_nothing_to_add')::int = 1 and (v_g ->> 'considered')::int = 7
    and (v_g -> 'classes' ->> 'enrichment_existing')::int = 1 and (v_g ->> 'rejected_by_gate')::int = 0, v_g::text);
  perform pg_temp.rec(2, 'nessun vino, annata o collegamento creato dal generatore: decide il curatore',
    (select count(*) from catalog.wines) = v_wines0 and (select count(*) from catalog.external_identifiers) = v_ident0
    and (select count(*) from catalog.wine_vintages) = v_vint0 and (select count(*) from catalog.contributions where status = 'aperta') = 6);
end $$;

create function pg_temp.idn(p_ext text) returns jsonb language sql as $f$
  select c.identity from catalog.contributions c join catalog.contribution_submissions s on s.contribution_id = c.id where s.source_ref = 'src:SINT-C:' || p_ext
$f$;
create function pg_temp.cid(p_ext text) returns bigint language sql as $f$
  select c.id from catalog.contributions c join catalog.contribution_submissions s on s.contribution_id = c.id where s.source_ref = 'src:SINT-C:' || p_ext
$f$;

select pg_temp.rec(3, 'C1 (identità con LWIN): proposta d''arricchimento con annata, formato, tipo e LWIN',
  (pg_temp.idn('C1') ->> 'annata')::int = 2019 and (pg_temp.idn('C1') ->> 'formato_ml')::int = 750 and pg_temp.idn('C1') ->> 'lwin7' = '2000001'
  and pg_temp.idn('C1') ->> 'tipo' = 'Red', pg_temp.idn('C1')::text);
select pg_temp.rec(4, 'C2 (senza LWIN): annata, formato, tipo e denominazione dichiarati arrivano al curatore; nessun LWIN',
  (pg_temp.idn('C2') ->> 'annata')::int = 2020 and (pg_temp.idn('C2') ->> 'formato_ml')::int = 750 and pg_temp.idn('C2') ->> 'denominazione' = 'DOCG'
  and not (pg_temp.idn('C2') ? 'lwin7'), pg_temp.idn('C2')::text);
select pg_temp.rec(5, 'C3: un''annata ricavata dal NOME non è una prova: non viaggia (il formato sì); C4: non millesimato dichiarato viaggia',
  not (pg_temp.idn('C3') ? 'annata') and (pg_temp.idn('C3') ->> 'formato_ml')::int = 750
  and (pg_temp.idn('C4') ->> 'non_millesimato')::boolean and not (pg_temp.idn('C4') ? 'annata'), pg_temp.idn('C3')::text || pg_temp.idn('C4')::text);
select pg_temp.rec(6, 'C5 (confermato, nulla da aggiungere) non produce proposta',
  not exists (select 1 from catalog.contribution_submissions s where s.source_ref = 'src:SINT-C:C5'));
select pg_temp.rec(7, 'ogni proposta porta la sua evidenza: record, revisione 1, impronta, classe; stato «current»',
  (select count(*) from catalog.source_proposal_evidence e join catalog.source_records r on r.id = e.source_record_id
    where e.revision = r.revision and e.content_hash = r.content_hash and e.state = 'current') = 6
  and (select e.proposal_class from catalog.source_proposal_evidence e where e.contribution_id = pg_temp.cid('C1')) = 'enrichment_existing'
  and (select e.proposal_class from catalog.source_proposal_evidence e where e.contribution_id = pg_temp.cid('C2')) = 'new_identity_candidate');

do $$
declare v_g jsonb := catalog.source_proposals_generate('SINT-C', 100, 0, 'wi017c'); v_r jsonb := catalog.source_proposals_reexamine('SINT-C', 100, 'wi017c');
begin
  perform pg_temp.rec(8, 'seconda corsa idempotente (6 già presenti, nessuna nuova); riesame: 6 aggiornate, nessuna da riesaminare',
    (v_g ->> 'proposals_created')::int = 0 and (v_g ->> 'proposals_existing')::int = 6 and (v_r -> 'counts' ->> 'current')::int = 6 and (v_r ->> 'changed')::int = 0
    and jsonb_array_length(v_r -> 'to_reexamine') = 0, v_g::text || v_r::text);
end $$;

-- ===================================================================================================
-- 2. Approvazione: la via LWIN (arricchimento) e la via senza LWIN (nuova identità), decise dal curatore
-- ===================================================================================================
select pg_temp.rec(9, 'un utente non amministratore non decide (42501); nulla cambia',
  pg_temp.come('authenticated', pg_temp.f('utente')::uuid, format('select public.catalogo_admin_proposta_decidi(%s, ''crea'', ''{}'', ''prova'')', pg_temp.cid('C2'))) = '42501'
  and (select count(*) from catalog.wines) = 1);

do $$
declare v_r text; v_w uuid := pg_temp.f('wine')::uuid; v_vint uuid; v_id bigint;
begin
  v_r := pg_temp.admin(format('select public.catalogo_admin_proposta_decidi(%s, ''collega'', jsonb_build_object(''wine_id'', %L), ''arricchimento C1'')::text', pg_temp.cid('C1'), v_w));
  select a.id into v_vint from catalog.wine_vintages a where a.wine_id = v_w and a.vintage_year = 2019;
  select e.id into v_id from catalog.external_identifiers e where e.scheme = 'source_record' and e.value = 'C1' and e.status = 'active';
  perform pg_temp.rec(10, 'C1 approvata «collega»: annata 2019 e formato 750 creati SOTTO l''identità esistente; nessun nuovo vino',
    v_r like 'OK:%' and v_vint is not null and exists (select 1 from catalog.wine_formats f where f.vintage_id = v_vint and f.volume_ml = 750)
    and (select count(*) from catalog.wines) = 1, v_r);
  perform pg_temp.rec(11, 'C1: il record di fonte è LEGATO all''identità (identificativo source_record, modo «linked», con revisione e impronta)',
    v_id is not null and (select e.how from catalog.external_identifiers e where e.id = v_id) = 'linked'
    and (select e.wine_id from catalog.external_identifiers e where e.id = v_id) = v_w
    and (select (e.evidence ->> 'revision')::int from catalog.external_identifiers e where e.id = v_id) = 1
    and (select bound_identifier_id from catalog.source_proposal_evidence where contribution_id = pg_temp.cid('C1')) = v_id
    and catalog.source_record_match('SINT-C', 'C1') ->> 'decision' = 'already_linked');
end $$;

do $$
declare v_r text; v_w uuid; v_vint uuid; v_id bigint;
begin
  v_r := pg_temp.admin(format('select public.catalogo_admin_proposta_decidi(%s, ''crea'', ''{}'', ''nuova identità C2'')::text', pg_temp.cid('C2')));
  select w.id into v_w from catalog.wines w where w.name = 'Vino Nuovo C';
  select a.id into v_vint from catalog.wine_vintages a where a.wine_id = v_w and a.vintage_year = 2020;
  select e.id into v_id from catalog.external_identifiers e where e.scheme = 'source_record' and e.value = 'C2' and e.status = 'active';
  perform pg_temp.rec(12, 'C2 approvata «crea»: nuova identità senza LWIN con denominazione, annata 2020 e formato 750; produttore creato',
    v_r like 'OK:%' and v_w is not null and (select designation from catalog.wines where id = v_w) = 'DOCG'
    and (select lwin7 from catalog.wines where id = v_w) is null and v_vint is not null
    and exists (select 1 from catalog.wine_formats f where f.vintage_id = v_vint and f.volume_ml = 750)
    and exists (select 1 from catalog.producers p join catalog.wines w2 on w2.producer_id = p.id where w2.id = v_w and p.name = 'Nuova Cantina C'), v_r);
  perform pg_temp.rec(13, 'C2: il record di fonte è legato alla nuova identità (modo «created»); un secondo collegamento non nasce',
    v_id is not null and (select e.how from catalog.external_identifiers e where e.id = v_id) = 'created'
    and (select e.wine_id from catalog.external_identifiers e where e.id = v_id) = v_w
    and (select count(*) from catalog.external_identifiers e where e.scheme = 'source_record' and e.status = 'active') = 2
    and pg_temp.admin(format('select public.catalogo_admin_proposta_decidi(%s, ''crea'', ''{}'', ''ripetuta'')', pg_temp.cid('C2'))) = 'P0002');
end $$;

-- ===================================================================================================
-- 3. Riesame: la fonte cambia un record, ne ritira un altro
-- ===================================================================================================
do $$
declare v_run uuid; v_recs jsonb; v_r jsonb; v_approve text; v_g jsonb;
begin
  -- nuova acquisizione completa: C3 invariato, C4 cambiato (ora «Cantina Quarta C» con altro nome), C6 cambiato (altra annata), C7 ritirato
  select jsonb_agg(
           case r.external_id
             when 'C6' then pg_temp.srow('C6', jsonb_set(r.payload, '{vintage,year}', '2022'))
             when 'C4' then pg_temp.srow('C4', jsonb_set(r.payload, '{format,volume_ml}', '1500'))
             else pg_temp.srow(r.external_id, r.payload) end)
    into v_recs
    from catalog.source_records r join catalog.sources s on s.id = r.source_id where s.code = 'SINT-C' and r.external_id <> 'C7';
  v_run := (catalog.begin_import_run('SINT-C', repeat('b', 64), 'sint-c-2.snapshot', 6, 'wi017c') ->> 'run_id')::uuid;
  perform catalog.stage_source_records(v_run, v_recs);
  perform catalog.finish_import_run(v_run, 6, '{"test":true,"data_rows":6,"allow_mass_removal":true}');
  v_r := catalog.source_proposals_reexamine('SINT-C', 100, 'wi017c');
  perform pg_temp.rec(14, 'riesame: C4 e C6 cambiati → «stale_changed», C7 ritirato → «stale_retired», C3 aggiornato; le già decise (C1, C2) non rientrano',
    (v_r -> 'counts' ->> 'stale_changed')::int = 2 and (v_r -> 'counts' ->> 'stale_retired')::int = 1 and (v_r -> 'counts' ->> 'current')::int = 1
    and (v_r ->> 'changed')::int = 3, v_r::text);
  v_approve := pg_temp.admin(format('select public.catalogo_admin_proposta_decidi(%s, ''crea'', ''{}'', ''dati superati'')', pg_temp.cid('C6')));
  perform pg_temp.rec(15, 'approvare una proposta il cui record è cambiato è RIFIUTATO (55000): nessun vino creato',
    v_approve = '55000' and not exists (select 1 from catalog.wines w where w.name = 'Sesto Vino C'), v_approve);
  v_approve := pg_temp.admin(format('select public.catalogo_admin_proposta_decidi(%s, ''crea'', ''{}'', ''record ritirato'')', pg_temp.cid('C7')));
  perform pg_temp.rec(16, 'approvare una proposta il cui record è stato ritirato dalla fonte è RIFIUTATO (55000)',
    v_approve = '55000' and not exists (select 1 from catalog.wines w where w.name = 'Settimo Vino C'), v_approve);
  v_approve := pg_temp.admin(format('select public.catalogo_admin_proposta_decidi(%s, ''rifiuta'', ''{}'', ''superata dalla revisione'')', pg_temp.cid('C6')));
  perform pg_temp.rec(17, 'rifiutare una proposta superata resta sempre possibile',
    v_approve like 'OK:%' and (select status from catalog.contributions where id = pg_temp.cid('C6')) = 'rifiutata', v_approve);
  -- WI-EXECUTION-18: la revisione nuova di un record fa nascere la SUA proposta; la vecchia conserva lo storico (revisione 1) ed è superata
  v_g := catalog.source_proposals_generate('SINT-C', 100, 0, 'wi017c');
  perform pg_temp.rec(18, 'la rigenerazione dà una proposta alle due revisioni nuove (C4, C6): le vecchie conservano la prova (revisione 1) e sono superate; nessun doppione',
    (v_g ->> 'proposals_created')::int = 2
    and (select min(e.revision) from catalog.source_proposal_evidence e where e.external_id = 'C6') = 1
    and (select count(*) from catalog.source_proposal_evidence e where e.external_id = 'C4') = 2
    and (select c.status from catalog.contributions c where c.id = pg_temp.cid('C4')) = 'ritirata', v_g::text);
end $$;

-- ===================================================================================================
-- 4. Fonte revocata: le proposte aperte diventano «stale_source» e non si approvano
-- ===================================================================================================
do $$
declare v_r jsonb; v_approve text;
begin
  perform catalog.source_revoke('SINT-C', 'prova sintetica di revoca', 'wi017c');
  v_r := catalog.source_proposals_reexamine('SINT-C', 100, 'wi017c');
  v_approve := pg_temp.admin(format('select public.catalogo_admin_proposta_decidi(%s, ''crea'', ''{}'', ''fonte revocata'')', pg_temp.cid('C3')));
  perform pg_temp.rec(19, 'fonte revocata: le proposte aperte passano a «stale_source» e l''approvazione è rifiutata (55000)',
    (v_r -> 'counts' ->> 'stale_source')::int = 4 and v_approve = '55000' and not exists (select 1 from catalog.wines w where w.name = 'Terzo Vino C 2018'), v_r::text || v_approve);
end $$;

-- ===================================================================================================
-- 5. Superficie e invarianti
-- ===================================================================================================
select pg_temp.rec(20, 'l''evidenza non è leggibile né scrivibile da anon, authenticated, curatore, service_role, caricatore (solo funzioni SECURITY DEFINER)',
  not has_table_privilege('anon', 'catalog.source_proposal_evidence', 'select') and not has_table_privilege('authenticated', 'catalog.source_proposal_evidence', 'select')
  and not has_table_privilege('catalog_curator', 'catalog.source_proposal_evidence', 'select') and not has_table_privilege('service_role', 'catalog.source_proposal_evidence', 'select')
  and not has_table_privilege('catalog_loader', 'catalog.source_proposal_evidence', 'insert')
  and (select relrowsecurity from pg_class where oid = 'catalog.source_proposal_evidence'::regclass));
select pg_temp.rec(21, 'ACL: riesame e generatore solo al curatore; legame e controllo di attualità non raggiungibili da nessun ruolo applicativo',
  has_function_privilege('catalog_curator', 'catalog.source_proposals_reexamine(text,integer,text,bigint)', 'execute')
  and not has_function_privilege('authenticated', 'catalog.source_proposals_reexamine(text,integer,text,bigint)', 'execute')
  and not has_function_privilege('anon', 'catalog.source_proposals_reexamine(text,integer,text,bigint)', 'execute')
  and not has_function_privilege('authenticated', 'catalog.source_proposal_bind(bigint,uuid,text,text)', 'execute')
  and not has_function_privilege('catalog_curator', 'catalog.source_proposal_bind(bigint,uuid,text,text)', 'execute')
  and not has_function_privilege('authenticated', 'catalog.source_proposal_assert_current(bigint)', 'execute')
  and not has_function_privilege('anon', 'catalog.source_proposal_current_state(bigint)', 'execute'));
select pg_temp.rec(22, 'impronta della promozione LWIN invariata, proiezione spenta, nessuna promozione: solo le 2 decisioni del curatore hanno toccato il canonico',
  catalog.promotion_logic_fingerprint('lwin-conservative-v1') = '64e038526a78f44070a54498fd0ff607'
  and not exists (select 1 from catalog.public_projection_settings where enabled)
  and (select count(*) from catalog.wines) = 2 and (select count(*) from catalog.contributions where status in ('collegata', 'creata')) = 2,
  coalesce(catalog.promotion_logic_fingerprint('lwin-conservative-v1'), 'null'));

select id, descrizione, passed, detail from esiti order by id;

rollback;
