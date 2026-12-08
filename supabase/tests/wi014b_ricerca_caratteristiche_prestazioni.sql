-- WI-EXECUTION-14 / C (wi014b): misure di `public.vini_canonici_per_caratteristiche` su un catalogo canonico SINTETICO grande.
-- SOLO stack locale/effimero. Fino a 200.000 vini promossi sintetici (20.000 produttori, 3 paesi, 60 regioni, 240 zone,
-- 480 denominazioni) in una transazione chiusa da ROLLBACK. Non è Production e NON misura il catalogo reale (ancora vuoto).
-- Per ogni taglia (50k, 100k, 200k) si misurano gli stessi casi: la crescita del costo col numero di record si legge
-- confrontando le righe. Esattezza: ogni riga restituita soddisfa i vincoli (confronto con la verità calcolata sulle tabelle);
-- richiamo: le righe attese più alte per ordine deterministico sono quelle restituite. Tempi di una macchina di sviluppo:
-- ordine di grandezza e uso degli indici, non una garanzia.

begin;
\set ON_ERROR_STOP on

do $$
begin
  if exists (select 1 from auth.users where email is null or email not like '%.test') then
    raise exception 'Guard wi014b: il database contiene utenti reali, prova rifiutata (solo stack effimero).';
  end if;
  if (select count(*) from catalog.wines) <> 0 then
    raise exception 'Guard wi014b: il catalogo canonico non e vuoto.';
  end if;
end $$;

set local session_replication_role = replica;

create temp table geo (paese text, nome text, kind text, id bigint, padre bigint) on commit drop;
create temp table ctx (k text primary key, v bigint not null) on commit drop;

do $$
declare
  v_src uuid := (select id from catalog.sources where code = 'LIVEX-LWIN7');
  v_run uuid := gen_random_uuid();
  v_rec bigint;
  v_it bigint; v_fr bigint; v_es bigint; v_r bigint; v_z bigint; v_a bigint;
  p integer; r integer; z integer; a integer;
  v_paesi text[] := array['Italy', 'France', 'Spain'];
  v_pid bigint[];
begin
  insert into catalog.source_records (source_id, external_id, status, scope, payload, raw, content_hash, first_seen_run, changed_in_run)
    values (v_src, '9999998', 'Live', 'wine', '{}', '{}', repeat('f', 64), v_run, v_run) returning id into v_rec;
  for p in 1..3 loop
    insert into catalog.territories (source_id, kind, name, name_key, natural_key) values (v_src, 'country', v_paesi[p], lower(v_paesi[p]), 'b14-' || p) returning id into v_r;
    v_pid := v_pid || v_r;
    for r in 1..20 loop
      insert into catalog.territories (source_id, kind, name, name_key, natural_key) values (v_src, 'region', 'Regione ' || p || '-' || r, lower('regione ' || p || '-' || r), 'b14-' || p || '-' || r) returning id into v_z;
      insert into catalog.territory_edges values (v_z, v_r);
      for z in 1..4 loop
        insert into catalog.territories (source_id, kind, name, name_key, natural_key) values (v_src, 'zone', 'Zona ' || p || '-' || r || '-' || z, lower('zona ' || p || '-' || r || '-' || z), 'b14-' || p || '-' || r || '-' || z) returning id into v_a;
        insert into catalog.territory_edges values (v_a, v_z);
        for a in 1..2 loop
          insert into catalog.territories (source_id, kind, name, name_key, natural_key) values (v_src, 'appellation', 'Denominazione ' || p || '-' || r || '-' || z || '-' || a, lower('denominazione ' || p || '-' || r || '-' || z || '-' || a), 'b14-' || p || '-' || r || '-' || z || '-' || a) returning id into v_it;
          insert into catalog.territory_edges values (v_it, v_a);
          insert into geo values (v_paesi[p], 'Denominazione ' || p || '-' || r || '-' || z || '-' || a, 'appellation', v_it, v_a);
        end loop;
      end loop;
    end loop;
  end loop;
  insert into ctx values ('rec', v_rec), ('it', v_pid[1]), ('fr', v_pid[2]), ('es', v_pid[3]);
  -- Una regione, una zona e una denominazione con il NOME DEL CASO (ricerca per luogo noto): «Piedmont» e «Langhe».
  update catalog.territories set name = 'Piedmont', name_key = 'piedmont' where natural_key = 'b14-1-1';
  update catalog.territories set name = 'Langhe', name_key = 'langhe' where natural_key = 'b14-1-1-1';
  update catalog.territories set name = 'Champagne', name_key = 'champagne' where natural_key = 'b14-2-1';
  update catalog.territories set name = 'Tuscany', name_key = 'tuscany' where natural_key = 'b14-1-2';
  update catalog.public_projection_settings set enabled = true;
