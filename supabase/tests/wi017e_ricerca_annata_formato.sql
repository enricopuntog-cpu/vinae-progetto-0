-- WI-EXECUTION-17 / E (griglia wi017e): ricerca per caratteristiche con ANNATA, NON MILLESIMATO, FORMATO e DENOMINAZIONE.
--
-- Stesso motore di WI-14 (`public.vini_canonici_per_caratteristiche`): quattro vincoli opzionali, tutti obbligatori, che valgono insieme agli
-- altri. Si prova: il vino risponde solo se ha davvero quell'annata/formato REGISTRATO (mai per approssimazione); annata e formato valgono sulla
-- STESSA annata registrata; NV e annata insieme sono una contraddizione; valori fuori limite e input ostili = nessuna riga e nessuna scrittura;
-- denominazione sull'attributo del vino o sul nome; visibilità invariata (non pubblicati esclusi); chiamanti con la vecchia forma a 5 argomenti
-- invariati; privilegi e impronta della promozione invariati. Dati SINTETICI.
-- SOLO stack Supabase locale/effimero. Tutto chiuso da ROLLBACK. Output: `id, descrizione, passed, detail`.

begin;

\set ON_ERROR_STOP on

do $$
begin
  if exists (select 1 from auth.users where email is null or email not like '%.test') then
    raise exception 'Guard wi017e: il database contiene utenti reali, griglia rifiutata.';
  end if;
  if (select count(*) from catalog.wines) <> 0 then
    raise exception 'Guard wi017e: il catalogo canonico non e vuoto, griglia rifiutata.';
  end if;
end $$;

create temp table esiti (id integer primary key, descrizione text not null, passed boolean not null, detail text not null) on commit drop;
create temp table ctx (k text primary key, v text not null) on commit drop;
grant all on esiti, ctx to authenticated;
create function pg_temp.rec(p_id integer, p_desc text, p_ok boolean, p_detail text default '')
returns void language sql as $f$ insert into esiti values (p_id, p_desc, coalesce(p_ok, false), coalesce(p_detail, '')) $f$;
grant execute on function pg_temp.rec(integer, text, boolean, text) to authenticated;

-- Impianto ---------------------------------------------------------------------------------------------------------------------
do $$
declare
  v_src uuid := (select id from catalog.sources where code = 'LIVEX-LWIN7');
  t_it bigint; t_pie bigint; t_bar bigint; t_tos bigint;
  v_p uuid; v_q uuid;
  a uuid; b uuid; c uuid; d uuid; e uuid; f uuid; g uuid; h uuid;
  va uuid; vb uuid; vc uuid; vd uuid; ve uuid; vf uuid; vg uuid; vh uuid;
