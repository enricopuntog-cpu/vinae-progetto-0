-- WI-018 FINAL: le ricezioni sono effimere. Solo la transizione atomica
-- a validato può impegnare risorse in Storage.
begin;

alter table private.media_pubblici_upload
  add column tentativi_rimozione smallint not null default 0 check (tentativi_rimozione between 0 and 3);
create index media_pubblici_upload_rimozione on private.media_pubblici_upload (titolare, recupero_dal)
  where stato = 'rimozione';
create index media_pubblici_upload_da_potare on private.media_pubblici_upload (scadenza, percorso)
  where stato in ('riservato', 'in_validazione', 'scaduto') and ingresso_byte = 0 and not uscita_incerta;

-- Il breaker si riapre quando un commit confermato o un'attestazione verificata
-- riporta gli impegni sotto soglia. Le vecchie capacità restano addebitate.
create function private.media_pubblici_uscita_sospesa(p_titolare uuid) returns boolean
language sql stable set search_path = '' as $$
  select count(*) >= 16 or count(*) filter (where titolare = p_titolare) >= 2
  from private.media_pubblici_upload where uscita_incerta or ingresso_byte > 0;
$$;
revoke all on function private.media_pubblici_uscita_sospesa(uuid) from public, anon, authenticated, service_role;

create or replace function public.media_pubblici_prenota(
  p_titolare uuid, p_bucket text, p_partner uuid, p_richiesta uuid, p_mime text, p_ricezione boolean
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
  if p_ricezione is distinct from false then
    raise exception 'Ingresso Storage dismesso. Aggiorna la pagina.' using errcode = '42501';
  end if;
  if p_titolare is null or p_richiesta is null or not exists (
    select 1 from public.profiles where id = p_titolare and stato_utente = 'attivo'
  ) then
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
  perform private.rate_limit_consume('media:ammissione', 'globale', 320, 60);
  perform private.rate_limit_consume('media:ammissione', p_titolare::text, 40, 60);
  v_ora := clock_timestamp();

  -- La scadenza libera subito gli slot. La potatura a lotti contiene le
  -- righe a riposo e salta quelle già bloccate da validazione o commit.
  delete from private.media_pubblici_upload m using (
    select bucket, percorso from private.media_pubblici_upload
    where stato in ('riservato', 'in_validazione', 'scaduto') and scadenza <= v_ora
      and ingresso_byte = 0 and not uscita_incerta
    order by scadenza, percorso limit 64 for update skip locked
  ) scadute where (m.bucket, m.percorso) = (scadute.bucket, scadute.percorso);
  update private.media_pubblici_upload m set stato = 'scaduto' from (
    select bucket, percorso from private.media_pubblici_upload
    where stato = 'validato' and uscita_incerta and scadenza <= v_ora
    order by scadenza, percorso limit 16 for update skip locked
  ) incerte where (m.bucket, m.percorso) = (incerte.bucket, incerte.percorso);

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

  if private.media_pubblici_uscita_sospesa(p_titolare) then
    return jsonb_build_object('stato', 'storage_sospeso');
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

  select count(*) filter (where addebita_destinazione) + count(*) filter (where ingresso_byte > 0),
         coalesce(sum(byte) filter (where addebita_destinazione), 0) + coalesce(sum(ingresso_byte), 0)
    into v_file, v_byte
  from (
    select byte, ingresso_byte, (uscita_incerta or stato in ('pubblicato', 'rimozione')
      or (stato <> 'scaduto' and scadenza > v_ora)) as addebita_destinazione
    from private.media_pubblici_upload where bucket = p_bucket and titolare = p_titolare
  ) impegni;
  if v_file + 1 > v_limite.max_file
     or v_byte + v_budget > v_limite.max_byte then
    return jsonb_build_object('stato', 'quota');
  end if;

  v_percorso := concat(p_titolare, '/', case when p_partner is not null then p_partner::text || '/' end,
                        gen_random_uuid(), '.', v_estensione);
  insert into private.media_pubblici_upload
    (bucket, titolare, richiesta, partner, percorso, mime, byte, scadenza, stato)
    values (p_bucket, p_titolare, p_richiesta, p_partner, v_percorso, p_mime,
            v_budget, v_ora + interval '25 seconds', 'riservato');
  return jsonb_build_object('stato', 'riservato', 'percorso', v_percorso);
end;
$$;

create or replace function public.media_pubblici_inizia(
  p_titolare uuid, p_bucket text, p_percorso text, p_usa_ingresso boolean
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_upload private.media_pubblici_upload%rowtype;
  v_ora timestamptz;
begin
  if p_usa_ingresso is distinct from false then
    raise exception 'Ingresso Storage dismesso. Aggiorna la pagina.' using errcode = '42501';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('vinea:media_pubblici:ammissione', 0));
  select * into v_upload from private.media_pubblici_upload
  where bucket = p_bucket and percorso = p_percorso and titolare = p_titolare for update;
  if not found then return jsonb_build_object('stato', 'scaduto'); end if;
  v_ora := clock_timestamp();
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
  if v_upload.ingresso_byte > 0 then return jsonb_build_object('stato', 'scaduto'); end if;
  update private.media_pubblici_upload set stato = 'in_validazione', scadenza = v_ora + interval '45 seconds'
  where bucket = p_bucket and percorso = p_percorso;
  return jsonb_build_object('stato', 'in_validazione', 'mime', v_upload.mime);
end;
$$;

create or replace function public.media_pubblici_valida(p_bucket text, p_percorso text, p_byte integer)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_riga private.media_pubblici_upload%rowtype;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('vinea:media_pubblici:ammissione', 0));
  select * into v_riga from private.media_pubblici_upload
   where bucket = p_bucket and percorso = p_percorso for update;
  if not found or v_riga.stato <> 'in_validazione' or v_riga.ingresso_byte > 0
     or v_riga.scadenza <= clock_timestamp() or not coalesce(p_byte between 1 and v_riga.byte, false)
     or private.media_pubblici_uscita_sospesa(v_riga.titolare) then
    return false;
  end if;
  update private.media_pubblici_upload set stato = 'validato', byte = p_byte, uscita_incerta = true
    where bucket = p_bucket and percorso = p_percorso;
  return true;
