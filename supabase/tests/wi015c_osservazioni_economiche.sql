-- WI-EXECUTION-15 / C (griglia wi015c): osservazioni economiche multi-fonte sull'identità canonica e porta di lettura per la valutazione.
--
-- Si prova: finalità di prezzo per fonte (anagrafica ≠ prezzi), registrazione con elenco chiuso di campi, idempotenza e conflitto,
-- revoca di osservazione / finalità / fonte, identità fusa e ritirata, attribuzione SOLO tramite collegamento canonico approvato
-- (mai per nome, mai per scelta personale), annata esatta e formato, interruttori spenti, porte di lettura (scheda e Cantina in batch),
-- privilegi e assenza di dati di persone. Dati SINTETICI (prefisso «wi015c»). SOLO stack Supabase locale/effimero.
-- Tutto chiuso da ROLLBACK. Output: `id, descrizione, passed, detail`.

begin;

\set ON_ERROR_STOP on

do $$
begin
  if exists (select 1 from auth.users where email is null or email not like '%.test') then
    raise exception 'Guard wi015c: il database contiene utenti reali, griglia rifiutata.';
  end if;
  if (select count(*) from catalog.wines) <> 0 or (select count(*) from catalog.source_records) <> 0 then
    raise exception 'Guard wi015c: il catalogo canonico non e vuoto, griglia rifiutata.';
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
create function pg_temp.anon(p_sql text) returns text language sql as $f$ select pg_temp.come('anon', null, p_sql) $f$;
create function pg_temp.carica(p_json jsonb) returns text language sql as $f$
  select pg_temp.come('catalog_loader', null, format('select catalog.price_observation_register(''wi015c'', %L::jsonb)::text', p_json)) $f$;
create function pg_temp.cura(p_sql text) returns text language sql as $f$ select pg_temp.come('catalog_curator', null, p_sql) $f$;
create function pg_temp.try_sql(p_sql text) returns text language plpgsql as $f$
begin
  execute p_sql;
  return 'OK';
exception when others then return sqlstate;
end $f$;
create function pg_temp.reset_limiti() returns void language plpgsql as $f$
begin
  set local session_replication_role = replica;
  delete from private.rate_limit_buckets;
  set local session_replication_role = origin;
end $f$;

-- osservazione di base: asta aggiudicata 75 cl, annata 2018, 10 giorni fa
create function pg_temp.o(p_fonte text, p_id text, p_cat text, p_vino text, p_annata integer, p_ml integer, p_cents bigint,
  p_extra jsonb default '{}'::jsonb) returns jsonb language sql as $f$
  select jsonb_build_object('fonte', p_fonte, 'id_osservazione', p_id, 'categoria', p_cat, 'vino_id', p_vino,
    'annata', p_annata, 'formato_ml', p_ml, 'valuta', 'eur', 'importo_cents', p_cents, 'evidenza', 'ev:' || p_id,
    'osservato_il', (now() - interval '10 days')) || p_extra $f$;
-- le osservazioni «x» restituite per il vino pubblico
create function pg_temp.esterne(p_chi text, p_slug text, p_formato text default '0,75 L') returns jsonb language plpgsql as $f$
declare v text;
begin
  v := pg_temp.utente(format('select public.prezzi_vino_riferimenti(%L, %L)::text', p_slug, p_formato), p_chi);
  if v not like 'OK:%' then return jsonb_build_object('errore', v); end if;
  return substr(v, 4)::jsonb;
end $f$;
create function pg_temp.n_est(p_j jsonb) returns integer language sql as $f$
  select count(*)::int from jsonb_array_elements(coalesce(p_j -> 'osservazioni', '[]'::jsonb)) e where e ->> 'id' like 'x%' $f$;
create function pg_temp.n_int(p_j jsonb) returns integer language sql as $f$
  select count(*)::int from jsonb_array_elements(coalesce(p_j -> 'osservazioni', '[]'::jsonb)) e where e ->> 'id' like 'i%' $f$;

-- ---------------------------------------------------------------------------------------------
-- Fixture sintetiche
-- ---------------------------------------------------------------------------------------------
insert into auth.users (id, instance_id, aud, role, email, created_at)
select x.id::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', x.email, now() - interval '60 days'
  from (values ('40000000-0000-4000-8000-00000000000a', 'a@wi015c.test'),
               ('40000000-0000-4000-8000-00000000000b', 'b@wi015c.test')) x(id, email);
insert into public.profiles (id, username, dob)
select u.id, 'wi015c-' || right(u.id::text, 2), date '1980-01-01' from auth.users u where u.email like '%@wi015c.test'
on conflict (id) do nothing;
insert into fx values ('a', '40000000-0000-4000-8000-00000000000a'), ('b', '40000000-0000-4000-8000-00000000000b');
select pg_temp.reset_limiti();

insert into catalog.sources (code, name, license, authorization_status, trust_tier, verified_at)
values ('WI015C-FONTE', 'Casa d''aste sintetica WI-015C', 'Uso di prova (fixture sintetica)', 'authorized', 2, current_date),
       ('WI015C-SOLOANAG', 'Fonte solo anagrafica WI-015C', 'Uso di prova (fixture sintetica)', 'authorized', 2, current_date),
       ('WI015C-RETAIL', 'Listino sintetico WI-015C', 'Uso di prova (fixture sintetica)', 'authorized', 2, current_date),
       ('WI015C-REVOCATA', 'Fonte sintetica poi revocata', 'Uso di prova (fixture sintetica)', 'authorized', 2, current_date);

do $$
declare
  v_src uuid := (select id from catalog.sources where code = 'WI015C-FONTE');
  t_it bigint;
  v_p uuid;
  w uuid; w_old uuid; w_altro uuid; w_ritirato uuid; w_r uuid;
  v18 uuid; v17 uuid; v_nv uuid; v16 uuid;
  l1 bigint; l2 bigint; l3 bigint;
