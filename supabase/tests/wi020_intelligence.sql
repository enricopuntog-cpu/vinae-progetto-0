-- WI-020 (griglia wi020): collegamenti della Wine Intelligence. Dal dato approvato alla scheda, al vino collegato di
-- annunci e Cantina; provenienza per il curatore; chiusura dei task decaduti; pratica di autenticità legata a una foto
-- precisa e consensata, evidenze, ritiro; invarianti Sentinel. Prove positive e negative.
--
-- SOLO stack Supabase locale/effimero. Tutto chiuso da ROLLBACK.

begin;

\set ON_ERROR_STOP on

do $$
begin
  if exists (select 1 from auth.users where email is null or email not like '%.test') then
    raise exception 'Guard wi020: il database contiene utenti reali, griglia rifiutata.';
  end if;
  if (select count(*) from catalog.wines) <> 0 or (select count(*) from catalog.source_records) <> 0 then
    raise exception 'Guard wi020: il catalogo canonico non e vuoto, griglia rifiutata.';
  end if;
end $$;

create temp table esiti (id integer primary key, descrizione text not null, passed boolean not null, detail text not null)
  on commit drop;
create temp table fx (k text primary key, v text) on commit drop;

create function pg_temp.rec(p_id integer, p_desc text, p_ok boolean, p_detail text default '')
returns void language sql as $f$ insert into esiti values (p_id, p_desc, coalesce(p_ok, false), coalesce(p_detail, '')) $f$;
create function pg_temp.f(p_k text) returns text language sql as $f$ select v from fx where k = p_k $f$;
create function pg_temp.salva(p_k text, p_v text) returns void language sql as $f$
  insert into fx values (p_k, p_v) on conflict (k) do update set v = excluded.v $f$;
create function pg_temp.dati(p_k text) returns jsonb language sql as $f$ select substr(pg_temp.f(p_k), 4)::jsonb $f$;
create function pg_temp.prova(p_sql text) returns text language plpgsql as $f$
declare v text;
begin
  execute p_sql into v;
  return 'OK:' || coalesce(v, '');
exception when others then
  return sqlstate;
end;
$f$;

create function pg_temp.come(p_ruolo text, p_uid uuid, p_sql text) returns text language plpgsql as $f$
declare v text;
begin
  perform set_config('request.jwt.claims',
    case when p_uid is null then '' else jsonb_build_object('sub', p_uid, 'role', p_ruolo)::text end, true);
  perform set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), true);
  begin
    execute format('set local role %I', p_ruolo);
    execute p_sql into v;
    reset role;
    perform set_config('request.jwt.claims', '', true);
    perform set_config('request.jwt.claim.sub', '', true);
    return 'OK:' || coalesce(v, '');
  exception when others then
    reset role;
    perform set_config('request.jwt.claims', '', true);
    perform set_config('request.jwt.claim.sub', '', true);
    return sqlstate;
  end;
end;
$f$;
create function pg_temp.utente(p_sql text, p_chi text default 'a') returns text language sql as $f$
  select pg_temp.come('authenticated', pg_temp.f(p_chi)::uuid, p_sql) $f$;
create function pg_temp.admin(p_sql text) returns text language sql as $f$
  select pg_temp.come('authenticated', pg_temp.f('admin')::uuid, p_sql) $f$;
create function pg_temp.servizio(p_sql text) returns text language sql as $f$
  select pg_temp.come('service_role', null, p_sql) $f$;

-- La regola di visibilità usata dai vini collegati deve coincidere con quella della ricerca canonica.
create function pg_temp.visibilita_coerente(p_wine uuid, p_attesa boolean) returns boolean language sql as $f$
  select private.vino_canonico_visibile(p_wine) = p_attesa
     and exists (select 1 from public.vini_canonici_cerca('', '', 1, p_wine::text) c where c.livello = 'identificativo') = p_attesa
$f$;

-- ---------------------------------------------------------------------------------------------
-- Fixture
-- ---------------------------------------------------------------------------------------------
insert into auth.users (id, instance_id, aud, role, email, created_at)
select x.id::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', x.email, now() - interval '60 days'
  from (values ('20000000-0000-4000-8000-00000000000a', 'a@wi020.test'),
               ('20000000-0000-4000-8000-00000000000b', 'b@wi020.test'),
               ('20000000-0000-4000-8000-0000000000ad', 'admin@wi020.test')) x(id, email);
insert into public.profiles (id, username, dob)
select u.id, 'wi020-' || right(u.id::text, 2), date '1980-01-01' from auth.users u where u.email like '%@wi020.test'
on conflict (id) do nothing;
insert into public.user_roles (user_id, role) values ('20000000-0000-4000-8000-0000000000ad', 'admin') on conflict do nothing;
insert into fx values ('a', '20000000-0000-4000-8000-00000000000a'), ('b', '20000000-0000-4000-8000-00000000000b'),
  ('admin', '20000000-0000-4000-8000-0000000000ad');

set local session_replication_role = replica;
delete from brain.task_dependencies;
delete from brain.task_evidence;
delete from brain.tasks;
delete from brain.anomalies;
delete from brain.sentinel_runs;
delete from brain.events;
delete from brain.suspensions;
delete from private.rate_limit_buckets;
set local session_replication_role = origin;

