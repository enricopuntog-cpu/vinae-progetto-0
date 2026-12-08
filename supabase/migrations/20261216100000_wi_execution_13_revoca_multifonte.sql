-- WI-EXECUTION-13 — revoca di più fonti in sequenza e ammissibilità dell'evidenza alla lettura dei codici a barre.
--
-- Migration NUOVA e correttiva di `20261215120000` (E) e `20261215130000` (F): quelle restano congelate.
--
-- 1) `catalog.source_revoke`. Difetto dedotto dal codice e riprodotto (griglia wi012e, casi 38/40/42): il ritiro dalla
--    pubblicazione guardava solo le identità in cui la fonte revocata ADESSO aveva un identificativo `how = 'created'` e contava
--    gli identificativi attivi per `wine_id`. Due conseguenze:
--      * A crea, B collega: revocata A resta pubblicata (giusto); revocata B, il suo identificativo è `linked` e l'identità
--        non veniva più intercettata: restava pubblicata senza alcuna fonte valida.
--      * dopo una fusione autorizzata gli identificativi della fonte confluita restano sul vino confluito: contandoli per
--        `wine_id` l'identità vigente appariva senza sostegno e veniva ritirata troppo presto.
--    Regola ora: le identità candidate sono quelle VIGENTI (`wine_effective`) su cui la fonte revocata aveva un identificativo
--    attivo, di qualsiasi tipo; si ritira dalla pubblicazione una candidata NATIVA (origin 'manual'), attiva, pubblicata, che
--    sia nata da una fonte (ha un identificativo `created` sul proprio `wine_id`) e che non abbia più alcun identificativo di
--    RECORD attivo, di una fonte ancora autorizzata, su sé o sulle identità confluite in lei. Un vino creato a mano e
--    pubblicato per altra via (nessun `created`) non si ritira mai per effetto di una revoca. Non si cancella nulla, le
--    bottiglie degli utenti non si toccano, lo storico resta.
-- 2) `catalog.source_revocation_review` segue la stessa regola (identità vigente, fonti autorizzate, `created` diretto).
-- 3) `public.vini_per_codice`: un'associazione ancorata a un record di fonte non è un risultato se il record è stato ritirato
--    dalla fonte (`removed_from_source_at`), come l'anteprima di scrittura che lo rifiuta (`record_removed`). Se il record
--    ricompare nell'import successivo l'associazione, mai revocata, torna valida. Fonte revocata e associazione ritirata
--    restano escluse come prima.

-- ---------------------------------------------------------------------------------------------- 1) revoca della fonte
create or replace function catalog.source_revoke(p_source_code text, p_reason text, p_actor text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_actor text := catalog.require_actor(p_actor);
  v_source uuid;
  v_n integer;
  v_claims integer;
  v_unpub integer;
  v_cand uuid[];
  v_raw uuid[];
begin
  if p_reason is null or length(btrim(p_reason)) = 0 then
    raise exception 'catalog: serve la ragione della revoca' using errcode = '22023';
  end if;
  -- `for update` sulla riga della fonte: ogni `source_wine_resolve` e ogni `gtin_link` concorrente la tengono in condivisione,
  -- quindi o terminano prima (e i loro identificativi sono visti qui sotto) o partono dopo e trovano la fonte revocata.
  select id into v_source from catalog.sources where code = p_source_code for update;
  if v_source is null then
    raise exception 'catalog: fonte sconosciuta' using errcode = 'P0002';
  end if;
  -- Le identità toccate da questa revoca, lette PRIMA di revocare (dopo, gli identificativi non sarebbero più attivi). Contano
  -- solo gli identificativi di RECORD: perdere un GTIN non cambia il sostegno di un'identità. I vini sono bloccati `for update`
  -- in ordine di id (dopo la riga della fonte: stesso ordine di `source_wine_resolve` e `gtin_link`): un collegamento o una
  -- fusione concorrente o termina prima, e allora l'identità vigente e il sostegno sono riletti dopo il blocco (ogni istruzione
  -- vede i dati confermati), o attende la fine di questa transazione.
  select coalesce(array_agg(distinct e.wine_id), '{}'::uuid[]) into v_raw
    from catalog.external_identifiers e where e.source_id = v_source and e.status = 'active' and e.scheme = 'source_record';
  perform 1 from catalog.wines w where w.id = any (v_raw) order by w.id for update;
  select coalesce(array_agg(distinct catalog.wine_effective(x)), '{}'::uuid[]) into v_cand from unnest(v_raw) x;
  perform 1 from catalog.wines w where w.id = any (v_cand) order by w.id for update;
  update catalog.sources set authorization_status = 'revoked' where id = v_source;
  update catalog.source_ingest_rules set status = 'retired' where source_id = v_source and status in ('approved');
  -- 1) identificativi della fonte: revocati (la riga resta, con motivo e autore: gli eventi storici si conservano)
  update catalog.external_identifiers set status = 'revoked', revoked_at = now(), revoked_by = v_actor, revoke_reason = left(btrim(p_reason), 500)
   where source_id = v_source and status = 'active';
  get diagnostics v_n = row_count;
  -- 2) attributi dichiarati dalla fonte: superati, non più «verificati» (le identità sostenute da altre fonti non cambiano)
  update catalog.attribute_claims set status = 'superseded' where source_id = v_source and status in ('proposed', 'accepted');
  get diagnostics v_claims = row_count;
  -- 3) identità native nate da una fonte e rimaste senza alcun identificativo di record valido: ritirate dalla pubblicazione,
  --    non cancellate; restano nella rassegna di curatela (`source_revocation_review`). Il sostegno si conta sull'identità
  --    VIGENTE (segue le fusioni) e solo da fonti ancora autorizzate. Le bottiglie degli utenti non si toccano.
  with supported as (
    -- identità vigenti che hanno ancora un identificativo di RECORD attivo di una fonte autorizzata (una sola passata,
    -- nessuna scansione per vino); un GTIN di un'altra fonte non sostiene l'identità creata da una fonte
    select distinct catalog.wine_effective(a.wine_id) as wine_id
      from catalog.external_identifiers a
      join catalog.sources s on s.id = a.source_id and s.authorization_status = 'authorized'
     where a.status = 'active' and a.scheme = 'source_record')
  update catalog.wines w set native_published_at = null, native_published_by = null, updated_at = now()
   where w.id = any (v_cand) and w.origin = 'manual' and w.status = 'active' and w.native_published_at is not null
     -- nata da una fonte: un vino creato a mano e pubblicato per altra via non dipende da nessuna fonte
     and exists (select 1 from catalog.external_identifiers c where c.wine_id = w.id and c.how = 'created')
     and not exists (select 1 from supported sp where sp.wine_id = w.id);
  get diagnostics v_unpub = row_count;
  perform catalog.record_canonical_event('source_revoke', 'source', p_source_code, v_actor,
    jsonb_build_object('external_ids_revoked', v_n, 'claims_superseded', v_claims, 'native_unpublished', v_unpub));
  return jsonb_build_object('source', p_source_code, 'external_ids_revoked', v_n, 'claims_superseded', v_claims, 'native_unpublished', v_unpub);
