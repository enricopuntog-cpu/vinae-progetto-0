-- WI-018 — ammissione delle ricerche e coerenza della coda Brain.

create or replace function private.lettura_consenti(p_superficie text)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  c private.protezione_letture%rowtype;
  v_method text := nullif(current_setting('request.method', true), '');
  v_uid uuid := auth.uid();
  v_origin text;
  v_identity text;
  v_pool text;
  v_slots integer;
  v_global integer;
  v_start integer;
  v_slot integer;
  v_i integer;
  v_ammessa boolean := false;
  v_quota integer;
  v_quota_message text;
  v_quota_detail text;
  v_reason text;
  v_status integer;
  v_code text;
  v_message text;
begin
  -- solo le richieste API di anon e authenticated: SQL del proprietario e percorso di servizio non si contano
  if v_method is null or coalesce(auth.jwt() ->> 'role', '') = 'service_role' then
    return;
  end if;
  select * into c from private.protezione_letture p where p.superficie = p_superficie;
  if not found then
    v_reason := 'configurazione'; v_status := 503; v_code := 'ricerca_non_disponibile';
    v_message := 'Ricerca non disponibile.';
  elsif not c.attiva then
    return;
  elsif current_setting('transaction_read_only', true) = 'on' then
    -- un GET gira in sola lettura: se non si può contare non si serve
    v_reason := 'metodo'; v_status := 405; v_code := 'metodo_non_consentito';
    v_message := 'Questa ricerca si chiama con POST.';
  else
    v_pool := case when v_uid is null then 'anonimi' else 'utenti' end;
    if v_uid is not null then
      v_identity := 'user:' || v_uid::text;
    else
      v_origin := private.origine_richiesta();
      v_identity := case when v_origin is not null then 'origine:' || v_origin end;
    end if;

    -- I contatori per identità condividono righe fino al commit. Acquisire
    -- la porta prima di qualsiasi posto globale evita di attendere su quelle
    -- righe occupando capacità del pool.
    if v_identity is not null and not pg_try_advisory_xact_lock(
      hashtextextended('lettura:' || p_superficie || ':' || v_identity || ':1', 0)
    ) then
      v_reason := 'concorrenza_identita'; v_status := 429; v_code := 'troppe_ricerche_in_corso';
      v_message := 'Hai già ricerche in corso: attendi che finiscano.';
    end if;

    if v_reason is null then
      v_slots := case v_pool when 'anonimi' then c.concorrenza_anonimi else c.concorrenza_utenti end;
      v_global := case v_pool when 'anonimi' then c.anonimi_globale_minuto else c.utenti_globale_minuto end;
      v_start := floor(random() * v_slots)::integer;
      for v_i in 0..v_slots - 1 loop
        v_slot := (v_start + v_i) % v_slots;
        v_quota := v_global / v_slots + case when v_slot < v_global % v_slots then 1 else 0 end;
        if v_quota = 0 then continue; end if;
        begin
          if pg_try_advisory_xact_lock(hashtextextended('lettura:' || p_superficie || ':' || v_pool || ':posto:' || v_slot, 0)) then
            perform private.rate_limit_consume(p_superficie || ':globale', v_pool || ':' || v_slot, v_quota, 60);
            v_ammessa := true;
            exit;
          end if;
        exception when sqlstate 'PGRST' then
          -- Il sottoblocco ripristina il contatore e libera il posto saturo.
          get stacked diagnostics v_quota_message = message_text, v_quota_detail = pg_exception_detail;
        end;
      end loop;
      if not v_ammessa then
        if v_quota_message is not null then
          raise log 'protezione_letture: rifiuto superficie=% motivo=limite pool=%', p_superficie, v_pool;
          raise sqlstate 'PGRST' using message = v_quota_message, detail = v_quota_detail;
        end if;
        v_reason := 'saturazione'; v_status := 503; v_code := 'ricerca_satura';
        v_message := 'La ricerca è molto richiesta: riprova fra un momento.';
      end if;
    end if;
  end if;

  if v_reason is not null then
    raise log 'protezione_letture: rifiuto superficie=% motivo=% pool=%', p_superficie, v_reason, coalesce(v_pool, '-');
    raise sqlstate 'PGRST' using
      message = json_build_object('code', v_code, 'message', v_message)::text,
      detail = json_build_object('status', v_status,
        'headers', case when v_status = 405 then json_build_object('Allow', 'POST') else json_build_object('Retry-After', '2') end)::text;
  end if;

  begin
    if v_uid is not null then
      perform private.rate_limit_consume(p_superficie || ':raffica', v_identity, c.utente_raffica, 10);
      perform private.rate_limit_consume(p_superficie || ':minuto', v_identity, c.utente_minuto, 60);
      perform private.rate_limit_consume(p_superficie || ':ora', v_identity, c.utente_ora, 3600);
    elsif v_identity is not null then
      perform private.rate_limit_consume(p_superficie || ':raffica', v_identity, c.anonimo_raffica, 10);
      perform private.rate_limit_consume(p_superficie || ':minuto', v_identity, c.anonimo_minuto, 60);
    end if;
  exception when sqlstate 'PGRST' then
    raise log 'protezione_letture: rifiuto superficie=% motivo=limite pool=%', p_superficie, v_pool;
    raise;
  end;
