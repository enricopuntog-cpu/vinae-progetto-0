-- WI-EXECUTION-15 / A (griglia wi015a): la proposta con consenso può riferirsi all'identità canonica interna (UUID), con o senza LWIN.
--
-- Si prova la porta `public.cellar_bottiglie_aggiungi` (nuovo parametro `p_catalogo_vino_id`) e la rivalidazione in
-- `catalog.contribution_identity`: LWIN da UUID, identità nativa senza LWIN, compatibilità del client precedente, UUID arbitrario,
-- non pubblicato, di un altro vino, di una fonte revocata, identità fusa, LWIN incoerente, scelta personale indipendente,
-- ritiro del consenso, impronte invariate, firma unica e privilegi. Dati SINTETICI (prefisso «Wi015a»).
-- SOLO stack Supabase locale/effimero. Tutto chiuso da ROLLBACK. Output: `id, descrizione, passed, detail`.

begin;

\set ON_ERROR_STOP on

do $$
begin
  if exists (select 1 from auth.users where email is null or email not like '%.test') then
    raise exception 'Guard wi015a: il database contiene utenti reali, griglia rifiutata.';
  end if;
  if (select count(*) from catalog.wines) <> 0 or (select count(*) from catalog.source_records) <> 0 then
    raise exception 'Guard wi015a: il catalogo canonico non e vuoto, griglia rifiutata.';
  end if;
end $$;

create temp table esiti (id integer primary key, descrizione text not null, passed boolean not null, detail text not null)
  on commit drop;
create temp table fx (k text primary key, v text) on commit drop;

create function pg_temp.rec(p_id integer, p_desc text, p_ok boolean, p_detail text default '')
returns void language sql as $f$ insert into esiti values (p_id, p_desc, coalesce(p_ok, false), coalesce(p_detail, '')) $f$;
create function pg_temp.f(p_k text) returns text language sql as $f$ select v from fx where k = p_k $f$;
create function pg_temp.salva(p_k text, p_v text) returns void language sql as $f$
  insert into fx values (p_k, p_v) on conflict (k) do update set v = excluded.v $f$;
create function pg_temp.come(p_ruolo text, p_uid uuid, p_sql text) returns text language plpgsql as $f$
declare v text;
begin
  perform set_config('request.jwt.claims',
    case when p_uid is null then '' else jsonb_build_object('sub', p_uid, 'role', p_ruolo)::text end, true);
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
create function pg_temp.utente(p_sql text, p_chi text default 'a') returns text language sql as $f$
  select pg_temp.come('authenticated', pg_temp.f(p_chi)::uuid, p_sql) $f$;

-- ---------------------------------------------------------------------------------------------
-- Fixture sintetiche
-- ---------------------------------------------------------------------------------------------
insert into auth.users (id, instance_id, aud, role, email, created_at)
select x.id::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', x.email, now() - interval '60 days'
  from (values ('30000000-0000-4000-8000-00000000000a', 'a@wi015a.test'),
               ('30000000-0000-4000-8000-00000000000b', 'b@wi015a.test')) x(id, email);
insert into public.profiles (id, username, dob)
select u.id, 'wi015a-' || right(u.id::text, 2), date '1980-01-01' from auth.users u where u.email like '%@wi015a.test'
on conflict (id) do nothing;
insert into fx values ('a', '30000000-0000-4000-8000-00000000000a'), ('b', '30000000-0000-4000-8000-00000000000b');

set local session_replication_role = replica;
delete from private.rate_limit_buckets;
set local session_replication_role = origin;
update catalog.intake_settings set user_proposals_enabled = true, user_daily_limit = 100;

insert into catalog.sources (code, name, license, authorization_status, trust_tier, verified_at)
values ('WI015A-FONTE', 'Fonte sintetica WI-015A', 'Uso di prova (fixture sintetica)', 'authorized', 2, current_date),
       ('WI015A-REVOCATA', 'Fonte sintetica poi revocata', 'Uso di prova (fixture sintetica)', 'authorized', 2, current_date);

