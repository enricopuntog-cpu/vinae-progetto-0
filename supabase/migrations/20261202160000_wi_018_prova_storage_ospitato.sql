-- WI-018: forma della prova di permesso dello Storage ospitato, misurata sulla
-- Preview. Prima di ricevere i byte, Storage inserisce una riga che poi annulla,
-- con una versione vera e i soli `mimetype` e `contentLength`; la scrittura
-- definitiva porta anche `size`. La guardia confrontava soltanto `size` e
-- respingeva ogni pubblicazione autorizzata. Lo Storage del banco locale usa
-- per la prova la versione '1', già esclusa, per questo i gate non lo vedevano.
begin;

create or replace function private.media_pubblici_guard_storage() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_upload private.media_pubblici_upload%rowtype;
begin
  if tg_op = 'INSERT' then
    if new.bucket_id = 'media-pubblici-ingresso' then
      raise exception 'Ingresso Storage dismesso. Aggiorna la pagina.' using errcode = '42501';
    end if;
    if new.bucket_id not in ('annunci', 'partner-vetrine') then return new; end if;
    select * into v_upload from private.media_pubblici_upload
    where bucket = new.bucket_id and percorso = new.name for update;
    if not found or v_upload.stato <> 'validato' or v_upload.scadenza <= clock_timestamp()
       or new.version is null or (new.version <> '1' and (
         new.metadata->>'mimetype' is distinct from v_upload.mime
         or coalesce(new.metadata->>'size', new.metadata->>'contentLength')
            is distinct from v_upload.byte::text
       )) then
      raise exception 'Pubblicazione senza validazione.' using errcode = '42501';
    end if;
    perform private.media_pubblici_autorizza_commit(v_upload.titolare, v_upload.partner);
    if v_upload.scadenza <= clock_timestamp() then
      raise exception 'Pubblicazione senza validazione.' using errcode = '42501';
    end if;
    return new;
  end if;
  if tg_op = 'UPDATE' then
    if old.bucket_id in ('annunci', 'partner-vetrine', 'media-pubblici-ingresso')
       or new.bucket_id in ('annunci', 'partner-vetrine', 'media-pubblici-ingresso') then
      raise exception 'Versione del media immutabile.' using errcode = '42501';
    end if;
    return new;
  end if;
  if old.bucket_id in ('annunci', 'partner-vetrine') and not exists (
    select 1 from private.media_pubblici_upload
    where bucket = old.bucket_id and percorso = old.name and stato = 'rimozione'
      and oggetto = old.id and versione = old.version
  ) then
    raise exception 'Rimozione del media non autorizzata.' using errcode = '42501';
  end if;
  return old;
end;
$$;

-- La prova passa la guardia ma non può diventare un oggetto: come per la
-- versione '1', il vincolo differito respinge il commit di qualsiasi riga priva
-- della dimensione definitiva. Il ROLLBACK della prova non lo attiva.
create constraint trigger media_pubblici_verifica_dimensione
  after insert on storage.objects deferrable initially deferred for each row
  when (new.bucket_id in ('annunci', 'partner-vetrine') and new.metadata->>'size' is null)
  execute function private.media_pubblici_verifica_versione();

commit;
