-- WI-EXECUTION-12 F — codici a barre (GTIN) sul catalogo canonico unico.
--
-- Riusa il modello multi-fonte di E (`catalog.external_identifiers`, schema `gtin`): nessuna tabella nuova. Un GTIN è un
-- codice DICHIARATO da una fonte o da un curatore su un'identità canonica, con prova e stato di verifica; NON è la chiave
-- univoca di un'annata: lo stesso codice può avere più associazioni legittime (formati, annate, ristampe) e un'associazione
-- può essere ritirata. Una cifra di controllo valida dice che il codice è ben formato, non che sia autentico né che il vino
-- sia quello: l'identificazione resta una proposta che l'utente conferma.
--
--   * `catalog.gtin_key` / `catalog.gtin_scope`: normalizzazione a 14 cifre, cifra di controllo GS1, codici ad uso interno
--     (stessa regola della libreria `lib/barcode/gtin.ts`, provata con gli stessi esempi).
--   * `catalog.gtin_link` / `catalog.gtin_unlink`: porte del CURATORE (identificato, con evento) che registrano e ritirano
--     un'associazione. Nessun utente scrive nel catalogo.
--   * `public.vini_per_codice`: lettura per l'utente autenticato. Rispetta l'interruttore della proiezione pubblica
--     (spento in Production), la fonte autorizzata, l'associazione attiva e la visibilità dell'identità (stessa regola della
--     ricerca canonica). Non espone lo staging né i record di fonte. Nessun accesso di `anon` né di `service_role`.
--
-- Nessun GTIN reale è inserito qui: il catalogo reale non ha associazioni finché un curatore non le registra.

-- ---------------------------------------------------------------------------------------------- funzioni pure
/** Chiave a 14 cifre di un GTIN valido (8, 12, 13 o 14 cifre, spazi e trattini ammessi), altrimenti null. */
create or replace function catalog.gtin_key(p_text text)
returns text language plpgsql immutable set search_path = '' as $$
declare
  v text := regexp_replace(coalesce(p_text, ''), '[[:space:]-]', '', 'g');
  v14 text;
  s integer := 0;
  i integer;
begin
  if v !~ '^[0-9]+$' or length(v) not in (8, 12, 13, 14) or v ~ '^0+$' then
    return null;
  end if;
  v14 := lpad(v, 14, '0');
  for i in 1..13 loop
    s := s + substr(v14, i, 1)::integer * case when i % 2 = 1 then 3 else 1 end;
  end loop;
  if (10 - s % 10) % 10 <> substr(v14, 14, 1)::integer then
    return null;
  end if;
  return v14;
end;
$$;

/** 'uso_interno' per i prefissi GS1 a circolazione ristretta (020-029, 040-049, 200-299), altrimenti 'globale'. */
create or replace function catalog.gtin_scope(p_key14 text)
returns text language sql immutable set search_path = '' as $$
  select case when p_key14 is null then null
              when substr(p_key14, 2, 3)::integer between 20 and 29 or substr(p_key14, 2, 3)::integer between 200 and 299
                   or substr(p_key14, 2, 3)::integer between 40 and 49 then 'uso_interno'
              else 'globale' end
$$;

revoke all on function catalog.gtin_key(text), catalog.gtin_scope(text) from public, anon, authenticated;
grant execute on function catalog.gtin_key(text), catalog.gtin_scope(text) to catalog_curator;

