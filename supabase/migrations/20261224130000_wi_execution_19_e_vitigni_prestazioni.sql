-- WI-EXECUTION-19 / E — prestazioni del filtro per vitigno (misurate su un catalogo sintetico: supabase/tests/wi019e_vitigni_prestazioni.sql).
--
-- Misura. Con composizioni accettate sul 14% dei vini (6.667 su 50.000), «solo Nebbiolo» costava 2,8 s e «Sangiovese + annata 2013» 51 s a 200.000 vini:
-- la sotto-interrogazione valutava `grapes_value_matches` e `grape_claim_live` per TUTTE le rivendicazioni accettate (0,3-0,5 ms l'una: `grapes_valid` apre un
-- blocco con eccezione, cioè una sotto-transazione per chiamata), quindi il costo cresceva con il numero di composizioni e non con il tetto di 15 righe; in una
-- transazione lunga la memoria cresceva fino a far uccidere il processo (OOM sul banco). Il catalogo reale è ancora vuoto: nessun effetto oggi, lo sarebbe stato alla
-- prima popolazione.
--
-- Correzione, solo interrogazioni e un indice (nessun dato, nessun trigger, nessuna colonna, nessuna funzione dell'impronta):
--   * `catalog.grape_claim_keys(value)`: le chiavi normalizzate dei vitigni nominati da una composizione (IMMUTABLE);
--   * indice GIN parziale sulle rivendicazioni accettate di composizione: trova i VINI CANDIDATI (le rivendicazioni che nominano il vitigno o un suo sinonimo)
--     senza valutare nulla; la sovrapposizione delle chiavi è esattamente la condizione di `grapes_value_matches`;
--   * con anche l'annata o il «non millesimato» i candidati devono avere quell'annata registrata (condizione necessaria, non sufficiente);
--   * `catalog.wine_has_live_grape(...)`: lo stesso predicato di vitalità di prima, per UN vino. Si verifica DOPO l'ordinamento e fino al tetto: la sotto-interrogazione
--     ordinata produce i candidati senza valutarlo (OFFSET 0 impedisce di spingere il filtro sotto l'ordinamento) e il filtro esterno si ferma alla quindicesima riga viva.
-- Significato identico (stesse condizioni, stessa vitalità, stessa annata, stesso ordine): lo provano wi018b (21 casi), wi014a, wi019a-c e wi019e.
-- Impronta della promozione LWIN invariata: verificata in fondo.

create or replace function catalog.grape_claim_keys(p_value jsonb) returns text[]
language sql immutable parallel safe set search_path = ''
as $f$
  select coalesce(array_agg(distinct public.vini_normalizza(catalog.grape_item_name(g.item))), array[]::text[])
    from jsonb_array_elements(case when jsonb_typeof(p_value) = 'array' then p_value else '[]'::jsonb end) g(item)
   where catalog.grape_item_name(g.item) is not null
$f$;

-- Manutenzione: l'indice dipende dal normalizzatore (`public.vini_normalizza`, `catalog.grape_item_name`). Se uno dei due cambia, `REINDEX INDEX catalog.attribute_claims_grape_keys_idx`
-- è obbligatorio, altrimenti il filtro per vitigno darebbe falsi negativi silenziosi. La creazione non è `concurrently` (una migration gira in transazione): il catalogo è ancora vuoto.
create index if not exists attribute_claims_grape_keys_idx on catalog.attribute_claims using gin (catalog.grape_claim_keys(value))
  where attribute_key in ('grapes', 'grapes_vintage') and status = 'accepted';

create or replace function catalog.wine_has_live_grape(p_wine uuid, p_ids integer[], p_key text, p_annata integer, p_nv boolean) returns boolean
language sql stable set search_path = '' cost 1000
as $f$
  select exists (select 1 from catalog.attribute_claims g0
                  where g0.wine_id = p_wine and g0.attribute_key = 'grapes' and g0.status = 'accepted'
                    and catalog.grapes_value_matches(g0.value, p_ids, p_key) and catalog.grape_claim_live(g0.id))
      or exists (select 1 from catalog.wine_vintages v1 join catalog.attribute_claims g1 on g1.vintage_id = v1.id
                  where v1.wine_id = p_wine and g1.attribute_key = 'grapes_vintage' and g1.status = 'accepted'
                    and (p_annata is null or v1.vintage_year = p_annata)
                    and (not coalesce(p_nv, false) or v1.is_non_vintage)
                    and catalog.grapes_value_matches(g1.value, p_ids, p_key) and catalog.grape_claim_live(g1.id))
$f$;
revoke all on function catalog.grape_claim_keys(jsonb) from public, anon, authenticated, service_role, catalog_loader, catalog_curator;
revoke all on function catalog.wine_has_live_grape(uuid, integer[], text, integer, boolean) from public, anon, authenticated, service_role, catalog_loader, catalog_curator;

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
  v_vit_chiavi text[] := array[]::text[];
  v_live text := '';
  v_pre_g text := '';
  v_pre_v text := '';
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
    -- WI-EXECUTION-19 E: tutte le chiavi con cui una composizione può nominare quel vitigno (lui stesso e i sinonimi): servono a trovare con l'indice GIN i vini candidati.
    select coalesce(array_agg(distinct k), array[]::text[]) into v_vit_chiavi
      from (select v_vit as k union select y.key from catalog.grape_synonyms y where y.variety_id = any (v_vit_ids)) q;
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

  -- Condizione NECESSARIA (non sufficiente) sui vini candidati quando c'è anche l'annata o il «non millesimato»: i candidati devono avere quell'annata registrata.
  -- Restringe l'insieme su cui si verifica la vitalità; il predicato completo resta quello sotto (stesso significato).
  if v_vit is not null and (v_annata is not null or v_nv) then
    v_pre_g := ' and g.wine_id in (select pv.wine_id from catalog.wine_vintages pv where ' || case when v_annata is not null then 'pv.vintage_year = $6' else 'true' end || case when v_nv then ' and pv.is_non_vintage' else '' end || ')';
    v_pre_v := replace(v_pre_g, 'g.wine_id', 'v.wine_id');
  end if;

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
    -- vitigno: una composizione ACCETTATA e viva (fonte autorizzata, record non ritirato, annata sostenuta) lo dichiara; mai dedotto dal nome.
    -- WI-EXECUTION-19 E: due passi con lo STESSO significato di prima. (1) i vini candidati si trovano UNA volta con l'indice GIN sulle chiavi (un array calcolato una sola volta, nessuna valutazione di vitalità: come semi-join il pianificatore ripeteva la scansione per ogni vino);
    -- (2) la vitalità si verifica per vino, solo dopo gli altri vincoli e solo per i candidati, scorrendo l'ordine del risultato e fermandosi al tetto.
    || case when v_vit is null then ''
            else ' and w0.id in (select g.wine_id from catalog.attribute_claims g where g.attribute_key = ''grapes'' and g.status = ''accepted'' and g.wine_id is not null' || v_pre_g
              || ' and catalog.grape_claim_keys(g.value) && $11'
              || ' union all select v.wine_id from catalog.attribute_claims g join catalog.wine_vintages v on v.id = g.vintage_id'
              || ' where g.attribute_key = ''grapes_vintage'' and g.status = ''accepted''' || v_pre_v || ' and catalog.grape_claim_keys(g.value) && $11)'
       end;
  -- la vitalità NON è nel predicato: si verifica dopo l'ordinamento, riga per riga, fino al tetto (vedi sotto)
  if v_vit is not null then v_live := 'catalog.wine_has_live_grape(b.vino_id, $9, $10, $6, $12)'; end if;
  v_punti := (25 * (v_colore is not null)::int + 15 * (v_stile is not null)::int + 40 * (cardinality(v_luoghi) > 0)::int
              + 20 * (v_annata is not null)::int + 20 * v_nv::int + 10 * (v_formato is not null)::int + 30 * (v_denom is not null)::int + 30 * (v_vit is not null)::int)::text;

  if cardinality(v_testo) > 0 then
    select string_agg(format('w0.search_key like %L', '%' || t || '%'), ' or '),
           string_agg(format('w0.search_key like %L', '%' || t || '%'), ' and '),
           string_agg(format('(w0.search_key like %L)::int', '%' || t || '%'), ' + ')
      into v_qualsiasi, v_tutte, v_conta
      from unnest(v_testo) t;
  end if;

  -- Con il vitigno la vitalità (0,3-0,5 ms a rivendicazione) si verifica DOPO l'ordinamento e prima del tetto: la sotto-interrogazione ordinata (OFFSET 0 impedisce
  -- di spingere il filtro sotto l'ordinamento) produce i candidati senza valutarla, e il filtro esterno si ferma alla quindicesima riga viva.
  if cardinality(v_testo) = 0 then
    -- nessuna parola: tutte le righe valgono quanto i vincoli; si scorre l'indice di `search_key` e ci si ferma al tetto
    if v_vit is null then
      v_sql := format('select coalesce(jsonb_agg(jsonb_build_object(''vino_id'', x.vino_id, ''punteggio'', x.punteggio, ''ord'', x.ord) order by x.ord), ''[]''::jsonb)
          from (select w0.id as vino_id, %s as punteggio, row_number() over (order by w0.search_key, w0.lwin7, w0.id) as ord %s
                 order by w0.search_key, w0.lwin7, w0.id limit $5) x', v_punti, v_base);
    else
      v_sql := format('select coalesce(jsonb_agg(jsonb_build_object(''vino_id'', x.vino_id, ''punteggio'', x.punteggio, ''ord'', x.ord) order by x.ord), ''[]''::jsonb)
          from (select b.vino_id, b.punteggio, row_number() over (order by b.search_key, b.lw, b.vino_id) as ord
                  from (select w0.id as vino_id, %s as punteggio, w0.search_key, w0.lwin7 as lw %s
                         order by w0.search_key, w0.lwin7, w0.id offset 0) b
                 where %s order by b.search_key, b.lw, b.vino_id limit $5) x', v_punti, v_base, v_live);
    end if;
  elsif not v_strutturato then
    -- solo parole: tutte obbligatorie (con un vitigno si è sempre nella forma strutturata: v_strutturato lo include)
    v_sql := format('select coalesce(jsonb_agg(jsonb_build_object(''vino_id'', x.vino_id, ''punteggio'', x.punteggio, ''ord'', x.ord) order by x.ord), ''[]''::jsonb)
        from (select w0.id as vino_id, 10 * (%s) as punteggio,
                     row_number() over (order by w0.search_key, w0.lwin7, w0.id) as ord %s and (%s)
               order by w0.search_key, w0.lwin7, w0.id limit $5) x', v_conta, v_base, v_tutte);
  elsif v_vit is null then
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
  else
    v_sql := format('select coalesce(jsonb_agg(jsonb_build_object(''vino_id'', y.vino_id, ''punteggio'', y.punteggio, ''ord'', y.ord) order by y.ord), ''[]''::jsonb)
        from (select u.vino_id, u.punteggio, row_number() over (order by u.punteggio desc, u.search_key, u.lw, u.vino_id) as ord
                from (
                  (select b.vino_id, b.punteggio, b.search_key, b.lw
                     from (select w0.id as vino_id, %1$s + 10 * (%2$s) as punteggio, w0.search_key, w0.lwin7 as lw %3$s and (%4$s)
                            order by 2 desc, w0.search_key, w0.lwin7, w0.id offset 0) b
                    where %5$s order by b.punteggio desc, b.search_key, b.lw, b.vino_id limit $5)
                  union all
                  (select b.vino_id, b.punteggio, b.search_key, b.lw
                     from (select w0.id as vino_id, %1$s as punteggio, w0.search_key, w0.lwin7 as lw %3$s and not (%4$s)
                            order by w0.search_key, w0.lwin7, w0.id offset 0) b
                    where %5$s order by b.search_key, b.lw, b.vino_id limit $5)
                ) u
               order by u.punteggio desc, u.search_key, u.lw, u.vino_id limit $5) y', v_punti, v_conta, v_base, v_qualsiasi, v_live);
  end if;
  execute v_sql into v_righe using v_tutti, v_paesi, v_colore, v_stile, v_limite, v_annata, v_formato, v_denom, v_vit_ids, v_vit, v_vit_chiavi, v_nv;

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
  'WI-EXECUTION-14 + 17 E + 18 B + 19 E. Ricerca per caratteristiche (colore, stile, luoghi, parole del nome, annata, non millesimato, formato, denominazione, vitigno) sul catalogo canonico pubblicabile; il vitigno restringe ai vini candidati con un indice e verifica la vitalità per vino.';
revoke all on function public.vini_canonici_per_caratteristiche(text, text, text[], text[], integer, integer, boolean, integer, text, text) from public, anon, service_role;
grant execute on function public.vini_canonici_per_caratteristiche(text, text, text[], text[], integer, integer, boolean, integer, text, text) to authenticated;

do $verifica$
declare
  v_fp text;
begin
  select catalog.promotion_logic_fingerprint('lwin-conservative-v1') into v_fp;
  if v_fp is distinct from '64e038526a78f44070a54498fd0ff607' then
    raise exception 'WI-EXECUTION-19 E: l''impronta della promozione è cambiata (%)', v_fp;
  end if;
end
$verifica$;

notify pgrst, 'reload schema';
