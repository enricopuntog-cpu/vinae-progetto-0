-- Le fixture sono sintetiche e la griglia non persiste oltre il ROLLBACK.
begin;
create temp table wi018_esiti (id integer primary key, nome text, passato boolean not null);

\if :{?wi018_fix01}
do $test$
declare
  v_uid uuid := gen_random_uuid();
  v_riserva jsonb;
begin
  insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data)
  values (v_uid, 'wi018-rosso@grid.test', now(), '{"username":"wi018-rosso","dob":"1980-01-01"}');
  for i in 1..2 loop
    v_riserva := public.media_pubblici_prenota(v_uid, 'annunci', null, gen_random_uuid(), 'image/png', true);
    if v_riserva->>'stato' is distinct from 'riservato' then raise exception 'fixture RED non ammessa'; end if;
  end loop;
  update private.media_pubblici_upload set scadenza = clock_timestamp() - interval '1 second' where titolare = v_uid;
  perform public.media_pubblici_recupera_ingressi(gen_random_uuid(), v_uid, null);
  insert into wi018_esiti values (1, 'RED: abbandoni prima dei byte bloccano il titolare al ledger FIX-01',
    public.media_pubblici_prenota(v_uid, 'annunci', null, gen_random_uuid(), 'image/png', true)->>'stato' = 'occupato');
end;
$test$;
\else
create function pg_temp.prenota(p_uid uuid, p_rich uuid default gen_random_uuid()) returns jsonb
language sql as $test$
  select public.media_pubblici_prenota(p_uid, 'annunci', null, p_rich, 'image/png');
$test$;
create function pg_temp.inizia(p_uid uuid, p_key text) returns text language sql as $test$
  select public.media_pubblici_inizia(p_uid, 'annunci', p_key, false)->>'stato';
$test$;

do $test$
declare
  v_utenti uuid[] := array(select gen_random_uuid() from generate_series(1, 40));
  v_uid uuid := v_utenti[1];
  v_rich uuid := gen_random_uuid();
  v_key text;
  v_altro text;
  v_incerte text[] := '{}';
  v_riserva jsonb;
  v_messaggio text;
  v_attesa timestamptz;
  v_stato text;
  v_valida boolean;
  v_esito boolean;
