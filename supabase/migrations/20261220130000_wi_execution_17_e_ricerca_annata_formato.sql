-- WI-EXECUTION-17 / E — ricerca per caratteristiche: annata, non millesimato, formato e denominazione sul motore di WI-14.
--
-- Stesso motore (nessun secondo motore, nessun embedding, nessun nuovo accesso ai dati): la porta guadagna quattro vincoli OPZIONALI
-- (parametri con valore predefinito: i chiamanti esistenti non cambiano) che valgono insieme agli altri (AND) e sono tutti OBBLIGATORI:
--   • p_annata            — il vino ha UNA annata registrata con quell'anno (catalog.wine_vintages);
--   • p_non_millesimato   — il vino ha una annata registrata «non millesimata»; insieme a p_annata è una contraddizione = nessuna riga;
--   • p_formato_ml        — il vino ha un formato registrato con quel volume; con annata/NV vale sulla stessa annata registrata;
--   • p_denominazione     — l'attributo di denominazione del vino è uguale (o seguito da una qualifica) oppure compare nel nome.
-- Annata, NV e formato esistono nel catalogo solo se un curatore li ha approvati (WI-EXECUTION-17 C) o scritti a mano: un vino senza
-- annata registrata NON risponde a una ricerca per annata, mai «per approssimazione». I vitigni restano non cercabili: il catalogo non
-- li documenta (la fonte ELID porta solo un codice non decodificato) e il contratto non ha un campo vitigni.
--
-- Una funzione pubblicata non si modifica: la firma cambia (parametri aggiunti in coda), quindi la vecchia si elimina e la nuova la
-- sostituisce con gli stessi privilegi (solo utenti con sessione), la stessa visibilità e la stessa protezione delle letture.

drop function public.vini_canonici_per_caratteristiche(text, text, text[], text[], integer);

create function public.vini_canonici_per_caratteristiche(
  p_colore text default null,
  p_stile text default null,
  p_luoghi text[] default array[]::text[],
  p_testo text[] default array[]::text[],
  p_limite integer default 15,
  p_annata integer default null,
  p_non_millesimato boolean default null,
  p_formato_ml integer default null,
  p_denominazione text default null
) returns table(
  fonte text, vino_id uuid, lwin7 text, produttore text, nome text, paese text, territorio text, territorio_tipo text,
  denominazione text, tipo text, colore text, punteggio integer, corrispondenze text[], fonte_nome text,
  fonte_licenza text, attribuzione text)
language plpgsql
volatile
security definer
set search_path = ''
as $function$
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
              || ' where v0.wine_id = w0.id'
              || case when v_annata is not null then ' and v0.vintage_year = $6' else '' end
              || case when v_nv then ' and v0.is_non_vintage' else '' end
              || case when v_formato is not null then ' and f0.volume_ml = $7' else '' end || ')'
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

comment on function public.vini_canonici_per_caratteristiche(text, text, text[], text[], integer, integer, boolean, integer, text) is
  'WI-EXECUTION-14 + 17 E. Ricerca per caratteristiche (colore, stile, luoghi, parole del nome, annata, non millesimato, formato, denominazione) sul catalogo canonico pubblicabile: filtro strutturato e lessicale, NON vettoriale. I vincoli sono tutti obbligatori; `corrispondenze` dice che cosa ha deciso la riga. Non cerca vitigni, gusto o abbinamenti: il catalogo non li ha.';

revoke all on function public.vini_canonici_per_caratteristiche(text, text, text[], text[], integer, integer, boolean, integer, text) from public, anon, service_role;
grant execute on function public.vini_canonici_per_caratteristiche(text, text, text[], text[], integer, integer, boolean, integer, text) to authenticated;

-- indici per i nuovi vincoli (la denominazione si confronta sull'attributo piegato; annata/formato passano dalle chiavi esterne già indicizzate)
create index if not exists wines_designation_fold_idx on catalog.wines (catalog.fold_text(designation) text_pattern_ops) where designation is not null and status = 'active';

do $verifica$
begin
  if catalog.promotion_logic_fingerprint('lwin-conservative-v1') <> '64e038526a78f44070a54498fd0ff607' then
    raise exception 'WI-EXECUTION-17 E: l''impronta della promozione è cambiata';
  end if;
end $verifica$;

notify pgrst, 'reload schema';
