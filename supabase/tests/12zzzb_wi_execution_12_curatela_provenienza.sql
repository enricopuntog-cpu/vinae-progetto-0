-- WI-EXECUTION-12 / Fase B — curatela della provenienza delle schede utente condivise (griglia 12zzzb).
--
-- Prova, sul database costruito dalle migrazioni, che:
--   * una scheda condivisa incompleta, su cui altri utenti hanno bottiglie, non resta bloccata per sempre: il CURATORE
--     la completa dalla porta `catalogo_admin_azione('scheda_provenienza_correggi')`, con motivazione obbligatoria,
--     coppia (paese, regione) valida e traccia prima/dopo nel registro del catalogo;
--   * le dichiarazioni discordanti di piu utenti sulla stessa identita sono visibili al curatore una per territorio e
--     SOLO se l'utente ha dato il consenso; senza consenso non c'e nulla da vedere;
--   * un utente comune (anche il creatore) non sovrascrive una scheda completa, e nessuno tranne l'admin chiama le porte;
--   * la correzione non tocca gli annunci esistenti (id, prezzo, stato), le bottiglie, le note personali ne l'identita
--     canonica (catalog.wines), e dopo la correzione la bottiglia dell'altro utente si puo mettere in vendita;
--   * le regioni omonime non si confondono: un nome ambiguo senza paese e rifiutato.
--
-- Esecuzione: SOLO su uno stack Supabase locale o su un branch usa e getta. Il guard rifiuta qualunque database con un
-- utente Auth reale (email non `.test`). Tutto avviene in una transazione chiusa da ROLLBACK. Nel gate CI la esegue
-- `12g_ci_run.sh`, dopo la griglia 12zzza.
--
-- Output: una riga per invariante `id, descrizione, passed, detail`.

begin;

do $$
begin
  if exists (select 1 from auth.users where email not like '%.test') then
    raise exception 'Guard 12zzzb: il database contiene utenti reali, griglia rifiutata.';
  end if;
end $$;

insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, recovery_token, email_change_token_new, email_change
)
select
  '00000000-0000-0000-0000-000000000000',
  ('e1200000-0000-4000-8000-00000000000' || n)::uuid,
  'authenticated', 'authenticated',
  'u0' || n || '@grid-wiexec12.test', '', now(),
  '{"provider":"email","providers":["email"]}'::jsonb,
  jsonb_build_object('username', 'gridcur_u0' || n, 'dob', '1985-01-01'),
  now(), now(), '', '', '', ''
from generate_series(1, 5) as n;

create temp table esiti_12zzzb (
  id int primary key,
  descrizione text not null,
  passed boolean,
  detail text not null
) on commit drop;

create function pg_temp.val(p_uid uuid, p_role text, p_sql text)
returns text
language plpgsql as $f$
declare v text;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), true);
    perform set_config('request.jwt.claims',
      jsonb_strip_nulls(jsonb_build_object('sub', p_uid, 'role', p_role))::text, true);
    execute format('set local role %I', p_role);
    execute p_sql into v;
    execute 'reset role';
    return coalesce(v, '');
  exception when others then
    execute 'reset role';
    return sqlstate || '|' || sqlerrm;
  end;
end $f$;

create function pg_temp.scrivi(p_uid uuid, p_role text, p_sql text)
returns text
language plpgsql as $f$
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), true);
    perform set_config('request.jwt.claims',
      jsonb_strip_nulls(jsonb_build_object('sub', p_uid, 'role', p_role))::text, true);
    execute format('set local role %I', p_role);
    execute p_sql;
    execute 'reset role';
    return '';
  exception when others then
    execute 'reset role';
    return sqlstate || '|' || sqlerrm;
  end;
end $f$;

-- Una bottiglia in Cantina dalla porta pubblica; p_consenso = 'manuale' invia la dichiarazione al catalogo.
create function pg_temp.agg(
  p_uid uuid, p_produttore text, p_nome text, p_annata integer,
  p_regione text, p_paese text, p_chiave text, p_consenso text default null
) returns text language sql as $f$
  select pg_temp.val(p_uid, 'authenticated', format(
    'select (public.cellar_bottiglie_aggiungi(%L, %L, %s, %L, ''Rosso'', ''0,75 L'', 1, %L, ''privata'', ''{}''::text[], null, null, %L, null, %L, null)->>''wineId'')',
    p_produttore, p_nome, p_annata, p_regione, p_chiave, p_consenso, p_paese));
$f$;

create function pg_temp.scheda(p_wine text) returns text language sql as $f$
  select coalesce(w.paese, '-') || '/' || coalesce(w.regione, '-') from public.wines w where w.id::text = p_wine;
