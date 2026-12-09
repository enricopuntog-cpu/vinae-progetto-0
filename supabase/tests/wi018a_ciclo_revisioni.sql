-- WI-EXECUTION-18 [A] (griglia wi018a): ciclo delle REVISIONI delle proposte nate da una fonte, su fonti SINTETICHE.
--
-- Difetto riprodotto (RED prima della migrazione 20261221100000): una proposta è bloccata correttamente quando il record cambia, ma la
-- deduplicazione del generatore usa ancora il riferimento STABILE del record (`src:<fonte>:<record>`): per la revisione aggiornata non
-- nasce mai una nuova proposta. Il riesame non ha cursore. L'approvazione non prende lock sulla fonte e sul record.
--
-- Prova: revisione 1 → proposta → revisione 2 → la precedente è superata (non approvabile, storico conservato) → nuova proposta → decisione
-- → evidenza aggiornata → task riconciliato; revisione identica = nessun doppione; dato respinto non riproposto; revisione ripristinata
-- riapre la proposta; riesame con cursore; record già collegato a un'altra identità = errore comprensibile.
-- Nessuna fonte reale. SOLO stack Supabase locale/effimero. Tutto chiuso da ROLLBACK. Output: `id, descrizione, passed, detail`.

begin;

\set ON_ERROR_STOP on

do $$
begin
  if exists (select 1 from auth.users where email is null or email not like '%.test') then
    raise exception 'Guard wi018a: il database contiene utenti reali, griglia rifiutata.';
  end if;
  if (select count(*) from catalog.wines) <> 0 or exists (select 1 from catalog.contributions where status = 'aperta') then
    raise exception 'Guard wi018a: il catalogo canonico o la coda delle proposte non e vuoto, griglia rifiutata.';
  end if;
end $$;

create temp table esiti (id integer primary key, descrizione text not null, passed boolean not null, detail text not null) on commit drop;
create temp table fx (k text primary key, v text) on commit drop;
create temp table cur (ext text primary key, payload jsonb not null) on commit drop;
create temp table orig (ext text primary key, payload jsonb not null) on commit drop;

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
    return sqlstate || ':' || sqlerrm;
  end;
end;
$f$;
create function pg_temp.admin(p_sql text) returns text language sql as $f$ select pg_temp.come('authenticated', pg_temp.f('admin')::uuid, p_sql) $f$;

create function pg_temp.pl(p_ext text, p_prod text, p_wine text, p_lwin text default null, p_year integer default null,
                           p_ml integer default 750, p_extra jsonb default '[]'::jsonb)
returns jsonb language sql as $f$
  select jsonb_build_object('contract', 'vinea-source-record/v1', 'source_code', 'SINT-R', 'external_id', p_ext, 'record_kind', 'wine_identity',
    'producer', jsonb_build_object('external_id', null, 'name', p_prod),
    'wine', jsonb_build_object('name', p_wine, 'display_name', null, 'lwin7', p_lwin, 'lwin_aliases', '[]'::jsonb),
    'geography', jsonb_build_object('country', 'Italy', 'region', 'Veneto'),
    'classification', jsonb_build_object('designation', null, 'type', 'Red'),
    'vintage', jsonb_build_object('year', p_year, 'non_vintage', null, 'basis', case when p_year is null then null else 'explicit_field' end),
    'format', jsonb_build_object('volume_ml', p_ml, 'units_per_pack', null),
    'barcodes', p_extra)
$f$;
create function pg_temp.srow(p_ext text, p_payload jsonb) returns jsonb language sql as $f$
  select jsonb_build_object('external_id', p_ext, 'status', 'active', 'scope', 'wine', 'country', 'Italy', 'region', 'Veneto',
    'payload', p_payload, 'raw', '{}'::jsonb, 'content_hash', pg_temp.h(p_ext || p_payload::text))
$f$;

