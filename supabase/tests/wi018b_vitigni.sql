-- WI-EXECUTION-18 [B] (griglia wi018b): vitigni sul modello delle rivendicazioni.
--
-- Provato: contratto di fonte (`grapes_scope`: solo la composizione del vino diventa una rivendicazione, mai il disciplinare, mai senza
-- scopo, mai una composizione non valida) · la composizione nasce PROPOSTA dalla decisione del curatore, sul vino oppure sull'annata
-- dichiarata · sinonimi, miscele con più vitigni, percentuale solo se documentata (mai dedotta) · nessuna ricerca prima dell'approvazione ·
-- ricerca per vitigno (nome canonico, sinonimo, nome non nel dizionario) · nessuna deduzione dal nome del vino · scheda/contesto con
-- livello (vino/annata), percentuale, fonte e licenza · ritiro del record e revoca della fonte tolgono la composizione dalla lettura ·
-- validazione della porta generica · input ostili · firma unica e privilegi · impronta della promozione LWIN invariata.
-- Dati SINTETICI. SOLO stack Supabase locale/effimero. Tutto chiuso da ROLLBACK. Output: `id, descrizione, passed, detail`.

begin;

\set ON_ERROR_STOP on

do $$
begin
  if exists (select 1 from auth.users where email is null or email not like '%.test') then
    raise exception 'Guard wi018b: il database contiene utenti reali, griglia rifiutata.';
  end if;
  if (select count(*) from catalog.wines) <> 0 or exists (select 1 from catalog.contributions where status = 'aperta') then
    raise exception 'Guard wi018b: il catalogo canonico o la coda delle proposte non e vuoto, griglia rifiutata.';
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

-- payload con composizione dei vitigni
create function pg_temp.plg(p_ext text, p_prod text, p_wine text, p_year integer, p_grapes jsonb, p_scope text) returns jsonb language sql as $f$
  select jsonb_set(jsonb_set(pg_temp.pl(p_ext, p_prod, p_wine, null, p_year, 750), '{grapes}', p_grapes), '{grapes_scope}', to_jsonb(p_scope)) $f$;
