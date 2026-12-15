-- WI-PARTNER-RELEASE-01 [B] — protezione, nel DATABASE, delle consegne dei produttori (fonti `PARTNER-*`).
--
-- Difetto: l'ordine delle consegne (una consegna più vecchia non sovrascrive in silenzio una più recente) era un controllo
-- del CLI (`acquisition/delivery-order.mjs`). Un ruolo caricatore che parlasse al database senza passare dal CLI poteva
-- chiamare `finish_import_run`, o scrivere direttamente `source_records`/`import_runs`, e applicare una consegna vecchia. Il
-- marcatore `catalog.finishing` che chiude un tentativo è impostabile dal caricatore (lo dice il commento stesso del guard).
--
-- Che cosa cambia (tutto riusa le strutture esistenti: `import_runs`, `source_record_events`, `canonical_events`, il lock di
-- `begin_import_run`; nessuna tabella nuova, nessun indice nuovo):
--   1. AUTORIZZAZIONE TECNICA dell'import, distinta dall'autorizzazione legale della fonte (`sources.authorization_status`):
--      porte del curatore `partner_import_authorize` / `partner_import_revoke` (evento di audit, scadenza massima 90 giorni,
--      l'ultimo evento decide). Senza autorizzazione tecnica valida un tentativo Partner non nasce e non si chiude.
--   2. PORTA DI CHIUSURA `catalog.partner_import_finish`, l'UNICO modo di chiudere con successo un tentativo Partner: ricalcola
--      dallo staging (non dal riepilogo del chiamante) l'impronta di contenuto della consegna e i produttori, confronta
--      con lo storico delle consegne applicate (`import_runs.counts -> 'partner_delivery'`, scritto solo da questa porta), e
--      rifiuta (errcode VD001) ciò che non è ordinato: data del catalogo assente/precedente, stesso giorno con contenuto
--      diverso, contenuto già superato, record che tornano a valori precedenti, ritirati che ricompaiono, produttore nuovo.
--      Un produttore già presente in un'altra fonte Partner è un'ambiguità di identità: rifiuto NON derogabile.
--      Poi chiama `finish_import_run` invariato. Il controllo e la scrittura stanno nella STESSA transazione, sotto il lock di
--      import della fonte e il blocco della riga del tentativo (nessun altro tentativo può esistere: indice univoco `running`).
--   3. RIPRISTINO INTENZIONALE separato dall'import ordinario: la porta del curatore `partner_delivery_restore_authorize`
--      registra una decisione motivata, legata alla consegna CORRENTE (id del tentativo) e alla consegna DA APPLICARE (impronta
--      di contenuto), a uso singolo e con scadenza. Il caricatore non può emetterla né leggerla; `partner_import_finish` la
--      consuma (evento `partner_delivery_restore_consume`) e ne copia la motivazione nello storico.
--   4. NESSUN PERCORSO ALTERNATIVO: tre trigger sulle sole tabelle di import impediscono a chi non è il proprietario delle porte
--      (il caricatore) di scrivere record/eventi di una fonte Partner o di chiudere con successo un suo tentativo, e di
--      iniziare un tentativo senza autorizzazione tecnica. `finish_import_run` per le altre fonti (LWIN compresa) non cambia:
--      i trigger riconoscono la fonte Partner dal codice `PARTNER-%` e per le altre fonti non fanno nulla.
--
-- CONFINE DI FIDUCIA (dichiarato): le difese proteggono dall'errore del CLI e da un chiamante diretto che non conosce la porta, non
-- da un caricatore ostile con autorizzazione tecnica valida: il `content_hash` e la data del catalogo li fornisce il chiamante e
-- `import_stage` è scrivibile dal caricatore. Un'impronta incoerente col payload non si rifiuta qui (nessun ricalcolo del payload).
-- La chiusura è rifiutata se la transazione non è in READ COMMITTED: le letture sulle altre fonti devono vedere ciò che un'altra
-- chiusura ha già confermato dopo l'attesa del lock di dominio.
--
-- Non cambia: la promozione LWIN e la sua impronta (`64e038526a78f44070a54498fd0ff607`: nessuna delle funzioni dell'elenco,
-- nessun trigger sulle tabelle del catalogo). I nuovi trigger stanno su `source_records`, `source_record_events`,
-- `import_runs`, che non fanno parte dell'impronta. Confine di fiducia: vale per un accesso che raggiunge SOLO
-- `catalog_loader` (il login dedicato del percorso Production); un login che possa tornare al ruolo proprietario non è un
-- caricatore ma il proprietario.

-- ---------------------------------------------------------------------------------------------
-- 1. Autorizzazione tecnica dell'import
-- ---------------------------------------------------------------------------------------------

-- Interna (eseguibile dal caricatore perché i trigger gireranno con i suoi privilegi): restituisce solo sì/no.
create or replace function catalog.partner_import_enabled(p_source uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select e.action = 'partner_import_authorize' and (e.detail ->> 'valid_until')::timestamptz > now()
      from catalog.sources s
      join lateral (select c.action, c.detail
                      from catalog.canonical_events c
                     where c.entity_type = 'source' and c.entity_ref = s.code
                       and c.action in ('partner_import_authorize', 'partner_import_revoke')
                     order by c.id desc limit 1) e on true
     where s.id = p_source and s.authorization_status = 'authorized' and s.code like 'PARTNER-%'
  ), false);
