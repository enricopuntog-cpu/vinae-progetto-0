-- WI-EXECUTION-12 / Fase F (griglia wi012f): codici a barre (GTIN) sul catalogo canonico unico.
--
-- Un GTIN è un codice DICHIARATO su un'identità canonica, con fonte, prova e stato di verifica; non è la chiave univoca di
-- un'annata. Si prova: normalizzazione e cifra di controllo, associazioni multiple legittime, associazione non verificata,
-- fonte revocata, associazione ritirata, identità non pubblicata o fusa, interruttore della proiezione spento, privilegi,
-- nessuna esposizione dello staging, limite di frequenza ed eventi. Dati SINTETICI: nessun GTIN reale.
-- SOLO stack Supabase locale/effimero. Tutto chiuso da ROLLBACK. Output: `id, descrizione, passed, detail`.

begin;

\set ON_ERROR_STOP on

do $$
begin
  if exists (select 1 from auth.users where email is null or email not like '%.test') then
    raise exception 'Guard wi012f: il database contiene utenti reali, griglia rifiutata.';
  end if;
  if (select count(*) from catalog.wines) <> 0 or (select count(*) from catalog.external_identifiers where scheme = 'gtin') <> 0 then
    raise exception 'Guard wi012f: il catalogo canonico non e vuoto o contiene gia GTIN, griglia rifiutata.';
  end if;
end $$;

create temp table esiti (id integer primary key, descrizione text not null, passed boolean not null, detail text not null)
  on commit drop;
create temp table ctx (k text primary key, v text not null) on commit drop;

create function pg_temp.rec(p_id integer, p_desc text, p_ok boolean, p_detail text default '')
returns void language sql as $f$ insert into esiti values (p_id, p_desc, coalesce(p_ok, false), coalesce(p_detail, '')) $f$;
create function pg_temp.c(p_k text) returns text language sql as $f$ select v from ctx where k = p_k $f$;

-- ===================================================================================================
-- 1-2. Funzioni pure: stessi esempi della libreria TypeScript (gtin.test.ts)
-- ===================================================================================================
do $$
begin
  perform pg_temp.rec(1, 'EAN-13, UPC-A e GTIN-14 con indicatore 0 dello stesso articolo hanno la STESSA chiave a 14 cifre (zeri iniziali compresi)',
    catalog.gtin_key('4006381333931') = '04006381333931'
      and catalog.gtin_key('0 4006381333931') = '04006381333931'
      and catalog.gtin_key('04006381333931') = '04006381333931'
      and catalog.gtin_key('036000291452') = '00036000291452'
      and catalog.gtin_key('96385074') = '00000096385074');
  perform pg_temp.rec(2, 'un codice con cifra di controllo errata, lettere, lunghezza sbagliata, vuoto, nullo o null non è un GTIN',
    catalog.gtin_key('4006381333932') is null and catalog.gtin_key('40063813339X1') is null and catalog.gtin_key('400638133393') is null
      and catalog.gtin_key('') is null and catalog.gtin_key('0000000000000') is null and catalog.gtin_key(null) is null
      and catalog.gtin_key('123456789') is null);
  perform pg_temp.rec(3, 'i prefissi a circolazione ristretta (020-029, 040-049, 200-299) sono «uso_interno», gli altri «globale»',
    catalog.gtin_scope(catalog.gtin_key('2000000000008')) = 'uso_interno'
      and catalog.gtin_scope(catalog.gtin_key('4006381333931')) = 'globale'
      and catalog.gtin_scope(null) is null);
end $$;

-- ===================================================================================================
-- Impianto: fonti, produttore, identità (una pubblicata, una no), annate e formati
-- ===================================================================================================
insert into catalog.sources (code, name, authorization_status, trust_tier) values
  ('SINT-GTIN', 'Fonte sintetica codici', 'authorized', 3),
  ('SINT-GTIN-B', 'Seconda fonte sintetica codici', 'authorized', 3),
  ('SINT-GTIN-NA', 'Fonte sintetica non autorizzata', 'unverified', 3);

