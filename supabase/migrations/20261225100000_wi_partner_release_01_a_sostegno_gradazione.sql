-- WI-PARTNER-RELEASE-01 A — sostegno CORRENTE della gradazione dichiarata da una fonte.
--
-- Difetto (WI-DATA-03, riprodotto sul banco): una gradazione accettata restava leggibile anche dopo che il record di fonte
-- aveva dichiarato un altro valore, o era stato ritirato, o descriveva un altro vino. Le sole tracce di quel valore sono
-- rivendicazioni accettate (`catalog.attribute_claims`): la lettura le trattava tutte come attuali.
--
-- Regola (stesso principio di `catalog.grape_claim_live` per i vitigni). Una gradazione nata da un record di fonte è
-- LEGGIBILE solo finché:
--   1. la fonte è autorizzata e la rivendicazione è accettata;
--   2. il record è vivo (non ritirato) e dichiara ANCORA quell'annata (campo esplicito, mai dedotto) con QUEL valore;
--   3. il record è legato al vino con un'IDENTIFICAZIONE CERTA: l'identificativo `source_record` attivo creato dalla decisione
--      del curatore. Una corrispondenza di nome NON sostituisce l'identificazione: un record non ancora deciso non sostiene
--      nulla. Il nome serve solo a vedere che il record descriva ancora ciò che il curatore ha deciso (codice riga riusato);
--   4. nessun altro record vivo della stessa fonte, identificato con lo stesso vino, dichiara un valore diverso per la stessa
--      annata (per esempio un altro formato): nel dubbio nessun valore, la fonte va interpellata.
-- La rivendicazione NON si tocca: stato e storico restano, cambia solo la lettura. Un valore che altre fonti ancora autorizzate
-- sostengono con una propria rivendicazione accettata resta leggibile dalla loro rivendicazione.
--
-- Superfici corrette (tutte leggono dalla stessa funzione `catalog.source_alcohol_claim_live`):
--   scheda del vino e dati documentati  `private.vino_canonico_documentazione` (anche `vino_collegato_documentazione`,
--                                       `vini_canonici_scheda`, `vini_canonici_scheda_servizio`)
--   Wine Research / Catalog Manager     `catalog.research_context` (la rivendicazione «accettata» offerta al ricercatore)
--   pannello amministrativo             `public.catalogo_admin_code` (`valore_attuale`) e `public.catalogo_admin_vino`
--                                       (nuovo campo `corrente` per ogni attributo)
-- Non toccate: `catalog.wine_sheet` (legge solo rivendicazioni a livello di vino; la gradazione è per annata),
-- `catalog.promotion_simulation` (funzione dell'impronta di promozione LWIN: conta le accettate in modo prudente).
--
-- Nessuna tabella, nessun trigger, nessuna funzione dell'impronta di promozione toccata: l'impronta LWIN resta
-- 64e038526a78f44070a54498fd0ff607 (verificata in fondo). Nessun indice nuovo: il controllo usa gli indici esistenti
-- (`external_identifiers_source_record_active_key`, `external_identifiers_wine_idx`, `source_records_source_id_external_id_key`).

-- [1] il record è legato CON CERTEZZA a questo vino e descrive ancora ciò che il curatore ha deciso
create or replace function catalog.source_record_identifies_wine(p_record bigint, p_wine uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  with recursive m(id) as (
    select catalog.wine_effective(p_wine)
    union
    select w.id from catalog.wines w join m on w.merged_into = m.id
  )
  select exists (
    select 1
      from catalog.source_records r
      join catalog.external_identifiers i
        on i.source_id = r.source_id and i.scheme = 'source_record' and i.value = r.external_id and i.status = 'active'
     where r.id = p_record
       and i.wine_id in (select id from m)
       -- il record descrive ANCORA ciò che il curatore ha deciso: se ha un'evidenza di proposta, il nome è quello della proposta;
       -- un identificativo nato senza proposta (decisione diretta) non ha altro nome di riferimento
       and (nullif(i.evidence ->> 'contribution_id', '') is null
            or public.vini_normalizza((r.payload #>> '{producer,name}') || ' ' || (r.payload #>> '{wine,name}'))
               = (select k.identity_key from catalog.contributions k
                   where k.id = case when i.evidence ->> 'contribution_id' similar to '[0-9]{1,18}' then (i.evidence ->> 'contribution_id')::bigint end)));
$$;

-- [2] il record di fonte sostiene ORA questo valore per questa annata
create or replace function catalog.source_alcohol_record_supports(p_record bigint, p_vintage uuid, p_value numeric)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
      from catalog.source_records r
      join catalog.wine_vintages v on v.id = p_vintage
     where r.id = p_record and r.removed_from_source_at is null
       and catalog.record_declares_variant(r.payload, v.vintage_year, v.is_non_vintage, null)
       and case when jsonb_typeof(r.payload #> '{attributes,alcohol_pct}') = 'number'
                then (r.payload #>> '{attributes,alcohol_pct}')::numeric = p_value else false end
       and catalog.source_record_identifies_wine(r.id, v.wine_id)
       -- nessun altro record vivo della stessa fonte, identificato con lo stesso vino, dice altro per la stessa annata
       and not exists (
         with recursive m(id) as (
           select catalog.wine_effective(v.wine_id)
           union
           select w.id from catalog.wines w join m on w.merged_into = m.id)
         select 1
           from catalog.external_identifiers i
           join catalog.source_records o on o.source_id = i.source_id and o.external_id = i.value
          where i.source_id = r.source_id and i.scheme = 'source_record' and i.status = 'active'
            and i.wine_id in (select id from m)
            and o.id <> r.id and o.removed_from_source_at is null
            -- un record che non descrive più il vino deciso (nome cambiato: codice riga riusato) non è un'altra voce dello stesso vino
            and catalog.source_record_identifies_wine(o.id, v.wine_id)
            and catalog.record_declares_variant(o.payload, v.vintage_year, v.is_non_vintage, null)
            and case when jsonb_typeof(o.payload #> '{attributes,alcohol_pct}') = 'number'
                     then (o.payload #>> '{attributes,alcohol_pct}')::numeric <> p_value else false end));
$$;

-- [3] la rivendicazione accettata è leggibile solo finché il suo record la sostiene (una senza record, inserita dal curatore, resta)
create or replace function catalog.source_alcohol_claim_live(p_claim bigint)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
      from catalog.attribute_claims a
      join catalog.sources s on s.id = a.source_id and s.authorization_status = 'authorized'
     where a.id = p_claim and a.status = 'accepted' and a.attribute_key = 'alcohol_pct'
       and (a.source_record_id is null
            or (jsonb_typeof(a.value) = 'number' and a.vintage_id is not null
                and catalog.source_alcohol_record_supports(a.source_record_id, a.vintage_id, (a.value #>> '{}')::numeric))));
$$;

revoke all on function catalog.source_record_identifies_wine(bigint, uuid), catalog.source_alcohol_record_supports(bigint, uuid, numeric),
                      catalog.source_alcohol_claim_live(bigint)
  from public, anon, authenticated, service_role, catalog_loader, catalog_curator;
-- `source_record_identifies_wine` resta interna (la chiamano solo funzioni SECURITY DEFINER dello stesso proprietario). Le altre due sono
-- LETTURE booleane che anche il curatore deve poter chiamare (lo strumento locale `partner-gradazione.sql` le usa per proporre solo ciò che è
-- sostenuto e per elencare ciò che non lo è); non scrivono e non sono eseguibili da nessun altro ruolo.
grant execute on function catalog.source_alcohol_record_supports(bigint, uuid, numeric), catalog.source_alcohol_claim_live(bigint)
  to catalog_curator;

-- [4] scheda del vino e dati documentati: una condizione in più, il resto del corpo invariato (ACL e configurazione conservate)
create or replace function private.vino_canonico_documentazione(p_wine uuid, p_annata uuid default null)
returns jsonb language sql stable security definer set search_path = '' as $$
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
                        -- WI-PARTNER-RELEASE-01: la gradazione si legge solo finché il record di fonte la dichiara ancora
                        and (a.attribute_key <> 'alcohol_pct' or catalog.source_alcohol_claim_live(a.id))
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
$$;

-- [5] Wine Research / Catalog Manager: la rivendicazione «accettata» che si offre al ricercatore è solo quella ancora sostenuta
create or replace function catalog.research_context(p_claim bigint)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'rivendicazione_id', c.id, 'attributo', c.attribute_key, 'stato', c.status, 'valore', c.value,
    'fonte', jsonb_build_object('codice', s.code, 'affidabilita', s.trust_tier, 'autorizzata', s.authorization_status = 'authorized'),
    'provenienza', (select jsonb_build_object('riferimento', p.reference, 'acquisita', p.retrieved_at, 'attendibilita', p.confidence)
                      from catalog.research_provenance p where p.claim_id = c.id
                     order by p.created_at, p.reference limit 1),
    'riferimenti', coalesce((select jsonb_agg(x.reference order by x.created_at, x.reference)
                      from (select p.reference, p.created_at from catalog.research_provenance p where p.claim_id = c.id
                            order by p.created_at, p.reference limit 20) x), '[]'::jsonb),
    'accettata', (select jsonb_build_object('id', a.id, 'valore', a.value, 'fonte', x.code, 'affidabilita', x.trust_tier)
                    from catalog.attribute_claims a join catalog.sources x on x.id = a.source_id
                   where a.attribute_key = c.attribute_key and a.status = 'accepted'
                     and (a.attribute_key <> 'alcohol_pct' or catalog.source_alcohol_claim_live(a.id))
                     and coalesce(a.producer_id, a.wine_id, a.vintage_id, a.format_id)
                       = coalesce(c.producer_id, c.wine_id, c.vintage_id, c.format_id)),
    'altre_proposte', coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'valore', o.value, 'fonte', x.code,
                          'affidabilita', x.trust_tier) order by o.id)
                      from (select * from catalog.attribute_claims q
                             where q.attribute_key = c.attribute_key and q.status = 'proposed' and q.id <> c.id
                               and coalesce(q.producer_id, q.wine_id, q.vintage_id, q.format_id)
                                 = coalesce(c.producer_id, c.wine_id, c.vintage_id, c.format_id)
                             order by q.id limit 10) o
                      join catalog.sources x on x.id = o.source_id), '[]'::jsonb))
    from catalog.attribute_claims c join catalog.sources s on s.id = c.source_id
   where c.id = p_claim;
$$;

-- [6] pannello amministrativo, coda: «valore attuale» è solo un valore ancora leggibile
create or replace function public.catalogo_admin_code(p_pagina integer default 1, p_per_pagina integer default 20)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_page record;
begin
  perform private.catalog_admin_richiedi();
  select * into v_page from private.catalog_admin_pagina(p_pagina, p_per_pagina);
  return jsonb_build_object(
    'duplicati', coalesce((select jsonb_agg(to_jsonb(r) order by r.id) from (
        select d.id, d.reason as motivo, case when d.wine_a is null then 'producer' else 'wine' end as tipo,
               coalesce((select p.name || ' — ' || w.name || coalesce(' · LWIN ' || w.lwin7, '') from catalog.wines w
                           join catalog.producers p on p.id = w.producer_id where w.id = d.wine_a),
                        (select p.name from catalog.producers p where p.id = d.producer_a)) as primo,
               coalesce((select p.name || ' — ' || w.name || coalesce(' · LWIN ' || w.lwin7, '') from catalog.wines w
                           join catalog.producers p on p.id = w.producer_id where w.id = d.wine_b),
                        (select p.name from catalog.producers p where p.id = d.producer_b)) as secondo,
               d.wine_a as vino_a, d.wine_b as vino_b
          from catalog.duplicate_candidates d where d.review_status = 'open'
         order by d.id limit v_page.righe offset v_page.salto) r), '[]'::jsonb),
    'duplicati_totale', (select count(*) from catalog.duplicate_candidates d where d.review_status = 'open'),
    'attributi', coalesce((select jsonb_agg(to_jsonb(r) order by r.id) from (
        select c.id, c.attribute_key as attributo, c.value as valore, c.evidence_note as evidenza, s.name as fonte,
               coalesce(c.wine_id, (select a.wine_id from catalog.wine_vintages a where a.id = c.vintage_id)) as vino_id,
               (select cur.value from catalog.attribute_claims cur
                 where cur.status = 'accepted' and cur.attribute_key = c.attribute_key
                   and (cur.attribute_key <> 'alcohol_pct' or catalog.source_alcohol_claim_live(cur.id))
                   and coalesce(cur.producer_id, cur.wine_id, cur.vintage_id, cur.format_id)
                     = coalesce(c.producer_id, c.wine_id, c.vintage_id, c.format_id) limit 1) as valore_attuale
          from catalog.attribute_claims c join catalog.sources s on s.id = c.source_id
         where c.status = 'proposed' order by c.id limit v_page.righe offset v_page.salto) r), '[]'::jsonb),
    'attributi_totale', (select count(*) from catalog.attribute_claims c where c.status = 'proposed'),
    'collegamenti', coalesce((select jsonb_agg(to_jsonb(r) order by r.id) from (
        select l.id, l.public_wine_slug as vino_app, l.method as metodo, a.wine_id as vino_id, a.vintage_year as anno,
               p.name as produttore, w.name as nome,
               (select pw.produttore || ' — ' || pw.nome || ' ' || pw.annata::text from public.wines pw where pw.id = l.public_wine_id) as descrizione_app
          from catalog.wine_links l
          join catalog.wine_vintages a on a.id = l.vintage_id
          join catalog.wines w on w.id = a.wine_id
          join catalog.producers p on p.id = w.producer_id
         where l.status = 'proposed' order by l.id limit v_page.righe offset v_page.salto) r), '[]'::jsonb),
    'collegamenti_totale', (select count(*) from catalog.wine_links l where l.status = 'proposed'));
end;
$$;

-- [7] pannello amministrativo, scheda del vino: ogni attributo dichiara se è CORRENTE (lo stato resta quello storico)
create or replace function public.catalogo_admin_vino(p_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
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
               case when c.status = 'proposed' then catalog.grapes_conflict(c.id) end as conflitto_con,
               -- WI-PARTNER-RELEASE-01: una rivendicazione accettata ma non più sostenuta dal record di fonte resta nello storico, non è corrente
               case when c.status = 'accepted' and c.attribute_key = 'alcohol_pct' then catalog.source_alcohol_claim_live(c.id)
                    else c.status = 'accepted' end as corrente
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
$$;
-- (le funzioni sostituite con CREATE OR REPLACE conservano il proprio ACL)

do $verifica$
declare
  v_fp text;
begin
  select catalog.promotion_logic_fingerprint('lwin-conservative-v1') into v_fp;
  if v_fp is distinct from '64e038526a78f44070a54498fd0ff607' then
    raise exception 'WI-PARTNER-RELEASE-01 A: l''impronta della promozione è cambiata (%)', v_fp;
  end if;
end
$verifica$;

notify pgrst, 'reload schema';