do $$
declare
  v_src uuid := (select id from catalog.sources where code = 'LIVEX-LWIN7');
  t_it bigint;
  v_cand bigint;
  v_p uuid; v_p2 uuid;
  w_nat uuid; w_nasc uuid; w_lwin uuid; w_rev uuid; w_old uuid; w_altro uuid;
  s_ok uuid := (select id from catalog.sources where code = 'WI015A-FONTE');
  s_rev uuid := (select id from catalog.sources where code = 'WI015A-REVOCATA');
begin
  insert into catalog.territories (source_id, kind, name, name_key, natural_key) values (v_src, 'country', 'Italy', 'italy', 'w15a-it') returning id into t_it;
  v_p := catalog.add_manual_producer('Wi015a Produttore Alfa', t_it, 'wi015a', 'wi015a');
  v_p2 := catalog.add_manual_producer('Wi015a Produttore Beta', t_it, 'wi015a', 'wi015a');
  w_nat   := catalog.add_manual_wine(v_p, 'Vino Nativo Uno',   'Red', 'Wine', 'Still', null, null, null, 'wi015a', 'wi015a');
  w_nasc  := catalog.add_manual_wine(v_p, 'Vino Nativo Nascosto', 'Red', 'Wine', 'Still', null, null, null, 'wi015a', 'wi015a');
  w_lwin  := catalog.add_manual_wine(v_p2, 'Vino Con Codice', 'Red', 'Wine', 'Still', null, null, null, 'wi015a', 'wi015a');
  w_rev   := catalog.add_manual_wine(v_p2, 'Vino Di Fonte Revocata', 'Red', 'Wine', 'Still', null, null, null, 'wi015a', 'wi015a');
  w_old   := catalog.add_manual_wine(v_p, 'Vino Nativo Vecchio', 'Red', 'Wine', 'Still', null, null, null, 'wi015a', 'wi015a');
  w_altro := catalog.add_manual_wine(v_p, 'Un Altro Vino', 'Red', 'Wine', 'Still', null, null, null, 'wi015a', 'wi015a');
  perform catalog.set_native_publication(w, true, null, 'wi015a') from unnest(array[w_nat, w_lwin, w_rev, w_old, w_altro]) w;

  set local session_replication_role = replica;
  -- un vino con LWIN nasce da una promozione: la fixture gli dà il record di origine che il vincolo richiede
  insert into catalog.source_records (source_id, external_id, status, scope, payload, raw, content_hash, first_seen_run, changed_in_run)
  values (s_ok, '7654321', 'Live', 'wine', '{}'::jsonb, '{}'::jsonb, repeat('a', 64), gen_random_uuid(), gen_random_uuid()),
         (s_rev, '7654322', 'Live', 'wine', '{}'::jsonb, '{}'::jsonb, repeat('b', 64), gen_random_uuid(), gen_random_uuid());
  update catalog.wines w set lwin7 = '7654321', origin = 'promotion', source_id = r.source_id, source_record_id = r.id,
         native_published_at = null, native_published_by = null
    from catalog.source_records r where r.external_id = '7654321' and w.id = w_lwin;
  update catalog.wines w set lwin7 = '7654322', origin = 'promotion', source_id = r.source_id, source_record_id = r.id,
         native_published_at = null, native_published_by = null
    from catalog.source_records r where r.external_id = '7654322' and w.id = w_rev;
  -- la fonte poi revocata
  update catalog.sources set authorization_status = 'revoked' where id = s_rev;
  set local session_replication_role = origin;

  -- il vecchio confluisce in quello vigente con la procedura ufficiale di fusione
  v_cand := catalog.open_duplicate_candidate('wine', w_nat, w_old, 'wi015a', 'wi015a');
  perform catalog.review_duplicate_candidate(v_cand, 'same', 'wi015a', 'stesso vino (fixture)');
  -- il lato «a» è l'UUID minore: si conserva quello vigente (w_nat) e si scarta w_old
  perform catalog.merge_canonical_entity(v_cand, case when w_nat < w_old then 'a' else 'b' end, 'wi015a', 'fusione di prova');
  insert into fx values ('nat', w_nat::text), ('nasc', w_nasc::text), ('lwin', w_lwin::text), ('rev', w_rev::text),
    ('old', w_old::text), ('altro', w_altro::text);