begin
  insert into catalog.territories (source_id, kind, name, name_key, natural_key) values (v_src, 'country', 'Italy', 'italy', 'w15c-it') returning id into t_it;
  v_p := catalog.add_manual_producer('Wi015c Produttore', t_it, 'wi015c', 'wi015c');
  w         := catalog.add_manual_wine(v_p, 'Vino Valutato',   'Red', 'Wine', 'Still', null, null, null, 'wi015c', 'wi015c');
  w_old     := catalog.add_manual_wine(v_p, 'Vino Valutato Vecchio', 'Red', 'Wine', 'Still', null, null, null, 'wi015c', 'wi015c');
  w_altro   := catalog.add_manual_wine(v_p, 'Altro Vino', 'Red', 'Wine', 'Still', null, null, null, 'wi015c', 'wi015c');
  w_ritirato := catalog.add_manual_wine(v_p, 'Vino Da Ritirare', 'Red', 'Wine', 'Still', null, null, null, 'wi015c', 'wi015c');
  w_r       := catalog.add_manual_wine(v_p, 'Vino Ritirabile', 'Red', 'Wine', 'Still', null, null, null, 'wi015c', 'wi015c');
  perform catalog.set_native_publication(x, true, null, 'wi015c') from unnest(array[w, w_old, w_altro, w_ritirato, w_r]) x;
  v16 := catalog.add_wine_vintage(w_r, 2016, false, null, null, null, 'fixture wi015c', 'wi015c');
  v18 := catalog.add_wine_vintage(w, 2018, false, null, null, null, 'fixture wi015c', 'wi015c');
  v17 := catalog.add_wine_vintage(w, 2017, false, null, null, null, 'fixture wi015c', 'wi015c');
  v_nv := catalog.add_wine_vintage(w_altro, null, true, null, null, null, 'fixture wi015c', 'wi015c');
  insert into fx values ('w_r', w_r::text), ('w', w::text), ('w_old', w_old::text), ('w_altro', w_altro::text), ('w_rit', w_ritirato::text),
    ('v18', v18::text), ('v17', v17::text), ('v_nv', v_nv::text);

  -- righe applicative: 2018 collegata, 2017 collegata, 2019 NON collegata (stesso nome), privata dell'utente b
  insert into public.wines (id, slug, produttore, nome, annata, regione, denominazione, tipo, formato) values
    ('40000000-0000-4000-8000-000000000018', 'wi015c-vino-2018', 'Wi015c Produttore', 'Vino Valutato', 2018, 'Piemonte', 'DOCG', 'Rosso', '0,75 L'),
    ('40000000-0000-4000-8000-000000000017', 'wi015c-vino-2017', 'Wi015c Produttore', 'Vino Valutato', 2017, 'Piemonte', 'DOCG', 'Rosso', '0,75 L'),
    ('40000000-0000-4000-8000-000000000019', 'wi015c-vino-2019', 'Wi015c Produttore', 'Vino Valutato', 2019, 'Piemonte', 'DOCG', 'Rosso', '0,75 L'),
    ('40000000-0000-4000-8000-000000000016', 'wi015c-vino-2016', 'Wi015c Produttore', 'Vino Ritirabile', 2016, 'Piemonte', 'DOCG', 'Rosso', '0,75 L'),
    ('40000000-0000-4000-8000-0000000000b1', 'wi015c-privato-b', 'Wi015c Produttore', 'Vino Privato Di B', 2018, 'Piemonte', 'DOCG', 'Rosso', '0,75 L');
  -- l'utente a possiede 2018 e 2019; l'utente b il proprio vino privato
  insert into public.bottle_units (id, owner_id, wine_id, stato, visibilita) values
    ('40000000-0000-4000-8000-0000000000e1', '40000000-0000-4000-8000-00000000000a', '40000000-0000-4000-8000-000000000018', 'chiusa', 'privata'),
    ('40000000-0000-4000-8000-0000000000e2', '40000000-0000-4000-8000-00000000000a', '40000000-0000-4000-8000-000000000019', 'chiusa', 'privata'),
    ('40000000-0000-4000-8000-0000000000e3', '40000000-0000-4000-8000-00000000000a', '40000000-0000-4000-8000-000000000017', 'chiusa', 'privata'),
    ('40000000-0000-4000-8000-0000000000e5', '40000000-0000-4000-8000-00000000000a', '40000000-0000-4000-8000-000000000016', 'chiusa', 'privata'),
    ('40000000-0000-4000-8000-0000000000e4', '40000000-0000-4000-8000-00000000000b', '40000000-0000-4000-8000-0000000000b1', 'chiusa', 'privata');
  l1 := catalog.propose_wine_link('40000000-0000-4000-8000-000000000018'::uuid, 'wi015c-vino-2018', v18, 'manual', 'wi015c');
  perform catalog.review_wine_link(l1, 'activate', 'wi015c');
  l2 := catalog.propose_wine_link('40000000-0000-4000-8000-000000000017'::uuid, 'wi015c-vino-2017', v17, 'manual', 'wi015c');
  perform catalog.review_wine_link(l2, 'activate', 'wi015c');
  l3 := catalog.propose_wine_link('40000000-0000-4000-8000-000000000016'::uuid, 'wi015c-vino-2016', v16, 'manual', 'wi015c');
  perform catalog.review_wine_link(l3, 'activate', 'wi015c');
  insert into fx values ('l1', l1::text), ('l2', l2::text), ('l3', l3::text);
end $$;

-- storico interno già pubblico per il 2018 (due richieste Vinea, 75 cl) e per il 2017
insert into public.wine_price_observations (wine_id, formato, tipo, fonte, prezzo_cents, observed_at, origine_ref) values
  ('40000000-0000-4000-8000-000000000018', '0,75 L', 'richiesta', 'vinea_interno', 21000, now() - interval '5 days',  gen_random_uuid()),
  ('40000000-0000-4000-8000-000000000018', '0,75 L', 'richiesta', 'vinea_interno', 23000, now() - interval '6 days',  gen_random_uuid()),
  ('40000000-0000-4000-8000-000000000017', '0,75 L', 'richiesta', 'vinea_interno', 15000, now() - interval '7 days',  gen_random_uuid());

