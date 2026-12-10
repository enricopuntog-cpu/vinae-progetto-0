-- WI-EXECUTION-19 [A] (griglia wi019a): ultimi gate di integrità del Living Catalog.
--
-- A.1 sostegno delle varianti legato al CONTENUTO CORRENTE del record: una fonte dichiara 2016, il curatore approva, la fonte corregge in 2018 →
--     il 2016 non è più sostenuto (RED prima della migration 20261224100000: restava «verificato» finché il record viveva). Formato, non
--     millesimato, modifica non pertinente, ripristino, conferma indipendente del curatore, comparabili economici (storico conservato).
-- A.2 arricchimento dopo una decisione: una revisione che aggiunge soltanto attributi (vitigni) genera rivendicazioni PROPOSTE senza nuova
--     proposta d'identità; nessun doppione; un dato respinto non si ripropone; un valore nuovo sì.
-- A.3 composizioni: equivalenti senza conflitto, incompatibili segnalate e mai sostituite in silenzio, annate distinte, decisione tracciata.
-- A.4 la porta generica valida forma e tipo; le conferme interne non passano di lì; nessun accesso diretto alla tabella.
-- Dati SINTETICI. SOLO stack Supabase locale/effimero. Tutto chiuso da ROLLBACK. Output: `id, descrizione, passed, detail`.

begin;

\set ON_ERROR_STOP on

do $$
begin
  if exists (select 1 from auth.users where email is null or email not like '%.test') then
    raise exception 'Guard wi019a: il database contiene utenti reali, griglia rifiutata.';
  end if;
  if (select count(*) from catalog.wines) <> 0 or exists (select 1 from catalog.contributions where status = 'aperta') then
    raise exception 'Guard wi019a: il catalogo canonico o la coda delle proposte non e vuoto, griglia rifiutata.';
  end if;
end $$;

create temp table esiti (id integer primary key, descrizione text not null, passed boolean not null, detail text not null) on commit drop;
create temp table fx (k text primary key, v text) on commit drop;
create temp table cur (ext text primary key, payload jsonb not null) on commit drop;

create function pg_temp.rec(p_id integer, p_desc text, p_ok boolean, p_detail text default '')
returns void language sql as $f$ insert into esiti values (p_id, p_desc, coalesce(p_ok, false), coalesce(p_detail, '')) $f$;
create function pg_temp.f(p_k text) returns text language sql as $f$ select v from fx where k = p_k $f$;
create function pg_temp.salva(p_k text, p_v text) returns void language sql as $f$
  insert into fx values (p_k, p_v) on conflict (k) do update set v = excluded.v $f$;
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
create function pg_temp.utente(p_sql text) returns text language sql as $f$ select pg_temp.come('authenticated', pg_temp.f('u')::uuid, p_sql) $f$;

create function pg_temp.pl(p_ext text, p_prod text, p_wine text, p_year integer default null, p_ml integer default 750, p_nv boolean default false,
                           p_region text default 'Veneto', p_grapes jsonb default null)
returns jsonb language sql as $f$
  select jsonb_strip_nulls(jsonb_build_object('contract', 'vinea-source-record/v1', 'source_code', 'SINT-R', 'external_id', p_ext, 'record_kind', 'wine_identity',
    'producer', jsonb_build_object('external_id', null, 'name', p_prod),
    'wine', jsonb_build_object('name', p_wine, 'display_name', null, 'lwin7', null, 'lwin_aliases', '[]'::jsonb),
    'geography', jsonb_build_object('country', 'Italy', 'region', p_region),
    'classification', jsonb_build_object('designation', null, 'type', 'Red'),
    'vintage', jsonb_build_object('year', p_year, 'non_vintage', case when p_nv then true end,
                                  'basis', case when p_year is null and not p_nv then null else 'explicit_field' end),
    'format', jsonb_build_object('volume_ml', p_ml, 'units_per_pack', null),
    'barcodes', '[]'::jsonb,
    'grapes', p_grapes, 'grapes_scope', case when p_grapes is not null then 'wine_composition' end))
$f$;
create function pg_temp.srow(p_ext text, p_payload jsonb) returns jsonb language sql as $f$
  select jsonb_build_object('external_id', p_ext, 'status', 'active', 'scope', 'wine', 'country', 'Italy', 'region', 'Veneto',
    'payload', p_payload, 'raw', '{}'::jsonb, 'content_hash', pg_temp.h(p_ext || p_payload::text))
$f$;
create function pg_temp.revise(p_changes jsonb) returns void language plpgsql as $f$
declare v_run uuid; v_recs jsonb; v_n integer; v_k text;
begin
  for v_k in select jsonb_object_keys(p_changes) loop
    if jsonb_typeof(p_changes -> v_k) = 'null' then delete from cur where ext = v_k;
    else insert into cur values (v_k, p_changes -> v_k) on conflict (ext) do update set payload = excluded.payload; end if;
  end loop;
  select jsonb_agg(pg_temp.srow(ext, payload) order by ext), count(*) into v_recs, v_n from cur;
  v_run := (catalog.begin_import_run('SINT-R', md5(random()::text || clock_timestamp()::text) || md5(random()::text), 'sint-r-' || clock_timestamp()::text || '.snapshot', v_n, 'wi019a') ->> 'run_id')::uuid;
  perform catalog.stage_source_records(v_run, v_recs);
  perform catalog.finish_import_run(v_run, v_n, jsonb_build_object('test', true, 'allow_mass_removal', true, 'data_rows', v_n));
end;
$f$;
create function pg_temp.gen() returns jsonb language sql as $f$ select catalog.source_proposals_generate('SINT-R', 200, 0, 'wi019a') $f$;
create function pg_temp.cidl(p_ext text) returns bigint language sql as $f$
  select max(e.contribution_id) from catalog.source_proposal_evidence e where e.external_id = p_ext $f$;