end $$;

-- una porta per aggiungere la bottiglia con consenso; l'UUID è facoltativo come nel client reale
create function pg_temp.aggiungi(p_produttore text, p_nome text, p_annata integer, p_chiave text, p_lwin text, p_vino text,
  p_chi text default 'a', p_consenso text default 'manuale') returns text language sql as $f$
  select pg_temp.utente(format(
    'select public.cellar_bottiglie_aggiungi(%L, %L, %s, ''Piemonte'', ''Rosso'', ''0,75 L'', 1, %L, ''privata'', ''{}''::text[], null, null, %L, %L, null, null, %L)::text',
    p_produttore, p_nome, p_annata, p_chiave, p_consenso, p_lwin, p_vino), p_chi) $f$;
create function pg_temp.contributo(p_nome text, p_annata integer default null) returns record language sql as $f$
  select c.id, c.identity, c.match_kind, c.match_candidates, c.submissions_count
    from catalog.contributions c where c.identity ->> 'nome' = p_nome and (p_annata is null or (c.identity ->> 'annata')::int = p_annata) limit 1
$f$;

-- ---------------------------------------------------------------------------------------------
-- 1-3. Identità nativa SENZA LWIN: l'UUID entra nella proposta come indicazione al curatore
-- ---------------------------------------------------------------------------------------------
select pg_temp.salva('r1', pg_temp.aggiungi('Wi015a  PRODUTTORE alfa', 'vino nativo uno', 2018, 'wi015a-chiave-0001', null, pg_temp.f('nat')));
select pg_temp.rec(1, 'identità nativa senza LWIN: la proposta porta `vino_id`, mai un `lwin7`, e la offre al curatore come «identità dichiarata» probabile',
  pg_temp.f('r1') like 'OK:%' and (pg_temp.f('r1')::text like '%"catalogo": "ricevuta"%' or pg_temp.f('r1') like '%"catalogo":"ricevuta"%')
  and (select count(*) = 1 and bool_and(identity ->> 'vino_id' = pg_temp.f('nat') and not (identity ? 'lwin7')
          and match_kind = 'probabile'
          and match_candidates -> 0 ->> 'motivo' = 'identita_dichiarata' and match_candidates -> 0 ->> 'wine_id' = pg_temp.f('nat'))
        from catalog.contributions where identity ->> 'nome' = 'vino nativo uno'), pg_temp.f('r1'));
select pg_temp.rec(2, 'la proposta non crea alcun collegamento verificato e non promuove nulla: nessun `wine_links`, nessun vino nuovo',
  (select count(*) from catalog.wine_links) = 0 and (select count(*) from catalog.wines) = 6);
select pg_temp.rec(3, 'annata e formato restano quelli dichiarati dall''utente: l''indicazione è l''identità BASE, nessuna annata della scheda entra',
  (select identity ->> 'annata' = '2018' and not (identity ? 'vintage_id') and not (match_candidates -> 0 ? 'vintage_id')
     from catalog.contributions where identity ->> 'nome' = 'vino nativo uno')
  and (select identity ->> 'formato_ml' = '750' from catalog.contributions where identity ->> 'nome' = 'vino nativo uno'));

