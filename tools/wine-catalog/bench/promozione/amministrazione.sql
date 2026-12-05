-- Banco della promozione: le porte che cambiano comportamento solo a catalogo PIENO (pannelli amministrativi, rilievi di
-- qualità). Chiamate come `authenticated` con un amministratore sintetico (stesso ruolo e stesse guardie di PostgREST,
-- ma via psql e senza tetto di tempo: in Production PostgREST concede 8 secondi). Transazione annullata, SOLO effimero.
\set ON_ERROR_STOP on
begin;
set local statement_timeout = 0;

insert into auth.users (id, instance_id, aud, role, email, created_at)
values ('99000000-0000-4000-8000-0000000000ad', '00000000-0000-0000-0000-000000000000', 'authenticated',
        'authenticated', 'admin@banco.test', now() - interval '60 days');
insert into public.profiles (id, username, dob)
values ('99000000-0000-4000-8000-0000000000ad', 'banco-admin', date '1980-01-01') on conflict (id) do nothing;
insert into public.user_roles (user_id, role) values ('99000000-0000-4000-8000-0000000000ad', 'admin') on conflict do nothing;
select set_config('request.jwt.claims',
  '{"sub":"99000000-0000-4000-8000-0000000000ad","role":"authenticated"}', true) is not null as admin_impostato;
select set_config('request.jwt.claim.sub', '99000000-0000-4000-8000-0000000000ad', true) is not null as sub_impostato;

create temp table misure (n serial, caso text, ms numeric, byte_risposta bigint) on commit drop;
grant all on misure to authenticated;
grant usage on sequence misure_n_seq to authenticated;

-- Prima esecuzione e mediana di tre: la prima somiglia di più a una cache non scaldata da quella stessa porta.
create function pg_temp.misura(p_caso text, p_sql text, p_ruolo text default 'authenticated') returns void
language plpgsql as $f$
declare t0 timestamptz; t numeric[] := '{}'; v text; i integer;
begin
  execute format('set local role %I', p_ruolo);
  for i in 1..3 loop
    t0 := clock_timestamp();
    execute p_sql into v;
    t := t || (extract(epoch from clock_timestamp() - t0) * 1000)::numeric;
  end loop;
  reset role;
  insert into misure (caso, ms, byte_risposta)
    values (p_caso, (select round(x, 0) from unnest(t) x order by x offset 1 limit 1), octet_length(v));
end $f$;

select pg_temp.misura('pannello Controllo (azienda_admin_controllo)', 'select public.azienda_admin_controllo()::text');
select pg_temp.misura('aggiornamento LWIN (catalogo_admin_aggiornamento)', 'select public.catalogo_admin_aggiornamento()::text');
select pg_temp.misura('riepilogo catalogo', 'select public.catalogo_admin_riepilogo()::text');
select pg_temp.misura('cruscotto azienda (azienda_admin_riepilogo)', 'select public.azienda_admin_riepilogo()::text');
select pg_temp.misura('elenco vini senza filtri', 'select public.catalogo_admin_vini()::text');
select pg_temp.misura('elenco vini attivi', 'select public.catalogo_admin_vini('''', ''active'')::text');
select pg_temp.misura('ricerca vini per testo', 'select public.catalogo_admin_vini(''vino 90123'')::text');
select pg_temp.misura('code di lavoro, pagina 1', 'select public.catalogo_admin_code(1, 20)::text');
select pg_temp.misura('rilievi di qualità (worker Data Quality, tetto 30 s)', 'select brain.quality_findings()::text', 'postgres');

\echo 'Misure (ms, mediana di 3; tetto di PostgREST per authenticated: 8000 ms)'
select caso, ms as mediana_ms, byte_risposta from misure order by n;

\echo 'Rilievi di qualità a catalogo pieno (codice e conteggio)'
select r ->> 'codice' as codice, r ->> 'severita' as severita, (r ->> 'conteggio')::bigint as conteggio
  from jsonb_array_elements(brain.quality_findings()) r;

\echo 'Piano dei rilievi (blocchi letti: stima dei dati toccati)'
explain (analyze, buffers, costs off, timing off, summary on) select brain.quality_findings();
explain (analyze, buffers, costs off, timing off, summary on) select catalog.update_summary();

-- Il tempo del runner non basta: in Production una sola scansione dell'heap della fonte vale circa 15 secondi (misura del
-- 5/12), oltre il tetto di 8 s. Si asserisce ciò che si legge: i rilievi di qualità, che reggono il pannello Controllo e
-- il worker Data Quality, non devono scorrere tutta la fonte.
set local max_parallel_workers_per_gather = 0;
do $$
declare prima bigint; dopo bigint; usi_prima bigint;
  scorrimenti constant text := 'select seq_scan from pg_stat_xact_user_tables where relid = ''catalog.source_records''::regclass';
begin
  execute scorrimenti into prima;
  -- `raw` non è in nessun indice: questa lettura può solo scorrere l'heap (con una colonna indicizzata il pianificatore,
  -- a piena scala, risolve dall'indice e il controllo non proverebbe nulla).
  perform count(*) from catalog.source_records where length(raw::text) < 0;
  execute scorrimenti into dopo;
  if dopo - prima < 1 then raise exception 'banco porte: il contatore delle scansioni non conta (controllo positivo)'; end if;
  execute scorrimenti into prima;
  usi_prima := coalesce(pg_stat_get_xact_numscans(to_regclass('catalog.source_records_fuori_live_idx')), 0);
  perform brain.quality_findings();
  execute scorrimenti into dopo;
  if dopo <> prima then
    raise exception 'banco porte: i rilievi di qualità scorrono tutta la fonte (% scansioni sequenziali)', dopo - prima;
  end if;
  -- nessuna scansione sequenziale non basta: una lettura intera dalla chiave primaria passerebbe lo stesso
  if coalesce(pg_stat_get_xact_numscans(to_regclass('catalog.source_records_fuori_live_idx')), 0) <= usi_prima then
    raise exception 'banco porte: i rilievi di qualità non passano dall''indice delle righe fuori da Live';
  end if;
end $$;
rollback;