do $$
declare
  v_p uuid; v_w uuid; v_u uuid; v_w2 uuid; v1 uuid; v2 uuid; f1 uuid; f2 uuid; v_o uuid; v_ov uuid;
begin
  v_p := catalog.add_manual_producer('Produttore Codici', null, 'wi012f', 'wi012f');
  v_w := catalog.add_manual_wine(v_p, 'Vino Dei Codici', null, null, null, null, null, null, 'wi012f', 'wi012f');
  v_u := catalog.add_manual_wine(v_p, 'Vino Non Pubblicato', null, null, null, null, null, null, 'wi012f', 'wi012f');
  v_w2 := catalog.add_manual_wine(v_p, 'Vino Gemello Dei Codici', null, null, null, null, null, null, 'wi012f', 'wi012f');
  perform catalog.set_native_publication(v_w, true, null, 'wi012f');
  perform catalog.set_native_publication(v_w2, true, null, 'wi012f');
  v1 := catalog.add_wine_vintage(v_w, 2019, false, null, null, null, 'wi012f', 'wi012f');
  v2 := catalog.add_wine_vintage(v_w, 2020, false, null, null, null, 'wi012f', 'wi012f');
  f1 := catalog.add_wine_format(v1, 750, 1, null, null, null, null, 'wi012f', 'wi012f');
  f2 := catalog.add_wine_format(v1, 1500, 1, null, null, null, null, 'wi012f', 'wi012f');
  v_o := catalog.add_manual_wine(v_p, 'Altro Vino Di Controllo', null, null, null, null, null, null, 'wi012f', 'wi012f');
  v_ov := catalog.add_wine_vintage(v_o, 2010, false, null, null, null, 'wi012f', 'wi012f');
  insert into ctx values ('p', v_p::text), ('w', v_w::text), ('u', v_u::text), ('w2', v_w2::text), ('v1', v1::text), ('v2', v2::text),
    ('f1', f1::text), ('f2', f2::text), ('o', v_o::text), ('ov', v_ov::text);
end $$;

-- ===================================================================================================
-- 4. Porta del curatore: registrazione, ripetizione, rifiuti
-- ===================================================================================================
do $$
declare
  v_w uuid := pg_temp.c('w')::uuid; v1 uuid := pg_temp.c('v1')::uuid; v2 uuid := pg_temp.c('v2')::uuid;
  f1 uuid := pg_temp.c('f1')::uuid; f2 uuid := pg_temp.c('f2')::uuid; v_u uuid := pg_temp.c('u')::uuid;
  r jsonb; r2 jsonb; v_ev0 bigint; v_n0 bigint; v_ok boolean;
