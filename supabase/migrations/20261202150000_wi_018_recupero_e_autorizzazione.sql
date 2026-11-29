-- WI-018 chiusura: difetti del candidato FINAL trovati prima del rilascio e
-- riprodotti prima della correzione (griglie wi018_ricezione_server.sql e
-- wi018_concorrenza.sh).
begin;

create function private.media_pubblici_associato(p_bucket text, p_titolare uuid, p_percorso text)
returns boolean language sql stable set search_path = '' as $$
  select case p_bucket
    when 'annunci' then exists (
      select 1 from public.listings l where l.seller_id = p_titolare
        and (p_percorso = any(l.immagini) or p_percorso = any(l.confezione_originale_foto)))
    when 'partner-vetrine' then exists (
      select 1 from private.partner_vetrine v join private.partners p on p.id = v.partner_id
      where p.titolare_id = p_titolare
        and (p_percorso in (v.logo_path, v.copertina_path) or p_percorso = any(v.foto_paths)))
    else true
  end;
$$;
revoke all on function private.media_pubblici_associato(text, uuid, text)
  from public, anon, authenticated, service_role;

-- 1. Il lotto di 12 si applicava prima di scartare i media associati, che
-- restano 'pubblicato' con scadenza passata: dodici di essi in testa
-- all'ordinamento impedivano per sempre il recupero delle copie abbandonate.
-- Il filtro nel WHERE sceglie i candidati. Il secondo controllo nel ciclo
-- resta necessario: gira dopo il lock, con uno snapshot nuovo, e impedisce di
-- rimuovere un media associato mentre la scansione era in corso.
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
  -- La rimozione esplicita non passa dalla prenotazione, quindi ha un proprio
  -- tetto per titolare. Il recupero opportunistico (percorsi nulli) accompagna
  -- un caricamento, già contato da media_pubblici_prenota.
  if p_percorsi is not null then
    perform private.rate_limit_consume('media:rimozione', p_titolare::text, 60, 60);
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('vinea:media_pubblici:ammissione', 0));
  select count(*), count(*) filter (where titolare = p_titolare)
    into v_globali, v_titolare from private.media_pubblici_upload where stato = 'rimozione';
  for v_media in
    select m.percorso, m.stato from private.media_pubblici_upload m
    where m.bucket = p_bucket and m.titolare = p_titolare and m.stato in ('pubblicato', 'rimozione')
      and (m.stato = 'pubblicato' or (m.tentativi_rimozione < 3 and m.recupero_dal <= clock_timestamp()))
      and (m.percorso = any(p_percorsi) or (p_percorsi is null and m.scadenza <= clock_timestamp()))
      and not private.media_pubblici_associato(p_bucket, p_titolare, m.percorso)
    order by (m.stato = 'rimozione') desc, m.percorso limit 12 for update skip locked
  loop
    v_percorso := v_media.percorso;
    if v_media.stato = 'pubblicato' and (v_globali >= 64 or v_titolare >= 12) then
      continue;
    end if;
    if private.media_pubblici_associato(p_bucket, p_titolare, v_percorso) then continue; end if;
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

-- 2. Con NOWAIT qualunque UPDATE in corso sulla riga, anche il salvataggio del
-- proprio profilo, respingeva il commit e lasciava un impegno incerto che solo
-- l'operatore chiude: due collisioni fermavano un titolare, sedici tutti gli
-- upload. L'attesa è limitata. In READ COMMITTED, dopo l'attesa PostgreSQL
-- rilegge la riga confermata: una sospensione o una revoca conclusa nel
-- frattempo respinge comunque la pubblicazione, e oltre il limite l'errore
-- resta 55P03, quindi chiuso.
create or replace function private.media_pubblici_autorizza_commit(p_titolare uuid, p_partner uuid)
returns void language plpgsql security definer set search_path = '' set lock_timeout = '2s' as $$
begin
  if p_partner is not null then
    perform 1 from private.partners
     where id = p_partner and titolare_id = p_titolare
       and stato in ('invitato', 'in_verifica', 'attivo')
     for share;
    if not found then
      raise exception 'Pubblicazione Partner non autorizzata.' using errcode = '42501';
    end if;
  end if;
  perform 1 from public.profiles
   where id = p_titolare and stato_utente = 'attivo'
   for share;
  if not found then
    raise exception 'Pubblicazione non autorizzata.' using errcode = '42501';
  end if;
