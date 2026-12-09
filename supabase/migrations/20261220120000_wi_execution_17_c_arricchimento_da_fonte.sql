-- WI-EXECUTION-17 [C] — arricchimento dalla fonte al catalogo canonico, di punta in punta, SENZA scritture sul canonico non decise dal curatore.
--
-- Chiude tre lacune di WI-EXECUTION-16, verificate sul banco isolato:
--   (1) una proposta portava SOLO produttore, nome, paese, regione, denominazione, LWIN: annata, non millesimato, formato e tipo
--       che la fonte dichiara non arrivavano mai al curatore. Ora viaggiano (campi ammessi dal cancello comune delle proposte), solo
--       se documentati: un'annata ricavata dal nome («name_suffix_unverified») NON viaggia; nulla è dedotto.
--   (2) un record CONFERMATO su un'identità canonica non produceva alcuna proposta: l'identità esisteva, ma le sue annate e i suoi
--       formati dichiarati dalla fonte restavano fuori. Ora (solo se il record porta annata, NV o formato) nasce una proposta di
--       arricchimento «collega»: decide il curatore, che crea l'annata/formato sotto l'identità esistente.
--   (3) la proposta non era legata alla REVISIONE del record che l'aveva generata: se la fonte cambiava o ritirava il record, la proposta
--       aperta restava com'era e il curatore poteva approvare dati superati. Ora ogni proposta porta la sua evidenza (record, revisione,
--       impronta); un record cambiato, ritirato o di fonte non più autorizzata rende la proposta «da riesaminare» e l'approvazione
--       è RIFIUTATA finché non si rigenera. L'approvazione collega il record di fonte all'identità (identificativo `source_record`).
--
-- Non cambia: le 13 funzioni dell'impronta di promozione LWIN, le tabelle esistenti, la proiezione (spenta), le regole di ingresso.
-- Nessun vino creato o collegato senza la decisione del curatore. Nessuna riga inserita da questa migrazione.

-- [1] evidenza della proposta -------------------------------------------------------------------------------------------------
create table if not exists catalog.source_proposal_evidence (
  contribution_id bigint primary key references catalog.contributions (id),
  source_id uuid not null references catalog.sources (id),
  external_id text not null check (length(external_id) between 1 and 64),
  source_record_id bigint not null references catalog.source_records (id),
  revision integer not null check (revision >= 1),
  content_hash text not null check (length(content_hash) = 64),
  proposal_class text not null check (proposal_class ~ '^[a-z_]{3,40}$'),
  state text not null default 'current' check (state in ('current', 'stale_changed', 'stale_retired', 'stale_source')),
  state_at timestamptz not null default now(),
  bound_identifier_id bigint references catalog.external_identifiers (id),
  created_at timestamptz not null default now()
);
create index if not exists source_proposal_evidence_record_idx on catalog.source_proposal_evidence (source_record_id);
create index if not exists source_proposal_evidence_source_idx on catalog.source_proposal_evidence (source_id, state);
create index if not exists source_proposal_evidence_identifier_idx on catalog.source_proposal_evidence (bound_identifier_id) where bound_identifier_id is not null;
alter table catalog.source_proposal_evidence enable row level security;
revoke all on catalog.source_proposal_evidence from public, anon, authenticated, service_role, catalog_loader, catalog_curator;
-- la lettura passa dalle funzioni SECURITY DEFINER di sotto: il curatore non legge le tabelle delle proposte (WI-011)
comment on table catalog.source_proposal_evidence is
  'WI-EXECUTION-17: evidenza (record di fonte, revisione, impronta) di ogni proposta nata da una fonte. Solo funzioni SECURITY DEFINER.';

