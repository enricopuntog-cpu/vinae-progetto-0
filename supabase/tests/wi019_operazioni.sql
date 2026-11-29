-- WI-019 — operazioni autonome. Fixture sintetiche, nessuna persistenza: la griglia termina con ROLLBACK.
begin;
create temp table wi019_esiti (id integer primary key, nome text, passato boolean not null);

-- 1-2: superficie e stato di nascita.
insert into wi019_esiti values (1, 'porte nuove chiuse: recupero al solo server, notifiche al solo ruolo dedicato',
  has_function_privilege('service_role', 'public.media_pubblici_da_recuperare(integer)', 'execute')
  and not has_function_privilege('authenticated', 'public.media_pubblici_da_recuperare(integer)', 'execute')
  and not has_function_privilege('anon', 'public.media_pubblici_da_recuperare(integer)', 'execute')
  and has_function_privilege('brain_notify', 'brain.notifiche_incidenti(integer)', 'execute')
  and not has_function_privilege('brain_worker', 'brain.notifiche_incidenti(integer)', 'execute')
  and not has_function_privilege('service_role', 'brain.notifica_recapitata(uuid,text,text,text,text)', 'execute')
  and not has_table_privilege('brain_notify', 'brain.anomalies', 'select')
  and not has_table_privilege('brain_notify', 'brain.notifiche_recapiti', 'select')
  and not has_function_privilege('brain_notify', 'brain.scheduler_tick(text,integer)', 'execute')
  and not has_function_privilege('service_role', 'brain.pulizia_temporanei(integer)', 'execute')
  and not exists (select 1 from pg_catalog.pg_roles where rolname = 'brain_notify' and (rolcanlogin or rolsuper or rolbypassrls)));
insert into wi019_esiti values (2, 'nulla nasce acceso: lavori e fonti spenti, nessun pg_cron, Sentinel non pianificata',
  not exists (select 1 from brain.jobs where enabled)
  and not exists (select 1 from brain.monitor_sources where enabled)
  and not exists (select 1 from pg_catalog.pg_extension where extname = 'pg_cron')
  and not exists (select 1 from brain.sentinel_settings where scheduled));

create function pg_temp.media(p_titolare uuid, p_stato text, p_scadenza interval, p_incerta boolean default false,
  p_tentativi integer default 0) returns text language plpgsql as $f$
declare v_percorso text := p_titolare || '/' || gen_random_uuid() || '.png';
begin
  insert into private.media_pubblici_upload
    (bucket, titolare, richiesta, percorso, mime, byte, scadenza, stato, uscita_incerta, tentativi_rimozione,
     oggetto, versione)
  values ('annunci', p_titolare, gen_random_uuid(), v_percorso, 'image/png', 42, clock_timestamp() + p_scadenza,
    p_stato, p_incerta, p_tentativi,
    case when p_stato in ('pubblicato', 'rimozione') then gen_random_uuid() end,
    case when p_stato in ('pubblicato', 'rimozione') then 'v1' end);
  return v_percorso;
end;
$f$;

-- 3-4: elenco del recupero senza traffico.
do $test$
declare
  v_orfano uuid := gen_random_uuid();
  v_associato uuid := gen_random_uuid();
  v_fresco uuid := gen_random_uuid();
  v_ritenta uuid := gen_random_uuid();
  v_esaurito uuid := gen_random_uuid();
  v_percorso text;
  v_elenco uuid[];
begin
  perform pg_temp.media(v_orfano, 'pubblicato', interval '-1 hour');
  perform pg_temp.media(v_fresco, 'pubblicato', interval '23 hours');
  perform pg_temp.media(v_ritenta, 'rimozione', interval '-2 hours', false, 1);
  perform pg_temp.media(v_esaurito, 'rimozione', interval '-3 hours', false, 3);
  v_percorso := pg_temp.media(v_associato, 'pubblicato', interval '-1 hour');
  set local session_replication_role = replica;
  insert into public.listings (slug, seller_id, bottle_unit_id, stato, prezzo_cents, immagini)
  values ('wi019-grid-associato', v_associato, gen_random_uuid(), 'bozza', 1000, array[v_percorso]);
  set local session_replication_role = origin;
  v_elenco := array(select r.titolare from public.media_pubblici_da_recuperare(50) r);
  insert into wi019_esiti values (3, 'senza traffico emergono solo orfani scaduti e rimozioni ancora ritentabili',
    v_elenco @> array[v_orfano, v_ritenta]
    and not v_elenco && array[v_associato, v_fresco, v_esaurito]
    and (select count(*) from public.media_pubblici_da_recuperare(1)) = 1);
  insert into wi019_esiti values (4, 'il recupero per titolare riusa la porta WI-018 e non tocca l''associato',
    cardinality(public.media_pubblici_prepara_rimozione(v_orfano, 'annunci', null)) = 1
    and public.media_pubblici_prepara_rimozione(v_associato, 'annunci', null) = '{}');
end;
$test$;