-- nuova acquisizione COMPLETA della fonte: cambia i record indicati, ritira quelli a null
create function pg_temp.revise(p_changes jsonb) returns void language plpgsql as $f$
declare v_run uuid; v_recs jsonb; v_n integer; v_k text;
begin
  for v_k in select jsonb_object_keys(p_changes) loop
    if jsonb_typeof(p_changes -> v_k) = 'null' then delete from cur where ext = v_k;
    else insert into cur values (v_k, p_changes -> v_k) on conflict (ext) do update set payload = excluded.payload; end if;
  end loop;
  select jsonb_agg(pg_temp.srow(ext, payload) order by ext), count(*) into v_recs, v_n from cur;
  v_run := (catalog.begin_import_run('SINT-R', md5(random()::text || clock_timestamp()::text) || md5(random()::text), 'sint-r-' || clock_timestamp()::text || '.snapshot', v_n, 'wi018a') ->> 'run_id')::uuid;
  perform catalog.stage_source_records(v_run, v_recs);
  perform catalog.finish_import_run(v_run, v_n, jsonb_build_object('test', true, 'allow_mass_removal', true, 'data_rows', v_n));
end;
$f$;
create function pg_temp.cids(p_ext text) returns bigint[] language sql as $f$
  select coalesce(array_agg(e.contribution_id order by e.contribution_id), '{}') from catalog.source_proposal_evidence e where e.external_id = p_ext
$f$;
create function pg_temp.cidl(p_ext text) returns bigint language sql as $f$
  select max(e.contribution_id) from catalog.source_proposal_evidence e where e.external_id = p_ext
$f$;
create function pg_temp.cidf(p_ext text) returns bigint language sql as $f$
  select min(e.contribution_id) from catalog.source_proposal_evidence e where e.external_id = p_ext
$f$;
create function pg_temp.st(p_cid bigint) returns text language sql as $f$ select c.status from catalog.contributions c where c.id = p_cid $f$;
create function pg_temp.ev(p_cid bigint) returns text language sql as $f$ select e.state from catalog.source_proposal_evidence e where e.contribution_id = p_cid $f$;

-- ===================================================================================================
-- Fixture
-- ===================================================================================================
insert into auth.users (id, instance_id, aud, role, email, created_at)
values ('18a00000-0000-4000-8000-0000000000ad', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'admin@wi018a.test', now() - interval '60 days');
insert into public.user_roles (user_id, role) values ('18a00000-0000-4000-8000-0000000000ad', 'admin') on conflict do nothing;
insert into fx values ('admin', '18a00000-0000-4000-8000-0000000000ad');
insert into catalog.sources (code, name, authorization_status, trust_tier) values ('SINT-R', 'Fonte sintetica revisioni', 'authorized', 3);

do $$
declare v_run uuid; v_prod uuid; v_w0 uuid;
begin
  insert into cur values
    ('R1', pg_temp.pl('R1', 'Cantina Uno R', 'Vino Uno R', null, 2019)),
    ('R2', pg_temp.pl('R2', 'Cantina Due R', 'Vino Due R', null, 2019)),
    ('R3', pg_temp.pl('R3', 'Cantina Tre R', 'Vino Tre R', null, 2019)),
    ('R4', pg_temp.pl('R4', 'Cantina Quattro R', 'Vino Quattro R', null, 2019)),
    ('R5', pg_temp.pl('R5', 'Cantina Cinque R', 'Vino Cinque R', null, 2019));
  insert into orig select * from cur;
  v_run := (catalog.begin_import_run('SINT-R', repeat('1', 64), 'sint-r-1.snapshot', 5, 'wi018a') ->> 'run_id')::uuid;
  perform catalog.stage_source_records(v_run, (select jsonb_agg(pg_temp.srow(ext, payload) order by ext) from cur));
  perform catalog.finish_import_run(v_run, 5, '{"test":true,"data_rows":5}');
  perform catalog.source_rule_register('SINT-R', 'v1', 'regola sintetica di prova', 'wi018a');
  perform catalog.source_rule_approve('SINT-R', 'v1', 'wi018a');
  v_prod := catalog.add_manual_producer('Produttore Zero R', null, 'wi018a', 'wi018a');
  v_w0 := catalog.add_manual_wine(v_prod, 'Vino Zero R', null, null, null, null, null, null, 'wi018a', 'wi018a');
  insert into fx values ('w0', v_w0::text);
end $$;