create function pg_temp.wid(p_nome text) returns uuid language sql as $f$ select w.id from catalog.wines w where w.name = p_nome $f$;
create function pg_temp.vid(p_nome text, p_anno integer, p_nv boolean default false) returns uuid language sql as $f$
  select a.id from catalog.wine_vintages a join catalog.wines w on w.id = a.wine_id
   where w.name = p_nome and ((p_anno is not null and a.vintage_year = p_anno) or (p_nv and a.is_non_vintage)) $f$;
-- annata sostenuta? (null = la variante non esiste)
create function pg_temp.vd(p_nome text, p_anno integer, p_nv boolean default false) returns text language plpgsql as $f$
declare v uuid := pg_temp.vid(p_nome, p_anno, p_nv);
begin
  if v is null then return 'assente'; end if;
  return catalog.variant_documented(v)::text;
end $f$;
create function pg_temp.fd(p_nome text, p_anno integer, p_ml integer) returns text language plpgsql as $f$
declare v uuid := pg_temp.vid(p_nome, p_anno); r boolean;
begin
  if v is null then return 'assente'; end if;
  select catalog.format_documented(f.id) into r from catalog.wine_formats f where f.vintage_id = v and f.volume_ml = p_ml and f.units_per_pack = 1;
  return coalesce(r::text, 'assente');
end $f$;
create function pg_temp.decidi(p_ext text, p_dec text, p_vino text default null) returns text language sql as $f$
  select pg_temp.admin(format('select public.catalogo_admin_proposta_decidi(%s, %L, %s, ''wi019a verificato'')', pg_temp.cidl(p_ext), p_dec,
    case when p_vino is null then '''{}''::jsonb' else format('jsonb_build_object(''wine_id'', %L)', pg_temp.wid(p_vino)) end)) $f$;
create function pg_temp.cerca(p_annata integer default null) returns text language plpgsql as $f$
begin
  delete from private.rate_limit_buckets where scope = 'ricerca-caratteristiche';
  -- un errore della ricerca NON deve far passare un test negativo: la risposta inizia con «#ERR»
  return coalesce(nullif(regexp_replace(regexp_replace(pg_temp.admin(format(
    'select coalesce(string_agg(r.nome, '','' order by r.nome), '''') from public.vini_canonici_per_caratteristiche(p_annata => %s) r',
    coalesce(p_annata::text, 'null'))), '^OK:', ''), '^([0-9A-Z]{5}:.*)$', '#ERR \1'), ''), '(nessuno)');
end $f$;

