-- New public uploads use the application server. Preserve existing objects and
-- existing associations, but never grant a legacy path a validation record.
begin;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('media-pubblici-ingresso', 'media-pubblici-ingresso', false, 5242880,
        array['image/jpeg', 'image/png', 'image/webp', 'image/avif']);

create table private.media_pubblici_limiti (
  bucket text primary key check (bucket in ('annunci', 'partner-vetrine')),
  max_file integer not null check (max_file > 0),
  max_byte bigint not null check (max_byte > 0)
);
alter table private.media_pubblici_limiti enable row level security;
revoke all on private.media_pubblici_limiti from public, anon, authenticated, service_role;
insert into private.media_pubblici_limiti values
  ('annunci', 120, 314572800),
  ('partner-vetrine', 24, 25165824);

create table private.media_pubblici_upload (
  bucket text not null references private.media_pubblici_limiti(bucket),
  titolare uuid not null,
  richiesta uuid not null,
  partner uuid,
  percorso text not null,
  mime text not null,
  byte integer not null check (byte > 0),
  scadenza timestamptz not null,
  stato text not null check (stato in ('riservato', 'in_validazione', 'validato', 'pubblicato', 'rimozione', 'scaduto')),
  oggetto uuid,
  versione text,
  primary key (bucket, titolare, richiesta),
  unique (bucket, percorso),
  check ((stato in ('pubblicato', 'rimozione')) = (oggetto is not null and versione is not null))
);
alter table private.media_pubblici_upload enable row level security;
revoke all on private.media_pubblici_upload from public, anon, authenticated, service_role;
create index media_pubblici_upload_pendenti on private.media_pubblici_upload (scadenza, titolare)
  where stato in ('riservato', 'in_validazione', 'validato');

-- A short transaction reserves both quotas before the request may decode an
-- image. A reservation charges the whole bucket file budget until validated.
create function public.media_pubblici_prenota(
  p_titolare uuid, p_bucket text, p_partner uuid, p_richiesta uuid, p_mime text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_upload private.media_pubblici_upload%rowtype;
  v_limite private.media_pubblici_limiti%rowtype;
  v_file integer;
  v_byte bigint;
  v_budget integer;
  v_estensione text;
  v_ora timestamptz;
  v_percorso text;
begin
  if p_titolare is null or p_richiesta is null
     or private.utente_stato_di(p_titolare) is distinct from 'attivo'::public.utente_stato then
    raise exception 'Caricamento non autorizzato.' using errcode = '42501';
  end if;
  v_estensione := case p_mime when 'image/jpeg' then 'jpg' when 'image/png' then 'png'
    when 'image/webp' then 'webp' when 'image/avif' then 'avif' end;
  if v_estensione is null or p_bucket is null or p_bucket not in ('annunci', 'partner-vetrine') then
    raise exception 'Destinazione o formato non valido.' using errcode = '22023';
  end if;
  if p_bucket = 'partner-vetrine' then
    if p_mime <> 'image/webp' or not exists (
      select 1 from private.partners p
      where p.id = p_partner and p.titolare_id = p_titolare
        and p.stato in ('invitato', 'in_verifica', 'attivo')
    ) then
      raise exception 'Caricamento Partner non autorizzato.' using errcode = '42501';
    end if;
  elsif p_partner is not null then
    raise exception 'Destinazione non valida.' using errcode = '22023';
  end if;

  select * into strict v_limite from private.media_pubblici_limiti where bucket = p_bucket;
  select file_size_limit::integer into strict v_budget from storage.buckets where id = p_bucket;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('vinea:media_pubblici:ammissione', 0));
  v_ora := clock_timestamp();

  select * into v_upload from private.media_pubblici_upload
  where bucket = p_bucket and titolare = p_titolare and richiesta = p_richiesta;
  if found then
    if (v_upload.mime, v_upload.partner) is distinct from (p_mime, p_partner) then
      raise exception 'Richiesta già usata.' using errcode = '22023';
    end if;
    if v_upload.stato = 'pubblicato' then
      return jsonb_build_object('stato', 'pubblicato', 'percorso', v_upload.percorso);
    end if;
    return jsonb_build_object('stato', 'occupato');
  end if;

  if (
    select count(*) from private.media_pubblici_upload
    where titolare = p_titolare and stato in ('riservato', 'in_validazione', 'validato') and scadenza > v_ora
  ) >= 2 or (
    select count(*) from private.media_pubblici_upload
    where stato in ('riservato', 'in_validazione', 'validato') and scadenza > v_ora
  ) >= 64 then
    return jsonb_build_object('stato', 'occupato');
  end if;

  select count(*), coalesce(sum(byte), 0) into v_file, v_byte
  from private.media_pubblici_upload where bucket = p_bucket and titolare = p_titolare
    and (stato in ('pubblicato', 'rimozione') or (stato <> 'scaduto' and scadenza > v_ora));
  if v_file >= v_limite.max_file or v_byte + v_budget > v_limite.max_byte then
    return jsonb_build_object('stato', 'quota');
  end if;

  v_percorso := concat(p_titolare, '/', case when p_partner is not null then p_partner::text || '/' end,
                        gen_random_uuid(), '.', v_estensione);
  insert into private.media_pubblici_upload
    (bucket, titolare, richiesta, partner, percorso, mime, byte, scadenza, stato)
    values (p_bucket, p_titolare, p_richiesta, p_partner, v_percorso, p_mime,
            v_budget, v_ora + interval '5 minutes', 'riservato');
  return jsonb_build_object('stato', 'riservato', 'percorso', v_percorso);
