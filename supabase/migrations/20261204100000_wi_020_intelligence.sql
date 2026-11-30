-- WI-020 — collegamenti mancanti della Wine Intelligence. Solo oggetti additivi sopra il catalogo, il Company Brain e
-- le pratiche di autenticità esistenti. Nessuna funzione o trigger dell'impronta di promozione viene toccato, nessun
-- interruttore viene acceso, nessun dato viene scritto.
begin;

-- =============================================================================================
-- 1. Scheda canonica: i dati documentati arrivano alla scheda del vino, non solo al Sommelier
-- =============================================================================================
-- Il nucleo di `vini_canonici_scheda_servizio` diventa un'unica funzione: scheda, vini collegati e Sommelier leggono
-- lo stesso elenco (claim accettati di fonti ancora autorizzate; mai riferimenti di ricerca, che hanno diritti propri).
create function private.vino_canonico_documentazione(p_wine uuid, p_annata uuid default null)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'annate', coalesce((select jsonb_agg(jsonb_build_object('anno', v.vintage_year, 'non_millesimato', v.is_non_vintage)
                 order by v.vintage_year desc nulls last)
               from (select * from catalog.wine_vintages x where x.wine_id = p_wine
                      order by x.vintage_year desc nulls last limit 20) v), '[]'::jsonb),
    'dati_documentati', coalesce((select jsonb_agg(jsonb_build_object('attributo', r.attribute_key, 'valore', r.value,
                   'fonte', r.name, 'affidabilita', r.trust_tier, 'annata', r.vintage_year)
                 order by r.attribute_key, r.vintage_year)
               from (select a.attribute_key, a.value, s.name, s.trust_tier, v.vintage_year
                       from catalog.attribute_claims a
                       join catalog.sources s on s.id = a.source_id and s.authorization_status = 'authorized'
                       left join catalog.wine_vintages v on v.id = a.vintage_id
                      where a.status = 'accepted' and (a.wine_id = p_wine or v.wine_id = p_wine)
                        and (p_annata is null or a.vintage_id is null or a.vintage_id = p_annata)
                      order by a.attribute_key, v.vintage_year limit 20) r), '[]'::jsonb));
$$;

create or replace function public.vini_canonici_scheda_servizio(p_codice text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_wine uuid;
begin
  -- stessa visibilità della ricerca canonica (proiezione, pubblicazione, fonte autorizzata): niente scorciatoie
  select c.vino_id into v_wine from public.vini_canonici_cerca('', '', 1, left(coalesce(p_codice, ''), 40)) c
   where c.livello = 'identificativo' limit 1;
  if v_wine is null then
    return null;
  end if;
  return private.vino_canonico_documentazione(v_wine);
end;
$$;

-- La scheda pubblica fa UNA sola ricerca (un solo consumo del limite per utente) e riceve identità, dati documentati
-- e gli annunci attivi collegati. Gli annunci escono soltanto dalla vista pubblica, con le sue regole.
create function public.vini_canonici_scheda(p_codice text)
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
                        order by pl.prezzo_cents, pl.slug limit 12) x), '[]'::jsonb))
    || private.vino_canonico_documentazione(v.vino_id);
end;
$$;

-- Visibilità di un vino canonico, uguale alla condizione di `vini_canonici_cerca` (la griglia WI-020 ne prova
-- l'equivalenza caso per caso). Serve a chi parte da un vino già collegato e non sta cercando.
create function private.vino_canonico_visibile(p_wine uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select s.enabled from catalog.public_projection_settings s), false) and exists (
    select 1 from catalog.wines w
      join catalog.producers p0 on p0.id = w.producer_id
      join catalog.producers p on p.id = case when p0.status = 'merged' then catalog.producer_final(p0.id) else p0.id end
                              and p.status = 'active'
      left join catalog.sources s on s.id = w.source_id and s.authorization_status = 'authorized'
     where w.id = p_wine and w.status = 'active'
       and ((w.origin = 'promotion' and s.id is not null)
            or (w.origin = 'manual' and w.native_published_at is not null)));