end;
$$;

create or replace function brain.enqueue_task(p_type text, p_titolo text, p_priority integer default 2,
  p_payload jsonb default '{}'::jsonb, p_dedup text default null, p_requires_approval boolean default true,
  p_correlation uuid default null)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare
  v_id uuid;
  v_max integer;
begin
  -- Anche l'accodamento di una radice condivide il tetto per tipo.
  perform pg_advisory_xact_lock(hashtextextended('brain.pending:' || p_type, 0));
  if p_dedup is not null then
    select t.id into v_id from brain.tasks t where t.dedup_key = p_dedup;
    if v_id is not null then return v_id; end if;
  end if;
  select s.max_pending_per_type into v_max from brain.orchestration_settings s;
  if (select count(*) from brain.tasks t where t.task_type = p_type and t.status = 'in_attesa') >= v_max then
    perform brain.report_anomaly('coda_satura', p_type, 'brain', 'operativo', 'P2',
      'Coda del brain oltre il limite per tipo', jsonb_build_object('tipo', p_type, 'limite', v_max),
      'Verificare che un esecutore consumi la coda: i nuovi task di questo tipo non vengono accodati.', true);
    return null;
  end if;
  insert into brain.tasks (task_type, titolo, priority, payload, dedup_key, requires_approval, correlation_id)
  values (p_type, p_titolo, coalesce(p_priority, 2), coalesce(p_payload, '{}'::jsonb), p_dedup,
          coalesce(p_requires_approval, true), coalesce(p_correlation, gen_random_uuid()))
  on conflict (dedup_key) do nothing
  returning id into v_id;
  if v_id is null then
    select t.id into v_id from brain.tasks t where t.dedup_key = p_dedup;
  end if;
  return v_id;
end;
$$;

create or replace function brain.spawn_task_core(p_agent text, p_task uuid, p_lease uuid, p_type text, p_titolo text,
  p_payload jsonb, p_key text, p_depend boolean)
returns uuid language plpgsql volatile set search_path = '' as $$
declare
  t brain.tasks%rowtype;
  s brain.orchestration_settings%rowtype;
  v_root uuid;
  v_id uuid;
  v_dedup text;
