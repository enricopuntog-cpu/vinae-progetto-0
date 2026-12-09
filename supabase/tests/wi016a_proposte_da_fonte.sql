-- WI-EXECUTION-16 (griglia wi016a): dallo staging alle PROPOSTE per il curatore, provata con fonti SINTETICHE.
--
-- Prova l'anteprima di abbinamento a prove ordinate (`catalog.source_record_match`), il generatore di proposte idempotente
-- (`catalog.source_proposals_generate`), l'aggancio a Company Brain (un task per proposta, nessun doppione, nessuna approvazione
-- automatica) e che nulla venga promosso, collegato o pubblicato. Nessuna fonte reale: `SINT-ID` e `SINT-NA` esistono solo dentro
-- la transazione. SOLO stack Supabase locale/effimero. Tutto chiuso da ROLLBACK. Output: `id, descrizione, passed, detail`.

begin;

\set ON_ERROR_STOP on

do $$
begin
  if exists (select 1 from auth.users where email is null or email not like '%.test') then
    raise exception 'Guard wi016a: il database contiene utenti reali, griglia rifiutata.';
  end if;
  if (select count(*) from catalog.wines) <> 0 or exists (select 1 from catalog.contributions where status = 'aperta') then
    raise exception 'Guard wi016a: il catalogo canonico o la coda delle proposte non e vuoto, griglia rifiutata.';
  end if;
end $$;

create temp table esiti (id integer primary key, descrizione text not null, passed boolean not null, detail text not null)
  on commit drop;
create temp table ctx (k text primary key, v text not null) on commit drop;

create function pg_temp.rec(p_id integer, p_desc text, p_ok boolean, p_detail text default '')
returns void language sql as $f$ insert into esiti values (p_id, p_desc, coalesce(p_ok, false), coalesce(p_detail, '')) $f$;
create function pg_temp.c(p_k text) returns text language sql as $f$ select v from ctx where k = p_k $f$;
create function pg_temp.h(p_x text) returns text language sql as $f$ select md5(p_x) || md5(p_x || 'x') $f$;

-- record nel formato del contratto `vinea-source-record/v1`
create function pg_temp.pl(p_kind text, p_ext text, p_prod text, p_wine text, p_lwin text default null,
                           p_aliases text[] default '{}', p_barcodes jsonb default '[]'::jsonb)
returns jsonb language sql as $f$
  select jsonb_build_object('contract', 'vinea-source-record/v1', 'source_code', 'SINT-ID', 'external_id', p_ext, 'record_kind', p_kind,
    'producer', jsonb_build_object('external_id', null, 'name', p_prod),
    'wine', jsonb_build_object('name', p_wine, 'display_name', null, 'lwin7', p_lwin, 'lwin_aliases', to_jsonb(p_aliases)),
    'geography', jsonb_build_object('country', 'Italy', 'region', 'Veneto'),
    'classification', jsonb_build_object('designation', 'DOCG'),
    'barcodes', p_barcodes)
$f$;
create function pg_temp.srow(p_kind text, p_ext text, p_payload jsonb) returns jsonb language sql as $f$
  select jsonb_build_object('external_id', p_ext, 'status', case p_kind when 'commercial_product' then 'listed' else 'active' end,
    'scope', 'wine', 'country', 'Italy', 'region', 'Veneto', 'payload', p_payload, 'raw', '{}'::jsonb, 'content_hash', pg_temp.h(p_ext || p_payload::text))
$f$;

-- ===================================================================================================
-- Fonti sintetiche, fonte LWIN con due record, un'identità canonica con LWIN
-- ===================================================================================================
insert into catalog.sources (code, name, authorization_status, trust_tier) values
  ('SINT-ID', 'Fonte sintetica con identita', 'authorized', 3),
  ('SINT-NA', 'Fonte sintetica non autorizzata', 'unverified', 3);

do $$
declare
  v_run uuid;
  v_prod uuid;
  v_wine uuid;
