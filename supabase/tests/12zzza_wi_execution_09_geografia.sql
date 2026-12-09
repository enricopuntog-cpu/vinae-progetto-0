-- WI-EXECUTION-09 — geografia internazionale e bottiglia sconosciuta (griglia 12zzza).
--
-- Prova, sul database costruito dalle migrazioni, che:
--   * esistono 101 paesi e 290 regioni, con le 17 voci storiche invariate e le
--     quattro regioni italiane prima assenti (Basilicata, Calabria, Molise,
--     Valle d'Aosta);
--   * un vino di Bordeaux, Borgogna, Mosella, Rioja, California (Napa Valley),
--     Mendoza e Australia entra in Cantina dalla stessa porta che prima li
--     rifiutava, e la scheda porta paese e regione canonici;
--   * le coppie incoerenti (Italia + Bordeaux, Francia + Toscana, Germania +
--     Napa Valley) sono rifiutate prima di qualunque scrittura, e due regioni
--     omonime di paesi diversi non si confondono;
--   * i sinonimi documentati ricondotti (Piedmont, Tuscany, Burgundy, Mosel) non
--     toccano i refusi (Toscanaa resta rifiutato);
--   * una bottiglia con regione sconosciuta o paese non identificato resta nella
--     Cantina personale senza creare un falso territorio, conserva la
--     dichiarazione dell'utente solo come nota privata, e non puo diventare un
--     annuncio finche manca l'informazione;
--   * il percorso Partner continua a richiedere la regione;
--   * la tassonomia non e scrivibile da nessun ruolo client e il risolutore non
--     e una porta client;
--   * i dati precedenti sono preservati e lo staging LWIN non si e aperto.
--
-- Esecuzione: SOLO su uno stack Supabase locale o su un branch usa e getta. Il
-- guard rifiuta qualunque database con un utente Auth reale (email non `.test`).
-- Tutto avviene in una transazione chiusa da ROLLBACK. Nel gate CI la esegue
-- `12g_ci_run.sh`, prima delle fixture 12g.
--
-- WI-EXECUTION-11 (casi 35 e 39-55): un altro utente non completa la scheda condivisa (solo il creatore), la sua dichiarazione
-- resta nota privata, il conflitto non sovrascrive, Partner con Paese, porta di completamento dalla Cantina.
--
-- Output: una riga per invariante `id, descrizione, passed, detail`.

begin;

do $$
begin
  if exists (select 1 from auth.users where email not like '%.test') then
    raise exception 'Guard 12zzza: il database contiene utenti reali, griglia rifiutata.';
  end if;
end $$;

insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, recovery_token, email_change_token_new, email_change
)
select
  '00000000-0000-0000-0000-000000000000',
  ('e0900000-0000-4000-8000-00000000000' || n)::uuid,
  'authenticated', 'authenticated',
  'u0' || n || '@grid-wiexec09.test', '', now(),
  '{"provider":"email","providers":["email"]}'::jsonb,
  jsonb_build_object('username', 'gridgeo_u0' || n, 'dob', '1985-01-01'),
  now(), now(), '', '', '', ''
from generate_series(1, 2) as n;

create temp table esiti_12zzza (
  id int primary key,
  descrizione text not null,
  passed boolean not null,
  detail text not null
) on commit drop;

-- Valuta p_sql come p_role con sub p_uid; restituisce il risultato scalare, o
-- `SQLSTATE|messaggio` se la scrittura viene rifiutata.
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

-- Come `val`, ma per istruzioni che non restituiscono righe (scritture): '' se riesce, altrimenti
-- `SQLSTATE|messaggio`.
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

-- Una bottiglia in Cantina dalla porta pubblica, con i parametri geografici.
create function pg_temp.aggiungi(
  p_uid uuid, p_produttore text, p_nome text, p_annata integer,
  p_regione text, p_paese text, p_chiave text, p_dichiarata text default null
) returns text language sql as $f$
  select pg_temp.val(p_uid, 'authenticated', format(
    'select (public.cellar_bottiglie_aggiungi(%L, %L, %s, %L, ''Rosso'', ''0,75 L'', 1, %L, ''privata'', ''{}''::text[], null, null, null, null, %L, %L)->>''wineId'')',
    p_produttore, p_nome, p_annata, p_regione, p_chiave, p_paese, p_dichiarata));
$f$;