-- ===================================================================================================
-- Fixture
-- ===================================================================================================
insert into auth.users (id, instance_id, aud, role, email, created_at)
values ('19a00000-0000-4000-8000-0000000000ad', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'admin@wi019a.test', now() - interval '60 days'),
       ('19a00000-0000-4000-8000-0000000000b1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'utente@wi019a.test', now() - interval '60 days');
insert into public.profiles (id, username, dob)
select u.id, 'wi019a-' || right(u.id::text, 2), date '1980-01-01' from auth.users u where u.email like '%@wi019a.test' on conflict (id) do nothing;
insert into public.user_roles (user_id, role) values ('19a00000-0000-4000-8000-0000000000ad', 'admin') on conflict do nothing;
insert into fx values ('admin', '19a00000-0000-4000-8000-0000000000ad'), ('u', '19a00000-0000-4000-8000-0000000000b1');
insert into catalog.sources (code, name, authorization_status, trust_tier, verified_at, license)
values ('SINT-R', 'Fonte sintetica R', 'authorized', 3, current_date, 'Uso di prova (fixture sintetica)');

do $$
declare v_run uuid; v_prod uuid; v_w6 uuid;
begin
  insert into cur values
    ('V0', pg_temp.pl('V0', 'Cantina A Zero', 'Vino A Zero', 2000)),      -- resta sempre nello snapshot
    ('A1', pg_temp.pl('A1', 'Cantina A Alfa', 'Vino A Alfa', 2016)),
    ('A2', pg_temp.pl('A2', 'Cantina A Beta', 'Vino A Beta', 2016)),
    ('A3', pg_temp.pl('A3', 'Cantina A Gamma', 'Vino A Gamma', 2016)),
    ('A4', pg_temp.pl('A4', 'Cantina A Delta', null, null, 750, true)),
    ('A5', pg_temp.pl('A5', 'Cantina A Epsilon', 'Vino A Epsilon', 2016)),
    ('A6', pg_temp.pl('A6', 'Cantina A Zeta', 'Vino A Zeta', 2015)),
    ('E1', pg_temp.pl('E1', 'Cantina E Uno', 'Vino E Uno', 2019));
  update cur set payload = pg_temp.pl('A4', 'Cantina A Delta', 'Vino A Delta', null, 750, true) where ext = 'A4';
  v_run := (catalog.begin_import_run('SINT-R', repeat('1', 64), 'sint-r-1.snapshot', 8, 'wi019a') ->> 'run_id')::uuid;
  perform catalog.stage_source_records(v_run, (select jsonb_agg(pg_temp.srow(ext, payload) order by ext) from cur));
  perform catalog.finish_import_run(v_run, 8, '{"test":true,"data_rows":8}');
  perform catalog.source_rule_register('SINT-R', 'v1', 'regola sintetica di prova', 'wi019a');
  perform catalog.source_rule_approve('SINT-R', 'v1', 'wi019a');
  -- A6: variante preesistente e indipendente (annata 2015 registrata dal curatore, senza fonte)
  v_prod := catalog.add_manual_producer('Cantina A Zeta', null, 'wi019a', 'wi019a');
  v_w6 := catalog.add_manual_wine(v_prod, 'Vino A Zeta', 'Red', null, null, null, null, null, 'wi019a', 'wi019a');
  perform catalog.add_wine_vintage(v_w6, 2015, false, null, null, null, 'registrata dal curatore', 'wi019a');
  perform pg_temp.gen();
end $$;
update catalog.public_projection_settings set enabled = true;

-- ===================================================================================================
-- A.1 — decisioni e sostegno di partenza
-- ===================================================================================================
do $$
declare r text := '';
begin
  r := r || pg_temp.decidi('A1', 'crea');
  r := r || pg_temp.decidi('A2', 'crea');
  r := r || pg_temp.decidi('A3', 'crea');
  r := r || pg_temp.decidi('A4', 'crea');
  r := r || pg_temp.decidi('A5', 'crea');
  r := r || pg_temp.decidi('A6', 'collega', 'Vino A Zeta');
  r := r || pg_temp.decidi('E1', 'crea');
  perform catalog.set_native_publication(w.id, true, null, 'wi019a') from catalog.wines w;
  perform pg_temp.salva('dec', r);
  perform pg_temp.rec(1, 'sette decisioni approvate; tutte le varianti nate dalla fonte sono sostenute (annata e formato); A6 anche (conferma indipendente del curatore)',
    r !~ '\d{5}:' and (select count(*) from catalog.wines) = 7
    and pg_temp.vd('Vino A Alfa', 2016) = 'true' and pg_temp.fd('Vino A Alfa', 2016, 750) = 'true'
    and pg_temp.vd('Vino A Delta', null, true) = 'true' and pg_temp.vd('Vino A Zeta', 2015) = 'true',
    right(r, 400));
end $$;

-- A1: la fonte corregge l'annata 2016 → 2018
do $$
begin
  perform pg_temp.revise(jsonb_build_object('A1', pg_temp.pl('A1', 'Cantina A Alfa', 'Vino A Alfa', 2018)));
  perform pg_temp.salva('g2', pg_temp.gen()::text);
end $$;
select pg_temp.rec(2, 'A.1 — la fonte corregge 2016 in 2018: il 2016 NON è più sostenuto dal record (la riga resta, il vino resta attivo); la ricerca per 2016 non lo restituisce',
  pg_temp.vd('Vino A Alfa', 2016) = 'false' and pg_temp.fd('Vino A Alfa', 2016, 750) = 'false'
  and exists (select 1 from catalog.wines w where w.name = 'Vino A Alfa' and w.status = 'active')
  and pg_temp.cerca(2016) not like '%Vino A Alfa%',
  pg_temp.vd('Vino A Alfa', 2016) || '/' || pg_temp.fd('Vino A Alfa', 2016, 750) || '/' || pg_temp.cerca(2016));
select pg_temp.rec(3, 'la correzione genera una proposta NUOVA per il 2018 (identità diversa) e la decisione del curatore ne crea la variante, sostenuta; il 2016 resta non sostenuto',
  (select count(*) from catalog.source_proposal_evidence where external_id = 'A1') = 2
  and (pg_temp.decidi('A1', 'collega', 'Vino A Alfa')) like 'OK:%'
  and pg_temp.vd('Vino A Alfa', 2018) = 'true' and pg_temp.vd('Vino A Alfa', 2016) = 'false' and pg_temp.fd('Vino A Alfa', 2018, 750) = 'true'
  and pg_temp.cerca(2018) like '%Vino A Alfa%' and pg_temp.cerca(2016) not like '%Vino A Alfa%',
  pg_temp.vd('Vino A Alfa', 2018) || '/' || pg_temp.vd('Vino A Alfa', 2016) || '/' || pg_temp.cerca(2018));

-- A2: stesso anno, volume cambiato 750 → 1500
do $$
begin
  perform pg_temp.revise(jsonb_build_object('A2', pg_temp.pl('A2', 'Cantina A Beta', 'Vino A Beta', 2016, 1500)));
  perform pg_temp.gen();
end $$;
select pg_temp.rec(4, 'A.1 — il volume del record cambia (750 → 1500) ma l''annata no: l''annata 2016 resta sostenuta, il formato 750 NO',
  pg_temp.vd('Vino A Beta', 2016) = 'true' and pg_temp.fd('Vino A Beta', 2016, 750) = 'false',
  pg_temp.vd('Vino A Beta', 2016) || '/' || pg_temp.fd('Vino A Beta', 2016, 750));

-- A3: cambia solo la regione (informazione non pertinente alla variante)
do $$
begin
  perform pg_temp.revise(jsonb_build_object('A3', pg_temp.pl('A3', 'Cantina A Gamma', 'Vino A Gamma', 2016, 750, false, 'Piemonte')));
  perform pg_temp.gen();
end $$;
select pg_temp.rec(5, 'A.1 — cambia solo la regione: annata e formato restano sostenuti (nessun falso allarme sul contenuto non pertinente)',
  pg_temp.vd('Vino A Gamma', 2016) = 'true' and pg_temp.fd('Vino A Gamma', 2016, 750) = 'true',
  pg_temp.vd('Vino A Gamma', 2016) || '/' || pg_temp.fd('Vino A Gamma', 2016, 750));

-- A4: non millesimato → annata esplicita 2020
do $$
begin
  perform pg_temp.revise(jsonb_build_object('A4', pg_temp.pl('A4', 'Cantina A Delta', 'Vino A Delta', 2020)));
  perform pg_temp.gen();
end $$;
select pg_temp.rec(6, 'A.1 — il record passa da «non millesimato» a 2020: la variante non millesimato non è più sostenuta',
  pg_temp.vd('Vino A Delta', null, true) = 'false', pg_temp.vd('Vino A Delta', null, true));

-- A6: conferma indipendente del curatore: la fonte cambia, la variante resta sostenuta
do $$
begin
  perform pg_temp.revise(jsonb_build_object('A6', pg_temp.pl('A6', 'Cantina A Zeta', 'Vino A Zeta', 2013)));
  perform pg_temp.gen();
end $$;
select pg_temp.rec(7, 'A.1 — variante preesistente del curatore (2015) confermata prima della fonte: se la fonte cambia l''annata resta sostenuta dalla conferma indipendente',
  pg_temp.vd('Vino A Zeta', 2015) = 'true', pg_temp.vd('Vino A Zeta', 2015));

-- ripristino: A1 torna a 2016 → il 2016 torna sostenuto, il 2018 no
do $$
begin
  perform pg_temp.revise(jsonb_build_object('A1', pg_temp.pl('A1', 'Cantina A Alfa', 'Vino A Alfa', 2016)));
  perform pg_temp.gen();
end $$;
select pg_temp.rec(8, 'A.1 — ripristino: la fonte torna al 2016 → il 2016 è di nuovo sostenuto (nessuna nuova decisione), il 2018 non lo è più; entrambe le righe esistono',
  pg_temp.vd('Vino A Alfa', 2016) = 'true' and pg_temp.vd('Vino A Alfa', 2018) = 'false',
  pg_temp.vd('Vino A Alfa', 2016) || '/' || pg_temp.vd('Vino A Alfa', 2018));

-- A5: comparabili economici (osservazioni conservate, usate solo con la variante sostenuta)
do $$
declare v_p uuid; w uuid := pg_temp.wid('Vino A Epsilon'); v16 uuid := pg_temp.vid('Vino A Epsilon', 2016); l bigint;
begin
  insert into catalog.sources (code, name, license, authorization_status, trust_tier, verified_at)
  values ('WI019A-ASTA', 'Casa d''aste sintetica WI-019A', 'Uso di prova (fixture sintetica)', 'authorized', 2, current_date);
  perform catalog.source_purpose_set('wi019a', 'WI019A-ASTA', 'prezzi_asta', true, 'asta documentata (fixture)');
  insert into public.wines (id, slug, produttore, nome, annata, regione, denominazione, tipo, formato)
  values ('19a00000-0000-4000-8000-000000000016', 'wi019a-epsilon-2016', 'Cantina A Epsilon', 'Vino A Epsilon', 2016, 'Veneto', 'DOC', 'Rosso', '0,75 L');
  insert into public.bottle_units (id, owner_id, wine_id, stato, visibilita)
  values ('19a00000-0000-4000-8000-0000000000e1', '19a00000-0000-4000-8000-0000000000b1', '19a00000-0000-4000-8000-000000000016', 'chiusa', 'privata');
  l := catalog.propose_wine_link('19a00000-0000-4000-8000-000000000016'::uuid, 'wi019a-epsilon-2016', v16, 'manual', 'wi019a');
  perform catalog.review_wine_link(l, 'activate', 'wi019a');
  perform pg_temp.salva('reg', pg_temp.come('catalog_loader', null, format('select catalog.price_observation_register(''wi019a'', %L::jsonb)::text',
    (jsonb_build_object('fonte', 'WI019A-ASTA', 'id_osservazione', 'obs-1', 'categoria', 'asta_aggiudicata', 'vino_id', w::text,
      'annata', 2016, 'formato_ml', 750, 'valuta', 'eur', 'importo_cents', 12000, 'evidenza', 'ev:obs-1', 'osservato_il', now() - interval '10 days')))));
  delete from private.rate_limit_buckets;
  update private.prezzi_settings set riferimenti_multifonte_enabled = true, valutazione_utenti_enabled = true;
end $$;
create function pg_temp.est() returns integer language plpgsql as $f$
declare v text;
begin
  delete from private.rate_limit_buckets;
  v := pg_temp.utente($q$select public.prezzi_vino_riferimenti('wi019a-epsilon-2016', '0,75 L')::text$q$);
  if v not like 'OK:%' then return -1; end if;
  return (select count(*)::int from jsonb_array_elements(substr(v, 4)::jsonb -> 'osservazioni') e where e ->> 'id' like 'x%');
end $f$;
select pg_temp.rec(9, 'A.1 — comparabili: con la variante sostenuta l''osservazione esterna è usata',
  (select count(*) from catalog.price_observations) = 1 and pg_temp.est() = 1, pg_temp.est()::text || '/' || coalesce(pg_temp.f('reg'), '-'));
do $$
begin
  perform pg_temp.revise(jsonb_build_object('A5', pg_temp.pl('A5', 'Cantina A Epsilon', 'Vino A Epsilon', 2018)));
  perform pg_temp.gen();
end $$;
select pg_temp.rec(10, 'A.1 — il record passa a 2018: l''osservazione RESTA nello storico (attiva, non toccata) ma non è più un comparabile verificato della bottiglia 2016',
  (select count(*) from catalog.price_observations where status = 'active') = 1 and pg_temp.est() = 0 and pg_temp.vd('Vino A Epsilon', 2016) = 'false',
  pg_temp.est()::text);
do $$
begin
  perform pg_temp.revise(jsonb_build_object('A5', pg_temp.pl('A5', 'Cantina A Epsilon', 'Vino A Epsilon', 2016)));
  perform pg_temp.gen();
end $$;
select pg_temp.rec(11, 'A.1 — ripristinato il 2016 l''osservazione torna comparabile',
  pg_temp.est() = 1, pg_temp.est()::text);

-- ===================================================================================================
-- A.2 — arricchimenti dopo una decisione
-- ===================================================================================================
do $$
declare v_c0 integer; v_g jsonb; v_g2 jsonb; v_cnt0 integer;
begin
  select count(*) into v_c0 from catalog.contributions;
  select count(*) into v_cnt0 from catalog.attribute_claims where attribute_key = 'grapes';
  perform pg_temp.revise(jsonb_build_object('E1', pg_temp.pl('E1', 'Cantina E Uno', 'Vino E Uno', 2019, 750, false, 'Veneto',
    '[{"name":"Nebbiolo","percent":100}]'::jsonb)));
  v_g := pg_temp.gen();
  perform pg_temp.salva('e_g', v_g::text);
  perform pg_temp.rec(12, 'A.2 — la revisione aggiunge SOLO i vitigni a un''identità già decisa: nasce una rivendicazione PROPOSTA (mai accettata), nessuna nuova proposta d''identità',
    (select count(*) from catalog.contributions) = v_c0
    and (select count(*) from catalog.attribute_claims c where c.attribute_key in ('grapes', 'grapes_vintage') and c.status = 'proposed' and c.source_record_id is not null) = 1
    and (select count(*) from catalog.attribute_claims where status = 'accepted' and attribute_key in ('grapes', 'grapes_vintage')) = 0,
    v_g::text);
  -- stessa revisione: nessun doppione; altra revisione (cambia la regione) con la stessa composizione: nessun doppione
  v_g2 := pg_temp.gen();
  perform pg_temp.revise(jsonb_build_object('E1', pg_temp.pl('E1', 'Cantina E Uno', 'Vino E Uno', 2019, 750, false, 'Piemonte',
    '[{"name":"Nebbiolo","percent":100}]'::jsonb)));
  perform pg_temp.gen();
  perform pg_temp.rec(13, 'A.2 — ripetibilità: la stessa revisione, o un''altra che non cambia la composizione, non crea doppioni',
    (select count(*) from catalog.attribute_claims c where c.attribute_key in ('grapes', 'grapes_vintage')) = 1
    and (select count(*) from catalog.contributions) = v_c0, v_g2::text);
end $$;
do $$
declare v_id bigint; v_r text; v_n integer;
begin
  select c.id into v_id from catalog.attribute_claims c where c.attribute_key in ('grapes', 'grapes_vintage') and c.status = 'proposed';
  v_r := pg_temp.admin(format('select public.catalogo_admin_azione(''attributo_decidi'', jsonb_build_object(''id'', %s, ''decisione'', ''rejected''))::text', v_id));
  perform pg_temp.revise(jsonb_build_object('E1', pg_temp.pl('E1', 'Cantina E Uno', 'Vino E Uno', 2019, 750, false, 'Lombardia',
    '[{"name":"Nebbiolo","percent":100}]'::jsonb)));
  perform pg_temp.gen();
  select count(*) into v_n from catalog.attribute_claims c where c.attribute_key in ('grapes', 'grapes_vintage') and c.status = 'proposed';
  perform pg_temp.rec(14, 'A.2 — un dato respinto dal curatore non si ripropone con una revisione che non porta nulla di nuovo',
    v_r like 'OK:%' and v_n = 0 and (select count(*) from catalog.attribute_claims where status = 'rejected') = 1, v_r || '/' || v_n);
  perform pg_temp.revise(jsonb_build_object('E1', pg_temp.pl('E1', 'Cantina E Uno', 'Vino E Uno', 2019, 750, false, 'Lombardia',
    '[{"name":"Barbera","percent":100}]'::jsonb)));
  perform pg_temp.gen();
  select count(*) into v_n from catalog.attribute_claims c where c.attribute_key in ('grapes', 'grapes_vintage') and c.status = 'proposed';
  perform pg_temp.rec(15, 'A.2 — un valore NUOVO (altra composizione dichiarata dalla fonte) è nuova evidenza e viene proposto',
    v_n = 1, v_n::text);
end $$;

-- ===================================================================================================
-- A.3 — composizioni discordanti
-- ===================================================================================================
create function pg_temp.prop(p_attr text, p_sogg text, p_id uuid, p_val text) returns bigint language plpgsql as $f$
declare v text;
begin
  v := pg_temp.admin(format('select public.catalogo_admin_azione(''attributo_proponi'', jsonb_build_object(''attributo'', %L, ''soggetto'', %L, ''soggetto_id'', %L, ''valore'', %L::jsonb), ''evidenza di prova'')::text',
    p_attr, p_sogg, p_id, p_val));
  if v not like 'OK:%' then return -1; end if;
  return (substr(v, 4)::jsonb ->> 'id')::bigint;
end $f$;
create function pg_temp.dec(p_id bigint, p_d text) returns text language sql as $f$
  select pg_temp.admin(format('select public.catalogo_admin_azione(''attributo_decidi'', jsonb_build_object(''id'', %s, ''decisione'', %L))::text', p_id, p_d)) $f$;
create function pg_temp.st(p_id bigint) returns text language sql as $f$ select c.status from catalog.attribute_claims c where c.id = p_id $f$;

do $$
declare w uuid := pg_temp.wid('Vino A Gamma'); c1 bigint; c2 bigint; c3 bigint; c4 bigint; c5 bigint; r text; r2 text; v16 uuid := pg_temp.vid('Vino A Gamma', 2016);
        cv1 bigint; cv2 bigint; ok1 text;
begin
  c1 := pg_temp.prop('grapes', 'wine', w, '[{"name":"Nebbiolo","percent":100}]');
  ok1 := pg_temp.dec(c1, 'accepted');
  c2 := pg_temp.prop('grapes', 'wine', w, '["Spanna"]');             -- sinonimo di Nebbiolo, senza percentuale
  r := pg_temp.dec(c2, 'accepted');
  perform pg_temp.rec(16, 'A.3 — composizione equivalente (Spanna = Nebbiolo, percentuale assente): nessun conflitto artificiale, la nuova sostituisce la precedente',
    ok1 like 'OK:%' and r like 'OK:%' and pg_temp.st(c1) = 'superseded' and pg_temp.st(c2) = 'accepted', coalesce(ok1, '') || '/' || coalesce(r, '') || '/' || pg_temp.st(c1));
  c3 := pg_temp.prop('grapes', 'wine', w, '[{"name":"Barbera","percent":100}]');
  perform pg_temp.salva('adm_confl', pg_temp.admin(format('select (select (a ->> ''conflitto_con'') from jsonb_array_elements(public.catalogo_admin_vino(%L) -> ''attributi'') a where (a ->> ''id'')::bigint = %s)', w, c3)));
  r := pg_temp.dec(c3, 'accepted');
  perform pg_temp.rec(17, 'A.3 — composizione INCOMPATIBILE (Barbera contro Nebbiolo): la decisione semplice è rifiutata (55000), l''accettata resta, la nuova resta proposta; il curatore vede il conflitto',
    r like '55000:%' and pg_temp.st(c2) = 'accepted' and pg_temp.st(c3) = 'proposed' and pg_temp.f('adm_confl') = 'OK:' || c2::text,
    r || '/' || pg_temp.f('adm_confl'));
  r2 := pg_temp.dec(c3, 'accepted_replacing');
  perform pg_temp.rec(18, 'A.3 — la sostituzione richiede la decisione esplicita «accepted_replacing»: la precedente passa a superata, la decisione è tracciata (evento con la rivendicazione contraddetta)',
    r2 like 'OK:%' and pg_temp.st(c3) = 'accepted' and pg_temp.st(c2) = 'superseded'
    and exists (select 1 from catalog.canonical_events e where e.action = 'review_attribute_claim' and e.entity_ref = c3::text
                  and (e.detail ->> 'incompatible_replaced') = 'true' and (e.detail ->> 'conflict_with') = c2::text and e.actor is not null),
    r2);
  -- percentuali che differiscono oltre l'arrotondamento sullo stesso vitigno = incompatibili; entro 0,5 = equivalenti
  c4 := pg_temp.prop('grapes', 'wine', w, '[{"name":"Barbera","percent":92}]');
  r := pg_temp.dec(c4, 'accepted');
  c5 := pg_temp.prop('grapes', 'wine', w, '[{"name":"Barbera","percent":99.8}]');
  r2 := pg_temp.dec(c5, 'accepted');
  perform pg_temp.rec(19, 'A.3 — stessa varietà con percentuali discordanti oltre l''arrotondamento (92 contro 100) è conflitto; entro 0,5 (99,8 contro 100) è equivalente',
    r like '55000:%' and r2 like 'OK:%' and pg_temp.st(c5) = 'accepted', r || '/' || r2);
  -- annate distinte: la composizione di annata è un altro soggetto; due annate diverse, due composizioni diverse, nessun conflitto
  cv1 := pg_temp.prop('grapes_vintage', 'vintage', v16, '[{"name":"Sangiovese"}]');
  r := pg_temp.dec(cv1, 'accepted');
  perform pg_temp.rec(20, 'A.3 — composizione di annata e composizione del vino sono soggetti distinti: l''una non entra in conflitto con l''altra',
    r like 'OK:%' and pg_temp.st(cv1) = 'accepted' and pg_temp.st(c5) = 'accepted', r);
end $$;
do $$
declare w uuid := pg_temp.wid('Vino A Alfa'); v16 uuid := pg_temp.vid('Vino A Alfa', 2016); v18 uuid := pg_temp.vid('Vino A Alfa', 2018);
        a bigint; b bigint; ra text; rb text;
begin
  a := pg_temp.prop('grapes_vintage', 'vintage', v16, '[{"name":"Nebbiolo"}]');
  b := pg_temp.prop('grapes_vintage', 'vintage', v18, '[{"name":"Barbera"}]');
  ra := pg_temp.dec(a, 'accepted');
  rb := pg_temp.dec(b, 'accepted');
  perform pg_temp.rec(21, 'A.3 — due annate dello stesso vino con composizioni diverse restano distinte: entrambe accettate senza conflitto',
    ra like 'OK:%' and rb like 'OK:%' and pg_temp.st(a) = 'accepted' and pg_temp.st(b) = 'accepted', ra || '/' || rb);
end $$;

-- ===================================================================================================
-- A.4 — porta generica e privilegi
-- ===================================================================================================
create function pg_temp.pc(p_attr text, p_sogg text, p_id uuid, p_val text) returns text language sql as $f$
  select pg_temp.cura(format('select catalog.propose_attribute_claim(%L, %L, %L, %L::jsonb, (select id from catalog.sources where code = ''VINEA-CURATORE''), null, ''evidenza di prova'', ''wi019a'')::text', p_attr, p_sogg, p_id, p_val)) $f$;
select pg_temp.rec(22, 'A.4 — nessun accesso diretto alla tabella delle rivendicazioni per curatore, caricatore, servizio, utenti e anonimi (verificato anche sulle colonne)',
  not exists (select 1 from unnest(array['catalog_curator', 'catalog_loader', 'service_role', 'authenticated', 'anon']) r,
                   unnest(array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p
               where has_table_privilege(r, 'catalog.attribute_claims', p) or (p in ('INSERT', 'UPDATE') and has_any_column_privilege(r, 'catalog.attribute_claims', p))),
  'ok');
select pg_temp.rec(23, 'A.4 — le conferme interne delle varianti (vintage_documented, format_documented) non si propongono dalla porta generica (42501)',
  pg_temp.pc('vintage_documented', 'vintage', pg_temp.vid('Vino A Gamma', 2016), '{"year":2016}') like '42501:%non si propone da questa porta%'
  and pg_temp.pc('format_documented', 'format', (select f.id from catalog.wine_formats f where f.vintage_id = pg_temp.vid('Vino A Gamma', 2016) limit 1), '{"volume_ml":750}') like '42501:%non si propone da questa porta%',
  pg_temp.pc('vintage_documented', 'vintage', pg_temp.vid('Vino A Gamma', 2016), '{"year":2016}'));
select pg_temp.rec(24, 'A.4 — forma e tipo: testo non testo, numero non numero, formati non interi, lista vuota, oggetto non oggetto → 23514; valori corretti passano',
  pg_temp.pc('declared_designation', 'wine', pg_temp.wid('Vino A Gamma'), '42') like '23514:%'
  and pg_temp.pc('declared_designation', 'wine', pg_temp.wid('Vino A Gamma'), '"   "') like '23514:%'
  and pg_temp.pc('declared_format_ml', 'wine', pg_temp.wid('Vino A Gamma'), '["x"]') like '23514:%'
  and pg_temp.pc('declared_format_ml', 'wine', pg_temp.wid('Vino A Gamma'), '[]') like '23514:%'
  and pg_temp.pc('declared_format_ml', 'wine', pg_temp.wid('Vino A Gamma'), '[750.5]') like '23514:%'
  and pg_temp.pc('alcohol_pct', 'vintage', pg_temp.vid('Vino A Gamma', 2016), '"alto"') like '23514:%'
  and pg_temp.pc('drinking_window', 'vintage', pg_temp.vid('Vino A Gamma', 2016), '"adesso"') like '23514:%'
  and pg_temp.pc('declared_designation', 'wine', pg_temp.wid('Vino A Gamma'), '"Barolo"') like 'OK:%'
  and pg_temp.pc('declared_format_ml', 'wine', pg_temp.wid('Vino A Gamma'), '[750, 1500]') like 'OK:%'
  and pg_temp.pc('alcohol_pct', 'vintage', pg_temp.vid('Vino A Gamma', 2016), '13.5') like 'OK:%',
  pg_temp.pc('declared_designation', 'wine', pg_temp.wid('Vino A Gamma'), '42'));
select pg_temp.rec(25, 'A.4 — i vitigni restano validati dalla stessa porta (nome mancante → 23514)',
  pg_temp.pc('grapes', 'wine', pg_temp.wid('Vino A Beta'), '[{"percent":50}]') like '23514:%', 'ok');
select pg_temp.rec(26, 'sicurezza — le funzioni nuove non hanno EXECUTE per i ruoli applicativi; impronta della promozione LWIN invariata; ledger delle fonti e proiezione intatti',
  not exists (select 1 from unnest(array['catalog.record_declares_variant(jsonb,integer,boolean,integer)', 'catalog.contribution_declares_variant(bigint,integer,boolean,integer)',
                                         'catalog.source_attributes_claims_propose(bigint,uuid,uuid,bigint,text,integer,jsonb)', 'catalog.grapes_signature(jsonb)',
                                         'catalog.grapes_equivalent(jsonb,jsonb)', 'catalog.grapes_conflict(bigint)']) f,
                   unnest(array['anon', 'authenticated', 'service_role', 'catalog_loader', 'catalog_curator']) r
               where has_function_privilege(r, f, 'execute'))
  and catalog.promotion_logic_fingerprint('lwin-conservative-v1') = '64e038526a78f44070a54498fd0ff607',
  catalog.promotion_logic_fingerprint('lwin-conservative-v1'));

-- ===================================================================================================
-- Rilievi delle revisioni indipendenti (identità del record, confezioni, due fonti, percentuali implicite, conferma interna, ortografia)
-- ===================================================================================================
create function pg_temp.plu(p_ext text, p_prod text, p_wine text, p_year integer, p_units integer) returns jsonb language sql as $f$
  select jsonb_set(pg_temp.pl(p_ext, p_prod, p_wine, p_year), '{format,units_per_pack}', to_jsonb(p_units)) $f$;
create function pg_temp.pl_s(p_ext text, p_prod text, p_wine text, p_year integer) returns jsonb language sql as $f$
  select jsonb_set(pg_temp.pl(p_ext, p_prod, p_wine, p_year), '{source_code}', '"SINT-S"') $f$;
-- seconda fonte sintetica, autorizzata
insert into catalog.sources (code, name, authorization_status, trust_tier, verified_at, license)
values ('SINT-S', 'Fonte sintetica S', 'authorized', 3, current_date, 'Uso di prova (fixture sintetica)');
create temp table cur_s (ext text primary key, payload jsonb not null) on commit drop;
create function pg_temp.revise_s(p_changes jsonb) returns void language plpgsql as $f$
declare v_run uuid; v_recs jsonb; v_n integer; v_k text;
begin
  for v_k in select jsonb_object_keys(p_changes) loop
    if jsonb_typeof(p_changes -> v_k) = 'null' then delete from cur_s where ext = v_k;
    else insert into cur_s values (v_k, p_changes -> v_k) on conflict (ext) do update set payload = excluded.payload; end if;
  end loop;
  select jsonb_agg(pg_temp.srow(ext, payload) order by ext), count(*) into v_recs, v_n from cur_s;
  v_run := (catalog.begin_import_run('SINT-S', md5(random()::text || clock_timestamp()::text) || md5(random()::text), 'sint-s-' || clock_timestamp()::text || '.snapshot', v_n, 'wi019a') ->> 'run_id')::uuid;
  perform catalog.stage_source_records(v_run, v_recs);
  perform catalog.finish_import_run(v_run, v_n, jsonb_build_object('test', true, 'allow_mass_removal', true, 'data_rows', v_n));
end;
$f$;

do $$
declare r text := '';
begin
  perform catalog.source_rule_register('SINT-S', 'v1', 'regola sintetica di prova S', 'wi019a');
  perform catalog.source_rule_approve('SINT-S', 'v1', 'wi019a');
  -- I1: identità che la fonte poi corregge (stessa annata, altro vino); U1: confezione da 6 pezzi; I2: dichiarata da DUE fonti
  perform pg_temp.revise(jsonb_build_object(
    'I1', pg_temp.pl('I1', 'Cantina I Uno', 'Vino I Uno', 2014),
    'U1', pg_temp.plu('U1', 'Cantina U Uno', 'Vino U Uno', 2014, 6),
    'I2', pg_temp.pl('I2', 'Cantina I Due', 'Vino I Due', 2013)));
  perform pg_temp.gen();
  r := r || pg_temp.decidi('I1', 'crea') || pg_temp.decidi('U1', 'crea') || pg_temp.decidi('I2', 'crea');
  perform catalog.set_native_publication(w.id, true, null, 'wi019a') from catalog.wines w where w.name in ('Vino I Uno', 'Vino U Uno', 'Vino I Due');
  perform pg_temp.salva('dec2', r);
end $$;
do $$
declare prima text; dopo text;
begin
  prima := pg_temp.vd('Vino I Uno', 2014);
  perform pg_temp.revise(jsonb_build_object('I1', pg_temp.pl('I1', 'Cantina I Altra', 'Vino I Altro', 2014)));
  dopo := pg_temp.vd('Vino I Uno', 2014) || '/' || pg_temp.fd('Vino I Uno', 2014, 750);
  perform pg_temp.rec(27, 'rilievo — il record dichiara annata e formato ma un ALTRO vino (la fonte lo ha corretto): la variante nata dal vecchio nome non è più sostenuta, neanche se l''annata resta uguale',
    prima = 'true' and dopo = 'false/false', prima || ' -> ' || dopo);
end $$;
select pg_temp.rec(28, 'rilievo — una confezione da 6 pezzi non sostiene il formato singolo 750 (l''annata resta sostenuta)',
  pg_temp.vd('Vino U Uno', 2014) = 'true' and pg_temp.fd('Vino U Uno', 2014, 750) = 'false',
  pg_temp.vd('Vino U Uno', 2014) || '/' || pg_temp.fd('Vino U Uno', 2014, 750));
do $$
declare ok1 boolean; ok2 boolean; ok3 boolean; ok4 boolean; ok5 boolean; n integer;
begin
  -- la seconda fonte dichiara la STESSA identità (Cantina I Due / Vino I Due 2013): stessa proposta condivisa
  -- S0 resta sempre nello snapshot (uno snapshot vuoto non si importa)
  perform pg_temp.revise_s(jsonb_build_object('S0', pg_temp.pl_s('S0', 'Cantina S Zero', 'Vino S Zero', 2000), 'S2', pg_temp.pl_s('S2', 'Cantina I Due', 'Vino I Due', 2013)));
  perform catalog.source_proposals_generate('SINT-S', 200, 0, 'wi019a');
  select count(*) into n from catalog.contribution_submissions u join catalog.source_proposal_evidence e on e.contribution_id = u.contribution_id
   where e.external_id = 'I2' and u.source_ref like 'src:SINT-S:%';
  ok1 := pg_temp.vd('Vino I Due', 2013) = 'true';
  -- la prima fonte sposta il suo record all'annata 2012: il 2013 resta sostenuto SOLO se la seconda fonte lo dichiara ancora
  perform pg_temp.revise(jsonb_build_object('I2', pg_temp.pl('I2', 'Cantina I Due', 'Vino I Due', 2012)));
  ok2 := pg_temp.vd('Vino I Due', 2013) = case when n > 0 then 'true' else 'false' end;
  -- anche la seconda fonte ritira il record: nessuno dichiara più il 2013
  perform pg_temp.revise_s(jsonb_build_object('S2', null));
  ok3 := pg_temp.vd('Vino I Due', 2013) = 'false';
  perform pg_temp.rec(29, 'rilievo — variante dichiarata da DUE fonti: la correzione di una non la fa cadere finché l''altra la dichiara; cade quando nessuna la dichiara più',
    n > 0 and ok1 and ok2 and ok3,
    n::text || '/' || ok1::text || '/' || ok2::text || '/' || ok3::text);
end $$;
select pg_temp.rec(30, 'rilievo — percentuali implicite: [X 60, Y] e [X, Y 60] sono incompatibili; [X 60, Y] e [X, Y 40] e l''ordine/le maiuscole dei nomi restano equivalenti',
  not catalog.grapes_equivalent('[{"name":"Barbera","percent":60},{"name":"Merlot"}]', '[{"name":"Barbera"},{"name":"Merlot","percent":60}]')
  and catalog.grapes_equivalent('[{"name":"Barbera","percent":60},{"name":"Merlot"}]', '[{"name":"Barbera"},{"name":"Merlot","percent":40}]')
  and catalog.grapes_equivalent('[{"name":"Merlot"},{"name":"BARBERA"}]', '[{"name":"barbera"},{"name":"merlot"}]')
  and catalog.grapes_equivalent('[{"name":"Spanna"}]', '[{"name":"Nebbiolo"}]')
  and not catalog.grapes_equivalent('[{"name":"Barbera","percent":90},{"name":"Merlot"}]', '[{"name":"Barbera"},{"name":"Merlot","percent":30}]'),
  '');
do $$
declare v16 uuid := pg_temp.vid('Vino A Gamma', 2016); c bigint; r text;
begin
  -- una conferma interna «proposta» da una fonte precedente alla migration non diventa una variante «verificata» dalla porta di decisione
  insert into catalog.attribute_claims (attribute_key, vintage_id, value, source_id, evidence_note)
  values ('vintage_documented', pg_temp.vid('Vino A Beta', 2016), '{"year":2016}', (select id from catalog.sources where code = 'SINT-R'), 'residuo di prova')
  returning id into c;
  r := pg_temp.dec(c, 'accepted');
  perform pg_temp.rec(31, 'rilievo — la decisione del curatore non accetta una conferma interna di variante (42501): la conferma indipendente nasce solo dalla porta controllata',
    r like '42501:%non si decide da questa porta%' and (select status from catalog.attribute_claims where id = c) = 'proposed', r);
end $$;
do $$
declare w uuid := pg_temp.wid('Vino A Delta'); c1 bigint; c2 bigint; r1 text; r2 text; n1 integer; n2 integer;
begin
  -- composizione respinta: la stessa composizione riscritta (sinonimo, ordine) non si riproporrebbe; qui si prova la memoria sulla porta generica del generatore
  c1 := pg_temp.prop('grapes', 'wine', w, '[{"name":"Nebbiolo"},{"name":"Barbera"}]');
  r1 := pg_temp.dec(c1, 'rejected');
  select count(*) into n1 from catalog.attribute_claims where wine_id = w and attribute_key = 'grapes';
  perform pg_temp.rec(32, 'rilievo — i testi della porta generica ammettono a capo e tabulazioni; un carattere di controllo vero è rifiutato (23514)',
    pg_temp.pc('tasting_notes', 'vintage', pg_temp.vid('Vino A Gamma', 2016), to_jsonb(E'riga uno\nriga due\tcon tab'::text)::text) like 'OK:%'
    and pg_temp.pc('tasting_notes', 'vintage', pg_temp.vid('Vino A Gamma', 2016), to_jsonb('x' || chr(7) || 'y')::text) like '23514:%'
    and r1 like 'OK:%' and n1 = 1,
    r1 || '/' || n1::text);
end $$;

select id, descrizione, passed, detail from esiti order by id;

rollback;
