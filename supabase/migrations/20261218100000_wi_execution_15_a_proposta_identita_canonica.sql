-- WI-EXECUTION-15 / A — la proposta con consenso può riferirsi all'identità canonica INTERNA (UUID), con o senza LWIN.
--
-- Difetto: la scelta personale accettava UUID e LWIN-7, ma il consenso che accompagna la creazione di una bottiglia portava
-- al curatore solo un LWIN-7 (`p_catalogo_lwin7`). Un'identità nativa senza LWIN non poteva essere indicata come candidata;
-- una scelta da codice a barre di un vino CON LWIN, rappresentata per UUID, perdeva il codice.
--
-- Regole (sempre il database, mai il client):
--   • nuovo parametro facoltativo `p_catalogo_vino_id uuid` in coda alla porta della Cantina: il client già distribuito, che
--     non lo manda, continua a funzionare (si elimina la vecchia firma e se ne crea UNA: altrimenti PGRST203);
--   • il campo `vino_id` entra nell'elenco chiuso della proposta (`catalog.contribution_identity`), che lo RIVALIDA: l'UUID
--     deve risolversi (seguendo le fusioni) in un'identità attiva, VISIBILE (promossa da una fonte ancora autorizzata o nativa
--     pubblicata), con produttore attivo e con lo stesso produttore + nome della bottiglia. Un UUID formalmente valido ma
--     sconosciuto, ritirato, di una fonte revocata o di un altro vino NON entra;
--   • se l'identità ha un LWIN-7 vigente, la proposta lo porta come prima (lo stesso `lwin7`, quindi la stessa impronta e la
--     stessa deduplicazione dei client precedenti) e il `vino_id` non viene conservato; senza LWIN-7 conserva `vino_id`
--     (l'identità vigente dopo le fusioni). Un `lwin7` esplicito incoerente con la scheda rifiuta la proposta;
--   • è un'INDICAZIONE al curatore (`identita_dichiarata`, mai «autorevole»): non crea collegamenti, non verifica nulla, non
--     promuove la scelta personale dell'utente. La scelta personale (`cellar_catalogo_scegli`) resta separata e privata;
--   • la creazione della bottiglia NON dipende dalla scheda: se l'UUID non è valido la bottiglia e il consenso procedono
--     senza l'indicazione (come già per un LWIN-7 malformato o di un altro vino);
--   • annata e formato: la scheda è l'identità BASE. Non conferma un'annata né un formato; quelli dichiarati dall'utente
--     viaggiano a parte, come dichiarati.

-- [1] Una sola funzione decide se un UUID è una scheda ammissibile per quel produttore e quel nome ----------------------
create or replace function private.catalogo_identita_per_proposta(p_vino uuid, p_produttore text, p_nome text)
returns table (vino_id uuid, lwin7 text)
language sql stable security definer set search_path = '' as $$
  select w.id,
         -- Il LWIN-7 di un'identità nativa vale solo finché il record che lo ha assegnato è vivo e di una fonte autorizzata
         case when w.lwin7 is not null
                    and (w.origin <> 'manual'
                         or exists (select 1 from catalog.source_records lr
                                      join catalog.sources ls on ls.id = lr.source_id and ls.authorization_status = 'authorized'
                                     where lr.id = w.lwin_assigned_record_id and lr.status = 'Live'
                                       and lr.removed_from_source_at is null))
              then w.lwin7 end
    from catalog.wines w
    join catalog.producers p0 on p0.id = w.producer_id
    join catalog.producers p on p.id = case when p0.status = 'merged' then catalog.producer_final(p0.id) else p0.id end
                             and p.status = 'active'
    left join catalog.sources ws on ws.id = w.source_id and ws.authorization_status = 'authorized'
   where p_vino is not null
     and w.id = catalog.wine_effective(p_vino)
     and w.status = 'active'
     and ((w.origin = 'promotion' and ws.id is not null) or (w.origin = 'manual' and w.native_published_at is not null))
     and public.vini_normalizza(p.name || ' ' || w.name)
         = public.vini_normalizza(coalesce(p_produttore, '') || ' ' || coalesce(p_nome, ''));
$$;

revoke all on function private.catalogo_identita_per_proposta(uuid, text, text)
  from public, anon, authenticated, service_role;

comment on function private.catalogo_identita_per_proposta(uuid, text, text) is
  'WI-EXECUTION-15 A. Risolve un UUID di scheda (seguendo le fusioni) in un''identità attiva e visibile con lo stesso produttore '
  'e nome della bottiglia; restituisce anche il LWIN-7 vigente se c''è. Nessuna riga = non ammissibile.';

-- [2] L'elenco chiuso della proposta ammette `vino_id`, rivalidato ----------------------------------------------------
create or replace function catalog.contribution_identity(p_data jsonb)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  v_out jsonb := '{}'::jsonb;
  v_key text;
  v_text text;
  v_max integer;
  v_num numeric;
  v_card uuid;
  v_card_lwin text;
begin
  if p_data is null or jsonb_typeof(p_data) <> 'object' then
    raise exception 'catalog: dati della proposta non validi' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_data) loop
    if v_key not in ('produttore', 'nome', 'paese', 'regione', 'denominazione', 'tipo', 'annata', 'non_millesimato',
                     'formato_ml', 'lwin7', 'vino_id') then
      raise exception 'catalog: campo non ammesso nella proposta' using errcode = '22023';
    end if;
  end loop;
  foreach v_key in array array['produttore', 'nome', 'paese', 'regione', 'denominazione', 'tipo'] loop
    v_max := case v_key when 'produttore' then 160 when 'nome' then 200 when 'denominazione' then 160 else 80 end;
    if p_data ? v_key and jsonb_typeof(p_data -> v_key) not in ('string', 'null') then
      raise exception 'catalog: il campo % deve essere un testo', v_key using errcode = '22023';
    end if;
    v_text := nullif(btrim(regexp_replace(coalesce(p_data ->> v_key, ''), '\s+', ' ', 'g')), '');
    if v_text is not null then
      -- niente marcatori, indirizzi di posta o collegamenti: non sono parti del nome di un vino
      if length(v_text) > v_max or v_text ~ '[[:cntrl:]<>@]' or v_text ~* '(https?://|www\.)' then
        raise exception 'catalog: il campo % non è valido', v_key using errcode = '22023';
      end if;
      v_out := v_out || jsonb_build_object(v_key, v_text);
    end if;
  end loop;
  if not (v_out ? 'produttore') or not (v_out ? 'nome')
     or public.vini_normalizza(v_out ->> 'produttore') = '' or public.vini_normalizza(v_out ->> 'nome') = '' then
    raise exception 'catalog: produttore e nome del vino sono necessari' using errcode = '22023';
  end if;
  if coalesce(jsonb_typeof(p_data -> 'annata'), 'null') <> 'null' then
    if jsonb_typeof(p_data -> 'annata') <> 'number' then
      raise exception 'catalog: annata non valida' using errcode = '22023';
    end if;
    v_num := (p_data ->> 'annata')::numeric;
    if v_num <> trunc(v_num) or v_num < 1800 or v_num > extract(year from now()) + 1 then
      raise exception 'catalog: annata non valida' using errcode = '22023';
    end if;
    v_out := v_out || jsonb_build_object('annata', v_num::integer);
  end if;
  if coalesce(jsonb_typeof(p_data -> 'non_millesimato'), 'null') <> 'null' then
    if jsonb_typeof(p_data -> 'non_millesimato') <> 'boolean' then
      raise exception 'catalog: indicazione «non millesimato» non valida' using errcode = '22023';
    end if;
    if (p_data ->> 'non_millesimato')::boolean then
      if v_out ? 'annata' then
        raise exception 'catalog: un vino non millesimato non ha un''annata' using errcode = '22023';
      end if;
      v_out := v_out || jsonb_build_object('non_millesimato', true);
    end if;
  end if;
  if coalesce(jsonb_typeof(p_data -> 'formato_ml'), 'null') <> 'null' then
    if jsonb_typeof(p_data -> 'formato_ml') <> 'number' then
      raise exception 'catalog: formato non valido' using errcode = '22023';
    end if;
    v_num := (p_data ->> 'formato_ml')::numeric;
    if v_num <> trunc(v_num) or v_num < 50 or v_num > 30000 then
      raise exception 'catalog: formato non valido' using errcode = '22023';
    end if;
    v_out := v_out || jsonb_build_object('formato_ml', v_num::integer);
  end if;
  if coalesce(jsonb_typeof(p_data -> 'lwin7'), 'null') <> 'null' then
    v_text := p_data ->> 'lwin7';
    if jsonb_typeof(p_data -> 'lwin7') <> 'string' or v_text !~ '^[0-9]{7}$' then
      raise exception 'catalog: codice LWIN non valido' using errcode = '22023';
    end if;
    v_out := v_out || jsonb_build_object('lwin7', v_text);
  end if;
  -- WI-EXECUTION-15: l'identità canonica interna, rivalidata qui per QUALUNQUE ingresso della proposta.
  if coalesce(jsonb_typeof(p_data -> 'vino_id'), 'null') <> 'null' then
    v_text := p_data ->> 'vino_id';
    if jsonb_typeof(p_data -> 'vino_id') <> 'string'
       or v_text !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
      raise exception 'catalog: identificativo della scheda non valido' using errcode = '22023';
    end if;
    select i.vino_id, i.lwin7 into v_card, v_card_lwin
      from private.catalogo_identita_per_proposta(v_text::uuid, v_out ->> 'produttore', v_out ->> 'nome') i;
    if v_card is null then
      raise exception 'catalog: la scheda indicata non è disponibile o non corrisponde al vino' using errcode = '22023';
    end if;
    -- un LWIN esplicito deve essere quello della scheda: due identità diverse nella stessa proposta non si accettano
    if v_out ? 'lwin7' and v_out ->> 'lwin7' is distinct from v_card_lwin then
      raise exception 'catalog: il codice LWIN non corrisponde alla scheda indicata' using errcode = '22023';
    end if;
    -- con un LWIN vigente la proposta è quella di sempre (stessa impronta, stessa deduplicazione); senza, porta l'UUID
    if v_card_lwin is not null then
      v_out := v_out || jsonb_build_object('lwin7', v_card_lwin);
    else
      v_out := v_out || jsonb_build_object('vino_id', v_card::text);
    end if;
  end if;
  return v_out;
