-- WI-PARTNER-RELEASE-01 [A] (griglia wi021a): sostegno CORRENTE della gradazione dichiarata da una fonte.
--
-- Una gradazione accettata si legge solo finché il record di fonte la dichiara ancora (stessa annata, stesso valore, stesso vino
-- IDENTIFICATO dal curatore, nessun altro record della fonte discorde). RED prima della migration 20261225100000: la gradazione
-- superata, di un record che non la dichiara più o riusato per un altro vino restava leggibile dalla scheda, dal contesto di
-- ricerca e dal pannello. Superfici provate: scheda del vino (`private.vino_canonico_documentazione`), contesto di ricerca
-- (`catalog.research_context`), coda e scheda del pannello (`catalogo_admin_code`, `catalogo_admin_vino`).
-- Dati SINTETICI. SOLO stack Supabase locale/effimero. Tutto chiuso da ROLLBACK. Output: `id, descrizione, passed, detail`.

begin;

\set ON_ERROR_STOP on

do $$
begin
  if exists (select 1 from auth.users where email is null or email not like '%.test') then
    raise exception 'Guard wi021a: il database contiene utenti reali, griglia rifiutata.';
  end if;
  if (select count(*) from catalog.wines) <> 0 or exists (select 1 from catalog.contributions where status = 'aperta') then
    raise exception 'Guard wi021a: il catalogo canonico o la coda delle proposte non e vuoto, griglia rifiutata.';
  end if;
end $$;

create temp table esiti (id integer primary key, descrizione text not null, passed boolean not null, detail text not null) on commit drop;
create temp table fx (k text primary key, v text) on commit drop;
create temp table cur (ext text primary key, payload jsonb not null) on commit drop;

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
create function pg_temp.cura(p_sql text) returns text language sql as $f$ select pg_temp.come('catalog_curator', null, p_sql) $f$;

-- record di fonte sintetico: produttore, vino, annata, formato e (facoltativa) gradazione dichiarata
create function pg_temp.pl(p_ext text, p_prod text, p_wine text, p_year integer, p_ml integer default 750, p_alc numeric default null, p_src text default 'SINT-G1')
returns jsonb language sql as $f$
  select jsonb_strip_nulls(jsonb_build_object('contract', 'vinea-source-record/v1', 'source_code', p_src, 'external_id', p_ext, 'record_kind', 'wine_identity',
    'producer', jsonb_build_object('external_id', null, 'name', p_prod),
    'wine', jsonb_build_object('name', p_wine, 'display_name', null, 'lwin7', null, 'lwin_aliases', '[]'::jsonb),
    'geography', jsonb_build_object('country', 'Italy', 'region', 'Veneto'),
    'classification', jsonb_build_object('designation', null, 'type', 'Red'),
    'vintage', jsonb_build_object('year', p_year, 'basis', 'explicit_field'),
    'format', jsonb_build_object('volume_ml', p_ml, 'units_per_pack', null),
    'barcodes', '[]'::jsonb,
    'attributes', case when p_alc is not null then jsonb_build_object('alcohol_pct', p_alc) end))
$f$;
create function pg_temp.srow(p_ext text, p_payload jsonb) returns jsonb language sql as $f$
  select jsonb_build_object('external_id', p_ext, 'status', 'active', 'scope', 'wine', 'country', 'Italy', 'region', 'Veneto',
    'payload', p_payload, 'raw', '{}'::jsonb, 'content_hash', pg_temp.h(p_ext || p_payload::text))
