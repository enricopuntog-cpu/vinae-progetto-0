-- WI-EXECUTION-18 [A.2] — annate e formati sostenuti da evidenze ritirate non sono più presentati come verificati.
--
-- Difetto verificato sul banco (griglia wi018a2, RED): le annate e i formati creati dalla decisione del curatore su una proposta di fonte
-- non portavano alcun collegamento alla fonte che li sosteneva; dopo il ritiro del record o la revoca della fonte restavano presentati
-- (scheda, ricerca per annata/formato, barcode, contesto del Sommelier) come se fossero ancora documentati.
--
-- Modello: nessun registro nuovo. Il sostegno è una rivendicazione accettata («vintage_documented» / «format_documented») con fonte e
-- record (migration 20261221100000). Qui i lettori usano `catalog.variant_documented` / `catalog.format_documented`: una variante senza
-- alcuna rivendicazione di sostegno (creata dal curatore o da LWIN) è indipendente e resta presentata; una con rivendicazioni ma nessuna
-- più valida (fonte non autorizzata o record ritirato) non è presentata come verificata; riappare se il record torna o un'altra evidenza la
-- sostiene. Nulla si cancella: identità, annate, formati, collegamenti e bottiglie degli utenti restano. La vista del curatore mostra lo
-- stato («sostenuta») invece di nasconderlo. Firme, privilegi e impronta della promozione LWIN invariati.

CREATE OR REPLACE FUNCTION public.vini_canonici_scheda(p_codice text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v record;
begin
  if auth.uid() is null then
    raise exception 'Autenticazione richiesta.' using errcode = '42501';
  end if;
  select * into v from public.vini_canonici_cerca('', '', 1, left(coalesce(p_codice, ''), 40)) c
   where c.livello = 'identificativo' limit 1;
  if v.vino_id is null then
    return null;
  end if;
  return jsonb_build_object(
    'vino', to_jsonb(v) - 'punteggio' - 'livello',
    'annunci', coalesce((select jsonb_agg(to_jsonb(x) order by x.prezzo_cents, x.slug)
                 from (select pl.slug, pl.prezzo_cents, case when catalog.variant_documented(t.id) then t.vintage_year end as annata, pl.formato
                         from catalog.wine_vintages t
                         join catalog.wine_links l on l.vintage_id = t.id and l.status = 'active'
                         join public.public_listings pl on pl.wine_id = l.public_wine_id
                        where t.wine_id = v.vino_id
                        order by pl.prezzo_cents, pl.slug limit 60) x), '[]'::jsonb))
    || private.vino_canonico_documentazione(v.vino_id);
end;
$function$;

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
                      order by a.attribute_key, v.vintage_year limit 20) r), '[]'::jsonb));
$function$;