-- ---------------------------------------------------------------------------------------------- porte del curatore
create or replace function catalog.gtin_link(
  p_gtin text, p_wine_id uuid, p_vintage_id uuid, p_format_id uuid, p_source_code text, p_source_external_id text,
  p_entity text, p_verification text, p_units_per_pack integer, p_note text, p_actor text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_actor text := catalog.require_actor(p_actor);
  v_key text := catalog.gtin_key(p_gtin);
  v_source uuid;
  v_record bigint;
  v_wine catalog.wines%rowtype;
  v_id bigint;
begin
  if v_key is null then
    raise exception 'catalog: GTIN non valido' using errcode = '22023';
  end if;
  if catalog.gtin_scope(v_key) = 'uso_interno' then
    raise exception 'catalog: codice ad uso interno di un negozio: non identifica lo stesso articolo altrove' using errcode = '22023';
  end if;
  if p_note is null or length(btrim(p_note)) = 0 then
    raise exception 'catalog: serve una nota che motivi l''associazione' using errcode = '22023';
  end if;
  if p_entity not in ('vino', 'annata', 'formato', 'prodotto_commerciale', 'confezione') then
    raise exception 'catalog: entità del codice non valida' using errcode = '22023';
  end if;
  if p_verification not in ('verified', 'declared') then
    raise exception 'catalog: stato di verifica non valido (verified|declared)' using errcode = '22023';
  end if;
  -- Che cosa identifica il codice deve essere coerente con quanto indicato: un codice «del vino» non porta annata né formato,
  -- uno «dell'annata» non porta formato, uno «del formato» li porta entrambi; la confezione dichiara quante bottiglie contiene.
  if (p_entity = 'vino' and (p_vintage_id is not null or p_format_id is not null))
     or (p_entity = 'annata' and (p_vintage_id is null or p_format_id is not null))
     or (p_entity = 'formato' and (p_vintage_id is null or p_format_id is null))
     or (p_entity = 'confezione' and (p_units_per_pack is null or p_units_per_pack < 2)) then
    raise exception 'catalog: entità del codice incoerente con annata, formato o confezione indicati' using errcode = '22023';
  end if;
  if p_entity <> 'confezione' and p_units_per_pack is not null then
    raise exception 'catalog: le bottiglie per confezione valgono solo per una confezione' using errcode = '22023';
  end if;

  -- Blocchi in ordine fisso: la fonte in condivisione (una revoca concorrente la prende `for update`), poi l'identità.
  select s.id into v_source from catalog.sources s where s.code = p_source_code for share;
  if v_source is null then
    raise exception 'catalog: fonte sconosciuta' using errcode = 'P0002';
  end if;
  if (select authorization_status from catalog.sources where id = v_source) <> 'authorized' then
    raise exception 'catalog: fonte non autorizzata' using errcode = '42501';
  end if;
  select * into v_wine from catalog.wines where id = p_wine_id for share;
  if not found or v_wine.status <> 'active' then
    raise exception 'catalog: l''identità deve esistere ed essere attiva' using errcode = 'P0002';
  end if;
  if p_source_external_id is not null then
    select r.id into v_record from catalog.source_records r
     where r.source_id = v_source and r.external_id = p_source_external_id and r.removed_from_source_at is null;
    if v_record is null then
      raise exception 'catalog: record di fonte inesistente' using errcode = 'P0002';
    end if;
  end if;

  begin
    insert into catalog.external_identifiers (scheme, value, wine_id, vintage_id, format_id, source_id, source_record_id, how, evidence, linked_by)
    values ('gtin', v_key, p_wine_id, p_vintage_id, p_format_id, v_source, v_record, 'linked',
            jsonb_strip_nulls(jsonb_build_object('entity', p_entity, 'verification', p_verification, 'units_per_pack', p_units_per_pack,
                                                 'as_printed', left(regexp_replace(coalesce(p_gtin, ''), '[[:space:]-]', '', 'g'), 14),
                                                 'note', left(btrim(p_note), 500))),
            v_actor)
    returning id into v_id;
  exception when unique_violation then
    -- lo stesso collegamento attivo (codice, identità, annata, formato, fonte) esiste già: ripetizione, nessun effetto
    return jsonb_build_object('state', 'already_linked', 'replay', true);
  end;
  perform catalog.record_canonical_event('gtin_link', 'wine', p_wine_id::text, v_actor,
    jsonb_build_object('gtin_key', v_key, 'entity', p_entity, 'verification', p_verification, 'source', p_source_code, 'identifier_id', v_id));
  return jsonb_build_object('state', 'linked', 'replay', false, 'identifier_id', v_id, 'gtin_key', v_key);
end;
$$;

create or replace function catalog.gtin_unlink(p_identifier_id bigint, p_reason text, p_actor text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_actor text := catalog.require_actor(p_actor);
  v_wine uuid;
begin
  if p_reason is null or length(btrim(p_reason)) = 0 then
    raise exception 'catalog: serve la ragione del ritiro' using errcode = '22023';
  end if;
  update catalog.external_identifiers
     set status = 'revoked', revoked_at = now(), revoked_by = v_actor, revoke_reason = left(btrim(p_reason), 500)
   where id = p_identifier_id and scheme = 'gtin' and status = 'active'
  returning wine_id into v_wine;
  if v_wine is null then
    raise exception 'catalog: associazione GTIN inesistente o già ritirata' using errcode = 'P0002';
  end if;
  perform catalog.record_canonical_event('gtin_unlink', 'wine', v_wine::text, v_actor, jsonb_build_object('identifier_id', p_identifier_id));
end;
$$;

revoke all on function catalog.gtin_link(text, uuid, uuid, uuid, text, text, text, text, integer, text, text),
  catalog.gtin_unlink(bigint, text, text) from public, anon, authenticated;
grant execute on function catalog.gtin_link(text, uuid, uuid, uuid, text, text, text, text, integer, text, text),
  catalog.gtin_unlink(bigint, text, text) to catalog_curator;

-- ---------------------------------------------------------------------------------------------- lettura per l'utente
create or replace function public.vini_per_codice(p_codice text)
returns table (
  identificativo bigint, vino_id uuid, annata_id uuid, formato_id uuid, entita text, affidabilita text,
  produttore text, nome text, annata integer, volume_ml integer, bottiglie_per_confezione integer, fonte_nome text)
language plpgsql security definer set search_path = '' as $$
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
    -- l'identità vigente: segue le fusioni (un'identità fusa non resta un risultato a sé)
    join catalog.wines w on w.id = catalog.wine_effective(e.wine_id) and w.status = 'active'
    join catalog.producers p0 on p0.id = w.producer_id
    join catalog.producers p on p.id = case when p0.status = 'merged' then catalog.producer_final(p0.id) else p0.id end and p.status = 'active'
    left join catalog.sources ws on ws.id = w.source_id and ws.authorization_status = 'authorized'
    left join catalog.wine_vintages v on v.id = e.vintage_id
    left join catalog.wine_formats f on f.id = e.format_id
   where e.scheme = 'gtin' and e.value = v_key and e.status = 'active'
     -- stessa visibilità della ricerca canonica: promossa da una fonte ancora autorizzata, oppure nativa pubblicata
     and ((w.origin = 'promotion' and ws.id is not null) or (w.origin = 'manual' and w.native_published_at is not null))
   order by (e.evidence ->> 'verification' = 'verified') desc, p.name, w.name, v.vintage_year nulls first, f.volume_ml nulls first, e.id
   limit 20;
end;
$$;

comment on function public.vini_per_codice(text) is
  'WI-EXECUTION-12 F. Proposte di identità per un GTIN (non una chiave univoca): solo associazioni attive di fonti autorizzate su identità visibili, a interruttore acceso. Nessuna riga per anon, service_role o codice non valido.';

revoke all on function public.vini_per_codice(text) from public, anon, service_role;
grant execute on function public.vini_per_codice(text) to authenticated;
