# WI-EXECUTION-11 / C — Catalogo multi-fonte: analisi e disegno

Stato: **NON IMPLEMENTATO.** Questo documento è l'analisi dell'esistente e il disegno proposto. Non c'è codice, non c'è
migration, non c'è alcuna fonte registrata in `catalog.sources`, nessun import, nessun download. Il blocco C del mandato
non è eseguito: viene riportato come tale nel rapporto finale.

## Perché non è stato scritto codice

Il percorso generico per creare identità non-LWIN non è un'aggiunta additiva sopra codice neutro: tocca la tabella canonica
e la procedura di promozione, che sono dipendenze dell'impronta della candidata DATA READY. Farlo in fretta, senza poter
rieseguire le prove di promozione e dell'impronta (wi008a, wi007b, 12g completa) con margine, avrebbe rischiato di
invalidare la candidata (`64e038526a78f44070a54498fd0ff607` / `b352be426a3a32762fb7fa5140b7ee88`) per un risultato non
ancora usabile con fonti reali. La priorità dichiarata dal mandato è preservare la candidata.

## Che cosa c'è oggi (verificato nel codice, 8 dicembre 2026)

| Pezzo | Dove | Fatto |
| --- | --- | --- |
| Registro fonti | `catalog.sources` (WI-001B) | `code`, licenza, `authorization_status` (`unverified`/`authorized`/`restricted`/`revoked`), `trust_tier`. Una fonte nuova va registrata in `SOURCE_REGISTRY.md` **prima** di ogni import |
| Staging | `catalog.import_snapshots`, `import_runs`, `source_records` (`unique (source_id, external_id)`, `content_hash`, `scope` `wine`/`other`, `payload`/`raw` jsonb) | già generico: non è legato a LWIN; `external_id` è testo di 1–64 caratteri |
| Scrittura in staging | `catalog.stage_source_records(run, batch)` | generica sul `source_id` |
| Rivendicazioni e prove | `catalog.attribute_claims`, `canonical_events` (WI-001C) | generiche |
| **Creazione identità** | `catalog.promote_wine_candidates(p_source_code default 'LIVEX-LWIN7', p_rule_version 'lwin-conservative-v1', …)` | **legata a LWIN**: inserisce in `catalog.wines (lwin7, …) on conflict (lwin7)`, usa i `combined_lwin` per gli alias, `promotion_exceptions.lwin`, e accetta solo la regola `lwin-conservative-v1` |
| Vincolo sull'identità | `catalog.wines`: `lwin7 text unique check (^[0-9]{7}$)` e `check (origin <> 'promotion' or (lwin7 is not null and source_record_id is not null and source_id is not null))` | un'identità nata da promozione **deve** avere un LWIN; l'unica origine senza LWIN è `manual` |

Conclusione: staging, registro e rivendicazioni sono già riutilizzabili da una fonte non-LWIN; manca solo il passo
«record di staging → identità canonica» per fonti senza LWIN.

## Disegno proposto (additivo, da realizzare in un blocco dedicato)

1. **Nuova origine** `external_source` in `catalog.wines.origin`, con vincolo: `source_id`, `source_record_id` non nulli e
   una chiave esterna `(source_id, external_id)` non nulla, `lwin7` nullo. Nessuna identità nasce per nome: la chiave
   d'identità è sempre quella della fonte.
2. **Nuova funzione** `catalog.promote_external_candidates(p_source_code, p_rule_version, p_limit, p_dry_run, p_actor)`:
   non modifica `promote_wine_candidates`. Stesse guardie (dry-run di default, fonte `authorized`, regola approvata,
   tetto di lotto, evento canonico), regola nuova `external-conservative-v1` in `catalog.promotion_rules` in stato `draft`.
3. **Nessuna fusione per nome.** Un candidato che somiglia a un'identità esistente (stesso produttore normalizzato,
   stesso nome, stessa annata) non è fuso: va in `promotion_exceptions` come possibile doppione e al curatore. L'incontro
   con un'identità LWIN produce solo una rivendicazione/proposta di collegamento, mai un LWIN inventato.
4. **Impronta.** `promote_wine_candidates`, `catalog.wines` e i trigger sono nell'elenco delle dipendenze dell'impronta
   (wi008a). Modificare il vincolo di `catalog.wines` cambia l'impronta: la nuova candidata andrebbe ricalcolata e
   riapprovata dal founder. Per evitarlo, valutare una tabella separata `catalog.external_wines` collegata a `catalog.wines`
   solo da una proposta approvata, lasciando `catalog.wines` e la promozione LWIN intatte (soluzione preferita).
5. **Fixture sintetiche soltanto**, con codici di fonte `SYNTH-ELID` e `SYNTH-BCLDB`, due righe per caso, nessun nome reale
   di produttore, ripulite in rollback; prove: identità creata una volta (idempotenza), re-esecuzione senza effetti,
   record rimosso dalla fonte, doppione segnalato e non fuso, fonte non `authorized` rifiutata, regola `draft` rifiutata.
6. Nessun crawler, nessuna chiamata di rete: l'ingresso è sempre un file locale già nel formato di staging.

## Fonti citate dal mandato — stato

Nessuna è registrata né ammessa. Voci da aggiungere a `SOURCE_REGISTRY.md` solo quando si farà il blocco, con licenza
verificata riga per riga:

- **ELID Wine** — da valutare: titolare, licenza, formato, copertura non verificati in questa sessione.
- **BC Liquor Stores** — da valutare: dati commerciali di un monopolio provinciale; licenza e ammissibilità non verificate.
- **TTB (Stati Uniti)** — **in attesa di verifica legale**; nessun passo tecnico previsto finché non c'è.

Nessuno dei tre è «operativo»: non esiste alcun record reale in nessuna tabella.

## Prossimo passo ragionevole

Un blocco dedicato, dopo DATA READY (così l'impronta non è in gioco): scegliere tra l'origine `external_source` (modifica
di `catalog.wines`) e la tabella `external_wines` (preferita), poi RED/GREEN con le fixture sintetiche sopra.
