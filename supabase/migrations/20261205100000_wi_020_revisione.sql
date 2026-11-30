-- WI-020 — correzioni della review indipendente sul delta (la 20261204100000 è già distribuita su un ramo ed è
-- congelata). R1 il consenso resta sempre raggiungibile; R2 il revisore non riceve percorsi; R3 la registrazione
-- ricontrolla la bottiglia; R4 un padre decaduto non blocca più il dipendente; T1 il ritiro ferma i lavori derivati;
-- T2 riferimenti mancanti o malformati; T5 forma chiusa delle evidenze; R8 produttore confluito.
-- Nessun interruttore viene acceso e nessun dato viene scritto.
begin;

-- R8: il vino collegato mostra il produttore finale, come la ricerca e la scheda.
create or replace function private.vino_collegato_documentazione(p_public_wine uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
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
  return jsonb_build_object('codice', v.wine_id, 'produttore', v.produttore, 'nome', v.nome, 'annata', v.vintage_year,
      'dati_documentati', private.vino_canonico_documentazione(v.wine_id, v.annata_id) -> 'dati_documentati');
end;
$$;

-- T5: la forma chiusa delle evidenze vale anche nel database.
alter table private.autenticita_evidenze add constraint autenticita_evidenze_chiavi_ammesse
  check (esito - array['autenticita', 'immagine', 'qualita', 'lettura', 'annuncio', 'segnali', 'mancanti',
    'revisione_specialistica'] = '{}'::jsonb);

-- R3: la foto è analizzabile solo se la bottiglia è ancora del richiedente e la foto è ancora una sua foto.
create function private.autenticita_foto_della_bottiglia(p_foto uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from private.autenticita_foto f
      join private.autenticita_richieste r on r.id = f.richiesta_id and r.stato <> 'chiusa'
      join public.bottle_units b on b.id = r.bottle_unit_id and b.owner_id = f.owner_id
       and b.deleted_at is null and b.ceduta_at is null and f.percorso = any (b.immagini)
     where f.id = p_foto and private.autenticita_foto_integra(f));
$$;

-- R2: il percorso (che comincia con l'identificativo del proprietario) lo legge solo il server, per una foto che un
-- revisore ha appena ottenuto con la propria sessione.
create function public.autenticita_foto_percorso(p_foto uuid)
returns text language sql stable security definer set search_path = '' as $$
  select f.percorso from private.autenticita_foto f
   where f.id = p_foto and public.cellar_verifica_autenticita_foto_disponibile()
     and private.autenticita_foto_della_bottiglia(f.id);
$$;

create or replace function public.azienda_admin_autenticita_foto(p_richiesta uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_actor text := private.catalog_admin_richiedi();
begin
  if not public.cellar_verifica_autenticita_foto_disponibile() then
    raise exception 'La verifica delle foto è spenta.' using errcode = 'P0001';
  end if;
  return (select jsonb_build_object('foto_id', f.id, 'oggetto', f.oggetto,
      'versione', f.versione, 'byte', f.byte, 'mime', f.mime, 'revisore', v_actor,
      'dichiarato', jsonb_build_object('produttore', w.produttore, 'nome', w.nome, 'annata', w.annata),
      'annuncio', (select jsonb_build_object('produttore', pl.produttore, 'nome', pl.nome, 'annata', pl.annata)
                     from public.listings l join public.public_listings pl on pl.id = l.id
                    where l.bottle_unit_id = b.id limit 1))
    from private.autenticita_richieste r
    join private.autenticita_foto f on f.richiesta_id = r.id and f.revocata_il is null
    join public.bottle_units b on b.id = r.bottle_unit_id
    join public.wines w on w.id = b.wine_id
   where r.id = p_richiesta and private.autenticita_foto_della_bottiglia(f.id));
end;
$$;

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
  if not private.autenticita_foto_della_bottiglia(f.id) or f.byte is distinct from p_byte then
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

-- R1: tutto ciò che il proprietario può ancora ritirare, in qualunque stato della pratica e qualunque sia lo stato
-- degli interruttori: pratiche aperte e pratiche chiuse con un consenso sulla foto ancora vivo.
create function public.cellar_verifica_autenticita_consensi()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'Autenticazione richiesta.' using errcode = '42501';
  end if;
  return coalesce((select jsonb_agg(to_jsonb(x) order by x.aperta_il desc, x.id) from (
    select r.id, r.stato, r.created_at as aperta_il, f.consenso_il as consenso_foto_il,
           w.produttore, w.nome, w.annata
      from private.autenticita_richieste r
      left join private.autenticita_foto f on f.richiesta_id = r.id and f.revocata_il is null
      join public.bottle_units b on b.id = r.bottle_unit_id
      join public.wines w on w.id = b.wine_id
     where r.owner_id = v_uid and (r.stato <> 'chiusa' or f.id is not null)
     order by r.created_at desc limit 50) x), '[]'::jsonb);
end;
$$;

-- T1 e nota del revisore: il ritiro annulla anche i lavori derivati dai task della pratica (non per «regola di
-- chiusura», che ne soddisferebbe le dipendenze) e non sovrascrive ciò che il revisore aveva già annotato.
create or replace function public.cellar_verifica_autenticita_ritira(p_richiesta uuid)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_stato text;
  v_task uuid;
  v_derivato uuid;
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
  -- i derivati si annullano per primi, anche se la pratica era già chiusa
  for v_derivato in
    with recursive derivati(id) as (
      select d.task_id from brain.task_dependencies d join brain.tasks t on t.id = d.depends_on
       where t.task_type = 'autenticita.verifica' and t.payload ->> 'richiesta_id' = p_richiesta::text
      union
      select d.task_id from brain.task_dependencies d join derivati x on x.id = d.depends_on)
    select t.id from brain.tasks t join derivati x on x.id = t.id
     where t.status in ('in_attesa', 'assegnato', 'in_approvazione', 'approvato') order by t.id for update of t
  loop
    update brain.tasks
       set status = 'annullato', decided_by = 'regola:consenso_ritirato', decided_at = clock_timestamp(),
           decision_note = 'La richiesta di origine è stata ritirata.', lease_agent = null, lease_token = null,
           lease_expires_at = null, lease_started_at = null, updated_at = now(), version = version + 1
     where id = v_derivato;
  end loop;
  if v_stato = 'chiusa' then
    return 'gia_chiusa';
  end if;
  update private.autenticita_richieste
     set stato = 'chiusa', decisa_da = 'proprietario', nota_admin = coalesce(nota_admin, 'Ritirata dal proprietario.'),
         aggiornata_il = clock_timestamp()
   where id = p_richiesta;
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

-- R4 e T2: come prima di WI-020, un padre decaduto si chiude per regola (la chiusura soddisfa le dipendenze e il
-- derivato diventa eseguibile). Un riferimento mancante o malformato non chiude nulla e non fa fallire il lavoro.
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
             when 'catalogo.proposta' then
               case when t.payload ->> 'contributo_id' ~ '^[0-9]{1,18}$' then not exists (select 1 from catalog.contributions c
                 where c.id = (t.payload ->> 'contributo_id')::bigint and c.status = 'aperta') else false end
             when 'ricerca.verifica' then
               case when t.payload ->> 'rivendicazione_id' ~ '^[0-9]{1,18}$' then not exists (select 1 from catalog.attribute_claims c
                 where c.id = (t.payload ->> 'rivendicazione_id')::bigint and c.status = 'proposed') else false end
             when 'autenticita.verifica' then
               case when t.payload ->> 'richiesta_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                 then not exists (select 1 from private.autenticita_richieste r
                   where r.id = (t.payload ->> 'richiesta_id')::uuid and r.stato <> 'chiusa') else false end
             else false end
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

-- T2 per Sentinel: stessa tolleranza ai riferimenti malformati.
create or replace function brain.sentinel_checks()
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
     'select count(*) from brain.tasks t where t.status in (''in_attesa'', ''in_approvazione'') and t.updated_at < now() - interval ''24 hours'' and case t.task_type when ''ricerca.verifica'' then case when t.payload ->> ''rivendicazione_id'' ~ ''^[0-9]{1,18}$'' then not exists (select 1 from catalog.attribute_claims c where c.id = (t.payload ->> ''rivendicazione_id'')::bigint and c.status = ''proposed'') else false end when ''autenticita.verifica'' then case when t.payload ->> ''richiesta_id'' ~ ''^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'' then not exists (select 1 from private.autenticita_richieste r where r.id = (t.payload ->> ''richiesta_id'')::uuid and r.stato <> ''chiusa'') else false end else false end',
     'Verificare che il lavoro «lavoro_catalogo» sia acceso: chiude i task decaduti.')
  ) aggiunti(code, source, category, severity, titolo, query, azione);
$funzione$;
revoke all on function brain.sentinel_checks() from public, anon, authenticated, service_role;

revoke all on function private.autenticita_foto_della_bottiglia(uuid), public.autenticita_foto_percorso(uuid),
  public.cellar_verifica_autenticita_consensi() from public, anon, authenticated, service_role;
grant execute on function public.autenticita_foto_percorso(uuid) to service_role;
grant execute on function public.cellar_verifica_autenticita_consensi() to authenticated;

commit;