-- ricerca per vitigno come utente autenticato: i nomi dei vini che rispondono
-- ricerca come utente autenticato con argomenti con nome: i nomi dei vini che rispondono (il limite di 30 ricerche al minuto si azzera a ogni chiamata)
create function pg_temp.cercax(p_args text) returns text language plpgsql as $f$
begin
  delete from private.rate_limit_buckets where scope = 'ricerca-caratteristiche';
  return regexp_replace(pg_temp.come('authenticated', pg_temp.f('admin')::uuid,
    format('select coalesce(string_agg(r.nome, '','' order by r.nome), '''') from public.vini_canonici_per_caratteristiche(%s) r', p_args)), '^OK:', '');
end $f$;
create function pg_temp.cercav(p_vitigno text) returns text language sql as $f$
  select pg_temp.cercax(format('p_vitigno => %L, p_limite => 20', p_vitigno)) $f$;
create function pg_temp.viti(p_vino text) returns jsonb language sql as $f$
  select private.vino_canonico_documentazione(w.id, null) -> 'vitigni' from catalog.wines w where w.name = p_vino $f$;
create function pg_temp.claims(p_vino text, p_key text, p_status text default null) returns text language sql as $f$
  select coalesce(string_agg(c.status || ':' || (c.vintage_id is not null)::text, ',' order by c.id), 'nessuna')
    from catalog.attribute_claims c left join catalog.wine_vintages v on v.id = c.vintage_id join catalog.wines w on w.id = coalesce(c.wine_id, v.wine_id)
   where w.name = p_vino and c.attribute_key = p_key and (p_status is null or c.status = p_status) $f$;

-- ===================================================================================================
-- Fixture
-- ===================================================================================================
insert into auth.users (id, instance_id, aud, role, email, created_at)
values ('18a00000-0000-4000-8000-0000000000ad', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'admin@wi018b.test', now() - interval '60 days');
insert into public.user_roles (user_id, role) values ('18a00000-0000-4000-8000-0000000000ad', 'admin') on conflict do nothing;
insert into fx values ('admin', '18a00000-0000-4000-8000-0000000000ad');
insert into catalog.sources (code, name, authorization_status, trust_tier, license, attribution_text) values ('SINT-R', 'Fonte sintetica R', 'authorized', 3, 'CC-BY-4.0 sintetica', 'Dati sintetici di prova');

do $$
declare v_run uuid;
begin
  insert into cur values
    ('G0', pg_temp.pl('G0', 'Cantina G Zero', 'Vino G Zero', null, 2000, 750)),
    ('G1', pg_temp.plg('G1', 'Cantina G Uno', 'Vino G Uno', null, '[{"name":"Spanna"}]'::jsonb, 'wine_composition')),
    ('G2', pg_temp.plg('G2', 'Cantina G Due', 'Vino G Due', 2016, '[{"name":"Sangiovese","percent":80},{"name":"Canaiolo","percent":20}]'::jsonb, 'wine_composition')),
    ('G3', pg_temp.plg('G3', 'Cantina G Tre', 'Vino G Tre', null, '[{"name":"Shiraz","percent":100}]'::jsonb, 'wine_composition')),
    ('G4', pg_temp.plg('G4', 'Cantina G Quattro', 'Vino G Quattro', null, '[{"name":"Nebbiolo","percent":85}]'::jsonb, 'denomination_disciplinary')),
    ('G5', jsonb_set(pg_temp.pl('G5', 'Cantina G Cinque', 'Vino G Cinque', null, null, 750), '{grapes}', '[{"name":"Nebbiolo"}]'::jsonb)),
    ('G6', pg_temp.plg('G6', 'Cantina G Sei', 'Vino G Sei', null, '[{"name":"Merlot","percent":70},{"name":"Syrah","percent":60}]'::jsonb, 'wine_composition')),
    ('G7', pg_temp.pl('G7', 'Cantina G Sette', 'Vino Nebbiolo Sette', null, null, 750)),
    ('G8', pg_temp.plg('G8', 'Cantina G Otto', 'Vino G Otto', null, '[{"name":"Barbera"}]'::jsonb, 'wine_composition')),
    ('G9', pg_temp.plg('G9', 'Cantina G Nove', 'Vino G Nove', null, '[{"name":"Merlot","percent":70},{"name":"Cabernet Franc"}]'::jsonb, 'wine_composition'));
  insert into orig select * from cur;
  v_run := (catalog.begin_import_run('SINT-R', repeat('1', 64), 'sint-r-1.snapshot', 10, 'wi018b') ->> 'run_id')::uuid;
  perform catalog.stage_source_records(v_run, (select jsonb_agg(pg_temp.srow(ext, payload) order by ext) from cur));
  perform catalog.finish_import_run(v_run, 10, '{"test":true,"data_rows":10}');
  perform catalog.source_rule_register('SINT-R', 'v1', 'regola sintetica di prova', 'wi018b');
  perform catalog.source_rule_approve('SINT-R', 'v1', 'wi018b');
  perform catalog.source_proposals_generate('SINT-R', 100, 0, 'wi018b');
end $$;
update catalog.public_projection_settings set enabled = true;

-- ===================================================================================================
-- 1. Contratto: solo la composizione del vino, valida, con scopo, finisce negli attributi dell'evidenza
-- ===================================================================================================
select pg_temp.rec(1, 'attributi dell''evidenza: composizione SOLO per G1, G2, G3, G8, G9; mai per il disciplinare (G4), senza scopo (G5), con somma > 100 (G6) o dal nome (G7)',
  (select count(*) from catalog.source_proposal_evidence e where e.attributes ? 'grapes') = 5
  and not exists (select 1 from catalog.source_proposal_evidence e where e.external_id in ('G4', 'G5', 'G6', 'G7') and e.attributes ? 'grapes')
  and (select e.attributes -> 'grapes' from catalog.source_proposal_evidence e where e.external_id = 'G2') = '[{"name":"Sangiovese","percent":80},{"name":"Canaiolo","percent":20}]'::jsonb,
  (select string_agg(e.external_id, ',' order by e.external_id) from catalog.source_proposal_evidence e where e.attributes ? 'grapes'));

-- ===================================================================================================
-- 2. Decisione del curatore: la composizione nasce PROPOSTA, sul vino o sull'annata dichiarata; non è ancora cercabile
-- ===================================================================================================
do $$
declare v_x text; v_r text := '';
begin
  for v_x in select unnest(array['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7', 'G8', 'G9']) loop
    v_r := v_r || left(pg_temp.admin(format('select public.catalogo_admin_proposta_decidi(%s, ''crea'', ''{}'', ''G verificato'')', pg_temp.cidl(v_x))), 3);
  end loop;
  perform catalog.set_native_publication(w.id, true, null, 'wi018b') from catalog.wines w where w.name like 'Vino G %' or w.name like 'Vino Nebbiolo%';
  insert into fx values ('dec', v_r);
end $$;
select pg_temp.rec(2, 'decisioni approvate: G1/G3/G8/G9 → composizione PROPOSTA sul vino; G2 (annata 2016 dichiarata) → sull''annata; G4/G5/G6/G7 → nessuna composizione',
  pg_temp.f('dec') = 'OK:OK:OK:OK:OK:OK:OK:OK:OK:'
  and pg_temp.claims('Vino G Uno', 'grapes') = 'proposed:false' and pg_temp.claims('Vino G Tre', 'grapes') = 'proposed:false'
  and pg_temp.claims('Vino G Otto', 'grapes') = 'proposed:false' and pg_temp.claims('Vino G Nove', 'grapes') = 'proposed:false'
  and pg_temp.claims('Vino G Due', 'grapes') = 'nessuna' and pg_temp.claims('Vino G Due', 'grapes_vintage') = 'proposed:true'
  and pg_temp.claims('Vino G Quattro', 'grapes') = 'nessuna' and pg_temp.claims('Vino G Cinque', 'grapes') = 'nessuna'
  and pg_temp.claims('Vino G Sei', 'grapes') = 'nessuna' and pg_temp.claims('Vino Nebbiolo Sette', 'grapes') = 'nessuna',
  pg_temp.f('dec') || ' ' || pg_temp.claims('Vino G Uno', 'grapes') || ' ' || pg_temp.claims('Vino G Due', 'grapes_vintage'));
select pg_temp.rec(3, 'finché la composizione è solo proposta nessuna ricerca per vitigno risponde e la scheda non la mostra',
  pg_temp.cercav('nebbiolo') = '' and pg_temp.cercav('sangiovese') = '' and pg_temp.cercav('syrah') = ''
  and pg_temp.viti('Vino G Uno') = '[]'::jsonb,
  pg_temp.cercav('nebbiolo') || '/' || coalesce(pg_temp.viti('Vino G Uno')::text, 'null'));

-- ===================================================================================================
-- 4. Approvazione dal curatore (porta amministrativa): ricerca per nome canonico, sinonimo e nome fuori dizionario
-- ===================================================================================================
do $$
declare v_id bigint; v_r text := '';
begin
  for v_id in select c.id from catalog.attribute_claims c where c.attribute_key in ('grapes', 'grapes_vintage') and c.status = 'proposed' order by c.id loop
    v_r := v_r || left(pg_temp.admin(format('select public.catalogo_admin_azione(''attributo_decidi'', jsonb_build_object(''id'', %s, ''decisione'', ''accepted''), ''verificato'')::text', v_id)), 3);
  end loop;
  insert into fx values ('acc', v_r);
end $$;
select pg_temp.rec(4, 'cinque composizioni approvate dal curatore; «Spanna» e «Chiavennasca» trovano G1 (Nebbiolo), «nebbiolo» NON trova G4 (disciplinare), G5 (senza scopo) né G7 (nome)',
  pg_temp.f('acc') = 'OK:OK:OK:OK:OK:'
  and pg_temp.cercav('nebbiolo') = 'Vino G Uno' and pg_temp.cercav('Spanna') = 'Vino G Uno' and pg_temp.cercav('chiavennasca') = 'Vino G Uno',
  pg_temp.f('acc') || ' ' || pg_temp.cercav('nebbiolo'));
select pg_temp.rec(5, 'sinonimi e miscele: «syrah» trova G3 (dichiarato Shiraz); «sangiovese» e «canaiolo» (fuori dizionario, stesso testo) trovano G2 sull''annata; «merlot» trova G9; vitigno inesistente = nessuna riga',
  pg_temp.cercav('syrah') = 'Vino G Tre' and pg_temp.cercav('Shiraz') = 'Vino G Tre'
  and pg_temp.cercav('sangiovese') = 'Vino G Due' and pg_temp.cercav('canaiolo') = 'Vino G Due'
  and pg_temp.cercav('merlot') = 'Vino G Nove' and pg_temp.cercav('vitigno-che-non-esiste') = '',
  pg_temp.cercav('syrah') || '/' || pg_temp.cercav('sangiovese') || '/' || pg_temp.cercav('canaiolo') || '/' || pg_temp.cercav('merlot'));

-- ===================================================================================================
-- 6. Scheda e contesto: livello, percentuale solo se documentata, fonte e licenza
-- ===================================================================================================
select pg_temp.rec(6, 'G1 (nessuna percentuale dichiarata): percentuale NULL, vitigno canonico Nebbiolo, dichiarato «Spanna», livello vino, fonte e licenza; G9: solo la percentuale documentata (Merlot 70, Cabernet Franc senza)',
  (pg_temp.viti('Vino G Uno') -> 0 ->> 'livello') = 'vino'
  and (pg_temp.viti('Vino G Uno') -> 0 -> 'vitigni' -> 0 ->> 'vitigno') = 'Nebbiolo' and (pg_temp.viti('Vino G Uno') -> 0 -> 'vitigni' -> 0 ->> 'dichiarato') = 'Spanna'
  and (pg_temp.viti('Vino G Uno') -> 0 -> 'vitigni' -> 0 -> 'percentuale') = 'null'::jsonb
  and (pg_temp.viti('Vino G Uno') -> 0 ->> 'fonte') = 'Fonte sintetica R' and (pg_temp.viti('Vino G Uno') -> 0 ->> 'licenza') = 'CC-BY-4.0 sintetica'
  and (pg_temp.viti('Vino G Nove') -> 0 -> 'vitigni' -> 0 -> 'percentuale') = '70'::jsonb
  and (pg_temp.viti('Vino G Nove') -> 0 -> 'vitigni' -> 1 -> 'percentuale') = 'null'::jsonb
  and (pg_temp.viti('Vino G Nove') -> 0 -> 'vitigni' -> 1 ->> 'vitigno') = 'Cabernet Franc',
  pg_temp.viti('Vino G Uno')::text || ' ' || pg_temp.viti('Vino G Nove')::text);
select pg_temp.rec(7, 'G2: composizione a livello annata (2016): Sangiovese 80, Canaiolo 20 (non nel dizionario: vitigno canonico NULL, dichiarato conservato)',
  (pg_temp.viti('Vino G Due') -> 0 ->> 'livello') = 'annata' and (pg_temp.viti('Vino G Due') -> 0 ->> 'anno') = '2016'
  and (pg_temp.viti('Vino G Due') -> 0 -> 'vitigni' -> 0 ->> 'vitigno') = 'Sangiovese' and (pg_temp.viti('Vino G Due') -> 0 -> 'vitigni' -> 1 ->> 'dichiarato') = 'Canaiolo'
  and (pg_temp.viti('Vino G Due') -> 0 -> 'vitigni' -> 1 -> 'vitigno') = 'null'::jsonb,
  pg_temp.viti('Vino G Due')::text);

-- ===================================================================================================
-- 8. Validazione della porta generica (curatore) e input ostili
-- ===================================================================================================
do $$
declare v_w uuid; v_r1 text; v_r2 text; v_r3 text; v_r4 text; v_r5 text; v_r6 text; v_r7 text;
begin
  select w.id into v_w from catalog.wines w where w.name = 'Vino G Otto';
  v_r1 := pg_temp.admin(format('select public.catalogo_admin_azione(''attributo_proponi'', jsonb_build_object(''attributo'', ''grapes'', ''soggetto'', ''wine'', ''soggetto_id'', %L, ''valore'', ''[{"name":"Merlot","percent":150}]''::jsonb), ''prova'')::text', v_w));
  v_r2 := pg_temp.admin(format('select public.catalogo_admin_azione(''attributo_proponi'', jsonb_build_object(''attributo'', ''grapes'', ''soggetto'', ''wine'', ''soggetto_id'', %L, ''valore'', ''[{"name":"Merlot","percent":60},{"name":"Syrah","percent":50}]''::jsonb), ''prova'')::text', v_w));
  v_r3 := pg_temp.admin(format('select public.catalogo_admin_azione(''attributo_proponi'', jsonb_build_object(''attributo'', ''grapes'', ''soggetto'', ''wine'', ''soggetto_id'', %L, ''valore'', ''[{"name":"Syrah"},{"name":"Shiraz"}]''::jsonb), ''prova'')::text', v_w));
  v_r4 := pg_temp.admin(format('select public.catalogo_admin_azione(''attributo_proponi'', jsonb_build_object(''attributo'', ''grapes'', ''soggetto'', ''wine'', ''soggetto_id'', %L, ''valore'', ''[{"name":"Merlot","variety_code":"X1"}]''::jsonb), ''prova'')::text', v_w));
  v_r5 := pg_temp.admin(format('select public.catalogo_admin_azione(''attributo_proponi'', jsonb_build_object(''attributo'', ''grapes'', ''soggetto'', ''wine'', ''soggetto_id'', %L, ''valore'', ''"Merlot"''::jsonb), ''prova'')::text', v_w));
  v_r6 := pg_temp.admin(format('select public.catalogo_admin_azione(''attributo_proponi'', jsonb_build_object(''attributo'', ''grapes'', ''soggetto'', ''wine'', ''soggetto_id'', %L, ''valore'', ''[]''::jsonb), ''prova'')::text', v_w));
  v_r7 := pg_temp.admin(format('select public.catalogo_admin_azione(''attributo_proponi'', jsonb_build_object(''attributo'', ''grapes'', ''soggetto'', ''wine'', ''soggetto_id'', %L, ''valore'', ''[{"name":"Merlot","percent":60},{"name":"Syrah"}]''::jsonb), ''prova'')::text', v_w));
  perform pg_temp.rec(8, 'validazione: percentuale 150, somma > 100, vitigno ripetuto (Syrah = Shiraz), campo estraneo, non-lista e lista vuota sono rifiutati (23514); una composizione valida passa',
    v_r1 like '23514:%' and v_r2 like '23514:%' and v_r3 like '23514:%' and v_r4 like '23514:%' and v_r5 like '23514:%' and v_r6 like '23514:%' and v_r7 like 'OK:%',
    left(v_r1, 30) || '|' || left(v_r2, 30) || '|' || left(v_r3, 30) || '|' || left(v_r4, 30) || '|' || left(v_r5, 30) || '|' || left(v_r6, 30) || '|' || left(v_r7, 30));
end $$;
select pg_temp.rec(9, 'input ostili nella ricerca per vitigno (apici, SQL, 280.000 caratteri, «%» e «_»): nessuna riga, nessun errore, nessuna scrittura',
  pg_temp.cercav('x'' or 1=1 --') = '' and pg_temp.cercav(repeat('a', 280000)) = '' and pg_temp.cercav('%') = '' and pg_temp.cercav('_') = ''
  and (select count(*) from catalog.attribute_claims where attribute_key in ('grapes', 'grapes_vintage') and status = 'accepted') = 5,
  pg_temp.cercav('%') || pg_temp.cercav('x'' or 1=1 --'));

-- ===================================================================================================
-- 14–19. Difetti trovati dalla revisione indipendente: forme senza nome, vincolo ignorato, annata e vino, condizioni di vita isolate
-- ===================================================================================================
create function pg_temp.vv(p jsonb) returns text language plpgsql as $f$
begin perform catalog.grapes_validate(p); return 'ok'; exception when others then return sqlstate; end $f$;

select pg_temp.rec(14, 'forme senza nome o ambigue rifiutate (23514): {}, solo percentuale, nome numerico, senza lettere o cifre, percentuale testuale, carattere invisibile; valide: forma storica e miscela',
  pg_temp.vv('[{}]') = '23514' and pg_temp.vv('[{"percent":100}]') = '23514' and pg_temp.vv('[{"name":123}]') = '23514'
  and pg_temp.vv('[{"name":"---"}]') = '23514' and pg_temp.vv('[{"name":"Merlot","percent":"abc"}]') = '23514'
  and pg_temp.vv('[{"name":"Mer\u200blot"}]') = '23514' and pg_temp.vv('["Nebbiolo"]') = 'ok'
  and pg_temp.vv('[{"name":"Merlot","percent":60},{"name":"Syrah"}]') = 'ok',
  pg_temp.vv('[{}]') || pg_temp.vv('[{"percent":100}]') || pg_temp.vv('[{"name":"---"}]'));
select pg_temp.rec(15, 'dal record: tutto o niente — un elemento non oggetto, senza nome o con percentuale testuale annulla l''intera composizione (mai una composizione parziale)',
  catalog.grapes_from_record('{"grapes_scope":"wine_composition","grapes":["Merlot",{"name":"Syrah"}]}') is null
  and catalog.grapes_from_record('{"grapes_scope":"wine_composition","grapes":[{"percent":50},{"name":"Syrah"}]}') is null
  and catalog.grapes_from_record('{"grapes_scope":"wine_composition","grapes":[{"name":"Merlot","percent":"x"}]}') is null
  and catalog.grapes_from_record('{"grapes_scope":"denomination_disciplinary","grapes":[{"name":"Merlot"}]}') is null
  and catalog.grapes_from_record('{"grapes":[{"name":"Merlot"}]}') is null
  and catalog.grapes_from_record('{"grapes_scope":"wine_composition","grapes":[{"name":" Merlot ","percent":null},{"name":"Syrah","percent":30}]}')
      = '[{"name":"Merlot"},{"name":"Syrah","percent":30}]'::jsonb, '');
select pg_temp.rec(16, 'vincolo vitigno mai ignorato: con un altro filtro attivo, «%» e «---» (vuoti dopo la normalizzazione) non danno nessuna riga; senza vitigno lo stesso filtro risponde',
  pg_temp.cercax('p_testo => array[''vino'']') like '%Vino G Uno%'
  and pg_temp.cercax('p_testo => array[''vino''], p_vitigno => ''%''') = '' and pg_temp.cercax('p_testo => array[''vino''], p_vitigno => ''---''') = ''
  and pg_temp.cercax('p_testo => array[''vino''], p_vitigno => ''nebbiolo''') = 'Vino G Uno',
  pg_temp.cercax('p_testo => array[''vino''], p_vitigno => ''%'''));

-- annata: la composizione di annata vale per QUELLA annata (G2 ha 2016; si registra anche il 2017, senza composizione)
insert into catalog.wine_vintages (wine_id, vintage_year, provenance_note) select w.id, 2017, 'annata di prova senza composizione' from catalog.wines w where w.name = 'Vino G Due';
select pg_temp.rec(17, 'vitigno + annata: «sangiovese» con 2016 trova G2, con 2017 (annata registrata senza quella composizione) e con «non millesimato» nessuna riga; G1 (composizione del vino) non ha annate',
  pg_temp.cercax('p_vitigno => ''sangiovese'', p_annata => 2016') = 'Vino G Due'
  and pg_temp.cercax('p_vitigno => ''sangiovese'', p_annata => 2017') = ''
  and pg_temp.cercax('p_vitigno => ''sangiovese'', p_non_millesimato => true') = ''
  and pg_temp.cercax('p_vitigno => ''sangiovese''') = 'Vino G Due'
  and pg_temp.cercax('p_vitigno => ''nebbiolo'', p_annata => 2016') = '',
  pg_temp.cercax('p_vitigno => ''sangiovese'', p_annata => 2017'));
-- WI-EXECUTION-19 E: vitigno + vincolo + parole (la forma con due rami: prima le righe con le parole, poi le altre; la vitalità si verifica dopo l'ordinamento).
-- Le parole ordinano e non escludono; il vitigno e l'annata escludono sempre.
select pg_temp.rec(21, 'vitigno con parole e vincolo: le parole non escludono, il vitigno e l''annata sì',
  pg_temp.cercax('p_vitigno => ''sangiovese'', p_testo => array[''vino''], p_annata => 2016') = 'Vino G Due'
  and pg_temp.cercax('p_vitigno => ''sangiovese'', p_testo => array[''inesistente''], p_annata => 2016') = 'Vino G Due'
  and pg_temp.cercax('p_vitigno => ''nebbiolo'', p_testo => array[''uno''], p_annata => 2016') = ''
  and pg_temp.cercax('p_vitigno => ''sangiovese'', p_testo => array[''vino''], p_annata => 2017') = ''
  and pg_temp.cercax('p_vitigno => ''spanna'', p_testo => array[''uno'']') = 'Vino G Uno',
  concat_ws(' | ', pg_temp.cercax('p_vitigno => ''sangiovese'', p_testo => array[''vino''], p_annata => 2016'), pg_temp.cercax('p_vitigno => ''sangiovese'', p_testo => array[''inesistente''], p_annata => 2016'),
    pg_temp.cercax('p_vitigno => ''nebbiolo'', p_testo => array[''uno''], p_annata => 2016'), pg_temp.cercax('p_vitigno => ''sangiovese'', p_testo => array[''vino''], p_annata => 2017'),
    pg_temp.cercax('p_vitigno => ''spanna'', p_testo => array[''uno''] ')));
do $$
declare v_n0 integer; v_n1 integer; v_r integer;
begin
  select count(*) into v_n0 from catalog.attribute_claims c join catalog.wines w on w.id = coalesce(c.wine_id, (select v.wine_id from catalog.wine_vintages v where v.id = c.vintage_id))
   where w.name = 'Vino G Uno' and c.attribute_key in ('grapes', 'grapes_vintage');
  -- la proposta G2 dichiara l'annata 2016, che il vino G1 non ha: la composizione NON ricade sul vino
  v_r := catalog.source_proposal_claims_register(pg_temp.cidl('G2'), (select id from catalog.wines where name = 'Vino G Uno'), 'wi018b');
  select count(*) into v_n1 from catalog.attribute_claims c join catalog.wines w on w.id = coalesce(c.wine_id, (select v.wine_id from catalog.wine_vintages v where v.id = c.vintage_id))
   where w.name = 'Vino G Uno' and c.attribute_key in ('grapes', 'grapes_vintage');
  insert into fx values ('reg', v_r::text || '/' || v_n0 || '/' || v_n1);
end $$;
select pg_temp.rec(18, 'annata dichiarata ma non registrata sul vino: la composizione non diventa composizione del vino (nessuna rivendicazione di vitigni nuova; gli altri attributi della proposta si registrano)',
  pg_temp.f('reg') ~ '^[0-9]+/1/1$', pg_temp.f('reg'));

-- condizioni di vita isolate: la rivendicazione resta «accepted», cambia solo il record di fonte
do $$
begin
  insert into fx values ('v0', pg_temp.cercav('merlot'));
  update catalog.source_records set payload = jsonb_set(payload, '{grapes_scope}', '"denomination_disciplinary"') where external_id = 'G9';
  insert into fx values ('v1', pg_temp.cercav('merlot'));
  update catalog.source_records set payload = jsonb_set(payload, '{grapes_scope}', '"wine_composition"') where external_id = 'G9';
  insert into fx values ('v2', pg_temp.cercav('merlot'));
  update catalog.source_records set removed_from_source_at = now(), removed_in_run = first_seen_run where external_id = 'G9';
  insert into fx values ('v3', pg_temp.cercav('merlot'));
  update catalog.source_records set removed_from_source_at = null, removed_in_run = null where external_id = 'G9';
  insert into fx values ('v4', pg_temp.cercav('merlot'));
end $$;
select pg_temp.rec(19, 'vita della composizione, una condizione alla volta (rivendicazione sempre accettata): lo scopo cambiato a «disciplinare» o il record ritirato la spengono; ripristinati, torna letta',
  pg_temp.f('v0') = 'Vino G Nove' and pg_temp.f('v1') = '' and pg_temp.f('v2') = 'Vino G Nove' and pg_temp.f('v3') = '' and pg_temp.f('v4') = 'Vino G Nove'
  and (select c.status from catalog.attribute_claims c join catalog.wines w on w.id = c.wine_id where w.name = 'Vino G Nove' and c.attribute_key = 'grapes') = 'accepted',
  pg_temp.f('v0') || '/' || pg_temp.f('v1') || '/' || pg_temp.f('v2') || '/' || pg_temp.f('v3') || '/' || pg_temp.f('v4'));

-- valore non lista accettato (inserimento diretto del curatore): non rompe né la ricerca né la scheda; livelli in ordine (vino prima)
do $$
declare v_id bigint; v_w uuid;
begin
  select w.id into v_w from catalog.wines w where w.name = 'Vino G Sei';
  insert into catalog.attribute_claims (attribute_key, wine_id, value, source_id, evidence_note)
    select 'grapes', v_w, '"Merlot"'::jsonb, s.id, 'inserimento diretto di prova' from catalog.sources s where s.code = 'SINT-R' returning id into v_id;
  -- WI-EXECUTION-19 A.4: la porta di decisione ora rifiuta una composizione non valida; il valore arriva accettato solo «fuori banda» (aggiornamento diretto del proprietario), per provare i lettori
  begin
    perform catalog.review_attribute_claim(v_id, 'accepted', 'wi018b');
    raise exception 'la decisione su una composizione non valida doveva essere rifiutata';
  exception when sqlstate '23514' then null;
  end;
  update catalog.attribute_claims set status = 'accepted', reviewed_by = 'wi018b', reviewed_at = now() where id = v_id;
  select w.id into v_w from catalog.wines w where w.name = 'Vino G Due';
  insert into fx values ('cur', pg_temp.admin(format('select public.catalogo_admin_azione(''attributo_proponi'', jsonb_build_object(''attributo'', ''grapes'', ''soggetto'', ''wine'', ''soggetto_id'', %L, ''valore'', ''[{"name":"Colorino","percent":90},{"name":"Ciliegiolo"}]''::jsonb), ''prova'')::text', v_w)));
  perform catalog.review_attribute_claim((select max(c.id) from catalog.attribute_claims c where c.wine_id = v_w and c.attribute_key = 'grapes'), 'accepted', 'wi018b');
end $$;
select pg_temp.rec(20, 'valore scalare accettato: la ricerca per vitigno non fallisce e il vino non risponde; la scheda non lo mostra; G2 con due livelli: prima il vino (Colorino), poi l''annata (Sangiovese)',
  pg_temp.cercav('merlot') = 'Vino G Nove' and pg_temp.viti('Vino G Sei') = '[]'::jsonb
  and (pg_temp.viti('Vino G Due') -> 0 ->> 'livello') = 'vino' and (pg_temp.viti('Vino G Due') -> 1 ->> 'livello') = 'annata'
  and pg_temp.cercav('colorino') = 'Vino G Due',
  pg_temp.f('cur') || ' ' || pg_temp.viti('Vino G Due')::text);

-- ===================================================================================================
-- 10. Ritiro del record (G8) e revoca della fonte: la composizione esce dalla lettura, la riga resta
-- ===================================================================================================
do $$
declare v_id bigint; v_x jsonb; v_w uuid;
begin
  select w.id into v_w from catalog.wines w where w.name = 'Vino G Otto';
  -- la composizione di G8 è già stata approvata al caso 4
  insert into fx values ('g8', pg_temp.cercav('barbera'));
  perform pg_temp.revise(jsonb_build_object('G8', null));
  v_x := catalog.source_proposals_reexamine('SINT-R', 100, 'wi018b');
  insert into fx values ('g8dopo', pg_temp.cercav('barbera'));
  insert into fx values ('g8cl', pg_temp.claims('Vino G Otto', 'grapes', 'superseded'));
end $$;
select pg_temp.rec(10, 'G8: approvata la composizione, «barbera» trova il vino; ritirato il record di fonte la composizione è superata e «barbera» non risponde più; il vino e la riga restano',
  pg_temp.f('g8') = 'Vino G Otto' and pg_temp.f('g8dopo') = '' and pg_temp.f('g8cl') like 'superseded:%'
  and exists (select 1 from catalog.wines w where w.name = 'Vino G Otto' and w.status = 'active'),
  pg_temp.f('g8') || '/' || pg_temp.f('g8dopo') || '/' || pg_temp.f('g8cl'));
do $$
begin
  perform catalog.source_revoke('SINT-R', 'prova sintetica di revoca', 'wi018b');
  insert into fx values ('rev', pg_temp.cercav('nebbiolo') || '|' || pg_temp.cercav('syrah') || '|' || pg_temp.cercav('sangiovese') || '|' || pg_temp.cercav('merlot'));
  insert into fx values ('revn', (select string_agg(status || '=' || n, ',' order by status) from (select status, count(*) n from catalog.attribute_claims where attribute_key in ('grapes', 'grapes_vintage') group by status) q));
end $$;
select pg_temp.rec(11, 'fonte revocata: nessuna composizione è più letta (ricerca per vitigno vuota, scheda senza «vitigni»); la revoca supera le rivendicazioni accettate (storico conservato, nessuna cancellazione)',
  pg_temp.f('rev') = '|||' and pg_temp.viti('Vino G Uno') = '[]'::jsonb
  and jsonb_array_length(pg_temp.viti('Vino G Due')) = 1 and (pg_temp.viti('Vino G Due') -> 0 ->> 'fonte') <> 'Fonte sintetica R'
  and (select count(*) from catalog.attribute_claims c join catalog.sources s on s.id = c.source_id where s.code = 'SINT-R' and c.attribute_key in ('grapes', 'grapes_vintage') and c.status = 'accepted') = 0
  and (select count(*) from catalog.attribute_claims c join catalog.sources s on s.id = c.source_id where s.code = 'SINT-R' and c.attribute_key in ('grapes', 'grapes_vintage') and c.status = 'superseded') >= 5,
  pg_temp.f('rev') || ' ' || pg_temp.f('revn') || ' ' || coalesce(pg_temp.viti('Vino G Uno')::text, 'null') || coalesce(pg_temp.viti('Vino G Due')::text, 'null'));

-- ===================================================================================================
-- 12. Una sola firma di ricerca, privilegi, dizionario chiuso, impronta
-- ===================================================================================================
do $$
declare v_ok boolean;
begin
  begin
    v_ok := (select count(*) from pg_proc where proname = 'vini_canonici_per_caratteristiche' and pronamespace = 'public'::regnamespace) = 1
      and has_function_privilege('authenticated', 'public.vini_canonici_per_caratteristiche(text, text, text[], text[], integer, integer, boolean, integer, text, text)', 'execute')
      and not has_function_privilege('anon', 'public.vini_canonici_per_caratteristiche(text, text, text[], text[], integer, integer, boolean, integer, text, text)', 'execute')
      and not has_function_privilege('authenticated', 'catalog.grapes_validate(jsonb)', 'execute')
      and not has_function_privilege('authenticated', 'catalog.grapes_value_matches(jsonb, integer[], text)', 'execute')
      and not has_function_privilege('anon', 'catalog.grape_claim_live(bigint)', 'execute')
      and not has_table_privilege('authenticated', 'catalog.grape_varieties', 'select')
      and not has_table_privilege('authenticated', 'catalog.grape_synonyms', 'select')
      and (select count(*) from catalog.grape_varieties) >= 50
      and (select array_agg(t.tgname::text order by t.tgname) from pg_trigger t where t.tgrelid = 'catalog.attribute_claims'::regclass and not t.tgisinternal)
          = array['attribute_claims_guard', 'zz_fix02_target_active'];
  exception when others then v_ok := false;
  end;
  perform pg_temp.rec(12, 'una sola firma di ricerca (10 argomenti, solo authenticated); funzioni e dizionario non eseguibili/leggibili dai ruoli applicativi; nessun trigger nuovo su attribute_claims',
    v_ok, (select string_agg(pg_get_function_identity_arguments(p.oid), ' ; ') from pg_proc p where proname = 'vini_canonici_per_caratteristiche' and pronamespace = 'public'::regnamespace));
end $$;
select pg_temp.rec(13, 'impronta della promozione LWIN invariata, nessuna promozione',
  catalog.promotion_logic_fingerprint('lwin-conservative-v1') = '64e038526a78f44070a54498fd0ff607',
  coalesce(catalog.promotion_logic_fingerprint('lwin-conservative-v1'), 'null'));

select id, descrizione, passed, detail from esiti order by id;

rollback;