end;
$$;

-- Only one request may acquire a decoder for a given key. The same short
-- admission lock serializes the global and per-user decoder counts.
create function public.media_pubblici_inizia(
  p_titolare uuid, p_bucket text, p_percorso text, p_usa_ingresso boolean
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_upload private.media_pubblici_upload%rowtype;
  v_ora timestamptz;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('vinea:media_pubblici:ammissione', 0));
  v_ora := clock_timestamp();
  select * into v_upload from private.media_pubblici_upload
  where bucket = p_bucket and percorso = p_percorso and titolare = p_titolare for update;
  if not found then return jsonb_build_object('stato', 'scaduto'); end if;
  if private.utente_stato_di(p_titolare) is distinct from 'attivo'::public.utente_stato
     or (v_upload.partner is not null and not exists (
       select 1 from private.partners p where id = v_upload.partner and titolare_id = p_titolare
         and p.stato in ('invitato', 'in_verifica', 'attivo')
     )) then
    raise exception 'Caricamento non autorizzato.' using errcode = '42501';
  end if;
  if v_upload.stato = 'pubblicato' then return jsonb_build_object('stato', 'pubblicato'); end if;
  if v_upload.scadenza <= v_ora or v_upload.stato in ('rimozione', 'scaduto') then
    return jsonb_build_object('stato', 'scaduto');
  end if;
  if v_upload.stato <> 'riservato' or exists (
    select 1 from private.media_pubblici_upload
    where titolare = p_titolare and stato in ('in_validazione', 'validato') and scadenza > v_ora
  ) or (
    select count(*) from private.media_pubblici_upload
    where stato in ('in_validazione', 'validato') and scadenza > v_ora
  ) >= 4 then
    return jsonb_build_object('stato', 'occupato');
  end if;
  if p_usa_ingresso and not exists (
    select 1 from storage.objects
    where bucket_id = 'media-pubblici-ingresso' and name = p_bucket || '/' || p_percorso
  ) then
    return jsonb_build_object('stato', 'manca_file');
  end if;
  update private.media_pubblici_upload set stato = 'in_validazione', scadenza = v_ora + interval '90 seconds'
  where bucket = p_bucket and percorso = p_percorso;
  return jsonb_build_object('stato', 'in_validazione', 'mime', v_upload.mime);