update catalog.intake_settings set user_proposals_enabled = true;
select pg_temp.salva('agg', pg_temp.utente(
  'select public.cellar_bottiglie_aggiungi(''Wi020 Produttore'', ''Vino Documentato'', 2019, ''Piemonte'', ''Rosso'', ''0,75 L'', 1, ''wi020-chiave-0001'', ''privata'', ''{}''::text[], 4200, null, ''manuale'')::text'));
select pg_temp.salva('cid', (select id::text from catalog.contributions limit 1));
select pg_temp.salva('crea', pg_temp.admin(format(
  'select public.catalogo_admin_proposta_decidi(%s, ''crea'', ''{"nome":"Vino Documentato"}'', ''creata dal curatore'')::text', pg_temp.f('cid'))));
select pg_temp.salva('wine', (select id::text from catalog.wines limit 1));
select pg_temp.salva('annata', (select id::text from catalog.wine_vintages where wine_id = pg_temp.f('wine')::uuid and vintage_year = 2019));
select pg_temp.salva('bott', (select id::text from public.bottle_units where owner_id = pg_temp.f('a')::uuid limit 1));
select pg_temp.salva('pw', (select wine_id::text from public.bottle_units where id = pg_temp.f('bott')::uuid));
select pg_temp.salva('slug', (select slug from public.wines where id = pg_temp.f('pw')::uuid));
insert into catalog.sources (code, name, license, authorization_status, trust_tier, verified_at)
values ('WI020-CONSORZIO', 'Consorzio di prova WI-020', 'Uso concesso per Vinea (fixture sintetica)', 'authorized', 2, current_date);

-- ---------------------------------------------------------------------------------------------
-- A. Ricerca -> verifica -> decisione umana -> scheda
-- ---------------------------------------------------------------------------------------------
select pg_temp.salva('claim', catalog.research_submit('WI020-CONSORZIO', 'wine', pg_temp.f('wine')::uuid, 'grapes',
  '["Nebbiolo"]', 'https://consorzio.test/wi020/1', now(), 4, 'wi020')::text);
select pg_temp.rec(1, 'interruttore spento: scheda e vino collegato non restituiscono nulla',
  pg_temp.utente(format('select coalesce(public.vini_canonici_scheda(%L)::text, ''nulla'')', pg_temp.f('wine'))) = 'OK:nulla'
  and pg_temp.utente(format('select coalesce(public.vino_scheda_collegata(%L)::text, ''nulla'')', pg_temp.f('pw'))) = 'OK:nulla');

update catalog.public_projection_settings set enabled = true;
select pg_temp.rec(2, 'vino non pubblicato: invisibile alla ricerca e ai vini collegati, allo stesso modo',
  pg_temp.visibilita_coerente(pg_temp.f('wine')::uuid, false));
select pg_temp.salva('pub', pg_temp.admin(format($q$select public.catalogo_admin_azione('pubblica', '{"wine_id":"%s"}', 'pubblicato')::text$q$, pg_temp.f('wine'))));
select pg_temp.rec(3, 'vino pubblicato: visibile a entrambe le regole', pg_temp.visibilita_coerente(pg_temp.f('wine')::uuid, true), pg_temp.f('pub'));

select pg_temp.salva('s0', pg_temp.utente(format('select public.vini_canonici_scheda(%L)::text', pg_temp.f('wine'))));
select pg_temp.rec(4, 'una rivendicazione solo proposta non compare nella scheda',
  pg_temp.dati('s0') -> 'vino' ->> 'nome' = 'Vino Documentato' and pg_temp.dati('s0') -> 'dati_documentati' = '[]'::jsonb
  and pg_temp.dati('s0') -> 'annunci' = '[]'::jsonb, pg_temp.f('s0'));

select pg_temp.rec(5, 'la provenienza completa è del solo curatore, con tetto sulle richieste',
  (select (substr(r, 4)::jsonb -> pg_temp.f('claim') -> 0) @> '{"riferimento":"https://consorzio.test/wi020/1","diritti":"Uso concesso per Vinea (fixture sintetica)","attendibilita":4,"inviata_da":"wi020"}'
     from pg_temp.admin(format('select public.catalogo_admin_provenienza(array[%s]::bigint[])::text', pg_temp.f('claim'))) r)
  and pg_temp.utente(format('select public.catalogo_admin_provenienza(array[%s]::bigint[])::text', pg_temp.f('claim'))) = '42501'
  and pg_temp.servizio(format('select public.catalogo_admin_provenienza(array[%s]::bigint[])::text', pg_temp.f('claim'))) = '42501'
  and pg_temp.admin('select public.catalogo_admin_provenienza((select array_agg(g) from generate_series(1, 101) g))::text') = '22023');

-- task di ricerca: finché la rivendicazione è proposta non si chiude da solo
select pg_temp.salva('chiusi0', brain.close_obsolete_catalog_tasks('wi020')::text);
select pg_temp.rec(6, 'con la decisione ancora aperta il task di ricerca resta in coda',
  (select count(*) from brain.tasks where task_type = 'ricerca.verifica' and status = 'in_attesa') = 1);
