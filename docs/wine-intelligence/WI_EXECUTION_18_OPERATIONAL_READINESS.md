# WI-EXECUTION-18 — Operational readiness (mandato CTO, 9 dicembre 2026)

Documento per fasi. Ogni fase si consolida in una release autonoma; questo file riporta solo ciò che è stato **verificato**.
Dati sintetici; nessuna fonte, prezzo o dato reale in Production; DATA READY resta sospesa.

## Fase A — ciclo delle revisioni delle proposte da fonte

Migration additive `20261221100000_wi_execution_18_a_ciclo_revisioni.sql` e `20261221110000_wi_execution_18_a2_sostegno_varianti.sql`
(ledger atteso 193). Griglie `wi018a` (17), `wi018a2` (17), concorrenza `wi018a_concorrenza.sh` (14, sessioni PostgreSQL separate).

### A — difetti corretti (RED sul banco prima, GREEN dopo)

1. Una proposta si bloccava bene quando il record cambiava, ma **non nasceva mai** una proposta per la revisione aggiornata: la
   deduplicazione usava il riferimento stabile del record. Ora esiste il registro `source_proposal_revisions` (una riga per impronta
   vista di un record): una revisione identica non produce doppioni, una che cambia ciò che si propone fa nascere una proposta nuova e
   **supera** le precedenti aperte (ritirate, storico conservato, non più approvabili, task chiuso dalla regola esistente).
2. Il riesame non aveva cursore: oltre il limite le proposte non venivano viste. Ora `next_after`.
3. L'approvazione leggeva l'attualità senza lock: un aggiornamento o una revoca concorrenti potevano concludersi tra controllo e
   scrittura. Ordine dei lock ovunque: **fonte → record → proposta**.
4. «Crea» o «collega altrove» su un record già legato a un'altra identità finiva in una violazione di unicità incomprensibile: ora
   errore `55000` con il nome dell'identità; collegare alla stessa identità resta consentito.
5. Un record con soli attributi incrementali (denominazione, tipologia, formato, vitigni) non produceva proposta; l'approvazione non
   inventa mai un'annata. Gli attributi diventano rivendicazioni **proposte** (mai accettate) solo con la decisione del curatore.

### A.3 — revisioni ripristinate

- Il record torna a un'impronta **ancora valida**: la proposta si riapre (le altre aperte sono superate), nessuna nuova.
- Il record torna a un'impronta **già decisa** (respinta compresa): la decisione resta, nulla si riapre né nasce; le proposte aperte
  intermedie sono superate. Un rifiuto non si riapre senza evidenza nuova (`wi018a2` 31).
- Task: chiuso dalla regola mentre la proposta è superata; riaperta la proposta, torna in coda **una volta** e la seconda esecuzione non
  duplica (`wi018a2` 32).

### A.2 — annate, formati ed evidenze ritirate

Difetto: annata e formato creati dalla decisione del curatore restavano presentati (ricerca per annata/formato, scheda, barcode,
contesto del Sommelier) come verificati dopo il ritiro del record o la revoca della fonte.

Modello (nessun registro nuovo): il sostegno di una fonte è l'evidenza esistente — la proposta approvata (`resolved_vintage_id`,
`resolved_format_id`), `source_proposal_evidence` e le sottomissioni `src:<fonte>:<record>` delle altre fonti che hanno proposto la
stessa identità (le proposte con la stessa impronta d'identità sono **condivise** fra le fonti). La conferma indipendente del curatore è
un'unica rivendicazione accettata `vintage_documented`/`format_documented` (l'indice `attribute_claims_one_accepted` ne ammette una per
soggetto). Regola, letta dal vivo (nessun lavoro in blocco):

| variante | presentata come verificata |
|---|---|
| nata per altra via (curatore, LWIN), senza proposte di fonte alle spalle | sì, sempre |
| confermata dal curatore (prima, o dopo la fonte con `catalogo_admin_azione`) | sì |
| sostenuta da ≥ 1 proposta approvata con fonte autorizzata e record vivo (evidenza o sottomissione) | sì |
| solo evidenze ritirate o revocate | **no**; la riga resta, riappare se il record torna |

Lettori che usano `catalog.variant_documented` / `catalog.format_documented`: ricerca per caratteristiche (annata/formato),
`vini_canonici_scheda`, `vini_per_codice` (un codice ancorato a una variante non sostenuta non risponde), contesto
`vino_canonico_documentazione`, `vino_collegato_documentazione`; la vista del curatore (`catalogo_admin_vino`) mostra `sostenuta` /
`sostenuto` invece di nasconderla. Nulla si cancella: identità, annate, formati, collegamenti a vini pubblici (`wine_links`) e
bottiglie degli utenti restano.