$f$;
-- nuova consegna completa della fonte SINT-G1: i record indicati cambiano (null = tolto), gli altri restano
create function pg_temp.revise(p_changes jsonb) returns void language plpgsql as $f$
declare v_run uuid; v_recs jsonb; v_n integer; v_k text;
begin
  for v_k in select jsonb_object_keys(p_changes) loop
    if jsonb_typeof(p_changes -> v_k) = 'null' then delete from cur where ext = v_k;
    else insert into cur values (v_k, p_changes -> v_k) on conflict (ext) do update set payload = excluded.payload; end if;
  end loop;
  select jsonb_agg(pg_temp.srow(ext, payload) order by ext), count(*) into v_recs, v_n from cur;
  v_run := (catalog.begin_import_run('SINT-G1', md5(random()::text || clock_timestamp()::text) || md5(random()::text), 'sint-g1-' || clock_timestamp()::text || '.snapshot', v_n, 'wi021a') ->> 'run_id')::uuid;
  perform catalog.stage_source_records(v_run, v_recs);
  perform catalog.finish_import_run(v_run, v_n, jsonb_build_object('test', true, 'allow_mass_removal', true, 'data_rows', v_n));
end;
$f$;
create function pg_temp.gen() returns jsonb language sql as $f$ select catalog.source_proposals_generate('SINT-G1', 200, 0, 'wi021a') $f$;
create function pg_temp.cidl(p_ext text) returns bigint language sql as $f$
  select max(e.contribution_id) from catalog.source_proposal_evidence e where e.external_id = p_ext $f$;
create function pg_temp.wid(p_nome text) returns uuid language sql as $f$ select w.id from catalog.wines w where w.name = p_nome $f$;
create function pg_temp.vid(p_nome text, p_anno integer) returns uuid language sql as $f$
  select a.id from catalog.wine_vintages a join catalog.wines w on w.id = a.wine_id where w.name = p_nome and a.vintage_year = p_anno $f$;
