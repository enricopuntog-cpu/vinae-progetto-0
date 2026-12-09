-- WI-EXECUTION-18 [A.2 e A.3] (griglia wi018a2): annate e formati sostenuti da evidenze ritirate, revisioni ripristinate dopo un rifiuto.
--
-- A.2 — difetto riprodotto (RED prima delle migrazioni 20261221100000/110000): l'annata e il formato creati dalla decisione del curatore su
--   una proposta di fonte non portavano alcun collegamento alla fonte; dopo il ritiro del record o la revoca della fonte restavano presentati
--   (ricerca per annata/formato, scheda, barcode, contesto) come verificati.
--   Prova: unica fonte ritirata · seconda fonte valida · evidenza indipendente del curatore (annata sì, formato no) · variante preesistente ·
--   formato senza annata · ripristino del record · revoca della seconda fonte · riga conservata (nessuna cancellazione) · collegamento
--   verso un vino pubblico conservato · vista del curatore ancora completa.
-- A.3 — un record che torna a un'impronta già RESPINTA non la riapre e non fa nascere nulla (le proposte intermedie aperte sono superate);
--   il task della proposta riaperta dopo una chiusura per regola torna in coda una volta sola, senza doppioni.
-- Dati SINTETICI. SOLO stack Supabase locale/effimero. Tutto chiuso da ROLLBACK. Output: `id, descrizione, passed, detail`.

begin;

\set ON_ERROR_STOP on

do $$
begin
  if exists (select 1 from auth.users where email is null or email not like '%.test') then
    raise exception 'Guard wi018a2: il database contiene utenti reali, griglia rifiutata.';
  end if;
  if (select count(*) from catalog.wines) <> 0 or exists (select 1 from catalog.contributions where status = 'aperta') then
    raise exception 'Guard wi018a2: il catalogo canonico o la coda delle proposte non e vuoto, griglia rifiutata.';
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
  v_run := (catalog.begin_import_run('SINT-R', md5(random()::text || clock_timestamp()::text) || md5(random()::text), 'sint-r-' || clock_timestamp()::text || '.snapshot', v_n, 'wi018a2') ->> 'run_id')::uuid;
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

create function pg_temp.pls(p_ext text, p_prod text, p_wine text, p_year integer default null, p_ml integer default 750) returns jsonb language sql as $f$
  select jsonb_set(pg_temp.pl(p_ext, p_prod, p_wine, null, p_year, p_ml), '{source_code}', '"SINT-S"') $f$;