-- [2] la proposta è ancora aggiornata rispetto al suo record? (letta dal vivo, mai dalla copia salvata) ---------------------------
create or replace function catalog.source_proposal_current_state(p_contribution_id bigint)
returns text language sql stable security definer set search_path = '' as $$
  select case when s.authorization_status <> 'authorized' then 'stale_source'
              when r.removed_from_source_at is not null then 'stale_retired'
              when r.content_hash <> e.content_hash then 'stale_changed'
              else 'current' end
    from catalog.source_proposal_evidence e
    join catalog.sources s on s.id = e.source_id
    join catalog.source_records r on r.id = e.source_record_id
   where e.contribution_id = p_contribution_id;
$$;

-- porta dell'approvazione: una proposta da fonte non aggiornata non si approva (si rigenera); una proposta senza evidenza passa
create or replace function catalog.source_proposal_assert_current(p_contribution_id bigint)
returns void language plpgsql stable security definer set search_path = '' as $$
declare v_state text := catalog.source_proposal_current_state(p_contribution_id);
begin
  if v_state is not null and v_state <> 'current' then
    raise exception 'catalog: proposta da riesaminare (%): il record di fonte è cambiato, ritirato o la fonte non è più autorizzata', v_state
      using errcode = '55000';
  end if;
end;
$$;