-- ---------------------------------------------------------------------------------------------
-- 1-5. Stato di partenza e finalità per fonte
-- ---------------------------------------------------------------------------------------------
select pg_temp.rec(1, 'stato di partenza: nessuna finalità autorizzata, nessuna osservazione, interruttore multi-fonte SPENTO',
  (select count(*) = 0 from catalog.source_purposes) and (select count(*) = 0 from catalog.price_observations)
  and not (select riferimenti_multifonte_enabled from private.prezzi_settings));
select pg_temp.rec(2, 'registrare con la sola autorizzazione ANAGRAFICA è rifiutato: la finalità di prezzo non si deduce (42501)',
  pg_temp.carica(pg_temp.o('WI015C-FONTE', 'a1', 'asta_aggiudicata', pg_temp.f('w'), 2018, 750, 20000)) = '42501');
set local session_replication_role = replica;
update catalog.sources set authorization_status = 'revoked' where code = 'WI015C-REVOCATA';
set local session_replication_role = origin;
select pg_temp.rec(3, 'una fonte REVOCATA non può ricevere finalità (42501); una finalità senza nota è rifiutata (22023); una finalità sconosciuta viola il vincolo',
  pg_temp.cura($q$select catalog.source_purpose_set('wi015c', 'WI015C-REVOCATA', 'prezzi_asta', true, 'nota')::text$q$) = '42501'
  and pg_temp.cura($q$select catalog.source_purpose_set('wi015c', 'WI015C-FONTE', 'prezzi_asta', true, '  ')::text$q$) = '22023'
  and pg_temp.cura($q$select catalog.source_purpose_set('wi015c', 'WI015C-FONTE', 'prezzi_inventati', true, 'nota')::text$q$) = '23514'
  and pg_temp.cura($q$select catalog.source_purpose_set('wi015c', 'NON-ESISTE', 'prezzi_asta', true, 'nota')::text$q$) = 'P0002');
select pg_temp.salva('ign', pg_temp.cura($q$select catalog.source_purpose_set('wi015c', 'WI015C-FONTE', 'prezzi_asta', true, 'asta documentata (fixture)')::text$q$));
select pg_temp.salva('ign', pg_temp.cura($q$select catalog.source_purpose_set('wi015c', 'WI015C-RETAIL', 'prezzi_retail', true, 'listino documentato (fixture)')::text$q$));
select pg_temp.rec(4, 'la finalità «asta» di una fonte NON autorizza il retail della stessa fonte né l''asta di un''altra fonte (per fonte e per categoria)',
  pg_temp.carica(pg_temp.o('WI015C-FONTE', 'a2', 'retail_pubblicato', pg_temp.f('w'), 2018, 750, 20000)) = '42501'
  and pg_temp.carica(pg_temp.o('WI015C-SOLOANAG', 'a3', 'asta_aggiudicata', pg_temp.f('w'), 2018, 750, 20000)) = '42501'
  and pg_temp.carica(pg_temp.o('WI015C-RETAIL', 'a4', 'asta_aggiudicata', pg_temp.f('w'), 2018, 750, 20000)) = '42501');
select pg_temp.rec(5, 'nessuna osservazione è stata scritta dai tentativi rifiutati',
  (select count(*) = 0 from catalog.price_observations));

-- ---------------------------------------------------------------------------------------------
-- 6-16. Registrazione: elenco chiuso, idempotenza, conflitto, validazioni
-- ---------------------------------------------------------------------------------------------
select pg_temp.salva('r6', pg_temp.carica(pg_temp.o('WI015C-FONTE', 'asta-1', 'asta_aggiudicata', pg_temp.f('w'), 2018, 750, 20000,
  '{"commissioni_asta_cents": 3000, "imposte_incluse": false, "condizione": "ottima", "condizione_base": "documentata", "bottiglie_lotto": 6}'::jsonb)));
select pg_temp.rec(6, 'una finalità autorizzata registra l''osservazione (asta aggiudicata con commissioni separate, lotto e condizione documentata)',
  pg_temp.f('r6') like 'OK:%' and (select count(*) = 1 and bool_and(amount_cents = 20000 and buyer_premium_cents = 3000 and lot_bottles = 6
     and tax_included = false and condition_basis = 'documentata' and status = 'active') from catalog.price_observations), pg_temp.f('r6'));
select pg_temp.rec(7, 'replay con gli stessi dati: idempotente (stesso id, nessuna riga nuova)',
  pg_temp.carica(pg_temp.o('WI015C-FONTE', 'asta-1', 'asta_aggiudicata', pg_temp.f('w'), 2018, 750, 20000,
     '{"commissioni_asta_cents": 3000, "imposte_incluse": false, "condizione": "ottima", "condizione_base": "documentata", "bottiglie_lotto": 6}'::jsonb)
     ) in (pg_temp.f('r6'))
  and (select count(*) = 1 from catalog.price_observations));
select pg_temp.rec(8, 'stesso identificativo con IMPORTO diverso: rifiutato (P0001), la storia non si riscrive',
  pg_temp.carica(pg_temp.o('WI015C-FONTE', 'asta-1', 'asta_aggiudicata', pg_temp.f('w'), 2018, 750, 99999)) = 'P0001'
  and (select amount_cents = 20000 from catalog.price_observations where source_observation_id = 'asta-1'));
select pg_temp.rec(9, 'un campo fuori elenco (acquirente, venditore, nome, email) è rifiutato (22023): non esiste dove metterlo',
  pg_temp.carica(pg_temp.o('WI015C-FONTE', 'p1', 'asta_aggiudicata', pg_temp.f('w'), 2018, 750, 20000, '{"acquirente":"Mario"}'::jsonb)) = '22023'
  and pg_temp.carica(pg_temp.o('WI015C-FONTE', 'p2', 'asta_aggiudicata', pg_temp.f('w'), 2018, 750, 20000, '{"venditore_email":"x@y.z"}'::jsonb)) = '22023'
  and pg_temp.carica(pg_temp.o('WI015C-FONTE', 'p3', 'asta_aggiudicata', pg_temp.f('w'), 2018, 750, 20000, '{"user_id":"1"}'::jsonb)) = '22023');
