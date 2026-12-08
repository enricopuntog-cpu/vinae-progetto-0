-- WI-EXECUTION-12 E — identità canonica multi-fonte.
--
-- UN SOLO catalogo canonico di identità di vino (`catalog.wines`), indipendente da una fonte specifica. LWIN è
-- l'identificativo autorevole di UNA fonte (`LIVEX-LWIN7`); un vino nato da un'altra fonte non ha un LWIN inventato:
-- è un'identità nativa (`origin = 'manual'`, `lwin7 null`), esattamente come già prevede il percorso nativo di
-- WI-007/WI-011, e può ricevere il LWIN ufficiale una sola volta (`assign_official_lwin`) se e quando esiste.
--
-- Cosa si aggiunge (e cosa no):
--   * NESSUNA tabella canonica parallela (niente `external_wines`): le sole tabelle nuove sono l'accessorio
--     «identificatori esterni» (chi, quale fonte e quale record identifica quale vino, con prova) e le regole di
--     ingresso per fonte (una regola in bozza non fa entrare nulla).
--   * Lo staging resta quello generico (`begin_import_run` → `stage_source_records` → `finish_import_run`): rifiuta già
--     una fonte non autorizzata. Questa migrazione non lo tocca.
--   * NON si tocca nessuna delle funzioni né dei trigger coperti da `catalog.promotion_logic_fingerprint` (verificato da
--     `wi012e_*`): l'impronta `lwin-conservative-v1` e la promozione LWIN restano identiche byte per byte.
--   * Nessun download, nessun crawler, nessun contatto con fonti esterne: sono funzioni di database. ELID, BC Liquor e
--     TTB restano inattive: nessuna riga in `catalog.sources`, nessuna regola.
--   * Niente è acceso in Production da questa migrazione: nessuna regola approvata, nessuna fonte nuova.

-- ---------------------------------------------------------------------------------------------- regole per fonte
create table if not exists catalog.source_ingest_rules (
  id           bigint generated always as identity primary key,
  source_id    uuid not null references catalog.sources (id),
  version      text not null check (length(btrim(version)) between 1 and 60),
  description  text not null check (length(btrim(description)) > 0),
  status       text not null default 'draft' check (status in ('draft', 'approved', 'retired')),
  approved_by  text,
  approved_at  timestamptz,
  created_at   timestamptz not null default now(),
  unique (source_id, version),
  check (status <> 'draft' or (approved_by is null and approved_at is null)),
  check (status <> 'approved' or (approved_by is not null and length(btrim(approved_by)) > 0 and approved_at is not null))
);
comment on table catalog.source_ingest_rules is
  'WI-EXECUTION-12 E: regola con cui una fonte può dare identità al catalogo. Bozza: non fa entrare nulla. Approvata: solo da un esecutore identificato.';

create or replace function catalog.source_ingest_rules_guard()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'catalog: una regola di fonte non si cancella (si ritira)' using errcode = '55000';
  end if;
  if tg_op = 'INSERT' then
    if new.status <> 'draft' then
      raise exception 'catalog: una regola nasce in bozza' using errcode = '55000';
    end if;
    return new;
  end if;
  if new.id <> old.id or new.source_id <> old.source_id or new.version <> old.version or new.created_at <> old.created_at
     or new.description <> old.description then
    raise exception 'catalog: fonte, versione e descrizione di una regola non sono modificabili' using errcode = '55000';
  end if;
  if not ((old.status = 'draft' and new.status in ('draft', 'approved'))
          or (old.status = 'approved' and new.status in ('approved', 'retired'))
          or (old.status = 'retired' and new.status = 'retired')) then
    raise exception 'catalog: passaggio di stato della regola non ammesso (% → %)', old.status, new.status using errcode = '55000';
  end if;
  if old.status <> 'draft' and (new.approved_by is distinct from old.approved_by or new.approved_at is distinct from old.approved_at) then
    raise exception 'catalog: l''approvazione di una regola non si modifica' using errcode = '55000';
  end if;
  return new;