select pg_temp.salva('dec', pg_temp.admin(format($q$select public.catalogo_admin_azione('attributo_decidi', '{"id":%s,"decisione":"accepted"}')::text$q$, pg_temp.f('claim'))));
-- la chiusura per regola soddisfa le dipendenze: il padre si chiude e il lavoro derivato diventa eseguibile
select pg_temp.salva('tric', (select id::text from brain.tasks where task_type = 'ricerca.verifica'));
select pg_temp.salva('figlio', brain.enqueue_task('qualita.scansione', 'Figlio di collaudo', 3, '{}'::jsonb, 'wi020:figlio', true, null)::text);
insert into brain.task_dependencies (task_id, depends_on) values (pg_temp.f('figlio')::uuid, pg_temp.f('tric')::uuid);
select pg_temp.salva('chiusi1', brain.close_obsolete_catalog_tasks('wi020')::text);
select pg_temp.rec(7, 'un padre decaduto con un lavoro dipendente si chiude e il dipendente resta eseguibile, non annullato',
  (select status from brain.tasks where id = pg_temp.f('tric')::uuid) = 'annullato'
  and brain.dependencies_met(pg_temp.f('figlio')::uuid)
  and brain.cancel_blocked_tasks() >= 0
  and (select status from brain.tasks where id = pg_temp.f('figlio')::uuid) = 'in_attesa', pg_temp.f('chiusi1'));
select pg_temp.rec(8, 'la chiusura per regola lascia esecutore e motivazione',
  (select status = 'annullato' and decided_by = 'regola:chiusura_consentita' and decision_note = 'La rivendicazione è già stata decisa.'
     from brain.tasks where id = pg_temp.f('tric')::uuid), pg_temp.f('chiusi1'));
delete from brain.task_dependencies;
delete from brain.tasks where id = pg_temp.f('figlio')::uuid;

select pg_temp.salva('s1', pg_temp.utente(format('select public.vini_canonici_scheda(%L)::text', pg_temp.f('wine'))));
select pg_temp.salva('sv', pg_temp.servizio(format('select public.vini_canonici_scheda_servizio(%L)::text', pg_temp.f('wine'))));
select pg_temp.rec(9, 'il dato approvato arriva alla scheda e al Sommelier dallo stesso elenco, senza riferimenti di ricerca',
  pg_temp.dati('s1') -> 'dati_documentati' = pg_temp.dati('sv') -> 'dati_documentati'
  and pg_temp.dati('s1') -> 'annate' = pg_temp.dati('sv') -> 'annate'
  and pg_temp.dati('s1') -> 'dati_documentati' -> 0 ->> 'fonte' = 'Consorzio di prova WI-020'
  and position('consorzio.test' in pg_temp.f('s1') || pg_temp.f('sv')) = 0, pg_temp.f('s1'));
select pg_temp.rec(10, 'scheda solo per utenti autenticati; il percorso di servizio resta riservato',
  pg_temp.come('anon', null, format('select public.vini_canonici_scheda(%L)::text', pg_temp.f('wine'))) = '42501'
  and pg_temp.servizio(format('select public.vini_canonici_scheda(%L)::text', pg_temp.f('wine'))) = '42501'
  and pg_temp.come('anon', null, format('select public.vino_scheda_collegata(%L)::text', pg_temp.f('pw'))) = '42501'
  and pg_temp.utente(format('select public.vino_scheda_collegata_servizio(%L)::text', pg_temp.f('pw'))) = '42501');

-- ---------------------------------------------------------------------------------------------
-- B. Vino collegato: solo tramite un collegamento rivisto
-- ---------------------------------------------------------------------------------------------
select pg_temp.salva('link', catalog.propose_wine_link(pg_temp.f('pw')::uuid, pg_temp.f('slug'), pg_temp.f('annata')::uuid, 'manual', 'wi020')::text);
select pg_temp.rec(11, 'un collegamento solo proposto non porta dati al vino di annunci e Cantina',
  pg_temp.utente(format('select coalesce(public.vino_scheda_collegata(%L)::text, ''nulla'')', pg_temp.f('pw'))) = 'OK:nulla');
select catalog.review_wine_link(pg_temp.f('link')::bigint, 'activate', 'wi020');
select pg_temp.salva('coll', pg_temp.utente(format('select public.vino_scheda_collegata(%L)::text', pg_temp.f('pw'))));
select pg_temp.rec(12, 'collegamento attivo: stesso dato documentato, con codice canonico e annata, senza copiare il catalogo',
  pg_temp.dati('coll') ->> 'codice' = pg_temp.f('wine') and pg_temp.dati('coll') ->> 'annata' = '2019'
  and pg_temp.dati('coll') -> 'dati_documentati' = pg_temp.dati('s1') -> 'dati_documentati'
  and pg_temp.servizio(format('select public.vino_scheda_collegata_servizio(%L)::text', pg_temp.f('pw'))) = pg_temp.f('coll'), pg_temp.f('coll'));

-- annuncio attivo sul vino collegato: esce solo dalla vista pubblica
set local session_replication_role = replica;
insert into public.listings (id, slug, seller_id, bottle_unit_id, stato, prezzo_cents, condizione, created_at, published_at)
values ('20000000-0000-4000-8000-0000000000e1', 'wi020-annuncio-1', pg_temp.f('a')::uuid, pg_temp.f('bott')::uuid,
        'attivo', 4800, 'Ottimo', now(), now());