begin
  -- Ordine: operazione, tipo, riga del lease. La revoca prende l'operazione
  -- prima delle righe; nessuna derivazione tiene una riga mentre la attende.
  select coalesce(x.root_task_id, x.id) into v_root from brain.tasks x where x.id = p_task;
  perform pg_advisory_xact_lock(hashtextextended('brain.operation:' || v_root::text, 0));
  perform pg_advisory_xact_lock(hashtextextended('brain.pending:' || p_type, 0));
  t := brain.lease_task(p_agent, p_task, p_lease);
  if p_key is null or p_key !~ '^[A-Za-z0-9_.:-]{1,80}$' then
    raise exception 'brain: chiave del task derivato non valida' using errcode = '22023';
  end if;
  if not exists (select 1 from brain.agents a where a.agent_key = p_agent and p_type = any (a.spawn_types)) then
    raise exception 'brain: tipo di task non derivabile da questo agente' using errcode = '42501';
  end if;
  if exists (select 1 from brain.events e
    where e.correlation_id = t.correlation_id and e.event_type = 'operazione.annullata'
      and e.subject_type = 'task' and e.subject_ref = v_root::text) then
    raise exception 'brain: operazione annullata' using errcode = '42501';
  end if;
  v_dedup := 'derivato:' || v_root::text || ':' || p_type || ':' || p_key;
  select x.id into v_id from brain.tasks x where x.dedup_key = v_dedup;
  if v_id is not null then return v_id; end if;
  select * into s from brain.orchestration_settings;
  if exists (
       with recursive catena(id, task_type, parent_task_id) as (
         select x.id, x.task_type, x.parent_task_id from brain.tasks x where x.id = t.id
         union all
         select x.id, x.task_type, x.parent_task_id from brain.tasks x join catena c on x.id = c.parent_task_id)
       select 1 from catena where catena.task_type = p_type) then
    raise exception 'brain: tipo già presente nella catena, un ciclo non è ammesso' using errcode = '22023';
  end if;
  if t.depth + 1 > s.max_depth then
    raise exception 'brain: profondità massima dell''operazione raggiunta' using errcode = '53400';
  end if;
  if (select count(*) from brain.tasks x where x.parent_task_id = t.id) >= s.max_children_per_task then
    raise exception 'brain: troppi task derivati da un solo task' using errcode = '53400';
  end if;
  if 1 + (select count(*) from brain.tasks x where x.root_task_id = v_root) >= s.max_tasks_per_operation then
    raise exception 'brain: limite di task dell''operazione raggiunto' using errcode = '53400';
  end if;
  if (select count(*) from brain.tasks x where x.task_type = p_type and x.status = 'in_attesa') >= s.max_pending_per_type then
    raise exception 'brain: coda satura per questo tipo' using errcode = '53400';
  end if;
  insert into brain.tasks (task_type, titolo, priority, payload, dedup_key, requires_approval, correlation_id,
                           parent_task_id, root_task_id, depth)
  values (p_type, p_titolo, t.priority, coalesce(p_payload, '{}'::jsonb), v_dedup, true, t.correlation_id,
          t.id, v_root, t.depth + 1)
  returning id into v_id;
  -- `p_depend`: il figlio parte solo dopo che il genitore è stato eseguito (non solo proposto)
  if coalesce(p_depend, true) then
    insert into brain.task_dependencies (task_id, depends_on) values (v_id, t.id);
  end if;
  perform brain.record_event('task.derivato', 'agent:' || p_agent, t.correlation_id, 'derivato:' || v_id::text, 'task',
    v_id::text, jsonb_build_object('tipo', p_type, 'profondita', t.depth + 1));
  return v_id;
end;
$$;

create or replace function brain.cancel_operation(p_task uuid, p_reason text, p_actor text)
returns integer language plpgsql volatile set search_path = '' as $$
declare
  v_root uuid;
  v_corr uuid;
  v_n integer;
begin
  if p_actor is null or length(btrim(p_actor)) = 0 or p_reason is null or length(btrim(p_reason)) = 0 then
    raise exception 'brain: servono esecutore e motivo' using errcode = '22023';
  end if;
  select coalesce(t.root_task_id, t.id), t.correlation_id into v_root, v_corr from brain.tasks t where t.id = p_task;
  if v_root is null then
    raise exception 'brain: task inesistente' using errcode = 'P0002';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('brain.operation:' || v_root::text, 0));
  update brain.tasks
     set status = 'annullato', decided_by = btrim(p_actor), decided_at = clock_timestamp(),
         decision_note = left(btrim(p_reason), 1000), lease_agent = null, lease_token = null, lease_expires_at = null,
         lease_started_at = null, updated_at = now(), version = version + 1
   where (id = v_root or root_task_id = v_root) and status in ('in_attesa', 'assegnato', 'in_approvazione', 'approvato');
  get diagnostics v_n = row_count;
  perform brain.record_event('operazione.annullata', 'brain', v_corr, null, 'task', v_root::text,
    jsonb_build_object('esecutore', btrim(p_actor), 'annullati', v_n));
  return v_n;
end;
$$;