end;
$$;

-- 3. Dato che l'autorizzazione può attendere, la scadenza del lease si
-- ricontrolla dopo di essa. La riga del manifest è già bloccata dalla guardia,
-- quindi il valore letto all'ingresso è ancora quello autorevole.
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

-- 4. Il salvataggio della vetrina è un upsert: PostgreSQL esegue il trigger
-- BEFORE INSERT anche quando la riga esiste, e senza i percorsi precedenti una
-- vetrina con media storici non si poteva più salvare. In INSERT i precedenti
-- si leggono, bloccandola, dalla riga già presente per quel Partner.
create or replace function private.media_pubblici_guard_partner() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_titolare uuid;
  v_precedenti text[] := '{}';
begin
  select titolare_id into v_titolare from private.partners where id = new.partner_id;
  if tg_op = 'UPDATE' then
    if new.partner_id = old.partner_id then
      v_precedenti := array_remove(array[old.logo_path, old.copertina_path] || old.foto_paths, null);
    end if;
  else
    select array_remove(array[v.logo_path, v.copertina_path] || v.foto_paths, null) into v_precedenti
    from private.partner_vetrine v where v.partner_id = new.partner_id for update;
  end if;
  perform private.media_pubblici_controlla_associazione(
    'partner-vetrine', v_titolare, new.partner_id,
    array_remove(array[new.logo_path, new.copertina_path] || new.foto_paths, null),
    coalesce(v_precedenti, '{}'));
  return new;
end;
$$;

-- 5. L'hook PostgREST conta le scritture per utente o, senza utente, per
-- indirizzo. Il server dell'app chiama le porte dei media con la chiave di
-- servizio: tutti gli utenti condividevano così 60 richieste al minuto per
-- porta, e bastavano due account a fermare i caricamenti di tutti. Quelle porte
-- hanno limiti propri per titolare e globali. L'esenzione si basa sul ruolo del
-- JWT già verificato da PostgREST, mai su un'intestazione, e vale per le sole
-- porte dei media: il resto del corpo è quello di WI-016F.
create or replace function private.vinea_check_request()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_method text := current_setting('request.method', true);
  v_path text := current_setting('request.path', true);
  v_uid uuid := auth.uid();
  v_subject text;
  v_limit integer;
begin
  if v_method is null or v_method in ('GET', 'HEAD', 'OPTIONS') then
    return;
  end if;

  -- Una RPC `stable`/`immutable` chiamata in POST gira in transazione di sola
  -- lettura: e' una lettura per costruzione, e le letture non si contano. Senza
  -- questa uscita la insert qui sotto solleva 25006 e PostgREST risponde 405.
  if current_setting('transaction_read_only', true) = 'on' then
    return;
  end if;

  -- WI-018: porte dei media chiamate dal server dell'app.
  if v_path like '/rpc/media\_pubblici\_%'
     and nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role' = 'service_role' then
    return;
  end if;

  -- WI-016: `vini_cerca` ha la protezione dentro la funzione (vale anche se chiamata da un'altra porta API).
  if v_path = '/rpc/vini_cerca' then
    return;
  end if;
  -- WI-016: a proiezione spenta la ricerca canonica non espone nulla e non consuma nulla.
  if v_path = '/rpc/vini_canonici_cerca'
     and coalesce((select s.enabled from catalog.public_projection_settings s), false) then
    perform private.lettura_consenti('ricerca_canonica');
  end if;

  -- WI-016: l'anonimo è l'indirizzo attestato dalla rete, mai `x-forwarded-for` (scritto dal client).
  v_subject := case
    when v_uid is not null then 'user:' || v_uid::text
    else 'ip:' || coalesce(private.origine_richiesta(), 'unknown')
  end;
  v_limit := case when coalesce(v_path, '') like '/rpc/%' then 60 else 120 end;

  perform private.rate_limit_consume(
    'postgrest:' || coalesce(v_path, 'unknown'),
    v_subject,
    v_limit,
    60
  );
end;
$$;

notify pgrst, 'reload schema';
commit;