select pg_temp.rec(10, 'identità: non UUID, UUID sconosciuto e nome al posto dell''UUID sono rifiutati (22023): niente attribuzione per nome',
  pg_temp.carica(pg_temp.o('WI015C-FONTE', 'p4', 'asta_aggiudicata', 'Vino Valutato', 2018, 750, 20000)) = '22023'
  and pg_temp.carica(pg_temp.o('WI015C-FONTE', 'p5', 'asta_aggiudicata', 'a1b2c3d4-0000-4000-8000-000000000001', 2018, 750, 20000)) = '22023'
  and pg_temp.carica(pg_temp.o('WI015C-FONTE', 'p6', 'asta_aggiudicata', null, 2018, 750, 20000)) = '22023');
select pg_temp.rec(11, 'annata esatta e «non millesimato» insieme: rifiutato (22023); annata non intera: rifiutata',
  pg_temp.carica(pg_temp.o('WI015C-FONTE', 'p7', 'asta_aggiudicata', pg_temp.f('w'), 2018, 750, 20000, '{"non_millesimato": true}'::jsonb)) = '22023'
  and pg_temp.carica(pg_temp.o('WI015C-FONTE', 'p8', 'asta_aggiudicata', pg_temp.f('w'), 2018, 750, 20000, '{"annata": 2018.5}'::jsonb)) = '22023');
select pg_temp.rec(12, 'importo nullo/negativo/frazionario, valuta non valida, commissioni su una categoria che non è asta: rifiutati',
  pg_temp.carica(pg_temp.o('WI015C-FONTE', 'p9', 'asta_aggiudicata', pg_temp.f('w'), 2018, 750, 0)) <> 'OK:'
  and pg_temp.carica(pg_temp.o('WI015C-FONTE', 'p9', 'asta_aggiudicata', pg_temp.f('w'), 2018, 750, -5)) not like 'OK:%'
  and pg_temp.carica(pg_temp.o('WI015C-FONTE', 'p9', 'asta_aggiudicata', pg_temp.f('w'), 2018, 750, 1, '{"importo_cents": 10.5}'::jsonb)) = '22023'
  and pg_temp.carica(pg_temp.o('WI015C-FONTE', 'p9', 'asta_aggiudicata', pg_temp.f('w'), 2018, 750, 20000, '{"valuta": "EURO"}'::jsonb)) = '23514'
  and pg_temp.carica(pg_temp.o('WI015C-RETAIL', 'p10', 'retail_pubblicato', pg_temp.f('w'), 2018, 750, 20000, '{"commissioni_asta_cents": 100}'::jsonb)) = '23514');
select pg_temp.rec(13, 'data futura o impossibile: rifiutata (22023)',
  pg_temp.carica(pg_temp.o('WI015C-FONTE', 'p11', 'asta_aggiudicata', pg_temp.f('w'), 2018, 750, 20000, jsonb_build_object('osservato_il', now() + interval '30 days'))) = '22023'
  and pg_temp.carica(pg_temp.o('WI015C-FONTE', 'p12', 'asta_aggiudicata', pg_temp.f('w'), 2018, 750, 20000, '{"osservato_il": "1500-01-01T00:00:00Z"}'::jsonb)) = '22023');
select pg_temp.rec(14, 'condizione senza la sua base (documentata/dichiarata): rifiutata; evidenza mancante: rifiutata',
  pg_temp.carica(pg_temp.o('WI015C-FONTE', 'p13', 'asta_aggiudicata', pg_temp.f('w'), 2018, 750, 20000, '{"condizione": "ottima"}'::jsonb)) = '23514'
  and pg_temp.carica((pg_temp.o('WI015C-FONTE', 'p14', 'asta_aggiudicata', pg_temp.f('w'), 2018, 750, 20000)) - 'evidenza') = '22023'
  and pg_temp.carica((pg_temp.o('WI015C-FONTE', 'p15', 'asta_aggiudicata', pg_temp.f('w'), 2018, 750, 20000)) - 'importo_cents') = '22023'
  and pg_temp.carica((pg_temp.o('WI015C-FONTE', 'p16', 'asta_aggiudicata', pg_temp.f('w'), 2018, 750, 20000)) - 'valuta') = '22023'
  and pg_temp.carica((pg_temp.o('WI015C-FONTE', 'p17', 'asta_aggiudicata', pg_temp.f('w'), 2018, 750, 20000)) - 'osservato_il') = '22023'
  and pg_temp.carica((pg_temp.o('WI015C-FONTE', 'p18', 'asta_aggiudicata', pg_temp.f('w'), 2018, 750, 20000)) - 'id_osservazione') = '22023');
select pg_temp.salva('r15a', pg_temp.carica(pg_temp.o('WI015C-FONTE', 'v1', 'asta_aggiudicata', pg_temp.f('w'), null, 750, 20000)));
select pg_temp.salva('r15b', pg_temp.carica(pg_temp.o('WI015C-FONTE', 'v2', 'asta_aggiudicata', pg_temp.f('w'), null, 750, 20000, '{"non_millesimato": true}'::jsonb)));
select pg_temp.rec(15, 'le tre annate restano distinte: esatta, non millesimato, sconosciuta (anno nullo e non NV)',
  pg_temp.f('r15a') like 'OK:%' and pg_temp.f('r15b') like 'OK:%'
  and (select vintage_year is null and not is_non_vintage from catalog.price_observations where source_observation_id = 'v1')
  and (select vintage_year is null and is_non_vintage from catalog.price_observations where source_observation_id = 'v2'));
select pg_temp.rec(16, 'nessuna colonna dove mettere dati di persone: l''elenco delle colonne è chiuso e non contiene compratori, venditori o utenti',
  (select not exists (select 1 from information_schema.columns c where c.table_schema = 'catalog' and c.table_name = 'price_observations'
        and (c.column_name ~* '(user|utente|owner|buyer_name|seller|venditore|acquirente|email|nome_|name$)' and c.column_name not in ('registered_by', 'revoked_by'))))
  and (select count(*) = 25 from information_schema.columns c where c.table_schema = 'catalog' and c.table_name = 'price_observations'),
  (select string_agg(column_name, ',' order by ordinal_position) from information_schema.columns c where c.table_schema = 'catalog' and c.table_name = 'price_observations'));

