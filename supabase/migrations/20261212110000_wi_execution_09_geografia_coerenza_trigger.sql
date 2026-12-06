-- WI-EXECUTION-09 (correzione della 20261212100000): la coerenza paese/regione
-- di `wines` la garantisce il trigger, non un CHECK.
--
-- La 20261212100000 aggiungeva `wines_geografia_coerente` (regione IS NULL OR
-- paese IS NOT NULL). Il gate DB ha mostrato che le fixture storiche inseriscono
-- schede con `session_replication_role = replica` (trigger spenti): in quella
-- modalita le chiavi esterne non scattano, ma un CHECK si, e la fixture
-- `wipay02` veniva respinta da un vincolo che nessun altro livello applica allo
-- stesso modo. E lo stesso scenario dei ripristini (`pg_restore`, replica).
--
-- Cio che il CHECK doveva garantire resta garantito per ogni scrittura normale
-- da `wines_geografia_deriva` (BEFORE INSERT OR UPDATE OF regione, paese): una
-- regione senza paese o ricava il paese, se il nome e unico fra le regioni, o
-- viene rifiutata con P0001. La chiave esterna composita (paese, regione) vieta
-- poi ogni coppia incoerente. Un file gia pushato non si modifica: lo si
-- corregge con questo.

alter table public.wines drop constraint wines_geografia_coerente;

comment on column public.wines.paese is
  'Paese di provenienza (public.wine_countries.iso). Con `regione` forma la '
  'chiave esterna composita verso public.wine_regions. NULL = non indicato. Una '
  'regione senza paese non si scrive: il trigger wines_geografia_deriva ricava il '
  'paese dal nome della regione se unico, altrimenti rifiuta.';
