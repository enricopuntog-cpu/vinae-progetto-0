-- WI-EXECUTION-12 / Fase C (griglia wi012c): residui del ciclo di qualità dei dati, provati con rilievi SINTETICI.
--
-- Come wi011b, `brain.quality_findings()` viene sostituita dentro la transazione da una funzione che legge una tabella
-- temporanea; il ROLLBACK finale ripristina l'originale. Prova che:
--   * un rilievo NUOVO durante uno scan assegnato non si perde: resta «dovuto» (anomalia qualita_scansione_dovuta) e il
--     ciclo successivo al termine dello scan crea il task; idem per un rilievo PEGGIORATO;
--   * a conteggio invariato, elementi diversi valgono come aggravamento; stessi elementi no (niente inondazione);
--   * un rilievo risolto e ricomparso e un'ignoranza temporanea scaduta sono rilievi nuovi; un'ignoranza valida no;
--   * l'evidenza conserva la fotografia precedente; cicli ripetuti non producono eventi ne task;
--   * completare lo scan non risolve le anomalie (la correzione e un'altra decisione); un guasto durante uno scan assegnato
--     non lo tocca e non lascia stato a meta;
--   * nessuna funzione nuova e una porta client.
--
-- SOLO stack Supabase locale/effimero. Tutto chiuso da ROLLBACK. Output: `id, descrizione, passed, detail`.

begin;

\set ON_ERROR_STOP on

do $$
begin
  if exists (select 1 from auth.users where email is null or email not like '%.test') then
    raise exception 'Guard wi012c: il database contiene utenti reali, griglia rifiutata.';
  end if;
  if (select count(*) from catalog.wines) <> 0 or (select count(*) from catalog.source_records) <> 0 then
    raise exception 'Guard wi012c: il catalogo canonico non e vuoto, griglia rifiutata.';
  end if;
end $$;

create temp table esiti (id integer primary key, descrizione text not null, passed boolean not null, detail text not null)
  on commit drop;
create temp table qf (codice text primary key, severita text not null, conteggio integer not null, esempi text[] not null default '{}')
  on commit drop;
create temp table qcfg (k text primary key, v text not null) on commit drop;
insert into qcfg values ('boom', '0');
insert into brain.agents (agent_key, descrizione, enabled, task_types) values ('wi012c_agent', 'agente sintetico della griglia', false, '{qualita.scansione}');

create function pg_temp.rec(p_id integer, p_desc text, p_ok boolean, p_detail text default '')
returns void language sql as $f$ insert into esiti values (p_id, p_desc, coalesce(p_ok, false), coalesce(p_detail, '')) $f$;

create function pg_temp.stato(p_fp text) returns text language sql as
$f$ select coalesce((select status from brain.anomalies where fingerprint = p_fp), '-') $f$;
create function pg_temp.scansioni(p_stati text[]) returns bigint language sql as
$f$ select count(*) from brain.tasks where task_type = 'qualita.scansione' and status = any (p_stati) $f$;
create function pg_temp.eventi_tutti() returns bigint language sql as
$f$ select count(*) from brain.events $f$;
-- Porta lo scan in attesa allo stato «in lavorazione» e poi «completato», come farebbe un agente.
create function pg_temp.assegna() returns void language sql as $f$
  update brain.tasks set status = 'assegnato', lease_token = gen_random_uuid(), lease_expires_at = now() + interval '1 hour',
         lease_agent = 'wi012c_agent' where task_type = 'qualita.scansione' and status = 'in_attesa' $f$;
create function pg_temp.completa() returns void language sql as $f$
  update brain.tasks set status = 'completato', lease_token = null, lease_expires_at = null, lease_agent = null
   where task_type = 'qualita.scansione' and status = 'assegnato' $f$;

create or replace function brain.quality_findings()
returns jsonb language plpgsql stable set search_path = '' as $$
begin
  if (select v from pg_temp.qcfg where k = 'boom') = '1' then
    raise exception 'guasto sintetico' using errcode = 'XX000';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object('codice', codice, 'severita', severita, 'conteggio', conteggio,
           'esempi', to_jsonb(esempi)) order by severita, codice) from pg_temp.qf where conteggio > 0), '[]'::jsonb);
end;
$$;

do $$
declare
  v_n integer;
  v_j jsonb;
  v_ev bigint;
  v_wines bigint := (select count(*) from catalog.wines);
