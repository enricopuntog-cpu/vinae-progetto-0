-- WI-018 chiusura: due difetti del candidato FINAL, riprodotti prima della
-- correzione (griglie wi018_ricezione_server.sql e wi018_concorrenza.sh).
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

commit;
