-- WI-EXECUTION-09 — correzioni dalla revisione indipendente (migration additiva: la 20261212100000 non si tocca).
--
-- 1. Una scheda utente senza regione non occupa piu la tripletta (produttore, nome, annata): chi arriva dopo con un
--    Paese e una Regione validi la completa. Solo da NULL a valore, mai sovrascrivendo, solo su schede 'utente'.
-- 2. La guardia sugli annunci non blocca le transizioni di un annuncio gia pubblicato (attivo <-> riservato, checkout,
--    ripristino dopo rimborso): il requisito vale all'ingresso. In piu una scheda non puo perdere paese o regione
--    finche ha un annuncio in revisione, attivo o riservato (invariante tra tabelle, anche per chi scrive con privilegi).
-- 3. Tetto di lunghezza (80) su paese e regione prima di normalizzarli; il messaggio non ripete un testo enorme.
-- 4. Senza paese, un testo che e il nome di un paese non deduce una regione omonima.
-- 5. Filtro dei caratteri invisibili della dichiarazione con escape e insieme completo.
--
-- Non tocca catalog.*, vini_normalizza, impronta, digest o regola di promozione.

-- [1] Completamento di una scheda utente incompleta ---------------------------------------------------------------
create or replace function private.catalogo_vino_utente_completa(p_wine uuid, p_paese text, p_regione text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_regione is null then
    return;
  end if;
  update public.wines w
     set paese = coalesce(w.paese, p_paese),
         regione = p_regione
   where w.id = p_wine
     and w.provenienza = 'utente'
     and w.regione is null
     and (w.paese is null or w.paese = p_paese);
end;
$$;

comment on function private.catalogo_vino_utente_completa(uuid, text, text) is
  'Helper interno: riempie la regione (e il paese) di una scheda utente che ne e priva, con valori gia risolti da '
  'geografia_risolvi. Mai una sovrascrittura, mai una scheda staff o canonica. Non e una RPC client.';

revoke execute on function private.catalogo_vino_utente_completa(uuid, text, text) from public, anon, authenticated;

-- [3][4] Risoluzione geografica -----------------------------------------------------------------------------------
create or replace function private.geografia_risolvi(
  p_paese text,
  p_regione text,
  p_ammetti_sconosciuta boolean default false
)
returns table (paese text, regione text)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_paese text;
  v_chiave text := public.vini_normalizza(p_regione);
  v_n integer;
  v_paese_regione text;
  v_nome text;
begin
  -- Tetto di lunghezza prima di qualunque normalizzazione: un testo enorme non costa CPU e il messaggio
  -- d'errore non lo ripete.
  if char_length(coalesce(p_paese, '')) > 80 or char_length(coalesce(p_regione, '')) > 80 then
    raise exception 'Il testo di Paese o Regione supera la lunghezza consentita.' using errcode = 'P0001';
  end if;

  if coalesce(btrim(p_paese), '') <> '' then
    v_paese := private.geografia_paese(p_paese);
    if v_paese is null then
      raise exception 'Paese non riconosciuto: %. Scegli uno dei paesi disponibili.', btrim(p_paese)
        using errcode = 'P0001';
    end if;
  end if;

  if v_chiave = '' then
    if not p_ammetti_sconosciuta then
      raise exception 'La regione è obbligatoria.' using errcode = 'P0001';
    end if;
    -- Regione non indicata: si conserva il paese eventualmente noto, mai un
    -- territorio inventato.
    return query select v_paese, null::text;
    return;
  end if;

  -- Senza paese, un testo che e il nome (o un alias) di un paese non e una regione: «Moldova» o «Macedonia» non
  -- deducono il paese di una regione omonima.
  if v_paese is null and private.geografia_paese(p_regione) is not null then
    raise exception 'La regione «%» coincide con il nome di un paese: indica il Paese.', btrim(p_regione)
      using errcode = 'P0001';
  end if;

  select count(*), min(m.paese), min(m.nome)
  into v_n, v_paese_regione, v_nome
  from (
    select r.paese, r.nome
    from public.wine_regions r
    where (v_paese is null or r.paese = v_paese)
      and public.vini_normalizza(r.nome) = v_chiave
    union
    select a.paese, a.nome
    from public.wine_region_aliases a
    where (v_paese is null or a.paese = v_paese)
      and a.alias_key = v_chiave
  ) m;

  if v_n = 0 then
    raise exception 'Regione non riconosciuta: %. Scegli una delle regioni disponibili.', btrim(p_regione)
      using errcode = 'P0001';
  elsif v_n > 1 then
    raise exception 'La regione «%» esiste in più paesi: indica il Paese.', btrim(p_regione)
      using errcode = 'P0001';
  end if;

  return query select v_paese_regione, v_nome;
end;
$$;

-- [1] Riuso della scheda con completamento ----------------------------------------------------------------------
create or replace function private.catalogo_risolvi_vino_utente(
  p_produttore text,
  p_nome text,
  p_annata integer,
  p_regione text,
  p_tipo text,
  p_paese text default null,
  p_ammetti_sconosciuta boolean default false
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid      uuid := auth.uid();
  v_wine     uuid;
  v_base     text;
  v_slug     text;
  v_n        integer := 1;
  v_paese    text;
  v_regione  text;
begin
  if v_uid is null then
    raise exception 'Devi accedere per aggiungere una bottiglia.' using errcode = '42501';
  end if;
  if coalesce(trim(p_produttore), '') = '' then
    raise exception 'Il produttore è obbligatorio.' using errcode = 'P0001';
  end if;
  if coalesce(trim(p_nome), '') = '' then
    raise exception 'Il nome del vino è obbligatorio.' using errcode = 'P0001';
  end if;
  if p_annata is null or p_annata < 1800 or p_annata > 2100 then
    raise exception 'L''annata deve essere compresa fra 1800 e 2100.' using errcode = 'P0001';
  end if;
  if p_tipo is null or p_tipo not in ('Rosso', 'Bianco', 'Bollicine', 'Rosato', 'Dolce') then
    raise exception 'Tipologia non valida.' using errcode = 'P0001';
  end if;

  -- Il cancello geografico: prima di qualunque scrittura, quindi quando fallisce
  -- non e ancora nato niente.
  select g.paese, g.regione into v_paese, v_regione
  from private.geografia_risolvi(p_paese, p_regione, p_ammetti_sconosciuta) g;

  select w.id into v_wine
  from public.wines w
  where w.produttore = trim(p_produttore)
    and w.nome = trim(p_nome)
    and w.annata = p_annata::smallint;

  if v_wine is not null then
    perform private.catalogo_vino_utente_completa(v_wine, v_paese, v_regione);
    return v_wine;
  end if;

  v_base := public.slugifica(
    trim(p_produttore) || ' ' || trim(p_nome) || ' ' || p_annata::text
  );

  loop
    v_slug := case when v_n = 1 then v_base else v_base || '-' || v_n end;
    begin
      insert into public.wines (
        slug, produttore, nome, annata, paese, regione, tipo, provenienza, creato_da
      )
      values (
        v_slug, trim(p_produttore), trim(p_nome), p_annata::smallint,
        v_paese, v_regione, p_tipo, 'utente', v_uid
      )
      on conflict (produttore, nome, annata) do nothing
      returning id into v_wine;
    exception when unique_violation then
      v_wine := null;
    end;

    if v_wine is not null then
      return v_wine;
    end if;

    select w.id into v_wine
    from public.wines w
    where w.produttore = trim(p_produttore)
      and w.nome = trim(p_nome)
      and w.annata = p_annata::smallint;

    if v_wine is not null then
      perform private.catalogo_vino_utente_completa(v_wine, v_paese, v_regione);
      return v_wine;
    end if;

    v_n := v_n + 1;
    if v_n > 100 then
      raise exception 'Non è stato possibile assegnare un identificatore al vino. Riprova.'
        using errcode = 'P0001';
    end if;
  end loop;
end;
$$;

-- [5] Nucleo dei lotti: filtro dei caratteri invisibili --------------------------------------------------------------
create or replace function private.inventario_lotto_crea(
  p_owner uuid,
  p_inventario public.inventario_classe,
  p_partner uuid,
  p_produttore text,
  p_nome text,
  p_annata integer,
  p_regione text,
  p_tipo text,
  p_formato text,
  p_quantita integer,
  p_visibilita public.bottle_unit_visibilita,
  p_immagini text[],
  p_acquisition_cost_cents integer,
  p_acquired_at timestamptz,
  p_idempotency_key text,
  p_paese text default null,
  p_regione_dichiarata text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_lotto private.cellar_lotti%rowtype;
  v_impronta text;
  v_wine uuid;
  v_immagine text;
  v_fonte public.bottle_acquisition_fonte;
  v_unita uuid[];
  v_immagini text[] := coalesce(p_immagini, '{}'::text[]);
  v_formato text := btrim(coalesce(p_formato, ''));
  -- Come la chiama l'utente, quando non sa o non trova la regione nell'elenco.
  -- Resta una dichiarazione personale e privata: non e un territorio.
  v_dich text := nullif(btrim(coalesce(p_regione_dichiarata, ''), E' \t\r\n'), '');
begin
  if length(coalesce(p_idempotency_key, '')) not between 8 and 128
     or p_idempotency_key !~ '^[A-Za-z0-9._:-]+$' then
    raise exception 'Richiesta non valida: ripeti l''operazione.'
      using errcode = '22023', hint = 'chiave_idempotenza_non_valida';
  end if;
  if p_quantita is null or p_quantita < 1 or p_quantita > 120 then
    raise exception 'Puoi aggiungere da 1 a 120 bottiglie per volta.'
      using errcode = 'P0001', hint = 'quantita_non_valida';
  end if;
  if not private.formato_valido(v_formato) then
    raise exception 'Formato non valido.' using errcode = 'P0001', hint = 'formato_non_valido';
  end if;
  if p_visibilita not in ('privata', 'cantina_pubblica') then
    raise exception 'Visibilità della bottiglia non valida.' using errcode = 'P0001';
  end if;
  if p_inventario = 'commerciale' and p_visibilita <> 'privata' then
    raise exception 'Un prodotto commerciale non entra nella Cantina pubblica.'
      using errcode = 'P0001';
  end if;
  if array_position(v_immagini, null) is not null
     or (cardinality(v_immagini) > 0 and array_ndims(v_immagini) <> 1) then
    raise exception 'Elenco di fotografie non valido.' using errcode = 'P0001';
  end if;
  if cardinality(v_immagini) > 6 then
    raise exception 'Massimo 6 fotografie per bottiglia.' using errcode = 'P0001';
  end if;
  if v_dich is not null then
    if char_length(v_dich) > 80 then
      raise exception 'Il testo della regione supera la lunghezza consentita.' using errcode = 'P0001';
    end if;
    -- Controlli, spazi e caratteri invisibili o di direzione (zero-width, bidi, separatori di riga, BOM, trattino
    -- morbido), scritti come escape: un editor non puo cancellarli in silenzio.
    if v_dich ~ '[[:cntrl:]\u0080-\u009F\u00AD\u061C\u200B-\u200F\u2028-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]' then
      raise exception 'Il testo contiene caratteri non ammessi.' using errcode = 'P0001';
    end if;
  end if;

  -- L'impronta copre ogni dato che decide che cosa nasce. Testi normalizzati
  -- come li normalizza il catalogo, per non distinguere due tentativi che
  -- creerebbero la stessa cosa. Paese e dichiarazione entrano SOLO quando ci
  -- sono: un tentativo senza di essi conserva l'impronta di prima.
  v_impronta := md5((jsonb_build_array(
    p_inventario, p_partner, btrim(coalesce(p_produttore, '')),
    btrim(coalesce(p_nome, '')), p_annata, btrim(coalesce(p_regione, '')),
    p_tipo, v_formato, p_quantita, p_visibilita, v_immagini,
    p_acquisition_cost_cents, extract(epoch from p_acquired_at)
  ) || case
         when nullif(btrim(coalesce(p_paese, '')), '') is not null or v_dich is not null
           then jsonb_build_array(nullif(btrim(coalesce(p_paese, '')), ''), v_dich)
         else '[]'::jsonb
       end)::text);

  -- Replay prima di ogni altra cosa: un nuovo tentativo non consuma il limite
  -- di frequenza e non rifa' controlli il cui esito e gia stato scritto.
  select * into v_lotto from private.cellar_lotti
  where owner_id = p_owner and idempotency_key = p_idempotency_key;
  if found then
    if v_lotto.impronta <> v_impronta then
      raise exception 'Questa operazione è già stata registrata con dati diversi.'
        using errcode = 'P0001', hint = 'chiave_idempotenza_riusata';
    end if;
    select array_agg(bu.id order by bu.created_at, bu.id) into v_unita
    from public.bottle_units bu where bu.lotto_id = v_lotto.id;
    return jsonb_build_object(
      'lottoId', v_lotto.id, 'wineId', v_lotto.wine_id, 'formato', v_lotto.formato,
      'quantita', v_lotto.quantita, 'bottleUnitIds', to_jsonb(coalesce(v_unita, '{}'::uuid[])),
      'replay', true
    );
  end if;

  perform private.rate_limit_consume('inventario:lotto', 'user:' || p_owner::text, 30, 60);

  foreach v_immagine in array v_immagini loop
    if v_immagine !~ ('^' || p_owner::text || '/[0-9a-f-]{36}\.(jpg|jpeg|png|webp|avif)$') then
      raise exception 'Fotografia non valida: %', v_immagine using errcode = 'P0001';
    end if;
    if not exists (
      select 1 from storage.objects o
      where o.bucket_id = 'cantina' and o.name = v_immagine
    ) then
      raise exception 'La fotografia non appartiene al bucket privato della Cantina.'
        using errcode = 'P0001';
    end if;
  end loop;

  if p_acquisition_cost_cents is not null then
    if p_acquisition_cost_cents < 0 then
      raise exception 'Il prezzo di acquisto non può essere negativo.' using errcode = 'P0001';
    end if;
    if p_acquisition_cost_cents > 100000000 then
      raise exception 'Il prezzo di acquisto indicato non è plausibile.' using errcode = 'P0001';
    end if;
  end if;
  if p_acquired_at is not null then
    if p_acquired_at > now() then
      raise exception 'La data di acquisto non può essere nel futuro.' using errcode = 'P0001';
    end if;
    if p_acquired_at < timestamptz '1900-01-01' then
      raise exception 'La data di acquisto indicata non è plausibile.' using errcode = 'P0001';
    end if;
  end if;

  v_fonte := case
    when p_acquisition_cost_cents is not null or p_acquired_at is not null
      then 'manuale'::public.bottle_acquisition_fonte
    else 'sconosciuta'::public.bottle_acquisition_fonte
  end;

  v_wine := private.catalogo_risolvi_vino_utente(
    p_produttore, p_nome, p_annata, p_regione, p_tipo, p_paese,
    p_inventario = 'personale'
  );

  -- La riga del lotto nasce prima delle unita. Due tentativi concorrenti con
  -- la stessa chiave si serializzano qui: il secondo attende il primo e, se
  -- il primo ha confermato, non inserisce nulla e rilegge.
  insert into private.cellar_lotti (
    owner_id, inventario, partner_id, wine_id, formato, quantita,
    idempotency_key, impronta
  ) values (
    p_owner, p_inventario, p_partner, v_wine, v_formato, p_quantita,
    p_idempotency_key, v_impronta
  )
  on conflict (owner_id, idempotency_key) do nothing
  returning * into v_lotto;

  if v_lotto.id is null then
    return private.inventario_lotto_crea(
      p_owner, p_inventario, p_partner, p_produttore, p_nome, p_annata,
      p_regione, p_tipo, p_formato, p_quantita, p_visibilita, p_immagini,
      p_acquisition_cost_cents, p_acquired_at, p_idempotency_key,
      p_paese, p_regione_dichiarata
    );
  end if;

  -- La dichiarazione personale si conserva solo se la scheda non ha una regione
  -- canonica, e senza sovrascrivere cio che il proprietario aveva gia scritto.
  if v_dich is not null and p_inventario = 'personale'
     and exists (select 1 from public.wines w where w.id = v_wine and w.regione is null) then
    insert into public.wine_personal_notes as n (owner_id, wine_id, regione_dichiarata)
    values (p_owner, v_wine, v_dich)
    on conflict (owner_id, wine_id) do update
      set regione_dichiarata = excluded.regione_dichiarata
      where n.regione_dichiarata = '';
  end if;

  with nuove as (
    insert into public.bottle_units (
      owner_id, wine_id, formato, stato, visibilita, immagini,
      acquired_at, acquisition_fonte, acquisition_cost_cents,
      lotto_id, inventario, partner_id
    )
    select
      p_owner, v_wine, v_formato, 'chiusa', p_visibilita, v_immagini,
      coalesce(p_acquired_at, now()), v_fonte, p_acquisition_cost_cents,
      v_lotto.id, p_inventario, p_partner
    from generate_series(1, p_quantita)
    returning id, created_at
  )
  select array_agg(n.id order by n.created_at, n.id) into v_unita from nuove n;

  return jsonb_build_object(
    'lottoId', v_lotto.id, 'wineId', v_wine, 'formato', v_formato,
    'quantita', p_quantita, 'bottleUnitIds', to_jsonb(v_unita),
    'replay', false
  );
end;
$$;

-- [2] Guardia sugli annunci --------------------------------------------------------------------------------------
create or replace function private.listing_geografia_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Un annuncio gia pubblicato sulla stessa bottiglia cambia solo stato (riserva, rilascio, ripristino): il requisito
  -- era gia stato verificato all'ingresso e non deve poter congelare un ordine pagato.
  if tg_op = 'UPDATE'
     and old.stato in ('in_revisione', 'attivo', 'riservato')
     and old.bottle_unit_id = new.bottle_unit_id then
    return new;
  end if;

  if exists (
    select 1
    from public.bottle_units bu
    join public.wines w on w.id = bu.wine_id
    where bu.id = new.bottle_unit_id
      and (w.regione is null or w.paese is null)
  ) then
    raise exception 'Per mettere in vendita questa bottiglia servono Paese e Regione dell''elenco.'
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;

create or replace function private.wines_geografia_non_annullabile()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (new.regione is null or new.paese is null)
     and (old.regione is not null and old.paese is not null)
     and exists (
       select 1
       from public.bottle_units bu
       join public.listings l on l.bottle_unit_id = bu.id
       where bu.wine_id = new.id
         and l.stato in ('in_revisione', 'attivo', 'riservato')
     ) then
    raise exception 'La scheda ha un annuncio in corso: Paese e Regione non si possono togliere.'
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;

revoke execute on function private.wines_geografia_non_annullabile() from public, anon, authenticated;

create trigger wines_geografia_non_annullabile
  before update of regione, paese on public.wines
  for each row
  execute function private.wines_geografia_non_annullabile();
