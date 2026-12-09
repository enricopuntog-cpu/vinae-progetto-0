-- WI-EXECUTION-18 [A] — ciclo delle REVISIONI delle proposte nate da una fonte, senza scritture sul canonico non decise dal curatore.
--
-- Difetti verificati sul banco isolato (griglia wi018a, RED prima di questa migrazione):
--   (1) una proposta si blocca bene quando il record di fonte cambia, ma non ne nasce mai una nuova per la revisione aggiornata: la
--       deduplicazione del generatore usa il riferimento STABILE del record (`src:<fonte>:<record>`).
--   (2) il riesame usava un limite senza cursore: oltre il limite le proposte non venivano viste.
--   (3) l'approvazione leggeva l'attualità del record senza prendere lock su fonte e record: un aggiornamento o una revoca concorrenti
--       potevano concludersi tra il controllo e la scrittura.
--   (4) «collega» o «crea» su un record già legato a un'altra identità finiva in una violazione di unicità incomprensibile.
--   (5) un record che porta soltanto attributi incrementali (denominazione, tipologia, formato) non produceva alcuna proposta; e
--       l'approvazione, senza annata dichiarata, avrebbe dovuto inventarla per salvare un formato.
--
-- Modello (tabelle esistenti + UN registro): identificativo stabile del record = (fonte, external_id); revisione = `source_records.revision`;
-- impronta = `content_hash`; proposta = `catalog.contributions`; evidenza = `source_proposal_evidence` (una per proposta: quale revisione
-- e quale impronta rappresenta, ora anche gli attributi documentati); NUOVO registro `source_proposal_revisions` (una riga per impronta
-- vista di un record: a quale proposta ha portato e con quale esito); decisione = stato della proposta; proposta successiva =
-- `superseded_by`; task = payload `contributo_id` del brain, chiuso dalla regola esistente quando la proposta non è più aperta.
--
-- Regole: una revisione IDENTICA non produce doppioni (registro); una revisione che non cambia ciò che si propone riallinea l'evidenza della
-- stessa proposta; una revisione che lo cambia fa nascere una nuova proposta e SUPERA le precedenti aperte (ritirate, storico conservato,
-- non più approvabili, task chiuso dalla regola); un dato già deciso (respinto compreso) non si ripropone finché l'impronta è la stessa;
-- una revisione ripristinata riapre la proposta ancora valida. Ordine dei lock, ovunque: fonte → record di fonte → proposta.
-- Attributi: viaggiano nell'evidenza e diventano rivendicazioni PROPOSTE (mai accettate) solo con la decisione del curatore; nessuna
-- annata o variante inventata. Un record ritirato o una fonte revocata declassano le rivendicazioni che ne dipendono.
--
-- Non cambia: le 13 funzioni dell'impronta di promozione LWIN, la proiezione (spenta), le regole di ingresso. Nessuna riga inserita da
-- questa migrazione tranne il riempimento del registro dalle evidenze esistenti e tre definizioni di attributo.

-- [1] evidenza: proposta successiva, attributi documentati, stato «superata» ---------------------------------------------------
alter table catalog.source_proposal_evidence
  add column if not exists superseded_by bigint references catalog.contributions (id),
  add column if not exists superseded_at timestamptz,
  add column if not exists attributes jsonb not null default '{}'::jsonb;
alter table catalog.source_proposal_evidence drop constraint if exists source_proposal_evidence_state_check;
alter table catalog.source_proposal_evidence add constraint source_proposal_evidence_state_check
  check (state in ('current', 'stale_changed', 'stale_retired', 'stale_source', 'superseded'));
alter table catalog.source_proposal_evidence drop constraint if exists source_proposal_evidence_attributes_check;
alter table catalog.source_proposal_evidence add constraint source_proposal_evidence_attributes_check
  check (jsonb_typeof(attributes) = 'object' and pg_column_size(attributes) <= 4096
         and attributes - array['designation', 'wine_type', 'format_ml', 'grapes'] = '{}'::jsonb);
create index if not exists source_proposal_evidence_superseded_idx on catalog.source_proposal_evidence (superseded_by) where superseded_by is not null;

-- [2] registro delle revisioni viste ------------------------------------------------------------------------------------------
create table if not exists catalog.source_proposal_revisions (
  source_record_id bigint not null references catalog.source_records (id),
  content_hash text not null check (length(content_hash) = 64),
  revision integer not null check (revision >= 1),
  contribution_id bigint references catalog.contributions (id),
  outcome text not null check (outcome in ('proposed', 'refreshed', 'merged', 'decided_same_identity', 'reopened')),
  created_at timestamptz not null default now(),
  primary key (source_record_id, content_hash)
);
create index if not exists source_proposal_revisions_contribution_idx on catalog.source_proposal_revisions (contribution_id) where contribution_id is not null;
alter table catalog.source_proposal_revisions enable row level security;
revoke all on catalog.source_proposal_revisions from public, anon, authenticated, service_role, catalog_loader, catalog_curator;
comment on table catalog.source_proposal_revisions is
  'WI-EXECUTION-18: ogni impronta vista di un record di fonte e la proposta cui ha portato. Una revisione già vista non si riconsidera.';

insert into catalog.source_proposal_revisions (source_record_id, content_hash, revision, contribution_id, outcome)
select e.source_record_id, e.content_hash, e.revision, e.contribution_id, 'proposed' from catalog.source_proposal_evidence e
on conflict do nothing;

-- [3] attributi dichiarati dalla fonte (rivendicazioni a livello di vino, con provenienza) -------------------------------------
insert into catalog.attribute_definitions (key, subject_type, value_type, description) values
  ('declared_designation', 'wine', 'text', 'Denominazione dichiarata da una fonte (non sostituisce quella canonica)'),
  ('declared_wine_type', 'wine', 'text', 'Tipologia dichiarata da una fonte'),
  ('declared_format_ml', 'wine', 'list', 'Formati (ml) dichiarati da una fonte per il vino, senza annata: non creano una variante'),
  ('vintage_documented', 'vintage', 'json', 'Conferma indipendente del curatore di un''annata (non dipende dalla fonte che l''ha proposta)'),
  ('format_documented', 'format', 'json', 'Conferma indipendente del curatore di un formato (non dipende dalla fonte che l''ha proposto)')
on conflict (key) do nothing;