begin
  insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data)
  select uid, format('wi018-final-%s@grid.test', numero), now(),
    jsonb_build_object('username', format('wi018-final-%s', numero), 'dob', '1980-01-01')
  from unnest(v_utenti) with ordinality as fixture(uid, numero);
  insert into public.profiles (id, username, dob)
  select uid, format('wi018-final-%s', numero), date '1980-01-01'
  from unnest(v_utenti) with ordinality as fixture(uid, numero) on conflict (id) do nothing;

  v_attesa := clock_timestamp();
  v_key := pg_temp.prenota(v_uid, v_rich)->>'percorso';
  v_altro := pg_temp.prenota(v_uid)->>'percorso';
  insert into wi018_esiti values
    (1, 'due riserve effimere saturano solo gli slot attivi', v_key is not null and v_altro is not null
      and pg_temp.prenota(v_uid)->>'stato' = 'occupato'
      and not exists (select 1 from private.media_pubblici_upload where ingresso_byte > 0 or uscita_incerta)),
    (2, 'il lease di prenotazione non supera 25 secondi', exists (
      select 1 from private.media_pubblici_upload where percorso = v_key
        and scadenza - v_attesa between interval '25 seconds' and interval '26 seconds'));
  perform pg_sleep(25.1);
  v_riserva := pg_temp.prenota(v_uid, v_rich);
  insert into wi018_esiti values
    (3, 'scadenza reale: entra una richiesta dopo 25 secondi', v_riserva->>'stato' = 'riservato'
      and v_riserva->>'percorso' is distinct from v_key),
    (4, 'i worker vecchi non riaprono le due riserve', pg_temp.inizia(v_uid, v_key) = 'scaduto'
      and pg_temp.inizia(v_uid, v_altro) = 'scaduto'
      and not public.media_pubblici_valida('annunci', v_key, 42));
  perform public.media_pubblici_esito('annunci', v_riserva->>'percorso');

  for i in 1..32 loop
    for j in 1..2 loop
      if pg_temp.prenota(v_utenti[i])->>'stato' is distinct from 'riservato' then
        raise exception 'ammissione globale %/% mancante', i, j;
      end if;
    end loop;
  end loop;
  insert into wi018_esiti values (5, '64 abbandoni simultanei esauriscono gli slot globali',
    pg_temp.prenota(v_utenti[33])->>'stato' = 'occupato');
  update private.media_pubblici_upload set scadenza = clock_timestamp() - interval '1 second'
    where titolare = any(v_utenti);
  v_key := pg_temp.prenota(v_utenti[33])->>'percorso';
  insert into wi018_esiti values (6, 'allo scadere dei 64 lease una nuova richiesta entra e il lotto viene potato',
    v_key is not null and (select count(*) from private.media_pubblici_upload where titolare = any(v_utenti)) = 1);
  perform public.media_pubblici_esito('annunci', v_key);

  v_attesa := clock_timestamp();
  v_key := pg_temp.prenota(v_uid)->>'percorso';
  v_stato := pg_temp.inizia(v_uid, v_key);
  insert into wi018_esiti values (7, 'la ricezione prende un lease che non supera 45 secondi',
    v_stato = 'in_validazione' and exists (
      select 1 from private.media_pubblici_upload where percorso = v_key
        and scadenza - v_attesa between interval '45 seconds' and interval '46 seconds'));
  update private.media_pubblici_upload set scadenza = clock_timestamp() - interval '1 second' where percorso = v_key;
  v_valida := public.media_pubblici_valida('annunci', v_key, 42);
  v_esito := public.media_pubblici_esito('annunci', v_key);
  insert into wi018_esiti values (8, 'decodifica scaduta: la scrittura non parte e la quota si libera',
    not v_valida and not v_esito
    and not exists (select 1 from private.media_pubblici_upload where percorso = v_key));

  -- Esito di scrittura ignoto: la mancanza di metadati da sola non libera quota.
  for i in 1..16 loop
    v_key := pg_temp.prenota(v_utenti[i])->>'percorso';
    if pg_temp.inizia(v_utenti[i], v_key) is distinct from 'in_validazione'
       or not public.media_pubblici_valida('annunci', v_key, 42)
       or public.media_pubblici_valida('annunci', v_key, 42) then
      raise exception 'passaggio esclusivo nel budget Storage non riuscito';
    end if;
    v_incerte := array_append(v_incerte, v_key);
    if i < 16 then
      perform public.media_pubblici_esito('annunci', v_key);
    end if;
  end loop;
  update private.media_pubblici_upload set scadenza = clock_timestamp() - interval '1 second' where percorso = v_key;
  v_stato := pg_temp.prenota(v_utenti[33])->>'stato';
  insert into wi018_esiti values (9, 'il breaker si apre a 16 impegni e chiude il worker scaduto',
    v_stato = 'storage_sospeso'
    and (select count(*) from private.media_pubblici_upload where uscita_incerta and stato = 'scaduto') = 16);
  begin
    insert into storage.objects (bucket_id, name, version, metadata)
    values ('annunci', v_incerte[1], gen_random_uuid()::text, '{"mimetype":"image/png","size":42}');
  exception when insufficient_privilege then
    get stacked diagnostics v_messaggio = message_text;
  end;
  insert into wi018_esiti values (10, 'una pubblicazione ritardata è respinta dalla guardia',
    v_messaggio = 'Pubblicazione senza validazione.');
  insert into wi018_esiti values (11, 'riapertura controllata con prova esterna, idempotente',
    private.media_pubblici_attesta_rimozione('annunci', v_incerte[2], false, 'fixture-nessun-byte')
    and not private.media_pubblici_attesta_rimozione('annunci', v_incerte[2], false, 'fixture-replay')
    and pg_temp.prenota(v_utenti[33])->>'stato' = 'riservato');

  v_key := pg_temp.prenota(v_uid)->>'percorso';
  if pg_temp.inizia(v_uid, v_key) is distinct from 'in_validazione'
     or not public.media_pubblici_valida('annunci', v_key, 42) then
    raise exception 'secondo impegno del titolare mancante';
  end if;
  perform public.media_pubblici_esito('annunci', v_key);
  insert into wi018_esiti values (12, 'due impegni incerti per titolare aprono il breaker individuale',
    pg_temp.prenota(v_uid)->>'stato' = 'storage_sospeso');
  perform private.media_pubblici_attesta_rimozione('annunci', v_incerte[1], false, 'fixture-nessun-byte');
  insert into wi018_esiti values (13, 'l’impegno restante conserva il budget cumulativo',
    exists (select 1 from private.media_pubblici_upload where percorso = v_key and stato = 'scaduto'
      and uscita_incerta and byte = 42));

  update private.media_pubblici_limiti set max_byte = 5242880 where bucket = 'annunci';
  insert into wi018_esiti values (14, 'nessun aggiramento della quota cumulativa dopo la riapertura',
    pg_temp.prenota(v_uid)->>'stato' = 'quota');
  update private.media_pubblici_limiti set max_byte = 314572800 where bucket = 'annunci';

  -- Scrittura confermata dal manifest nonostante risposta Storage non osservata.
  v_key := pg_temp.prenota(v_utenti[2])->>'percorso';
  if pg_temp.inizia(v_utenti[2], v_key) is distinct from 'in_validazione'
     or not public.media_pubblici_valida('annunci', v_key, 42) then
    raise exception 'lease fixture pubblicazione mancante';
  end if;
  insert into storage.objects (bucket_id, name, version, metadata)
  values ('annunci', v_key, gen_random_uuid()::text, '{"mimetype":"image/png","size":42}');
  insert into wi018_esiti values (15, 'l’esito pubblico viene riconciliato dal commit e il replay è stabile',
    public.media_pubblici_esito('annunci', v_key) and public.media_pubblici_esito('annunci', v_key)
    and exists (select 1 from private.media_pubblici_upload where percorso = v_key
      and stato = 'pubblicato' and not uscita_incerta));
  insert into wi018_esiti values (16, 'il claim di rimozione non può essere ripreso durante il backoff',
    public.media_pubblici_prepara_rimozione(v_utenti[2], 'annunci', array[v_key]) = array[v_key]
    and public.media_pubblici_prepara_rimozione(v_utenti[2], 'annunci', array[v_key]) = '{}'
    and public.media_pubblici_rimozione_pendente(v_utenti[2], 'annunci', array[v_key]));
  update private.media_pubblici_upload set recupero_dal = '-infinity' where percorso = v_key;
  perform public.media_pubblici_prepara_rimozione(v_utenti[2], 'annunci', array[v_key]);
  update private.media_pubblici_upload set recupero_dal = '-infinity' where percorso = v_key;
  perform public.media_pubblici_prepara_rimozione(v_utenti[2], 'annunci', array[v_key]);
  update private.media_pubblici_upload set recupero_dal = '-infinity' where percorso = v_key;
  perform public.media_pubblici_chiude_rimozione('annunci', array[v_key]);
  insert into wi018_esiti values (17, 'dopo tre tentativi e con oggetto presente la rimozione resta addebitata',
    public.media_pubblici_prepara_rimozione(v_utenti[2], 'annunci', array[v_key]) = '{}'
    and exists (select 1 from private.media_pubblici_upload where percorso = v_key
      and stato = 'rimozione' and tentativi_rimozione = 3));

  -- Una copia abbandonata deve essere recuperata anche quando precedono, in
  -- ordine di percorso, almeno dodici media ancora associati e scaduti.
  v_uid := v_utenti[34];
  v_incerte := '{}';
  for i in 1..13 loop
    v_key := pg_temp.prenota(v_uid)->>'percorso';
    if pg_temp.inizia(v_uid, v_key) is distinct from 'in_validazione'
       or not public.media_pubblici_valida('annunci', v_key, 42) then
      raise exception 'fixture media %/13 non ammessa', i;
    end if;
    insert into storage.objects (bucket_id, name, version, metadata)
    values ('annunci', v_key, gen_random_uuid()::text, '{"mimetype":"image/png","size":42}');
    v_incerte := array_append(v_incerte, v_key);
  end loop;
  v_incerte := array(select p from unnest(v_incerte) as righe(p) order by p);
  insert into public.wines (id, slug, produttore, nome, annata, regione, tipo, formato)
  values ('18000000-0000-4000-8000-000000000101', 'wi018-grid-recupero',
    'Fixture WI-018', 'Recupero', 2020, 'Toscana', 'Rosso', '0,75 L');
  insert into public.bottle_units (id, owner_id, wine_id, acquisition_fonte, acquisition_cost_cents, acquired_at)
  values ('18000000-0000-4000-8000-000000000102', v_uid,
    '18000000-0000-4000-8000-000000000101', 'manuale', 5000, '2024-01-01');
  insert into public.listings (slug, seller_id, bottle_unit_id, stato, prezzo_cents, immagini)
  values ('wi018-grid-recupero', v_uid, '18000000-0000-4000-8000-000000000102',
    'bozza', 5000, v_incerte[1:12]);
  update private.media_pubblici_upload set scadenza = clock_timestamp() - interval '1 second'
    where titolare = v_uid;
  insert into wi018_esiti values (18, 'dodici media associati non affamano il recupero della copia abbandonata',
    public.media_pubblici_prepara_rimozione(v_uid, 'annunci', null) = v_incerte[13:13]
    and (select count(*) from private.media_pubblici_upload
         where titolare = v_uid and stato = 'pubblicato' and percorso = any(v_incerte[1:12])) = 12);
