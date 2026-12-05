# Payout d'ordine irrisolti — procedura di riconciliazione

WI-EXECUTION-07. Per chi gestisce i pagamenti di Vinea. Nessun segreto in questo file.

## A che cosa si applica

Al **solo Transfer diretto d'ordine**, il percorso precedente al saldo Vinea. Un ordine pagato dopo la D1 viene
rilasciato nel saldo (`orders.balance_released_at`) e `payout_coda` lo esclude: da lì il denaro esce soltanto con un
prelievo, che ha la sua procedura (`PRELIEVI_ESITO_INCERTO_RUNBOOK.md`). In Production il 5 dicembre 2026 gli ordini
sono zero.

| `orders.payout_stato` | Significato | Ripreso da un job | Contestabile |
| --- | --- | --- | --- |
| `in_attesa` | rilascio deciso | sì, **solo** se non c'è mai stato un tentativo | sì |
| `in_corso` | reclamato; **o** esito incerto | **no** | no |
| `fallito` | rifiuto **provato** dal fornitore | no | sì |
| `trasferito` | Transfer esistente | no | no |
| `bloccato` | contestazione o rimborso | no | — |

Un ordine già tentato che rientra in `in_attesa` o `trattenuto` (contestazione risolta o respinta dopo un rifiuto) **non
rientra in coda** e `payout_prepara` risponde `tentativo_precedente`: nessun secondo Transfer parte da solo.

## Come ti accorgi

Il job dei payout fallisce a ogni giro, anche a pagamenti spenti, finché uno di questi conteggi di
`public.payout_sanita()` non è zero (vale solo con lo scheduler acceso):

| Messaggio del job | Conteggio | Che cosa fare |
| --- | --- | --- |
| Payout di ordini falliti da risolvere | `ordini_payout_falliti` | rifiutati, o già tentati e rientrati in attesa: decisione del founder, nessun ritentativo automatico |
| Payout di ordini fermi in corso o incerti | `ordini_payout_fermi` | verifica presso il fornitore, poi riconcilia |
| Ordini rimborsati con Transfer riuscito | `ordini_rimborsati_con_transfer` | denaro uscito due volte: escala |
| Payout di ordini in conflitto da verificare | `ordini_payout_in_conflitto` | vedi «Conflitti» |

Il messaggio del job elenca tutti i conteggi aperti, separati da `;`.

## Elenco degli irrisolti (sola lettura)

```sql
select o.id as ordine, o.stato, o.payout_stato, o.contestato_at is not null as contestato,
       p.amount_cents, p.currency, p.provider, p.destination_account_id, p.tentativi, p.ultimo_errore,
       p.updated_at, y.amount_refunded_cents, cardinality(p.transfer_in_conflitto) as altri_transfer
from public.orders o
join public.payouts p on p.order_id = o.id
left join public.payments y on y.order_id = o.id
where o.payout_stato in ('in_corso', 'fallito')
   or (o.payout_stato in ('in_attesa', 'trattenuto') and o.balance_released_at is null)
   or cardinality(p.transfer_in_conflitto) > 0
   or (o.payout_stato = 'trasferito' and (o.stato <> 'completato' or o.contestato_at is not null
       or o.balance_released_at is not null or y.amount_refunded_cents > 0))
order by p.updated_at;
```

## Verifica presso il fornitore

1. Dashboard Stripe → **Transfers**, filtra per la destinazione del payout e per data.
2. Cerca il Transfer con **metadata `order_id` uguale all'id dell'ordine**. Controlla importo, valuta e destinazione.
3. Se compaiono **due** Transfer per lo stesso ordine: è denaro uscito due volte. Registrali entrambi (la seconda
   chiamata risponde `conflict`) ed escala: nessuna porta li recupera.

> **NON VERIFICATO in Stripe Test Mode.** Il comportamento di Stripe descritto qui viene dalla documentazione e non è
> mai stato provato contro il fornitore.

## Riconciliare: Transfer TROVATO

```sql
select public.payout_riconcilia(
  '<id ordine letto nei metadata del Transfer>'::uuid,
  'stripe',
  'tr_...',        -- identificativo del Transfer
  <importo in centesimi letto sul Transfer>,
  'eur',           -- valuta letta sul Transfer
  'acct_...',      -- destinazione letta sul Transfer
  'Dashboard Stripe: transfer tr_... presente, ordine, importo e destinazione coincidono, verificato il <data>');
```

Scrivi ciò che **leggi sul Transfer**, non ciò che copi dalla riga del payout: è il confronto che fa da prova.

