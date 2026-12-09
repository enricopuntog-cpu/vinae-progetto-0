-- WI-EXECUTION-18 B — Vitigni sul modello delle rivendicazioni esistente (`catalog.attribute_claims`).
--
-- Regole (mandato CTO): un vitigno non si deduce dal nome del vino; il codice di vitigno di una fonte senza diritti non entra; il
-- disciplinare di una denominazione NON è la composizione di una bottiglia; la percentuale esiste solo se documentata. Quindi:
--   · il contratto di fonte porta `grapes_scope` (`wine_composition` | `denomination_disciplinary`): solo la prima diventa una
--     rivendicazione, la seconda è ignorata;
--   · la composizione nasce come rivendicazione PROPOSTA dalla decisione del curatore (mai accettata da sola), sul vino
--     (`grapes`) oppure, se il record dichiara un'annata registrata, su quell'annata (`grapes_vintage`);
--   · approvazione, rifiuto e revoca sono quelle di ogni rivendicazione (`review_attribute_claim`, ritiro del record, revoca della fonte);
--   · un dizionario CHIUSO e piccolo di vitigni e sinonimi (`grape_varieties`, `grape_synonyms`) risolve i nomi dichiarati; un nome non
--     risolto resta com'è dichiarato e si cerca solo per lo stesso testo;
--   · nessun trigger nuovo su `attribute_claims` (l'impronta della promozione LWIN li include): la forma della composizione si controlla
--     nelle porte che scrivono le rivendicazioni (`propose_attribute_claim`, `source_proposal_claims_register`) e la ricerca legge
--     direttamente le rivendicazioni ACCETTATE e vive.

-- [1] dizionario ------------------------------------------------------------------------------------------------------------------
create table if not exists catalog.grape_varieties (
  id integer generated always as identity primary key,
  slug text not null unique check (slug ~ '^[a-z0-9-]{2,60}$'),
  name text not null check (length(btrim(name)) between 2 and 80)
);
create table if not exists catalog.grape_synonyms (
  key text primary key check (length(key) between 2 and 80 and key = btrim(key)),
  variety_id integer not null references catalog.grape_varieties (id)
);
create index if not exists grape_synonyms_variety_idx on catalog.grape_synonyms (variety_id);
alter table catalog.grape_varieties enable row level security;
alter table catalog.grape_synonyms enable row level security;
revoke all on catalog.grape_varieties, catalog.grape_synonyms from public, anon, authenticated, service_role, catalog_loader, catalog_curator;
comment on table catalog.grape_varieties is 'WI-EXECUTION-18 B. Dizionario chiuso di vitigni (nome canonico). Solo definer.';
comment on table catalog.grape_synonyms is 'WI-EXECUTION-18 B. Sinonimi (chiave normalizzata) → vitigno. Il nome canonico è anch''esso una chiave. Solo definer.';

do $seed$
declare
  v_row record;
  v_id integer;
  v_syn text;
begin
  for v_row in select * from (values
    ('nebbiolo', 'Nebbiolo', array['Spanna', 'Chiavennasca', 'Picotener']),
    ('sangiovese', 'Sangiovese', array['Sangiovese Grosso', 'Brunello', 'Prugnolo Gentile', 'Morellino', 'Nielluccio']),
    ('barbera', 'Barbera', array[]::text[]),
    ('dolcetto', 'Dolcetto', array[]::text[]),
    ('corvina', 'Corvina', array['Corvina Veronese']),
    ('montepulciano', 'Montepulciano', array[]::text[]),
    ('aglianico', 'Aglianico', array[]::text[]),
    ('nero-d-avola', 'Nero d''Avola', array['Calabrese']),
    ('primitivo', 'Primitivo', array['Zinfandel']),
    ('negroamaro', 'Negroamaro', array[]::text[]),
    ('nero-di-troia', 'Nero di Troia', array['Uva di Troia']),
    ('sagrantino', 'Sagrantino', array[]::text[]),
    ('cabernet-sauvignon', 'Cabernet Sauvignon', array[]::text[]),
    ('cabernet-franc', 'Cabernet Franc', array[]::text[]),
    ('merlot', 'Merlot', array[]::text[]),
    ('petit-verdot', 'Petit Verdot', array[]::text[]),
    ('malbec', 'Malbec', array['Cot']),
    ('carmenere', 'Carménère', array[]::text[]),
    ('syrah', 'Syrah', array['Shiraz']),
    ('grenache', 'Grenache', array['Garnacha', 'Garnacha Tinta', 'Cannonau', 'Grenache Noir']),
    ('mourvedre', 'Mourvèdre', array['Monastrell', 'Mataro']),
    ('carignan', 'Carignan', array['Carignano', 'Cariñena', 'Mazuelo']),
    ('cinsault', 'Cinsault', array['Cinsaut']),
    ('tempranillo', 'Tempranillo', array['Tinto Fino', 'Tinta Roriz', 'Aragonez', 'Cencibel', 'Tinta del Pais']),
    ('touriga-nacional', 'Touriga Nacional', array[]::text[]),
    ('pinot-noir', 'Pinot Noir', array['Pinot Nero', 'Spätburgunder', 'Blauburgunder']),
    ('pinot-gris', 'Pinot Gris', array['Pinot Grigio', 'Grauburgunder', 'Ruländer']),
    ('pinot-blanc', 'Pinot Blanc', array['Pinot Bianco', 'Weissburgunder']),
    ('chardonnay', 'Chardonnay', array[]::text[]),
    ('sauvignon-blanc', 'Sauvignon Blanc', array[]::text[]),
    ('riesling', 'Riesling', array['Riesling Renano', 'Rheinriesling']),
    ('chenin-blanc', 'Chenin Blanc', array['Steen']),
    ('semillon', 'Sémillon', array[]::text[]),
    ('gewurztraminer', 'Gewürztraminer', array['Traminer Aromatico']),
    ('viognier', 'Viognier', array[]::text[]),
    ('marsanne', 'Marsanne', array[]::text[]),
    ('roussanne', 'Roussanne', array[]::text[]),
    ('albarino', 'Albariño', array['Alvarinho']),
    ('verdejo', 'Verdejo', array[]::text[]),
    ('palomino', 'Palomino', array['Palomino Fino']),
    ('pedro-ximenez', 'Pedro Ximénez', array['PX']),
    ('garganega', 'Garganega', array[]::text[]),
    ('glera', 'Glera', array[]::text[]),
    ('trebbiano-toscano', 'Trebbiano Toscano', array['Ugni Blanc']),
    ('vermentino', 'Vermentino', array['Rolle']),
    ('fiano', 'Fiano', array[]::text[]),
    ('greco', 'Greco', array[]::text[]),
    ('falanghina', 'Falanghina', array[]::text[]),
    ('cortese', 'Cortese', array[]::text[]),
    ('arneis', 'Arneis', array[]::text[]),
    ('timorasso', 'Timorasso', array[]::text[]),
    ('pecorino', 'Pecorino', array[]::text[]),
    ('grillo', 'Grillo', array[]::text[]),
    ('catarratto', 'Catarratto', array[]::text[]),
    ('moscato-bianco', 'Moscato Bianco', array['Muscat Blanc à Petits Grains']),
    ('gruner-veltliner', 'Grüner Veltliner', array[]::text[]),
    ('zweigelt', 'Zweigelt', array[]::text[]),
    ('gamay', 'Gamay', array[]::text[]),
    ('pinotage', 'Pinotage', array[]::text[])
  ) t(slug, name, syn)
  loop
    insert into catalog.grape_varieties (slug, name) values (v_row.slug, v_row.name) on conflict (slug) do nothing;
    select id into v_id from catalog.grape_varieties where slug = v_row.slug;
    insert into catalog.grape_synonyms (key, variety_id) values (public.vini_normalizza(v_row.name), v_id) on conflict (key) do nothing;
    foreach v_syn in array v_row.syn loop
      insert into catalog.grape_synonyms (key, variety_id) values (public.vini_normalizza(v_syn), v_id) on conflict (key) do nothing;
    end loop;
  end loop;
end
$seed$;

-- [2] attributo per annata -------------------------------------------------------------------------------------------------------
insert into catalog.attribute_definitions (key, subject_type, value_type, description) values
  ('grapes_vintage', 'vintage', 'list', 'Composizione dei vitigni di una annata (con percentuale solo se documentata)')
on conflict (key) do nothing;

-- [3] validazione ------------------------------------------------------------------------------------------------------
-- Forma ammessa: lista di 1..20 oggetti {name, percent?}; nome testuale 2..80 senza controlli; percentuale nulla o in (0, 100]; la somma
-- delle percentuali dichiarate non supera 100,5 (arrotondamenti della fonte); nessun vitigno ripetuto (stessa chiave risolta).
-- il nome di un elemento: una stringa (forma storica «["Nebbiolo"]») oppure un oggetto {name, percent?}
create or replace function catalog.grape_item_name(p_item jsonb)
returns text language sql immutable set search_path = '' as $$
  select case jsonb_typeof(p_item) when 'string' then p_item #>> '{}' when 'object' then p_item ->> 'name' end;
$$;

create or replace function catalog.grapes_validate(p_value jsonb)
returns void language plpgsql stable security definer set search_path = '' as $$
declare
  v_n integer;
  v_sum numeric := 0;
  v_item record;
  v_keys text[] := array[]::text[];
  v_key text;
begin
  if p_value is null or jsonb_typeof(p_value) <> 'array' then
    raise exception 'catalog: i vitigni sono una lista' using errcode = '23514';
  end if;
  v_n := jsonb_array_length(p_value);
  if v_n not between 1 and 20 then
    raise exception 'catalog: da 1 a 20 vitigni' using errcode = '23514';
  end if;
  for v_item in select g.item from jsonb_array_elements(p_value) g(item) loop
    if jsonb_typeof(v_item.item) = 'object' then
      if (v_item.item - array['name', 'percent']) <> '{}'::jsonb or not (v_item.item ? 'name') or jsonb_typeof(v_item.item -> 'name') is distinct from 'string' then
        raise exception 'catalog: ogni vitigno è un nome oppure un oggetto {name, percent}' using errcode = '23514';
      end if;
    elsif jsonb_typeof(v_item.item) <> 'string' then
      raise exception 'catalog: ogni vitigno è un nome oppure un oggetto {name, percent}' using errcode = '23514';
    end if;
    if coalesce(length(btrim(catalog.grape_item_name(v_item.item))), 0) not between 2 and 80 or catalog.grape_item_name(v_item.item) ~ '[[:cntrl:]\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]'
       or catalog.grape_item_name(v_item.item) !~ '[[:alnum:]]' then
      raise exception 'catalog: nome di vitigno non valido' using errcode = '23514';
    end if;
    if jsonb_typeof(v_item.item) = 'object' and v_item.item ? 'percent' and jsonb_typeof(v_item.item -> 'percent') <> 'null' then
      if jsonb_typeof(v_item.item -> 'percent') <> 'number' then
        raise exception 'catalog: percentuale non valida (0 < p <= 100)' using errcode = '23514';
      end if;
      if (v_item.item ->> 'percent')::numeric <= 0 or (v_item.item ->> 'percent')::numeric > 100 then
        raise exception 'catalog: percentuale non valida (0 < p <= 100)' using errcode = '23514';
      end if;
      v_sum := v_sum + (v_item.item ->> 'percent')::numeric;
    end if;
    v_key := coalesce((select 'id:' || y.variety_id::text from catalog.grape_synonyms y where y.key = public.vini_normalizza(catalog.grape_item_name(v_item.item))),
                      'txt:' || public.vini_normalizza(catalog.grape_item_name(v_item.item)));
    if v_key = any (v_keys) then
      raise exception 'catalog: vitigno ripetuto' using errcode = '23514';
    end if;
    v_keys := v_keys || v_key;
  end loop;
  if v_sum > 100.5 then
    raise exception 'catalog: le percentuali superano il 100%%' using errcode = '23514';
  end if;
end;
$$;

create or replace function catalog.grapes_valid(p_value jsonb)
returns boolean language plpgsql stable security definer set search_path = '' as $$
begin
  perform catalog.grapes_validate(p_value);
  return true;
exception when others then
  return false;
end;
$$;

-- la composizione di un record di fonte, come lista {name, percent?}: solo se è la composizione del vino (non il disciplinare di una
-- denominazione) e solo se valida; altrimenti niente. Mai dedotta dal nome.
create or replace function catalog.grapes_from_record(p_payload jsonb)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v jsonb;
begin
  if p_payload #>> '{grapes_scope}' is distinct from 'wine_composition' then return null; end if;
  if jsonb_typeof(p_payload -> 'grapes') is distinct from 'array' then return null; end if;
  if jsonb_array_length(p_payload -> 'grapes') not between 1 and 20 then return null; end if;
  -- tutto o niente: un elemento che non è un oggetto {name, percent?} con nome testuale, o con una percentuale non numerica, annulla l'intera composizione
  -- (mai una composizione parziale presentata come completa)
  if exists (select 1 from jsonb_array_elements(p_payload -> 'grapes') g(item)
              where jsonb_typeof(g.item) is distinct from 'object' or jsonb_typeof(g.item -> 'name') is distinct from 'string'
                 or (g.item - array['name', 'percent']) <> '{}'::jsonb
                 or (g.item ? 'percent' and jsonb_typeof(g.item -> 'percent') not in ('number', 'null'))) then
    return null;
  end if;
  select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('name', btrim(g.item ->> 'name'),
                   'percent', case when jsonb_typeof(g.item -> 'percent') = 'number' then g.item -> 'percent' end)) order by g.ord)
    into v from jsonb_array_elements(p_payload -> 'grapes') with ordinality g(item, ord);
  if v is null or not catalog.grapes_valid(v) then return null; end if;
  return v;
