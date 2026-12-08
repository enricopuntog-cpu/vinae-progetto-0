-- WI-EXECUTION-11 / Blocco A.5 — il Paese del vino nelle schede pubbliche, per filtrare Esplora Paese -> Regione.
--
-- Una regione omonima di paesi diversi (oggi Mosella, in Germania e in Francia) non si distingue dal solo nome: senza il
-- Paese nell'annuncio il filtro di Esplora non puo separarle. Si aggiunge UNA colonna in coda, `wine_paese` (codice ISO
-- di `wines.paese`, NULL se la scheda non lo ha): non e un dato personale ne commerciale, ed e gia il territorio che
-- la scheda mostra. Resta una lista chiusa di colonne: nessun'altra colonna di `wines` esce da questa vista.
--
-- Il corpo e la definizione in vigore (`pg_get_viewdef` sul database costruito dalle migration fino alla 20261213100000):
-- stesse condizioni, stesse JOIN, stesse opzioni (`security_invoker = off`, `security_barrier = true`, eccezione 0010
-- accettata). Le colonne precedenti non cambiano posizione ne tipo; i privilegi restano quelli della vista.

create or replace view public.public_listings
with (security_invoker = off, security_barrier = true) as
SELECT l.id,
    l.slug,
    l.prezzo_cents,
    l.prezzo_mercato_cents,
    d.disponibili AS quantita,
    l.condizione,
    l.conservazione,
    l.storia,
    l.degustazione,
    l.immagini,
    l.tag,
    l.published_at,
    l.created_at,
    COALESCE(l.published_at, l.created_at) AS pubblicato_at,
    w.id AS wine_id,
    w.slug AS wine_slug,
    w.produttore,
    w.nome,
    w.annata,
    w.regione,
    w.denominazione,
    w.tipo,
    bu.formato,
    (w.produttore || ' '::text) || w.nome AS ricerca,
    p.id AS seller_id,
    p.username AS seller_username,
    p.citta AS seller_citta,
    p.avatar_url AS seller_avatar_url,
    w.provenienza AS wine_provenienza,
    l.imballaggio_codice,
    (EXISTS ( SELECT 1
           FROM private.certificazioni_valide v
          WHERE v.user_id = p.id AND v.tipo = 'identita'::certificazione_tipo)) AND (EXISTS ( SELECT 1
           FROM private.certificazioni_valide v
          WHERE v.user_id = p.id AND v.tipo = 'venditore'::certificazione_tipo)) AS seller_verificato,
    l.confezione_originale_tipo,
    l.confezione_originale_foto,
        CASE
            WHEN l.inventario = 'commerciale'::inventario_classe THEN 'partner'::classe_venditore
            WHEN (EXISTS ( SELECT 1
               FROM private.partners pa
              WHERE pa.titolare_id = l.seller_id AND (pa.stato = ANY (ARRAY['attivo'::partner_stato, 'sospeso'::partner_stato])))) THEN 'partner'::classe_venditore
            ELSE 'privato'::classe_venditore
        END AS venditore_classe,
    w.paese AS wine_paese
   FROM listings l
     JOIN bottle_units bu ON bu.id = l.bottle_unit_id
     JOIN wines w ON w.id = bu.wine_id
     JOIN profiles p ON p.id = l.seller_id
     CROSS JOIN LATERAL ( SELECT count(*)::integer AS disponibili
           FROM private.listing_unita m
             JOIN bottle_units u ON u.id = m.bottle_unit_id
          WHERE m.listing_id = l.id AND m.ritirata_at IS NULL AND u.ceduta_at IS NULL AND u.deleted_at IS NULL AND u.stato = 'chiusa'::bottle_unit_stato AND u.owner_id = l.seller_id AND NOT (EXISTS ( SELECT 1
                   FROM private.listing_allocazioni a
                  WHERE a.bottle_unit_id = m.bottle_unit_id AND a.rilasciata_at IS NULL AND a.ceduta_at IS NULL AND a.scadenza > now()))) d
  WHERE l.stato = 'attivo'::listing_stato AND (l.expires_at IS NULL OR l.expires_at > now()) AND bu.stato = 'chiusa'::bottle_unit_stato AND bu.deleted_at IS NULL AND bu.ceduta_at IS NULL AND bu.owner_id = l.seller_id AND d.disponibili > 0 AND (l.inventario = 'personale'::inventario_classe OR (EXISTS ( SELECT 1
           FROM private.inventario_impostazioni i
          WHERE i.id AND i.vendita_partner)) AND (EXISTS ( SELECT 1
           FROM private.partners pa
          WHERE pa.id = bu.partner_id AND pa.titolare_id = l.seller_id AND pa.stato = 'attivo'::partner_stato)) AND p.stato_utente = 'attivo'::utente_stato) AND NOT ((EXISTS ( SELECT 1
           FROM private.partners r
          WHERE r.titolare_id = l.seller_id AND r.stato = 'revocato'::partner_stato AND NOT (EXISTS ( SELECT 1
                   FROM private.partner_riabilitazioni x
                  WHERE x.partner_id = r.id)))) AND NOT (EXISTS ( SELECT 1
           FROM private.partners a
          WHERE a.titolare_id = l.seller_id AND (a.stato = ANY (ARRAY['attivo'::partner_stato, 'sospeso'::partner_stato]))))) AND p.stato_utente <> 'rimosso'::utente_stato AND NOT (EXISTS ( SELECT 1
           FROM profiles me
          WHERE me.id = (( SELECT auth.uid() AS uid)) AND me.stato_utente = 'rimosso'::utente_stato));
