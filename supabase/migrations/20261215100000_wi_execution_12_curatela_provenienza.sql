-- WI-EXECUTION-12 / Fase B — curatela della provenienza (Paese e Regione) delle schede utente condivise.
--
-- IL RESIDUO LASCIATO DA WI-EXECUTION-11 A. Solo il creatore completa la scheda condivisa e nessun altro la sovrascrive
-- (corretto). Ma una scheda incompleta, o dichiarata sbagliata, restava incompleta per sempre: la guardia degli annunci
-- (listings_geografia_guard) impedisce a tutti gli altri di venderne le bottiglie e non esisteva una porta che permettesse
-- a un curatore di completarla o correggerla. I vincoli del database NON si toccano: si aggiunge la porta autorizzata.
--
-- COSA SI AGGIUNGE (nessun secondo pannello, nessuna tabella nuova di curatela):
--   [1] ogni invio di una proposta porta, in colonne proprie, la provenienza dichiarata CON CONSENSO. Fino a qui due utenti che
--       dichiaravano territori diversi per la stessa identita finivano nella stessa proposta e il curatore vedeva solo la
--       prima (la chiave di deduplicazione non contiene il territorio). Ora le dichiarazioni discordanti sono visibili,
--       una per ciascun territorio, e solo se l'utente ha dato il consenso.
--   [2] `catalogo_admin_schede_provenienza`: lettura per il solo admin delle schede utente incomplete o con dichiarazioni
--       discordanti, con possessori e annunci in corso. Nessun identificativo di chi ha dichiarato.
--   [3] `catalogo_admin_azione('scheda_provenienza_correggi')`: il curatore completa o corregge Paese e Regione della
--       SCHEDA UTENTE (public.wines) con motivazione obbligatoria, coppia valida dell'elenco e traccia prima/dopo in
--       catalog.canonical_events. La correzione di un'IDENTITA CANONICA (catalog.wines) e un'altra azione, gia esistente
--       (attributi, assegna_lwin, distingui): i due livelli non si aggiornano mai insieme.
--
-- Non tocca catalog.wines, le funzioni della promozione, i trigger canonici, vini_normalizza, impronta, digest o regola.
-- Gli annunci esistenti, i prezzi, le bottiglie e le note personali non si modificano: cambia solo la scheda condivisa.

-- [1] La provenienza dichiarata dal singolo invio -------------------------------------------------------------------
alter table catalog.contribution_submissions
  add column declared_paese text check (declared_paese is null or length(declared_paese) between 1 and 80),
  add column declared_regione text check (declared_regione is null or length(declared_regione) between 1 and 80);

comment on column catalog.contribution_submissions.declared_paese is
  'Paese (nome canonico) dichiarato dall''utente in questo invio, con consenso: non verificato. Null se non dichiarato.';
comment on column catalog.contribution_submissions.declared_regione is
  'Regione dichiarata dall''utente in questo invio, con consenso: non verificata. Null se non dichiarata.';

create index contribution_submissions_declared_idx
  on catalog.contribution_submissions (public_wine_id)
  where public_wine_id is not null and declared_paese is not null;

-- Come la versione di WI-015a, con il territorio dichiarato registrato sull'invio.
create or replace function catalog.contribution_register(p_origin text, p_data jsonb, p_user_id uuid,
  p_public_wine_id uuid, p_source_ref text)
returns table (contribution_id bigint, nuova boolean)
language plpgsql volatile set search_path = '' as $$
#variable_conflict use_column
declare
  v_identity jsonb := catalog.contribution_identity(p_data);
  v_key text;
  v_hash text;
  v_id bigint;
  v_new boolean := false;
  v_match record;
  v_missing text[] := '{}';
  v_submission bigint;
  v_auto boolean;
  v_candidate jsonb;
