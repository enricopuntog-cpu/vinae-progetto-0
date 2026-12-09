-- WI-EXECUTION-17 / F — fixture SINTETICO del ciclo locale del Company Brain (solo banco isolato: lo script che lo esegue rifiuta ogni altro database).
-- Una fonte sintetica con regola approvata, un'identità canonica con LWIN e quattro record: arricchimento dell'identità esistente,
-- due nuove identità e un record GIÀ presente nella fonte LWIN (non genera proposta). Il generatore di WI-EXECUTION-16/17 crea le proposte
-- (contributi aperti); nessun vino, annata o collegamento nasce qui: decide un curatore. Nessun dato reale.
create function pg_temp.h(p_x text) returns text language sql as $f$ select md5(p_x) || md5(p_x || 'x') $f$;
create function pg_temp.pl(p_ext text, p_prod text, p_wine text, p_lwin text default null, p_year integer default null, p_ml integer default null)
returns jsonb language sql as $f$
  select jsonb_build_object('contract', 'vinea-source-record/v1', 'source_code', 'SINT-F', 'external_id', p_ext, 'record_kind', 'wine_identity',
    'producer', jsonb_build_object('external_id', null, 'name', p_prod),
    'wine', jsonb_build_object('name', p_wine, 'display_name', null, 'lwin7', p_lwin, 'lwin_aliases', '[]'::jsonb),
    'geography', jsonb_build_object('country', 'Italy', 'region', 'Veneto'),
    'classification', jsonb_build_object('designation', null, 'type', 'Red'),
    'vintage', jsonb_build_object('year', p_year, 'non_vintage', null, 'basis', case when p_year is null then null else 'explicit_field' end),
    'format', jsonb_build_object('volume_ml', p_ml, 'units_per_pack', null),
    'barcodes', '[]'::jsonb)
$f$;
create function pg_temp.srow(p_ext text, p_payload jsonb) returns jsonb language sql as $f$
  select jsonb_build_object('external_id', p_ext, 'status', 'active', 'scope', 'wine', 'country', 'Italy', 'region', 'Veneto',
    'payload', p_payload, 'raw', '{}'::jsonb, 'content_hash', pg_temp.h(p_ext || p_payload::text))
$f$;

insert into catalog.sources (code, name, authorization_status, trust_tier) values ('SINT-F', 'Fonte sintetica ciclo Brain', 'authorized', 3);

do $$
declare v_run uuid; v_prod uuid; v_wine uuid;
begin
  v_run := (catalog.begin_import_run('LIVEX-LWIN7', repeat('f', 64), 'sint-lwin-f.xlsx', 2, 'wi017f') ->> 'run_id')::uuid;
  perform catalog.stage_source_records(v_run, jsonb_build_array(
    jsonb_build_object('external_id', '3000001', 'status', 'Live', 'scope', 'wine', 'country', 'Italy', 'region', 'Veneto',
      'payload', jsonb_build_object('producer_name', 'Produttore F', 'wine', 'Vino Canonico F'), 'raw', '{}'::jsonb, 'content_hash', pg_temp.h('lf1')),
    jsonb_build_object('external_id', '3000002', 'status', 'Live', 'scope', 'wine', 'country', 'Italy', 'region', 'Veneto',
      'payload', jsonb_build_object('producer_name', 'Cantina Gia Nota F', 'wine', 'Vino Gia Noto F'), 'raw', '{}'::jsonb, 'content_hash', pg_temp.h('lf2'))));
  perform catalog.finish_import_run(v_run, 2, '{"test":true,"data_rows":2}');
  v_prod := catalog.add_manual_producer('Produttore F', null, 'wi017f', 'wi017f');
  v_wine := catalog.add_manual_wine(v_prod, 'Vino Canonico F', null, null, null, null, null, null, 'wi017f', 'wi017f');
  perform catalog.assign_official_lwin(v_wine, '3000001', 'wi017f', 'wi017f');

  v_run := (catalog.begin_import_run('SINT-F', repeat('b', 64), 'sint-f-1.snapshot', 4, 'wi017f') ->> 'run_id')::uuid;
  perform catalog.stage_source_records(v_run, jsonb_build_array(
    pg_temp.srow('F1', pg_temp.pl('F1', 'Produttore F', 'Vino Canonico F', '3000001', 2019, 750)),
    pg_temp.srow('F2', pg_temp.pl('F2', 'Nuova Cantina F', 'Vino Nuovo F', null, 2020, 750)),
    pg_temp.srow('F3', pg_temp.pl('F3', 'Cantina Terza F', 'Terzo Vino F', null, 2018, 1500)),
    pg_temp.srow('F4', pg_temp.pl('F4', 'Cantina Gia Nota F', 'Vino Gia Noto F', null, null, null))));
  perform catalog.finish_import_run(v_run, 4, '{"test":true,"data_rows":4}');
  perform catalog.source_rule_register('SINT-F', 'v1', 'regola sintetica del ciclo Brain', 'wi017f');
  perform catalog.source_rule_approve('SINT-F', 'v1', 'wi017f');
end $$;

select catalog.source_proposals_generate('SINT-F', 100, 0, 'wi017f') as generazione;