| Esito | Significato |
| --- | --- |
| `transferred` | payout e ordine `trasferito`; un solo evento. Non parte alcun Transfer nuovo |
| `transferred_conflict` | registrato, **ma** l'ordine è contestato, rimborsato, già nel saldo o un evento sta cambiando l'incasso: gestisci il conflitto |
| `duplicate` | già registrato con lo stesso identificativo; non scrive nulla |
| `conflict` | l'ordine aveva già un **altro** Transfer: il secondo è registrato in `transfer_in_conflitto` e il job resta rosso. Controlla l'identificativo **e l'ordine** prima di inviarlo: non esiste una porta che lo cancelli |
| errore | prova incoerente (ordine, importo, valuta, destinazione, provider, formato), Transfer già associato a un altro ordine o prelievo, nessun tentativo, o secondo Transfer mentre un'altra uscita aperta (payout o prelievo) ha stessa destinazione e importo: chiudi prima quella |

La riconciliazione non tocca contestazione, motivo, stato dell'ordine o rimborsi.

## Transfer NON TROVATO

**Non esiste una porta per dichiararlo**, ed è voluto. Un ordine resta `in_corso`: nessun job lo riprende, non si
paga due volte. Dopo un `fallito` la chiave di idempotenza può essere scaduta: se la verifica negativa fosse sbagliata,
un nuovo tentativo creerebbe un **secondo** Transfer. Prima di costruirla servono decisioni del founder: quale prova è
sufficiente (una ricerca incompleta non lo è), dopo quanto tempo, e se e quando ritentare.

Non chiamare `payout_registra_esito` o `payout_prepara` a mano: il primo non chiude un'incertezza con un rifiuto, il
secondo lascerebbe un reclamo che nessuno esegue.

## Rimborsi e Transfer

I rimborsi del vino **non sono avviati da Vinea**: si fanno nella dashboard del fornitore e arrivano come evento
firmato. Il database non può impedirli.

**Prima di rimborsare dalla dashboard un ordine del percorso diretto**, leggi `orders.payout_stato`:

- `in_corso` → non rimborsare finché non hai verificato il Transfer e, se esiste, riconciliato;
- `trasferito` → il rimborso è una seconda uscita: il recupero richiede una reversal, che il codice non ha;
- `in_attesa` → il job può reclamare l'ordine fra il rimborso e l'arrivo dell'evento. Rimborsa a scheduler fermo o
  attendi che l'evento porti l'ordine a `bloccato` prima del giro successivo.

Che cosa il codice garantisce:

- il reclamo non parte se il rimborso è registrato **o** un evento sta cambiando in quel momento la riga di pagamento;
- un rimborso, intero o parziale, arrivato a reclamo aperto è contato subito fra i fermi;
- rimborso e Transfer riuscito sono contati fra le doppie uscite.

Che cosa **non** garantisce: un rimborso eseguito presso il fornitore mentre il Transfer è già in volo, o prima che il
suo evento arrivi, non si può fermare dal database.

## Conflitti

`ordini_payout_in_conflitto` conta:

- un Transfer registrato su un ordine **contestato**: la contestazione va decisa. Il conflitto esce dal conteggio solo
  con `moderazione_contestazione_risolvi` e esito `risolta` (ordine `completato`). Con `respinta` l'ordine torna
  `consegnato` ma il denaro è già uscito: non può più completarsi da solo e resta contato. La sola decisione registrata
  con `moderazione_contestazione_decidi` non scrive sull'ordine, quindi il conteggio resta. In ogni caso l'ordine resta
  `trasferito` e non rientra in coda;
- un Transfer su un ordine non `completato` né `rimborsato`: stato incoerente, escala;
- un Transfer su un ordine già accreditato nel saldo Vinea: escala;
- un **secondo** Transfer, riferito dall'esecutore o dall'operatore (`payouts.transfer_in_conflitto`): denaro uscito
  due volte. Non esiste una porta che lo archivi: il job resta rosso finché non si decide come recuperare.

## Che cosa NON fare

- Non modificare stato di ordini, payout o pagamenti con SQL diretto.
- Non scrivere nella nota dati personali, credenziali o chiavi.
- Non usare un identificativo di Transfer che non hai letto presso il fornitore.

## Rimborsi Accessori

Fuori da questa procedura. I rimborsi confermati dal webhook si riconciliano da soli; quelli ambigui oltre 23 ore
(`rimborsi_accessori_da_riconciliare`) restano senza una porta di recupero.