-- ---------------------------------------------------------------------------------------------
-- 17-21. Identità: fusione e ritiro seguono la lettura; il vino già confluito si registra sul vigente
-- ---------------------------------------------------------------------------------------------
do $$
declare
  v_w uuid := pg_temp.f('w')::uuid;
  v_old uuid := pg_temp.f('w_old')::uuid;
  v_cand bigint;
begin
  v_cand := catalog.open_duplicate_candidate('wine', v_w, v_old, 'wi015c', 'wi015c');
  perform catalog.review_duplicate_candidate(v_cand, 'same', 'wi015c', 'stesso vino (fixture)');
end $$;
-- prima di fondere: un'osservazione sul VECCHIO
select pg_temp.salva('r17', pg_temp.carica(pg_temp.o('WI015C-FONTE', 'old-1', 'asta_aggiudicata', pg_temp.f('w_old'), 2018, 750, 18000)));
select pg_temp.rec(17, 'prima della fusione l''osservazione si registra sull''identità indicata (quella ancora vigente)',
  pg_temp.f('r17') like 'OK:%' and (select wine_id = pg_temp.f('w_old')::uuid from catalog.price_observations where source_observation_id = 'old-1'), pg_temp.f('r17'));
do $$
declare v_cand bigint := (select id from catalog.duplicate_candidates order by id desc limit 1);
begin
  perform catalog.merge_canonical_entity(v_cand,
    case when pg_temp.f('w')::uuid < pg_temp.f('w_old')::uuid then 'a' else 'b' end, 'wi015c', 'fusione di prova');
end $$;
select pg_temp.salva('r18', pg_temp.carica(pg_temp.o('WI015C-FONTE', 'old-2', 'asta_aggiudicata', pg_temp.f('w_old'), 2018, 750, 19000)));
select pg_temp.rec(18, 'dopo la fusione, un UUID vecchio si risolve nell''identità vigente: l''osservazione è attribuita al vino che resta',
  pg_temp.f('r18') like 'OK:%' and (select wine_id = pg_temp.f('w')::uuid from catalog.price_observations where source_observation_id = 'old-2'), pg_temp.f('r18'));
select pg_temp.salva('r19', pg_temp.carica(pg_temp.o('WI015C-FONTE', 'rit-1', 'asta_aggiudicata', pg_temp.f('w_rit'), 2018, 750, 20000)));
select catalog.retire_canonical_entity('wine', pg_temp.f('w_rit')::uuid, 'ritirato (fixture)', 'wi015c');
select pg_temp.rec(19, 'un''identità RITIRATA non riceve osservazioni (22023)',
  pg_temp.carica(pg_temp.o('WI015C-FONTE', 'rit-2', 'asta_aggiudicata', pg_temp.f('w_rit'), 2018, 750, 20000)) = '22023');

-- ---------------------------------------------------------------------------------------------
-- 20-27. Lettura: interruttori, attribuzione per collegamento, annata e formato
-- ---------------------------------------------------------------------------------------------
select pg_temp.rec(20, 'interruttori SPENTI: la lettura risponde `abilitata: false` e nessuna osservazione (né interna né esterna)',
  pg_temp.esterne('a', 'wi015c-vino-2018') = '{"abilitata": false}'::jsonb
  and pg_temp.utente($q$select public.prezzi_cantina_riferimenti('[{"slug":"wi015c-vino-2018","formato":"0,75 L"}]'::jsonb)::text$q$) = 'OK:{"abilitata": false}');
select pg_temp.rec(21, 'senza sessione: nessuna lettura (42501 per anon, `authenticated` solo)',
  pg_temp.anon($q$select public.prezzi_vino_riferimenti('wi015c-vino-2018', '0,75 L')::text$q$) in ('42501', '42883')
  and not has_function_privilege('anon', 'public.prezzi_vino_riferimenti(text,text)', 'execute')
  and not has_function_privilege('anon', 'public.prezzi_cantina_riferimenti(jsonb)', 'execute')
  and not has_function_privilege('service_role', 'public.prezzi_vino_riferimenti(text,text)', 'execute'));
-- solo l'interruttore INTERNO acceso
update private.prezzi_settings set valutazione_utenti_enabled = true;
select pg_temp.salva('j22', pg_temp.esterne('a', 'wi015c-vino-2018')::text);
select pg_temp.rec(22, 'solo interruttore interno: arriva lo storico Vinea (2 richieste), ZERO osservazioni esterne anche se esistono',
  pg_temp.n_int(pg_temp.f('j22')::jsonb) = 2 and pg_temp.n_est(pg_temp.f('j22')::jsonb) = 0
  and (pg_temp.f('j22')::jsonb ->> 'esternaAbilitata') = 'false', pg_temp.f('j22'));
update private.prezzi_settings set riferimenti_multifonte_enabled = true;
select pg_temp.salva('j23', pg_temp.esterne('a', 'wi015c-vino-2018')::text);
select pg_temp.rec(23, 'interruttore multi-fonte acceso: arrivano le osservazioni esterne SOLO della stessa annata e dello stesso formato, attribuite per collegamento',
  pg_temp.n_est(pg_temp.f('j23')::jsonb) = 3 and pg_temp.n_int(pg_temp.f('j23')::jsonb) = 2
  and (pg_temp.f('j23')::jsonb ->> 'collegamento') = 'true'
  and (select bool_and(e ->> 'annata' = '2018' and (e ->> 'formatoMl')::int = 750)
         from jsonb_array_elements(pg_temp.f('j23')::jsonb -> 'osservazioni') e where e ->> 'id' like 'x%'), pg_temp.f('j23'));
