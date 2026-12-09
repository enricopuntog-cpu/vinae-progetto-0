-- WI-EXECUTION-16 — dall'acquisizione allo staging alle PROPOSTE per il curatore (nessuna promozione, nessuna pubblicazione).
--
-- Che cosa c'è già e non si duplica:
--   * lo staging generico (`begin_import_run` → `stage_source_records` → `finish_import_run`), che rifiuta una fonte non autorizzata;
--   * le regole di ingresso per fonte (`source_ingest_rules`: una bozza non fa entrare nulla) e gli identificativi esterni;
--   * le proposte al curatore (`catalog.contributions`, origine «partner» già ammessa) e la loro decisione (`catalogo_admin_proposta_decidi`);
--   * Company Brain: `brain.enqueue_catalog_work` accoda UN task per ogni proposta aperta e non ne duplica (`contribution_has_task`).
--
-- Che cosa si aggiunge:
--   [1] `catalog.producer_name_relation`: relazione fra due nomi di produttore (same | variant | different). «Variant» (stesso
--       nucleo distintivo, parole d'impresa diverse: «Bertani» / «Cantine Bertani») è un caso da curatore, mai una conferma.
--   [2] `catalog.source_record_match`: anteprima di abbinamento a prove ORDINATE, di sola lettura. Un identificativo già collegato
--       vince su tutto; un LWIN dichiarato si confronta col produttore; senza LWIN conta l'identità produttore + nome; un codice a
--       barre è solo una prova di prodotto, MAI un'identità né un'annata.
--   [3] `catalog.source_proposals_unauthorized_list`: coda di riesame (sola lettura) delle proposte aperte di fonti non più autorizzate.
--   [3b] `catalog.source_proposals_generate`: trasforma i record NON confermati in proposte al curatore (idempotente per record di
--       fonte). I record che dichiarano un LWIN con produttore coerente non generano nulla (un record SENZA LWIN, anche se identico a un
--       record LWIN in staging, oggi diventa candidata: il confronto per identità contro la fonte LWIN non è fatto, scelta dichiarata
--       e di competenza del curatore); i prodotti commerciali (senza produttore né nome del vino
--       documentati) non generano proposte d'identità. Non crea vini, non crea collegamenti, non approva: decide il curatore (salvo la chiusura automatica
--       di `contribution_register` per un collegamento già approvato, spenta di default: `intake_settings.auto_close_known_enabled`).
--
-- Non si toccano: le 33 funzioni dell'impronta di promozione LWIN (`catalog.promotion_logic_fingerprint`), `finish_import_run`,
-- la proiezione (resta spenta), nessuna regola approvata, nessuna fonte nuova: la migrazione non inserisce nessuna riga.

-- [1] relazione fra produttori ----------------------------------------------------------------------------------------------
create or replace function catalog.producer_name_relation(p_a text, p_b text)
returns text language plpgsql immutable parallel safe set search_path = '' as $$
declare
  c_generic constant text[] := array['cantina', 'cantine', 'azienda', 'agricola', 'agricole', 'agraria', 'tenuta', 'tenute', 'fattoria',
    'societa', 'soc', 'coop', 'cooperativa', 'vini', 'vino', 'vigneti', 'vigne', 'vitivinicola', 'casa', 'castello', 'domaine', 'chateau',
    'bodega', 'bodegas', 'weingut', 'srl', 'spa', 'snc', 'sas', 'di', 'del', 'della', 'dei', 'delle', 'de', 'la', 'il', 'le', 'lo', 'e',
    'and', 'the', 'et', 'fratelli', 'f', 'lli', 'figli'];
  ta text[];
  tb text[];
  small text[];
  big text[];
  da text[];
  db text[];