begin
  -- 1. Rilievo NUOVO durante uno scan assegnato: dovuto, non perso.
  insert into qf values ('duplicati_aperti', 'P2', 3, array['d1', 'd2', 'd3']);
  v_n := brain.enqueue_quality_scan('wi012c');
  perform pg_temp.assegna();
  insert into qf values ('annate_future', 'P2', 2, array['f1', 'f2']);
  v_n := brain.enqueue_quality_scan('wi012c');
  perform pg_temp.rec(1, 'rilievo nuovo durante uno scan assegnato: nessun secondo task ora, ma l''obbligo e registrato (qualita_scansione_dovuta aperta)',
    v_n = 0 and pg_temp.scansioni(array['in_attesa']) = 0 and pg_temp.scansioni(array['assegnato']) = 1
      and pg_temp.stato('qualita_annate_future') = 'aperta' and pg_temp.stato('qualita_scansione_dovuta') = 'aperta',
    v_n::text || ' ' || pg_temp.stato('qualita_scansione_dovuta'));

  -- 2. Al termine dello scan il ciclo successivo crea il task che copre il rilievo, e l'obbligo si chiude.
  perform pg_temp.completa();
  v_n := brain.enqueue_quality_scan('wi012c');
  perform pg_temp.rec(2, 'terminato lo scan, il ciclo successivo crea il task per il rilievo che non era coperto; l''obbligo si chiude',
    v_n = 1 and pg_temp.scansioni(array['in_attesa']) = 1 and pg_temp.stato('qualita_scansione_dovuta') = 'risolta',
    v_n::text || ' ' || pg_temp.stato('qualita_scansione_dovuta'));

  -- 3. Un ciclo persistente successivo non ne crea altri (non ogni scansione diventa un task).
  v_ev := pg_temp.eventi_tutti();
  v_n := brain.enqueue_quality_scan('wi012c');
  perform brain.enqueue_quality_scan('wi012c');
  perform pg_temp.rec(3, 'rilievi invariati: nessun nuovo task e nessun evento (niente inondazione, nessuna notifica ripetuta)',
    v_n = 0 and pg_temp.scansioni(array['in_attesa', 'assegnato']) = 1 and pg_temp.eventi_tutti() = v_ev,
    v_n::text || ' ' || (pg_temp.eventi_tutti() - v_ev)::text);

  -- 4. Rilievo PEGGIORATO durante uno scan assegnato: dovuto.
  perform pg_temp.assegna();
  update qf set conteggio = 7, esempi = array['d1', 'd2', 'd3', 'd4'] where codice = 'duplicati_aperti';
  v_n := brain.enqueue_quality_scan('wi012c');
  perform pg_temp.rec(4, 'rilievo peggiorato (3 -> 7) durante uno scan assegnato: dovuto, e al termine nasce il task',
    v_n = 0 and pg_temp.stato('qualita_scansione_dovuta') = 'aperta'
      and (select count(*) from brain.events where event_type = 'qualita.rilievo_aggravato') = 1,
    pg_temp.stato('qualita_scansione_dovuta'));
  perform pg_temp.completa();
  perform pg_temp.rec(5, 'il task per il peggioramento nasce al ciclo dopo il termine dello scan',
    brain.enqueue_quality_scan('wi012c') = 1 and pg_temp.scansioni(array['in_attesa']) = 1, '');

  -- 6. Conteggio INVARIATO, elementi diversi: nuovi elementi, aggravamento con evento dedicato.
  perform pg_temp.assegna();
  perform pg_temp.completa();
  update qf set esempi = array['d1', 'd2', 'd3', 'd9'] where codice = 'duplicati_aperti';   -- stesso conteggio (7), un elemento nuovo
  v_j := brain.quality_cycle('wi012c');
  perform pg_temp.rec(6, 'stesso conteggio ma elementi diversi: aggravamento (elementi_nuovi) con evento; con gli stessi elementi nessun cambiamento',
    (v_j ->> 'aggravate')::int = 1
      and exists (select 1 from brain.events where event_type = 'qualita.rilievo_aggravato' and (payload ->> 'elementi_nuovi')::boolean)
      and (brain.quality_cycle('wi012c') ->> 'aggravate')::int = 0
      and (brain.quality_cycle('wi012c') ->> 'persistenti')::int = 2,
    v_j::text);

  -- 7. L'evidenza conserva la fotografia precedente.
  perform pg_temp.rec(7, 'l''evidenza dell''anomalia conserva conteggio ed esempi precedenti all''ultimo cambiamento',
    (select (evidence -> 'precedente' ->> 'conteggio')::int = 7
        and evidence -> 'precedente' -> 'esempi' @> '"d4"'::jsonb
        and (evidence ->> 'conteggio')::int = 7
       from brain.anomalies where fingerprint = 'qualita_duplicati_aperti'),
    (select evidence::text from brain.anomalies where fingerprint = 'qualita_duplicati_aperti'));

  -- 8. Risolto: l'anomalia si chiude (l'esito e un fatto, non una decisione).
  delete from qf where codice = 'annate_future';
  v_j := brain.quality_cycle('wi012c');
  perform pg_temp.rec(8, 'un rilievo non piu presente chiude la sua anomalia',
    (v_j ->> 'risolte')::int = 1 and pg_temp.stato('qualita_annate_future') = 'risolta', v_j::text);
end $$;

-- Secondo blocco: stessa transazione, le variabili si ridichiarano.
do $$
declare
  v_n integer;
  v_j jsonb;
  v_ev bigint;
  v_wines bigint := (select count(*) from catalog.wines);