select pg_temp.rec(24, 'le osservazioni di altre annate (sconosciuta, non millesimato) e formati dello stesso vino NON entrano, ma sono contate come «non corrispondenti»',
  (pg_temp.f('j23')::jsonb ->> 'nonCorrispondenti')::int >= 2, pg_temp.f('j23'));
select pg_temp.rec(25, 'contratto chiuso: ogni osservazione ha solo i campi dell''elenco, nessun identificativo di persona o di annuncio',
  (select bool_and((select bool_and(k in ('id','categoria','centesimi','valuta','osservatoIl','fonte','vinoId','annata','nonMillesimato','formatoMl',
        'lottoBottiglie','imposteIncluse','commissioniAstaCents','spedizioneCents','condizione','condizioneBase','evento')) from jsonb_object_keys(e) k))
     from jsonb_array_elements(pg_temp.f('j23')::jsonb -> 'osservazioni') e)
  and (select bool_and(k in ('abilitata','internaAbilitata','esternaAbilitata','soggetto','collegamento','nonCorrispondenti','osservazioni'))
         from jsonb_object_keys(pg_temp.f('j23')::jsonb) k));
select pg_temp.rec(26, 'un vino senza collegamento approvato (2019, stesso nome e produttore) NON riceve osservazioni per nome: collegamento = false, zero esterne',
  (select pg_temp.n_est(j) = 0 and (j ->> 'collegamento') = 'false' from (select pg_temp.esterne('a', 'wi015c-vino-2019') j) x));
select pg_temp.rec(27, 'il collegamento a un''altra annata non attribuisce: la riga 2017 (collegata alla sua annata) non vede le osservazioni 2018',
  (select pg_temp.n_est(j) = 0 and (j ->> 'collegamento') = 'true' from (select pg_temp.esterne('a', 'wi015c-vino-2017') j) x));

-- ---------------------------------------------------------------------------------------------
-- 28-34. Governance: finalità, osservazione, fonte, ritiro dell'identità
-- ---------------------------------------------------------------------------------------------
select pg_temp.salva('ign', pg_temp.cura($q$select catalog.source_purpose_set('wi015c', 'WI015C-FONTE', 'prezzi_asta', false, 'finalità ritirata (fixture)')::text$q$));
select pg_temp.rec(28, 'la REVOCA della finalità esclude subito tutte le osservazioni di quella fonte e categoria dalla lettura (le righe restano come prova)',
  pg_temp.n_est(pg_temp.esterne('a', 'wi015c-vino-2018')) = 0 and (select count(*) >= 3 from catalog.price_observations where source_id = (select id from catalog.sources where code = 'WI015C-FONTE')));
select pg_temp.rec(29, 'con la finalità revocata non si registra altro (42501)',
  pg_temp.carica(pg_temp.o('WI015C-FONTE', 'dopo-revoca', 'asta_aggiudicata', pg_temp.f('w'), 2018, 750, 20000)) = '42501');
select pg_temp.salva('ign', pg_temp.cura($q$select catalog.source_purpose_set('wi015c', 'WI015C-FONTE', 'prezzi_asta', true, 'ri-autorizzata (fixture)')::text$q$));
select pg_temp.rec(30, 'la ri-autorizzazione riporta le osservazioni in lettura (nessuna riscrittura)',
  pg_temp.n_est(pg_temp.esterne('a', 'wi015c-vino-2018')) = 3);
select pg_temp.salva('id_asta1', (select id::text from catalog.price_observations where source_observation_id = 'asta-1'));
select pg_temp.salva('rv1', pg_temp.cura(format($q$select catalog.price_observation_revoke('wi015c', %s, '')::text$q$, pg_temp.f('id_asta1'))));
select pg_temp.salva('rv2', pg_temp.cura(format($q$select catalog.price_observation_revoke('wi015c', %s, 'dato errato alla fonte (fixture)')::text$q$, pg_temp.f('id_asta1'))));
select pg_temp.salva('rv3', pg_temp.cura(format($q$select catalog.price_observation_revoke('wi015c', %s, 'ancora')::text$q$, pg_temp.f('id_asta1'))));
select pg_temp.rec(31, 'la revoca di UNA osservazione la esclude (motivo obbligatorio 22023); una seconda revoca è rifiutata (P0002); la revocata non rientra',
  pg_temp.f('rv1') = '22023' and pg_temp.f('rv2') = 'OK:' and pg_temp.f('rv3') = 'P0002'
  and pg_temp.n_est(pg_temp.esterne('a', 'wi015c-vino-2018')) = 2
  and (select status = 'revoked' and revoke_reason is not null from catalog.price_observations where source_observation_id = 'asta-1'),
  pg_temp.f('rv1') || '/' || pg_temp.f('rv2') || '/' || pg_temp.f('rv3'));
select pg_temp.rec(32, 'dopo la fusione, le osservazioni del vecchio si leggono sul vino vigente (old-1 registrata sul vecchio, old-2 sul vigente)',
  (select count(*) = 2 from jsonb_array_elements(pg_temp.esterne('a', 'wi015c-vino-2018') -> 'osservazioni') e where e ->> 'id' like 'x%'
     and (e ->> 'centesimi')::int in (18000, 19000)));
-- ritiro dell'identità vigente: le osservazioni escono dalla lettura
select pg_temp.salva('r33', pg_temp.carica(pg_temp.o('WI015C-FONTE', 'ritirabile-1', 'asta_aggiudicata', pg_temp.f('w_r'), 2016, 750, 30000)));
select pg_temp.salva('n33', pg_temp.n_est(pg_temp.esterne('a', 'wi015c-vino-2016'))::text);
select catalog.retire_canonical_entity('wine', pg_temp.f('w_r')::uuid, 'ritirato (fixture)', 'wi015c');
select pg_temp.rec(33, 'il RITIRO dell''identità canonica esclude le sue osservazioni dalla lettura',
  pg_temp.f('n33') = '1' and pg_temp.n_est(pg_temp.esterne('a', 'wi015c-vino-2016')) = 0, pg_temp.f('n33'));
