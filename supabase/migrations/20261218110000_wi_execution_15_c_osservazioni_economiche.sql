-- WI-EXECUTION-15 / C — osservazioni economiche MULTI-FONTE sull'identità canonica, e porta di lettura per la valutazione.
--
-- PERCHÉ UNA STRUTTURA NUOVA (necessità architetturale, non preferenza). `public.wine_price_observations` resta il registro
-- INTERNO e non si tocca: la sua chiave è `public.wines` (riga applicativa di un annuncio o di una Cantina), la fonte è UNA sola
-- per costruzione (CHECK `solo_fonti_interne`, voluto dalla 1A: «accendere un fornitore richiede tre atti espliciti»), la valuta è
-- vincolata a `eur`, è append-only (non può ospitare una revoca) e non ha né lotti, né imposte, né commissioni, né non-millesimato.
-- Un prezzo di un'asta o di un listino su un'identità canonica non ha una riga `public.wines` e non deve fingerne una.
-- La nuova tabella vive in `catalog` (chiusa al client), si aggancia all'identità canonica (con o senza LWIN) e ALIMENTA LO STESSO
-- motore di valutazione: il contratto di lettura unisce lo storico interno e queste osservazioni.
--
-- COSA NON FA. Non c'è nessuna via di acquisizione: nessun adattatore, nessuna rete, nessun importatore. La funzione di
-- registrazione è eseguibile solo dal ruolo del caricatore e rifiuta ogni fonte senza una FINALITÀ DI PREZZO autorizzata: una fonte
-- autorizzata per i dati anagrafici NON lo è automaticamente per prezzi, immagini o dati commerciali (`catalog.source_purposes`).
-- In Production non esiste alcuna finalità autorizzata: la tabella resta vuota e l'interruttore di lettura è spento.
--
-- GOVERNANCE. La finalità si autorizza e si revoca per fonte e per categoria. La revoca di una finalità esclude SUBITO tutte le
-- osservazioni di quella fonte e categoria dalla lettura (non le cancella: restano come prova). Anche una singola osservazione si
-- revoca (`status`), e la fusione o il ritiro di un'identità si seguono alla lettura (`catalog.wine_effective`).
--
-- COSA SI REGISTRA (e cosa MAI): categoria documentata, identità, annata esatta / non millesimato / sconosciuta, formato in ml,
-- bottiglie del lotto, valuta, importo, imposte incluse o no, commissioni d'asta e spedizione (separate, mai sommate), condizione
-- con la sua base, riferimento all'evidenza, chiave d'evento (solo se l'equivalenza fra fonti è DOCUMENTATA). Nessun dato di
-- compratori o venditori: non esiste una colonna dove metterlo e l'elenco dei campi accettati è chiuso. Il costo personale resta
-- nella Cantina privata e non entra qui.
--
-- LETTURA. `prezzi_vino_riferimenti` / `prezzi_cantina_riferimenti` (solo `authenticated`) restituiscono UN contratto chiuso: lo
-- storico interno già pubblico (come la porta di WI-016) più le osservazioni esterne ATTRIBUIBILI SOLO tramite un collegamento
-- canonico già APPROVATO (`catalog.wine_links` attivo), mai per nome e mai per la scelta personale dell'utente. Il calcolo
-- (soglie, mediana, quartili, esclusioni, duplicati) resta in un solo posto: il modulo puro di valutazione.

-- [1] Finalità per fonte ----------------------------------------------------------------------------------------------
create table catalog.source_purposes (
  source_id uuid not null references catalog.sources (id),
  purpose text not null check (purpose in ('anagrafica', 'immagini', 'prezzi_richiesti', 'prezzi_retail', 'prezzi_wholesale',
                                           'prezzi_asta', 'prezzi_transazioni')),
  status text not null default 'authorized' check (status in ('authorized', 'revoked')),
  authorized_by text not null check (length(btrim(authorized_by)) > 0),
  authorized_at timestamptz not null default now(),
  note text not null check (length(btrim(note)) > 0),
  revoked_by text,
  revoked_at timestamptz,
  revoke_reason text,
  primary key (source_id, purpose),
  check ((status = 'revoked') = (revoked_at is not null and revoked_by is not null and length(btrim(coalesce(revoke_reason, ''))) > 0))
);
comment on table catalog.source_purposes is
  'WI-EXECUTION-15 C. Finalità per cui UNA fonte è autorizzata. Un dato anagrafico autorizzato non autorizza i prezzi: serve una riga per ogni finalità di prezzo.';
alter table catalog.source_purposes enable row level security;
create policy curator_read on catalog.source_purposes for select to catalog_curator using (true);
revoke all on catalog.source_purposes from public, anon, authenticated, service_role, catalog_curator, catalog_loader;
grant select on catalog.source_purposes to catalog_curator;

-- la finalità di prezzo che una categoria richiede
create function catalog.price_category_purpose(p_category text)
returns text language sql immutable set search_path = '' as $$
  select case p_category
    when 'richiesto_privato' then 'prezzi_richiesti'
    when 'retail_pubblicato' then 'prezzi_retail'
    when 'wholesale' then 'prezzi_wholesale'
    when 'asta_aggiudicata' then 'prezzi_asta'
    when 'transazione_conclusa' then 'prezzi_transazioni' end
$$;
revoke all on function catalog.price_category_purpose(text) from public, anon, authenticated, service_role;

-- una finalità vale se la fonte è ancora autorizzata e la riga della finalità non è revocata
create function catalog.source_purpose_ok(p_source uuid, p_purpose text)
returns boolean language sql stable set search_path = '' as $$
  select exists (select 1 from catalog.source_purposes sp
                   join catalog.sources s on s.id = sp.source_id and s.authorization_status = 'authorized'
                  where sp.source_id = p_source and sp.purpose = p_purpose and sp.status = 'authorized')
$$;
revoke all on function catalog.source_purpose_ok(uuid, text) from public, anon, authenticated, service_role;

create function catalog.source_purpose_set(p_actor text, p_source_code text, p_purpose text, p_authorized boolean, p_note text)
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
  perform catalog.record_canonical_event(case when p_authorized then 'source_purpose_authorized' else 'source_purpose_revoked' end,
    'source', v_source::text, v_actor, jsonb_build_object('purpose', p_purpose));
end;
$$;
revoke all on function catalog.source_purpose_set(text, text, text, boolean, text) from public, anon, authenticated, service_role;
grant execute on function catalog.source_purpose_set(text, text, text, boolean, text) to catalog_curator;

-- [2] Osservazioni economiche ---------------------------------------------------------------------------------------
create table catalog.price_observations (
  id bigint generated always as identity primary key,
  source_id uuid not null references catalog.sources (id),
  -- identificativo STABILE dell'osservazione presso la fonte: rende idempotente l'invio e non cambia nel tempo
  source_observation_id text not null check (source_observation_id ~ '^[A-Za-z0-9][A-Za-z0-9:_./-]{0,119}$'),
  category text not null check (category in ('richiesto_privato', 'retail_pubblicato', 'wholesale', 'asta_aggiudicata',
                                             'transazione_conclusa')),
  wine_id uuid not null references catalog.wines (id),
  -- annata: esatta (anno), non millesimato esplicito, oppure SCONOSCIUTA (anno nullo e non NV): mai la stessa cosa
  vintage_year smallint check (vintage_year between 1800 and 2100),
  is_non_vintage boolean not null default false,
  format_ml integer check (format_ml between 50 and 100000),
  lot_bottles integer check (lot_bottles between 1 and 1000),
  currency text not null check (currency ~ '^[a-z]{3}$'),
  amount_cents bigint not null check (amount_cents > 0 and amount_cents <= 100000000000),
  tax_included boolean,
  buyer_premium_cents bigint check (buyer_premium_cents >= 0 and buyer_premium_cents <= 100000000000),
  shipping_cents bigint check (shipping_cents >= 0 and shipping_cents <= 100000000000),
  condition text check (condition ~ '^[A-Za-zÀ-ÿ][A-Za-zÀ-ÿ '' -]{0,39}$'),
  condition_basis text check (condition_basis in ('documentata', 'dichiarata')),
  evidence_ref text not null check (evidence_ref ~ '^[A-Za-z0-9][A-Za-z0-9:_./#-]{0,119}$'),
  -- presente SOLO se l'equivalenza fra fonti è documentata (stesso evento riportato da più fonti)
  event_key text check (event_key ~ '^[A-Za-z0-9][A-Za-z0-9:_./-]{0,119}$'),
  observed_at timestamptz not null,
  status text not null default 'active' check (status in ('active', 'revoked')),
  revoked_at timestamptz,
  revoked_by text,
  revoke_reason text,
  registered_at timestamptz not null default now(),
  registered_by text not null check (length(btrim(registered_by)) > 0),
  unique (source_id, source_observation_id),
  check ((vintage_year is null) or not is_non_vintage),
  check ((condition is null) = (condition_basis is null)),
  check ((status = 'revoked') = (revoked_at is not null and revoked_by is not null and length(btrim(coalesce(revoke_reason, ''))) > 0)),
  -- commissioni d'asta e spedizione hanno senso solo dove sono dichiarate; un'asta non porta mai «imposte incluse» inventate
  check (buyer_premium_cents is null or category = 'asta_aggiudicata')
);
comment on table catalog.price_observations is
  'WI-EXECUTION-15 C. Osservazioni economiche su identità canoniche, per categoria documentata e fonte con finalità di prezzo autorizzata. Nessun dato di persone. Chiusa a ogni ruolo client.';
create index price_observations_wine_idx on catalog.price_observations (wine_id, observed_at desc) where status = 'active';
create index price_observations_event_idx on catalog.price_observations (event_key) where event_key is not null;
comment on column catalog.price_observations.amount_cents is 'Importo del LOTTO intero in centesimi (non per bottiglia): il prezzo per bottiglia è amount_cents / lot_bottles, calcolato in lettura.';
alter table catalog.price_observations enable row level security;

-- append-only: una riga non si cancella e non si riscrive; cambia solo lo stato di revoca (la storia resta come prova)
create function catalog.price_observations_guard() returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'catalog: le osservazioni economiche non si cancellano' using errcode = '42501';
  end if;
  if old.status = 'revoked'
     or (to_jsonb(new) - 'status' - 'revoked_at' - 'revoked_by' - 'revoke_reason')
        is distinct from (to_jsonb(old) - 'status' - 'revoked_at' - 'revoked_by' - 'revoke_reason') then
    raise exception 'catalog: un''osservazione economica non si riscrive: si revoca' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger price_observations_guard before update or delete on catalog.price_observations
  for each row execute function catalog.price_observations_guard();
create policy curator_read on catalog.price_observations for select to catalog_curator using (true);
revoke all on catalog.price_observations from public, anon, authenticated, service_role, catalog_curator, catalog_loader;
grant select on catalog.price_observations to catalog_curator;

-- [3] Registrazione (solo caricatore): elenco chiuso di campi, finalità autorizzata, identità vigente -------------------
create function catalog.price_observation_register(p_actor text, p_data jsonb)
returns bigint language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor text := catalog.require_actor(p_actor);
  v_key text;
  v_source uuid;
  v_wine uuid;
  v_wine_in uuid;
  v_category text;
  v_year integer;
  v_nv boolean := false;
  v_ml integer;
  v_lot integer;
  v_cents numeric;
  v_premium numeric;
  v_ship numeric;
  v_cur text;
  v_tax boolean;
  v_cond text;
  v_basis text;
  v_when timestamptz;
  v_ref text;
  v_event text;
  v_sid text;
  v_id bigint;
  v_old record;
begin
  if p_data is null or jsonb_typeof(p_data) <> 'object' then
    raise exception 'catalog: dati dell''osservazione non validi' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_data) loop
    if v_key not in ('fonte', 'id_osservazione', 'categoria', 'vino_id', 'annata', 'non_millesimato', 'formato_ml',
                     'bottiglie_lotto', 'valuta', 'importo_cents', 'imposte_incluse', 'commissioni_asta_cents',
                     'spedizione_cents', 'condizione', 'condizione_base', 'evidenza', 'evento', 'osservato_il') then
      raise exception 'catalog: campo non ammesso nell''osservazione' using errcode = '22023';
    end if;
  end loop;

  select s.id into v_source from catalog.sources s where s.code = p_data ->> 'fonte';
  v_category := p_data ->> 'categoria';
  if v_source is null or catalog.price_category_purpose(v_category) is null then
    raise exception 'catalog: fonte o categoria non valida' using errcode = '22023';
  end if;
  -- la finalità di prezzo non si deduce dall'autorizzazione anagrafica
  if not catalog.source_purpose_ok(v_source, catalog.price_category_purpose(v_category)) then
    raise exception 'catalog: la fonte non è autorizzata per questa finalità di prezzo' using errcode = '42501';
  end if;

  -- identità: UUID, vigente dopo le fusioni e ancora attiva
  if coalesce(jsonb_typeof(p_data -> 'vino_id'), 'null') <> 'string' or (p_data ->> 'vino_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    raise exception 'catalog: identità del vino non valida' using errcode = '22023';
  end if;
  v_wine_in := (p_data ->> 'vino_id')::uuid;
  v_wine := catalog.wine_effective(v_wine_in);
  if not exists (select 1 from catalog.wines w where w.id = v_wine and w.status = 'active') then
    raise exception 'catalog: identità del vino non disponibile' using errcode = '22023';
  end if;

  if coalesce(jsonb_typeof(p_data -> 'id_osservazione'), 'null') <> 'string' then
    raise exception 'catalog: identificativo dell''osservazione mancante' using errcode = '22023';
  end if;
  v_sid := p_data ->> 'id_osservazione';
  if coalesce(jsonb_typeof(p_data -> 'evidenza'), 'null') <> 'string' then
    raise exception 'catalog: serve il riferimento all''evidenza' using errcode = '22023';
  end if;
  v_ref := p_data ->> 'evidenza';

  -- annata esatta, non millesimato, oppure sconosciuta: tre stati distinti, mai dedotti
  if coalesce(jsonb_typeof(p_data -> 'annata'), 'null') <> 'null' then
    if jsonb_typeof(p_data -> 'annata') <> 'number' or (p_data ->> 'annata')::numeric <> trunc((p_data ->> 'annata')::numeric) then
      raise exception 'catalog: annata non valida' using errcode = '22023';
    end if;
    v_year := (p_data ->> 'annata')::integer;
  end if;
  if coalesce(jsonb_typeof(p_data -> 'non_millesimato'), 'null') <> 'null' then
    if jsonb_typeof(p_data -> 'non_millesimato') <> 'boolean' then
      raise exception 'catalog: indicazione «non millesimato» non valida' using errcode = '22023';
    end if;
    v_nv := (p_data ->> 'non_millesimato')::boolean;
  end if;
  if v_year is not null and v_nv then
    raise exception 'catalog: un vino non millesimato non ha un''annata' using errcode = '22023';
  end if;

  if coalesce(jsonb_typeof(p_data -> 'formato_ml'), 'null') <> 'null' then
    if jsonb_typeof(p_data -> 'formato_ml') <> 'number' or (p_data ->> 'formato_ml')::numeric <> trunc((p_data ->> 'formato_ml')::numeric) then
      raise exception 'catalog: formato non valido' using errcode = '22023';
    end if;
    v_ml := (p_data ->> 'formato_ml')::integer;
  end if;
  if coalesce(jsonb_typeof(p_data -> 'bottiglie_lotto'), 'null') <> 'null' then
    if jsonb_typeof(p_data -> 'bottiglie_lotto') <> 'number' or (p_data ->> 'bottiglie_lotto')::numeric <> trunc((p_data ->> 'bottiglie_lotto')::numeric) then
      raise exception 'catalog: lotto non valido' using errcode = '22023';
    end if;
    v_lot := (p_data ->> 'bottiglie_lotto')::integer;
  end if;

  if coalesce(jsonb_typeof(p_data -> 'valuta'), 'null') <> 'string' then
    raise exception 'catalog: valuta mancante' using errcode = '22023';
  end if;
  v_cur := p_data ->> 'valuta';
  if coalesce(jsonb_typeof(p_data -> 'importo_cents'), 'null') <> 'number' then
    raise exception 'catalog: importo non valido' using errcode = '22023';
  end if;
  v_cents := (p_data ->> 'importo_cents')::numeric;
  if v_cents <> trunc(v_cents) then
    raise exception 'catalog: importo non valido' using errcode = '22023';
  end if;
  if coalesce(jsonb_typeof(p_data -> 'commissioni_asta_cents'), 'null') <> 'null' then
    if jsonb_typeof(p_data -> 'commissioni_asta_cents') <> 'number' then raise exception 'catalog: commissioni non valide' using errcode = '22023'; end if;
    v_premium := (p_data ->> 'commissioni_asta_cents')::numeric;
    if v_premium <> trunc(v_premium) then raise exception 'catalog: commissioni non valide' using errcode = '22023'; end if;
  end if;
  if coalesce(jsonb_typeof(p_data -> 'spedizione_cents'), 'null') <> 'null' then
    if jsonb_typeof(p_data -> 'spedizione_cents') <> 'number' then raise exception 'catalog: spedizione non valida' using errcode = '22023'; end if;
    v_ship := (p_data ->> 'spedizione_cents')::numeric;
    if v_ship <> trunc(v_ship) then raise exception 'catalog: spedizione non valida' using errcode = '22023'; end if;
  end if;
  if coalesce(jsonb_typeof(p_data -> 'imposte_incluse'), 'null') <> 'null' then
    if jsonb_typeof(p_data -> 'imposte_incluse') <> 'boolean' then raise exception 'catalog: indicazione sulle imposte non valida' using errcode = '22023'; end if;
    v_tax := (p_data ->> 'imposte_incluse')::boolean;
  end if;
  if coalesce(jsonb_typeof(p_data -> 'condizione'), 'null') <> 'null' then
    v_cond := p_data ->> 'condizione';
    v_basis := p_data ->> 'condizione_base';
  end if;
  if coalesce(jsonb_typeof(p_data -> 'evento'), 'null') <> 'null' then
    v_event := p_data ->> 'evento';
  end if;
  if coalesce(jsonb_typeof(p_data -> 'osservato_il'), 'null') <> 'string' then
    raise exception 'catalog: data dell''osservazione mancante' using errcode = '22023';
  end if;
  v_when := (p_data ->> 'osservato_il')::timestamptz;
  -- una data futura o impossibile non è un'osservazione
  if v_when > now() + interval '1 day' or v_when < timestamptz '1900-01-01' then
    raise exception 'catalog: data dell''osservazione non valida' using errcode = '22023';
  end if;

  begin
    insert into catalog.price_observations (source_id, source_observation_id, category, wine_id, vintage_year, is_non_vintage,
      format_ml, lot_bottles, currency, amount_cents, tax_included, buyer_premium_cents, shipping_cents, condition,
      condition_basis, evidence_ref, event_key, observed_at, registered_by)
    values (v_source, v_sid, v_category, v_wine, v_year, v_nv, v_ml, v_lot, v_cur, v_cents::bigint, v_tax,
      v_premium::bigint, v_ship::bigint, v_cond, v_basis, v_ref, v_event, v_when, v_actor)
    returning id into v_id;
  exception when unique_violation then
    -- stessa osservazione: replay idempotente; dati diversi sotto lo stesso identificativo: la storia non si riscrive
    select o.* into v_old from catalog.price_observations o where o.source_id = v_source and o.source_observation_id = v_sid;
    if v_old.status = 'revoked' then
      raise exception 'catalog: osservazione revocata: la coppia fonte/identificativo non si riusa' using errcode = 'P0001';
    end if;
    if v_old.category = v_category and v_old.amount_cents = v_cents::bigint and v_old.currency = v_cur
       and v_old.observed_at = v_when and v_old.wine_id = v_wine
       and v_old.vintage_year is not distinct from v_year and v_old.is_non_vintage = v_nv
       and v_old.format_ml is not distinct from v_ml
       and v_old.lot_bottles is not distinct from v_lot and v_old.tax_included is not distinct from v_tax
       and v_old.buyer_premium_cents is not distinct from v_premium::bigint and v_old.shipping_cents is not distinct from v_ship::bigint
       and v_old.condition is not distinct from v_cond and v_old.condition_basis is not distinct from v_basis
       and v_old.event_key is not distinct from v_event and v_old.evidence_ref = v_ref then
      return v_old.id;
    end if;
    raise exception 'catalog: osservazione già registrata con dati diversi' using errcode = 'P0001';
  end;
  perform catalog.record_canonical_event('price_observation_registered', 'price_observation', v_id::text, v_actor,
    jsonb_build_object('category', v_category));
  return v_id;
end;
$$;
revoke all on function catalog.price_observation_register(text, jsonb) from public, anon, authenticated, service_role;
grant execute on function catalog.price_observation_register(text, jsonb) to catalog_loader;

create function catalog.price_observation_revoke(p_actor text, p_id bigint, p_reason text)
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
  perform catalog.record_canonical_event('price_observation_revoked', 'price_observation', p_id::text, v_actor, '{}'::jsonb);
end;
$$;
revoke all on function catalog.price_observation_revoke(text, bigint, text) from public, anon, authenticated, service_role;
grant execute on function catalog.price_observation_revoke(text, bigint, text) to catalog_curator;

-- [4] Interruttore e protezione delle letture -----------------------------------------------------------------------
alter table private.prezzi_settings add column riferimenti_multifonte_enabled boolean not null default false;
comment on column private.prezzi_settings.riferimenti_multifonte_enabled is
  'WI-EXECUTION-15. SPENTO per difetto: le osservazioni esterne non raggiungono la lettura finché la finalità non è approvata.';

alter table private.protezione_letture drop constraint protezione_letture_superficie_check;
alter table private.protezione_letture add constraint protezione_letture_superficie_check
  check (superficie in ('ricerca_vini', 'ricerca_canonica', 'ricerca_caratteristiche', 'prezzi_valutazione'));
insert into private.protezione_letture (superficie, concorrenza_identita, concorrenza_anonimi, concorrenza_utenti,
  anonimo_raffica, anonimo_minuto, utente_raffica, utente_minuto, utente_ora, anonimi_globale_minuto, utenti_globale_minuto)
values ('prezzi_valutazione', 2, 2, 8, 10, 20, 12, 30, 400, 120, 1200);

-- [5] Lettura di UN soggetto: lo stesso contratto per scheda, Cantina e Sommelier --------------------------------------
-- p_interne / p_esterne: quali parti si leggono (due interruttori distinti). Il soggetto è una riga applicativa: o ha già uno
-- storico pubblico, o è nella Cantina di chi chiede (mai il vino privato di un altro).
create function private.prezzi_soggetto_riferimenti(p_slug text, p_ml integer, p_interne boolean, p_esterne boolean, p_limite integer)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_subject record;
  v_link record;
  v_int jsonb := '[]'::jsonb;
  v_ext jsonb := '[]'::jsonb;
  v_altre bigint := 0;
  v_limite integer := least(greatest(coalesce(p_limite, 200), 1), 500);
  v_eff uuid;
begin
  select w.id as wine_id, w.annata into v_subject
    from public.wines w
   where w.slug = left(coalesce(p_slug, ''), 200)
     and (exists (select 1 from public.wine_price_history h where h.wine_id = w.id)
          or exists (select 1 from public.bottle_units bu where bu.wine_id = w.id and bu.owner_id = v_uid and bu.deleted_at is null));
  if v_subject.wine_id is null or v_subject.annata is null or p_ml is null then
    return jsonb_build_object('soggetto', null, 'collegamento', false, 'osservazioni', '[]'::jsonb);
  end if;

  if p_interne then
    select coalesce(jsonb_agg(jsonb_build_object('id', 'i' || o.n,
          'categoria', case o.tipo::text when 'vendita' then 'vendita_vinea' else 'richiesto_vinea' end,
          'centesimi', o.prezzo_cents, 'valuta', o.valuta, 'osservatoIl', o.observed_at, 'fonte', o.fonte::text,
          'vinoId', o.wine_id, 'annata', o.annata, 'nonMillesimato', false, 'formatoMl', catalog.parse_format_ml(o.formato),
          'lottoBottiglie', 1, 'imposteIncluse', null, 'commissioniAstaCents', null, 'spedizioneCents', null,
          'condizione', null, 'condizioneBase', null, 'evento', null) order by o.n), '[]'::jsonb)
      into v_int
      from (select h.*, row_number() over (order by h.tipo desc, h.observed_at desc, h.prezzo_cents, h.formato, h.fonte) as n
              from public.wine_price_history h
             where h.wine_id = v_subject.wine_id and h.annata = v_subject.annata and h.valuta = 'eur'
               and catalog.parse_format_ml(h.formato) = p_ml
               and h.observed_at between now() - interval '17520 hours' and now()
             order by h.tipo desc, h.observed_at desc, h.prezzo_cents, h.formato, h.fonte
             limit v_limite) o;
  end if;

  -- esterne: solo tramite il collegamento canonico APPROVATO di questa riga applicativa
  select l.vintage_id, vt.wine_id as canon_wine, vt.vintage_year, vt.is_non_vintage into v_link
    from catalog.wine_links l join catalog.wine_vintages vt on vt.id = l.vintage_id
   where l.public_wine_id = v_subject.wine_id and l.status = 'active'
     -- una riga applicativa ha SEMPRE un'annata esatta: un collegamento a un'altra annata (o a un non millesimato) è incoerente e non attribuisce nulla
     and vt.vintage_year = v_subject.annata;
  if p_esterne and v_link.vintage_id is not null then
    -- l'identità vigente (dopo le fusioni) e l'insieme dei vini che confluiscono in essa: risolti UNA volta, così il filtro per
    -- wine_id usa l'indice invece di valutare wine_effective() su ogni riga della tabella
    v_eff := catalog.wine_effective(v_link.canon_wine);
  end if;
  if p_esterne and v_link.vintage_id is not null
     and exists (select 1 from catalog.wines cw where cw.id = v_eff and cw.status = 'active') then
    select coalesce(jsonb_agg(jsonb_build_object('id', 'x' || o.id,
          'categoria', o.category, 'centesimi', o.amount_cents, 'valuta', o.currency, 'osservatoIl', o.observed_at,
          'fonte', o.fonte, 'vinoId', v_subject.wine_id, 'annata', o.vintage_year, 'nonMillesimato', o.is_non_vintage,
          'formatoMl', o.format_ml, 'lottoBottiglie', o.lot_bottles, 'imposteIncluse', o.tax_included,
          'commissioniAstaCents', o.buyer_premium_cents, 'spedizioneCents', o.shipping_cents,
          'condizione', o.condition, 'condizioneBase', o.condition_basis, 'evento', o.event_key)
          order by o.observed_at desc, o.id), '[]'::jsonb)
      into v_ext
      from (select x.*, s.name as fonte
              from catalog.price_observations x
              join catalog.sources s on s.id = x.source_id and s.authorization_status = 'authorized'
             where x.status = 'active'
               and x.wine_id in (with recursive m(id) as (select v_eff union all select w.id from catalog.wines w join m on w.merged_into = m.id)
                                 select id from m)
               and catalog.source_purpose_ok(x.source_id, catalog.price_category_purpose(x.category))
               and x.observed_at between now() - interval '17520 hours' and now()
               -- stessa annata esatta e stesso formato: le altre annate e gli altri formati dello stesso vino NON sono questa bottiglia
               and x.vintage_year = v_subject.annata and x.format_ml = p_ml
             order by x.observed_at desc, x.id
             limit v_limite) o;
    -- il conteggio è un indicatore: si ferma a 1000
    select count(*) into v_altre from (
      select 1
        from catalog.price_observations x
        join catalog.sources s on s.id = x.source_id and s.authorization_status = 'authorized'
       where x.status = 'active'
         and x.wine_id in (with recursive m(id) as (select v_eff union all select w.id from catalog.wines w join m on w.merged_into = m.id)
                           select id from m)
         and catalog.source_purpose_ok(x.source_id, catalog.price_category_purpose(x.category))
         and x.observed_at between now() - interval '17520 hours' and now()
         -- IS DISTINCT FROM: un'annata o un formato sconosciuti (nulli) sono «non corrispondenti», non spariscono dal conteggio
         and (x.vintage_year is distinct from v_subject.annata or x.format_ml is distinct from p_ml)
       limit 1000) q;
  end if;

  return jsonb_build_object(
    'soggetto', jsonb_build_object('vinoId', v_subject.wine_id, 'annata', v_subject.annata, 'formatoMl', p_ml, 'valuta', 'eur',
                                   'nonMillesimato', false),
    'collegamento', v_link.vintage_id is not null,
    'nonCorrispondenti', v_altre,
    'osservazioni', v_int || v_ext);
end;
$$;
revoke all on function private.prezzi_soggetto_riferimenti(text, integer, boolean, boolean, integer)
  from public, anon, authenticated, service_role;

create function public.prezzi_vino_riferimenti(p_wine_slug text, p_formato text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_int boolean;
  v_ext boolean;
  v_ml integer := catalog.parse_format_ml(left(coalesce(p_formato, ''), 40));
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'Autenticazione richiesta.' using errcode = '42501';
  end if;
  select coalesce(s.valutazione_utenti_enabled, false), coalesce(s.riferimenti_multifonte_enabled, false)
    into v_int, v_ext from private.prezzi_settings s;
  if brain.is_suspended('globale', 'tutto') or not (coalesce(v_int, false) or coalesce(v_ext, false)) then
    return jsonb_build_object('abilitata', false);
  end if;
  -- il sondaggio dello stato (slug vuoto) non consuma nulla
  if coalesce(p_wine_slug, '') = '' then
    return jsonb_build_object('abilitata', true, 'soggetto', null, 'osservazioni', '[]'::jsonb);
  end if;
  perform private.lettura_consenti('prezzi_valutazione');
  perform private.rate_limit_consume('prezzi-valutazione', 'user:' || v_uid::text, 60, 60);
  return jsonb_build_object('abilitata', true, 'internaAbilitata', v_int, 'esternaAbilitata', v_ext)
         || private.prezzi_soggetto_riferimenti(p_wine_slug, v_ml, v_int, v_ext, 200);
end;
$$;
revoke all on function public.prezzi_vino_riferimenti(text, text) from public, anon, service_role;
grant execute on function public.prezzi_vino_riferimenti(text, text) to authenticated;

-- Cantina: fino a 25 soggetti per chiamata, UNA sola richiesta di rete; i soggetti si leggono dentro la stessa transazione.
create function public.prezzi_cantina_riferimenti(p_voci jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_int boolean;
  v_ext boolean;
  v_uid uuid := auth.uid();
  v jsonb;
  v_out jsonb := '[]'::jsonb;
  v_visti text[] := '{}';
begin
  if v_uid is null then
    raise exception 'Autenticazione richiesta.' using errcode = '42501';
  end if;
  if p_voci is null or jsonb_typeof(p_voci) <> 'array' or jsonb_array_length(p_voci) > 25 then
    raise exception 'Elenco non valido: al massimo 25 voci.' using errcode = '22023';
  end if;
  select coalesce(s.valutazione_utenti_enabled, false), coalesce(s.riferimenti_multifonte_enabled, false)
    into v_int, v_ext from private.prezzi_settings s;
  if brain.is_suspended('globale', 'tutto') or not (coalesce(v_int, false) or coalesce(v_ext, false)) then
    return jsonb_build_object('abilitata', false);
  end if;
  if jsonb_array_length(p_voci) = 0 then
    return jsonb_build_object('abilitata', true, 'voci', '[]'::jsonb);
  end if;
  perform private.lettura_consenti('prezzi_valutazione');
  perform private.rate_limit_consume('prezzi-valutazione', 'user:' || v_uid::text, 60, 60);
  for v in select * from jsonb_array_elements(p_voci) loop
    if jsonb_typeof(v) <> 'object' or coalesce(jsonb_typeof(v -> 'slug'), 'null') <> 'string' or coalesce(jsonb_typeof(v -> 'formato'), 'null') <> 'string' then
      raise exception 'Voce non valida.' using errcode = '22023';
    end if;
    -- la stessa voce ripetuta si legge una volta sola: il server non si fida del client per il costo della chiamata
    if (left(v ->> 'slug', 200) || '|' || left(v ->> 'formato', 40)) = any (v_visti) then
      continue;
    end if;
    v_visti := v_visti || (left(v ->> 'slug', 200) || '|' || left(v ->> 'formato', 40));
    v_out := v_out || jsonb_build_array(
      jsonb_build_object('slug', left(v ->> 'slug', 200), 'formato', left(v ->> 'formato', 40))
      || private.prezzi_soggetto_riferimenti(v ->> 'slug', catalog.parse_format_ml(left(v ->> 'formato', 40)), v_int, v_ext, 200));
  end loop;
  return jsonb_build_object('abilitata', true, 'internaAbilitata', v_int, 'esternaAbilitata', v_ext, 'voci', v_out);
end;
$$;
revoke all on function public.prezzi_cantina_riferimenti(jsonb) from public, anon, service_role;
grant execute on function public.prezzi_cantina_riferimenti(jsonb) to authenticated;

do $verifica$
begin
  if catalog.promotion_logic_fingerprint('lwin-conservative-v1') is null then
    raise exception 'WI-EXECUTION-15 C: una dipendenza dell''impronta non esiste più';
  end if;
end $verifica$;

notify pgrst, 'reload schema';