end;
$$;

create function public.media_pubblici_valida(p_bucket text, p_percorso text, p_byte integer)
returns boolean language sql security definer set search_path = '' as $$
  with aggiornato as (
    update private.media_pubblici_upload set stato = 'validato', byte = p_byte
    where bucket = p_bucket and percorso = p_percorso and stato = 'in_validazione'
      and scadenza > clock_timestamp() and p_byte between 1 and byte
    returning 1
  )
  select exists (select 1 from aggiornato);
$$;

-- A lost Storage response is reconciled via the same row. An uncommitted
-- reservation is released, and any later Storage completion must fail closed.
create function public.media_pubblici_esito(p_bucket text, p_percorso text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_stato text;
begin
  select stato into v_stato from private.media_pubblici_upload
  where bucket = p_bucket and percorso = p_percorso for update;
  if v_stato = 'pubblicato' then return true; end if;
  update private.media_pubblici_upload set stato = 'scaduto'
    where bucket = p_bucket and percorso = p_percorso and stato in ('riservato', 'in_validazione', 'validato');
  return false;
end;
$$;

-- RLS closes new direct and signed authorizations. The independent metadata
-- guard also covers Storage internal writes using an already issued capability.
create policy media_pubblici_no_insert_client on storage.objects
as restrictive for insert to anon, authenticated
with check (bucket_id not in ('annunci', 'partner-vetrine', 'media-pubblici-ingresso'));
create policy media_pubblici_no_update_client on storage.objects
as restrictive for update to anon, authenticated
using (bucket_id not in ('annunci', 'partner-vetrine', 'media-pubblici-ingresso'))
with check (bucket_id not in ('annunci', 'partner-vetrine', 'media-pubblici-ingresso'));
create policy media_pubblici_no_delete_client on storage.objects
as restrictive for delete to anon, authenticated
using (bucket_id not in ('annunci', 'partner-vetrine', 'media-pubblici-ingresso'));

create function private.media_pubblici_guard_storage() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_upload private.media_pubblici_upload%rowtype;
begin
  if tg_op = 'INSERT' then
    if new.bucket_id = 'media-pubblici-ingresso' then
      select * into v_upload from private.media_pubblici_upload
      where bucket = split_part(new.name, '/', 1)
        and percorso = substr(new.name, strpos(new.name, '/') + 1) for update;
      -- Storage checks permissions in a rolled-back transaction with version '1'.
      if not found or v_upload.stato <> 'riservato' or v_upload.scadenza <= clock_timestamp()
         or new.version is null or (new.version <> '1' and (
           new.metadata->>'mimetype' is distinct from v_upload.mime
           or not coalesce((new.metadata->>'size')::bigint between 1 and v_upload.byte, false)
         )) then
        raise exception 'Ricezione senza prenotazione.' using errcode = '42501';
      end if;
      return new;
    end if;
    if new.bucket_id not in ('annunci', 'partner-vetrine') then return new; end if;
    select * into v_upload from private.media_pubblici_upload
    where bucket = new.bucket_id and percorso = new.name for update;
    if not found or v_upload.stato <> 'validato' or v_upload.scadenza <= clock_timestamp()
       or new.version is null or (new.version <> '1' and (
         new.metadata->>'mimetype' is distinct from v_upload.mime
         or new.metadata->>'size' is distinct from v_upload.byte::text
       )) then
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
create trigger media_pubblici_guard
  before insert or update or delete on storage.objects
  for each row execute function private.media_pubblici_guard_storage();

-- The provider probes permission in a transaction it rolls back. A probe
-- value is never allowed to remain an object visible to a read.
create function private.media_pubblici_verifica_versione() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'Versione di sola prova.' using errcode = '42501';
end;
$$;
create constraint trigger media_pubblici_verifica_versione
  after insert on storage.objects deferrable initially deferred for each row
  when (new.bucket_id in ('annunci', 'partner-vetrine', 'media-pubblici-ingresso') and new.version = '1')
  execute function private.media_pubblici_verifica_versione();

create function private.media_pubblici_registra_versione() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update private.media_pubblici_upload
  set stato = 'pubblicato', oggetto = new.id, versione = new.version,
      scadenza = clock_timestamp() + interval '24 hours'
  where bucket = new.bucket_id and percorso = new.name and stato = 'validato';
  if not found then
    raise exception 'Validazione mancante.' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger media_pubblici_registra_versione
  after insert on storage.objects for each row
  when (new.bucket_id in ('annunci', 'partner-vetrine') and new.version <> '1')
  execute function private.media_pubblici_registra_versione();

create function private.media_pubblici_controlla_associazione(
  p_bucket text, p_titolare uuid, p_partner uuid, p_percorsi text[], p_precedenti text[]
) returns void language plpgsql security definer set search_path = '' as $$
declare v_percorso text;
begin
  for v_percorso in
    select distinct x from unnest(p_percorsi) as righe(x)
    where x is null or not coalesce(x = any(p_precedenti), false)
    order by x
  loop
    perform 1 from private.media_pubblici_upload m
    join storage.objects o on o.bucket_id = m.bucket and o.name = m.percorso
                          and o.id = m.oggetto and o.version = m.versione
    where m.bucket = p_bucket and m.titolare = p_titolare and m.partner is not distinct from p_partner
      and m.percorso = v_percorso and m.stato = 'pubblicato'
    for share of m;
    if not found then
      raise exception 'Fotografia non validata. Aggiorna la pagina e caricala di nuovo.'
        using errcode = '42501', hint = 'immagini_non_validate';
    end if;
  end loop;
end;
$$;

create function private.media_pubblici_guard_annuncio() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform private.media_pubblici_controlla_associazione(
    'annunci', new.seller_id, null,
    coalesce(new.immagini, '{}') || coalesce(new.confezione_originale_foto, '{}'),
    case when tg_op = 'UPDATE' and new.seller_id = old.seller_id
      then coalesce(old.immagini, '{}') || coalesce(old.confezione_originale_foto, '{}')
      else '{}' end);
  return new;
end;
$$;
create trigger media_pubblici_guard_annuncio before insert or update of
  seller_id, immagini, confezione_originale_foto on public.listings
  for each row execute function private.media_pubblici_guard_annuncio();

create function private.media_pubblici_guard_partner() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_titolare uuid;
begin
  select titolare_id into v_titolare from private.partners where id = new.partner_id;
  perform private.media_pubblici_controlla_associazione(
    'partner-vetrine', v_titolare, new.partner_id,
    array_remove(array[new.logo_path, new.copertina_path] || new.foto_paths, null),
    case when tg_op = 'UPDATE' and new.partner_id = old.partner_id
      then array_remove(array[old.logo_path, old.copertina_path] || old.foto_paths, null)
      else '{}' end);
  return new;
end;
$$;
create trigger media_pubblici_guard_partner before insert or update on private.partner_vetrine
  for each row execute function private.media_pubblici_guard_partner();

-- No database mutations to Storage metadata outside the Storage service.
-- Exclude referenced objects under the same lock used to admit associations.
create function public.media_pubblici_ingresso_scaduto(p_titolare uuid)
returns text[] language sql security definer set search_path = '' as $$
  select coalesce(array_agg(nome), '{}') from (
    select m.bucket || '/' || m.percorso as nome from private.media_pubblici_upload m
    where (p_titolare is null or m.titolare = p_titolare) and (
      m.stato = 'scaduto'
      or (m.stato in ('riservato', 'in_validazione', 'validato') and m.scadenza <= clock_timestamp())
      or (m.stato in ('pubblicato', 'rimozione') and exists (
        select 1 from storage.objects o
        where o.bucket_id = 'media-pubblici-ingresso' and o.name = m.bucket || '/' || m.percorso
      ))
    )
    order by m.scadenza limit 12
  ) come(nome);
$$;

create function public.media_pubblici_chiude_ingresso(p_percorsi text[])
returns void language sql security definer set search_path = '' as $$
  delete from private.media_pubblici_upload m
  where m.bucket || '/' || m.percorso = any(p_percorsi)
    and (m.stato = 'scaduto' or (m.stato in ('riservato', 'in_validazione', 'validato') and m.scadenza <= clock_timestamp()))
    and not exists (
      select 1 from storage.objects o
      where o.bucket_id = 'media-pubblici-ingresso' and o.name = m.bucket || '/' || m.percorso
    );
$$;

create function public.media_pubblici_prepara_rimozione(p_titolare uuid, p_bucket text, p_percorsi text[])
returns text[] language plpgsql security definer set search_path = '' as $$
declare
  v_percorso text;
  v_risultato text[] := '{}';
begin
  if cardinality(p_percorsi) > 12 then
    raise exception 'Troppe fotografie.' using errcode = '22023';
  end if;
  for v_percorso in
    select percorso from private.media_pubblici_upload
    where bucket = p_bucket and titolare = p_titolare and stato in ('pubblicato', 'rimozione')
      and (percorso = any(p_percorsi) or (p_percorsi is null and scadenza <= clock_timestamp()))
    order by percorso limit 12 for update skip locked
  loop
    if p_bucket = 'annunci' and exists (
      select 1 from public.listings l where l.seller_id = p_titolare
        and (v_percorso = any(l.immagini) or v_percorso = any(l.confezione_originale_foto))
    ) then continue; end if;
    if p_bucket = 'partner-vetrine' and exists (
      select 1 from private.partner_vetrine v join private.partners p on p.id = v.partner_id
      where p.titolare_id = p_titolare and
        (v_percorso in (v.logo_path, v.copertina_path) or v_percorso = any(v.foto_paths))
    ) then continue; end if;
    update private.media_pubblici_upload set stato = 'rimozione'
    where bucket = p_bucket and percorso = v_percorso;
    v_risultato := array_append(v_risultato, v_percorso);
  end loop;
  return v_risultato;
end;
$$;

create function public.media_pubblici_chiude_rimozione(p_bucket text, p_percorsi text[])
returns void language sql security definer set search_path = '' as $$
  delete from private.media_pubblici_upload m
  where m.bucket = p_bucket and m.percorso = any(p_percorsi) and m.stato = 'rimozione'
    and not exists (select 1 from storage.objects o where o.bucket_id = m.bucket and o.name = m.percorso);
$$;

revoke all on function private.media_pubblici_guard_storage(), private.media_pubblici_registra_versione(),
  private.media_pubblici_verifica_versione(),
  private.media_pubblici_controlla_associazione(text, uuid, uuid, text[], text[]),
  private.media_pubblici_guard_annuncio(), private.media_pubblici_guard_partner()
  from public, anon, authenticated, service_role;
revoke all on function public.media_pubblici_prenota(uuid, text, uuid, uuid, text),
  public.media_pubblici_inizia(uuid, text, text, boolean),
  public.media_pubblici_valida(text, text, integer), public.media_pubblici_esito(text, text),
  public.media_pubblici_ingresso_scaduto(uuid), public.media_pubblici_chiude_ingresso(text[]),
  public.media_pubblici_prepara_rimozione(uuid, text, text[]), public.media_pubblici_chiude_rimozione(text, text[])
  from public, anon, authenticated, service_role;
grant execute on function public.media_pubblici_prenota(uuid, text, uuid, uuid, text),
  public.media_pubblici_inizia(uuid, text, text, boolean),
  public.media_pubblici_valida(text, text, integer), public.media_pubblici_esito(text, text),
  public.media_pubblici_ingresso_scaduto(uuid), public.media_pubblici_chiude_ingresso(text[]),
  public.media_pubblici_prepara_rimozione(uuid, text, text[]), public.media_pubblici_chiude_rimozione(text, text[])
  to service_role;

commit;