-- ---------------------------------------------------------------------------------------------
-- 4-6. LWIN: da UUID (barcode), da ricerca per nome, e compatibilità del client precedente
-- ---------------------------------------------------------------------------------------------
select pg_temp.salva('r4', pg_temp.aggiungi('Wi015a Produttore Beta', 'Vino Con Codice', 2015, 'wi015a-chiave-0004', null, pg_temp.f('lwin')));
select pg_temp.rec(4, 'LWIN da UUID (codice a barre): la proposta porta il `lwin7` della scheda, non l''UUID',
  pg_temp.f('r4') like 'OK:%'
  and (select count(*) = 1 and bool_and(identity ->> 'lwin7' = '7654321' and not (identity ? 'vino_id')
          and match_candidates -> 0 ->> 'motivo' = 'lwin_dichiarato' and match_candidates -> 0 ->> 'wine_id' = pg_temp.f('lwin'))
        from catalog.contributions where identity ->> 'nome' = 'Vino Con Codice'), pg_temp.f('r4'));
-- il client precedente (solo LWIN, senza UUID): stessa impronta, quindi stessa proposta, un secondo contributo
select pg_temp.salva('r5', pg_temp.aggiungi('Wi015a Produttore Beta', 'Vino Con Codice', 2015, 'wi015a-chiave-0005', '7654321', null, 'b'));
select pg_temp.rec(5, 'client precedente (solo LWIN, firma a 16 parametri): funziona e arriva alla STESSA proposta del nuovo client (stessa impronta)',
  pg_temp.f('r5') like 'OK:%'
  and (select count(*) = 1 and bool_and(submissions_count = 2) from catalog.contributions where identity ->> 'nome' = 'Vino Con Codice')
  and (select count(distinct user_id) = 2 from catalog.contribution_submissions s join catalog.contributions c on c.id = s.contribution_id
        where c.identity ->> 'nome' = 'Vino Con Codice'), pg_temp.f('r5'));
select pg_temp.salva('r6', pg_temp.utente(
  $q$select public.cellar_bottiglie_aggiungi('Wi015a Produttore Beta', 'Vino Con Codice', 2014, 'Piemonte', 'Rosso', '0,75 L', 1, 'wi015a-chiave-0006', 'privata', '{}'::text[], null, null, 'manuale', '7654321')::text$q$));
select pg_temp.rec(6, 'la firma a 14 parametri del client più vecchio (senza paese, regione dichiarata e UUID) funziona ancora e porta il LWIN',
  pg_temp.f('r6') like 'OK:%'
  and (select identity ->> 'lwin7' = '7654321' from catalog.contributions where identity ->> 'nome' = 'Vino Con Codice' and identity ->> 'annata' = '2014'), pg_temp.f('r6'));
-- LWIN esplicito e UUID dello stesso vino: coerenti
select pg_temp.salva('r7', pg_temp.utente(format(
  $q$select public.cellar_bottiglie_aggiungi('Wi015a Produttore Beta', 'Vino Con Codice', 2013, 'Piemonte', 'Rosso', '0,75 L', 1, 'wi015a-chiave-0007', 'privata', '{}'::text[], null, null, 'manuale', '7654321', null, null, %L)::text$q$, pg_temp.f('lwin'))));
select pg_temp.rec(7, 'LWIN esplicito e UUID dello stesso vino: coerenti, una sola indicazione (il `lwin7`)',
  pg_temp.f('r7') like 'OK:%'
  and (select identity ->> 'lwin7' = '7654321' and not (identity ? 'vino_id') from catalog.contributions where identity ->> 'nome' = 'Vino Con Codice' and identity ->> 'annata' = '2013'));

-- ---------------------------------------------------------------------------------------------
-- 8-13. UUID non ammissibili: la bottiglia c'è, la proposta parte senza l'indicazione
-- ---------------------------------------------------------------------------------------------
select pg_temp.salva('r8', pg_temp.aggiungi('Wi015a Produttore Alfa', 'Un Altro Vino', 2017, 'wi015a-chiave-0008', null, pg_temp.f('nat')));
select pg_temp.rec(8, 'UUID di un ALTRO vino (nome diverso): ignorato, bottiglia e consenso restano; nessuna indicazione',
  pg_temp.f('r8') like 'OK:%'
  and (select not (identity ? 'vino_id') and not (identity ? 'lwin7') from catalog.contributions where identity ->> 'nome' = 'Un Altro Vino' and identity ->> 'annata' = '2017'), pg_temp.f('r8'));