-- [4] stato di attualità letto dal vivo (aggiunge «superata») --------------------------------------------------------------------
create or replace function catalog.source_proposal_current_state(p_contribution_id bigint)
returns text language sql stable security definer set search_path = '' as $$
  select case when s.authorization_status <> 'authorized' then 'stale_source'
              when r.removed_from_source_at is not null then 'stale_retired'
              when r.content_hash <> e.content_hash then case when e.superseded_by is not null then 'superseded' else 'stale_changed' end
              else 'current' end
    from catalog.source_proposal_evidence e
    join catalog.sources s on s.id = e.source_id
    join catalog.source_records r on r.id = e.source_record_id
   where e.contribution_id = p_contribution_id;
$$;

-- [5] lock dell'approvazione: fonte e record in condivisione, nell'ordine fonte → record (poi la proposta, in chi chiama) -----------
create or replace function catalog.source_proposal_lock_sources(p_contribution_id bigint)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare v_e record;
begin
  select e.source_id, e.source_record_id into v_e from catalog.source_proposal_evidence e where e.contribution_id = p_contribution_id;
  if not found then return; end if;
  perform 1 from catalog.sources s where s.id = v_e.source_id for share;
  perform 1 from catalog.source_records r where r.id = v_e.source_record_id for share;
end;
$$;

-- il record della proposta è già legato a un'altra identità? Messaggio chiaro, nessun aggiramento del vincolo di unicità
create or replace function catalog.source_proposal_binding_check(p_contribution_id bigint, p_wine_id uuid)
returns void language plpgsql stable security definer set search_path = '' as $$
declare v_bound record;
begin
  select i.wine_id, w.name, w.status into v_bound
    from catalog.source_proposal_evidence e
    join catalog.external_identifiers i on i.source_id = e.source_id and i.scheme = 'source_record' and i.value = e.external_id and i.status = 'active'
    join catalog.wines w on w.id = i.wine_id
   where e.contribution_id = p_contribution_id;
  -- il confronto è fra identità EFFETTIVE: un vino poi fuso nel vino scelto è la stessa identità
  if found and (p_wine_id is null or catalog.wine_effective(v_bound.wine_id) <> catalog.wine_effective(p_wine_id)) then
    raise exception 'catalog: il record di fonte è già collegato a un''altra identità canonica (%, %): non si crea né si collega altrove; si decide su quella identità',
      v_bound.name, v_bound.status using errcode = '55000';
  end if;
end;
$$;

-- [6] supera le proposte aperte dello stesso record con un'impronta diversa --------------------------------------------------------
create or replace function catalog.source_proposal_supersede_others(p_record_id bigint, p_keep bigint, p_revision integer)
returns integer language plpgsql volatile security definer set search_path = '' as $$
declare
  v_row record;
  v_alt record;
  v_n integer := 0;
begin
  for v_row in
    select e.contribution_id from catalog.source_proposal_evidence e
      join catalog.contributions c on c.id = e.contribution_id
     where e.source_record_id = p_record_id and e.contribution_id <> p_keep and e.superseded_by is null and c.status = 'aperta'
       -- una proposta cui hanno partecipato anche utenti non è solo della fonte: non si ritira in silenzio
       and not exists (select 1 from catalog.contribution_submissions s
                        where s.contribution_id = c.id and (s.source_ref is null or s.source_ref not like 'src:%'))
     order by e.contribution_id
  loop
    perform 1 from catalog.contributions c where c.id = v_row.contribution_id for update;
    -- una proposta CONDIVISA con un altro record vivo di una fonte autorizzata (stessa identità, altra fonte) non si ritira: quel record
    -- la dichiara ancora. L'evidenza passa a quel record (stato corrente, nessun attributo: erano quelli del record che è cambiato)
    select r2.id, r2.source_id, r2.external_id, r2.revision, r2.content_hash into v_alt
      from catalog.contribution_submissions u
      cross join lateral (select regexp_replace(u.source_ref, '#[0-9a-f]{16}$', '') as ref) x
      join catalog.sources s2 on s2.code = split_part(x.ref, ':', 2) and s2.authorization_status = 'authorized'
      join catalog.source_records r2 on r2.source_id = s2.id and r2.external_id = substr(x.ref, length('src:' || s2.code || ':') + 1)
                                    and r2.removed_from_source_at is null and r2.id <> p_record_id
     where u.contribution_id = v_row.contribution_id and u.source_ref like 'src:%'
     order by r2.id limit 1;
    if found then
      update catalog.source_proposal_evidence
         set source_id = v_alt.source_id, external_id = v_alt.external_id, source_record_id = v_alt.id, revision = v_alt.revision,
             content_hash = v_alt.content_hash, state = 'current', state_at = now(), attributes = '{}'::jsonb,
             superseded_by = null, superseded_at = null
       where contribution_id = v_row.contribution_id;
      continue;
    end if;
    update catalog.contributions c
       set status = 'ritirata', review_note = left('Superata dalla revisione ' || p_revision || ' del record di fonte (proposta ' || p_keep || ').', 1000)
     where c.id = v_row.contribution_id and c.status = 'aperta';
    if found then
      update catalog.source_proposal_evidence set superseded_by = p_keep, superseded_at = now(), state = 'superseded', state_at = now()
       where contribution_id = v_row.contribution_id;
      v_n := v_n + 1;
    end if;
  end loop;
  return v_n;
end;
$$;