end;
$$;

-- una composizione (valore di una rivendicazione) dichiara il vitigno cercato? (id risolti dal dizionario con i sinonimi, oppure lo stesso testo)
create or replace function catalog.grapes_value_matches(p_value jsonb, p_ids integer[], p_key text)
returns boolean language sql stable security definer set search_path = '' as $$
  select jsonb_typeof(p_value) = 'array' and exists (select 1 from jsonb_array_elements(case when jsonb_typeof(p_value) = 'array' then p_value else '[]'::jsonb end) g(item)
                  where catalog.grape_item_name(g.item) is not null
                    and (public.vini_normalizza(catalog.grape_item_name(g.item)) = p_key
                         or exists (select 1 from catalog.grape_synonyms y
                                     where y.key = public.vini_normalizza(catalog.grape_item_name(g.item)) and y.variety_id = any (p_ids))));
$$;

-- porta generica delle rivendicazioni: le composizioni di vitigni si validano prima di essere scritte
create or replace function catalog.propose_attribute_claim(p_attribute_key text, p_subject_type text, p_subject_id uuid, p_value jsonb,
  p_source_id uuid, p_source_record_id bigint default null, p_evidence_note text default null, p_actor text default null)
returns bigint language plpgsql security definer set search_path = '' as $$
declare
  v_actor text := catalog.require_actor(p_actor);
  v_id bigint;