-- ===================================================================================================
-- 1. Prima corsa e idempotenza
-- ===================================================================================================
do $$
declare v_g jsonb := catalog.source_proposals_generate('SINT-R', 100, 0, 'wi018a'); v_g2 jsonb;
begin
  v_g2 := catalog.source_proposals_generate('SINT-R', 100, 0, 'wi018a');
  perform pg_temp.rec(1, 'revisione 1: 5 proposte, ognuna con la propria evidenza «current»; la seconda corsa non duplica',
    (v_g ->> 'proposals_created')::int = 5 and (v_g2 ->> 'proposals_created')::int = 0 and (v_g2 ->> 'proposals_existing')::int = 5
    and (select count(*) from catalog.source_proposal_evidence where state = 'current') = 5, v_g::text || v_g2::text);
end $$;

do $$ begin perform brain.enqueue_catalog_work(200, 'wi018a'); end $$;

-- ===================================================================================================
-- 2. Revisione significativa: R1 cambia annata. La precedente è superata, ne nasce una nuova
-- ===================================================================================================
do $$
declare v_g jsonb; v_old bigint := pg_temp.cidl('R1'); v_new bigint; v_r jsonb;
begin
  perform pg_temp.revise(jsonb_build_object('R1', pg_temp.pl('R1', 'Cantina Uno R', 'Vino Uno R', null, 2020)));
  v_r := catalog.source_proposals_reexamine('SINT-R', 100, 'wi018a');
  perform pg_temp.rec(2, 'il record cambia: la proposta precedente è «da riesaminare» (stale_changed) e non si approva (55000)',
    pg_temp.ev(v_old) = 'stale_changed'
    and pg_temp.admin(format('select public.catalogo_admin_proposta_decidi(%s, ''crea'', ''{}'', ''dati superati'')', v_old)) like '55000:%'
    and not exists (select 1 from catalog.wines w where w.name = 'Vino Uno R'), v_r::text);
  v_g := catalog.source_proposals_generate('SINT-R', 100, 0, 'wi018a');
  v_new := pg_temp.cidl('R1');
  perform pg_temp.rec(3, 'la revisione 2 produce UNA nuova proposta (annata 2020), con evidenza sulla revisione 2',
    (v_g ->> 'proposals_created')::int = 1 and v_new <> v_old
    and (select (c.identity ->> 'annata')::int from catalog.contributions c where c.id = v_new) = 2020
    and (select e.revision from catalog.source_proposal_evidence e where e.contribution_id = v_new) = 2
    and pg_temp.ev(v_new) = 'current' and pg_temp.st(v_new) = 'aperta', v_g::text);
  perform pg_temp.rec(4, 'la precedente conserva il proprio storico (evidenza revisione 1, annata 2019) ma è SUPERATA: chiusa, rimandata alla nuova',
    pg_temp.st(v_old) = 'ritirata' and (select e.revision from catalog.source_proposal_evidence e where e.contribution_id = v_old) = 1
    and (select (c.identity ->> 'annata')::int from catalog.contributions c where c.id = v_old) = 2019
    and (select e.superseded_by from catalog.source_proposal_evidence e where e.contribution_id = v_old) = v_new
    and pg_temp.admin(format('select public.catalogo_admin_proposta_decidi(%s, ''crea'', ''{}'', ''vecchia'')', v_old)) like 'P0002:%');
  v_g := catalog.source_proposals_generate('SINT-R', 100, 0, 'wi018a');
  perform pg_temp.rec(5, 'rigenerare senza novità non duplica: nessuna proposta in più, nessuna rimessa in discussione',
    (v_g ->> 'proposals_created')::int = 0 and cardinality(pg_temp.cids('R1')) = 2, v_g::text);
end $$;