begin
  v_run := (catalog.begin_import_run('LIVEX-LWIN7', repeat('e', 64), 'sint-lwin.xlsx', 4, 'wi016a') ->> 'run_id')::uuid;
  perform catalog.stage_source_records(v_run, jsonb_build_array(
    jsonb_build_object('external_id', '1000001', 'status', 'Live', 'scope', 'wine', 'country', 'Italy', 'region', 'Veneto',
      'payload', jsonb_build_object('producer_name', 'Bertani', 'wine', 'Amarone Uno'), 'raw', '{}'::jsonb, 'content_hash', pg_temp.h('l1')),
    jsonb_build_object('external_id', '1000002', 'status', 'Live', 'scope', 'wine', 'country', 'Italy', 'region', 'Toscana',
      'payload', jsonb_build_object('producer_name', 'Antinori', 'wine', null), 'raw', '{}'::jsonb, 'content_hash', pg_temp.h('l2')),
    jsonb_build_object('external_id', '1234567', 'status', 'Live', 'scope', 'wine', 'country', 'Italy', 'region', 'Toscana',
      'payload', jsonb_build_object('producer_name', 'Produttore Canonico', 'wine', 'Vino Canonico'), 'raw', '{}'::jsonb, 'content_hash', pg_temp.h('l3')),
    jsonb_build_object('external_id', '1000003', 'status', 'Combined', 'scope', 'wine', 'country', 'Italy', 'region', 'Veneto',
      'payload', jsonb_build_object('producer_name', 'Bertani', 'wine', null), 'raw', '{}'::jsonb, 'content_hash', pg_temp.h('l4'))));
  perform catalog.finish_import_run(v_run, 4, '{"test":true,"data_rows":4}');
  v_prod := catalog.add_manual_producer('Produttore Canonico', null, 'wi016a', 'wi016a');
  v_wine := catalog.add_manual_wine(v_prod, 'Vino Canonico', null, null, null, 'DOCG', null, null, 'wi016a', 'wi016a');
  perform catalog.assign_official_lwin(v_wine, '1234567', 'wi016a', 'wi016a');
  insert into ctx values ('wine', v_wine::text), ('prod', v_prod::text);
end $$;

-- ===================================================================================================
-- 1. Superficie: solo il curatore; anon e authenticated non eseguono nulla
-- ===================================================================================================
select pg_temp.rec(1, 'le quattro funzioni non sono raggiungibili da anon, authenticated, service_role né dal caricatore; il curatore sì',
  not has_function_privilege('anon', 'catalog.source_proposals_generate(text,integer,bigint,text)', 'execute')
  and not has_function_privilege('authenticated', 'catalog.source_proposals_generate(text,integer,bigint,text)', 'execute')
  and not has_function_privilege('anon', 'catalog.source_record_match(text,text)', 'execute')
  and not has_function_privilege('authenticated', 'catalog.source_record_match(text,text)', 'execute')
  and not has_function_privilege('authenticated', 'catalog.producer_name_relation(text,text)', 'execute')
  and not has_function_privilege('authenticated', 'catalog.source_proposals_unauthorized_list(integer)', 'execute')
  and not has_function_privilege('anon', 'catalog.source_proposals_unauthorized_list(integer)', 'execute')
  and has_function_privilege('catalog_curator', 'catalog.source_proposals_generate(text,integer,bigint,text)', 'execute')
  and has_function_privilege('catalog_curator', 'catalog.source_record_match(text,text)', 'execute')
  and has_function_privilege('catalog_curator', 'catalog.source_proposals_unauthorized_list(integer)', 'execute')
  and not has_function_privilege('service_role', 'catalog.source_proposals_generate(text,integer,bigint,text)', 'execute')
  and not has_function_privilege('catalog_loader', 'catalog.source_proposals_generate(text,integer,bigint,text)', 'execute')
  and not has_function_privilege('service_role', 'catalog.source_proposals_unauthorized_list(integer)', 'execute')
  and not has_function_privilege('catalog_loader', 'catalog.source_proposals_unauthorized_list(integer)', 'execute'));

-- ===================================================================================================
-- 2. Relazione fra produttori: stesso, variante (da curatore), diverso
-- ===================================================================================================
select pg_temp.rec(2, 'producer_name_relation: uguale, variante d''impresa, diverso; mai conferma per parole d''impresa sole',
  catalog.producer_name_relation('Bertani', 'Bertani') = 'same'
  and catalog.producer_name_relation('Cantine Bertani', 'Bertani') = 'variant'
  and catalog.producer_name_relation('Marchesi Antinori', 'Antinori') = 'variant'
  and catalog.producer_name_relation('Casa Vinicola Rossi Antica', 'Rossi Antica Casa') = 'same'
  and catalog.producer_name_relation('Cantina Rossi', 'Cantina Bianchi') = 'different'
  and catalog.producer_name_relation('Tenuta San Guido', 'Tenuta Argentiera') = 'different'
  and catalog.producer_name_relation('Cantina', 'Cantine') = 'different'
  and catalog.producer_name_relation(null, 'Bertani') = 'different',
  catalog.producer_name_relation('Cantine Bertani', 'Bertani'));

