-- WI-DATA-03 - gradazione e sostegno corrente della fonte. CORREZIONE LOCALE, non una migration: non sta in
-- `supabase/migrations/` apposta (un merge la distribuirebbe in Production). Si applica al SOLO banco locale.
--
-- Difetto: una gradazione accettata restava leggibile anche dopo che il record di fonte aveva dichiarato un altro valore.
-- Regola: una gradazione nata da un record di fonte si mostra solo finche' quel record la dichiara ancora, per la stessa
-- annata e per lo stesso vino, e nessun altro record vivo della stessa fonte dichiara un valore diverso per la stessa
-- annata (per esempio un altro formato). La rivendicazione non si tocca: stato e storico restano, cambia solo la lettura.
-- Senza questa correzione `partner-gradazione.sql` non propone nulla.
--
-- GATE DI RILASCIO: prima che un dato di un produttore raggiunga Production questo contenuto va portato in una migration
-- con marca temporale nuova, con un mandato proprio (vedi docs/wine-intelligence/WI_DATA_03_CANALE_PRODUTTORI.md).
--
-- Uso:
--   docker cp tools/wine-catalog/partner-sostegno-gradazione.sql <contenitore-db>:/tmp/s.sql
--   docker exec <contenitore-db> psql -U postgres -d postgres -f /tmp/s.sql
\set ON_ERROR_STOP 1

begin;

do $banco$
begin
  if exists (select 1 from auth.users where email is null or email not like '%.test') then
    raise exception 'il database contiene utenti reali: non e'' un banco isolato, correzione rifiutata';
  end if;
end $banco$;

-- il contenuto di un record descrive questo vino: porta il nome canonico, oppure un nome che il curatore ha deciso essere lui
create or replace function catalog.source_record_names_wine(p_payload jsonb, p_wine uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  with nome as (select public.vini_normalizza((p_payload #>> '{producer,name}') || ' ' || (p_payload #>> '{wine,name}')) as k)
  select exists (select 1 from catalog.wines w join catalog.producers p on p.id = w.producer_id, nome
                  where w.id = catalog.wine_effective(p_wine) and public.vini_normalizza(p.name || ' ' || w.name) = nome.k)
      or exists (select 1 from catalog.contributions c, nome
                  where c.identity_key = nome.k and c.status in ('creata', 'collegata', 'gia_collegata')
                    and catalog.wine_effective(c.resolved_wine_id) = catalog.wine_effective(p_wine));
$$;

-- il record di fonte sostiene ORA questo valore per questa annata
create or replace function catalog.source_alcohol_record_supports(p_record bigint, p_vintage uuid, p_value numeric)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
      from catalog.source_records r
      join catalog.wine_vintages v on v.id = p_vintage
     where r.id = p_record and r.removed_from_source_at is null
       and catalog.record_declares_variant(r.payload, v.vintage_year, v.is_non_vintage, null)
       and case when jsonb_typeof(r.payload #> '{attributes,alcohol_pct}') = 'number'
                then (r.payload #>> '{attributes,alcohol_pct}')::numeric = p_value else false end
       -- il record descrive ancora QUESTO vino (un codice riga riusato per un altro non lo sostiene piu')
       and catalog.source_record_names_wine(r.payload, v.wine_id)
       -- nessun altro record vivo della stessa fonte dice altro per la stessa annata dello stesso VINO (anche con un altro nome)
       and not exists (select 1 from catalog.source_records o
                        where o.source_id = r.source_id and o.id <> r.id and o.removed_from_source_at is null
                          and catalog.record_declares_variant(o.payload, v.vintage_year, v.is_non_vintage, null)
                          and catalog.source_record_names_wine(o.payload, v.wine_id)
                          and case when jsonb_typeof(o.payload #> '{attributes,alcohol_pct}') = 'number'
                                   then (o.payload #>> '{attributes,alcohol_pct}')::numeric <> p_value else false end));
$$;

-- la rivendicazione accettata e' leggibile solo finche' il suo record la sostiene (stesso principio di `grape_claim_live`)
create or replace function catalog.source_alcohol_claim_live(p_claim bigint)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from catalog.attribute_claims a
                   join catalog.sources s on s.id = a.source_id and s.authorization_status = 'authorized'
                  where a.id = p_claim and a.status = 'accepted' and a.attribute_key = 'alcohol_pct'
                    and (a.source_record_id is null
                         or catalog.source_alcohol_record_supports(a.source_record_id, a.vintage_id, (a.value #>> '{}')::numeric)));
$$;

revoke all on function catalog.source_record_names_wine(jsonb, uuid), catalog.source_alcohol_record_supports(bigint, uuid, numeric),
                      catalog.source_alcohol_claim_live(bigint)
  from public, anon, authenticated, service_role, catalog_loader, catalog_curator;
grant execute on function catalog.source_alcohol_record_supports(bigint, uuid, numeric), catalog.source_alcohol_claim_live(bigint)
  to catalog_curator;

-- la porta dei dati documentati (scheda del vino, vino collegato): una sola condizione in piu', il resto del corpo invariato
do $porta$
declare
  v_def text := pg_get_functiondef('private.vino_canonico_documentazione(uuid,uuid)'::regprocedure);
  v_anchor constant text := 'where a.status = ''accepted'' and a.attribute_key not in (''vintage_documented'', ''format_documented'')';
begin
  if position('source_alcohol_claim_live' in v_def) > 0 then return; end if;
  if (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) <> 1 then
    raise exception 'la porta dei dati documentati non ha la forma attesa: correzione non applicata';
  end if;
  execute replace(v_def, v_anchor, v_anchor || ' and (a.attribute_key <> ''alcohol_pct'' or catalog.source_alcohol_claim_live(a.id))');
end $porta$;

commit;