select pg_temp.salva('r9', pg_temp.aggiungi('Wi015a Produttore Alfa', 'Vino Nativo Uno', 2016, 'wi015a-chiave-0009', null, 'a1b2c3d4-0000-4000-8000-000000000001'));
select pg_temp.rec(9, 'UUID formalmente valido ma sconosciuto: ignorato; la proposta parte senza indicazione',
  pg_temp.f('r9') like 'OK:%'
  and (select not (identity ? 'vino_id') from catalog.contributions where identity ->> 'nome' = 'Vino Nativo Uno' and identity ->> 'annata' = '2016'));
select pg_temp.salva('r10', pg_temp.aggiungi('Wi015a Produttore Alfa', 'Vino Nativo Nascosto', 2016, 'wi015a-chiave-0010', null, pg_temp.f('nasc')));
select pg_temp.rec(10, 'identità nativa NON pubblicata: ignorata (non è visibile agli utenti)',
  pg_temp.f('r10') like 'OK:%'
  and (select not (identity ? 'vino_id') from catalog.contributions where identity ->> 'nome' = 'Vino Nativo Nascosto'));
select pg_temp.salva('r11', pg_temp.aggiungi('Wi015a Produttore Beta', 'Vino Di Fonte Revocata', 2016, 'wi015a-chiave-0011', null, pg_temp.f('rev')));
select pg_temp.rec(11, 'identità di una fonte REVOCATA: ignorata, non porta né UUID né LWIN',
  pg_temp.f('r11') like 'OK:%'
  and (select not (identity ? 'vino_id') and not (identity ? 'lwin7') from catalog.contributions where identity ->> 'nome' = 'Vino Di Fonte Revocata'));
select pg_temp.salva('r12', pg_temp.aggiungi('Wi015a Produttore Alfa', 'Vino Nativo Vecchio', 2016, 'wi015a-chiave-0012', null, pg_temp.f('old')));
select pg_temp.rec(12, 'identità FUSA: l''UUID vecchio si risolve nell''identità vigente, ma solo se produttore e nome della bottiglia sono quelli della scheda vigente (qui no: nome diverso)',
  pg_temp.f('r12') like 'OK:%'
  and (select not (identity ? 'vino_id') from catalog.contributions where identity ->> 'nome' = 'Vino Nativo Vecchio'));
select pg_temp.salva('r13', pg_temp.aggiungi('Wi015a Produttore Alfa', 'Vino Nativo Uno', 2012, 'wi015a-chiave-0013', null, pg_temp.f('old')));
select pg_temp.rec(13, 'identità FUSA con il nome della scheda vigente: la proposta porta l''UUID VIGENTE, non quello fuso',
  pg_temp.f('r13') like 'OK:%'
  and (select identity ->> 'vino_id' = pg_temp.f('nat') from catalog.contributions where identity ->> 'nome' = 'Vino Nativo Uno' and identity ->> 'annata' = '2012'));
-- LWIN esplicito diverso dalla scheda dell'UUID: nessuna delle due indicazioni è affidabile
select pg_temp.salva('r14', pg_temp.utente(format(
  $q$select public.cellar_bottiglie_aggiungi('Wi015a Produttore Beta', 'Vino Con Codice', 2011, 'Piemonte', 'Rosso', '0,75 L', 1, 'wi015a-chiave-0014', 'privata', '{}'::text[], null, null, 'manuale', '1111111', null, null, %L)::text$q$, pg_temp.f('lwin'))));
select pg_temp.rec(14, 'LWIN esplicito incoerente con la scheda dell''UUID: la bottiglia si crea, la proposta non porta l''LWIN dichiarato di un altro vino',
  pg_temp.f('r14') like 'OK:%'
  and (select coalesce(identity ->> 'lwin7', '') <> '1111111' from catalog.contributions where identity ->> 'nome' = 'Vino Con Codice' and identity ->> 'annata' = '2011'), pg_temp.f('r14'));