-- ===================================================================================================
-- 3. Revisione che non cambia ciò che si propone (solo altri campi): nessun doppione, evidenza aggiornata
-- ===================================================================================================
do $$
declare v_g jsonb; v_p bigint := pg_temp.cidl('R4'); v_hash0 text := (select content_hash from catalog.source_proposal_evidence where contribution_id = pg_temp.cidl('R4'));
begin
  perform pg_temp.revise(jsonb_build_object('R4', pg_temp.pl('R4', 'Cantina Quattro R', 'Vino Quattro R', null, 2019, 750, '["8001234567890"]'::jsonb)));
  v_g := catalog.source_proposals_generate('SINT-R', 100, 0, 'wi018a');
  perform pg_temp.rec(6, 'R4 cambia solo il barcode (non ciò che si propone): nessuna nuova proposta, la stessa torna «current» sulla revisione 2',
    (v_g ->> 'proposals_created')::int = 0 and cardinality(pg_temp.cids('R4')) = 1 and pg_temp.ev(v_p) = 'current'
    and (select e.revision from catalog.source_proposal_evidence e where e.contribution_id = v_p) = 2
    and (select e.content_hash from catalog.source_proposal_evidence e where e.contribution_id = v_p) <> v_hash0, v_g::text);
end $$;

-- ===================================================================================================
-- 4. Un dato respinto non si riconsidera senza nuove evidenze
-- ===================================================================================================
do $$
declare v_p bigint := pg_temp.cidl('R2'); v_r text; v_g jsonb;
begin
  v_r := pg_temp.admin(format('select public.catalogo_admin_proposta_decidi(%s, ''rifiuta'', ''{}'', ''non pertinente'')', v_p));
  v_g := catalog.source_proposals_generate('SINT-R', 100, 0, 'wi018a');
  v_g := catalog.source_proposals_generate('SINT-R', 100, 0, 'wi018a');
  perform pg_temp.rec(7, 'R2 respinta: due scansioni successive non la riproporranno (stessa revisione, stessa impronta)',
    v_r like 'OK:%' and (v_g ->> 'proposals_created')::int = 0 and cardinality(pg_temp.cids('R2')) = 1 and pg_temp.st(v_p) = 'rifiutata', v_g::text);
  perform pg_temp.revise(jsonb_build_object('R2', pg_temp.pl('R2', 'Cantina Due R', 'Vino Due R', null, 2018)));
  v_g := catalog.source_proposals_generate('SINT-R', 100, 0, 'wi018a');
  perform pg_temp.rec(8, 'R2 cambia davvero (nuova annata): ora, e solo ora, nasce una nuova proposta; la respinta resta respinta',
    (v_g ->> 'proposals_created')::int = 1 and cardinality(pg_temp.cids('R2')) = 2 and pg_temp.st(v_p) = 'rifiutata'
    and pg_temp.st(pg_temp.cidl('R2')) = 'aperta', v_g::text);
end $$;

-- ===================================================================================================
-- 5. Revisione ripristinata: la proposta ancora valida si riapre, quella intermedia è superata
-- ===================================================================================================
do $$
declare v_a bigint := pg_temp.cidl('R3'); v_b bigint; v_c bigint; v_g jsonb;
begin
  perform pg_temp.revise(jsonb_build_object('R3', pg_temp.pl('R3', 'Cantina Tre R', 'Vino Tre R', null, 2021)));
  v_g := catalog.source_proposals_generate('SINT-R', 100, 0, 'wi018a');
  v_b := pg_temp.cidl('R3');
  perform pg_temp.revise(jsonb_build_object('R3', (select payload from orig where ext = 'R3')));
  v_g := catalog.source_proposals_generate('SINT-R', 100, 0, 'wi018a');
  v_c := pg_temp.cidl('R3');
  perform pg_temp.rec(9, 'R3 torna alla revisione originale: la prima proposta si riapre («current», aperta), l''intermedia resta superata; nessuna nuova',
    v_c = v_b and cardinality(pg_temp.cids('R3')) = 2 and v_a < v_b
    and (select e.state from catalog.source_proposal_evidence e where e.contribution_id = v_a) = 'current' and pg_temp.st(v_a) = 'aperta'
    and pg_temp.st(v_b) = 'ritirata' and (v_g ->> 'proposals_created')::int = 0, v_g::text || array_to_string(pg_temp.cids('R3'), ','));
end $$;

