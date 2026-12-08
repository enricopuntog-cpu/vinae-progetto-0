-- WI-EXECUTION-14 / C — ricerca del catalogo canonico per CARATTERISTICHE (strutturata, deterministica).
--
-- Che cosa è: una porta nuova accanto a `public.vini_canonici_cerca` (che non si tocca: percorsi esatto, prefisso, testo e
-- somiglianza restano quelli già misurati). Riceve vincoli GIÀ interpretati dal client (colore, stile, luoghi, parole del
-- nome) e restituisce le identità del catalogo che li soddisfano TUTTI, con l'elenco di ciò che ha deciso ogni riga.
-- Che cosa NON è: non è una ricerca vettoriale e non usa embedding. È un filtro su attributi documentati della fonte
-- (colore, tipo, sotto-tipo, denominazione, territorio) più un confronto lessicale sulle parole del nome.
--
-- Che cosa il catalogo NON ha, e quindi qui non si può cercare né inventare: annata, formato, vitigni, prezzi (LWIN-7 non
-- li fornisce), gusto, abbinamenti, potenziale d'invecchiamento. Il client li dichiara «non interpretabili»: non diventano
-- mai filtri e non producono corrispondenze.
--
-- Vincoli e regole:
--   • stessa visibilità della ricerca canonica: proiezione accesa, vino e produttore attivi, promosso da una fonte ancora
--     autorizzata oppure nativo pubblicato; staging e `catalog.*` restano chiusi al client;
--   • solo utenti con sessione, limite per identità (30 richieste al minuto) come le altre ricerche;
--   • più luoghi sono ALTERNATIVE fra loro (OR: «Toscana e Piemonte»); colore, stile e luogo sono vincoli di specie diversa e valgono
--     insieme (AND);
--   • i vincoli colore/stile/luogo sono OBBLIGATORI: nessun risultato li ignora per «produrre risultati»; le parole cercano nel
--     NOME (produttore + vino, indicizzato) e alzano la riga in classifica; se non c'è altro vincolo sono obbligatorie. Le
--     denominazioni si cercano come luoghi (sono territori del catalogo), non come parole;
--   • un luogo che il catalogo non conosce non produce risultati (mai il paese intero al suo posto);
--   • risposta al massimo 20 righe; valori fuori dalle liste chiuse = nessuna riga.
--
-- Geografia: il luogo si risolve con le tabelle di WI-009 (paesi e regioni con alias, anche i nomi LWIN originali) e con i
-- nomi dei territori del catalogo (denominazioni, zone), poi si scende lungo gli archi `catalog.territory_edges`.

-- Superficie della protezione comune delle letture (WI-016F): stessa famiglia della ricerca canonica, raffica per un pulsante.
alter table private.protezione_letture drop constraint protezione_letture_superficie_check;
alter table private.protezione_letture add constraint protezione_letture_superficie_check
  check (superficie in ('ricerca_vini', 'ricerca_canonica', 'ricerca_caratteristiche'));
insert into private.protezione_letture (superficie, concorrenza_identita, concorrenza_anonimi, concorrenza_utenti,
  anonimo_raffica, anonimo_minuto, utente_raffica, utente_minuto, utente_ora, anonimi_globale_minuto, utenti_globale_minuto)
values ('ricerca_caratteristiche', 2, 2, 8, 10, 20, 15, 40, 600, 120, 1200);

create or replace function public.vini_canonici_per_caratteristiche(
  p_colore text default null,
  p_stile text default null,
  p_luoghi text[] default array[]::text[],
  p_testo text[] default array[]::text[],
  p_limite integer default 15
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

  -- Luoghi e parole: normalizzati, corti, pochi. Un elemento vuoto dopo la normalizzazione non è un vincolo.
  select coalesce(array_agg(distinct k), array[]::text[]) into v_luoghi
    from (select left(public.vini_normalizza(left(x, 120)), 60) as k from unnest((coalesce(p_luoghi, array[]::text[]))[1:5]) x) q
   where k <> '';
  select coalesce(array_agg(distinct k), array[]::text[]) into v_testo
    from (select left(public.vini_normalizza(left(x, 80)), 40) as k from unnest((coalesce(p_testo, array[]::text[]))[1:4]) x) q
   where length(k) >= 3;

  v_strutturato := v_colore is not null or v_stile is not null or cardinality(v_luoghi) > 0;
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
    || case when cardinality(v_luoghi) > 0 then array['luogo'] else array[]::text[] end;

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
            else '' end;
  v_punti := (25 * (v_colore is not null)::int + 15 * (v_stile is not null)::int + 40 * (cardinality(v_luoghi) > 0)::int)::text;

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
  execute v_sql into v_righe using v_tutti, v_paesi, v_colore, v_stile, v_limite;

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

comment on function public.vini_canonici_per_caratteristiche(text, text, text[], text[], integer) is
  'WI-EXECUTION-14. Ricerca per caratteristiche (colore, stile, luoghi, parole del nome) sul catalogo canonico pubblicabile: filtro strutturato e lessicale, NON vettoriale. I vincoli sono tutti obbligatori; `corrispondenze` dice che cosa ha deciso la riga. Non cerca annata, formato, vitigni, gusto o abbinamenti: il catalogo non li ha.';

revoke all on function public.vini_canonici_per_caratteristiche(text, text, text[], text[], integer) from public, anon, service_role;
grant execute on function public.vini_canonici_per_caratteristiche(text, text, text[], text[], integer) to authenticated;

do $verifica$
begin
  if catalog.promotion_logic_fingerprint('lwin-conservative-v1') is null then
    raise exception 'WI-EXECUTION-14: una dipendenza dell''impronta non esiste più';
  end if;
end $verifica$;

notify pgrst, 'reload schema';