begin
  -- lo stesso codice (EAN-13 della bottiglia da 0,75 L) con più associazioni legittime: formato 0,75 L, formato 1,5 L, annata 2020
  r := catalog.gtin_link('4006381333931', v_w, v1, f1, 'SINT-GTIN', null, 'formato', 'verified', null, 'dichiarato dal produttore (test)', 'wi012f');
  perform catalog.gtin_link('4006381333931', v_w, v1, f2, 'SINT-GTIN', null, 'formato', 'verified', null, 'stesso codice, altro formato (test)', 'wi012f');
  perform catalog.gtin_link('4006381333931', v_w, v2, null, 'SINT-GTIN-B', null, 'annata', 'declared', null, 'indicato da una seconda fonte, non verificato (test)', 'wi012f');
  perform pg_temp.rec(4, 'un curatore registra un GTIN con fonte e prova; lo stesso codice può avere più associazioni legittime (formati e annate diversi)',
    r ->> 'state' = 'linked' and (r ->> 'gtin_key') = '04006381333931'
      and (select count(*) from catalog.external_identifiers where scheme = 'gtin' and value = '04006381333931' and status = 'active') = 3, r::text);

  -- ripetizione: nessun effetto, nessun evento in più
  v_ev0 := (select count(*) from catalog.canonical_events where action = 'gtin_link');
  v_n0 := (select count(*) from catalog.external_identifiers where scheme = 'gtin');
  r2 := catalog.gtin_link('0 4006381333931', v_w, v1, f1, 'SINT-GTIN', null, 'formato', 'verified', null, 'ripetizione (test)', 'wi012f');
  perform pg_temp.rec(5, 'la stessa associazione (anche con lo zero iniziale) è una ripetizione: nessuna riga e nessun evento in più',
    r2 ->> 'state' = 'already_linked' and (r2 ->> 'replay')::boolean
      and (select count(*) from catalog.external_identifiers where scheme = 'gtin') = v_n0
      and (select count(*) from catalog.canonical_events where action = 'gtin_link') = v_ev0, r2::text);

  -- rifiuti
  v_ok := true;
  begin perform catalog.gtin_link('4006381333932', v_w, null, null, 'SINT-GTIN', null, 'vino', 'verified', null, 'x', 'wi012f'); v_ok := false; exception when invalid_parameter_value then null; end;
  begin perform catalog.gtin_link('2000000000008', v_w, null, null, 'SINT-GTIN', null, 'vino', 'verified', null, 'x', 'wi012f'); v_ok := false; exception when invalid_parameter_value then null; end;
  begin perform catalog.gtin_link('9638507400009', v_w, null, null, 'SINT-GTIN', null, 'vino', 'verified', null, 'x', 'wi012f'); v_ok := false; exception when invalid_parameter_value then null; end;
  begin perform catalog.gtin_link('96385074', v_w, null, null, 'SINT-GTIN', null, 'vino', 'verified', null, '  ', 'wi012f'); v_ok := false; exception when invalid_parameter_value then null; end;
  begin perform catalog.gtin_link('96385074', v_w, v1, null, 'SINT-GTIN', null, 'vino', 'verified', null, 'x', 'wi012f'); v_ok := false; exception when invalid_parameter_value then null; end;
  begin perform catalog.gtin_link('96385074', v_w, v1, f1, 'SINT-GTIN', null, 'annata', 'verified', null, 'x', 'wi012f'); v_ok := false; exception when invalid_parameter_value then null; end;
  begin perform catalog.gtin_link('96385074', v_w, null, null, 'SINT-GTIN', null, 'confezione', 'verified', 1, 'x', 'wi012f'); v_ok := false; exception when invalid_parameter_value then null; end;
  begin perform catalog.gtin_link('96385074', v_w, null, null, 'SINT-GTIN', null, 'vino', 'boh', null, 'x', 'wi012f'); v_ok := false; exception when invalid_parameter_value then null; end;
  begin perform catalog.gtin_link('96385074', v_w, null, null, 'SINT-GTIN-NA', null, 'vino', 'verified', null, 'x', 'wi012f'); v_ok := false; exception when insufficient_privilege then null; end;
  begin perform catalog.gtin_link('96385074', v_w, null, null, 'SINT-INESISTENTE', null, 'vino', 'verified', null, 'x', 'wi012f'); v_ok := false; exception when no_data_found then null; end;
  perform pg_temp.rec(6, 'rifiutati: GTIN non valido, uso interno, GTIN-13 non assegnato, nota assente, entità incoerente, confezione senza quantità, stato di verifica non valido, fonte non autorizzata o inesistente',
    v_ok and (select count(*) from catalog.external_identifiers where scheme = 'gtin') = v_n0);

  -- coerenza vino/annata/formato (guardia del database, non solo della porta)
  v_ok := true;
  begin perform catalog.gtin_link('96385074', v_w, pg_temp.c('ov')::uuid, null, 'SINT-GTIN', null, 'annata', 'verified', null, 'x', 'wi012f'); v_ok := false; exception when check_violation then null; end;
  begin perform catalog.gtin_link('96385074', v_w, v2, f1, 'SINT-GTIN', null, 'formato', 'verified', null, 'x', 'wi012f'); v_ok := false; exception when check_violation then null; end;
  perform pg_temp.rec(7, 'annata di un altro vino e formato di un''altra annata sono rifiutati dalla guardia del database', v_ok, '');