$$;

create or replace function catalog.partner_import_authorize(p_source_code text, p_valid_until timestamptz, p_reason text, p_actor text)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor text := catalog.require_actor(p_actor);
  v_source catalog.sources%rowtype;
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  select * into v_source from catalog.sources where code = p_source_code;
  if not found then
    raise exception 'catalog: fonte sconosciuta' using errcode = 'P0002';
  end if;
  if v_source.code not like 'PARTNER-%' then
    raise exception 'catalog: l''autorizzazione tecnica riguarda le sole fonti Partner' using errcode = '22023';
  end if;
  if v_source.authorization_status <> 'authorized' then
    raise exception 'catalog: la fonte non ha l''autorizzazione legale (%): nessuna autorizzazione tecnica', v_source.authorization_status using errcode = '42501';
  end if;
  if length(v_reason) < 10 or length(v_reason) > 500 then
    raise exception 'catalog: serve un motivo di 10-500 caratteri' using errcode = '22023';
  end if;
  if p_valid_until is null or p_valid_until <= now() + interval '1 minute' or p_valid_until > now() + interval '90 days' then
    raise exception 'catalog: la scadenza deve cadere entro 90 giorni da adesso' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtext('catalog.import:' || v_source.id::text));
  perform catalog.record_canonical_event('partner_import_authorize', 'source', p_source_code, v_actor,
    jsonb_build_object('valid_until', p_valid_until, 'reason', v_reason));
  return currval(pg_get_serial_sequence('catalog.canonical_events', 'id'))::bigint;
end;
$$;

create or replace function catalog.partner_import_revoke(p_source_code text, p_reason text, p_actor text)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor text := catalog.require_actor(p_actor);
  v_source uuid;
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  select id into v_source from catalog.sources where code = p_source_code and code like 'PARTNER-%';
  if v_source is null then
    raise exception 'catalog: fonte Partner sconosciuta' using errcode = 'P0002';
  end if;
  if length(v_reason) < 10 or length(v_reason) > 500 then
    raise exception 'catalog: serve un motivo di 10-500 caratteri' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtext('catalog.import:' || v_source::text));
  perform catalog.record_canonical_event('partner_import_revoke', 'source', p_source_code, v_actor,
    jsonb_build_object('reason', v_reason));
  return currval(pg_get_serial_sequence('catalog.canonical_events', 'id'))::bigint;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 2. Ripristino intenzionale: decisione legata alla consegna corrente E a quella da applicare
-- ---------------------------------------------------------------------------------------------

