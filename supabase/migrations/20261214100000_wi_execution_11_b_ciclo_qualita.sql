-- WI-EXECUTION-11, blocco B — qualità dei dati autonoma: il ciclo di scansione non dipende più dalla decisione sul task.
--
-- Il difetto. `brain.enqueue_quality_scan` rifiutava una nuova scansione finché ne esisteva una `in_approvazione`
-- (e `close_if_allowed_core` chiudeva uno scan solo se non restava alcun rilievo). Una scansione in attesa di un
-- curatore bloccava quindi per sempre le successive: i rilievi nuovi o peggiorati non emergevano mai, e il task restava
-- l'unico modo di sapere se un problema fosse aperto, persistente o risolto.
--
-- La correzione, senza nuove tabelle e senza nuovi lavori:
--   * il CICLO (`brain.quality_cycle`) è un'osservazione deterministica: legge `brain.quality_findings()` e registra ogni
--     rilievo come anomalia di `brain.anomalies` (`qualita_<codice>`), riusando `brain.report_anomaly` (impronta, ricorrenze,
--     riapertura, aggravamento di gravità, task `anomalia.verifica` per P0/P1, nessun evento per le sole ricorrenze). Per
--     ogni rilievo distingue nuova / persistente / aggravata (conteggio salito) / in revisione (`presa_in_carico`);
--     un rilievo non più presente chiude la sua anomalia (anche se ignorata) e lascia un evento.
--   * il TASK di analisi (`qualita.scansione`, per il curatore, con approvazione) nasce solo quando qualcosa è NUOVO o
--     PEGGIORATO, non è bloccato da uno scan già in approvazione (lo sostituisce: il vecchio si chiude per regola) e non
--     nasce quando i rilievi sono solo persistenti o in revisione. Senza rilievi, gli scan aperti si chiudono per regola.
--   * una scansione che non riesce (errore, annullamento) non lascia stato a metà: il ciclo si interrompe PRIMA di scrivere,
--     apre l'anomalia `qualita_scansione_non_eseguita` (P2) e la chiude al primo ciclo riuscito; il giro dopo riprova.
--   * un solo ciclo alla volta (lock advisory): il secondo chiamante riceve `gia_in_corso`.
--   * non decide, non accorpa duplicati, non tocca il catalogo canonico, non invia nulla: solo anomalie, eventi e task.
--
-- Additiva: nessuna tabella, nessuna colonna. Cambiano `brain.enqueue_quality_scan` e `brain.close_if_allowed_core`
-- (create or replace, stessa firma) e nasce `brain.quality_cycle`. Il lavoro `qualita_catalogo` resta lo stesso.

-- 1. Il ciclo ------------------------------------------------------------------------------------------------------------
create or replace function brain.quality_titolo(p_codice text)
returns text language sql immutable set search_path = '' as $$
  select case p_codice
    when 'duplicati_aperti' then 'Possibili duplicati del catalogo da decidere'
    when 'omonimi_attivi' then 'Vini omonimi attivi nel catalogo'
    when 'conflitti_nativi' then 'Conflitti fra vini nativi e codici LWIN'
    when 'canonici_non_piu_live' then 'Vini canonici la cui fonte non è più Live'
    when 'nativi_senza_annata' then 'Vini nativi senza annata'
    when 'produttori_senza_paese' then 'Produttori attivi senza paese'
    when 'proposte_incoerenti' then 'Proposte al catalogo con contatori incoerenti'
    when 'importazioni_ferme' then 'Importazioni del catalogo ferme'
    when 'proposte_in_quarantena' then 'Proposte al catalogo in quarantena'
    when 'annate_future' then 'Annate dichiarate nel futuro'
    when 'fonti_in_conflitto' then 'Fonti in conflitto sullo stesso attributo'
    when 'dati_con_fonte_revocata' then 'Dati accettati da una fonte non più autorizzata'
    else 'Rilievo di qualità del catalogo: ' || p_codice
  end;
$$;

create or replace function brain.quality_suggerimento(p_codice text)
returns text language sql immutable set search_path = '' as $$
  select case p_codice
    when 'duplicati_aperti' then 'Decidere le coppie dalla coda «possibili duplicati»: mai un accorpamento automatico.'
    when 'omonimi_attivi' then 'Verificare che gli omonimi siano identità diverse.'
    when 'conflitti_nativi' then 'Associare il LWIN, dichiarare l''omonimia o ritirare il nativo prima di promuovere.'
    when 'canonici_non_piu_live' then 'Rivedere l''aggiornamento LWIN: accorpare o ritirare con motivo, mai in automatico.'
    when 'nativi_senza_annata' then 'Aggiungere l''annata solo se dichiarata da una fonte.'
    when 'produttori_senza_paese' then 'Completare il paese con una rivendicazione documentata.'
    when 'proposte_incoerenti' then 'Controllare il contatore delle proposte indicate.'
    when 'importazioni_ferme' then 'Riconciliare l''importazione secondo il runbook.'
    when 'proposte_in_quarantena' then 'Rilasciare o respingere dalla quarantena del catalogo.'
    when 'annate_future' then 'Correggere l''annata con la fonte: un''annata futura non esiste.'
    when 'fonti_in_conflitto' then 'Confrontare le fonti sullo stesso attributo e accettarne una sola.'
    when 'dati_con_fonte_revocata' then 'Ritirare o sostituire i dati della fonte non più autorizzata.'
    else 'Verificare i riferimenti indicati.'
  end;