begin
  v_key := public.vini_normalizza((v_identity ->> 'produttore') || ' ' || (v_identity ->> 'nome'));
  v_hash := md5(public.vini_normalizza(v_identity ->> 'produttore') || chr(31)
             || public.vini_normalizza(v_identity ->> 'nome') || chr(31)
             || coalesce(v_identity ->> 'annata', case when (v_identity ->> 'non_millesimato')::boolean then 'nv' else '' end)
             || chr(31) || coalesce(v_identity ->> 'formato_ml', '') || chr(31) || coalesce(v_identity ->> 'lwin7', ''));
  -- Eventi concorrenti sulla stessa identità si accodano qui: nasce una sola proposta.
  perform pg_advisory_xact_lock(hashtextextended('catalog.contribution:' || v_hash, 0));

  select c.id into v_id from catalog.contributions c where c.identity_hash = v_hash for update;
  if v_id is null then
    select * into v_match from catalog.contribution_match(v_identity, p_public_wine_id);
    if not (v_identity ? 'annata') and not coalesce((v_identity ->> 'non_millesimato')::boolean, false) then
      v_missing := v_missing || 'annata'::text;
    end if;
    if not (v_identity ? 'formato_ml') then v_missing := v_missing || 'formato'::text; end if;
    if not (v_identity ? 'paese') then v_missing := v_missing || 'paese'::text; end if;
    if not (v_identity ? 'regione') then v_missing := v_missing || 'regione'::text; end if;
    insert into catalog.contributions (identity_hash, identity, identity_key, first_origin, trust, match_kind,
                                       match_candidates, missing_fields)
    values (v_hash, v_identity, v_key, p_origin,
            case when p_origin = 'ocr' then 'ocr_confermato_utente'
                 when p_origin = 'annuncio' then 'annuncio_pubblico' else 'dichiarato_utente' end,
            v_match.match_kind, v_match.candidates, v_missing)
    returning id into v_id;
    v_new := true;

    -- Regola deterministica, SPENTA di default: collegamento già approvato, annata coincidente, nulla di nuovo.
    select s.auto_close_known_enabled into v_auto from catalog.intake_settings s;
    if v_auto and v_match.match_kind = 'autorevole' and p_origin <> 'correzione' and not (v_identity ? 'formato_ml') then
      v_candidate := v_match.candidates -> 0;
      if (v_identity ->> 'annata') is not distinct from (v_candidate ->> 'annata') then
        update catalog.contributions
           set status = 'gia_collegata', resolved_wine_id = (v_candidate ->> 'wine_id')::uuid,
               resolved_vintage_id = (v_candidate ->> 'vintage_id')::uuid
         where id = v_id;
        perform catalog.record_canonical_event('contribution_auto_close', 'contribution', v_id::text,
                                               'regola:auto_close_known', '{}'::jsonb);
      end if;
    end if;
  end if;

  insert into catalog.contribution_submissions (contribution_id, origin, user_id, public_wine_id, source_ref,
                                                declared_paese, declared_regione)
  values (v_id, p_origin, p_user_id, p_public_wine_id, p_source_ref,
          v_identity ->> 'paese', v_identity ->> 'regione')
  on conflict do nothing
  returning id into v_submission;
  if v_submission is not null then
    update catalog.contributions c
       set submissions_count = c.submissions_count + 1, last_seen_at = now(),
           status = case when c.status = 'ritirata' then 'aperta' else c.status end
     where c.id = v_id;
  end if;
  return query select v_id, v_new;
end;
$$;

-- [2] Lettura: le schede utente da risolvere ------------------------------------------------------------------------
-- p_filtro: 'da_risolvere' (incomplete o discordanti), 'incomplete', 'discordanti'. Sempre filtrato: nessun elenco di
-- tutte le schede. `creato_da` non esce mai: il curatore decide sui dati, non sulle persone.
create or replace function public.catalogo_admin_schede_provenienza(
  p_filtro text default 'da_risolvere', p_pagina integer default 1, p_per_pagina integer default 20)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_page record;
begin
  perform private.catalog_admin_richiedi();
  if p_filtro is null or p_filtro not in ('da_risolvere', 'incomplete', 'discordanti') then
    raise exception 'Filtro non valido.' using errcode = '22023';
  end if;
  select * into v_page from private.catalog_admin_pagina(p_pagina, p_per_pagina);
  return (
    with base as (
      select w.id, w.slug, w.produttore, w.nome, w.annata, w.paese, w.regione, w.created_at,
             (w.paese is null or w.regione is null) as incompleta,
             (select c.nome from public.wine_countries c where c.iso = w.paese) as paese_nome
        from public.wines w
       where w.provenienza = 'utente'
    ), dich as (
      -- una riga per territorio dichiarato (con consenso) su proposte ancora aperte
      select s.public_wine_id as wine_id, s.contribution_id, s.declared_paese as paese, s.declared_regione as regione,
             count(*)::integer as invii
        from catalog.contribution_submissions s
        join catalog.contributions c on c.id = s.contribution_id and c.status = 'aperta'
       where s.public_wine_id is not null and s.declared_paese is not null
       group by s.public_wine_id, s.contribution_id, s.declared_paese, s.declared_regione
    ), righe as (
      select b.*,
             (select count(distinct bu.owner_id) from public.bottle_units bu
               where bu.wine_id = b.id and bu.deleted_at is null)::integer as possessori,
             (select count(*) from public.bottle_units bu
                join public.listings l on l.bottle_unit_id = bu.id
               where bu.wine_id = b.id and l.stato in ('in_revisione', 'attivo', 'riservato'))::integer as annunci_in_corso,
             coalesce((select jsonb_agg(jsonb_build_object('proposta', d.contribution_id, 'paese', d.paese,
                                                           'regione', d.regione, 'invii', d.invii)
                                        order by d.invii desc, d.contribution_id)
                         from dich d where d.wine_id = b.id), '[]'::jsonb) as dichiarazioni,
             exists (select 1 from dich d
                      where d.wine_id = b.id
                        and (d.paese is distinct from b.paese_nome or d.regione is distinct from b.regione)) as discordante
        from base b
    ), filtrate as (
      select r.* from righe r
       where r.possessori > 0
         and case p_filtro
               when 'incomplete' then r.incompleta
               when 'discordanti' then r.discordante
               else r.incompleta or r.discordante end
    )
    select jsonb_build_object(
      'totale', (select count(*) from filtrate),
      'righe', coalesce((select jsonb_agg(to_jsonb(x) order by x.annunci_in_corso desc, x.possessori desc, x.slug)
                           from (select f.id, f.slug, f.produttore, f.nome, f.annata, f.paese, f.paese_nome, f.regione,
                                        f.incompleta, f.discordante, f.possessori, f.annunci_in_corso, f.dichiarazioni
                                   from filtrate f
                                  order by f.annunci_in_corso desc, f.possessori desc, f.slug
                                  limit v_page.righe offset v_page.salto) x), '[]'::jsonb))
  );
