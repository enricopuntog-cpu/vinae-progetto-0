-- WI-EXECUTION-09 — Geografia internazionale e bottiglia sconosciuta.
--
-- Migrazione additiva. Nessun file gia distribuito viene modificato: le funzioni
-- storiche che cambiano comportamento vengono sostituite qui, con una firma nuova
-- quando serve un parametro (la vecchia firma si elimina, per non lasciare due
-- omonimi che PostgREST non saprebbe scegliere: PGRST203).
--
-- IL DIFETTO CHE CHIUDE (riprodotto in WI-EXECUTION-08 e riverificato sul
-- progetto reale prima di scrivere questo file). `public.wine_regions` conteneva
-- 17 voci — le sedici regioni italiane piu Champagne — e `public.wines.regione` e
-- `NOT NULL` con una chiave esterna verso quella tabella. Un Bordeaux, un Mosel,
-- un Rioja non si potevano inserire in Cantina, e un vino di cui l'utente non
-- conosce la regione non si poteva conservare affatto: il wizard si fermava.
--
-- COSA FA, IN ORDINE:
--   [1] crea i paesi (`wine_countries`, identita = codice ISO 3166-1 alpha-2);
--   [2] estende `wine_regions` con il paese: una regione e identificata da
--       (paese, nome), non dal solo nome, cosi due territori omonimi di paesi
--       diversi possono coesistere;
--   [3] popola paesi, regioni e alias con i territori LWIN (CC BY 4.0, Liv-ex) di
--       livello paese e regione, letti in sola lettura dai 101 paesi e 370
--       regioni gia importati;
--   [4] aggiunge `wines.paese` con la chiave esterna composita (paese, regione) e
--       rende `wines.regione` annullabile: NULL significa «non indicata», non un
--       falso territorio;
--   [5] insegna alla risoluzione autorevole (`private.geografia_risolvi`) a
--       ricondurre testo libero a (paese, regione) in modo deterministico;
--   [6] propaga il paese lungo l'unico percorso che crea schede vino utente;
--   [7] vieta di pubblicare un annuncio su un vino senza paese e regione.
--
-- COSA NON FA. Non importa nuovi dati LWIN, non tocca `catalog.*`, non scrive
-- niente nel catalogo canonico, non cambia fingerprint, digest ne regola di
-- promozione, non apre la tassonomia in scrittura a nessun ruolo client. I
-- territori LWIN di livello zona, denominazione e sottoregione restano dove sono:
-- compatibili con questa struttura, nessun campo obbligatorio in piu.

-- ---------------------------------------------------------------------------
-- [1] Paesi
-- ---------------------------------------------------------------------------
-- L'identita e il codice ISO, non la traduzione mostrata: l'interfaccia italiana
-- puo cambiare un nome senza spezzare nessuna scheda.

create table public.wine_countries (
  iso text primary key check (iso ~ '^[A-Z]{2}$'),
  nome text not null check (length(btrim(nome)) > 0 and nome = btrim(nome)),
  ordine smallint not null default 1000 check (ordine >= 0),
  created_at timestamptz not null default now()
);

create unique index wine_countries_nome_key
  on public.wine_countries (public.vini_normalizza(nome));

comment on table public.wine_countries is
  'Paesi di provenienza del vino. Identita = ISO 3166-1 alpha-2; `nome` e il '
  'nome mostrato in italiano. Seed dai paesi LWIN (Liv-ex, CC BY 4.0). Cresce '
  'per INSERT con una migrazione, mai da un client.';

-- Gli alias dicono come una fonte o una persona scrive lo stesso paese. Non
-- sostituiscono il nome: lo affiancano. La chiave e calcolata dal database con lo
-- stesso normalizzatore della ricerca, quindi `Italy`, `italy ` e `ITALY`
-- coincidono e due paesi non possono rivendicare lo stesso alias.
create table public.wine_country_aliases (
  alias_key text generated always as (public.vini_normalizza(alias)) stored primary key,
  iso text not null references public.wine_countries (iso)
    on update cascade on delete cascade,
  alias text not null check (length(btrim(alias)) > 0),
  fonte text not null check (fonte in ('LWIN', 'documentato')),
  check (public.vini_normalizza(alias) <> '')
);

comment on table public.wine_country_aliases is
  'Scritture alternative di un paese. `fonte` = LWIN (nome originale della fonte) '
  'oppure documentato (esonimo o variante verificabile). Nessuna traduzione '
  'automatica: un alias esiste solo se e elencato qui.';

revoke all on public.wine_countries, public.wine_country_aliases from anon, authenticated;
grant select on public.wine_countries, public.wine_country_aliases to anon, authenticated;
alter table public.wine_countries enable row level security;
alter table public.wine_country_aliases enable row level security;
create policy "wine_countries_select_public"
  on public.wine_countries for select to anon, authenticated using (true);
create policy "wine_country_aliases_select_public"
  on public.wine_country_aliases for select to anon, authenticated using (true);
-- Nessuna policy e nessun privilegio di scrittura: fail-closed su entrambi i livelli.

