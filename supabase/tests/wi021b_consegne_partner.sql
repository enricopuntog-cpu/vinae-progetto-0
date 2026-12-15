-- WI-PARTNER-RELEASE-01 [B] (griglia wi021b): protezione, nel database, delle consegne dei produttori (fonti PARTNER-*).
--
-- RED prima della migration 20261225110000: un ruolo caricatore chiudeva con `finish_import_run` (o scrivendo i record) una consegna
-- vecchia, senza ordine, senza decisione e senza autorizzazione tecnica; la conferma viaggiava con lo stesso comando dell'import.
-- Dopo: l'unica porta di chiusura è `catalog.partner_import_finish`, che ricalcola l'impronta dallo staging e rifiuta (VD001) ciò che
-- non è ordinato; la decisione è emessa dal curatore, legata alla consegna corrente E a quella da applicare, a uso singolo;
-- il caricatore non ha altra strada. Dati SINTETICI. SOLO stack Supabase locale/effimero. Tutto chiuso da ROLLBACK.
-- Output: `id, descrizione, passed, detail`.

begin;

\set ON_ERROR_STOP on

do $$
begin
  if exists (select 1 from auth.users where email is null or email not like '%.test') then
    raise exception 'Guard wi021b: il database contiene utenti reali, griglia rifiutata.';
  end if;
  if (select count(*) from catalog.wines) <> 0 or exists (select 1 from catalog.contributions where status = 'aperta') then
    raise exception 'Guard wi021b: il catalogo canonico o la coda delle proposte non e vuoto, griglia rifiutata.';
  end if;
  if exists (select 1 from catalog.sources where code like 'PARTNER-%') then
    raise exception 'Guard wi021b: esistono gia fonti Partner, griglia rifiutata.';
  end if;
end $$;

create temp table esiti (id integer primary key, descrizione text not null, passed boolean not null, detail text not null) on commit drop;
create temp table fx (k text primary key, v text) on commit drop;

create function pg_temp.rec(p_id integer, p_desc text, p_ok boolean, p_detail text default '')
returns void language sql as $f$ insert into esiti values (p_id, p_desc, coalesce(p_ok, false), coalesce(p_detail, '')) $f$;
create function pg_temp.h(p_x text) returns text language sql as $f$ select md5(p_x) || md5(p_x || 'x') $f$;
create function pg_temp.come(p_ruolo text, p_sql text) returns text language plpgsql as $f$
declare v text;
begin
  begin
    execute format('set local role %I', p_ruolo);
    execute p_sql into v;
    reset role;
    return 'OK:' || coalesce(v, '');
  exception when others then
    reset role;
    return sqlstate || ':' || sqlerrm;
  end;
end;
$f$;
create function pg_temp.cura(p_sql text) returns text language sql as $f$ select pg_temp.come('catalog_curator', p_sql) $f$;
create function pg_temp.carica(p_sql text) returns text language sql as $f$ select pg_temp.come('catalog_loader', p_sql) $f$;

-- una riga di staging: produttore, vino e «versione» del contenuto
create function pg_temp.rw(p_ext text, p_prod text, p_ver integer) returns jsonb language sql as $f$
  select jsonb_build_object('external_id', p_ext, 'status', 'active', 'scope', 'wine', 'country', 'Italy', 'region', 'Veneto',
    'payload', jsonb_build_object('external_id', p_ext, 'producer', jsonb_build_object('name', p_prod), 'wine', jsonb_build_object('name', 'Vino ' || p_ext), 'ver', p_ver),
    'raw', '{}'::jsonb, 'content_hash', pg_temp.h(p_ext || ':' || p_ver))
$f$;
-- una consegna: p_n record con prefisso, produttore e versione
create function pg_temp.dl(p_prefix text, p_prod text, p_n integer, p_ver integer) returns jsonb language sql as $f$
  select coalesce(jsonb_agg(pg_temp.rw(p_prefix || g, p_prod, p_ver) order by g), '[]'::jsonb) from generate_series(1, p_n) g
$f$;
-- impronta di contenuto attesa, calcolata qui in modo indipendente dalla porta (identificativo:contenuto, ordine in byte)
create function pg_temp.dig(p_rows jsonb) returns text language sql as $f$
  select encode(sha256(convert_to(coalesce(string_agg((e ->> 'external_id') || ':' || (e ->> 'content_hash'), E'\n'
         order by ((e ->> 'external_id') || ':' || (e ->> 'content_hash')) collate "C"), ''), 'UTF8')), 'hex')
    from jsonb_array_elements(p_rows) e
$f$;
create function pg_temp.sid(p_code text) returns uuid language sql as $f$ select id from catalog.sources where code = p_code $f$;
create function pg_temp.corrente(p_code text) returns uuid language sql as $f$
  select r.id from catalog.import_runs r where r.source_id = pg_temp.sid(p_code) and r.status = 'succeeded' order by r.seq desc limit 1
$f$;

-- il caricatore imposta il marcatore di chiusura (lo può fare: è una impostazione di sessione) e poi chiude da sé la riga del tentativo
create function pg_temp.forgia(p_run uuid) returns text language plpgsql as $f$
begin
  set local role catalog_loader;
  begin
    perform set_config('catalog.finishing', p_run::text, true);
    update catalog.import_runs set status = 'succeeded', finished_at = now() where id = p_run;
    reset role;
    return 'OK:chiusura riuscita';
  exception when others then
    reset role;
    return sqlstate || ':' || sqlerrm;
  end;