-- ===================================================================================================
-- 6. Task collegato: il task della proposta superata si chiude, la nuova ha il suo
-- ===================================================================================================
do $$
declare v_old bigint := pg_temp.cidf('R1'); v_new bigint := pg_temp.cidl('R1'); v_n integer; v_c integer;
begin
  v_n := brain.enqueue_catalog_work(200, 'wi018a');
  v_c := brain.close_obsolete_catalog_tasks('wi018a');
  insert into fx values ('chiusi10', v_c::text);
  perform pg_temp.rec(10, 'il task della proposta SUPERATA (creato prima della revisione) è chiuso dalla regola; la proposta aggiornata ha il suo task in attesa; nessun doppione',
    exists (select 1 from brain.tasks t where t.task_type = 'catalogo.proposta' and t.payload ->> 'contributo_id' = v_old::text
              and t.status = 'annullato' and t.decided_by = 'regola:chiusura_consentita')
    and exists (select 1 from brain.tasks t where t.task_type = 'catalogo.proposta' and t.payload ->> 'contributo_id' = v_new::text and t.status = 'in_attesa')
    and (select count(*) from brain.tasks t where t.task_type = 'catalogo.proposta' and t.payload ->> 'contributo_id' = v_new::text) = 1,
    'accodati=' || v_n || ' chiusi=' || v_c);
end $$;

-- ===================================================================================================
-- 7. Decisione autorizzata sulla revisione aggiornata; evidenza legata alla revisione 2
-- ===================================================================================================
do $$
declare v_p bigint := pg_temp.cidl('R1'); v_r text; v_w uuid; v_id bigint; v_closed integer;
begin
  v_r := pg_temp.admin(format('select public.catalogo_admin_proposta_decidi(%s, ''crea'', ''{}'', ''revisione 2 verificata'')', v_p));
  select w.id into v_w from catalog.wines w where w.name = 'Vino Uno R';
  select e.id into v_id from catalog.external_identifiers e where e.scheme = 'source_record' and e.value = 'R1' and e.status = 'active';
  perform pg_temp.rec(11, 'approvata «crea» sulla revisione 2: identità e annata 2020 creati; il record è legato con la revisione 2 nella prova',
    v_r like 'OK:%' and v_w is not null and exists (select 1 from catalog.wine_vintages a where a.wine_id = v_w and a.vintage_year = 2020)
    and (select (e.evidence ->> 'revision')::int from catalog.external_identifiers e where e.id = v_id) = 2
    and (select e.bound_identifier_id from catalog.source_proposal_evidence e where e.contribution_id = v_p) = v_id, v_r);
  v_closed := brain.close_obsolete_catalog_tasks('wi018a');
  insert into fx values ('chiusi12', v_closed::text);
end $$;
select pg_temp.rec(12, 'dopo la decisione il task si chiude per regola: non resta nulla da decidere',
  pg_temp.f('chiusi12')::int >= 1
  and not exists (select 1 from brain.tasks t where t.task_type = 'catalogo.proposta' and t.payload ->> 'contributo_id' = pg_temp.cidl('R1')::text and t.status in ('in_attesa', 'assegnato', 'in_approvazione')));


-- ===================================================================================================
-- 8. Record già collegato a un'altra identità: errore comprensibile, nessun aggiramento del vincolo di unicità
-- ===================================================================================================
do $$
declare v_p bigint; v_r1 text; v_r2 text; v_r3 text; v_w uuid; v_w0 uuid := pg_temp.f('w0')::uuid;
begin
  select w.id into v_w from catalog.wines w where w.name = 'Vino Uno R';
  perform pg_temp.revise(jsonb_build_object('R1', pg_temp.pl('R1', 'Cantina Uno R', 'Vino Uno R', null, 2021)));
  perform catalog.source_proposals_generate('SINT-R', 100, 0, 'wi018a');
  v_p := pg_temp.cidl('R1');
  v_r1 := pg_temp.admin(format('select public.catalogo_admin_proposta_decidi(%s, ''crea'', ''{}'', ''nuova identità'')', v_p));
  v_r2 := pg_temp.admin(format('select public.catalogo_admin_proposta_decidi(%s, ''collega'', jsonb_build_object(''wine_id'', %L), ''altro vino'')', v_p, v_w0));
  perform pg_temp.rec(13, 'il record R1 è già collegato a «Vino Uno R»: «crea» e «collega a un altro vino» sono RIFIUTATI con un messaggio chiaro (55000), nulla creato',
    v_r1 like '55000:%già collegato%' and v_r2 like '55000:%già collegato%' and pg_temp.st(v_p) = 'aperta'
    and (select count(*) from catalog.wines) = 2 and not exists (select 1 from catalog.wine_vintages a where a.vintage_year = 2021),
    v_r1 || ' | ' || v_r2);
  v_r3 := pg_temp.admin(format('select public.catalogo_admin_proposta_decidi(%s, ''collega'', jsonb_build_object(''wine_id'', %L), ''stessa identità'')', v_p, v_w));
  perform pg_temp.rec(14, 'collegare la nuova revisione alla STESSA identità già legata è consentito: annata 2021 sotto l''identità, un solo legame attivo',
    v_r3 like 'OK:%' and exists (select 1 from catalog.wine_vintages a where a.wine_id = v_w and a.vintage_year = 2021)
    and (select count(*) from catalog.external_identifiers e where e.scheme = 'source_record' and e.value = 'R1' and e.status = 'active') = 1, v_r3);
