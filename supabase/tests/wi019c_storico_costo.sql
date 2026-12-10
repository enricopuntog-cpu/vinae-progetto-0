-- WI-EXECUTION-19 [C] (griglia wi019c): la cronologia del Sommelier e il costo d'acquisto personale.
--
-- Provato: uno scambio nato SENZA costo torna sempre al modello · uno scambio nato CON il costo torna al modello solo se il consenso
-- vale anche per la richiesta in corso (altrimenti è escluso, con la sua risposta) · il tetto di righe si applica DOPO l'esclusione
-- (nessun accorciamento silenzioso) · la cronologia VISIBILE all'utente non perde nulla · le firme vecchie (4 argomenti) funzionano
-- ancora, quindi una Edge Function non aggiornata non si rompe · privilegi invariati (solo service_role; anon/authenticated nulla) ·
-- `con_costo` non è esposta dalla vista · isolamento fra utenti · impronta della promozione LWIN invariata.
-- Dati SINTETICI. SOLO stack Supabase locale/effimero. Tutto chiuso da ROLLBACK. Output: `id, descrizione, passed, detail`.
begin;

\set ON_ERROR_STOP on

do $$
begin
  if exists (select 1 from auth.users where email is null or email not like '%.test') then
    raise exception 'Guard wi019c: il database contiene utenti reali, griglia rifiutata.';
  end if;
end $$;

create temp table esiti (id integer primary key, descrizione text not null, passed boolean not null, detail text not null) on commit drop;
create function pg_temp.rec(p_id integer, p_desc text, p_ok boolean, p_detail text default '')
returns void language sql as $f$ insert into esiti values (p_id, p_desc, coalesce(p_ok, false), coalesce(p_detail, '')) $f$;
-- la registrazione torna un intero: nel tabulato del runner 12g una riga non-«t» sarebbe un falso caso fallito; il wrapper torna void (riga vuota, scartata)
create function pg_temp.reg(p_owner uuid, p_sess text, p_d text, p_r text, p_c boolean)
returns void language plpgsql as $f$ begin perform public.sommelier_scambio_registra(p_owner, p_sess, p_d, p_r, p_c); end $f$;
create function pg_temp.come(p_ruolo text, p_uid uuid, p_sql text) returns text language plpgsql as $f$
declare v text;
begin
  perform set_config('request.jwt.claims', case when p_uid is null then '' else jsonb_build_object('sub', p_uid, 'role', p_ruolo)::text end, true);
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
    return sqlstate || ':' || sqlerrm;
  end;
end;
$f$;

insert into auth.users (id, email) values
  ('19c00000-0000-4000-8000-0000000000a1', 'wi019c-a@vinea.test'),
  ('19c00000-0000-4000-8000-0000000000b2', 'wi019c-b@vinea.test');

-- sessione A: uno scambio senza costo, uno con costo, uno senza costo; sessione B (altro utente) con costo
select pg_temp.reg('19c00000-0000-4000-8000-0000000000a1', 'sess-c-uno', 'D1 senza costo', 'R1 senza costo', false);
select pg_temp.reg('19c00000-0000-4000-8000-0000000000a1', 'sess-c-uno', 'D2 con costo', 'R2 il tuo costo e 40 euro', true);
select pg_temp.reg('19c00000-0000-4000-8000-0000000000a1', 'sess-c-uno', 'D3 senza costo', 'R3 senza costo', false);
select pg_temp.reg('19c00000-0000-4000-8000-0000000000b2', 'sess-c-uno', 'DB con costo', 'RB costo di B', true);

-- 1. senza consenso al costo nella richiesta: lo scambio con costo non torna al modello, gli altri sì, nell'ordine
select pg_temp.rec(1, 'senza il consenso al costo lo scambio nato con il costo (domanda e risposta) è escluso; gli altri tornano nell''ordine esatto',
  (select string_agg(contenuto, '|' order by n) from public.sommelier_contesto_leggi('19c00000-0000-4000-8000-0000000000a1', 'sess-c-uno', 12, false) with ordinality as t(ruolo, contenuto, created_at, n))
    = 'D1 senza costo|R1 senza costo|D3 senza costo|R3 senza costo',
  (select string_agg(contenuto, '|' order by n) from public.sommelier_contesto_leggi('19c00000-0000-4000-8000-0000000000a1', 'sess-c-uno', 12, false) with ordinality as t(ruolo, contenuto, created_at, n)));