end;
$f$;
-- avvio come il CLI: begin + staging, da caricatore. Restituisce l'id del tentativo o 'ERR:…'
create function pg_temp.avvia(p_code text, p_rows jsonb) returns text language plpgsql as $f$
declare v_run uuid;
begin
  set local role catalog_loader;
  begin
    select (catalog.begin_import_run(p_code, pg_temp.h(p_rows::text || clock_timestamp()::text), 'f', jsonb_array_length(p_rows), 'test', false, interval '10 minutes', true) ->> 'run_id')::uuid into v_run;
    perform catalog.stage_source_records(v_run, p_rows);
    reset role;
    return v_run::text;
  exception when others then
    reset role;
    return 'ERR:' || sqlstate || ':' || sqlerrm;
  end;
end;
$f$;
-- chiusura come il CLI: la porta; se rifiuta, il tentativo si chiude `failed`. Restituisce 'OK' o 'SQLSTATE:dettaglio'
create function pg_temp.chiudi(p_run uuid, p_n integer, p_date text) returns text language plpgsql as $f$
declare v_det text;
begin
  set local role catalog_loader;
  begin
    perform catalog.partner_import_finish(p_run, p_n, jsonb_strip_nulls(jsonb_build_object('data_rows', p_n, 'coverage', 'complete', 'allow_mass_removal', true, 'partner_catalog_date', p_date)));
    reset role;
    return 'OK';
  exception when others then
    get stacked diagnostics v_det = pg_exception_detail;
    perform catalog.fail_import_run(p_run, 'rifiutata: ordine delle consegne');
    reset role;
    return sqlstate || ':' || coalesce(v_det, sqlerrm);
  end;
end;
$f$;
create function pg_temp.consegna(p_code text, p_rows jsonb, p_date text) returns text language plpgsql as $f$
declare v text := pg_temp.avvia(p_code, p_rows);
begin
  if v like 'ERR:%' then return v; end if;
  return pg_temp.chiudi(v::uuid, jsonb_array_length(p_rows), p_date);
end;
$f$;
create function pg_temp.motivi(p_res text) returns text[] language sql as $f$
  select case when p_res like 'VD001:%' then array(select jsonb_array_elements_text(substr(p_res, 7)::jsonb -> 'cause') order by 1) else '{}'::text[] end
$f$;
create function pg_temp.vuoto(p_res text, p_motivo text) returns boolean language sql as $f$ select pg_temp.motivi(p_res) @> array[p_motivo] $f$;
create function pg_temp.stato(p_code text) returns text language sql as $f$
  select string_agg(r.external_id || '=' || r.content_hash || case when r.removed_from_source_at is not null then 'X' else '' end, ',' order by r.external_id)
    from catalog.source_records r where r.source_id = pg_temp.sid(p_code)
$f$;

-- ---------------------------------------------------------------------------------------------------------------------
-- fixture: due fonti Partner autorizzate (autorizzazione LEGALE), una fonte non Partner
-- ---------------------------------------------------------------------------------------------------------------------
insert into catalog.sources (code, name, authorization_status, trust_tier, license, attribution_text) values
  ('PARTNER-T1', 'Casa T1 sintetica', 'authorized', 3, 'licenza di prova', 'attribuzione'),
  ('PARTNER-T2', 'Casa T2 sintetica', 'authorized', 3, 'licenza di prova', 'attribuzione'),
  ('PARTNER-T3', 'Casa T3 sintetica', 'authorized', 3, 'licenza di prova', 'attribuzione'),
  ('SINT-B1', 'Fonte ordinaria sintetica', 'authorized', 3, 'licenza di prova', 'attribuzione');