begin
  ta := array(select t from regexp_split_to_table(coalesce(catalog.fold_text(p_a), ''), '[^a-z0-9]+') t where t <> '');
  tb := array(select t from regexp_split_to_table(coalesce(catalog.fold_text(p_b), ''), '[^a-z0-9]+') t where t <> '');
  if cardinality(ta) = 0 or cardinality(tb) = 0 then return 'different'; end if;
  if ta = tb then return 'same'; end if;
  if cardinality(ta) <= cardinality(tb) then small := ta; big := tb; else small := tb; big := ta; end if;
  if cardinality(small) >= 2 and small <@ big then return 'same'; end if;
  da := array(select t from unnest(ta) t where t <> all (c_generic));
  db := array(select t from unnest(tb) t where t <> all (c_generic));
  if cardinality(da) = 0 or cardinality(db) = 0 then return 'different'; end if;
  if cardinality(da) <= cardinality(db) then small := da; big := db; else small := db; big := da; end if;
  if small <@ big and exists (select 1 from unnest(small) t where length(t) >= 4) then return 'variant'; end if;
  return 'different';
end;
$$;

-- [2] anteprima di abbinamento (nessuna scrittura) ----------------------------------------------------------------------------
create or replace function catalog.source_record_match(p_source_code text, p_external_id text)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  v_source catalog.sources%rowtype;
  v_rec catalog.source_records%rowtype;
  v_p jsonb;
  v_evidence jsonb;
  v_linked record;
  v_prod text;
  v_name text;
  v_lwin text;
  v_key text;
  v_pkey text;
  v_w record;
  v_rel text;
  v_matches jsonb;
  v_homonyms integer;
  v_gtin jsonb;
  v_aliases integer;
  v_country text;
  v_lcountry text;