CREATE OR REPLACE FUNCTION private.vino_collegato_documentazione(p_public_wine uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v record;
begin
  select t.wine_id, t.id as annata_id, t.vintage_year, w.name as nome, p.name as produttore
    into v
    from catalog.wine_links l
    join catalog.wine_vintages t on t.id = l.vintage_id
    join catalog.wines w on w.id = t.wine_id
    join catalog.producers p0 on p0.id = w.producer_id
    join catalog.producers p on p.id = case when p0.status = 'merged' then catalog.producer_final(p0.id) else p0.id end
   where l.public_wine_id = p_public_wine and l.status = 'active';
  if v.wine_id is null or not private.vino_canonico_visibile(v.wine_id) then
    return null;
  end if;
  return jsonb_build_object('codice', v.wine_id, 'produttore', v.produttore, 'nome', v.nome, 'annata', case when catalog.variant_documented(v.annata_id) then v.vintage_year end,
      'dati_documentati', private.vino_canonico_documentazione(v.wine_id, v.annata_id) -> 'dati_documentati');
end;
$function$;

CREATE OR REPLACE FUNCTION public.vini_per_codice(p_codice text)
 RETURNS TABLE(identificativo bigint, vino_id uuid, annata_id uuid, formato_id uuid, entita text, affidabilita text, produttore text, nome text, annata integer, volume_ml integer, bottiglie_per_confezione integer, fonte_nome text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_key text := catalog.gtin_key(p_codice);
  v_uid uuid := auth.uid();
begin
  -- Nessuna sessione utente, interruttore spento (default in Production), codice non valido o ad uso interno: nessuna riga,
  -- nessun conteggio consumato.
  if v_uid is null then
    return;
  end if;
  -- un GTIN ha al più 14 cifre: un testo più lungo non è un codice e non costa nemmeno la normalizzazione
  if p_codice is null or length(p_codice) > 64 then
    return;
  end if;
  if not coalesce((select s.enabled from catalog.public_projection_settings s), false) then
    return;
  end if;
  if v_key is null or catalog.gtin_scope(v_key) = 'uso_interno' then
    return;
  end if;
  perform private.rate_limit_consume('ricerca-codice', 'user:' || v_uid::text, 40, 60);

  return query
  select e.id, w.id, v.id, f.id,
         coalesce(e.evidence ->> 'entity', case when f.id is not null then 'formato' when v.id is not null then 'annata' else 'vino' end),
         case when e.evidence ->> 'verification' = 'verified' then 'verificato' else 'dichiarato' end,
         p.name, w.name, v.vintage_year::integer, f.volume_ml,
         nullif(e.evidence ->> 'units_per_pack', '')::integer,
         coalesce(s.name, 'Catalogo Vinea')
    from catalog.external_identifiers e
    join catalog.sources s on s.id = e.source_id and s.authorization_status = 'authorized'
    -- l'evidenza deve essere ancora ammissibile: un'associazione ancorata a un record che la fonte ha ritirato non è un risultato
    left join catalog.source_records sr on sr.id = e.source_record_id
    -- l'identità vigente: segue le fusioni (un'identità fusa non resta un risultato a sé)
    join catalog.wines w on w.id = catalog.wine_effective(e.wine_id) and w.status = 'active'
    join catalog.producers p0 on p0.id = w.producer_id
    join catalog.producers p on p.id = case when p0.status = 'merged' then catalog.producer_final(p0.id) else p0.id end and p.status = 'active'
    left join catalog.sources ws on ws.id = w.source_id and ws.authorization_status = 'authorized'
    left join catalog.wine_vintages v on v.id = e.vintage_id
    left join catalog.wine_formats f on f.id = e.format_id
   where e.scheme = 'gtin' and e.value = v_key and e.status = 'active'
     and (e.source_record_id is null or sr.removed_from_source_at is null)
     -- un codice ancorato a un'annata o a un formato che nessuna evidenza valida sostiene non è un risultato verificato
     and (e.vintage_id is null or catalog.variant_documented(e.vintage_id))
     and (e.format_id is null or catalog.format_documented(e.format_id))
     -- stessa visibilità della ricerca canonica: promossa da una fonte ancora autorizzata, oppure nativa pubblicata
     and ((w.origin = 'promotion' and ws.id is not null) or (w.origin = 'manual' and w.native_published_at is not null))
   order by (e.evidence ->> 'verification' = 'verified') desc, p.name, w.name, v.vintage_year nulls first, f.volume_ml nulls first, e.id
   limit 20;
end;
$function$;

CREATE OR REPLACE FUNCTION public.vini_canonici_per_caratteristiche(p_colore text DEFAULT NULL::text, p_stile text DEFAULT NULL::text, p_luoghi text[] DEFAULT ARRAY[]::text[], p_testo text[] DEFAULT ARRAY[]::text[], p_limite integer DEFAULT 15, p_annata integer DEFAULT NULL::integer, p_non_millesimato boolean DEFAULT NULL::boolean, p_formato_ml integer DEFAULT NULL::integer, p_denominazione text DEFAULT NULL::text)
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

  -- Luoghi e parole: normalizzati, corti, pochi. Un elemento vuoto dopo la normalizzazione non è un vincolo.
  select coalesce(array_agg(distinct k), array[]::text[]) into v_luoghi
    from (select left(public.vini_normalizza(left(x, 120)), 60) as k from unnest((coalesce(p_luoghi, array[]::text[]))[1:5]) x) q
   where k <> '';
  select coalesce(array_agg(distinct k), array[]::text[]) into v_testo
    from (select left(public.vini_normalizza(left(x, 80)), 40) as k from unnest((coalesce(p_testo, array[]::text[]))[1:4]) x) q
   where length(k) >= 3;

  v_strutturato := v_colore is not null or v_stile is not null or cardinality(v_luoghi) > 0 or v_attr or v_denom is not null;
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
    || case when v_denom is not null then array['denominazione'] else array[]::text[] end;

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
            else '' end;
  v_punti := (25 * (v_colore is not null)::int + 15 * (v_stile is not null)::int + 40 * (cardinality(v_luoghi) > 0)::int
              + 20 * (v_annata is not null)::int + 20 * v_nv::int + 10 * (v_formato is not null)::int + 30 * (v_denom is not null)::int)::text;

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
  execute v_sql into v_righe using v_tutti, v_paesi, v_colore, v_stile, v_limite, v_annata, v_formato, v_denom;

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
               c.reviewed_at as rivisto, c.created_at as creato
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
