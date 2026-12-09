-- WI-EXECUTION-17 (griglia wi017a): la COPERTURA di uno snapshot decide se l'assenza di un record vale come ritiro.
--
-- Difetto riprodotto (RED prima della migration `20261220100000`): `catalog.finish_import_run` tratta ogni snapshot come lo stato
-- COMPLETO della fonte; uno snapshot parziale (un paese, una query, una pagina) ritirava i record validi non inclusi. Qui si prova
-- che: senza dichiarazione di copertura il comportamento di LWIN è IDENTICO a prima (ritiro per assenza e freno del 20 %);
-- uno snapshot parziale/incrementale/cumulativo NON ritira per assenza; il ritiro per assenza vale solo con copertura completa
-- (della fonte, o di un ambito dichiarato per prefisso di identificativo); la rimozione documentata dalla fonte ritira solo gli
-- identificativi elencati; nessun valore di copertura sconosciuto è accettato.
-- Fonti SINTETICHE (`SINT-COV`) dentro la transazione; solo stack Supabase locale. Chiusa da ROLLBACK. Output: `id, descrizione, passed, detail`.

begin;

\set ON_ERROR_STOP on

do $$
begin
  if exists (select 1 from auth.users where email is null or email not like '%.test') then
    raise exception 'Guard wi017a: il database contiene utenti reali, griglia rifiutata.';
  end if;
end $$;

create temp table esiti (id integer primary key, descrizione text not null, passed boolean not null, detail text not null) on commit drop;

create function pg_temp.rec(p_id integer, p_desc text, p_ok boolean, p_detail text default '')
returns void language sql as $f$ insert into esiti values (p_id, p_desc, coalesce(p_ok, false), coalesce(p_detail, '')) $f$;
create function pg_temp.h(p_x text) returns text language sql as $f$ select md5(p_x) || md5(p_x || 'x') $f$;
create function pg_temp.row(p_ext text, p_v text default 'a') returns jsonb language sql as $f$
  select jsonb_build_object('external_id', p_ext, 'status', 'active', 'scope', 'wine', 'country', 'Italy', 'region', 'Veneto',
    'payload', jsonb_build_object('producer_name', 'P ' || p_ext, 'wine', 'W ' || p_ext), 'raw', '{}'::jsonb,
    'content_hash', pg_temp.h(p_ext || p_v))
