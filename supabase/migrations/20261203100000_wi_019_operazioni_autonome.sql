-- WI-019 — operazioni autonome. Nessun sistema parallelo: estende scheduler, Sentinel, heartbeat e coda del
-- Company Brain e le porte dei media di WI-018. Nasce tutto spento: nessun lavoro, agente o fonte viene acceso,
-- pg_cron non viene installato e nessun periodo di conservazione cambia.
begin;

-- ---------------------------------------------------------------------------------------------
-- A. Recupero Storage senza traffico. Il recupero di WI-018 parte solo quando lo stesso titolare carica di nuovo.
-- Qui si elencano i soli titolari con copie recuperabili: la rimozione resta quella di
-- media_pubblici_prepara_rimozione + DELETE dell'API di Storage, eseguita dal server. Nessun SQL tocca Storage.
-- ---------------------------------------------------------------------------------------------
create function public.media_pubblici_da_recuperare(p_limite integer default 20)
returns table (titolare uuid, bucket text) language sql stable security definer set search_path = '' as $$
  with impegni as (
    select r.titolare, count(*) as aperte from private.media_pubblici_upload r where r.stato = 'rimozione' group by r.titolare
  )
  select m.titolare, m.bucket from private.media_pubblici_upload m
  left join impegni i on i.titolare = m.titolare
  -- Una copia pubblicata entra in elenco solo se media_pubblici_prepara_rimozione può prenderla: ai suoi tetti
  -- (64 rimozioni aperte in tutto, 12 per titolare) occuperebbe il lotto senza muovere nulla e risulterebbe riuscita.
  where ((m.stato = 'pubblicato' and m.scadenza <= now() and coalesce(i.aperte, 0) < 12
          and (select coalesce(sum(t.aperte), 0) from impegni t) < 64)
      or (m.stato = 'rimozione' and m.tentativi_rimozione < 3 and m.recupero_dal <= now()))
    and not private.media_pubblici_associato(m.bucket, m.titolare, m.percorso)
  group by m.titolare, m.bucket
  order by bool_or(m.stato = 'rimozione') desc, min(m.scadenza), m.titolare, m.bucket
  limit least(greatest(coalesce(p_limite, 20), 1), 50);
$$;
revoke all on function public.media_pubblici_da_recuperare(integer) from public, anon, authenticated, service_role;
grant execute on function public.media_pubblici_da_recuperare(integer) to service_role;

-- ---------------------------------------------------------------------------------------------
-- B. Temporanei a lotti. Le scadenze sono quelle già in vigore (porte e segnalazioni AI: 48 ore; prenotazioni media
-- mai arrivate a Storage: la loro scadenza). Nessuna riga con un impegno incerto viene toccata.
-- ---------------------------------------------------------------------------------------------
-- Più lotti nello stesso giro, fino a un tetto: un arretrato non allunga la vita delle righe oltre le scadenze.
create function brain.pulizia_temporanei(p_lotto integer default 2000, p_giri integer default 10)
returns jsonb language plpgsql set search_path = '' as $$
declare
  v_lotto integer := least(greatest(coalesce(p_lotto, 2000), 1), 10000);
  v_giri integer := least(greatest(coalesce(p_giri, 10), 1), 20);
  v_prima timestamptz := clock_timestamp() - interval '48 hours';
  v_n integer;
  v_pieno boolean;
  v_porte integer := 0;
  v_segnali integer := 0;
  v_media integer := 0;
begin
  for i in 1..v_giri loop
    delete from private.ai_porte p where p.id in (
      select x.id from private.ai_porte x where x.aperta_il < v_prima limit v_lotto for update skip locked);
    get diagnostics v_n = row_count;
    v_porte := v_porte + v_n;
    v_pieno := v_n = v_lotto;
    delete from private.ai_segnalazioni s where s.id in (
      select x.id from private.ai_segnalazioni x where x.registrata_il < v_prima limit v_lotto for update skip locked);
    get diagnostics v_n = row_count;
    v_segnali := v_segnali + v_n;
    v_pieno := v_pieno or v_n = v_lotto;
    delete from private.media_pubblici_upload m using (
      select x.bucket, x.percorso from private.media_pubblici_upload x
      where x.stato in ('riservato', 'in_validazione', 'scaduto') and x.scadenza <= clock_timestamp()
        and x.ingresso_byte = 0 and not x.uscita_incerta
      limit v_lotto for update skip locked
    ) scadute where (m.bucket, m.percorso) = (scadute.bucket, scadute.percorso);
    get diagnostics v_n = row_count;
    v_media := v_media + v_n;
    v_pieno := v_pieno or v_n = v_lotto;
    exit when not v_pieno;
  end loop;
  return jsonb_build_object('porte_ai_rimosse', v_porte, 'segnali_ai_rimossi', v_segnali,
    'prenotazioni_media_rimosse', v_media, 'lotto', v_lotto);