end;
$test$;

-- Quante richieste scriventi passa l'hook PostgREST prima di rifiutare, per
-- percorso e ruolo verificato. Il server Next chiama le porte dei media con la
-- chiave di servizio da un solo indirizzo, comune a tutti gli utenti.
create function pg_temp.ammesse(p_percorso text, p_ruolo text, p_tentativi integer) returns integer
language plpgsql as $test$
declare v_passate integer := 0;
begin
  perform set_config('request.method', 'POST', true);
  perform set_config('request.path', p_percorso, true);
  perform set_config('request.jwt.claims', jsonb_build_object('role', p_ruolo)::text, true);
  perform set_config('request.headers', '{"cf-connecting-ip":"203.0.113.18"}', true);
  for i in 1..p_tentativi loop
    begin
      perform private.vinea_check_request();
      v_passate := v_passate + 1;
    exception when others then
      if position('rate_limit_exceeded' in sqlstate || sqlerrm) = 0 then raise; end if;
    end;
  end loop;
  return v_passate;
end;
$test$;
insert into wi018_esiti values (19, 'le porte media del server non condividono il limite per indirizzo',
  pg_temp.ammesse('/rpc/media_pubblici_prenota', 'service_role', 61) = 61
  and pg_temp.ammesse('/rpc/media_pubblici_chiude_rimozione', 'service_role', 61) = 61);