-- ===================================================================================================
-- 3. Cancelli: fonte sconosciuta / non autorizzata / regola in bozza / record mancante
-- ===================================================================================================
do $$
declare v_ok boolean := false; v_a jsonb; v_b jsonb; v_c jsonb; v_d jsonb;
begin
  v_a := catalog.source_record_match('NON-ESISTE', 'X');
  v_b := catalog.source_record_match('SINT-NA', 'X');
  begin perform catalog.source_proposals_generate('SINT-NA', 10, 0, 'wi016a');
  exception when insufficient_privilege then v_ok := true; end;
  perform pg_temp.rec(3, 'fonte sconosciuta o non autorizzata: anteprima bloccata e generatore rifiutato (42501)',
    v_a ->> 'reason' = 'source_unknown' and v_b ->> 'reason' = 'source_not_authorized' and v_ok, v_a::text || v_b::text);

  -- staging della fonte autorizzata (record sintetici) PRIMA che esista una regola approvata
  declare v_run uuid; begin
    v_run := (catalog.begin_import_run('SINT-ID', repeat('a', 64), 'sint-id-1.snapshot', 16, 'wi016a') ->> 'run_id')::uuid;
    perform catalog.stage_source_records(v_run, jsonb_build_array(
      pg_temp.srow('wine_identity', 'E01', pg_temp.pl('wine_identity', 'E01', 'Bertani', 'Amarone Uno', '1000001')),
      pg_temp.srow('wine_identity', 'E02', pg_temp.pl('wine_identity', 'E02', 'Cantine Bertani', 'Amarone Uno', '1000001')),
      pg_temp.srow('wine_identity', 'E03', pg_temp.pl('wine_identity', 'E03', 'Frescobaldi', 'Tre', '1000002')),
      pg_temp.srow('wine_identity', 'E04', pg_temp.pl('wine_identity', 'E04', 'Sconosciuto Lwin', 'Quattro', '9999999')),
      pg_temp.srow('wine_identity', 'E05', pg_temp.pl('wine_identity', 'E05', 'Nuovo Produttore', 'Vino Nuovo')),
      pg_temp.srow('wine_identity', 'E06', pg_temp.pl('wine_identity', 'E06', 'Produttore Canonico', 'Vino Canonico')),
      pg_temp.srow('wine_identity', 'E07', pg_temp.pl('wine_identity', 'E07', 'Altro Produttore', 'Vino Canonico')),
      pg_temp.srow('wine_identity', 'E08', pg_temp.pl('wine_identity', 'E08', 'Doppio Alias', 'Otto', null, array['2000001', '2000002'])),
      pg_temp.srow('wine_identity', 'E09', pg_temp.pl('wine_identity', 'E09', null, 'Senza Produttore')),
      pg_temp.srow('wine_identity', 'E10', pg_temp.pl('wine_identity', 'E10', 'Produttore Ostile', '<script>alert(1)</script>')),
      pg_temp.srow('wine_identity', 'E11', pg_temp.pl('wine_identity', 'E11', 'Produttore Canonico', 'Vino Canonico', '1234567')),
      pg_temp.srow('wine_identity', 'E12', pg_temp.pl('wine_identity', 'E12', 'Nome Del Tutto Diverso', 'Vino Canonico Lwin Due', '1234567')),
      pg_temp.srow('commercial_product', 'P01', pg_temp.pl('commercial_product', 'P01', null, null, null, '{}',
        '[{"raw":"4006381333931","key14":"04006381333931","valid":true,"zero_padded":false,"scope":"commercial_product"}]'::jsonb)),
      pg_temp.srow('wine_identity', 'E13', pg_temp.pl('wine_identity', 'E13', 'Bertani', 'Amarone Uno', '1000001')),
      pg_temp.srow('wine_identity', 'E14', pg_temp.pl('wine_identity', 'E14', 'Cantine Bertani', null, '1000001')),
      pg_temp.srow('wine_identity', 'E15', pg_temp.pl('wine_identity', 'E15', 'Bertani', null, '1000001'))));
    perform catalog.finish_import_run(v_run, 16, '{"test":true,"data_rows":16}');
  end;
  v_c := catalog.source_record_match('SINT-ID', 'E05');
  perform catalog.source_rule_register('SINT-ID', 'v1', 'regola sintetica di prova', 'wi016a');
  v_d := catalog.source_record_match('SINT-ID', 'E05');
  perform pg_temp.rec(4, 'senza regola approvata (nessuna o in bozza) l''anteprima è bloccata: la fonte non fa entrare nulla',
    v_c ->> 'reason' = 'rule_not_approved' and v_d ->> 'reason' = 'rule_not_approved', v_c::text || v_d::text);
  perform catalog.source_rule_approve('SINT-ID', 'v1', 'wi016a');
  perform pg_temp.rec(5, 'record mancante o non del contratto: bloccato con motivo',
    catalog.source_record_match('SINT-ID', 'NO-SUCH') ->> 'reason' = 'record_missing');
