-- WI-EXECUTION-14 / C (griglia wi014a): ricerca del catalogo canonico per CARATTERISTICHE.
--
-- `public.vini_canonici_per_caratteristiche` filtra attributi documentati (colore, stile, luoghi) e confronta parole del nome.
-- Si prova: interruttore, sessione, privilegi, luoghi italiani e nomi LWIN, discesa nella gerarchia, vincoli mai ignorati,
-- luogo sconosciuto = nessun risultato, parole del nome (obbligatorie da sole, solo ordinanti con altri vincoli),
-- identità non pubblicata o ritirata, nessuna scrittura, limite di frequenza. Dati SINTETICI.
-- SOLO stack Supabase locale/effimero. Tutto chiuso da ROLLBACK. Output: `id, descrizione, passed, detail`.

begin;

\set ON_ERROR_STOP on

do $$
begin
  if exists (select 1 from auth.users where email is null or email not like '%.test') then
    raise exception 'Guard wi014a: il database contiene utenti reali, griglia rifiutata.';
  end if;
  if (select count(*) from catalog.wines) <> 0 then
    raise exception 'Guard wi014a: il catalogo canonico non e vuoto, griglia rifiutata.';
  end if;
end $$;

create temp table esiti (id integer primary key, descrizione text not null, passed boolean not null, detail text not null)
  on commit drop;
create temp table ctx (k text primary key, v text not null) on commit drop;
grant all on esiti, ctx to authenticated;

create function pg_temp.rec(p_id integer, p_desc text, p_ok boolean, p_detail text default '')
returns void language sql as $f$ insert into esiti values (p_id, p_desc, coalesce(p_ok, false), coalesce(p_detail, '')) $f$;
create function pg_temp.c(p_k text) returns text language sql as $f$ select v from ctx where k = p_k $f$;
grant execute on function pg_temp.rec(integer, text, boolean, text), pg_temp.c(text) to authenticated;

-- ===================================================================================================
-- Impianto: gerarchia di territori (nomi LWIN, in inglese), produttori, vini
-- ===================================================================================================
do $$
declare
  v_src uuid := (select id from catalog.sources where code = 'LIVEX-LWIN7');
  t_it bigint; t_pie bigint; t_lan bigint; t_bar bigint; t_tos bigint; t_fr bigint; t_cha bigint;
  v_pi uuid; v_pf uuid; v_pt uuid;
  w1 uuid; w2 uuid; w3 uuid; w4 uuid; w5 uuid; w6 uuid; w7 uuid; w8 uuid; w9 uuid; w10 uuid;