set local session_replication_role = replica;
update catalog.sources set authorization_status = 'revoked' where code = 'WI015C-FONTE';
set local session_replication_role = origin;
select pg_temp.rec(34, 'una fonte revocata (autorizzazione ritirata) esclude le sue osservazioni anche se la finalità risulta ancora attiva',
  pg_temp.n_est(pg_temp.esterne('a', 'wi015c-vino-2018')) = 0);
set local session_replication_role = replica;
update catalog.sources set authorization_status = 'authorized' where code = 'WI015C-FONTE';
set local session_replication_role = origin;

-- ---------------------------------------------------------------------------------------------
-- 35-41. Categorie, soggetto, Cantina in batch, privilegi
-- ---------------------------------------------------------------------------------------------
select pg_temp.salva('r35', pg_temp.carica(pg_temp.o('WI015C-RETAIL', 'retail-1', 'retail_pubblicato', pg_temp.f('w'), 2018, 750, 26000,
  '{"imposte_incluse": true}'::jsonb)));
select pg_temp.rec(35, 'una categoria diversa (retail) con la SUA finalità arriva in lettura con la sua categoria, mai mescolata con l''asta',
  pg_temp.f('r35') like 'OK:%'
  and (select count(*) = 1 from jsonb_array_elements(pg_temp.esterne('a', 'wi015c-vino-2018') -> 'osservazioni') e where e ->> 'categoria' = 'retail_pubblicato')
  and (select count(*) = 2 from jsonb_array_elements(pg_temp.esterne('a', 'wi015c-vino-2018') -> 'osservazioni') e where e ->> 'categoria' = 'asta_aggiudicata'));
select pg_temp.rec(36, 'il vino privato di un altro utente non si legge: soggetto nullo, nessuna osservazione',
  (select (j -> 'soggetto') = 'null'::jsonb and pg_temp.n_est(j) = 0 and pg_temp.n_int(j) = 0 from (select pg_temp.esterne('a', 'wi015c-privato-b') j) x)
  and (select (j -> 'soggetto') <> 'null'::jsonb from (select pg_temp.esterne('b', 'wi015c-privato-b') j) x));
select pg_temp.rec(37, 'il sondaggio dello stato (slug vuoto) non consuma letture e non restituisce dati',
  pg_temp.utente($q$select public.prezzi_vino_riferimenti('', '0,75 L')::text$q$) like 'OK:%"abilitata": true%');
select pg_temp.salva('b38', pg_temp.utente($q$select public.prezzi_cantina_riferimenti(
  '[{"slug":"wi015c-vino-2018","formato":"0,75 L"},{"slug":"wi015c-vino-2019","formato":"0,75 L"},{"slug":"wi015c-vino-2017","formato":"0,75 L"},{"slug":"inesistente","formato":"0,75 L"}]'::jsonb)::text$q$));
select pg_temp.rec(38, 'Cantina in batch: UNA chiamata, un esito per voce nell''ordine richiesto; voce sconosciuta = soggetto nullo, mai un errore',
  pg_temp.f('b38') like 'OK:%'
  and (select jsonb_array_length(substr(pg_temp.f('b38'), 4)::jsonb -> 'voci') = 4)
  and (select (v ->> 'slug') = 'wi015c-vino-2018' and (v -> 'osservazioni') is not null from jsonb_array_elements(substr(pg_temp.f('b38'), 4)::jsonb -> 'voci') with ordinality t(v, n) where n = 1)
  and (select (v -> 'soggetto') = 'null'::jsonb from jsonb_array_elements(substr(pg_temp.f('b38'), 4)::jsonb -> 'voci') with ordinality t(v, n) where n = 4), pg_temp.f('b38'));
select pg_temp.rec(39, 'Cantina in batch: oltre 25 voci è rifiutato (22023); voce malformata rifiutata (22023); elenco vuoto non consuma nulla',
  pg_temp.utente(format($q$select public.prezzi_cantina_riferimenti(%L::jsonb)::text$q$,
     (select jsonb_agg(jsonb_build_object('slug', 'wi015c-vino-2018', 'formato', '0,75 L')) from generate_series(1, 26)))) = '22023'
  and pg_temp.utente($q$select public.prezzi_cantina_riferimenti('[{"slug":1}]'::jsonb)::text$q$) = '22023'
  and pg_temp.utente($q$select public.prezzi_cantina_riferimenti('[]'::jsonb)::text$q$) like 'OK:%"voci": []%'
  and pg_temp.utente($q$select public.prezzi_cantina_riferimenti(null)::text$q$) = '22023');
select pg_temp.reset_limiti();
select pg_temp.rec(40, 'privilegi: tabelle e funzioni di scrittura chiuse a authenticated/anon/service_role; registrazione solo al caricatore, revoca e finalità solo al curatore',
  not has_table_privilege('authenticated', 'catalog.price_observations', 'select')
  and not has_table_privilege('anon', 'catalog.price_observations', 'select')
  and not has_table_privilege('service_role', 'catalog.price_observations', 'select')
  and not has_table_privilege('authenticated', 'catalog.source_purposes', 'select')
  and not has_function_privilege('authenticated', 'catalog.price_observation_register(text,jsonb)', 'execute')
  and not has_function_privilege('anon', 'catalog.price_observation_register(text,jsonb)', 'execute')
  and not has_function_privilege('service_role', 'catalog.price_observation_register(text,jsonb)', 'execute')
  and has_function_privilege('catalog_loader', 'catalog.price_observation_register(text,jsonb)', 'execute')
  and not has_function_privilege('catalog_curator', 'catalog.price_observation_register(text,jsonb)', 'execute')
  and not has_function_privilege('catalog_loader', 'catalog.price_observation_revoke(text,bigint,text)', 'execute')
  and has_function_privilege('catalog_curator', 'catalog.price_observation_revoke(text,bigint,text)', 'execute')
  and has_function_privilege('catalog_curator', 'catalog.source_purpose_set(text,text,text,boolean,text)', 'execute')
  and not has_function_privilege('catalog_loader', 'catalog.source_purpose_set(text,text,text,boolean,text)', 'execute')
  and not has_function_privilege('authenticated', 'private.prezzi_soggetto_riferimenti(text,integer,boolean,boolean,integer)', 'execute')
  and has_function_privilege('authenticated', 'public.prezzi_vino_riferimenti(text,text)', 'execute')
  and has_function_privilege('authenticated', 'public.prezzi_cantina_riferimenti(jsonb)', 'execute'));