insert into private.listing_unita (listing_id, bottle_unit_id, listing_aperto)
values ('20000000-0000-4000-8000-0000000000e1', pg_temp.f('bott')::uuid, true) on conflict do nothing;
set local session_replication_role = origin;
select pg_temp.salva('s2', pg_temp.utente(format('select public.vini_canonici_scheda(%L)::text', pg_temp.f('wine'))));
select pg_temp.rec(13, 'la scheda elenca l''annuncio attivo collegato quando, e solo quando, la vista pubblica lo mostra',
  (select count(*) from public.public_listings where slug = 'wi020-annuncio-1') = 1
  and pg_temp.dati('s2') -> 'annunci' @> '[{"slug":"wi020-annuncio-1","prezzo_cents":4800,"annata":2019}]'
  and position(pg_temp.f('a') in pg_temp.f('s2')) = 0, pg_temp.f('s2'));
set local session_replication_role = replica;
update public.listings set expires_at = now() - interval '1 minute' where id = '20000000-0000-4000-8000-0000000000e1';
set local session_replication_role = origin;
select pg_temp.rec(14, 'un annuncio scaduto sparisce dalla scheda',
  pg_temp.utente(format('select (public.vini_canonici_scheda(%L) -> ''annunci'')::text', pg_temp.f('wine'))) = 'OK:[]');

update catalog.sources set authorization_status = 'revoked' where code = 'WI020-CONSORZIO';
select pg_temp.rec(15, 'fonte non più autorizzata: il suo dato esce dalla scheda e dal vino collegato',
  pg_temp.utente(format('select (public.vini_canonici_scheda(%L) -> ''dati_documentati'')::text', pg_temp.f('wine'))) = 'OK:[]'
  and pg_temp.utente(format('select (public.vino_scheda_collegata(%L) -> ''dati_documentati'')::text', pg_temp.f('pw'))) = 'OK:[]');
update catalog.sources set authorization_status = 'authorized' where code = 'WI020-CONSORZIO';
select catalog.review_wine_link(pg_temp.f('link')::bigint, 'revoke', 'wi020');
select pg_temp.rec(16, 'collegamento revocato: il vino non porta più dati canonici',
  pg_temp.utente(format('select coalesce(public.vino_scheda_collegata(%L)::text, ''nulla'')', pg_temp.f('pw'))) = 'OK:nulla');
update catalog.public_projection_settings set enabled = false;
select pg_temp.rec(17, 'proiezione spenta di nuovo: regole coerenti e nessuna scheda',
  pg_temp.visibilita_coerente(pg_temp.f('wine')::uuid, false)
  and pg_temp.utente(format('select coalesce(public.vini_canonici_scheda(%L)::text, ''nulla'')', pg_temp.f('wine'))) = 'OK:nulla');

-- ---------------------------------------------------------------------------------------------
-- C. Authenticity: pratica -> foto privata consensata -> evidenze -> revisione -> ritiro
-- ---------------------------------------------------------------------------------------------
select pg_temp.salva('p1', pg_temp.f('a') || '/etichetta-wi020.png');
select pg_temp.salva('p2', pg_temp.f('a') || '/non-della-bottiglia.png');
select pg_temp.salva('p3', pg_temp.f('b') || '/altrui.png');
set local session_replication_role = replica;
insert into storage.objects (bucket_id, name, version, metadata)
select 'cantina', pg_temp.f(k), gen_random_uuid()::text, '{"mimetype":"image/png","size":2048}'::jsonb
  from unnest(array['p1', 'p2', 'p3']) k;
update public.bottle_units set immagini = array[pg_temp.f('p1'), pg_temp.f('p3')] where id = pg_temp.f('bott')::uuid;
set local session_replication_role = origin;

update private.autenticita_settings set richieste_enabled = true;
select pg_temp.salva('rich', pg_temp.utente(format('select public.cellar_verifica_autenticita_richiedi(%L, array[''etichetta_non_coerente''], true)', pg_temp.f('bott'))));
select pg_temp.salva('rid', (select id::text from private.autenticita_richieste limit 1));
select pg_temp.rec(18, 'la verifica delle foto è spenta per difetto anche con le pratiche accese',
  pg_temp.utente('select public.cellar_verifica_autenticita_foto_disponibile()::text') = 'OK:false'
  and pg_temp.utente(format('select public.cellar_verifica_autenticita_foto_allega(%L, %L, true)', pg_temp.f('rid'), pg_temp.f('p1'))) = 'P0001'
  and pg_temp.admin(format('select public.azienda_admin_autenticita_foto(%L)::text', pg_temp.f('rid'))) = 'P0001');
update private.autenticita_settings set foto_enabled = true;
select pg_temp.salva('x1', pg_temp.utente(format('select public.cellar_verifica_autenticita_foto_allega(%L, %L, true)', pg_temp.f('rid'), pg_temp.f('p1')), 'b'));
select pg_temp.salva('x2', pg_temp.utente(format('select public.cellar_verifica_autenticita_foto_allega(%L, %L, false)', pg_temp.f('rid'), pg_temp.f('p1'))));
select pg_temp.salva('x3', pg_temp.utente(format('select public.cellar_verifica_autenticita_foto_allega(%L, %L, true)', pg_temp.f('rid'), pg_temp.f('p2'))));
select pg_temp.salva('x4', pg_temp.utente(format('select public.cellar_verifica_autenticita_foto_allega(%L, %L, true)', pg_temp.f('rid'), pg_temp.f('p3'))));
select pg_temp.rec(19, 'altro utente, consenso assente, foto di un''altra bottiglia o in una cartella altrui: rifiutati',
  concat_ws(',', pg_temp.f('x1'), pg_temp.f('x2'), pg_temp.f('x3'), pg_temp.f('x4')) = '42501,P0001,42501,42501'
  and (select count(*) from private.autenticita_foto) = 0,
  concat_ws(',', pg_temp.f('x1'), pg_temp.f('x2'), pg_temp.f('x3'), pg_temp.f('x4')));