-- [7] attributi nuovi rispetto al canonico (una proposta di arricchimento serve solo se c'è qualcosa di nuovo) ------------------------
create or replace function catalog.source_enrichment_gap(p_wine_id uuid, p_attrs jsonb)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_w catalog.wines%rowtype;
  v_out jsonb := '{}'::jsonb;
  v_ml integer;
begin
  select * into v_w from catalog.wines where id = catalog.wine_effective(p_wine_id);
  if not found then return p_attrs; end if;
  -- denominazione e tipologia si propongono solo dove il canonico è VUOTO: i vocabolari di fonte e canonico non coincidono
  -- ('Red' / 'Still') e una differenza di parole non è un'informazione nuova
  if p_attrs ? 'designation' and public.vini_normalizza(coalesce(v_w.designation, '')) = '' then
    v_out := v_out || jsonb_build_object('designation', p_attrs -> 'designation');
  end if;
  if p_attrs ? 'wine_type' and public.vini_normalizza(coalesce(v_w.wine_type, '')) = '' then
    v_out := v_out || jsonb_build_object('wine_type', p_attrs -> 'wine_type');
  end if;
  if p_attrs ? 'format_ml' then
    v_ml := (p_attrs ->> 'format_ml')::integer;
    if not exists (select 1 from catalog.wine_vintages a join catalog.wine_formats f on f.vintage_id = a.id
                    where a.wine_id = v_w.id and f.volume_ml = v_ml)
       and not exists (select 1 from catalog.attribute_claims c where c.wine_id = v_w.id and c.attribute_key = 'declared_format_ml'
                        and c.status in ('proposed', 'accepted') and c.value @> to_jsonb(v_ml)) then
      v_out := v_out || jsonb_build_object('format_ml', p_attrs -> 'format_ml');
    end if;
  end if;
  if p_attrs ? 'grapes' and not exists (select 1 from catalog.attribute_claims c where c.wine_id = v_w.id and c.attribute_key = 'grapes'
                                         and c.status in ('proposed', 'accepted') and c.value = p_attrs -> 'grapes') then
    v_out := v_out || jsonb_build_object('grapes', p_attrs -> 'grapes');
  end if;
  return v_out;
end;
$$;

-- [7b] SOSTEGNO delle varianti (annate e formati) ----------------------------------------------------------------------------------
-- Nessun registro nuovo: il sostegno di una fonte è l'evidenza che esiste già. Quando il curatore approva una proposta di fonte, la
-- proposta porta `resolved_vintage_id` / `resolved_format_id`, l'evidenza della fonte (`source_proposal_evidence`) e le sottomissioni di ogni
-- altra fonte che ha proposto la stessa identità: è questo il legame tra la variante e ciò che la sostiene. La conferma INDIPENDENTE del curatore (variante già sua prima della fonte, o confermata di
-- persona dopo) è un'unica rivendicazione accettata «vintage_documented» / «format_documented» della fonte VINEA-CURATORE (l'indice
-- `attribute_claims_one_accepted` ne ammette una per soggetto: le evidenze di più fonti stanno nelle proposte, non qui).
-- Regola di presentazione, letta dal vivo (nessun lavoro in blocco, nessuna finestra in cui una fonte ritirata sostiene ancora):
--   · variante senza alcuna proposta di fonte alle spalle (creata dal curatore o da LWIN)  → indipendente, sempre presentata;
--   · confermata dal curatore                                                                → presentata;
--   · sostenuta da almeno una proposta approvata il cui record è vivo e la cui fonte è autorizzata → presentata;
--   · altrimenti (tutte le evidenze di fonte ritirate o revocate)                            → NON presentata come verificata.
-- La riga resta (identità, bottiglie, collegamenti e rivendicazioni non si toccano) e riappare se il record torna o un'altra evidenza la sostiene.
-- Il sostegno di una proposta, letto dal vivo: l'evidenza della fonte che l'ha generata E le sottomissioni di ogni altra fonte che ha proposto
-- la stessa identità (le proposte con la stessa impronta d'identità sono CONDIVISE fra le fonti: ognuna lascia una riga in
-- `contribution_submissions` con `source_ref = 'src:<fonte>:<record>'`, eventualmente seguito da '#<impronta>'). Vale se la fonte è ancora
-- autorizzata e il record non è stato ritirato.
create or replace function catalog.contribution_source_support(p_contribution bigint)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from catalog.source_proposal_evidence e
                   join catalog.sources s on s.id = e.source_id and s.authorization_status = 'authorized'
                   join catalog.source_records r on r.id = e.source_record_id and r.removed_from_source_at is null
                  where e.contribution_id = p_contribution)
      or exists (select 1 from catalog.contribution_submissions u
                   cross join lateral (select regexp_replace(u.source_ref, '#[0-9a-f]{16}$', '') as ref) x
                   join catalog.sources s on s.code = split_part(x.ref, ':', 2) and s.authorization_status = 'authorized'
                   join catalog.source_records r on r.source_id = s.id and r.external_id = substr(x.ref, length('src:' || s.code || ':') + 1)
                                                and r.removed_from_source_at is null
                  where u.contribution_id = p_contribution and u.source_ref like 'src:%');
$$;

create or replace function catalog.variant_documented(p_vintage uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from catalog.attribute_claims c where c.vintage_id = p_vintage and c.attribute_key = 'vintage_documented' and c.status = 'accepted')
      or not exists (select 1 from catalog.contributions k join catalog.source_proposal_evidence e on e.contribution_id = k.id
                      where k.resolved_vintage_id = p_vintage and k.status in ('creata', 'collegata'))
      or exists (select 1 from catalog.contributions k join catalog.source_proposal_evidence e on e.contribution_id = k.id
                  where k.resolved_vintage_id = p_vintage and k.status in ('creata', 'collegata') and catalog.contribution_source_support(k.id));
$$;

create or replace function catalog.format_documented(p_format uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from catalog.attribute_claims c where c.format_id = p_format and c.attribute_key = 'format_documented' and c.status = 'accepted')
      or not exists (select 1 from catalog.contributions k join catalog.source_proposal_evidence e on e.contribution_id = k.id
                      where k.resolved_format_id = p_format and k.status in ('creata', 'collegata'))
      or exists (select 1 from catalog.contributions k join catalog.source_proposal_evidence e on e.contribution_id = k.id
                  where k.resolved_format_id = p_format and k.status in ('creata', 'collegata') and catalog.contribution_source_support(k.id));
$$;

-- la variante è già sostenuta da una proposta di fonte approvata? (per decidere se serve la conferma indipendente)
create or replace function catalog.variant_source_backed(p_kind text, p_subject uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from catalog.contributions k join catalog.source_proposal_evidence e on e.contribution_id = k.id
                  where k.status in ('creata', 'collegata')
                    and (case p_kind when 'vintage' then k.resolved_vintage_id else k.resolved_format_id end) = p_subject);
$$;

-- la conferma indipendente del curatore: un'unica rivendicazione accettata per soggetto (nasce proposta, come impone la guardia); idempotente
create or replace function catalog.variant_curator_confirm(p_kind text, p_subject uuid, p_value jsonb, p_note text, p_actor text)
returns boolean language plpgsql volatile security definer set search_path = '' as $$
declare
  v_key text := p_kind || '_documented';
  v_cur uuid := (select id from catalog.sources where code = 'VINEA-CURATORE' and authorization_status = 'authorized');
  v_id bigint;