end $$;

-- ===================================================================================================
-- 4. Prove ordinate: una classe per scenario (sola lettura)
-- ===================================================================================================
do $$
declare
  v_ev0 bigint := (select count(*) from catalog.canonical_events);
  v_c0 bigint := (select count(*) from catalog.contributions);
  r jsonb;
begin
  r := jsonb_build_object(
    'E01', catalog.source_record_match('SINT-ID', 'E01'), 'E02', catalog.source_record_match('SINT-ID', 'E02'),
    'E03', catalog.source_record_match('SINT-ID', 'E03'), 'E04', catalog.source_record_match('SINT-ID', 'E04'),
    'E05', catalog.source_record_match('SINT-ID', 'E05'), 'E06', catalog.source_record_match('SINT-ID', 'E06'),
    'E07', catalog.source_record_match('SINT-ID', 'E07'), 'E08', catalog.source_record_match('SINT-ID', 'E08'),
    'E09', catalog.source_record_match('SINT-ID', 'E09'), 'E11', catalog.source_record_match('SINT-ID', 'E11'),
    'E12', catalog.source_record_match('SINT-ID', 'E12'), 'P01', catalog.source_record_match('SINT-ID', 'P01'),
    'E13', catalog.source_record_match('SINT-ID', 'E13'), 'E14', catalog.source_record_match('SINT-ID', 'E14'),
    'E15', catalog.source_record_match('SINT-ID', 'E15'));
  perform pg_temp.rec(6, 'LWIN dichiarato con lo stesso produttore (nella fonte LWIN) → confermato',
    r -> 'E01' ->> 'decision' = 'lwin_confirmed' and r -> 'E01' ->> 'basis' = 'lwin_source' and r -> 'E13' ->> 'decision' = 'lwin_confirmed'
    and r -> 'E01' ->> 'name_relation' = 'same' and r -> 'E01' ->> 'country_relation' = 'same'
    -- WI-EXECUTION-17: produttore coerente ma NOME non verificabile (il record non lo dichiara) non è più una conferma
    and r -> 'E15' ->> 'decision' = 'lwin_probable_variant' and r -> 'E15' ->> 'name_relation' = 'unknown', r ->> 'E01');
  perform pg_temp.rec(7, 'stesso LWIN con produttore che differisce solo per parole d''impresa → variante, mai conferma automatica',
    r -> 'E02' ->> 'decision' = 'lwin_probable_variant' and r -> 'E02' ->> 'producer_relation' = 'variant'
    and r -> 'E14' ->> 'decision' = 'lwin_probable_variant', r ->> 'E02');
  perform pg_temp.rec(8, 'LWIN di un altro produttore → conflitto; LWIN inesistente → sconosciuto; due alias → ambiguo',
    r -> 'E03' ->> 'decision' = 'lwin_conflict' and r -> 'E04' ->> 'decision' = 'lwin_unknown'
    and r -> 'E08' ->> 'decision' = 'lwin_multiple_aliases', r ->> 'E03');
  perform pg_temp.rec(9, 'LWIN dell''identità canonica: confermato col produttore giusto, conflitto con uno diverso',
    r -> 'E11' ->> 'decision' = 'lwin_confirmed' and r -> 'E11' ->> 'basis' = 'canonical'
    and r -> 'E12' ->> 'decision' = 'lwin_conflict' and r -> 'E12' ->> 'basis' = 'canonical', r ->> 'E12');
  perform pg_temp.rec(10, 'senza LWIN: identità canonica già esistente → possibile doppione; produttore nuovo → candidata nuova',
    r -> 'E06' ->> 'decision' = 'possible_duplicate' and jsonb_array_length(r -> 'E06' -> 'matches') = 1
    and r -> 'E05' ->> 'decision' = 'new_identity_candidate' and (r -> 'E05' ->> 'homonyms_other_producers')::int = 0, r ->> 'E06');
  perform pg_temp.rec(11, 'omonimo di un ALTRO produttore → vino diverso (candidata nuova con segnalazione), non un doppione',
    r -> 'E07' ->> 'decision' = 'new_identity_candidate' and (r -> 'E07' ->> 'homonyms_other_producers')::int = 1, r ->> 'E07');
  perform pg_temp.rec(12, 'senza produttore → dati insufficienti; prodotto commerciale → solo prova di prodotto (il GTIN non è un''identità)',
    r -> 'E09' ->> 'decision' = 'insufficient_data' and r -> 'P01' ->> 'decision' = 'product_evidence'
    and jsonb_array_length(r -> 'P01' -> 'barcodes') = 1 and r -> 'P01' -> 'barcodes' -> 0 -> 'linked_wines' = '[]'::jsonb, r ->> 'P01');
  perform pg_temp.rec(13, 'l''anteprima non scrive: nessun evento, nessuna proposta',
    (select count(*) from catalog.canonical_events) = v_ev0 and (select count(*) from catalog.contributions) = v_c0);