end;
$$;
revoke all on function brain.pulizia_temporanei(integer, integer) from public, anon, authenticated, service_role;

-- Il lavoro «lease_scaduti» usa la pulizia a lotti. Gli altri rami restano quelli in vigore.
create or replace function brain.run_job(p_job text, p_actor text)
returns jsonb language plpgsql set search_path to '' as $$
begin
  case p_job
    when 'sentinel' then
      return brain.sentinel_run(p_actor);
    when 'lease_scaduti' then
      return jsonb_build_object('liberati', brain.reap_expired_leases(), 'bloccati_chiusi', brain.cancel_blocked_tasks())
        || brain.pulizia_temporanei(2000);
    when 'attivita_ferme' then
      return brain.check_stale_work();
    when 'lavoro_catalogo' then
      return jsonb_build_object('chiusi', brain.close_obsolete_catalog_tasks(p_actor),
                                'accodati', brain.enqueue_catalog_work(200, p_actor));
    when 'proposte_dagli_annunci' then
      return catalog.harvest_listings(200, p_actor);
    when 'qualita_catalogo' then
      return jsonb_build_object('accodati', brain.enqueue_quality_scan(p_actor));
    when 'proposte_in_sospeso' then
      return catalog.process_contribution_intents(100, p_actor);
    when 'monitor_mercato' then
      return brain.market_scan(p_actor);
    else
      raise exception 'brain: lavoro sconosciuto' using errcode = '22023';
  end case;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- C. Sentinel: impegni Storage e battito dei worker. I 28 controlli esistenti restano intatti.
-- ---------------------------------------------------------------------------------------------
alter function brain.sentinel_checks() rename to sentinel_checks_base;

create function brain.sentinel_checks()
returns table (code text, source text, category text, severity text, titolo text, query text, azione text)
language sql immutable set search_path = '' as $funzione$
  select * from brain.sentinel_checks_base()
  union all
  select * from (values
    ('media_caricamenti_sospesi', 'private.media_pubblici_upload', 'operativo', 'P1',
     'Caricamenti di foto pubbliche sospesi per tutti',
     'select case when count(*) >= 16 then count(*) else 0 end from private.media_pubblici_upload where uscita_incerta or ingresso_byte > 0',
     'Leggere private.media_pubblici_impegni e attestare solo con la prova del fornitore (docs/COMPANY_BRAIN.md §10).'),
    ('media_scritture_incerte', 'private.media_pubblici_upload', 'operativo', 'P2',
     'Scritture di foto con esito incerto da riconciliare',
     'select count(*) from private.media_pubblici_upload where (uscita_incerta and (stato = ''scaduto'' or (stato = ''validato'' and scadenza <= now()))) or ingresso_byte > 0',
     'Verificare nello Storage che i byte siano assenti, poi private.media_pubblici_attesta_rimozione con il riferimento.'),
    ('media_rimozioni_esaurite', 'private.media_pubblici_upload', 'operativo', 'P2',
     'Rimozioni di foto senza conferma dopo tre tentativi',
     'select count(*) from private.media_pubblici_upload where stato = ''rimozione'' and tentativi_rimozione = 3',
     'Verificare l''oggetto nello Storage e attestare la rimozione: a 64 impegni il recupero si ferma per tutti.'),
    ('media_recupero_arretrato', 'private.media_pubblici_upload', 'operativo', 'P2',
     'Foto non associate da oltre 48 ore non ancora recuperate',
     'select count(*) from private.media_pubblici_upload m where m.stato = ''pubblicato'' and m.scadenza < now() - interval ''48 hours'' and not private.media_pubblici_associato(m.bucket, m.titolare, m.percorso)',
     'Eseguire la manutenzione dei media (tools/company-brain/manutenzione-media.mjs) dall''esecutore autorizzato.'),
    ('agente_senza_battito', 'brain.agents', 'operativo', 'P2',
     'Agenti accesi che non chiedono lavoro da oltre un''ora',
     'select count(*) from brain.agents a where a.enabled and not brain.is_suspended(''agente'', a.agent_key) and coalesce(a.last_poll_at, ''-infinity''::timestamptz) < now() - interval ''60 minutes''',
     'Controllare l''ospite dell''esecutore: un agente acceso senza battito non sta lavorando, anche a coda vuota.')
  ) aggiunti(code, source, category, severity, titolo, query, azione);