insert into public.wine_countries (iso, nome, ordine) values
  ('AL', 'Albania', 1000),
  ('AI', 'Anguilla', 1000),
  ('AG', 'Antigua e Barbuda', 1000),
  ('AR', 'Argentina', 1000),
  ('AM', 'Armenia', 1000),
  ('AU', 'Australia', 1000),
  ('AT', 'Austria', 1000),
  ('BS', 'Bahamas', 1000),
  ('BB', 'Barbados', 1000),
  ('BE', 'Belgio', 1000),
  ('BZ', 'Belize', 1000),
  ('BM', 'Bermuda', 1000),
  ('BT', 'Bhutan', 1000),
  ('BA', 'Bosnia ed Erzegovina', 1000),
  ('BR', 'Brasile', 1000),
  ('BG', 'Bulgaria', 1000),
  ('KH', 'Cambogia', 1000),
  ('CA', 'Canada', 1000),
  ('CL', 'Cile', 1000),
  ('CN', 'Cina', 1000),
  ('CO', 'Colombia', 1000),
  ('CR', 'Costa Rica', 1000),
  ('HR', 'Croazia', 1000),
  ('CU', 'Cuba', 1000),
  ('CW', 'Curaçao', 1000),
  ('CY', 'Cipro', 1000),
  ('CZ', 'Repubblica Ceca', 1000),
  ('DK', 'Danimarca', 1000),
  ('DO', 'Repubblica Dominicana', 1000),
  ('EC', 'Ecuador', 1000),
  ('SV', 'El Salvador', 1000),
  ('FJ', 'Figi', 1000),
  ('FI', 'Finlandia', 1000),
  ('FR', 'Francia', 1000),
  ('GE', 'Georgia', 1000),
  ('DE', 'Germania', 1000),
  ('GR', 'Grecia', 1000),
  ('GD', 'Grenada', 1000),
  ('GP', 'Guadalupa', 1000),
  ('GT', 'Guatemala', 1000),
  ('GG', 'Guernsey', 1000),
  ('GY', 'Guyana', 1000),
  ('HT', 'Haiti', 1000),
  ('HK', 'Hong Kong', 1000),
  ('HU', 'Ungheria', 1000),
  ('IS', 'Islanda', 1000),
  ('IN', 'India', 1000),
  ('ID', 'Indonesia', 1000),
  ('IE', 'Irlanda', 1000),
  ('IL', 'Israele', 1000),
  ('IT', 'Italia', 10),
  ('JM', 'Giamaica', 1000),
  ('JP', 'Giappone', 1000),
  ('KE', 'Kenya', 1000),
  ('LB', 'Libano', 1000),
  ('LU', 'Lussemburgo', 1000),
  ('MT', 'Malta', 1000),
  ('MQ', 'Martinica', 1000),
  ('MU', 'Mauritius', 1000),
  ('MX', 'Messico', 1000),
  ('MD', 'Moldavia', 1000),
  ('ME', 'Montenegro', 1000),
  ('MA', 'Marocco', 1000),
  ('NL', 'Paesi Bassi', 1000),
  ('NZ', 'Nuova Zelanda', 1000),
  ('NI', 'Nicaragua', 1000),
  ('NG', 'Nigeria', 1000),
  ('MK', 'Macedonia del Nord', 1000),
  ('NO', 'Norvegia', 1000),
  ('PA', 'Panama', 1000),
  ('PE', 'Perù', 1000),
  ('PH', 'Filippine', 1000),
  ('PL', 'Polonia', 1000),
  ('PT', 'Portogallo', 1000),
  ('PR', 'Porto Rico', 1000),
  ('KR', 'Corea del Sud', 1000),
  ('RE', 'Riunione', 1000),
  ('RO', 'Romania', 1000),
  ('RU', 'Russia', 1000),
  ('LC', 'Santa Lucia', 1000),
  ('RS', 'Serbia', 1000),
  ('SC', 'Seychelles', 1000),
  ('SG', 'Singapore', 1000),
  ('SK', 'Slovacchia', 1000),
  ('SI', 'Slovenia', 1000),
  ('ZA', 'Sudafrica', 1000),
  ('ES', 'Spagna', 1000),
  ('SE', 'Svezia', 1000),
  ('CH', 'Svizzera', 1000),
  ('SY', 'Siria', 1000),
  ('TW', 'Taiwan', 1000),
  ('TH', 'Thailandia', 1000),
  ('TT', 'Trinidad e Tobago', 1000),
  ('TN', 'Tunisia', 1000),
  ('TR', 'Turchia', 1000),
  ('UA', 'Ucraina', 1000),
  ('GB', 'Regno Unito', 1000),
  ('US', 'Stati Uniti', 1000),
  ('UY', 'Uruguay', 1000),
  ('VE', 'Venezuela', 1000),
  ('VN', 'Vietnam', 1000);