begin
  insert into catalog.territories (source_id, kind, name, name_key, natural_key) values (v_src, 'country', 'Italy', 'italy', 'w14-it') returning id into t_it;
  insert into catalog.territories (source_id, kind, name, name_key, natural_key) values (v_src, 'region', 'Piedmont', 'piedmont', 'w14-pie') returning id into t_pie;
  insert into catalog.territories (source_id, kind, name, name_key, natural_key) values (v_src, 'zone', 'Langhe', 'langhe', 'w14-lan') returning id into t_lan;
  insert into catalog.territories (source_id, kind, name, name_key, natural_key) values (v_src, 'appellation', 'Barolo', 'barolo', 'w14-bar') returning id into t_bar;
  insert into catalog.territories (source_id, kind, name, name_key, natural_key) values (v_src, 'region', 'Tuscany', 'tuscany', 'w14-tos') returning id into t_tos;
  insert into catalog.territories (source_id, kind, name, name_key, natural_key) values (v_src, 'country', 'France', 'france', 'w14-fr') returning id into t_fr;
  insert into catalog.territories (source_id, kind, name, name_key, natural_key) values (v_src, 'region', 'Champagne', 'champagne', 'w14-cha') returning id into t_cha;
  insert into catalog.territory_edges (child_id, parent_id) values (t_pie, t_it), (t_lan, t_pie), (t_bar, t_lan), (t_tos, t_it), (t_cha, t_fr);

  v_pi := catalog.add_manual_producer('Produttore Piemontese Sintetico', t_it, 'wi014a', 'wi014a');
  v_pt := catalog.add_manual_producer('Produttore Toscano Sintetico', t_it, 'wi014a', 'wi014a');
  v_pf := catalog.add_manual_producer('Producteur Francais Synthetique', t_fr, 'wi014a', 'wi014a');

  --                                  produttore nome                       colore  tipo   sotto-tipo  denominazione    classif. territorio
  w1  := catalog.add_manual_wine(v_pi, 'Barolo Riserva Sintetico',     'Red',   'Wine', 'Still',     'Barolo',        null, t_bar, 'wi014a', 'wi014a');
  w2  := catalog.add_manual_wine(v_pi, 'Nebbiolo Sintetico',           'Red',   'Wine', 'Still',     'Langhe Nebbiolo', null, t_lan, 'wi014a', 'wi014a');
  w3  := catalog.add_manual_wine(v_pi, 'Arneis Sintetico',             'White', 'Wine', 'Still',     'Roero Arneis',  null, t_pie, 'wi014a', 'wi014a');
  w4  := catalog.add_manual_wine(v_pt, 'Chianti Classico Sintetico',   'Red',   'Wine', 'Still',     'Chianti Classico', null, t_tos, 'wi014a', 'wi014a');
  w5  := catalog.add_manual_wine(v_pi, 'Brut Spumante Sintetico',      'White', 'Wine', 'Sparkling', null,            null, t_pie, 'wi014a', 'wi014a');
  w6  := catalog.add_manual_wine(v_pf, 'Champagne Brut Synthetique',   'White', 'Wine', 'Sparkling', 'Champagne',     null, t_cha, 'wi014a', 'wi014a');
  w7  := catalog.add_manual_wine(v_pt, 'Rosato Sintetico',             'Rose',  'Wine', 'Still',     null,            null, t_tos, 'wi014a', 'wi014a');
  -- senza territorio proprio: conta solo il paese del produttore
  w8  := catalog.add_manual_wine(v_pt, 'Rosso Senza Territorio',       'Red',   'Wine', 'Still',     null,            null, null, 'wi014a', 'wi014a');
  w9  := catalog.add_manual_wine(v_pi, 'Barolo Nascosto Sintetico',    'Red',   'Wine', 'Still',     'Barolo',        null, t_bar, 'wi014a', 'wi014a');   -- NON pubblicato
  w10 := catalog.add_manual_wine(v_pt, 'Porto Fortificato Sintetico',  'Red',   'Fortified Wine', 'Port', null,        null, null, 'wi014a', 'wi014a');
  perform catalog.set_native_publication(w, true, null, 'wi014a') from unnest(array[w1, w2, w3, w4, w5, w6, w7, w8, w10]) w;
  insert into ctx values ('w1', w1::text), ('w2', w2::text), ('w3', w3::text), ('w4', w4::text), ('w5', w5::text), ('w6', w6::text),
    ('w7', w7::text), ('w8', w8::text), ('w9', w9::text), ('w10', w10::text);
end $$;

create function pg_temp.cerca(p_colore text, p_stile text, p_luoghi text[], p_testo text[], p_limite integer default 15)
returns table(nome text, punteggio integer, corrispondenze text[]) language sql as $f$
  select r.nome, r.punteggio, r.corrispondenze from public.vini_canonici_per_caratteristiche(p_colore, p_stile, p_luoghi, p_testo, p_limite) r
$f$;
grant execute on function pg_temp.cerca(text, text, text[], text[], integer) to authenticated;

select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000a14","role":"authenticated"}', true) as _j \gset

-- ===================================================================================================
-- 1-3. Interruttore e sessione
-- ===================================================================================================
set local role authenticated;
create temp table r_spento on commit drop as select * from pg_temp.cerca('red', null, array['piemonte'], array[]::text[]);
reset role;
update catalog.public_projection_settings set enabled = true;
set local role authenticated;
select set_config('request.jwt.claims', '', true) as _j \gset
create temp table r_anonimo on commit drop as select * from pg_temp.cerca('red', null, array['piemonte'], array[]::text[]);
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000a14","role":"authenticated"}', true) as _j \gset
reset role;
do $$
begin
  perform pg_temp.rec(1, 'proiezione spenta (default): nessuna riga', (select count(*) from r_spento) = 0);
  perform pg_temp.rec(2, 'senza sessione utente: nessuna riga, nessun consumo', (select count(*) from r_anonimo) = 0
    and not exists (select 1 from private.rate_limit_buckets where scope = 'ricerca-caratteristiche'));
end $$;

