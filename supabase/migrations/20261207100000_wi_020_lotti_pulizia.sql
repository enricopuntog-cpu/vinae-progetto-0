-- WI-020 — il limite del lotto della pulizia WI-019 va garantito qualunque sia il piano scelto dal database.
--
-- `delete … where id in (select … limit N for update skip locked)` e `delete … using (select … limit N …)` possono, con
-- un piano a ciclo annidato, rieseguire la sottoquery e prendere altre N righe a ogni giro: un lotto da 2 cancellava
-- tutte le righe idonee. Il piano dipende dalle statistiche, quindi il difetto appare e sparisce (visto sul gate DB:
-- griglia WI-019 caso 5). Le righe restavano solo quelle idonee: il difetto è il limite, non il contenuto.
--
-- La scelta delle righe diventa una CTE MATERIALIZZATA, eseguita una sola volta. Firma, privilegi, condizioni di
-- idoneità e risultato non cambiano. Nessun dato viene scritto e nessun lavoro si accende.
begin;

create or replace function brain.pulizia_temporanei(p_lotto integer default 2000, p_giri integer default 10)
returns jsonb language plpgsql set search_path = '' as $$
declare
  v_lotto integer := least(greatest(coalesce(p_lotto, 2000), 1), 10000);
  v_giri integer := least(greatest(coalesce(p_giri, 10), 1), 20);
  v_prima timestamptz := clock_timestamp() - interval '48 hours';
  v_n integer;
  v_pieno boolean;
  v_porte integer := 0;
  v_segnali integer := 0;
  v_media integer := 0;
begin
  for i in 1..v_giri loop
    with scelte as materialized (
      select x.id from private.ai_porte x where x.aperta_il < v_prima limit v_lotto for update skip locked)
    delete from private.ai_porte p using scelte where p.id = scelte.id;
    get diagnostics v_n = row_count;
    v_porte := v_porte + v_n;
    v_pieno := v_n = v_lotto;
    with scelte as materialized (
      select x.id from private.ai_segnalazioni x where x.registrata_il < v_prima limit v_lotto for update skip locked)
    delete from private.ai_segnalazioni s using scelte where s.id = scelte.id;
    get diagnostics v_n = row_count;
    v_segnali := v_segnali + v_n;
    v_pieno := v_pieno or v_n = v_lotto;
    with scadute as materialized (
      select x.bucket, x.percorso from private.media_pubblici_upload x
      where x.stato in ('riservato', 'in_validazione', 'scaduto') and x.scadenza <= clock_timestamp()
        and x.ingresso_byte = 0 and not x.uscita_incerta
      limit v_lotto for update skip locked)
    delete from private.media_pubblici_upload m using scadute
     where (m.bucket, m.percorso) = (scadute.bucket, scadute.percorso);
    get diagnostics v_n = row_count;
    v_media := v_media + v_n;
    v_pieno := v_pieno or v_n = v_lotto;
    exit when not v_pieno;
  end loop;
  return jsonb_build_object('porte_ai_rimosse', v_porte, 'segnali_ai_rimossi', v_segnali,
    'prenotazioni_media_rimosse', v_media, 'lotto', v_lotto);
end;
$$;
revoke all on function brain.pulizia_temporanei(integer, integer) from public, anon, authenticated, service_role;

commit;