$f$;

create function pg_temp.correggi(p_uid uuid, p_role text, p_wine text, p_paese text, p_regione text, p_nota text)
returns text language sql as $f$
  select pg_temp.val(p_uid, p_role, format(
    'select public.catalogo_admin_azione(''scheda_provenienza_correggi'', jsonb_build_object(''wine_id'', %L, ''paese'', %L, ''regione'', %L), %L)::text',
    p_wine, p_paese, p_regione, p_nota));
$f$;

do $$
declare
  u1 constant uuid := 'e1200000-0000-4000-8000-000000000001';   -- creatore
  u2 constant uuid := 'e1200000-0000-4000-8000-000000000002';   -- dichiara FR/Bordeaux con consenso
  u3 constant uuid := 'e1200000-0000-4000-8000-000000000003';   -- dichiara IT/Toscana con consenso
  u4 constant uuid := 'e1200000-0000-4000-8000-000000000004';   -- dichiara IT/Piemonte SENZA consenso
  ad constant uuid := 'e1200000-0000-4000-8000-000000000005';   -- curatore admin
  w text; w2 text; v text; v2 text; v3 text;
  n_cat bigint; n_note bigint; n_ev bigint; n_sub bigint;
  l_id uuid; l_prezzo integer; l_stato text;
  elenco jsonb;