end $$;

-- confezione e prodotto commerciale: dichiarati come tali, mai come la bottiglia
do $$
declare r jsonb;
begin
  r := catalog.gtin_link('14006381333938', pg_temp.c('w')::uuid, pg_temp.c('v1')::uuid, pg_temp.c('f1')::uuid, 'SINT-GTIN', null, 'confezione', 'verified', 6, 'cartone da 6 (test)', 'wi012f');
  perform pg_temp.rec(8, 'un GTIN-14 di confezione si registra come confezione con le bottiglie contenute, mai come la bottiglia',
    r ->> 'state' = 'linked'
      and (select evidence ->> 'entity' from catalog.external_identifiers where id = (r ->> 'identifier_id')::bigint) = 'confezione'
      and (select (evidence ->> 'units_per_pack')::int from catalog.external_identifiers where id = (r ->> 'identifier_id')::bigint) = 6, r::text);
exception when others then
  perform pg_temp.rec(8, 'un GTIN-14 di confezione si registra come confezione con le bottiglie contenute, mai come la bottiglia', false, sqlerrm);
end $$;

-- ===================================================================================================
-- 5. Lettura per l'utente: interruttore SPENTO (default) → nessuna riga; sessione assente → nessuna riga
-- ===================================================================================================
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000f12","role":"authenticated"}', true) as _j \gset
set local role authenticated;
create temp table r_spento on commit drop as select * from public.vini_per_codice('4006381333931');
reset role;
do $$
begin
  perform pg_temp.rec(9, 'con l''interruttore della proiezione SPENTO (default) il codice non restituisce nulla, anche se l''associazione esiste',
    (select count(*) from r_spento) = 0 and not (select enabled from catalog.public_projection_settings));
end $$;

-- ===================================================================================================
-- 6+. Interruttore acceso solo dentro la transazione (il ROLLBACK lo ripristina)
-- ===================================================================================================
update catalog.public_projection_settings set enabled = true;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000f12","role":"authenticated"}', true) as _j \gset
set local role authenticated;
create temp table r_trovato on commit drop as select * from public.vini_per_codice('4006381333931');
create temp table r_upc on commit drop as select * from public.vini_per_codice('04006381333931');
create temp table r_spazi on commit drop as select * from public.vini_per_codice(' 4006381333931 ');
create temp table r_assente on commit drop as select * from public.vini_per_codice('96385074');
create temp table r_invalido on commit drop as select * from public.vini_per_codice('4006381333932');
create temp table r_interno on commit drop as select * from public.vini_per_codice('2000000000008');
create temp table r_conf on commit drop as select * from public.vini_per_codice('14006381333938');
reset role;
select set_config('request.jwt.claims', '', true) as _j \gset
set local role authenticated;
create temp table r_anonimo on commit drop as select * from public.vini_per_codice('4006381333931');
reset role;

