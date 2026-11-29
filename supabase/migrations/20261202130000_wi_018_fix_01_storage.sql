-- WI-018 FIX-01: conservare gli impegni fisici fino alla riconciliazione.
begin;

alter table private.media_pubblici_upload
  add column ingresso_byte integer not null default 0 check (ingresso_byte >= 0),
  add column ingresso_versione text,
  add column uscita_incerta boolean not null default false,
  add column recupero_id uuid,
  add column recupero_dal timestamptz not null default '-infinity';

-- Le riserve precedenti potevano già avere una firma o un upload in corso.
-- La migrazione in produzione parte con la tabella vuota.
update private.media_pubblici_upload m
   set ingresso_byte = b.file_size_limit::integer,
       ingresso_versione = (
         select o.version from storage.objects o
         where o.bucket_id = b.id and o.name = m.bucket || '/' || m.percorso
       ),
       uscita_incerta = m.stato in ('validato', 'scaduto')
  from storage.buckets b
 where b.id = 'media-pubblici-ingresso';

create index media_pubblici_impegni_incerti on private.media_pubblici_upload (titolare, recupero_dal)
 where ingresso_byte > 0 or uscita_incerta;

-- La fotografia privata può impegnare fino al massimo del bucket di ingresso
-- mentre Storage riceve i byte. Solo a commit si conosce l'esito del controllo MIME/size.
create function public.media_pubblici_prenota(
  p_titolare uuid, p_bucket text, p_partner uuid, p_richiesta uuid, p_mime text, p_ricezione boolean
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_upload private.media_pubblici_upload%rowtype;
  v_limite private.media_pubblici_limiti%rowtype;
  v_file integer;
  v_byte bigint;
  v_budget integer;
  v_ingresso integer := 0;
  v_estensione text;
  v_ora timestamptz;
  v_percorso text;
begin
  if p_titolare is null or p_richiesta is null or p_ricezione is null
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
  if p_ricezione then
    select file_size_limit::integer into strict v_ingresso
    from storage.buckets where id = 'media-pubblici-ingresso';
  end if;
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
    where titolare = p_titolare and (ingresso_byte > 0 or uscita_incerta
      or (stato in ('riservato', 'in_validazione', 'validato') and scadenza > v_ora))
  ) >= 2 or (
    select count(*) from private.media_pubblici_upload
    where (ingresso_byte > 0 or uscita_incerta
      or (stato in ('riservato', 'in_validazione', 'validato') and scadenza > v_ora))
  ) >= 64 then
    return jsonb_build_object('stato', 'occupato');
  end if;

  select count(*) filter (where addebita_destinazione) + count(*) filter (where ingresso_byte > 0),
         coalesce(sum(byte) filter (where addebita_destinazione), 0) + coalesce(sum(ingresso_byte), 0)
    into v_file, v_byte
  from (
    select byte, ingresso_byte, (uscita_incerta or stato in ('pubblicato', 'rimozione')
      or (stato <> 'scaduto' and scadenza > v_ora)) as addebita_destinazione
    from private.media_pubblici_upload where bucket = p_bucket and titolare = p_titolare
  ) impegni;
  if v_file + 1 + (v_ingresso > 0)::integer > v_limite.max_file
     or v_byte + v_budget + v_ingresso > v_limite.max_byte then
    return jsonb_build_object('stato', 'quota');
  end if;

  v_percorso := concat(p_titolare, '/', case when p_partner is not null then p_partner::text || '/' end,
                        gen_random_uuid(), '.', v_estensione);
  insert into private.media_pubblici_upload
    (bucket, titolare, richiesta, partner, percorso, mime, byte, scadenza, stato, ingresso_byte)
    values (p_bucket, p_titolare, p_richiesta, p_partner, v_percorso, p_mime,
            v_budget, v_ora + interval '5 minutes', 'riservato', v_ingresso);
  return jsonb_build_object('stato', 'riservato', 'percorso', v_percorso);
end;
$$;

