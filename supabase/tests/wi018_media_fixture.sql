-- Fixture SQL: simula i metadati che Storage scrive dopo una validazione
-- fidata. I byte reali e l'enforcement HTTP si provano nella E2E WI-018.
create function pg_temp.media_fixture(p_bucket text, p_name text, p_owner uuid, p_partner uuid default null)
returns void language plpgsql as $f$
begin
  insert into private.media_pubblici_upload
    (bucket, titolare, richiesta, partner, percorso, mime, byte, scadenza, stato)
  values (p_bucket, p_owner, gen_random_uuid(), p_partner, p_name, 'image/webp', 120000,
          clock_timestamp() + interval '5 minutes', 'validato');
  insert into storage.objects (bucket_id, name, owner, metadata, version)
  values (p_bucket, p_name, p_owner, '{"mimetype":"image/webp","size":120000}', gen_random_uuid()::text);
end;
$f$;
