-- WI-EXECUTION-11 / Blocco A.2 — la provenienza dichiarata da un altro utente non altera la scheda condivisa.
--
-- IL DIFETTO (riprodotto dalla griglia 12zzza, casi 39-44, prima di questa migration).
-- Con la migration 20261212120000 chi porta un Paese e una Regione validi COMPLETAVA la scheda utente senza regione
-- di CHIUNQUE: un secondo utente cambiava, in silenzio, cio che il primo e tutti gli altri vedevano. E quando la
-- scheda aveva gia una regione diversa, la dichiarazione del secondo utente andava perduta senza traccia.
--
-- IL MODELLO (nessun sistema parallelo: note personali, proposte al catalogo e curatela esistono gia).
--   1. dato personale      public.wine_personal_notes (privato, RLS del proprietario) — qui la dichiarazione geografica
--   2. dichiarazione       paese_dichiarato + regione_dichiarata sulla nota: non verificata, mai pubblicata, mai
--                          sovrascritta da una dichiarazione successiva
--   3. informazione condivisa public.wines con provenienza 'utente': la dichiarazione di CHI HA CREATO la scheda,
--                          non verificata; solo il creatore puo completarla (NULL -> valore), nessun altro
--   4. canonica verificata public.wines staff / catalog.*: solo la curatela
--   5. proposta al curatore catalog.contributions (stesso consenso di sempre): ora porta anche il Paese
--   6. conflitto           una dichiarazione diversa dalla scheda condivisa: conservata, segnalata, non risolta
--
-- Un vino realmente omonimo (stesso produttore, nome e annata, territorio diverso) condivide la scheda finche un
-- curatore non la separa: l'identita e la tripletta, e questa migration non la cambia. La dichiarazione resta
-- evidente (nota personale + proposta con consenso), senza creare una scheda per ogni discrepanza.
--
-- Non tocca catalog.*, vini_normalizza, impronta, digest o regola di promozione. Additiva: la 20261212120000 non si tocca.

-- [1] La dichiarazione geografica personale ----------------------------------------------------------------------
alter table public.wine_personal_notes
  add column paese_dichiarato text references public.wine_countries (iso);

comment on column public.wine_personal_notes.paese_dichiarato is
  'Paese (ISO) dichiarato dal proprietario quando la scheda condivisa non lo conosce o ne riporta un altro. Dichiarazione '
  'personale e privata, mai verificata e mai sovrascritta da una dichiarazione successiva.';

