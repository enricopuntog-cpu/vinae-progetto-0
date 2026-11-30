-- WI-020 — completamento dei collegamenti funzionali (le due migration precedenti sono pubblicate e congelate).
-- Solo oggetti additivi o sostituzioni di porte non ancora distribuite in Production. Nessun interruttore viene
-- acceso e nessun dato viene scritto.
begin;

-- =============================================================================================
-- 1. Foto di autenticità: il consenso vale per i BYTE che il proprietario ha visto
-- =============================================================================================
-- L'impronta si aggiunge ai controlli di identità, versione, dimensione e proprietà, non li sostituisce. La calcola il
-- proprietario sul file che sta guardando; il server la confronta con i byte che scarica. Un'impronta sbagliata può
-- solo far rifiutare la lettura.
alter table private.autenticita_foto add column sha256_consenso text
  check (sha256_consenso is null or sha256_consenso ~ '^[0-9a-f]{64}$');

drop function public.cellar_verifica_autenticita_foto_allega(uuid, text, boolean);

create function public.cellar_verifica_autenticita_foto_allega(p_richiesta uuid, p_percorso text, p_consenso boolean,
  p_sha256 text)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_bottiglia uuid;
  o record;
  f private.autenticita_foto%rowtype;
begin
  if v_uid is null then
    raise exception 'Autenticazione richiesta.' using errcode = '42501';
  end if;
  if not public.cellar_verifica_autenticita_foto_disponibile() then
    raise exception 'La verifica delle fotografie non è attiva.' using errcode = 'P0001';
  end if;
  if p_consenso is not true then
    raise exception 'Serve il tuo consenso per far analizzare questa fotografia.' using errcode = 'P0001';
  end if;
  if p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'Impronta della fotografia mancante.' using errcode = '22023';
  end if;
  -- la pratica resta bloccata: ritiro e decisione non possono incrociarsi con l'aggancio
  select r.bottle_unit_id into v_bottiglia from private.autenticita_richieste r
   where r.id = p_richiesta and r.owner_id = v_uid and r.stato <> 'chiusa' for update;
  if v_bottiglia is null then
    raise exception 'Pratica non disponibile.' using errcode = '42501';
  end if;
  -- la foto deve appartenere a QUELLA bottiglia, ancora del richiedente, e stare nella sua cartella privata
  if not exists (select 1 from public.bottle_units b
                  where b.id = v_bottiglia and b.owner_id = v_uid and b.deleted_at is null and b.ceduta_at is null
                    and p_percorso = any (b.immagini))
     or split_part(p_percorso, '/', 1) is distinct from v_uid::text then
    raise exception 'Fotografia non disponibile per questa bottiglia.' using errcode = '42501';
  end if;
  select s.id, s.version, s.metadata into o from storage.objects s where s.bucket_id = 'cantina' and s.name = p_percorso;
  if o.id is null or o.version is null
     or coalesce(o.metadata ->> 'mimetype', '') not in ('image/jpeg', 'image/png', 'image/webp')
     or coalesce(o.metadata ->> 'size', '') !~ '^[0-9]{1,7}$'
     or (o.metadata ->> 'size')::integer not between 1 and 5242880 then
    raise exception 'Fotografia non disponibile per questa bottiglia.' using errcode = '42501';
  end if;
  select * into f from private.autenticita_foto x where x.richiesta_id = p_richiesta and x.revocata_il is null;
  if f.id is not null then
    if f.oggetto = o.id and f.versione = o.version and f.sha256_consenso is not distinct from p_sha256 then
      return 'gia_allegata';
    end if;
    raise exception 'Per questa pratica c''è già una fotografia: ritira il consenso per sostituirla.' using errcode = 'P0001';
  end if;
  perform private.rate_limit_consume('autenticita-foto', 'user:' || v_uid::text, 6, 86400);
  insert into private.autenticita_foto (richiesta_id, owner_id, percorso, oggetto, versione, byte, mime, sha256_consenso)
  values (p_richiesta, v_uid, p_percorso, o.id, o.version, (o.metadata ->> 'size')::integer, o.metadata ->> 'mimetype',
    p_sha256);
  return 'allegata';
