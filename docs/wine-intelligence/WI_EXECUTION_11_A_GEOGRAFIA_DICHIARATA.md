# WI-EXECUTION-11, blocco A — geografia dichiarata, Partner, Esplora, vendita da Cantina

Stato: **implementato e collaudato sul ramo `claude/wi-execution-11-a-geografia`** (parte da `cfd6ff6`, candidato WI-EXECUTION-09).
Non mergiato, non distribuito, nessuna migration applicata in Production. Ledger atteso dopo il merge: 175 (173 + 2).

## Il difetto di integrità (A.2)

`private.catalogo_vino_utente_completa` (WI-EXECUTION-09) completava la provenienza di una scheda utente condivisa per **chiunque**
la ritrovasse con la stessa identità (produttore, nome, annata). Un secondo utente poteva quindi fissare, in silenzio, Paese e
Regione della scheda creata da un altro. Corretto con `w.creato_da = auth.uid()`: solo il **creatore** completa la scheda.

## Cinque livelli, mai confusi

| Livello | Dove vive | Chi lo scrive |
|---|---|---|
| personale | `wine_personal_notes` (RLS solo proprietario) | l'utente |
| dichiarato | `wine_personal_notes.paese_dichiarato` + `regione_dichiarata` | l'utente, non verificato |
| scheda condivisa | `wines.paese` / `wines.regione` (chiave esterna composta) | solo il creatore, con valori canonici |
| canonico verificato | `catalog.*` | solo la promozione (non toccata) |
| proposta al curatore | `catalog.contributions` con consenso | porta del consenso, con `paese` nell'identità |

Gli stati restituiti da `private.catalogo_geografia_stato`: `nessuna`, `coincide`, `dichiarata`, `in_conflitto`. Il conflitto **non
sovrascrive** nulla: la dichiarazione resta nella nota personale. La dichiarazione più recente dello stesso proprietario sostituisce la sua precedente (è un suo dato privato, la scheda
condivisa non cambia); `cellar_nota_vino_salva` azzera il Paese dichiarato quando la regione dichiarata cambia a mano.

Le regioni omonime di Paesi diversi (Bordeaux in Francia, Toscana in Italia) restano separate perché la chiave è la coppia
`(paese, regione)`; una scheda unica per identità non cambia, cambia solo ciò che l'utente può dire di essa.

## A.3 — consenso

La dichiarazione resta sempre non verificata. Diventa proposta al curatore **solo** con il consenso al catalogo già previsto
(`p_catalogo_consenso`); senza consenso non nasce alcuna proposta (griglia 12zzza casi 45–46). La proposta porta il nome del Paese.

## A.4 — Partner