-- ---------------------------------------------------------------------------------------------
-- 15-17. Senza consenso nulla viaggia; la scelta personale è indipendente dalla proposta
-- ---------------------------------------------------------------------------------------------
select pg_temp.salva('n0', (select count(*)::text from catalog.contribution_submissions));
select pg_temp.salva('r15', pg_temp.aggiungi('Wi015a Produttore Alfa', 'Vino Nativo Uno', 2010, 'wi015a-chiave-0015', null, pg_temp.f('nat'), 'a', null));
select pg_temp.rec(15, 'senza consenso l''UUID non viaggia e non nasce alcuna proposta',
  pg_temp.f('r15') like 'OK:%'
  and not exists (select 1 from catalog.contributions where identity ->> 'nome' = 'Vino Nativo Uno' and identity ->> 'annata' = '2010')
  and (select count(*)::text from catalog.contribution_submissions) = pg_temp.f('n0'));

select pg_temp.salva('slug1', (select w.slug from public.wines w join public.bottle_units bu on bu.wine_id = w.id
  where bu.owner_id = pg_temp.f('a')::uuid and w.annata = 2010 limit 1));
select pg_temp.salva('sc1', pg_temp.utente(format('select public.cellar_catalogo_scegli(%L, %L)', pg_temp.f('slug1'), pg_temp.f('nat'))));
update catalog.public_projection_settings set enabled = true;
select pg_temp.salva('sc2', pg_temp.utente(format('select public.cellar_catalogo_scegli(%L, %L)', pg_temp.f('slug1'), pg_temp.f('nat'))));
select pg_temp.rec(16, 'la scelta personale (UUID) resta una scelta privata: non crea proposta né collegamento, e non è evidenza per nessuno',
  pg_temp.f('sc2') = 'OK:' || pg_temp.f('nat')
  and (select count(*) from public.wine_catalog_selections where owner_id = pg_temp.f('a')::uuid) = 1
  and not exists (select 1 from catalog.contributions where identity ->> 'nome' = 'Vino Nativo Uno' and identity ->> 'annata' = '2010')
  and (select count(*) from catalog.wine_links) = 0, concat_ws(' | ', pg_temp.f('sc1'), pg_temp.f('sc2')));

-- ritiro del consenso: la proposta dell'utente si ritira, la scelta personale resta; nessun altro può ritirarla
select pg_temp.salva('sub1', (select s.id::text from catalog.contribution_submissions s join catalog.contributions c on c.id = s.contribution_id
  where c.identity ->> 'nome' = 'vino nativo uno' and s.user_id = pg_temp.f('a')::uuid limit 1));
select pg_temp.salva('rit_b', pg_temp.utente(format('select public.catalogo_proposta_ritira(%s)', pg_temp.f('sub1')), 'b'));
select pg_temp.salva('rit_a', pg_temp.utente(format('select public.catalogo_proposta_ritira(%s)', pg_temp.f('sub1')), 'a'));
select pg_temp.rec(17, 'il ritiro del consenso: un altro utente non può ritirare; il proprietario sì, e la sua scelta personale non cambia',
  pg_temp.f('rit_b') <> 'OK:true' and pg_temp.f('rit_a') = 'OK:true'
  and (select count(*) from public.wine_catalog_selections where owner_id = pg_temp.f('a')::uuid) = 1,
  concat_ws(' | ', pg_temp.f('rit_b'), pg_temp.f('rit_a')));

-- ---------------------------------------------------------------------------------------------
-- 18-22. Rivalidazione per QUALUNQUE ingresso della proposta (`catalogo_proponi`) e invarianti
-- ---------------------------------------------------------------------------------------------
create function pg_temp.prova_identita(p_dati jsonb) returns text language plpgsql as $f$
begin
  perform catalog.contribution_identity(p_dati);
  return 'OK';