select pg_temp.salva('y1', pg_temp.utente(format('select public.cellar_verifica_autenticita_foto_allega(%L, %L, true)', pg_temp.f('rid'), pg_temp.f('p1'))));
select pg_temp.salva('y2', pg_temp.utente(format('select public.cellar_verifica_autenticita_foto_allega(%L, %L, true)', pg_temp.f('rid'), pg_temp.f('p1'))));
select pg_temp.rec(20, 'la foto si lega alla pratica con identità e versione dell''oggetto; ripetere non duplica',
  pg_temp.f('y1') = 'OK:allegata' and pg_temp.f('y2') = 'OK:gia_allegata'
  and (select count(*) = 1 and bool_and(f.oggetto = o.id and f.versione = o.version and f.byte = 2048)
         from private.autenticita_foto f join storage.objects o on o.bucket_id = 'cantina' and o.name = f.percorso),
  concat_ws(',', pg_temp.f('y1'), pg_temp.f('y2')));
select pg_temp.salva('af', pg_temp.admin(format('select public.azienda_admin_autenticita_foto(%L)::text', pg_temp.f('rid'))));
select pg_temp.rec(21, 'solo il revisore ottiene il riferimento da analizzare, con il vino dichiarato e senza il proprietario come dato',
  pg_temp.dati('af') -> 'dichiarato' ->> 'produttore' = 'Wi020 Produttore'
  and not (pg_temp.dati('af') ? 'owner_id')
  and pg_temp.utente(format('select public.azienda_admin_autenticita_foto(%L)::text', pg_temp.f('rid'))) = '42501'
  and pg_temp.servizio(format('select public.azienda_admin_autenticita_foto(%L)::text', pg_temp.f('rid'))) = '42501', pg_temp.f('af'));
select pg_temp.salva('fid', pg_temp.dati('af') ->> 'foto_id');
select pg_temp.salva('esito', '{"autenticita":"non_determinabile","segnali":["annata_non_coerente"],"qualita":[]}');
create function pg_temp.registra(p_byte integer default 2048, p_esito text default null, p_motore text default 'collaudo:1') returns text language sql as $f$
  select pg_temp.servizio(format('select public.autenticita_evidenza_registra(%L, %L, %s, %L, %L::jsonb, ''admin:wi020'')',
    pg_temp.f('fid'), repeat('a', 64), p_byte, p_motore, coalesce(p_esito, pg_temp.f('esito')))) $f$;
select pg_temp.rec(22, 'le evidenze le scrive solo il server; un verdetto di autenticità non è registrabile',
  pg_temp.utente(format('select public.autenticita_evidenza_registra(%L, %L, 2048, ''x'', ''{}''::jsonb, ''x'')', pg_temp.f('fid'), repeat('a', 64))) = '42501'
  and pg_temp.admin(format('select public.autenticita_evidenza_registra(%L, %L, 2048, ''x'', ''{}''::jsonb, ''x'')', pg_temp.f('fid'), repeat('a', 64))) = '42501'
  and pg_temp.registra(2048, '{"autenticita":"autentica"}') = '23514'
  and pg_temp.registra(2048, '{"segnali":[]}') = '23514');
select pg_temp.salva('g1', pg_temp.registra());
select pg_temp.salva('g2', pg_temp.registra());
select pg_temp.rec(23, 'evidenza registrata una volta; il replay è idempotente; dimensione diversa rifiutata',
  pg_temp.f('g1') = 'OK:registrata' and pg_temp.f('g2') = 'OK:gia_registrata'
  and pg_temp.registra(2047, null, 'collaudo:2') = 'OK:non_piu_valida'
  and (select count(*) from private.autenticita_evidenze) = 1, concat_ws(',', pg_temp.f('g1'), pg_temp.f('g2')));

-- sostituzione del file sullo stesso percorso: il consenso non si trasferisce ai byte nuovi
select pg_temp.salva('ver', (select version from storage.objects where bucket_id = 'cantina' and name = pg_temp.f('p1')));
set local session_replication_role = replica;
update storage.objects set version = gen_random_uuid()::text where bucket_id = 'cantina' and name = pg_temp.f('p1');
set local session_replication_role = origin;
select pg_temp.rec(24, 'foto sostituita: non più analizzabile né registrabile, e Sentinel la segnala',
  pg_temp.admin(format('select coalesce(public.azienda_admin_autenticita_foto(%L)::text, ''nulla'')', pg_temp.f('rid'))) = 'OK:nulla'
  and pg_temp.registra(2048, null, 'collaudo:3') = 'OK:non_piu_valida'
  and pg_temp.prova((select query from brain.sentinel_checks() where code = 'autenticita_foto_non_integre')) = 'OK:1');
set local session_replication_role = replica;
update storage.objects set version = pg_temp.f('ver') where bucket_id = 'cantina' and name = pg_temp.f('p1');
set local session_replication_role = origin;