-- Lo stato geografico restituito dalla porta pubblica ('' se la scheda coincide o non c'e nulla da dichiarare).
create function pg_temp.stato(
  p_uid uuid, p_produttore text, p_nome text, p_annata integer,
  p_regione text, p_paese text, p_chiave text
) returns text language sql as $f$
  select pg_temp.val(p_uid, 'authenticated', format(
    'select (public.cellar_bottiglie_aggiungi(%L, %L, %s, %L, ''Rosso'', ''0,75 L'', 1, %L, ''privata'', ''{}''::text[], null, null, null, null, %L, null)->''geografia''->>''stato'')',
    p_produttore, p_nome, p_annata, p_regione, p_chiave, p_paese));
$f$;

-- La dichiarazione geografica privata del proprietario su un vino: 'PAESE/Regione', o '-' se non c'e.
create function pg_temp.nota(p_uid uuid, p_wine text) returns text language plpgsql as $f$
declare r text;
begin
  select n.paese_dichiarato || '/' || n.regione_dichiarata into r
  from public.wine_personal_notes n
  where n.owner_id = p_uid and n.wine_id::text = p_wine and n.paese_dichiarato is not null;
  return coalesce(r, '-');
exception when undefined_column then
  return 'ERR-colonna';
end $f$;

create function pg_temp.scheda(p_wine text) returns text language sql as $f$
  select coalesce(w.paese, '-') || '/' || coalesce(w.regione, '-')
  from public.wines w where w.id::text = p_wine;
$f$;

do $$
declare
  u1 constant uuid := 'e0900000-0000-4000-8000-000000000001';
  u2 constant uuid := 'e0900000-0000-4000-8000-000000000002';
  v text; v2 text; v3 text; w text;
  n_prima bigint;
begin
  -- 1. Consistenza del seed.
  insert into esiti_12zzza values (1,
    '101 paesi, 290 regioni, alias presenti, paesi senza regioni consentiti',
    (select count(*) from public.wine_countries) = 101
      and (select count(*) from public.wine_regions) = 290
      and (select count(*) from public.wine_region_aliases) > 0
      and (select count(*) from public.wine_country_aliases) > 0
      and exists (select 1 from public.wine_countries c
                  where not exists (select 1 from public.wine_regions r where r.paese = c.iso)),
    format('paesi=%s regioni=%s', (select count(*) from public.wine_countries), (select count(*) from public.wine_regions)));

  -- 2. Le 17 voci D2 sono invariate (nome, ordine) e col paese giusto.
  insert into esiti_12zzza values (2,
    'le 17 voci storiche restano com''erano: 16 in Italia, Champagne in Francia, stesso ordine',
    (select count(*) from public.wine_regions where paese = 'IT' and ordine between 10 and 160) = 16
      and exists (select 1 from public.wine_regions where paese = 'FR' and nome = 'Champagne' and ordine = 170)
      and (select string_agg(nome, ',' order by ordine) from public.wine_regions where paese = 'IT' and ordine < 1000)
        = 'Piemonte,Toscana,Veneto,Sicilia,Friuli-Venezia Giulia,Trentino-Alto Adige,Abruzzo,Emilia-Romagna,Lombardia,Campania,Puglia,Marche,Umbria,Liguria,Sardegna,Lazio',
    (select string_agg(nome, ',' order by ordine) from public.wine_regions where paese = 'IT' and ordine < 1000));

  -- 3. Le quattro regioni italiane assenti, e l'Italia a venti.
  insert into esiti_12zzza values (3,
    'Basilicata, Calabria, Molise e Valle d''Aosta ora esistono: l''Italia ha venti regioni',
    (select count(*) from public.wine_regions where paese = 'IT') = 20
      and (select count(*) from public.wine_regions where paese = 'IT'
           and nome in ('Basilicata', 'Calabria', 'Molise', 'Valle d''Aosta')) = 4,
    (select count(*)::text from public.wine_regions where paese = 'IT'));

  -- 4-11. Dalla porta pubblica entrano i vini internazionali.
  w := pg_temp.aggiungi(u1, 'Produttore Geo', 'Barolo Prova', 2016, 'Piemonte', 'IT', 'geo09-it-0001');
  insert into esiti_12zzza values (4, 'un vino italiano entra: IT/Piemonte',
    pg_temp.scheda(w) = 'IT/Piemonte', coalesce(w, 'null'));

  w := pg_temp.aggiungi(u1, 'Chateau Geo', 'Bordeaux Rouge', 2015, 'Bordeaux', 'FR', 'geo09-fr-0001');
  insert into esiti_12zzza values (5, 'un Bordeaux entra: FR/Bordeaux',
    pg_temp.scheda(w) = 'FR/Bordeaux', coalesce(w, 'null'));

  w := pg_temp.aggiungi(u1, 'Domaine Geo', 'Pommard', 2018, 'Burgundy', 'FR', 'geo09-fr-0002');
  insert into esiti_12zzza values (6, 'un vino della Borgogna entra, e Burgundy diventa Borgogna: FR/Borgogna',
    pg_temp.scheda(w) = 'FR/Borgogna', coalesce(w, 'null'));

  w := pg_temp.aggiungi(u1, 'Weingut Geo', 'Riesling Kabinett', 2019, 'Mosel', 'DE', 'geo09-de-0001');
  insert into esiti_12zzza values (7, 'un vino della Mosella entra: Mosel diventa Mosella, DE/Mosella',
    pg_temp.scheda(w) = 'DE/Mosella', coalesce(w, 'null'));

  w := pg_temp.aggiungi(u1, 'Bodega Geo', 'Rioja Crianza', 2017, 'Rioja', null, 'geo09-es-0001');
  insert into esiti_12zzza values (8, 'un Rioja entra senza paese, che si ricava dal nome unico: ES/Rioja',
    pg_temp.scheda(w) = 'ES/Rioja', coalesce(w, 'null'));

  w := pg_temp.aggiungi(u1, 'Winery Geo', 'Cabernet Napa Valley', 2018, 'California', 'US', 'geo09-us-0001');
  insert into esiti_12zzza values (9, 'un vino della Napa Valley entra con la sua regione, California: US/California',
    pg_temp.scheda(w) = 'US/California', coalesce(w, 'null'));

  w := pg_temp.aggiungi(u1, 'Bodega Andes', 'Malbec Reserva', 2019, 'Mendoza', 'AR', 'geo09-ar-0001');
  insert into esiti_12zzza values (10, 'un vino di Mendoza entra: AR/Mendoza',
    pg_temp.scheda(w) = 'AR/Mendoza', coalesce(w, 'null'));

  w := pg_temp.aggiungi(u1, 'Winery Barossa', 'Shiraz', 2019, 'South Australia', 'AU', 'geo09-au-0001');
  insert into esiti_12zzza values (11, 'un vino australiano entra: AU/South Australia',
    pg_temp.scheda(w) = 'AU/South Australia', coalesce(w, 'null'));

  -- 12. Le coppie incoerenti sono rifiutate PRIMA di scrivere.
  select count(*) into n_prima from public.wines;
  v  := pg_temp.aggiungi(u2, 'Incoerente 1', 'Italia Bordeaux', 2015, 'Bordeaux', 'IT', 'geo09-bad-0001');
  v2 := pg_temp.aggiungi(u2, 'Incoerente 2', 'Francia Toscana', 2015, 'Toscana', 'FR', 'geo09-bad-0002');
  v3 := pg_temp.aggiungi(u2, 'Incoerente 3', 'Germania Napa', 2015, 'Napa Valley', 'DE', 'geo09-bad-0003');
  insert into esiti_12zzza values (12,
    'Italia+Bordeaux, Francia+Toscana, Germania+Napa Valley: rifiutate con P0001, nessuna scheda nasce',
    v like 'P0001|%' and v2 like 'P0001|%' and v3 like 'P0001|%'
      and (select count(*) from public.wines) = n_prima,
    format('%s ## %s ## %s', left(v, 80), left(v2, 80), left(v3, 80)));

  -- 13. Alias deterministici: Piedmont, Tuscany, Sicily, Emilia Romagna.
  insert into esiti_12zzza values (13,
    'Piedmont, Tuscany, Sicily, Emilia Romagna si ricondotto al nome canonico (senza paese)',
    (select g.regione from private.geografia_risolvi(null, 'Piedmont') g) = 'Piemonte'
      and (select g.regione from private.geografia_risolvi(null, 'tuscany') g) = 'Toscana'
      and (select g.regione from private.geografia_risolvi(null, 'Sicily') g) = 'Sicilia'
      and (select g.regione from private.geografia_risolvi(null, 'Emilia Romagna') g) = 'Emilia-Romagna'
      and (select g.paese from private.geografia_risolvi(null, 'Piedmont') g) = 'IT',
    '');

  -- 14. Un refuso non e un sinonimo.
  insert into esiti_12zzza values (14,
    'Toscanaa e un refuso e resta rifiutato: nessuna distanza di edit',
    pg_temp.val(u1, 'postgres', $q$select (select g.regione from private.geografia_risolvi(null, 'Toscanaa') g)$q$) like 'P0001|%',
    '');

  -- 15. Omonimi: Mosella esiste in Germania e in Francia.
  insert into esiti_12zzza values (15,
    'Mosella senza paese e ambigua e viene rifiutata; con DE o FR si risolve nel proprio paese',
    pg_temp.val(u1, 'postgres', $q$select (select g.regione from private.geografia_risolvi(null, 'Mosella') g)$q$) like 'P0001|%'
      and (select g.paese || '/' || g.regione from private.geografia_risolvi('DE', 'Mosella') g) = 'DE/Mosella'
      and (select g.paese || '/' || g.regione from private.geografia_risolvi('FR', 'Mosella') g) = 'FR/Mosella'
      and (select g.paese || '/' || g.regione from private.geografia_risolvi('DE', 'Mosel') g) = 'DE/Mosella',
    '');

  -- 16. Regione sconosciuta, paese noto: resta in Cantina.
  w := pg_temp.aggiungi(u1, 'Marani Geo', 'Saperavi', 2020, '', 'GE', 'geo09-unk-0001', 'Kakheti vecchia');
  insert into esiti_12zzza values (16,
    'regione sconosciuta con paese noto: la scheda nasce GE/NULL, nessun territorio inventato',
    pg_temp.scheda(w) = 'GE/-'
      and not exists (select 1 from public.wine_regions r where r.nome ilike '%sconosciut%' or r.nome ilike '%ignot%'),
    coalesce(pg_temp.scheda(w), coalesce(w, 'null')));

  insert into esiti_12zzza values (17,
    'la dichiarazione dell''utente resta una nota privata: non entra nella tassonomia',
    (select regione_dichiarata from public.wine_personal_notes n
       where n.owner_id = u1 and n.wine_id::text = w) = 'Kakheti vecchia'
      and not exists (select 1 from public.wine_regions r where r.nome = 'Kakheti vecchia'),
    coalesce((select regione_dichiarata from public.wine_personal_notes n where n.owner_id = u1 and n.wine_id::text = w), 'nessuna nota'));

  -- 18. Paese non identificato: nessuno dei due.
  w := pg_temp.aggiungi(u1, 'Produttore Ignoto', 'Rosso Senza Terra', 2012, '', null, 'geo09-unk-0002');
  insert into esiti_12zzza values (18,
    'paese non identificato: la scheda nasce senza paese e senza regione, e la Cantina la conserva',
    pg_temp.scheda(w) = '-/-'
      and exists (select 1 from public.bottle_units b where b.wine_id::text = w and b.owner_id = u1),
    coalesce(pg_temp.scheda(w), 'null'));

  -- 19. Un testo troppo lungo o con caratteri di controllo e rifiutato.
  v := pg_temp.aggiungi(u2, 'Produttore Testo', 'Vino Lungo', 2015, '', 'GE', 'geo09-txt-0001', repeat('x', 81));
  v2 := pg_temp.aggiungi(u2, 'Produttore Testo', 'Vino Ctrl', 2015, '', 'GE', 'geo09-txt-0002', 'a' || chr(8203) || 'b');
  insert into esiti_12zzza values (19,
    'la dichiarazione oltre 80 caratteri o con caratteri invisibili e rifiutata',
    v like 'P0001|%' and v2 like 'P0001|%', format('%s ## %s', left(v, 60), left(v2, 60)));

  -- 20. Paese sconosciuto al catalogo: rifiutato (non e una regione sconosciuta).
  v := pg_temp.aggiungi(u2, 'Produttore Atlantide', 'Vino Perduto', 2015, '', 'Atlantide', 'geo09-pae-0001');
  insert into esiti_12zzza values (20,
    'un paese che non esiste nel catalogo e rifiutato',
    v like 'P0001|%', left(v, 100));

  -- 21. Idempotenza: stesso gesto = stesso esito; stesso gesto con altro paese = rifiutato.
  v  := pg_temp.val(u1, 'authenticated', $q$select (public.cellar_bottiglie_aggiungi('Chateau Geo', 'Bordeaux Rouge', 2015, 'Bordeaux', 'Rosso', '0,75 L', 1, 'geo09-fr-0001', 'privata', '{}'::text[], null, null, null, null, 'FR', null)->>'replay')$q$);
  v2 := pg_temp.val(u1, 'authenticated', $q$select (public.cellar_bottiglie_aggiungi('Chateau Geo', 'Bordeaux Rouge', 2015, 'Bordeaux', 'Rosso', '0,75 L', 1, 'geo09-fr-0001', 'privata', '{}'::text[], null, null, null, null, 'IT', null)->>'replay')$q$);
  insert into esiti_12zzza values (21,
    'lo stesso gesto e un replay; lo stesso gesto con un paese diverso non riusa la chiave',
    v = 'true' and v2 like 'P0001|%', format('replay=%s ## altro paese=%s', v, left(v2, 80)));

  -- 22. L'impronta di un gesto SENZA paese e quella di prima (compatibilita dei tentativi in volo).
  w := pg_temp.aggiungi(u1, 'Cantina Legacy', 'Vino Legacy', 2017, 'Piemonte', null, 'geo09-leg-0001');
  insert into esiti_12zzza values (22,
    'senza paese e dichiarazione l''impronta del lotto e quella storica',
    (select l.impronta from private.cellar_lotti l where l.owner_id = u1 and l.idempotency_key = 'geo09-leg-0001')
      = md5(jsonb_build_array(
          'personale'::public.inventario_classe, null::uuid, 'Cantina Legacy', 'Vino Legacy', 2017, 'Piemonte',
          'Rosso', '0,75 L', 1, 'privata'::public.bottle_unit_visibilita, '{}'::text[], null::integer, null::numeric
        )::text),
    coalesce((select l.impronta from private.cellar_lotti l where l.owner_id = u1 and l.idempotency_key = 'geo09-leg-0001'), 'nessun lotto'));

  -- 23. Il percorso commerciale (Partner) continua a richiedere la regione.
  v := pg_temp.val(u1, 'postgres', format(
    $q$select private.inventario_lotto_crea(%L::uuid, 'commerciale'::public.inventario_classe, null::uuid, 'Partner Geo', 'Vino Partner', 2018, '', 'Rosso', '0,75 L', 1, 'privata'::public.bottle_unit_visibilita, '{}'::text[], null, null, 'geo09-par-0001')::text$q$, u1));
  insert into esiti_12zzza values (23,
    'un prodotto commerciale senza regione e rifiutato: la regione resta obbligatoria per il Partner',
    v like 'P0001|%', left(v, 100));

  -- 24. Il database non permette una scheda con regione e senza paese, ne una coppia incoerente, ne una scheda staff senza regione.
  v  := pg_temp.scrivi(null, 'postgres', $q$insert into public.wines (slug, produttore, nome, annata, paese, regione, tipo) values ('geo09-inc-1', 'P', 'V', 2020, 'FR', 'Toscana', 'Rosso')$q$);
  v2 := pg_temp.scrivi(null, 'postgres', $q$insert into public.wines (slug, produttore, nome, annata, tipo) values ('geo09-staff-1', 'P', 'V2', 2020, 'Rosso')$q$);
  v3 := pg_temp.scrivi(null, 'postgres', $q$insert into public.wines (slug, produttore, nome, annata, regione, tipo) values ('geo09-der-1', 'P', 'V3', 2020, 'Basilicata', 'Rosso')$q$);
  insert into esiti_12zzza values (24,
    'FR+Toscana rifiutata dalla chiave composita (23503); scheda staff senza regione rifiutata (23514); la regione sola deriva il paese',
    v like '23503|%' and v2 like '23514|%' and v3 = ''
      and (select paese from public.wines where slug = 'geo09-der-1') = 'IT',
    format('%s ## %s ## %s', left(v, 50), left(v2, 50), left(v3, 50)));

  -- 25. Annunci: nessuna pubblicazione su un vino senza paese e regione; la bozza si.
  w := pg_temp.aggiungi(u2, 'Produttore Vendita', 'Vino Incompleto', 2014, '', null, 'geo09-sell-0001');
  v := pg_temp.scrivi(null, 'postgres', format(
    $q$insert into public.listings (slug, seller_id, bottle_unit_id, stato, prezzo_cents, immagini, published_at)
       select 'geo09-annuncio-1', %L::uuid, b.id, 'attivo', 5000, array['annunci/geo09.webp'], now()
       from public.bottle_units b where b.wine_id = %L::uuid$q$, u2, w));
  v2 := pg_temp.scrivi(null, 'postgres', format(
    $q$insert into public.listings (slug, seller_id, bottle_unit_id, stato, prezzo_cents)
       select 'geo09-bozza-1', %L::uuid, b.id, 'bozza', 5000
       from public.bottle_units b where b.wine_id = %L::uuid$q$, u2, w));
  insert into esiti_12zzza values (25,
    'un annuncio attivo su un vino senza regione e vietato (P0001); la bozza del percorso personale resta possibile',
    v like 'P0001|Per mettere in vendita%' and v2 = '', format('attivo=%s ## bozza=%s', left(v, 90), left(v2, 40)));

  -- 26. Un annuncio su un vino con paese e regione continua a essere possibile (nessun requisito nuovo per chi vende).
  w := pg_temp.aggiungi(u2, 'Produttore Vendita', 'Vino Completo', 2014, 'Toscana', 'IT', 'geo09-sell-0002');
  v := pg_temp.scrivi(null, 'postgres', format(
    $q$insert into public.listings (slug, seller_id, bottle_unit_id, stato, prezzo_cents)
       select 'geo09-bozza-2', %L::uuid, b.id, 'bozza', 5000
       from public.bottle_units b where b.wine_id = %L::uuid$q$, u2, w));
  v2 := pg_temp.scrivi(null, 'postgres', $q$update public.listings set stato = 'in_revisione' where slug = 'geo09-bozza-2'$q$);
  insert into esiti_12zzza values (26,
    'un vino con paese e regione si pubblica come prima: bozza e passaggio in revisione',
    v = '' and v2 not like '%servono Paese e Regione%', format('bozza=%s ## revisione=%s', left(v, 60), left(v2, 80)));

  -- 27. Privilegi: nessuna scrittura client sulla tassonomia, nessuna porta sul risolutore.
  insert into esiti_12zzza values (27,
    'authenticated e anon non scrivono paesi, regioni e alias; non eseguono il risolutore ne il nucleo dei lotti',
    pg_temp.scrivi(u1, 'authenticated', $q$insert into public.wine_countries (iso, nome) values ('ZZ', 'Zzz')$q$) like '42501|%'
      and pg_temp.scrivi(u1, 'authenticated', $q$insert into public.wine_regions (paese, nome) values ('IT', 'Zzz')$q$) like '42501|%'
      and pg_temp.scrivi(u1, 'authenticated', $q$update public.wine_regions set ordine = 1$q$) like '42501|%'
      and pg_temp.scrivi(u1, 'authenticated', $q$delete from public.wine_region_aliases$q$) like '42501|%'
      and pg_temp.scrivi(u1, 'authenticated', $q$insert into public.wine_country_aliases (iso, alias, fonte) values ('IT', 'Zzz', 'LWIN')$q$) like '42501|%'
      and pg_temp.scrivi(null, 'anon', $q$insert into public.wine_regions (paese, nome) values ('IT', 'Zzz')$q$) like '42501|%'
      and pg_temp.val(u1, 'authenticated', $q$select count(*) from private.geografia_risolvi('IT', 'Toscana')$q$) like '42501|%'
      and not has_function_privilege('authenticated',
        'private.inventario_lotto_crea(uuid, public.inventario_classe, uuid, text, text, integer, text, text, text, integer, public.bottle_unit_visibilita, text[], integer, timestamptz, text, text, text)', 'EXECUTE')
      and not has_function_privilege('anon',
        'public.cellar_bottiglie_aggiungi(text, text, integer, text, text, text, integer, text, public.bottle_unit_visibilita, text[], integer, timestamptz, text, text, text, text, uuid)', 'EXECUTE')
      and has_function_privilege('authenticated',
        'public.cellar_bottiglie_aggiungi(text, text, integer, text, text, text, integer, text, public.bottle_unit_visibilita, text[], integer, timestamptz, text, text, text, text, uuid)', 'EXECUTE'),
    '');

  -- 28. Lettura pubblica della geografia; wines.paese leggibile, non scrivibile da anon.
  insert into esiti_12zzza values (28,
    'anon e authenticated leggono paesi, regioni e alias; anon non scrive wines.paese',
    pg_temp.val(null, 'anon', $q$select count(*)::text from public.wine_countries$q$) = '101'
      and pg_temp.val(null, 'anon', $q$select count(*)::text from public.wine_regions$q$) = '290'
      and pg_temp.val(u1, 'authenticated', $q$select (count(*) > 0)::text from public.wine_region_aliases$q$) = 'true'
      and has_column_privilege('anon', 'public.wines', 'paese', 'SELECT')
      and not has_column_privilege('anon', 'public.wines', 'paese', 'INSERT')
      and not has_column_privilege('anon', 'public.wines', 'paese', 'UPDATE'),
    '');

  -- 29. Un solo vincolo: chiave composita validata, regione annullabile, controllo di coerenza.
  insert into esiti_12zzza values (29,
    'la chiave composita (paese, regione) esiste ed e VALIDATA; wines.regione e annullabile; il trigger che ricava il paese esiste',
    (select string_agg(c.convalidated::text, ',' order by c.conname) from pg_constraint c
       where c.conrelid = 'public.wines'::regclass and c.conname in ('wines_paese_fkey', 'wines_paese_regione_fkey')) = 'true,true'
      and not exists (select 1 from pg_constraint c where c.conrelid = 'public.wines'::regclass and c.conname = 'wines_regione_fkey')
      and not exists (select 1 from pg_constraint c where c.conrelid = 'public.wines'::regclass and c.conname = 'wines_geografia_coerente')
      and exists (select 1 from pg_trigger t where t.tgrelid = 'public.wines'::regclass and t.tgname = 'wines_geografia_deriva' and not t.tgisinternal)
      and (select is_nullable from information_schema.columns where table_schema = 'public' and table_name = 'wines' and column_name = 'regione') = 'YES',
    '');

  -- 30. Preservazione dei dati precedenti: nessuna scheda con regione e senza paese; nessuna scheda staff senza regione.
  insert into esiti_12zzza values (30,
    'nessuna scheda con regione e senza paese; nessuna scheda staff senza regione; nessun vino perso',
    not exists (select 1 from public.wines where regione is not null and paese is null)
      and not exists (select 1 from public.wines where regione is null and provenienza <> 'utente'),
    '');

  -- 31. Il catalogo canonico e lo staging non si sono aperti.
  insert into esiti_12zzza values (31,
    'nessun ruolo client legge lo staging LWIN o il catalogo canonico; i vini canonici restano zero',
    not has_table_privilege('authenticated', 'catalog.source_records', 'SELECT')
      and not has_table_privilege('anon', 'catalog.source_records', 'SELECT')
      and not has_table_privilege('authenticated', 'catalog.territories', 'SELECT')
      and (select count(*) from catalog.wines) = 0,
    '');

  -- 32. Gli indici utili ci sono.
  insert into esiti_12zzza values (32,
    'indici: wines_paese_idx, wines_regione_idx, unicita (paese, nome normalizzato)',
    exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'wines_paese_idx')
      and exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'wines_regione_idx')
      and exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'wine_regions_paese_nome_key'),
    '');
  -- 33-38. Correzioni dalla revisione indipendente (migration 20261212120000).
  v := pg_temp.val(u1, 'postgres', $q$select (select g.regione from private.geografia_risolvi('IT', repeat('x', 81)) g)$q$);
  insert into esiti_12zzza values (33,
    'tetto di lunghezza (80) su paese e regione: errore leggibile che non ripete il testo',
    v like 'P0001|%' and v not like '%xxxxx%'
      and pg_temp.val(u1, 'postgres', $q$select (select g.regione from private.geografia_risolvi(repeat('y', 81), 'Toscana') g)$q$) like 'P0001|%',
    left(v, 80));

  v := pg_temp.scrivi(null, 'postgres', $q$insert into public.wine_regions (paese, nome) values ('US', 'Georgia')$q$);
  insert into esiti_12zzza values (34,
    'senza paese, il nome di un paese non deduce una regione omonima; con il paese la regione si trova',
    v = ''
      and pg_temp.val(u1, 'postgres', $q$select (select g.regione from private.geografia_risolvi(null, 'Georgia') g)$q$) like 'P0001|%'
      and (select g.paese || '/' || g.regione from private.geografia_risolvi('US', 'Georgia') g) = 'US/Georgia',
    v);

  -- 35. (WI-EXECUTION-11) Una scheda utente senza regione NON viene completata da un altro utente: la completa solo il
  -- suo creatore (NULL -> valore, mai sovrascritta). Il secondo utente riusa la stessa scheda senza alterarla.
  w := pg_temp.aggiungi(u1, 'Gaja Geo', 'Barbaresco', 2016, '', null, 'geo09-fill-0001');
  v := pg_temp.aggiungi(u2, 'Gaja Geo', 'Barbaresco', 2016, 'Piemonte', 'IT', 'geo09-fill-0002');
  insert into esiti_12zzza values (35,
    'il secondo utente riusa la scheda senza regione e non la completa (resta come l''ha lasciata il creatore)',
    v = w and pg_temp.scheda(w) = '-/-',
    coalesce(pg_temp.scheda(w), 'nessuna'));

  -- 36. Una scheda staff o con regione non si cambia dalla porta utente.
  w := pg_temp.aggiungi(u2, 'Gaja Geo', 'Sori', 2015, 'Toscana', 'IT', 'geo09-fill-0004');
  v := pg_temp.aggiungi(u1, 'Gaja Geo', 'Sori', 2015, 'Piemonte', 'IT', 'geo09-fill-0005');
  insert into esiti_12zzza values (36,
    'una scheda con regione non cambia quando un altro utente porta una regione diversa',
    v = w and pg_temp.scheda(w) = 'IT/Toscana', coalesce(pg_temp.scheda(w), 'nessuna'));

  -- 37. Transizioni di un annuncio gia pubblicato: la guardia non le blocca, e la scheda non perde la regione.
  w := pg_temp.aggiungi(u2, 'Produttore Vendita', 'Vino Transizioni', 2013, 'Toscana', 'IT', 'geo09-tr-0001');
  -- L'annuncio «gia pubblicato» nasce con i trigger spenti (fotografie e flussi di pubblicazione non sono l'oggetto
  -- di questo caso): le transizioni successive passano invece da tutti i trigger.
  set local session_replication_role = replica;
  v := pg_temp.scrivi(null, 'postgres', format(
    $q$insert into public.listings (slug, seller_id, bottle_unit_id, stato, prezzo_cents, immagini, published_at)
       select 'geo09-tr-1', %L::uuid, b.id, 'attivo', 5000, array['annunci/geo09.webp'], now()
       from public.bottle_units b where b.wine_id = %L::uuid$q$, u2, w));
  set local session_replication_role = origin;
  v2 := pg_temp.scrivi(null, 'postgres', $q$update public.wines set regione = null where slug like 'produttore-vendita-vino-transizioni%'$q$);
  v3 := pg_temp.scrivi(null, 'postgres', $q$update public.listings set stato = 'riservato' where slug = 'geo09-tr-1'$q$);
  insert into esiti_12zzza values (37,
    'con un annuncio in corso la scheda non puo perdere paese e regione; attivo -> riservato resta possibile',
    v = '' and v2 like 'P0001|%annuncio in corso%' and v3 = '',
    format('%s ## %s ## %s', left(v, 60), left(v2, 80), left(v3, 60)));

  -- 38. Caratteri invisibili nella dichiarazione (escape e insieme completo).
  w := pg_temp.aggiungi(u1, 'Marani Geo', 'Rkatsiteli', 2020, '', 'GE', 'geo09-inv-0001', 'Zona ' || chr(8288) || 'x');
  v := pg_temp.aggiungi(u1, 'Marani Geo', 'Rkatsiteli', 2020, '', 'GE', 'geo09-inv-0002', 'Zona ' || chr(65279) || 'x');
  v2 := pg_temp.aggiungi(u1, 'Marani Geo', 'Rkatsiteli', 2020, '', 'GE', 'geo09-inv-0003', 'Zona ' || chr(173) || 'x');
  insert into esiti_12zzza values (38,
    'U+2060, U+FEFF e il trattino morbido nella dichiarazione sono rifiutati',
    w like 'P0001|%caratteri non ammessi%' and v like 'P0001|%caratteri non ammessi%' and v2 like 'P0001|%caratteri non ammessi%',
    format('%s ## %s ## %s', left(w, 50), left(v, 50), left(v2, 50)));

  -- 39-46. WI-EXECUTION-11 / A.2: la provenienza dichiarata da un altro utente non altera la scheda condivisa e non va persa.
  -- 39. Scheda incompleta del creatore + dichiarazione del secondo utente: scheda invariata, dichiarazione conservata.
  v := pg_temp.nota(u2, (select w2.id::text from public.wines w2 where w2.slug like 'gaja-geo-barbaresco-2016%'));
  insert into esiti_12zzza values (39,
    'il secondo utente su una scheda incompleta: scheda invariata, dichiarazione conservata nella sua nota privata, stato "dichiarata"',
    v = 'IT/Piemonte'
      and pg_temp.stato(u2, 'Gaja Geo', 'Barbaresco', 2016, 'Piemonte', 'IT', 'geo11-dich-0001') = 'dichiarata',
    v);

  -- 40. Il creatore completa la PROPRIA scheda (NULL -> valore) e dopo non si sovrascrive piu.
  w := pg_temp.aggiungi(u1, 'Gaja Geo', 'Barbaresco', 2016, 'Piemonte', 'IT', 'geo11-cre-0001');
  v := pg_temp.aggiungi(u1, 'Gaja Geo', 'Barbaresco', 2016, 'Toscana', 'IT', 'geo11-cre-0002');
  insert into esiti_12zzza values (40,
    'il creatore completa la propria scheda (NULL -> valore) e una regione successiva non la sovrascrive',
    pg_temp.scheda(w) = 'IT/Piemonte' and v = w,
    coalesce(pg_temp.scheda(w), 'nessuna'));

  -- 41. Conflitto conservato senza sovrascrittura (stessa identita, regione diversa nello stesso paese).
  w := pg_temp.aggiungi(u2, 'Gaja Geo', 'Sori', 2015, 'Toscana', 'IT', 'geo11-conf-0001');   -- gia nata nel caso 36
  insert into esiti_12zzza values (41,
    'regione diversa sulla stessa identita: scheda invariata, dichiarazione dell''altro utente in nota, stato "in_conflitto"',
    pg_temp.scheda(w) = 'IT/Toscana'
      and pg_temp.nota(u1, w) = 'IT/Piemonte'
      and pg_temp.stato(u1, 'Gaja Geo', 'Sori', 2015, 'Piemonte', 'IT', 'geo11-conf-0002') = 'in_conflitto',
    pg_temp.nota(u1, w));

  -- 42. Omonimi in paesi diversi: una sola scheda (nessun duplicato per discrepanza), la scheda non cambia, il conflitto resta.
  w := pg_temp.aggiungi(u1, 'Domaine Omonimo', 'Cuvee Doppia', 2018, 'Bordeaux', 'FR', 'geo11-omo-0001');
  v := pg_temp.stato(u2, 'Domaine Omonimo', 'Cuvee Doppia', 2018, 'Toscana', 'IT', 'geo11-omo-0002');
  insert into esiti_12zzza values (42,
    'omonimi di paesi diversi: una sola scheda, invariata (FR/Bordeaux), conflitto IT/Toscana conservato in nota',
    (select count(*) from public.wines x where x.produttore = 'Domaine Omonimo' and x.nome = 'Cuvee Doppia' and x.annata = 2018) = 1
      and pg_temp.scheda(w) = 'FR/Bordeaux' and v = 'in_conflitto' and pg_temp.nota(u2, w) = 'IT/Toscana',
    v || ' ' || coalesce(pg_temp.scheda(w), '-') || ' ' || pg_temp.nota(u2, w));

  -- 43. La dichiarazione piu recente dello stesso proprietario sostituisce la precedente (dato privato suo); la scheda resta com'e.
  v := pg_temp.stato(u2, 'Domaine Omonimo', 'Cuvee Doppia', 2018, 'Piemonte', 'IT', 'geo11-omo-0003');
  insert into esiti_12zzza values (43,
    'la seconda dichiarazione dello stesso proprietario sostituisce la prima nella sua nota (IT/Piemonte), la scheda resta FR/Bordeaux',
    pg_temp.nota(u2, w) = 'IT/Piemonte' and pg_temp.scheda(w) = 'FR/Bordeaux',
    pg_temp.nota(u2, w));

  -- 44. La dichiarazione resta privata: l'altro utente non legge la nota; nessuna bottiglia dichiarata-senza-differenza crea nota.
  insert into esiti_12zzza values (44,
    'la nota geografica e del solo proprietario (RLS) e nessuna nota nasce quando non c''e nulla da dichiarare',
    pg_temp.val(u1, 'authenticated', format(
      $q$select count(*) from public.wine_personal_notes where wine_id = %L::uuid and owner_id <> auth.uid()$q$, w)) = '0'
      and pg_temp.nota(u1, w) = '-',
    pg_temp.nota(u1, w));

  -- 45. Con il consenso la dichiarazione entra come proposta al curatore (Paese e Regione dichiarati, non verificati).
  v := pg_temp.scrivi(null, 'postgres', $q$update catalog.intake_settings set user_proposals_enabled = true$q$);
  v2 := pg_temp.val(u2, 'authenticated', $q$select (public.cellar_bottiglie_aggiungi('Domaine Omonimo', 'Cuvee Doppia', 2018, 'Toscana', 'Rosso', '0,75 L', 1, 'geo11-omo-0004', 'privata', '{}'::text[], null, null, 'manuale', null, 'IT', null)->>'catalogo')$q$);
  insert into esiti_12zzza values (45,
    'con il consenso la dichiarazione entra nella proposta (paese e regione) senza toccare la scheda condivisa',
    v2 = 'ricevuta'
      and exists (select 1 from catalog.contributions c
                  where c.identity ->> 'paese' = 'Italia' and c.identity ->> 'regione' = 'Toscana'
                    and c.identity ->> 'produttore' = 'Domaine Omonimo' and c.trust = 'dichiarato_utente')
      and pg_temp.scheda(w) = 'FR/Bordeaux',
    v2);

  -- 46. Senza consenso nessuna proposta nasce dalla dichiarazione.
  w := pg_temp.aggiungi(u1, 'Cantina Senza', 'Consenso Zero', 2019, 'Toscana', 'IT', 'geo11-nc-0001');
  v := pg_temp.stato(u2, 'Cantina Senza', 'Consenso Zero', 2019, 'Piemonte', 'IT', 'geo11-nc-0002');
  insert into esiti_12zzza values (46,
    'senza consenso nessuna proposta: la dichiarazione in conflitto resta solo nota privata',
    v = 'in_conflitto'
      and not exists (select 1 from catalog.contributions c where c.identity ->> 'produttore' = 'Cantina Senza'),
    v);

  -- 47-50. WI-EXECUTION-11 / A.4: il flusso Partner usa Paese -> Regione con la stessa risoluzione; la regione resta obbligatoria.
  set local session_replication_role = replica;
  v := pg_temp.scrivi(null, 'postgres', format(
    $q$insert into private.partners (titolare_id, invito_id, stato, ragione_sociale, nome_commerciale, partita_iva,
         sede_indirizzo, sede_cap, sede_citta, sede_provincia, email_commerciale, tipologia, attivo_dal)
       select %L::uuid, gen_random_uuid(), 'attivo', 'Geo Srl', 'Enoteca Geo', t.v, 'Via Prova 1', '12051', 'Alba', 'CN',
              'geo@grid-wiexec09.test', 'enoteca', now()
       from (select '12345678' || lpad(n::text, 3, '0') as v from generate_series(0, 999) n
             where private.partita_iva_valida('12345678' || lpad(n::text, 3, '0')) limit 1) t$q$, u1));
  set local session_replication_role = origin;
  v2 := pg_temp.val(u1, 'authenticated', $q$select (public.scorte_partner_aggiungi('Partner Geo', 'Vino Toscano', 2019, 'Toscana', 'Rosso', '0,75 L', 2, 'geo11-par-0001')->>'wineId')$q$);
  insert into esiti_12zzza values (47,
    'Partner italiano, firma storica (senza paese): il paese deriva dalla regione e la scheda nasce IT/Toscana',
    v = '' and pg_temp.scheda(v2) = 'IT/Toscana', coalesce(v, '') || ' ' || coalesce(pg_temp.scheda(v2), 'nessuna'));

  v := pg_temp.val(u1, 'authenticated', $q$select (public.scorte_partner_aggiungi('Partner Geo', 'Riesling Mosel', 2020, 'Mosella', 'Bianco', '0,75 L', 1, 'geo11-par-0002')->>'wineId')$q$);
  v2 := pg_temp.val(u1, 'authenticated', $q$select (public.scorte_partner_aggiungi('Partner Geo', 'Riesling Mosel', 2020, 'Mosella', 'Bianco', '0,75 L', 1, 'geo11-par-0003', '{}'::text[], null, 'DE')->>'wineId')$q$);
  insert into esiti_12zzza values (48,
    'Partner straniero: Mosella senza paese e ambigua (rifiutata), con DE nasce DE/Mosella',
    v like 'P0001|%' and pg_temp.scheda(v2) = 'DE/Mosella', left(v, 80) || ' ## ' || coalesce(pg_temp.scheda(v2), 'nessuna'));

  v := pg_temp.val(u1, 'authenticated', $q$select (public.scorte_partner_aggiungi('Partner Geo', 'Riesling Mosel', 2020, 'Mosella', 'Bianco', '0,75 L', 1, 'geo11-par-0004', '{}'::text[], null, 'FR')->'geografia'->>'stato')$q$);
  insert into esiti_12zzza values (49,
    'Partner: altro paese sulla stessa identita, la scheda non cambia e l''esito dice in_conflitto',
    v = 'in_conflitto' and pg_temp.scheda(v2) = 'DE/Mosella', v);

  insert into esiti_12zzza values (50,
    'Partner: la sua indicazione in conflitto resta come nota privata (FR/Mosella) e la regione resta obbligatoria',
    pg_temp.nota(u1, v2) = 'FR/Mosella'
      and pg_temp.val(u1, 'authenticated', $q$select (public.scorte_partner_aggiungi('Partner Geo', 'Senza Regione', 2020, '', 'Bianco', '0,75 L', 1, 'geo11-par-0005', '{}'::text[], null, 'DE')->>'wineId')$q$) like 'P0001|%',
    '');

  -- 51-55. WI-EXECUTION-11 / A.6: completare la provenienza di una bottiglia gia in Cantina, prima di venderla.
  w := pg_temp.aggiungi(u2, 'Cantina Vendita', 'Senza Regione', 2017, '', null, 'geo11-ven-0001');
  insert into esiti_12zzza values (51,
    'un altro utente con una bottiglia di quella scheda non la completa: nota personale, scheda invariata, stato "dichiarata"',
    pg_temp.aggiungi(u1, 'Cantina Vendita', 'Senza Regione', 2017, '', null, 'geo11-ven-0002') = w
      and pg_temp.val(u1, 'authenticated', $q$select public.cellar_vino_provenienza_completa((select slug from public.wines where produttore = 'Cantina Vendita'), 'FR', 'Bordeaux')->>'stato'$q$) = 'dichiarata'
      and pg_temp.scheda(w) = '-/-' and pg_temp.nota(u1, w) = 'FR/Bordeaux',
    pg_temp.scheda(w) || ' ' || pg_temp.nota(u1, w));

  v := pg_temp.val(u2, 'authenticated', $q$select public.cellar_vino_provenienza_completa((select slug from public.wines where produttore = 'Cantina Vendita'), 'IT', 'Toscana')->>'stato'$q$);
  insert into esiti_12zzza values (52,
    'il creatore completa la propria scheda dalla Cantina (stato coincide) e poi puo metterla in vendita; una seconda correzione non sovrascrive',
    v = 'coincide' and pg_temp.scheda(w) = 'IT/Toscana'
      and pg_temp.val(u2, 'authenticated', $q$select public.cellar_vino_provenienza_completa((select slug from public.wines where produttore = 'Cantina Vendita'), 'IT', 'Piemonte')->>'stato'$q$) = 'in_conflitto'
      and pg_temp.scheda(w) = 'IT/Toscana',
    v || ' ' || pg_temp.scheda(w));

  insert into esiti_12zzza values (53,
    'senza una bottiglia di quel vino la porta rifiuta (P0001); senza Regione rifiuta (P0001); paese non dell''elenco rifiuta',
    pg_temp.val(u2, 'authenticated', $q$select public.cellar_vino_provenienza_completa('slug-che-non-esiste', 'IT', 'Toscana')::text$q$) like 'P0001|%'
      and pg_temp.val(u2, 'authenticated', $q$select public.cellar_vino_provenienza_completa((select slug from public.wines where produttore = 'Cantina Vendita'), 'IT', '')::text$q$) like 'P0001|%'
      and pg_temp.val(u2, 'authenticated', $q$select public.cellar_vino_provenienza_completa((select slug from public.wines where produttore = 'Cantina Vendita'), 'ZZ', 'Toscana')::text$q$) like 'P0001|%',
    '');

  insert into esiti_12zzza values (54,
    'anon non esegue la porta; un utente senza bottiglie di quel vino non puo toccarlo',
    pg_temp.val(null, 'anon', $q$select public.cellar_vino_provenienza_completa((select slug from public.wines where produttore = 'Cantina Vendita'), 'IT', 'Toscana')::text$q$) like '42501|%'
      and pg_temp.val('e0900000-0000-4000-8000-000000000003', 'authenticated', $q$select public.cellar_vino_provenienza_completa((select slug from public.wines where produttore = 'Cantina Vendita'), 'IT', 'Toscana')::text$q$) not like '{%',
    '');
  -- 55. La nota personale e il Paese dichiarato restano coerenti: con la regione dichiarata invariata il Paese resta;
  -- cambiandola a mano il vecchio Paese non resta attaccato a un testo diverso.
  v := pg_temp.val(u1, 'authenticated', $q$select public.cellar_nota_vino_salva((select slug from public.wines where produttore = 'Cantina Vendita'), '{}'::text[], null, null, '', null, false, '', 'Bordeaux', 'prova')::text$q$);
  v2 := pg_temp.nota(u1, w);
  v3 := pg_temp.val(u1, 'authenticated', $q$select public.cellar_nota_vino_salva((select slug from public.wines where produttore = 'Cantina Vendita'), '{}'::text[], null, null, '', null, false, '', 'Una zona scritta a mano', 'prova')::text$q$);
  insert into esiti_12zzza values (55,
    'cellar_nota_vino_salva: regione invariata, il Paese dichiarato resta (FR/Bordeaux); regione cambiata, il Paese si azzera',
    v = '' and v2 = 'FR/Bordeaux' and v3 = '' and pg_temp.nota(u1, w) = '-',
    v || '|' || v2 || '|' || v3 || '|' || pg_temp.nota(u1, w));

end $$;

select id, descrizione, passed, detail from esiti_12zzza order by id;

rollback;