end $$;

create temp table misure (taglia integer, caso text, ms numeric, righe integer, attese integer, esatte boolean) on commit drop;
grant all on misure to authenticated;

create function pg_temp.misura(p_taglia integer, p_caso text, p_colore text, p_stile text, p_luoghi text[], p_testo text[], p_attese integer)
returns void language plpgsql as $f$
declare t0 timestamptz; n integer; ok boolean;
begin
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000b14","role":"authenticated"}', true);
  set local role authenticated;
  perform 1 from public.vini_canonici_per_caratteristiche(p_colore, p_stile, p_luoghi, p_testo, 15);   -- riscaldamento
  t0 := clock_timestamp();
  select count(*) into n from public.vini_canonici_per_caratteristiche(p_colore, p_stile, p_luoghi, p_testo, 15);
  insert into misure values (p_taglia, p_caso, round(extract(epoch from clock_timestamp() - t0) * 1000, 1), n, least(p_attese, 15), n = least(p_attese, 15));
  reset role;
  -- il limite per identità non deve falsare la misura
  delete from private.rate_limit_buckets where scope = 'ricerca-caratteristiche';
end $f$;

-- Produttori: 20.000 fissi, creati una volta. Vini: caricati a blocchi per misurare più taglie.
insert into catalog.producers (name, name_key, country_territory_id, natural_key, origin, status, source_id, source_record_id)
  select 'Produttore ' || n, 'produttore ' || n,
         case when n % 10 < 7 then (select v from ctx where k = 'it') when n % 10 < 9 then (select v from ctx where k = 'fr') else (select v from ctx where k = 'es') end,
         'produttore ' || n || chr(31) || n, 'promotion', 'active',
         (select id from catalog.sources where code = 'LIVEX-LWIN7'), (select v from ctx where k = 'rec')
    from generate_series(1, 20000) n;

create function pg_temp.vini(p_da integer, p_a integer) returns void language plpgsql as $f$
declare v_src uuid := (select id from catalog.sources where code = 'LIVEX-LWIN7'); v_rec bigint := (select v from ctx where k = 'rec');
begin
  insert into catalog.wines (lwin7, producer_id, name, name_key, colour, wine_type, sub_type, designation, territory_id, origin, status, source_id, source_record_id, search_key)
    select lpad((1000000 + n)::text, 7, '0'), pr.id,
           nm.nome || ' Riserva ' || (n % 997), 'vino ' || n,
           case when n % 20 < 11 then 'Red' when n % 20 < 19 then 'White' else 'Rose' end,
           'Wine',
           case when n % 15 = 0 then 'Sparkling' else 'Still' end,
           case when n % 3 = 0 then nm.nome else null end,
           (select id from catalog.territories t where t.natural_key = 'b14-' || (1 + (n / 7) % 3) || '-' || (1 + (n / 11) % 20) || '-' || (1 + (n / 3) % 4) || '-' || (1 + (n / 5) % 2)),
           'promotion', 'active', v_src, v_rec,
           public.vini_normalizza(pr.name || ' ' || nm.nome || ' Riserva ' || (n % 997))
      from generate_series(p_da, p_a) n
      join lateral (select id, name from catalog.producers where natural_key = 'produttore ' || (1 + n % 20000) || chr(31) || (1 + n % 20000)) pr on true
      join lateral (select (array['Barolo','Chianti Classico','Brunello','Amarone','Soave','Franciacorta Brut','Etna Rosso','Taurasi'])[1 + n % 8] as nome) nm on true;
end $f$;

set local session_replication_role = replica;
select pg_temp.vini(1, 50000);
set local session_replication_role = origin;
analyze catalog.wines; analyze catalog.producers; analyze catalog.territories; analyze catalog.territory_edges;

-- Verità calcolata sulle tabelle, per ogni taglia: quante identità soddisfano i vincoli (il tetto delle righe è 15).
create function pg_temp.misure_taglia(p_taglia integer) returns void language plpgsql as $f$
declare
  g_rosso_pie integer; g_spum_fr integer; g_tosc integer; g_rosso integer; g_barolo integer; g_langhe_barolo integer; g_it_rosso integer;