begin
  if p_subject is null or v_cur is null then return false; end if;
  if exists (select 1 from catalog.attribute_claims c
              where c.attribute_key = v_key and c.status = 'accepted' and coalesce(c.vintage_id, c.format_id) = p_subject) then
    return false;
  end if;
  insert into catalog.attribute_claims (attribute_key, vintage_id, format_id, value, source_id, evidence_note)
  values (v_key, case p_kind when 'vintage' then p_subject end, case p_kind when 'format' then p_subject end, p_value, v_cur,
          left(coalesce(nullif(btrim(p_note), ''), 'Confermata dal curatore'), 1000))
  returning id into v_id;
  update catalog.attribute_claims set status = 'accepted', reviewed_by = p_actor, reviewed_at = now() where id = v_id;
  perform catalog.record_canonical_event('variant_confirmed', 'attribute_claim', v_id::text, p_actor,
    jsonb_build_object('kind', p_kind, 'subject', p_subject));
  return true;
end;
$$;

-- una variante PREESISTENTE e indipendente (senza proposte di fonte alle spalle) non perde il suo sostegno quando se ne aggiunge uno di
-- fonte: prima della decisione del curatore le si registra la conferma indipendente
create or replace function catalog.variant_evidence_register(p_contribution_id bigint, p_vintage uuid, p_format uuid,
                                                             p_vintage_prior boolean, p_format_prior boolean, p_actor text)
returns integer language plpgsql volatile security definer set search_path = '' as $$
declare
  v_n integer := 0;
  v_year integer; v_nv boolean; v_ml integer;
begin
  if not exists (select 1 from catalog.source_proposal_evidence e where e.contribution_id = p_contribution_id) then
    return 0;   -- proposta di utenti, senza fonte: la variante resta quella del curatore
  end if;
  if p_vintage is not null and p_vintage_prior and not catalog.variant_source_backed('vintage', p_vintage) then
    select a.vintage_year, a.is_non_vintage into v_year, v_nv from catalog.wine_vintages a where a.id = p_vintage;
    if catalog.variant_curator_confirm('vintage', p_vintage, jsonb_build_object('year', v_year, 'non_vintage', v_nv),
                                       'Annata già registrata dal curatore, indipendente dalla fonte', p_actor) then v_n := v_n + 1; end if;
  end if;
  if p_format is not null and p_format_prior and not catalog.variant_source_backed('format', p_format) then
    select f.volume_ml into v_ml from catalog.wine_formats f where f.id = p_format;
    if catalog.variant_curator_confirm('format', p_format, jsonb_build_object('volume_ml', v_ml),
                                       'Formato già registrato dal curatore, indipendente dalla fonte', p_actor) then v_n := v_n + 1; end if;
  end if;
  return v_n;
end;
$$;

-- annata e formato per il curatore: stesso contratto di prima (idempotente); se la variante esiste già ed è sostenuta da una fonte, la
-- conferma DIRETTA del curatore ne è un sostegno indipendente. Dalla decisione su una proposta si passa p_independent = false.
drop function if exists private.catalog_admin_annata(uuid, integer, boolean, text, text);
create or replace function private.catalog_admin_annata(p_wine uuid, p_year integer, p_non_vintage boolean, p_note text, p_actor text, p_independent boolean default true)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if p_year is null and not coalesce(p_non_vintage, false) then
    return null;
  end if;
  select a.id into v_id from catalog.wine_vintages a
   where a.wine_id = p_wine and ((p_year is not null and a.vintage_year = p_year)
                                 or (coalesce(p_non_vintage, false) and a.is_non_vintage));
  if v_id is null then
    v_id := catalog.add_wine_vintage(p_wine, p_year, coalesce(p_non_vintage, false), null, null, null, p_note, p_actor);
  elsif p_independent and catalog.variant_source_backed('vintage', v_id) then
    perform catalog.variant_curator_confirm('vintage', v_id, jsonb_build_object('year', p_year, 'non_vintage', coalesce(p_non_vintage, false)), p_note, p_actor);
  end if;
  return v_id;
end;
$$;
drop function if exists private.catalog_admin_formato(uuid, integer, text, text);
create or replace function private.catalog_admin_formato(p_vintage uuid, p_ml integer, p_note text, p_actor text, p_independent boolean default true)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if p_vintage is null or p_ml is null then
    return null;
  end if;
  select f.id into v_id from catalog.wine_formats f where f.vintage_id = p_vintage and f.volume_ml = p_ml and f.units_per_pack = 1;
  if v_id is null then
    v_id := catalog.add_wine_format(p_vintage, p_ml, 1, null, null, null, null, p_note, p_actor);
  elsif p_independent and catalog.variant_source_backed('format', v_id) then
    perform catalog.variant_curator_confirm('format', v_id, jsonb_build_object('volume_ml', p_ml), p_note, p_actor);
  end if;
  return v_id;
end;
$$;

-- rivendicazioni PROPOSTE (mai accettate) dagli attributi dell'evidenza, alla decisione del curatore ---------------------------------
create or replace function catalog.source_proposal_claims_register(p_contribution_id bigint, p_wine_id uuid, p_actor text)
returns integer language plpgsql volatile security definer set search_path = '' as $$
declare
  v_e catalog.source_proposal_evidence%rowtype;
  v_n integer := 0;
  v_m record;
  v_val jsonb;
begin
  select * into v_e from catalog.source_proposal_evidence where contribution_id = p_contribution_id;
  if not found or v_e.attributes = '{}'::jsonb then return 0; end if;
  for v_m in select * from (values ('designation', 'declared_designation'), ('wine_type', 'declared_wine_type'),
                                   ('format_ml', 'declared_format_ml'), ('grapes', 'grapes')) t(k, attr) where v_e.attributes ? t.k
  loop
    v_val := v_e.attributes -> v_m.k;
    -- il formato è una LISTA di volumi: un solo valore dichiarato diventa una lista di uno
    if v_m.k = 'format_ml' then v_val := jsonb_build_array(v_val); end if;
    if not exists (select 1 from catalog.attribute_claims c where c.wine_id = p_wine_id and c.attribute_key = v_m.attr
                    and c.status in ('proposed', 'accepted') and c.value = v_val and c.source_record_id = v_e.source_record_id) then
      insert into catalog.attribute_claims (attribute_key, wine_id, value, source_id, source_record_id, evidence_note)
      values (v_m.attr, p_wine_id, v_val, v_e.source_id, v_e.source_record_id,
              'Dichiarato dal record di fonte ' || v_e.external_id || ' (revisione ' || v_e.revision || ', proposta ' || p_contribution_id || ')');
      v_n := v_n + 1;
    end if;
  end loop;
  return v_n;
