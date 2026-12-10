-- WI-EXECUTION-19 A — ultimi gate di integrità del Living Catalog.
-- A.1 il sostegno di una variante (annata, formato) legge il CONTENUTO CORRENTE del record di fonte, non solo la sua sopravvivenza;
--     i comparabili economici richiedono una variante ancora sostenuta (le osservazioni restano nello storico).
-- A.2 un'identità già decisa può ricevere arricchimenti documentati dalle revisioni successive (solo rivendicazioni proposte; un dato
--     respinto dalla stessa fonte non si ripropone).
-- A.3 composizioni di vitigni: equivalenti senza conflitto artificiale, incompatibili segnalate, sostituzione solo con decisione esplicita.
-- A.4 la porta generica delle rivendicazioni valida forma e tipo del valore e non scrive le conferme interne delle varianti.
-- Nessuna tabella, nessun trigger su attribute_claims, nessuna funzione dell'impronta di promozione toccata: l'impronta LWIN resta
-- 64e038526a78f44070a54498fd0ff607 (verificata in fondo).

-- [1] il record dichiara ancora questa variante? (stessa regola con cui il generatore legge annata e formato: campo esplicito, mai dedotto)
create or replace function catalog.record_declares_variant(p_payload jsonb, p_year integer, p_nv boolean, p_ml integer)
returns boolean language sql immutable set search_path = '' as $$
  select coalesce(p_payload #>> '{vintage,basis}' = 'explicit_field', false)
     and (   (p_year is not null and case when jsonb_typeof(p_payload #> '{vintage,year}') = 'number' then (p_payload #>> '{vintage,year}')::numeric end = p_year)
          or (coalesce(p_nv, false) and p_payload #>> '{vintage,non_vintage}' = 'true'))
     and (p_ml is null or (case when jsonb_typeof(p_payload #> '{format,volume_ml}') = 'number' then (p_payload #>> '{format,volume_ml}')::numeric end = p_ml
                           -- il formato sostenuto è la bottiglia singola: un record che dichiara una confezione da più pezzi non sostiene il formato singolo
                           and coalesce(case when jsonb_typeof(p_payload #> '{format,units_per_pack}') = 'number' then (p_payload #>> '{format,units_per_pack}')::numeric end, 1) = 1));
$$;

-- una proposta approvata sostiene la variante solo se almeno un record vivo di una fonte autorizzata (quello dell'evidenza o quello di un'altra
-- fonte che ha proposto la stessa identità) dichiara ANCORA quell'annata (e quel formato)
create or replace function catalog.contribution_declares_variant(p_contribution bigint, p_year integer, p_nv boolean, p_ml integer)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from catalog.contributions k
                   join catalog.source_proposal_evidence e on e.contribution_id = k.id
                   join catalog.sources s on s.id = e.source_id and s.authorization_status = 'authorized'
                   join catalog.source_records r on r.id = e.source_record_id and r.removed_from_source_at is null
                  where k.id = p_contribution and catalog.record_declares_variant(r.payload, p_year, p_nv, p_ml)
                    -- il record descrive ANCORA lo stesso vino (produttore e nome): se la fonte lo ha corretto o riusato per un altro, non sostiene più questa variante
                    and public.vini_normalizza((r.payload #>> '{producer,name}') || ' ' || (r.payload #>> '{wine,name}')) = k.identity_key)
      or exists (select 1 from catalog.contribution_submissions u
                   join catalog.contributions k on k.id = u.contribution_id
                   cross join lateral (select regexp_replace(u.source_ref, '#[0-9a-f]{16}$', '') as ref) x
                   join catalog.sources s on s.code = split_part(x.ref, ':', 2) and s.authorization_status = 'authorized'
                   join catalog.source_records r on r.source_id = s.id and r.external_id = substr(x.ref, length('src:' || s.code || ':') + 1)
                                                and r.removed_from_source_at is null
                  where u.contribution_id = p_contribution and u.source_ref like 'src:%'
                    and catalog.record_declares_variant(r.payload, p_year, p_nv, p_ml)
                    and public.vini_normalizza((r.payload #>> '{producer,name}') || ' ' || (r.payload #>> '{wine,name}')) = k.identity_key);
$$;

create or replace function catalog.variant_documented(p_vintage uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from catalog.attribute_claims c where c.vintage_id = p_vintage and c.attribute_key = 'vintage_documented' and c.status = 'accepted')
      or not exists (select 1 from catalog.contributions k join catalog.source_proposal_evidence e on e.contribution_id = k.id
                      where k.resolved_vintage_id = p_vintage and k.status in ('creata', 'collegata'))
      or exists (select 1 from catalog.wine_vintages a
                   join catalog.contributions k on k.resolved_vintage_id = a.id and k.status in ('creata', 'collegata')
                   join catalog.source_proposal_evidence e on e.contribution_id = k.id
                  where a.id = p_vintage and catalog.contribution_declares_variant(k.id, a.vintage_year, a.is_non_vintage, null));
$$;

-- il formato è sostenuto solo se il record dichiara ancora sia quel volume sia l'annata sotto cui è nato
create or replace function catalog.format_documented(p_format uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from catalog.attribute_claims c where c.format_id = p_format and c.attribute_key = 'format_documented' and c.status = 'accepted')
      or not exists (select 1 from catalog.contributions k join catalog.source_proposal_evidence e on e.contribution_id = k.id
                      where k.resolved_format_id = p_format and k.status in ('creata', 'collegata'))
      or exists (select 1 from catalog.wine_formats f
                   join catalog.wine_vintages a on a.id = f.vintage_id
                   join catalog.contributions k on k.resolved_format_id = f.id and k.status in ('creata', 'collegata')
                   join catalog.source_proposal_evidence e on e.contribution_id = k.id
                  where f.id = p_format and catalog.contribution_declares_variant(k.id, a.vintage_year, a.is_non_vintage, f.volume_ml));
$$;

-- [2] arricchimento di un'identità già decisa: rivendicazioni PROPOSTE dagli attributi della revisione corrente (mai accettate).
-- Una rivendicazione respinta dalla curatela per la stessa fonte, soggetto e valore non si ripropone: serve un'evidenza nuova (altra fonte o altro valore).
create or replace function catalog.source_attributes_claims_propose(p_contribution_id bigint, p_wine_id uuid, p_source_id uuid, p_record_id bigint,
                                                                    p_external_id text, p_revision integer, p_attrs jsonb)
returns integer language plpgsql volatile security definer set search_path = '' as $$
declare
  v_c catalog.contributions%rowtype;
  v_n integer := 0;
  v_m record;
  v_val jsonb;
  v_vint uuid;
  v_key text;
  v_skip boolean;
begin
  if p_attrs is null or p_attrs = '{}'::jsonb then return 0; end if;
  select * into v_c from catalog.contributions where id = p_contribution_id;
  v_vint := case when (v_c.identity ->> 'annata') ~ '^[0-9]{4}$'
                 then (select a.id from catalog.wine_vintages a where a.wine_id = p_wine_id and a.vintage_year = (v_c.identity ->> 'annata')::integer) end;
  for v_m in select * from (values ('designation', 'declared_designation'), ('wine_type', 'declared_wine_type'),
                                   ('format_ml', 'declared_format_ml'), ('grapes', 'grapes')) t(k, attr) where p_attrs ? t.k
  loop
    v_val := p_attrs -> v_m.k;
    v_key := v_m.attr;
    if v_m.k = 'format_ml' then v_val := jsonb_build_array(v_val); end if;
    if v_m.k = 'grapes' and not catalog.grapes_valid(v_val) then continue; end if;
    -- il record di fonte deve dichiarare ancora QUESTA composizione come composizione del vino (scopo compreso; mai un'evidenza vecchia)
    if v_m.k = 'grapes' and not exists (select 1 from catalog.source_records r where r.id = p_record_id and r.removed_from_source_at is null
                                          and catalog.grapes_from_record(r.payload) is not distinct from v_val) then continue; end if;
    if v_m.k = 'grapes' and (v_c.identity ->> 'annata') ~ '^[0-9]{4}$' and v_vint is null then continue; end if;
    if v_m.k = 'grapes' and v_vint is not null then v_key := 'grapes_vintage'; end if;
    select exists (select 1 from catalog.attribute_claims c
                    where c.attribute_key = v_key
                      -- le composizioni si confrontano per contenuto (ordine, maiuscole e sinonimi non le rendono «nuove»)
                      and (case when v_key in ('grapes', 'grapes_vintage') then catalog.grapes_equivalent(c.value, v_val) else c.value = v_val end)
                      and coalesce(c.wine_id, c.vintage_id) = case when v_key = 'grapes_vintage' then v_vint else p_wine_id end
                      and ((c.status in ('proposed', 'accepted', 'superseded') and c.source_record_id = p_record_id)
                           or (c.status = 'rejected' and c.source_id = p_source_id))) into v_skip;
    if not v_skip then
      insert into catalog.attribute_claims (attribute_key, wine_id, vintage_id, value, source_id, source_record_id, evidence_note)
      values (v_key, case when v_key = 'grapes_vintage' then null else p_wine_id end, case when v_key = 'grapes_vintage' then v_vint end,
              v_val, p_source_id, p_record_id,
              'Dichiarato dal record di fonte ' || p_external_id || ' (revisione ' || p_revision || ', proposta ' || p_contribution_id || ')');
      v_n := v_n + 1;
    end if;
  end loop;
  return v_n;
end;
$$;

-- la registrazione alla decisione del curatore usa la stessa funzione (un solo punto di verità)
create or replace function catalog.source_proposal_claims_register(p_contribution_id bigint, p_wine_id uuid, p_actor text)
returns integer language plpgsql volatile security definer set search_path = '' as $$
declare
  v_e catalog.source_proposal_evidence%rowtype;
begin
  select * into v_e from catalog.source_proposal_evidence where contribution_id = p_contribution_id;
  if not found or v_e.attributes = '{}'::jsonb then return 0; end if;
  return catalog.source_attributes_claims_propose(p_contribution_id, p_wine_id, v_e.source_id, v_e.source_record_id, v_e.external_id, v_e.revision, v_e.attributes);
end;
$$;

-- il generatore (stessa procedura, un solo ramo in più: arricchimento dopo una decisione)
CREATE OR REPLACE FUNCTION catalog.source_proposals_generate(p_source_code text, p_limit integer, p_after bigint, p_actor text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor text := catalog.require_actor(p_actor);
  v_source catalog.sources%rowtype;
  v_limit integer := least(greatest(coalesce(p_limit, 100), 1), 1000);
  v_after bigint := greatest(coalesce(p_after, 0), 0);
  v_row record;
  v_rec record;
  v_m jsonb;
  v_class text;
  v_proposal_class text;
  v_legacy text;
  v_ref text;
  v_data jsonb;
  v_attrs jsonb;
  v_contribution record;
  v_classes jsonb := '{}'::jsonb;
  v_considered integer := 0;
  v_created integer := 0;
  v_existing integer := 0;
  v_refreshed integer := 0;
  v_reopened integer := 0;
  v_superseded integer := 0;
  v_rejected integer := 0;
  v_no_name integer := 0;
  v_busy integer := 0;
  v_enrich_nothing integer := 0;
  v_enriched integer := 0;
  v_eff_wine uuid;
  v_gap jsonb;
  v_rejected_codes jsonb := '{}'::jsonb;
  v_state text;
  v_last bigint := v_after;
  v_more boolean := false;
  v_p jsonb;
  v_explicit boolean;
  v_has_vintage boolean;
  v_led catalog.source_proposal_revisions%rowtype;
  v_c catalog.contributions%rowtype;
  v_ev catalog.source_proposal_evidence%rowtype;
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

  for v_row in
    select r.id from catalog.source_records r
     where r.source_id = v_source.id and r.id > v_after and r.removed_from_source_at is null and r.scope = 'wine'
     order by r.id
     limit v_limit + 1
  loop
    if v_considered >= v_limit then
      v_more := true;
      exit;
    end if;
    v_considered := v_considered + 1;
    v_last := v_row.id;
    -- il record si rilegge IN CONDIVISIONE (fonte → record): un aggiornamento concorrente attende la fine di questa transazione.
    -- SKIP LOCKED: se un import lo tiene in scrittura il generatore NON attende (niente stallo, niente latenza): lo salta e lo conta,
    -- sarà ripreso alla corsa successiva
    select r.id, r.external_id, r.payload, r.revision, r.content_hash into v_rec
      from catalog.source_records r where r.id = v_row.id and r.removed_from_source_at is null for share skip locked;
    if not found then
      v_busy := v_busy + 1;
      continue;
    end if;
    begin
      v_m := catalog.source_record_match(p_source_code, v_rec.external_id);
    exception when others then
      get stacked diagnostics v_state = returned_sqlstate;
      if v_state in ('40001', '40P01', '55P03', '57014', '57P01') then
        raise;
      end if;
      v_m := jsonb_build_object('decision', 'match_error');
    end;
    v_class := v_m ->> 'decision';
    v_classes := jsonb_set(v_classes, array[v_class], to_jsonb(coalesce((v_classes ->> v_class)::integer, 0) + 1));
    v_p := v_rec.payload;
    v_explicit := coalesce(v_p #>> '{vintage,basis}' = 'explicit_field', false);
    v_has_vintage := v_explicit and (coalesce(jsonb_typeof(v_p #> '{vintage,year}') = 'number', false) or coalesce(v_p #>> '{vintage,non_vintage}' = 'true', false));
    -- attributi documentati dalla fonte (mai dedotti): denominazione, tipologia, formato, vitigni
    v_attrs := jsonb_strip_nulls(jsonb_build_object(
      'designation', nullif(btrim(v_p #>> '{classification,designation}'), ''),
      'wine_type', nullif(btrim(v_p #>> '{classification,type}'), ''),
      -- il formato entra solo se è un intero plausibile (stessi limiti della ricerca): un record malformato non ferma mai la corsa
      'format_ml', case when jsonb_typeof(v_p #> '{format,volume_ml}') = 'number' and (v_p #>> '{format,volume_ml}') ~ '^[0-9]{2,6}$'
                        then case when (v_p #>> '{format,volume_ml}')::integer between 50 and 100000 then v_p #> '{format,volume_ml}' end end,
      'grapes', catalog.grapes_from_record(v_p)));
    v_proposal_class := v_class;
    if v_class in ('new_identity_candidate', 'possible_duplicate', 'lwin_conflict', 'lwin_unknown', 'lwin_probable_variant', 'lwin_multiple_aliases', 'lwin_not_live') then
      null;
    elsif (v_class = 'lwin_confirmed' and v_m ->> 'basis' = 'canonical') or v_class = 'already_linked' then
      -- l'identità esiste già: la fonte può solo ARRICCHIRLA. Annata o formato come prima; in più, attributi nuovi rispetto al canonico
      -- (denominazione, tipologia, formato senza annata, vitigni). Senza nulla di nuovo, nessuna proposta.
      v_attrs := catalog.source_enrichment_gap((v_m ->> 'wine_id')::uuid, v_attrs);
      if not (v_has_vintage or v_attrs <> '{}'::jsonb) then
        v_enrich_nothing := v_enrich_nothing + 1;
        continue;
      end if;
      v_proposal_class := 'enrichment_existing';
      v_classes := jsonb_set(v_classes, array[v_proposal_class], to_jsonb(coalesce((v_classes ->> v_proposal_class)::integer, 0) + 1));
    else
      continue;
    end if;
    if nullif(btrim(v_rec.payload #>> '{wine,name}'), '') is null then
      v_no_name := v_no_name + 1;
      continue;
    end if;
    v_legacy := left('src:' || p_source_code || ':' || v_rec.external_id, 200);
    -- un solo generatore alla volta per questo record di fonte
    perform pg_advisory_xact_lock(hashtextextended(v_legacy, 16));

    -- (a) questa IMPRONTA è già stata vista: nessun doppione. Una revisione ripristinata riapre la proposta ancora valida;
    --     una proposta aperta si riallinea alla revisione vigente.
    select * into v_led from catalog.source_proposal_revisions where source_record_id = v_rec.id and content_hash = v_rec.content_hash;
    if found then
      if v_led.contribution_id is not null then
        select * into v_c from catalog.contributions where id = v_led.contribution_id for update;
        select * into v_ev from catalog.source_proposal_evidence where contribution_id = v_led.contribution_id;
        if v_ev.contribution_id is not null and v_ev.source_record_id = v_rec.id then
          if v_c.status = 'ritirata' and v_ev.superseded_by is not null then
            v_superseded := v_superseded + catalog.source_proposal_supersede_others(v_rec.id, v_c.id, v_rec.revision);
            update catalog.contributions set status = 'aperta', review_note = null where id = v_c.id;
            update catalog.source_proposal_evidence set state = 'current', state_at = now(), revision = v_rec.revision, content_hash = v_rec.content_hash,
                   superseded_by = null, superseded_at = null where contribution_id = v_c.id;
            v_reopened := v_reopened + 1;
            continue;
          elsif v_c.status = 'aperta' and (v_ev.content_hash <> v_rec.content_hash or v_ev.state <> 'current') then
            update catalog.source_proposal_evidence set state = 'current', state_at = now(), revision = v_rec.revision, content_hash = v_rec.content_hash,
                   superseded_by = null, superseded_at = null
             where contribution_id = v_c.id;
            v_superseded := v_superseded + catalog.source_proposal_supersede_others(v_rec.id, v_c.id, v_rec.revision);
            v_refreshed := v_refreshed + 1;
            continue;
          elsif v_c.status <> 'aperta' and v_c.status <> 'ritirata' then
            -- il record è tornato a un'impronta già DECISA (respinta, collegata, creata…): quella decisione resta, non si riapre e non
            -- nasce nulla; le altre proposte aperte dello stesso record non rappresentano più il record e sono superate
            v_superseded := v_superseded + catalog.source_proposal_supersede_others(v_rec.id, v_c.id, v_rec.revision);
          end if;
        end if;
      end if;
      v_existing := v_existing + 1;
      continue;
    end if;

    -- (b) impronta nuova: il riferimento della PRIMA proposta di un record resta quello storico, le successive portano l'impronta
    v_ref := case when exists (select 1 from catalog.contribution_submissions s where s.source_ref = v_legacy)
                  then left(v_legacy || '#' || left(v_rec.content_hash, 16), 200) else v_legacy end;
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
      select * into v_c from catalog.contributions where id = v_contribution.contribution_id for update;
      select * into v_ev from catalog.source_proposal_evidence where contribution_id = v_contribution.contribution_id;
      if v_contribution.nuova then
        v_created := v_created + 1;
        insert into catalog.source_proposal_evidence (contribution_id, source_id, external_id, source_record_id, revision, content_hash, proposal_class, attributes)
        values (v_contribution.contribution_id, v_source.id, v_rec.external_id, v_rec.id, v_rec.revision, v_rec.content_hash, v_proposal_class, v_attrs)
        on conflict (contribution_id) do nothing;
        insert into catalog.source_proposal_revisions (source_record_id, content_hash, revision, contribution_id, outcome)
        values (v_rec.id, v_rec.content_hash, v_rec.revision, v_contribution.contribution_id, 'proposed') on conflict do nothing;
        v_superseded := v_superseded + catalog.source_proposal_supersede_others(v_rec.id, v_contribution.contribution_id, v_rec.revision);
        perform catalog.record_canonical_event('source_proposal', 'contribution', v_contribution.contribution_id::text, v_actor,
          jsonb_build_object('source', p_source_code, 'external_id', v_rec.external_id, 'class', v_proposal_class,
                             'source_record_id', v_rec.id, 'revision', v_rec.revision));
      elsif v_c.status = 'aperta' and v_ev.contribution_id is not null and v_ev.source_record_id = v_rec.id then
        -- stessa identità proposta, altra impronta (cambia altro): è la stessa proposta, riallineata alla revisione vigente
        update catalog.source_proposal_evidence set state = 'current', state_at = now(), revision = v_rec.revision, content_hash = v_rec.content_hash,
               attributes = v_attrs, superseded_by = null, superseded_at = null where contribution_id = v_c.id;
        insert into catalog.source_proposal_revisions (source_record_id, content_hash, revision, contribution_id, outcome)
        values (v_rec.id, v_rec.content_hash, v_rec.revision, v_c.id, 'refreshed') on conflict do nothing;
        v_superseded := v_superseded + catalog.source_proposal_supersede_others(v_rec.id, v_c.id, v_rec.revision);
        v_refreshed := v_refreshed + 1;
      else
        -- già decisa (respinta compresa), oppure di un altro record o di utenti: nessun doppione, nessuna riapertura silenziosa
        insert into catalog.source_proposal_revisions (source_record_id, content_hash, revision, contribution_id, outcome)
        values (v_rec.id, v_rec.content_hash, v_rec.revision, v_c.id,
                case when v_c.status = 'aperta' then 'merged' else 'decided_same_identity' end) on conflict do nothing;
        v_existing := v_existing + 1;
        -- WI-EXECUTION-19 A.2: l'identità è già decisa (creata o collegata) ma la revisione può portare informazione verificabile nuova.
        -- Si propongono SOLO rivendicazioni (mai accettate), con la stessa porta di prima; una decisione di rifiuto non si ripropone.
        if v_c.status in ('creata', 'collegata') and v_c.resolved_wine_id is not null and v_attrs <> '{}'::jsonb then
          v_eff_wine := catalog.wine_effective(v_c.resolved_wine_id);
          if exists (select 1 from catalog.wines w where w.id = v_eff_wine and w.status = 'active') then
            v_gap := catalog.source_enrichment_gap(v_eff_wine, v_attrs);
            if v_gap <> '{}'::jsonb then
              v_enriched := v_enriched + catalog.source_attributes_claims_propose(v_c.id, v_eff_wine, v_source.id, v_rec.id, v_rec.external_id, v_rec.revision, v_gap);
            end if;
          end if;
        end if;
      end if;
    exception when others then
      get stacked diagnostics v_state = returned_sqlstate;
      if v_state in ('40001', '40P01', '55P03', '57014', '57P01') then
        raise;
      end if;
      v_rejected := v_rejected + 1;
      v_rejected_codes := jsonb_set(v_rejected_codes, array[v_state], to_jsonb(coalesce((v_rejected_codes ->> v_state)::integer, 0) + 1));
    end;
  end loop;

  perform catalog.record_canonical_event('source_proposals_generate', 'source', p_source_code, v_actor,
    jsonb_build_object('considered', v_considered, 'created', v_created, 'existing', v_existing, 'refreshed', v_refreshed,
                       'reopened', v_reopened, 'superseded', v_superseded, 'rejected', v_rejected, 'enrichment_claims', v_enriched, 'after', v_after));
  return jsonb_build_object('source', p_source_code, 'considered', v_considered, 'classes', v_classes, 'proposals_created', v_created,
    'proposals_existing', v_existing, 'proposals_refreshed', v_refreshed, 'proposals_reopened', v_reopened, 'proposals_superseded', v_superseded,
    'rejected_by_gate', v_rejected, 'rejected_codes', v_rejected_codes, 'skipped_without_wine_name', v_no_name,
    'enrichment_nothing_to_add', v_enrich_nothing, 'enrichment_claims_proposed', v_enriched, 'skipped_busy_or_removed', v_busy, 'next_after', case when v_more then v_last end);
end;
$function$;

-- [3] composizioni dei vitigni: equivalenza, conflitto, sostituzione esplicita --------------------------------------------------------
-- Due composizioni sono EQUIVALENTI se elencano gli stessi vitigni (dizionario e sinonimi, altrimenti lo stesso testo normalizzato) e le
-- percentuali dichiarate da entrambe non differiscono oltre l'arrotondamento già ammesso dalla validazione (0,5 punti). Una percentuale assente
-- da un lato non contraddice (mai inventata). Nessuna gerarchia fra fonti: una composizione accettata cede solo a una decisione esplicita.
create or replace function catalog.grapes_signature(p_value jsonb)
returns table (k text, pct numeric) language sql stable security definer set search_path = '' as $$
  select coalesce('id:' || y.variety_id::text, 'txt:' || public.vini_normalizza(catalog.grape_item_name(g.item))),
         case when jsonb_typeof(g.item) = 'object' and jsonb_typeof(g.item -> 'percent') = 'number' then (g.item ->> 'percent')::numeric end
    from jsonb_array_elements(case when jsonb_typeof(p_value) = 'array' then p_value else '[]'::jsonb end) g(item)
    left join catalog.grape_synonyms y on y.key = public.vini_normalizza(catalog.grape_item_name(g.item))
   where catalog.grape_item_name(g.item) is not null;
$$;

create or replace function catalog.grapes_equivalent(p_a jsonb, p_b jsonb)
returns boolean language sql stable security definer set search_path = '' as $$
  select not exists (select k from catalog.grapes_signature(p_a) except select k from catalog.grapes_signature(p_b))
     and not exists (select k from catalog.grapes_signature(p_b) except select k from catalog.grapes_signature(p_a))
     and not exists (select 1 from catalog.grapes_signature(p_a) x join catalog.grapes_signature(p_b) y on x.k = y.k
                      where x.pct is not null and y.pct is not null and abs(x.pct - y.pct) > 0.5)
     -- percentuali IMPLICITE: una percentuale dichiarata da un solo lato non può superare ciò che resta all'altro dopo le percentuali che questo dichiara
     -- ([X 60, Y] e [X, Y 60] sono incompatibili, [X 60, Y] e [X, Y 40] no)
     and not exists (select 1 from catalog.grapes_signature(p_a) x
                      where x.pct is not null and x.pct + coalesce((select sum(y.pct) from catalog.grapes_signature(p_b) y where y.k <> x.k and y.pct is not null), 0) > 100.5)
     and not exists (select 1 from catalog.grapes_signature(p_b) x
                      where x.pct is not null and x.pct + coalesce((select sum(y.pct) from catalog.grapes_signature(p_a) y where y.k <> x.k and y.pct is not null), 0) > 100.5);
$$;

-- la composizione ACCETTATA e VIVA dello stesso soggetto che questa rivendicazione contraddice (vino con vino, annata con la stessa annata)
create or replace function catalog.grapes_conflict(p_claim bigint)
returns bigint language sql stable security definer set search_path = '' as $$
  select o.id
    from catalog.attribute_claims n
    join catalog.attribute_claims o on o.attribute_key = n.attribute_key and o.status = 'accepted' and o.id <> n.id
                                   and coalesce(o.wine_id, o.vintage_id) = coalesce(n.wine_id, n.vintage_id)
   where n.id = p_claim and n.attribute_key in ('grapes', 'grapes_vintage')
     and catalog.grape_claim_live(o.id)
     and not catalog.grapes_equivalent(o.value, n.value)
   order by o.id limit 1;
$$;

-- decisione sulla rivendicazione: una composizione incompatibile con quella accettata viva NON la sostituisce in silenzio
create or replace function catalog.review_attribute_claim(p_claim_id bigint, p_decision text, p_reviewer text)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor text := catalog.require_actor(p_reviewer);
  v_old bigint;
  v_decision text;
  v_replace boolean;
  v_key text;
  v_val jsonb;
  v_subject uuid;
  v_conflict bigint;
begin
  if p_decision is null or p_decision not in ('accepted', 'accepted_replacing', 'rejected') then
    raise exception 'catalog: decisione non valida (accepted, accepted_replacing, rejected)' using errcode = '22023';
  end if;
  v_replace := p_decision = 'accepted_replacing';
  v_decision := case when v_replace then 'accepted' else p_decision end;
  if v_decision = 'accepted' then
    select n.attribute_key, n.value, coalesce(n.producer_id, n.wine_id, n.vintage_id, n.format_id) into v_key, v_val, v_subject
      from catalog.attribute_claims n where n.id = p_claim_id and n.status = 'proposed';
    if not found then
      raise exception 'catalog: rivendicazione inesistente o già revisionata' using errcode = 'P0002';
    end if;
    -- due decisioni concorrenti sullo stesso soggetto e attributo si serializzano
    if v_key in ('vintage_documented', 'format_documented') then
      -- la conferma indipendente di una variante nasce solo da `variant_curator_confirm`, con la fonte del curatore e il valore controllato
      raise exception 'catalog: la conferma di una variante non si decide da questa porta' using errcode = '42501';
    end if;
    perform pg_advisory_xact_lock(hashtextextended(v_key || ':' || v_subject::text, 19));
    if v_key in ('grapes', 'grapes_vintage') then
      perform catalog.grapes_validate(v_val);
      v_conflict := catalog.grapes_conflict(p_claim_id);
      if v_conflict is not null and not v_replace then
        raise exception 'catalog: la composizione è incompatibile con quella già accettata (rivendicazione %): per sostituirla serve la decisione esplicita «accepted_replacing»', v_conflict
          using errcode = '55000';
      end if;
    end if;
    select o.id into v_old from catalog.attribute_claims o, catalog.attribute_claims n
     where n.id = p_claim_id and o.status = 'accepted' and o.attribute_key = n.attribute_key and o.id <> n.id
       and coalesce(o.producer_id, o.wine_id, o.vintage_id, o.format_id) = coalesce(n.producer_id, n.wine_id, n.vintage_id, n.format_id);
    if v_old is not null then
      update catalog.attribute_claims set status = 'superseded' where id = v_old;
    end if;
  end if;
  update catalog.attribute_claims set status = v_decision, reviewed_by = v_actor, reviewed_at = now()
   where id = p_claim_id and status = 'proposed';
  if not found then
    raise exception 'catalog: rivendicazione inesistente o già revisionata' using errcode = 'P0002';
  end if;
  perform catalog.record_canonical_event('review_attribute_claim', 'attribute_claim', p_claim_id::text, v_actor,
    jsonb_build_object('decision', v_decision, 'superseded', v_old, 'incompatible_replaced', v_conflict is not null,
                       'conflict_with', v_conflict));
end;
$$;

-- [4] porta generica: forma e tipo del valore; le conferme interne delle varianti non passano di qui
create or replace function catalog.propose_attribute_claim(p_attribute_key text, p_subject_type text, p_subject_id uuid, p_value jsonb,
  p_source_id uuid, p_source_record_id bigint default null, p_evidence_note text default null, p_actor text default null)
returns bigint language plpgsql security definer set search_path = '' as $$
declare
  v_actor text := catalog.require_actor(p_actor);
  v_id bigint;
  v_type text;
begin
  if p_subject_type not in ('producer', 'wine', 'vintage', 'format') then
    raise exception 'catalog: tipo di soggetto non valido' using errcode = '22023';
  end if;
  if p_attribute_key in ('vintage_documented', 'format_documented') then
    raise exception 'catalog: la conferma di una variante non si propone da questa porta' using errcode = '42501';
  end if;
  select d.value_type into v_type from catalog.attribute_definitions d where d.key = p_attribute_key;
  if v_type is null then
    raise exception 'catalog: attributo sconosciuto' using errcode = '23503';
  end if;
  if p_value is null or jsonb_typeof(p_value) = 'null' then
    raise exception 'catalog: valore mancante' using errcode = '23514';
  end if;
  if p_attribute_key in ('grapes', 'grapes_vintage') then
    perform catalog.grapes_validate(p_value);
  elsif v_type = 'text' then
    if jsonb_typeof(p_value) <> 'string' or length(btrim(p_value #>> '{}')) not between 1 and 1000 or (p_value #>> '{}') ~ '[\x01-\x08\x0b-\x1f\x7f]' then
      raise exception 'catalog: il valore di questo attributo è un testo da 1 a 1000 caratteri' using errcode = '23514';
    end if;
  elsif v_type = 'number' then
    if jsonb_typeof(p_value) <> 'number' then
      raise exception 'catalog: il valore di questo attributo è un numero' using errcode = '23514';
    end if;
  elsif v_type = 'list' then
    if jsonb_typeof(p_value) <> 'array' or jsonb_array_length(p_value) not between 1 and 50 or pg_column_size(p_value) > 8192 then
      raise exception 'catalog: il valore di questo attributo è una lista da 1 a 50 elementi (al più 8 KB)' using errcode = '23514';
    end if;
    if p_attribute_key = 'declared_format_ml' and exists (select 1 from jsonb_array_elements(p_value) g(item)
         where jsonb_typeof(g.item) <> 'number' or (g.item #>> '{}') !~ '^[0-9]{2,6}$' or (g.item #>> '{}')::integer not between 50 and 100000) then
      raise exception 'catalog: i formati sono volumi interi in ml (50-100000)' using errcode = '23514';
    end if;
  elsif v_type = 'json' then
    if jsonb_typeof(p_value) not in ('object', 'array') or pg_column_size(p_value) > 8192 then
      raise exception 'catalog: il valore di questo attributo è un oggetto o una lista (al più 8 KB)' using errcode = '23514';
    end if;
  end if;
  insert into catalog.attribute_claims (attribute_key, producer_id, wine_id, vintage_id, format_id, value, source_id, source_record_id, evidence_note)
  values (p_attribute_key,
          case when p_subject_type = 'producer' then p_subject_id end, case when p_subject_type = 'wine' then p_subject_id end,
          case when p_subject_type = 'vintage' then p_subject_id end, case when p_subject_type = 'format' then p_subject_id end,
          p_value, p_source_id, p_source_record_id, p_evidence_note)
  returning id into v_id;
  perform catalog.record_canonical_event('propose_attribute_claim', 'attribute_claim', v_id::text, v_actor, jsonb_build_object('attribute', p_attribute_key));
  return v_id;
end;
$$;

-- nessun accesso diretto ordinario alla tabella (rilevato assente in Production il 10/12/2026; qui reso esplicito e verificato)
revoke insert, update, delete, truncate on catalog.attribute_claims from public, anon, authenticated, service_role, catalog_loader, catalog_curator;

-- [5] comparabili economici: la variante deve essere ancora sostenuta
CREATE OR REPLACE FUNCTION private.prezzi_soggetto_riferimenti(p_slug text, p_ml integer, p_interne boolean, p_esterne boolean, p_limite integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
     and vt.vintage_year = v_subject.annata
     -- WI-EXECUTION-19 A.1: la variante deve essere ancora sostenuta dal contenuto corrente della fonte (o dal curatore); le osservazioni
     -- restano nello storico ma non sono comparabili verificati di una variante che nessuna evidenza valida sostiene più
     and catalog.variant_documented(l.vintage_id)
     and (not exists (select 1 from catalog.wine_formats f0 where f0.vintage_id = l.vintage_id and f0.volume_ml = p_ml and f0.units_per_pack = 1)
          or exists (select 1 from catalog.wine_formats f1 where f1.vintage_id = l.vintage_id and f1.volume_ml = p_ml and f1.units_per_pack = 1
                        and catalog.format_documented(f1.id)));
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
$function$;

-- [6] il curatore vede il conflitto
CREATE OR REPLACE FUNCTION public.catalogo_admin_vino(p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v jsonb;
begin
  perform private.catalog_admin_richiedi();
  select jsonb_build_object(
    'id', w.id, 'nome', w.name, 'lwin7', w.lwin7, 'origine', w.origin, 'stato', w.status, 'confluito_in', w.merged_into,
    'colore', w.colour, 'tipo', w.wine_type, 'sottotipo', w.sub_type, 'denominazione', w.designation,
    'classificazione', w.classification, 'nota_provenienza', w.provenance_note,
    'pubblicato_il', w.native_published_at, 'creato', w.created_at,
    'territorio', (select jsonb_build_object('id', t.id, 'nome', t.name, 'tipo', t.kind) from catalog.territories t where t.id = w.territory_id),
    'fonte', (select jsonb_build_object('codice', s.code, 'nome', s.name, 'autorizzazione', s.authorization_status)
                from catalog.sources s where s.id = w.source_id),
    'produttore', (select jsonb_build_object('id', p.id, 'nome', p.name, 'stato', p.status, 'origine', p.origin)
                     from catalog.producers p where p.id = w.producer_id),
    'annate', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'anno', a.vintage_year, 'non_millesimato', a.is_non_vintage,
                 'lwin11', a.lwin11, 'nota', a.provenance_note, 'sostenuta', catalog.variant_documented(a.id),
                 'formati', coalesce((select jsonb_agg(jsonb_build_object('id', f.id, 'ml', f.volume_ml, 'pezzi', f.units_per_pack, 'sostenuto', catalog.format_documented(f.id))
                              order by f.volume_ml, f.units_per_pack) from catalog.wine_formats f where f.vintage_id = a.id), '[]'::jsonb))
               order by a.vintage_year desc nulls last) from catalog.wine_vintages a where a.wine_id = w.id), '[]'::jsonb),
    'attributi', coalesce((select jsonb_agg(to_jsonb(c) order by c.id desc) from (
        select c.id, c.attribute_key as attributo, c.value as valore, c.status as stato, c.evidence_note as evidenza,
               s.name as fonte, s.authorization_status as fonte_autorizzazione, c.reviewed_by as revisore,
               c.reviewed_at as rivisto, c.created_at as creato,
               case when c.status = 'proposed' then catalog.grapes_conflict(c.id) end as conflitto_con
          from catalog.attribute_claims c join catalog.sources s on s.id = c.source_id
         where c.wine_id = w.id
            or c.vintage_id in (select a.id from catalog.wine_vintages a where a.wine_id = w.id)
         order by c.id desc limit 50) c), '[]'::jsonb),
    'alias', coalesce((select jsonb_agg(jsonb_build_object('alias', e.alias, 'tipo', e.kind) order by e.id)
                 from (select * from catalog.entity_aliases e where e.wine_id = w.id order by e.id limit 50) e), '[]'::jsonb),
    'collegamenti', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'vino_app', l.public_wine_slug, 'annata_id', l.vintage_id,
                 'metodo', l.method, 'stato', l.status) order by l.id desc)
                 from catalog.wine_links l join catalog.wine_vintages a on a.id = l.vintage_id where a.wine_id = w.id), '[]'::jsonb),
    'proposte', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'stato', c.status, 'origine', c.first_origin)
                 order by c.id desc) from (select * from catalog.contributions c where c.resolved_wine_id = w.id
                 order by c.id desc limit 20) c), '[]'::jsonb),
    'storico', coalesce((select jsonb_agg(to_jsonb(h) order by h.id desc) from (
        select e.id, e.action as azione, e.entity_type as entita, e.actor as esecutore, e.detail as dettaglio, e.created_at as quando
          from catalog.canonical_events e
         where e.entity_ref = w.id::text
            or (e.entity_type = 'wine_vintage' and e.entity_ref in (select a.id::text from catalog.wine_vintages a where a.wine_id = w.id))
         order by e.id desc limit 50) h), '[]'::jsonb))
    into v from catalog.wines w where w.id = p_id;
  return v;
end;
$function$;

-- [7] superficie: tutte le funzioni nuove sono interne
revoke all on function catalog.record_declares_variant(jsonb, integer, boolean, integer), catalog.contribution_declares_variant(bigint, integer, boolean, integer),
  catalog.source_attributes_claims_propose(bigint, uuid, uuid, bigint, text, integer, jsonb), catalog.grapes_signature(jsonb), catalog.grapes_equivalent(jsonb, jsonb),
  catalog.grapes_conflict(bigint)
  from public, anon, authenticated, service_role, catalog_loader, catalog_curator;
-- le funzioni sostituite (CREATE OR REPLACE) conservano il proprio ACL

do $verifica$
begin
  if catalog.promotion_logic_fingerprint('lwin-conservative-v1') <> '64e038526a78f44070a54498fd0ff607' then
    raise exception 'WI-EXECUTION-19 A: l''impronta della promozione è cambiata';
  end if;
end $verifica$;

notify pgrst, 'reload schema';