insert into wi018_esiti values (20, 'il limite resta per le altre porte del servizio e per ogni ruolo client',
  pg_temp.ammesse('/rpc/wi018_altra_porta', 'service_role', 61) = 60
  and pg_temp.ammesse('/rpc/media_pubblici_valida', 'authenticated', 61) = 60
  and pg_temp.ammesse('/rpc/media_pubblici_esito', 'anon', 61) = 60);
select set_config('request.method', '', true), set_config('request.path', '', true),
  set_config('request.jwt.claims', '', true), set_config('request.headers', '', true) \gset wi018_pulizia_

do $test$
declare
  v_uid uuid := gen_random_uuid();
  v_altro uuid := gen_random_uuid();
  v_partner uuid := gen_random_uuid();
  v_vecchio text;
  v_ammesse integer := 0;
  v_rifiuto text;
  v_conservata boolean := false;
  v_nuova_respinta boolean := false;
  v_suggerimento text;
begin
  -- La rimozione esplicita non passa dalla prenotazione: ha il proprio tetto.
  for i in 1..61 loop
    begin
      perform public.media_pubblici_prepara_rimozione(v_uid, 'annunci', array['wi018-inesistente']);
      v_ammesse := v_ammesse + 1;
    exception when others then
      v_rifiuto := sqlstate || ' ' || sqlerrm;
    end;
  end loop;
  insert into wi018_esiti values (21, 'le rimozioni esplicite hanno un tetto per titolare, il recupero no',
    v_ammesse = 60 and position('rate_limit_exceeded' in coalesce(v_rifiuto, '')) > 0
    and public.media_pubblici_prepara_rimozione(v_uid, 'annunci', null) = '{}'
    and public.media_pubblici_prepara_rimozione(v_altro, 'annunci', array['wi018-inesistente']) = '{}');

  -- Una vetrina con media storici, privi di manifest, si salva ancora
  -- conservandoli. Il percorso del salvataggio reale e un upsert.
  v_vecchio := v_uid || '/' || v_partner || '/' || gen_random_uuid() || '.webp';
  set local session_replication_role = replica;
  insert into private.partners (id, titolare_id, invito_id) values (v_partner, v_uid, gen_random_uuid());
  insert into private.partner_vetrine (partner_id, logo_path) values (v_partner, v_vecchio);
  set local session_replication_role = origin;
  -- La stessa porta aperta da vetrina_partner_salva prima del suo upsert.
  perform set_config('vinea.partner_porta', 'titolare:vetrina:' || v_partner, true);
  begin
    insert into private.partner_vetrine (partner_id, logo_path, descrizione)
    values (v_partner, v_vecchio, 'aggiornata')
    on conflict (partner_id) do update set logo_path = excluded.logo_path, descrizione = excluded.descrizione;
    v_conservata := true;
  exception when insufficient_privilege then
    v_conservata := false;
  end;
  begin
    insert into private.partner_vetrine (partner_id, logo_path, copertina_path)
    values (v_partner, v_vecchio, v_uid || '/' || v_partner || '/' || gen_random_uuid() || '.webp')
    on conflict (partner_id) do update set copertina_path = excluded.copertina_path;
  exception when insufficient_privilege then
    get stacked diagnostics v_suggerimento = pg_exception_hint;
    v_nuova_respinta := v_suggerimento = 'immagini_non_validate';
  end;
  insert into wi018_esiti values (22, 'la vetrina conserva i media storici e respinge quelli nuovi non validati',
    v_conservata and v_nuova_respinta);