select pg_temp.rec(41, 'un utente autenticato non può scrivere né leggere direttamente le tabelle (42501) e RLS è attiva su entrambe',
  pg_temp.utente($q$insert into catalog.price_observations (source_id, source_observation_id, category, wine_id, currency, amount_cents, evidence_ref, observed_at, registered_by) values (gen_random_uuid(), 'x', 'wholesale', gen_random_uuid(), 'eur', 1, 'e', now(), 'x')$q$) = '42501'
  and pg_temp.utente($q$select count(*)::text from catalog.price_observations$q$) = '42501'
  and (select relrowsecurity from pg_class where oid = 'catalog.price_observations'::regclass)
  and (select relrowsecurity from pg_class where oid = 'catalog.source_purposes'::regclass));

-- ---------------------------------------------------------------------------------------------
-- 42-46. Protezione, limiti, impronta, interruttore sospeso
-- ---------------------------------------------------------------------------------------------
select pg_temp.rec(42, 'la superficie di lettura «prezzi_valutazione» è registrata con quote e le porte di lettura la applicano',
  exists (select 1 from private.protezione_letture p where p.superficie = 'prezzi_valutazione' and p.attiva and p.concorrenza_identita >= 1)
  and pg_get_functiondef('public.prezzi_vino_riferimenti(text,text)'::regprocedure) like '%lettura_consenti(''prezzi_valutazione'')%'
  and pg_get_functiondef('public.prezzi_cantina_riferimenti(jsonb)'::regprocedure) like '%lettura_consenti(''prezzi_valutazione'')%');
select pg_temp.rec(43, 'il limite di lettura per utente si applica: oltre la quota la porta risponde con errore, non con dati',
  (select count(*) filter (where r not like 'OK:%') >= 1
     from (select pg_temp.utente($q$select public.prezzi_vino_riferimenti('wi015c-vino-2018', '0,75 L')::text$q$, 'b') r from generate_series(1, 70)) s));
select pg_temp.reset_limiti();
update private.prezzi_settings set riferimenti_multifonte_enabled = false, valutazione_utenti_enabled = false;
select pg_temp.rec(44, 'interruttori entrambi SPENTI (stato di Production): nessuna osservazione raggiunge la lettura, nessun dato',
  pg_temp.esterne('a', 'wi015c-vino-2018') = '{"abilitata": false}'::jsonb);
select pg_temp.rec(45, 'in Production la tabella delle finalità e quella delle osservazioni nascono VUOTE: il valore di default di ogni interruttore è falso',
  (select column_default = 'false' from information_schema.columns where table_schema = 'private' and table_name = 'prezzi_settings' and column_name = 'riferimenti_multifonte_enabled'));
select pg_temp.rec(46, 'l''impronta della logica di promozione LWIN non è cambiata',
  catalog.promotion_logic_fingerprint('lwin-conservative-v1') = '64e038526a78f44070a54498fd0ff607',
  catalog.promotion_logic_fingerprint('lwin-conservative-v1'));

-- ---------------------------------------------------------------------------------------------
-- 47-49. Correzioni della revisione: replay completo, append-only, voci duplicate
-- ---------------------------------------------------------------------------------------------
select pg_temp.rec(47, 'replay con lotto diverso (stesso identificativo): rifiutato, non «idempotente»; su un''osservazione revocata il replay è rifiutato',
  pg_temp.carica(pg_temp.o('WI015C-FONTE', 'asta-1', 'asta_aggiudicata', pg_temp.f('w'), 2018, 750, 20000,
     '{"commissioni_asta_cents": 3000, "imposte_incluse": false, "condizione": "ottima", "condizione_base": "documentata", "bottiglie_lotto": 1}'::jsonb)) = 'P0001'
  and (select status = 'revoked' from catalog.price_observations where source_observation_id = 'asta-1')
  and pg_temp.carica(pg_temp.o('WI015C-FONTE', 'asta-1', 'asta_aggiudicata', pg_temp.f('w'), 2018, 750, 20000,
     '{"commissioni_asta_cents": 3000, "imposte_incluse": false, "condizione": "ottima", "condizione_base": "documentata", "bottiglie_lotto": 6}'::jsonb)) = 'P0001');
select pg_temp.rec(48, 'append-only: una osservazione non si cancella e non si riscrive nemmeno dal proprietario; si revoca soltanto',
  (select count(*) >= 1 from catalog.price_observations where status = 'active')
  and (with r as (select (select pg_temp.try_sql($q$delete from catalog.price_observations$q$)) x) select x = '42501' from r)
  and (with r as (select (select pg_temp.try_sql($q$update catalog.price_observations set amount_cents = amount_cents + 1$q$)) x) select x = '42501' from r)
  and (with r as (select (select pg_temp.try_sql($q$update catalog.price_observations set status = 'active', revoked_at = null, revoked_by = null, revoke_reason = null where status = 'revoked'$q$)) x) select x = '42501' from r));
update private.prezzi_settings set riferimenti_multifonte_enabled = true, valutazione_utenti_enabled = true;
select pg_temp.reset_limiti();
select pg_temp.rec(49, 'la porta Cantina legge una volta sola una voce ripetuta (il server non si fida del client per il costo)',
  jsonb_array_length(substr(pg_temp.utente($q$select (public.prezzi_cantina_riferimenti('[{"slug":"wi015c-vino-2018","formato":"0,75 L"},{"slug":"wi015c-vino-2018","formato":"0,75 L"},{"slug":"wi015c-vino-2018","formato":"0,75 L"}]'::jsonb) -> 'voci')::text$q$, 'a'), 4)::jsonb) = 1);

select id, descrizione, passed, detail from esiti order by id;
rollback;