-- [2] Solo il creatore completa la propria scheda -----------------------------------------------------------------
create or replace function private.catalogo_vino_utente_completa(p_wine uuid, p_paese text, p_regione text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_regione is null or auth.uid() is null then
    return;
  end if;
  update public.wines w
     set paese = coalesce(w.paese, p_paese),
         regione = p_regione
   where w.id = p_wine
     and w.provenienza = 'utente'
     and w.creato_da = auth.uid()
     and w.regione is null
     and (w.paese is null or w.paese = p_paese);
end;
$$;

comment on function private.catalogo_vino_utente_completa(uuid, text, text) is
  'Helper interno: il CREATORE di una scheda utente senza regione la completa (NULL -> valore) con valori gia risolti da '
  'geografia_risolvi. Mai una sovrascrittura, mai la scheda di un altro utente, mai una scheda staff o canonica. Non e una RPC client.';

revoke execute on function private.catalogo_vino_utente_completa(uuid, text, text) from public, anon, authenticated;

-- [3] Lo stato della dichiarazione rispetto alla scheda condivisa ---------------------------------------------------
--   nessuna       niente da dichiarare (nessun paese, o nessuna regione da confrontare)
--   coincide      la scheda riporta gia quello che l'utente dichiara
--   dichiarata    la scheda e incompleta e l'utente non e il creatore: la sua dichiarazione si conserva
--   in_conflitto  la scheda riporta un altro paese o un'altra regione: si conserva, non si risolve
create or replace function private.catalogo_geografia_stato(p_wine uuid, p_paese text, p_regione text)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_cp text;
  v_cr text;
begin
  if p_paese is null then
    return 'nessuna';
  end if;
  select w.paese, w.regione into v_cp, v_cr from public.wines w where w.id = p_wine;
  if not found then
    return 'nessuna';
  end if;
  return case
    when v_cp is not null and v_cp <> p_paese then 'in_conflitto'
    when v_cp is null then 'dichiarata'
    when p_regione is null then 'nessuna'
    when v_cr is null then 'dichiarata'
    when v_cr <> p_regione then 'in_conflitto'
    else 'coincide'
  end;
end;
$$;

revoke execute on function private.catalogo_geografia_stato(uuid, text, text) from public, anon, authenticated;

create or replace function private.catalogo_geografia_dichiara(p_wine uuid, p_paese text, p_regione text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_stato text;
begin
  if v_uid is null then
    return 'nessuna';
  end if;
  v_stato := private.catalogo_geografia_stato(p_wine, p_paese, p_regione);
  if v_stato in ('dichiarata', 'in_conflitto') then
    -- La dichiarazione piu recente dello stesso proprietario sostituisce la precedente: e un suo dato privato, mai la scheda
    -- condivisa. Un testo libero scritto a mano nella nota, senza un Paese dichiarato, non si tocca.
    insert into public.wine_personal_notes as n (owner_id, wine_id, paese_dichiarato, regione_dichiarata)
    values (v_uid, p_wine, p_paese, coalesce(p_regione, ''))
    on conflict (owner_id, wine_id) do update
      set paese_dichiarato = case when n.regione_dichiarata = '' or n.paese_dichiarato is not null
                                  then excluded.paese_dichiarato else null end,
          regione_dichiarata = case when n.regione_dichiarata = '' or n.paese_dichiarato is not null
                                    then excluded.regione_dichiarata else n.regione_dichiarata end;
  end if;
  return v_stato;
end;
$$;

comment on function private.catalogo_geografia_dichiara(uuid, text, text) is
  'Helper interno della Cantina personale: conserva come nota privata la provenienza dichiarata dal chiamante quando la scheda '
  'condivisa e incompleta o ne riporta un altro territorio. Non modifica mai public.wines. Non e una RPC client.';

revoke execute on function private.catalogo_geografia_dichiara(uuid, text, text) from public, anon, authenticated;

-- [4] Il risolutore: riuso della scheda senza alterarla --------------------------------------------------------------
-- `p_ammetti_sconosciuta` e la modalita della Cantina personale (la stessa che accetta una regione non indicata): solo li
-- la dichiarazione si conserva come nota. Il percorso Partner non scrive note personali.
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

  select g.paese, g.regione into v_paese, v_regione
  from private.geografia_risolvi(p_paese, p_regione, p_ammetti_sconosciuta) g;

  select w.id into v_wine
  from public.wines w
  where w.produttore = trim(p_produttore)
    and w.nome = trim(p_nome)
    and w.annata = p_annata::smallint;

  if v_wine is not null then
    perform private.catalogo_vino_utente_completa(v_wine, v_paese, v_regione);
    if p_ammetti_sconosciuta then
      perform private.catalogo_geografia_dichiara(v_wine, v_paese, v_regione);
    end if;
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
      if p_ammetti_sconosciuta then
        perform private.catalogo_geografia_dichiara(v_wine, v_paese, v_regione);
      end if;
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

-- [5] La porta pubblica: lo stato nell'esito e il Paese nella proposta -----------------------------------------------
create or replace function public.cellar_bottiglie_aggiungi(
  p_produttore text,
  p_nome text,
  p_annata integer,
  p_regione text,
  p_tipo text,
  p_formato text,
  p_quantita integer,
  p_idempotency_key text,
  p_visibilita public.bottle_unit_visibilita default 'privata',
  p_immagini text[] default '{}'::text[],
  p_acquisition_cost_cents integer default null,
  p_acquired_at timestamptz default null,
  p_catalogo_consenso text default null,
  p_catalogo_lwin7 text default null,
  p_paese text default null,
  p_regione_dichiarata text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_esito jsonb;
  v_replay boolean;
  v_paese text;
  v_regione text;
  v_stato text;
  -- Alla proposta di catalogo la regione arriva come testo da rivedere: quella canonica se c'e, altrimenti come la chiama
  -- l'utente. Nessuna approvazione automatica: resta una proposta dichiarata e non verificata per il curatore.
  v_regione_proposta text := coalesce(
    nullif(btrim(coalesce(p_regione, '')), ''),
    nullif(btrim(coalesce(p_regione_dichiarata, '')), '')
  );
begin
  if v_uid is null then
    raise exception 'Devi accedere per aggiungere una bottiglia.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.profiles p where p.id = v_uid) then
    raise exception 'Il tuo profilo non è ancora completo.' using errcode = 'P0001';
  end if;

  v_esito := private.inventario_lotto_crea(
    v_uid, 'personale', null, p_produttore, p_nome, p_annata, p_regione, p_tipo,
    p_formato, p_quantita, p_visibilita, p_immagini, p_acquisition_cost_cents,
    p_acquired_at, p_idempotency_key, p_paese, p_regione_dichiarata
  );
  v_replay := coalesce((v_esito ->> 'replay')::boolean, false);

  -- La provenienza che l'utente ha dichiarato, gia validata dal nucleo: confrontata con la scheda condivisa dice se la sua
  -- dichiarazione e stata conservata (scheda incompleta) o e in conflitto. Solo alla creazione.
  if not v_replay then
    select g.paese, g.regione into v_paese, v_regione
    from private.geografia_risolvi(p_paese, p_regione, true) g;
    v_stato := private.catalogo_geografia_stato((v_esito ->> 'wineId')::uuid, v_paese, v_regione);
    if v_stato in ('dichiarata', 'in_conflitto') then
      v_esito := v_esito || jsonb_build_object('geografia', jsonb_build_object('stato', v_stato));
    end if;
  end if;

  -- solo alla CREAZIONE: un nuovo tentativo con la stessa chiave non registra e non consuma nulla
  if p_catalogo_consenso is not null and not v_replay then
    v_esito := v_esito || jsonb_build_object('catalogo', catalog.contribution_consent(v_uid,
      case when p_catalogo_consenso in ('manuale', 'ocr') then p_catalogo_consenso end,
      catalog.contribution_data_from_bottle(p_produttore, p_nome, p_annata, v_regione_proposta, p_tipo, p_formato)
        -- il Paese dichiarato (nome canonico) accompagna la regione: dichiarato dall'utente, non verificato
        || coalesce((select jsonb_build_object('paese', c.nome) from public.wine_countries c where c.iso = v_paese),
                    '{}'::jsonb)
        -- un codice malformato o di un altro vino si ignora: la bottiglia e il consenso restano quelli di sempre
        || case when p_catalogo_lwin7 ~ '^[0-9]{7}$' and exists (
                  select 1 from catalog.wines w
                    join catalog.producers p0 on p0.id = w.producer_id
                    join catalog.producers p on p.id = case when p0.status = 'merged' then catalog.producer_final(p0.id) else p0.id end
                   where w.lwin7 = p_catalogo_lwin7 and w.status = 'active'
                     and public.vini_normalizza(p.name || ' ' || w.name)
                         = public.vini_normalizza(coalesce(p_produttore, '') || ' ' || coalesce(p_nome, '')))
                then jsonb_build_object('lwin7', p_catalogo_lwin7)
                else '{}'::jsonb end,
      (v_esito ->> 'wineId')::uuid, 'lotto:' || (v_esito ->> 'lottoId')));
  end if;
  return v_esito;
end;
$$;

-- [6] Flusso Partner: Paese -> Regione con le stesse regole -----------------------------------------------------------
-- Un parametro facoltativo in coda (`p_paese`): il client gia distribuito, che non lo manda, continua a funzionare e una
-- regione con nome unico deriva il paese come prima. Si elimina la vecchia firma e se ne crea UNA (altrimenti PGRST203).
-- L'inventario commerciale, il lock sul Partner, le autorizzazioni e la regione obbligatoria restano quelli di prima:
-- `inventario_lotto_crea` con inventario 'commerciale' non ammette la regione sconosciuta.
drop function public.scorte_partner_aggiungi(
  text, text, integer, text, text, text, integer, text, text[], text);

create function public.scorte_partner_aggiungi(
  p_produttore text,
  p_nome text,
  p_annata integer,
  p_regione text,
  p_tipo text,
  p_formato text,
  p_quantita integer,
  p_idempotency_key text,
  p_immagini text[] default '{}'::text[],
  p_catalogo_consenso text default null,
  p_paese text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_p private.partners%rowtype;
  v_esito jsonb;
  v_paese text;
  v_regione text;
  v_stato text;
begin
  if v_uid is null then
    raise exception 'Serve una sessione.' using errcode = '42501';
  end if;
  if private.utente_stato_di(v_uid) <> 'attivo'::public.utente_stato then
    raise exception 'Account non abilitato.' using errcode = '42501', hint = 'utente_non_attivo';
  end if;

  -- Lock condiviso: una sospensione concorrente attende la fine di questa
  -- aggiunta, e un'aggiunta concorrente a una sospensione vede lo stato nuovo.
  select * into v_p from private.partners
  where titolare_id = v_uid and stato <> 'revocato'::public.partner_stato
  for share;

  if v_p.id is null then
    raise exception 'Nessun Partner aperto.' using errcode = 'P0001', hint = 'partner_non_trovato';
  end if;
  -- Solo un Partner approvato e attivo prepara il catalogo.
  if v_p.stato <> 'attivo'::public.partner_stato then
    raise exception 'Le scorte si aggiungono solo con un Partner attivo.'
      using errcode = 'P0001', hint = 'partner_non_attivo';
  end if;

  v_esito := private.inventario_lotto_crea(
    v_uid, 'commerciale', v_p.id, p_produttore, p_nome, p_annata, p_regione,
    p_tipo, p_formato, p_quantita, 'privata', p_immagini, null, null,
    p_idempotency_key, p_paese, null
  );

  if not coalesce((v_esito ->> 'replay')::boolean, false) then
    -- La provenienza validata dal nucleo, confrontata con la scheda condivisa: se la scheda ne riporta un'altra il
    -- Partner lo sa subito (la scheda non cambia, come per la Cantina). La sua indicazione resta come nota privata del
    -- Partner (stessa regola della Cantina): senza, andrebbe persa senza traccia.
    select g.paese, g.regione into v_paese, v_regione
    from private.geografia_risolvi(p_paese, p_regione, false) g;
    v_stato := private.catalogo_geografia_dichiara((v_esito ->> 'wineId')::uuid, v_paese, v_regione);
    if v_stato in ('dichiarata', 'in_conflitto') then
      v_esito := v_esito || jsonb_build_object('geografia', jsonb_build_object('stato', v_stato));
    end if;
  end if;

  -- percorso partner AUTORIZZATO: solo un Partner attivo arriva qui, e l'origine la decide il server
  if p_catalogo_consenso is not null and not coalesce((v_esito ->> 'replay')::boolean, false) then
    v_esito := v_esito || jsonb_build_object('catalogo', catalog.contribution_consent(v_uid,
      case when p_catalogo_consenso = 'partner' then 'partner' end,
      catalog.contribution_data_from_bottle(p_produttore, p_nome, p_annata, p_regione, p_tipo, p_formato)
        || coalesce((select jsonb_build_object('paese', c.nome) from public.wine_countries c where c.iso = v_paese),
                    '{}'::jsonb),
      (v_esito ->> 'wineId')::uuid, 'lotto:' || (v_esito ->> 'lottoId')));
  end if;
  return v_esito;
end;
$$;

comment on function public.scorte_partner_aggiungi(
  text, text, integer, text, text, text, integer, text, text[], text, text
) is
  'Aggiunge da 1 a 120 unita identiche all''inventario commerciale del Partner attivo del chiamante. Paese e Regione '
  'seguono la stessa risoluzione della Cantina; la regione resta obbligatoria. Se la scheda condivisa riporta un altro '
  'territorio l''esito lo segnala (geografia.stato) e la scheda non cambia.';

revoke all on function public.scorte_partner_aggiungi(
  text, text, integer, text, text, text, integer, text, text[], text, text) from public, anon, authenticated, service_role;
grant execute on function public.scorte_partner_aggiungi(
  text, text, integer, text, text, text, integer, text, text[], text, text) to authenticated;

-- [7] Completare la provenienza di una bottiglia gia in Cantina, prima di venderla ---------------------------------------
-- Una bottiglia della Cantina personale puo non avere Paese e Regione (e un percorso ammesso), ma per metterla in vendita
-- servono: la guardia del database resta (listings_geografia_guard) e il wizard lo dice prima. Questa porta e il modo di
-- completare il dato SENZA aggiungere un'altra bottiglia, con la stessa distinzione fra dato personale e dato condiviso:
--   * il CREATORE della scheda utente la completa (NULL -> valore, mai una sovrascrittura): stato 'coincide';
--   * chiunque altro possieda una bottiglia di quel vino conserva la propria indicazione come nota personale e la scheda
--     condivisa non cambia: stato 'dichiarata' o 'in_conflitto'. Per vendere resta la curatela (o il creatore).
create or replace function public.cellar_vino_provenienza_completa(
  p_wine_slug text,
  p_paese text,
  p_regione text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_wine uuid;
  v_paese text;
  v_regione text;
begin
  if v_uid is null then
    raise exception 'Devi accedere.' using errcode = '42501';
  end if;
  if private.utente_stato_di(v_uid) <> 'attivo'::public.utente_stato then
    raise exception 'Il tuo account non può modificare la provenienza.' using errcode = '42501';
  end if;
  select w.id into v_wine from public.wines w where w.slug = p_wine_slug;
  if v_wine is null or not exists (
    select 1 from public.bottle_units bu
    where bu.owner_id = v_uid and bu.wine_id = v_wine and bu.deleted_at is null
  ) then
    raise exception 'Questo vino non è nella tua Cantina.' using errcode = 'P0001';
  end if;

  perform private.rate_limit_consume('cellar:provenienza', 'user:' || v_uid::text, 20, 60);

  -- Qui servono entrambi: e la provenienza che permette di vendere. Un valore non dell'elenco e un errore leggibile.
  select g.paese, g.regione into v_paese, v_regione
  from private.geografia_risolvi(p_paese, p_regione, false) g;

  perform private.catalogo_vino_utente_completa(v_wine, v_paese, v_regione);
  return jsonb_build_object('stato', private.catalogo_geografia_dichiara(v_wine, v_paese, v_regione));
end;
$$;

comment on function public.cellar_vino_provenienza_completa(text, text, text) is
  'Completa Paese e Regione di un vino della Cantina del chiamante: la scheda condivisa solo se il chiamante e il creatore '
  '(NULL -> valore), altrimenti la scheda non cambia e l''indicazione resta una nota personale. Mai una sovrascrittura.';

revoke all on function public.cellar_vino_provenienza_completa(text, text, text) from public, anon, authenticated, service_role;
grant execute on function public.cellar_vino_provenienza_completa(text, text, text) to authenticated;

-- [8] La nota personale e il Paese dichiarato restano coerenti --------------------------------------------------------
-- `cellar_nota_vino_salva` (20261120120000, congelata) non conosceva `paese_dichiarato`: cambiando a mano la regione dichiarata
-- il vecchio Paese restava attaccato a un testo diverso. Ora, se la regione dichiarata cambia, il Paese dichiarato si azzera.
-- Il resto del corpo e identico alla versione precedente; i privilegi (authenticated) restano quelli gia concessi.
create or replace function public.cellar_nota_vino_salva(
  p_wine_slug text,
  p_abbinamenti text[],
  p_temperatura smallint,
  p_decantazione smallint,
  p_calice text,
  p_annata smallint,
  p_non_millesimato boolean,
  p_denominazione text,
  p_regione text,
  p_osservazioni text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_wine uuid;
  v_abb text[] := '{}';
  v_voce text;
  v_chiavi text[] := '{}';
  v_calice text := btrim(coalesce(p_calice, ''), E' \t\r\n');
  v_den text := btrim(coalesce(p_denominazione, ''), E' \t\r\n');
  v_reg text := btrim(coalesce(p_regione, ''), E' \t\r\n');
  v_oss text := btrim(coalesce(p_osservazioni, ''), E' \t\r\n');
  v_nv boolean := coalesce(p_non_millesimato, false);
begin
  if v_uid is null then
    raise exception 'Autenticazione richiesta.' using errcode = '42501';
  end if;

  select w.id into v_wine from public.wines w where w.slug = p_wine_slug;
  if v_wine is null then
    raise exception 'Vino non trovato.' using errcode = 'P0001';
  end if;

  -- Solo per i vini che si possiedono: niente annotazioni su vini altrui e
  -- nessun modo di verificare dall'esterno se un vino esiste in una Cantina.
  if not exists (
    select 1 from public.bottle_units bu
    where bu.owner_id = v_uid and bu.wine_id = v_wine and bu.deleted_at is null
  ) then
    raise exception 'Puoi annotare solo i vini presenti nella tua Cantina.' using errcode = 'P0001';
  end if;

  -- Abbinamenti: spazi compattati, vuoti scartati, duplicati (senza distinguere
  -- le maiuscole) scartati, ordine d'ingresso mantenuto.
  foreach v_voce in array coalesce(p_abbinamenti, '{}') loop
    v_voce := btrim(regexp_replace(coalesce(v_voce, ''), '\s+', ' ', 'g'));
    if v_voce = '' then continue; end if;
    if v_voce ~ '[[:cntrl:]\u0080-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069]' then
      raise exception 'Un abbinamento contiene caratteri non ammessi.' using errcode = 'P0001';
    end if;
    if char_length(v_voce) < 2 or char_length(v_voce) > 60 then
      raise exception 'Ogni abbinamento deve avere da 2 a 60 caratteri.' using errcode = 'P0001';
    end if;
    if lower(v_voce) = any (v_chiavi) then continue; end if;
    v_chiavi := v_chiavi || lower(v_voce);
    v_abb := v_abb || v_voce;
  end loop;
  if cardinality(v_abb) > 8 then
    raise exception 'Indica al massimo 8 abbinamenti.' using errcode = 'P0001';
  end if;

  if v_calice ~ '[[:cntrl:]\u0080-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069]' or v_den ~ '[[:cntrl:]\u0080-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069]' or v_reg ~ '[[:cntrl:]\u0080-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069]' then
    raise exception 'Il testo contiene caratteri non ammessi.' using errcode = 'P0001';
  end if;
  -- Le osservazioni ammettono a capo e tab, non gli altri caratteri di controllo.
  if v_oss ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\u0080-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069]' then
    raise exception 'Il testo contiene caratteri non ammessi.' using errcode = 'P0001';
  end if;
  if char_length(v_calice) > 40 or char_length(v_den) > 120
     or char_length(v_reg) > 80 or char_length(v_oss) > 1000 then
    raise exception 'Un testo supera la lunghezza consentita.' using errcode = 'P0001';
  end if;
  if p_temperatura is not null and p_temperatura not between 0 and 25 then
    raise exception 'La temperatura deve essere compresa fra 0 e 25 gradi.' using errcode = 'P0001';
  end if;
  if p_decantazione is not null and p_decantazione not between 0 and 600 then
    raise exception 'La decantazione deve essere compresa fra 0 e 600 minuti.' using errcode = 'P0001';
  end if;
  if p_annata is not null and p_annata not between 1800 and 2100 then
    raise exception 'L''annata deve essere compresa fra 1800 e 2100.' using errcode = 'P0001';
  end if;
  if v_nv and p_annata is not null then
    raise exception 'Scegli: o indichi un''annata o dichiari il vino non millesimato.' using errcode = 'P0001';
  end if;

  -- Nessun contenuto: la nota non esiste.
  if cardinality(v_abb) = 0 and p_temperatura is null and p_decantazione is null
     and v_calice = '' and p_annata is null and not v_nv
     and v_den = '' and v_reg = '' and v_oss = '' then
    delete from public.wine_personal_notes where owner_id = v_uid and wine_id = v_wine;
    return;
  end if;

  insert into public.wine_personal_notes as n (
    owner_id, wine_id, abbinamenti, temperatura_servizio_c, decantazione_minuti,
    calice, annata_dichiarata, non_millesimato, denominazione_dichiarata,
    regione_dichiarata, osservazioni
  ) values (
    v_uid, v_wine, v_abb, p_temperatura, p_decantazione,
    v_calice, p_annata, v_nv, v_den, v_reg, v_oss
  )
  on conflict (owner_id, wine_id) do update set
    abbinamenti = excluded.abbinamenti,
    temperatura_servizio_c = excluded.temperatura_servizio_c,
    decantazione_minuti = excluded.decantazione_minuti,
    calice = excluded.calice,
    annata_dichiarata = excluded.annata_dichiarata,
    non_millesimato = excluded.non_millesimato,
    denominazione_dichiarata = excluded.denominazione_dichiarata,
    paese_dichiarato = case when excluded.regione_dichiarata = n.regione_dichiarata then n.paese_dichiarato else null end,
    regione_dichiarata = excluded.regione_dichiarata,
    osservazioni = excluded.osservazioni;
end;
$$;