end $$;

-- ===================================================================================================
-- 5. Generatore: proposte solo per i record non confermati; nulla di promosso o collegato
-- ===================================================================================================
do $$
declare
  v_wines0 bigint := (select count(*) from catalog.wines);
  v_ident0 bigint := (select count(*) from catalog.external_identifiers);
  v_links0 bigint := (select count(*) from catalog.wine_links);
  v_g jsonb;
begin
  v_g := catalog.source_proposals_generate('SINT-ID', 100, 0, 'wi016a');
  insert into ctx values ('gen1', v_g::text);
  perform pg_temp.rec(14, 'prima corsa: 8 proposte (variante, due conflitti, sconosciuto, candidata, doppione, omonimo, alias); 1 testo ostile fermato dal cancello comune',
    (v_g ->> 'proposals_created')::int = 8 and (v_g ->> 'rejected_by_gate')::int = 1 and (v_g ->> 'proposals_existing')::int = 0
    and (v_g ->> 'considered')::int = 16 and (v_g ->> 'skipped_without_wine_name')::int = 2 and v_g -> 'next_after' = 'null'::jsonb, v_g::text);
  perform pg_temp.rec(15, 'le proposte sono origine «partner», aperte, con il riferimento al record di fonte; nessun vino creato né collegato',
    (select count(*) from catalog.contributions c join catalog.contribution_submissions s on s.contribution_id = c.id
      where s.origin = 'partner' and s.source_ref like 'src:SINT-ID:%' and c.status = 'aperta' and s.user_id is null) = 8
    and (select count(*) from catalog.wines) = v_wines0 and (select count(*) from catalog.external_identifiers) = v_ident0
    and (select count(*) from catalog.wine_links) = v_links0, v_g::text);
  perform pg_temp.rec(16, 'i record confermati da LWIN e i prodotti commerciali non producono proposte',
    not exists (select 1 from catalog.contribution_submissions s where s.source_ref in ('src:SINT-ID:E01', 'src:SINT-ID:E13', 'src:SINT-ID:E11', 'src:SINT-ID:E15', 'src:SINT-ID:P01', 'src:SINT-ID:E09', 'src:SINT-ID:E14')));
  perform pg_temp.rec(17, 'l''LWIN dichiarato viaggia come indicazione solo per variante e sconosciuto, non per il conflitto',
    (select c.identity ->> 'lwin7' from catalog.contributions c join catalog.contribution_submissions s on s.contribution_id = c.id
      where s.source_ref = 'src:SINT-ID:E02') = '1000001'
    and (select c.identity ->> 'lwin7' from catalog.contributions c join catalog.contribution_submissions s on s.contribution_id = c.id
      where s.source_ref = 'src:SINT-ID:E04') = '9999999'
    and (select c.identity ? 'lwin7' from catalog.contributions c join catalog.contribution_submissions s on s.contribution_id = c.id
      where s.source_ref = 'src:SINT-ID:E03') = false);
  perform pg_temp.rec(18, 'ogni proposta lascia un evento di audit con classe e record di fonte',
    (select count(*) from catalog.canonical_events e where e.action = 'source_proposal') = 8
    and (select count(*) from catalog.canonical_events e where e.action = 'source_proposals_generate') = 1);