Casi provati (`wi018a2`): unica fonte ritirata · seconda fonte valida · conferma indipendente del curatore (annata sì, formato no) ·
variante preesistente del curatore (conferma di base registrata prima della fonte) · formato senza annata (nessuna variante creata,
dichiarazione superata al ritiro) · ripristino del record · revoca della seconda fonte · riga e collegamento conservati ·
revoca concorrente (`wi018a_concorrenza.sh`).

**Limite noto.** Se una revisione successiva del record cambia l'annata, la variante approvata resta sostenuta dal record finché
questo vive; la nuova annata chiede una nuova decisione del curatore (la vecchia proposta è già superata).

### Concorrenza e pulizia dei test

La prima versione del test di concorrenza falliva alla seconda corsa (`profiles_pkey`): la pulizia cancellava `auth.users` con
`session_replication_role = replica`, che sospende anche le chiavi esterne a cascata e lasciava il **profilo orfano**. Ora la pulizia
(`pulisci_fixture`) è circoscritta ai soli dati sintetici (fonte `SINT-CONC`, utente `18a…c0ad1`, nomi «Conc…», eventi per attore),
cancella l'utente senza sospendere i trigger, **gira anche all'ingresso** (residui di una corsa interrotta) e verifica a fine corsa
conteggi di ogni tabella `catalog`, profilo, ruolo ed eventi. Provate: due corse consecutive e una corsa dopo `SIGKILL` a metà prova.
Nessun trigger applicativo (`handle_new_user`) è disattivato.

### Sicurezza

Le sei funzioni nuove di A.2 e le cinque di A sono definer **interne senza EXECUTE** per i ruoli applicativi; il riesame e il
generatore restano porte del curatore. Impronta della promozione LWIN `64e038526a78f44070a54498fd0ff607` invariata (verificata in
`wi018a` 17 e `wi018a2` 33), proiezione e promozione spente. Le griglie storiche 12zy/12zs (elenco chiuso delle definer) sono state
aggiornate con le firme nuove.

### Revisione indipendente della Fase A (correzioni applicate)

Letture non ancorate (revisore di codice, audit di sicurezza) sul diff completo. Corretti nella stessa release, con prova (`wi018a2` 34–36):

- **Proposta condivisa fra fonti.** Se cambia solo il record di una fonte, la proposta non si ritira più: se un altro record vivo di una fonte
  autorizzata la dichiara ancora (sottomissione `src:`), l'evidenza passa a quel record (stato corrente, nessun attributo) e la proposta
  resta approvabile (34).
- **Dati documentati e finestra.** `dati_documentati` non mostra più una rivendicazione su un'annata non sostenuta né una legata a un record
  di fonte ritirato; su un'annata sostenuta resta (35).
- **Generatore e import.** Il record si rilegge con `FOR SHARE SKIP LOCKED`: un import che lo tiene in scrittura non provoca attesa né stallo,
  il record è contato in `skipped_busy_or_removed` e ripreso alla corsa successiva.
- **Volume non intero o enorme** (`750.5`, `1e12`): non entra negli attributi, la corsa non si ferma e il cursore avanza (36).
- **Denominazione e tipologia** si propongono come arricchimento solo dove il canonico è vuoto (i vocabolari di fonte e canonico non coincidono:
  «Red» / «Still» non sono informazione nuova).
- Il ramo «aperta e aggiornata» azzera `superseded_by`; il controllo del legame confronta le identità **effettive** (vino fuso);
  la conferma del curatore richiede VINEA-CURATORE autorizzata e lascia un evento di audit (`variant_confirmed`).
- Pulizia della concorrenza circoscritta a «Conc Vino %» / «Conc Cantina %», destinazione loopback letta dopo l'ultima `@`.

**Limiti noti, non corretti in questa release** (nessuna perdita di dati; il curatore vede sempre lo stato):
1. Il sostegno di una variante non confronta il contenuto: se una revisione cambia l'annata, la variante già approvata resta sostenuta
   finché il record vive (vedi sopra). Il registro `source_proposal_revisions` permetterebbe di legarlo all'impronta corrente.
2. Dopo la prima decisione su un'identità, una revisione che aggiunge **solo** attributi (stessa impronta d'identità) è un'esistente
   decisa e non genera una nuova proposta di arricchimento.
3. Un record che torna a un'impronta valida può riaprire una proposta superata anche se una successiva sullo stesso record è stata decisa;
   il curatore può rifiutarla.
4. Il declassamento delle rivendicazioni di un record ritirato è a lotti nel riesame; la lettura (scheda, contesto) è invece dal vivo.
5. Le osservazioni di prezzo già collegate a un'annata non più sostenuta restano nel confronto (decisione del curatore).
6. Per le varianti nate prima di questa release da proposte di fonte (WI-17) la conferma indipendente non esiste: in Production non c'è alcun
   dato reale, ma su un catalogo popolato andrebbe fatta una passata di curatela.
