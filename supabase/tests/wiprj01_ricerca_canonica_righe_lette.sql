-- WI-PROJECTION-01 (griglia wiprj01): QUANTE RIGHE legge la ricerca canonica, non quanto tempo impiega.
--
-- Difetto misurato su 159.614 vini: da quando la ricerca risolve anche il record LWIN assegnato (WI-015A) il join
-- supera `join_collapse_limit`; il filtro sull'identificativo non raggiungeva più `catalog.wines` e ogni ricerca
-- univa TUTTI i vini e tutti i record di fonte prima di tenerne al massimo 20 (identificativo: 4 ms -> 455 ms).
--
-- La prova usa i contatori di transazione di PostgreSQL (`pg_stat_xact_all_tables`): sono deterministici e non
-- dipendono dalla macchina. SOLO stack locale/effimero; tutto vive nella transazione chiusa da ROLLBACK.

begin;

\set ON_ERROR_STOP on

do $$
begin
  if exists (select 1 from auth.users where email is null or email not like '%.test') then
    raise exception 'Guard wiprj01: il database contiene utenti reali, griglia rifiutata.';
  end if;
  if (select count(*) from catalog.wines) <> 0 or (select count(*) from catalog.source_records) <> 0 then
    raise exception 'Guard wiprj01: il catalogo canonico non e vuoto, griglia rifiutata.';
  end if;
  if (select enabled from catalog.public_projection_settings) then
    raise exception 'Guard wiprj01: la proiezione pubblica e accesa, griglia rifiutata.';
  end if;
  -- Con i contatori spenti ogni differenza varrebbe 0 e i limiti superiori sarebbero sempre rispettati.
  if current_setting('track_counts') <> 'on' then
    raise exception 'Guard wiprj01: track_counts spento, la prova non misurerebbe nulla.';
  end if;
end $$;

create temp table esiti_wiprj01 (id text primary key, descrizione text not null, passed boolean not null, detail text not null)
  on commit drop;

create function pg_temp.registra(p_id text, p_desc text, p_ok boolean, p_detail text default '')
returns void language sql as $f$
  insert into esiti_wiprj01 values (p_id, p_desc, coalesce(p_ok, false), coalesce(p_detail, ''));
$f$;

-- Righe lette finora in questa transazione da una tabella, per scansione sequenziale o per indice.
create function pg_temp.lette(p_tabella regclass) returns bigint language sql volatile as $f$
  select coalesce(sum(coalesce(seq_tup_read, 0) + coalesce(idx_tup_fetch, 0)), 0)::bigint
    from pg_stat_xact_all_tables where relid = p_tabella
$f$;

-- Una ricerca senza identità (nessun contatore consumato): righe restituite e righe lette dalle due tabelle grandi.
create function pg_temp.misura(p_produttore text, p_nome text, p_codice text default null)
returns jsonb language plpgsql as $f$
declare
  v jsonb;
  w0 bigint := pg_temp.lette('catalog.wines');
  s0 bigint := pg_temp.lette('catalog.source_records');
  w1 bigint;
  s1 bigint;
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  set local role service_role;
  select coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb) into v
    from public.vini_canonici_cerca(p_produttore, p_nome, 15, p_codice) r;
  reset role;
  perform set_config('request.jwt.claims', '{}', true);
  w1 := pg_temp.lette('catalog.wines');
  s1 := pg_temp.lette('catalog.source_records');
  return jsonb_build_object('righe', v, 'n', jsonb_array_length(v), 'vini_letti', w1 - w0, 'record_letti', s1 - s0);
end;
$f$;

-- ---------------------------------------------------------------------------------------------
-- Fixture: 4.000 vini e 6.000 record Live (trigger spenti solo per inserire righe «promosse»)
-- ---------------------------------------------------------------------------------------------
set local session_replication_role = replica;

do $$
declare
  v_src uuid := (select id from catalog.sources where code = 'LIVEX-LWIN7');
  v_run uuid := gen_random_uuid();
  v_it bigint;
  v_rec bigint;
  v_prod uuid;
  v_bersaglio uuid;
begin
  insert into catalog.territories (source_id, kind, name, name_key, natural_key)
    values (v_src, 'country', 'Italia', 'italia', 'it') returning id into v_it;
  insert into catalog.source_records (source_id, external_id, status, scope, payload, raw, content_hash, first_seen_run, changed_in_run)
    select v_src, (2000000 + n)::text, 'Live', 'wine', '{}'::jsonb, '{}'::jsonb, repeat('e', 64), v_run, v_run
      from generate_series(1, 6000) n;
  select id into v_rec from catalog.source_records where external_id = '2000001';
  insert into catalog.producers (name, name_key, country_territory_id, natural_key, origin, status, source_id, source_record_id)
    values ('Produttore Qk', 'produttore qk', v_it, 'produttore qk' || chr(31) || 'italia', 'promotion', 'active', v_src, v_rec)
    returning id into v_prod;
  insert into catalog.wines (lwin7, producer_id, name, name_key, origin, status, source_id, source_record_id, search_key)
    select (1200000 + n)::text, v_prod, 'Qkcomune ' || n, 'qkcomune ' || n, 'promotion', 'active', v_src, v_rec,
           public.vini_normalizza('Produttore Qk Qkcomune ' || n)
      from generate_series(1, 4000) n;
  select id into v_bersaglio from catalog.wines where lwin7 = '1203000';
  insert into catalog.entity_aliases (wine_id, kind, alias, alias_key, source_id, source_record_id)
    values (v_bersaglio, 'combined_lwin', '1999999', '1999999', v_src, v_rec);
  -- Un vino confluito nel bersaglio (in più rispetto ai 4.000: non entra nelle corrispondenze di testo).
  insert into catalog.wines (lwin7, producer_id, name, name_key, origin, status, merged_into, merge_id, source_id,
                             source_record_id, search_key)
    values ('1209001', v_prod, 'Qkconfluito', 'qkconfluito', 'promotion', 'merged', v_bersaglio, 1, v_src, v_rec,
            public.vini_normalizza('Produttore Qk Qkconfluito'));