begin
  if p_subject_type not in ('producer', 'wine', 'vintage', 'format') then
    raise exception 'catalog: tipo di soggetto non valido' using errcode = '22023';
  end if;
  if p_attribute_key in ('grapes', 'grapes_vintage') then
    perform catalog.grapes_validate(p_value);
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

-- la composizione è leggibile solo finché è «viva»: accettata, fonte autorizzata, record di fonte non ritirato, annata sostenuta
create or replace function catalog.grape_claim_live(p_claim bigint)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from catalog.attribute_claims a
                   join catalog.sources s on s.id = a.source_id and s.authorization_status = 'authorized'
                  where a.id = p_claim and a.status = 'accepted'
                    and catalog.grapes_valid(a.value)
                    -- il record di fonte è vivo e dichiara ancora QUESTA composizione come composizione del vino (scopo compreso)
                    and (a.source_record_id is null or exists (select 1 from catalog.source_records r where r.id = a.source_record_id and r.removed_from_source_at is null
                                                                  and catalog.grapes_from_record(r.payload) is not distinct from a.value))
                    and (a.vintage_id is null or catalog.variant_documented(a.vintage_id)));
$$;

-- [5] registrazione dalla decisione del curatore: sul vino, oppure sull'annata dichiarata dal record ----------------------------------
create or replace function catalog.source_proposal_claims_register(p_contribution_id bigint, p_wine_id uuid, p_actor text)
returns integer language plpgsql volatile security definer set search_path = '' as $$
declare
  v_e catalog.source_proposal_evidence%rowtype;
  v_c catalog.contributions%rowtype;
  v_n integer := 0;
  v_m record;
  v_val jsonb;
  v_vint uuid;
  v_key text;
  v_dup boolean;
