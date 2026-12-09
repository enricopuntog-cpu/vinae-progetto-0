-- WI-EXECUTION-15 C: i due ingressi del curatore lasciano l'evento di audit con il NOME DELLA PROPRIA FUNZIONE (convenzione verificata dal
-- grid 12zy Q08: ogni porta del curatore ha almeno un evento con la stessa azione). Correzione additiva: la migration 20261218110000 è
-- già pubblicata e non si riscrive. `create or replace` conserva proprietà e privilegi già concessi (solo `catalog_curator`).
create or replace function catalog.source_purpose_set(p_actor text, p_source_code text, p_purpose text, p_authorized boolean, p_note text)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor text := catalog.require_actor(p_actor);
  v_source uuid;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  select s.id into v_source from catalog.sources s where s.code = p_source_code;
  if v_source is null then
    raise exception 'catalog: fonte inesistente' using errcode = 'P0002';
  end if;
  if v_note is null then
    raise exception 'catalog: la nota è obbligatoria' using errcode = '22023';
  end if;
  if p_authorized is null then
    raise exception 'catalog: autorizzazione non specificata' using errcode = '22023';
  end if;
  if p_authorized then
    -- solo una fonte già autorizzata può ricevere una finalità; la finalità non si deduce da quella anagrafica
    if not exists (select 1 from catalog.sources s where s.id = v_source and s.authorization_status = 'authorized') then
      raise exception 'catalog: la fonte non è autorizzata' using errcode = '42501';
    end if;
    insert into catalog.source_purposes (source_id, purpose, status, authorized_by, note)
    values (v_source, p_purpose, 'authorized', v_actor, v_note)
    on conflict (source_id, purpose) do update
      set status = 'authorized', authorized_by = excluded.authorized_by, authorized_at = now(), note = excluded.note,
          revoked_by = null, revoked_at = null, revoke_reason = null;
  else
    update catalog.source_purposes
       set status = 'revoked', revoked_by = v_actor, revoked_at = now(), revoke_reason = v_note
     where source_id = v_source and purpose = p_purpose and status = 'authorized';
    -- nulla da revocare: nessun evento di audit a vuoto
    if not found then
      return;
    end if;
  end if;
  perform catalog.record_canonical_event('source_purpose_set', 'source', v_source::text, v_actor,
    jsonb_build_object('purpose', p_purpose, 'authorized', p_authorized));
end;
$$;

create or replace function catalog.price_observation_revoke(p_actor text, p_id bigint, p_reason text)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor text := catalog.require_actor(p_actor);
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  if v_reason is null then
    raise exception 'catalog: il motivo è obbligatorio' using errcode = '22023';
  end if;
  update catalog.price_observations
     set status = 'revoked', revoked_at = now(), revoked_by = v_actor, revoke_reason = v_reason
   where id = p_id and status = 'active';
  if not found then
    raise exception 'catalog: osservazione inesistente o già revocata' using errcode = 'P0002';
  end if;
  perform catalog.record_canonical_event('price_observation_revoke', 'price_observation', p_id::text, v_actor, '{}'::jsonb);
end;
$$;
