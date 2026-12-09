-- WI-EXECUTION-17 [A] — la COPERTURA di uno snapshot decide se l'assenza di un record vale come ritiro.
--
-- Difetto (riprodotto dalla griglia wi017a, RED): `catalog.finish_import_run` tratta ogni snapshot come lo stato COMPLETO della
-- fonte. Uno snapshot parziale (un paese, una query, una pagina, un'acquisizione interrotta) ritirava dalla fonte i record validi
-- che non conteneva; la soglia del 20 % non lo rende sicuro (un campione del 10 % della fonte ritira il 90 % senza saperlo).
--
-- Che cosa cambia: il riepilogo della corsa può dichiarare `coverage`:
--   (assente) | 'complete'   lo snapshot è lo stato completo della fonte: il comportamento di prima, IDENTICO (percorso LWIN);
--   'complete_scope'         completo per un AMBITO dichiarato (`scope.external_id_prefix`): ritira per assenza solo i record
--                            dell'ambito; il freno del 20 % si misura sull'ambito;
--   'partial' | 'incremental' | 'cumulative'
--                            NON ritira per assenza, in nessun caso (nemmeno con `allow_mass_removal`): l'assenza non è un
--                            documento. La completezza si dichiara solo quando l'acquisizione ne porta la prova (a monte).
-- In ogni modalità, `documented_removals` (array di identificativi) ritira esattamente gli identificativi che la FONTE ha
-- documentato come rimossi: mai per assenza. Un identificativo sconosciuto è contato, non inventato.
-- Un valore di copertura sconosciuto, un ambito mancante o vuoto, o `documented_removals` che non sia un array sono rifiutati
-- (22023). La copertura dichiarata entra nel riepilogo, quindi in `import_runs.counts`: si può verificare dopo.
--
-- Non cambia altro: il corpo è quello di `20261117120000` salvo il blocco «rimozione» (verificato dalle griglie 12zs/12zy). Non
-- è fra le 13 funzioni dell'impronta di promozione LWIN (`64e038526a78f44070a54498fd0ff607`): l'impronta non si muove.
-- ACL invariate (`create or replace` le conserva).

create or replace function catalog.finish_import_run(p_run_id uuid, p_expected_distinct bigint, p_summary jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
set search_path = ''
set enable_nestloop = off
as $$
declare
  v_source uuid;
  v_status text;
  v_snapshot uuid;
  v_expected_rows integer;
  v_seen bigint;
  v_active bigint;
  v_to_remove bigint;
  v_removed integer;
  v_new integer;
  v_changed integer;
  v_revived integer;
  v_links jsonb;
  v_terr jsonb;
  v_digest text;
  v_result jsonb;
  v_cov text;
  v_prefix text;
  v_doc jsonb := '[]'::jsonb;
  v_doc_unknown integer := 0;
  v_absence boolean;
begin
  select source_id, status, snapshot_id into v_source, v_status, v_snapshot from catalog.import_runs where id = p_run_id for update;
  if v_source is null or v_status <> 'running' then
    raise exception 'catalog: tentativo di import non in corso' using errcode = '55000';
  end if;

  if p_expected_distinct is null then
    raise exception 'catalog: conteggio atteso obbligatorio' using errcode = '22023';
  end if;
  -- copertura dichiarata: vocabolario chiuso, ambito e rimozioni documentate validati PRIMA di qualunque lavoro
  v_cov := coalesce(p_summary ->> 'coverage', 'complete');
  if v_cov not in ('complete', 'complete_scope', 'partial', 'incremental', 'cumulative') then
    raise exception 'catalog: copertura dello snapshot sconosciuta' using errcode = '22023';
  end if;
  if v_cov = 'complete_scope' then
    v_prefix := p_summary -> 'scope' ->> 'external_id_prefix';
    if v_prefix is null or v_prefix = '' or length(v_prefix) > 64 then
      raise exception 'catalog: copertura per ambito senza un prefisso di identificativo valido' using errcode = '22023';
    end if;
  end if;
  if p_summary ? 'documented_removals' then
    v_doc := p_summary -> 'documented_removals';
    if jsonb_typeof(v_doc) is distinct from 'array' or jsonb_array_length(v_doc) > 10000
       or exists (select 1 from jsonb_array_elements(v_doc) e where jsonb_typeof(e) is distinct from 'string') then
      raise exception 'catalog: rimozioni documentate non valide (serve un elenco di identificativi, al massimo 10000)' using errcode = '22023';
    end if;
  end if;
  -- l'assenza vale come ritiro SOLO con copertura completa (della fonte o di un ambito dichiarato)
  v_absence := v_cov in ('complete', 'complete_scope');

  select count(*) into v_seen from catalog.import_stage where run_id = p_run_id;
  if v_seen is distinct from p_expected_distinct then
    -- nessun "succeeded" se il file non è stato visto per intero
    raise exception 'catalog: import incompleto (visti %, attesi %)', v_seen, p_expected_distinct using errcode = '55000';
  end if;

  -- Se il numero di righe dello snapshot è noto, le righe lette dal caricatore devono coincidere:
  -- il conteggio dei distinti non basta (un file troncato darebbe lo stesso conteggio da entrambi i lati).
  select expected_rows into v_expected_rows from catalog.import_snapshots where id = v_snapshot;
  if v_expected_rows is not null and (p_summary ->> 'data_rows') is distinct from v_expected_rows::text then
    raise exception 'catalog: righe lette (%) diverse da quelle attese per lo snapshot (%)', p_summary ->> 'data_rows', v_expected_rows
      using errcode = '55000';
  end if;

  -- ogni record nuovo o modificato rispetto ad ADESSO deve avere il contenuto in staging
  if exists (
    select 1 from catalog.import_stage s
      left join catalog.source_records r on r.source_id = v_source and r.external_id = s.external_id
     where s.run_id = p_run_id and s.payload is null and (r.id is null or r.content_hash <> s.content_hash)
  ) then
    raise exception 'catalog: lo stato del catalogo è cambiato durante l''import (contenuto mancante in staging)' using errcode = '55000';
  end if;

  -- Un file molto più piccolo del catalogo non è un aggiornamento ma quasi certamente un file sbagliato:
  -- oltre il 20% di rimozioni serve un consenso esplicito (allow_mass_removal=true nel riepilogo).
  -- (il freno si misura sull'ambito dichiarato; con copertura non completa non c'è ritiro per assenza e quindi nessun freno)
  select count(*) into v_active from catalog.source_records r
   where r.source_id = v_source and r.removed_from_source_at is null
     and (v_prefix is null or left(r.external_id, length(v_prefix)) = v_prefix);
  -- il freno conta ogni ritiro che questa corsa produrrebbe: per assenza (solo con copertura completa) e per documentazione della fonte
  select count(*) into v_to_remove from catalog.source_records r
   where r.source_id = v_source and r.removed_from_source_at is null
     and ((v_absence and (v_prefix is null or left(r.external_id, length(v_prefix)) = v_prefix))
          or r.external_id in (select jsonb_array_elements_text(v_doc)))
     and not exists (select 1 from catalog.import_stage s where s.run_id = p_run_id and s.external_id = r.external_id);
  if v_to_remove * 5 > v_active and coalesce((p_summary ->> 'allow_mass_removal')::boolean, false) is not true then
    raise exception 'catalog: rimozione di massa (% su %): serve allow_mass_removal', v_to_remove, v_active using errcode = '55000';
  end if;

  -- identificativi documentati dalla fonte che non risultano attivi (inesistenti o già ritirati): contati, mai inventati
  select count(*) into v_doc_unknown from (select distinct e from jsonb_array_elements_text(v_doc) e) d
   where not exists (select 1 from catalog.source_records r where r.source_id = v_source and r.external_id = d.e and r.removed_from_source_at is null);

  -- Rimozione dalla fonte: solo marcatura; mai DELETE. Per ASSENZA solo con copertura completa (della fonte o dell'ambito);
  -- per DOCUMENTAZIONE della fonte in ogni modalità. Un record presente in questo snapshot non si ritira mai.
  with gone as (
    update catalog.source_records r
       set removed_from_source_at = now(), removed_in_run = p_run_id, updated_at = now()
     where r.source_id = v_source and r.removed_from_source_at is null
       and not exists (select 1 from catalog.import_stage s where s.run_id = p_run_id and s.external_id = r.external_id)
       and ((v_absence and (v_prefix is null or left(r.external_id, length(v_prefix)) = v_prefix))
            or r.external_id in (select jsonb_array_elements_text(v_doc)))
    returning r.id, r.content_hash, r.status, r.reference_external_id
  ),
  ev as (
    insert into catalog.source_record_events (source_record_id, run_id, event_type, old_hash, new_hash, old_status, new_status, old_reference, new_reference)
    select id, p_run_id, 'removed', content_hash, content_hash, status, status, reference_external_id, reference_external_id from gone
    returning 1
  )
  select count(*) into v_removed from ev;

  -- Nuovi, modificati, ricomparsi: i record invariati e presenti NON compaiono in nessuna di queste scritture.
  with cls as (
    select s.*, r.id as rid, r.content_hash as old_hash, r.status as old_status,
           r.reference_external_id as old_reference, r.payload as old_payload,
           r.removed_from_source_at as was_removed
      from catalog.import_stage s
      left join catalog.source_records r on r.source_id = v_source and r.external_id = s.external_id
     where s.run_id = p_run_id and (r.id is null or r.content_hash <> s.content_hash or r.removed_from_source_at is not null)
  ),
  ins as (
    insert into catalog.source_records (
      source_id, external_id, status, scope, reference_external_id, country, region, sub_region,
      payload, raw, content_hash, first_seen_run, changed_in_run)
    select v_source, external_id, status, scope, reference_external_id, country, region, sub_region,
           payload, raw, content_hash, p_run_id, p_run_id
      from cls where rid is null
    returning id
  ),
  upd as (
    update catalog.source_records r set
      status = cls.status, scope = cls.scope, reference_external_id = cls.reference_external_id,
      country = cls.country, region = cls.region, sub_region = cls.sub_region,
      payload = cls.payload, raw = cls.raw, content_hash = cls.content_hash,
      revision = r.revision + 1, changed_in_run = p_run_id,
      removed_from_source_at = null, removed_in_run = null, updated_at = now()
    from cls
    where r.id = cls.rid and cls.old_hash <> cls.content_hash
    returning r.id, cls.old_status, cls.status as new_status, cls.old_reference, cls.reference_external_id as new_reference,
              cls.old_hash, cls.content_hash as new_hash, cls.old_payload, cls.payload as new_payload, cls.was_removed
  ),
  revive as (
    update catalog.source_records r set removed_from_source_at = null, removed_in_run = null, updated_at = now()
    from cls
    where r.id = cls.rid and cls.old_hash = cls.content_hash and cls.was_removed is not null
    returning r.id, r.content_hash as h, r.status as st, r.reference_external_id as rf
  ),
  ev as (
    insert into catalog.source_record_events (
      source_record_id, run_id, event_type, old_hash, new_hash, old_status, new_status,
      old_reference, new_reference, changed_fields, previous_payload)
    select u.id, p_run_id,
           case when u.was_removed is not null then 'reappeared'
                when u.old_status is distinct from u.new_status then 'status_changed'
                when u.old_reference is distinct from u.new_reference then 'reference_changed'
                else 'updated' end,
           u.old_hash, u.new_hash, u.old_status, u.new_status, u.old_reference, u.new_reference,
           catalog.changed_keys(u.old_payload, u.new_payload), u.old_payload
      from upd u
    union all
    select t.id, p_run_id, 'reappeared', t.h, t.h, t.st, t.st, t.rf, t.rf, '{}'::text[], null
      from revive t
    returning 1
  )
  select (select count(*) from ins), (select count(*) from upd), (select count(*) from revive)
    into v_new, v_changed, v_revived;

  v_links := catalog.resolve_record_links(p_run_id);
  v_terr := catalog.sync_territories(p_run_id);

  v_digest := catalog.state_digest(v_source);

  delete from catalog.import_stage where run_id = p_run_id;
  perform set_config('catalog.finishing', p_run_id::text, true);

  v_result := (coalesce(p_summary, '{}'::jsonb) - 'documented_removals')
    || jsonb_build_object('coverage', v_cov, 'documented_removals_count', jsonb_array_length(v_doc), 'documented_removals_unknown', v_doc_unknown, 'records_seen', v_seen, 'new', v_new, 'updated', v_changed, 'reappeared', v_revived + 0,
                          'unchanged', v_seen - v_new - v_changed - v_revived,
                          'removed_from_source', v_removed, 'state_digest', v_digest,
                          'links', v_links, 'territories', v_terr);
  update catalog.import_runs
     set status = 'succeeded', finished_at = now(), heartbeat_at = now(), counts = v_result
   where id = p_run_id;
  return v_result;
end;
$$;