do $$
begin
  perform pg_temp.rec(10, 'GTIN trovato: tre associazioni (due formati, un''annata) per lo stesso codice, la verificata prima della dichiarata',
    (select count(*) from r_trovato) = 3
      and (select affidabilita from r_trovato order by identificativo limit 1) = 'verificato'
      and (select count(*) from r_trovato where affidabilita = 'dichiarato') = 1
      and (select count(distinct vino_id) from r_trovato) = 1, (select count(*) from r_trovato)::text);
  perform pg_temp.rec(11, 'formati e annate diversi restano distinti: 0,75 L e 1,5 L dell''annata 2019, e l''annata 2020 senza formato',
    exists (select 1 from r_trovato where annata = 2019 and volume_ml = 750 and entita = 'formato')
      and exists (select 1 from r_trovato where annata = 2019 and volume_ml = 1500 and entita = 'formato')
      and exists (select 1 from r_trovato where annata = 2020 and volume_ml is null and entita = 'annata'));
  perform pg_temp.rec(12, 'un''associazione non verificata (dichiarata da una fonte) è restituita come «dichiarato», mai come verificata',
    (select affidabilita from r_trovato where annata = 2020) = 'dichiarato'
      and (select affidabilita from r_trovato where volume_ml = 750) = 'verificato');
  perform pg_temp.rec(13, 'lo zero iniziale, gli spazi e la forma UPC/GTIN-14 danno gli stessi risultati (stessa chiave a 14 cifre)',
    (select count(*) from r_upc) = 3 and (select count(*) from r_spazi) = 3);
  perform pg_temp.rec(14, 'GTIN valido ma sconosciuto: nessuna riga; GTIN non valido o ad uso interno: nessuna riga',
    (select count(*) from r_assente) = 0 and (select count(*) from r_invalido) = 0 and (select count(*) from r_interno) = 0);
  perform pg_temp.rec(15, 'la confezione è restituita come «confezione» con le bottiglie contenute',
    (select count(*) from r_conf) = 1 and (select entita from r_conf) = 'confezione' and (select bottiglie_per_confezione from r_conf) = 6);
  perform pg_temp.rec(16, 'senza sessione utente (nessun sub nel token) nessuna riga',
    (select count(*) from r_anonimo) = 0);
end $$;

-- ===================================================================================================
-- 7. Identità non pubblicata, ritirata dalla pubblicazione, fusa; associazione ritirata; fonte revocata
-- ===================================================================================================
do $$
declare
  v_w uuid := pg_temp.c('w')::uuid; v_u uuid := pg_temp.c('u')::uuid; v_w2 uuid := pg_temp.c('w2')::uuid; v_cand bigint;
  v_id bigint;
begin
  -- un GTIN legato all'identità NON pubblicata (v_u): esiste l'associazione, ma nessun utente la vede
  perform catalog.gtin_link('5449000000996', v_u, null, null, 'SINT-GTIN', null, 'vino', 'verified', null, 'identità non pubblicata (test)', 'wi012f');
  insert into ctx values ('r_np', (select count(*) from catalog.external_identifiers where value = '05449000000996' and status = 'active')::text);
  -- un GTIN su w2 poi fusa in w: l'identità vigente è w
  perform catalog.gtin_link('7622210449283', v_w2, null, null, 'SINT-GTIN', null, 'vino', 'verified', null, 'identità poi fusa (test)', 'wi012f');
  v_cand := catalog.open_duplicate_candidate('wine', least(v_w, v_w2), greatest(v_w, v_w2), 'stesso vino (test)', 'wi012f');
  perform catalog.review_duplicate_candidate(v_cand, 'same', 'wi012f', 'stesso vino (test)');
  perform catalog.merge_canonical_entity(v_cand, case when v_w < v_w2 then 'a' else 'b' end, 'wi012f', 'fusione (test)');
  insert into ctx values ('survivor', catalog.wine_effective(v_w2)::text);
  -- un'associazione ritirata dal curatore
  select id into v_id from catalog.external_identifiers where scheme = 'gtin' and value = '00000096385074' limit 1;
  perform catalog.gtin_link('3017620422003', v_w, null, null, 'SINT-GTIN', null, 'vino', 'verified', null, 'da ritirare (test)', 'wi012f');
  insert into ctx values ('da_ritirare', (select id::text from catalog.external_identifiers where value = '03017620422003'));
end $$;

select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000f12","role":"authenticated"}', true) as _j \gset
set local role authenticated;
create temp table r_np on commit drop as select * from public.vini_per_codice('5449000000996');
create temp table r_fuso on commit drop as select * from public.vini_per_codice('7622210449283');
create temp table r_ritiro_prima on commit drop as select * from public.vini_per_codice('3017620422003');
reset role;
do $$
begin
  perform pg_temp.rec(17, 'un''identità non pubblicata non è mai un risultato, anche con un''associazione attiva',
    (select v::int from ctx where k = 'r_np') = 1 and (select count(*) from r_np) = 0);
  perform pg_temp.rec(18, 'dopo una fusione autorizzata il codice porta all''identità VIGENTE, senza riferire quella fusa',
    (select count(*) from r_fuso) = 1 and (select vino_id from r_fuso) = pg_temp.c('survivor')::uuid, (select count(*) from r_fuso)::text);
  perform pg_temp.rec(19, 'prima del ritiro l''associazione è visibile', (select count(*) from r_ritiro_prima) = 1);