end;
$$;

-- [3] Il confronto con il catalogo: l'UUID dichiarato è un candidato «probabile», mai «autorevole» --------------------
create or replace function catalog.contribution_match(p_identity jsonb, p_public_wine_id uuid,
  out match_kind text, out candidates jsonb)
language plpgsql volatile set search_path = '' as $$
declare
  v_key text := public.vini_normalizza((p_identity ->> 'produttore') || ' ' || (p_identity ->> 'nome'));
  v_lwin text := p_identity ->> 'lwin7';
  v_exact integer;
  v_soglia text;
begin
  candidates := '[]'::jsonb;

  if p_public_wine_id is not null then
    select coalesce(jsonb_agg(jsonb_build_object('wine_id', w.id, 'vintage_id', v.id, 'annata', v.vintage_year,
             'motivo', 'collegamento_approvato')), '[]'::jsonb)
      into candidates
      from catalog.wine_links l
      join catalog.wine_vintages v on v.id = l.vintage_id
      join catalog.wines w on w.id = v.wine_id and w.status = 'active'
     where l.public_wine_id = p_public_wine_id and l.status = 'active';
    if jsonb_array_length(candidates) = 1 then
      match_kind := 'autorevole';
      return;
    end if;
  end if;

  if p_identity ? 'vino_id' then
    select coalesce(jsonb_agg(jsonb_build_object('wine_id', w.id, 'motivo', 'identita_dichiarata')), '[]'::jsonb)
      into candidates from catalog.wines w where w.id = (p_identity ->> 'vino_id')::uuid and w.status = 'active';
    if jsonb_array_length(candidates) = 1 then
      match_kind := 'probabile';
      return;
    end if;
  end if;

  if v_lwin is not null then
    select coalesce(jsonb_agg(jsonb_build_object('wine_id', w.id, 'motivo', 'lwin_dichiarato')), '[]'::jsonb)
      into candidates from catalog.wines w where w.lwin7 = v_lwin and w.status = 'active';
    if jsonb_array_length(candidates) = 1 then
      match_kind := 'probabile';
      return;
    end if;
  end if;

  select count(*), coalesce(jsonb_agg(jsonb_build_object('wine_id', t.id, 'motivo', 'nome_identico') order by t.id), '[]'::jsonb)
    into v_exact, candidates
    from (select w.id from catalog.wines w where w.status = 'active' and w.search_key = v_key order by w.id limit 6) t;
  if v_exact = 1 then
    match_kind := 'probabile';
  elsif v_exact > 1 then
    match_kind := 'ambiguo';
  else
    match_kind := 'sconosciuto';
    perform extensions.similarity('a', 'a');
    v_soglia := current_setting('pg_trgm.similarity_threshold', true);
    perform set_config('pg_trgm.similarity_threshold', '0.4', true);
    select coalesce(jsonb_agg(jsonb_build_object('wine_id', t.id, 'motivo', 'simile') order by t.s desc, t.id), '[]'::jsonb)
      into candidates
      from (select w.id, extensions.similarity(w.search_key, v_key) as s
              from catalog.wines w
             where w.status = 'active' and w.search_key operator(extensions.%) v_key
             order by s desc, w.id limit 5) t;
    perform set_config('pg_trgm.similarity_threshold', coalesce(nullif(v_soglia, ''), '0.3'), true);
  end if;

  -- Esiste nella fonte LWIN ma non è ancora canonico: chi revisiona deve saperlo prima di creare un vino nativo.
  candidates := candidates || coalesce((
    select jsonb_agg(jsonb_build_object('source_record_id', t.id, 'lwin7', t.external_id, 'motivo', 'fonte_lwin_non_promossa'))
      from (select r.id, r.external_id from catalog.source_records r
             where r.status = 'Live' and r.scope = 'wine' and r.removed_from_source_at is null
               and public.vini_normalizza(coalesce(r.payload ->> 'producer_name', '') || ' ' || coalesce(r.payload ->> 'wine', '')) = v_key
               and not exists (select 1 from catalog.wines w where w.lwin7 = r.external_id)
             order by r.external_id limit 5) t), '[]'::jsonb);
