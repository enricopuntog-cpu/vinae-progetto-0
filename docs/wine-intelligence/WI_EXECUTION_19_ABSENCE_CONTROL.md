# WI-EXECUTION-19 / D — controllo di assenza (dead-man's switch)

Stato: **predisposto e simulato, non attivato.** Nessun account, servizio, credenziale, abbonamento o email è stato creato né usato. Il
disegno riusa quanto esiste: `tools/company-brain/lib/presenza.mjs` (segnale di presenza), `osservatore.mjs`, il workflow
`technical-heartbeat.yml` (VPM-022C-OBS-01) e il capitolo «Avviatore puntuale e controllo di assenza» di [`VPM_022C_OBS_01.md`](../VPM_022C_OBS_01.md).
L'heartbeat tecnico dei pagamenti non è stato ridisegnato.

## Il caso da coprire

Scheduler (che accoda i giri) **e** osservatore (che li giudica) fermi nello stesso momento. Ognuno dei due, da solo, è già visto dall'altro
(`valutaHeartbeat`: giro pianificato in ritardo, Sentinel ferma, agente acceso senza battito → osservatore rosso; osservatore fermo → Sentinel
lo vede come `osservatore_esterno` a fonte accesa). Se tacciono insieme nessuno dei due avvisa: serve qualcuno **fuori** da entrambi che si
accorga del silenzio.

## GitHub Actions, valutato per primo — non basta e non si dichiara garantito

| Aspetto | Misura / fatto | Conseguenza |
|---|---|---|
| Frequenza | Il workflow `technical-heartbeat` è pianificato a `17,47 * * * *` (48 volte al giorno) e gira «circa una o due volte» all'ora | la frequenza dichiarata non è una garanzia |
| Ritardi osservati | Per il job dei payout (stesso meccanismo) fra il 24/11 e il 4/12 GitHub ha eseguito con intervalli da 6 a 28 ore contro un periodo di 6 | una tolleranza che regga GitHub sarebbe di ore: un allarme tardivo di ore non è un controllo di assenza |
| Indipendenza da Railway e Supabase | sì | punto di forza |
| Indipendenza da GitHub | **no**: l'osservatore indipendente già gira lì (`brain-signals`) | un fermo di GitHub, o un workflow pianificato disattivato, spegne il controllo insieme a ciò che dovrebbe sorvegliare |
| Canale | issue del bot + notifica GitHub al founder | dipende dalle impostazioni di notifica del founder, non verificabili da qui |
| Costo | 0 (repository pubblico) | — |

Conclusione: GitHub resta un controllo utile e già attivo per i guasti **singoli** (osservatore rosso → job rosso → issue), ma non può essere
il riferimento per l'assenza simultanea. Non si modifica il workflow esistente e non si alza nessuna soglia.

## Configurazione raccomandata

**Osservatore su Railway (cron `*/30 * * * *`, servizio dedicato come da VPM_022C_OBS_01) + controllo di assenza esterno Healthchecks.io «Hobbyist» + casella email dedicata del founder.**