begin
  insert into catalog.territories (source_id, kind, name, name_key, natural_key) values (v_src, 'country', 'Italy', 'italy', 'w17e-it') returning id into t_it;
  insert into catalog.territories (source_id, kind, name, name_key, natural_key) values (v_src, 'region', 'Piedmont', 'piedmont', 'w17e-pie') returning id into t_pie;
  insert into catalog.territories (source_id, kind, name, name_key, natural_key) values (v_src, 'appellation', 'Barolo', 'barolo', 'w17e-bar') returning id into t_bar;
  insert into catalog.territories (source_id, kind, name, name_key, natural_key) values (v_src, 'region', 'Tuscany', 'tuscany', 'w17e-tos') returning id into t_tos;
  insert into catalog.territory_edges (child_id, parent_id) values (t_pie, t_it), (t_bar, t_pie), (t_tos, t_it);
  v_p := catalog.add_manual_producer('Produttore Piemontese Sintetico', t_it, 'wi017e', 'wi017e');
  v_q := catalog.add_manual_producer('Produttore Toscano Sintetico', t_it, 'wi017e', 'wi017e');

  a := catalog.add_manual_wine(v_p, 'Barolo Alfa',       'Red',   'Wine', 'Still', 'Barolo DOCG',  null, t_bar, 'wi017e', 'wi017e');   -- 2015@750, 2015@1500
  b := catalog.add_manual_wine(v_p, 'Barolo Beta',       'Red',   'Wine', 'Still', 'Barolo',       null, t_bar, 'wi017e', 'wi017e');   -- 2016@750, 2018@1500
  c := catalog.add_manual_wine(v_p, 'Nebbiolo Gamma',    'Red',   'Wine', 'Still', 'Langhe Nebbiolo', null, t_pie, 'wi017e', 'wi017e'); -- NV
  d := catalog.add_manual_wine(v_q, 'Brut Delta',        'White', 'Wine', 'Sparkling', null,     null, t_tos, 'wi017e', 'wi017e');   -- NV@750
  e := catalog.add_manual_wine(v_q, 'Rosso Epsilon',     'Red',   'Wine', 'Still', null,          null, t_tos, 'wi017e', 'wi017e');   -- nessuna annata registrata
  f := catalog.add_manual_wine(v_p, 'Barolo Nascosto',   'Red',   'Wine', 'Still', 'Barolo',       null, t_bar, 'wi017e', 'wi017e');   -- 2015, NON pubblicato
  g := catalog.add_manual_wine(v_q, 'Vino Barolo Zeta',  'Red',   'Wine', 'Still', null,           null, t_tos, 'wi017e', 'wi017e');   -- «barolo» solo nel nome, 2015@750
  h := catalog.add_manual_wine(v_q, 'Prova Saint Julien', 'White', 'Wine', 'Still', 'Saint-Julien', null, t_it, 'wi017e', 'wi017e');   -- denominazione con trattino, nessuna annata
  va := catalog.add_wine_vintage(a, 2015, false, null, null, null, 'wi017e', 'wi017e');
  perform catalog.add_wine_format(va, 750, 1, null, null, null, null, 'wi017e', 'wi017e');
  perform catalog.add_wine_format(va, 1500, 1, null, null, null, null, 'wi017e', 'wi017e');
  vb := catalog.add_wine_vintage(b, 2016, false, null, null, null, 'wi017e', 'wi017e');
  perform catalog.add_wine_format(vb, 750, 1, null, null, null, null, 'wi017e', 'wi017e');
  vc := catalog.add_wine_vintage(b, 2018, false, null, null, null, 'wi017e', 'wi017e');
  perform catalog.add_wine_format(vc, 1500, 1, null, null, null, null, 'wi017e', 'wi017e');
  vd := catalog.add_wine_vintage(c, null, true, null, null, null, 'wi017e', 'wi017e');
  vf := catalog.add_wine_vintage(d, null, true, null, null, null, 'wi017e', 'wi017e');
  perform catalog.add_wine_format(vf, 750, 1, null, null, null, null, 'wi017e', 'wi017e');
  vg := catalog.add_wine_vintage(f, 2015, false, null, null, null, 'wi017e', 'wi017e');
  vh := catalog.add_wine_vintage(g, 2015, false, null, null, null, 'wi017e', 'wi017e');
  perform catalog.add_wine_format(vh, 750, 1, null, null, null, null, 'wi017e', 'wi017e');
  perform catalog.set_native_publication(w, true, null, 'wi017e') from unnest(array[a, b, c, d, e, g, h]) w;
  insert into ctx values ('a', a::text), ('b', b::text), ('c', c::text), ('d', d::text), ('e', e::text), ('f', f::text), ('g', g::text), ('h', h::text);
end $$;

create function pg_temp.cerca(p_colore text default null, p_stile text default null, p_luoghi text[] default array[]::text[], p_testo text[] default array[]::text[],
                              p_annata integer default null, p_nv boolean default null, p_formato integer default null, p_denom text default null)
returns table(nome text, punteggio integer, corrispondenze text[]) language sql as $f$
  select r.nome, r.punteggio, r.corrispondenze
    from public.vini_canonici_per_caratteristiche(p_colore, p_stile, p_luoghi, p_testo, 20, p_annata, p_nv, p_formato, p_denom) r