exception when others then
  return sqlstate;
end;
$f$;
create function pg_temp.identita(p_dati jsonb) returns jsonb language sql as $f$ select catalog.contribution_identity(p_dati) $f$;

select pg_temp.rec(18, 'ingresso diretto: un `vino_id` che non corrisponde a produttore e nome è rifiutato dal database (22023), non accettato perché valido',
  pg_temp.prova_identita(jsonb_build_object('produttore', 'Wi015a Produttore Alfa', 'nome', 'Un Altro Vino', 'vino_id', pg_temp.f('nat'))) = '22023'
  and pg_temp.prova_identita(jsonb_build_object('produttore', 'Wi015a Produttore Alfa', 'nome', 'Vino Nativo Uno', 'vino_id', pg_temp.f('nat'))) = 'OK');
select pg_temp.rec(19, 'ingresso diretto: UUID sconosciuto, malformato, non testuale, non pubblicato o di fonte revocata sono rifiutati (22023)',
  pg_temp.prova_identita(jsonb_build_object('produttore', 'P', 'nome', 'N', 'vino_id', 'a1b2c3d4-0000-4000-8000-000000000001')) = '22023'
  and pg_temp.prova_identita(jsonb_build_object('produttore', 'P', 'nome', 'N', 'vino_id', 'non-un-uuid')) = '22023'
  and pg_temp.prova_identita(jsonb_build_object('produttore', 'P', 'nome', 'N', 'vino_id', 42)) = '22023'
  and pg_temp.prova_identita(jsonb_build_object('produttore', 'Wi015a Produttore Alfa', 'nome', 'Vino Nativo Nascosto', 'vino_id', pg_temp.f('nasc'))) = '22023'
  and pg_temp.prova_identita(jsonb_build_object('produttore', 'Wi015a Produttore Beta', 'nome', 'Vino Di Fonte Revocata', 'vino_id', pg_temp.f('rev'))) = '22023'
  and pg_temp.prova_identita(jsonb_build_object('produttore', 'Wi015a Produttore Alfa', 'nome', 'Vino Nativo Uno', 'vino_id', null)) = 'OK');
select pg_temp.rec(20, 'ingresso diretto: `lwin7` e `vino_id` insieme devono indicare la stessa identità; un LWIN su una scheda senza LWIN è incoerente (22023)',
  pg_temp.prova_identita(jsonb_build_object('produttore', 'Wi015a Produttore Beta', 'nome', 'Vino Con Codice', 'vino_id', pg_temp.f('lwin'), 'lwin7', '7654321')) = 'OK'
  and pg_temp.prova_identita(jsonb_build_object('produttore', 'Wi015a Produttore Beta', 'nome', 'Vino Con Codice', 'vino_id', pg_temp.f('lwin'), 'lwin7', '1111111')) = '22023'
  and pg_temp.prova_identita(jsonb_build_object('produttore', 'Wi015a Produttore Alfa', 'nome', 'Vino Nativo Uno', 'vino_id', pg_temp.f('nat'), 'lwin7', '7654321')) = '22023');
select pg_temp.rec(21, 'normalizzazione: con LWIN vigente l''UUID diventa `lwin7` (niente `vino_id`); senza LWIN resta `vino_id`; un UUID fuso diventa quello vigente',
  pg_temp.identita(jsonb_build_object('produttore', 'Wi015a Produttore Beta', 'nome', 'Vino Con Codice', 'vino_id', pg_temp.f('lwin')))
    = jsonb_build_object('produttore', 'Wi015a Produttore Beta', 'nome', 'Vino Con Codice', 'lwin7', '7654321')
  and pg_temp.identita(jsonb_build_object('produttore', 'Wi015a Produttore Alfa', 'nome', 'Vino Nativo Uno', 'vino_id', upper(pg_temp.f('old'))))
    = jsonb_build_object('produttore', 'Wi015a Produttore Alfa', 'nome', 'Vino Nativo Uno', 'vino_id', pg_temp.f('nat')));