| Voce | Valore |
|---|---|
| Indipendenza | il controllo gira su un fornitore diverso da Railway, Supabase e GitHub; se Railway cade, osservatore e worker tacciono, il segnale non arriva e l'avviso parte dall'esterno |
| Segnale | una GET `https` senza corpo né intestazioni aggiunte da noi (restano quelle predefinite del client HTTP), timeout 10 s, nessun reindirizzamento, **solo a esito verde** (`presenzaSeVerde`); l'indirizzo vale come un segreto e non entra mai in log o uscite |
| Frequenza | un segnale per giro, cioè ogni 30 minuti |
| Periodo e tolleranza | periodo 30 min, tolleranza 30 min (`CONTROLLO_OSSERVATORE`); avviso dopo 61 minuti senza segnale. La tolleranza copre uno slittamento del cron Railway (minuti) e un giro saltato; due giri persi di fila avvisano |
| Rilevazione dell'assenza | il fornitore conta dal segnale più recente; nessun segnale entro periodo + tolleranza = assente |
| Anche il rosso avvisa | a osservatore rosso (heartbeat fermo, Sentinel parziale, worker muto, lettura illeggibile, **non configurato**) il segnale non parte: dopo 61 minuti **dall'ultimo segnale ricevuto** l'assenza avvisa (un controllo che non ha **mai** ricevuto un segnale resta «in attesa» e **non avvisa**: vedi la prova di attivazione), oltre al job rosso e all'issue esistenti |
| Fallimento del monitor stesso | **non rilevabile in modo garantito**: il fornitore non dichiara SLA (verificato 5/12). Compensazioni: (1) l'osservatore stampa a ogni giro un JSON con il campo `presenza` (`consegnato`, `non_consegnato`, `non_dovuta`, `non_configurato`, `rifiutato`; il formato `presenza=…` esiste solo nel job dei payout), quindi un indirizzo che non risponde si vede nei log del servizio; (2) prova di assenza deliberata all'accensione e poi ogni trimestre (togliere il cron per una finestra e verificare che l'email arrivi davvero); (3) il rischio residuo — fornitore muto e Railway fermo nello stesso momento — è dichiarato e accettato |
| Escalation | il piano gratuito invia un avviso per episodio e uno al ritorno, **senza ripetizioni**: l'escalation ogni 30 minuti della politica P0 non è ottenibile dal fornitore. La si ottiene con le regole della casella dedicata sul telefono del founder (suoneria/notifica persistente per i messaggi del controllo); senza quelle regole l'avviso è uno solo |
| Deduplica | per episodio: un solo avviso di assenza e un solo avviso di ripresa (provato in `tools/company-brain/test/assenza.test.mjs`); un episodio nuovo dopo la ripresa è un altro avviso |
| Canale | **casella email dedicata del founder** (non la personale), inoltre l'issue GitHub esistente per i guasti singoli |
| Dati inviati | nessuno nel corpo; il fornitore conserva IP e user agent del chiamante (Railway) e l'istante; nessun identificativo Vinea, nessun conteggio |
| Costo corrente verificato | 0 USD/mese (piano «Hobbyist», 20 controlli, verificato il 5/12 su prezzi e FAQ; ne servono 2: osservatore, e l'avviatore dei payout solo quando sarà attivato). Railway: il cron è compreso nel consumo del piano esistente. **Da riconfermare dal founder alla creazione dell'account**: prezzi e condizioni cambiano |
| Disattivazione | rimuovere `VINEA_PRESENZA_URL` dal servizio (il segnale non parte più, il controllo avviserà: va messo in pausa o cancellato anche lì) e togliere il cron; senza l'indirizzo `osservatore.mjs` resta funzionante |
| Cosa NON copre | il ritardo dei payout (richiede l'avviatore puntuale, decisione separata); il fermo del fornitore del controllo; un osservatore verde che giudica male (lo stesso `valutaHeartbeat` è provato dai test esistenti) |

Politica P0–P3 per questo controllo (coerente con `COMPANY_BRAIN.md` §10.5):

| Livello | Evento | Canale e azione |
|---|---|---|
| P0 | nessun segnale oltre periodo + tolleranza (scheduler e osservatore silenziosi, o Railway fermo) | email del controllo alla casella dedicata; il founder verifica Railway e lo stato del brain; l'escalation dipende dalle regole del telefono |
| P1 | osservatore rosso con segnale assente per una causa nota (job GitHub rosso, issue aperta) | issue GitHub con i codici chiusi; un solo caso per incidente correlato |
| P2 | `presenza=non_consegnato` ripetuto nei log del servizio con osservatore verde (fornitore o rete) | riepilogo al massimo ogni 24 ore, verifica dell'indirizzo |
| P3 | un giro in tolleranza che poi rientra | nessuna notifica |

## Alternativa

**Solo GitHub e casella dedicata, senza fornitore esterno:** un secondo workflow pianificato che, via API di GitHub, controlla l'età dell'ultima
corsa riuscita di `technical-heartbeat` e dell'osservatore e apre un'issue; avviso alla casella dedicata del founder con la stessa politica P0–P3.
Costo zero, nessun account nuovo, nessun segnale da implementare. **Limiti dichiarati:** dipende da GitHub quanto l'osservatore (non copre un fermo di
GitHub né un workflow disattivato), i ritardi di ore di GitHub impongono una tolleranza di ore, e l'avviso resta un'issue con notifica configurata dal
founder. È la scelta se il founder non vuole aprire un account esterno; non chiude il caso «tutto fermo insieme a GitHub».

## Simulazione del contratto (eseguita)

`tools/company-brain/lib/assenza.mjs` e `tools/company-brain/test/assenza.test.mjs` (gate `node --test tools/company-brain/test/*.test.mjs`, già in CI):
finestra (ok ≤ 30 min, tolleranza fino a 60, assente oltre), assenza simultanea → un solo avviso, ritorno e nuovo episodio, ritardo del cron dentro la
tolleranza, giro saltato (uno sì, due no), segnali duplicati o a raffica, orologio sballato (segnale nel futuro: non vale come presenza), osservatore
rosso → segnale non inviato, invio non consegnato → assenza, indirizzo mai in uscita, non configurato → nessun falso verde. Non è una prova del
fornitore reale: **nessun segnale è mai stato inviato a un servizio vero.**

## Accensione

**La sequenza esatta, con chi fa che cosa, è in [`WI_ACTIVATION_01_SEQUENZA.md`](WI_ACTIVATION_01_SEQUENZA.md) §5 Fase 1–2** (scheduler → login e servizio dell'osservatore → account e controllo
Healthchecks.io con periodo 30 minuti e tolleranza 30 minuti → inserimento privato dell'indirizzo come ultima variabile → primo segnale **verde e vero** → prova deliberata di assenza di 61 minuti → ricezione
dell'email → ripristino). Punti fissati qui:

- L'osservatore ha un login **proprio** (`brain_monitor_read`, `VINEA_OBSERVER_DATABASE_URL`), diverso da quello del Data Quality; l'eventuale mittente di battiti (`brain_ingest`, `VINEA_INGEST_DATABASE_URL`) è un terzo login, facoltativo.
- Il primo segnale deve nascere da un osservatore verde (scheduler visto, Sentinel completa, nessun agente muto): senza scheduler installato l'osservatore è rosso e il controllo resta «in attesa», che **non avvisa**.
  Perciò lo scheduler (Fase 1) precede l'armamento del controllo, e nessun segnale si invia a mano.
- Fornitore (verificato il 10/12): Hobbyist 0 USD, 20 controlli; nessun SLA («multi-hour or even multi-day outages are possible»), nessun DPA firmato, dati in Germania, avviso per episodio; nessuna pagina vieta o consente espressamente l'uso aziendale del piano gratuito (l'FAQ lo cita come esempio).

Finché non sono fatte, l'assenza simultanea **non è coperta**: è un residuo bloccante per OPERATIONAL READY, non per BUILD READY.
