-- WI-018 FIX-01: invarianti transazionali. I commit fisici sono verificati
-- separatamente dal banco HTTP. Questa griglia vive in una sola transazione.
begin;

create temp table wi018_fix01_esiti (id integer primary key, nome text, passato boolean not null);

do $test$
declare
  v_uid uuid := 'a0180000-0000-4000-8000-000000000001';
  v_altro uuid := 'a0180000-0000-4000-8000-000000000002';
  v_richiesta uuid := gen_random_uuid();
  v_percorso text;
  v_non_iniziata text;
  v_ingresso text;
  v_riserva jsonb;
  v_claim uuid := gen_random_uuid();
  v_conferma text[];
  v_negato boolean := false;
  v_ammessi integer := 0;
begin
  insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data)
  values (v_uid, 'wi018-a@grid.test', now(), '{"username":"wi018-a","dob":"1980-01-01"}'),
         (v_altro, 'wi018-b@grid.test', now(), '{"username":"wi018-b","dob":"1980-01-01"}');
  insert into public.profiles (id, username, dob)
  values (v_uid, 'wi018-a', date '1980-01-01'), (v_altro, 'wi018-b', date '1980-01-01')
  on conflict (id) do nothing;

  v_riserva := public.media_pubblici_prenota(v_uid, 'annunci', null, v_richiesta, 'image/webp', true);
  v_percorso := v_riserva->>'percorso';
  v_ingresso := 'annunci/' || v_percorso;
  insert into storage.objects (bucket_id, name, version, metadata)
  values ('media-pubblici-ingresso', v_ingresso, gen_random_uuid()::text, '{"mimetype":"image/webp","size":42}');
  update private.media_pubblici_upload set scadenza = now() - interval '1 second'
   where titolare = v_uid and richiesta = v_richiesta;

  insert into wi018_fix01_esiti values
    (1, 'figura nella quota anche l’ingresso scaduto', exists (
      select 1 from private.media_pubblici_upload
       where titolare = v_uid and richiesta = v_richiesta and ingresso_byte = 5242880
         and ingresso_versione is not null and scadenza < now()));
  v_conferma := public.media_pubblici_recupera_ingressi(v_claim, v_uid, v_ingresso);
  insert into wi018_fix01_esiti values
    (2, 'chiude la capacità e prende una sola volta il lotto', coalesce(v_conferma = array[v_ingresso], false)
      and public.media_pubblici_recupera_ingressi(gen_random_uuid(), v_uid, v_ingresso) = '{}');
  perform public.media_pubblici_chiude_ingresso(v_claim, array[v_ingresso]);
  insert into wi018_fix01_esiti values
    (3, 'la sola richiesta di chiusura non libera un oggetto presente', exists (
      select 1 from private.media_pubblici_upload
       where richiesta = v_richiesta and stato = 'scaduto' and ingresso_byte = 5242880));
  insert into wi018_fix01_esiti values
    (4, 'l’attestazione esterna non scavalca un oggetto ancora presente',
     not private.media_pubblici_attesta_rimozione('annunci', v_percorso, true, 'fixture-grid'));

  v_riserva := public.media_pubblici_prenota(v_uid, 'annunci', null, gen_random_uuid(), 'image/webp', true);
  insert into wi018_fix01_esiti values
    (5, 'un altro caricamento resta disponibile entro il limite',
     coalesce(v_riserva->>'stato' = 'riservato', false));
  insert into wi018_fix01_esiti
    select 6, 'la quota per titolare include entrambe le riserve', bool_and(stato = 'occupato')
    from (
      select public.media_pubblici_prenota(v_uid, 'annunci', null, gen_random_uuid(), 'image/webp', true)->>'stato' as stato
      from generate_series(1, 3)
    ) riprese;

  update private.media_pubblici_limiti set max_byte = 10485759 where bucket = 'annunci';
  insert into wi018_fix01_esiti values
    (7, 'il budget cumulativo conta ingresso e destinazione', coalesce(
      public.media_pubblici_prenota(v_altro, 'annunci', null, gen_random_uuid(), 'image/webp', true)->>'stato' = 'quota', false));
  update private.media_pubblici_limiti set max_byte = 314572800 where bucket = 'annunci';

  -- La sola riserva Cantina non ha mai abilitato una firma privata.
  v_riserva := public.media_pubblici_prenota(v_altro, 'annunci', null, gen_random_uuid(), 'image/webp');
  v_percorso := v_riserva->>'percorso';
  perform public.media_pubblici_esito('annunci', v_percorso);
  perform public.media_pubblici_recupera_ingressi(gen_random_uuid(), v_altro, 'annunci/' || v_percorso);
  insert into wi018_fix01_esiti values
    (8, 'la riserva priva di trasferimenti si chiude senza trascinare quota', not exists (
      select 1 from private.media_pubblici_upload where percorso = v_percorso));

  v_riserva := public.media_pubblici_prenota(v_altro, 'annunci', null, gen_random_uuid(), 'image/webp');
  v_percorso := v_riserva->>'percorso';
  insert into wi018_fix01_esiti values
    (9, 'un titolare attivo ottiene il lease', coalesce(
      public.media_pubblici_inizia(v_altro, 'annunci', v_percorso, false)->>'stato' = 'in_validazione', false));
  perform public.media_pubblici_valida('annunci', v_percorso, 42);
  v_non_iniziata := public.media_pubblici_prenota(
    v_altro, 'annunci', null, gen_random_uuid(), 'image/webp')->>'percorso';
  perform private.moderazione_utente_provvedimento(v_uid, v_altro, 'fixture WI-018');
  begin
    insert into storage.objects (bucket_id, name, version, metadata)
    values ('annunci', v_percorso, gen_random_uuid()::text, '{"mimetype":"image/webp","size":42}');
  exception when insufficient_privilege then
    v_negato := true;
  end;
  insert into wi018_fix01_esiti values
    (10, 'la pubblicazione dopo la sospensione non registra un oggetto',
     v_negato and not exists (select 1 from storage.objects where bucket_id = 'annunci' and name = v_percorso));

  v_negato := false;
  begin
    perform public.media_pubblici_inizia(v_altro, 'annunci', v_non_iniziata, false);
  exception when insufficient_privilege then
    v_negato := true;
  end;
  insert into wi018_fix01_esiti values
    (14, 'la sospensione dopo la riserva chiude il claim', v_non_iniziata is not null and v_negato);
  perform public.media_pubblici_esito('annunci', v_non_iniziata);

  perform public.media_pubblici_esito('annunci', v_percorso);
  perform public.media_pubblici_recupera_ingressi(gen_random_uuid(), v_altro, null);
  insert into wi018_fix01_esiti values
    (11, 'metadati assenti non liberano una pubblicazione con esito incerto', exists (
      select 1 from private.media_pubblici_upload where percorso = v_percorso and uscita_incerta));
  -- Nel banco nessuna chiamata Storage è partita per questa riserva.
  insert into wi018_fix01_esiti values
    (12, 'l’attestazione liberata si registra una sola volta',
     private.media_pubblici_attesta_rimozione('annunci', v_percorso, false, 'fixture-nessuna-richiesta')
      and not private.media_pubblici_attesta_rimozione('annunci', v_percorso, false, 'fixture-replay'));

  for i in 1..64 loop
    if public.media_pubblici_prenota(gen_random_uuid(), 'annunci', null, gen_random_uuid(), 'image/webp', true)
         ->>'stato' = 'riservato' then
      v_ammessi := v_ammessi + 1;
    end if;
  end loop;
  insert into wi018_fix01_esiti values
    (13, 'il limite globale include obblighi scaduti', v_ammessi > 0
      and (select count(*) from private.media_pubblici_upload
            where ingresso_byte > 0 or uscita_incerta
               or (stato in ('riservato', 'in_validazione', 'validato') and scadenza > clock_timestamp())) = 64
      and public.media_pubblici_prenota(gen_random_uuid(), 'annunci', null, gen_random_uuid(), 'image/webp', true)
        ->>'stato' = 'occupato');
end;
$test$;

select id, nome, passato from wi018_fix01_esiti order by id;
rollback;