select pg_temp.salva('mia', pg_temp.utente(format('select public.cellar_verifica_autenticita_mia(%L)::text', pg_temp.f('bott'))));
select pg_temp.salva('lista', pg_temp.admin('select public.azienda_admin_autenticita()::text'));
select pg_temp.rec(25, 'il proprietario vede stato e foto analizzata, non la nota interna; il revisore vede l''evidenza',
  pg_temp.dati('mia') ->> 'stato' = 'aperta' and pg_temp.dati('mia') -> 'foto' ->> 'analizzata' = 'true'
  and not (pg_temp.dati('mia') ?| array['nota', 'nota_admin', 'decisa_da'])
  and pg_temp.dati('lista') -> 0 -> 'foto' -> 'evidenza' -> 'esito' ->> 'autenticita' = 'non_determinabile'
  and pg_temp.utente(format('select coalesce(public.cellar_verifica_autenticita_mia(%L)::text, ''nulla'')', pg_temp.f('bott')), 'b') = 'OK:nulla',
  pg_temp.f('mia'));

-- agente con il task in lavorazione mentre il proprietario ritira
create role wi020_agente_verifica login inherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
grant brain_worker to wi020_agente_verifica;
insert into brain.agents (agent_key, descrizione, enabled, task_types, db_role)
values ('wi020_verifica', 'Agente di collaudo WI-020', true, array['autenticita.verifica'], 'wi020_agente_verifica');
create temp table presa on commit drop as select * from brain.claim_task_core('wi020_verifica', 300);
insert into brain.suspensions (target_type, target_key, reason, suspended_by) values ('globale', 'tutto', 'collaudo', 'wi020');
select pg_temp.rec(26, 'arresto generale: niente nuove analisi, ma il ritiro del consenso resta sempre possibile',
  pg_temp.utente('select public.cellar_verifica_autenticita_foto_disponibile()::text') = 'OK:false'
  and pg_temp.registra(2048, null, 'collaudo:4') = 'P0001'
  and pg_temp.utente(format('select public.cellar_verifica_autenticita_ritira(%L)', pg_temp.f('rid')), 'b') = '42501');
select pg_temp.salva('rit', pg_temp.utente(format('select public.cellar_verifica_autenticita_ritira(%L)', pg_temp.f('rid'))));
select pg_temp.rec(27, 'ritiro: evidenze eliminate, consenso revocato, pratica chiusa e task in lavorazione annullato',
  pg_temp.f('rit') = 'OK:ritirata'
  and (select count(*) from private.autenticita_evidenze) = 0
  and (select count(*) = 1 and bool_and(revocata_il is not null) from private.autenticita_foto)
  and (select stato = 'chiusa' and decisa_da = 'proprietario' from private.autenticita_richieste where id = pg_temp.f('rid')::uuid)
  and (select count(*) = 1 and bool_and(status = 'annullato' and lease_token is null) from brain.tasks where task_type = 'autenticita.verifica')
  and (select count(*) from presa) = 1, pg_temp.f('rit'));
delete from brain.suspensions;
select pg_temp.rec(28, 'dopo il ritiro l''agente non può proseguire e il server non può più scrivere evidenze',
  pg_temp.prova(format('select brain.finish_task_core(''wi020_verifica'', %L, %L, true, ''{}''::jsonb)',
    (select task_id from presa), (select lease_token from presa))) <> 'OK:in_approvazione'
  and pg_temp.registra(2048, null, 'collaudo:5') = 'OK:non_piu_valida'
  and pg_temp.utente(format('select public.cellar_verifica_autenticita_ritira(%L)', pg_temp.f('rid'))) = 'OK:gia_chiusa');

-- ---------------------------------------------------------------------------------------------
-- D. Sentinel, privilegi e interruttori
-- ---------------------------------------------------------------------------------------------
select pg_temp.rec(29, 'Sentinel: 36 controlli distinti, i nuovi sono eseguibili e a zero nello stato sano',
  (select count(*) = 36 and count(distinct code) = 36 from brain.sentinel_checks())
  and (select bool_and(pg_temp.prova(c.query) = 'OK:0') from brain.sentinel_checks() c
        where c.code in ('autenticita_evidenze_senza_consenso', 'autenticita_foto_non_integre', 'verifiche_decise_ancora_aperte')));
set local session_replication_role = replica;
insert into private.autenticita_evidenze (foto_id, sha256, motore, esito, registrata_da)
values (pg_temp.f('fid')::uuid, repeat('b', 64), 'iniettata', '{"autenticita":"non_determinabile"}', 'wi020');
set local session_replication_role = origin;
select pg_temp.rec(30, 'Sentinel rileva come P0 un''evidenza sopravvissuta alla revoca',
  (select severity = 'P0' and pg_temp.prova(query) = 'OK:1' from brain.sentinel_checks() where code = 'autenticita_evidenze_senza_consenso'));
delete from private.autenticita_evidenze;