-- La firma precedente era usata anche per il riuso da Cantina, che non
-- trasferisce un secondo file nel bucket di ingresso.
create or replace function public.media_pubblici_prenota(
  p_titolare uuid, p_bucket text, p_partner uuid, p_richiesta uuid, p_mime text
) returns jsonb language sql security definer set search_path = '' as $$
  select public.media_pubblici_prenota(p_titolare, p_bucket, p_partner, p_richiesta, p_mime, false);
$$;

create or replace function public.media_pubblici_inizia(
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
  if p_usa_ingresso is distinct from (v_upload.ingresso_byte > 0) or (p_usa_ingresso and not exists (
    select 1 from storage.objects
    where bucket_id = 'media-pubblici-ingresso' and name = p_bucket || '/' || p_percorso
      and version = v_upload.ingresso_versione
  )) then
    return jsonb_build_object('stato', 'manca_file');
  end if;
  update private.media_pubblici_upload set stato = 'in_validazione', scadenza = v_ora + interval '90 seconds'
  where bucket = p_bucket and percorso = p_percorso;
  return jsonb_build_object('stato', 'in_validazione', 'mime', v_upload.mime);
end;
$$;

create or replace function public.media_pubblici_valida(p_bucket text, p_percorso text, p_byte integer)
returns boolean language sql security definer set search_path = '' as $$
  with aggiornato as (
    update private.media_pubblici_upload set stato = 'validato', byte = p_byte, uscita_incerta = true
    where bucket = p_bucket and percorso = p_percorso and stato = 'in_validazione'
      and scadenza > clock_timestamp() and p_byte between 1 and byte
    returning 1
  )
  select exists (select 1 from aggiornato);
$$;

-- Il profilo deve esistere. FOR SHARE confligge anche con UPDATE di colonne
-- non chiave. NOWAIT evita inversioni con lock di moderazione/titolarità e
-- fa fallire chiuso se la decisione autorevole è ancora in corso.
create function private.media_pubblici_autorizza_commit(p_titolare uuid, p_partner uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_partner is not null then
    perform 1 from private.partners
     where id = p_partner and titolare_id = p_titolare
       and stato in ('invitato', 'in_verifica', 'attivo')
     for share nowait;
    if not found then
      raise exception 'Pubblicazione Partner non autorizzata.' using errcode = '42501';
    end if;
  end if;
  perform 1 from public.profiles
   where id = p_titolare and stato_utente = 'attivo'
   for share nowait;
  if not found then
    raise exception 'Pubblicazione non autorizzata.' using errcode = '42501';
  end if;
end;
$$;

create or replace function private.media_pubblici_guard_storage() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_upload private.media_pubblici_upload%rowtype;
begin
  if tg_op = 'INSERT' then
    if new.bucket_id = 'media-pubblici-ingresso' then
      select * into v_upload from private.media_pubblici_upload
      where bucket = split_part(new.name, '/', 1)
        and percorso = substr(new.name, strpos(new.name, '/') + 1) for update;
      -- Storage checks permissions in a rolled-back transaction with version '1'.
      if not found or v_upload.ingresso_byte = 0 or v_upload.ingresso_versione is not null
         or v_upload.stato <> 'riservato' or v_upload.scadenza <= clock_timestamp()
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
    perform private.media_pubblici_autorizza_commit(v_upload.titolare, v_upload.partner);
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

create function private.media_pubblici_registra_ingresso() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update private.media_pubblici_upload
     set ingresso_versione = new.version
   where bucket = split_part(new.name, '/', 1)
     and percorso = substr(new.name, strpos(new.name, '/') + 1)
     and ingresso_byte > 0 and ingresso_versione is null;
  if not found then
    raise exception 'Ingresso già sigillato.' using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger media_pubblici_registra_ingresso
  after insert on storage.objects for each row
  when (new.bucket_id = 'media-pubblici-ingresso' and new.version <> '1')
  execute function private.media_pubblici_registra_ingresso();

create or replace function private.media_pubblici_registra_versione() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update private.media_pubblici_upload
  set stato = 'pubblicato', oggetto = new.id, versione = new.version, uscita_incerta = false,
      scadenza = clock_timestamp() + interval '24 hours'
  where bucket = new.bucket_id and percorso = new.name and stato = 'validato';
  if not found then
    raise exception 'Validazione mancante.' using errcode = '42501';
  end if;
  return new;
end;
$$;

-- Claim con lock breve, senza operazioni Storage nella transazione. La
-- transizione a scaduto chiude definitivamente la capacità prima della
-- cancellazione. Il token di recupero cambia a ogni nuovo claim.
create function public.media_pubblici_recupera_ingressi(
  p_recupero uuid, p_titolare uuid, p_ingresso text
) returns text[] language plpgsql security definer set search_path = '' as $$
declare
  v_riga private.media_pubblici_upload%rowtype;
  v_nomi text[] := '{}';
  v_ora timestamptz := clock_timestamp();
begin
  if p_recupero is null then
    raise exception 'Identità del recupero mancante.' using errcode = '22023';
  end if;
  for v_riga in
    select m.* from private.media_pubblici_upload m
     where (p_titolare is null or m.titolare = p_titolare)
       and (p_ingresso is null or m.bucket || '/' || m.percorso = p_ingresso)
       and m.recupero_dal <= v_ora
       and (m.stato = 'scaduto'
         or (m.stato in ('riservato', 'in_validazione', 'validato') and m.scadenza <= v_ora)
         or (m.stato in ('pubblicato', 'rimozione') and m.ingresso_byte > 0))
     order by m.recupero_dal, m.scadenza, m.percorso
     limit 12 for update skip locked
  loop
    if v_riga.ingresso_byte = 0 and not v_riga.uscita_incerta
       and v_riga.stato not in ('pubblicato', 'rimozione') then
      delete from private.media_pubblici_upload
       where bucket = v_riga.bucket and percorso = v_riga.percorso;
      continue;
    end if;

    update private.media_pubblici_upload
       set stato = case when stato in ('pubblicato', 'rimozione') then stato else 'scaduto' end,
           recupero_id = p_recupero, recupero_dal = v_ora + interval '1 minute'
     where bucket = v_riga.bucket and percorso = v_riga.percorso;
    if v_riga.ingresso_byte > 0 and v_riga.ingresso_versione is not null then
      v_nomi := array_append(v_nomi, v_riga.bucket || '/' || v_riga.percorso);
    end if;
  end loop;
  return v_nomi;
end;
$$;

-- Solo un esito positivo del DELETE singolo per la versione registrata può
-- liberare automaticamente l'ingresso. Una risposta persa/404 richiede
-- riconciliazione, anche se il record non è più visibile al piano dati.
create function public.media_pubblici_chiude_ingresso(p_recupero uuid, p_rimossi text[])
returns void language plpgsql security definer set search_path = '' as $$
begin
  update private.media_pubblici_upload m
     set ingresso_byte = 0, recupero_id = null
   where m.recupero_id = p_recupero and m.ingresso_byte > 0 and m.ingresso_versione is not null
     and m.stato in ('scaduto', 'pubblicato', 'rimozione')
     and m.bucket || '/' || m.percorso = any(p_rimossi)
     and cardinality(p_rimossi) <= 12
     and not exists (
       select 1 from storage.objects o
        where o.bucket_id = 'media-pubblici-ingresso' and o.name = m.bucket || '/' || m.percorso
     );

  delete from private.media_pubblici_upload m
   where m.stato = 'scaduto' and m.ingresso_byte = 0 and not m.uscita_incerta
     and m.bucket || '/' || m.percorso = any(p_rimossi) and cardinality(p_rimossi) <= 12;
end;
$$;

-- Il chiamante passa soltanto percorsi con risposta positiva al DELETE.
-- La chiusura della copia pubblica conserva l'eventuale addebito dell'ingresso.
create or replace function public.media_pubblici_chiude_rimozione(p_bucket text, p_percorsi text[])
returns void language plpgsql security definer set search_path = '' as $$
begin
  update private.media_pubblici_upload m
     set stato = 'scaduto', oggetto = null, versione = null
   where m.bucket = p_bucket and m.percorso = any(p_percorsi) and m.stato = 'rimozione'
     and cardinality(p_percorsi) <= 12
     and not exists (select 1 from storage.objects o where o.bucket_id = m.bucket and o.name = m.percorso);

  delete from private.media_pubblici_upload m
   where m.bucket = p_bucket and m.percorso = any(p_percorsi) and m.stato = 'scaduto'
     and cardinality(p_percorsi) <= 12 and m.ingresso_byte = 0 and not m.uscita_incerta;
end;
$$;

-- Solo il proprietario DB può registrare un'evidenza esterna di assenza
-- fisica e di chiusura dei trasferimenti in volo, per una singola copia.
create function private.media_pubblici_attesta_rimozione(
  p_bucket text, p_percorso text, p_ingresso boolean, p_evidenza text
) returns boolean language plpgsql set search_path = '' as $$
declare
  v_riga private.media_pubblici_upload%rowtype;
begin
  if p_evidenza is null or p_evidenza !~ '^[A-Za-z0-9._:-]{1,128}$' or p_ingresso is null then
    raise exception 'Riferimento alla verifica Storage richiesto.' using errcode = '22023';
  end if;
  select * into v_riga from private.media_pubblici_upload
   where bucket = p_bucket and percorso = p_percorso for update;
  if not found then return false; end if;

  if p_ingresso then
    if v_riga.ingresso_byte = 0 or v_riga.stato not in ('scaduto', 'pubblicato', 'rimozione')
       or exists (select 1 from storage.objects
          where bucket_id = 'media-pubblici-ingresso' and name = p_bucket || '/' || p_percorso) then
      return false;
    end if;
    update private.media_pubblici_upload set ingresso_byte = 0, recupero_id = null
     where bucket = p_bucket and percorso = p_percorso;
  else
    if not (v_riga.stato = 'rimozione' or (v_riga.stato = 'scaduto' and v_riga.uscita_incerta))
       or exists (select 1 from storage.objects where bucket_id = p_bucket and name = p_percorso) then
      return false;
    end if;
    update private.media_pubblici_upload
       set stato = 'scaduto', oggetto = null, versione = null, uscita_incerta = false
     where bucket = p_bucket and percorso = p_percorso;
  end if;

  delete from private.media_pubblici_upload m
   where m.bucket = p_bucket and m.percorso = p_percorso and m.stato = 'scaduto'
     and m.ingresso_byte = 0 and not m.uscita_incerta;
  raise log 'media_pubblici: riconciliazione Storage bucket=% richiesta=% ingresso=% evidenza=%',
    p_bucket, v_riga.richiesta, p_ingresso, p_evidenza;
  return true;
end;
$$;

revoke execute on function public.media_pubblici_ingresso_scaduto(uuid),
  public.media_pubblici_chiude_ingresso(text[]) from public, anon, authenticated, service_role;
revoke all on function private.media_pubblici_autorizza_commit(uuid, uuid),
  private.media_pubblici_registra_ingresso(),
  private.media_pubblici_attesta_rimozione(text, text, boolean, text)
  from public, anon, authenticated, service_role;
revoke all on function public.media_pubblici_prenota(uuid, text, uuid, uuid, text, boolean),
  public.media_pubblici_recupera_ingressi(uuid, uuid, text),
  public.media_pubblici_chiude_ingresso(uuid, text[])
  from public, anon, authenticated, service_role;
grant execute on function public.media_pubblici_prenota(uuid, text, uuid, uuid, text, boolean),
  public.media_pubblici_recupera_ingressi(uuid, uuid, text),
  public.media_pubblici_chiude_ingresso(uuid, text[]) to service_role;

commit;