-- ===================================================================================================
-- 4-14. Luoghi, colore, stile
-- ===================================================================================================
set local role authenticated;
create temp table r_rosso_pie on commit drop as select * from pg_temp.cerca('red', null, array['piemonte'], array[]::text[]);
create temp table r_pie on commit drop as select * from pg_temp.cerca(null, null, array['Piemonte'], array[]::text[]);
create temp table r_pie_en on commit drop as select * from pg_temp.cerca(null, null, array['piedmont'], array[]::text[]);
create temp table r_spum_fr on commit drop as select * from pg_temp.cerca(null, 'sparkling', array['francia'], array[]::text[]);
create temp table r_spum_it on commit drop as select * from pg_temp.cerca(null, 'sparkling', array['italia'], array[]::text[]);
create temp table r_bianco_tos on commit drop as select * from pg_temp.cerca('white', null, array['toscana'], array[]::text[]);
create temp table r_rosato_tos on commit drop as select * from pg_temp.cerca('rose', null, array['toscana'], array[]::text[]);
create temp table r_rosso_it on commit drop as select * from pg_temp.cerca('red', 'still', array['italia'], array[]::text[]);
create temp table r_atlantide on commit drop as select * from pg_temp.cerca('red', null, array['atlantide'], array[]::text[]);
create temp table r_fort on commit drop as select * from pg_temp.cerca(null, 'fortified', array[]::text[], array[]::text[]);
create temp table r_blu on commit drop as select * from pg_temp.cerca('blue', null, array[]::text[], array['barolo']);
create temp table r_zona on commit drop as select * from pg_temp.cerca(null, null, array['langhe'], array[]::text[]);
create temp table r_denom on commit drop as select * from pg_temp.cerca(null, null, array['barolo'], array[]::text[]);
reset role;
do $$
begin
  perform pg_temp.rec(3, 'rosso + «piemonte» (nome italiano di WI-009): le sole identità rosse nel Piemonte e nei suoi territori, nessuna toscana, nessuna bianca, nessuna non pubblicata',
    (select array_agg(nome order by nome) from r_rosso_pie) = array['Barolo Riserva Sintetico', 'Nebbiolo Sintetico']::text[],
    (select string_agg(nome, ', ') from r_rosso_pie));
  perform pg_temp.rec(4, '«Piemonte» da solo scende lungo la gerarchia: regione, zona, denominazione (bianchi e spumante compresi)',
    (select array_agg(nome order by nome) from r_pie) =
      array['Arneis Sintetico', 'Barolo Riserva Sintetico', 'Brut Spumante Sintetico', 'Nebbiolo Sintetico']::text[],
    (select string_agg(nome, ', ') from r_pie));
  perform pg_temp.rec(5, 'il nome LWIN originale («piedmont») e il nome italiano danno lo stesso risultato',
    (select array_agg(nome order by nome) from r_pie_en) = (select array_agg(nome order by nome) from r_pie));
  perform pg_temp.rec(6, 'spumante francese: solo lo Champagne; spumante italiano: solo il Brut italiano; i paesi non si mescolano',
    (select array_agg(nome) from r_spum_fr) = array['Champagne Brut Synthetique']::text[]
      and (select array_agg(nome) from r_spum_it) = array['Brut Spumante Sintetico']::text[]);
  perform pg_temp.rec(7, 'i vincoli non si ignorano per produrre risultati: bianco in Toscana = nessun risultato (non i rossi toscani)',
    (select count(*) from r_bianco_tos) = 0);
  perform pg_temp.rec(8, 'rosato in Toscana: il solo Rosato',
    (select array_agg(nome) from r_rosato_tos) = array['Rosato Sintetico']::text[]);
  perform pg_temp.rec(9, 'un vino senza territorio proprio vale per il paese del produttore («rosso italiano» lo include)',
    exists (select 1 from r_rosso_it where nome = 'Rosso Senza Territorio')
      and exists (select 1 from r_rosso_it where nome = 'Chianti Classico Sintetico')
      and not exists (select 1 from r_rosso_it where nome = 'Porto Fortificato Sintetico'),   -- sotto-tipo Port, non Still: non c'è
    (select string_agg(nome, ', ' order by nome) from r_rosso_it));
  perform pg_temp.rec(10, 'un luogo che il catalogo non conosce non produce risultati: mai il paese intero al suo posto',
    (select count(*) from r_atlantide) = 0);
  perform pg_temp.rec(11, 'stile «fortified»: solo i vini fortificati della fonte',
    (select array_agg(nome) from r_fort) = array['Porto Fortificato Sintetico']::text[]);
  perform pg_temp.rec(12, 'valore fuori dalle liste chiuse (colore «blue»): nessuna riga, anche con una parola valida',
    (select count(*) from r_blu) = 0);
  perform pg_temp.rec(13, 'un nome di zona del catalogo («langhe») è un luogo: include zona e denominazioni sotto di essa',
    (select array_agg(nome order by nome) from r_zona) = array['Barolo Riserva Sintetico', 'Nebbiolo Sintetico']::text[]);
  perform pg_temp.rec(14, 'una denominazione («barolo») è un luogo del catalogo: la sola identità sotto di essa, mai la non pubblicata',
    (select array_agg(nome) from r_denom) = array['Barolo Riserva Sintetico']::text[]);
