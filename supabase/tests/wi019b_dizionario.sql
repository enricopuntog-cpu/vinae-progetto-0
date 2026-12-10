-- WI-EXECUTION-19 [B] (griglia wi019b): porta di lettura del dizionario dei vitigni per l'interprete delle richieste.
--
-- Provato: la porta restituisce ESATTAMENTE il dizionario chiuso del catalogo (stessi vitigni, stesse chiavi, sinonimi compresi, già normalizzate)
-- e nient'altro · solo sessione autenticata (anon e service_role non la eseguono; senza identità non risponde nulla) · il vino collegato
-- porta la composizione dei vitigni e mantiene privilegi e visibilità · nessuna scrittura, nessun trigger nuovo su attribute_claims ·
-- impronta della promozione LWIN invariata.
-- Dati SINTETICI (nessuno: legge solo il dizionario seminato). SOLO stack Supabase locale/effimero. Tutto chiuso da ROLLBACK.
-- Output: `id, descrizione, passed, detail`.
begin;

\set ON_ERROR_STOP on

do $$
begin
  if exists (select 1 from auth.users where email is null or email not like '%.test') then
    raise exception 'Guard wi019b: il database contiene utenti reali, griglia rifiutata.';
  end if;
end $$;

create temp table esiti (id integer primary key, descrizione text not null, passed boolean not null, detail text not null) on commit drop;
create function pg_temp.rec(p_id integer, p_desc text, p_ok boolean, p_detail text default '')
returns void language sql as $f$ insert into esiti values (p_id, p_desc, coalesce(p_ok, false), coalesce(p_detail, '')) $f$;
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

-- utente sintetico autenticato
insert into auth.users (id, email) values ('19b00000-0000-4000-8000-0000000000a1', 'wi019b-utente@vinea.test');

-- la risposta della porta come utente autenticato, una volta sola
create temp table dz (j jsonb not null) on commit drop;
insert into dz select substr(pg_temp.come('authenticated', '19b00000-0000-4000-8000-0000000000a1', 'select public.vitigni_dizionario()::text'), 4)::jsonb;

-- 1. la porta restituisce esattamente il dizionario del catalogo
select pg_temp.rec(1, 'la porta restituisce tutti i vitigni e tutte le chiavi del dizionario chiuso, senza altro',
  (select jsonb_array_length(j) from dz) = (select count(*) from catalog.grape_varieties)
  and (select count(*) from dz, jsonb_array_elements(j) e, jsonb_array_elements_text(e -> 'chiavi')) = (select count(*) from catalog.grape_synonyms)
  and (select count(*) from dz, jsonb_array_elements(j) e where (select array_agg(k order by k) from jsonb_object_keys(e) k) <> array['chiavi', 'nome']) = 0
  and (select count(*) from catalog.grape_varieties) >= 50,
  (select jsonb_array_length(j)::text from dz));

-- 2. ogni chiave è già normalizzata come la richiesta dell'utente, e appartiene a un solo vitigno
select pg_temp.rec(2, 'le chiavi sono già normalizzate (stessa funzione della ricerca) e ciascuna indica un solo vitigno',
  not exists (select 1 from dz, jsonb_array_elements(j) e, jsonb_array_elements_text(e -> 'chiavi') k where public.vini_normalizza(k) <> k)
  and (select count(distinct k) = count(k) from dz, jsonb_array_elements(j) e, jsonb_array_elements_text(e -> 'chiavi') k),
  '');

-- 3. i sinonimi portano allo stesso vitigno della ricerca (Shiraz = Syrah, Spanna = Nebbiolo)
select pg_temp.rec(3, 'Shiraz e Syrah sono lo stesso vitigno; Spanna e Nebbiolo lo stesso vitigno',
  (select count(*) from dz, jsonb_array_elements(j) e where e -> 'chiavi' ? 'shiraz' and e -> 'chiavi' ? 'syrah') = 1
  and (select count(*) from dz, jsonb_array_elements(j) e where e -> 'chiavi' ? 'spanna' and e -> 'chiavi' ? 'nebbiolo') = 1,
  '');

-- 4. privilegi: solo authenticated; senza identità non risponde nulla
select pg_temp.rec(4, 'anon e service_role non eseguono la porta; authenticated sì; senza identità la risposta è vuota',
  not has_function_privilege('anon', 'public.vitigni_dizionario()', 'execute')
  and not has_function_privilege('service_role', 'public.vitigni_dizionario()', 'execute')
  and has_function_privilege('authenticated', 'public.vitigni_dizionario()', 'execute')
  and pg_temp.come('anon', null, 'select public.vitigni_dizionario()::text') like '42501:%'
  and pg_temp.come('authenticated', null, 'select public.vitigni_dizionario()::text') = 'OK:[]',
  pg_temp.come('authenticated', null, 'select public.vitigni_dizionario()::text'));

-- 5. definer con percorso vuoto, in sola lettura
select pg_temp.rec(5, 'la porta è definer con search_path vuoto e stable (nessuna scrittura)',
  (select p.prosecdef and p.provolatile = 's' and p.proconfig @> array['search_path=""'] from pg_proc p where p.oid = 'public.vitigni_dizionario()'::regprocedure), '');

-- 6. vino collegato: porta la composizione, privilegi invariati (nessun EXECUTE per i ruoli applicativi)
select pg_temp.rec(6, 'il vino collegato porta la chiave «vitigni» e resta interno (nessun EXECUTE ai ruoli applicativi)',
  position('''vitigni''' in pg_get_functiondef('private.vino_collegato_documentazione(uuid)'::regprocedure)) > 0
  and not has_function_privilege('authenticated', 'private.vino_collegato_documentazione(uuid)', 'execute')
  and not has_function_privilege('anon', 'private.vino_collegato_documentazione(uuid)', 'execute'),
  '');

-- 7. nessun trigger nuovo, impronta invariata
select pg_temp.rec(7, 'nessun trigger nuovo su attribute_claims; impronta della promozione LWIN invariata',
  (select array_agg(t.tgname::text order by t.tgname) from pg_trigger t where t.tgrelid = 'catalog.attribute_claims'::regclass and not t.tgisinternal)
    = array['attribute_claims_guard', 'zz_fix02_target_active']
  and catalog.promotion_logic_fingerprint('lwin-conservative-v1') = '64e038526a78f44070a54498fd0ff607',
  coalesce(catalog.promotion_logic_fingerprint('lwin-conservative-v1'), 'null'));

select id, descrizione, passed, detail from esiti order by id;

rollback;