-- 5-6: temporanei a lotti, senza toccare gli impegni incerti e senza accorciare le scadenze.
do $test$
declare
  v_uid uuid := gen_random_uuid();
  v_incerto text;
  v_primo jsonb;
  v_secondo jsonb;
  v_terzo jsonb;
  v_job jsonb;
  v_scope text := (select scope from private.ai_funzioni order by scope limit 1);
begin
  delete from private.ai_porte;
  delete from private.ai_segnalazioni;
  delete from private.media_pubblici_upload where stato in ('riservato', 'in_validazione', 'scaduto');
  insert into private.ai_porte (scope, soggetto, impronta, aperta_il, scade_il)
  select v_scope, repeat('a', 32), 'impronta-wi019-' || n, clock_timestamp() - interval '49 hours', clock_timestamp()
  from generate_series(1, 5) n;
  insert into private.ai_porte (scope, soggetto, impronta, aperta_il, scade_il)
  values (v_scope, repeat('a', 32), 'impronta-wi019-recente', clock_timestamp() - interval '47 hours', clock_timestamp());
  perform pg_temp.media(v_uid, 'riservato', interval '-1 second') from generate_series(1, 3);
  perform pg_temp.media(v_uid, 'riservato', interval '1 minute');
  v_incerto := pg_temp.media(v_uid, 'scaduto', interval '-30 days', true);
  v_primo := brain.pulizia_temporanei(2);
  v_secondo := brain.pulizia_temporanei(2);
  v_terzo := brain.pulizia_temporanei(2);
  insert into wi019_esiti values (5, 'pulizia a lotti: due per giro, fino a zero residui eleggibili',
    (v_primo ->> 'porte_ai_rimosse', v_secondo ->> 'porte_ai_rimosse', v_terzo ->> 'porte_ai_rimosse') = ('2', '2', '1')
    and (v_primo ->> 'prenotazioni_media_rimosse')::integer = 2
    and (v_secondo ->> 'prenotazioni_media_rimosse')::integer = 1);
  v_job := brain.run_job('lease_scaduti', 'wi019-griglia');
  insert into wi019_esiti values (6, 'restano le porte recenti, le prenotazioni vive e ogni impegno incerto',
    (select count(*) from private.ai_porte) = 1
    and (select count(*) from private.media_pubblici_upload where titolare = v_uid) = 2
    and exists (select 1 from private.media_pubblici_upload where percorso = v_incerto and uscita_incerta)
    and v_job ?& array['liberati', 'bloccati_chiusi', 'porte_ai_rimosse', 'segnali_ai_rimossi',
                       'prenotazioni_media_rimosse']);
end;
$test$;

-- 7-9: Sentinel sugli impegni Storage e sul battito dei worker.
create function pg_temp.conta(p_codice text) returns bigint language plpgsql as $f$
declare v bigint;
begin
  execute (select query from brain.sentinel_checks() where code = p_codice) into v;
  return v;
end;
$f$;

do $test$
declare
  v_uid uuid := gen_random_uuid();
  v_run jsonb;
  v_hb jsonb;
begin
  delete from private.media_pubblici_upload;
  insert into wi019_esiti values (7, 'sono 33 controlli con codici unici e a riposo i nuovi non segnalano',
    (select count(*) = 33 and count(distinct code) = 33 from brain.sentinel_checks())
    and pg_temp.conta('media_caricamenti_sospesi') = 0 and pg_temp.conta('media_scritture_incerte') = 0
    and pg_temp.conta('media_rimozioni_esaurite') = 0 and pg_temp.conta('media_recupero_arretrato') = 0
    and pg_temp.conta('agente_senza_battito') = 0);

  perform pg_temp.media(gen_random_uuid(), 'scaduto', interval '-1 hour', true) from generate_series(1, 15);
  insert into wi019_esiti values (8, 'quindici impegni segnalano le scritture incerte, il sedicesimo la sospensione',
    pg_temp.conta('media_scritture_incerte') = 15 and pg_temp.conta('media_caricamenti_sospesi') = 0);
  perform pg_temp.media(gen_random_uuid(), 'scaduto', interval '-1 hour', true);
  perform pg_temp.media(v_uid, 'rimozione', interval '-1 hour', false, 3);
  perform pg_temp.media(v_uid, 'pubblicato', interval '-49 hours');
  create role wi019_grid_agente login nosuperuser nobypassrls;
  grant brain_worker to wi019_grid_agente;
  insert into brain.agents (agent_key, descrizione, db_role, enabled, task_types)
  values ('wi019_grid', 'Fixture WI-019', 'wi019_grid_agente', true, array['fixture.wi019']);
  v_run := brain.sentinel_run('wi019-griglia');
  insert into wi019_esiti values (9, 'Sentinel esegue tutti i controlli e apre le anomalie nuove con la gravità attesa',
    v_run ->> 'controlli' = '33' and v_run ->> 'non_eseguiti' = '0'
    and pg_temp.conta('media_caricamenti_sospesi') = 16
    and (select array_agg(code || ':' || severity order by code) from brain.anomalies
         where status = 'aperta' and code in ('media_caricamenti_sospesi', 'media_scritture_incerte',
           'media_rimozioni_esaurite', 'media_recupero_arretrato', 'agente_senza_battito'))
      = array['agente_senza_battito:P2', 'media_caricamenti_sospesi:P1', 'media_recupero_arretrato:P3',
              'media_rimozioni_esaurite:P2', 'media_scritture_incerte:P2']);

  -- 10-11: heartbeat per l'osservatore indipendente.
  v_hb := brain.heartbeat_minimo();
  insert into wi019_esiti values (10, 'heartbeat: un agente acceso mai visto risulta senza battito; solo numeri',
    (v_hb ->> 'agenti_accesi', v_hb ->> 'agenti_senza_battito') = ('1', '1')
    -- in un'unica transazione now() precede la chiusura di Sentinel: il valore e 0 oppure -1
    and (v_hb ->> 'minuti_dall_ultima_sentinel_completa')::integer in (-1, 0)
    and not exists (select 1 from jsonb_each(v_hb) e where jsonb_typeof(e.value) not in ('number', 'null')));
  update brain.agents set last_poll_at = clock_timestamp() where agent_key = 'wi019_grid';
  v_hb := brain.heartbeat_minimo();
  update brain.agents set enabled = false where agent_key = 'wi019_grid';
  insert into wi019_esiti values (11, 'il battito torna regolare alla presa; un agente spento non è atteso',
    v_hb ->> 'agenti_senza_battito' = '0'
    and brain.heartbeat_minimo() ->> 'agenti_accesi' = '0');