begin
  select count(*) into g_rosso_pie from catalog.wines w where w.status = 'active' and w.colour = 'Red'
    and w.territory_id in (with recursive d(id) as (select id from catalog.territories where name_key = 'piedmont' union select e.child_id from d join catalog.territory_edges e on e.parent_id = d.id) select id from d);
  select count(*) into g_spum_fr from catalog.wines w join catalog.producers p on p.id = w.producer_id
    where w.status = 'active' and w.sub_type = 'Sparkling' and (p.country_territory_id = (select v from ctx where k = 'fr')
      or w.territory_id in (with recursive d(id) as (select id from catalog.territories where name_key = 'france' union select e.child_id from d join catalog.territory_edges e on e.parent_id = d.id) select id from d));
  select count(*) into g_tosc from catalog.wines w where w.status = 'active'
    and w.territory_id in (with recursive d(id) as (select id from catalog.territories where name_key = 'tuscany' union select e.child_id from d join catalog.territory_edges e on e.parent_id = d.id) select id from d);
  select count(*) into g_rosso from catalog.wines w where w.status = 'active' and w.colour = 'Red';
  select count(*) into g_barolo from catalog.wines w where w.status = 'active' and w.search_key like '%barolo%';

  perform pg_temp.misura(p_taglia, 'rosso + piemonte (regione nota, nome italiano)', 'red', null, array['piemonte'], array[]::text[], g_rosso_pie);
  perform pg_temp.misura(p_taglia, 'spumante francese (stile + paese)', null, 'sparkling', array['francia'], array[]::text[], g_spum_fr);
  perform pg_temp.misura(p_taglia, 'toscana da sola (luogo)', null, null, array['toscana'], array[]::text[], g_tosc);
  perform pg_temp.misura(p_taglia, 'langhe + parola «barolo» (luogo + parola ordinante)', null, null, array['langhe'], array['barolo'], 15);
  perform pg_temp.misura(p_taglia, 'solo colore rosso (peggior caso: ~55% del catalogo)', 'red', null, array[]::text[], array[]::text[], g_rosso);
  perform pg_temp.misura(p_taglia, 'rosso + italia (paese: ~40% del catalogo)', 'red', null, array['italia'], array[]::text[], 15);
  perform pg_temp.misura(p_taglia, 'solo parola «barolo» (obbligatoria)', null, null, array[]::text[], array['barolo'], g_barolo);
  perform pg_temp.misura(p_taglia, 'luogo sconosciuto', 'red', null, array['atlantide'], array[]::text[], 0);
  perform pg_temp.misura(p_taglia, 'input enorme (limiti applicati)', 'red', null, array[repeat('piemonte ', 400), 'b', 'c', 'd', 'e', 'f', 'g'], array[repeat('barolo ', 400)], 0);
end $f$;

select pg_temp.misure_taglia(50000);
set local session_replication_role = replica;
select pg_temp.vini(50001, 100000);
set local session_replication_role = origin;
analyze catalog.wines;
select pg_temp.misure_taglia(100000);
set local session_replication_role = replica;
select pg_temp.vini(100001, 200000);
set local session_replication_role = origin;
analyze catalog.wines;
select pg_temp.misure_taglia(200000);

\echo === MISURE (ms) per taglia: stesso caso, record crescenti ===
select caso, max(ms) filter (where taglia = 50000) as "50k", max(ms) filter (where taglia = 100000) as "100k",
       max(ms) filter (where taglia = 200000) as "200k", bool_and(esatte) as esatte_e_complete
  from misure group by caso order by 1;
\echo === righe restituite / attese (tetto 15) ===
select taglia, caso, righe, attese, esatte from misure where not esatte or taglia = 200000 order by taglia, caso;

-- Esattezza: ogni riga restituita soddisfa i vincoli (rosso + piemonte).
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000b14","role":"authenticated"}', true) as _j \gset
create temp table r_ver on commit drop as select * from public.vini_canonici_per_caratteristiche('red', null, array['piemonte'], array[]::text[], 20);
reset role;
select 'esattezza rosso+piemonte: ' || count(*) || ' righe, tutte rosse e nel Piemonte = '
       || bool_and(w.colour = 'Red' and w.territory_id in (with recursive d(id) as (select id from catalog.territories where name_key = 'piedmont' union select e.child_id from d join catalog.territory_edges e on e.parent_id = d.id) select id from d)) as esattezza
  from r_ver r join catalog.wines w on w.id = r.vino_id;

\echo === Piani (come proprietario) ===
explain (analyze, costs off, timing off, summary off)
  select w.id from catalog.wines w
   where w.status = 'active' and lower(w.colour) = 'red'
     and w.territory_id = any (array(with recursive d(id) as (select id from catalog.territories where name_key = 'piedmont' union select e.child_id from d join catalog.territory_edges e on e.parent_id = d.id) select id from d))
   order by w.search_key limit 15;

rollback;