end $$;

-- ===================================================================================================
-- 15-21. Parole del nome, classifica, spiegazione
-- ===================================================================================================
set local role authenticated;
create temp table r_nebbiolo on commit drop as select * from pg_temp.cerca(null, null, array['langhe'], array['nebbiolo']);
create temp table r_solo_testo on commit drop as select * from pg_temp.cerca(null, null, array[]::text[], array['barolo']);
create temp table r_testo_inesistente on commit drop as select * from pg_temp.cerca(null, null, array[]::text[], array['zzzzzzz']);
create temp table r_due_parole on commit drop as select * from pg_temp.cerca(null, null, array[]::text[], array['barolo', 'riserva']);
create temp table r_corte on commit drop as select * from pg_temp.cerca(null, null, array[]::text[], array['il', 'da']);
create temp table r_vuota on commit drop as select * from pg_temp.cerca(null, null, array[]::text[], array[]::text[]);
create temp table r_denominazione on commit drop as select * from pg_temp.cerca('red', null, array['piemonte'], array['roero']);
reset role;
do $$
begin
  perform pg_temp.rec(15, '«nebbiolo» + «langhe»: il vino che ha la parola nel nome viene PRIMA, l''altro resta (la parola ordina, non esclude) senza la corrispondenza «parola:nebbiolo»',
    (select nome from r_nebbiolo order by punteggio desc, nome limit 1) = 'Nebbiolo Sintetico'
      and (select count(*) from r_nebbiolo) = 2
      and 'parola:nebbiolo' = any (select unnest(corrispondenze) from r_nebbiolo where nome = 'Nebbiolo Sintetico')
      and 'parola:nebbiolo' <> all (select unnest(corrispondenze) from r_nebbiolo where nome = 'Barolo Riserva Sintetico'),
    (select string_agg(nome || ':' || punteggio || ':' || array_to_string(corrispondenze, '+'), ' | ' order by punteggio desc) from r_nebbiolo));
  perform pg_temp.rec(16, 'la corrispondenza dice che cosa ha deciso: luogo (obbligatorio) e parola (solo dove c''è)',
    (select corrispondenze from r_nebbiolo where nome = 'Nebbiolo Sintetico') = array['luogo', 'parola:nebbiolo']::text[]);
  perform pg_temp.rec(17, 'parole sole: obbligatorie. «barolo» trova la denominazione pubblicata, non la non pubblicata',
    (select array_agg(nome) from r_solo_testo) = array['Barolo Riserva Sintetico']::text[]);
  perform pg_temp.rec(18, 'una parola sola che nessuna identità contiene: esito vuoto (mai un elenco generico)', (select count(*) from r_testo_inesistente) = 0);
  perform pg_temp.rec(19, 'più parole sole sono TUTTE obbligatorie («barolo riserva» sì, «barolo» + parola assente no)',
    (select count(*) from r_due_parole) = 1);
  perform pg_temp.rec(20, 'parole di meno di tre lettere non sono vincoli: senza altro nessuna riga', (select count(*) from r_corte) = 0 and (select count(*) from r_vuota) = 0);
  perform pg_temp.rec(21, 'una parola che nessun rosso piemontese contiene («roero», solo nel bianco) non esclude i rossi e non inventa una corrispondenza',
    (select count(*) from r_denominazione) = 2
      and not exists (select 1 from r_denominazione, unnest(corrispondenze) c where c = 'parola:roero'));
  perform pg_temp.rec(28, 'la parola cerca nel NOME, non nella denominazione: «langhe» è solo nella denominazione di «Nebbiolo Sintetico» (si cerca come luogo, caso 13)',
    (select count(*) from pg_temp.cerca(null, null, array[]::text[], array['langhe'])) = 0);