begin
  select * into v_e from catalog.source_proposal_evidence where contribution_id = p_contribution_id;
  if not found or v_e.attributes = '{}'::jsonb then return 0; end if;
  select * into v_c from catalog.contributions where id = p_contribution_id;
  -- annata dichiarata esplicitamente dal record (mai dedotta dal nome) e registrata sul vino: la composizione vale per quell'annata
  v_vint := case when (v_c.identity ->> 'annata') ~ '^[0-9]{4}$'
                 then (select a.id from catalog.wine_vintages a where a.wine_id = p_wine_id and a.vintage_year = (v_c.identity ->> 'annata')::integer) end;
  for v_m in select * from (values ('designation', 'declared_designation'), ('wine_type', 'declared_wine_type'),
                                   ('format_ml', 'declared_format_ml'), ('grapes', 'grapes')) t(k, attr) where v_e.attributes ? t.k
  loop
    v_val := v_e.attributes -> v_m.k;
    v_key := v_m.attr;
    -- il formato è una LISTA di volumi: un solo valore dichiarato diventa una lista di uno
    if v_m.k = 'format_ml' then v_val := jsonb_build_array(v_val); end if;
    if v_m.k = 'grapes' and not catalog.grapes_valid(v_val) then continue; end if;
    -- alla decisione il record di fonte deve dichiarare ancora QUESTA composizione come composizione del vino (scopo compreso; mai un'evidenza vecchia)
    if v_m.k = 'grapes' and not exists (select 1 from catalog.source_records r where r.id = v_e.source_record_id and r.removed_from_source_at is null
                                          and catalog.grapes_from_record(r.payload) is not distinct from v_val) then continue; end if;
    -- annata dichiarata dal record ma non registrata sul vino: la composizione è di UNA annata, non si trasforma in composizione del vino
    if v_m.k = 'grapes' and (v_c.identity ->> 'annata') ~ '^[0-9]{4}$' and v_vint is null then continue; end if;
    if v_m.k = 'grapes' and v_vint is not null then
      v_key := 'grapes_vintage';
      select exists (select 1 from catalog.attribute_claims c where c.vintage_id = v_vint and c.attribute_key = v_key
                      and c.status in ('proposed', 'accepted') and c.value = v_val and c.source_record_id = v_e.source_record_id) into v_dup;
    else
      select exists (select 1 from catalog.attribute_claims c where c.wine_id = p_wine_id and c.attribute_key = v_key
                      and c.status in ('proposed', 'accepted') and c.value = v_val and c.source_record_id = v_e.source_record_id) into v_dup;
    end if;
    if not v_dup then
      insert into catalog.attribute_claims (attribute_key, wine_id, vintage_id, value, source_id, source_record_id, evidence_note)
      values (v_key, case when v_key = 'grapes_vintage' then null else p_wine_id end, case when v_key = 'grapes_vintage' then v_vint end,
              v_val, v_e.source_id, v_e.source_record_id,
              'Dichiarato dal record di fonte ' || v_e.external_id || ' (revisione ' || v_e.revision || ', proposta ' || p_contribution_id || ')');
      v_n := v_n + 1;
    end if;
  end loop;
  return v_n;
end;
$$;
-- [6] generatore: la composizione entra solo se il record dichiara `grapes_scope = wine_composition` ed è valida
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
                       'reopened', v_reopened, 'superseded', v_superseded, 'rejected', v_rejected, 'after', v_after));
  return jsonb_build_object('source', p_source_code, 'considered', v_considered, 'classes', v_classes, 'proposals_created', v_created,
    'proposals_existing', v_existing, 'proposals_refreshed', v_refreshed, 'proposals_reopened', v_reopened, 'proposals_superseded', v_superseded,
    'rejected_by_gate', v_rejected, 'rejected_codes', v_rejected_codes, 'skipped_without_wine_name', v_no_name,
    'enrichment_nothing_to_add', v_enrich_nothing, 'skipped_busy_or_removed', v_busy, 'next_after', case when v_more then v_last end);
end;
$function$;

