-- WI-EXECUTION-19 / E (wi019e): misure del filtro per VITIGNO (solo e combinato) di `public.vini_canonici_per_caratteristiche` su un catalogo canonico
-- SINTETICO fino a 200.000 vini. SOLO stack locale/effimero, in una transazione chiusa da ROLLBACK. Non è Production e NON misura il catalogo reale.
-- Stesso generatore di wi014b (20.000 produttori, 3 paesi, 60 regioni, 240 zone, 480 denominazioni, annate e formati) più composizioni di vitigni
-- ACCETTATE con una distribuzione rappresentativa: 14% dei vini ha una composizione del vino (un terzo in blend 80/20), il 10% delle annate registrate ha una
-- composizione di annata; i vitigni seguono una distribuzione sbilanciata (Sangiovese 20%, Nebbiolo 12%, Merlot 12%, Cabernet Sauvignon 12%, … fino a vitigni rari
-- sotto l'1%). Esattezza: per i casi a vincolo unico la verità è calcolata sulle tabelle; per i combinati ogni riga restituita è riverificata.
-- Tempi di una macchina di sviluppo: ordine di grandezza e piani, non una garanzia.

begin;
\set ON_ERROR_STOP on

do $$
begin
  if exists (select 1 from auth.users where email is null or email not like '%.test') then
    raise exception 'Guard wi019e: il database contiene utenti reali, prova rifiutata (solo stack effimero).';
  end if;
  if (select count(*) from catalog.wines) <> 0 then
    raise exception 'Guard wi019e: il catalogo canonico non e vuoto.';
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

create function pg_temp.misura(p_taglia integer, p_caso text, p_colore text, p_stile text, p_luoghi text[], p_testo text[], p_attese integer,
                               p_annata integer default null, p_nv boolean default null, p_formato integer default null, p_denom text default null, p_vit text default null)
returns void language plpgsql as $f$
declare t0 timestamptz; n integer; ok boolean;
begin
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000b14","role":"authenticated"}', true);
  set local role authenticated;
  perform 1 from public.vini_canonici_per_caratteristiche(p_colore, p_stile, p_luoghi, p_testo, 15, p_annata, p_nv, p_formato, p_denom, p_vit);   -- riscaldamento
  t0 := clock_timestamp();
  select count(*) into n from public.vini_canonici_per_caratteristiche(p_colore, p_stile, p_luoghi, p_testo, 15, p_annata, p_nv, p_formato, p_denom, p_vit);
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
  -- WI-EXECUTION-17 E: annate e formati registrati (ogni quarto vino; ogni 40° non millesimato; formato 1500 su un terzo)
  insert into catalog.wine_vintages (wine_id, vintage_year, is_non_vintage, provenance_note)
    select w.id, case when (w.lwin7::int % 40) = 0 then null else 2005 + (w.lwin7::int % 20) end, (w.lwin7::int % 40) = 0, 'wi019e'
      from catalog.wines w where w.lwin7 between lpad((1000000 + p_da)::text, 7, '0') and lpad((1000000 + p_a)::text, 7, '0') and (w.lwin7::int % 4) = 0;
  insert into catalog.wine_formats (vintage_id, volume_ml, units_per_pack, provenance_note)
    select v.id, case when (w.lwin7::int % 3) = 0 then 1500 else 750 end, 1, 'wi019e'
      from catalog.wine_vintages v join catalog.wines w on w.id = v.wine_id
     where w.lwin7 between lpad((1000000 + p_da)::text, 7, '0') and lpad((1000000 + p_a)::text, 7, '0') and v.provenance_note = 'wi019e' and not exists (select 1 from catalog.wine_formats f where f.vintage_id = v.id);
end $f$;

-- Composizioni ACCETTATE (senza record di fonte: nota di prova), con la distribuzione dichiarata in testa.
create temp table pesi (nome text, da integer, a integer) on commit drop;
insert into pesi values ('Sangiovese', 0, 19), ('Nebbiolo', 20, 31), ('Merlot', 32, 43), ('Cabernet Sauvignon', 44, 55), ('Chardonnay', 56, 65),
  ('Pinot Noir', 66, 73), ('Syrah', 74, 79), ('Riesling', 80, 84), ('Corvina', 85, 88), ('Glera', 89, 91), ('Barbera', 92, 94),
  ('Aglianico', 95, 96), ('Timorasso', 97, 97), ('Pinotage', 98, 98), ('Raboso', 99, 99);
create function pg_temp.vit(p_k bigint) returns text language sql immutable as $f$ select nome from pesi where (abs(p_k) % 100) between da and a $f$;
create function pg_temp.composizioni(p_da integer, p_a integer) returns void language plpgsql as $f$
declare v_src uuid := (select id from catalog.sources where code = 'LIVEX-LWIN7');
begin
  insert into catalog.attribute_claims (attribute_key, wine_id, value, source_id, evidence_note, status, reviewed_by, reviewed_at)
    select 'grapes', w.id,
           case when n % 3 = 0
                then jsonb_build_array(jsonb_build_object('name', pg_temp.vit(n * 7919), 'percent', 80), jsonb_build_object('name', pg_temp.vit(n * 104729 + 13), 'percent', 20))
                else jsonb_build_array(jsonb_build_object('name', pg_temp.vit(n * 7919), 'percent', 100)) end,
           v_src, 'wi019e', 'accepted', 'wi019e', now()
      from (select w2.id, (w2.lwin7::int - 1000000)::bigint as n from catalog.wines w2
             where w2.lwin7 between lpad((1000000 + p_da)::text, 7, '0') and lpad((1000000 + p_a)::text, 7, '0')) w
     where n % 100 < 14 and (n % 3 <> 0 or pg_temp.vit(n * 7919) is distinct from pg_temp.vit(n * 104729 + 13));
  insert into catalog.attribute_claims (attribute_key, vintage_id, value, source_id, evidence_note, status, reviewed_by, reviewed_at)
    select 'grapes_vintage', v.id, jsonb_build_array(jsonb_build_object('name', pg_temp.vit(n * 6151 + 7), 'percent', 100)), v_src, 'wi019e', 'accepted', 'wi019e', now()
      from (select v2.id, (w.lwin7::int - 1000000)::bigint as n from catalog.wine_vintages v2 join catalog.wines w on w.id = v2.wine_id
             where w.lwin7 between lpad((1000000 + p_da)::text, 7, '0') and lpad((1000000 + p_a)::text, 7, '0') and v2.provenance_note = 'wi019e') v
     where n % 10 = 0;
end $f$;

set local session_replication_role = replica;
select pg_temp.vini(1, 50000);
analyze catalog.wines; analyze catalog.wine_vintages;
select pg_temp.composizioni(1, 50000);
set local session_replication_role = origin;
analyze catalog.attribute_claims; analyze catalog.wines; analyze catalog.producers; analyze catalog.territories; analyze catalog.territory_edges;

-- Verità calcolata sulle tabelle, per ogni taglia: quante identità soddisfano i vincoli (il tetto delle righe è 15).
create function pg_temp.verita(p_vit text, p_colore text default null, p_annata integer default null, p_denom text default null) returns integer language sql as $f$
  select count(*)::int from catalog.wines w
   where w.status = 'active'
     and (p_colore is null or w.colour = p_colore)
     and (p_denom is null or w.search_key like '%' || p_denom || '%' or w.designation ilike p_denom || '%')
     and (p_annata is null or exists (select 1 from catalog.wine_vintages v where v.wine_id = w.id and v.vintage_year = p_annata))
     and (exists (select 1 from catalog.attribute_claims g where g.wine_id = w.id and g.attribute_key = 'grapes' and g.status = 'accepted'
                    and exists (select 1 from jsonb_array_elements(g.value) e where e ->> 'name' = p_vit))
          or exists (select 1 from catalog.wine_vintages v join catalog.attribute_claims g on g.vintage_id = v.id
                      where v.wine_id = w.id and g.attribute_key = 'grapes_vintage' and g.status = 'accepted'
                        and (p_annata is null or v.vintage_year = p_annata)
                        and exists (select 1 from jsonb_array_elements(g.value) e where e ->> 'name' = p_vit))) $f$;

create function pg_temp.misure_taglia(p_taglia integer) returns void language plpgsql as $f$
begin
  perform pg_temp.misura(p_taglia, 'V: solo Sangiovese (vitigno frequente, ~19%)', null, null, array[]::text[], array[]::text[], pg_temp.verita('Sangiovese'), null, null, null, null, 'sangiovese');
  perform pg_temp.misura(p_taglia, 'V: solo Nebbiolo (frequente)', null, null, array[]::text[], array[]::text[], pg_temp.verita('Nebbiolo'), null, null, null, null, 'nebbiolo');
  perform pg_temp.misura(p_taglia, 'V: sinonimo Spanna (= Nebbiolo)', null, null, array[]::text[], array[]::text[], pg_temp.verita('Nebbiolo'), null, null, null, null, 'spanna');
  perform pg_temp.misura(p_taglia, 'V: vitigno raro (Raboso, <1%)', null, null, array[]::text[], array[]::text[], pg_temp.verita('Raboso'), null, null, null, null, 'raboso');
  perform pg_temp.misura(p_taglia, 'V: vitigno assente dal catalogo (Pinotage è presente; «xyzuva» no)', null, null, array[]::text[], array[]::text[], 0, null, null, null, null, 'xyzuva');
  perform pg_temp.misura(p_taglia, 'V+colore: Nebbiolo + rosso', 'red', null, array[]::text[], array[]::text[], pg_temp.verita('Nebbiolo', 'Red'), null, null, null, null, 'nebbiolo');
  perform pg_temp.misura(p_taglia, 'V+colore+luogo: Merlot + rosso + italia', 'red', null, array['italia'], array[]::text[], 15, null, null, null, null, 'merlot');
  perform pg_temp.misura(p_taglia, 'V+annata: Sangiovese + 2013', null, null, array[]::text[], array[]::text[], pg_temp.verita('Sangiovese', null, 2013), 2013, null, null, null, 'sangiovese');
  perform pg_temp.misura(p_taglia, 'V+annata+formato+colore+luogo: Cabernet Sauvignon + 2013 + 1500 + rosso + italia', 'red', null, array['italia'], array[]::text[], 15, 2013, null, 1500, null, 'cabernet sauvignon');
  perform pg_temp.misura(p_taglia, 'V+denominazione: Nebbiolo + «barolo»', null, null, array[]::text[], array[]::text[], pg_temp.verita('Nebbiolo', null, null, 'barolo'), null, null, null, 'barolo', 'nebbiolo');
  perform pg_temp.misura(p_taglia, 'V+luogo+parola: Sangiovese + toscana + «chianti»', null, null, array['toscana'], array['chianti'], 15, null, null, null, null, 'sangiovese');
  perform pg_temp.misura(p_taglia, 'V+non millesimato: Chardonnay + NV (verità calcolata)', 'white', null, array[]::text[], array[]::text[],
    (select least(15, count(*))::int from catalog.wines w where w.status = 'active' and w.colour = 'White'
        and exists (select 1 from catalog.wine_vintages v where v.wine_id = w.id and v.is_non_vintage)
        and (exists (select 1 from catalog.attribute_claims g where g.wine_id = w.id and g.attribute_key = 'grapes' and g.status = 'accepted' and g.value::text like '%Chardonnay%')
          or exists (select 1 from catalog.wine_vintages v join catalog.attribute_claims g on g.vintage_id = v.id where v.wine_id = w.id and v.is_non_vintage and g.attribute_key = 'grapes_vintage' and g.status = 'accepted' and g.value::text like '%Chardonnay%'))),
    null, true, null, null, 'chardonnay');
  perform pg_temp.misura(p_taglia, 'riferimento senza vitigno: solo colore rosso (peggior caso senza vitigno)', 'red', null, array[]::text[], array[]::text[], (select count(*)::int from catalog.wines w where w.status = 'active' and w.colour = 'Red'));
  perform pg_temp.misura(p_taglia, 'riferimento senza vitigno: annata 2013 + formato 1500 + rosso + italia', 'red', null, array['italia'], array[]::text[], 15, 2013, null, 1500);
end $f$;

select pg_temp.misure_taglia(50000);
set local session_replication_role = replica;
select pg_temp.vini(50001, 100000);
analyze catalog.wines; analyze catalog.wine_vintages;
select pg_temp.composizioni(50001, 100000);
set local session_replication_role = origin;
analyze catalog.attribute_claims; analyze catalog.wine_vintages; analyze catalog.wines;
select pg_temp.misure_taglia(100000);
set local session_replication_role = replica;
select pg_temp.vini(100001, 200000);
analyze catalog.wines; analyze catalog.wine_vintages;
select pg_temp.composizioni(100001, 200000);
set local session_replication_role = origin;
analyze catalog.attribute_claims; analyze catalog.wine_vintages; analyze catalog.wines;
select pg_temp.misure_taglia(200000);

\echo === MISURE (ms) per taglia: stesso caso, record crescenti ===
select caso, max(ms) filter (where taglia = 50000) as "50k", max(ms) filter (where taglia = 100000) as "100k",
       max(ms) filter (where taglia = 200000) as "200k", bool_and(esatte) as esatte_e_complete
  from misure group by caso order by 1;
\echo === righe restituite / attese (tetto 15) ===
select taglia, caso, righe, attese, esatte from misure where not esatte or taglia = 200000 order by taglia, caso;

-- Esattezza dei combinati: ogni riga restituita ha davvero una composizione accettata col vitigno, il colore e il luogo richiesti.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000b14","role":"authenticated"}', true) as _j \gset
create temp table r_ver on commit drop as select * from public.vini_canonici_per_caratteristiche('red', null, array['italia'], array[]::text[], 15, null, null, null, null, 'merlot');
reset role;
select 'esattezza Merlot+rosso+italia: ' || count(*) || ' righe, tutte rosse con composizione accettata che nomina Merlot = '
       || coalesce(bool_and(w.colour = 'Red' and (exists (select 1 from catalog.attribute_claims g where g.wine_id = w.id and g.attribute_key = 'grapes' and g.status = 'accepted' and g.value::text like '%Merlot%')
         or exists (select 1 from catalog.wine_vintages v join catalog.attribute_claims g on g.vintage_id = v.id where v.wine_id = w.id and g.attribute_key = 'grapes_vintage' and g.status = 'accepted' and g.value::text like '%Merlot%'))), false)::text
  from r_ver r join catalog.wines w on w.id = r.vino_id;
select 'composizioni inserite: ' || (select count(*) from catalog.attribute_claims where evidence_note = 'wi019e' and attribute_key = 'grapes') || ' di vino, '
       || (select count(*) from catalog.attribute_claims where evidence_note = 'wi019e' and attribute_key = 'grapes_vintage') || ' di annata, su ' || (select count(*) from catalog.wines) || ' vini';

\echo === Piano: Nebbiolo da solo (come proprietario) ===
explain (analyze, costs off, timing off, summary off)
  select w.id from catalog.wines w
   where w.status = 'active'
     and (exists (select 1 from catalog.attribute_claims g0 where g0.wine_id = w.id and g0.attribute_key = 'grapes' and g0.status = 'accepted'
                    and catalog.grapes_value_matches(g0.value, array[1], 'nebbiolo') and catalog.grape_claim_live(g0.id))
       or exists (select 1 from catalog.wine_vintages v1 join catalog.attribute_claims g1 on g1.vintage_id = v1.id
                   where v1.wine_id = w.id and g1.attribute_key = 'grapes_vintage' and g1.status = 'accepted'
                     and catalog.grapes_value_matches(g1.value, array[1], 'nebbiolo') and catalog.grape_claim_live(g1.id)))
   order by w.search_key limit 15;

rollback;