end;
$$;

-- Il server legge percorso e impronta consensata insieme; un consenso senza impronta non è leggibile da nessuno.
drop function public.autenticita_foto_percorso(uuid);

create function public.autenticita_foto_riferimento(p_foto uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('percorso', f.percorso, 'sha256', f.sha256_consenso)
    from private.autenticita_foto f
   where f.id = p_foto and f.sha256_consenso is not null
     and public.cellar_verifica_autenticita_foto_disponibile()
     and private.autenticita_foto_della_bottiglia(f.id);
$$;

-- Ogni visione della fotografia da parte di un revisore lascia una traccia, scritta DOPO lo scarico e prima della
-- consegna, con pratica e bottiglia bloccate: un ritiro concorrente vince oppure la visione risulta precedente.
create function public.autenticita_foto_visione_registra(p_foto uuid, p_sha256 text, p_revisore text)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare
  f private.autenticita_foto%rowtype;
  v_richiesta uuid;
begin
  if not public.cellar_verifica_autenticita_foto_disponibile() then
    raise exception 'La verifica delle foto non è attiva.' using errcode = 'P0001';
  end if;
  if p_revisore is null or length(p_revisore) not between 1 and 200 then
    raise exception 'Revisore non identificato.' using errcode = '22023';
  end if;
  select r.id into v_richiesta from private.autenticita_richieste r
    join private.autenticita_foto x on x.richiesta_id = r.id
   where x.id = p_foto and r.stato <> 'chiusa' for update of r;
  if v_richiesta is null then
    return 'non_piu_valida';
  end if;
  select * into f from private.autenticita_foto x where x.id = p_foto for update;
  perform 1 from public.bottle_units b join private.autenticita_richieste r on r.bottle_unit_id = b.id
   where r.id = v_richiesta for share of b;
  if not private.autenticita_foto_della_bottiglia(f.id) or f.sha256_consenso is distinct from p_sha256 then
    return 'non_piu_valida';
  end if;
  perform brain.record_event('autenticita.visione', 'server', null, null, 'richiesta', v_richiesta::text,
    jsonb_build_object('revisore', p_revisore));
  return 'registrata';
end;
$$;

-- La forma chiusa vale anche DENTRO le sezioni: solo misure, esiti a elenco e numeri. Così il database rifiuta un
-- testo libero (per esempio quello letto dall'OCR) anche se il server cambiasse.
create function private.autenticita_esito_ammesso(p_esito jsonb)
returns boolean language sql immutable set search_path = '' as $$
  select
    (not p_esito ? 'immagine' or (jsonb_typeof(p_esito -> 'immagine') = 'object'
       and (p_esito -> 'immagine') - array['formato', 'larghezza', 'altezza'] = '{}'::jsonb
       and coalesce(p_esito #>> '{immagine,formato}', 'png') in ('jpeg', 'png', 'webp')
       and coalesce(jsonb_typeof(p_esito #> '{immagine,larghezza}'), 'number') = 'number'
       and coalesce(jsonb_typeof(p_esito #> '{immagine,altezza}'), 'number') = 'number'))
    and (not p_esito ? 'qualita' or (jsonb_typeof(p_esito -> 'qualita') = 'object'
       and (p_esito -> 'qualita') - array['sufficiente', 'motivi'] = '{}'::jsonb
       and coalesce(jsonb_typeof(p_esito #> '{qualita,sufficiente}'), 'boolean') = 'boolean'
       and not jsonb_path_exists(p_esito, '$.qualita.motivi[*] ? (@.type() != "string" || !(@ like_regex "^[a-z_]{1,60}$"))')))
    and (not p_esito ? 'lettura' or (jsonb_typeof(p_esito -> 'lettura') = 'object'
       and (p_esito -> 'lettura') - array['confidenza', 'produttore', 'annata_letta'] = '{}'::jsonb
       and coalesce(jsonb_typeof(p_esito #> '{lettura,confidenza}'), 'number') = 'number'
       and coalesce(p_esito #>> '{lettura,produttore}', 'non_letto') in ('coerente', 'non_coerente', 'non_letto')
       and coalesce(jsonb_typeof(p_esito #> '{lettura,annata_letta}'), 'null') in ('number', 'null')))
    and coalesce(p_esito ->> 'annuncio', 'assente') in ('coerente', 'non_coerente', 'non_confrontabile', 'assente')
    and not jsonb_path_exists(p_esito, '$.segnali[*] ? (@.type() != "string" || !(@ like_regex "^[a-z_]{1,60}$"))')
    and not jsonb_path_exists(p_esito, '$.mancanti[*] ? (@.type() != "string" || !(@ like_regex "^[a-z_]{1,60}$"))')
    and coalesce(jsonb_typeof(p_esito -> 'revisione_specialistica'), 'boolean') = 'boolean';
$$;
revoke all on function private.autenticita_esito_ammesso(jsonb) from public, anon, authenticated, service_role;
alter table private.autenticita_evidenze add constraint autenticita_evidenze_forma_interna
  check (private.autenticita_esito_ammesso(esito));

-- La registrazione delle evidenze richiede anche l'impronta consensata.
create or replace function public.autenticita_evidenza_registra(p_foto uuid, p_sha256 text, p_byte integer, p_motore text,
  p_esito jsonb, p_revisore text)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare
  f private.autenticita_foto%rowtype;
  v_n integer;
begin
  if not public.cellar_verifica_autenticita_foto_disponibile() then
    raise exception 'La verifica delle foto non è attiva.' using errcode = 'P0001';
  end if;
  perform 1 from private.autenticita_richieste r
    join private.autenticita_foto x on x.richiesta_id = r.id
   where x.id = p_foto and r.stato <> 'chiusa' for update of r;
  if not found then
    return 'non_piu_valida';
  end if;
  select * into f from private.autenticita_foto x where x.id = p_foto for update;
  -- la bottiglia resta bloccata fino alla scrittura: cessione o modifica delle foto aspettano o vincono prima
  perform 1 from public.bottle_units b join private.autenticita_richieste r on r.bottle_unit_id = b.id
   where r.id = f.richiesta_id for share of b;
  if not private.autenticita_foto_della_bottiglia(f.id) or f.byte is distinct from p_byte
     or f.sha256_consenso is distinct from p_sha256 then
    return 'non_piu_valida';
  end if;
  insert into private.autenticita_evidenze (foto_id, sha256, motore, esito, registrata_da)
  values (p_foto, p_sha256, p_motore, p_esito, p_revisore)
  on conflict (foto_id, sha256, motore) do nothing;
  get diagnostics v_n = row_count;
  if v_n = 0 then
    return 'gia_registrata';
  end if;
  perform brain.record_event('autenticita.evidenza', 'server', null, 'evidenza:' || p_foto::text || ':' || p_motore,
    'richiesta', f.richiesta_id::text, jsonb_build_object('motore', p_motore));
  return 'registrata';
end;
$$;

revoke all on function public.cellar_verifica_autenticita_foto_allega(uuid, text, boolean, text),
  public.autenticita_foto_riferimento(uuid), public.autenticita_foto_visione_registra(uuid, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.cellar_verifica_autenticita_foto_allega(uuid, text, boolean, text) to authenticated;
grant execute on function public.autenticita_foto_riferimento(uuid),
  public.autenticita_foto_visione_registra(uuid, text, text) to service_role;

-- =============================================================================================
-- 2. Attribuzione: ogni dato porta fonte, licenza e attribuzione REGISTRATE
-- =============================================================================================
-- Solo ciò che è scritto sulla fonte del claim: una licenza assente resta assente, nessun diritto è presunto. I
-- riferimenti di ricerca (`catalog.research_provenance`) restano al curatore.
create or replace function private.vino_canonico_documentazione(p_wine uuid, p_annata uuid default null)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'annate', coalesce((select jsonb_agg(jsonb_build_object('anno', v.vintage_year, 'non_millesimato', v.is_non_vintage)
                 order by v.vintage_year desc nulls last)
               from (select * from catalog.wine_vintages x where x.wine_id = p_wine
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
                      where a.status = 'accepted' and (a.wine_id = p_wine or v.wine_id = p_wine)
                        and (p_annata is null or a.vintage_id is null or a.vintage_id = p_annata)
                      order by a.attribute_key, v.vintage_year limit 20) r), '[]'::jsonb));
$$;

-- La scheda e il filtro del marketplace leggono lo stesso elenco di annunci collegati: il tetto sale da 12 a 60.
create or replace function public.vini_canonici_scheda(p_codice text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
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
                 from (select pl.slug, pl.prezzo_cents, t.vintage_year as annata, pl.formato
                         from catalog.wine_vintages t
                         join catalog.wine_links l on l.vintage_id = t.id and l.status = 'active'
                         join public.public_listings pl on pl.wine_id = l.public_wine_id
                        where t.wine_id = v.vino_id
                        order by pl.prezzo_cents, pl.slug limit 60) x), '[]'::jsonb))
    || private.vino_canonico_documentazione(v.vino_id);
end;
$$;

-- =============================================================================================
-- 3. L'identità scelta nel wizard arriva al curatore come codice, non come nome
-- =============================================================================================
-- Quando chi aggiunge una bottiglia ha scelto una scheda del catalogo E ha dato il consenso alla proposta, il codice
-- LWIN-7 scelto entra nella proposta (campo già ammesso da `contribution_identity`): il curatore riceve quella scheda
-- come candidata «lwin_dichiarato». Nessun collegamento nasce da solo. Il parametro è facoltativo e in coda.
-- Il database non si fida del client: il codice vale solo se produttore e nome della bottiglia sono quelli di quella
-- scheda. Altrimenti un codice estraneo toglierebbe al curatore le candidate trovate per nome.
drop function public.cellar_bottiglie_aggiungi(
  text, text, integer, text, text, text, integer, text, public.bottle_unit_visibilita, text[], integer, timestamptz, text);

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
  p_catalogo_lwin7 text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_esito jsonb;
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
    p_acquired_at, p_idempotency_key
  );
  -- solo alla CREAZIONE: un nuovo tentativo con la stessa chiave non registra e non consuma nulla
  if p_catalogo_consenso is not null and not coalesce((v_esito ->> 'replay')::boolean, false) then
    v_esito := v_esito || jsonb_build_object('catalogo', catalog.contribution_consent(v_uid,
      case when p_catalogo_consenso in ('manuale', 'ocr') then p_catalogo_consenso end,
      catalog.contribution_data_from_bottle(p_produttore, p_nome, p_annata, p_regione, p_tipo, p_formato)
        -- un codice malformato o di un altro vino si ignora: la bottiglia e il consenso restano quelli di sempre
        || case when p_catalogo_lwin7 ~ '^[0-9]{7}$' and exists (
                  select 1 from catalog.wines w
                    join catalog.producers p0 on p0.id = w.producer_id
                    join catalog.producers p on p.id = case when p0.status = 'merged' then catalog.producer_final(p0.id) else p0.id end
                   where w.lwin7 = p_catalogo_lwin7 and w.status = 'active'
                     and public.vini_normalizza(p.name || ' ' || w.name)
                         = public.vini_normalizza(coalesce(p_produttore, '') || ' ' || coalesce(p_nome, '')))
                then jsonb_build_object('lwin7', p_catalogo_lwin7)
                else '{}'::jsonb end,
      (v_esito ->> 'wineId')::uuid, 'lotto:' || (v_esito ->> 'lottoId')));
  end if;
  return v_esito;
end;
$$;

revoke all on function public.cellar_bottiglie_aggiungi(
  text, text, integer, text, text, text, integer, text, public.bottle_unit_visibilita, text[], integer, timestamptz, text,
  text) from public, anon, authenticated, service_role;
grant execute on function public.cellar_bottiglie_aggiungi(
  text, text, integer, text, text, text, integer, text, public.bottle_unit_visibilita, text[], integer, timestamptz, text,
  text) to authenticated;

-- =============================================================================================
-- 4. Chi ha contribuito raggiunge l'esito, solo attraverso ciò che è già visibile
-- =============================================================================================
-- Per le PROPRIE proposte: il codice della scheda risultante soltanto se quella scheda è visibile a tutti con le
-- stesse regole della ricerca, e lo stato del collegamento del proprio vino. Mai la nota del curatore.
create function public.catalogo_proposte_esiti(p_ids bigint[])
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'Autenticazione richiesta.' using errcode = '42501';
  end if;
  if coalesce(cardinality(p_ids), 0) > 100 then
    raise exception 'Troppe proposte richieste.' using errcode = '22023';
  end if;
  return coalesce((select jsonb_object_agg(x.id, jsonb_build_object('codice', x.codice, 'collegamento', x.collegamento))
    from (select s.id,
                 case when c.status in ('collegata', 'creata', 'gia_collegata', 'duplicata')
                           and c.resolved_wine_id is not null and private.vino_canonico_visibile(c.resolved_wine_id)
                      then c.resolved_wine_id end as codice,
                 case when exists (select 1 from catalog.wine_links l
                                    where l.public_wine_id = s.public_wine_id and l.status = 'active') then 'verificato'
                      when exists (select 1 from catalog.wine_links l
                                    where l.public_wine_id = s.public_wine_id and l.status = 'proposed') then 'in_revisione'
                      else 'assente' end as collegamento
            from catalog.contribution_submissions s
            join catalog.contributions c on c.id = s.contribution_id
           where s.user_id = v_uid and s.id = any (p_ids)) x), '{}'::jsonb);
end;
$$;

-- =============================================================================================
-- 5. Sommelier: i soli vini inclusi nel riepilogo della Cantina, in una lettura limitata
-- =============================================================================================
create function public.vini_schede_collegate_servizio(p_wine_ids uuid[])
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if coalesce(cardinality(p_wine_ids), 0) > 12 then
    raise exception 'Troppi vini richiesti.' using errcode = '22023';
  end if;
  return coalesce((select jsonb_object_agg(w.id, d.documentazione)
    from (select distinct unnest(p_wine_ids) as id) w
    cross join lateral (select private.vino_collegato_documentazione(w.id) as documentazione) d
   where d.documentazione is not null), '{}'::jsonb);
end;
$$;

revoke all on function public.catalogo_proposte_esiti(bigint[]), public.vini_schede_collegate_servizio(uuid[])
  from public, anon, authenticated, service_role;
grant execute on function public.catalogo_proposte_esiti(bigint[]) to authenticated;
grant execute on function public.vini_schede_collegate_servizio(uuid[]) to service_role;

-- =============================================================================================
-- 6. Price Intelligence: la condizione entra solo se DICHIARATA, e si congela quando nasce l'ordine
-- =============================================================================================
-- `listings.condizione` ha un valore predefinito: da sola non prova una scelta. La dichiarazione è un gesto distinto
-- del venditore; se poi la condizione cambia, la dichiarazione precedente non vale più. Nessun valore è ricostruito
-- per il passato e il motore di stima non pesa le condizioni.
alter table public.listings add column condizione_dichiarata text
  check (condizione_dichiarata is null or condizione_dichiarata in ('Perfetto', 'Ottimo', 'Buono'));
alter table public.orders add column condizione_dichiarata text
  check (condizione_dichiarata is null or condizione_dichiarata in ('Perfetto', 'Ottimo', 'Buono'));
alter table public.wine_price_observations add column condizione text
  check (condizione is null or condizione in ('Perfetto', 'Ottimo', 'Buono'));

-- Scrive SOLO la dichiarazione: la condizione la cambiano le porte di sempre, con le loro regole.
create function public.listing_condizione_dichiara(p_listing_id uuid, p_condizione text)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_riga integer;
begin
  if v_uid is null then
    raise exception 'Autenticazione richiesta.' using errcode = '42501';
  end if;
  update public.listings l set condizione_dichiarata = p_condizione
   where l.id = p_listing_id and l.seller_id = v_uid and l.condizione = p_condizione
     and l.stato in ('bozza', 'modifiche_richieste', 'attivo');
  get diagnostics v_riga = row_count;
  if v_riga = 0 then
    raise exception 'La condizione non può essere dichiarata per questo annuncio.' using errcode = '42501';
  end if;
  return 'dichiarata';
end;
$$;
revoke all on function public.listing_condizione_dichiara(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.listing_condizione_dichiara(uuid, text) to authenticated;

-- L'ordine fotografa la dichiarazione quando nasce; il chiamante non la può fornire.
create function private.orders_condizione_dichiarata()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  new.condizione_dichiarata := (select l.condizione_dichiarata from public.listings l
                                 where l.id = new.listing_id and l.condizione = l.condizione_dichiarata);
  return new;
end;
$$;
create trigger orders_condizione_dichiarata before insert on public.orders
  for each row execute function private.orders_condizione_dichiarata();

-- L'osservazione eredita la dichiarazione dal fatto che la origina: l'ordine per una vendita, l'annuncio per una
-- richiesta. La tabella resta append-only e `price_observation_registra` non cambia.
create function private.price_observation_condizione()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.tipo = 'vendita'::public.price_observation_tipo then
    new.condizione := (select o.condizione_dichiarata from public.orders o where o.id = new.origine_ref);
  else
    new.condizione := (select l.condizione_dichiarata from public.listings l
                        where l.id = new.origine_ref and l.condizione = l.condizione_dichiarata);
  end if;
  return new;
end;
$$;
create trigger wine_price_observations_condizione before insert on public.wine_price_observations
  for each row execute function private.price_observation_condizione();
revoke all on function private.orders_condizione_dichiarata(), private.price_observation_condizione()
  from public, anon, authenticated, service_role;

-- Le condizioni dichiarate nelle vendite del campione, come SOLI CONTEGGI: nessuna riga, data, prezzo o riferimento.
-- La porta utente di WI-017 resta com'era e legge le osservazioni dalla sola vista pubblica, che non cambia. La porta
-- admin, che legge già la tabella, riporta anche la condizione di ciascuna osservazione. La stima non le pesa.
create function private.prezzi_condizioni_vendite(p_wine uuid, p_ml integer)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_object_agg(g.condizione, g.quante), '{}'::jsonb) from (
    select coalesce(c.condizione, 'non_dichiarata') as condizione, count(*) as quante
      from (select p.condizione from public.wine_price_observations p
             where p.wine_id = p_wine and p.tipo = 'vendita'::public.price_observation_tipo and p.valuta = 'eur'
               and catalog.parse_format_ml(p.formato) = p_ml
               and p.observed_at between now() - interval '17520 hours' and now()
             order by p.observed_at desc limit 500) c
     group by 1) g;
$$;
revoke all on function private.prezzi_condizioni_vendite(uuid, integer) from public, anon, authenticated, service_role;

create or replace function public.prezzi_vino_osservazioni(p_wine_slug text, p_formato text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_slug text := left(coalesce(p_wine_slug, ''), 200);
  v_ml integer := catalog.parse_format_ml(left(coalesce(p_formato, ''), 40));
  v_subject record;
begin
  if auth.uid() is null then
    raise exception 'Autenticazione richiesta.' using errcode = '42501';
  end if;
  if not coalesce((select s.valutazione_utenti_enabled from private.prezzi_settings s), false)
     or brain.is_suspended('globale', 'tutto') then
    return jsonb_build_object('abilitata', false);
  end if;
  select h.wine_id, h.annata into v_subject from public.wine_price_history h where h.wine_slug = v_slug limit 1;
  if v_subject.wine_id is null or v_subject.annata is null or v_ml is null then
    return jsonb_build_object('abilitata', true, 'soggetto', null, 'osservazioni', '[]'::jsonb);
  end if;
  return jsonb_build_object('abilitata', true,
    'soggetto', jsonb_build_object('vinoId', v_subject.wine_id, 'annata', v_subject.annata, 'formatoMl', v_ml, 'valuta', 'eur'),
    -- soli conteggi, distinti dalle osservazioni: la porta continua a leggere le righe dalla sola vista pubblica
    'condizioniVendite', private.prezzi_condizioni_vendite(v_subject.wine_id, v_ml),
    'osservazioni', coalesce((select jsonb_agg(jsonb_build_object('id', 'o' || o.n,
          'tipo', case o.tipo::text when 'vendita' then 'realizzato' else 'richiesto' end,
          'centesimi', o.prezzo_cents, 'valuta', o.valuta, 'osservatoIl', o.observed_at, 'fonte', o.fonte::text,
          'vinoId', o.wine_id, 'annata', o.annata, 'formatoMl', catalog.parse_format_ml(o.formato), 'condizione', null)
          order by o.n)
        from (select h.*, row_number() over (order by h.tipo desc, h.observed_at desc, h.prezzo_cents, h.formato, h.fonte) as n
                from public.wine_price_history h
                   where h.wine_id = v_subject.wine_id and h.annata = v_subject.annata
                     and h.valuta = 'eur'
                     and catalog.parse_format_ml(h.formato) = v_ml
                     and h.observed_at between now() - interval '17520 hours' and now()
                   order by h.tipo desc, h.observed_at desc, h.prezzo_cents, h.formato, h.fonte
                   limit 500) o), '[]'::jsonb));
end;
$$;

create or replace function public.prezzi_admin_osservazioni(p_wine_slug text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  w public.wines%rowtype;
  v_ml integer;
begin
  perform private.catalog_admin_richiedi();
  if not coalesce((select s.valutazione_admin_enabled from private.prezzi_settings s), false) then
    return jsonb_build_object('abilitata', false);
  end if;
  select * into w from public.wines x where x.slug = left(coalesce(p_wine_slug, ''), 200);
  if not found then
    raise exception 'Vino inesistente.' using errcode = 'P0002';
  end if;
  v_ml := catalog.parse_format_ml(w.formato);
  return jsonb_build_object('abilitata', true,
    'vino', jsonb_build_object('produttore', w.produttore, 'nome', w.nome),
    'soggetto', jsonb_build_object('vinoId', w.id, 'annata', w.annata, 'formatoMl', v_ml, 'valuta', 'eur'),
    -- elenco CHIUSO uguale al contratto di acquisizione: `origine_ref` (annuncio o ordine) non esce mai
    'osservazioni', coalesce((select jsonb_agg(jsonb_build_object('id', o.id,
          'tipo', case o.tipo when 'vendita' then 'realizzato' else 'richiesto' end,
          'centesimi', o.prezzo_cents, 'valuta', o.valuta, 'osservatoIl', o.observed_at, 'fonte', o.fonte::text,
          'vinoId', o.wine_id, 'annata', w.annata, 'formatoMl', catalog.parse_format_ml(o.formato),
          'condizione', o.condizione)
          order by o.tipo desc, o.observed_at desc, o.id)
        from (select p.id, p.tipo, p.prezzo_cents, p.valuta, p.observed_at, p.fonte, p.wine_id, p.formato, p.condizione
                from public.wine_price_observations p
               where p.wine_id = w.id and w.annata is not null
                 and p.valuta = 'eur'
                     and catalog.parse_format_ml(p.formato) = v_ml
                     and p.observed_at between now() - interval '17520 hours' and now()
               order by p.tipo desc, p.observed_at desc, p.id
               limit 500) o),
      '[]'::jsonb));
end;
$$;

commit;