$funzione$;
revoke all on function brain.sentinel_checks() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- D. Heartbeat per l'osservatore indipendente: oltre a scheduler e Sentinel, il battito dei worker e l'ultima
-- esecuzione COMPLETA di Sentinel (una parziale non conta come controllo riuscito). Soli numeri.
-- ---------------------------------------------------------------------------------------------
create or replace function brain.heartbeat_minimo()
returns jsonb language sql stable security definer set search_path to '' as $$
  select jsonb_build_object(
    'minuti_dall_ultimo_giro', (select floor(extract(epoch from now() - s.last_tick_at) / 60)::integer from brain.scheduler_state s),
    'minuti_dall_ultimo_giro_pianificato',
      (select floor(extract(epoch from now() - s.last_scheduled_tick_at) / 60)::integer from brain.scheduler_state s),
    'minuti_dall_ultima_sentinel', floor(extract(epoch from now() - r.finished_at) / 60)::integer,
    'sentinel_non_eseguiti', r.checks_failed,
    'minuti_dall_ultima_sentinel_completa',
      (select floor(extract(epoch from now() - max(x.finished_at)) / 60)::integer from brain.sentinel_runs x
        where x.finished_at is not null and x.checks_failed = 0),
    'agenti_accesi', w.accesi,
    'agenti_senza_battito', w.muti)
  from (values (1)) origine(n)
  left join lateral (
    select x.finished_at, x.checks_failed from brain.sentinel_runs x
    where x.finished_at is not null order by x.finished_at desc, x.id desc limit 1
  ) r on true
  cross join lateral (
    select count(*)::integer as accesi,
      count(*) filter (where coalesce(a.last_poll_at, '-infinity'::timestamptz) < now() - interval '30 minutes')::integer as muti
    from brain.agents a where a.enabled and not brain.is_suspended('agente', a.agent_key)
  ) w;
$$;

-- ---------------------------------------------------------------------------------------------
-- E. Notifiche (politica del founder): P0 avviso tempestivo con escalation, P1 notifica con evidenze e azione,
-- P2 in un riepilogo, P3 senza notifica. Un incidente correlato è un solo caso. Il database offre il caso minimo e
-- registra SOLO un recapito confermato; la decisione sta nel modulo puro tools/company-brain/lib/notifiche.mjs e il
-- canale non è scelto. Un ruolo dedicato, senza altri privilegi: nessuna azione sui domini.
-- ---------------------------------------------------------------------------------------------
do $ruolo$
begin
  if not exists (select 1 from pg_catalog.pg_roles where rolname = 'brain_notify') then
    create role brain_notify nologin;
  end if;
end $ruolo$;

-- Un'anomalia risolta o ignorata che ritorna riusa riga e correlazione: senza segnare l'inizio del nuovo episodio i
-- recapiti precedenti la zittirebbero per sempre.
alter table brain.anomalies add column aperta_dal timestamptz not null default clock_timestamp();
create function brain.anomalie_episodio() returns trigger language plpgsql set search_path = '' as $$
begin
  if old.status in ('risolta', 'ignorata') and new.status in ('aperta', 'presa_in_carico') then
    new.aperta_dal := clock_timestamp();
  end if;
  return new;
end;
$$;
revoke all on function brain.anomalie_episodio() from public, anon, authenticated, service_role;
create trigger anomalie_episodio before update of status on brain.anomalies
  for each row execute function brain.anomalie_episodio();