end $$;

set local session_replication_role = origin;
analyze catalog.wines;
analyze catalog.producers;
analyze catalog.source_records;
analyze catalog.entity_aliases;

update catalog.public_projection_settings set enabled = true, note = 'wiprj01: accesa solo dentro la transazione';

-- ---------------------------------------------------------------------------------------------
-- I. Identificativi: si leggono le sole righe cercate
-- ---------------------------------------------------------------------------------------------
do $$
declare
  v jsonb;
  v_uuid uuid := (select id from catalog.wines where lwin7 = '1203000');
begin
  v := pg_temp.misura('', '', '1201234');
  perform pg_temp.registra('I01', 'identificativo LWIN-7: restituisce il vino e legge al massimo 10 righe di catalog.wines',
    (v ->> 'n')::int = 1 and v -> 'righe' -> 0 ->> 'lwin7' = '1201234' and (v ->> 'vini_letti')::bigint between 1 and 10,
    'n=' || (v ->> 'n') || ' vini_letti=' || (v ->> 'vini_letti'));
  perform pg_temp.registra('I02', 'identificativo LWIN-7: non legge i record di fonte',
    (v ->> 'record_letti')::bigint <= 5, 'record_letti=' || (v ->> 'record_letti'));
  v := pg_temp.misura('', '', '1999999');
  perform pg_temp.registra('I03', 'LWIN di un record Combined: risolto sul vino di destinazione con al massimo 10 righe lette',
    (v ->> 'n')::int = 1 and v -> 'righe' -> 0 ->> 'lwin7' = '1203000' and (v ->> 'vini_letti')::bigint between 1 and 10,
    'n=' || (v ->> 'n') || ' vini_letti=' || (v ->> 'vini_letti'));
  v := pg_temp.misura('', '', v_uuid::text);
  perform pg_temp.registra('I04', 'identificativo UUID: al massimo 10 righe lette',
    (v ->> 'n')::int = 1 and (v ->> 'vini_letti')::bigint between 1 and 10,
    'n=' || (v ->> 'n') || ' vini_letti=' || (v ->> 'vini_letti'));
  v := pg_temp.misura('', '', (select id::text from catalog.wines where lwin7 = '1209001'));
  perform pg_temp.registra('I06', 'UUID di un vino confluito: restituisce il conservato, al massimo 10 righe lette',
    (v ->> 'n')::int = 1 and v -> 'righe' -> 0 ->> 'vino_id' = v_uuid::text and (v ->> 'vini_letti')::bigint between 1 and 10,
    'n=' || (v ->> 'n') || ' vini_letti=' || (v ->> 'vini_letti'));
  v := pg_temp.misura('', '', '1888888');
  perform pg_temp.registra('I05', 'identificativo inesistente: nessuna riga e nessuna lettura di massa',
    (v ->> 'n')::int = 0 and (v ->> 'vini_letti')::bigint <= 10 and (v ->> 'record_letti')::bigint <= 5,
    'vini_letti=' || (v ->> 'vini_letti') || ' record_letti=' || (v ->> 'record_letti'));
end $$;

-- ---------------------------------------------------------------------------------------------
-- T. Testo: i dati di contorno si uniscono alle sole righe scelte
-- ---------------------------------------------------------------------------------------------
do $$
declare
  v jsonb;
begin
  v := pg_temp.misura('', 'qkcomune');
  -- Controllo positivo: tutte le 4.000 corrispondenze vanno comunque lette per ordinarle (nessun tetto di scansione).
  perform pg_temp.registra('T01', '4.000 corrispondenze: tutte esaminate, 15 righe, nessuna lettura dei record di fonte',
    (v ->> 'n')::int = 15 and (v ->> 'vini_letti')::bigint >= 4000 and (v ->> 'record_letti')::bigint <= 40,
    'n=' || (v ->> 'n') || ' vini_letti=' || (v ->> 'vini_letti') || ' record_letti=' || (v ->> 'record_letti'));
  perform pg_temp.registra('T02', 'le righe scelte portano comunque paese, fonte, licenza e attribuzione',
    (select bool_and(e ->> 'paese' = 'Italia' and e ->> 'fonte_nome' is not null and e ->> 'fonte_licenza' is not null
                     and e ->> 'attribuzione' is not null and e ->> 'produttore' = 'Produttore Qk')
       from jsonb_array_elements(v -> 'righe') e), left((v -> 'righe' -> 0)::text, 200));
  perform pg_temp.registra('T03', 'ordine invariato: punteggio, search_key, lwin7, id',
    (select array_agg(e ->> 'lwin7' order by o) from jsonb_array_elements(v -> 'righe') with ordinality t(e, o))
    = (select array_agg(x.lwin7 order by x.rn) from (
         select w.lwin7, row_number() over (order by w.search_key, w.lwin7, w.id) rn from catalog.wines w
          where w.search_key like '%qkcomune%') x where x.rn <= 15));
end $$;

select id, descrizione, passed, detail from esiti_wiprj01 order by id;

do $$
begin
  if exists (select 1 from esiti_wiprj01 where not passed) then
    raise exception 'wiprj01: casi rossi: %', (select string_agg(id || ' ' || left(detail, 200), ' | ' order by id) from esiti_wiprj01 where not passed);
  end if;
end $$;

rollback;