end;
$test$;

-- 12-14: casi di notifica.
do $test$
declare
  v_caso uuid := gen_random_uuid();
  v_p3 uuid := gen_random_uuid();
  v_ignorato uuid := gen_random_uuid();
  v_casi jsonb;
  v_c jsonb;
  v_rifiuto boolean := false;
  v_primo boolean;
  v_replay boolean;
begin
  delete from brain.anomalies;
  perform brain.report_anomaly('wi019_a', '', 'griglia', 'operativo', 'P1', 'A', '{"conteggio":1}'::jsonb, 'Azione A', true);
  perform brain.report_anomaly('wi019_b', '', 'griglia', 'operativo', 'P0', 'B', '{"conteggio":2}'::jsonb, 'Azione B', true);
  perform brain.report_anomaly('wi019_c', '', 'griglia', 'operativo', 'P3', 'C', '{"conteggio":1}'::jsonb, 'Azione C', true);
  perform brain.report_anomaly('wi019_d', '', 'griglia', 'operativo', 'P1', 'D', '{"conteggio":1}'::jsonb, 'Azione D', true);
  update brain.anomalies set correlation_id = v_caso where code in ('wi019_a', 'wi019_b');
  update brain.anomalies set correlation_id = v_p3 where code = 'wi019_c';
  update brain.anomalies set correlation_id = v_ignorato, status = 'ignorata', ignored_until = now() + interval '1 hour',
    ignored_severity = 'P1' where code = 'wi019_d';
  -- la stessa anomalia ricorrente non crea un secondo caso
  perform brain.report_anomaly('wi019_a', '', 'griglia', 'operativo', 'P1', 'A', '{"conteggio":1}'::jsonb, 'Azione A', true);
  v_casi := brain.notifiche_incidenti();
  v_c := v_casi -> 0;
  insert into wi019_esiti values (12, 'un incidente correlato è un solo caso con la gravità più alta; P3 e ignorate escluse',
    jsonb_array_length(v_casi) = 1 and v_c ->> 'incidente' = v_caso::text and v_c ->> 'severita' = 'P0'
    and v_c -> 'codici' = '["wi019_a","wi019_b"]'::jsonb and v_c ->> 'azione' = 'Azione B'
    and v_c ->> 'anomalie' = '2' and (v_c ->> 'occorrenze')::integer = 3);
  insert into wi019_esiti values (13, 'il caso porta solo campi minimi: niente titoli, evidenze o identità',
    (select array_agg(k order by k) from jsonb_object_keys(v_c) k)
      = array['anomalie', 'azione', 'codici', 'dal', 'incidente', 'occorrenze', 'presa_in_carico', 'recapiti',
              'severita', 'ultima', 'ultimo_riepilogo']);
  begin
    perform brain.notifica_recapitata(gen_random_uuid(), 'P0', 'immediata', 'prova', 'rif-1');
  exception when invalid_parameter_value then v_rifiuto := true;
  end;
  v_primo := brain.notifica_recapitata(v_caso, 'P0', 'immediata', 'prova', 'rif-1');
  v_replay := brain.notifica_recapitata(v_caso, 'P0', 'immediata', 'prova', 'rif-1');
  insert into wi019_esiti values (14, 'si registra solo un recapito di un caso reale, una volta per riferimento',
    v_rifiuto and v_primo and not v_replay
    and jsonb_array_length(brain.notifiche_incidenti() -> 0 -> 'recapiti') = 1);
end;
$test$;

select id, nome, passato from wi019_esiti order by id;
rollback;