$f$;
grant execute on function pg_temp.cerca(text, text, text[], text[], integer, boolean, integer, text) to authenticated;

update catalog.public_projection_settings set enabled = true;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000a17","role":"authenticated"}', true) as _j \gset

set local role authenticated;
create temp table r_2015 on commit drop as select * from pg_temp.cerca(p_annata => 2015);
create temp table r_2016 on commit drop as select * from pg_temp.cerca(p_annata => 2016);
create temp table r_2099 on commit drop as select * from pg_temp.cerca(p_annata => 2099);
create temp table r_nv on commit drop as select * from pg_temp.cerca(p_nv => true);
create temp table r_nv_2015 on commit drop as select * from pg_temp.cerca(p_annata => 2015, p_nv => true);
create temp table r_1500 on commit drop as select * from pg_temp.cerca(p_formato => 1500);
create temp table r_750 on commit drop as select * from pg_temp.cerca(p_formato => 750);
create temp table r_2015_1500 on commit drop as select * from pg_temp.cerca(p_annata => 2015, p_formato => 1500);
create temp table r_2016_1500 on commit drop as select * from pg_temp.cerca(p_annata => 2016, p_formato => 1500);
create temp table r_2018_1500 on commit drop as select * from pg_temp.cerca(p_annata => 2018, p_formato => 1500);
create temp table r_nv_750 on commit drop as select * from pg_temp.cerca(p_nv => true, p_formato => 750);
create temp table r_denom on commit drop as select * from pg_temp.cerca(p_denom => 'Barolo');
create temp table r_denom_acc on commit drop as select * from pg_temp.cerca(p_denom => '  BAROLO  ');
create temp table r_trat on commit drop as select * from pg_temp.cerca(p_denom => 'Saint-Julien');
create temp table r_trat_sp on commit drop as select * from pg_temp.cerca(p_denom => 'saint julien');
create temp table r_denom_2015 on commit drop as select * from pg_temp.cerca(p_annata => 2015, p_denom => 'barolo');
create temp table r_combo on commit drop as select * from pg_temp.cerca('red', null, array['piemonte'], array[]::text[], 2015, null, 1500, 'barolo');
create temp table r_vecchia on commit drop as select nome from public.vini_canonici_per_caratteristiche('red', null, array['piemonte'], array[]::text[], 15);
create temp table r_vecchia_nomi on commit drop as select nome from public.vini_canonici_per_caratteristiche(p_colore => 'red', p_luoghi => array['piemonte']);
create temp table r_ord on commit drop as select * from pg_temp.cerca(p_annata => 2015, p_testo => array['barolo']);
reset role;