begin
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
  v_p := v_rec.payload;
  if v_p ->> 'contract' is distinct from 'vinea-source-record/v1' then
    return jsonb_build_object('decision', 'blocked', 'reason', 'payload_not_contract');
  end if;
  v_evidence := jsonb_build_object('source', v_source.code, 'external_id', v_rec.external_id, 'source_record_id', v_rec.id,
                                   'content_hash', v_rec.content_hash, 'revision', v_rec.revision);

  -- 1. identificativo già collegato: vince su tutto
  select e.wine_id, catalog.wine_effective(e.wine_id) as effective into v_linked
    from catalog.external_identifiers e
   where e.source_id = v_source.id and e.scheme = 'source_record' and e.value = p_external_id and e.status = 'active';
  if found then
    return jsonb_build_object('decision', 'already_linked', 'wine_id', v_linked.wine_id, 'effective_wine_id', v_linked.effective, 'evidence', v_evidence);
  end if;

  -- 2. prodotto commerciale: prova di prodotto, non identità. Il codice a barre non indica un vino, un'annata né un formato.
  if v_p ->> 'record_kind' = 'commercial_product' then
    select coalesce(jsonb_agg(jsonb_build_object('gtin_key14', b ->> 'key14', 'linked_wines', coalesce((
             select jsonb_agg(distinct e.wine_id) from catalog.external_identifiers e
              where e.scheme = 'gtin' and e.value = b ->> 'key14' and e.status = 'active'), '[]'::jsonb))), '[]'::jsonb)
      into v_gtin
      from jsonb_array_elements(case when jsonb_typeof(v_p -> 'barcodes') = 'array' then v_p -> 'barcodes' else '[]'::jsonb end) b
     where jsonb_typeof(b) = 'object' and b ->> 'valid' = 'true' and b ->> 'key14' ~ '^[0-9]{14}$';
    return jsonb_build_object('decision', 'product_evidence', 'barcodes', v_gtin, 'evidence', v_evidence);
  end if;

  v_prod := nullif(btrim(v_p #>> '{producer,name}'), '');
  v_name := nullif(btrim(v_p #>> '{wine,name}'), '');
  v_lwin := v_p #>> '{wine,lwin7}';
  -- il nome del vino non serve per CONFERMARE un LWIN con il produttore; serve per ogni altra strada (e per le proposte)
  if v_prod is null or (v_name is null and v_lwin !~ '^[0-9]{7}$') then
    return jsonb_build_object('decision', 'insufficient_data', 'evidence', v_evidence);
  end if;
  v_aliases := case when jsonb_typeof(v_p #> '{wine,lwin_aliases}') = 'array' then jsonb_array_length(v_p #> '{wine,lwin_aliases}') else 0 end;

  -- 3. LWIN dichiarato: si confronta il produttore (prima nel catalogo canonico, poi nella fonte LWIN non ancora promossa)
  if v_lwin ~ '^[0-9]{7}$' then
    select w.id as wine_id, p.name as producer_name into v_w
      from catalog.wines w join catalog.producers p on p.id = w.producer_id
     where w.lwin7 = v_lwin and w.status = 'active';
    if found then
      v_rel := catalog.producer_name_relation(v_prod, v_w.producer_name);
      return jsonb_build_object('decision', case v_rel when 'same' then 'lwin_confirmed' when 'variant' then 'lwin_probable_variant' else 'lwin_conflict' end,
        'basis', 'canonical', 'lwin7', v_lwin, 'producer_relation', v_rel, 'wine_id', v_w.wine_id, 'evidence', v_evidence);
    end if;
    select r.payload ->> 'producer_name' as producer_name, r.status as lwin_status, r.country as lwin_country into v_w
      from catalog.source_records r join catalog.sources s on s.id = r.source_id
     where s.code = 'LIVEX-LWIN7' and r.external_id = v_lwin and r.removed_from_source_at is null;
    if found then
      -- un LWIN cancellato o fuso in un altro non identifica più il vino: non è una conferma né un indizio da proporre
      if v_w.lwin_status is distinct from 'Live' then
        return jsonb_build_object('decision', 'lwin_not_live', 'lwin_status', v_w.lwin_status, 'evidence', v_evidence);
      end if;
      v_rel := catalog.producer_name_relation(v_prod, v_w.producer_name);
      -- stesso produttore ma paese diverso (dopo gli alias osservati): non è lo stesso vino
      v_country := catalog.fold_text(v_p #>> '{geography,country}');
      v_lcountry := catalog.fold_text(v_w.lwin_country);
      v_country := case v_country when 'usa' then 'united states' when 'us' then 'united states' when 'united states of america' then 'united states'
        when 'uk' then 'united kingdom' when 'great britain' then 'united kingdom' when 'republic of south africa' then 'south africa' else v_country end;
      v_lcountry := case v_lcountry when 'usa' then 'united states' when 'us' then 'united states' when 'united states of america' then 'united states'
        when 'uk' then 'united kingdom' when 'great britain' then 'united kingdom' when 'republic of south africa' then 'south africa' else v_lcountry end;
      if v_country is not null and v_country <> '' and v_lcountry is not null and v_lcountry <> '' and v_country <> v_lcountry then
        v_rel := 'different';
      end if;
      return jsonb_build_object('decision', case v_rel when 'same' then 'lwin_confirmed' when 'variant' then 'lwin_probable_variant' else 'lwin_conflict' end,
        'basis', 'lwin_source', 'lwin7', v_lwin, 'producer_relation', v_rel, 'evidence', v_evidence);
    end if;
    return jsonb_build_object('decision', 'lwin_unknown', 'lwin7', v_lwin, 'evidence', v_evidence);
  end if;
  if v_name is null then
    return jsonb_build_object('decision', 'insufficient_data', 'evidence', v_evidence);
  end if;
  if v_aliases > 1 then
    return jsonb_build_object('decision', 'lwin_multiple_aliases', 'aliases', v_p #> '{wine,lwin_aliases}', 'evidence', v_evidence);
  end if;

  -- 4. senza LWIN: identità produttore + nome
  v_key := catalog.fold_text(v_name);
  v_pkey := catalog.fold_text(v_prod);
  select coalesce(jsonb_agg(w.id order by w.created_at), '[]'::jsonb) into v_matches
    from catalog.wines w join catalog.producers p on p.id = w.producer_id
   where w.status = 'active' and w.name_key = v_key and catalog.producer_name_relation(v_prod, p.name) in ('same', 'variant');
  if jsonb_array_length(v_matches) > 0 then
    return jsonb_build_object('decision', 'possible_duplicate', 'matches', v_matches, 'evidence', v_evidence);
  end if;
  -- omonimi: lo stesso nome di un ALTRO produttore è un altro vino, non un doppione
  select count(*) into v_homonyms
    from catalog.wines w join catalog.producers p on p.id = w.producer_id
   where w.status = 'active' and w.name_key = v_key and catalog.producer_name_relation(v_prod, p.name) = 'different';
  return jsonb_build_object('decision', 'new_identity_candidate', 'homonyms_other_producers', v_homonyms, 'evidence', v_evidence);
end;
$$;

-- [3] proposte al curatore ----------------------------------------------------------------------------------------------------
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
  v_ref text;
  v_data jsonb;
  v_contribution record;
  v_classes jsonb := '{}'::jsonb;
  v_considered integer := 0;
  v_created integer := 0;
  v_existing integer := 0;
  v_rejected integer := 0;
  v_no_name integer := 0;
  v_rejected_codes jsonb := '{}'::jsonb;
  v_state text;
  v_last bigint := v_after;
  v_more boolean := false;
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
    select r.id, r.external_id, r.payload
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
    if v_class not in ('new_identity_candidate', 'possible_duplicate', 'lwin_conflict', 'lwin_unknown', 'lwin_probable_variant', 'lwin_multiple_aliases', 'lwin_not_live') then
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
      'produttore', v_rec.payload #>> '{producer,name}',
      'nome', v_rec.payload #>> '{wine,name}',
      'paese', v_rec.payload #>> '{geography,country}',
      'regione', v_rec.payload #>> '{geography,region}',
      'denominazione', v_rec.payload #>> '{classification,designation}',
      'lwin7', case when v_class in ('lwin_unknown', 'lwin_probable_variant') then v_m ->> 'lwin7' end));
    begin
      select * into v_contribution from catalog.contribution_register('partner', v_data, null, null, v_ref);
      if v_contribution.nuova then
        v_created := v_created + 1;
        perform catalog.record_canonical_event('source_proposal', 'contribution', v_contribution.contribution_id::text, v_actor,
          jsonb_build_object('source', p_source_code, 'external_id', v_rec.external_id, 'class', v_class,
                             'source_record_id', (v_m -> 'evidence' ->> 'source_record_id')::bigint));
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
    'proposals_existing', v_existing, 'rejected_by_gate', v_rejected, 'rejected_codes', v_rejected_codes, 'skipped_without_wine_name', v_no_name, 'next_after', case when v_more then v_last end);
end;
$$;

-- [3b] coda di riesame: proposte ancora aperte nate da una fonte che non è più autorizzata (revocata o sospesa). La revoca non le
-- chiude da sola (decide la curatela, come per le identità native): questa funzione le rende visibili. Rapporto di SOLA LETTURA
-- (classe `curator_report` di `surface_audit`): il curatore non ha SELECT sulle tabelle delle proposte (revocato in WI-011) e le
-- viste del catalogo devono restare `security_invoker` (12zs A16), quindi la lettura passa da una SECURITY DEFINER che espone solo
-- identificativi, stato e riferimento di fonte, mai i dati proposti.
create or replace function catalog.source_proposals_unauthorized_list(p_limit integer default 100)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(x.j order by x.cid), '[]'::jsonb)
    from (
      select c.id as cid,
             jsonb_build_object('contribution_id', c.id, 'contribution_status', c.status, 'source_code', s.code,
                                'authorization_status', s.authorization_status, 'source_ref', sub.source_ref) as j
        from catalog.contribution_submissions sub
        join catalog.contributions c on c.id = sub.contribution_id
        join catalog.sources s on s.code = split_part(sub.source_ref, ':', 2)
       where sub.origin = 'partner' and sub.source_ref like 'src:%' and c.status = 'aperta' and s.authorization_status <> 'authorized'
       order by c.id
       limit least(greatest(coalesce(p_limit, 100), 1), 500)
    ) x;
$$;

-- [4] superficie: solo il curatore ----------------------------------------------------------------------------------------------
revoke all on function catalog.producer_name_relation(text, text), catalog.source_record_match(text, text),
  catalog.source_proposals_generate(text, integer, bigint, text) from public, anon, authenticated, service_role, catalog_loader;
grant execute on function catalog.producer_name_relation(text, text), catalog.source_record_match(text, text),
  catalog.source_proposals_generate(text, integer, bigint, text) to catalog_curator;
revoke all on function catalog.source_proposals_unauthorized_list(integer) from public, anon, authenticated, service_role, catalog_loader;
grant execute on function catalog.source_proposals_unauthorized_list(integer) to catalog_curator;

comment on function catalog.source_proposals_generate(text, integer, bigint, text) is
  'WI-EXECUTION-16: proposte al curatore da record di fonte non confermati. Idempotente per record. Non crea vini né collegamenti.';