end $$;

select catalog.gtin_unlink(pg_temp.c('da_ritirare')::bigint, 'associazione errata (test)', 'wi012f') as _g \gset
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000f12","role":"authenticated"}', true) as _j \gset
set local role authenticated;
create temp table r_ritiro_dopo on commit drop as select * from public.vini_per_codice('3017620422003');
reset role;
do $$
declare v_ok boolean := false;
begin
  begin perform catalog.gtin_unlink(pg_temp.c('da_ritirare')::bigint, 'di nuovo (test)', 'wi012f'); exception when no_data_found then v_ok := true; end;
  perform pg_temp.rec(20, 'un''associazione ritirata sparisce dai risultati, la riga resta con motivo e autore; ritirarla di nuovo è rifiutato',
    (select count(*) from r_ritiro_dopo) = 0 and v_ok
      and exists (select 1 from catalog.external_identifiers where id = pg_temp.c('da_ritirare')::bigint and status = 'revoked' and revoked_by = 'wi012f'));
end $$;

-- fonte revocata: le sue associazioni spariscono dai risultati; nessuna nuova associazione dalla fonte
select catalog.source_revoke('SINT-GTIN-B', 'fonte revocata (test)', 'wi012f') as _g \gset
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000f12","role":"authenticated"}', true) as _j \gset
set local role authenticated;
create temp table r_fonte_revocata on commit drop as select * from public.vini_per_codice('4006381333931');
reset role;
do $$
declare v_ok boolean := false;
begin
  begin perform catalog.gtin_link('96385074', pg_temp.c('w')::uuid, null, null, 'SINT-GTIN-B', null, 'vino', 'verified', null, 'x', 'wi012f'); exception when insufficient_privilege then v_ok := true; end;
  perform pg_temp.rec(21, 'con la fonte revocata la sua associazione (annata 2020, dichiarata) non è più un risultato e non se ne possono creare altre',
    (select count(*) from r_fonte_revocata) = 2 and not exists (select 1 from r_fonte_revocata where annata = 2020) and v_ok
      and (select count(*) from catalog.external_identifiers where scheme = 'gtin' and source_id = (select id from catalog.sources where code = 'SINT-GTIN-B') and status = 'active') = 0);
end $$;