-- 1. senza autorizzazione tecnica un tentativo Partner non nasce (l'autorizzazione legale non basta)
select pg_temp.rec(1, 'senza autorizzazione tecnica il tentativo non nasce, anche con la fonte autorizzata sul piano legale',
  pg_temp.avvia('PARTNER-T1', pg_temp.dl('A', 'Cantina Uno', 5, 1)) like 'ERR:42501:%importazione tecnica non autorizzata%'
  and (select count(*) from catalog.import_runs where source_id = pg_temp.sid('PARTNER-T1')) = 0,
  pg_temp.avvia('PARTNER-T1', pg_temp.dl('A', 'Cantina Uno', 5, 1)));

-- 2. privilegi delle porte nuove
select pg_temp.rec(2, 'le porte del curatore non sono eseguibili dal caricatore; la porta di chiusura non dal curatore',
  pg_temp.carica($$select catalog.partner_import_authorize('PARTNER-T1', now() + interval '10 days', 'tentativo del caricatore', 'caricatore')$$) like '42501:%'
  and pg_temp.carica($$select catalog.partner_import_revoke('PARTNER-T1', 'tentativo del caricatore', 'caricatore')$$) like '42501:%'
  and pg_temp.carica($$select catalog.partner_delivery_restore_authorize('PARTNER-T1', gen_random_uuid(), repeat('a', 64), 'tentativo del caricatore', 'caricatore')$$) like '42501:%'
  and pg_temp.cura($$select catalog.partner_import_finish(gen_random_uuid(), 1, '{}')$$) like '42501:%'
  and pg_temp.come('anon', $$select catalog.partner_import_enabled(gen_random_uuid())::text$$) like '42501:%'
  and pg_temp.come('authenticated', $$select catalog.partner_import_finish(gen_random_uuid(), 1, '{}')::text$$) like '42501:%'
  and pg_temp.carica($$select count(*)::text from catalog.canonical_events$$) like '42501:%',
  pg_temp.carica($$select catalog.partner_import_authorize('PARTNER-T1', now() + interval '10 days', 'tentativo del caricatore', 'caricatore')$$));

-- 3. l'autorizzazione tecnica ha regole: scadenza entro 90 giorni, motivo, esecutore, solo fonti Partner autorizzate
select pg_temp.rec(3, 'autorizzazione tecnica: scadenza oltre 90 giorni, nel passato, motivo corto, esecutore vuoto, fonte non Partner → rifiutate',
  pg_temp.cura($$select catalog.partner_import_authorize('PARTNER-T1', now() + interval '91 days', 'motivo sufficiente', 'curatore')$$) like '22023:%'
  and pg_temp.cura($$select catalog.partner_import_authorize('PARTNER-T1', now() - interval '1 day', 'motivo sufficiente', 'curatore')$$) like '22023:%'
  and pg_temp.cura($$select catalog.partner_import_authorize('PARTNER-T1', now() + interval '5 days', 'corto', 'curatore')$$) like '22023:%'
  and pg_temp.cura($$select catalog.partner_import_authorize('PARTNER-T1', now() + interval '5 days', 'motivo sufficiente', '')$$) like '22023:%'
  and pg_temp.cura($$select catalog.partner_import_authorize('SINT-B1', now() + interval '5 days', 'motivo sufficiente', 'curatore')$$) like '22023:%'
  and not catalog.partner_import_enabled(pg_temp.sid('PARTNER-T1')),
  'ok');

-- autorizzazione tecnica per T1, T2 (e non per T3)
select pg_temp.cura($$select catalog.partner_import_authorize('PARTNER-T1', now() + interval '30 days', 'primo giro sintetico di prova', 'curatore di prova')$$);
select pg_temp.cura($$select catalog.partner_import_authorize('PARTNER-T2', now() + interval '30 days', 'primo giro sintetico di prova', 'curatore di prova')$$);

-- 4. prima consegna: applicata dalla porta; lo storico lo scrive la porta (impronta ricalcolata dallo staging, non dichiarata)
insert into fx select 'd1', pg_temp.dl('A', 'Cantina Uno', 5, 1)::text;
insert into fx select 'r4', pg_temp.consegna('PARTNER-T1', (select v::jsonb from fx where k = 'd1'), '2026-01-10');
select pg_temp.rec(4, 'la prima consegna si applica dalla porta; impronta, produttori e data nello storico sono quelli ricalcolati dal database',
  (select v from fx where k = 'r4') = 'OK'
  and (select counts #>> '{partner_delivery,content_sha256}' from catalog.import_runs where id = pg_temp.corrente('PARTNER-T1')) = pg_temp.dig((select v::jsonb from fx where k = 'd1'))
  and (select counts #>> '{partner_delivery,catalog_date}' from catalog.import_runs where id = pg_temp.corrente('PARTNER-T1')) = '2026-01-10'
  and (select counts #> '{partner_delivery,producers}' from catalog.import_runs where id = pg_temp.corrente('PARTNER-T1')) = '["cantina uno"]'::jsonb
  and (select count(*) from catalog.source_records where source_id = pg_temp.sid('PARTNER-T1')) = 5,
  (select v from fx where k = 'r4') || ' ' || coalesce((select counts -> 'partner_delivery' from catalog.import_runs where id = pg_temp.corrente('PARTNER-T1'))::text, 'nessuna corsa'));

-- 5. stesso giorno, contenuto diverso → rifiutata; nulla cambia; il tentativo si chiude failed
insert into fx select 'st5', pg_temp.stato('PARTNER-T1');
insert into fx select 'r5', pg_temp.consegna('PARTNER-T1', pg_temp.dl('A', 'Cantina Uno', 5, 2), '2026-01-10');
select pg_temp.rec(5, 'stesso giorno con contenuto diverso → VD001 stessa_data_contenuto_diverso; i record e lo storico non cambiano; tentativo failed',
  pg_temp.vuoto((select v from fx where k = 'r5'), 'stessa_data_contenuto_diverso')
  and pg_temp.stato('PARTNER-T1') = (select v from fx where k = 'st5')
  and (select status from catalog.import_runs where source_id = pg_temp.sid('PARTNER-T1') order by seq desc limit 1) = 'failed',
  (select v from fx where k = 'r5'));

-- 6. data precedente / assente
insert into fx select 'r6a', pg_temp.consegna('PARTNER-T1', pg_temp.dl('A', 'Cantina Uno', 5, 2), '2026-01-05');
insert into fx select 'r6b', pg_temp.consegna('PARTNER-T1', pg_temp.dl('A', 'Cantina Uno', 5, 2), null);
select pg_temp.rec(6, 'data del catalogo precedente o assente → rifiutate; data malformata o nel futuro → errore dell''operatore',
  pg_temp.vuoto((select v from fx where k = 'r6a'), 'data_catalogo_precedente')
  and pg_temp.vuoto((select v from fx where k = 'r6b'), 'data_catalogo_assente')
  and pg_temp.consegna('PARTNER-T1', pg_temp.dl('A', 'Cantina Uno', 5, 2), '2026-02-30') like '22023:%'
  and pg_temp.consegna('PARTNER-T1', pg_temp.dl('A', 'Cantina Uno', 5, 2), '2099-01-01') like '22023:%'
  and pg_temp.consegna('PARTNER-T1', pg_temp.dl('A', 'Cantina Uno', 5, 2), 'ieri') like '22023:%',
  (select v from fx where k = 'r6a') || ' | ' || (select v from fx where k = 'r6b'));

-- 7. una consegna più nuova con contenuto nuovo si applica senza decisione
insert into fx select 'r7', pg_temp.consegna('PARTNER-T1', pg_temp.dl('A', 'Cantina Uno', 5, 2), '2026-02-01');
select pg_temp.rec(7, 'consegna più recente con contenuto nuovo → applicata senza decisione (decision null)',
  (select v from fx where k = 'r7') = 'OK'
  and (select counts #> '{partner_delivery,decision}' from catalog.import_runs where id = pg_temp.corrente('PARTNER-T1')) = 'null'::jsonb
  and (select count(*) from catalog.source_records where source_id = pg_temp.sid('PARTNER-T1') and content_hash = pg_temp.h('A1:2')) = 1,
  'ok');
insert into fx select 'run_d2', pg_temp.corrente('PARTNER-T1')::text;

-- 8. contenuto già superato, anche sotto una data nuova: record tornano a valori precedenti
insert into fx select 'r8', pg_temp.consegna('PARTNER-T1', (select v::jsonb from fx where k = 'd1'), '2026-03-01');
select pg_temp.rec(8, 'un file vecchio con data nuova → VD001 contenuto_gia_superato + record_tornano_a_valori_precedenti',
  pg_temp.vuoto((select v from fx where k = 'r8'), 'contenuto_gia_superato') and pg_temp.vuoto((select v from fx where k = 'r8'), 'record_tornano_a_valori_precedenti')
  and (select count(*) from catalog.source_records where source_id = pg_temp.sid('PARTNER-T1') and content_hash = pg_temp.h('A1:2')) = 1,
  (select v from fx where k = 'r8'));

-- 9. il ripristino è legato alla consegna CORRENTE e a quella DA APPLICARE
select pg_temp.rec(9, 'ripristino: consegna corrente sbagliata, impronta non valida, motivo corto → rifiutati; la decisione per un altro contenuto non vale',
  pg_temp.cura(format($$select catalog.partner_delivery_restore_authorize('PARTNER-T1', %L::uuid, %L, 'la casa conferma la vecchia lista', 'curatore di prova')$$, gen_random_uuid(), pg_temp.dig((select v::jsonb from fx where k = 'd1')))) like '22023:%non si riferisce alla consegna corrente%'
  and pg_temp.cura(format($$select catalog.partner_delivery_restore_authorize('PARTNER-T1', %L::uuid, 'xyz', 'la casa conferma la vecchia lista', 'curatore di prova')$$, pg_temp.corrente('PARTNER-T1'))) like '22023:%'
  and pg_temp.cura(format($$select catalog.partner_delivery_restore_authorize('PARTNER-T1', %L::uuid, %L, 'corto', 'curatore di prova')$$, pg_temp.corrente('PARTNER-T1'), pg_temp.dig((select v::jsonb from fx where k = 'd1')))) like '22023:%'
  and pg_temp.cura(format($$select catalog.partner_delivery_restore_authorize('PARTNER-T2', %L::uuid, %L, 'la casa conferma la vecchia lista', 'curatore di prova')$$, pg_temp.corrente('PARTNER-T1'), pg_temp.dig((select v::jsonb from fx where k = 'd1')))) like '22023:%',
  'ok');
-- decisione per un contenuto DIVERSO (versione 3) emessa sulla consegna corrente giusta
select pg_temp.cura(format($$select catalog.partner_delivery_restore_authorize('PARTNER-T1', %L::uuid, %L, 'ripristino di un contenuto diverso', 'curatore di prova')$$, pg_temp.corrente('PARTNER-T1'), pg_temp.dig(pg_temp.dl('A', 'Cantina Uno', 5, 3))));
insert into fx select 'r9b', pg_temp.consegna('PARTNER-T1', (select v::jsonb from fx where k = 'd1'), '2026-03-01');
select pg_temp.rec(10, 'una decisione emessa per un altro contenuto non autorizza la consegna da applicare',
  pg_temp.vuoto((select v from fx where k = 'r9b'), 'contenuto_gia_superato'), (select v from fx where k = 'r9b'));

-- 11. ripristino regolare: decisione per consegna corrente + contenuto → applicata, motivazione nello storico, decisione consumata
select pg_temp.cura(format($$select catalog.partner_delivery_restore_authorize('PARTNER-T1', %L::uuid, %L, 'la casa conferma la vecchia lista', 'curatore di prova')$$, pg_temp.corrente('PARTNER-T1'), pg_temp.dig((select v::jsonb from fx where k = 'd1'))));
insert into fx select 'r11', pg_temp.consegna('PARTNER-T1', (select v::jsonb from fx where k = 'd1'), '2026-03-01');
select pg_temp.rec(11, 'ripristino applicato dalla porta; lo storico conserva consegna sostituita, motivo, motivi, evento di decisione e chi l''ha emessa',
  (select v from fx where k = 'r11') = 'OK'
  and (select counts #>> '{partner_delivery,decision,over_run}' from catalog.import_runs where id = pg_temp.corrente('PARTNER-T1')) = (select v from fx where k = 'run_d2')
  and (select counts #>> '{partner_delivery,decision,reason}' from catalog.import_runs where id = pg_temp.corrente('PARTNER-T1')) = 'la casa conferma la vecchia lista'
  and (select counts #>> '{partner_delivery,decision,authorized_by}' from catalog.import_runs where id = pg_temp.corrente('PARTNER-T1')) = 'curatore di prova'
  and (select counts #> '{partner_delivery,decision,motives}' from catalog.import_runs where id = pg_temp.corrente('PARTNER-T1')) @> '["contenuto_gia_superato"]'::jsonb
  and (select count(*) from catalog.canonical_events where action = 'partner_delivery_restore_consume' and entity_ref = 'PARTNER-T1') = 1
  and (select count(*) from catalog.source_records where source_id = pg_temp.sid('PARTNER-T1') and content_hash = pg_temp.h('A1:1')) = 1,
  (select v from fx where k = 'r11') || ' ' || coalesce((select counts #> '{partner_delivery,decision}' from catalog.import_runs where id = pg_temp.corrente('PARTNER-T1'))::text, ''));

-- 12. a uso singolo e legata: il ripristino già consumato non vale per la consegna seguente (la consegna corrente è cambiata)
insert into fx select 'r12', pg_temp.consegna('PARTNER-T1', pg_temp.dl('A', 'Cantina Uno', 5, 2), '2026-03-02');
select pg_temp.rec(12, 'la decisione consumata non vale più: rifare la consegna sostituita richiede una nuova decisione',
  pg_temp.vuoto((select v from fx where k = 'r12'), 'contenuto_gia_superato') or pg_temp.vuoto((select v from fx where k = 'r12'), 'record_tornano_a_valori_precedenti'),
  (select v from fx where k = 'r12'));

-- 13. decisione scaduta (evento anteriore inserito direttamente: il registro è append-only ma accetta l'inserimento del proprietario)
insert into catalog.canonical_events (action, entity_type, entity_ref, actor, detail)
values ('partner_delivery_restore_authorize', 'partner_delivery', 'PARTNER-T1', 'curatore di prova',
  jsonb_build_object('over_run', pg_temp.corrente('PARTNER-T1'), 'content_sha256', pg_temp.dig(pg_temp.dl('A', 'Cantina Uno', 5, 2)),
                     'reason', 'decisione scaduta di prova', 'valid_until', now() - interval '1 hour'));
insert into fx select 'r13', pg_temp.consegna('PARTNER-T1', pg_temp.dl('A', 'Cantina Uno', 5, 2), '2026-03-02');
select pg_temp.rec(13, 'una decisione scaduta non autorizza',
  pg_temp.motivi((select v from fx where k = 'r13')) <> '{}'::text[] and (select v from fx where k = 'r13') like 'VD001:%', (select v from fx where k = 'r13'));

-- 14. ritirati che ricompaiono identici: la consegna 4 record ritira A5; poi A5 ricompare identico
insert into fx select 'r14a', pg_temp.consegna('PARTNER-T1', pg_temp.dl('A', 'Cantina Uno', 4, 1), '2026-04-01');
insert into fx select 'a5_ritirato', coalesce((select (removed_from_source_at is not null)::text from catalog.source_records where source_id = pg_temp.sid('PARTNER-T1') and external_id = 'A5'), 'assente');
insert into fx select 'r14b', pg_temp.consegna('PARTNER-T1', pg_temp.dl('A', 'Cantina Uno', 5, 1), '2026-04-02');
select pg_temp.rec(14, 'consegna completa senza A5 → A5 ritirato; poi A5 identico ricompare → VD001 record_ritirati_che_ricompaiono',
  (select v from fx where k = 'r14a') = 'OK' and (select v from fx where k = 'a5_ritirato') = 'true'
  and pg_temp.vuoto((select v from fx where k = 'r14b'), 'record_ritirati_che_ricompaiono'),
  (select v from fx where k = 'r14a') || ' ' || (select v from fx where k = 'a5_ritirato') || ' ' || (select v from fx where k = 'r14b'));

-- 15. produttore nuovo nella fonte: richiede decisione (derogabile)
insert into fx select 'd5', (pg_temp.dl('A', 'Cantina Uno', 4, 1) || pg_temp.dl('B', 'Cantina Nuova', 2, 1))::text;
insert into fx select 'r15', pg_temp.consegna('PARTNER-T1', (select v::jsonb from fx where k = 'd5'), '2026-05-01');
select pg_temp.cura(format($$select catalog.partner_delivery_restore_authorize('PARTNER-T1', %L::uuid, %L, 'la casa amplia il perimetro con un secondo marchio', 'curatore di prova')$$, pg_temp.corrente('PARTNER-T1'), pg_temp.dig((select v::jsonb from fx where k = 'd5'))));
insert into fx select 'r15b', pg_temp.consegna('PARTNER-T1', (select v::jsonb from fx where k = 'd5'), '2026-05-01');
select pg_temp.rec(15, 'produttore nuovo per la fonte → VD001 produttore_nuovo_nella_fonte; con la decisione per quel contenuto → applicata',
  pg_temp.vuoto((select v from fx where k = 'r15'), 'produttore_nuovo_nella_fonte')
  and (select v from fx where k = 'r15b') = 'OK'
  and (select counts #> '{partner_delivery,producers}' from catalog.import_runs where id = pg_temp.corrente('PARTNER-T1')) = '["cantina nuova","cantina uno"]'::jsonb,
  (select v from fx where k = 'r15') || ' | ' || (select v from fx where k = 'r15b'));

-- 16. identità del produttore: la stessa casa non sta sotto due fonti Partner (rifiuto NON derogabile, nemmeno con una decisione)
insert into fx select 'r16a', pg_temp.consegna('PARTNER-T2', pg_temp.dl('C', 'CANTINA  UNO', 3, 1), '2026-05-02');
select pg_temp.rec(16, 'la stessa casa (stesso nome normalizzato) già sotto un''altra fonte Partner → VD001 identita_produttore_ambigua, non derogabile',
  pg_temp.vuoto((select v from fx where k = 'r16a'), 'identita_produttore_ambigua')
  and (select v from fx where k = 'r16a') like '%"non_derogabile": true%'
  and (select count(*) from catalog.source_records where source_id = pg_temp.sid('PARTNER-T2')) = 0, (select v from fx where k = 'r16a'));
select pg_temp.consegna('PARTNER-T2', pg_temp.dl('C', 'Cantina Due', 3, 1), '2026-05-02');
select pg_temp.cura(format($$select catalog.partner_delivery_restore_authorize('PARTNER-T2', %L::uuid, %L, 'tentativo di derogare l''identita', 'curatore di prova')$$, pg_temp.corrente('PARTNER-T2'),
  pg_temp.dig(pg_temp.dl('C', 'Cantina Due', 3, 1) || pg_temp.dl('D', 'Cantina Nuova', 1, 1))));
select pg_temp.rec(17, 'nemmeno una decisione del curatore supera l''ambiguità di identità (un produttore nuovo già sotto T1)',
  pg_temp.vuoto(pg_temp.consegna('PARTNER-T2', pg_temp.dl('C', 'Cantina Due', 3, 1) || pg_temp.dl('D', 'Cantina Nuova', 1, 1), '2026-05-03'), 'identita_produttore_ambigua'),
  'ok');

-- 18. nessun percorso alternativo del caricatore
do $$
declare
  v_run uuid; v_res text[] := '{}'; v_src uuid := pg_temp.sid('PARTNER-T1'); v_rec bigint; v_ok boolean := true; v_why text := '';
  v_av text;
begin
  -- tentativo aperto con staging regolare di una consegna (più vecchia) che la porta rifiuterebbe
  v_av := pg_temp.avvia('PARTNER-T1', pg_temp.dl('A', 'Cantina Uno', 4, 2) || pg_temp.dl('B', 'Cantina Nuova', 2, 1));
  v_run := v_av::uuid;
  select id into v_rec from catalog.source_records where source_id = v_src and external_id = 'A1';
  v_res := array[
    -- a) chiusura diretta con la funzione generica
    pg_temp.carica(format($q$select catalog.finish_import_run(%L::uuid, 6, '{"data_rows":6,"coverage":"complete","allow_mass_removal":true}')::text$q$, v_run)),
    -- b) marcatore falsificato + chiusura diretta della riga del tentativo
    pg_temp.carica(format($q$with u as (update catalog.import_runs set status = 'succeeded', finished_at = now() where id = %L::uuid returning 1) select count(*)::text from u$q$, v_run)),
    -- c) scrittura diretta di un record della fonte
    pg_temp.carica(format($q$with u as (update catalog.source_records set content_hash = %L where id = %s returning 1) select count(*)::text from u$q$, pg_temp.h('forgiato'), v_rec)),
    pg_temp.carica(format($q$with u as (insert into catalog.source_records (source_id, external_id, status, scope, payload, raw, content_hash, first_seen_run, changed_in_run)
        values (%L::uuid, 'FORGIATO', 'active', 'wine', '{}', '{}', %L, %L::uuid, %L::uuid) returning 1) select count(*)::text from u$q$, v_src, pg_temp.h('f'), v_run, v_run)),
    -- d) evento di un record della fonte
    pg_temp.carica(format($q$with u as (insert into catalog.source_record_events (source_record_id, run_id, event_type, old_hash, new_hash) values (%s, %L::uuid, 'updated', %L, %L) returning 1) select count(*)::text from u$q$, v_rec, v_run, pg_temp.h('o'), pg_temp.h('n'))),
    -- e) storico delle consegne scritto a mano sul tentativo aperto, e su un tentativo nuovo
    pg_temp.carica(format($q$with u as (update catalog.import_runs set counts = '{"partner_delivery":{"catalog_date":"2099-01-01"}}' where id = %L::uuid returning 1) select count(*)::text from u$q$, v_run)),
    pg_temp.carica(format($q$with u as (insert into catalog.import_runs (snapshot_id, source_id, attempt_no, importer_version, status, finished_at, counts)
        select snapshot_id, source_id, 99, 'x', 'skipped', now(), '{"partner_delivery":{"catalog_date":"2099-01-01"}}' from catalog.import_runs where id = %L::uuid returning 1) select count(*)::text from u$q$, v_run)),
    -- f) marcatore impostato dal caricatore stesso e poi chiusura della riga: la guardia generica lo lascia passare, quella Partner no
    pg_temp.forgia(v_run)
  ];
  for i in 1..array_length(v_res, 1) loop
    if v_res[i] not like '42501:%' and not (i = 2 and v_res[i] like '55000:%') then v_ok := false; v_why := v_why || i || '=' || left(v_res[i], 80) || '; '; end if;
  end loop;
  insert into fx values ('bypass_ok', v_ok::text), ('bypass_why', v_why), ('bypass_run', v_run::text);
  perform pg_temp.chiudi(v_run, 6, '2026-06-01');  -- la porta rifiuta (data vecchia/produttore): il tentativo si chiude failed
end $$;
select pg_temp.rec(18, 'un ruolo caricatore non chiude né scrive una fonte Partner senza la porta (finish diretto, UPDATE di stato con marcatore falsificato, INSERT/UPDATE di record, eventi, storico a mano)',
  (select v from fx where k = 'bypass_ok') = 'true', (select v from fx where k = 'bypass_why'));
select pg_temp.rec(19, 'dopo i tentativi di bypass nulla è cambiato: record e storico sono quelli della consegna corrente; il tentativo è chiuso failed',
  (select status from catalog.import_runs where id = (select v::uuid from fx where k = 'bypass_run')) = 'failed'
  and not exists (select 1 from catalog.source_records where source_id = pg_temp.sid('PARTNER-T1') and external_id = 'FORGIATO')
  and not exists (select 1 from catalog.import_runs where source_id = pg_temp.sid('PARTNER-T1') and counts #>> '{partner_delivery,catalog_date}' = '2099-01-01'),
  'ok');

-- 20. la porta ignora lo storico dichiarato dal chiamante e rifiuta una fonte non Partner
insert into fx select 'run20', pg_temp.avvia('PARTNER-T1', pg_temp.dl('A', 'Cantina Uno', 4, 1) || pg_temp.dl('B', 'Cantina Nuova', 2, 1) || pg_temp.dl('E', 'Cantina Nuova', 1, 1));
insert into fx select 'r20', pg_temp.carica(format($q$select catalog.partner_import_finish(%L::uuid, 7, '{"data_rows":7,"coverage":"complete","allow_mass_removal":true,"partner_catalog_date":"2026-06-01","partner_delivery":{"catalog_date":"2000-01-01","content_sha256":"falso","decision":{"reason":"forgiata"}}}')::text$q$, (select v from fx where k = 'run20')));
insert into fx select 'run20b', pg_temp.avvia('SINT-B1', pg_temp.dl('S0', 'Casa Ordinaria', 1, 1));
insert into fx select 'r20b', pg_temp.carica(format($q$select catalog.partner_import_finish(%L::uuid, 1, '{}')::text$q$, (select v from fx where k = 'run20b')));
select pg_temp.carica(format($q$select catalog.fail_import_run(%L::uuid, 'chiusa dal test')::text$q$, (select v from fx where k = 'run20b')));
select pg_temp.rec(20, 'lo storico dichiarato nel riepilogo è scartato (l''impronta è quella ricalcolata, la decisione null); la porta rifiuta una fonte non Partner',
  (select v from fx where k = 'r20') like 'OK:%'
  and (select counts #>> '{partner_delivery,content_sha256}' from catalog.import_runs where id = pg_temp.corrente('PARTNER-T1')) = pg_temp.dig(pg_temp.dl('A', 'Cantina Uno', 4, 1) || pg_temp.dl('B', 'Cantina Nuova', 2, 1) || pg_temp.dl('E', 'Cantina Nuova', 1, 1))
  and (select counts #> '{partner_delivery,decision}' from catalog.import_runs where id = pg_temp.corrente('PARTNER-T1')) = 'null'::jsonb
  and (select v from fx where k = 'r20b') like '22023:%',
  (select v from fx where k = 'r20') || ' | ' || (select v from fx where k = 'r20b'));

-- 21. le fonti non Partner non cambiano: stesso percorso di prima, finish_import_run diretto del caricatore, scrittura dei record
insert into fx select 'run21', pg_temp.avvia('SINT-B1', pg_temp.dl('S', 'Casa Ordinaria', 6, 1));
insert into fx select 'r21', pg_temp.carica(format($q$select catalog.finish_import_run(%L::uuid, 6, '{"data_rows":6,"coverage":"complete"}')::text$q$, (select v from fx where k = 'run21')));
select pg_temp.rec(21, 'fonte non Partner: begin + staging + finish_import_run dal caricatore funziona come prima (trigger e porte non la toccano)',
  (select v from fx where k = 'r21') like 'OK:%'
  and (select count(*) from catalog.source_records where source_id = pg_temp.sid('SINT-B1')) = 6
  and (select count(*) from catalog.import_runs where source_id = pg_temp.sid('SINT-B1') and status = 'succeeded') = 1,
  (select v from fx where k = 'r21'));

-- 22. revoca dell'autorizzazione tecnica: non nasce un nuovo tentativo; un tentativo in corso non si chiude; scaduta = disabilitata
insert into fx select 'run_t2', pg_temp.avvia('PARTNER-T2', pg_temp.dl('C', 'Cantina Due', 3, 2));
select pg_temp.cura($$select catalog.partner_import_revoke('PARTNER-T2', 'sospensione dell''importazione per verifica', 'curatore di prova')$$);
insert into fx select 'r22a', pg_temp.chiudi((select v::uuid from fx where k = 'run_t2'), 3, '2026-06-01');
insert into fx select 'r22b', pg_temp.avvia('PARTNER-T2', pg_temp.dl('C', 'Cantina Due', 3, 2));
select pg_temp.rec(22, 'revoca: il tentativo già aperto non si chiude (42501, chiuso failed); un nuovo tentativo non nasce; enabled=false',
  (select v from fx where k = 'r22a') like '42501:%'
  and (select status from catalog.import_runs where id = (select v::uuid from fx where k = 'run_t2')) = 'failed'
  and (select v from fx where k = 'r22b') like 'ERR:42501:%'
  and not catalog.partner_import_enabled(pg_temp.sid('PARTNER-T2')),
  (select v from fx where k = 'r22a') || ' | ' || (select v from fx where k = 'r22b'));
select pg_temp.cura($$select catalog.partner_import_authorize('PARTNER-T2', now() + interval '2 days', 'ripresa dopo la verifica sintetica', 'curatore di prova')$$);
insert into catalog.canonical_events (action, entity_type, entity_ref, actor, detail)
values ('partner_import_authorize', 'source', 'PARTNER-T3', 'curatore di prova', jsonb_build_object('valid_until', now() - interval '1 minute', 'reason', 'scaduta di prova'));
-- (la verifica sulla revoca legale è il caso seguente: modifica `authorization_status` e riprova)
update catalog.sources set authorization_status = 'revoked' where code = 'PARTNER-T2';
select pg_temp.rec(23, 'riautorizzazione: ripresa; un''autorizzazione scaduta (T3) vale come disabilitata; la revoca LEGALE della fonte disabilita anche l''autorizzazione tecnica',
  not catalog.partner_import_enabled(pg_temp.sid('PARTNER-T2'))
  and not catalog.partner_import_enabled(pg_temp.sid('PARTNER-T3'))
  and pg_temp.avvia('PARTNER-T3', pg_temp.dl('F', 'Casa Tre', 1, 1)) like 'ERR:42501:%',
  'ok');
update catalog.sources set authorization_status = 'authorized' where code = 'PARTNER-T2';
select pg_temp.rec(24, 'ripristinata l''autorizzazione legale, l''ultima autorizzazione tecnica torna valida',
  catalog.partner_import_enabled(pg_temp.sid('PARTNER-T2')), 'ok');

-- 25. nessuna pubblicazione automatica: le consegne non creano vini, proposte né identificatori canonici
select pg_temp.rec(25, 'nessuna pubblicazione automatica: dopo le consegne il catalogo canonico e la coda delle proposte sono vuoti',
  (select count(*) from catalog.wines) = 0 and not exists (select 1 from catalog.contributions where status = 'aperta'), 'ok');

-- 26. audit di superficie, impronta LWIN e impronta delle viste invariate
select pg_temp.rec(26, 'surface_audit senza violazioni; le nuove porte sono classificate (curatore: 3 porte, caricatore: 2); impronta LWIN e vista invariate',
  (select count(*) from catalog.surface_audit() where not ok) = 0
  and (select count(*) from catalog.surface_audit() where kind = 'curator_door' and fn like '%partner_%') = 3
  and (select count(*) from catalog.surface_audit() where kind = 'loader_door' and fn like '%partner_import_%') = 2
  and catalog.promotion_logic_fingerprint('lwin-conservative-v1') = '64e038526a78f44070a54498fd0ff607'
  and catalog.promotion_view_digest() = 'b352be426a3a32762fb7fa5140b7ee88',
  coalesce((select string_agg(fn || ':' || why, '; ') from catalog.surface_audit() where not ok), 'ok'));

-- 27. prestazioni: una consegna di 20.000 record sotto controllo d'ordine
do $$
declare t0 timestamptz; ms numeric; v_rows jsonb; v_res text;
begin
  perform catalog.partner_import_authorize('PARTNER-T3', now() + interval '2 days', 'prestazioni sintetiche', 'curatore di prova');
  v_rows := pg_temp.dl('P', 'Casa Tre', 20000, 1);
  t0 := clock_timestamp();
  v_res := pg_temp.consegna('PARTNER-T3', v_rows, '2026-06-01');
  ms := extract(milliseconds from clock_timestamp() - t0);
  perform pg_temp.rec(27, 'prestazioni — consegna di 20.000 record (staging + controllo d''ordine + applicazione) in meno di 120 s',
    v_res = 'OK' and ms < 120000, v_res || ' ' || round(ms / 1000, 1)::text || ' s');
end $$;

-- 28. uno storico senza produttori registrati (consegna precedente alla migration, o nessun record con produttore) non spegne i controlli
insert into catalog.sources (code, name, authorization_status, trust_tier, license, attribution_text) values
  ('PARTNER-T4', 'Casa T4 sintetica', 'authorized', 3, 'licenza di prova', 'attribuzione'),
  ('PARTNER-T5', 'Casa T5 sintetica', 'authorized', 3, 'licenza di prova', 'attribuzione');
select pg_temp.cura($$select catalog.partner_import_authorize('PARTNER-T4', now() + interval '2 days', 'storico senza produttori', 'curatore di prova')$$);
select pg_temp.cura($$select catalog.partner_import_authorize('PARTNER-T5', now() + interval '2 days', 'storico senza produttori', 'curatore di prova')$$);
insert into fx select 'r28a', pg_temp.consegna('PARTNER-T5', pg_temp.dl('D', 'Casa Duplicata', 2, 1), '2026-06-01');
insert into fx select 'r28b', pg_temp.consegna('PARTNER-T4', pg_temp.dl('E', 'Altra Casa', 2, 1), '2026-06-01');
-- lo storico di T4 perde i produttori (come una consegna applicata prima della registrazione dei produttori)
set local session_replication_role = replica;  -- il tentativo chiuso non si modifica: lo storico si altera solo per simulare una consegna antica
update catalog.import_runs set counts = jsonb_set(counts, '{partner_delivery,producers}', '[]'::jsonb)
 where id = pg_temp.corrente('PARTNER-T4');
set local session_replication_role = origin;
insert into fx select 'r28c', pg_temp.consegna('PARTNER-T4', pg_temp.dl('F', 'Casa Nuova', 2, 1), '2026-07-01');
insert into fx select 'r28d', pg_temp.consegna('PARTNER-T4', pg_temp.dl('G', 'Casa Duplicata', 2, 1), '2026-07-02');
select pg_temp.rec(28, 'storico senza produttori: il produttore nuovo richiede comunque la decisione e la casa già sotto un''altra fonte è rifiutata (non derogabile)',
  (select v from fx where k = 'r28a') = 'OK' and (select v from fx where k = 'r28b') = 'OK'
  and pg_temp.vuoto((select v from fx where k = 'r28c'), 'produttore_nuovo_nella_fonte')
  and pg_temp.vuoto((select v from fx where k = 'r28d'), 'identita_produttore_ambigua'),
  'c=' || left((select v from fx where k = 'r28c'), 120) || ' d=' || left((select v from fx where k = 'r28d'), 120));

select id, descrizione, passed, detail from esiti order by id;

rollback;