end;
$$;

revoke all on function catalog.source_revoke(text, text, text) from public, anon, authenticated;
grant execute on function catalog.source_revoke(text, text, text) to catalog_curator;

-- ---------------------------------------------------------------------------------------------- 2) coda di riesame
/** Identità native nate da una fonte e rimaste senza identificativi di record validi, con almeno una fonte revocata alle spalle. */
create or replace view catalog.source_revocation_review with (security_invoker = on) as
with eff as (
  select e.source_id, e.scheme, e.status, catalog.wine_effective(e.wine_id) as wine_id from catalog.external_identifiers e)
select distinct w.id as wine_id, w.name, w.origin, w.lwin7, s.code as source_code
  from catalog.wines w
  join eff on eff.wine_id = w.id
  join catalog.sources s on s.id = eff.source_id and s.authorization_status = 'revoked'
 where w.status = 'active' and w.origin = 'manual'
   and exists (select 1 from catalog.external_identifiers c where c.wine_id = w.id and c.how = 'created')
   and not exists (select 1 from eff a join catalog.sources sa on sa.id = a.source_id and sa.authorization_status = 'authorized'
                    where a.wine_id = w.id and a.status = 'active' and a.scheme = 'source_record')
union all
-- Identità promosse da una fonte poi revocata: la revoca non le cancella né le ritira da sola (decide la curatela).
select w.id, w.name, w.origin, w.lwin7, s.code
  from catalog.wines w
  join catalog.sources s on s.id = w.source_id and s.authorization_status = 'revoked'
 where w.status = 'active' and w.origin = 'promotion';

revoke all on catalog.source_revocation_review from public, anon, authenticated;
grant select on catalog.source_revocation_review to catalog_curator;

-- ---------------------------------------------------------------------------------------------- 3) lettura dei codici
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
    -- l'evidenza deve essere ancora ammissibile: un'associazione ancorata a un record che la fonte ha ritirato non è un risultato
    left join catalog.source_records sr on sr.id = e.source_record_id
    -- l'identità vigente: segue le fusioni (un'identità fusa non resta un risultato a sé)
    join catalog.wines w on w.id = catalog.wine_effective(e.wine_id) and w.status = 'active'
    join catalog.producers p0 on p0.id = w.producer_id
    join catalog.producers p on p.id = case when p0.status = 'merged' then catalog.producer_final(p0.id) else p0.id end and p.status = 'active'
    left join catalog.sources ws on ws.id = w.source_id and ws.authorization_status = 'authorized'
    left join catalog.wine_vintages v on v.id = e.vintage_id
    left join catalog.wine_formats f on f.id = e.format_id
   where e.scheme = 'gtin' and e.value = v_key and e.status = 'active'
     and (e.source_record_id is null or sr.removed_from_source_at is null)
     -- stessa visibilità della ricerca canonica: promossa da una fonte ancora autorizzata, oppure nativa pubblicata
     and ((w.origin = 'promotion' and ws.id is not null) or (w.origin = 'manual' and w.native_published_at is not null))
   order by (e.evidence ->> 'verification' = 'verified') desc, p.name, w.name, v.vintage_year nulls first, f.volume_ml nulls first, e.id
   limit 20;
end;
$$;

comment on function public.vini_per_codice(text) is
  'WI-EXECUTION-12 F / 13. Proposte di identità per un GTIN (non una chiave univoca): solo associazioni attive di fonti autorizzate, con evidenza ancora ammissibile (record di fonte non ritirato), su identità visibili, a interruttore acceso. Nessuna riga per anon, service_role o codice non valido.';

revoke all on function public.vini_per_codice(text) from public, anon, service_role;
grant execute on function public.vini_per_codice(text) to authenticated;