end $$;

-- ===================================================================================================
-- 6. Idempotenza e paginazione
-- ===================================================================================================
do $$
declare v_n0 bigint := (select count(*) from catalog.contributions); v_g jsonb;
begin
  v_g := catalog.source_proposals_generate('SINT-ID', 100, 0, 'wi016a');
  perform pg_temp.rec(19, 'seconda corsa identica: nessuna proposta nuova, 8 già presenti (idempotente per record di fonte)',
    (v_g ->> 'proposals_created')::int = 0 and (v_g ->> 'proposals_existing')::int = 8 and (select count(*) from catalog.contributions) = v_n0, v_g::text);
  declare v_after bigint := 0; v_page jsonb; v_sum integer := 0; v_pages integer := 0; v_last_cursor bigint := 0; v_ok boolean := true; v_final boolean := false; begin
    loop
      v_page := catalog.source_proposals_generate('SINT-ID', 5, v_after, 'wi016a');
      v_pages := v_pages + 1;
      v_sum := v_sum + (v_page ->> 'considered')::int;
      if (v_page ->> 'proposals_created')::int <> 0 then v_ok := false; end if;
      if v_page ->> 'next_after' is null then v_final := true; exit; end if;
      if (v_page ->> 'next_after')::bigint <= v_last_cursor then v_ok := false; exit; end if; -- il cursore deve avanzare
      v_last_cursor := (v_page ->> 'next_after')::bigint;
      v_after := v_last_cursor;
      exit when v_pages > 10;
    end loop;
    perform pg_temp.rec(20, 'paginazione con cursore: 16 record in 4 pagine da 5, cursore sempre crescente, ultima pagina senza cursore, nessuna proposta nuova',
      v_ok and v_final and v_sum = 16 and v_pages = 4 and (select count(*) from catalog.contributions) = v_n0, v_sum::text || '/' || v_pages::text);
  end;
end $$;

-- ===================================================================================================
-- 7. Company Brain: un task per proposta, nessun doppione, nessuna approvazione automatica
-- ===================================================================================================
do $$
declare v_a integer; v_b integer; v_tasks bigint;
begin
  v_a := brain.enqueue_catalog_work(100, 'wi016a');
  v_b := brain.enqueue_catalog_work(100, 'wi016a');
  select count(*) into v_tasks from brain.tasks t
   where t.task_type = 'catalogo.proposta'
     and exists (select 1 from catalog.contribution_submissions s where s.contribution_id = (t.payload ->> 'contributo_id')::bigint and s.source_ref like 'src:SINT-ID:%');
  perform pg_temp.rec(21, 'Company Brain accoda un task per ciascuna delle 8 proposte; il secondo giro non ne crea altri',
    v_a = 8 and v_b = 0 and v_tasks = 8, v_a::text || '/' || v_b::text || '/' || v_tasks::text);
  perform pg_temp.rec(22, 'nessuna approvazione automatica: proposte ancora aperte, chiusura automatica spenta, nessun vino, nessun collegamento',
    (select count(*) from catalog.contributions where status <> 'aperta') = 0
    and coalesce((select auto_close_known_enabled from catalog.intake_settings), false) = false
    and (select count(*) from catalog.wines) = 1 and (select count(*) from catalog.external_identifiers) = 0);
end $$;

