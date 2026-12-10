-- WI-EXECUTION-19 / B — porta di lettura del dizionario dei vitigni per l'interpretazione delle richieste.
--
-- Il frontend NON tiene un dizionario proprio: il dizionario chiuso (WI-EXECUTION-18 B: catalog.grape_varieties + catalog.grape_synonyms)
-- è l'unica fonte. Questa porta ne restituisce la sola parte pubblica (nome canonico + chiavi normalizzate, sinonimi compresi) a chi ha
-- una sessione, così «Shiraz» e «Syrah» sono lo stesso vitigno per il motore e per ciò che l'utente legge. Nessun dato di vino,
-- nessuna scrittura, nessuna tabella nuova, nessun trigger: l'impronta della promozione e il digest non cambiano.
create or replace function public.vitigni_dizionario()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $f$
  select coalesce(jsonb_agg(jsonb_build_object('nome', v.name, 'chiavi', v.chiavi) order by v.name), '[]'::jsonb)
    from (
      select gv.name, array_agg(gs.key order by gs.key) as chiavi
        from catalog.grape_varieties gv
        join catalog.grape_synonyms gs on gs.variety_id = gv.id
       where auth.uid() is not null
       group by gv.id, gv.name
    ) v;
$f$;

revoke all on function public.vitigni_dizionario() from public, anon, service_role;
grant execute on function public.vitigni_dizionario() to authenticated;
comment on function public.vitigni_dizionario() is
  'WI-EXECUTION-19 B. Dizionario chiuso dei vitigni (nome canonico + chiavi normalizzate, sinonimi compresi) per l''interprete delle richieste. Sola lettura, solo sessione autenticata.';


-- Vino collegato (annuncio, Cantina): oltre ai dati documentati porta anche la composizione dei vitigni documentata (stessa forma della
-- scheda canonica: livello vino/annata, vitigni dichiarati con il vitigno del dizionario e la percentuale solo se documentata, fonte,
-- licenza, attribuzione). La visibilità non cambia di una riga: stesso collegamento rivisto, stesso vino canonico visibile, stesse
-- regole di sostegno di annata e di fonte. Corpo identico alla versione di WI-EXECUTION-18 A2 salvo la chiave aggiunta.
create or replace function private.vino_collegato_documentazione(p_public_wine uuid)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to ''
as $function$
declare
  v record;
  d jsonb;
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
  d := private.vino_canonico_documentazione(v.wine_id, v.annata_id);
  return jsonb_build_object('codice', v.wine_id, 'produttore', v.produttore, 'nome', v.nome, 'annata', case when catalog.variant_documented(v.annata_id) then v.vintage_year end,
      'dati_documentati', d -> 'dati_documentati', 'vitigni', coalesce(d -> 'vitigni', '[]'::jsonb));
end;
$function$;

do $verifica$
declare
  v_fp text;
begin
  select catalog.promotion_logic_fingerprint('lwin-conservative-v1') into v_fp;
  if v_fp is distinct from '64e038526a78f44070a54498fd0ff607' then
    raise exception 'WI-EXECUTION-19 B: l''impronta della promozione è cambiata (%)', v_fp;
  end if;
end
$verifica$;

notify pgrst, 'reload schema';