end $$;

-- ===================================================================================================
-- 22-27. Pubblicazione, limiti, privilegi, scritture, frequenza
-- ===================================================================================================
select catalog.set_native_publication(pg_temp.c('w3')::uuid, false, 'ritirata dalla pubblicazione (test)', 'wi014a') as _p \gset
set local role authenticated;
create temp table r_dopo_ritiro on commit drop as select * from pg_temp.cerca(null, null, array['piemonte'], array[]::text[]);
create temp table r_lim1 on commit drop as select * from pg_temp.cerca('red', null, array['italia'], array[]::text[], 1);
create temp table r_limx on commit drop as select * from pg_temp.cerca('red', null, array['italia'], array[]::text[], 999);
reset role;
do $$
declare
  v_ok_anon boolean := false; v_ok_service boolean := false;
begin
  perform pg_temp.rec(22, 'un''identità ritirata dalla pubblicazione sparisce dal risultato',
    'Arneis Sintetico' <> all (select nome from r_dopo_ritiro) and (select count(*) from r_dopo_ritiro) = 3);
  perform pg_temp.rec(23, 'il limite si rispetta (1) e non supera mai 20',
    (select count(*) from r_lim1) = 1 and (select count(*) from r_limx) <= 20);
  begin set local role anon; perform 1 from public.vini_canonici_per_caratteristiche('red', null, array['piemonte'], array[]::text[]); v_ok_anon := true;
  exception when insufficient_privilege then null; end;
  reset role;
  begin set local role service_role; perform 1 from public.vini_canonici_per_caratteristiche('red', null, array['piemonte'], array[]::text[]); v_ok_service := true;
  exception when insufficient_privilege then null; end;
  reset role;
  perform pg_temp.rec(24, 'privilegi: authenticated sì; anon, service_role e public no; SECURITY DEFINER con search_path vuoto',
    not v_ok_anon and not v_ok_service
      and has_function_privilege('authenticated', 'public.vini_canonici_per_caratteristiche(text, text, text[], text[], integer, integer, boolean, integer, text, text)', 'execute')
      and not has_function_privilege('anon', 'public.vini_canonici_per_caratteristiche(text, text, text[], text[], integer, integer, boolean, integer, text, text)', 'execute')
      and (select p.prosecdef and p.proconfig @> array['search_path=""'] from pg_proc p
            where p.oid = 'public.vini_canonici_per_caratteristiche(text, text, text[], text[], integer, integer, boolean, integer, text, text)'::regprocedure),
    format('anon=%s service=%s', v_ok_anon, v_ok_service));
end $$;

do $$
declare
  v_prima bigint; v_dopo bigint; v_n integer := 0; v_bloccato boolean := false; i integer;
begin
  v_prima := (select count(*) from catalog.wines) + (select count(*) from catalog.producers) + (select count(*) from catalog.territories)
           + (select count(*) from catalog.canonical_events);
  set local role authenticated;
  perform count(*) from public.vini_canonici_per_caratteristiche('red', null, array['piemonte'], array[]::text[]);
  reset role;
  v_dopo := (select count(*) from catalog.wines) + (select count(*) from catalog.producers) + (select count(*) from catalog.territories)
          + (select count(*) from catalog.canonical_events);
  perform pg_temp.rec(25, 'la ricerca non scrive nel catalogo (vini, produttori, territori, eventi invariati)', v_prima = v_dopo);

  -- limite per identità: 30 al minuto; la 31ª è respinta (le chiamate già fatte in questa transazione contano)
  set local role authenticated;
  begin
    for i in 1..40 loop
      v_n := i;
      perform count(*) from public.vini_canonici_per_caratteristiche('red', null, array['piemonte'], array[]::text[]);
    end loop;
  exception when others then v_bloccato := true;
  end;
  reset role;
  perform pg_temp.rec(26, 'limite di frequenza per utente: oltre 30 richieste al minuto la porta rifiuta', v_bloccato and v_n <= 31, 'respinta alla richiesta ' || v_n::text);
