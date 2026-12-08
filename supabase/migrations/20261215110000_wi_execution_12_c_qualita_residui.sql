-- WI-EXECUTION-12 / Fase C — chiusura del ciclo di qualità dei dati (residui di WI-EXECUTION-11 B).
--
-- L'architettura (brain.anomalies, brain.quality_cycle, il task qualita.scansione) è approvata e non si ricostruisce. Una
-- verifica RED/GREEN (griglia wi012c) ha riprodotto tre perdite di informazione:
--   1. UN RILIEVO NUOVO O PEGGIORATO DURANTE UNO SCAN ASSEGNATO si perdeva. `enqueue_quality_scan` restituiva 0 perché uno scan
--      era in lavorazione, ma `quality_cycle` aveva già registrato l'anomalia: al ciclo dopo il rilievo risultava
--      «persistente» e nessun task di analisi lo avrebbe mai coperto (lo scan assegnato aveva letto lo stato precedente).
--      Ora l'anomalia `qualita_scansione_dovuta` (P3, nessun task, nessuna notifica) ricorda l'obbligo e il ciclo successivo
--      al termine dello scan crea il task; poi si chiude da sola.
--   2. IL CONTEGGIO INVARIATO NASCONDEVA ELEMENTI NUOVI. Se un elemento si risolve e un altro compare, il conteggio resta
--      uguale; gli esempi (primi dieci in ordine stabile) cambiano: ora vale come aggravamento, con l'evento
--      `qualita.rilievo_aggravato` (`elementi_nuovi`).
--   3. UN'ANOMALIA IGNORATA CON PAUSA SCADUTA veniva riaperta da `report_anomaly` ma contata come «ignorata»: nessun task. Ora è
--      un rilievo nuovo, come quando si ripresenta più grave di quando fu ignorata.
-- In più l'evidenza dell'anomalia conserva la fotografia `precedente` (conteggio ed esempi prima dell'ultimo cambiamento).
--
-- Additiva: nessuna tabella, nessuna colonna. `brain.quality_cycle` e `brain.enqueue_quality_scan` (stessa firma) ridefinite,
-- nasce `brain.quality_scan_dovuta_chiudi`. Nessuno scheduler, nessun pg_cron, nessun lavoro acceso, nessuna notifica.


create or replace function brain.quality_scan_dovuta_chiudi()
returns void language sql volatile set search_path = '' as $$
  update brain.anomalies
     set status = 'risolta', resolved_at = clock_timestamp(), responsabile = 'qualita_ciclo',
         ignored_until = null, ignored_severity = null
   where fingerprint = 'qualita_scansione_dovuta' and status in ('aperta', 'presa_in_carico', 'ignorata');
$$;
revoke all on function brain.quality_scan_dovuta_chiudi() from public, anon, authenticated, service_role;

create or replace function brain.quality_cycle(p_actor text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_rilievi jsonb;
  e jsonb;
  o brain.anomalies%rowtype;
  v_codice text;
  v_conteggio bigint;
  v_prima bigint;
  v_prec_esempi jsonb;
  v_diversi boolean;
  v_prec jsonb;
  v_fp text;
  v_codici text[] := array[]::text[];
  v_firma text := '';
  v_nuove integer := 0;
  v_persistenti integer := 0;
  v_aggravate integer := 0;
  v_in_revisione integer := 0;
  v_ignorate integer := 0;
  v_risolte integer := 0;
  r record;
begin
  if p_actor is null or length(btrim(p_actor)) = 0 or length(p_actor) > 200 then
    raise exception 'brain: serve un esecutore identificato' using errcode = '22023';
  end if;
  if not pg_try_advisory_xact_lock(hashtextextended('brain.quality_cycle', 0)) then
    return jsonb_build_object('esito', 'gia_in_corso');
  end if;
  perform set_config('lock_timeout', '3s', true);

  -- Lettura dei rilievi: se fallisce o viene annullata non si scrive nulla di parziale, si dichiara la scansione non eseguita.
  begin
    v_rilievi := brain.quality_findings();
  exception
    when query_canceled then
      perform brain.report_anomaly('qualita_scansione_non_eseguita', '', 'brain.quality_cycle', 'operativo', 'P2',
        'La scansione di qualità del catalogo non è stata eseguita', jsonb_build_object('sqlstate', '57014'),
        'Rieseguire il lavoro; se si ripete, correggere brain.quality_findings(): finché fallisce il catalogo non è sorvegliato.', true);
      return jsonb_build_object('esito', 'non_eseguita');
    when others then
      perform brain.report_anomaly('qualita_scansione_non_eseguita', '', 'brain.quality_cycle', 'operativo', 'P2',
        'La scansione di qualità del catalogo non è stata eseguita', jsonb_build_object('sqlstate', sqlstate),
        'Rieseguire il lavoro; se si ripete, correggere brain.quality_findings(): finché fallisce il catalogo non è sorvegliato.', true);
      return jsonb_build_object('esito', 'non_eseguita');
  end;

  -- La scansione è riuscita: la sua anomalia di guasto, se aperta, si chiude.
  update brain.anomalies
     set status = 'risolta', resolved_at = clock_timestamp(), responsabile = 'qualita_ciclo',
         ignored_until = null, ignored_severity = null
   where fingerprint = 'qualita_scansione_non_eseguita' and status in ('aperta', 'presa_in_carico', 'ignorata');

  for e in select x from jsonb_array_elements(v_rilievi) x order by x ->> 'severita', x ->> 'codice' loop
    v_codice := e ->> 'codice';
    v_conteggio := (e ->> 'conteggio')::bigint;
    v_fp := 'qualita_' || v_codice;
    v_codici := v_codici || v_fp;
    v_firma := v_firma || v_fp || '=' || v_conteggio::text || ';';

    select * into o from brain.anomalies a where a.fingerprint = v_fp;
    v_prec := null;
    if not found or o.status = 'risolta' then
      v_nuove := v_nuove + 1;
    else
      v_prima := coalesce((o.evidence ->> 'conteggio')::bigint, 0);
      v_prec_esempi := coalesce(o.evidence -> 'esempi', '[]'::jsonb);
      -- Stesso conteggio ma elementi diversi: se l'insieme è cambiato, qualcosa è stato risolto e qualcosa di NUOVO è comparso
      -- (gli esempi sono i primi dieci in ordine stabile). Fra due cicli il conteggio da solo non lo vedeva.
      v_diversi := v_conteggio = v_prima
        and not ((coalesce(e -> 'esempi', '[]'::jsonb) @> v_prec_esempi) and (v_prec_esempi @> coalesce(e -> 'esempi', '[]'::jsonb)));
      if v_conteggio <> v_prima or v_diversi then
        -- La fotografia precedente resta nell'evidenza: chi guarda l'anomalia vede com'era prima del cambiamento.
        v_prec := jsonb_build_object('conteggio', v_prima, 'esempi', v_prec_esempi);
      else
        v_prec := o.evidence -> 'precedente';
      end if;
      -- Un'anomalia ignorata la cui pausa è scaduta, o che si presenta più grave di quando è stata ignorata, è RIAPERTA da
      -- report_anomaly: per il ciclo è un rilievo nuovo, non un rilievo ancora ignorato.
      if o.status = 'ignorata'
         and (o.ignored_until <= clock_timestamp() or (e ->> 'severita') < o.ignored_severity) then
        v_nuove := v_nuove + 1;
      elsif o.status = 'ignorata' then
        v_ignorate := v_ignorate + 1;
      elsif v_conteggio > v_prima or v_diversi then
        v_aggravate := v_aggravate + 1;
        perform brain.record_event('qualita.rilievo_aggravato', 'brain', o.correlation_id,
          'qualita_aggravato:' || v_fp || ':' || v_conteggio::text || ':'
            || md5(coalesce(e -> 'esempi', '[]'::jsonb)::text), 'anomalia', o.id::text,
          jsonb_build_object('codice', v_codice, 'conteggio_da', v_prima, 'conteggio_a', v_conteggio,
                             'elementi_nuovi', v_diversi));
      elsif o.status = 'presa_in_carico' then
        v_in_revisione := v_in_revisione + 1;
      else
        v_persistenti := v_persistenti + 1;
      end if;
    end if;

    perform brain.report_anomaly(v_fp, '', 'brain.quality_findings', 'catalogo', e ->> 'severita',
      brain.quality_titolo(v_codice),
      jsonb_build_object('conteggio', v_conteggio, 'esempi', coalesce(e -> 'esempi', '[]'::jsonb))
        || case when v_prec is not null then jsonb_build_object('precedente', v_prec) else '{}'::jsonb end,
      brain.quality_suggerimento(v_codice), true);
  end loop;

  -- Un rilievo non più presente chiude la sua anomalia (anche se ignorata): l'esito è un fatto, non una decisione.
  for r in
    update brain.anomalies a
       set status = 'risolta', resolved_at = clock_timestamp(), responsabile = 'qualita_ciclo',
           ignored_until = null, ignored_severity = null
     where a.source = 'brain.quality_findings' and a.status in ('aperta', 'presa_in_carico', 'ignorata')
       and not (a.fingerprint = any (v_codici))
    returning a.id, a.fingerprint, a.correlation_id
  loop
    v_risolte := v_risolte + 1;
    perform brain.record_event('qualita.rilievo_risolto', 'brain', r.correlation_id,
      'qualita_risolto:' || r.fingerprint || ':' || r.id::text || ':' || (now() at time zone 'utc')::date::text,
      'anomalia', r.id::text, jsonb_build_object('codice', substr(r.fingerprint, 9)));
  end loop;

  return jsonb_build_object('esito', 'completato', 'rilievi', jsonb_array_length(v_rilievi), 'nuove', v_nuove,
    'persistenti', v_persistenti, 'aggravate', v_aggravate, 'in_revisione', v_in_revisione, 'ignorate', v_ignorate,
    'risolte', v_risolte, 'firma', md5(v_firma));
end;
$$;

revoke all on function brain.quality_cycle(text) from public, anon, authenticated, service_role;

create or replace function brain.enqueue_quality_scan(p_actor text)
returns integer language plpgsql volatile security definer set search_path = '' as $$
declare
  v_ciclo jsonb;
  v_chiave text;
  v_dovuta boolean;
  v record;
begin
  if p_actor is null or length(btrim(p_actor)) = 0 then
    raise exception 'brain: serve un esecutore identificato' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('brain.quality_scan', 0));
  v_ciclo := brain.quality_cycle(p_actor);
  if v_ciclo ->> 'esito' <> 'completato' then
    return 0;
  end if;

  -- Nessun rilievo: nulla da decidere, gli scan ancora aperti (e non in lavorazione) si chiudono per regola.
  if (v_ciclo ->> 'rilievi')::integer = 0 then
    perform brain.quality_scan_dovuta_chiudi();
    for v in select t.id from brain.tasks t
              where t.task_type = 'qualita.scansione' and t.status in ('in_attesa', 'in_approvazione')
              order by t.id for update skip locked
    loop
      perform brain.close_task_by_rule(v.id, 'Nessun rilievo: nulla da decidere.');
    end loop;
    return 0;
  end if;

  -- Una scansione già DOVUTA da un ciclo precedente (rilievo nuovo o peggiorato mentre un'altra era in lavorazione) non si
  -- perde: l'anomalia `qualita_scansione_dovuta` la ricorda finché il task non nasce.
  v_dovuta := exists (select 1 from brain.anomalies a
                       where a.fingerprint = 'qualita_scansione_dovuta' and a.status in ('aperta', 'presa_in_carico'));

  -- Solo rilievi persistenti, in revisione o ignorati e nessuna scansione dovuta: sono già anomalie, un altro task non servirebbe.
  if (v_ciclo ->> 'nuove')::integer + (v_ciclo ->> 'aggravate')::integer = 0 and not v_dovuta then
    return 0;
  end if;

  -- Uno scan in lavorazione non si interrompe: il suo esito resta valido per quel che aveva letto. Ma ciò che è nuovo o
  -- peggiorato adesso NON è coperto da quello scan: si registra come dovuto e il ciclo successivo al suo termine lo crea.
  if exists (select 1 from brain.tasks t where t.task_type = 'qualita.scansione' and t.status = 'assegnato') then
    if (v_ciclo ->> 'nuove')::integer + (v_ciclo ->> 'aggravate')::integer > 0 then
      perform brain.report_anomaly('qualita_scansione_dovuta', '', 'brain.quality_cycle', 'operativo', 'P3',
        'Una nuova scansione di qualità è dovuta: un rilievo è comparso o è peggiorato durante quella in lavorazione',
        jsonb_build_object('conteggio', (v_ciclo ->> 'nuove')::integer + (v_ciclo ->> 'aggravate')::integer),
        'Nessuna azione: la scansione nasce da sola al termine di quella in lavorazione.', true);
    end if;
    return 0;
  end if;

  -- Gli scan ancora in attesa o in approvazione sono superati dal nuovo: non restano code di approvazioni obsolete.
  for v in select t.id from brain.tasks t
            where t.task_type = 'qualita.scansione' and t.status in ('in_attesa', 'in_approvazione')
            order by t.id for update skip locked
  loop
    perform brain.close_task_by_rule(v.id, 'Sostituita da una scansione più recente.');
  end loop;

  -- La chiave porta data e firma dei rilievi: lo stesso stato non crea due task, un cambiamento sì.
  v_chiave := 'qualita:' || (now() at time zone 'utc')::date::text || ':' || (v_ciclo ->> 'firma');
  perform brain.enqueue_task('qualita.scansione', 'Scansione di qualità del catalogo ' || (now() at time zone 'utc')::date::text,
    3, jsonb_build_object('nuove', (v_ciclo ->> 'nuove')::integer, 'aggravate', (v_ciclo ->> 'aggravate')::integer),
    v_chiave, true, null);
  perform brain.quality_scan_dovuta_chiudi();
  return 1;
end;
$$;