-- 2. senza il parametro (firma vecchia a 4 argomenti): stesso comportamento prudente, la Edge Function non aggiornata non perde il costo per errore
select pg_temp.rec(2, 'chiamata con i soli argomenti di prima: il costo resta escluso per difetto',
  (select count(*) from public.sommelier_contesto_leggi('19c00000-0000-4000-8000-0000000000a1', 'sess-c-uno', 12)) = 4
  and not exists (select 1 from public.sommelier_contesto_leggi('19c00000-0000-4000-8000-0000000000a1', 'sess-c-uno', 12) where contenuto like 'D2%'),
  '');

-- 3. con il consenso al costo valido per questa richiesta: tutto torna, nell'ordine originale
select pg_temp.rec(3, 'con il consenso al costo nella richiesta lo scambio con costo torna, nell''ordine originale',
  (select string_agg(left(contenuto, 2), '|' order by n) from public.sommelier_contesto_leggi('19c00000-0000-4000-8000-0000000000a1', 'sess-c-uno', 12, true) with ordinality as t(ruolo, contenuto, created_at, n))
    = 'D1|R1|D2|R2|D3|R3',
  (select string_agg(left(contenuto, 2), '|' order by n) from public.sommelier_contesto_leggi('19c00000-0000-4000-8000-0000000000a1', 'sess-c-uno', 12, true) with ordinality as t(ruolo, contenuto, created_at, n)));

-- 4. il tetto di righe si applica dopo l'esclusione: con tetto 4 e senza consenso restano le 4 righe non escluse (non 2)
select pg_temp.rec(4, 'il tetto di righe vale dopo l''esclusione: nessun accorciamento silenzioso del contesto',
  (select count(*) from public.sommelier_contesto_leggi('19c00000-0000-4000-8000-0000000000a1', 'sess-c-uno', 4, false)) = 4
  and (select count(*) from public.sommelier_contesto_leggi('19c00000-0000-4000-8000-0000000000a1', 'sess-c-uno', 2, false)) = 2,
  '');

-- 5. la cronologia visibile all'utente non perde nulla: la vista mostra tutte le sei righe, compreso lo scambio con costo
create temp table vis (n integer not null) on commit drop;
do $$ begin perform pg_temp.come('authenticated', '19c00000-0000-4000-8000-0000000000a1', 'select 1'); end $$;
do $$
declare v text;
begin
  v := pg_temp.come('authenticated', '19c00000-0000-4000-8000-0000000000a1',
    $q$select count(*)::text from public.my_sommelier_messages where session_id = 'sess-c-uno'$q$);
  insert into vis values (substr(v, 4)::integer);
end $$;
select pg_temp.rec(5, 'la cronologia visibile resta intera (6 righe di A), la revoca del consenso non cancella nulla', (select n from vis) = 6, (select n::text from vis));

-- 6. la colonna con_costo non è esposta dalla vista, e l'utente non può leggerla né scriverla dalla tabella
select pg_temp.rec(6, 'con_costo non compare nella vista e l''utente autenticato non ha alcun privilegio sulla tabella',
  not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'my_sommelier_messages' and column_name = 'con_costo')
  and pg_temp.come('authenticated', '19c00000-0000-4000-8000-0000000000a1', 'select count(*)::text from public.sommelier_messaggi') like '42501:%',
  pg_temp.come('authenticated', '19c00000-0000-4000-8000-0000000000a1', 'select count(*)::text from public.sommelier_messaggi'));

-- 7. privilegi: solo service_role esegue le due porte; anon e authenticated no; le funzioni private a nessuno
select pg_temp.rec(7, 'le due porte sono eseguibili solo da service_role; anon e authenticated rifiutati (42501)',
  pg_temp.come('service_role', null, $q$select public.sommelier_contesto_leggi('19c00000-0000-4000-8000-0000000000a1', 'sess-c-uno', 12, false)::text$q$) like 'OK:%'
  and pg_temp.come('authenticated', '19c00000-0000-4000-8000-0000000000a1', $q$select public.sommelier_contesto_leggi('19c00000-0000-4000-8000-0000000000a1', 'sess-c-uno', 12, true)::text$q$) like '42501:%'
  and pg_temp.come('anon', null, $q$select public.sommelier_contesto_leggi('19c00000-0000-4000-8000-0000000000a1', 'sess-c-uno', 12, true)::text$q$) like '42501:%'
  and pg_temp.come('authenticated', '19c00000-0000-4000-8000-0000000000a1', $q$select public.sommelier_scambio_registra('19c00000-0000-4000-8000-0000000000a1', 'sess-c-due', 'D', 'R', true)::text$q$) like '42501:%'
  and pg_temp.come('anon', null, $q$select public.sommelier_scambio_registra('19c00000-0000-4000-8000-0000000000a1', 'sess-c-due', 'D', 'R', true)::text$q$) like '42501:%'
  and pg_temp.come('authenticated', '19c00000-0000-4000-8000-0000000000a1', $q$select private.sommelier_contesto_leggi('19c00000-0000-4000-8000-0000000000a1', 'sess-c-uno', 12, true)::text$q$) like '42501:%',
  '');

