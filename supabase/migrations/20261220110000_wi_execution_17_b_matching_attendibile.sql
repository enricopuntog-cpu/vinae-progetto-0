-- WI-EXECUTION-17 [B] — matching internazionale ATTENDIBILE. Non sostituisce il matching di WI-EXECUTION-16: ne corregge le lacune
-- verificate dal CTO (griglia wi017b, RED prima di questa migration).
--
--   (1) Un LWIN con produttore coerente era CONFERMATO senza verificare il nome del vino. Ora si confrontano produttore, NOME e PAESE;
--       una conferma richiede tutti e tre coerenti. Nome non verificabile (da una delle due parti) o variante = «compatibile non
--       confermato» (`lwin_probable_variant`, proposta al curatore); nome o paese o produttore diversi = `lwin_conflict`.
--   (2) Il paese si confrontava solo contro la fonte LWIN: ora anche contro il catalogo canonico (paese del record di fonte della
--       promozione o territorio di tipo «paese»; sconosciuto = non contraddice, ma neppure conferma da solo).
--   (3) `producer_name_relation` dava 'same' a ogni inclusione di 2+ parole («Château Latour» ⊂ «Château Latour Martillac»): ora
--       'same' solo se le parole in più sono d'impresa/di legame; con una parola DISTINTIVA in più è 'variant' (caso da curatore).
--   (4) Senza LWIN l'identità non si confrontava con la fonte LWIN in staging: nascevano «nuove identità» già presenti in LWIN. Ora
--       produttore (same|variant) + nome + paese contro i record LWIN vivi (indice dedicato) → `lwin_identity_match`: identità GIÀ
--       presente in LWIN, nessuna proposta di nuova identità (nessun doppione); il collegamento avverrà alla promozione.
--   (5) I GTIN già associati si leggevano senza guardare revoca, fonte autorizzata e identità vigente: ora solo associazioni attive,
--       di fonte autorizzata, sull'identità EFFETTIVA (un vino fuso conta come quello in cui è confluito) e ancora attiva; ogni
--       associazione dichiara fonte, modo e se porta evidenza.
-- Le stesse semantiche sono nel matching offline (`tools/wine-catalog/acquisition/lwin-index.mjs`, `measure.mjs`).
--
-- Non si toccano: le 13 funzioni dell'impronta di promozione LWIN (impronta `64e038526a78f44070a54498fd0ff607`), le tabelle, le
-- regole di ingresso, la proiezione (resta spenta). Nessuna riga inserita. L'indice è su `catalog.source_records` (record LWIN vivi).

-- [1] funzioni pure ------------------------------------------------------------------------------------------------------------
create or replace function catalog.country_key(p_name text)
returns text language sql immutable parallel safe set search_path = '' as $$
  select case s.k
    when 'usa' then 'united states' when 'us' then 'united states' when 'united states of america' then 'united states'
    when 'uk' then 'united kingdom' when 'great britain' then 'united kingdom' when 'republic of south africa' then 'south africa'
    else nullif(s.k, '') end
  from (select catalog.fold_text(p_name) as k) s;
$$;

create or replace function catalog.country_relation(p_a text, p_b text)
returns text language sql immutable parallel safe set search_path = '' as $$
  select case when catalog.country_key(p_a) is null or catalog.country_key(p_b) is null then 'unknown'
              when catalog.country_key(p_a) = catalog.country_key(p_b) then 'same' else 'different' end;
$$;