-- ===================================================================================================
-- 8. Aggiornamento della fonte: record ritirato → bloccato e non più considerato
-- ===================================================================================================
do $$
declare v_run uuid; v_m jsonb; v_g jsonb;
begin
  -- nuova acquisizione completa senza E05 (1 su 16: sotto la soglia del ritiro di massa)
  v_run := (catalog.begin_import_run('SINT-ID', repeat('b', 64), 'sint-id-2.snapshot', 15, 'wi016a') ->> 'run_id')::uuid;
  perform catalog.stage_source_records(v_run, (
    select jsonb_agg(pg_temp.srow(r.payload ->> 'record_kind', r.external_id, r.payload))
      from catalog.source_records r join catalog.sources s on s.id = r.source_id where s.code = 'SINT-ID' and r.external_id <> 'E05'));
  perform catalog.finish_import_run(v_run, 15, '{"test":true,"data_rows":15}');
  v_m := catalog.source_record_match('SINT-ID', 'E05');
  v_g := catalog.source_proposals_generate('SINT-ID', 100, 0, 'wi016a');
  perform pg_temp.rec(23, 'un record ritirato dalla fonte è bloccato e non viene riproposto; le proposte già aperte restano al curatore',
    v_m ->> 'reason' = 'record_removed' and (v_g ->> 'considered')::int = 15 and (v_g ->> 'proposals_created')::int = 0
    and (select count(*) from catalog.contributions where status = 'aperta') = 8, v_m::text || v_g::text);
end $$;

-- ===================================================================================================
-- 8b. Cancello economico (preparazione): un'uscita prezzi nella forma prodotta dall'adattatore non passa senza la finalità
--     di prezzo approvata per la fonte; con la finalità passa una volta sola (idempotente), imposte escluse
-- ===================================================================================================
do $$
declare
  v_payload jsonb;
  v_ok boolean := false;
  v_id bigint;
  v_id2 bigint;
begin
  v_payload := jsonb_build_object('fonte', 'SINT-ID', 'id_osservazione', 'SINT-ID:2026-08:E06', 'categoria', 'retail_pubblicato',
    'vino_id', pg_temp.c('wine'), 'formato_ml', 750, 'bottiglie_lotto', 1, 'valuta', 'cad', 'importo_cents', 1999, 'imposte_incluse', false,
    'evidenza', 'SINT-ID:listing:2026-08:sku:E06', 'osservato_il', now() - interval '20 days');
  set local role catalog_loader;
  begin perform catalog.price_observation_register('wi016a', v_payload);
  exception when insufficient_privilege then v_ok := true; end;
  reset role;
  perform pg_temp.rec(27, 'senza la finalità di prezzo approvata per la fonte la porta rifiuta (42501) e nessuna osservazione nasce',
    v_ok and (select count(*) from catalog.price_observations) = 0);
  set local role catalog_curator;
  perform catalog.source_purpose_set('wi016a', 'SINT-ID', 'prezzi_retail', true, 'prova sintetica');
  set local role catalog_loader;
  v_id := catalog.price_observation_register('wi016a', v_payload);
  v_id2 := catalog.price_observation_register('wi016a', v_payload);
  reset role;
  perform pg_temp.rec(28, 'con la finalità approvata l''osservazione entra una volta sola (imposte escluse, valuta CAD); nessun vino creato',
    v_id is not null and v_id2 = v_id and (select count(*) from catalog.price_observations) = 1
    and (select count(*) from catalog.price_observations where tax_included = false and currency = 'cad' and amount_cents = 1999) = 1
    and (select count(*) from catalog.wines) = 1, v_id::text || '/' || coalesce(v_id2::text, 'null'));
end $$;

-- ===================================================================================================
-- 9. Fonte revocata: il generatore rifiuta, le proposte aperte compaiono nella coda di riesame
-- ===================================================================================================
do $$
declare v_ok boolean := false; v_rev jsonb;
begin
  v_rev := catalog.source_revoke('SINT-ID', 'prova sintetica di revoca', 'wi016a');
  begin perform catalog.source_proposals_generate('SINT-ID', 10, 0, 'wi016a');
  exception when insufficient_privilege then v_ok := true; end;
  declare v_seen integer; v_denied boolean := false; begin
    set local role catalog_curator;
    select jsonb_array_length(catalog.source_proposals_unauthorized_list(100)) into v_seen;
    reset role;
    set local role authenticated;
    begin perform catalog.source_proposals_unauthorized_list(10);
    exception when insufficient_privilege then v_denied := true; end;
    reset role;
    perform pg_temp.rec(24, 'dopo la revoca: anteprima bloccata, generatore rifiutato, 8 proposte aperte leggibili DAL CURATORE nella coda di riesame (authenticated no)',
      catalog.source_record_match('SINT-ID', 'E02') ->> 'reason' = 'source_not_authorized' and v_ok and v_seen = 8 and v_denied, v_rev::text || '/' || v_seen::text);
  end;