end;
$$;

comment on function public.catalogo_admin_schede_provenienza(text, integer, integer) is
  'Solo admin. Schede utente condivise con Paese o Regione mancanti o con dichiarazioni discordanti (solo con consenso), '
  'possessori e annunci in corso. Nessun identificativo di utente. Sola lettura.';

-- [3] La correzione autorizzata della scheda utente -----------------------------------------------------------------
create or replace function private.catalog_admin_scheda_provenienza(p_dati jsonb, p_nota text, p_actor text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  w public.wines%rowtype;
  v_paese text;
  v_regione text;
  v_annunci integer;
  v_possessori integer;
begin
  -- La motivazione e obbligatoria e leggibile: resta nel registro con il prima e il dopo.
  if p_nota is null or length(p_nota) < 10 then
    raise exception 'Scrivi il motivo della correzione (almeno 10 caratteri).' using errcode = '22023';
  end if;
  select * into w from public.wines x
   where x.id = nullif(p_dati ->> 'wine_id', '')::uuid or x.slug = nullif(p_dati ->> 'slug', '')
   for update;
  if not found then
    raise exception 'Scheda inesistente.' using errcode = 'P0002';
  end if;
  if w.provenienza is distinct from 'utente' then
    raise exception 'Solo le schede create dagli utenti si correggono da qui.' using errcode = 'P0001';
  end if;
  -- Coppia dell'elenco: stessa risoluzione del wizard e del database, mai un testo libero.
  select g.paese, g.regione into v_paese, v_regione
    from private.geografia_risolvi(p_dati ->> 'paese', p_dati ->> 'regione', false) g;
  if w.paese is not distinct from v_paese and w.regione is not distinct from v_regione then
    raise exception 'La scheda riporta già questa provenienza.' using errcode = '22023';
  end if;

  select count(*) into v_annunci
    from public.bottle_units bu join public.listings l on l.bottle_unit_id = bu.id
   where bu.wine_id = w.id and l.stato in ('in_revisione', 'attivo', 'riservato');
  select count(distinct bu.owner_id) into v_possessori
    from public.bottle_units bu where bu.wine_id = w.id and bu.deleted_at is null;

  -- Solo paese e regione: gli annunci, i prezzi, le bottiglie e le note personali non si toccano.
  update public.wines set paese = v_paese, regione = v_regione where id = w.id;

  perform catalog.record_canonical_event('correct_user_wine_geography', 'public_wine', w.id::text, p_actor,
    jsonb_build_object(
      'slug', w.slug,
      'prima', jsonb_build_object('paese', w.paese, 'regione', w.regione),
      'dopo', jsonb_build_object('paese', v_paese, 'regione', v_regione),
      'motivo', p_nota,
      'annunci_in_corso', v_annunci,
      'possessori', v_possessori));
  return jsonb_build_object('wine_id', w.id, 'paese', v_paese, 'regione', v_regione, 'annunci_in_corso', v_annunci);
end;
$$;
revoke all on function private.catalog_admin_scheda_provenienza(jsonb, text, text)
  from public, anon, authenticated, service_role;

-- L'elenco CHIUSO delle azioni resta chiuso: come WI-012 con una voce in piu.
create or replace function public.catalogo_admin_azione(p_azione text, p_dati jsonb default '{}'::jsonb, p_nota text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor text := private.catalog_admin_richiedi();
  v_data jsonb := coalesce(p_dati, '{}'::jsonb);
  v_note text := nullif(btrim(coalesce(p_nota, '')), '');
  v_id uuid;
  v_num bigint;
  v_source uuid;
  v_public record;
begin
  if p_azione = 'nuovo_vino' then
    v_id := private.catalog_admin_nuovo_vino(v_data, v_note, v_actor);
    return jsonb_build_object('id', v_id);
  elsif p_azione = 'annata' then
    if v_note is null then raise exception 'La nota di provenienza è obbligatoria.' using errcode = '22023'; end if;
    v_id := private.catalog_admin_annata((v_data ->> 'wine_id')::uuid, (v_data ->> 'anno')::integer,
              coalesce((v_data ->> 'non_millesimato')::boolean, false), v_note, v_actor);
    if v_id is null then raise exception 'Indica un anno oppure «non millesimato».' using errcode = '22023'; end if;
    return jsonb_build_object('id', v_id);
  elsif p_azione = 'formato' then
    if v_note is null then raise exception 'La nota di provenienza è obbligatoria.' using errcode = '22023'; end if;
    v_id := private.catalog_admin_formato((v_data ->> 'vintage_id')::uuid, (v_data ->> 'ml')::integer, v_note, v_actor);
    if v_id is null then raise exception 'Annata e volume sono necessari.' using errcode = '22023'; end if;
    return jsonb_build_object('id', v_id);
  elsif p_azione in ('pubblica', 'ritira_pubblicazione') then
    perform catalog.set_native_publication((v_data ->> 'wine_id')::uuid, p_azione = 'pubblica', v_note, v_actor);
    return jsonb_build_object('ok', true);
  elsif p_azione = 'assegna_lwin' then
    perform catalog.assign_official_lwin((v_data ->> 'wine_id')::uuid, v_data ->> 'lwin7', v_note, v_actor);
    return jsonb_build_object('ok', true);
  elsif p_azione = 'attributo_proponi' then
    if v_note is null then raise exception 'Indica l''evidenza del dato.' using errcode = '22023'; end if;
    select s.id into v_source from catalog.sources s where s.code = 'VINEA-CURATORE' and s.authorization_status = 'authorized';
    if v_source is null then raise exception 'La fonte del curatore non è autorizzata.' using errcode = '42501'; end if;
    v_num := catalog.propose_attribute_claim(v_data ->> 'attributo', v_data ->> 'soggetto', (v_data ->> 'soggetto_id')::uuid,
               v_data -> 'valore', v_source, null, v_note, v_actor);
    return jsonb_build_object('id', v_num);
  elsif p_azione = 'attributo_decidi' then
    perform catalog.review_attribute_claim((v_data ->> 'id')::bigint, v_data ->> 'decisione', v_actor);
    return jsonb_build_object('ok', true);
  elsif p_azione = 'collegamento_proponi' then
    select w.id, w.slug into v_public from public.wines w where w.slug = v_data ->> 'vino_app';
    if v_public.id is null then raise exception 'Vino dell''applicazione inesistente.' using errcode = 'P0002'; end if;
    v_num := catalog.propose_wine_link(v_public.id, v_public.slug, (v_data ->> 'vintage_id')::uuid, 'manual', v_actor);
    return jsonb_build_object('id', v_num);
  elsif p_azione = 'collegamento_decidi' then
    perform catalog.review_wine_link((v_data ->> 'id')::bigint, v_data ->> 'decisione', v_actor);
    return jsonb_build_object('ok', true);
  elsif p_azione = 'duplicato_apri' then
    v_num := catalog.open_duplicate_candidate('wine', (v_data ->> 'a')::uuid, (v_data ->> 'b')::uuid, v_note, v_actor);
    return jsonb_build_object('id', v_num);
  elsif p_azione = 'duplicato_decidi' then
    perform catalog.review_duplicate_candidate((v_data ->> 'id')::bigint, v_data ->> 'decisione', v_actor, v_note);
    return jsonb_build_object('ok', true);
  elsif p_azione = 'acquisisci_annunci' then
    -- rispetta l'interruttore `listing_harvest_enabled`, che dal web non si accende
    return catalog.harvest_listings(coalesce((v_data ->> 'limite')::integer, 100), v_actor);
  elsif p_azione = 'scheda_provenienza_correggi' then
    -- WI-EXECUTION-12: la SCHEDA UTENTE condivisa, mai l'identita canonica.
    return private.catalog_admin_scheda_provenienza(v_data, v_note, v_actor);
  end if;
  raise exception 'Azione non prevista.' using errcode = '22023';
end;
$$;

revoke all on function public.catalogo_admin_schede_provenienza(text, integer, integer) from public, anon, authenticated, service_role;
grant execute on function public.catalogo_admin_schede_provenienza(text, integer, integer) to authenticated;