$$;

-- Dal vino di un annuncio o di una bottiglia ai dati documentati, SOLO tramite un collegamento attivo, cioè
-- rivisto da un curatore. Nessun abbinamento per nome e nessuna copia del catalogo.
create function private.vino_collegato_documentazione(p_public_wine uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v record;
begin
  select t.wine_id, t.id as annata_id, t.vintage_year, w.name as nome, p.name as produttore
    into v
    from catalog.wine_links l
    join catalog.wine_vintages t on t.id = l.vintage_id
    join catalog.wines w on w.id = t.wine_id
    join catalog.producers p on p.id = w.producer_id
   where l.public_wine_id = p_public_wine and l.status = 'active';
  if v.wine_id is null or not private.vino_canonico_visibile(v.wine_id) then
    return null;
  end if;
  return jsonb_build_object('codice', v.wine_id, 'produttore', v.produttore, 'nome', v.nome, 'annata', v.vintage_year,
      'dati_documentati', private.vino_canonico_documentazione(v.wine_id, v.annata_id) -> 'dati_documentati');
end;
$$;

create function public.vino_scheda_collegata(p_wine_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'Autenticazione richiesta.' using errcode = '42501';
  end if;
  if not coalesce((select s.enabled from catalog.public_projection_settings s), false) then
    return null;
  end if;
  perform private.rate_limit_consume('scheda-collegata', 'user:' || v_uid::text, 60, 60);
  return private.vino_collegato_documentazione(p_wine_id);
end;
$$;

-- Percorso di servizio per il Sommelier, limitato per utente dal gate AI come la scheda per codice.
create function public.vino_scheda_collegata_servizio(p_wine_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select private.vino_collegato_documentazione(p_wine_id);
$$;

-- =============================================================================================
-- 2. Curatore: la provenienza di ricerca diventa leggibile a chi decide
-- =============================================================================================
create function public.catalogo_admin_provenienza(p_rivendicazioni bigint[])
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.catalog_admin_richiedi();
  if coalesce(cardinality(p_rivendicazioni), 0) > 100 then
    raise exception 'Troppe rivendicazioni richieste.' using errcode = '22023';
  end if;
  return coalesce((select jsonb_object_agg(g.claim_id, g.riferimenti) from (
    select r.claim_id, jsonb_agg(jsonb_build_object('riferimento', r.reference, 'acquisita', r.retrieved_at,
             'attendibilita', r.confidence, 'diritti', r.rights, 'inviata_da', r.submitted_by)
             order by r.created_at, r.reference) as riferimenti
      from (select p.*, row_number() over (partition by p.claim_id order by p.created_at, p.reference) as n
              from catalog.research_provenance p where p.claim_id = any (p_rivendicazioni)) r
     where r.n <= 20 group by r.claim_id) g), '{}'::jsonb);
end;
$$;

-- =============================================================================================
-- 3. Un task decaduto si chiude quando la decisione di dominio è già stata presa da una persona
-- =============================================================================================
-- Non si chiude un task da cui dipende ancora un lavoro aperto: annullarlo cancellerebbe anche quello.
create or replace function brain.close_obsolete_catalog_tasks(p_actor text)
returns integer language plpgsql volatile security definer set search_path = '' as $$
declare
  v record;
  v_n integer := 0;
begin
  if p_actor is null or length(btrim(p_actor)) = 0 then
    raise exception 'brain: serve un esecutore identificato' using errcode = '22023';
  end if;
  for v in
    select t.id, t.task_type from brain.tasks t
     where t.status in ('in_attesa', 'in_approvazione')
       and case t.task_type
             when 'catalogo.proposta' then not exists (select 1 from catalog.contributions c
               where c.id = (t.payload ->> 'contributo_id')::bigint and c.status = 'aperta')
             when 'ricerca.verifica' then not exists (select 1 from catalog.attribute_claims c
               where c.id = (t.payload ->> 'rivendicazione_id')::bigint and c.status = 'proposed')
             when 'autenticita.verifica' then not exists (select 1 from private.autenticita_richieste r
               where r.id = (t.payload ->> 'richiesta_id')::uuid and r.stato <> 'chiusa')
             else false end
       and not exists (select 1 from brain.task_dependencies d join brain.tasks f on f.id = d.task_id
             where d.depends_on = t.id and f.status in ('in_attesa', 'assegnato', 'in_approvazione'))
     order by t.id limit 500 for update of t skip locked
  loop
    perform brain.close_task_by_rule(v.id, case v.task_type
      when 'catalogo.proposta' then 'La proposta è già stata decisa o ritirata.'
      when 'ricerca.verifica' then 'La rivendicazione è già stata decisa.'
      else 'La richiesta è già stata chiusa.' end);
    v_n := v_n + 1;
  end loop;
  return v_n;
end;
$$;

-- =============================================================================================
-- 4. Authenticity: la pratica si lega a UNA foto privata, precisa e consensata
-- =============================================================================================
alter table private.autenticita_settings add column foto_enabled boolean not null default false;

create table private.autenticita_foto (
  id uuid primary key default gen_random_uuid(),
  richiesta_id uuid not null references private.autenticita_richieste(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  -- identità e versione dell'oggetto: una sostituzione o un nuovo caricamento sullo stesso percorso non coincidono
  percorso text not null check (length(percorso) between 1 and 300),
  oggetto uuid not null,
  versione text not null,
  byte integer not null check (byte between 1 and 5242880),
  mime text not null check (mime in ('image/jpeg', 'image/png', 'image/webp')),
  consenso_il timestamptz not null default clock_timestamp(),
  revocata_il timestamptz
);
create unique index autenticita_foto_una_valida on private.autenticita_foto (richiesta_id) where revocata_il is null;
create index autenticita_foto_owner_idx on private.autenticita_foto (owner_id);

create table private.autenticita_evidenze (
  id bigint generated always as identity primary key,
  foto_id uuid not null references private.autenticita_foto(id) on delete cascade,
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  motore text not null check (motore ~ '^[a-z0-9][a-z0-9_.:-]{0,59}$'),
  -- struttura chiusa: misure, motivi e segnali. Mai il testo grezzo dell'OCR, mai un verdetto di autenticità.
  esito jsonb not null check (jsonb_typeof(esito) = 'object' and octet_length(esito::text) <= 4000
    -- il coalesce non è ornamentale: senza, un esito privo della chiave darebbe NULL e supererebbe il vincolo
    and coalesce(esito ->> 'autenticita', '') = 'non_determinabile'),
  registrata_da text not null check (length(registrata_da) between 1 and 200),
  registrata_il timestamptz not null default clock_timestamp(),
  unique (foto_id, sha256, motore)
);

alter table private.autenticita_foto enable row level security;
alter table private.autenticita_evidenze enable row level security;
revoke all on private.autenticita_foto, private.autenticita_evidenze from public, anon, authenticated, service_role;

create function public.cellar_verifica_autenticita_foto_disponibile()
returns boolean language sql stable security definer set search_path = '' as $$
  select public.cellar_verifica_autenticita_disponibile()
     and coalesce((select s.foto_enabled from private.autenticita_settings s), false);
$$;

-- Il binding è valido finché l'oggetto è ancora quello consensato.
create function private.autenticita_foto_integra(p_foto private.autenticita_foto)
returns boolean language sql stable security definer set search_path = '' as $$
  select p_foto.revocata_il is null and exists (
    select 1 from storage.objects o
     where o.bucket_id = 'cantina' and o.name = p_foto.percorso
       and o.id = p_foto.oggetto and o.version is not distinct from p_foto.versione);
$$;

create function public.cellar_verifica_autenticita_foto_allega(p_richiesta uuid, p_percorso text, p_consenso boolean)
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
    if f.oggetto = o.id and f.versione = o.version then
      return 'gia_allegata';
    end if;
    raise exception 'Per questa pratica c''è già una fotografia: ritira il consenso per sostituirla.' using errcode = 'P0001';
  end if;
  perform private.rate_limit_consume('autenticita-foto', 'user:' || v_uid::text, 6, 86400);
  insert into private.autenticita_foto (richiesta_id, owner_id, percorso, oggetto, versione, byte, mime)
  values (p_richiesta, v_uid, p_percorso, o.id, o.version, (o.metadata ->> 'size')::integer, o.metadata ->> 'mimetype');
  return 'allegata';
end;
$$;

-- Il proprietario legge lo stato della propria pratica. La nota interna del revisore non è scritta per lui e non esce.
create function public.cellar_verifica_autenticita_mia(p_bottle_unit_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'Autenticazione richiesta.' using errcode = '42501';
  end if;
  return (select jsonb_build_object('id', r.id, 'stato', r.stato, 'aperta_il', r.created_at,
      'aggiornata_il', r.aggiornata_il, 'segnali', to_jsonb(r.anomalie),
      'foto', (select jsonb_build_object('consenso_il', f.consenso_il, 'integra', private.autenticita_foto_integra(f),
                  'analizzata', exists (select 1 from private.autenticita_evidenze e where e.foto_id = f.id))
                 from private.autenticita_foto f where f.richiesta_id = r.id and f.revocata_il is null))
    from private.autenticita_richieste r
   where r.bottle_unit_id = p_bottle_unit_id and r.owner_id = v_uid
   order by r.created_at desc limit 1);
end;
$$;

-- Ritiro: chiude la pratica, revoca il consenso sulla foto ed elimina le evidenze derivate. Non dipende
-- dall'interruttore né dalle sospensioni: ritirare un consenso deve essere sempre possibile.
create function public.cellar_verifica_autenticita_ritira(p_richiesta uuid)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_stato text;
  v_task uuid;
begin
  if v_uid is null then
    raise exception 'Autenticazione richiesta.' using errcode = '42501';
  end if;
  select r.stato into v_stato from private.autenticita_richieste r
   where r.id = p_richiesta and r.owner_id = v_uid for update;
  if v_stato is null then
    raise exception 'Pratica non disponibile.' using errcode = '42501';
  end if;
  delete from private.autenticita_evidenze e using private.autenticita_foto f
   where f.id = e.foto_id and f.richiesta_id = p_richiesta;
  update private.autenticita_foto set revocata_il = clock_timestamp()
   where richiesta_id = p_richiesta and revocata_il is null;
  if v_stato = 'chiusa' then
    return 'gia_chiusa';
  end if;
  update private.autenticita_richieste
     set stato = 'chiusa', decisa_da = 'proprietario', nota_admin = 'Ritirata dal proprietario.',
         aggiornata_il = clock_timestamp()
   where id = p_richiesta;
  -- il lavoro in corso decade: il lease dell'agente viene annullato insieme al task
  for v_task in
    select t.id from brain.tasks t
     where t.task_type = 'autenticita.verifica' and t.payload ->> 'richiesta_id' = p_richiesta::text
       and t.status in ('in_attesa', 'assegnato', 'in_approvazione')
     order by t.id for update
  loop
    perform brain.close_task_by_rule(v_task, 'La richiesta è stata ritirata.');
  end loop;
  perform brain.record_event('autenticita.ritiro', 'proprietario', null, null, 'richiesta', p_richiesta::text,
    '{}'::jsonb);
  return 'ritirata';
end;
$$;

-- Revisore: che cosa si può analizzare di una pratica. Solo con interruttore acceso, nessuna sospensione, pratica
-- aperta, consenso vivo e oggetto ancora identico. Nessun identificativo del proprietario.
create function public.azienda_admin_autenticita_foto(p_richiesta uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_actor text := private.catalog_admin_richiedi();
begin
  if not public.cellar_verifica_autenticita_foto_disponibile() then
    raise exception 'La verifica delle fotografie non è attiva.' using errcode = 'P0001';
  end if;
  return (select jsonb_build_object('foto_id', f.id, 'percorso', f.percorso, 'oggetto', f.oggetto,
      'versione', f.versione, 'byte', f.byte, 'mime', f.mime, 'revisore', v_actor,
      'dichiarato', jsonb_build_object('produttore', w.produttore, 'nome', w.nome, 'annata', w.annata),
      'annuncio', (select jsonb_build_object('produttore', pl.produttore, 'nome', pl.nome, 'annata', pl.annata)
                     from public.listings l join public.public_listings pl on pl.id = l.id
                    where l.bottle_unit_id = b.id limit 1))
    from private.autenticita_richieste r
    join private.autenticita_foto f on f.richiesta_id = r.id and f.revocata_il is null
    join public.bottle_units b on b.id = r.bottle_unit_id and b.deleted_at is null and b.ceduta_at is null
    join public.wines w on w.id = b.wine_id
   where r.id = p_richiesta and r.stato <> 'chiusa' and f.owner_id = b.owner_id
     and private.autenticita_foto_integra(f));
end;
$$;

-- Evidenze della fotografia: solo il server, dopo la decodifica. Il consenso e la versione si ricontrollano qui,
-- con la pratica bloccata, così un ritiro concorrente vince oppure cancella ciò che è appena stato scritto.
create function public.autenticita_evidenza_registra(p_foto uuid, p_sha256 text, p_byte integer, p_motore text,
  p_esito jsonb, p_revisore text)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare
  f private.autenticita_foto%rowtype;
  v_n integer;
begin
  if not public.cellar_verifica_autenticita_foto_disponibile() then
    raise exception 'La verifica delle fotografie non è attiva.' using errcode = 'P0001';
  end if;
  perform 1 from private.autenticita_richieste r
    join private.autenticita_foto x on x.richiesta_id = r.id
   where x.id = p_foto and r.stato <> 'chiusa' for update of r;
  if not found then
    return 'non_piu_valida';
  end if;
  select * into f from private.autenticita_foto x where x.id = p_foto for update;
  if not private.autenticita_foto_integra(f) or f.byte is distinct from p_byte then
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

-- La lista del revisore dice anche se c'è una foto e quali evidenze ha prodotto, finché il consenso è vivo.
create or replace function public.azienda_admin_autenticita(p_pagina integer default 1)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_page record;
begin
  perform private.catalog_admin_richiedi();
  select * into v_page from private.catalog_admin_pagina(p_pagina, 20);
  return coalesce((select jsonb_agg(to_jsonb(r)) from (
    select a.id, a.anomalie, a.stato, a.created_at as creata, a.aggiornata_il as aggiornata, a.nota_admin as nota,
           w.produttore, w.nome, w.annata,
           (select jsonb_build_object('consenso_il', f.consenso_il, 'integra', private.autenticita_foto_integra(f),
                     'evidenza', (select jsonb_build_object('sha256', e.sha256, 'motore', e.motore, 'esito', e.esito,
                                    'registrata_il', e.registrata_il)
                                    from private.autenticita_evidenze e where e.foto_id = f.id
                                   order by e.id desc limit 1))
              from private.autenticita_foto f where f.richiesta_id = a.id and f.revocata_il is null) as foto
      from private.autenticita_richieste a
      join public.bottle_units b on b.id = a.bottle_unit_id
      join public.wines w on w.id = b.wine_id
     order by (a.stato = 'chiusa'), a.created_at limit v_page.righe offset v_page.salto) r), '[]'::jsonb);
end;
$$;

-- =============================================================================================
-- 5. Sentinel: invarianti dei nuovi collegamenti. I 33 controlli esistenti restano intatti.
-- =============================================================================================
alter function brain.sentinel_checks() rename to sentinel_checks_wi019;

create function brain.sentinel_checks()
returns table (code text, source text, category text, severity text, titolo text, query text, azione text)
language sql immutable set search_path = '' as $funzione$
  select * from brain.sentinel_checks_wi019()
  union all
  select * from (values
    ('autenticita_evidenze_senza_consenso', 'private.autenticita_evidenze', 'sicurezza', 'P0',
     'Evidenze fotografiche conservate dopo la revoca del consenso',
     'select count(*) from private.autenticita_evidenze e join private.autenticita_foto f on f.id = e.foto_id where f.revocata_il is not null',
     'Fermare la verifica delle foto (autenticita_settings.foto_enabled) e accertare chi ha scritto le righe.'),
    ('autenticita_foto_non_integre', 'private.autenticita_foto', 'operativo', 'P2',
     'Foto consensate sostituite o rimosse con la pratica ancora aperta',
     'select count(*) from private.autenticita_foto f join private.autenticita_richieste r on r.id = f.richiesta_id where f.revocata_il is null and r.stato <> ''chiusa'' and not private.autenticita_foto_integra(f)',
     'La foto non è più quella consensata: chiedere al proprietario di ritirare e allegare di nuovo.'),
    ('verifiche_decise_ancora_aperte', 'brain.tasks', 'operativo', 'P2',
     'Task di ricerca o autenticità aperti da un giorno su una decisione già presa',
     'select count(*) from brain.tasks t where t.status in (''in_attesa'', ''in_approvazione'') and t.updated_at < now() - interval ''24 hours'' and ((t.task_type = ''ricerca.verifica'' and not exists (select 1 from catalog.attribute_claims c where c.id = (t.payload ->> ''rivendicazione_id'')::bigint and c.status = ''proposed'')) or (t.task_type = ''autenticita.verifica'' and not exists (select 1 from private.autenticita_richieste r where r.id = (t.payload ->> ''richiesta_id'')::uuid and r.stato <> ''chiusa'')))',
     'Verificare che il lavoro «lavoro_catalogo» sia acceso: chiude i task decaduti.')
  ) aggiunti(code, source, category, severity, titolo, query, azione);
$funzione$;
revoke all on function brain.sentinel_checks() from public, anon, authenticated, service_role;

-- =============================================================================================
-- 6. Privilegi
-- =============================================================================================
revoke all on function private.vino_canonico_documentazione(uuid, uuid), private.vino_canonico_visibile(uuid),
  private.vino_collegato_documentazione(uuid), private.autenticita_foto_integra(private.autenticita_foto),
  public.vini_canonici_scheda(text), public.vino_scheda_collegata(uuid), public.vino_scheda_collegata_servizio(uuid),
  public.catalogo_admin_provenienza(bigint[]), public.cellar_verifica_autenticita_foto_disponibile(),
  public.cellar_verifica_autenticita_foto_allega(uuid, text, boolean), public.cellar_verifica_autenticita_mia(uuid),
  public.cellar_verifica_autenticita_ritira(uuid), public.azienda_admin_autenticita_foto(uuid),
  public.autenticita_evidenza_registra(uuid, text, integer, text, jsonb, text)
  from public, anon, authenticated, service_role;
grant execute on function public.vini_canonici_scheda(text), public.vino_scheda_collegata(uuid),
  public.catalogo_admin_provenienza(bigint[]), public.cellar_verifica_autenticita_foto_disponibile(),
  public.cellar_verifica_autenticita_foto_allega(uuid, text, boolean), public.cellar_verifica_autenticita_mia(uuid),
  public.cellar_verifica_autenticita_ritira(uuid), public.azienda_admin_autenticita_foto(uuid) to authenticated;
grant execute on function public.vino_scheda_collegata_servizio(uuid),
  public.autenticita_evidenza_registra(uuid, text, integer, text, jsonb, text) to service_role;

commit;