end;
$$;
drop trigger if exists source_ingest_rules_guard on catalog.source_ingest_rules;
create trigger source_ingest_rules_guard before insert or update or delete on catalog.source_ingest_rules
  for each row execute function catalog.source_ingest_rules_guard();

-- ---------------------------------------------------------------------------------------------- identificatori esterni
create table if not exists catalog.external_identifiers (
  id               bigint generated always as identity primary key,
  scheme           text not null check (scheme ~ '^[a-z][a-z0-9_]{1,30}$'),
  value            text not null check (length(value) between 1 and 128),
  wine_id          uuid not null references catalog.wines (id),
  vintage_id       uuid references catalog.wine_vintages (id),
  format_id        uuid references catalog.wine_formats (id),
  source_id        uuid not null references catalog.sources (id),
  source_record_id bigint references catalog.source_records (id),
  how              text not null check (how in ('created', 'linked')),
  status           text not null default 'active' check (status in ('active', 'revoked')),
  evidence         jsonb not null default '{}'::jsonb check (jsonb_typeof(evidence) = 'object' and pg_column_size(evidence) <= 4096),
  linked_by        text not null check (length(btrim(linked_by)) > 0),
  linked_at        timestamptz not null default now(),
  revoked_by       text,
  revoked_at       timestamptz,
  revoke_reason    text,
  check ((status = 'revoked') = (revoked_at is not null and revoked_by is not null and length(btrim(coalesce(revoke_reason, ''))) > 0))
);
comment on table catalog.external_identifiers is
  'WI-EXECUTION-12 E: quale record di quale fonte identifica quale identità canonica. Un identificativo di fonte identifica UN vino; un vino può averne molti (fonti diverse). Append-only salvo la revoca.';
-- Un record di una fonte identifica un solo vino alla volta (ma un vino può avere più identificativi, di fonti diverse).
create unique index if not exists external_identifiers_source_record_active_key
  on catalog.external_identifiers (source_id, value) where scheme = 'source_record' and status = 'active';
create index if not exists external_identifiers_wine_idx on catalog.external_identifiers (wine_id);
create index if not exists external_identifiers_source_idx on catalog.external_identifiers (source_id, status);
create index if not exists external_identifiers_vintage_idx on catalog.external_identifiers (vintage_id) where vintage_id is not null;
create index if not exists external_identifiers_format_idx on catalog.external_identifiers (format_id) where format_id is not null;
create index if not exists external_identifiers_record_idx on catalog.external_identifiers (source_record_id) where source_record_id is not null;

create or replace function catalog.external_identifiers_guard()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'catalog: un identificativo esterno non si cancella (si revoca)' using errcode = '55000';
  end if;
  if tg_op = 'INSERT' then
    if new.status <> 'active' then
      raise exception 'catalog: un identificativo nasce attivo' using errcode = '55000';
    end if;
    if (select w.status from catalog.wines w where w.id = new.wine_id) is distinct from 'active' then
      raise exception 'catalog: l''identità deve esistere ed essere attiva' using errcode = 'P0002';
    end if;
    if (select s.authorization_status from catalog.sources s where s.id = new.source_id) is distinct from 'authorized' then
      raise exception 'catalog: fonte non autorizzata' using errcode = '42501';
    end if;
    if new.source_record_id is not null and not exists (
         select 1 from catalog.source_records r where r.id = new.source_record_id and r.source_id = new.source_id and r.external_id = new.value) then
      raise exception 'catalog: il record di fonte non corrisponde alla fonte e all''identificativo indicati' using errcode = '23514';
    end if;
    return new;
  end if;
  if new.id <> old.id or new.scheme <> old.scheme or new.value <> old.value or new.wine_id <> old.wine_id
     or new.vintage_id is distinct from old.vintage_id or new.format_id is distinct from old.format_id
     or new.source_id <> old.source_id or new.source_record_id is distinct from old.source_record_id
     or new.how <> old.how or new.evidence <> old.evidence or new.linked_by <> old.linked_by or new.linked_at <> old.linked_at then
    raise exception 'catalog: identificativo, identità, fonte e prova non sono modificabili' using errcode = '55000';
  end if;
  if old.status = 'revoked' and (new.status <> 'revoked' or new.revoked_at is distinct from old.revoked_at
                                  or new.revoked_by is distinct from old.revoked_by or new.revoke_reason is distinct from old.revoke_reason) then
    raise exception 'catalog: una revoca è definitiva' using errcode = '55000';
  end if;
  return new;