`public.scorte_partner_aggiungi` accetta `p_paese` (parametro finale opzionale; la firma storica è stata sostituita, non affiancata,
per evitare l'ambiguità PGRST203). Con `p_paese` la Regione omonima si risolve nel Paese giusto (Mosella DE contro IT). Senza
`p_paese` il comportamento storico italiano resta. Il form Partner usa lo stesso selettore Paese del wizard, senza «non identificato»:
un Partner conosce il Paese del prodotto che mette in catalogo.

## A.5 — Esplora

`public_listings` espone `wine_paese` (migration `20261213110000`, stessa definizione con una colonna in più, `security_invoker = off`,
`security_barrier = true`: eccezione lint 0010 già accettata). Il filtro per Paese e la Regione dipendente dal Paese vivono in
`frontend-next/src/lib/esplora/filtri.ts` (`paesiPresenti`, `regioniPresentiPerPaese`, `corrispondeProvenienza`,
`risolviProvenienzaIniziale`). Compatibilità: `/esplora?regione=Toscana` continua a funzionare (Paese dedotto se la regione è
univoca); `/esplora?paese=FR` è nuovo. Ordine di rilascio consigliato: la migration prima del frontend. Se il frontend va in linea prima, le
letture di `public_listings` (Esplora, scheda annuncio, profilo pubblico) ripiegano senza `wine_paese` sull'errore 42703 e il
filtro Paese si spegne, senza perdere annunci (test `listing-service-paese.test.ts`).

## A.6 — vendita di una bottiglia con provenienza incompleta

Il wizard blocca `pubblica` prima del database quando la bottiglia viene dalla Cantina ed è senza Paese o Regione, e mostra il
pannello «Manca la provenienza di questa bottiglia». La porta `public.cellar_vino_provenienza_completa(p_wine_slug, p_paese,
p_regione)` (solo `authenticated`, l'utente deve possedere una bottiglia di quel vino, limite 20 chiamate/60 s): se l'utente è il
creatore completa la scheda, altrimenti scrive la nota dichiarata. Le guardie del database restano: il blocco del DB è la seconda
linea, non sostituita.

## Limite noto: la scheda di un altro utente resta incompleta

Se la scheda condivisa l'ha creata un altro utente senza Paese o Regione, chi non è il creatore non può completarla: la sua
indicazione resta nota privata (anche per il Partner) e arriva al curatore solo con il consenso. Finché il creatore o la
curatela non la completano, quella scheda non è vendibile da altri (la guardia del database resta). Il pannello «Manca la
provenienza» lo dice dopo il salvataggio. Manca una **porta di correzione per curatela o creatore** della provenienza già
scritta: è la decisione residua 1 di WI-EXECUTION-09, non costruita qui e da decidere (nessuna ipotesi sulla policy).

Revisione indipendente (sicurezza e codice, sola lettura), corretto: lettura tollerante di `wine_paese`, nota privata del
Partner, stato account nella porta di completamento, coerenza di `cellar_nota_vino_salva`, errore e «Riprova» nel caricamento
della geografia (Partner e pannello), messaggi Partner veritieri, stato persistente nel pannello. Non fatto: test sul hook
`useSellWizard` e sul componente Esplora con omonime (coperti da funzioni pure e dal browser); rimozione del codice legacy
`risolviRegioneIniziale` in `filtri.ts` (resta con i suoi test).

## A.7 — caratteri internazionali

Non è stata modificata `vini_normalizza` né `wines_search_key`: cambiarle altera l'impronta della promozione
(`64e038526a78f44070a54498fd0ff607`, digest `b352be426a3a32762fb7fa5140b7ee88`) e invaliderebbe DATA READY. La griglia `wi008a`
(impronta e dipendenze) passa 39/39. **Limite documentato**: la normalizzazione del catalogo non traslittera tutti i caratteri non
latini; la ricerca di un nome in greco, cirillico o caratteri CJK resta per corrispondenza esatta. Si affronta dopo DATA READY, con
una nuova versione della regola e un nuovo digest.

## Prove

- Griglia DB `12zzza`: **55/55** (casi 35 e 39–55 nuovi o riscritti), su reset pulito con 175 migration. RED prima delle correzioni,
  GREEN dopo.
- Griglie toccate dalle porte modificate, tutte verdi sul banco: 12z 23/23, 12za 34/34, 12zb 33/33, 12zd 15/15, 12zf 15/15, 12zg 18/18,
  12zu 34/34, 12zv 34/34, 12x 38/38, 12y 33/33, 12zr 25/25, wi005b 34/34, wi006b 28/28, wi007 30/30, wi007b 30/30, wi008a 39/39,
  wi008b 25/25, wi008c 43/43, wi008e 25/25, wi011 57/57, wi016 64/64, wiprj01 9/9, 12zs 153/153, 12zy 246/246, 12zz 13/13.
- Frontend `frontend-next`: lint 0 errori, typecheck, `bun run test` **4503 pass / 0 fail**, build. `MIN_TESTS` alzato a **4490**
  (era 4373 su `main`, 4465 sul ramo 09 con i due test di contratto non allineati).
- Browser (Playwright, stack E2E isolato `vinea_e2e`): `geografia-internazionale` 19/19 sui tre progetti; con i due casi nuovi
  `@cross` (vendita da Cantina incompleta, filtro Esplora per Paese) 6/6 su desktop, 375 px e WebKit; suite allargata
  (catalogo-ciclo-vita, ricerca-canonica, ux-fix-03, ux-a11y, marketplace-vino, vendi-foto-percorsi, ricerca-vini, geografia) **114/114**.
- Non coperto dal browser: il form Partner (coperto da griglia DB e test di servizio, non da Playwright).

## Chiarimento F-08b

I messaggi «SUPERATA» sulla verifica F-08b riguardavano gli **archivi sintetici** usati dai controlli (restore di CI con dati
sintetici). **Non** erano una verifica del backup di Production, che resta non verificato fino all'evidenza del founder.