create table brain.notifiche_recapiti (
  id bigint generated always as identity primary key,
  incidente uuid not null,
  severita text not null check (severita in ('P0', 'P1', 'P2')),
  tipo text not null check (tipo in ('immediata', 'escalation', 'notifica', 'riepilogo')),
  canale text not null check (canale ~ '^[a-z][a-z0-9_]{1,40}$'),
  riferimento text not null check (riferimento ~ '^(https://github\.com/[A-Za-z0-9_./#-]{1,200}|[A-Za-z0-9_:.-]{1,120})$'),
  registrato_da name not null default session_user,
  recapitata_il timestamptz not null default clock_timestamp()
);
create index notifiche_recapiti_incidente on brain.notifiche_recapiti (incidente, recapitata_il desc);
alter table brain.notifiche_recapiti enable row level security;
revoke all on brain.notifiche_recapiti from public, anon, authenticated, service_role;

create function brain.notifiche_incidenti(p_limite integer default 200)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(riga order by riga ->> 'severita', riga ->> 'dal'), '[]'::jsonb) from (
    select jsonb_build_object(
      'incidente', c.correlation_id,
      -- 'P0' < 'P1' < 'P2' < 'P3': il minimo testuale è la gravità più alta
      'severita', min(c.severity),
      'codici', to_jsonb(array_agg(distinct c.code order by c.code)),
      'anomalie', count(*)::integer,
      'occorrenze', sum(c.occurrences)::bigint,
      'dal', min(c.first_seen_at),
      'ultima', max(c.last_seen_at),
      -- conta chi ha preso in carico ciò che dà la gravità al caso, non le anomalie minori correlate
      'presa_in_carico', bool_and(c.status = 'presa_in_carico') filter (where c.severity = c.massima),
      'azione', (array_agg(c.azione_proposta order by c.severity, c.id))[1],
      -- il riepilogo ha una cadenza globale: vale anche se i casi già riassunti si sono risolti
      'ultimo_riepilogo', (select max(u.recapitata_il) from brain.notifiche_recapiti u where u.tipo = 'riepilogo'),
      'recapiti', coalesce((
        select jsonb_agg(jsonb_build_object('tipo', r.tipo, 'severita', r.severita, 'il', r.recapitata_il)
                         order by r.recapitata_il desc, r.id desc)
        -- solo l'episodio in corso: dal più vecchio fra gli inizi delle anomalie ancora aperte del caso
        from (select * from brain.notifiche_recapiti x where x.incidente = c.correlation_id
                and x.recapitata_il >= (select min(a.aperta_dal) from brain.anomalies a
                  where a.correlation_id = c.correlation_id and a.status in ('aperta', 'presa_in_carico'))
              order by x.recapitata_il desc, x.id desc limit 20) r), '[]'::jsonb)
    ) as riga
    from (
      select a.*, min(a.severity) over (partition by a.correlation_id) as massima
      from brain.anomalies a where a.status in ('aperta', 'presa_in_carico')
    ) c
    group by c.correlation_id
    having min(c.severity) <> 'P3'
    order by min(c.severity), min(c.first_seen_at)
    limit least(greatest(coalesce(p_limite, 200), 1), 500)
  ) casi;
$$;

create function brain.notifica_recapitata(
  p_incidente uuid, p_severita text, p_tipo text, p_canale text, p_riferimento text
) returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from brain.anomalies a where a.correlation_id = p_incidente) then
    raise exception 'brain: incidente sconosciuto' using errcode = '22023';
  end if;
  -- Un canale può avere un riferimento stabile (la stessa issue): si scarta solo il replay immediato dello stesso
  -- recapito. Escalation e riepiloghi successivi distano almeno 30 minuti e si registrano tutti.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('brain.notifica:' || p_incidente::text, 0));
  if exists (select 1 from brain.notifiche_recapiti r where r.incidente = p_incidente and r.tipo = p_tipo
      and r.severita = p_severita and r.canale = p_canale and r.riferimento = p_riferimento
      and r.recapitata_il > clock_timestamp() - interval '5 minutes') then
    return false;
  end if;
  insert into brain.notifiche_recapiti (incidente, severita, tipo, canale, riferimento)
  values (p_incidente, p_severita, p_tipo, p_canale, p_riferimento);
  return true;
end;
$$;

revoke all on function brain.notifiche_incidenti(integer), brain.notifica_recapitata(uuid, text, text, text, text)
  from public, anon, authenticated, service_role;
grant usage on schema brain to brain_notify;
grant execute on function brain.notifiche_incidenti(integer), brain.notifica_recapitata(uuid, text, text, text, text)
  to brain_notify;

notify pgrst, 'reload schema';
commit;