begin
  insert into public.user_roles (user_id, role) values (ad, 'admin');
  update catalog.intake_settings set user_proposals_enabled = true;
  select count(*) into n_cat from catalog.wines;

  -- Scheda incompleta del creatore, con quattro possessori; tre dichiarano un territorio, due con il consenso.
  w := pg_temp.agg(u1, 'Domaine Curato', 'Cuvee Alfa', 2018, '', null, 'cur12-0001');
  v := pg_temp.agg(u2, 'Domaine Curato', 'Cuvee Alfa', 2018, 'Bordeaux', 'FR', 'cur12-0002', 'manuale');
  v2 := pg_temp.agg(u3, 'Domaine Curato', 'Cuvee Alfa', 2018, 'Toscana', 'IT', 'cur12-0003', 'manuale');
  v3 := pg_temp.agg(u4, 'Domaine Curato', 'Cuvee Alfa', 2018, 'Piemonte', 'IT', 'cur12-0004');

  -- 1. Il curatore vede la scheda incompleta, i quattro possessori e due dichiarazioni (solo quelle con consenso).
  elenco := (pg_temp.val(ad, 'authenticated', $q$select public.catalogo_admin_schede_provenienza('da_risolvere', 1, 20)::text$q$))::jsonb;
  insert into esiti_12zzzb values (1,
    'il curatore vede la scheda incompleta con 4 possessori e le sole due dichiarazioni con consenso (FR/Bordeaux e IT/Toscana, non il Piemonte)',
    w = pg_temp.agg(u1, 'Domaine Curato', 'Cuvee Alfa', 2018, '', null, 'cur12-0005')
      and (elenco ->> 'totale')::int = 1
      and (elenco -> 'righe' -> 0 ->> 'possessori')::int = 4
      and (elenco -> 'righe' -> 0 ->> 'incompleta')::boolean
      and jsonb_array_length(elenco -> 'righe' -> 0 -> 'dichiarazioni') = 2
      and elenco::text like '%Bordeaux%' and elenco::text like '%Toscana%' and elenco::text not like '%Piemonte%',
    left(elenco::text, 300));

  -- 2. Nessun identificativo di utente esce dalla lettura.
  insert into esiti_12zzzb values (2,
    'la lettura non espone chi ha creato la scheda ne chi ha dichiarato (nessun uuid di utente, nessun creato_da)',
    elenco::text not like '%e1200000-0000-4000-8000-00000000000%' and elenco::text not like '%creato_da%',
    '');

  -- 3. Autorizzazioni: solo l'admin legge e corregge; anon e utenti comuni sono respinti.
  insert into esiti_12zzzb values (3,
    'utente comune e anon non leggono ne correggono (42501); filtro non valido rifiutato (22023)',
    pg_temp.val(u1, 'authenticated', $q$select public.catalogo_admin_schede_provenienza('da_risolvere', 1, 20)::text$q$) like '42501|%'
      and pg_temp.val(null, 'anon', $q$select public.catalogo_admin_schede_provenienza('da_risolvere', 1, 20)::text$q$) like '42501|%'
      and pg_temp.correggi(u1, 'authenticated', w, 'IT', 'Toscana', 'Motivo sufficientemente lungo') like '42501|%'
      and pg_temp.correggi(null, 'anon', w, 'IT', 'Toscana', 'Motivo sufficientemente lungo') like '42501|%'
      and pg_temp.val(ad, 'authenticated', $q$select public.catalogo_admin_schede_provenienza('tutte', 1, 20)::text$q$) like '22023|%',
    '');

  -- 4. Un altro utente non sovrascrive; la dichiarazione resta nota privata; l'annuncio non si crea.
  v := pg_temp.val(u2, 'authenticated', format(
    $q$select public.cellar_vino_provenienza_completa((select slug from public.wines where id = %L::uuid), 'FR', 'Bordeaux')->>'stato'$q$, w));
  v2 := pg_temp.scrivi(null, 'postgres', format(
    $q$insert into public.listings (slug, seller_id, bottle_unit_id, stato, prezzo_cents, immagini, published_at)
       select 'cur12-l-u2', %L::uuid, b.id, 'attivo', 5000, array['annunci/cur12.webp'], now()
       from public.bottle_units b where b.wine_id = %L::uuid and b.owner_id = %L::uuid$q$, u2, w, u2));
  insert into esiti_12zzzb values (4,
    'prima della correzione: l''altro utente non completa la scheda (dichiarata) e non puo venderla (P0001)',
    v = 'dichiarata' and pg_temp.scheda(w) = '-/-' and v2 like 'P0001|Per mettere in vendita%',
    v || ' ## ' || left(v2, 60));

  -- 5. Correzioni non valide: nessuna scrittura.
  insert into esiti_12zzzb values (5,
    'senza motivo, con motivo breve, coppia incoerente (IT + Bordeaux), regione ambigua senza paese (Mosella), scheda inesistente: tutto rifiutato, scheda invariata',
    pg_temp.correggi(ad, 'authenticated', w, 'IT', 'Toscana', '') like '22023|%'
      and pg_temp.correggi(ad, 'authenticated', w, 'IT', 'Toscana', 'breve') like '22023|%'
      and pg_temp.correggi(ad, 'authenticated', w, 'IT', 'Bordeaux', 'Motivo sufficientemente lungo') like 'P0001|%'
      and pg_temp.correggi(ad, 'authenticated', w, '', 'Mosella', 'Motivo sufficientemente lungo') like 'P0001|%'
      and pg_temp.correggi(ad, 'authenticated', gen_random_uuid()::text, 'IT', 'Toscana', 'Motivo sufficientemente lungo') like 'P0002|%'
      and pg_temp.scheda(w) = '-/-',
    pg_temp.scheda(w));

  -- 6. Completamento verificato: il curatore completa la scheda; traccia prima/dopo con motivo e attore.
  select count(*) into n_note from public.wine_personal_notes;
  v := pg_temp.correggi(ad, 'authenticated', w, 'IT', 'Toscana', 'Etichetta verificata con due fotografie dei possessori');
  insert into esiti_12zzzb values (6,
    'il curatore completa la scheda (IT/Toscana) e il registro conserva prima, dopo, motivo e attore; le note personali non cambiano',
    v like '{%' and pg_temp.scheda(w) = 'IT/Toscana'
      and (select count(*) from public.wine_personal_notes) = n_note
      and exists (select 1 from catalog.canonical_events e
                   where e.action = 'correct_user_wine_geography' and e.entity_ref = w
                     and e.actor = 'admin:' || ad::text
                     and e.detail -> 'prima' ->> 'paese' is null
                     and e.detail -> 'dopo' ->> 'paese' = 'IT' and e.detail -> 'dopo' ->> 'regione' = 'Toscana'
                     and e.detail ->> 'motivo' like 'Etichetta verificata%'
                     and (e.detail ->> 'possessori')::int = 4),
    left(v, 120));

  -- 7. Ora l'altro utente puo vendere la propria bottiglia.
  v := pg_temp.scrivi(null, 'postgres', format(
    $q$insert into public.listings (slug, seller_id, bottle_unit_id, stato, prezzo_cents)
       select 'cur12-l-u2', %L::uuid, b.id, 'bozza', 5000
       from public.bottle_units b where b.wine_id = %L::uuid and b.owner_id = %L::uuid$q$, u2, w, u2));
  v2 := pg_temp.scrivi(null, 'postgres', $q$update public.listings set stato = 'in_revisione' where slug = 'cur12-l-u2'$q$);
  insert into esiti_12zzzb values (7,
    'dopo la correzione l''altro utente porta la propria bottiglia in revisione: la guardia di Paese e Regione non blocca piu (nessun vincolo toccato)',
    v = '' and v2 not like '%servono Paese e Regione%',
    v || ' ## ' || left(v2, 80));

  -- 8. Discordanza: dopo il completamento la dichiarazione FR/Bordeaux resta discordante, quella IT/Toscana no.
  elenco := (pg_temp.val(ad, 'authenticated', $q$select public.catalogo_admin_schede_provenienza('discordanti', 1, 20)::text$q$))::jsonb;
  insert into esiti_12zzzb values (8,
    'schede da risolvere: la scheda non e piu incompleta ma resta discordante per FR/Bordeaux; il filtro "incomplete" non la mostra piu',
    (elenco ->> 'totale')::int = 1 and (elenco -> 'righe' -> 0 ->> 'discordante')::boolean
      and not (elenco -> 'righe' -> 0 ->> 'incompleta')::boolean
      and (pg_temp.val(ad, 'authenticated', $q$select (public.catalogo_admin_schede_provenienza('incomplete', 1, 20)->>'totale')$q$)) = '0',
    left(elenco::text, 200));

  -- 9. Nemmeno il creatore sovrascrive la scheda completa, e un secondo utente neppure (conflitto conservato).
  v := pg_temp.val(u1, 'authenticated', format(
    $q$select public.cellar_vino_provenienza_completa((select slug from public.wines where id = %L::uuid), 'FR', 'Bordeaux')->>'stato'$q$, w));
  insert into esiti_12zzzb values (9,
    'il creatore non sovrascrive la scheda completa (in_conflitto): la correzione passa solo dalla curatela',
    v = 'in_conflitto' and pg_temp.scheda(w) = 'IT/Toscana', v);

  -- 10. Correzione di una provenienza ERRATA su una scheda con annuncio in corso: l'annuncio resta com'e.
  w2 := pg_temp.agg(u1, 'Domaine Errato', 'Rosso Sbagliato', 2016, 'Toscana', 'IT', 'cur12-0010');
  set local session_replication_role = replica;
  v := pg_temp.scrivi(null, 'postgres', format(
    $q$insert into public.listings (slug, seller_id, bottle_unit_id, stato, prezzo_cents, immagini, published_at)
       select 'cur12-l-err', %L::uuid, b.id, 'attivo', 7300, array['annunci/cur12.webp'], now()
       from public.bottle_units b where b.wine_id = %L::uuid$q$, u1, w2));
  set local session_replication_role = origin;
  select l.id, l.prezzo_cents, l.stato::text into l_id, l_prezzo, l_stato from public.listings l where l.slug = 'cur12-l-err';
  v2 := pg_temp.correggi(ad, 'authenticated', w2, 'FR', 'Bordeaux', 'Il produttore e di Pauillac: errore del creatore confermato');
  insert into esiti_12zzzb values (10,
    'provenienza errata corretta con un annuncio in corso: annuncio (id, prezzo, stato) invariato e la scheda collegata mostra FR/Bordeaux',
    v = '' and v2 like '{%' and pg_temp.scheda(w2) = 'FR/Bordeaux'
      and exists (select 1 from public.listings l where l.id = l_id and l.prezzo_cents = l_prezzo and l.stato::text = l_stato)
      and (select w3.paese from public.listings l join public.bottle_units b on b.id = l.bottle_unit_id
             join public.wines w3 on w3.id = b.wine_id where l.id = l_id) = 'FR',
    coalesce(v, '') || ' ## ' || left(v2, 80));

  -- 11. La correzione e tracciata due volte (prima e dopo), e una correzione identica e rifiutata.
  insert into esiti_12zzzb values (11,
    'il registro conserva IT/Toscana -> FR/Bordeaux con annunci_in_corso = 1; la stessa correzione ripetuta e rifiutata (22023)',
    exists (select 1 from catalog.canonical_events e
             where e.action = 'correct_user_wine_geography' and e.entity_ref = w2
               and e.detail -> 'prima' ->> 'paese' = 'IT' and e.detail -> 'prima' ->> 'regione' = 'Toscana'
               and e.detail -> 'dopo' ->> 'paese' = 'FR' and (e.detail ->> 'annunci_in_corso')::int = 1)
      and pg_temp.correggi(ad, 'authenticated', w2, 'FR', 'Bordeaux', 'Motivo sufficientemente lungo') like '22023|%',
    '');

  -- 12. Una scheda dello staff non si corregge da questa porta, e l'identita canonica non cambia mai.
  set local session_replication_role = replica;
  v := pg_temp.scrivi(null, 'postgres', $q$insert into public.wines (slug, produttore, nome, annata, regione, paese, tipo, provenienza)
       values ('staff-cur12-2015', 'Staff Cur', 'Riserva', 2015, 'Toscana', 'IT', 'Rosso', 'staff')$q$);
  set local session_replication_role = origin;
  insert into esiti_12zzzb values (12,
    'una scheda dello staff non si corregge dalla curatela utente (P0001) e catalog.wines resta com''era (nessuna identita canonica toccata)',
    v = '' and pg_temp.correggi(ad, 'authenticated', (select id::text from public.wines where slug = 'staff-cur12-2015'),
                                'FR', 'Bordeaux', 'Motivo sufficientemente lungo') like 'P0001|%'
      and (select count(*) from catalog.wines) = n_cat,
    '');

  -- 13. Omonimia: con il paese esplicito una regione omonima va nel paese giusto (Mosella in Germania).
  w2 := pg_temp.agg(u1, 'Riesling Omonimo', 'Cuvee Doppia', 2019, '', null, 'cur12-0020');
  v := pg_temp.correggi(ad, 'authenticated', w2, 'DE', 'Mosella', 'Vigneto in Germania, etichetta verificata');
  insert into esiti_12zzzb values (13,
    'regioni omonime: Mosella con paese DE si risolve, senza paese e ambigua (rifiutata al caso 5)',
    v like '{%' and pg_temp.scheda(w2) = 'DE/Mosella', left(v, 100));

  -- 14. La paginazione e il filtro sono limitati: nessuna lettura di tutte le schede.
  insert into esiti_12zzzb values (14,
    'p_per_pagina fuori limite si riduce a 50; la lettura e STABLE e solo per authenticated (anon non ha EXECUTE)',
    jsonb_array_length((pg_temp.val(ad, 'authenticated', $q$select public.catalogo_admin_schede_provenienza('da_risolvere', 1, 100000)->'righe'$q$))::jsonb) <= 50
      and not has_function_privilege('anon', 'public.catalogo_admin_schede_provenienza(text,integer,integer)', 'execute')
      and has_function_privilege('authenticated', 'public.catalogo_admin_schede_provenienza(text,integer,integer)', 'execute')
      and not has_function_privilege('authenticated', 'private.catalog_admin_scheda_provenienza(jsonb,text,text)', 'execute'),
    '');

  select count(*) into n_ev from catalog.canonical_events where action = 'correct_user_wine_geography';
  insert into esiti_12zzzb values (15,
    'esattamente tre correzioni registrate (la scheda incompleta, l''errata, l''omonima): nessuna scrittura da tentativi rifiutati',
    n_ev = 3, n_ev::text);

  -- 16. Ritiro del consenso: chi ritira la propria proposta toglie la dichiarazione dalla vista del curatore; la scheda gia
  --     corretta dal curatore (IT/Toscana) non cambia e le altre dichiarazioni restano. Ritirare non e un'azione di altri.
  select s.id into n_sub from catalog.contribution_submissions s where s.user_id = u3 and s.public_wine_id = w::uuid limit 1;
  v := pg_temp.val(u4, 'authenticated', format($q$select public.catalogo_proposta_ritira(%s)::text$q$, coalesce(n_sub, 0)));
  v2 := pg_temp.val(u3, 'authenticated', format($q$select public.catalogo_proposta_ritira(%s)::text$q$, coalesce(n_sub, 0)));
  elenco := (pg_temp.val(ad, 'authenticated', $q$select public.catalogo_admin_schede_provenienza('discordanti', 1, 20)::text$q$))::jsonb;
  insert into esiti_12zzzb values (16,
    'ritiro del consenso: un altro utente non puo ritirare la proposta (false), il titolare si; la dichiarazione IT/Toscana sparisce dalla vista del curatore, resta quella FR/Bordeaux e la scheda corretta non cambia',
    n_sub is not null and v = 'false' and v2 = 'true'
      and (elenco ->> 'totale')::int = 1
      and jsonb_array_length(elenco -> 'righe' -> 0 -> 'dichiarazioni') = 1
      and (elenco -> 'righe' -> 0 -> 'dichiarazioni')::text like '%Bordeaux%'
      and (elenco -> 'righe' -> 0 -> 'dichiarazioni')::text not like '%Toscana%'
      and pg_temp.scheda(w) = 'IT/Toscana'
      and not exists (select 1 from catalog.contribution_submissions s where s.id = n_sub),
    coalesce(v, '') || ' ## ' || coalesce(v2, '') || ' ## ' || left(elenco::text, 200));
end $$;

select id, descrizione, coalesce(passed, false) as passed, detail from esiti_12zzzb order by id;

rollback;
