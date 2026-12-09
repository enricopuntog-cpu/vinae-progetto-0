-- WI-EXECUTION-18 [C] (griglia wi018c): riconciliazione dell'esecuzione dei task del Company Brain.
--
-- Provato: la conferma «eseguito» di un task di proposta al catalogo è accettata solo se la proposta è stata davvero decisa nel catalogo · una
-- proposta ancora aperta blocca la conferma (55000) e il task resta «approvato» · conforme (collega/crea eseguiti come proposto), difforme (il
-- curatore ha deciso altro: la conferma passa, l'esito resta in evidenza) · conflitto/verifica: qualunque decisione è la risposta · proposta
-- ritirata a monte: non c'è nulla da eseguire · l'esito è registrato nel bus degli eventi senza dati personali · un non admin non decide ·
-- la riconciliazione non è eseguibile dai ruoli applicativi · stato non decidibile = comportamento invariato · impronta LWIN invariata.
-- Dati SINTETICI. SOLO stack Supabase locale/effimero. Tutto chiuso da ROLLBACK. Output: `id, descrizione, passed, detail`.

begin;

\set ON_ERROR_STOP on

do $$
begin
  if exists (select 1 from auth.users where email is null or email not like '%.test') then
    raise exception 'Guard wi018c: il database contiene utenti reali, griglia rifiutata.';
  end if;
  if (select count(*) from catalog.wines) <> 0 or (select count(*) from brain.tasks) <> 0 or exists (select 1 from catalog.contributions) then
    raise exception 'Guard wi018c: catalogo, proposte o task non vuoti, griglia rifiutata.';
  end if;
end $$;

create temp table esiti (id integer primary key, descrizione text not null, passed boolean not null, detail text not null) on commit drop;
create temp table fx (k text primary key, v text) on commit drop;
create temp table cur (ext text primary key, payload jsonb not null) on commit drop;
create temp table orig (ext text primary key, payload jsonb not null) on commit drop;

create function pg_temp.rec(p_id integer, p_desc text, p_ok boolean, p_detail text default '')
returns void language sql as $f$ insert into esiti values (p_id, p_desc, coalesce(p_ok, false), coalesce(p_detail, '')) $f$;
create function pg_temp.f(p_k text) returns text language sql as $f$ select v from fx where k = p_k $f$;
create function pg_temp.h(p_x text) returns text language sql as $f$ select md5(p_x) || md5(p_x || 'x') $f$;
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
create function pg_temp.admin(p_sql text) returns text language sql as $f$ select pg_temp.come('authenticated', pg_temp.f('admin')::uuid, p_sql) $f$;


create function pg_temp.reg(p_nome text) returns bigint language plpgsql as $f$
declare v bigint;
begin
  perform catalog.contribution_register('annuncio', jsonb_build_object('produttore', 'Cantina ' || p_nome, 'nome', p_nome, 'annata', 2019), null, null, 'annuncio:wi018c-' || p_nome);
  select c.id into v from catalog.contributions c where c.identity ->> 'nome' = p_nome order by c.id desc limit 1;
  return v;
end $f$;
-- task di proposta per la proposta (l'agente non c'è: la proposta dell'agente è quella scritta qui, il ciclo vero è provato da wi018c_ciclo_operativo.sh)
create function pg_temp.tk(p_contributo bigint, p_proposta jsonb, p_stato text default 'approvato') returns uuid language plpgsql as $f$
declare v uuid;
begin
  v := brain.enqueue_task('catalogo.proposta', 'Proposta n. ' || p_contributo, 3, jsonb_build_object('contributo_id', p_contributo), 'wi018c:' || p_contributo, true, null);
  update brain.tasks set status = p_stato, proposta = p_proposta,
         decided_by = case when p_stato = 'approvato' then 'wi018c' end, decided_at = case when p_stato = 'approvato' then now() end,
         decision_note = case when p_stato = 'approvato' then 'approvato in prova' end
   where id = v;
  return v;
end $f$;
create function pg_temp.conferma(p_task uuid) returns text language sql as $f$
  select pg_temp.admin(format('select public.azienda_admin_task_decidi(%L, ''conferma_eseguito'', ''eseguito in prova'')', p_task)) $f$;
create function pg_temp.stato(p_task uuid) returns text language sql as $f$ select status from brain.tasks where id = p_task $f$;
create function pg_temp.esito_evento(p_task uuid) returns text language sql as $f$
  select string_agg(e.payload ->> 'esito', ',') from brain.events e where e.event_type = 'task.riconciliazione' and e.subject_ref = p_task::text $f$;

insert into auth.users (id, instance_id, aud, role, email, created_at)
values ('18c00000-0000-4000-8000-0000000000ad', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'admin@wi018c.test', now() - interval '60 days'),
       ('18c00000-0000-4000-8000-0000000000b1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'utente@wi018c.test', now() - interval '60 days');
insert into public.user_roles (user_id, role) values ('18c00000-0000-4000-8000-0000000000ad', 'admin') on conflict do nothing;
insert into fx values ('admin', '18c00000-0000-4000-8000-0000000000ad'), ('utente', '18c00000-0000-4000-8000-0000000000b1');

-- ---------------------------------------------------------------------------------------------------------------------------
-- 1–2. Una proposta ancora aperta blocca la conferma; un task di altro tipo non ha riconciliazione
-- ---------------------------------------------------------------------------------------------------------------------------
do $$
declare c1 bigint := pg_temp.reg('Aperto Uno'); t1 uuid; t2 uuid;
begin
  t1 := pg_temp.tk(c1, '{"azione":"crea","motivo":"nessuna identita esistente trovata"}');
  insert into fx values ('t1', t1::text), ('c1', c1::text);
  insert into fx values ('r1', pg_temp.conferma(t1));
  t2 := brain.enqueue_task('qualita.scansione', 'Scansione di prova', 3, '{}'::jsonb, 'qualita:wi018c', true, null);
  update brain.tasks set status = 'approvato', proposta = '{"elenco":[]}', decided_by = 'wi018c', decided_at = now(), decision_note = 'ok' where id = t2;
  insert into fx values ('t2', t2::text);
  insert into fx values ('rec2', brain.task_reconcile(t2)::text);
  insert into fx values ('r2', pg_temp.conferma(t2));
end $$;
select pg_temp.rec(1, 'proposta ancora APERTA: la conferma dell''esecuzione è rifiutata (55000), il task resta «approvato» e nessun esito è registrato',
  pg_temp.f('r1') like '55000:%' and pg_temp.stato(pg_temp.f('t1')::uuid) = 'approvato' and pg_temp.esito_evento(pg_temp.f('t1')::uuid) is null
  and (brain.task_reconcile(pg_temp.f('t1')::uuid) ->> 'esito') = 'non_eseguito', pg_temp.f('r1'));
select pg_temp.rec(2, 'task di altro tipo (qualita.scansione): riconciliazione «non_applicabile», la conferma passa e l''esito «non_applicabile» è registrato',
  (pg_temp.f('rec2')::jsonb ->> 'esito') = 'non_applicabile' and pg_temp.f('r2') = 'OK:completato' and pg_temp.esito_evento(pg_temp.f('t2')::uuid) = 'non_applicabile',
  pg_temp.f('rec2') || ' ' || pg_temp.f('r2'));

-- ---------------------------------------------------------------------------------------------------------------------------
-- 3. «crea» proposto e creato dal curatore con la porta del dominio: conforme, conferma accettata, esito registrato
-- ---------------------------------------------------------------------------------------------------------------------------
do $$
begin
  insert into fx values ('d1', pg_temp.admin(format('select public.catalogo_admin_proposta_decidi(%s, ''crea'', ''{}''::jsonb, ''verificato in prova'')', pg_temp.f('c1'))));
  insert into fx values ('rec3', brain.task_reconcile(pg_temp.f('t1')::uuid)::text);
  insert into fx values ('r3', pg_temp.conferma(pg_temp.f('t1')::uuid));
end $$;
select pg_temp.rec(3, '«crea» proposto e creato dal curatore: riconciliazione «conforme», conferma accettata (completato), esito «conforme» nel bus degli eventi',
  left(pg_temp.f('d1'), 3) = 'OK:' and (pg_temp.f('rec3')::jsonb ->> 'esito') = 'conforme' and (pg_temp.f('rec3')::jsonb ->> 'stato_proposta') = 'creata'
  and pg_temp.f('r3') = 'OK:completato' and pg_temp.stato(pg_temp.f('t1')::uuid) = 'completato' and pg_temp.esito_evento(pg_temp.f('t1')::uuid) = 'conforme',
  pg_temp.f('d1') || ' ' || pg_temp.f('rec3') || ' ' || pg_temp.f('r3'));

-- ---------------------------------------------------------------------------------------------------------------------------
-- 4–5. «collega» proposto a un vino, ma il curatore crea un'identità nuova: difforme (la conferma passa, l'esito resta); «collega» conforme
-- ---------------------------------------------------------------------------------------------------------------------------
do $$
declare c2 bigint := pg_temp.reg('Diverso Due'); c3 bigint := pg_temp.reg('Collegato Tre'); t3 uuid; t4 uuid; v_w uuid;
begin
  select w.id into v_w from catalog.wines w order by w.created_at limit 1;
  t3 := pg_temp.tk(c2, jsonb_build_object('azione', 'collega', 'wine_id', v_w, 'certezza', 'probabile_da_verificare'));
  insert into fx values ('t3', t3::text);
  insert into fx values ('d2', pg_temp.admin(format('select public.catalogo_admin_proposta_decidi(%s, ''crea'', ''{}''::jsonb, ''deciso altro'')', c2)));
  insert into fx values ('rec4', brain.task_reconcile(t3)::text);
  insert into fx values ('r4', pg_temp.conferma(t3));
  t4 := pg_temp.tk(c3, jsonb_build_object('azione', 'collega', 'wine_id', v_w, 'certezza', 'probabile_da_verificare'));
  insert into fx values ('t4', t4::text);
  insert into fx values ('d3', pg_temp.admin(format('select public.catalogo_admin_proposta_decidi(%s, ''collega'', jsonb_build_object(''wine_id'', %L), ''collegato come proposto'')', c3, v_w)));
  insert into fx values ('rec5', brain.task_reconcile(t4)::text);
  insert into fx values ('r5', pg_temp.conferma(t4));
end $$;
select pg_temp.rec(4, '«collega» proposto ma il curatore ha creato un''identità: esito «difforme», la conferma passa e l''esito «difforme» resta nel bus degli eventi',
  left(pg_temp.f('d2'), 3) = 'OK:' and (pg_temp.f('rec4')::jsonb ->> 'esito') = 'difforme' and pg_temp.f('r4') = 'OK:completato'
  and pg_temp.esito_evento(pg_temp.f('t3')::uuid) = 'difforme', pg_temp.f('d2') || ' ' || pg_temp.f('rec4'));
select pg_temp.rec(5, '«collega» proposto e collegato a QUEL vino: esito «conforme»',
  left(pg_temp.f('d3'), 3) = 'OK:' and (pg_temp.f('rec5')::jsonb ->> 'esito') = 'conforme' and (pg_temp.f('rec5')::jsonb ->> 'vino_proposto_collegato') = 'true'
  and pg_temp.f('r5') = 'OK:completato' and pg_temp.esito_evento(pg_temp.f('t4')::uuid) = 'conforme', pg_temp.f('d3') || ' ' || pg_temp.f('rec5'));

-- ---------------------------------------------------------------------------------------------------------------------------
-- 6–7. Conflitto: qualunque decisione è la risposta (rifiuto compreso); proposta ritirata a monte: nulla da eseguire
-- ---------------------------------------------------------------------------------------------------------------------------
do $$
declare c4 bigint := pg_temp.reg('Conflitto Quattro'); c5 bigint := pg_temp.reg('Ritirato Cinque'); t5 uuid; t6 uuid;
begin
  t5 := pg_temp.tk(c4, '{"azione":"conflitto","motivo":"piu identita compatibili: serve il curatore, nessuna fusione"}');
  insert into fx values ('t5', t5::text), ('rec6a', brain.task_reconcile(t5)::text);
  insert into fx values ('d4', pg_temp.admin(format('select public.catalogo_admin_proposta_decidi(%s, ''rifiuta'', ''{}''::jsonb, ''non e un vino'')', c4)));
  insert into fx values ('rec6b', brain.task_reconcile(t5)::text);
  insert into fx values ('r6', pg_temp.conferma(t5));
  t6 := pg_temp.tk(c5, '{"azione":"crea","motivo":"nessuna identita esistente trovata"}');
  update catalog.contributions set status = 'ritirata' where id = c5;
  insert into fx values ('t6', t6::text);
  insert into fx values ('rec7', brain.task_reconcile(t6)::text);
  insert into fx values ('r7', pg_temp.conferma(t6));
end $$;
select pg_temp.rec(6, 'conflitto (chiede di guardare, non di cambiare): ancora aperto = «non_applicabile»; dopo il rifiuto del curatore = «conforme»; la conferma passa e l''evento è «conforme»',
  (pg_temp.f('rec6a')::jsonb ->> 'esito') = 'non_applicabile' and left(pg_temp.f('d4'), 3) = 'OK:' and (pg_temp.f('rec6b')::jsonb ->> 'esito') = 'conforme'
  and pg_temp.f('r6') = 'OK:completato' and pg_temp.esito_evento(pg_temp.f('t5')::uuid) = 'conforme', pg_temp.f('rec6a') || ' ' || pg_temp.f('rec6b'));
select pg_temp.rec(7, 'proposta ritirata a monte: «non_applicabile» (nulla da eseguire), la conferma passa e l''esito è registrato',
  (pg_temp.f('rec7')::jsonb ->> 'esito') = 'non_applicabile' and pg_temp.f('r7') = 'OK:completato' and pg_temp.esito_evento(pg_temp.f('t6')::uuid) = 'non_applicabile',
  pg_temp.f('rec7') || ' ' || pg_temp.f('r7'));

-- ---------------------------------------------------------------------------------------------------------------------------
-- 8–10. Privilegi, stati e dati: un non admin non decide; la riconciliazione non è eseguibile dai ruoli applicativi; payload senza dati personali
-- ---------------------------------------------------------------------------------------------------------------------------
do $$
declare c6 bigint := pg_temp.reg('Utente Sei'); t7 uuid; t8 uuid;
begin
  t7 := pg_temp.tk(c6, '{"azione":"crea"}');
  insert into fx values ('t7', t7::text),
    ('r8', pg_temp.come('authenticated', pg_temp.f('utente')::uuid, format('select public.azienda_admin_task_decidi(%L, ''conferma_eseguito'', ''prova'')', t7))),
    ('r8b', pg_temp.come('authenticated', pg_temp.f('utente')::uuid, format('select brain.task_reconcile(%L)::text', t7)));
  t8 := pg_temp.tk(pg_temp.reg('Attesa Otto'), '{"azione":"crea"}', 'in_approvazione');
  insert into fx values ('t8', t8::text), ('r9', pg_temp.conferma(t8));
end $$;
select pg_temp.rec(8, 'un utente non admin non conferma (42501) e non esegue la riconciliazione; il task resta «approvato»',
  pg_temp.f('r8') like '42501:%' and pg_temp.f('r8b') like '42501:%' and pg_temp.stato(pg_temp.f('t7')::uuid) = 'approvato', pg_temp.f('r8') || ' ' || pg_temp.f('r8b'));
select pg_temp.rec(9, 'conferma su un task «in_approvazione» (non ancora approvato): comportamento invariato, stato non decidibile (P0002)',
  pg_temp.f('r9') like 'P0002:%' and pg_temp.stato(pg_temp.f('t8')::uuid) = 'in_approvazione', pg_temp.f('r9'));
select pg_temp.rec(10, 'riconciliazione interna: nessun EXECUTE per anon, authenticated, service_role; gli eventi di esito hanno solo chiavi di esito (nessun dato personale)',
  not has_function_privilege('anon', 'brain.task_reconcile(uuid)', 'execute') and not has_function_privilege('authenticated', 'brain.task_reconcile(uuid)', 'execute')
  and not has_function_privilege('service_role', 'brain.task_reconcile(uuid)', 'execute')
  and not exists (select 1 from brain.events e where e.event_type = 'task.riconciliazione' and (e.payload - array['esito', 'azione_proposta', 'stato_proposta']) <> '{}'::jsonb),
  (select count(*) from brain.events where event_type = 'task.riconciliazione')::text);
select pg_temp.rec(11, 'impronta della promozione LWIN invariata; nessun vino pubblicato, nessuna proiezione accesa',
  catalog.promotion_logic_fingerprint('lwin-conservative-v1') = '64e038526a78f44070a54498fd0ff607'
  and not exists (select 1 from catalog.public_projection_settings where enabled), catalog.promotion_logic_fingerprint('lwin-conservative-v1'));

-- 12. Il testo dell'azione lo scrive l'agente: nell'esito entra solo una voce della lista chiusa; un testo enorme non blocca la conferma
do $$
declare c7 bigint := pg_temp.reg('Testo Sette'); t9 uuid;
begin
  t9 := pg_temp.tk(c7, jsonb_build_object('azione', repeat('x', 4000)));
  insert into fx values ('t9', t9::text);
  insert into fx values ('d9', pg_temp.admin(format('select public.catalogo_admin_proposta_decidi(%s, ''rifiuta'', ''{}''::jsonb, ''prova'')', c7)));
  insert into fx values ('r12', pg_temp.conferma(t9));
end $$;
select pg_temp.rec(12, 'azione dell''agente fuori lista (testo di 4000 caratteri, vicino al tetto di 4096 byte del bus): la conferma passa e nell''evento entra solo «altra», mai il testo libero',
  pg_temp.f('r12') = 'OK:completato' and (select e.payload ->> 'azione_proposta' from brain.events e where e.event_type = 'task.riconciliazione' and e.subject_ref = pg_temp.f('t9')) = 'altra',
  pg_temp.f('r12'));

-- 13–14. «collega» al vino A ma il curatore collega il vino B: difforme (il controllo guarda QUEL vino); «crea» proposto ma il curatore collega: difforme
do $$
declare wa uuid; wb uuid; c8 bigint := pg_temp.reg('Altro Vino Otto'); c9 bigint := pg_temp.reg('Collega Nove'); t10 uuid; t11 uuid;
begin
  select w.id into wa from catalog.wines w order by w.id limit 1;
  select w.id into wb from catalog.wines w order by w.id desc limit 1;
  t10 := pg_temp.tk(c8, jsonb_build_object('azione', 'collega', 'wine_id', wa, 'certezza', 'probabile_da_verificare'));
  insert into fx values ('t10', t10::text), ('wa_ne_wb', (wa <> wb)::text);
  insert into fx values ('d10', pg_temp.admin(format('select public.catalogo_admin_proposta_decidi(%s, ''collega'', jsonb_build_object(''wine_id'', %L), ''collegato a un altro'')', c8, wb)));
  insert into fx values ('rec13', brain.task_reconcile(t10)::text);
  t11 := pg_temp.tk(c9, '{"azione":"crea"}');
  insert into fx values ('t11', t11::text);
  insert into fx values ('d11', pg_temp.admin(format('select public.catalogo_admin_proposta_decidi(%s, ''collega'', jsonb_build_object(''wine_id'', %L), ''collegato invece di creare'')', c9, wa)));
  insert into fx values ('rec14', brain.task_reconcile(t11)::text);
end $$;
select pg_temp.rec(13, '«collega» al vino A ma collegato al vino B: «difforme» (il controllo guarda QUEL vino, non uno qualunque)',
  pg_temp.f('wa_ne_wb') = 'true' and left(pg_temp.f('d10'), 3) = 'OK:' and (pg_temp.f('rec13')::jsonb ->> 'esito') = 'difforme', pg_temp.f('rec13'));
select pg_temp.rec(14, '«crea» proposto ma il curatore ha collegato: «difforme»',
  left(pg_temp.f('d11'), 3) = 'OK:' and (pg_temp.f('rec14')::jsonb ->> 'esito') = 'difforme', pg_temp.f('rec14'));

-- 15–17. Nessuna proposta da verificare (riferimento mancante), azione che chiede di attendere con la proposta ancora aperta, via d'uscita «annulla» su un task bloccato
do $$
declare t12 uuid; t13 uuid; t14 uuid; c10 bigint := pg_temp.reg('Attendi Dieci'); c11 bigint := pg_temp.reg('Bloccato Undici');
begin
  t12 := brain.enqueue_task('catalogo.proposta', 'Senza riferimento', 3, '{}'::jsonb, 'wi018c:senza-riferimento', true, null);
  update brain.tasks set status = 'approvato', proposta = '{"azione":"crea"}', decided_by = 'wi018c', decided_at = now(), decision_note = 'ok' where id = t12;
  insert into fx values ('t12', t12::text), ('rec15', brain.task_reconcile(t12)::text);
  insert into fx values ('r15', pg_temp.conferma(t12));
  t13 := pg_temp.tk(c10, '{"azione":"attendi_curatore","motivo":"serve piu tempo"}');
  insert into fx values ('t13', t13::text), ('rec16', brain.task_reconcile(t13)::text);
  insert into fx values ('r16', pg_temp.conferma(t13));
  t14 := pg_temp.tk(c11, '{"azione":"crea"}');
  insert into fx values ('t14', t14::text);
  insert into fx values ('r17a', pg_temp.conferma(t14));
  insert into fx values ('r17b', pg_temp.admin(format('select public.azienda_admin_task_decidi(%L, ''annulla'', ''annullato: non applicabile'')', t14)));
end $$;
select pg_temp.rec(15, 'task senza riferimento a una proposta: «non_applicabile» (nulla da verificare) e la conferma non resta bloccata per sempre',
  (pg_temp.f('rec15')::jsonb ->> 'esito') = 'non_applicabile' and (pg_temp.f('rec15')::jsonb ->> 'motivo') = 'proposta_inesistente' and pg_temp.f('r15') = 'OK:completato', pg_temp.f('rec15'));
select pg_temp.rec(16, '«attendi_curatore» con la proposta ancora aperta: «non_applicabile», la conferma passa (non si è chiesto di cambiare il catalogo)',
  (pg_temp.f('rec16')::jsonb ->> 'esito') = 'non_applicabile' and pg_temp.f('r16') = 'OK:completato' and pg_temp.esito_evento(pg_temp.f('t13')::uuid) = 'non_applicabile', pg_temp.f('rec16'));
select pg_temp.rec(17, 'un task «crea» bloccato (proposta ancora aperta): la conferma è rifiutata ma «annulla» resta la via d''uscita',
  pg_temp.f('r17a') like '55000:%' and pg_temp.f('r17b') = 'OK:annullato' and pg_temp.stato(pg_temp.f('t14')::uuid) = 'annullato', pg_temp.f('r17a') || ' ' || pg_temp.f('r17b'));

select id, descrizione, passed, detail from esiti order by id;

rollback;