end;
$$;

-- [8] riesame con CURSORE; declassa le rivendicazioni il cui record è ritirato o la cui fonte non è più autorizzata -------------------
drop function if exists catalog.source_proposals_reexamine(text, integer, text);
create or replace function catalog.source_proposals_reexamine(p_source_code text, p_limit integer default 200, p_actor text default null, p_after bigint default 0)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor text := catalog.require_actor(p_actor);
  v_source uuid;
  v_limit integer := least(greatest(coalesce(p_limit, 200), 1), 1000);
  v_after bigint := greatest(coalesce(p_after, 0), 0);
  v_row record;
  v_new text;
  v_counts jsonb := '{"current":0,"stale_changed":0,"stale_retired":0,"stale_source":0}'::jsonb;
  v_changed integer := 0;
  v_seen integer := 0;
  v_last bigint := v_after;
  v_more boolean := false;
  v_ids jsonb := '[]'::jsonb;
  v_claims integer := 0;
begin
  select id into v_source from catalog.sources where code = p_source_code;
  if v_source is null then
    raise exception 'catalog: fonte sconosciuta' using errcode = 'P0002';
  end if;
  for v_row in
    select e.contribution_id, e.state
      from catalog.source_proposal_evidence e join catalog.contributions c on c.id = e.contribution_id
     where e.source_id = v_source and c.status = 'aperta' and e.contribution_id > v_after
     order by e.contribution_id limit v_limit + 1
  loop
    if v_seen >= v_limit then
      v_more := true;
      exit;
    end if;
    v_seen := v_seen + 1;
    v_last := v_row.contribution_id;
    v_new := catalog.source_proposal_current_state(v_row.contribution_id);
    if v_new = 'superseded' then v_new := 'stale_changed'; end if;
    v_counts := jsonb_set(v_counts, array[v_new], to_jsonb((v_counts ->> v_new)::integer + 1));
    if v_new is distinct from v_row.state then
      update catalog.source_proposal_evidence set state = v_new, state_at = now() where contribution_id = v_row.contribution_id;
      v_changed := v_changed + 1;
    end if;
    if v_new <> 'current' and jsonb_array_length(v_ids) < 100 then
      v_ids := v_ids || jsonb_build_object('contribution_id', v_row.contribution_id, 'state', v_new);
    end if;
  end loop;
  -- ultima pagina: le rivendicazioni senza più sostegno valido (record ritirato) sono declassate; sono poche e legate a record
  if not v_more then
    update catalog.attribute_claims c set status = 'superseded'
     where c.source_id = v_source and c.status in ('proposed', 'accepted') and c.source_record_id is not null
       and exists (select 1 from catalog.source_records r where r.id = c.source_record_id and r.removed_from_source_at is not null);
    get diagnostics v_claims = row_count;
  end if;
  perform catalog.record_canonical_event('source_proposals_reexamine', 'source', p_source_code, v_actor,
    jsonb_build_object('counts', v_counts, 'changed', v_changed, 'after', v_after, 'claims_superseded', v_claims));
  return jsonb_build_object('source', p_source_code, 'counts', v_counts, 'changed', v_changed, 'to_reexamine', v_ids,
                            'claims_superseded', v_claims, 'next_after', case when v_more then v_last end);
end;
$$;

