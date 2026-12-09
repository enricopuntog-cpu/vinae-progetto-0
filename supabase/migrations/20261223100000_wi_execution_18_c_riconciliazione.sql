-- WI-EXECUTION-18 [C]: riconciliazione dell'esecuzione dei task del Company Brain.
--
-- Il ciclo operativo è: contesto → analisi → proposta dell'agente → approvazione dell'admin (nulla viene eseguito) → decisione applicata
-- dal curatore con la porta del dominio (`catalogo_admin_proposta_decidi`) → CONFERMA DELL'ESECUZIONE (`completato`). Finora la conferma era
-- una dichiarazione dell'admin: nessuno verificava che il catalogo riflettesse davvero la proposta. Questa migration aggiunge il controllo
-- lato server, senza dare all'agente alcun potere nuovo:
--   · `brain.task_reconcile(task)` (interna, senza EXECUTE per nessun ruolo applicativo) confronta la proposta dell'agente con lo stato
--     attuale della proposta nel catalogo e risponde `conforme` | `difforme` | `non_eseguito` | `non_applicabile`;
--   · `azienda_admin_task_decidi` rifiuta `conferma_eseguito` per un task `catalogo.proposta` che PROPONE una modifica (`collega`, `crea`) la cui
--     proposta è ancora aperta (`non_eseguito`); le azioni che chiedono solo di guardare o attendere (conflitto, verifiche, quarantena, attesa) o
--     sconosciute si confermano (`non_applicabile` se ancora aperta, `conforme` se decisa); registra l'esito nel bus degli eventi
--     (`task.riconciliazione`), senza dati personali. Mai `conforme` per default su un'azione sconosciuta.
-- «Difforme» non è un errore: il curatore può decidere diversamente da quanto suggerito (l'agente propone, non decide); l'esito resta in
-- evidenza. Il vero blocco è «non eseguito»: non si chiude un lavoro che nel catalogo non è avvenuto.
-- Nessuna tabella, nessun trigger, nessun privilegio nuovo; l'impronta della promozione LWIN non cambia.

create or replace function brain.task_reconcile(p_task uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  t brain.tasks%rowtype;
  c catalog.contributions%rowtype;
  v_azione text;
  v_esito text;
begin
  select * into t from brain.tasks where id = p_task;
  if not found then
    raise exception 'Il task non esiste.' using errcode = 'P0002';
  end if;
  if t.task_type <> 'catalogo.proposta' then
    return jsonb_build_object('esito', 'non_applicabile', 'motivo', 'tipo_senza_riconciliazione');
  end if;
  select * into c from catalog.contributions
   where id = case when (t.payload ->> 'contributo_id') ~ '^[0-9]{1,18}$' then (t.payload ->> 'contributo_id')::bigint end;
  if not found then
    -- nessuna proposta da eseguire (riferimento mancante, malformato o non più esistente): non c'è nulla da confermare né da bloccare
    return jsonb_build_object('esito', 'non_applicabile', 'motivo', 'proposta_inesistente');
  end if;
  -- il testo della proposta lo scrive l'agente: nell'esito e negli eventi entra solo un'azione della lista chiusa
  v_azione := case when t.proposta ->> 'azione' in ('collega', 'crea', 'conflitto', 'verifica_duplicato', 'verifica_fonte', 'attendi_curatore', 'quarantena') then t.proposta ->> 'azione' else 'altra' end;
  v_esito := case
    -- ritirata a monte (da chi l'ha inviata): non c'è nulla da eseguire
    when c.status = 'ritirata' then 'non_applicabile'
    -- azione sconosciuta o assente: nulla di verificabile, mai «conforme» per default
    when v_azione = 'altra' then 'non_applicabile'
    -- le sole azioni che PROPONGONO una modifica del catalogo si verificano: ancora aperta = il lavoro non è avvenuto
    when v_azione in ('collega', 'crea') and c.status = 'aperta' then 'non_eseguito'
    -- «collega» è conforme solo se la proposta è stata collegata a QUEL vino (confronto in forma canonica)
    when v_azione = 'collega' then
      case when c.status in ('collegata', 'gia_collegata') and c.resolved_wine_id::text = lower(btrim(coalesce(t.proposta ->> 'wine_id', ''))) then 'conforme' else 'difforme' end
    -- «crea» è conforme solo se è stata creata un'identità
    when v_azione = 'crea' then
      case when c.status = 'creata' then 'conforme' else 'difforme' end
    -- conflitto, verifiche, quarantena, attesa chiedono di guardare, non di cambiare: ancora aperta = nulla da eseguire, decisa = la decisione è la risposta
    when c.status = 'aperta' then 'non_applicabile'
    else 'conforme'
  end;
  return jsonb_build_object('esito', v_esito, 'azione_proposta', v_azione, 'stato_proposta', c.status,
                            'vino_proposto_collegato', (c.resolved_wine_id::text = lower(btrim(coalesce(t.proposta ->> 'wine_id', '')))));
end;
$$;

revoke all on function brain.task_reconcile(uuid) from public, anon, authenticated, service_role;

create or replace function public.azienda_admin_task_decidi(p_id uuid, p_decisione text, p_nota text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor text := private.catalog_admin_richiedi();
  v_note text := nullif(btrim(coalesce(p_nota, '')), '');
  v_status text;
  v_corr uuid;
  v_rec jsonb;
begin
  if p_decisione is null or p_decisione not in ('approva', 'respingi', 'annulla', 'conferma_eseguito') then
    raise exception 'Decisione non valida.' using errcode = '22023';
  end if;
  if v_note is null then
    raise exception 'Il motivo è obbligatorio.' using errcode = '22023';
  end if;
  -- WI-EXECUTION-18 C: non si conferma come eseguito un lavoro che nel catalogo non è avvenuto
  if p_decisione = 'conferma_eseguito' and exists (select 1 from brain.tasks where id = p_id and status = 'approvato') then
    v_rec := brain.task_reconcile(p_id);
    if v_rec ->> 'esito' = 'non_eseguito' then
      raise exception 'La proposta non risulta ancora decisa nel catalogo: applica prima la decisione dal catalogo.' using errcode = '55000';
    end if;
  end if;
  v_status := case p_decisione when 'approva' then 'approvato' when 'respingi' then 'respinto'
                               when 'conferma_eseguito' then 'completato' else 'annullato' end;
  update brain.tasks
     set status = v_status, decided_by = v_actor, decided_at = clock_timestamp(), decision_note = v_note,
         updated_at = now(), version = version + 1
   where id = p_id
     and ((p_decisione in ('approva', 'respingi') and status = 'in_approvazione')
          or (p_decisione = 'conferma_eseguito' and status = 'approvato')
          or (p_decisione = 'annulla' and status in ('in_attesa', 'in_approvazione', 'approvato', 'fallito')))
  returning correlation_id into v_corr;
  if v_corr is null then
    raise exception 'Il task non esiste o non è in uno stato decidibile.' using errcode = 'P0002';
  end if;
  perform brain.record_event('task.decisione', 'admin', v_corr, 'decisione:' || p_id::text || ':' || v_status, 'task',
    p_id::text, jsonb_build_object('stato', v_status, 'esecutore', v_actor));
  if v_rec is not null then
    perform brain.record_event('task.riconciliazione', 'admin', v_corr, 'riconciliazione:' || p_id::text, 'task',
      p_id::text, jsonb_build_object('esito', v_rec ->> 'esito', 'azione_proposta', v_rec ->> 'azione_proposta',
                                     'stato_proposta', v_rec ->> 'stato_proposta'));
  end if;
  return v_status;
end;
$$;

do $verifica$
begin
  if catalog.promotion_logic_fingerprint('lwin-conservative-v1') <> '64e038526a78f44070a54498fd0ff607' then
    raise exception 'WI-EXECUTION-18 C: l''impronta della promozione è cambiata';
  end if;
  if has_function_privilege('authenticated', 'brain.task_reconcile(uuid)', 'execute')
     or has_function_privilege('anon', 'brain.task_reconcile(uuid)', 'execute')
     or has_function_privilege('service_role', 'brain.task_reconcile(uuid)', 'execute')
     or has_function_privilege('brain_worker', 'brain.task_reconcile(uuid)', 'execute')
     or has_function_privilege('anon', 'public.azienda_admin_task_decidi(uuid,text,text)', 'execute') then
    raise exception 'WI-EXECUTION-18 C: la riconciliazione non deve essere eseguibile dai ruoli applicativi';
  end if;
end $verifica$;

notify pgrst, 'reload schema';