-- relazione fra due nomi di produttore: la sola riga cambiata rispetto a WI-EXECUTION-16 è la prima inclusione
create or replace function catalog.producer_name_relation(p_a text, p_b text)
returns text language plpgsql immutable parallel safe set search_path = '' as $$
declare
  c_generic constant text[] := array['cantina', 'cantine', 'azienda', 'agricola', 'agricole', 'agraria', 'tenuta', 'tenute', 'fattoria',
    'societa', 'soc', 'coop', 'cooperativa', 'vini', 'vino', 'vigneti', 'vigne', 'vitivinicola', 'casa', 'castello', 'domaine', 'chateau',
    'bodega', 'bodegas', 'weingut', 'vinicola', 'vinicole', 'viticoltori', 'srl', 'spa', 'snc', 'sas', 'di', 'del', 'della', 'dei', 'delle', 'de', 'la', 'il', 'le', 'lo', 'e',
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
  -- inclusione di 2+ parole = lo stesso produttore SOLO se le parole in più sono d'impresa o di legame: una parola distintiva in più
  -- («Château Latour» / «Château Latour Martillac») è un altro produttore, o una variante da curatore, mai una conferma
  if cardinality(small) >= 2 and small <@ big
     and not exists (select 1 from unnest(big) t where t <> all (small) and t <> all (c_generic)) then
    return 'same';
  end if;
  da := array(select t from unnest(ta) t where t <> all (c_generic));
  db := array(select t from unnest(tb) t where t <> all (c_generic));
  if cardinality(da) = 0 or cardinality(db) = 0 then return 'different'; end if;
  if cardinality(da) <= cardinality(db) then small := da; big := db; else small := db; big := da; end if;
  if small <@ big and exists (select 1 from unnest(small) t where length(t) >= 4) then return 'variant'; end if;
  return 'different';
end;
$$;

-- relazione fra due nomi di VINO: same (stessi termini) | variant (un nome contiene i termini distintivi dell'altro) | different | unknown
create or replace function catalog.wine_name_relation(p_a text, p_b text)
returns text language plpgsql immutable parallel safe set search_path = '' as $$
declare
  c_generic constant text[] := array['vino', 'wine', 'di', 'del', 'della', 'dei', 'delle', 'de', 'la', 'il', 'le', 'lo', 'e', 'and', 'the', 'et', 'du', 'des'];
  ta text[];
  tb text[];
  da text[];
  db text[];
  small text[];
  big text[];
begin
  ta := array(select t from regexp_split_to_table(coalesce(catalog.fold_text(p_a), ''), '[^a-z0-9]+') t where t <> '');
  tb := array(select t from regexp_split_to_table(coalesce(catalog.fold_text(p_b), ''), '[^a-z0-9]+') t where t <> '');
  if cardinality(ta) = 0 or cardinality(tb) = 0 then return 'unknown'; end if;
  if ta = tb then return 'same'; end if;
  da := array(select t from unnest(ta) t where t <> all (c_generic));
  db := array(select t from unnest(tb) t where t <> all (c_generic));
  if cardinality(da) = 0 or cardinality(db) = 0 then return 'different'; end if;
  if da = db then return 'same'; end if; -- differiscono solo per articoli o preposizioni
  if cardinality(da) <= cardinality(db) then small := da; big := db; else small := db; big := da; end if;
  if small <@ big and exists (select 1 from unnest(small) t where length(t) >= 3) then return 'variant'; end if;
  return 'different';
end;
$$;

-- decisione per un LWIN dichiarato: produttore + nome + paese. Conferma solo se tutti e tre sono coerenti
create or replace function catalog.lwin_decision(p_producer_rel text, p_name_rel text, p_country_rel text)
returns text language sql immutable parallel safe set search_path = '' as $$
  select case
    when p_producer_rel = 'different' or p_name_rel = 'different' or p_country_rel = 'different' then 'lwin_conflict'
    when p_producer_rel = 'same' and p_name_rel = 'same' and p_country_rel in ('same', 'unknown') then 'lwin_confirmed'
    else 'lwin_probable_variant' end;
$$;

-- paese di un vino canonico: dal record di fonte della promozione, altrimenti da un territorio di tipo «paese»; sconosciuto = null
create or replace function catalog.canonical_country_key(p_wine_id uuid)
returns text language sql stable set search_path = '' as $$
  select coalesce(
    (select catalog.country_key(r.country) from catalog.wines w join catalog.source_records r on r.id = w.source_record_id where w.id = p_wine_id),
    (select catalog.country_key(t.name) from catalog.wines w join catalog.territories t on t.id = w.territory_id where w.id = p_wine_id and t.kind = 'country'));
$$;

-- indice per cercare un'identità fra i record LWIN vivi (nome piegato): nessuna scansione dell'intera fonte per ogni record
create index if not exists source_records_live_wine_fold_idx
  on catalog.source_records (source_id, (catalog.fold_text(payload ->> 'wine')))
  where scope = 'wine' and status = 'Live' and removed_from_source_at is null;

-- [2] anteprima di abbinamento (nessuna scrittura) -----------------------------------------------------------------------------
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
  v_w record;
  v_rel text;
  v_nrel text;
  v_crel text;
  v_matches jsonb;
  v_homonyms integer;
  v_gtin jsonb;
  v_aliases integer;
  v_country text;
  v_lwin_source uuid;
  v_lw jsonb;
  v_lw_best text;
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

  -- 1. identificativo già collegato (e ancora valido): vince su tutto
  select e.wine_id, catalog.wine_effective(e.wine_id) as effective into v_linked
    from catalog.external_identifiers e
   where e.source_id = v_source.id and e.scheme = 'source_record' and e.value = p_external_id and e.status = 'active';
  if found then
    return jsonb_build_object('decision', 'already_linked', 'wine_id', v_linked.wine_id, 'effective_wine_id', v_linked.effective, 'evidence', v_evidence);
  end if;

  -- 2. prodotto commerciale: prova di prodotto, non identità. Il codice a barre non indica un vino, un'annata né un formato.
  -- Le associazioni GTIN già note valgono solo se vigenti: attive (non revocate), di una fonte ancora autorizzata, sull'identità
  -- EFFETTIVA (un vino fuso conta come quello in cui è confluito) e ancora attiva. Ogni associazione dichiara fonte, modo ed evidenza.
  if v_p ->> 'record_kind' = 'commercial_product' then
    select coalesce(jsonb_agg(jsonb_build_object(
             'gtin_key14', b ->> 'key14',
             'linked_wines', coalesce((
               select jsonb_agg(distinct f.eff)
                 from catalog.external_identifiers e
                 join catalog.sources s on s.id = e.source_id and s.authorization_status = 'authorized'
                 cross join lateral (select catalog.wine_effective(e.wine_id) as eff) f
                 join catalog.wines w on w.id = f.eff and w.status = 'active'
                where e.scheme = 'gtin' and e.value = b ->> 'key14' and e.status = 'active'), '[]'::jsonb),
             'links', coalesce((
               select jsonb_agg(jsonb_build_object('identifier_id', e.id, 'wine_id', e.wine_id, 'effective_wine_id', f.eff, 'source', s.code,
                                                   'how', e.how, 'evidence_present', e.evidence <> '{}'::jsonb) order by e.id)
                 from catalog.external_identifiers e
                 join catalog.sources s on s.id = e.source_id and s.authorization_status = 'authorized'
                 cross join lateral (select catalog.wine_effective(e.wine_id) as eff) f
                 join catalog.wines w on w.id = f.eff and w.status = 'active'
                where e.scheme = 'gtin' and e.value = b ->> 'key14' and e.status = 'active'), '[]'::jsonb))), '[]'::jsonb)
      into v_gtin
      from jsonb_array_elements(case when jsonb_typeof(v_p -> 'barcodes') = 'array' then v_p -> 'barcodes' else '[]'::jsonb end) b
     where jsonb_typeof(b) = 'object' and b ->> 'valid' = 'true' and b ->> 'key14' ~ '^[0-9]{14}$';
    return jsonb_build_object('decision', 'product_evidence', 'barcodes', v_gtin, 'evidence', v_evidence);
  end if;

  v_prod := nullif(btrim(v_p #>> '{producer,name}'), '');
  v_name := nullif(btrim(v_p #>> '{wine,name}'), '');
  v_lwin := v_p #>> '{wine,lwin7}';
  -- il nome del vino non serve per avere un'anteprima di un LWIN dichiarato (resta «non verificabile»); serve per ogni altra strada
  if v_prod is null or (v_name is null and v_lwin !~ '^[0-9]{7}$') then
    return jsonb_build_object('decision', 'insufficient_data', 'evidence', v_evidence);
  end if;
  v_aliases := case when jsonb_typeof(v_p #> '{wine,lwin_aliases}') = 'array' then jsonb_array_length(v_p #> '{wine,lwin_aliases}') else 0 end;
  v_country := v_p #>> '{geography,country}';

  -- 3. LWIN dichiarato: produttore + NOME + PAESE, prima contro il catalogo canonico, poi contro la fonte LWIN non ancora promossa
  if v_lwin ~ '^[0-9]{7}$' then
    select w.id as wine_id, p.name as producer_name, w.name as wine_name, catalog.canonical_country_key(w.id) as country_key into v_w
      from catalog.wines w join catalog.producers p on p.id = w.producer_id
     where w.lwin7 = v_lwin and w.status = 'active';
    if found then
      v_rel := catalog.producer_name_relation(v_prod, v_w.producer_name);
      v_nrel := catalog.wine_name_relation(v_name, v_w.wine_name);
      v_crel := catalog.country_relation(v_country, v_w.country_key);
      return jsonb_build_object('decision', catalog.lwin_decision(v_rel, v_nrel, v_crel), 'basis', 'canonical', 'lwin7', v_lwin,
        'producer_relation', v_rel, 'name_relation', v_nrel, 'country_relation', v_crel, 'wine_id', v_w.wine_id, 'evidence', v_evidence);
    end if;
    select r.payload ->> 'producer_name' as producer_name, r.payload ->> 'wine' as wine_name, r.status as lwin_status, r.country as lwin_country into v_w
      from catalog.source_records r join catalog.sources s on s.id = r.source_id
     where s.code = 'LIVEX-LWIN7' and r.external_id = v_lwin and r.removed_from_source_at is null;
    if found then
      -- un LWIN cancellato o fuso in un altro non identifica più il vino: non è una conferma né un indizio da proporre
      if v_w.lwin_status is distinct from 'Live' then
        return jsonb_build_object('decision', 'lwin_not_live', 'lwin_status', v_w.lwin_status, 'evidence', v_evidence);
      end if;
      v_rel := catalog.producer_name_relation(v_prod, v_w.producer_name);
      v_nrel := catalog.wine_name_relation(v_name, v_w.wine_name);
      v_crel := catalog.country_relation(v_country, v_w.lwin_country);
      return jsonb_build_object('decision', catalog.lwin_decision(v_rel, v_nrel, v_crel), 'basis', 'lwin_source', 'lwin7', v_lwin,
        'producer_relation', v_rel, 'name_relation', v_nrel, 'country_relation', v_crel, 'evidence', v_evidence);
    end if;
    return jsonb_build_object('decision', 'lwin_unknown', 'lwin7', v_lwin, 'evidence', v_evidence);
  end if;
  if v_name is null then
    return jsonb_build_object('decision', 'insufficient_data', 'evidence', v_evidence);
  end if;
  if v_aliases > 1 then
    return jsonb_build_object('decision', 'lwin_multiple_aliases', 'aliases', v_p #> '{wine,lwin_aliases}', 'evidence', v_evidence);
  end if;

  -- 4. senza LWIN: identità produttore + nome (+ paese). Prima il catalogo canonico, poi i record LWIN vivi non ancora promossi
  v_key := catalog.fold_text(v_name);
  select coalesce(jsonb_agg(w.id order by w.created_at), '[]'::jsonb) into v_matches
    from catalog.wines w join catalog.producers p on p.id = w.producer_id
   where w.status = 'active' and w.name_key = v_key and catalog.producer_name_relation(v_prod, p.name) in ('same', 'variant')
     and catalog.country_relation(v_country, catalog.canonical_country_key(w.id)) <> 'different';
  if jsonb_array_length(v_matches) > 0 then
    return jsonb_build_object('decision', 'possible_duplicate', 'matches', v_matches, 'evidence', v_evidence);
  end if;
  select id into v_lwin_source from catalog.sources where code = 'LIVEX-LWIN7';
  if v_lwin_source is not null then
    select coalesce(jsonb_agg(x.external_id order by x.external_id) filter (where x.n <= 20), '[]'::jsonb),
           case when bool_or(x.rel = 'same') then 'same' else 'variant' end,
           count(*)
      into v_lw, v_lw_best, v_homonyms
      from (
        select r.external_id, catalog.producer_name_relation(v_prod, r.payload ->> 'producer_name') as rel,
               row_number() over (order by r.external_id) as n
          from catalog.source_records r
         where r.source_id = v_lwin_source and r.scope = 'wine' and r.status = 'Live' and r.removed_from_source_at is null
           and catalog.fold_text(r.payload ->> 'wine') = v_key
           and catalog.country_relation(v_country, r.country) <> 'different'
      ) x
     where x.rel in ('same', 'variant');
    if v_homonyms > 0 then
      return jsonb_build_object('decision', 'lwin_identity_match', 'lwins', v_lw, 'matches_total', v_homonyms, 'producer_relation', v_lw_best, 'evidence', v_evidence);
    end if;
  end if;
  -- omonimi: lo stesso nome di un ALTRO produttore è un altro vino, non un doppione
  select count(*) into v_homonyms
    from catalog.wines w join catalog.producers p on p.id = w.producer_id
   where w.status = 'active' and w.name_key = v_key and catalog.producer_name_relation(v_prod, p.name) = 'different';
  return jsonb_build_object('decision', 'new_identity_candidate', 'homonyms_other_producers', v_homonyms, 'evidence', v_evidence);
end;
$$;

-- [3] superficie: solo il curatore ---------------------------------------------------------------------------------------------
revoke all on function catalog.country_key(text), catalog.country_relation(text, text), catalog.producer_name_relation(text, text),
  catalog.wine_name_relation(text, text), catalog.lwin_decision(text, text, text), catalog.canonical_country_key(uuid),
  catalog.source_record_match(text, text) from public, anon, authenticated, service_role, catalog_loader;
grant execute on function catalog.country_key(text), catalog.country_relation(text, text), catalog.producer_name_relation(text, text),
  catalog.wine_name_relation(text, text), catalog.lwin_decision(text, text, text), catalog.canonical_country_key(uuid),
  catalog.source_record_match(text, text) to catalog_curator;

comment on function catalog.source_record_match(text, text) is
  'WI-EXECUTION-17: anteprima di abbinamento di sola lettura. LWIN dichiarato = produttore + nome + paese coerenti; senza LWIN si confronta anche la fonte LWIN; GTIN solo se vigenti.';