end;
$$;

-- [4] L'impronta di una proposta distingue anche l'UUID (assente = identica a prima) ------------------------------------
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
             || chr(31) || coalesce(v_identity ->> 'formato_ml', '') || chr(31) || coalesce(v_identity ->> 'lwin7', '')
             -- senza `vino_id` il termine è vuoto: le impronte già esistenti non cambiano
             || coalesce(chr(31) || (v_identity ->> 'vino_id'), ''));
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

-- [5] La porta della Cantina: un parametro facoltativo in coda ---------------------------------------------------------
drop function public.cellar_bottiglie_aggiungi(
  text, text, integer, text, text, text, integer, text, public.bottle_unit_visibilita, text[], integer, timestamptz, text,
  text, text, text);

create function public.cellar_bottiglie_aggiungi(
  p_produttore text,
  p_nome text,
  p_annata integer,
  p_regione text,
  p_tipo text,
  p_formato text,
  p_quantita integer,
  p_idempotency_key text,
  p_visibilita public.bottle_unit_visibilita default 'privata',
  p_immagini text[] default '{}'::text[],
  p_acquisition_cost_cents integer default null,
  p_acquired_at timestamptz default null,
  p_catalogo_consenso text default null,
  p_catalogo_lwin7 text default null,
  p_paese text default null,
  p_regione_dichiarata text default null,
  p_catalogo_vino_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_esito jsonb;
  v_replay boolean;
  v_paese text;
  v_regione text;
  v_stato text;
  v_scheda_id uuid;
  v_scheda_lwin text;
  v_regione_proposta text := coalesce(
    nullif(btrim(coalesce(p_regione, '')), ''),
    nullif(btrim(coalesce(p_regione_dichiarata, '')), '')
  );
begin
  if v_uid is null then
    raise exception 'Devi accedere per aggiungere una bottiglia.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.profiles p where p.id = v_uid) then
    raise exception 'Il tuo profilo non è ancora completo.' using errcode = 'P0001';
  end if;

  v_esito := private.inventario_lotto_crea(
    v_uid, 'personale', null, p_produttore, p_nome, p_annata, p_regione, p_tipo,
    p_formato, p_quantita, p_visibilita, p_immagini, p_acquisition_cost_cents,
    p_acquired_at, p_idempotency_key, p_paese, p_regione_dichiarata
  );
  v_replay := coalesce((v_esito ->> 'replay')::boolean, false);

  if not v_replay then
    select g.paese, g.regione into v_paese, v_regione
    from private.geografia_risolvi(p_paese, p_regione, true) g;
    v_stato := private.catalogo_geografia_stato((v_esito ->> 'wineId')::uuid, v_paese, v_regione);
    if v_stato in ('dichiarata', 'in_conflitto') then
      v_esito := v_esito || jsonb_build_object('geografia', jsonb_build_object('stato', v_stato));
    end if;
  end if;

  -- solo alla CREAZIONE: un nuovo tentativo con la stessa chiave non registra e non consuma nulla
  if p_catalogo_consenso is not null and not v_replay then
    -- L'UUID della scheda si rivalida qui (la bottiglia non ne dipende): se non è ammissibile la proposta parte senza.
    if p_catalogo_vino_id is not null then
      select i.vino_id, i.lwin7 into v_scheda_id, v_scheda_lwin
        from private.catalogo_identita_per_proposta(p_catalogo_vino_id, p_produttore, p_nome) i;
    end if;
    v_esito := v_esito || jsonb_build_object('catalogo', catalog.contribution_consent(v_uid,
      case when p_catalogo_consenso in ('manuale', 'ocr') then p_catalogo_consenso end,
      catalog.contribution_data_from_bottle(p_produttore, p_nome, p_annata, v_regione_proposta, p_tipo, p_formato)
        -- il Paese dichiarato (nome canonico) accompagna la regione: dichiarato dall'utente, non verificato
        || coalesce((select jsonb_build_object('paese', c.nome) from public.wine_countries c where c.iso = v_paese),
                    '{}'::jsonb)
        -- un codice malformato o di un altro vino si ignora: la bottiglia e il consenso restano quelli di sempre
        || case when p_catalogo_lwin7 ~ '^[0-9]{7}$' and exists (
                  select 1 from catalog.wines w
                    join catalog.producers p0 on p0.id = w.producer_id
                    join catalog.producers p on p.id = case when p0.status = 'merged' then catalog.producer_final(p0.id) else p0.id end
                   where w.lwin7 = p_catalogo_lwin7 and w.status = 'active'
                     and public.vini_normalizza(p.name || ' ' || w.name)
                         = public.vini_normalizza(coalesce(p_produttore, '') || ' ' || coalesce(p_nome, '')))
                then jsonb_build_object('lwin7', p_catalogo_lwin7)
                else '{}'::jsonb end
        -- l'identità canonica per UUID: con LWIN vigente porta quello (come i client precedenti), altrimenti l'UUID. Se il
        -- client manda anche un LWIN diverso da quello della scheda, nessuna delle due indicazioni è affidabile: nessuna.
        || case when v_scheda_id is not null
                     and (p_catalogo_lwin7 is null or p_catalogo_lwin7 !~ '^[0-9]{7}$' or p_catalogo_lwin7 = v_scheda_lwin)
                then case when v_scheda_lwin is not null then jsonb_build_object('lwin7', v_scheda_lwin)
                          else jsonb_build_object('vino_id', v_scheda_id::text) end
                else '{}'::jsonb end,
      (v_esito ->> 'wineId')::uuid, 'lotto:' || (v_esito ->> 'lottoId')));
  end if;
  return v_esito;
end;
$$;

revoke all on function public.cellar_bottiglie_aggiungi(
  text, text, integer, text, text, text, integer, text, public.bottle_unit_visibilita, text[], integer, timestamptz, text,
  text, text, text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.cellar_bottiglie_aggiungi(
  text, text, integer, text, text, text, integer, text, public.bottle_unit_visibilita, text[], integer, timestamptz, text,
  text, text, text, uuid) to authenticated;

comment on function public.cellar_bottiglie_aggiungi(
  text, text, integer, text, text, text, integer, text, public.bottle_unit_visibilita, text[], integer, timestamptz, text,
  text, text, text, uuid) is
  'WI-EXECUTION-15 A. Aggiunge un lotto di bottiglie alla Cantina personale; con il consenso registra la proposta al catalogo, '
  'che può indicare al curatore l''identità canonica per LWIN-7 o per UUID (rivalidata dal database). L''indicazione non crea '
  'collegamenti e non dipende dalla bottiglia.';

do $verifica$
begin
  if catalog.promotion_logic_fingerprint('lwin-conservative-v1') is null then
    raise exception 'WI-EXECUTION-15 A: una dipendenza dell''impronta non esiste più';
  end if;
end $verifica$;

notify pgrst, 'reload schema';