end $$;

-- ===================================================================================================
-- 29-33. Input ostili e tetti (altro utente: il limite di frequenza di questo è già esaurito dal caso 26)
-- ===================================================================================================
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000a15","role":"authenticated"}', true) as _j \gset
do $$
declare
  v_base integer; v_ostile integer; v_n integer; v_err text := '';
  v_prima bigint; v_dopo bigint;
  v_lungo text := repeat('rosso ', 40000);
begin
  v_prima := (select count(*) from catalog.wines) + (select count(*) from catalog.producers) + (select count(*) from catalog.territories);
  set local role authenticated;
  -- parole con caratteri di LIKE, apici, punto e virgola, barra rovesciata: nessun errore e nessun allargamento
  begin
    v_base := (select count(*) from pg_temp.cerca('red', null, array[]::text[], array[]::text[], 20));
    v_ostile := (select count(*) from pg_temp.cerca('red', null, array[]::text[], array['100%', 'a_b', E'x\y', 'robert''); drop table x;--', ';', '%%%'], 20));
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.rec(29, 'parole ostili (%, _, apici, ;, barra rovesciata): nessun errore e nessun allargamento oltre i vincoli',
    v_err = '' and v_ostile = v_base and v_base > 0, format('errore=%s base=%s ostile=%s', v_err, v_base, v_ostile));
  -- solo caratteri speciali: nessun vincolo, nessuna riga
  v_err := '';
  begin v_n := (select count(*) from pg_temp.cerca(null, null, array[]::text[], array['%', '___', '\', '''']));
  exception when others then v_err := sqlerrm; v_n := -1; end;
  perform pg_temp.rec(30, 'solo caratteri speciali: nessun vincolo e nessuna riga (mai «tutto il catalogo»)', v_err = '' and v_n = 0, format('errore=%s righe=%s', v_err, v_n));
  -- stringhe enormi e liste oltre i tetti: nessun errore, risposta limitata
  v_err := '';
  begin v_n := (select count(*) from pg_temp.cerca('red', null, array[v_lungo], array[]::text[]));
  exception when others then v_err := sqlerrm; v_n := -1; end;
  perform pg_temp.rec(31, 'un luogo lunghissimo (240.000 caratteri) non da errore e non allarga: nessuna riga', v_err = '' and v_n = 0, format('errore=%s righe=%s', v_err, v_n));
  v_err := '';
  begin v_n := (select count(*) from pg_temp.cerca('red', null, array['piemonte','toscana','a1','a2','a3','a4','a5','a6','a7','a8'], array['b1x','b2x','b3x','b4x','b5x','b6x','b7x','b8x'], 20));
  exception when others then v_err := sqlerrm; v_n := -1; end;
  perform pg_temp.rec(32, 'liste oltre i tetti (5 luoghi, 4 parole): si usano i primi, nessun errore', v_err = '' and v_n >= 0 and v_n <= 20, format('errore=%s righe=%s', v_err, v_n));
  -- colore e stile fuori lista (anche con apici): nessuna riga, nessun errore
  v_err := '';
  begin v_n := (select count(*) from pg_temp.cerca('red'' or ''1''=''1', null, array[]::text[], array[]::text[]))
              + (select count(*) from pg_temp.cerca(null, 'still; drop table x', array[]::text[], array[]::text[]));
  exception when others then v_err := sqlerrm; v_n := -1; end;
  perform pg_temp.rec(33, 'colore e stile fuori dalle liste chiuse (anche con apici): nessuna riga, nessun errore', v_err = '' and v_n = 0, format('errore=%s righe=%s', v_err, v_n));
  reset role;
  v_dopo := (select count(*) from catalog.wines) + (select count(*) from catalog.producers) + (select count(*) from catalog.territories);
  perform pg_temp.rec(34, 'nessuna scrittura sul catalogo dagli input ostili', v_prima = v_dopo, format('%s -> %s', v_prima, v_dopo));
  perform pg_temp.rec(35, 'la superficie è nella protezione comune delle letture (WI-016): attiva, con posti di concorrenza',
    exists (select 1 from private.protezione_letture p where p.superficie = 'ricerca_caratteristiche' and p.attiva and p.concorrenza_identita >= 1));
end $$;

select id, descrizione, passed, detail from esiti order by id;
rollback;