select pg_temp.rec(31, 'tabelle nuove chiuse a ogni ruolo client e funzioni interne non eseguibili',
  not exists (select 1 from unnest(array['anon', 'authenticated', 'service_role']) r,
       unnest(array['private.autenticita_foto', 'private.autenticita_evidenze']) t
     where has_table_privilege(r, t, 'select,insert,update,delete'))
  and not exists (select 1 from unnest(array['anon', 'authenticated', 'service_role']) r, pg_proc p
       join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'private' and p.proname in ('vino_canonico_documentazione', 'vino_canonico_visibile',
       'vino_collegato_documentazione', 'autenticita_foto_integra') and has_function_privilege(r, p.oid, 'execute'))
  and not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname in ('vini_canonici_scheda', 'vino_scheda_collegata', 'vino_scheda_collegata_servizio',
       'catalogo_admin_provenienza', 'cellar_verifica_autenticita_foto_disponibile', 'cellar_verifica_autenticita_foto_allega',
       'cellar_verifica_autenticita_mia', 'cellar_verifica_autenticita_ritira', 'azienda_admin_autenticita_foto',
       'autenticita_evidenza_registra') and (has_function_privilege('anon', p.oid, 'execute') or not p.prosecdef
       or not exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%'))));

-- ---------------------------------------------------------------------------------------------
-- E. Rilievi della review indipendente (migration 20261205100000)
-- ---------------------------------------------------------------------------------------------
select pg_temp.salva('rich2', pg_temp.utente(format('select public.cellar_verifica_autenticita_richiedi(%L, array[''annata_non_coerente''], true)', pg_temp.f('bott'))));
select pg_temp.salva('rid2', (select id::text from private.autenticita_richieste where stato <> 'chiusa' limit 1));
select pg_temp.salva('y3', pg_temp.utente(format('select public.cellar_verifica_autenticita_foto_allega(%L, %L, true)', pg_temp.f('rid2'), pg_temp.f('p1'))));
select pg_temp.salva('af2', pg_temp.admin(format('select public.azienda_admin_autenticita_foto(%L)::text', pg_temp.f('rid2'))));
select pg_temp.salva('fid', pg_temp.dati('af2') ->> 'foto_id');

select pg_temp.rec(32, 'la porta del revisore non consegna percorsi né l''identificativo del proprietario',
  not (pg_temp.dati('af2') ? 'percorso') and position(pg_temp.f('a') in pg_temp.f('af2')) = 0
  and pg_temp.servizio(format('select public.autenticita_foto_percorso(%L)', pg_temp.f('fid'))) = 'OK:' || pg_temp.f('p1')
  and pg_temp.admin(format('select public.autenticita_foto_percorso(%L)', pg_temp.f('fid'))) = '42501'
  and pg_temp.utente(format('select public.autenticita_foto_percorso(%L)', pg_temp.f('fid'))) = '42501', pg_temp.f('af2'));

set local session_replication_role = replica;
update public.bottle_units set ceduta_at = now() where id = pg_temp.f('bott')::uuid;
set local session_replication_role = origin;
select pg_temp.salva('z1', pg_temp.registra(2048, null, 'collaudo:ceduta'));
select pg_temp.salva('z2', pg_temp.servizio(format('select coalesce(public.autenticita_foto_percorso(%L), ''nulla'')', pg_temp.f('fid'))));
set local session_replication_role = replica;
update public.bottle_units set ceduta_at = null, immagini = array[pg_temp.f('p3')] where id = pg_temp.f('bott')::uuid;
set local session_replication_role = origin;
select pg_temp.salva('z3', pg_temp.registra(2048, null, 'collaudo:tolta'));
set local session_replication_role = replica;
update public.bottle_units set immagini = array[pg_temp.f('p1'), pg_temp.f('p3')] where id = pg_temp.f('bott')::uuid;
set local session_replication_role = origin;
select pg_temp.rec(33, 'bottiglia ceduta o foto tolta dalla bottiglia durante l''analisi: nulla si registra né si scarica',
  concat_ws(',', pg_temp.f('z1'), pg_temp.f('z2'), pg_temp.f('z3')) = 'OK:non_piu_valida,OK:nulla,OK:non_piu_valida'
  and (select count(*) from private.autenticita_evidenze) = 0, concat_ws(',', pg_temp.f('z1'), pg_temp.f('z2'), pg_temp.f('z3')));

select pg_temp.rec(34, 'la forma delle evidenze è chiusa anche nel database: chiavi estranee rifiutate',
  pg_temp.registra(2048, '{"autenticita":"non_determinabile","testo_letto":"Mario Rossi"}', 'collaudo:extra') = '23514');
select pg_temp.salva('g3', pg_temp.registra(2048, null, 'collaudo:valida'));

-- il revisore chiude la pratica: il consenso sulla foto deve restare raggiungibile e ritirabile
select pg_temp.salva('chius', pg_temp.admin(format('select public.azienda_admin_autenticita_decidi(%L, ''chiudi'', ''verifica conclusa'')', pg_temp.f('rid2'))));
update private.autenticita_settings set richieste_enabled = false, foto_enabled = false;
insert into brain.suspensions (target_type, target_key, reason, suspended_by) values ('globale', 'tutto', 'collaudo', 'wi020');
select pg_temp.salva('cons', pg_temp.utente('select public.cellar_verifica_autenticita_consensi()::text'));
select pg_temp.rec(35, 'pratica chiusa, funzioni spente e arresto generale: il consenso resta elencato al solo proprietario',
  pg_temp.f('g3') = 'OK:registrata'
  and (pg_temp.dati('cons') -> 0) @> jsonb_build_object('id', pg_temp.f('rid2'), 'stato', 'chiusa', 'produttore', 'Wi020 Produttore')
  and (pg_temp.dati('cons') -> 0 ->> 'consenso_foto_il') is not null and jsonb_array_length(pg_temp.dati('cons')) = 1
  and pg_temp.utente('select public.cellar_verifica_autenticita_consensi()::text', 'b') = 'OK:[]'
  and pg_temp.come('anon', null, 'select public.cellar_verifica_autenticita_consensi()::text') = '42501', pg_temp.f('cons'));
select pg_temp.salva('rit2', pg_temp.utente(format('select public.cellar_verifica_autenticita_ritira(%L)', pg_temp.f('rid2'))));
select pg_temp.rec(36, 'ritirando una pratica chiusa si eliminano le evidenze, l''elenco si svuota e la nota del revisore resta',
  pg_temp.f('rit2') = 'OK:gia_chiusa' and (select count(*) from private.autenticita_evidenze) = 0
  and pg_temp.utente('select public.cellar_verifica_autenticita_consensi()::text') = 'OK:[]'
  and (select nota_admin = 'verifica conclusa' from private.autenticita_richieste where id = pg_temp.f('rid2')::uuid), pg_temp.f('rit2'));
delete from brain.suspensions;
update private.autenticita_settings set richieste_enabled = true, foto_enabled = true;

-- ritiro con un lavoro derivato dal task di autenticità: il derivato non deve partire
set local session_replication_role = replica;
delete from brain.task_dependencies;
delete from brain.tasks;
delete from private.rate_limit_buckets;
set local session_replication_role = origin;
select pg_temp.salva('rich3', pg_temp.utente(format('select public.cellar_verifica_autenticita_richiedi(%L, array[''annata_non_coerente''], true)', pg_temp.f('bott'))));
select pg_temp.salva('rid3', (select id::text from private.autenticita_richieste where stato <> 'chiusa' limit 1));
select pg_temp.salva('padre', (select id::text from brain.tasks where task_type = 'autenticita.verifica'));
select pg_temp.salva('derivato', brain.enqueue_task('qualita.scansione', 'Derivato di collaudo', 3, '{}'::jsonb, 'wi020:derivato', true, null)::text);
insert into brain.task_dependencies (task_id, depends_on) values (pg_temp.f('derivato')::uuid, pg_temp.f('padre')::uuid);
select pg_temp.salva('rit3', pg_temp.utente(format('select public.cellar_verifica_autenticita_ritira(%L)', pg_temp.f('rid3'))));
select pg_temp.rec(37, 'ritiro: anche i lavori derivati dal task di autenticità sono annullati, per consenso ritirato',
  pg_temp.f('rit3') = 'OK:ritirata'
  and (select status = 'annullato' and decided_by = 'regola:consenso_ritirato' from brain.tasks where id = pg_temp.f('derivato')::uuid),
  pg_temp.f('rit3'));

select pg_temp.salva('senza', brain.enqueue_task('ricerca.verifica', 'Senza riferimento', 3, '{}'::jsonb, 'wi020:senza', true, null)::text);
select pg_temp.salva('storto', brain.enqueue_task('autenticita.verifica', 'Riferimento storto', 3,
  '{"richiesta_id":"non-un-uuid"}'::jsonb, 'wi020:storto', true, null)::text);
select pg_temp.salva('job', pg_temp.prova('select brain.close_obsolete_catalog_tasks(''wi020'')::text'));
select pg_temp.rec(38, 'task senza riferimento valido: non si chiudono da soli e non rompono il lavoro né Sentinel',
  pg_temp.f('job') like 'OK:%'
  and (select count(*) from brain.tasks where id in (pg_temp.f('senza')::uuid, pg_temp.f('storto')::uuid) and status = 'in_attesa') = 2
  and pg_temp.prova((select query from brain.sentinel_checks() where code = 'verifiche_decise_ancora_aperte')) like 'OK:%'
  and (select count(*) = 36 and count(distinct code) = 36 from brain.sentinel_checks()), pg_temp.f('job'));

-- produttore confluito: il vino collegato riporta il nome finale, come ricerca e scheda
update catalog.public_projection_settings set enabled = true;
select pg_temp.salva('link2', catalog.propose_wine_link(pg_temp.f('pw')::uuid, pg_temp.f('slug'), pg_temp.f('annata')::uuid, 'manual', 'wi020')::text);
select catalog.review_wine_link(pg_temp.f('link2')::bigint, 'activate', 'wi020');
set local session_replication_role = replica;
insert into catalog.producers (id, name, name_key, origin, status, provenance_note)
values ('20000000-0000-4000-8000-0000000000f1', 'Wi020 Produttore Finale', 'wi020 produttore finale', 'manual', 'active', 'fixture');
update catalog.producers set status = 'merged', merged_into = '20000000-0000-4000-8000-0000000000f1', merge_id = 1
 where id = (select producer_id from catalog.wines where id = pg_temp.f('wine')::uuid);
set local session_replication_role = origin;
select pg_temp.salva('fuso', pg_temp.utente(format('select public.vino_scheda_collegata(%L)::text', pg_temp.f('pw'))));
select pg_temp.rec(39, 'produttore confluito: il vino collegato usa il nome finale',
  pg_temp.dati('fuso') ->> 'produttore' = 'Wi020 Produttore Finale', pg_temp.f('fuso'));

select id, descrizione, passed, detail from esiti order by id;

rollback;