create or replace function catalog.partner_delivery_restore_authorize(
  p_source_code text, p_over_run uuid, p_content_sha256 text, p_reason text, p_actor text)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor text := catalog.require_actor(p_actor);
  v_source uuid;
  v_current uuid;
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  select id into v_source from catalog.sources where code = p_source_code and code like 'PARTNER-%';
  if v_source is null then
    raise exception 'catalog: fonte Partner sconosciuta' using errcode = 'P0002';
  end if;
  if length(v_reason) < 10 or length(v_reason) > 500 then
    raise exception 'catalog: serve un motivo di 10-500 caratteri' using errcode = '22023';
  end if;
  if p_content_sha256 is null or p_content_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'catalog: impronta di contenuto non valida' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtext('catalog.import:' || v_source::text));
  select r.id into v_current from catalog.import_runs r where r.source_id = v_source and r.status = 'succeeded' order by r.seq desc limit 1;
  if v_current is null then
    raise exception 'catalog: nessuna consegna applicata: non c''è nulla da ripristinare' using errcode = '22023';
  end if;
  if p_over_run is distinct from v_current then
    raise exception 'catalog: la conferma non si riferisce alla consegna corrente' using errcode = '22023';
  end if;
  perform catalog.record_canonical_event('partner_delivery_restore_authorize', 'partner_delivery', p_source_code, v_actor,
    jsonb_build_object('over_run', v_current, 'content_sha256', p_content_sha256, 'reason', v_reason,
                       'valid_until', now() + interval '12 hours'));
  return currval(pg_get_serial_sequence('catalog.canonical_events', 'id'))::bigint;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 3. Porta di chiusura: l'unico modo di rendere `succeeded` un tentativo Partner
-- ---------------------------------------------------------------------------------------------