insert into public.wine_country_aliases (iso, alias, fonte) values
('AG', 'Antigua and Barbuda', 'LWIN'),
  ('AT', 'Osterreich', 'documentato'),
  ('BE', 'Belgium', 'LWIN'),
  ('BA', 'Bosnia and Herzegovina', 'LWIN'),
  ('BR', 'Brazil', 'LWIN'),
  ('KH', 'Cambodia', 'LWIN'),
  ('CL', 'Chile', 'LWIN'),
  ('CN', 'China', 'LWIN'),
  ('HR', 'Croatia', 'LWIN'),
  ('HR', 'Hrvatska', 'documentato'),
  ('CY', 'Cyprus', 'LWIN'),
  ('CZ', 'Czech Republic', 'LWIN'),
  ('CZ', 'Czechia', 'documentato'),
  ('CZ', 'Cechia', 'documentato'),
  ('DK', 'Denmark', 'LWIN'),
  ('DO', 'Dominican Republic', 'LWIN'),
  ('FJ', 'Fiji', 'LWIN'),
  ('FI', 'Finland', 'LWIN'),
  ('FR', 'France', 'LWIN'),
  ('GE', 'Sakartvelo', 'documentato'),
  ('DE', 'Germany', 'LWIN'),
  ('DE', 'Deutschland', 'documentato'),
  ('GR', 'Greece', 'LWIN'),
  ('GR', 'Hellas', 'documentato'),
  ('GP', 'Guadeloupe', 'LWIN'),
  ('HU', 'Hungary', 'LWIN'),
  ('HU', 'Magyarorszag', 'documentato'),
  ('IS', 'Iceland', 'LWIN'),
  ('IE', 'Ireland', 'LWIN'),
  ('IL', 'Israel', 'LWIN'),
  ('IT', 'Italy', 'LWIN'),
  ('JM', 'Jamaica', 'LWIN'),
  ('JP', 'Japan', 'LWIN'),
  ('LB', 'Lebanon', 'LWIN'),
  ('LU', 'Luxembourg', 'LWIN'),
  ('MQ', 'Martinique', 'LWIN'),
  ('MX', 'Mexico', 'LWIN'),
  ('MD', 'Moldova', 'LWIN'),
  ('MA', 'Morocco', 'LWIN'),
  ('NL', 'Netherlands', 'LWIN'),
  ('NL', 'Holland', 'documentato'),
  ('NL', 'Olanda', 'documentato'),
  ('NZ', 'New Zealand', 'LWIN'),
  ('MK', 'North Macedonia', 'LWIN'),
  ('MK', 'Macedonia', 'documentato'),
  ('NO', 'Norway', 'LWIN'),
  ('PH', 'Philippines', 'LWIN'),
  ('PL', 'Poland', 'LWIN'),
  ('PT', 'Portugal', 'LWIN'),
  ('PR', 'Puerto Rico', 'LWIN'),
  ('KR', 'Republic of Korea', 'LWIN'),
  ('KR', 'South Korea', 'documentato'),
  ('KR', 'Korea', 'documentato'),
  ('KR', 'Corea', 'documentato'),
  ('RE', 'Reunion', 'LWIN'),
  ('RE', 'La Reunion', 'documentato'),
  ('RU', 'Russian Federation', 'LWIN'),
  ('LC', 'Saint Lucia', 'LWIN'),
  ('SK', 'Slovakia', 'LWIN'),
  ('ZA', 'South Africa', 'LWIN'),
  ('ZA', 'Sud Africa', 'documentato'),
  ('ZA', 'RSA', 'documentato'),
  ('ES', 'Spain', 'LWIN'),
  ('ES', 'Espana', 'documentato'),
  ('SE', 'Sweden', 'LWIN'),
  ('CH', 'Switzerland', 'LWIN'),
  ('CH', 'Svizzera Italiana', 'documentato'),
  ('SY', 'Syria', 'LWIN'),
  ('TH', 'Thailand', 'LWIN'),
  ('TT', 'Trinidad and Tobago', 'LWIN'),
  ('TR', 'Turkey', 'LWIN'),
  ('UA', 'Ukraine', 'LWIN'),
  ('GB', 'United Kingdom', 'LWIN'),
  ('GB', 'UK', 'documentato'),
  ('GB', 'Great Britain', 'documentato'),
  ('GB', 'Gran Bretagna', 'documentato'),
  ('GB', 'Inghilterra', 'documentato'),
  ('US', 'United States', 'LWIN'),
  ('US', 'USA', 'documentato'),
  ('US', 'United States of America', 'documentato'),
  ('US', 'Stati Uniti d''America', 'documentato');

-- ---------------------------------------------------------------------------
-- [2] wine_regions: la regione appartiene a un paese
-- ---------------------------------------------------------------------------
-- La chiave primaria passa da `nome` a (paese, nome). Prima va tolta la chiave
-- esterna di `wines`, che dipende dalla vecchia chiave; viene sostituita al punto
-- [4] da una chiave composita validata.

alter table public.wines drop constraint wines_regione_fkey;

alter table public.wine_regions add column paese text;

-- Backfill deterministico: le 17 voci esistenti sono le sedici regioni italiane e
-- Champagne. Nessuna ha un paese diverso, e `Champagne` e francese.
update public.wine_regions
set paese = case when nome = 'Champagne' then 'FR' else 'IT' end;

do $$
begin
  if exists (select 1 from public.wine_regions where paese is null) then
    raise exception 'WI-EXECUTION-09: regione senza paese deterministico dopo il backfill.'
      using errcode = 'P0001';
  end if;
end;
$$;

alter table public.wine_regions alter column paese set not null;
alter table public.wine_regions drop constraint wine_regions_pkey;
drop index public.wine_regions_nome_lower_key;
alter table public.wine_regions add constraint wine_regions_pkey primary key (paese, nome);
alter table public.wine_regions
  add constraint wine_regions_paese_fkey foreign key (paese)
  references public.wine_countries (iso) on update cascade on delete restrict;
create unique index wine_regions_paese_nome_key
  on public.wine_regions (paese, public.vini_normalizza(nome));

comment on table public.wine_regions is
  'Tassonomia canonica delle regioni vinicole, per paese. Una regione e '
  'identificata da (paese, nome). `public.wines` la referenzia con una chiave '
  'esterna composita validata. Cresce per INSERT, mai da un client.';
comment on column public.wine_regions.paese is
  'Codice ISO del paese (public.wine_countries.iso). Rende distinguibili due '
  'regioni omonime di paesi diversi.';

create table public.wine_region_aliases (
  paese text not null,
  alias_key text generated always as (public.vini_normalizza(alias)) stored,
  nome text not null,
  alias text not null check (length(btrim(alias)) > 0),
  fonte text not null check (fonte in ('LWIN', 'documentato')),
  primary key (paese, alias_key),
  foreign key (paese, nome) references public.wine_regions (paese, nome)
    on update cascade on delete cascade,
  check (public.vini_normalizza(alias) <> '')
);

comment on table public.wine_region_aliases is
  'Scritture alternative di una regione, nel suo paese: `Piedmont` -> Piemonte, '
  '`Burgundy` e `Bourgogne` -> Borgogna, `Mosel` -> Mosella (DE). `fonte` = LWIN '
  '(nome originale della fonte, conservato) oppure documentato. L''alias vale '
  'solo dentro il proprio paese: `Mosella` e la Mosel in Germania e la Moselle in '
  'Francia.';

revoke all on public.wine_region_aliases from anon, authenticated;
grant select on public.wine_region_aliases to anon, authenticated;
alter table public.wine_region_aliases enable row level security;
create policy "wine_region_aliases_select_public"
  on public.wine_region_aliases for select to anon, authenticated using (true);

