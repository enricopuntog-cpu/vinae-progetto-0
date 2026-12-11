-- Banco della promozione, variante FILE REALE: `public.vini_canonici_cerca` sul catalogo promosso dal file LWIN vero, con campioni reali
-- (nessun nome sintetico) e senza asserzioni sul contenuto: riporta righe, livelli e tempi. SOLO stack effimero/locale.
-- La proiezione si accende dentro la transazione e il ROLLBACK la rispegne.
\set ON_ERROR_STOP on
begin;
update catalog.public_projection_settings set enabled = true;

create temp table misure (n serial, caso text, ms numeric, righe integer, livello text) on commit drop;
grant all on misure to authenticated;
grant usage on sequence misure_n_seq to authenticated;

create function pg_temp.misura(p_caso text, p_prod text, p_nome text, p_cod text default null) returns void
language plpgsql as $f$
declare t0 timestamptz; t numeric[] := '{}'; n integer; liv text; i integer;
begin
  set local role authenticated;
  for i in 1..3 loop
    t0 := clock_timestamp();
    select count(*), string_agg(distinct livello, ',') into n, liv from public.vini_canonici_cerca(p_prod, p_nome, 15, p_cod);
    t := t || (extract(epoch from clock_timestamp() - t0) * 1000)::numeric;
  end loop;
  reset role;
  insert into misure (caso, ms, righe, livello)
    values (p_caso, (select round(x, 1) from unnest(t) x order by x offset 1 limit 1), n, liv);
end $f$;

create temp table campioni on commit drop as
select
  (select jsonb_build_object('p', p.name, 'w', w.name, 'c', w.lwin7) from catalog.wines w join catalog.producers p on p.id = w.producer_id
    where length(w.name) >= 12 order by w.lwin7 offset 60000 limit 1) as vino,
  (select jsonb_build_object('p', p.name, 'w', w.name) from catalog.wines w join catalog.producers p on p.id = w.producer_id
    where w.search_key = (select search_key from catalog.wines group by search_key order by count(*) desc, search_key limit 1) limit 1) as omonimo,
  (select a.alias_key from catalog.entity_aliases a where a.kind = 'combined_lwin' order by a.alias_key offset 2000 limit 1) as alias;

select pg_temp.misura('riscaldamento', (vino->>'p'), (vino->>'w')) from campioni;
select pg_temp.misura('identificativo LWIN-7', '', '', vino ->> 'c') from campioni;
select pg_temp.misura('identificativo: LWIN di un record Combined', '', '', alias) from campioni;
select pg_temp.misura('identificativo: LWIN inesistente', '', '', '9999999') from campioni;
select pg_temp.misura('esatto produttore e nome', vino ->> 'p', vino ->> 'w') from campioni;
select pg_temp.misura('omonimi (nome più diffuso)', omonimo ->> 'p', omonimo ->> 'w') from campioni;
select pg_temp.misura('solo nome più diffuso', '', omonimo ->> 'w') from campioni;
select pg_temp.misura('prefisso del nome', vino ->> 'p', left(vino ->> 'w', 6)) from campioni;
select pg_temp.misura('testo (parole sparse)', '', (vino ->> 'w') || ' ' || (vino ->> 'p')) from campioni;
select pg_temp.misura('refuso nel produttore', left(vino ->> 'p', greatest(length(vino ->> 'p') - 2, 3)) || 'x', vino ->> 'w') from campioni;
select pg_temp.misura('nessun risultato', 'Zzzzzz', 'Qqqqqq');
select pg_temp.misura('solo produttore', vino ->> 'p', '') from campioni;
select pg_temp.misura('termine comune (Chateau)', '', 'Chateau');
select pg_temp.misura('termine comune (Domaine)', 'Domaine', '');
select pg_temp.misura('input enorme', repeat('produttore ', 800), repeat('vino ', 800));

select caso || ' | ' || ms || ' ms | ' || righe || ' righe | ' || coalesce(livello, '-') from misure order by n;
rollback;