end;
$$;

-- Una conferma ritardata non riapre mai il percorso. Se Storage ha già
-- committato, il trigger ha registrato la versione nella stessa transazione.
create or replace function public.media_pubblici_esito(p_bucket text, p_percorso text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_riga private.media_pubblici_upload%rowtype;
begin
  select * into v_riga from private.media_pubblici_upload
    where bucket = p_bucket and percorso = p_percorso for update;
  if not found then return false; end if;
  if v_riga.stato = 'pubblicato' then return true; end if;
  if v_riga.stato in ('riservato', 'in_validazione', 'validato', 'scaduto') then
    if v_riga.ingresso_byte = 0 and not v_riga.uscita_incerta then
      delete from private.media_pubblici_upload where bucket = p_bucket and percorso = p_percorso;
    else
      update private.media_pubblici_upload set stato = 'scaduto'
        where bucket = p_bucket and percorso = p_percorso;
    end if;
  end if;
  return false;
end;
$$;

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

create or replace function public.media_pubblici_prepara_rimozione(p_titolare uuid, p_bucket text, p_percorsi text[])
returns text[] language plpgsql security definer set search_path = '' as $$
declare
  v_media record;
  v_percorso text;
  v_globali integer;
  v_titolare integer;
  v_risultato text[] := '{}';
begin
  if cardinality(p_percorsi) > 12 then
    raise exception 'Troppe fotografie.' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('vinea:media_pubblici:ammissione', 0));
  select count(*), count(*) filter (where titolare = p_titolare)
    into v_globali, v_titolare from private.media_pubblici_upload where stato = 'rimozione';
  for v_media in
    select percorso, stato from private.media_pubblici_upload
    where bucket = p_bucket and titolare = p_titolare and stato in ('pubblicato', 'rimozione')
      and (stato = 'pubblicato' or (tentativi_rimozione < 3 and recupero_dal <= clock_timestamp()))
      and (percorso = any(p_percorsi) or (p_percorsi is null and scadenza <= clock_timestamp()))
    order by (stato = 'rimozione') desc, percorso limit 12 for update skip locked
  loop
    v_percorso := v_media.percorso;
    if v_media.stato = 'pubblicato' and (v_globali >= 64 or v_titolare >= 12) then
      continue;
    end if;
    if p_bucket = 'annunci' and exists (
      select 1 from public.listings l where l.seller_id = p_titolare
        and (v_percorso = any(l.immagini) or v_percorso = any(l.confezione_originale_foto))
    ) then continue; end if;
    if p_bucket = 'partner-vetrine' and exists (
      select 1 from private.partner_vetrine v join private.partners p on p.id = v.partner_id
      where p.titolare_id = p_titolare and
        (v_percorso in (v.logo_path, v.copertina_path) or v_percorso = any(v.foto_paths))
    ) then continue; end if;
    if v_media.stato = 'pubblicato' then
      v_globali := v_globali + 1;
      v_titolare := v_titolare + 1;
    end if;
    update private.media_pubblici_upload set stato = 'rimozione',
      recupero_dal = clock_timestamp() + interval '1 minute',
      tentativi_rimozione = tentativi_rimozione + 1
    where bucket = p_bucket and percorso = v_percorso;
    v_risultato := array_append(v_risultato, v_percorso);
  end loop;
  return v_risultato;
end;
$$;

-- Le porte del vecchio ingresso restano utilizzabili soltanto dal proprietario
-- DB per riconciliare eventuali copie storiche, senza aprire nuove scritture.
revoke execute on function public.media_pubblici_recupera_ingressi(uuid, uuid, text),
  public.media_pubblici_chiude_ingresso(uuid, text[]) from service_role;

create function public.media_pubblici_rimozione_pendente(p_titolare uuid, p_bucket text, p_percorsi text[])
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from private.media_pubblici_upload
    where bucket = p_bucket and titolare = p_titolare and percorso = any(p_percorsi)
      and stato in ('pubblicato', 'rimozione')
  );
$$;
revoke all on function public.media_pubblici_rimozione_pendente(uuid, text, text[])
  from public, anon, authenticated, service_role;
grant execute on function public.media_pubblici_rimozione_pendente(uuid, text, text[]) to service_role;

-- Inventario a sola lettura per il runbook. Nessun identificatore o percorso.
create view private.media_pubblici_impegni with (security_invoker = true) as
select bucket,
  count(*) filter (where uscita_incerta) as uscite_incerte,
  count(*) filter (where ingresso_byte > 0) as ingressi_storici,
  count(*) filter (where stato = 'rimozione') as rimozioni_pendenti,
  count(*) filter (where stato = 'rimozione' and tentativi_rimozione = 3) as rimozioni_esaurite,
  coalesce(sum(byte) filter (where uscita_incerta or stato = 'rimozione'), 0)
    + coalesce(sum(ingresso_byte), 0) as byte_impegnati
from private.media_pubblici_upload
group by bucket;
revoke all on private.media_pubblici_impegni from public, anon, authenticated, service_role;

commit;