begin
  insert into qf values ('annate_future', 'P2', 2, array['f1', 'f2']);
  v_j := brain.quality_cycle('wi012c');
  perform pg_temp.rec(9, 'rilievo ricomparso dopo la risoluzione: nuovo (nuove = 1) e anomalia di nuovo aperta',
    (v_j ->> 'nuove')::int = 1 and pg_temp.stato('qualita_annate_future') = 'aperta', v_j::text);

  -- 10. Ignoranza temporanea ancora valida: resta ignorata (nessun task); scaduta: rilievo nuovo.
  update brain.anomalies set status = 'ignorata', ignored_until = now() + interval '2 days', ignored_severity = 'P2'
   where fingerprint = 'qualita_annate_future';
  v_j := brain.quality_cycle('wi012c');
  perform pg_temp.rec(10, 'ignoranza temporanea valida: il rilievo resta ignorato (ignorate = 1, nuove = 0)',
    (v_j ->> 'ignorate')::int = 1 and (v_j ->> 'nuove')::int = 0 and pg_temp.stato('qualita_annate_future') = 'ignorata',
    v_j::text);
  update brain.anomalies set ignored_until = now() - interval '1 minute' where fingerprint = 'qualita_annate_future';
  v_j := brain.quality_cycle('wi012c');
  perform pg_temp.rec(11, 'ignoranza temporanea scaduta: l''anomalia si riapre ed e contata come rilievo NUOVO',
    (v_j ->> 'nuove')::int = 1 and (v_j ->> 'ignorate')::int = 0 and pg_temp.stato('qualita_annate_future') = 'aperta',
    v_j::text);

  -- 12. Peggiorare di gravita un'anomalia ignorata la riapre: nuova.
  update brain.anomalies set status = 'ignorata', ignored_until = now() + interval '2 days', ignored_severity = 'P3',
         severity = 'P3' where fingerprint = 'qualita_annate_future';
  v_j := brain.quality_cycle('wi012c');   -- il rilievo e P2, piu grave di P3
  perform pg_temp.rec(12, 'rilievo ignorato come P3 che ricompare come P2: si riapre ed e nuovo',
    (v_j ->> 'nuove')::int = 1 and pg_temp.stato('qualita_annate_future') = 'aperta', v_j::text);

  -- 13. Completare lo scan non risolve le anomalie: la correzione e un'altra decisione.
  perform pg_temp.assegna();
  perform pg_temp.completa();
  perform pg_temp.rec(13, 'lo scan completato non risolve nessuna anomalia: restano aperte finche il rilievo non scompare dai dati',
    (select count(*) from brain.anomalies where source = 'brain.quality_findings' and status = 'aperta') = 2,
    '');

  -- 14. Un guasto durante uno scan assegnato non lo tocca e non lascia stato a meta.
  insert into brain.tasks (task_type, titolo, priority, payload, dedup_key, requires_approval, status,
                           lease_token, lease_expires_at, lease_agent)
  select 'qualita.scansione', 'scan assegnato di prova', 3, '{}'::jsonb, 'wi012c:assegnato', true, 'assegnato',
         gen_random_uuid(), now() + interval '1 hour', 'wi012c_agent'
   where not exists (select 1 from brain.tasks where task_type = 'qualita.scansione' and status = 'assegnato');
  update qcfg set v = '1' where k = 'boom';
  update qf set conteggio = 50 where codice = 'duplicati_aperti';
  v_ev := pg_temp.eventi_tutti();
  v_n := brain.enqueue_quality_scan('wi012c');
  perform pg_temp.rec(14, 'scansione che fallisce con uno scan assegnato: scan intatto, nessun rilievo scritto, guasto dichiarato',
    v_n = 0 and pg_temp.scansioni(array['assegnato']) = 1
      and pg_temp.stato('qualita_scansione_non_eseguita') = 'aperta'
      and (select (evidence ->> 'conteggio')::int from brain.anomalies where fingerprint = 'qualita_duplicati_aperti') = 7,
    v_n::text);
  update qcfg set v = '0' where k = 'boom';
  v_n := brain.enqueue_quality_scan('wi012c');
  perform pg_temp.rec(15, 'al ciclo riuscito il guasto si chiude e il peggioramento (7 -> 50) e registrato come dovuto',
    pg_temp.stato('qualita_scansione_non_eseguita') = 'risolta' and pg_temp.stato('qualita_scansione_dovuta') = 'aperta',
    pg_temp.stato('qualita_scansione_non_eseguita'));

  -- 16. Nessun dato canonico toccato, nessuna funzione nuova e porta client.
  perform pg_temp.rec(16, 'nessun vino canonico creato; le funzioni nuove non sono eseguibili da anon, authenticated e service_role',
    (select count(*) from catalog.wines) = v_wines
      and not has_function_privilege('anon', 'brain.quality_scan_dovuta_chiudi()', 'execute')
      and not has_function_privilege('authenticated', 'brain.quality_scan_dovuta_chiudi()', 'execute')
      and not has_function_privilege('service_role', 'brain.quality_scan_dovuta_chiudi()', 'execute')
      and not has_function_privilege('authenticated', 'brain.quality_cycle(text)', 'execute'),
    '');
end $$;

select id, descrizione, passed, detail from esiti order by id;

rollback;