end;
$$;
drop trigger if exists external_identifiers_guard on catalog.external_identifiers;
create trigger external_identifiers_guard before insert or update or delete on catalog.external_identifiers
  for each row execute function catalog.external_identifiers_guard();

alter table catalog.source_ingest_rules enable row level security;
alter table catalog.external_identifiers enable row level security;
revoke all on catalog.source_ingest_rules, catalog.external_identifiers from public, anon, authenticated;
grant select on catalog.source_ingest_rules, catalog.external_identifiers to catalog_curator;

-- ---------------------------------------------------------------------------------------------- lettura
/** Segue le fusioni fino all'identità vigente (al massimo 16 passi: più di così è un dato corrotto, non una catena). */
create or replace function catalog.wine_effective(p_wine_id uuid)
returns uuid language plpgsql stable set search_path = '' as $$
declare
  v_id uuid := p_wine_id;
  v_next uuid;
  i integer := 0;
begin
  loop
    select w.merged_into into v_next from catalog.wines w where w.id = v_id;
    exit when v_next is null or i >= 16;
    v_id := v_next;
    i := i + 1;
  end loop;
  return v_id;
end;
$$;

create or replace view catalog.wine_source_identifiers with (security_invoker = on) as
select e.id, e.wine_id, catalog.wine_effective(e.wine_id) as effective_wine_id, w.status as wine_status,
       e.scheme, e.value, s.code as source_code, s.authorization_status as source_status,
       e.how, e.status, e.evidence, e.linked_by, e.linked_at, e.revoked_at, e.revoke_reason
  from catalog.external_identifiers e
  join catalog.wines w on w.id = e.wine_id
  join catalog.sources s on s.id = e.source_id;

/** Identità native nate da una fonte poi revocata e rimaste senza altri identificativi attivi: da riesaminare. */
create or replace view catalog.source_revocation_review with (security_invoker = on) as
select w.id as wine_id, w.name, w.origin, w.lwin7, s.code as source_code
  from catalog.wines w
  join catalog.external_identifiers e on e.wine_id = w.id and e.how = 'created'
  join catalog.sources s on s.id = e.source_id and s.authorization_status = 'revoked'
 where w.status = 'active'
   and not exists (select 1 from catalog.external_identifiers a where a.wine_id = w.id and a.status = 'active');

revoke all on function catalog.wine_effective(uuid) from public, anon, authenticated;
grant execute on function catalog.wine_effective(uuid) to catalog_curator;
revoke all on catalog.wine_source_identifiers, catalog.source_revocation_review from public, anon, authenticated;
grant select on catalog.wine_source_identifiers, catalog.source_revocation_review to catalog_curator;

-- ---------------------------------------------------------------------------------------------- regole: registro e approvazione
create or replace function catalog.source_rule_register(p_source_code text, p_version text, p_description text, p_actor text)
returns bigint language plpgsql security definer set search_path = '' as $$
declare
  v_actor text := catalog.require_actor(p_actor);
  v_source uuid;
  v_id bigint;
begin
  select id into v_source from catalog.sources where code = p_source_code;
  if v_source is null then
    raise exception 'catalog: fonte sconosciuta' using errcode = 'P0002';
  end if;
  insert into catalog.source_ingest_rules (source_id, version, description) values (v_source, p_version, p_description)
  returning id into v_id;
  perform catalog.record_canonical_event('source_rule_register', 'source_rule', v_id::text, v_actor, jsonb_build_object('source', p_source_code, 'version', p_version));
  return v_id;
end;
$$;