end;
$test$;
-- Lo Storage ospitato, prima di ricevere i byte, inserisce nella forma qui sotto
-- una riga di sola prova che poi annulla: versione vera, mimetype e
-- contentLength, senza size. La scrittura definitiva porta anche size.
do $test$
declare
  v_uid uuid := gen_random_uuid();
  v_key text;
  v_esito text;
  v_prova_ammessa boolean := false;
  v_incoerenti integer := 0;
  v_confermabile boolean := true;
  v_forma jsonb;
begin
  insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data)
  values (v_uid, 'wi018-hosted@grid.test', now(), '{"username":"wi018-hosted","dob":"1980-01-01"}');
  v_key := pg_temp.prenota(v_uid)->>'percorso';
  perform pg_temp.inizia(v_uid, v_key);
  perform public.media_pubblici_valida('annunci', v_key, 94);

  begin
    insert into storage.objects (bucket_id, name, version, metadata)
    values ('annunci', v_key, gen_random_uuid()::text, '{"mimetype":"image/png","contentLength":94}');
    raise exception 'wi018_annulla_prova';
  exception when others then
    v_prova_ammessa := sqlerrm = 'wi018_annulla_prova';
  end;

  foreach v_forma in array array[
    '{"mimetype":"image/png","contentLength":95}', '{"mimetype":"image/webp","contentLength":94}',
    '{"mimetype":"image/png"}', '{"mimetype":"image/png","contentLength":94,"size":95}']::jsonb[]
  loop
    begin
      insert into storage.objects (bucket_id, name, version, metadata)
      values ('annunci', v_key, gen_random_uuid()::text, v_forma);
      raise exception 'wi018_ammessa';
    exception when others then
      if sqlerrm = 'Pubblicazione senza validazione.' then v_incoerenti := v_incoerenti + 1; end if;
    end;
  end loop;

  begin
    insert into storage.objects (bucket_id, name, version, metadata)
    values ('annunci', v_key, gen_random_uuid()::text, '{"mimetype":"image/png","contentLength":94}');
    set constraints all immediate;
    raise exception 'wi018_confermabile';
  exception when others then
    v_confermabile := sqlerrm is distinct from 'Versione di sola prova.';
  end;

  begin
    insert into storage.objects (bucket_id, name, version, metadata)
    values ('annunci', v_key, gen_random_uuid()::text, '{"mimetype":"image/png","size":94,"contentLength":94}');
    set constraints all immediate;
    v_esito := (select stato || '/' || uscita_incerta from private.media_pubblici_upload where percorso = v_key);
  exception when others then
    v_esito := sqlerrm;
  end;

  insert into wi018_esiti values (23, 'la prova di permesso dello Storage ospitato passa, quelle incoerenti no, e la scrittura finale pubblica',
    v_prova_ammessa and v_incoerenti = 4 and v_esito = 'pubblicato/false');
  insert into wi018_esiti values (24, 'una riga senza la dimensione definitiva non si puo confermare',
    not v_confermabile);