do $$
begin
  perform pg_temp.rec(1, 'annata 2015: solo i vini pubblicati con quell''annata REGISTRATA (non quello senza annata, non l''annata 2016, non il non pubblicato)',
    (select array_agg(nome order by nome) from r_2015) = array['Barolo Alfa', 'Vino Barolo Zeta']::text[], (select string_agg(nome, ', ') from r_2015));
  perform pg_temp.rec(2, 'annata 2016: solo Barolo Beta; annata non registrata da nessuno (2099): nessuna riga, mai per approssimazione',
    (select array_agg(nome) from r_2016) = array['Barolo Beta']::text[] and (select count(*) from r_2099) = 0, (select string_agg(nome, ', ') from r_2016));
  perform pg_temp.rec(3, 'non millesimato: i soli vini con una annata registrata NV (il vino con annata esatta non vi appartiene)',
    (select array_agg(nome order by nome) from r_nv) = array['Brut Delta', 'Nebbiolo Gamma']::text[], (select string_agg(nome, ', ') from r_nv));
  perform pg_temp.rec(4, 'annata e non millesimato insieme sono una contraddizione: nessuna riga',
    (select count(*) from r_nv_2015) = 0);
  perform pg_temp.rec(5, 'formato 1500: Alfa (2015) e Beta (2018); formato 750: Alfa, Beta (2016), Delta (NV), Zeta',
    (select array_agg(nome order by nome) from r_1500) = array['Barolo Alfa', 'Barolo Beta']::text[]
    and (select array_agg(nome order by nome) from r_750) = array['Barolo Alfa', 'Barolo Beta', 'Brut Delta', 'Vino Barolo Zeta']::text[],
    (select string_agg(nome, ', ') from r_750));
  perform pg_temp.rec(6, 'annata + formato valgono sulla STESSA annata registrata: 2015@1500 = Alfa; 2016@1500 = nessuno (Beta ha 1500 solo nel 2018); 2018@1500 = Beta',
    (select array_agg(nome) from r_2015_1500) = array['Barolo Alfa']::text[] and (select count(*) from r_2016_1500) = 0
    and (select array_agg(nome) from r_2018_1500) = array['Barolo Beta']::text[],
    format('2015@1500=%s 2016@1500=%s 2018@1500=%s', (select string_agg(nome, ',') from r_2015_1500), (select count(*) from r_2016_1500), (select string_agg(nome, ',') from r_2018_1500)));
  perform pg_temp.rec(7, 'non millesimato + formato valgono sulla stessa annata NV: NV@750 = Brut Delta (Nebbiolo Gamma è NV ma senza formato)',
    (select array_agg(nome) from r_nv_750) = array['Brut Delta']::text[], (select string_agg(nome, ', ') from r_nv_750));
  perform pg_temp.rec(8, 'denominazione «barolo»: attributo uguale («Barolo»), attributo con qualifica («Barolo DOCG») o nome del vino («Vino Barolo Zeta»); non «Langhe Nebbiolo»; non il non pubblicato',
    (select array_agg(nome order by nome) from r_denom) = array['Barolo Alfa', 'Barolo Beta', 'Vino Barolo Zeta']::text[], (select string_agg(nome, ', ') from r_denom));
  perform pg_temp.rec(9, 'denominazione: maiuscole e spazi non cambiano il risultato; con l''annata 2015 restano Alfa e Zeta',
    (select array_agg(nome order by nome) from r_denom_acc) = (select array_agg(nome order by nome) from r_denom)
    and (select array_agg(nome order by nome) from r_denom_2015) = array['Barolo Alfa', 'Vino Barolo Zeta']::text[], (select string_agg(nome, ', ') from r_denom_2015));
  perform pg_temp.rec(22, 'denominazione con trattino: «Saint-Julien» e «saint julien» trovano la stessa scheda (attributo e nome)',
    (select array_agg(nome) from r_trat) = array['Prova Saint Julien']::text[] and (select array_agg(nome) from r_trat_sp) = array['Prova Saint Julien']::text[],
    coalesce((select string_agg(nome, ', ') from r_trat), '-') || ' | ' || coalesce((select string_agg(nome, ', ') from r_trat_sp), '-'));
  perform pg_temp.rec(10, 'tutti i vincoli insieme (rosso, Piemonte, 2015, 1500, barolo): solo Barolo Alfa',
    (select array_agg(nome) from r_combo) = array['Barolo Alfa']::text[], (select string_agg(nome, ', ') from r_combo));
  perform pg_temp.rec(11, '«corrispondenze» dichiara ciò che ha deciso la riga (annata, formato, denominazione) e il punteggio sale con i vincoli',
    (select corrispondenze from r_combo limit 1) @> array['colore', 'luogo', 'annata', 'formato', 'denominazione']
    and (select punteggio from r_combo limit 1) >= 25 + 40 + 20 + 10 + 30
    and (select corrispondenze from r_nv limit 1) @> array['non_millesimato'], (select array_to_string(corrispondenze, ',') from r_combo limit 1));
  perform pg_temp.rec(12, 'compatibilità: la chiamata a 5 argomenti e quella con argomenti nominati danno lo stesso risultato di prima (rosso Piemonte = i tre vini pubblicati)',
    (select count(*) from r_vecchia) = 3 and (select array_agg(nome order by nome) from r_vecchia) = (select array_agg(nome order by nome) from r_vecchia_nomi),
    (select string_agg(nome, ', ') from r_vecchia));
  perform pg_temp.rec(13, 'con una parola del nome l''annata resta OBBLIGATORIA (la parola ordina): 2015 + «barolo» = Alfa e Zeta',
    (select array_agg(nome order by nome) from r_ord) = array['Barolo Alfa', 'Vino Barolo Zeta']::text[], (select string_agg(nome, ', ') from r_ord));
