-- WI-EXECUTION-19 / C — la cronologia del Sommelier ricorda se uno scambio è nato con il costo d'acquisto personale nel contesto.
--
-- Problema. Con il consenso al costo (WI-EXECUTION-18 F) il costo può finire nel blocco economico inviato al modello e, tramite la
-- risposta, nel testo salvato. Se il consenso viene poi tolto, le battute successive rileggevano comunque lo storico: la risposta
-- che cita il costo tornava al modello. La cronologia che l'utente VEDE non cambia (nessuna cancellazione, nessuna promessa di
-- cancellazione retroattiva); cambia solo ciò che torna al MODELLO.
--
-- Correzione, additiva:
--   * `sommelier_messaggi.con_costo` (default false): vero per le due righe di uno scambio nato con il costo nel contesto;
--   * `sommelier_scambio_registra(..., p_con_costo)` lo imposta;
--   * `sommelier_contesto_leggi(..., p_includi_costo)` esclude quelle righe, a meno che il consenso valga anche per la richiesta
--     in corso. Il tetto di righe si applica DOPO l'esclusione: il contesto non si accorcia in silenzio.
-- Le due funzioni cambiano firma con un parametro in più CON DEFAULT, quindi una Edge Function non ancora aggiornata (che chiama
-- con i soli argomenti di prima) continua a funzionare come prima. Le vecchie firme si tolgono per non lasciare un'ambiguità.
-- Nessun trigger nuovo, nessun cambio alla vista `my_sommelier_messages` (colonne chiuse: `con_costo` non è esposta).

alter table public.sommelier_messaggi add column if not exists con_costo boolean not null default false;

drop function if exists public.sommelier_scambio_registra(uuid, text, text, text);
drop function if exists private.sommelier_scambio_registra(uuid, text, text, text);
drop function if exists public.sommelier_contesto_leggi(uuid, text, integer);
drop function if exists private.sommelier_contesto_leggi(uuid, text, integer);

create function private.sommelier_scambio_registra(p_owner_id uuid, p_session_id text, p_domanda text, p_risposta text, p_con_costo boolean default false)
returns integer
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_max_messaggi constant integer := 100;   -- SOMMELIER_MAX_MESSAGES
  v_ttl          constant interval := interval '30 days';  -- SOMMELIER_HISTORY_TTL_DAYS
  v_scadenza     timestamptz := now() + v_ttl;
  v_domanda      text := btrim(coalesce(p_domanda, ''));
  v_risposta     text := btrim(coalesce(p_risposta, ''));
  v_totale       integer;
begin
  if p_owner_id is null then
    raise exception 'Proprietario richiesto.' using errcode = '22023';
  end if;
  if p_session_id !~ '^[A-Za-z0-9_-]{4,64}$' then
    raise exception 'Identificativo di sessione non valido.' using errcode = '22023';
  end if;
  if length(v_domanda) = 0 or length(v_domanda) > 2000 then
    raise exception 'Messaggio non valido.' using errcode = '22023';
  end if;
  if length(v_risposta) = 0 or length(v_risposta) > 8000 then
    raise exception 'Risposta non valida.' using errcode = '22023';
  end if;

  -- Decisione 7.9, secondo punto di controllo (il primo è nella Edge Function).
  if exists (
    select 1 from public.profiles p
    where p.id = p_owner_id and p.stato_utente = 'rimosso'
  ) then
    raise exception 'Accesso non consentito.' using errcode = '42501';
  end if;

  -- Ritenzione: le righe nate con il costo personale e già scadute non servono più a nessuno (la vista non le mostra) e contengono un dato finanziario personale:
  -- si tolgono qui, ogni volta che lo stesso proprietario scrive. Solo le righe `con_costo` scadute di QUESTO proprietario; le altre restano come da decisione dell'11 agosto
  -- (nessuna cancellazione fisica nel v0). Una conversazione abbandonata senza altre scritture non viene toccata: residuo dichiarato.
  delete from public.sommelier_messaggi m where m.owner_id = p_owner_id and m.con_costo and m.expires_at <= now();

  insert into public.sommelier_messaggi (owner_id, session_id, ruolo, contenuto, expires_at, con_costo)
  values
    (p_owner_id, p_session_id, 'utente',    v_domanda,  v_scadenza, coalesce(p_con_costo, false)),
    (p_owner_id, p_session_id, 'sommelier', v_risposta, v_scadenza, coalesce(p_con_costo, false));

  -- Come `$set: {expires_at: ...}` sul documento intero: usare la conversazione la tiene viva tutta.
  update public.sommelier_messaggi
     set expires_at = v_scadenza
   where owner_id = p_owner_id
     and session_id = p_session_id
     and expires_at <> v_scadenza;

  -- `$slice: -max_messages`: si tengono le ultime `v_max_messaggi`; l'ordine è `ordinale` (le due righe di uno scambio
  -- condividono `now()`, quindi `created_at` non basta a spezzare il pareggio).
  delete from public.sommelier_messaggi m
   where m.owner_id = p_owner_id
     and m.session_id = p_session_id
     and m.ordinale not in (
       select m2.ordinale
       from public.sommelier_messaggi m2
       where m2.owner_id = p_owner_id
         and m2.session_id = p_session_id
       order by m2.ordinale desc
       limit v_max_messaggi
     );

  select count(*) into v_totale
  from public.sommelier_messaggi m
  where m.owner_id = p_owner_id and m.session_id = p_session_id;
  return v_totale;