-- ===================================================================================================
-- 8. Privilegi, nessuna esposizione dello staging, limite di frequenza, eventi
-- ===================================================================================================
do $$
declare v_ok boolean := true; v_msg text;
begin
  perform pg_temp.rec(22, 'la lettura è del solo utente autenticato: né anon, né service_role, né PUBLIC; le porte di scrittura sono del solo curatore',
    has_function_privilege('authenticated', 'public.vini_per_codice(text)', 'execute')
      and not has_function_privilege('anon', 'public.vini_per_codice(text)', 'execute')
      and not has_function_privilege('service_role', 'public.vini_per_codice(text)', 'execute')
      and not has_function_privilege('anon', 'catalog.gtin_link(text,uuid,uuid,uuid,text,text,text,text,integer,text,text)', 'execute')
      and not has_function_privilege('authenticated', 'catalog.gtin_link(text,uuid,uuid,uuid,text,text,text,text,integer,text,text)', 'execute')
      and not has_function_privilege('service_role', 'catalog.gtin_link(text,uuid,uuid,uuid,text,text,text,text,integer,text,text)', 'execute')
      and not has_function_privilege('authenticated', 'catalog.gtin_unlink(bigint,text,text)', 'execute')
      and not has_function_privilege('service_role', 'catalog.gtin_unlink(bigint,text,text)', 'execute')
      and has_function_privilege('catalog_curator', 'catalog.gtin_link(text,uuid,uuid,uuid,text,text,text,text,integer,text,text)', 'execute'));
  perform pg_temp.rec(23, 'le tabelle dei collegamenti e dello staging restano illeggibili dai ruoli client (nessuna esposizione)',
    not has_table_privilege('authenticated', 'catalog.external_identifiers', 'select')
      and not has_table_privilege('anon', 'catalog.external_identifiers', 'select')
      and not has_table_privilege('authenticated', 'catalog.source_records', 'select')
      and not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'vini_per_codice'));
  perform pg_temp.rec(24, 'la lettura non restituisce record di fonte, hash né prove: solo identità, annata, formato, affidabilità e nome della fonte',
    not exists (select 1 from unnest((select proargnames from pg_proc where oid = 'public.vini_per_codice(text)'::regprocedure)) n
                       where n in ('source_record_id', 'content_hash', 'evidence', 'payload', 'raw', 'external_id')));
  perform pg_temp.rec(25, 'ogni registrazione e ogni ritiro hanno lasciato un evento con esecutore identificato',
    (select count(*) from catalog.canonical_events where action = 'gtin_link' and actor = 'wi012f') >= 6
      and (select count(*) from catalog.canonical_events where action = 'gtin_unlink' and actor = 'wi012f') = 1);
  perform pg_temp.rec(26, 'nessun GTIN è stato inventato per vini reali: i soli GTIN del catalogo sono quelli sintetici di questa griglia',
    not exists (select 1 from catalog.external_identifiers e where e.scheme = 'gtin' and e.linked_by <> 'wi012f'));
end $$;

-- limite di frequenza: oltre 40 richieste al minuto per utente il database risponde 429 (rate_limit_exceeded)
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000f13","role":"authenticated"}', true) as _j \gset
set local role authenticated;
do $$
declare i integer; v_ok boolean := false; v_n integer := 0;
begin
  begin
    for i in 1..45 loop
      perform count(*) from public.vini_per_codice('4006381333931');
      v_n := i;
    end loop;
  exception when others then
    v_ok := sqlerrm like '%rate_limit_exceeded%' or sqlstate = 'PGRST';
  end;
  perform set_config('wi012f.limite', (v_ok and v_n between 40 and 44)::text || ':' || v_n::text, true);
end $$;
reset role;
do $$
begin
  perform pg_temp.rec(27, 'dopo 40 richieste al minuto la lettura risponde con il limite di frequenza (429), non prima',
    split_part(current_setting('wi012f.limite'), ':', 1) = 'true', current_setting('wi012f.limite'));
end $$;