$f$;
-- una corsa: snapshot, righe, finish con riepilogo. Restituisce il risultato di finish (o il messaggio d'errore)
create function pg_temp.run(p_snap text, p_ids text[], p_summary jsonb default '{}'::jsonb) returns jsonb language plpgsql as $f$
declare v_run uuid; v_batch jsonb; v_res jsonb;
begin
  v_run := (catalog.begin_import_run('SINT-COV', pg_temp.h(p_snap), p_snap || '.snap', cardinality(p_ids), 'wi017a') ->> 'run_id')::uuid;
  select coalesce(jsonb_agg(pg_temp.row(i)), '[]'::jsonb) into v_batch from unnest(p_ids) i;
  perform catalog.stage_source_records(v_run, v_batch);
  begin
    v_res := catalog.finish_import_run(v_run, cardinality(p_ids), jsonb_build_object('data_rows', cardinality(p_ids)) || p_summary);
  exception when others then
    perform catalog.fail_import_run(v_run, 'wi017a: rifiutata');
    return jsonb_build_object('error', sqlstate, 'message', sqlerrm);
  end;
  return v_res;
end $f$;
create function pg_temp.active() returns text language sql as $f$
  select coalesce(string_agg(r.external_id, ',' order by r.external_id), '') from catalog.source_records r join catalog.sources s on s.id = r.source_id
   where s.code = 'SINT-COV' and r.removed_from_source_at is null $f$;

insert into catalog.sources (code, name, authorization_status, trust_tier) values ('SINT-COV', 'Fonte sintetica copertura', 'authorized', 3);

do $$
declare
  v jsonb;
begin
  -- base: sei record (3 IT, 3 FR), snapshot completo senza dichiarazione di copertura (percorso LWIN)
  v := pg_temp.run('1', array['IT-1','IT-2','IT-3','FR-1','FR-2','FR-3']);
  perform pg_temp.rec(1, 'base: snapshot completo senza copertura dichiarata stage 6 record',
    (v ->> 'new')::int = 6 and (v ->> 'removed_from_source')::int = 0 and pg_temp.active() = 'FR-1,FR-2,FR-3,IT-1,IT-2,IT-3', v::text);

  -- 2. COMPORTAMENTO LWIN INVARIATO: senza `coverage` l'assenza ritira (qui 1 su 6: sotto il freno del 20 %)
  v := pg_temp.run('2', array['IT-1','IT-2','IT-3','FR-1','FR-2']);
  perform pg_temp.rec(2, 'senza copertura dichiarata (percorso LWIN) l''assenza ritira come prima: FR-3 ritirato',
    (v ->> 'removed_from_source')::int = 1 and pg_temp.active() = 'FR-1,FR-2,IT-1,IT-2,IT-3', v::text);

  -- 3. COMPORTAMENTO LWIN INVARIATO: il freno del 20 % resta
  v := pg_temp.run('3', array['IT-1']);
  perform pg_temp.rec(3, 'senza copertura dichiarata il freno del 20 % resta (rimozione di massa rifiutata, 55000)',
    v ->> 'error' = '55000' and pg_temp.active() = 'FR-1,FR-2,IT-1,IT-2,IT-3', v::text);
end $$;

do $$
declare
  v jsonb;
  m text;
begin
  -- 4. SNAPSHOT PARZIALE: solo i FR. Il difetto: gli IT venivano ritirati
  foreach m in array array['partial', 'incremental', 'cumulative'] loop
    v := pg_temp.run('p' || m, array['FR-1','FR-2'], jsonb_build_object('allow_mass_removal', true, 'coverage', m));
    perform pg_temp.rec(case m when 'partial' then 4 when 'incremental' then 5 else 6 end,
      'copertura ' || m || ': nessun ritiro per assenza (nemmeno con allow_mass_removal); gli altri record restano attivi',
      (v ->> 'removed_from_source')::int = 0 and pg_temp.active() = 'FR-1,FR-2,IT-1,IT-2,IT-3' and v ->> 'coverage' = m, v::text);
  end loop;
end $$;

do $$
declare
  v jsonb;
begin
  -- 7. copertura completa dichiarata = come senza dichiarazione
  v := pg_temp.run('c1', array['IT-1','IT-2','IT-3','FR-1'], jsonb_build_object('coverage', 'complete'));
  perform pg_temp.rec(7, 'copertura complete: ritira per assenza (FR-2), il freno del 20 % non cambia',
    (v ->> 'removed_from_source')::int = 1 and pg_temp.active() = 'FR-1,IT-1,IT-2,IT-3', v::text);

  -- 8. complete_scope: completo SOLO per gli identificativi con prefisso IT-; FR non si tocca
  v := pg_temp.run('s1', array['IT-1','IT-3'], jsonb_build_object('allow_mass_removal', true, 'coverage', 'complete_scope', 'scope', jsonb_build_object('external_id_prefix', 'IT-')));
  perform pg_temp.rec(8, 'complete_scope IT- (con consenso al ritiro di massa: 1 su 3 nell ambito): ritira solo IT-2, FR-1 (fuori ambito) resta attivo',
    (v ->> 'removed_from_source')::int = 1 and pg_temp.active() = 'FR-1,IT-1,IT-3', v::text);

  -- 9. complete_scope senza prefisso, e copertura sconosciuta: rifiutati
  v := pg_temp.run('s2', array['IT-1'], jsonb_build_object('coverage', 'complete_scope'));
  perform pg_temp.rec(9, 'complete_scope senza ambito dichiarato: rifiutato (22023), nessun ritiro', v ->> 'error' = '22023' and pg_temp.active() = 'FR-1,IT-1,IT-3', v::text);
  v := pg_temp.run('s3', array['IT-1'], jsonb_build_object('coverage', 'tutto'));
  perform pg_temp.rec(10, 'copertura sconosciuta: rifiutata (22023), nessun ritiro', v ->> 'error' = '22023' and pg_temp.active() = 'FR-1,IT-1,IT-3', v::text);

  -- 11. il prefisso vuoto o con caratteri jolly non allarga l'ambito
  v := pg_temp.run('s4', array['IT-1'], jsonb_build_object('coverage', 'complete_scope', 'scope', jsonb_build_object('external_id_prefix', '')));
  perform pg_temp.rec(11, 'complete_scope con prefisso vuoto: rifiutato (22023)', v ->> 'error' = '22023', v::text);
  v := pg_temp.run('s5', array['IT-1'], jsonb_build_object('coverage', 'complete_scope', 'scope', jsonb_build_object('external_id_prefix', '%')));
  perform pg_temp.rec(12, 'complete_scope con jolly come prefisso: il carattere e` letterale, nessun record corrisponde, nessun ritiro',
    coalesce((v ->> 'removed_from_source')::int, -1) = 0 and pg_temp.active() = 'FR-1,IT-1,IT-3', v::text);

  -- 13. freno del 20 % DENTRO l'ambito: 1 record rimasto su 2 in ambito (IT-1, IT-3) = 50 % -> rifiutato
  v := pg_temp.run('s6', array['IT-1'], jsonb_build_object('coverage', 'complete_scope', 'scope', jsonb_build_object('external_id_prefix', 'IT-')));
  perform pg_temp.rec(13, 'complete_scope: il freno del 20 % si misura sull''ambito (1 su 2 = 50 %): rifiutato', v ->> 'error' = '55000' and pg_temp.active() = 'FR-1,IT-1,IT-3', v::text);
end $$;

do $$
declare
  v jsonb;
begin
  -- 14. rimozione DOCUMENTATA dalla fonte, in uno snapshot parziale: ritira solo l'elenco
  v := pg_temp.run('d1', array['FR-1'], jsonb_build_object('coverage', 'incremental', 'allow_mass_removal', true, 'documented_removals', jsonb_build_array('IT-3', 'XX-9')));
  perform pg_temp.rec(14, 'rimozione documentata (incrementale): ritira solo IT-3; XX-9 sconosciuto e` contato, non inventato',
    (v ->> 'removed_from_source')::int = 1 and (v ->> 'documented_removals_unknown')::int = 1 and pg_temp.active() = 'FR-1,IT-1', v::text);
  perform pg_temp.rec(15, 'la rimozione documentata lascia l''evento di ritiro sul record',
    (select count(*) = 1 from catalog.source_record_events e join catalog.source_records r on r.id = e.source_record_id
       join catalog.sources s on s.id = r.source_id where s.code = 'SINT-COV' and r.external_id = 'IT-3' and e.event_type = 'removed'), '');

  -- 16. un record ritirato e poi ripresentato riappare (storico conservato)
  v := pg_temp.run('d2', array['IT-3'], jsonb_build_object('coverage', 'incremental'));
  perform pg_temp.rec(16, 'incrementale: un record ritirato che la fonte ripresenta riappare, nulla viene cancellato',
    (v ->> 'reappeared')::int = 1 and (v ->> 'removed_from_source')::int = 0 and pg_temp.active() = 'FR-1,IT-1,IT-3', v::text);

  -- 17. replay: lo stesso snapshot e la stessa copertura non cambiano nulla
  v := catalog.begin_import_run('SINT-COV', pg_temp.h('d2'), 'd2.snap', 1, 'wi017a');
  perform pg_temp.rec(17, 'replay dello stesso snapshot: saltato, nessuna modifica', v ->> 'mode' = 'skipped' and pg_temp.active() = 'FR-1,IT-1,IT-3', v::text);
  if v ->> 'mode' = 'import' then perform catalog.fail_import_run((v ->> 'run_id')::uuid, 'wi017a: replay non saltato'); end if;

  -- 18. documented_removals con tipo sbagliato o troppo lungo: rifiutato
  v := pg_temp.run('d3', array['FR-1'], jsonb_build_object('coverage', 'partial', 'documented_removals', '"IT-1"'::jsonb));
  perform pg_temp.rec(18, 'documented_removals non e` un array: rifiutato (22023)', v ->> 'error' = '22023' and pg_temp.active() = 'FR-1,IT-1,IT-3', v::text);

  -- 21. il freno del 20 % conta anche i ritiri documentati: 2 su 3 in una corsa parziale sono rifiutati senza consenso
  v := pg_temp.run('d4', array['FR-1'], jsonb_build_object('coverage', 'partial', 'documented_removals', jsonb_build_array('IT-1', 'IT-3')));
  perform pg_temp.rec(21, 'ritiri documentati oltre il 20 % (2 su 3, copertura parziale): rimozione di massa rifiutata (55000), nessun ritiro',
    v ->> 'error' = '55000' and pg_temp.active() = 'FR-1,IT-1,IT-3', v::text);

  -- 19. la copertura dichiarata resta nel registro della corsa
  perform pg_temp.rec(19, 'la copertura dichiarata e` registrata nel conteggio della corsa (verificabile dopo)',
    (select count(*) = 2 from catalog.import_runs r join catalog.sources s on s.id = r.source_id where s.code = 'SINT-COV' and r.counts ->> 'coverage' = 'complete_scope' and r.status = 'succeeded'), 'due corse complete_scope riuscite (s1 e s5)');
end $$;

select pg_temp.rec(20, 'impronta della promozione LWIN invariata e proiezione spenta',
  catalog.promotion_logic_fingerprint('lwin-conservative-v1') = '64e038526a78f44070a54498fd0ff607'
  and not exists (select 1 from catalog.public_projection_settings where enabled), coalesce(catalog.promotion_logic_fingerprint('lwin-conservative-v1'), 'null'));

select id, descrizione, passed, detail from esiti order by id;

rollback;
