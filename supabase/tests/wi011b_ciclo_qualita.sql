-- WI-EXECUTION-11 blocco B (griglia wi011b): il ciclo di scansione della qualità dei dati non dipende dalla decisione sul task.
--
-- Prova, con rilievi SINTETICI (la funzione `brain.quality_findings()` viene sostituita, dentro la transazione, da una che
-- legge una tabella temporanea; il ROLLBACK finale ripristina l'originale), che:
--   * una scansione in approvazione NON blocca la successiva: un rilievo nuovo o peggiorato la sostituisce (la vecchia si
--     chiude per regola) e un rilievo solo persistente non crea altri task;
--   * ogni rilievo e una anomalia di `brain.anomalies` (nuova / persistente / aggravata / in revisione / ignorata / risolta)
--     senza inondare di eventi: solo apertura, riapertura, aggravamento e risoluzione lasciano un evento;
--   * una scansione che fallisce non scrive nulla di parziale, apre `qualita_scansione_non_eseguita` e la chiude al ciclo dopo;
--   * senza rilievi le anomalie si chiudono e gli scan aperti si chiudono per regola;
--   * nessun duplicato si accorpa, nessun dato canonico cambia; le funzioni non sono porte client.
--
-- SOLO stack Supabase locale/effimero. Tutto chiuso da ROLLBACK. Output: una riga per invariante `id, descrizione, passed, detail`.

begin;

\set ON_ERROR_STOP on

do $$
begin
  if exists (select 1 from auth.users where email is null or email not like '%.test') then
    raise exception 'Guard wi011b: il database contiene utenti reali, griglia rifiutata.';
  end if;
  if (select count(*) from catalog.wines) <> 0 or (select count(*) from catalog.source_records) <> 0 then
    raise exception 'Guard wi011b: il catalogo canonico non e vuoto, griglia rifiutata.';
  end if;
end $$;

create temp table esiti (id integer primary key, descrizione text not null, passed boolean not null, detail text not null)
  on commit drop;
create temp table qf (codice text primary key, severita text not null, conteggio integer not null, esempi text[] not null default '{}')
  on commit drop;
create temp table qcfg (k text primary key, v text not null) on commit drop;
insert into qcfg values ('boom', '0');

create function pg_temp.rec(p_id integer, p_desc text, p_ok boolean, p_detail text default '')
returns void language sql as $f$ insert into esiti values (p_id, p_desc, coalesce(p_ok, false), coalesce(p_detail, '')) $f$;

create function pg_temp.prova(p_sql text) returns text language plpgsql as $f$
declare v text;
begin
  execute p_sql into v;
  return 'OK:' || coalesce(v, '');
exception when others then
  return sqlstate;
end;
$f$;

create function pg_temp.stato(p_codice text) returns text language sql as
$f$ select coalesce((select status from brain.anomalies where fingerprint = 'qualita_' || p_codice), '-') $f$;
create function pg_temp.scansioni(p_stati text[]) returns bigint language sql as
$f$ select count(*) from brain.tasks where task_type = 'qualita.scansione' and status = any (p_stati) $f$;
create function pg_temp.eventi(p_tipo text) returns bigint language sql as
$f$ select count(*) from brain.events where event_type = p_tipo $f$;
create function pg_temp.eventi_tutti() returns bigint language sql as
$f$ select count(*) from brain.events $f$;

-- Rilievi sintetici al posto di quelli del catalogo (reale). L'originale torna con il ROLLBACK.
-- (1) prima prova con la funzione VERA su un catalogo vuoto.
do $d$ begin perform set_config('wi011b.reale', brain.quality_cycle('wi011b')::text, true); end $d$;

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
  v_ev0 bigint;
  v_ev1 bigint;
  v_n integer;
  v_j jsonb;
  v_wines bigint := (select count(*) from catalog.wines);
  v_dup bigint := (select count(*) from catalog.duplicate_candidates);
begin
  -- 1. La funzione vera, su un catalogo vuoto: completata, nessun rilievo, nessun task.
  perform pg_temp.rec(1, 'ciclo reale su catalogo vuoto: completato, zero rilievi, nessuno scan',
    current_setting('wi011b.reale')::jsonb ->> 'esito' = 'completato'
      and (current_setting('wi011b.reale')::jsonb ->> 'rilievi')::integer = 0
      and pg_temp.scansioni(array['in_attesa', 'assegnato', 'in_approvazione']) = 0,
    current_setting('wi011b.reale'));

  -- 2. Rilievo nuovo: anomalia aperta e UN task di analisi.
  insert into qf values ('duplicati_aperti', 'P2', 3, array['d1', 'd2']);
  v_n := brain.enqueue_quality_scan('wi011b');
  perform pg_temp.rec(2, 'rilievo nuovo: anomalia aperta e un solo task di analisi in attesa',
    v_n = 1 and pg_temp.stato('duplicati_aperti') = 'aperta' and pg_temp.scansioni(array['in_attesa']) = 1,
    v_n::text || ' ' || pg_temp.stato('duplicati_aperti'));

  -- 3. Stesso stato: persistente, nessun secondo task, nessun nuovo evento (niente inondazione).
  v_ev0 := pg_temp.eventi_tutti();
  v_n := brain.enqueue_quality_scan('wi011b');
  v_n := v_n + brain.enqueue_quality_scan('wi011b') + brain.enqueue_quality_scan('wi011b');
  v_ev1 := pg_temp.eventi_tutti();
  perform pg_temp.rec(3, 'rilievo persistente: nessun nuovo task e nessun nuovo evento in tre cicli',
    v_n = 0 and v_ev0 = v_ev1 and pg_temp.scansioni(array['in_attesa', 'in_approvazione']) = 1
      and (select occurrences from brain.anomalies where fingerprint = 'qualita_duplicati_aperti') >= 4,
    v_n::text || ' ' || v_ev0::text || '/' || v_ev1::text);

  -- 4. Lo scan passa in approvazione (attesa del curatore): NON blocca piu quello successivo.
  update brain.tasks set status = 'in_approvazione' where task_type = 'qualita.scansione' and status = 'in_attesa';
  perform pg_temp.rec(4, 'lo scan e in approvazione (premessa del difetto)',
    pg_temp.scansioni(array['in_approvazione']) = 1, pg_temp.scansioni(array['in_approvazione'])::text);

  -- 5. Il rilievo peggiora: nuovo scan nonostante quello in approvazione; il vecchio si chiude per regola.
  update qf set conteggio = 5 where codice = 'duplicati_aperti';
  v_n := brain.enqueue_quality_scan('wi011b');
  perform pg_temp.rec(5, 'rilievo peggiorato: lo scan in approvazione non blocca, e sostituito da uno nuovo',
    v_n = 1 and pg_temp.scansioni(array['in_attesa']) = 1 and pg_temp.scansioni(array['in_approvazione']) = 0
      and exists (select 1 from brain.tasks where task_type = 'qualita.scansione' and status = 'annullato'
                    and decision_note = 'Sostituita da una scansione più recente.'),
    v_n::text);

  -- 6. L'aggravamento lascia un solo evento, con conteggi da/a.
  perform pg_temp.rec(6, 'l''aggravamento lascia un evento (3 -> 5), una volta sola',
    pg_temp.eventi('qualita.rilievo_aggravato') = 1
      and (select (payload ->> 'conteggio_da')::int = 3 and (payload ->> 'conteggio_a')::int = 5
             from brain.events where event_type = 'qualita.rilievo_aggravato'),
    pg_temp.eventi('qualita.rilievo_aggravato')::text);

  -- 7. Un secondo rilievo nuovo: ancora un solo task aperto (il precedente e sostituito).
  insert into qf values ('fonti_in_conflitto', 'P2', 2);
  v_n := brain.enqueue_quality_scan('wi011b');
  perform pg_temp.rec(7, 'secondo rilievo nuovo: un solo task aperto, sostituisce il precedente',
    v_n = 1 and pg_temp.scansioni(array['in_attesa', 'in_approvazione']) = 1
      and pg_temp.stato('fonti_in_conflitto') = 'aperta',
    v_n::text);

  -- 8. In revisione: lo stato scelto da una persona si conserva e non crea task.
  update brain.anomalies set status = 'presa_in_carico', responsabile = 'curatore.test' where fingerprint = 'qualita_duplicati_aperti';
  v_j := brain.quality_cycle('wi011b');
  perform pg_temp.rec(8, 'anomalia in revisione: stato conservato, contata come in_revisione, nessun nuovo task',
    pg_temp.stato('duplicati_aperti') = 'presa_in_carico' and (v_j ->> 'in_revisione')::int = 1
      and brain.enqueue_quality_scan('wi011b') = 0,
    v_j::text);

  -- 9. Ignorata (temporanea): resta ignorata e non genera task.
  update brain.anomalies set status = 'ignorata', ignored_until = now() + interval '1 day', ignored_severity = 'P2',
         responsabile = 'curatore.test' where fingerprint = 'qualita_fonti_in_conflitto';
  v_j := brain.quality_cycle('wi011b');
  perform pg_temp.rec(9, 'anomalia ignorata: resta ignorata, contata, nessun task',
    pg_temp.stato('fonti_in_conflitto') = 'ignorata' and (v_j ->> 'ignorate')::int = 1
      and brain.enqueue_quality_scan('wi011b') = 0,
    v_j::text);

  -- 10. Un rilievo P1 apre anche il task di verifica dell'anomalia (esistente), una volta sola.
  insert into qf values ('dati_con_fonte_revocata', 'P1', 1);
  perform brain.enqueue_quality_scan('wi011b');
  perform brain.enqueue_quality_scan('wi011b');
  perform pg_temp.rec(10, 'rilievo P1: un solo task anomalia.verifica (porta di Sentinel riusata)',
    (select count(*) from brain.tasks where task_type = 'anomalia.verifica'
        and payload ->> 'code' = 'qualita_dati_con_fonte_revocata') = 1,
    (select count(*) from brain.tasks where task_type = 'anomalia.verifica')::text);

  -- 11. Scansione fallita: niente scritture parziali, anomalia di guasto, nessun task.
  v_ev0 := pg_temp.eventi_tutti();
  update qcfg set v = '1' where k = 'boom';
  update qf set conteggio = 9 where codice = 'duplicati_aperti';
  v_j := brain.quality_cycle('wi011b');
  perform pg_temp.rec(11, 'scansione fallita: esito non_eseguita, anomalia di guasto aperta, nessun rilievo toccato',
    v_j ->> 'esito' = 'non_eseguita' and pg_temp.stato('scansione_non_eseguita') = 'aperta'
      and (select (evidence ->> 'conteggio')::int from brain.anomalies where fingerprint = 'qualita_duplicati_aperti') = 5,
    v_j::text);

  -- 12. Il ciclo dopo riprova e riesce: il guasto si chiude, il peggioramento emerge.
  update qcfg set v = '0' where k = 'boom';
  v_j := brain.quality_cycle('wi011b');
  perform pg_temp.rec(12, 'ciclo dopo il guasto: completato, guasto risolto, peggioramento registrato',
    v_j ->> 'esito' = 'completato' and pg_temp.stato('scansione_non_eseguita') = 'risolta'
      and (v_j ->> 'aggravate')::int = 1,
    v_j::text);

  -- 13. Un rilievo sparito chiude la sua anomalia (anche ignorata) e lascia un evento.
  delete from qf where codice in ('fonti_in_conflitto', 'dati_con_fonte_revocata');
  v_j := brain.quality_cycle('wi011b');
  perform pg_temp.rec(13, 'rilievo sparito: anomalia risolta (anche se ignorata), un evento per ciascuno',
    pg_temp.stato('fonti_in_conflitto') = 'risolta' and pg_temp.stato('dati_con_fonte_revocata') = 'risolta'
      and (v_j ->> 'risolte')::int = 2 and pg_temp.eventi('qualita.rilievo_risolto') = 2,
    v_j::text);

  -- 14. Ricomparsa: l'anomalia si riapre come nuova.
  insert into qf values ('fonti_in_conflitto', 'P2', 1);
  v_j := brain.quality_cycle('wi011b');
  perform pg_temp.rec(14, 'rilievo ricomparso: anomalia riaperta e contata come nuova',
    pg_temp.stato('fonti_in_conflitto') = 'aperta' and (v_j ->> 'nuove')::int = 1, v_j::text);

  -- 15. Nessun rilievo: tutte le anomalie di qualita si chiudono e gli scan aperti si chiudono per regola.
  delete from qf;
  v_n := brain.enqueue_quality_scan('wi011b');
  perform pg_temp.rec(15, 'nessun rilievo: anomalie chiuse, scan aperti chiusi per regola, nessun nuovo task',
    v_n = 0 and not exists (select 1 from brain.anomalies where source = 'brain.quality_findings'
                              and status in ('aperta', 'presa_in_carico', 'ignorata'))
      and pg_temp.scansioni(array['in_attesa', 'in_approvazione']) = 0
      and exists (select 1 from brain.tasks where task_type = 'qualita.scansione' and decision_note = 'Nessun rilievo: nulla da decidere.'),
    v_n::text);

  -- 16. Nessun accorpamento e nessun dato canonico cambiato.
  perform pg_temp.rec(16, 'nessun vino canonico creato o toccato, nessun candidato duplicato deciso',
    (select count(*) from catalog.wines) = v_wines and (select count(*) from catalog.duplicate_candidates) = v_dup,
    v_wines::text);

  -- 17. Il lavoro pianificato passa dalla stessa porta e restituisce un conteggio.
  insert into qf values ('annate_future', 'P2', 1);
  v_j := brain.run_job('qualita_catalogo', 'wi011b');
  perform pg_temp.rec(17, 'run_job(qualita_catalogo): accoda lo scan del rilievo nuovo',
    (v_j ->> 'accodati')::int = 1, v_j::text);

  -- 18. Esecutore obbligatorio.
  perform pg_temp.rec(18, 'senza esecutore identificato il ciclo e lo scan rifiutano (22023)',
    pg_temp.prova($q$select brain.quality_cycle('')$q$) = '22023'
      and pg_temp.prova($q$select brain.enqueue_quality_scan(null)$q$) = '22023', '');

  -- 19. Non sono porte client.
  perform pg_temp.rec(19, 'ciclo, scan e supporti non sono eseguibili da anon, authenticated, service_role',
    not exists (select 1 from (values ('brain.quality_cycle(text)'), ('brain.enqueue_quality_scan(text)'),
                                      ('brain.quality_titolo(text)'), ('brain.quality_suggerimento(text)'),
                                      ('brain.close_if_allowed_core(text,uuid,uuid)')) f(sig),
                       unnest(array['anon', 'authenticated', 'service_role']) r(ruolo)
                 where has_function_privilege(r.ruolo, f.sig, 'execute')), '');

  -- 20. Gli scan non sono approvati da soli: un task di analisi richiede approvazione.
  perform pg_temp.rec(20, 'il task di analisi richiede approvazione umana (requires_approval)',
    not exists (select 1 from brain.tasks where task_type = 'qualita.scansione' and not requires_approval), '');
end $$;

select id, descrizione, passed, detail from esiti order by id;

rollback;