create or replace function catalog.source_rule_approve(p_source_code text, p_version text, p_actor text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_actor text := catalog.require_actor(p_actor);
  v_source uuid;
  v_n integer;
begin
  select id into v_source from catalog.sources where code = p_source_code;
  if v_source is null then
    raise exception 'catalog: fonte sconosciuta' using errcode = 'P0002';
  end if;
  update catalog.source_ingest_rules set status = 'approved', approved_by = v_actor, approved_at = now()
   where source_id = v_source and version = p_version and status = 'draft';
  get diagnostics v_n = row_count;
  if v_n <> 1 then
    raise exception 'catalog: nessuna regola in bozza con questa versione' using errcode = 'P0002';
  end if;
  perform catalog.record_canonical_event('source_rule_approve', 'source_rule', p_source_code || ':' || p_version, v_actor, '{}'::jsonb);
end;
$$;

-- ---------------------------------------------------------------------------------------------- anteprima (nessuna scrittura)
create or replace function catalog.source_wine_preview(p_source_code text, p_external_id text, p_producer_id uuid, p_name text)
returns jsonb language plpgsql stable set search_path = '' as $
declare
  v_source catalog.sources%rowtype;
  v_rec catalog.source_records%rowtype;
  v_linked record;
  v_key text := catalog.fold_text(p_name);
  v_matches jsonb;
  v_evidence jsonb := '{}'::jsonb;
begin
  if p_external_id is null or length(btrim(p_external_id)) = 0 then
    return jsonb_build_object('decision', 'blocked', 'reason', 'identifier_missing');
  end if;
  select * into v_source from catalog.sources where code = p_source_code;
  if not found then
    return jsonb_build_object('decision', 'blocked', 'reason', 'source_unknown');
  end if;
  if v_source.authorization_status <> 'authorized' then
    return jsonb_build_object('decision', 'blocked', 'reason', 'source_not_authorized', 'source_status', v_source.authorization_status);
  end if;
  if not exists (select 1 from catalog.source_ingest_rules r where r.source_id = v_source.id and r.status = 'approved') then
    return jsonb_build_object('decision', 'blocked', 'reason', 'rule_not_approved');
  end if;
  select * into v_rec from catalog.source_records where source_id = v_source.id and external_id = p_external_id;
  if not found then
    return jsonb_build_object('decision', 'blocked', 'reason', 'record_missing');
  end if;
  if v_rec.removed_from_source_at is not null then
    return jsonb_build_object('decision', 'blocked', 'reason', 'record_removed');
  end if;
  if v_rec.scope <> 'wine' then
    return jsonb_build_object('decision', 'blocked', 'reason', 'record_not_wine');
  end if;
  v_evidence := jsonb_build_object('source', v_source.code, 'external_id', v_rec.external_id, 'source_record_id', v_rec.id,
                                   'content_hash', v_rec.content_hash, 'revision', v_rec.revision, 'record_status', v_rec.status);

  select e.wine_id, catalog.wine_effective(e.wine_id) as effective into v_linked
    from catalog.external_identifiers e
   where e.source_id = v_source.id and e.value = p_external_id and e.scheme = 'source_record' and e.status = 'active';
  if found then
    return jsonb_build_object('decision', 'already_linked', 'wine_id', v_linked.wine_id, 'effective_wine_id', v_linked.effective, 'evidence', v_evidence);
  end if;

  if v_key is null then
    return jsonb_build_object('decision', 'blocked', 'reason', 'name_empty', 'evidence', v_evidence);
  end if;
  if (select status from catalog.producers where id = p_producer_id) is distinct from 'active' then
    return jsonb_build_object('decision', 'blocked', 'reason', 'producer_invalid', 'evidence', v_evidence);
  end if;
  -- Omonimi: lo stesso nome di un ALTRO produttore è un altro vino (legittimo). Lo stesso produttore e lo stesso nome è
  -- un possibile doppione: non si crea, si manda alla curatela.
  select coalesce(jsonb_agg(w.id order by w.created_at), '[]'::jsonb) into v_matches
    from catalog.wines w where w.producer_id = p_producer_id and w.name_key = v_key and w.status = 'active';
  if jsonb_array_length(v_matches) > 0 then
    return jsonb_build_object('decision', 'possible_duplicate', 'matches', v_matches, 'evidence', v_evidence);
  end if;
  return jsonb_build_object('decision', 'create_identity', 'evidence', v_evidence);
end;
$$;

-- ---------------------------------------------------------------------------------------------- porta unica
create or replace function catalog.source_wine_resolve(
  p_source_code text, p_external_id text, p_decision text,
  p_producer_id uuid default null, p_name text default null, p_colour text default null, p_wine_type text default null,
  p_sub_type text default null, p_designation text default null, p_classification text default null,
  p_territory_id bigint default null, p_wine_id uuid default null, p_note text default null, p_actor text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_actor text := catalog.require_actor(p_actor);
  v_prev jsonb;
  v_decision text;
  v_source uuid;
  v_record bigint;
  v_wine uuid;
  v_target catalog.wines%rowtype;
  v_existing uuid;
begin
  if p_decision not in ('create', 'link') then
    raise exception 'catalog: decisione non valida (create|link)' using errcode = '22023';
  end if;
  if p_note is null or length(btrim(p_note)) = 0 then
    raise exception 'catalog: serve una nota che motivi la decisione' using errcode = '22023';
  end if;
  if p_external_id is null or length(btrim(p_external_id)) = 0 then
    raise exception 'catalog: il record non ha un identificativo' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtext('catalog.source_wine:' || coalesce(p_source_code, '') || ':' || p_external_id));

  v_prev := catalog.source_wine_preview(p_source_code, p_external_id, coalesce(p_producer_id, (select producer_id from catalog.wines where id = p_wine_id)), coalesce(p_name, (select name from catalog.wines where id = p_wine_id)));
  v_decision := v_prev ->> 'decision';
  if v_decision = 'blocked' then
    raise exception 'catalog: record di fonte non ammesso (%)', v_prev ->> 'reason'
      using errcode = case when v_prev ->> 'reason' in ('source_not_authorized', 'rule_not_approved') then '42501' when v_prev ->> 'reason' in ('source_unknown', 'record_missing') then 'P0002' else '22023' end;
  end if;
  select id into v_source from catalog.sources where code = p_source_code;
  v_record := (v_prev -> 'evidence' ->> 'source_record_id')::bigint;

  if v_decision = 'already_linked' then
    v_existing := (v_prev ->> 'wine_id')::uuid;
    if p_decision = 'link' and p_wine_id is not null and catalog.wine_effective(p_wine_id) is distinct from (v_prev ->> 'effective_wine_id')::uuid then
      raise exception 'catalog: l''identificativo è già collegato a un''altra identità' using errcode = '23505';
    end if;
    return jsonb_build_object('state', 'already_linked', 'replay', true, 'wine_id', v_existing, 'effective_wine_id', v_prev ->> 'effective_wine_id');
  end if;

  if p_decision = 'link' then
    select * into v_target from catalog.wines where id = p_wine_id;
    if not found or v_target.status <> 'active' then
      raise exception 'catalog: l''identità di destinazione deve esistere ed essere attiva' using errcode = 'P0002';
    end if;
    insert into catalog.external_identifiers (scheme, value, wine_id, source_id, source_record_id, how, evidence, linked_by)
    values ('source_record', p_external_id, p_wine_id, v_source, v_record, 'linked', (v_prev -> 'evidence') || jsonb_build_object('note', left(btrim(p_note), 500)), v_actor);
    perform catalog.record_canonical_event('source_wine_resolve', 'wine', p_wine_id::text, v_actor,
      jsonb_build_object('state', 'linked', 'source', p_source_code, 'external_id', p_external_id, 'source_record_id', v_record));
    return jsonb_build_object('state', 'linked', 'replay', false, 'wine_id', p_wine_id);
  end if;

  -- create
  if v_decision = 'possible_duplicate' then
    insert into catalog.import_findings (run_id, source_id, external_id, kind, detail)
    select r.changed_in_run, v_source, p_external_id, 'possible_duplicate',
           jsonb_build_object('matches', v_prev -> 'matches', 'proposed_name', left(btrim(p_name), 200), 'producer_id', p_producer_id, 'origin', 'source_wine_resolve')
      from catalog.source_records r where r.id = v_record
    on conflict (source_id, finding_key) do nothing; -- la chiave generata è (tipo, record): una sola segnalazione per record
    perform catalog.record_canonical_event('source_wine_resolve', 'source_record', v_record::text, v_actor,
      jsonb_build_object('source', p_source_code, 'external_id', p_external_id, 'matches', v_prev -> 'matches'));
    return jsonb_build_object('state', 'possible_duplicate', 'replay', false, 'matches', v_prev -> 'matches');
  end if;

  v_wine := catalog.add_manual_wine(p_producer_id, p_name, p_colour, p_wine_type, p_sub_type, p_designation, p_classification, p_territory_id,
                                    left(btrim(p_note), 400) || ' [fonte ' || p_source_code || ' ' || p_external_id || ']', v_actor);
  insert into catalog.external_identifiers (scheme, value, wine_id, source_id, source_record_id, how, evidence, linked_by)
  values ('source_record', p_external_id, v_wine, v_source, v_record, 'created', (v_prev -> 'evidence') || jsonb_build_object('note', left(btrim(p_note), 500)), v_actor);
  perform catalog.record_canonical_event('source_wine_resolve', 'wine', v_wine::text, v_actor,
    jsonb_build_object('source', p_source_code, 'external_id', p_external_id, 'source_record_id', v_record));
  return jsonb_build_object('state', 'created', 'replay', false, 'wine_id', v_wine);
end;
$$;

-- ---------------------------------------------------------------------------------------------- revoca della fonte
create or replace function catalog.source_revoke(p_source_code text, p_reason text, p_actor text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_actor text := catalog.require_actor(p_actor);
  v_source uuid;
  v_n integer;
begin
  if p_reason is null or length(btrim(p_reason)) = 0 then
    raise exception 'catalog: serve la ragione della revoca' using errcode = '22023';
  end if;
  select id into v_source from catalog.sources where code = p_source_code for update;
  if v_source is null then
    raise exception 'catalog: fonte sconosciuta' using errcode = 'P0002';
  end if;
  update catalog.sources set authorization_status = 'revoked' where id = v_source;
  update catalog.source_ingest_rules set status = 'retired' where source_id = v_source and status in ('approved');
  update catalog.external_identifiers set status = 'revoked', revoked_at = now(), revoked_by = v_actor, revoke_reason = left(btrim(p_reason), 500)
   where source_id = v_source and status = 'active';
  get diagnostics v_n = row_count;
  perform catalog.record_canonical_event('source_revoke', 'source', p_source_code, v_actor, jsonb_build_object('external_ids_revoked', v_n));
  return jsonb_build_object('source', p_source_code, 'external_ids_revoked', v_n);
end;
$$;

revoke all on function catalog.source_rule_register(text, text, text, text), catalog.source_rule_approve(text, text, text),
  catalog.source_wine_preview(text, text, uuid, text),
  catalog.source_wine_resolve(text, text, text, uuid, text, text, text, text, text, text, bigint, uuid, text, text),
  catalog.source_revoke(text, text, text) from public, anon, authenticated;
grant execute on function catalog.source_rule_register(text, text, text, text), catalog.source_rule_approve(text, text, text),
  catalog.source_wine_preview(text, text, uuid, text),
  catalog.source_wine_resolve(text, text, text, uuid, text, text, text, text, text, text, bigint, uuid, text, text),
  catalog.source_revoke(text, text, text) to catalog_curator;

-- Le funzioni di guardia sono interne: nessun EXECUTE a PUBLIC (la superficie del catalogo è verificata da surface_audit).
revoke all on function catalog.source_ingest_rules_guard(), catalog.external_identifiers_guard() from public, anon, authenticated;