end;
$test$;

-- Forme degeneri indicate dalla review mirata: size nulla in JSON con
-- contentLength coerente supera la guardia e deve cadere al commit; size vuota
-- e metadata assenti cadono già nella guardia.
do $test$
declare
  v_uid uuid := gen_random_uuid();
  v_key text;
  v_esiti text[] := '{}';
  v_forma jsonb;
begin
  insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data)
  values (v_uid, 'wi018-degeneri@grid.test', now(), '{"username":"wi018-degeneri","dob":"1980-01-01"}');
  v_key := pg_temp.prenota(v_uid)->>'percorso';
  perform pg_temp.inizia(v_uid, v_key);
  perform public.media_pubblici_valida('annunci', v_key, 94);

  foreach v_forma in array array[
    '{"mimetype":"image/png","contentLength":94,"size":null}',
    '{"mimetype":"image/png","contentLength":94,"size":""}', null]::jsonb[]
  loop
    begin
      set constraints all deferred;
      insert into storage.objects (bucket_id, name, version, metadata)
      values ('annunci', v_key, gen_random_uuid()::text, v_forma);
      set constraints all immediate;
      raise exception 'wi018_ammessa';
    exception when others then
      v_esiti := v_esiti || sqlerrm;
    end;
  end loop;

  insert into wi018_esiti values (25, 'size nulla cade al commit; size vuota e metadata assenti cadono nella guardia',
    v_esiti = array['Versione di sola prova.', 'Pubblicazione senza validazione.', 'Pubblicazione senza validazione.']
    and (select stato from private.media_pubblici_upload where percorso = v_key) = 'validato'
    and not exists (select 1 from storage.objects where bucket_id = 'annunci' and name = v_key));
end;
$test$;
\endif

select id, nome, passato from wi018_esiti order by id;
rollback;