-- 8. isolamento: l'utente B non vede mai le righe di A e viceversa (stessa etichetta di sessione)
select pg_temp.rec(8, 'a parità di etichetta di sessione ciascuno riceve solo le proprie righe',
  not exists (select 1 from public.sommelier_contesto_leggi('19c00000-0000-4000-8000-0000000000b2', 'sess-c-uno', 12, true) where contenuto not like '%B%')
  and (select count(*) from public.sommelier_contesto_leggi('19c00000-0000-4000-8000-0000000000b2', 'sess-c-uno', 12, true)) = 2
  and (select count(*) from public.sommelier_contesto_leggi('19c00000-0000-4000-8000-0000000000b2', 'sess-c-uno', 12, false)) = 0,
  '');

-- 9. lo scambio con costo ha entrambe le righe marcate; gli altri nessuna
select pg_temp.rec(9, 'domanda e risposta dello stesso scambio portano lo stesso marchio; uno scambio senza costo non è mai marcato',
  (select count(*) from public.sommelier_messaggi where owner_id = '19c00000-0000-4000-8000-0000000000a1' and con_costo) = 2
  and (select count(*) from public.sommelier_messaggi where owner_id = '19c00000-0000-4000-8000-0000000000a1' and not con_costo) = 4
  and (select count(distinct ruolo) from public.sommelier_messaggi where owner_id = '19c00000-0000-4000-8000-0000000000a1' and con_costo) = 2,
  '');

-- 10. un valore nullo non diventa «vero»: p_con_costo null = non marcato; p_includi_costo null = non incluso
select pg_temp.reg('19c00000-0000-4000-8000-0000000000a1', 'sess-c-tre', 'Dn', 'Rn', null);
select pg_temp.rec(10, 'un valore nullo vale falso, in scrittura e in lettura (nessuna inclusione per errore)',
  (select count(*) from public.sommelier_messaggi where owner_id = '19c00000-0000-4000-8000-0000000000a1' and session_id = 'sess-c-tre' and not con_costo) = 2
  and (select count(*) from public.sommelier_contesto_leggi('19c00000-0000-4000-8000-0000000000a1', 'sess-c-uno', 12, null)) = 4,
  '');

-- 12. ritenzione: una riga nata con il costo e già scaduta si toglie alla scrittura successiva dello STESSO proprietario; le scadute senza costo e quelle di altri restano
insert into public.sommelier_messaggi (owner_id, session_id, ruolo, contenuto, expires_at, con_costo) values
  ('19c00000-0000-4000-8000-0000000000a1', 'sess-c-vecchia', 'utente', 'vecchia con costo', now() - interval '1 day', true),
  ('19c00000-0000-4000-8000-0000000000a1', 'sess-c-vecchia', 'sommelier', 'vecchia risposta con costo', now() - interval '1 day', true),
  ('19c00000-0000-4000-8000-0000000000a1', 'sess-c-vecchia2', 'utente', 'vecchia senza costo', now() - interval '1 day', false),
  ('19c00000-0000-4000-8000-0000000000b2', 'sess-c-vecchia', 'utente', 'vecchia di B con costo', now() - interval '1 day', true);
select pg_temp.reg('19c00000-0000-4000-8000-0000000000a1', 'sess-c-nuova', 'Dr', 'Rr', false);
select pg_temp.rec(12, 'le righe scadute nate con il costo si tolgono alla scrittura dello stesso proprietario; le scadute senza costo e quelle di un altro proprietario restano',
  (select count(*) from public.sommelier_messaggi where owner_id = '19c00000-0000-4000-8000-0000000000a1' and con_costo and expires_at <= now()) = 0
  and (select count(*) from public.sommelier_messaggi where owner_id = '19c00000-0000-4000-8000-0000000000a1' and session_id = 'sess-c-vecchia2') = 1
  and (select count(*) from public.sommelier_messaggi where owner_id = '19c00000-0000-4000-8000-0000000000b2' and session_id = 'sess-c-vecchia') = 1
  and (select count(*) from public.sommelier_messaggi where owner_id = '19c00000-0000-4000-8000-0000000000a1' and con_costo and expires_at > now()) > 0,
  '');

-- 11. impronta della promozione LWIN invariata
select pg_temp.rec(11, 'l''impronta della promozione LWIN è invariata',
  catalog.promotion_logic_fingerprint('lwin-conservative-v1') = '64e038526a78f44070a54498fd0ff607',
  catalog.promotion_logic_fingerprint('lwin-conservative-v1'));

select id, descrizione, passed, detail from esiti order by id;
rollback;