end $$;

-- ===================================================================================================
-- 9. Riesame con cursore: code più lunghe del limite, nessuna scansione illimitata, nessuna proposta saltata
-- ===================================================================================================
do $$
declare v_after bigint := 0; v_r jsonb; v_pages integer := 0; v_seen integer := 0; v_open integer;
begin
  select count(*) into v_open from catalog.source_proposal_evidence e join catalog.contributions c on c.id = e.contribution_id where c.status = 'aperta';
  loop
    v_r := catalog.source_proposals_reexamine('SINT-R', 2, 'wi018a', v_after);
    v_pages := v_pages + 1;
    v_seen := v_seen + (v_r -> 'counts' ->> 'current')::int + (v_r -> 'counts' ->> 'stale_changed')::int
                     + (v_r -> 'counts' ->> 'stale_retired')::int + (v_r -> 'counts' ->> 'stale_source')::int;
    exit when (v_r ->> 'next_after') is null or v_pages > 50;
    v_after := (v_r ->> 'next_after')::bigint;
  end loop;
  perform pg_temp.rec(15, 'riesame a pagine di 2: tutte le proposte aperte sono viste esattamente una volta e il cursore termina',
    v_seen = v_open and v_pages = ceil(v_open / 2.0)::int and v_open >= 4, 'aperte=' || v_open || ' viste=' || v_seen || ' pagine=' || v_pages);
end $$;

-- ===================================================================================================
-- 10. Revoca durante la vita delle proposte e invarianti
-- ===================================================================================================
do $$
declare v_r jsonb; v_g text; v_gen text;
begin
  perform catalog.source_revoke('SINT-R', 'prova sintetica di revoca', 'wi018a');
  v_r := catalog.source_proposals_reexamine('SINT-R', 100, 'wi018a');
  v_g := pg_temp.admin(format('select public.catalogo_admin_proposta_decidi(%s, ''crea'', ''{}'', ''fonte revocata'')', pg_temp.cidl('R5')));
  v_gen := pg_temp.come('postgres', null, $q$select catalog.source_proposals_generate('SINT-R', 10, 0, 'wi018a')::text$q$);
  perform pg_temp.rec(16, 'fonte revocata: le proposte aperte passano a «stale_source» e l''approvazione è rifiutata (55000); rigenerare è vietato (42501)',
    (v_r -> 'counts' ->> 'stale_source')::int >= 3 and v_g like '55000:%' and v_gen like '42501:%', v_r::text || v_g || v_gen);
end $$;

select pg_temp.rec(17, 'impronta della promozione LWIN invariata, proiezione spenta, nessuna promozione',
  catalog.promotion_logic_fingerprint('lwin-conservative-v1') = '64e038526a78f44070a54498fd0ff607'
  and not exists (select 1 from catalog.public_projection_settings where enabled),
  coalesce(catalog.promotion_logic_fingerprint('lwin-conservative-v1'), 'null'));

select id, descrizione, passed, detail from esiti order by id;

rollback;