-- ---------------------------------------------------------------------------
-- [3] Seed: regioni e alias (da territori LWIN, CC BY 4.0)
-- ---------------------------------------------------------------------------
-- LWIN classifica come `region` anche denominazioni e zone (Gavi, Lugana,
-- Prosecco, Pays d'Oc...): non sono regioni vinicole selezionabili e restano
-- territori LWIN. Non si confondono regione amministrativa, regione vinicola e
-- denominazione. Duplicati della fonte (Burgundy/Bourgogne, Catalonia/Catalunya)
-- confluiscono in una sola regione, con i due nomi come alias. Un nome italiano
-- si usa solo per Italia, Francia e Germania (esonimi correnti); altrove si
-- conserva il nome LWIN.
--
-- Le 17 voci gia presenti restano com'erano (nome e ordine): il conflitto sulla
-- chiave e atteso e dichiarato, e il conteggio finale ne verifica l'esito.

insert into public.wine_regions (paese, nome, ordine) values
('AR', 'Buenos Aires', 1000),
  ('AR', 'Calchaqui Valley', 1000),
  ('AR', 'Catamarca', 1000),
  ('AR', 'Chubut', 1000),
  ('AR', 'Jujuy', 1000),
  ('AR', 'La Rioja', 1000),
  ('AR', 'Mendoza', 1000),
  ('AR', 'Patagonia', 1000),
  ('AR', 'Salta', 1000),
  ('AR', 'San Juan', 1000),
  ('AR', 'Tucuman', 1000),
  ('AM', 'Aragatsotn', 1000),
  ('AM', 'Vayots Dzor', 1000),
  ('AU', 'New South Wales', 1000),
  ('AU', 'Queensland', 1000),
  ('AU', 'South Australia', 1000),
  ('AU', 'South Eastern Australia', 1000),
  ('AU', 'Tasmania', 1000),
  ('AU', 'Victoria', 1000),
  ('AU', 'Western Australia', 1000),
  ('AT', 'Burgenland', 1000),
  ('AT', 'Niederosterreich', 1000),
  ('AT', 'Steiermark', 1000),
  ('AT', 'Wien', 1000),
  ('BE', 'Cotes de Sambre & Meuse', 1000),
  ('BE', 'Vlaamse landwijn', 1000),
  ('BR', 'Campanha', 1000),
  ('BR', 'Espirito Santo do Pinhal', 1000),
  ('BR', 'Serra Gaucha', 1000),
  ('BG', 'Danubian Plain', 1000),
  ('BG', 'Rose Valley', 1000),
  ('BG', 'Struma River Valley', 1000),
  ('BG', 'Thracian Lowlands', 1000),
  ('CA', 'British Columbia', 1000),
  ('CA', 'Nova Scotia', 1000),
  ('CA', 'Ontario', 1000),
  ('CA', 'Quebec', 1000),
  ('CL', 'Aconcagua', 1000),
  ('CL', 'Atacama', 1000),
  ('CL', 'Austral', 1000),
  ('CL', 'Central Valley', 1000),
  ('CL', 'Coquimbo', 1000),
  ('CL', 'Sur', 1000),
  ('CN', 'Liaoning', 1000),
  ('CN', 'Ningxia', 1000),
  ('CN', 'Shandong', 1000),
  ('CN', 'Shanxi', 1000),
  ('CN', 'Xinjiang', 1000),
  ('CN', 'Yunnan', 1000),
  ('HR', 'Dalmacija', 1000),
  ('HR', 'Hrvatsko Podunavlje', 1000),
  ('HR', 'Istocna kontinentalna Hrvatska', 1000),
  ('HR', 'Istria', 1000),
  ('HR', 'Primorska Hrvatska', 1000),
  ('HR', 'Slavonija', 1000),
  ('HR', 'Zapadna kontinentalna Hrvatska', 1000),
  ('CY', 'Krasochoria Lemesou', 1000),
  ('CY', 'Pafos', 1000),
  ('CY', 'Pitsilia', 1000),
  ('CZ', 'Moravia', 1000),
  ('DK', 'Fyn', 1000),
  ('DK', 'Jylland', 1000),
  ('DK', 'Sjalland', 1000),
  ('FR', 'Alsazia', 1000),
  ('FR', 'Beaujolais', 1000),
  ('FR', 'Bordeaux', 1000),
  ('FR', 'Borgogna', 1000),
  ('FR', 'Bugey', 1000),
  ('FR', 'Champagne', 170),
  ('FR', 'Corsica', 1000),
  ('FR', 'Jura', 1000),
  ('FR', 'Languedoc', 1000),
  ('FR', 'Loira', 1000),
  ('FR', 'Mosella', 1000),
  ('FR', 'Provenza', 1000),
  ('FR', 'Roussillon', 1000),
  ('FR', 'Savoia', 1000),
  ('FR', 'Sud-Ovest', 1000),
  ('FR', 'Valle del Rodano', 1000),
  ('GE', 'Imereti', 1000),
  ('GE', 'Kakheti', 1000),
  ('GE', 'Kartli', 1000),
  ('GE', 'Lechkhumi', 1000),
  ('GE', 'Racha', 1000),
  ('GE', 'Samegrelo', 1000),
  ('DE', 'Ahr', 1000),
  ('DE', 'Assia Renana', 1000),
  ('DE', 'Baden', 1000),
  ('DE', 'Franconia', 1000),
  ('DE', 'Hessische Bergstrasse', 1000),
  ('DE', 'Mittelrhein', 1000),
  ('DE', 'Mosella', 1000),
  ('DE', 'Nahe', 1000),
  ('DE', 'Palatinato', 1000),
  ('DE', 'Rheingau', 1000),
  ('DE', 'Saale-Unstrut', 1000),
  ('DE', 'Sassonia', 1000),
  ('DE', 'Wurttemberg', 1000),
  ('GR', 'Aegean Islands', 1000),
  ('GR', 'Attiki', 1000),
  ('GR', 'Central Greece', 1000),
  ('GR', 'Crete', 1000),
  ('GR', 'Epirus', 1000),
  ('GR', 'Ionian Islands', 1000),
  ('GR', 'Macedonia', 1000),
  ('GR', 'Peloponnese', 1000),
  ('GR', 'Sterea Ellada', 1000),
  ('GR', 'Thessaly', 1000),
  ('GR', 'Thrace', 1000),
  ('HU', 'Badacsony', 1000),
  ('HU', 'Balaton', 1000),
  ('HU', 'Dunantul', 1000),
  ('HU', 'Eger', 1000),
  ('HU', 'Kunsag', 1000),
  ('HU', 'Matra', 1000),
  ('HU', 'Nagy Somlo', 1000),
  ('HU', 'Neszmely', 1000),
  ('HU', 'Pannonhalma', 1000),
  ('HU', 'Sopron', 1000),
  ('HU', 'Szekszard', 1000),
  ('HU', 'Tokaj', 1000),
  ('HU', 'Villany', 1000),
  ('IN', 'Hampi Hills', 1000),
  ('IN', 'Maharashtra', 1000),
  ('IN', 'Nandi Hills', 1000),
  ('IL', 'Galilee', 1000),
  ('IL', 'Judean Hills', 1000),
  ('IL', 'Shomron', 1000),
  ('IT', 'Abruzzo', 70),
  ('IT', 'Basilicata', 1000),
  ('IT', 'Calabria', 1000),
  ('IT', 'Campania', 100),
  ('IT', 'Emilia-Romagna', 80),
  ('IT', 'Friuli-Venezia Giulia', 50),
  ('IT', 'Lazio', 160),
  ('IT', 'Liguria', 140),
  ('IT', 'Lombardia', 90),
  ('IT', 'Marche', 120),
  ('IT', 'Molise', 1000),
  ('IT', 'Piemonte', 10),
  ('IT', 'Puglia', 110),
  ('IT', 'Sardegna', 150),
  ('IT', 'Sicilia', 40),
  ('IT', 'Toscana', 20),
  ('IT', 'Trentino-Alto Adige', 60),
  ('IT', 'Umbria', 130),
  ('IT', 'Valle d''Aosta', 1000),
  ('IT', 'Veneto', 30),
  ('JP', 'Fukui', 1000),
  ('JP', 'Hakusan', 1000),
  ('JP', 'Harima', 1000),
  ('JP', 'Hokkaido', 1000),
  ('JP', 'Nagano', 1000),
  ('JP', 'Yamagata', 1000),
  ('JP', 'Yamanashi', 1000),
  ('LB', 'Batroun', 1000),
  ('LB', 'Bekaa Valley', 1000),
  ('LU', 'Moselle Luxembourgeoise', 1000),
  ('MT', 'Malta', 1000),
  ('MX', 'Baja California', 1000),
  ('MX', 'Jalisco', 1000),
  ('MX', 'Michoacan', 1000),
  ('MX', 'Oaxaca', 1000),
  ('MX', 'Parras Valley', 1000),
  ('MX', 'Tamaulipas', 1000),
  ('MD', 'Codru', 1000),
  ('MD', 'Stefan Voda', 1000),
  ('MD', 'Valul lui Traian', 1000),
  ('MA', 'Guerrouane', 1000),
  ('MA', 'Zaer', 1000),
  ('MA', 'Zenata', 1000),
  ('NL', 'Limburg', 1000),
  ('NL', 'Maasvallei Limburg', 1000),
  ('NL', 'Mergelland', 1000),
  ('NZ', 'Auckland', 1000),
  ('NZ', 'Canterbury', 1000),
  ('NZ', 'Central Otago', 1000),
  ('NZ', 'Gisborne', 1000),
  ('NZ', 'Hawke''s Bay', 1000),
  ('NZ', 'Marlborough', 1000),
  ('NZ', 'Nelson', 1000),
  ('NZ', 'Northland', 1000),
  ('NZ', 'Wairarapa', 1000),
  ('NZ', 'Waitaki Valley North Otago', 1000),
  ('MK', 'Vardar River Valley', 1000),
  ('PT', 'Acores', 1000),
  ('PT', 'Alentejo', 1000),
  ('PT', 'Algarve', 1000),
  ('PT', 'Bairrada', 1000),
  ('PT', 'Beira Interior', 1000),
  ('PT', 'Beiras', 1000),
  ('PT', 'Dao', 1000),
  ('PT', 'Douro', 1000),
  ('PT', 'Lisboa', 1000),
  ('PT', 'Madeira', 1000),
  ('PT', 'Minho', 1000),
  ('PT', 'Peninsula de Setubal', 1000),
  ('PT', 'Tejo', 1000),
  ('PT', 'Tras-os-Montes', 1000),
  ('PT', 'Vinho Verde', 1000),
  ('RO', 'Banat', 1000),
  ('RO', 'Dobrogea', 1000),
  ('RO', 'Moldova', 1000),
  ('RO', 'Muntenia & Oltenia', 1000),
  ('RO', 'Transilvania', 1000),
  ('RO', 'Viile Timisului', 1000),
  ('SK', 'Hlohovec', 1000),
  ('SI', 'Dolenjska', 1000),
  ('SI', 'Podravje', 1000),
  ('SI', 'Posavje', 1000),
  ('SI', 'Primorska', 1000),
  ('SI', 'Vipavska Dolina', 1000),
  ('ZA', 'Breede River Valley', 1000),
  ('ZA', 'Cape South Coast', 1000),
  ('ZA', 'Coastal Region', 1000),
  ('ZA', 'Klein Karoo', 1000),
  ('ZA', 'Northern Cape', 1000),
  ('ZA', 'Olifants River', 1000),
  ('ZA', 'Western Cape', 1000),
  ('ES', 'Andalucia', 1000),
  ('ES', 'Aragon', 1000),
  ('ES', 'Asturias', 1000),
  ('ES', 'Balearic Islands', 1000),
  ('ES', 'Canary Islands', 1000),
  ('ES', 'Cantabria', 1000),
  ('ES', 'Castilla La Mancha', 1000),
  ('ES', 'Castilla y Leon', 1000),
  ('ES', 'Catalonia', 1000),
  ('ES', 'Extremadura', 1000),
  ('ES', 'Galicia', 1000),
  ('ES', 'Madrid', 1000),
  ('ES', 'Murcia', 1000),
  ('ES', 'Navarra', 1000),
  ('ES', 'Pais Vasco', 1000),
  ('ES', 'Rioja', 1000),
  ('ES', 'Valencia', 1000),
  ('CH', 'Aargau', 1000),
  ('CH', 'Basel', 1000),
  ('CH', 'Basel-Landschaft', 1000),
  ('CH', 'Bern', 1000),
  ('CH', 'Fribourg', 1000),
  ('CH', 'Geneve', 1000),
  ('CH', 'Graubunden', 1000),
  ('CH', 'Luzern', 1000),
  ('CH', 'Neuchatel', 1000),
  ('CH', 'Schaffhausen', 1000),
  ('CH', 'St Gallen', 1000),
  ('CH', 'Thurgau', 1000),
  ('CH', 'Ticino', 1000),
  ('CH', 'Trois-Lacs', 1000),
  ('CH', 'Valais', 1000),
  ('CH', 'Vaud', 1000),
  ('CH', 'Vully', 1000),
  ('CH', 'Zurich', 1000),
  ('TH', 'Hua Hin Hills', 1000),
  ('TN', 'Mornag', 1000),
  ('TR', 'Aegean', 1000),
  ('TR', 'Eastern Anatolia', 1000),
  ('UA', 'Crimea', 1000),
  ('GB', 'England', 1000),
  ('GB', 'Northern Ireland', 1000),
  ('GB', 'Scotland', 1000),
  ('GB', 'Wales', 1000),
  ('US', 'Arizona', 1000),
  ('US', 'California', 1000),
  ('US', 'Colorado', 1000),
  ('US', 'Idaho', 1000),
  ('US', 'Illinois', 1000),
  ('US', 'Indiana', 1000),
  ('US', 'Kentucky', 1000),
  ('US', 'Maryland', 1000),
  ('US', 'Michigan', 1000),
  ('US', 'Missouri', 1000),
  ('US', 'Montana', 1000),
  ('US', 'Nevada', 1000),
  ('US', 'New Jersey', 1000),
  ('US', 'New Mexico', 1000),
  ('US', 'New York', 1000),
  ('US', 'Ohio', 1000),
  ('US', 'Oregon', 1000),
  ('US', 'Pennsylvania', 1000),
  ('US', 'Tennessee', 1000),
  ('US', 'Texas', 1000),
  ('US', 'Utah', 1000),
  ('US', 'Vermont', 1000),
  ('US', 'Virginia', 1000),
  ('US', 'Washington', 1000),
  ('US', 'Wisconsin', 1000),
  ('UY', 'Metropolitan', 1000),
  ('UY', 'Oceanic', 1000)
on conflict (paese, nome) do nothing;

insert into public.wine_region_aliases (paese, nome, alias, fonte) values
('FR', 'Alsazia', 'Alsace', 'LWIN'),
  ('FR', 'Borgogna', 'Bourgogne', 'LWIN'),
  ('FR', 'Borgogna', 'Burgundy', 'LWIN'),
  ('FR', 'Corsica', 'Corse', 'documentato'),
  ('FR', 'Loira', 'Loire', 'LWIN'),
  ('FR', 'Loira', 'Valle della Loira', 'documentato'),
  ('FR', 'Loira', 'Loire Valley', 'documentato'),
  ('FR', 'Mosella', 'Moselle', 'LWIN'),
  ('FR', 'Provenza', 'Provence', 'LWIN'),
  ('FR', 'Savoia', 'Savoie', 'LWIN'),
  ('FR', 'Sud-Ovest', 'Sud Ouest', 'LWIN'),
  ('FR', 'Sud-Ovest', 'South West', 'documentato'),
  ('FR', 'Valle del Rodano', 'Rhone', 'LWIN'),
  ('FR', 'Valle del Rodano', 'Rodano', 'documentato'),
  ('FR', 'Valle del Rodano', 'Vallée du Rhône', 'documentato'),
  ('FR', 'Valle del Rodano', 'Rhone Valley', 'documentato'),
  ('DE', 'Assia Renana', 'Rheinhessen', 'LWIN'),
  ('DE', 'Franconia', 'Franken', 'LWIN'),
  ('DE', 'Mosella', 'Mosel', 'LWIN'),
  ('DE', 'Mosella', 'Mosel-Saar-Ruwer', 'documentato'),
  ('DE', 'Palatinato', 'Pfalz', 'LWIN'),
  ('DE', 'Sassonia', 'Sachsen', 'LWIN'),
  ('DE', 'Sassonia', 'Saxony', 'documentato'),
  ('IT', 'Lombardia', 'Lombardy', 'documentato'),
  ('IT', 'Piemonte', 'Piedmont', 'LWIN'),
  ('IT', 'Puglia', 'Apulia', 'documentato'),
  ('IT', 'Sardegna', 'Sardinia', 'LWIN'),
  ('IT', 'Sicilia', 'Sicily', 'LWIN'),
  ('IT', 'Toscana', 'Tuscany', 'LWIN'),
  ('IT', 'Trentino-Alto Adige', 'Alto Adige', 'documentato'),
  ('IT', 'Trentino-Alto Adige', 'Südtirol', 'documentato'),
  ('IT', 'Valle d''Aosta', 'Aosta Valley', 'documentato'),
  ('IT', 'Valle d''Aosta', 'Vallée d''Aoste', 'documentato'),
  ('ES', 'Catalonia', 'Catalunya', 'LWIN'),
  ('ES', 'Catalonia', 'Cataluña', 'documentato'),
  ('ES', 'Catalonia', 'Catalogna', 'documentato');

do $$
declare
  v_paesi integer;
  v_regioni integer;
  v_collisioni integer;
begin
  select count(*) into v_paesi from public.wine_countries;
  select count(*) into v_regioni from public.wine_regions;
  if v_paesi <> 101 or v_regioni <> 290 then
    raise exception 'WI-EXECUTION-09: seed geografico inatteso (paesi %, regioni %).', v_paesi, v_regioni
      using errcode = 'P0001';
  end if;

  -- Un alias non puo coincidere con il nome normalizzato di un'altra regione
  -- dello stesso paese: la risoluzione sarebbe ambigua.
  select count(*) into v_collisioni
  from public.wine_region_aliases a
  join public.wine_regions r
    on r.paese = a.paese
   and public.vini_normalizza(r.nome) = a.alias_key
   and r.nome <> a.nome;
  if v_collisioni > 0 then
    raise exception 'WI-EXECUTION-09: % alias coincidono con il nome di un''altra regione.', v_collisioni
      using errcode = 'P0001';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- [4] wines: paese + chiave composita, regione annullabile
-- ---------------------------------------------------------------------------
alter table public.wines add column paese text;

-- Backfill deterministico: ogni nome di regione esistente in `wines` e unico fra
-- le regioni gia presenti, quindi il paese e quello della regione. Nessuna scheda
-- riceve un paese per supposizione.
update public.wines w
set paese = r.paese
from public.wine_regions r
where r.nome = w.regione
  and w.paese is null
  and (select count(*) from public.wine_regions x where x.nome = w.regione) = 1;

do $$
declare
  v_senza integer;
begin
  select count(*) into v_senza from public.wines where regione is not null and paese is null;
  if v_senza > 0 then
    raise exception 'WI-EXECUTION-09: % schede con regione e senza paese deterministico.', v_senza
      using errcode = 'P0001';
  end if;
end;
$$;

-- NULL = «non indicata». Solo le schede nate da un utente possono non avere una
-- regione: il catalogo curato dallo staff continua a richiederla.
alter table public.wines alter column regione drop not null;

alter table public.wines
  add constraint wines_paese_fkey foreign key (paese)
  references public.wine_countries (iso) on update cascade on delete restrict
  not valid;
alter table public.wines validate constraint wines_paese_fkey;

-- MATCH SIMPLE: con regione NULL la chiave non controlla nulla, ed e voluto. Il
-- vincolo `wines_geografia_coerente` chiude la fessura inversa (regione senza
-- paese) che MATCH SIMPLE lascerebbe aperta.
alter table public.wines
  add constraint wines_paese_regione_fkey foreign key (paese, regione)
  references public.wine_regions (paese, nome) on update cascade on delete restrict
  not valid;
alter table public.wines validate constraint wines_paese_regione_fkey;

alter table public.wines
  add constraint wines_geografia_coerente check (regione is null or paese is not null);
alter table public.wines
  add constraint wines_regione_obbligatoria_staff check (regione is not null or provenienza = 'utente');

create index wines_paese_idx on public.wines (paese);

comment on column public.wines.paese is
  'Paese di provenienza (public.wine_countries.iso). Con `regione` forma la '
  'chiave esterna composita verso public.wine_regions. NULL = non indicato.';
comment on column public.wines.regione is
  'Regione vinicola canonica nel paese della scheda (public.wine_regions). NULL '
  'solo per le schede utente la cui regione non e nota o non e ancora supportata: '
  'non e un territorio e non e un dato verificato.';

grant select (paese) on public.wines to anon, authenticated;
grant insert (paese), update (paese) on public.wines to authenticated;

-- Chi scrive solo `regione` (staff, seed, strumenti esistenti) non deve conoscere
-- il paese: lo si ricava quando il nome e unico fra le regioni, altrimenti si
-- rifiuta e si chiede il paese. Nessuna scrittura arriva con un paese inventato.
create function private.wines_geografia_deriva()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_paesi text[];
begin
  if new.regione is not null and new.paese is null then
    select array_agg(r.paese order by r.paese) into v_paesi
    from public.wine_regions r
    where r.nome = new.regione;

    if v_paesi is null then
      raise exception 'Regione non riconosciuta: %.', new.regione using errcode = 'P0001';
    elsif cardinality(v_paesi) > 1 then
      raise exception 'La regione «%» esiste in piu paesi: indica il paese.', new.regione
        using errcode = 'P0001';
    end if;
    new.paese := v_paesi[1];
  end if;
  return new;
end;
$$;

revoke execute on function private.wines_geografia_deriva() from public, anon, authenticated;

create trigger wines_geografia_deriva
  before insert or update of regione, paese on public.wines
  for each row execute function private.wines_geografia_deriva();

-- ---------------------------------------------------------------------------
-- [5] Risoluzione deterministica (paese, regione)
-- ---------------------------------------------------------------------------
-- Una sola funzione decide come un testo diventa un valore canonico. L'interfaccia
-- (che mostra l'elenco) e il database (che non si fida dell'interfaccia) usano la
-- stessa regola: confronto normalizzato (maiuscole, spazi, accenti, punteggiatura)
-- col nome canonico o con un alias del PROPRIO paese. Niente distanza di edit,
-- niente traduzione implicita: `Toscanaa` resta un refuso e viene rifiutato.

create function private.geografia_paese(p_testo text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select x.iso
  from (
    select c.iso, 1 as prio
    from public.wine_countries c
    where c.iso = upper(btrim(coalesce(p_testo, '')))
    union all
    select c.iso, 2
    from public.wine_countries c
    where public.vini_normalizza(p_testo) <> ''
      and public.vini_normalizza(c.nome) = public.vini_normalizza(p_testo)
    union all
    select a.iso, 3
    from public.wine_country_aliases a
    where public.vini_normalizza(p_testo) <> ''
      and a.alias_key = public.vini_normalizza(p_testo)
  ) x
  order by x.prio
  limit 1;
$$;

create function private.geografia_risolvi(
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

comment on function private.geografia_risolvi(text, text, boolean) is
  'Riconduce (paese, regione) scritti dall''utente ai valori canonici. Il paese '
  'puo mancare solo se il nome della regione e unico fra i paesi. Regione vuota: '
  'accettata solo con p_ammetti_sconosciuta. Mai una distanza di edit, mai una '
  'traduzione non elencata. Helper interno, non una RPC client.';

revoke execute on function private.geografia_paese(text) from public, anon, authenticated;
revoke execute on function private.geografia_risolvi(text, text, boolean)
  from public, anon, authenticated;

-- Il contratto storico di D2 (`regione_canonica(text)` -> nome o NULL) resta, per
-- chi lo usa, e ora vale in tutti i paesi: NULL se sconosciuta o ambigua.
create or replace function private.regione_canonica(p_regione text)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  return (select g.regione from private.geografia_risolvi(null, p_regione, false) g);
exception when sqlstate 'P0001' then
  return null;
end;
$$;

-- ---------------------------------------------------------------------------
-- [6] L'unico percorso che crea schede vino utente
-- ---------------------------------------------------------------------------
-- Il corpo e quello della D2 (20260826120000) con tre differenze: il paese
-- entra come parametro facoltativo e in coda; la regione passa da
-- `geografia_risolvi`; e una regione vuota e ammessa solo quando il chiamante lo
-- dichiara (`p_ammetti_sconosciuta`, vero per la Cantina personale). I chiamanti
-- che non passano i due parametri nuovi — compreso il percorso Partner, che
-- continua a richiedere la regione — si comportano come prima.

drop function private.catalogo_risolvi_vino_utente(text, text, integer, text, text);

create function private.catalogo_risolvi_vino_utente(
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

comment on function private.catalogo_risolvi_vino_utente(text, text, integer, text, text, text, boolean) is
  'Helper interno: riusa la tripletta esistente o crea una scheda con provenienza '
  'utente. Paese e regione passano da private.geografia_risolvi; una regione '
  'assente e ammessa solo se p_ammetti_sconosciuta. Non e una RPC client.';

revoke execute on function private.catalogo_risolvi_vino_utente(
  text, text, integer, text, text, text, boolean
) from public, anon, authenticated;

-- Il nucleo condiviso dei lotti. Cambia la firma (due parametri facoltativi in
-- coda): la vecchia si elimina, i chiamanti esistenti — il percorso Partner e la
-- porta singola — non li passano e restano invariati. `p_ammetti_sconosciuta`
-- vale solo per l'inventario personale: un prodotto commerciale continua a
-- richiedere una regione.
drop function private.inventario_lotto_crea(
  uuid, public.inventario_classe, uuid, text, text, integer, text, text, text,
  integer, public.bottle_unit_visibilita, text[], integer, timestamptz, text
);

create function private.inventario_lotto_crea(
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
    if v_dich ~ '[[:cntrl:]\u0080-\u009F​-‏‪-‮⁦-⁩]' then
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

revoke execute on function private.inventario_lotto_crea(
  uuid, public.inventario_classe, uuid, text, text, integer, text, text, text,
  integer, public.bottle_unit_visibilita, text[], integer, timestamptz, text, text, text
) from public, anon, authenticated;

-- La porta pubblica del lotto personale: due parametri facoltativi in coda (il
-- client gia distribuito, che non li manda, continua a funzionare).
drop function public.cellar_bottiglie_aggiungi(
  text, text, integer, text, text, text, integer, text, public.bottle_unit_visibilita, text[], integer, timestamptz, text,
  text);

create function public.cellar_bottiglie_aggiungi(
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
  -- Alla proposta di catalogo la regione arriva come testo da rivedere: quella
  -- canonica se c'e, altrimenti come la chiama l'utente. Nessuna approvazione
  -- automatica: resta una proposta per il curatore.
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
  -- solo alla CREAZIONE: un nuovo tentativo con la stessa chiave non registra e non consuma nulla
  if p_catalogo_consenso is not null and not coalesce((v_esito ->> 'replay')::boolean, false) then
    v_esito := v_esito || jsonb_build_object('catalogo', catalog.contribution_consent(v_uid,
      case when p_catalogo_consenso in ('manuale', 'ocr') then p_catalogo_consenso end,
      catalog.contribution_data_from_bottle(p_produttore, p_nome, p_annata, v_regione_proposta, p_tipo, p_formato)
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

revoke all on function public.cellar_bottiglie_aggiungi(
  text, text, integer, text, text, text, integer, text, public.bottle_unit_visibilita, text[], integer, timestamptz, text,
  text, text, text) from public, anon, authenticated, service_role;
grant execute on function public.cellar_bottiglie_aggiungi(
  text, text, integer, text, text, text, integer, text, public.bottle_unit_visibilita, text[], integer, timestamptz, text,
  text, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- [7] Nessun annuncio su un vino senza paese e regione
-- ---------------------------------------------------------------------------
-- Il requisito non cambia: oggi un annuncio ha sempre una regione, perche la
-- scheda la richiede. Rendere la regione annullabile per la Cantina personale
-- non deve allargare cio che si puo pubblicare. Il percorso personale resta
-- intatto; per vendere serve l'informazione, e il messaggio dice quale.

create function private.listing_geografia_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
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

revoke execute on function private.listing_geografia_guard() from public, anon, authenticated;

create trigger listings_geografia_guard
  before insert or update of stato, bottle_unit_id on public.listings
  for each row
  when (new.stato in ('in_revisione', 'attivo', 'riservato'))
  execute function private.listing_geografia_guard();