create function pg_temp.decidi(p_ext text, p_dec text, p_vino text default null) returns text language sql as $f$
  select pg_temp.admin(format('select public.catalogo_admin_proposta_decidi(%s, %L, %s, ''wi021a verificato'')', pg_temp.cidl(p_ext), p_dec,
    case when p_vino is null then '''{}''::jsonb' else format('jsonb_build_object(''wine_id'', %L)', pg_temp.wid(p_vino)) end)) $f$;
create function pg_temp.rid(p_src text, p_ext text) returns bigint language sql as $f$
  select r.id from catalog.source_records r join catalog.sources s on s.id = r.source_id where s.code = p_src and r.external_id = p_ext $f$;
-- rivendicazione di gradazione legata a un record, proposta e accettata dal curatore
create function pg_temp.claim(p_src text, p_ext text, p_vino text, p_anno integer, p_val numeric, p_decisione text default 'accepted') returns bigint language plpgsql as $f$
declare v text; c bigint;
begin
  v := pg_temp.cura(format('select catalog.propose_attribute_claim(''alcohol_pct'', ''vintage'', %L, to_jsonb(%s::numeric), (select id from catalog.sources where code = %L), %s, ''evidenza di prova'', ''wi021a'')::text',
    pg_temp.vid(p_vino, p_anno), p_val, p_src, coalesce(pg_temp.rid(p_src, p_ext)::text, 'null')));
  if v not like 'OK:%' then raise exception 'proposta fallita: %', v; end if;
  c := substr(v, 4)::bigint;
  if p_decisione is not null then
    v := pg_temp.cura(format('select catalog.review_attribute_claim(%s, %L, ''wi021a'')::text', c, p_decisione));
    if v not like 'OK:%' then raise exception 'decisione fallita: %', v; end if;
  end if;
  return c;
end $f$;
-- gradazioni leggibili dalla scheda (porta dei dati documentati)
create function pg_temp.scheda(p_vino text, p_anno integer) returns text language sql as $f$
  select coalesce((select string_agg((d ->> 'valore'), ',' order by d ->> 'valore')
            from jsonb_array_elements(private.vino_canonico_documentazione(pg_temp.wid(p_vino), pg_temp.vid(p_vino, p_anno)) -> 'dati_documentati') d
           where d ->> 'attributo' = 'alcohol_pct'), '') $f$;
create function pg_temp.st(p_id bigint) returns text language sql as $f$ select c.status from catalog.attribute_claims c where c.id = p_id $f$;
-- valore «accettata» offerto al ricercatore per una proposta sullo stesso soggetto
create function pg_temp.ctx(p_claim bigint) returns text language sql as $f$
  select coalesce(catalog.research_context(p_claim) -> 'accettata' ->> 'valore', '') $f$;
-- la coda del pannello (la porta vera richiede l'amministratore: si chiama da lui)
create function pg_temp.coda_attributi() returns jsonb language plpgsql as $f$
declare v text;
begin
  v := pg_temp.admin('select (public.catalogo_admin_code(1, 50) -> ''attributi'')::text');
  if v not like 'OK:%' then raise exception 'coda del pannello: %', v; end if;
  return substr(v, 4)::jsonb;
end $f$;
-- «valore attuale» mostrato dalla coda del pannello per una proposta ('' = nessun valore attuale)
create function pg_temp.coda(p_claim bigint) returns text language sql as $f$
  select coalesce((select coalesce(a ->> 'valore_attuale', '') from jsonb_array_elements(pg_temp.coda_attributi()) a where (a ->> 'id')::bigint = p_claim), '#assente') $f$;

-- ===================================================================================================
-- Fixture
-- ===================================================================================================
insert into auth.users (id, instance_id, aud, role, email, created_at)
values ('21a00000-0000-4000-8000-0000000000ad', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'admin@wi021a.test', now() - interval '60 days');
insert into public.profiles (id, username, dob)
select u.id, 'wi021a-' || right(u.id::text, 2), date '1980-01-01' from auth.users u where u.email like '%@wi021a.test' on conflict (id) do nothing;
insert into public.user_roles (user_id, role) values ('21a00000-0000-4000-8000-0000000000ad', 'admin') on conflict do nothing;
insert into fx values ('admin', '21a00000-0000-4000-8000-0000000000ad');
insert into catalog.sources (code, name, authorization_status, trust_tier, verified_at, license)
values ('SINT-G1', 'Fonte sintetica G1', 'authorized', 3, current_date, 'Uso di prova (fixture sintetica)'),
       ('SINT-G2', 'Fonte sintetica G2', 'authorized', 3, current_date, 'Uso di prova (fixture sintetica)');

do $$
declare v_run uuid;
begin
  insert into cur values
    ('GA1', pg_temp.pl('GA1', 'Cantina G Alfa',  'Vino G Alfa',  2016, 750, 13.5)),
    ('GB1', pg_temp.pl('GB1', 'Cantina G Beta',  'Vino G Beta',  2016, 750, 12.0)),
    ('GC1', pg_temp.pl('GC1', 'Cantina G Gamma', 'Vino G Gamma', 2016, 750, 13.0)),
    ('GE1', pg_temp.pl('GE1', 'Cantina G Epsilon', 'Vino G Epsilon', 2016, 750, 12.5)),
    ('GF1', pg_temp.pl('GF1', 'Cantina G Zeta',  'Vino G Zeta',  2016, 750, 13.0)),
    ('GH1', pg_temp.pl('GH1', 'Cantina G Eta',   'Vino G Eta',   2016, 750, 12.8)),
    ('GN1', pg_temp.pl('GN1', 'Cantina G Omonima', 'Vino G Omonimo', 2016, 750, 11.5));
  v_run := (catalog.begin_import_run('SINT-G1', repeat('1', 64), 'sint-g1-1.snapshot', 7, 'wi021a') ->> 'run_id')::uuid;
  perform catalog.stage_source_records(v_run, (select jsonb_agg(pg_temp.srow(ext, payload) order by ext) from cur));
  perform catalog.finish_import_run(v_run, 7, '{"test":true,"data_rows":7}');
  perform catalog.source_rule_register('SINT-G1', 'v1', 'regola sintetica di prova', 'wi021a');
  perform catalog.source_rule_approve('SINT-G1', 'v1', 'wi021a');
  perform pg_temp.gen();
end $$;

-- il curatore decide ogni identità (identificazione CERTA: nasce l'identificativo del record), tranne GN1 (resta non decisa)
do $$
declare r text := '';
begin
  r := r || pg_temp.decidi('GA1', 'crea') || pg_temp.decidi('GB1', 'crea') || pg_temp.decidi('GC1', 'crea') || pg_temp.decidi('GE1', 'crea')
         || pg_temp.decidi('GF1', 'crea') || pg_temp.decidi('GH1', 'crea');
  perform pg_temp.rec(1, 'fixture — sei vini decisi dal curatore, il settimo (GN1) resta non deciso',
    (length(r) - length(replace(r, 'OK:', ''))) / 3 = 6 and (select count(*) from catalog.wines) = 6
    and (select count(*) from catalog.external_identifiers where scheme = 'source_record' and status = 'active') = 6, r);
end $$;

-- vino creato dal curatore a mano (nessuna fonte): serve ai casi «il nome non è identificazione» e «altra fonte indipendente»
do $$
declare v_prod uuid; v_w uuid;
begin
  v_prod := catalog.add_manual_producer('Cantina G Omonima', null, 'wi021a', 'wi021a');
  v_w := catalog.add_manual_wine(v_prod, 'Vino G Omonimo', 'Red', null, null, null, null, null, 'wi021a', 'wi021a');
  perform catalog.add_wine_vintage(v_w, 2016, false, null, null, null, 'registrata dal curatore', 'wi021a');
end $$;

-- ===================================================================================================
-- Baseline
-- ===================================================================================================
create temp table cl (k text primary key, id bigint not null) on commit drop;
do $$
declare
  c_a bigint; c_b bigint; c_c bigint; c_e bigint; c_f bigint; c_h bigint; c_x bigint;
begin
  c_a := pg_temp.claim('SINT-G1', 'GA1', 'Vino G Alfa', 2016, 13.5);
  c_b := pg_temp.claim('SINT-G1', 'GB1', 'Vino G Beta', 2016, 12.0);
  c_c := pg_temp.claim('SINT-G1', 'GC1', 'Vino G Gamma', 2016, 13.0);
  c_e := pg_temp.claim('SINT-G1', 'GE1', 'Vino G Epsilon', 2016, 12.5);
  c_f := pg_temp.claim('SINT-G1', 'GF1', 'Vino G Zeta', 2016, 13.0);
  c_h := pg_temp.claim('SINT-G1', 'GH1', 'Vino G Eta', 2016, 12.8);
  insert into cl values ('a', c_a), ('b', c_b), ('c', c_c), ('e', c_e), ('f', c_f), ('h', c_h);
  perform pg_temp.rec(2, 'baseline — sei gradazioni accettate, tutte leggibili dalla scheda del vino',
    pg_temp.scheda('Vino G Alfa', 2016) = '13.5' and pg_temp.scheda('Vino G Beta', 2016) = '12.0' and pg_temp.scheda('Vino G Gamma', 2016) = '13.0'
    and pg_temp.scheda('Vino G Epsilon', 2016) = '12.5' and pg_temp.scheda('Vino G Zeta', 2016) = '13.0' and pg_temp.scheda('Vino G Eta', 2016) = '12.8',
    pg_temp.scheda('Vino G Alfa', 2016) || '/' || pg_temp.scheda('Vino G Beta', 2016));
end $$;

-- ===================================================================================================
-- Il produttore corregge il valore (GA1: 13.5 → 14.0)
-- ===================================================================================================
do $$
declare c_a bigint := (select id from cl where k = 'a'); c_x bigint; before_n integer; after_n integer; adm text;
begin
  -- una proposta concorrente sullo stesso soggetto, per leggere «accettata» (ricerca) e «valore attuale» (coda del pannello)
  c_x := pg_temp.claim('SINT-G1', 'GA1', 'Vino G Alfa', 2016, 13.9, null);
  insert into cl values ('x', c_x);
  select count(*) into before_n from catalog.attribute_claims where attribute_key = 'alcohol_pct';
  perform pg_temp.rec(3, 'prima della correzione — contesto di ricerca e coda del pannello vedono il valore accettato 13.5',
    pg_temp.ctx(c_x) = '13.5' and pg_temp.coda(c_x) = '13.5', pg_temp.ctx(c_x) || '/' || pg_temp.coda(c_x));
  perform pg_temp.revise(jsonb_build_object('GA1', pg_temp.pl('GA1', 'Cantina G Alfa', 'Vino G Alfa', 2016, 750, 14.0)));
  select count(*) into after_n from catalog.attribute_claims where attribute_key = 'alcohol_pct';
  perform pg_temp.rec(4, 'valore corretto dal produttore — la scheda NON mostra più 13.5 (RED prima della migration: restava leggibile)',
    pg_temp.scheda('Vino G Alfa', 2016) = '', pg_temp.scheda('Vino G Alfa', 2016));
  perform pg_temp.rec(5, 'valore corretto — il contesto di ricerca non offre più 13.5 come «accettata» (RED prima della migration)',
    pg_temp.ctx(c_x) = '', pg_temp.ctx(c_x));
  perform pg_temp.rec(6, 'valore corretto — la coda del pannello non lo indica più come «valore attuale» (RED prima della migration)',
    pg_temp.coda(c_x) = '', pg_temp.coda(c_x));
  adm := pg_temp.admin(format('select (select a ->> ''corrente'' from jsonb_array_elements(public.catalogo_admin_vino(%L) -> ''attributi'') a where (a ->> ''id'')::bigint = %s)', pg_temp.wid('Vino G Alfa'), c_a));
  perform pg_temp.rec(7, 'valore corretto — la scheda amministrativa lo dichiara non corrente ma conserva lo stato storico «accepted» e la riga',
    adm = 'OK:false' and pg_temp.st(c_a) = 'accepted' and before_n = after_n, adm || '/' || pg_temp.st(c_a));
  -- il valore nuovo, accettato dal curatore, sostituisce il vecchio (storico: superseded) e si legge
  perform pg_temp.cura(format('select catalog.review_attribute_claim(%s, ''accepted_replacing'', ''wi021a'')::text', pg_temp.claim('SINT-G1', 'GA1', 'Vino G Alfa', 2016, 14.0, null)));
  perform pg_temp.rec(8, 'valore nuovo accettato — si legge 14.0, il vecchio resta nello storico come «superseded»',
    pg_temp.scheda('Vino G Alfa', 2016) = '14.0' and pg_temp.st(c_a) = 'superseded', pg_temp.scheda('Vino G Alfa', 2016) || '/' || pg_temp.st(c_a));
end $$;

-- ===================================================================================================
-- Record ritirato, gradazione non più dichiarata, codice riga riusato per un altro vino
-- ===================================================================================================
do $$
begin
  perform pg_temp.revise(jsonb_build_object('GB1', 'null'::jsonb));
  perform pg_temp.rec(9, 'record ritirato dalla fonte — la gradazione non si legge (storico conservato)',
    pg_temp.scheda('Vino G Beta', 2016) = '' and pg_temp.st((select id from cl where k = 'b')) = 'accepted', pg_temp.scheda('Vino G Beta', 2016));
  perform pg_temp.revise(jsonb_build_object('GC1', pg_temp.pl('GC1', 'Cantina G Gamma', 'Vino G Gamma', 2016, 750, null)));
  perform pg_temp.rec(10, 'il record non dichiara più alcuna gradazione — non si legge (RED prima della migration)',
    pg_temp.scheda('Vino G Gamma', 2016) = '' and pg_temp.st((select id from cl where k = 'c')) = 'accepted', pg_temp.scheda('Vino G Gamma', 2016));
  perform pg_temp.revise(jsonb_build_object('GE1', pg_temp.pl('GE1', 'Cantina G Epsilon', 'Altro Vino G', 2016, 750, 12.5)));
  perform pg_temp.rec(11, 'codice riga riusato per un altro vino (stesso valore, nome diverso) — non sostiene più il vino di prima (già coperto dal sostegno dell''annata: non-regressione)',
    pg_temp.scheda('Vino G Epsilon', 2016) = '', pg_temp.scheda('Vino G Epsilon', 2016));
end $$;

-- ===================================================================================================
-- Valori discordanti fra formati della stessa annata
-- ===================================================================================================
do $$
declare w_ok boolean;
begin
  perform pg_temp.rec(12, 'formati — prima del secondo formato la gradazione 13.0 si legge', pg_temp.scheda('Vino G Zeta', 2016) = '13.0', pg_temp.scheda('Vino G Zeta', 2016));
  perform pg_temp.revise(jsonb_build_object('GF2', pg_temp.pl('GF2', 'Cantina G Zeta', 'Vino G Zeta', 2016, 1500, 14.5)));
  perform pg_temp.gen();
  -- finché il secondo record non è DECISO il curatore non lo ha identificato: nessun conflitto presunto per il solo nome
  perform pg_temp.rec(13, 'secondo formato non ancora deciso — nessun conflitto presunto dal solo nome: 13.0 resta leggibile', pg_temp.scheda('Vino G Zeta', 2016) = '13.0', pg_temp.scheda('Vino G Zeta', 2016));
  perform pg_temp.decidi('GF2', 'collega', 'Vino G Zeta');
  perform pg_temp.rec(14, 'secondo formato deciso con valore discorde — nessun valore si legge, la fonte va interpellata (RED prima della migration)',
    pg_temp.scheda('Vino G Zeta', 2016) = '', pg_temp.scheda('Vino G Zeta', 2016));
  perform pg_temp.revise(jsonb_build_object('GF2', 'null'::jsonb));
  perform pg_temp.rec(15, 'secondo formato ritirato — il valore 13.0 torna leggibile', pg_temp.scheda('Vino G Zeta', 2016) = '13.0', pg_temp.scheda('Vino G Zeta', 2016));
  perform pg_temp.revise(jsonb_build_object('GF2', pg_temp.pl('GF2', 'Cantina G Zeta', 'Vino G Zeta', 2016, 1500, 13.0)));
  perform pg_temp.rec(16, 'secondo formato con lo stesso valore — nessun conflitto: 13.0 resta leggibile', pg_temp.scheda('Vino G Zeta', 2016) = '13.0', pg_temp.scheda('Vino G Zeta', 2016));
end $$;

-- ===================================================================================================
-- Il nome non sostituisce l'identificazione certa; altre fonti e inserimenti del curatore restano
-- ===================================================================================================
do $$
declare c_n bigint; c_m bigint; c_g2 bigint; v_w uuid := pg_temp.wid('Vino G Omonimo'); r text;
begin
  -- una rivendicazione legata a un record NON deciso (GN1) con lo stesso nome del vino del curatore: il nome non basta
  c_n := pg_temp.claim('SINT-G1', 'GN1', 'Vino G Omonimo', 2016, 11.5);
  perform pg_temp.rec(17, 'record non deciso con lo stesso nome del vino — la sua gradazione NON si legge (il nome non è identificazione)',
    pg_temp.st(c_n) = 'accepted' and pg_temp.scheda('Vino G Omonimo', 2016) = '', pg_temp.scheda('Vino G Omonimo', 2016));
  -- inserimento del curatore (nessun record di fonte): resta leggibile qualunque cosa faccia la fonte
  c_m := pg_temp.claim('VINEA-CURATORE', 'X', 'Vino G Omonimo', 2016, 12.2);
  perform pg_temp.rec(18, 'gradazione inserita dal curatore (nessun record di fonte) — leggibile',
    pg_temp.scheda('Vino G Omonimo', 2016) = '12.2' and pg_temp.st(c_n) = 'superseded', pg_temp.scheda('Vino G Omonimo', 2016) || '/' || pg_temp.st(c_n));
end $$;

-- un'altra fonte autorizzata (G2) con un proprio record DECISO sullo stesso vino e annata: il curatore ne accetta il valore al posto di quello di G1
do $$
declare v_run uuid; c_g2 bigint; r text; c_h bigint := (select id from cl where k = 'h');
begin
  v_run := (catalog.begin_import_run('SINT-G2', repeat('2', 64), 'sint-g2-1.snapshot', 1, 'wi021a') ->> 'run_id')::uuid;
  perform catalog.stage_source_records(v_run, jsonb_build_array(pg_temp.srow('HA1', pg_temp.pl('HA1', 'Cantina G Eta', 'Vino G Eta', 2016, 750, 12.1, 'SINT-G2'))));
  perform catalog.finish_import_run(v_run, 1, '{"test":true,"data_rows":1}');
  perform catalog.source_rule_register('SINT-G2', 'v1', 'regola sintetica di prova', 'wi021a');
  perform catalog.source_rule_approve('SINT-G2', 'v1', 'wi021a');
  -- il record della seconda fonte descrive lo stesso vino: il curatore lo lega con la porta dell'identità multifonte (identificazione certa)
  r := catalog.source_wine_resolve('SINT-G2', 'HA1', 'link', p_wine_id => pg_temp.wid('Vino G Eta'), p_note => 'wi021a', p_actor => 'wi021a') ->> 'state';
  c_g2 := pg_temp.claim('SINT-G2', 'HA1', 'Vino G Eta', 2016, 12.1, 'accepted_replacing');
  perform pg_temp.rec(19, 'altra fonte indipendente — il valore di G2 (record deciso) sostituisce quello di G1; si legge 12.1 e il valore di G1 resta nello storico',
    r in ('linked', 'already_linked') and pg_temp.scheda('Vino G Eta', 2016) = '12.1' and pg_temp.st(c_h) = 'superseded', r || '/' || pg_temp.scheda('Vino G Eta', 2016) || '/' || pg_temp.st(c_h));
  -- G1 cambia valore e poi ritira il record: il valore di G2 non ne risente
  perform pg_temp.revise(jsonb_build_object('GH1', pg_temp.pl('GH1', 'Cantina G Eta', 'Vino G Eta', 2016, 750, 13.3)));
  perform pg_temp.rec(20, 'la fonte G1 cambia valore — la gradazione sostenuta da G2 resta leggibile (altra fonte indipendente ancora autorizzata)',
    pg_temp.scheda('Vino G Eta', 2016) = '12.1', pg_temp.scheda('Vino G Eta', 2016));
  -- G2 ritira il suo record: nessun valore
  v_run := (catalog.begin_import_run('SINT-G2', repeat('3', 64), 'sint-g2-2.snapshot', 1, 'wi021a') ->> 'run_id')::uuid;
  perform catalog.stage_source_records(v_run, jsonb_build_array(pg_temp.srow('HA2', pg_temp.pl('HA2', 'Cantina G Altra', 'Altro Vino G2', 2016, 750, 12.1, 'SINT-G2'))));
  perform catalog.finish_import_run(v_run, 1, '{"test":true,"data_rows":1,"allow_mass_removal":true}');
  perform pg_temp.rec(21, 'G2 ritira il suo record — nessuna gradazione si legge più per quel vino (G1 ha un valore diverso e non accettato)',
    pg_temp.scheda('Vino G Eta', 2016) = '', pg_temp.scheda('Vino G Eta', 2016));
end $$;

-- ===================================================================================================
-- Fonte non più autorizzata, privilegi, impronta, prestazioni
-- ===================================================================================================
do $$
begin
  update catalog.sources set authorization_status = 'restricted' where code = 'SINT-G1';
  perform pg_temp.rec(26, 'fonte non più autorizzata — nessuna gradazione della fonte si legge', pg_temp.scheda('Vino G Alfa', 2016) = '', pg_temp.scheda('Vino G Alfa', 2016));
  update catalog.sources set authorization_status = 'authorized' where code = 'SINT-G1';
  perform pg_temp.rec(27, 'fonte di nuovo autorizzata — la gradazione sostenuta (14.0) torna leggibile', pg_temp.scheda('Vino G Alfa', 2016) = '14.0', pg_temp.scheda('Vino G Alfa', 2016));
end $$;

select pg_temp.rec(22, 'privilegi — nessuna delle tre funzioni di sostegno è eseguibile da PUBLIC, anon, authenticated, service_role o caricatore; il curatore esegue solo le due letture booleane',
  not exists (select 1 from unnest(array['anon', 'authenticated', 'service_role', 'catalog_loader']) r,
                   unnest(array['catalog.source_record_identifies_wine(bigint,uuid)', 'catalog.source_alcohol_record_supports(bigint,uuid,numeric)',
                                'catalog.source_alcohol_claim_live(bigint)']) f
               where has_function_privilege(r, f::regprocedure, 'EXECUTE'))
  and not has_function_privilege('catalog_curator', 'catalog.source_record_identifies_wine(bigint,uuid)'::regprocedure, 'EXECUTE')
  and has_function_privilege('catalog_curator', 'catalog.source_alcohol_record_supports(bigint,uuid,numeric)'::regprocedure, 'EXECUTE')
  and has_function_privilege('catalog_curator', 'catalog.source_alcohol_claim_live(bigint)'::regprocedure, 'EXECUTE')
  and not exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                   where p.oid in ('catalog.source_record_identifies_wine(bigint,uuid)'::regprocedure, 'catalog.source_alcohol_record_supports(bigint,uuid,numeric)'::regprocedure,
                                   'catalog.source_alcohol_claim_live(bigint)'::regprocedure) and a.grantee = 0),
  'ok');
select pg_temp.rec(23, 'audit di superficie — nessuna funzione dello schema catalog viola le regole (una interna, due letture del curatore SECURITY DEFINER, search_path vuoto)',
  (select count(*) from catalog.surface_audit() where not ok) = 0
  and (select count(*) from catalog.surface_audit() where fn like '%source_record_identifies_wine%' and kind = 'internal') = 1
  and (select count(*) from catalog.surface_audit() where (fn like '%source_alcohol_claim_live%' or fn like '%source_alcohol_record_supports%') and kind = 'curator_report') = 2,
  coalesce((select string_agg(fn || ':' || why, '; ') from catalog.surface_audit() where not ok), 'ok'));
select pg_temp.rec(24, 'impronta della promozione LWIN e impronta delle viste invariate (64e03852…, b352be42…)',
  catalog.promotion_logic_fingerprint('lwin-conservative-v1') = '64e038526a78f44070a54498fd0ff607'
  and catalog.promotion_view_digest() = 'b352be426a3a32762fb7fa5140b7ee88', 'ok');

-- prestazioni: il controllo usa gli indici esistenti anche con una fonte di 3.000 record legati a vini (nessuna scansione dell'intera fonte)
do $$
declare t0 timestamptz; ms numeric; n integer; c_a bigint := (select id from cl where k = 'f'); v_w uuid := pg_temp.wid('Vino G Zeta'); ok boolean;
begin
  insert into catalog.source_records (source_id, external_id, status, scope, country, payload, raw, content_hash, first_seen_run, changed_in_run)
  select (select id from catalog.sources where code = 'SINT-G1'), 'PF' || g, 'active', 'wine', 'Italy',
         pg_temp.pl('PF' || g, 'Cantina PF ' || g, 'Vino PF ' || g, 2016, 750, 13.0), '{}'::jsonb, pg_temp.h('PF' || g),
         (select r.id from catalog.import_runs r where r.status = 'succeeded' limit 1), (select r.id from catalog.import_runs r where r.status = 'succeeded' limit 1)
    from generate_series(1, 3000) g;
  analyze catalog.source_records;
  t0 := clock_timestamp();
  for n in 1..20 loop ok := catalog.source_alcohol_claim_live(c_a); end loop;
  ms := extract(milliseconds from clock_timestamp() - t0) / 20;
  perform pg_temp.rec(25, 'prestazioni — controllo di sostegno su una fonte di 3.000 record: meno di 50 ms per rivendicazione',
    ms < 50 and ok, round(ms, 2)::text || ' ms');
end $$;

select id, descrizione, passed, detail from esiti order by id;

rollback;