-- [6b] lacuna di arricchimento: la composizione già proposta o accettata, sul vino o su una sua annata, non si ripropone
CREATE OR REPLACE FUNCTION catalog.source_enrichment_gap(p_wine_id uuid, p_attrs jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_w catalog.wines%rowtype;
  v_out jsonb := '{}'::jsonb;
  v_ml integer;
begin
  select * into v_w from catalog.wines where id = catalog.wine_effective(p_wine_id);
  if not found then return p_attrs; end if;
  -- denominazione e tipologia si propongono solo dove il canonico è VUOTO: i vocabolari di fonte e canonico non coincidono
  -- ('Red' / 'Still') e una differenza di parole non è un'informazione nuova
  if p_attrs ? 'designation' and public.vini_normalizza(coalesce(v_w.designation, '')) = '' then
    v_out := v_out || jsonb_build_object('designation', p_attrs -> 'designation');
  end if;
  if p_attrs ? 'wine_type' and public.vini_normalizza(coalesce(v_w.wine_type, '')) = '' then
    v_out := v_out || jsonb_build_object('wine_type', p_attrs -> 'wine_type');
  end if;
  if p_attrs ? 'format_ml' then
    v_ml := (p_attrs ->> 'format_ml')::integer;
    if not exists (select 1 from catalog.wine_vintages a join catalog.wine_formats f on f.vintage_id = a.id
                    where a.wine_id = v_w.id and f.volume_ml = v_ml)
       and not exists (select 1 from catalog.attribute_claims c where c.wine_id = v_w.id and c.attribute_key = 'declared_format_ml'
                        and c.status in ('proposed', 'accepted') and c.value @> to_jsonb(v_ml)) then
      v_out := v_out || jsonb_build_object('format_ml', p_attrs -> 'format_ml');
    end if;
  end if;
  if p_attrs ? 'grapes' and not exists (select 1 from catalog.attribute_claims c
                                         where (c.wine_id = v_w.id or c.vintage_id in (select a.id from catalog.wine_vintages a where a.wine_id = v_w.id))
                                           and c.attribute_key in ('grapes', 'grapes_vintage')
                                           and c.status in ('proposed', 'accepted') and c.value = p_attrs -> 'grapes') then
    v_out := v_out || jsonb_build_object('grapes', p_attrs -> 'grapes');
  end if;
  return v_out;
end;
$function$;

-- [7] ricerca per caratteristiche: nuovo argomento «vitigno» (la firma a 9 argomenti non esiste più: un solo motore)
drop function if exists public.vini_canonici_per_caratteristiche(text, text, text[], text[], integer, integer, boolean, integer, text);
CREATE OR REPLACE FUNCTION public.vini_canonici_per_caratteristiche(p_colore text DEFAULT NULL::text, p_stile text DEFAULT NULL::text, p_luoghi text[] DEFAULT ARRAY[]::text[], p_testo text[] DEFAULT ARRAY[]::text[], p_limite integer DEFAULT 15, p_annata integer DEFAULT NULL::integer, p_non_millesimato boolean DEFAULT NULL::boolean, p_formato_ml integer DEFAULT NULL::integer, p_denominazione text DEFAULT NULL::text, p_vitigno text DEFAULT NULL::text)
 RETURNS TABLE(fonte text, vino_id uuid, lwin7 text, produttore text, nome text, paese text, territorio text, territorio_tipo text, denominazione text, tipo text, colore text, punteggio integer, corrispondenze text[], fonte_nome text, fonte_licenza text, attribuzione text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  c_limite_utente constant integer := 30;
  v_uid uuid := auth.uid();
  v_limite integer := least(greatest(coalesce(p_limite, 15), 1), 20);
  v_colore text := nullif(lower(btrim(coalesce(p_colore, ''))), '');
  v_stile text := nullif(lower(btrim(coalesce(p_stile, ''))), '');
  v_annata integer := p_annata;
  v_nv boolean := coalesce(p_non_millesimato, false);
  v_formato integer := p_formato_ml;
  -- solo lettere, cifre, spazi e trattino: «%» e «_» non sono metacaratteri del confronto (un vincolo obbligatorio non diventa «tutto»)
  v_denom text := nullif(btrim(left(regexp_replace(catalog.fold_text(left(coalesce(p_denominazione, ''), 80)), '[^a-z0-9 -]', '', 'g'), 60)), '');
  v_attr boolean;
  -- vitigno: testo normalizzato e corto; si risolve nel dizionario (sinonimi compresi), altrimenti vale solo lo stesso testo
  v_vit text := nullif(btrim(left(public.vini_normalizza(left(coalesce(p_vitigno, ''), 80)), 60)), '');
  v_vit_ids integer[] := array[]::integer[];
  v_luoghi text[];
  v_testo text[];
  v_chiavi text[];
  v_radici bigint[];
  v_paesi bigint[];
  v_tutti bigint[];
  v_strutturato boolean;
  v_corr text[];
  v_base text;
  v_punti text;
  v_qualsiasi text;
  v_tutte text;
  v_conta text;
  v_sql text;
  v_righe jsonb;
begin
  -- Interruttore spento (default), nessuna sessione, valori fuori dalle liste chiuse: nessuna riga e nulla consumato.
  if v_uid is null
     or not coalesce((select s.enabled from catalog.public_projection_settings s), false) then
    return;
  end if;
  if (v_colore is not null and v_colore <> all (array['red', 'white', 'rose', 'mixed']))
     or (v_stile is not null and v_stile <> all (array['still', 'sparkling', 'fortified'])) then
    return;
  end if;
  -- annata, non millesimato e formato: valori fuori dai limiti del catalogo o in contraddizione fra loro (un vino non millesimato non ha
  -- un'annata) = nessuna riga; mai un vincolo ignorato per «produrre risultati»
  if (v_annata is not null and (v_annata < 1800 or v_annata > 2100)) or (v_formato is not null and (v_formato < 50 or v_formato > 100000))
     or (v_nv and v_annata is not null) then
    return;
  end if;
  v_attr := v_annata is not null or v_nv or v_formato is not null;
  -- un vitigno richiesto che dopo la normalizzazione è vuoto («%», «---») non diventa «nessun vincolo»: nessuna riga
  if nullif(btrim(coalesce(p_vitigno, '')), '') is not null and v_vit is null then
    return;
  end if;
  if v_vit is not null then
    select coalesce(array_agg(distinct y2.variety_id), array[]::integer[]) into v_vit_ids
      from catalog.grape_synonyms y1 join catalog.grape_synonyms y2 on y2.variety_id = y1.variety_id where y1.key = v_vit;
  end if;

  -- Luoghi e parole: normalizzati, corti, pochi. Un elemento vuoto dopo la normalizzazione non è un vincolo.
  select coalesce(array_agg(distinct k), array[]::text[]) into v_luoghi
    from (select left(public.vini_normalizza(left(x, 120)), 60) as k from unnest((coalesce(p_luoghi, array[]::text[]))[1:5]) x) q
   where k <> '';
  select coalesce(array_agg(distinct k), array[]::text[]) into v_testo
    from (select left(public.vini_normalizza(left(x, 80)), 40) as k from unnest((coalesce(p_testo, array[]::text[]))[1:4]) x) q
   where length(k) >= 3;

  v_strutturato := v_colore is not null or v_stile is not null or cardinality(v_luoghi) > 0 or v_attr or v_denom is not null or v_vit is not null;
  if not v_strutturato and cardinality(v_testo) = 0 then
    return;
  end if;
  -- protezione comune delle ricerche (WI-016): posti di concorrenza per identità e globali, tetti al minuto/ora. Non fa nulla fuori
  -- dalle richieste API (SQL del proprietario, griglie); un rifiuto annulla la transazione e non consuma il limite per utente.
  perform private.lettura_consenti('ricerca_caratteristiche');
  perform private.rate_limit_consume('ricerca-caratteristiche', 'user:' || v_uid::text, c_limite_utente, 60);

  -- Luogo: paese (alias di WI-009), regione (alias LWIN o nome italiano), oppure il nome di un territorio del catalogo
  -- (denominazione, zona). Il risultato sono i territori di partenza; i paesi servono a includere i vini del produttore di
  -- quel paese anche quando il vino non ha un territorio proprio.
  if cardinality(v_luoghi) > 0 then
    select coalesce(array_agg(distinct k), array[]::text[]) into v_chiavi
      from (
        select x as k from unnest(v_luoghi) x
        union
        select catalog.fold_text(a2.alias)
          from public.wine_country_aliases a1
          join public.wine_country_aliases a2 on a2.iso = a1.iso
         where a1.alias_key = any (v_luoghi)
        union
        select catalog.fold_text(c.nome)
          from public.wine_country_aliases a1 join public.wine_countries c on c.iso = a1.iso
         where a1.alias_key = any (v_luoghi)
        union
        select catalog.fold_text(c.nome) from public.wine_countries c where public.vini_normalizza(c.nome) = any (v_luoghi)
        union
        -- il nome italiano di un paese porta anche ai suoi nomi LWIN originali («Italia» -> «Italy»)
        select catalog.fold_text(a2.alias)
          from public.wine_countries c join public.wine_country_aliases a2 on a2.iso = c.iso
         where public.vini_normalizza(c.nome) = any (v_luoghi)
        union
        select catalog.fold_text(a2.alias)
          from public.wine_region_aliases a1
          join public.wine_region_aliases a2 on a2.paese = a1.paese and a2.nome = a1.nome
         where a1.alias_key = any (v_luoghi)
        union
        select catalog.fold_text(r.nome)
          from public.wine_regions r where public.vini_normalizza(r.nome) = any (v_luoghi)
        union
        select catalog.fold_text(a2.alias)
          from public.wine_regions r
          join public.wine_region_aliases a2 on a2.paese = r.paese and a2.nome = r.nome
         where public.vini_normalizza(r.nome) = any (v_luoghi)
      ) q
     where k is not null;
    select coalesce(array_agg(t.id), array[]::bigint[]),
           coalesce(array_agg(t.id) filter (where t.kind = 'country'), array[]::bigint[])
      into v_radici, v_paesi
      from catalog.territories t where t.name_key = any (v_chiavi);
    if cardinality(v_radici) = 0 then
      return;
    end if;
    with recursive d(id, depth) as (
      select x, 0 from unnest(v_radici) x
      union
      select e.child_id, d.depth + 1 from d join catalog.territory_edges e on e.parent_id = d.id where d.depth < 6
    )
    select coalesce(array_agg(distinct d.id), array[]::bigint[]) into v_tutti from d;
  else
    v_tutti := array[]::bigint[];
    v_paesi := array[]::bigint[];
  end if;

  -- Che cosa ha deciso ogni riga: i vincoli obbligatori sono uguali per tutte le righe del risultato.
  v_corr := array[]::text[]
    || case when v_colore is not null then array['colore'] else array[]::text[] end
    || case when v_stile is not null then array['stile'] else array[]::text[] end
    || case when cardinality(v_luoghi) > 0 then array['luogo'] else array[]::text[] end
    || case when v_annata is not null then array['annata'] else array[]::text[] end
    || case when v_nv then array['non_millesimato'] else array[]::text[] end
    || case when v_formato is not null then array['formato'] else array[]::text[] end
    || case when v_denom is not null then array['denominazione'] else array[]::text[] end
    || case when v_vit is not null then array['vitigno'] else array[]::text[] end;

  -- Predicato comune: visibilità identica alla ricerca canonica + vincoli obbligatori. SQL dinamico con parametri ($1..$5)
  -- perché le liste di territori possono essere lunghe e le parole devono arrivare come condizioni dirette su `search_key`
  -- (indice trigramma): una sotto-interrogazione per riga costava 4,9 s a 200.000 vini (misurato, wi014b).
  v_base := 'from catalog.wines w0
      join catalog.producers q0 on q0.id = w0.producer_id
      join catalog.producers p0 on p0.id = case when q0.status = ''merged'' then catalog.producer_final(q0.id) else q0.id end and p0.status = ''active''
      left join catalog.sources s0 on s0.id = w0.source_id and s0.authorization_status = ''authorized''
     where w0.status = ''active''
       and ((w0.origin = ''promotion'' and s0.id is not null) or (w0.origin = ''manual'' and w0.native_published_at is not null))'
    || case when v_colore is not null then ' and lower(w0.colour) = $3' else '' end
    || case when v_stile is null then ''
            when v_stile = 'fortified' then ' and lower(w0.wine_type) = ''fortified wine'''
            else ' and lower(w0.sub_type) = $4' end
    || case when cardinality(v_luoghi) > 0
            then ' and (w0.territory_id = any ($1) or q0.country_territory_id = any ($2) or p0.country_territory_id = any ($2))'
            else '' end
    -- annata / non millesimato / formato valgono sulla STESSA annata registrata (una riga di catalog.wine_vintages, con il suo formato)
    || case when v_attr then ' and exists (select 1 from catalog.wine_vintages v0'
              || case when v_formato is not null then ' join catalog.wine_formats f0 on f0.vintage_id = v0.id' else '' end
              || ' where v0.wine_id = w0.id and catalog.variant_documented(v0.id)'
              || case when v_annata is not null then ' and v0.vintage_year = $6' else '' end
              || case when v_nv then ' and v0.is_non_vintage' else '' end
              || case when v_formato is not null then ' and f0.volume_ml = $7 and catalog.format_documented(f0.id)' else '' end || ')'
            else '' end
    -- denominazione: attributo `designation` del vino (uguale o seguito da una qualifica, es. «Barolo DOCG») oppure nome del vino
    || case when v_denom is not null
            then ' and (catalog.fold_text(w0.designation) = $8 or catalog.fold_text(w0.designation) like $8 || '' %'''
              || ' or replace(catalog.fold_text(w0.designation), ''-'', '' '') = replace($8, ''-'', '' '')'   -- «Saint-Julien» = «Saint Julien»
              || ' or w0.search_key like ''%'' || replace($8, ''-'', '' '') || ''%'')'
            else '' end
    -- vitigno: una composizione ACCETTATA e viva (fonte autorizzata, record non ritirato, annata sostenuta) lo dichiara; mai dedotto dal nome
    || case when v_vit is not null
            -- due EXISTS indicizzati (per vino, per annata) invece di un OR: ognuno usa il proprio indice di attribute_claims
            then ' and (exists (select 1 from catalog.attribute_claims g0 where g0.wine_id = w0.id and g0.attribute_key = ''grapes'' and g0.status = ''accepted'''
              || ' and catalog.grapes_value_matches(g0.value, $9, $10) and catalog.grape_claim_live(g0.id))'
              || ' or exists (select 1 from catalog.wine_vintages v1 join catalog.attribute_claims g1 on g1.vintage_id = v1.id'
              || ' where v1.wine_id = w0.id and g1.attribute_key = ''grapes_vintage'' and g1.status = ''accepted'''
              -- con annata / non millesimato nel filtro, la composizione di annata deve essere quella STESSA annata
              || case when v_annata is not null then ' and v1.vintage_year = $6' else '' end
              || case when v_nv then ' and v1.is_non_vintage' else '' end
              || ' and catalog.grapes_value_matches(g1.value, $9, $10) and catalog.grape_claim_live(g1.id)))'
            else '' end;
  v_punti := (25 * (v_colore is not null)::int + 15 * (v_stile is not null)::int + 40 * (cardinality(v_luoghi) > 0)::int
              + 20 * (v_annata is not null)::int + 20 * v_nv::int + 10 * (v_formato is not null)::int + 30 * (v_denom is not null)::int + 30 * (v_vit is not null)::int)::text;

  if cardinality(v_testo) > 0 then
    select string_agg(format('w0.search_key like %L', '%' || t || '%'), ' or '),
           string_agg(format('w0.search_key like %L', '%' || t || '%'), ' and '),
           string_agg(format('(w0.search_key like %L)::int', '%' || t || '%'), ' + ')
      into v_qualsiasi, v_tutte, v_conta
      from unnest(v_testo) t;
  end if;

  if cardinality(v_testo) = 0 then
    -- nessuna parola: tutte le righe valgono quanto i vincoli; si scorre l'indice di `search_key` e ci si ferma al tetto
    v_sql := format('select coalesce(jsonb_agg(jsonb_build_object(''vino_id'', x.vino_id, ''punteggio'', x.punteggio, ''ord'', x.ord) order by x.ord), ''[]''::jsonb)
        from (select w0.id as vino_id, %s as punteggio, row_number() over (order by w0.search_key, w0.lwin7, w0.id) as ord %s
               order by w0.search_key, w0.lwin7, w0.id limit $5) x', v_punti, v_base);
  elsif not v_strutturato then
    -- solo parole: tutte obbligatorie
    v_sql := format('select coalesce(jsonb_agg(jsonb_build_object(''vino_id'', x.vino_id, ''punteggio'', x.punteggio, ''ord'', x.ord) order by x.ord), ''[]''::jsonb)
        from (select w0.id as vino_id, 10 * (%s) as punteggio,
                     row_number() over (order by w0.search_key, w0.lwin7, w0.id) as ord %s and (%s)
               order by w0.search_key, w0.lwin7, w0.id limit $5) x', v_conta, v_base, v_tutte);
  else
    -- vincoli + parole: prima le righe che contengono parole (più parole prima), poi le altre; le parole ordinano, non escludono
    v_sql := format('select coalesce(jsonb_agg(jsonb_build_object(''vino_id'', y.vino_id, ''punteggio'', y.punteggio, ''ord'', y.ord) order by y.ord), ''[]''::jsonb)
        from (select u.vino_id, u.punteggio, row_number() over (order by u.punteggio desc, u.search_key, u.lw, u.vino_id) as ord
                from (
                  (select w0.id as vino_id, %1$s + 10 * (%2$s) as punteggio, w0.search_key, w0.lwin7 as lw %3$s and (%4$s)
                    order by 2 desc, w0.search_key, w0.lwin7, w0.id limit $5)
                  union all
                  (select w0.id as vino_id, %1$s as punteggio, w0.search_key, w0.lwin7 as lw %3$s and not (%4$s)
                    order by w0.search_key, w0.lwin7, w0.id limit $5)
                ) u
               order by u.punteggio desc, u.search_key, u.lw, u.vino_id limit $5) y', v_punti, v_conta, v_base, v_qualsiasi);
  end if;
  execute v_sql into v_righe using v_tutti, v_paesi, v_colore, v_stile, v_limite, v_annata, v_formato, v_denom, v_vit_ids, v_vit;

  return query
    select 'catalogo_canonico'::text, w.id, case when w.origin = 'promotion' or als.id is not null then w.lwin7 end,
           p.name, w.name, cp.name, t.name, t.kind, w.designation, w.wine_type, w.colour,
           k.punteggio,
           v_corr || array(select 'parola:' || x from unnest(v_testo) x where w.search_key like '%' || x || '%' order by x),
           coalesce(s.name, 'Catalogo Vinea'), s.license,
           case when w.origin = 'promotion' then s.attribution_text
                else 'Scheda del catalogo Vinea, verificata da un curatore.'
                     || coalesce(' Codice LWIN: ' || als.attribution_text, '') end
      from jsonb_to_recordset(v_righe) as k(vino_id uuid, punteggio integer, ord bigint)
      join catalog.wines w on w.id = k.vino_id
      join catalog.producers q on q.id = w.producer_id
      join catalog.producers p on p.id = case when q.status = 'merged' then catalog.producer_final(q.id) else q.id end
      left join catalog.territories cp on cp.id = p.country_territory_id
      left join catalog.territories t on t.id = w.territory_id
      left join catalog.sources s on s.id = w.source_id and s.authorization_status = 'authorized'
      left join lateral (
        select x.id, x.attribution_text from catalog.source_records ar
          join catalog.sources x on x.id = ar.source_id and x.authorization_status = 'authorized'
         where ar.id = w.lwin_assigned_record_id and ar.status = 'Live' and ar.removed_from_source_at is null) als on true
     order by k.ord;
end;
$function$;

comment on function public.vini_canonici_per_caratteristiche(text, text, text[], text[], integer, integer, boolean, integer, text, text) is
  'WI-EXECUTION-14 + 17 E + 18 B. Ricerca per caratteristiche (colore, stile, luoghi, parole del nome, annata, non millesimato, formato, denominazione, vitigno) sul catalogo canonico pubblicabile: filtro strutturato e lessicale, NON vettoriale. Il vitigno vale solo se una composizione accettata e viva lo dichiara (sinonimi risolti dal dizionario chiuso); mai dedotto dal nome. I vincoli sono tutti obbligatori.';
revoke all on function public.vini_canonici_per_caratteristiche(text, text, text[], text[], integer, integer, boolean, integer, text, text) from public, anon, service_role;
grant execute on function public.vini_canonici_per_caratteristiche(text, text, text[], text[], integer, integer, boolean, integer, text, text) to authenticated;

-- [8] contesto del vino (scheda, Sommelier, vino collegato): chiave «vitigni» (il vino collegato legge solo dati_documentati)
CREATE OR REPLACE FUNCTION private.vino_canonico_documentazione(p_wine uuid, p_annata uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select jsonb_build_object(
    'annate', coalesce((select jsonb_agg(jsonb_build_object('anno', v.vintage_year, 'non_millesimato', v.is_non_vintage)
                 order by v.vintage_year desc nulls last)
               from (select * from catalog.wine_vintages x where x.wine_id = p_wine and catalog.variant_documented(x.id)
                      order by x.vintage_year desc nulls last limit 20) v), '[]'::jsonb),
    'dati_documentati', coalesce((select jsonb_agg(jsonb_build_object('attributo', r.attribute_key, 'valore', r.value,
                   'fonte', r.name, 'affidabilita', r.trust_tier, 'annata', r.vintage_year,
                   'licenza', r.license, 'licenza_url', r.license_url, 'attribuzione', r.attribution_text,
                   'fonte_url', r.url)
                 order by r.attribute_key, r.vintage_year)
               from (select a.attribute_key, a.value, s.name, s.trust_tier, s.license, s.license_url,
                            s.attribution_text, s.url, v.vintage_year
                       from catalog.attribute_claims a
                       join catalog.sources s on s.id = a.source_id and s.authorization_status = 'authorized'
                       left join catalog.wine_vintages v on v.id = a.vintage_id
                      where a.status = 'accepted' and a.attribute_key not in ('vintage_documented', 'format_documented')
                        and (a.wine_id = p_wine or v.wine_id = p_wine)
                        and (p_annata is null or a.vintage_id is null or a.vintage_id = p_annata)
                        -- né l'annata né il record di fonte che ritira il suo sostegno restano leggibili da qui (nessuna finestra)
                        and (a.vintage_id is null or catalog.variant_documented(a.vintage_id))
                        and (a.source_record_id is null or exists (select 1 from catalog.source_records sr
                                                                    where sr.id = a.source_record_id and sr.removed_from_source_at is null))
                      order by a.attribute_key, v.vintage_year limit 20) r), '[]'::jsonb),
    -- composizione dei vitigni: dichiarata da una fonte (mai dedotta), percentuale solo se documentata, vitigno canonico se il nome è nel dizionario
    'vitigni', coalesce((select jsonb_agg(jsonb_build_object('livello', x.livello, 'anno', x.anno, 'vitigni', x.items,
                   'fonte', x.name, 'licenza', x.license, 'attribuzione', x.attribution_text) order by (x.livello = 'annata'), x.anno desc nulls last)
               from (select case when a.vintage_id is null then 'vino' else 'annata' end as livello, v.vintage_year as anno,
                            s.name, s.license, s.attribution_text,
                            (select jsonb_agg(jsonb_build_object('dichiarato', catalog.grape_item_name(i.item), 'vitigno', gv.name, 'percentuale', case when jsonb_typeof(i.item) = 'object' then i.item -> 'percent' end) order by i.ord)
                               from jsonb_array_elements(case when jsonb_typeof(a.value) = 'array' then a.value else '[]'::jsonb end) with ordinality i(item, ord)
                               left join catalog.grape_synonyms y on y.key = public.vini_normalizza(catalog.grape_item_name(i.item))
                               left join catalog.grape_varieties gv on gv.id = y.variety_id) as items
                       from catalog.attribute_claims a
                       join catalog.sources s on s.id = a.source_id and s.authorization_status = 'authorized'
                       left join catalog.wine_vintages v on v.id = a.vintage_id
                      where a.status = 'accepted' and a.attribute_key in ('grapes', 'grapes_vintage')
                        and (a.wine_id = p_wine or v.wine_id = p_wine)
                        and (p_annata is null or a.vintage_id is null or a.vintage_id = p_annata)
                        and catalog.grape_claim_live(a.id)
                      order by (a.vintage_id is not null), v.vintage_year desc nulls last limit 20) x), '[]'::jsonb));
$function$;

-- [9] ACL: tutte le funzioni nuove sono interne (nessun EXECUTE per i ruoli applicativi)
revoke all on function catalog.grapes_validate(jsonb), catalog.grapes_valid(jsonb), catalog.grapes_from_record(jsonb),
  catalog.grapes_value_matches(jsonb, integer[], text), catalog.grape_claim_live(bigint), catalog.grape_item_name(jsonb)
  from public, anon, authenticated, service_role, catalog_loader, catalog_curator;
revoke all on function catalog.source_enrichment_gap(uuid, jsonb) from public, anon, authenticated, service_role, catalog_loader, catalog_curator;
revoke all on function catalog.propose_attribute_claim(text, text, uuid, jsonb, uuid, bigint, text, text), catalog.source_proposal_claims_register(bigint, uuid, text), catalog.source_proposals_generate(text, integer, bigint, text)
  from public, anon, authenticated, service_role, catalog_loader, catalog_curator;
grant execute on function catalog.source_proposals_generate(text, integer, bigint, text) to catalog_curator;
grant execute on function catalog.propose_attribute_claim(text, text, uuid, jsonb, uuid, bigint, text, text) to catalog_curator;

do $verifica$
begin
  if catalog.promotion_logic_fingerprint('lwin-conservative-v1') <> '64e038526a78f44070a54498fd0ff607' then
    raise exception 'WI-EXECUTION-18 B: l''impronta della promozione è cambiata';
  end if;
end $verifica$;

notify pgrst, 'reload schema';