-- ===================================================================================================
-- 9. WI-EXECUTION-13: ammissibilità dell'evidenza ANCHE ALLA LETTURA. Tre stati distinti, tre effetti distinti:
--    record di fonte ritirato (l'associazione resta attiva, non è un risultato; torna se il record ricompare),
--    fonte revocata (associazioni revocate), associazione ritirata dal curatore (già provata al caso 20).
-- ===================================================================================================
insert into catalog.sources (code, name, authorization_status, trust_tier) values ('SINT-GTIN-R', 'Fonte sintetica con record', 'authorized', 3);
create function pg_temp.corsa(p_ids text[], p_ch text, p_massa boolean) returns void language plpgsql as $f$
declare v_run uuid; v_id text; v_recs jsonb := '[]'::jsonb;
begin
  v_run := (catalog.begin_import_run('SINT-GTIN-R', repeat(p_ch, 64), 'gtin-r-' || p_ch || '.csv', cardinality(p_ids), 'wi012f') ->> 'run_id')::uuid;
  foreach v_id in array p_ids loop
    v_recs := v_recs || jsonb_build_array(jsonb_build_object('external_id', v_id, 'status', 'Live', 'scope', 'wine',
      'payload', '{}'::jsonb, 'raw', '{}'::jsonb, 'content_hash', md5(v_id) || md5(v_id || 'x')));
  end loop;
  perform catalog.stage_source_records(v_run, v_recs);
  perform catalog.finish_import_run(v_run, cardinality(p_ids),
    format('{"test":true,"data_rows":%s,"allow_mass_removal":%s}', cardinality(p_ids), p_massa::text)::jsonb);
end $f$;
select pg_temp.corsa(array['GR-1', 'GR-2'], 'a', false);
do $$
begin
  perform catalog.gtin_link('5901234123457', pg_temp.c('w')::uuid, null, null, 'SINT-GTIN-R', 'GR-1', 'vino', 'verified', null, 'ancorata al record GR-1 (test 13)', 'wi012f');
  perform catalog.gtin_link('4012345678901', pg_temp.c('w')::uuid, null, null, 'SINT-GTIN-R', null, 'vino', 'declared', null, 'dichiarata dal curatore, senza record (test 13)', 'wi012f');
end $$;

select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000f14","role":"authenticated"}', true) as _j \gset
set local role authenticated;
create temp table r13_a1 on commit drop as select * from public.vini_per_codice('5901234123457');
create temp table r13_a2 on commit drop as select * from public.vini_per_codice('4012345678901');
reset role;
select pg_temp.corsa(array['GR-2'], 'b', true);   -- la fonte non pubblica più GR-1: record ritirato
set local role authenticated;
create temp table r13_b1 on commit drop as select * from public.vini_per_codice('5901234123457');
create temp table r13_b2 on commit drop as select * from public.vini_per_codice('4012345678901');
reset role;
do $$
begin
  perform pg_temp.rec(28, 'prima del ritiro del record entrambe le associazioni (con e senza record) sono risultati',
    (select count(*) from r13_a1) = 1 and (select count(*) from r13_a2) = 1);
  perform pg_temp.rec(29, 'record di fonte ritirato: l''associazione ancorata ad esso NON è più un risultato, ma resta attiva e non revocata (non è una revoca)',
    (select count(*) from r13_b1) = 0
      and exists (select 1 from catalog.external_identifiers e where e.value = '05901234123457' and e.status = 'active')
      and (select authorization_status from catalog.sources where code = 'SINT-GTIN-R') = 'authorized'
      and (select removed_from_source_at is not null from catalog.source_records r join catalog.sources s on s.id = r.source_id
            where s.code = 'SINT-GTIN-R' and r.external_id = 'GR-1'));
  perform pg_temp.rec(30, 'un''associazione dichiarata dal curatore senza record non dipende dai record della fonte e resta un risultato',
    (select count(*) from r13_b2) = 1);
end $$;

select pg_temp.corsa(array['GR-1', 'GR-2'], 'c', false);   -- il record ricompare nell'import successivo
set local role authenticated;
create temp table r13_c1 on commit drop as select * from public.vini_per_codice('5901234123457');
reset role;
select catalog.source_revoke('SINT-GTIN-R', 'fonte revocata (test 13)', 'wi012f') as _g \gset
set local role authenticated;
create temp table r13_d1 on commit drop as select * from public.vini_per_codice('5901234123457');
create temp table r13_d2 on commit drop as select * from public.vini_per_codice('4012345678901');
reset role;
do $$
begin
  perform pg_temp.rec(31, 'se il record ricompare nell''import successivo l''associazione, mai revocata, torna un risultato',
    (select count(*) from r13_c1) = 1);
  perform pg_temp.rec(32, 'fonte revocata: le sue associazioni, con e senza record, sono revocate (con motivo e autore) e nessuna è un risultato',
    (select count(*) from r13_d1) = 0 and (select count(*) from r13_d2) = 0
      and (select count(*) from catalog.external_identifiers e join catalog.sources s on s.id = e.source_id
            where s.code = 'SINT-GTIN-R' and e.status = 'revoked' and e.revoked_by = 'wi012f' and e.revoke_reason is not null) = 2
      and not exists (select 1 from catalog.external_identifiers e join catalog.sources s on s.id = e.source_id
                       where s.code = 'SINT-GTIN-R' and e.status = 'active'));
end $$;

select id, descrizione, passed, detail from esiti order by id;
rollback;