end;
$function$;

create function public.sommelier_scambio_registra(p_owner_id uuid, p_session_id text, p_domanda text, p_risposta text, p_con_costo boolean default false)
returns integer
language sql
security definer
set search_path = ''
as $function$
  select private.sommelier_scambio_registra($1, $2, $3, $4, $5);
$function$;

create function private.sommelier_contesto_leggi(p_owner_id uuid, p_session_id text, p_limite integer, p_includi_costo boolean default false)
returns table(ruolo public.sommelier_ruolo, contenuto text, created_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $function$
  select m.ruolo, m.contenuto, m.created_at
  from (
    select m2.ruolo, m2.contenuto, m2.created_at, m2.ordinale
    from public.sommelier_messaggi m2
    where m2.owner_id = p_owner_id
      and m2.session_id = p_session_id
      and m2.expires_at > now()
      -- uno scambio nato con il costo personale torna al modello solo se il consenso vale anche adesso
      and (p_includi_costo is true or not m2.con_costo)
    order by m2.ordinale desc
    limit greatest(coalesce(p_limite, 12), 0)
  ) m
  order by m.ordinale asc;
$function$;

create function public.sommelier_contesto_leggi(p_owner_id uuid, p_session_id text, p_limite integer, p_includi_costo boolean default false)
returns table(ruolo public.sommelier_ruolo, contenuto text, created_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $function$
  select * from private.sommelier_contesto_leggi($1, $2, $3, $4);
$function$;

-- stessi privilegi di prima: le funzioni private a nessuno, le porte pubbliche solo al ruolo di servizio
revoke all on function private.sommelier_scambio_registra(uuid, text, text, text, boolean) from public, anon, authenticated, service_role;
revoke all on function public.sommelier_scambio_registra(uuid, text, text, text, boolean) from public, anon, authenticated;
grant execute on function public.sommelier_scambio_registra(uuid, text, text, text, boolean) to service_role;
revoke all on function private.sommelier_contesto_leggi(uuid, text, integer, boolean) from public, anon, authenticated, service_role;
revoke all on function public.sommelier_contesto_leggi(uuid, text, integer, boolean) from public, anon, authenticated;
grant execute on function public.sommelier_contesto_leggi(uuid, text, integer, boolean) to service_role;

do $verifica$
declare
  v_fp text;
begin
  select catalog.promotion_logic_fingerprint('lwin-conservative-v1') into v_fp;
  if v_fp is distinct from '64e038526a78f44070a54498fd0ff607' then
    raise exception 'WI-EXECUTION-19 C: l''impronta della promozione è cambiata (%)', v_fp;
  end if;
end
$verifica$;

notify pgrst, 'reload schema';