$$;

create or replace function brain.quality_cycle(p_actor text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_rilievi jsonb;
  e jsonb;
  o brain.anomalies%rowtype;
  v_codice text;
  v_conteggio bigint;
  v_prima bigint;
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
    if not found or o.status = 'risolta' then
      v_nuove := v_nuove + 1;
    else
      v_prima := coalesce((o.evidence ->> 'conteggio')::bigint, 0);
      if o.status = 'ignorata' then
        v_ignorate := v_ignorate + 1;
      elsif v_conteggio > v_prima then
        v_aggravate := v_aggravate + 1;
        perform brain.record_event('qualita.rilievo_aggravato', 'brain', o.correlation_id,
          'qualita_aggravato:' || v_fp || ':' || v_conteggio::text, 'anomalia', o.id::text,
          jsonb_build_object('codice', v_codice, 'conteggio_da', v_prima, 'conteggio_a', v_conteggio));
      elsif o.status = 'presa_in_carico' then
        v_in_revisione := v_in_revisione + 1;
      else
        v_persistenti := v_persistenti + 1;
      end if;
    end if;

    perform brain.report_anomaly(v_fp, '', 'brain.quality_findings', 'catalogo', e ->> 'severita',
      brain.quality_titolo(v_codice),
      jsonb_build_object('conteggio', v_conteggio, 'esempi', coalesce(e -> 'esempi', '[]'::jsonb)),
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
revoke all on function brain.quality_titolo(text) from public, anon, authenticated, service_role;
revoke all on function brain.quality_suggerimento(text) from public, anon, authenticated, service_role;

-- 2. Il task di analisi: nasce quando qualcosa è nuovo o peggiorato, non è più bloccato da uno scan in approvazione -------
create or replace function brain.enqueue_quality_scan(p_actor text)
returns integer language plpgsql volatile security definer set search_path = '' as $$
declare
  v_ciclo jsonb;
  v_chiave text;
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
    for v in select t.id from brain.tasks t
              where t.task_type = 'qualita.scansione' and t.status in ('in_attesa', 'in_approvazione')
              order by t.id for update skip locked
    loop
      perform brain.close_task_by_rule(v.id, 'Nessun rilievo: nulla da decidere.');
    end loop;
    return 0;
  end if;

  -- Solo rilievi persistenti, in revisione o ignorati: sono già anomalie, un altro task non servirebbe a nulla.
  if (v_ciclo ->> 'nuove')::integer + (v_ciclo ->> 'aggravate')::integer = 0 then
    return 0;
  end if;

  -- Uno scan in lavorazione non si interrompe: il suo esito resta valido per quel che aveva letto.
  if exists (select 1 from brain.tasks t where t.task_type = 'qualita.scansione' and t.status = 'assegnato') then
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
  return 1;
end;
$$;

-- 3. La chiusura consentita: uno scan superato da uno più recente non serve una decisione --------------------------------
create or replace function brain.close_if_allowed_core(p_agent text, p_task uuid, p_lease uuid)
returns text language plpgsql volatile set search_path = '' as $$
declare
  t brain.tasks%rowtype;
begin
  t := brain.lease_task(p_agent, p_task, p_lease);
  if t.task_type = 'catalogo.proposta' and not exists (select 1 from catalog.contributions c
       where c.id = (t.payload ->> 'contributo_id')::bigint and c.status = 'aperta') then
    perform brain.close_task_by_rule(p_task, 'La proposta è già stata decisa o ritirata.');
  elsif t.task_type = 'qualita.scansione' and jsonb_array_length(brain.quality_findings()) = 0 then
    perform brain.close_task_by_rule(p_task, 'Nessun rilievo: nulla da decidere.');
  elsif t.task_type = 'qualita.scansione' and exists (select 1 from brain.tasks n
       where n.task_type = 'qualita.scansione' and n.id <> t.id and n.created_at > t.created_at
         and n.status in ('in_attesa', 'assegnato', 'in_approvazione')) then
    perform brain.close_task_by_rule(p_task, 'Sostituita da una scansione più recente.');
  elsif t.task_type = 'ricerca.verifica' and not exists (select 1 from catalog.attribute_claims c
       where c.id = (t.payload ->> 'rivendicazione_id')::bigint and c.status = 'proposed') then
    perform brain.close_task_by_rule(p_task, 'La rivendicazione è già stata decisa.');
  elsif t.task_type = 'autenticita.verifica' and not exists (select 1 from private.autenticita_richieste r
       where r.id = (t.payload ->> 'richiesta_id')::uuid and r.stato <> 'chiusa') then
    perform brain.close_task_by_rule(p_task, 'La richiesta è già stata chiusa.');
  else
    raise exception 'brain: chiusura non consentita, serve una decisione' using errcode = '42501';
  end if;
  return 'annullato';
end;
$$;