end $$;

-- ===================================================================================================
-- 11. Revisione: paese diverso, LWIN fuso (non vivo), payload con codici a barre malformati
-- ===================================================================================================
insert into catalog.sources (code, name, authorization_status, trust_tier) values ('SINT-X', 'Fonte sintetica 2', 'authorized', 3);
do $$
declare
  v_run uuid; v_g jsonb; v_a jsonb; v_b jsonb; v_c jsonb;
begin
  v_run := (catalog.begin_import_run('SINT-X', repeat('c', 64), 'sint-x.snapshot', 3, 'wi016a') ->> 'run_id')::uuid;
  perform catalog.stage_source_records(v_run, jsonb_build_array(
    pg_temp.srow('wine_identity', 'X01', jsonb_set(pg_temp.pl('wine_identity', 'X01', 'Antinori', 'Vino Francese', '1000002'), '{geography,country}', '"France"')),
    pg_temp.srow('wine_identity', 'X02', pg_temp.pl('wine_identity', 'X02', 'Bertani', 'Vecchio Fuso', '1000003')),
    pg_temp.srow('commercial_product', 'X03', pg_temp.pl('commercial_product', 'X03', null, null, null, '{}', '"non-un-elenco"'::jsonb))));
  perform catalog.finish_import_run(v_run, 3, '{"test":true,"data_rows":3}');
  perform catalog.source_rule_register('SINT-X', 'v1', 'regola sintetica di prova', 'wi016a');
  perform catalog.source_rule_approve('SINT-X', 'v1', 'wi016a');
  v_a := catalog.source_record_match('SINT-X', 'X01');
  v_b := catalog.source_record_match('SINT-X', 'X02');
  v_c := catalog.source_record_match('SINT-X', 'X03');
  perform pg_temp.rec(29, 'stesso produttore ma paese diverso dal record LWIN: conflitto, non conferma',
    v_a ->> 'decision' = 'lwin_conflict' and v_a ->> 'producer_relation' = 'same' and v_a ->> 'country_relation' = 'different', v_a::text);
  perform pg_temp.rec(30, 'LWIN fuso (Combined): decisione propria, mai conferma né indizio da proporre',
    v_b ->> 'decision' = 'lwin_not_live' and v_b ->> 'lwin_status' = 'Combined', v_b::text);
  perform pg_temp.rec(31, 'codici a barre malformati nel payload non abortiscono l''anteprima: resta prova di prodotto senza codici',
    v_c ->> 'decision' = 'product_evidence' and v_c -> 'barcodes' = '[]'::jsonb, v_c::text);
  v_g := catalog.source_proposals_generate('SINT-X', 100, 0, 'wi016a');
  perform pg_temp.rec(32, 'generatore: conflitto di paese e LWIN fuso diventano proposte (2), il prodotto no; nessun errore inghiottito',
    (v_g ->> 'considered')::int = 3 and (v_g ->> 'proposals_created')::int = 2 and (v_g ->> 'rejected_by_gate')::int = 0
    and v_g -> 'classes' = '{"lwin_conflict":1,"lwin_not_live":1,"product_evidence":1}'::jsonb, v_g::text);
end $$;

-- ===================================================================================================
-- 10. Invarianti che non si toccano: impronta LWIN, proiezione spenta, nessuna regola o fonte reale
-- ===================================================================================================
select pg_temp.rec(25, 'impronta della promozione LWIN invariata (lwin-conservative-v1) e proiezione pubblica spenta',
  catalog.promotion_logic_fingerprint('lwin-conservative-v1') = '64e038526a78f44070a54498fd0ff607'
  and not exists (select 1 from catalog.public_projection_settings where enabled),
  coalesce(catalog.promotion_logic_fingerprint('lwin-conservative-v1'), 'null'));
select pg_temp.rec(26, 'nessuna regola di ingresso approvata per altre fonti: la migrazione e la griglia non attivano nulla fuori dalla fonte sintetica',
  not exists (select 1 from catalog.source_ingest_rules r join catalog.sources s on s.id = r.source_id where r.status = 'approved' and s.code not in ('SINT-ID', 'SINT-X')));

select id, descrizione, passed, detail from esiti order by id;

rollback;