-- ingresso pubblico `catalogo_proponi` con `vino_id` non valido: non entra nulla
select pg_temp.salva('n1', (select count(*)::text from catalog.contribution_submissions));
select pg_temp.salva('p1', pg_temp.utente(format(
  $q$select public.catalogo_proponi('manuale', jsonb_build_object('produttore', 'Wi015a Produttore Alfa', 'nome', 'Un Altro Vino', 'vino_id', %L), true, %L)$q$,
  pg_temp.f('nat'), pg_temp.f('slug1'))));
select pg_temp.rec(22, 'ingresso pubblico `catalogo_proponi` con `vino_id` incoerente: nessuna proposta registrata',
  pg_temp.f('p1') <> 'OK:ricevuta' and (select count(*)::text from catalog.contribution_submissions) = pg_temp.f('n1'), pg_temp.f('p1'));

-- ---------------------------------------------------------------------------------------------
-- 23-26. Invarianti: firma unica, privilegi, impronte e fingerprint
-- ---------------------------------------------------------------------------------------------
select pg_temp.rec(23, 'una sola firma di `cellar_bottiglie_aggiungi` (nessun overload ambiguo per PostgREST)',
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'cellar_bottiglie_aggiungi') = 1);
select pg_temp.rec(24, 'privilegi: la porta solo ad `authenticated`; l''helper di validazione e la porta di identità a nessun ruolo client',
  has_function_privilege('authenticated', 'public.cellar_bottiglie_aggiungi(text,text,integer,text,text,text,integer,text,public.bottle_unit_visibilita,text[],integer,timestamptz,text,text,text,text,uuid)', 'execute')
  and not has_function_privilege('anon', 'public.cellar_bottiglie_aggiungi(text,text,integer,text,text,text,integer,text,public.bottle_unit_visibilita,text[],integer,timestamptz,text,text,text,text,uuid)', 'execute')
  and not has_function_privilege('service_role', 'public.cellar_bottiglie_aggiungi(text,text,integer,text,text,text,integer,text,public.bottle_unit_visibilita,text[],integer,timestamptz,text,text,text,text,uuid)', 'execute')
  and not has_function_privilege('authenticated', 'private.catalogo_identita_per_proposta(uuid,text,text)', 'execute')
  and not has_function_privilege('anon', 'private.catalogo_identita_per_proposta(uuid,text,text)', 'execute')
  and not has_function_privilege('authenticated', 'catalog.contribution_identity(jsonb)', 'execute'));
select pg_temp.rec(25, 'le impronte delle proposte senza `vino_id` sono quelle di prima (stessa formula): nessuna proposta esistente si sdoppia',
  (select bool_and(c.identity_hash = md5(public.vini_normalizza(c.identity ->> 'produttore') || chr(31)
         || public.vini_normalizza(c.identity ->> 'nome') || chr(31)
         || coalesce(c.identity ->> 'annata', case when (c.identity ->> 'non_millesimato')::boolean then 'nv' else '' end)
         || chr(31) || coalesce(c.identity ->> 'formato_ml', '') || chr(31) || coalesce(c.identity ->> 'lwin7', '')))
     from catalog.contributions c where not (c.identity ? 'vino_id')));
select pg_temp.rec(26, 'l''impronta della logica di promozione LWIN non è cambiata',
  catalog.promotion_logic_fingerprint('lwin-conservative-v1') = '64e038526a78f44070a54498fd0ff607',
  catalog.promotion_logic_fingerprint('lwin-conservative-v1'));
select pg_temp.rec(27, 'nessun dato personale nelle proposte: l''identità ha solo i campi dell''elenco chiuso',
  (select bool_and((select bool_and(k in ('produttore','nome','paese','regione','denominazione','tipo','annata','non_millesimato','formato_ml','lwin7','vino_id'))
                      from jsonb_object_keys(c.identity) k)) from catalog.contributions c));

select id, descrizione, passed, detail from esiti order by id;
rollback;