end $$;

-- Valori fuori limite e input ostili: nessuna riga, nessun errore, nessuna scrittura ----------------------------------------------
do $$
declare
  v_prima bigint := (select count(*) from catalog.wines) + (select count(*) from catalog.wine_vintages) + (select count(*) from catalog.wine_formats);
  v_dopo bigint;
  v_n integer := 0;
  v_err text := '';
begin
  set local role authenticated;
  begin
    v_n := (select count(*) from pg_temp.cerca(p_annata => 1700)) + (select count(*) from pg_temp.cerca(p_annata => 2500))
         + (select count(*) from pg_temp.cerca(p_formato => 10)) + (select count(*) from pg_temp.cerca(p_formato => 1000000))
         + (select count(*) from pg_temp.cerca(p_annata => -5))
         + (select count(*) from pg_temp.cerca(p_denom => 'x''; drop table catalog.wines; --'))
         + (select count(*) from pg_temp.cerca(p_denom => repeat('barolo ', 40000)))
         + (select count(*) from pg_temp.cerca(p_denom => '%')) + (select count(*) from pg_temp.cerca(p_denom => '_%_%_'));
  exception when others then v_err := sqlerrm; v_n := -1; end;
  reset role;
  v_dopo := (select count(*) from catalog.wines) + (select count(*) from catalog.wine_vintages) + (select count(*) from catalog.wine_formats);
  perform pg_temp.rec(14, 'annata o formato fuori dai limiti, denominazione ostile (apici, SQL, 280.000 caratteri, «%» e «_» non sono jolly): nessuna riga, nessun errore',
    v_err = '' and v_n = 0, format('errore=%s righe=%s', v_err, v_n));
  perform pg_temp.rec(15, 'nessuna scrittura sul catalogo dagli input ostili', v_prima = v_dopo, format('%s -> %s', v_prima, v_dopo));
end $$;

-- Visibilità, privilegi, interruttore, impronta -----------------------------------------------------------------------------------
do $$
declare
  v_n integer;
  v_sig text := 'public.vini_canonici_per_caratteristiche(text, text, text[], text[], integer, integer, boolean, integer, text, text)';
begin
  update catalog.public_projection_settings set enabled = false;
  set local role authenticated;
  v_n := (select count(*) from pg_temp.cerca(p_annata => 2015));
  reset role;
  update catalog.public_projection_settings set enabled = true;
  perform pg_temp.rec(16, 'proiezione spenta: nessuna riga neanche per la ricerca per annata', v_n = 0, v_n::text);
  perform pg_temp.rec(17, 'privilegi: solo authenticated; la vecchia firma a 5 argomenti non esiste più (nessun secondo motore)',
    has_function_privilege('authenticated', v_sig, 'execute') and not has_function_privilege('anon', v_sig, 'execute')
    and not has_function_privilege('service_role', v_sig, 'execute')
    and (select p.prosecdef and p.proconfig @> array['search_path=""'] from pg_proc p where p.oid = v_sig::regprocedure)
    and (select count(*) from pg_proc where proname = 'vini_canonici_per_caratteristiche' and pronamespace = 'public'::regnamespace) = 1, '');
  perform pg_temp.rec(18, 'impronta della promozione LWIN invariata',
    catalog.promotion_logic_fingerprint('lwin-conservative-v1') = '64e038526a78f44070a54498fd0ff607', coalesce(catalog.promotion_logic_fingerprint('lwin-conservative-v1'), 'null'));
end $$;

select id, descrizione, passed, detail from esiti order by id;
rollback;