create or replace function catalog.partner_import_finish(p_run_id uuid, p_expected_distinct bigint, p_summary jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_source uuid;
  v_run catalog.import_runs%rowtype;
  v_code text;
  v_sum jsonb := coalesce(p_summary, '{}'::jsonb);
  v_date text;
  v_digest text;
  v_records bigint;
  v_prod text[];
  v_prev text[];
  v_prev_known boolean;
  v_other text[];
  v_dup text[];
  v_new_prod text[];
  v_cur_run uuid;
  v_cur jsonb;
  v_newest date;
  v_same boolean;
  v_seen boolean;
  v_rev integer := 0;
  v_ret integer := 0;
  v_motives text[] := '{}';
  v_auth record;
  v_decision jsonb;
  v_detail jsonb;
begin
  if jsonb_typeof(v_sum) is distinct from 'object' then
    raise exception 'catalog: riepilogo non valido' using errcode = '22023';
  end if;
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'catalog: la chiusura di una consegna richiede l''isolamento READ COMMITTED' using errcode = '25001';
  end if;
  select source_id into v_source from catalog.import_runs where id = p_run_id;
  if v_source is null then
    raise exception 'catalog: tentativo di import non in corso' using errcode = '55000';
  end if;
  -- stesso ordine di blocco di begin_import_run: prima il lock della fonte, poi la riga del tentativo
  perform pg_advisory_xact_lock(hashtext('catalog.import:' || v_source::text));
  select * into v_run from catalog.import_runs where id = p_run_id for update;
  if v_run.status <> 'running' then
    raise exception 'catalog: tentativo di import non in corso' using errcode = '55000';
  end if;
  select code into v_code from catalog.sources where id = v_source;
  if v_code is null or v_code not like 'PARTNER-%' then
    raise exception 'catalog: questa porta chiude le sole fonti Partner' using errcode = '22023';
  end if;
  if not catalog.partner_import_enabled(v_source) then
    raise exception 'catalog: importazione tecnica non autorizzata per la fonte (o autorizzazione scaduta o revocata)' using errcode = '42501';
  end if;

  -- identità del produttore TRA fonti: due consegne di fonti diverse che chiudono insieme non si vedono finché una non ha confermato; il lock di dominio
  -- le serializza (preso dopo quello della fonte e della riga, in un solo ordine: nessun altro percorso lo prende prima di quelli)
  perform pg_advisory_xact_lock(hashtext('catalog.partner-identita'));

  -- data del catalogo dichiarata dal produttore (prova dell'ordine); assente = null, malformata = errore dell'operatore
  v_date := v_sum ->> 'partner_catalog_date';
  if v_date is not null then
    begin
      if v_date !~ '^\d{4}-\d{2}-\d{2}$' or to_char(v_date::date, 'YYYY-MM-DD') <> v_date then
        raise exception 'data non valida';
      end if;
    exception when others then
      raise exception 'catalog: data del catalogo non valida' using errcode = '22023';
    end;
    if v_date::date > current_date + 1 then
      raise exception 'catalog: data del catalogo nel futuro' using errcode = '22023';
    end if;
  end if;

  -- impronta di contenuto e produttori, ricalcolate dallo staging di QUESTO tentativo (ordine in byte, come il CLI)
  select encode(sha256(convert_to(coalesce(string_agg(l, E'\n' order by l collate "C"), ''), 'UTF8')), 'hex'), count(*)
    into v_digest, v_records
    from (select s.external_id || ':' || s.content_hash as l from catalog.import_stage s where s.run_id = p_run_id) t;
  select coalesce(array_agg(distinct x.p order by x.p), '{}') into v_prod
    from (select catalog.fold_text(coalesce(s.payload, r.payload) #>> '{producer,name}') as p
            from catalog.import_stage s
            left join catalog.source_records r on r.source_id = v_source and r.external_id = s.external_id
           where s.run_id = p_run_id) x
   where x.p is not null and x.p <> '';

  -- storico delle consegne già applicate a questa fonte
  select r.id, r.counts -> 'partner_delivery' into v_cur_run, v_cur
    from catalog.import_runs r where r.source_id = v_source and r.status = 'succeeded' order by r.seq desc limit 1;
  -- e is not null: una consegna senza produttori registrati (storico precedente, o nessun produttore nei record) darebbe un NULL nell'array e
  -- spegnerebbe in silenzio `p = any (v_prev)` (NULL, mai vero né falso) e quindi i controlli di identità e di produttore nuovo
  select coalesce(array_agg(distinct e) filter (where e is not null), '{}'), coalesce(bool_or(r.counts #> '{partner_delivery,producers}' is not null), false)
    into v_prev, v_prev_known
    from catalog.import_runs r
    left join lateral jsonb_array_elements_text(coalesce(r.counts #> '{partner_delivery,producers}', '[]'::jsonb)) e on true
   where r.source_id = v_source and r.status = 'succeeded';

  -- identità del produttore: nessun produttore nuovo per questa fonte può già stare sotto un'altra fonte Partner
  select coalesce(array_agg(distinct e), '{}') into v_other
    from (select distinct on (r.source_id) r.counts #> '{partner_delivery,producers}' as pr
            from catalog.import_runs r join catalog.sources os on os.id = r.source_id
           where r.status = 'succeeded' and os.code like 'PARTNER-%' and r.source_id <> v_source
           order by r.source_id, r.seq desc) q,
         jsonb_array_elements_text(coalesce(q.pr, '[]'::jsonb)) e;
  select coalesce(array_agg(p), '{}') into v_dup
    from unnest(v_prod) p where p = any (v_other) and not (p = any (v_prev));
  if cardinality(v_dup) > 0 then
    raise exception 'catalog: consegna rifiutata: identità del produttore'
      using errcode = 'VD001', detail = jsonb_build_object('cause', jsonb_build_array('identita_produttore_ambigua'), 'non_derogabile', true,
        'produttori_gia_sotto_altra_fonte', cardinality(v_dup),
        'per_procedere', 'la stessa casa non può stare sotto due fonti Partner: correggere le fonti prima di consegnare')::text;
  end if;

  if v_cur_run is not null then
    v_same := coalesce(v_cur ->> 'content_sha256' = v_digest, false);
    select max((r.counts #>> '{partner_delivery,catalog_date}')::date) into v_newest
      from catalog.import_runs r where r.source_id = v_source and r.status = 'succeeded';
    select exists (select 1 from catalog.import_runs r
                    where r.source_id = v_source and r.status = 'succeeded' and r.counts #>> '{partner_delivery,content_sha256}' = v_digest)
      into v_seen;
    if v_date is null then v_motives := array_append(v_motives, 'data_catalogo_assente'::text);
    elsif v_newest is null then v_motives := array_append(v_motives, 'consegna_precedente_senza_data'::text);
    elsif v_date::date < v_newest then v_motives := array_append(v_motives, 'data_catalogo_precedente'::text);
    elsif v_date::date = v_newest and not v_same then v_motives := array_append(v_motives, 'stessa_data_contenuto_diverso'::text);
    end if;
    if not v_same and v_seen then v_motives := array_append(v_motives, 'contenuto_gia_superato'::text); end if;
    -- record che con questa consegna tornerebbero indietro (anche un file vecchio ritoccato) o ritirati che ricompaiono identici
    select count(*) filter (where r.content_hash <> s.content_hash
                              and exists (select 1 from catalog.source_record_events e where e.source_record_id = r.id and e.old_hash = s.content_hash)),
           count(*) filter (where r.removed_from_source_at is not null and r.content_hash = s.content_hash)
      into v_rev, v_ret
      from catalog.import_stage s
      join catalog.source_records r on r.source_id = v_source and r.external_id = s.external_id
     where s.run_id = p_run_id;
    if v_rev > 0 then v_motives := array_append(v_motives, 'record_tornano_a_valori_precedenti'::text); end if;
    if v_ret > 0 then v_motives := array_append(v_motives, 'record_ritirati_che_ricompaiono'::text); end if;
    if v_prev_known then
      select coalesce(array_agg(p), '{}') into v_new_prod from unnest(v_prod) p where not (p = any (v_prev));
      if cardinality(v_new_prod) > 0 then v_motives := array_append(v_motives, 'produttore_nuovo_nella_fonte'::text); end if;
    end if;
  end if;

  if cardinality(v_motives) > 0 then
    -- serve una decisione: emessa dal curatore, per QUESTA consegna corrente e QUESTO contenuto, a uso singolo, non scaduta
    select e.id, e.actor, e.detail into v_auth
      from catalog.canonical_events e
     where e.action = 'partner_delivery_restore_authorize' and e.entity_type = 'partner_delivery' and e.entity_ref = v_code
       and e.detail ->> 'over_run' = v_cur_run::text and e.detail ->> 'content_sha256' = v_digest
       and (e.detail ->> 'valid_until')::timestamptz > now()
       and not exists (select 1 from catalog.canonical_events c
                        where c.action = 'partner_delivery_restore_consume' and c.entity_type = 'partner_delivery'
                          and c.entity_ref = v_code and c.detail ->> 'authorization_event' = e.id::text)
     order by e.id desc limit 1;
    if not found then
      v_detail := jsonb_build_object('cause', to_jsonb(v_motives), 'data_catalogo', v_date,
        'consegna_corrente', jsonb_build_object('id', v_cur_run, 'data_catalogo', v_cur ->> 'catalog_date'),
        'record_che_tornano_indietro', v_rev, 'record_che_ricompaiono', v_ret,
        'content_sha256', v_digest,
        'per_procedere', 'verificare l''ordine con il produttore; solo se la consegna va applicata il curatore emette il ripristino (restore) per questa consegna corrente e questo contenuto');
      raise exception 'catalog: consegna rifiutata: ordine delle consegne' using errcode = 'VD001', detail = v_detail::text;
    end if;
    perform catalog.record_canonical_event('partner_delivery_restore_consume', 'partner_delivery', v_code, 'sistema:partner_import_finish',
      jsonb_build_object('authorization_event', v_auth.id, 'run_id', p_run_id, 'over_run', v_cur_run, 'content_sha256', v_digest));
    v_decision := jsonb_build_object('over_run', v_cur_run, 'reason', v_auth.detail ->> 'reason', 'motives', to_jsonb(v_motives),
                                     'authorization_event', v_auth.id, 'authorized_by', v_auth.actor);
  end if;

  -- il riepilogo del chiamante non può dichiarare lo storico: lo scrive solo questa porta
  v_sum := (v_sum - 'partner_catalog_date' - 'partner_delivery')
    || jsonb_build_object('partner_delivery', jsonb_build_object('catalog_date', v_date, 'content_sha256', v_digest,
                           'records', v_records, 'producers', to_jsonb(v_prod), 'decision', v_decision));
  return catalog.finish_import_run(p_run_id, p_expected_distinct, v_sum);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 4. Nessun percorso alternativo (trigger INVOKER: `current_user` è il chiamante)
-- ---------------------------------------------------------------------------------------------

create or replace function catalog.partner_write_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_source uuid;
begin
  if tg_table_name = 'source_records' then
    v_source := new.source_id;
  elsif tg_table_name = 'source_record_events' then
    select r.source_id into v_source from catalog.source_records r where r.id = new.source_record_id;
  else
    v_source := new.source_id;
  end if;
  if v_source is null or not exists (select 1 from catalog.sources s where s.id = v_source and s.code like 'PARTNER-%') then
    return new;
  end if;
  -- il proprietario delle porte (e delle migration) scrive; il caricatore no
  if current_user = (select pg_catalog.pg_get_userbyid(p.proowner) from pg_catalog.pg_proc p
                      where p.oid = 'catalog.partner_import_finish(uuid,bigint,jsonb)'::pg_catalog.regprocedure) then
    return new;
  end if;
  if tg_table_name <> 'import_runs' then
    raise exception 'catalog: la fonte Partner si scrive solo attraverso catalog.partner_import_finish' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' then
    if new.counts ? 'partner_delivery' then
      raise exception 'catalog: lo storico delle consegne lo scrive solo catalog.partner_import_finish' using errcode = '42501';
    end if;
    if new.status = 'running' and not catalog.partner_import_enabled(new.source_id) then
      raise exception 'catalog: importazione tecnica non autorizzata per la fonte (o autorizzazione scaduta o revocata)' using errcode = '42501';
    end if;
  else
    if new.status = 'succeeded' then
      raise exception 'catalog: un tentativo Partner diventa succeeded solo tramite catalog.partner_import_finish' using errcode = '42501';
    end if;
    if new.counts is distinct from old.counts then
      raise exception 'catalog: lo storico delle consegne lo scrive solo catalog.partner_import_finish' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

create trigger partner_write_guard
  before insert or update on catalog.source_records
  for each row execute function catalog.partner_write_guard();
create trigger partner_write_guard
  before insert on catalog.source_record_events
  for each row execute function catalog.partner_write_guard();
create trigger partner_write_guard
  before insert or update on catalog.import_runs
  for each row execute function catalog.partner_write_guard();

-- ---------------------------------------------------------------------------------------------
-- 5. Privilegi: porte del curatore al solo curatore; porta di chiusura al solo caricatore
-- ---------------------------------------------------------------------------------------------

revoke all on function catalog.partner_import_enabled(uuid) from public, anon, authenticated, service_role, catalog_curator;
revoke all on function catalog.partner_import_finish(uuid, bigint, jsonb) from public, anon, authenticated, service_role, catalog_curator;
revoke all on function catalog.partner_write_guard() from public, anon, authenticated, service_role, catalog_curator, catalog_loader;
revoke all on function catalog.partner_import_authorize(text, timestamptz, text, text) from public, anon, authenticated, service_role, catalog_loader;
revoke all on function catalog.partner_import_revoke(text, text, text) from public, anon, authenticated, service_role, catalog_loader;
revoke all on function catalog.partner_delivery_restore_authorize(text, uuid, text, text, text) from public, anon, authenticated, service_role, catalog_loader;
grant execute on function catalog.partner_import_enabled(uuid) to catalog_loader;
grant execute on function catalog.partner_import_finish(uuid, bigint, jsonb) to catalog_loader;
grant execute on function catalog.partner_import_authorize(text, timestamptz, text, text) to catalog_curator;
grant execute on function catalog.partner_import_revoke(text, text, text) to catalog_curator;
grant execute on function catalog.partner_delivery_restore_authorize(text, uuid, text, text, text) to catalog_curator;

-- ---------------------------------------------------------------------------------------------
-- 6. Verifica: impronta LWIN invariata, superficie del catalogo senza violazioni
-- ---------------------------------------------------------------------------------------------

do $verifica$
begin
  if catalog.promotion_logic_fingerprint('lwin-conservative-v1') <> '64e038526a78f44070a54498fd0ff607' then
    raise exception 'WI-PARTNER-RELEASE-01 B: l''impronta della promozione LWIN è cambiata';
  end if;
  if exists (select 1 from catalog.surface_audit() where not ok) then
    raise exception 'WI-PARTNER-RELEASE-01 B: surface_audit segnala violazioni';
  end if;
end
$verifica$;