-- riesame: marca lo stato delle proposte APERTE nate da una fonte. Idempotente. Non chiude nulla, non scrive sul canonico.
create or replace function catalog.source_proposals_reexamine(p_source_code text, p_limit integer default 200, p_actor text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor text := catalog.require_actor(p_actor);
  v_source uuid;
  v_limit integer := least(greatest(coalesce(p_limit, 200), 1), 1000);
  v_row record;
  v_new text;
  v_counts jsonb := '{"current":0,"stale_changed":0,"stale_retired":0,"stale_source":0}'::jsonb;
  v_changed integer := 0;
  v_ids jsonb := '[]'::jsonb;
begin
  select id into v_source from catalog.sources where code = p_source_code;
  if v_source is null then
    raise exception 'catalog: fonte sconosciuta' using errcode = 'P0002';
  end if;
  for v_row in
    select e.contribution_id, e.state
      from catalog.source_proposal_evidence e join catalog.contributions c on c.id = e.contribution_id
     where e.source_id = v_source and c.status = 'aperta'
     order by e.contribution_id limit v_limit
  loop
    v_new := catalog.source_proposal_current_state(v_row.contribution_id);
    v_counts := jsonb_set(v_counts, array[v_new], to_jsonb((v_counts ->> v_new)::integer + 1));
    if v_new is distinct from v_row.state then
      update catalog.source_proposal_evidence set state = v_new, state_at = now() where contribution_id = v_row.contribution_id;
      v_changed := v_changed + 1;
    end if;
    if v_new <> 'current' and jsonb_array_length(v_ids) < 100 then
      v_ids := v_ids || jsonb_build_object('contribution_id', v_row.contribution_id, 'state', v_new);
    end if;
  end loop;
  perform catalog.record_canonical_event('source_proposals_reexamine', 'source', p_source_code, v_actor,
    jsonb_build_object('counts', v_counts, 'changed', v_changed));
  return jsonb_build_object('source', p_source_code, 'counts', v_counts, 'changed', v_changed, 'to_reexamine', v_ids);
end;
$$;

-- all'approvazione: il record di fonte si lega all'identità decisa dal curatore (identificativo `source_record`, con la prova)
create or replace function catalog.source_proposal_bind(p_contribution_id bigint, p_wine_id uuid, p_how text, p_actor text)
returns bigint language plpgsql volatile security definer set search_path = '' as $$
declare
  v_e catalog.source_proposal_evidence%rowtype;
  v_id bigint;
begin
  select * into v_e from catalog.source_proposal_evidence where contribution_id = p_contribution_id for update;
  if not found or v_e.bound_identifier_id is not null then
    return v_e.bound_identifier_id;
  end if;
  -- il record è già collegato (attivo) alla stessa identità: nulla da scrivere, si registra solo il riferimento
  select e.id into v_id from catalog.external_identifiers e
   where e.source_id = v_e.source_id and e.scheme = 'source_record' and e.value = v_e.external_id and e.status = 'active' and e.wine_id = p_wine_id;
  if v_id is null then
    insert into catalog.external_identifiers (scheme, value, wine_id, source_id, source_record_id, how, evidence, linked_by)
    values ('source_record', v_e.external_id, p_wine_id, v_e.source_id, v_e.source_record_id, p_how,
            jsonb_build_object('source_record_id', v_e.source_record_id, 'revision', v_e.revision, 'content_hash', v_e.content_hash,
                               'contribution_id', p_contribution_id, 'proposal_class', v_e.proposal_class),
            p_actor)
    returning id into v_id;
  end if;
  update catalog.source_proposal_evidence set bound_identifier_id = v_id where contribution_id = p_contribution_id;
  return v_id;
end;
$$;

-- [3] generatore di proposte: stessa procedura di WI-EXECUTION-16, con dati d'annata/formato/tipo, arricchimento e evidenza ----------
create or replace function catalog.source_proposals_generate(p_source_code text, p_limit integer, p_after bigint, p_actor text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor text := catalog.require_actor(p_actor);
  v_source catalog.sources%rowtype;
  v_limit integer := least(greatest(coalesce(p_limit, 100), 1), 1000);
  v_after bigint := greatest(coalesce(p_after, 0), 0);
  v_rec record;
  v_m jsonb;
  v_class text;
  v_proposal_class text;
  v_ref text;
  v_data jsonb;
  v_contribution record;
  v_classes jsonb := '{}'::jsonb;
  v_considered integer := 0;
  v_created integer := 0;
  v_existing integer := 0;
  v_rejected integer := 0;
  v_no_name integer := 0;
  v_enrich_nothing integer := 0;
  v_rejected_codes jsonb := '{}'::jsonb;
  v_state text;
  v_last bigint := v_after;
  v_more boolean := false;
  v_p jsonb;
  v_explicit boolean;
  v_has_vintage boolean;
begin
  -- la riga della fonte in condivisione: una revoca concorrente o precede (e si vede qui) o segue
  select * into v_source from catalog.sources where code = p_source_code for share;
  if not found then
    raise exception 'catalog: fonte sconosciuta' using errcode = 'P0002';
  end if;
  if v_source.authorization_status <> 'authorized' then
    raise exception 'catalog: fonte non autorizzata' using errcode = '42501';
  end if;
  if not exists (select 1 from catalog.source_ingest_rules r where r.source_id = v_source.id and r.status = 'approved') then
    raise exception 'catalog: nessuna regola di ingresso approvata per la fonte' using errcode = '42501';
  end if;

  for v_rec in
    select r.id, r.external_id, r.payload, r.revision, r.content_hash
      from catalog.source_records r
     where r.source_id = v_source.id and r.id > v_after and r.removed_from_source_at is null and r.scope = 'wine'
     order by r.id
     limit v_limit + 1
  loop
    if v_considered >= v_limit then
      v_more := true;
      exit;
    end if;
    v_considered := v_considered + 1;
    v_last := v_rec.id;
    begin
      v_m := catalog.source_record_match(p_source_code, v_rec.external_id);
    exception when others then
      get stacked diagnostics v_state = returned_sqlstate;
      -- un errore transitorio (blocchi, serializzazione, annullamento) risale: la corsa si ripete; un payload malformato si conta
      if v_state in ('40001', '40P01', '55P03', '57014', '57P01') then
        raise;
      end if;
      v_m := jsonb_build_object('decision', 'match_error');
    end;
    v_class := v_m ->> 'decision';
    v_classes := jsonb_set(v_classes, array[v_class], to_jsonb(coalesce((v_classes ->> v_class)::integer, 0) + 1));
    v_p := v_rec.payload;
    -- l'annata (o «non millesimato») viaggia SOLO se la fonte la dichiara in un campo; un'annata letta dal nome non è una prova
    v_explicit := coalesce(v_p #>> '{vintage,basis}' = 'explicit_field', false);
    v_has_vintage := v_explicit and (coalesce(jsonb_typeof(v_p #> '{vintage,year}') = 'number', false) or coalesce(v_p #>> '{vintage,non_vintage}' = 'true', false));
    v_proposal_class := v_class;
    if v_class in ('new_identity_candidate', 'possible_duplicate', 'lwin_conflict', 'lwin_unknown', 'lwin_probable_variant', 'lwin_multiple_aliases', 'lwin_not_live') then
      null; -- proposta d'identità, come in WI-EXECUTION-16
    elsif (v_class = 'lwin_confirmed' and v_m ->> 'basis' = 'canonical') or v_class = 'already_linked' then
      -- l'identità esiste già: la fonte può solo ARRICCHIRLA (annata, non millesimato, formato). Se non porta nulla di nuovo, nessuna proposta.
      if not (v_has_vintage or coalesce(jsonb_typeof(v_p #> '{format,volume_ml}') = 'number', false)) then
        v_enrich_nothing := v_enrich_nothing + 1;
        continue;
      end if;
      v_proposal_class := 'enrichment_existing';
      v_classes := jsonb_set(v_classes, array[v_proposal_class], to_jsonb(coalesce((v_classes ->> v_proposal_class)::integer, 0) + 1));
    else
      continue;
    end if;
    -- una proposta d'identità senza nome del vino non si può formulare (e non si inventa): resta in staging, contata
    if nullif(btrim(v_rec.payload #>> '{wine,name}'), '') is null then
      v_no_name := v_no_name + 1;
      continue;
    end if;
    v_ref := left('src:' || p_source_code || ':' || v_rec.external_id, 200);
    -- un solo generatore alla volta per questo record di fonte, anche se nel frattempo è stato ristagiato
    perform pg_advisory_xact_lock(hashtextextended(v_ref, 16));
    if exists (select 1 from catalog.contribution_submissions s where s.source_ref = v_ref) then
      v_existing := v_existing + 1;
      continue;
    end if;
    -- solo i campi documentati dalla fonte; l'LWIN dichiarato viaggia come indicazione quando non è in conflitto col produttore
    v_data := jsonb_strip_nulls(jsonb_build_object(
      'produttore', v_p #>> '{producer,name}',
      'nome', v_p #>> '{wine,name}',
      'paese', v_p #>> '{geography,country}',
      'regione', v_p #>> '{geography,region}',
      'denominazione', v_p #>> '{classification,designation}',
      'tipo', v_p #>> '{classification,type}',
      'annata', case when v_explicit and jsonb_typeof(v_p #> '{vintage,year}') = 'number' then v_p #> '{vintage,year}' end,
      'non_millesimato', case when v_explicit and v_p #>> '{vintage,non_vintage}' = 'true' then 'true'::jsonb end,
      'formato_ml', case when jsonb_typeof(v_p #> '{format,volume_ml}') = 'number' then v_p #> '{format,volume_ml}' end,
      'lwin7', case when v_class in ('lwin_unknown', 'lwin_probable_variant') or v_proposal_class = 'enrichment_existing' then coalesce(v_m ->> 'lwin7', v_p #>> '{wine,lwin7}') end));
    begin
      select * into v_contribution from catalog.contribution_register('partner', v_data, null, null, v_ref);
      if v_contribution.nuova then
        v_created := v_created + 1;
        insert into catalog.source_proposal_evidence (contribution_id, source_id, external_id, source_record_id, revision, content_hash, proposal_class)
        values (v_contribution.contribution_id, v_source.id, v_rec.external_id, v_rec.id, v_rec.revision, v_rec.content_hash, v_proposal_class)
        on conflict (contribution_id) do nothing;
        perform catalog.record_canonical_event('source_proposal', 'contribution', v_contribution.contribution_id::text, v_actor,
          jsonb_build_object('source', p_source_code, 'external_id', v_rec.external_id, 'class', v_proposal_class,
                             'source_record_id', (v_m -> 'evidence' ->> 'source_record_id')::bigint, 'revision', v_rec.revision));
      else
        v_existing := v_existing + 1;
      end if;
    exception when others then
      get stacked diagnostics v_state = returned_sqlstate;
      if v_state in ('40001', '40P01', '55P03', '57014', '57P01') then
        raise;
      end if;
      -- una proposta rifiutata dal cancello comune (testo non ammesso, campo fuori elenco) non ferma le altre; il codice si conta
      v_rejected := v_rejected + 1;
      v_rejected_codes := jsonb_set(v_rejected_codes, array[v_state], to_jsonb(coalesce((v_rejected_codes ->> v_state)::integer, 0) + 1));
    end;
  end loop;

  perform catalog.record_canonical_event('source_proposals_generate', 'source', p_source_code, v_actor,
    jsonb_build_object('considered', v_considered, 'created', v_created, 'existing', v_existing, 'rejected', v_rejected, 'after', v_after));
  return jsonb_build_object('source', p_source_code, 'considered', v_considered, 'classes', v_classes, 'proposals_created', v_created,
    'proposals_existing', v_existing, 'rejected_by_gate', v_rejected, 'rejected_codes', v_rejected_codes, 'skipped_without_wine_name', v_no_name,
    'enrichment_nothing_to_add', v_enrich_nothing, 'next_after', case when v_more then v_last end);
end;
$$;

-- [4] decisione del curatore: stessa porta di prima, con il riesame come condizione e il legame al record di fonte ----------------
create or replace function public.catalogo_admin_proposta_decidi(p_id bigint, p_decisione text, p_dati jsonb default '{}'::jsonb, p_nota text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_actor text := private.catalog_admin_richiedi();
  c catalog.contributions%rowtype;
  v_data jsonb := coalesce(p_dati, '{}'::jsonb);
  v_note text := nullif(btrim(coalesce(p_nota, '')), '');
  v_provenance text;
  v_wine uuid;
  v_vintage uuid;
  v_format uuid;
  v_status text;
  v_year integer;
  v_nv boolean;
  v_ml integer;
  v_link bigint;
  v_public record;
  v_bound bigint;
begin
  -- La riga resta bloccata: due decisioni concorrenti sulla stessa proposta non passano entrambe.
  select * into c from catalog.contributions where id = p_id for update;
  if not found or c.status <> 'aperta' then
    raise exception 'La proposta non esiste o è già stata decisa.' using errcode = 'P0002';
  end if;
  if p_decisione is null or p_decisione not in ('rifiuta', 'duplicata', 'collega', 'crea') then
    raise exception 'Decisione non valida.' using errcode = '22023';
  end if;
  if p_decisione in ('rifiuta', 'duplicata') then
    if v_note is null then
      raise exception 'Il motivo è obbligatorio.' using errcode = '22023';
    end if;
    v_status := case p_decisione when 'rifiuta' then 'rifiutata' else 'duplicata' end;
  else
    -- WI-EXECUTION-17: una proposta nata da una fonte si approva solo se il suo record è ancora quello (stessa impronta, non ritirato,
    -- fonte ancora autorizzata); altrimenti va riesaminata. Rifiutare o segnare doppione resta sempre possibile.
    perform catalog.source_proposal_assert_current(c.id);
    v_provenance := coalesce(v_note, 'Proposta ' || c.id || ' (' || c.first_origin || ', ' || c.trust || ') approvata dal curatore.');
    if p_decisione = 'collega' then
      v_wine := nullif(v_data ->> 'wine_id', '')::uuid;
      if not exists (select 1 from catalog.wines w where w.id = v_wine and w.status = 'active') then
        raise exception 'Scegli un vino canonico attivo.' using errcode = 'P0002';
      end if;
      v_status := 'collegata';
    else
      -- i dati proposti valgono come punto di partenza; il curatore può correggerli prima di creare
      v_wine := private.catalog_admin_nuovo_vino(
        jsonb_build_object('produttore', c.identity ->> 'produttore', 'nome', c.identity ->> 'nome',
                           'tipo', c.identity ->> 'tipo', 'denominazione', c.identity ->> 'denominazione')
        || (v_data - array['wine_id', 'crea_annata', 'collega_vino_app']), v_provenance, v_actor);
      v_status := 'creata';
    end if;
    -- Annata e formato: solo se la proposta li dichiara E il curatore non li ha esclusi. Nessuna annata inventata.
    if coalesce((v_data ->> 'crea_annata')::boolean, true) then
      v_year := (c.identity ->> 'annata')::integer;
      v_nv := coalesce((c.identity ->> 'non_millesimato')::boolean, false);
      v_ml := (c.identity ->> 'formato_ml')::integer;
      v_vintage := private.catalog_admin_annata(v_wine, v_year, v_nv, v_provenance, v_actor);
      v_format := private.catalog_admin_formato(v_vintage, v_ml, v_provenance, v_actor);
    end if;
    -- Collegamento applicativo: si PROPONE soltanto; l'attivazione è una seconda decisione.
    if coalesce((v_data ->> 'collega_vino_app')::boolean, false) and v_vintage is not null then
      select w.id, w.slug into v_public
        from catalog.contribution_submissions s join public.wines w on w.id = s.public_wine_id
       where s.contribution_id = c.id
         and not exists (select 1 from catalog.wine_links l where l.public_wine_id = w.id and l.status in ('proposed', 'active'))
       order by s.id limit 1;
      if v_public.id is not null then
        v_link := catalog.propose_wine_link(v_public.id, v_public.slug, v_vintage, 'manual', v_actor);
      end if;
    end if;
    -- WI-EXECUTION-17: il record di fonte della proposta si lega all'identità decisa (con la sua prova); senza evidenza non fa nulla
    v_bound := catalog.source_proposal_bind(c.id, v_wine, case p_decisione when 'crea' then 'created' else 'linked' end, v_actor);
  end if;
  update catalog.contributions
     set status = v_status, resolved_wine_id = v_wine, resolved_vintage_id = v_vintage, resolved_format_id = v_format,
         reviewed_by = v_actor, reviewed_at = now(), review_note = v_note
   where id = c.id;
  perform catalog.record_canonical_event('review_contribution', 'contribution', c.id::text, v_actor,
    jsonb_build_object('decisione', p_decisione, 'wine_id', v_wine, 'vintage_id', v_vintage, 'link_id', v_link, 'source_identifier_id', v_bound));
  return jsonb_build_object('stato', v_status, 'wine_id', v_wine, 'vintage_id', v_vintage, 'format_id', v_format,
                            'collegamento_proposto', v_link);
end;
$$;

-- [5] superficie: solo il curatore (e l'admin per la porta pubblica già esistente) -----------------------------------------------
revoke all on function catalog.source_proposal_current_state(bigint), catalog.source_proposal_assert_current(bigint),
  catalog.source_proposals_reexamine(text, integer, text), catalog.source_proposal_bind(bigint, uuid, text, text),
  catalog.source_proposals_generate(text, integer, bigint, text) from public, anon, authenticated, service_role, catalog_loader;
grant execute on function catalog.source_proposals_reexamine(text, integer, text), catalog.source_proposals_generate(text, integer, bigint, text) to catalog_curator;
-- le funzioni chiamate dalla porta admin sono SECURITY DEFINER dello stesso proprietario: nessun altro ruolo le esegue

comment on function catalog.source_proposals_reexamine(text, integer, text) is
  'WI-EXECUTION-17: marca come da riesaminare le proposte aperte il cui record di fonte è cambiato, ritirato o la cui fonte non è più autorizzata.';
comment on function catalog.source_proposal_bind(bigint, uuid, text, text) is
  'WI-EXECUTION-17: all''approvazione lega il record di fonte all''identità decisa dal curatore (identificativo source_record).';