-- [9] generatore: stessa procedura, con registro delle revisioni, nuova proposta per la revisione nuova, attributi incrementali --------
create or replace function catalog.source_proposals_generate(p_source_code text, p_limit integer, p_after bigint, p_actor text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor text := catalog.require_actor(p_actor);
  v_source catalog.sources%rowtype;
  v_limit integer := least(greatest(coalesce(p_limit, 100), 1), 1000);
  v_after bigint := greatest(coalesce(p_after, 0), 0);
  v_row record;
  v_rec record;
  v_m jsonb;
  v_class text;
  v_proposal_class text;
  v_legacy text;
  v_ref text;
  v_data jsonb;
  v_attrs jsonb;
  v_contribution record;
  v_classes jsonb := '{}'::jsonb;
  v_considered integer := 0;
  v_created integer := 0;
  v_existing integer := 0;
  v_refreshed integer := 0;
  v_reopened integer := 0;
  v_superseded integer := 0;
  v_rejected integer := 0;
  v_no_name integer := 0;
  v_busy integer := 0;
  v_enrich_nothing integer := 0;
  v_rejected_codes jsonb := '{}'::jsonb;
  v_state text;
  v_last bigint := v_after;
  v_more boolean := false;
  v_p jsonb;
  v_explicit boolean;
  v_has_vintage boolean;
  v_led catalog.source_proposal_revisions%rowtype;
  v_c catalog.contributions%rowtype;
  v_ev catalog.source_proposal_evidence%rowtype;
begin
  -- la riga della fonte in condivisione: una revoca concorrente o precede (e si vede qui) o segue
  select * into v_source from catalog.sources where code = p_source_code for share;
  if not found then
    raise exception 'catalog: fonte sconosciuta' using errcode = 'P0002';
  end if;
  if v_source.authorization_status <> 'authorized' then
    raise exception 'catalog: fonte non autorizzata' using errcode = '42501';
  end if;
  if not exists (select 1 from catalog.source_ingest_rules r where r.source_id = v_source.id and r.status = 'approved') then
    raise exception 'catalog: nessuna regola di ingresso approvata per la fonte' using errcode = '42501';
  end if;

  for v_row in
    select r.id from catalog.source_records r
     where r.source_id = v_source.id and r.id > v_after and r.removed_from_source_at is null and r.scope = 'wine'
     order by r.id
     limit v_limit + 1
  loop
    if v_considered >= v_limit then
      v_more := true;
      exit;
    end if;
    v_considered := v_considered + 1;
    v_last := v_row.id;
    -- il record si rilegge IN CONDIVISIONE (fonte → record): un aggiornamento concorrente attende la fine di questa transazione.
    -- SKIP LOCKED: se un import lo tiene in scrittura il generatore NON attende (niente stallo, niente latenza): lo salta e lo conta,
    -- sarà ripreso alla corsa successiva
    select r.id, r.external_id, r.payload, r.revision, r.content_hash into v_rec
      from catalog.source_records r where r.id = v_row.id and r.removed_from_source_at is null for share skip locked;
    if not found then
      v_busy := v_busy + 1;
      continue;
    end if;
    begin
      v_m := catalog.source_record_match(p_source_code, v_rec.external_id);
    exception when others then
      get stacked diagnostics v_state = returned_sqlstate;
      if v_state in ('40001', '40P01', '55P03', '57014', '57P01') then
        raise;
      end if;
      v_m := jsonb_build_object('decision', 'match_error');
    end;
    v_class := v_m ->> 'decision';
    v_classes := jsonb_set(v_classes, array[v_class], to_jsonb(coalesce((v_classes ->> v_class)::integer, 0) + 1));
    v_p := v_rec.payload;
    v_explicit := coalesce(v_p #>> '{vintage,basis}' = 'explicit_field', false);
    v_has_vintage := v_explicit and (coalesce(jsonb_typeof(v_p #> '{vintage,year}') = 'number', false) or coalesce(v_p #>> '{vintage,non_vintage}' = 'true', false));
    -- attributi documentati dalla fonte (mai dedotti): denominazione, tipologia, formato, vitigni
    v_attrs := jsonb_strip_nulls(jsonb_build_object(
      'designation', nullif(btrim(v_p #>> '{classification,designation}'), ''),
      'wine_type', nullif(btrim(v_p #>> '{classification,type}'), ''),
      -- il formato entra solo se è un intero plausibile (stessi limiti della ricerca): un record malformato non ferma mai la corsa
      'format_ml', case when jsonb_typeof(v_p #> '{format,volume_ml}') = 'number' and (v_p #>> '{format,volume_ml}') ~ '^[0-9]{2,6}$'
                        then case when (v_p #>> '{format,volume_ml}')::integer between 50 and 100000 then v_p #> '{format,volume_ml}' end end,
      'grapes', case when v_p #>> '{grapes_basis}' = 'explicit_field' and jsonb_typeof(v_p -> 'grapes') = 'array' and jsonb_array_length(v_p -> 'grapes') between 1 and 12
                     then v_p -> 'grapes' end));
    v_proposal_class := v_class;
    if v_class in ('new_identity_candidate', 'possible_duplicate', 'lwin_conflict', 'lwin_unknown', 'lwin_probable_variant', 'lwin_multiple_aliases', 'lwin_not_live') then
      null;
    elsif (v_class = 'lwin_confirmed' and v_m ->> 'basis' = 'canonical') or v_class = 'already_linked' then
      -- l'identità esiste già: la fonte può solo ARRICCHIRLA. Annata o formato come prima; in più, attributi nuovi rispetto al canonico
      -- (denominazione, tipologia, formato senza annata, vitigni). Senza nulla di nuovo, nessuna proposta.
      v_attrs := catalog.source_enrichment_gap((v_m ->> 'wine_id')::uuid, v_attrs);
      if not (v_has_vintage or v_attrs <> '{}'::jsonb) then
        v_enrich_nothing := v_enrich_nothing + 1;
        continue;
      end if;
      v_proposal_class := 'enrichment_existing';
      v_classes := jsonb_set(v_classes, array[v_proposal_class], to_jsonb(coalesce((v_classes ->> v_proposal_class)::integer, 0) + 1));
    else
      continue;
    end if;
    if nullif(btrim(v_rec.payload #>> '{wine,name}'), '') is null then
      v_no_name := v_no_name + 1;
      continue;
    end if;
    v_legacy := left('src:' || p_source_code || ':' || v_rec.external_id, 200);
    -- un solo generatore alla volta per questo record di fonte
    perform pg_advisory_xact_lock(hashtextextended(v_legacy, 16));

    -- (a) questa IMPRONTA è già stata vista: nessun doppione. Una revisione ripristinata riapre la proposta ancora valida;
    --     una proposta aperta si riallinea alla revisione vigente.
    select * into v_led from catalog.source_proposal_revisions where source_record_id = v_rec.id and content_hash = v_rec.content_hash;
    if found then
      if v_led.contribution_id is not null then
        select * into v_c from catalog.contributions where id = v_led.contribution_id for update;
        select * into v_ev from catalog.source_proposal_evidence where contribution_id = v_led.contribution_id;
        if v_ev.contribution_id is not null and v_ev.source_record_id = v_rec.id then
          if v_c.status = 'ritirata' and v_ev.superseded_by is not null then
            v_superseded := v_superseded + catalog.source_proposal_supersede_others(v_rec.id, v_c.id, v_rec.revision);
            update catalog.contributions set status = 'aperta', review_note = null where id = v_c.id;
            update catalog.source_proposal_evidence set state = 'current', state_at = now(), revision = v_rec.revision, content_hash = v_rec.content_hash,
                   superseded_by = null, superseded_at = null where contribution_id = v_c.id;
            v_reopened := v_reopened + 1;
            continue;
          elsif v_c.status = 'aperta' and (v_ev.content_hash <> v_rec.content_hash or v_ev.state <> 'current') then
            update catalog.source_proposal_evidence set state = 'current', state_at = now(), revision = v_rec.revision, content_hash = v_rec.content_hash,
                   superseded_by = null, superseded_at = null
             where contribution_id = v_c.id;
            v_superseded := v_superseded + catalog.source_proposal_supersede_others(v_rec.id, v_c.id, v_rec.revision);
            v_refreshed := v_refreshed + 1;
            continue;
          elsif v_c.status <> 'aperta' and v_c.status <> 'ritirata' then
            -- il record è tornato a un'impronta già DECISA (respinta, collegata, creata…): quella decisione resta, non si riapre e non
            -- nasce nulla; le altre proposte aperte dello stesso record non rappresentano più il record e sono superate
            v_superseded := v_superseded + catalog.source_proposal_supersede_others(v_rec.id, v_c.id, v_rec.revision);
          end if;
        end if;
      end if;
      v_existing := v_existing + 1;
      continue;
    end if;

    -- (b) impronta nuova: il riferimento della PRIMA proposta di un record resta quello storico, le successive portano l'impronta
    v_ref := case when exists (select 1 from catalog.contribution_submissions s where s.source_ref = v_legacy)
                  then left(v_legacy || '#' || left(v_rec.content_hash, 16), 200) else v_legacy end;
    v_data := jsonb_strip_nulls(jsonb_build_object(
      'produttore', v_p #>> '{producer,name}',
      'nome', v_p #>> '{wine,name}',
      'paese', v_p #>> '{geography,country}',
      'regione', v_p #>> '{geography,region}',
      'denominazione', v_p #>> '{classification,designation}',
      'tipo', v_p #>> '{classification,type}',
      'annata', case when v_explicit and jsonb_typeof(v_p #> '{vintage,year}') = 'number' then v_p #> '{vintage,year}' end,
      'non_millesimato', case when v_explicit and v_p #>> '{vintage,non_vintage}' = 'true' then 'true'::jsonb end,
      'formato_ml', case when jsonb_typeof(v_p #> '{format,volume_ml}') = 'number' then v_p #> '{format,volume_ml}' end,
      'lwin7', case when v_class in ('lwin_unknown', 'lwin_probable_variant') or v_proposal_class = 'enrichment_existing' then coalesce(v_m ->> 'lwin7', v_p #>> '{wine,lwin7}') end));
    begin
      select * into v_contribution from catalog.contribution_register('partner', v_data, null, null, v_ref);
      select * into v_c from catalog.contributions where id = v_contribution.contribution_id for update;
      select * into v_ev from catalog.source_proposal_evidence where contribution_id = v_contribution.contribution_id;
      if v_contribution.nuova then
        v_created := v_created + 1;
        insert into catalog.source_proposal_evidence (contribution_id, source_id, external_id, source_record_id, revision, content_hash, proposal_class, attributes)
        values (v_contribution.contribution_id, v_source.id, v_rec.external_id, v_rec.id, v_rec.revision, v_rec.content_hash, v_proposal_class, v_attrs)
        on conflict (contribution_id) do nothing;
        insert into catalog.source_proposal_revisions (source_record_id, content_hash, revision, contribution_id, outcome)
        values (v_rec.id, v_rec.content_hash, v_rec.revision, v_contribution.contribution_id, 'proposed') on conflict do nothing;
        v_superseded := v_superseded + catalog.source_proposal_supersede_others(v_rec.id, v_contribution.contribution_id, v_rec.revision);
        perform catalog.record_canonical_event('source_proposal', 'contribution', v_contribution.contribution_id::text, v_actor,
          jsonb_build_object('source', p_source_code, 'external_id', v_rec.external_id, 'class', v_proposal_class,
                             'source_record_id', v_rec.id, 'revision', v_rec.revision));
      elsif v_c.status = 'aperta' and v_ev.contribution_id is not null and v_ev.source_record_id = v_rec.id then
        -- stessa identità proposta, altra impronta (cambia altro): è la stessa proposta, riallineata alla revisione vigente
        update catalog.source_proposal_evidence set state = 'current', state_at = now(), revision = v_rec.revision, content_hash = v_rec.content_hash,
               attributes = v_attrs, superseded_by = null, superseded_at = null where contribution_id = v_c.id;
        insert into catalog.source_proposal_revisions (source_record_id, content_hash, revision, contribution_id, outcome)
        values (v_rec.id, v_rec.content_hash, v_rec.revision, v_c.id, 'refreshed') on conflict do nothing;
        v_superseded := v_superseded + catalog.source_proposal_supersede_others(v_rec.id, v_c.id, v_rec.revision);
        v_refreshed := v_refreshed + 1;
      else
        -- già decisa (respinta compresa), oppure di un altro record o di utenti: nessun doppione, nessuna riapertura silenziosa
        insert into catalog.source_proposal_revisions (source_record_id, content_hash, revision, contribution_id, outcome)
        values (v_rec.id, v_rec.content_hash, v_rec.revision, v_c.id,
                case when v_c.status = 'aperta' then 'merged' else 'decided_same_identity' end) on conflict do nothing;
        v_existing := v_existing + 1;
      end if;
    exception when others then
      get stacked diagnostics v_state = returned_sqlstate;
      if v_state in ('40001', '40P01', '55P03', '57014', '57P01') then
        raise;
      end if;
      v_rejected := v_rejected + 1;
      v_rejected_codes := jsonb_set(v_rejected_codes, array[v_state], to_jsonb(coalesce((v_rejected_codes ->> v_state)::integer, 0) + 1));
    end;
  end loop;

  perform catalog.record_canonical_event('source_proposals_generate', 'source', p_source_code, v_actor,
    jsonb_build_object('considered', v_considered, 'created', v_created, 'existing', v_existing, 'refreshed', v_refreshed,
                       'reopened', v_reopened, 'superseded', v_superseded, 'rejected', v_rejected, 'after', v_after));
  return jsonb_build_object('source', p_source_code, 'considered', v_considered, 'classes', v_classes, 'proposals_created', v_created,
    'proposals_existing', v_existing, 'proposals_refreshed', v_refreshed, 'proposals_reopened', v_reopened, 'proposals_superseded', v_superseded,
    'rejected_by_gate', v_rejected, 'rejected_codes', v_rejected_codes, 'skipped_without_wine_name', v_no_name,
    'enrichment_nothing_to_add', v_enrich_nothing, 'skipped_busy_or_removed', v_busy, 'next_after', case when v_more then v_last end);
end;
$$;

-- [10] decisione del curatore: lock fonte → record → proposta; legame controllato; attributi come rivendicazioni proposte -------------
create or replace function public.catalogo_admin_proposta_decidi(p_id bigint, p_decisione text, p_dati jsonb default '{}'::jsonb, p_nota text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_actor text := private.catalog_admin_richiedi();
  c catalog.contributions%rowtype;
  v_data jsonb := coalesce(p_dati, '{}'::jsonb);
  v_note text := nullif(btrim(coalesce(p_nota, '')), '');
  v_provenance text;
  v_wine uuid;
  v_vintage uuid;
  v_format uuid;
  v_status text;
  v_year integer;
  v_nv boolean;
  v_ml integer;
  v_link bigint;
  v_public record;
  v_bound bigint;
  v_claims integer := 0;
  v_prior_v boolean := false;
  v_prior_f boolean := false;
begin
  -- Ordine dei lock: fonte e record in condivisione (un aggiornamento, un ritiro o una revoca concorrenti attendono la fine della
  -- decisione o la precedono e si vedono), poi la proposta. Due decisioni concorrenti sulla stessa proposta non passano entrambe.
  perform catalog.source_proposal_lock_sources(p_id);
  select * into c from catalog.contributions where id = p_id for update;
  if not found or c.status <> 'aperta' then
    raise exception 'La proposta non esiste o è già stata decisa.' using errcode = 'P0002';
  end if;
  if p_decisione is null or p_decisione not in ('rifiuta', 'duplicata', 'collega', 'crea') then
    raise exception 'Decisione non valida.' using errcode = '22023';
  end if;
  if p_decisione in ('rifiuta', 'duplicata') then
    if v_note is null then
      raise exception 'Il motivo è obbligatorio.' using errcode = '22023';
    end if;
    v_status := case p_decisione when 'rifiuta' then 'rifiutata' else 'duplicata' end;
  else
    perform catalog.source_proposal_assert_current(c.id);
    v_provenance := coalesce(v_note, 'Proposta ' || c.id || ' (' || c.first_origin || ', ' || c.trust || ') approvata dal curatore.');
    if p_decisione = 'collega' then
      v_wine := nullif(v_data ->> 'wine_id', '')::uuid;
      if not exists (select 1 from catalog.wines w where w.id = v_wine and w.status = 'active') then
        raise exception 'Scegli un vino canonico attivo.' using errcode = 'P0002';
      end if;
      perform catalog.source_proposal_binding_check(c.id, v_wine);
      v_status := 'collegata';
    else
      perform catalog.source_proposal_binding_check(c.id, null);
      v_wine := private.catalog_admin_nuovo_vino(
        jsonb_build_object('produttore', c.identity ->> 'produttore', 'nome', c.identity ->> 'nome',
                           'tipo', c.identity ->> 'tipo', 'denominazione', c.identity ->> 'denominazione')
        || (v_data - array['wine_id', 'crea_annata', 'collega_vino_app']), v_provenance, v_actor);
      v_status := 'creata';
    end if;
    -- Annata e formato: SOLO se la proposta dichiara l'annata (o «non millesimato») E il curatore non l'ha esclusa. Un formato senza
    -- annata non crea una variante inesistente: resta come dichiarazione (rivendicazione proposta) con la sua prova.
    if coalesce((v_data ->> 'crea_annata')::boolean, true) and (c.identity ? 'annata' or coalesce((c.identity ->> 'non_millesimato')::boolean, false)) then
      v_year := (c.identity ->> 'annata')::integer;
      v_nv := coalesce((c.identity ->> 'non_millesimato')::boolean, false);
      v_ml := (c.identity ->> 'formato_ml')::integer;
      -- la variante esisteva già prima di questa decisione? (se sì e non ha sostegno di fonte, è indipendente e lo resta)
      v_prior_v := exists (select 1 from catalog.wine_vintages a where a.wine_id = v_wine
                            and ((v_year is not null and a.vintage_year = v_year) or (v_nv and a.is_non_vintage)));
      v_vintage := private.catalog_admin_annata(v_wine, v_year, v_nv, v_provenance, v_actor, false);
      v_prior_f := v_ml is not null and exists (select 1 from catalog.wine_formats f where f.vintage_id = v_vintage and f.volume_ml = v_ml and f.units_per_pack = 1);
      v_format := private.catalog_admin_formato(v_vintage, v_ml, v_provenance, v_actor, false);
      perform catalog.variant_evidence_register(c.id, v_vintage, v_format, v_prior_v, v_prior_f, v_actor);
    end if;
    if coalesce((v_data ->> 'collega_vino_app')::boolean, false) and v_vintage is not null then
      select w.id, w.slug into v_public
        from catalog.contribution_submissions s join public.wines w on w.id = s.public_wine_id
       where s.contribution_id = c.id
         and not exists (select 1 from catalog.wine_links l where l.public_wine_id = w.id and l.status in ('proposed', 'active'))
       order by s.id limit 1;
      if v_public.id is not null then
        v_link := catalog.propose_wine_link(v_public.id, v_public.slug, v_vintage, 'manual', v_actor);
      end if;
    end if;
    v_bound := catalog.source_proposal_bind(c.id, v_wine, case p_decisione when 'crea' then 'created' else 'linked' end, v_actor);
    v_claims := catalog.source_proposal_claims_register(c.id, v_wine, v_actor);
  end if;
  update catalog.contributions
     set status = v_status, resolved_wine_id = v_wine, resolved_vintage_id = v_vintage, resolved_format_id = v_format,
         reviewed_by = v_actor, reviewed_at = now(), review_note = v_note
   where id = c.id;
  perform catalog.record_canonical_event('review_contribution', 'contribution', c.id::text, v_actor,
    jsonb_build_object('decisione', p_decisione, 'wine_id', v_wine, 'vintage_id', v_vintage, 'link_id', v_link, 'source_identifier_id', v_bound,
                       'claims_proposed', v_claims));
  return jsonb_build_object('stato', v_status, 'wine_id', v_wine, 'vintage_id', v_vintage, 'format_id', v_format,
                            'collegamento_proposto', v_link, 'rivendicazioni_proposte', v_claims);
end;
$$;

-- [11] superficie ---------------------------------------------------------------------------------------------------------------
revoke all on function catalog.source_proposal_current_state(bigint), catalog.source_proposal_lock_sources(bigint),
  catalog.source_proposal_binding_check(bigint, uuid), catalog.source_proposal_supersede_others(bigint, bigint, integer),
  catalog.source_enrichment_gap(uuid, jsonb), catalog.source_proposal_claims_register(bigint, uuid, text),
  catalog.source_proposals_reexamine(text, integer, text, bigint), catalog.source_proposals_generate(text, integer, bigint, text),
  catalog.contribution_source_support(bigint), catalog.variant_documented(uuid), catalog.format_documented(uuid), catalog.variant_source_backed(text, uuid),
  catalog.variant_curator_confirm(text, uuid, jsonb, text, text),
  catalog.variant_evidence_register(bigint, uuid, uuid, boolean, boolean, text),
  private.catalog_admin_annata(uuid, integer, boolean, text, text, boolean), private.catalog_admin_formato(uuid, integer, text, text, boolean)
  from public, anon, authenticated, service_role, catalog_loader, catalog_curator;
grant execute on function catalog.source_proposals_reexamine(text, integer, text, bigint), catalog.source_proposals_generate(text, integer, bigint, text) to catalog_curator;
-- le altre sono chiamate dalla porta admin o dal generatore (SECURITY DEFINER dello stesso proprietario): nessun ruolo applicativo le esegue

comment on function catalog.source_proposals_reexamine(text, integer, text, bigint) is
  'WI-EXECUTION-18: riesame a cursore (next_after); marca da riesaminare le proposte aperte superate dal record di fonte e declassa le rivendicazioni senza sostegno.';
comment on function catalog.source_proposal_supersede_others(bigint, bigint, integer) is
  'WI-EXECUTION-18: una nuova revisione significativa supera le proposte aperte dello stesso record (ritirate, storico conservato, task chiuso dalla regola).';