-- ricerca come utente autenticato: i nomi dei vini che rispondono
create function pg_temp.cerca(p_annata integer default null, p_formato integer default null) returns text language sql as $f$
  select regexp_replace(pg_temp.come('authenticated', pg_temp.f('admin')::uuid,
    format('select coalesce(string_agg(r.nome, '','' order by r.nome), '''') from public.vini_canonici_per_caratteristiche(null, null, array[]::text[], array[''v''], 20, %s, null, %s, null) r',
           coalesce(p_annata::text, 'null'), coalesce(p_formato::text, 'null'))), '^OK:', '') $f$;
create function pg_temp.sost(p_vino text) returns text language plpgsql as $f$  -- sostenuta? (annata/formato) dal punto di vista del curatore
declare v text;
begin
  select coalesce(string_agg(catalog.variant_documented(a.id)::text || '/' || coalesce((select string_agg(catalog.format_documented(f.id)::text, ',') from catalog.wine_formats f where f.vintage_id = a.id), '-'), ';' order by a.vintage_year),
                  'nessuna')
    into v from catalog.wine_vintages a join catalog.wines w on w.id = a.wine_id where w.name = p_vino;
  return v;
exception when others then return 'ERR:' || sqlerrm;
end $f$;

-- ===================================================================================================
-- Fixture
-- ===================================================================================================
insert into auth.users (id, instance_id, aud, role, email, created_at)
values ('18a00000-0000-4000-8000-0000000000ad', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'admin@wi018a2.test', now() - interval '60 days');
insert into public.user_roles (user_id, role) values ('18a00000-0000-4000-8000-0000000000ad', 'admin') on conflict do nothing;
insert into fx values ('admin', '18a00000-0000-4000-8000-0000000000ad');
insert into catalog.sources (code, name, authorization_status, trust_tier) values ('SINT-R', 'Fonte sintetica R', 'authorized', 3), ('SINT-S', 'Fonte sintetica S', 'authorized', 3);

do $$
declare v_run uuid; v_g jsonb; v_prod uuid; v_w4 uuid; v_v4 uuid;
begin
  insert into cur values
    ('V0', pg_temp.pl('V0', 'Cantina V Zero', 'Vino V Zero', null, 2000, 750)),   -- resta sempre nello snapshot (uno snapshot vuoto non è ammesso)
    ('V1', pg_temp.pl('V1', 'Cantina V Alfa', 'Vino V Alfa', null, 2019, 750)),
    ('V2', pg_temp.pl('V2', 'Cantina V Beta', 'Vino V Beta', null, 2018, 1500)),
    ('V3', pg_temp.pl('V3', 'Cantina V Gamma', 'Vino V Gamma', null, 2017, 750)),
    ('V4', pg_temp.pl('V4', 'Cantina V Delta', 'Vino V Delta', null, 2016, 750)),
    ('V5', pg_temp.pl('V5', 'Cantina V Epsilon', 'Vino V Epsilon', null, null, 500));
  insert into orig select * from cur;
  v_run := (catalog.begin_import_run('SINT-R', repeat('1', 64), 'sint-r-1.snapshot', 6, 'wi018a2') ->> 'run_id')::uuid;
  perform catalog.stage_source_records(v_run, (select jsonb_agg(pg_temp.srow(ext, payload) order by ext) from cur));
  perform catalog.finish_import_run(v_run, 6, '{"test":true,"data_rows":6}');
  perform catalog.source_rule_register('SINT-R', 'v1', 'regola sintetica di prova', 'wi018a2');
  perform catalog.source_rule_approve('SINT-R', 'v1', 'wi018a2');
  -- seconda fonte: lo stesso vino V2 (altro produttore-nome identico), per il sostegno indipendente
  v_run := (catalog.begin_import_run('SINT-S', repeat('2', 64), 'sint-s-1.snapshot', 1, 'wi018a2') ->> 'run_id')::uuid;
  perform catalog.stage_source_records(v_run, jsonb_build_array(jsonb_set(pg_temp.srow('S2', pg_temp.pls('S2', 'Cantina V Beta', 'Vino V Beta', 2018, 1500)), '{payload,source_code}', '"SINT-S"')));
  perform catalog.finish_import_run(v_run, 1, '{"test":true,"data_rows":1}');
  perform catalog.source_rule_register('SINT-S', 'v1', 'regola sintetica di prova', 'wi018a2');
  perform catalog.source_rule_approve('SINT-S', 'v1', 'wi018a2');
  -- variante preesistente e indipendente: vino e annata creati dal curatore, SENZA fonte
  v_prod := catalog.add_manual_producer('Cantina V Delta', null, 'wi018a2', 'wi018a2');
  v_w4 := catalog.add_manual_wine(v_prod, 'Vino V Delta', 'Red', null, null, null, null, null, 'wi018a2', 'wi018a2');
  v_v4 := catalog.add_wine_vintage(v_w4, 2016, false, null, null, null, 'registrata dal curatore', 'wi018a2');
  insert into fx values ('w4', v_w4::text), ('v4', v_v4::text);
  v_g := catalog.source_proposals_generate('SINT-R', 100, 0, 'wi018a2');
  v_g := catalog.source_proposals_generate('SINT-S', 100, 0, 'wi018a2');
end $$;
update catalog.public_projection_settings set enabled = true;

-- ===================================================================================================
-- 20. Decisioni del curatore: le varianti nascono con il loro sostegno; tutte presentate
-- ===================================================================================================
do $$
declare v_r text; v_w uuid; r text;
begin
  v_r := pg_temp.admin(format('select public.catalogo_admin_proposta_decidi(%s, ''crea'', ''{}'', ''V1 verificato'')', pg_temp.cidl('V1')));
  r := v_r;
  v_r := pg_temp.admin(format('select public.catalogo_admin_proposta_decidi(%s, ''crea'', ''{}'', ''V2 verificato'')', pg_temp.cidl('V2')));
  r := r || v_r;
  v_r := pg_temp.admin(format('select public.catalogo_admin_proposta_decidi(%s, ''crea'', ''{}'', ''V3 verificato'')', pg_temp.cidl('V3')));
  r := r || v_r;
  v_r := pg_temp.admin(format('select public.catalogo_admin_proposta_decidi(%s, ''collega'', jsonb_build_object(''wine_id'', %L), ''V4 su vino del curatore'')', pg_temp.cidl('V4'), pg_temp.f('w4')));
  r := r || v_r;
  v_r := pg_temp.admin(format('select public.catalogo_admin_proposta_decidi(%s, ''crea'', ''{}'', ''V5 senza annata'')', pg_temp.cidl('V5')));
  r := r || v_r;
  perform catalog.set_native_publication(w.id, true, null, 'wi018a2') from catalog.wines w where w.name like 'Vino V %';
  perform pg_temp.rec(20, 'cinque decisioni approvate: annate e formati nati dalla decisione portano l''evidenza di fonte (proposta → fonte e record vivi); tutti presentati',
    (select count(*) from catalog.wines where name like 'Vino V %') = 5 and r not like '%:%catalog%'
    and (select count(*) from catalog.contributions k join catalog.source_proposal_evidence e on e.contribution_id = k.id where k.resolved_vintage_id is not null and k.status in ('creata', 'collegata')) = 4
    and (select count(*) from catalog.contributions k join catalog.source_proposal_evidence e on e.contribution_id = k.id where k.resolved_format_id is not null and k.status in ('creata', 'collegata')) = 4
    and exists (select 1 from catalog.contribution_submissions u where u.source_ref = 'src:SINT-S:S2' and u.contribution_id = pg_temp.cidl('V2'))
    and pg_temp.cerca(2019) like '%Vino V Alfa%' and pg_temp.cerca(2018, 1500) like '%Vino V Beta%' and pg_temp.cerca(2017, 750) like '%Vino V Gamma%'
    and pg_temp.cerca(2016) like '%Vino V Delta%',
    right(r, 700) || ' | ' || pg_temp.cerca(2019) || '/' || pg_temp.cerca(2018, 1500));
end $$;

select pg_temp.rec(21, 'V4: la variante già registrata dal curatore ha avuto la conferma indipendente PRIMA dell''evidenza di fonte (una sola, come impone l''indice delle accettate)',
  (select count(*) from catalog.attribute_claims c join catalog.sources s on s.id = c.source_id
    where c.vintage_id = pg_temp.f('v4')::uuid and c.attribute_key = 'vintage_documented' and s.code = 'VINEA-CURATORE' and c.status = 'accepted') = 1
  and catalog.variant_source_backed('vintage', pg_temp.f('v4')::uuid),
  (select string_agg(s.code, ',') from catalog.attribute_claims c join catalog.sources s on s.id = c.source_id where c.vintage_id = pg_temp.f('v4')::uuid));

-- sostegni addizionali e codici: barcode di V1, conferma indipendente del curatore su V3 (solo annata), collegamento a un vino pubblico di V1
do $$
declare v_w1 uuid; v_a1 uuid; v_f1 uuid; v_w3 uuid; v_a3 uuid; v_g jsonb; v_l bigint; v_pw uuid := gen_random_uuid(); v_r text;
begin
  select w.id into v_w1 from catalog.wines w where w.name = 'Vino V Alfa';
  select a.id into v_a1 from catalog.wine_vintages a where a.wine_id = v_w1;
  select f.id into v_f1 from catalog.wine_formats f where f.vintage_id = v_a1;
  perform catalog.gtin_link('4006381333931', v_w1, v_a1, v_f1, 'SINT-R', null, 'formato', 'verified', null, 'prova V1', 'wi018a2');
  v_l := catalog.propose_wine_link(v_pw, 'bottiglia-personale-v1', v_a1, 'manual', 'wi018a2');
  insert into fx values ('a1', v_a1::text), ('w1', v_w1::text), ('link', v_l::text);
  select w.id into v_w3 from catalog.wines w where w.name = 'Vino V Gamma';
  select a.id into v_a3 from catalog.wine_vintages a where a.wine_id = v_w3;
  v_r := pg_temp.admin(format('select public.catalogo_admin_azione(''annata'', jsonb_build_object(''wine_id'', %L, ''anno'', 2017), ''confermata di persona dal curatore'')::text', v_w3));
  insert into fx values ('a3', v_a3::text), ('conf3', v_r);
end $$;
select pg_temp.rec(22, 'barcode di V1 (annata+formato): con la fonte valida risponde; conferma diretta del curatore su V3 = rivendicazione indipendente (VINEA-CURATORE)',
  pg_temp.come('authenticated', pg_temp.f('admin')::uuid, $q$select count(*)::text from public.vini_per_codice('4006381333931')$q$) = 'OK:1'
  and pg_temp.f('conf3') like 'OK:%'
  and (select count(*) from catalog.attribute_claims c join catalog.sources s on s.id = c.source_id
        where c.vintage_id = pg_temp.f('a3')::uuid and c.attribute_key = 'vintage_documented' and s.code = 'VINEA-CURATORE' and c.status = 'accepted') = 1,
  pg_temp.come('authenticated', pg_temp.f('admin')::uuid, $q$select count(*)::text from public.vini_per_codice('4006381333931')$q$) || '/' || pg_temp.f('conf3'));

-- ===================================================================================================
-- 23. Unica fonte ritirata (V1, V5), seconda fonte valida (V2), curatore indipendente (V3 annata, V4)
-- ===================================================================================================
do $$
declare v_x jsonb;
begin
  perform pg_temp.revise(jsonb_build_object('V1', null, 'V2', null, 'V3', null, 'V4', null, 'V5', null));
  v_x := catalog.source_proposals_reexamine('SINT-R', 100, 'wi018a2');
  insert into fx values ('rex', v_x::text);
end $$;
select pg_temp.rec(23, 'dopo il ritiro dei cinque record: V1 (unica fonte) NON è più presentata; V2 resta (seconda fonte), V3 resta per l''annata, V4 resta (indipendente)',
  pg_temp.cerca(2019) = '' and pg_temp.cerca(2018) like '%Vino V Beta%' and pg_temp.cerca(2017) like '%Vino V Gamma%' and pg_temp.cerca(2016) like '%Vino V Delta%',
  '2019=' || pg_temp.cerca(2019) || ' 2018=' || pg_temp.cerca(2018) || ' 2017=' || pg_temp.cerca(2017) || ' 2016=' || pg_temp.cerca(2016));
select pg_temp.rec(24, 'il FORMATO segue il proprio sostegno: V3 resta per annata ma non per 2017@750 (formato sostenuto solo dalla fonte ritirata); V2@1500 resta',
  pg_temp.cerca(2017, 750) = '' and pg_temp.cerca(2018, 1500) like '%Vino V Beta%', pg_temp.cerca(2017, 750) || '/' || pg_temp.cerca(2018, 1500));
select pg_temp.rec(25, 'barcode di V1 non risponde più (annata e formato non sostenuti); scheda: l''annata non è presentata ma l''identità resta',
  pg_temp.come('authenticated', pg_temp.f('admin')::uuid, $q$select count(*)::text from public.vini_per_codice('4006381333931')$q$) = 'OK:0'
  and (select jsonb_array_length(private.vino_canonico_documentazione(pg_temp.f('w1')::uuid) -> 'annate')) = 0
  and exists (select 1 from catalog.wines w where w.id = pg_temp.f('w1')::uuid and w.status = 'active'),
  pg_temp.come('authenticated', pg_temp.f('admin')::uuid, $q$select count(*)::text from public.vini_per_codice('4006381333931')$q$));
select pg_temp.rec(26, 'nulla è stato cancellato: annata, formato, proposta approvata, legame con il vino pubblico e identificativo di V1 sono ancora lì; la vista del curatore li mostra con «sostenuta: false»',
  exists (select 1 from catalog.wine_vintages where id = pg_temp.f('a1')::uuid)
  and (select count(*) from catalog.wine_formats where vintage_id = pg_temp.f('a1')::uuid) = 1
  and exists (select 1 from catalog.wine_links where id = pg_temp.f('link')::bigint and vintage_id = pg_temp.f('a1')::uuid)
  and exists (select 1 from catalog.contributions k where k.resolved_vintage_id = pg_temp.f('a1')::uuid and k.status = 'creata')
  and exists (select 1 from catalog.external_identifiers e where e.scheme = 'source_record' and e.value = 'V1' and e.status = 'active' and e.wine_id = pg_temp.f('w1')::uuid)
  and (pg_temp.admin(format('select (public.catalogo_admin_vino(%L) -> ''annate'' -> 0 ->> ''sostenuta'')', pg_temp.f('w1')))) = 'OK:false',
  pg_temp.admin(format('select (public.catalogo_admin_vino(%L) -> ''annate'' -> 0)::text', pg_temp.f('w1'))));
select pg_temp.rec(27, 'formato SENZA annata (V5): nessuna variante creata dall''approvazione; la dichiarazione di formato resta una rivendicazione solo proposta e, ritirato il record, è superata',
  not exists (select 1 from catalog.wine_vintages a join catalog.wines w on w.id = a.wine_id where w.name = 'Vino V Epsilon')
  and (select string_agg(c.status, ',') from catalog.attribute_claims c join catalog.wines w on w.id = c.wine_id where w.name = 'Vino V Epsilon' and c.attribute_key = 'declared_format_ml') = 'superseded',
  coalesce((select string_agg(c.status, ',') from catalog.attribute_claims c join catalog.wines w on w.id = c.wine_id where w.name = 'Vino V Epsilon' and c.attribute_key = 'declared_format_ml'), 'nessuna'));

-- ===================================================================================================
-- 28. Ripristino del record: la variante torna presentata (la decisione del curatore non si perde, nessuna riapprovazione)
-- ===================================================================================================
do $$
begin
  perform pg_temp.revise(jsonb_build_object('V1', (select payload from orig where ext = 'V1')));
  insert into fx values ('rip', pg_temp.cerca(2019));
end $$;
select pg_temp.rec(28, 'V1 torna nello snapshot: annata 2019 e barcode tornano presentati, senza una nuova decisione',
  pg_temp.f('rip') like '%Vino V Alfa%'
  and pg_temp.come('authenticated', pg_temp.f('admin')::uuid, $q$select count(*)::text from public.vini_per_codice('4006381333931')$q$) = 'OK:1',
  pg_temp.f('rip'));

-- ===================================================================================================
-- 29. Seconda fonte revocata: V2 (ora sostenuta solo da S2) non è più presentata; V3 annata (curatore) e V4 restano
-- ===================================================================================================
do $$
begin
  perform catalog.source_revoke('SINT-S', 'prova sintetica di revoca della seconda fonte', 'wi018a2');
end $$;
select pg_temp.rec(29, 'revocata anche la seconda fonte, V2 non è più presentata (né 2018 né 2018@1500); V3 per annata e V4 restano grazie al curatore; riga di V2 conservata',
  pg_temp.cerca(2018) = '' and pg_temp.cerca(2018, 1500) = '' and pg_temp.cerca(2017) like '%Vino V Gamma%' and pg_temp.cerca(2016) like '%Vino V Delta%'
  and exists (select 1 from catalog.wine_vintages a join catalog.wines w on w.id = a.wine_id where w.name = 'Vino V Beta' and a.vintage_year = 2018),
  '2018=' || pg_temp.cerca(2018) || ' 2017=' || pg_temp.cerca(2017));
select pg_temp.rec(30, 'sintesi del curatore (annata/formato sostenuti): Alfa true/true, Beta false/false, Gamma true/false, Delta true/false (annata indipendente, formato solo di fonte)',
  pg_temp.sost('Vino V Alfa') = 'true/true' and pg_temp.sost('Vino V Beta') = 'false/false' and pg_temp.sost('Vino V Gamma') = 'true/false' and pg_temp.sost('Vino V Delta') = 'true/false',
  pg_temp.sost('Vino V Alfa') || ' ' || pg_temp.sost('Vino V Beta') || ' ' || pg_temp.sost('Vino V Gamma') || ' ' || pg_temp.sost('Vino V Delta'));

-- ===================================================================================================
-- A.3 — fonte R (V6 e V7): revisione ripristinata dopo un RIFIUTO
-- ===================================================================================================
do $$
declare v_p1 bigint; v_p2 bigint; v_g jsonb; v_g2 jsonb; v_r text;
begin
  perform pg_temp.revise(jsonb_build_object('V6', pg_temp.pl('V6', 'Cantina V Sei', 'Vino V Sei', null, 2015, 750)));
  perform catalog.source_proposals_generate('SINT-R', 100, 0, 'wi018a2');
  v_p1 := pg_temp.cidl('V6');
  v_r := pg_temp.admin(format('select public.catalogo_admin_proposta_decidi(%s, ''rifiuta'', ''{}'', ''non pertinente'')', v_p1));
  perform pg_temp.revise(jsonb_build_object('V6', pg_temp.pl('V6', 'Cantina V Sei', 'Vino V Sei', null, 2014, 750)));
  perform catalog.source_proposals_generate('SINT-R', 100, 0, 'wi018a2');
  v_p2 := pg_temp.cidl('V6');
  -- il record torna ESATTAMENTE alla revisione già respinta
  perform pg_temp.revise(jsonb_build_object('V6', pg_temp.pl('V6', 'Cantina V Sei', 'Vino V Sei', null, 2015, 750)));
  v_g := catalog.source_proposals_generate('SINT-R', 100, 0, 'wi018a2');
  v_g2 := catalog.source_proposals_generate('SINT-R', 100, 0, 'wi018a2');
  perform pg_temp.rec(31, 'V6 torna all''impronta respinta: resta RESPINTA (nessuna riapertura, nessuna nuova proposta); la proposta intermedia aperta è superata, non approvabile',
    v_r like 'OK:%' and pg_temp.st(v_p1) = 'rifiutata' and v_p2 <> v_p1 and pg_temp.st(v_p2) = 'ritirata'
    and cardinality(pg_temp.cids('V6')) = 2 and (v_g ->> 'proposals_created')::int = 0 and (v_g2 ->> 'proposals_created')::int = 0
    and (select e.superseded_by from catalog.source_proposal_evidence e where e.contribution_id = v_p2) = v_p1
    and pg_temp.admin(format('select public.catalogo_admin_proposta_decidi(%s, ''crea'', ''{}'', ''no'')', v_p2)) like 'P0002:%',
    pg_temp.st(v_p1) || '/' || pg_temp.st(v_p2) || ' ' || v_g::text);
end $$;

-- task: chiuso per regola mentre la proposta era superata, poi la proposta si riapre: torna in coda UNA volta, senza doppioni
do $$
declare v_a bigint; v_b bigint; v_n1 integer; v_c1 integer; v_n2 integer; v_n3 integer; v_active integer;
begin
  perform pg_temp.revise(jsonb_build_object('V7', pg_temp.pl('V7', 'Cantina V Sette', 'Vino V Sette', null, 2013, 750)));
  perform catalog.source_proposals_generate('SINT-R', 100, 0, 'wi018a2');
  v_a := pg_temp.cidl('V7');
  v_n1 := brain.enqueue_catalog_work(500, 'wi018a2');
  perform pg_temp.revise(jsonb_build_object('V7', pg_temp.pl('V7', 'Cantina V Sette', 'Vino V Sette', null, 2012, 750)));
  perform catalog.source_proposals_generate('SINT-R', 100, 0, 'wi018a2');
  v_b := pg_temp.cidl('V7');
  v_c1 := brain.close_obsolete_catalog_tasks('wi018a2');   -- la proposta A è superata: il suo task si chiude
  perform pg_temp.revise(jsonb_build_object('V7', pg_temp.pl('V7', 'Cantina V Sette', 'Vino V Sette', null, 2013, 750)));   -- torna alla prima impronta
  perform catalog.source_proposals_generate('SINT-R', 100, 0, 'wi018a2');
  v_n2 := brain.enqueue_catalog_work(500, 'wi018a2');
  v_n3 := brain.enqueue_catalog_work(500, 'wi018a2');       -- seconda esecuzione: nessun doppione
  select count(*) into v_active from brain.tasks t where t.task_type = 'catalogo.proposta' and t.payload ->> 'contributo_id' = v_a::text and t.status in ('in_attesa', 'assegnato', 'in_approvazione');
  perform pg_temp.rec(32, 'task: la proposta superata perde il task, quando si riapre ne ha UNO in coda (non ripetuto dalla seconda esecuzione); la proposta intermedia non ne ha',
    pg_temp.st(v_a) = 'aperta' and pg_temp.st(v_b) = 'ritirata' and v_active = 1 and v_n3 = 0
    and not exists (select 1 from brain.tasks t where t.task_type = 'catalogo.proposta' and t.payload ->> 'contributo_id' = v_b::text and t.status in ('in_attesa', 'assegnato', 'in_approvazione')),
    format('a=%s/%s b=%s/%s attivi=%s accodati=%s/%s/%s chiusi=%s', v_a, pg_temp.st(v_a), v_b, pg_temp.st(v_b), v_active, v_n1, v_n2, v_n3, v_c1));
end $$;

do $$
declare v_ok boolean;
begin
  begin
    v_ok := catalog.promotion_logic_fingerprint('lwin-conservative-v1') = '64e038526a78f44070a54498fd0ff607'
      and (select count(*) from pg_proc where proname in ('catalogo_admin_azione', 'vini_per_codice', 'vini_canonici_scheda', 'vini_canonici_per_caratteristiche') and pronamespace = 'public'::regnamespace) = 4
      and not has_function_privilege('authenticated', 'catalog.variant_documented(uuid)', 'execute')
      and not has_function_privilege('authenticated', 'catalog.variant_evidence_register(bigint, uuid, uuid, boolean, boolean, text)', 'execute')
      and not has_function_privilege('anon', 'private.catalog_admin_annata(uuid, integer, boolean, text, text, boolean)', 'execute');
  exception when others then v_ok := false;
  end;
  perform pg_temp.rec(33, 'impronta della promozione LWIN invariata, nessuna promozione, firme delle porte invariate, nuove funzioni non eseguibili dai ruoli applicativi', v_ok,
    coalesce(catalog.promotion_logic_fingerprint('lwin-conservative-v1'), 'null'));
end $$;

-- ===================================================================================================
-- 34. Proposta CONDIVISA fra due fonti: se cambia solo il record di una, l'altra la sostiene ancora (evidenza ripuntata, approvabile)
-- ===================================================================================================
do $$
declare v_run uuid; v_p bigint; v_g jsonb; v_r text; v_tr bigint;
begin
  insert into catalog.sources (code, name, authorization_status, trust_tier) values ('SINT-T', 'Fonte sintetica T', 'authorized', 3);
  v_run := (catalog.begin_import_run('SINT-T', repeat('3', 64), 'sint-t-1.snapshot', 1, 'wi018a2') ->> 'run_id')::uuid;
  perform catalog.stage_source_records(v_run, jsonb_build_array(pg_temp.srow('T8', jsonb_set(pg_temp.pl('T8', 'Cantina V Otto', 'Vino V Otto', null, 2011, 750), '{source_code}', '"SINT-T"'))));
  perform catalog.finish_import_run(v_run, 1, '{"test":true,"data_rows":1}');
  perform catalog.source_rule_register('SINT-T', 'v1', 'regola sintetica di prova', 'wi018a2');
  perform catalog.source_rule_approve('SINT-T', 'v1', 'wi018a2');
  select r.id into v_tr from catalog.source_records r join catalog.sources s on s.id = r.source_id where s.code = 'SINT-T' and r.external_id = 'T8';
  perform pg_temp.revise(jsonb_build_object('V8', pg_temp.pl('V8', 'Cantina V Otto', 'Vino V Otto', null, 2011, 750)));
  perform catalog.source_proposals_generate('SINT-R', 100, 0, 'wi018a2');
  perform catalog.source_proposals_generate('SINT-T', 100, 0, 'wi018a2');
  v_p := pg_temp.cidl('V8');
  -- il record di R cambia (altra annata); quello di T no
  perform pg_temp.revise(jsonb_build_object('V8', pg_temp.pl('V8', 'Cantina V Otto', 'Vino V Otto', null, 2010, 750)));
  v_g := catalog.source_proposals_generate('SINT-R', 100, 0, 'wi018a2');
  v_r := pg_temp.admin(format('select public.catalogo_admin_proposta_decidi(%s, ''crea'', ''{}'', ''sostenuta da T'')', v_p));
  perform pg_temp.rec(34, 'proposta condivisa R+T: cambia solo il record di R; la proposta NON è ritirata, l''evidenza passa al record di T (corrente) e si approva',
    v_p is not null and pg_temp.st(v_p) = 'creata' and v_r like 'OK:%'
    and exists (select 1 from catalog.source_proposal_evidence e where e.contribution_id = v_p and e.source_record_id = v_tr and e.external_id = 'T8')
    and exists (select 1 from catalog.wines w where w.name = 'Vino V Otto'),
    pg_temp.st(v_p) || ' ' || coalesce(v_r, '') || ' ' || v_g::text);
end $$;

-- ===================================================================================================
-- 35. Una rivendicazione accettata su un'annata non più sostenuta non esce dai dati documentati (nessuna finestra); su un'annata sostenuta sì
-- ===================================================================================================
do $$
declare v_a_beta uuid; v_w_beta uuid; v_id bigint; v_dd_beta jsonb; v_dd_alfa jsonb; v_src uuid := (select id from catalog.sources where code = 'SINT-R');
begin
  select w.id into v_w_beta from catalog.wines w where w.name = 'Vino V Beta';
  select a.id into v_a_beta from catalog.wine_vintages a where a.wine_id = v_w_beta and a.vintage_year = 2018;
  -- Beta 2018: ora non sostenuta (fonti ritirata e revocata). Alfa 2019: sostenuta.
  for v_id in
    insert into catalog.attribute_claims (attribute_key, vintage_id, value, source_id, evidence_note)
    values ('alcohol_pct', v_a_beta, '13.5'::jsonb, v_src, 'dichiarata'),
           ('alcohol_pct', pg_temp.f('a1')::uuid, '12.5'::jsonb, v_src, 'dichiarata')
    returning id
  loop
    update catalog.attribute_claims set status = 'accepted', reviewed_by = 'wi018a2', reviewed_at = now() where id = v_id;
  end loop;
  v_dd_beta := private.vino_canonico_documentazione(v_w_beta, null) -> 'dati_documentati';
  v_dd_alfa := private.vino_canonico_documentazione(pg_temp.f('w1')::uuid, null) -> 'dati_documentati';
  perform pg_temp.rec(35, 'dati documentati: la rivendicazione su Beta 2018 (non sostenuta) NON esce, quella su Alfa 2019 (sostenuta) sì',
    jsonb_array_length(v_dd_beta) = 0 and jsonb_array_length(v_dd_alfa) = 1, v_dd_beta::text || ' / ' || v_dd_alfa::text);
end $$;

-- ===================================================================================================
-- 36. Un record con volume non intero (750.5) o enorme (1e12) non ferma il generatore: la corsa termina, nessun errore
-- ===================================================================================================
do $$
declare v_g jsonb; v_err text := '';
begin
  perform pg_temp.revise(jsonb_build_object('V1', jsonb_set(pg_temp.pl('V1', 'Cantina V Alfa', 'Vino V Alfa', null, 2019, 750), '{format,volume_ml}', '750.5'::jsonb),
                                            'V3', jsonb_set(pg_temp.pl('V3', 'Cantina V Gamma', 'Vino V Gamma', null, 2017, 750), '{format,volume_ml}', '1000000000000'::jsonb)));
  begin
    v_g := catalog.source_proposals_generate('SINT-R', 100, 0, 'wi018a2');
  exception when others then
    v_err := sqlstate || ':' || sqlerrm;
  end;
  perform pg_temp.rec(36, 'volume non intero o enorme in un record già collegato: la corsa non si ferma e il cursore non resta bloccato',
    v_err = '' and v_g ? 'considered' and (v_g -> 'next_after') = 'null'::jsonb, v_err || ' ' || coalesce(v_g::text, ''));
end $$;

select id, descrizione, passed, detail from esiti order by id;

rollback;
