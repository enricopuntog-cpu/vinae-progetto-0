# Hosting: da Netlify a Railway con Cloudflare (INFRA-01)

Stato al 30 novembre 2026. **La migrazione non è conclusa: il dominio è ancora servito da Netlify.** Legenda:
**verificato** (misurato in questo lavoro), **documentato** (letto nella documentazione ufficiale il 30/11),
**non verificato**. La regola sui segreti è in `CLAUDE.md`; le chiavi in `docs/SECRETS_PRODUCTION.md`. Nei passi
«founder» il valore di un segreto lo digita solo il founder, nella piattaforma di destinazione.

## 0. Stato al 4 dicembre 2026 (INFRA-01, ultimi interventi tecnici)

Questa sezione **supera** le affermazioni di stato datate 30/11 più sotto e quelle del 3/12 che sostituisce;
procedura e motivi restano validi.

**Aggiornamento del 5/12 (WI-EXECUTION-03), supera le due voci su Railway e sull'informativa qui sotto:**

- `vinea-web` è fissato su `b1464aa5fde674623d7d4a2c756c4d2c6d4cdbe7` (deploy `d166bf42`, SUCCESS il 5/12 03:32 UTC).
  Ritorno: deploy `6e584bf6` (`8bb55b5`). Aggiornato col connettore, ripetendo il collegamento della sorgente con il
  nuovo `commitSha`; Root Directory, healthcheck, limiti e regione invariati; nessun dominio né TCP proxy.
- `/legale` nomina Railway e Cloudflare (resta bozza): la condizione 1 del cutover è soddisfatta.
- La sonda sull'upload va fatta **come un browser**: con `Origin` del sito **e** `Sec-Fetch-Site: same-origin`,
  parametri validi e nessuna sessione risponde 401; da un'origine estranea 403. Senza `Sec-Fetch-Site` il confronto è
  con `AUTH_REDIRECT_ORIGIN` (l'apice) e risponde 403: non è un guasto.
- La callback senza codice rimanda all'apice, come previsto fino al cutover.
- Condizione 2 (upload pubblico riuscito) **ancora aperta**.

**Verificato il 4/12, in sola lettura o con richieste anonime:**

- Railway: invariato. `vinea-web` serve `057944a` (deploy `90caed92` del 3/12); i merge `967ebf7` e `ac88064` **non**
  hanno avviato un deploy. La pagina `/legale` di `nuovo.` mostra ancora la versione del 18 settembre, con Netlify.
- `nuovo.vineawineclub.com`: `/api/health` 200. Un `POST` anonimo a `/api/media-pubblici` con l'origine giusta
  risponde 401 (il controllo d'origine passa), da un'origine estranea 403.
- Netlify: i deploy `6b0d479e…` e `6b0cc11b…` e le anteprime di #334 e #335 rispondono **404**; il deploy pubblicato
  risponde 200; #335 è chiusa. La restrizione della variabile e l'impostazione delle Deploy Preview **non sono
  verificabili** senza leggere valori.
- Supabase: le sei Edge Function sono ridistribuite da `ac88064` con le stesse impronte collaudate sulla Preview
  (`SECRETS_PRODUCTION.md` §5.1); `VINEA_USE_NEW_SUPABASE_KEYS` non è stato impostato da un agente.

**Del 3/12, non riletto oggi:** un solo progetto Railway senza domini né TCP proxy, replica ad Amsterdam; delega DNS
su Cloudflare, record di posta 13/13, apice ancora su Netlify; «Wait for CI» non verificato.

**Condizioni per il cutover (fase F):**

1. l'informativa aggiornata (mergiata con #343, resta una **bozza**) presente sul deploy Railway: con il commit
   fissato serve un deploy esplicito di `ac88064` o successivo;
2. un upload **pubblico** riuscito su `nuovo.` (`SECRETS_PRODUCTION.md` §6.1);
3. «Wait for CI» e autodeploy controllati nel pannello e scelti di proposito;
4. limiti Auth letti nel pannello e regola del §12 applicata, oppure rischio accettato;
5. durante l'osservazione non contare sull'heartbeat GitHub, che oggi gira circa una volta al giorno
   (`VPM_022C_OBS_01.md`): servono controlli manuali o un monitor esterno già disponibile.

Il cutover ha anche un limite di data: le chiavi legacy usate dal sito Netlify valgono fino alla fine del 2026
(`SECRETS_PRODUCTION.md` §6).

## 1. Architettura raccomandata

```
browser ──HTTPS──▶ Cloudflare (Free: DNS, CDN, WAF gestito, DDoS, certificato)
                        │ tunnel cifrato, aperto dall'interno
                        ▼
        Railway, un solo progetto, un solo ambiente, regione UE (Amsterdam)
          vinea-tunnel  (cloudflared)  ──rete privata──▶  vinea-web:3000  (immagine frontend-next)
                                                              │
                                                              ▼
                                                     Supabase eu-west-1 (invariato)
status.vineawineclub.com ──▶ Cloudflare Pages `vinea-status` (invariato)
```

**Perché il tunnel e non un dominio Railway pubblico.**

- L'origine non ha alcun indirizzo pubblico: WAF e protezione DDoS non si aggirano chiamando Railway direttamente.
- Nessun compromesso TLS. Per un dominio dietro il proxy, la documentazione Railway dice che il certificato del proprio
  dominio può non essere emesso e che il traffico userebbe il certificato `*.up.railway.app`; con il tunnel il problema
  non esiste e la modalità SSL della zona **non si abbassa** (lasciare «Full (strict)»).
- Non consuma i 2 domini personalizzati per servizio del piano Hobby (documentato).
- Costo: un secondo servizio piccolo (§10). Alternativa se non si vuole: dominio personalizzato su Railway, con
  l'origine raggiungibile da Internet. Non raccomandata.

Il **Company Brain** resta fuori: se e quando si attiverà, sarà un servizio Railway separato, con la propria immagine
(`tools/company-brain/Dockerfile`) e le proprie credenziali, in un progetto o ambiente che non vede quelle del sito.
Nessun worker, scheduler o agente è stato creato o avviato.

## 2. Che cosa esiste nel repository

| File | Ruolo |
|---|---|
| `frontend-next/Dockerfile`, `.dockerignore` | immagine riproducibile: Node 22, Bun 1.3.14, basi fissate per digest, output standalone, utente non root, healthcheck, SIGTERM |
| `frontend-next/next.config.ts` | standalone solo con `VINEA_BUILD_STANDALONE=true`; trasferite da Netlify l'eccezione `/brand/*` e il 301 di `www` |
| `frontend-next/src/lib/infra/container-contratto.test.ts` | in CI: nessun `ARG` segreto, nessuna variabile pubblica dimenticata |
| `frontend-next/scripts/controlla-variabili-pubbliche.mjs` | la build si ferma se una variabile pubblica contiene una credenziale server |
| `.github/scripts/container-smoke.mjs`, `workflows/container.yml` | collaudo del contenitore in esecuzione, con soli valori sintetici |
| `frontend-next/scripts/e2e-serve-container.mjs` | `E2E_CONTENITORE=1`: la suite browser contro l'immagine |
| `tools/infra/vineawineclub.com.zone`, `verifica-dns.mjs` | backup dei record pubblici e controllo di parità |

Non c'è un `railway.json`: la «Config as Code» di Railway è deprecata, non è disponibile ai servizi nuovi e termina il
1° gennaio 2027 (documentato). Bastano il Dockerfile e le impostazioni del §4.

**Trasferito da Netlify** e **non trasferito**:

| Oggi su Netlify | Nel nuovo runtime |
|---|---|
| header di sicurezza | già in `next.config.ts` e nel Proxy; invariati |
| eccezione `/brand/*` (logo delle email) | **era solo in `netlify.toml`**: ora anche in `next.config.ts`. Senza, il server autonomo serve `same-origin` (provato in rosso) |
| 301 `www` → apice | `next.config.ts` (verificato nel contenitore); in più si può usare una Redirect Rule Cloudflare, non necessaria |
| origine dei redirect da `URL` | `AUTH_REDIRECT_ORIGIN`; senza, in produzione si fallisce chiusi |
| `URL` per le anteprime social | ripiego su `AUTH_REDIRECT_ORIGIN` |
| `Netlify-CDN-Cache-Control` | innocuo altrove; resta fino alla dismissione. Le pagine hanno `private, no-store` |
| ottimizzazione immagini della CDN | `sharp` nel processo (verificato) |
| limite della piattaforma sul corpo delle richieste | Cloudflare Free ammette 100 MB: il webhook di pagamento ora legge a flusso e si ferma a 1 MB (upload ed eventi lo facevano già) |
| comando `ignore` | non serve: su Railway le anteprime restano disattivate |

## 3. Variabili del servizio `vinea-web`

Le `NEXT_PUBLIC_*` servono **in build e in esecuzione** (una route le legge a runtime). Il Dockerfile dichiara solo
quelle: nessun'altra variabile raggiunge la build, l'immagine o il bundle (verificato con una sentinella).

I **valori dei flag devono copiare quelli di Production su Netlify**: nessun agente li ha letti. La colonna «atteso» è
la configurazione documentata in `BETA_NETLIFY.md`; dove il pannello Netlify differisce, decide il founder.

| Variabile | Quando | Segreta | Valore |
|---|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | build + run | no | URL del progetto `pijnmcllmfgjmgsvtcej` |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | build + run | no | la **publishable key** nuova (il nome resta) |
| `NEXT_PUBLIC_AI_UI_ENABLED` / `_AI_ACTIONS_ENABLED` | build + run | no | atteso `true` / `false` |
| `NEXT_PUBLIC_PHASE_7_PAYMENTS_ENABLED` / `_PAYMENT_ACTIONS_ENABLED` | build + run | no | atteso `true` / `false` |
| `NEXT_PUBLIC_PACKAGING_ENABLED`, `NEXT_PUBLIC_DEMO_UI_ENABLED` | build + run | no | atteso `true`, `false` |
| `NEXT_PUBLIC_CLUBS_ENABLED`, `_ACCESSORI_ENABLED`, `_ACCESSORI_NAV_MOBILE`, `_MARKET_VALIDATION_ENABLED` | build + run | no | come su Netlify; assente = spento |
| `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`, `NEXT_PUBLIC_AUTH_TURNSTILE_SITE_KEY` | build + run | no | come su Netlify; assente = non usata |
| `CLUBS_ENABLED`, `ACCESSORI_ENABLED`, `ACCESSORI_LOGISTICA_ENABLED`, `ACCESSORI_ORDINI_ENABLED`, `PACKAGING_ENABLED`, `MARKET_VALIDATION_ENABLED`, `MARKET_VALIDATION_QUESTIONNAIRE_V2_ENABLED`, `MARKET_VALIDATION_SHIPPING_FEE_CENTS` | run | no | come su Netlify; assente = spento |
| `PAYMENTS_ENABLED` | run | no | `false` |
| `AUTH_REDIRECT_ORIGIN` | run | no | `https://vineawineclub.com` |
| `PORT` | run | no | `3000` (fisso: è l'indirizzo che usa il tunnel) |
| `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` | piattaforma | no | `30` |
| `SUPABASE_SERVICE_ROLE_KEY` | **run** | **sì, Sealed** | una **secret key nuova** `sb_secret_`, creata solo per questo servizio. Il nome della variabile non cambia. **Mai** la `service_role` legacy copiata da Netlify |
| `STRIPE_WEBHOOK_SECRET` | run | sì, Sealed | **non inserirla** finché i pagamenti sono spenti |
| `MEDIA_MAINTENANCE_TOKEN` / `_ENABLED` | run | sì, Sealed | non inserirle: manutenzione spenta |

`AI_ENABLED`, `OPENAI_API_KEY` e le chiavi Stripe delle Edge Function **non** appartengono a Railway: stanno in
Supabase e non cambiano. Nel servizio `vinea-tunnel` l'unica variabile è `TUNNEL_TOKEN`, Sealed.

Sealed Variables (documentato): il valore arriva a build e deploy, non è più leggibile da pannello, API e CLI, non si
può «de-sigillare» e **non** viene copiato negli ambienti PR o duplicati. La documentazione non dice a quale piano
appartengano: **verificare nel pannello Hobby prima di inserire il segreto**.

## 4. Railway: preparazione (founder o agente con il connettore Railway)

**Confine per gli agenti.** Variabili e token del tunnel li inserisce **solo il founder**. Un agente, con connettore, CLI
o browser, non usa strumenti che leggono o restituiscono variabili, non apre né fotografa le pagine delle variabili o
del token e, mentre il founder inserisce un segreto, non guarda quella schermata. Se `TUNNEL_TOKEN` si espone va
sostituito subito: chi lo ha può collegare un proprio connettore e ricevere traffico del sito.

In questa sessione il connettore Railway **non risulta collegato** (registro: `connected: false`), quindi nessun
progetto, servizio o account Railway è stato letto o creato. Prima di creare, **controllare che non esista già un
progetto Vinea**.

1. Piano **Hobby** (acquisto: founder). Impostare soft limit e hard limit (§10).
2. Un progetto, il solo ambiente `production`. **PR Environments disattivati** e verificati (il valore predefinito non
   è documentato nelle pagine lette). Nessun ambiente duplicato.
3. Servizio `vinea-web` dal repository GitHub, ramo `main`, **Root Directory `frontend-next`** (il Dockerfile viene
   rilevato lì). Watch paths: `/frontend-next/**`. **«Wait for CI» acceso.** Regione **EU West (Amsterdam)**.
4. **Nessun dominio pubblico.** Healthcheck path `/api/health`. Restart «on failure». Una replica. Limiti: 1 vCPU,
   1 GB.
5. Variabili non segrete del §3. Primo deploy **senza alcun segreto**: log di avvio puliti e healthcheck verde.
6. Facoltativo, prima di inserire segreti: generare per pochi minuti un dominio Railway, controllare `/api/health`,
   la home e gli header, poi **rimuoverlo**. Senza chiave server il sito legge solo con la publishable.
7. **Prima del segreto**, provare che l'origine sia chiusa: nella scheda Networking di `vinea-web` nessun dominio e
   nessun TCP Proxy, e l'eventuale vecchio URL temporaneo non risponde più. Poi, founder: creare in Supabase la secret
   key «vinea-web-railway» e digitarla in Railway come Sealed. Se il piano non offre le Sealed Variables, **fermarsi**.
   Da qui il servizio non deve più avere domini pubblici.
   La build si ferma se una `NEXT_PUBLIC_*` contiene una credenziale server (publishable e secret scambiate); in quel
   caso correggere il valore, e se il sito era già pubblicato con quel valore sostituire la chiave.
8. Servizio `vinea-tunnel` da immagine `cloudflare/cloudflared` con tag di versione fisso (ultima release letta il
   30/11: `2026.11.2`; confermare che il tag esista su Docker Hub), comando di avvio
   `tunnel --no-autoupdate run`, variabile Sealed `TUNNEL_TOKEN`, stessa regione, nessun dominio, limiti 0,5 vCPU e
   256 MB. Aggiornare il tag di proposito: Cloudflare supporta le versioni dell'ultimo anno.

La rete privata esiste solo a runtime (documentato). Il server ascolta su `::`, che copre anche gli ambienti solo IPv6.

## 5. Cloudflare: zona, tunnel e impostazioni

Il connettore Cloudflare disponibile è il «Developer Platform» (Workers, D1, R2, KV, Hyperdrive, documentazione):
**non gestisce zone, DNS, Tunnel, WAF o Pages**. Questi passi si fanno dal pannello. Nessuna zona è stata creata.

**Impostazioni obbligatorie della zona** (prima di mettere un solo record dietro il proxy):

| Impostazione | Valore | Perché |
|---|---|---|
| Piano | **Free** | nessun acquisto |
| SSL/TLS | **Full (strict)**, Always Use HTTPS, TLS minimo 1.2 | non si abbassa nulla; HSTS arriva già dall'app |
| **Email Address Obfuscation** | **Off** | Cloudflare la accende da sola all'iscrizione; inietta uno script che la CSP blocca e gli indirizzi diventano illeggibili (documentato) |
| **Rocket Loader** | Off | riscrive gli script; incompatibile con la CSP senza modifiche |
| **Bot Fight Mode** | **Off** | non si può escludere con regole sul piano Free, e sfiderebbe anche webhook e controlli automatici (documentato) |
| **Web Analytics** automatico | Disable | si attiva da solo per i siti dietro proxy e inietta uno script; anche l'informativa non lo prevede |
| Cache | impostazioni predefinite, **nessuna «Cache Everything»** | HTML e risposte `private`/`no-store` non vengono messe in cache (documentato) |
| WAF | regole gestite Free | nessuna regola che sfidi `/api/*` o `/auth/*` |

Limiti del piano Free rilevanti (documentato): corpo delle richieste 100 MB (gli upload arrivano al più a 5 MB), attesa
della risposta 125 s (poi 524).

**Tunnel** (pannello: Networking → Tunnels → Create, tipo cloudflared, nome `vinea-web`). Il token compare nel comando
d'installazione: il founder copia **il solo token** in `TUNNEL_TOKEN` su Railway, senza incollarlo altrove. Servizio di
destinazione di ogni hostname: `http://vinea-web.railway.internal:3000` (HTTP dentro la rete privata; il tratto verso
Cloudflare è cifrato dal tunnel). Non impostare «HTTP Host Header»: il server deve ricevere il nome pubblico. Se il
pannello chiede un piano Zero Trust o un metodo di pagamento, **fermarsi**: la documentazione letta non lo dice, e
nessun acquisto è autorizzato.

## 6. DNS e posta

**Verificato il 30/11** (resolver pubblici, nameserver autorevole, RDAP):

- registrar **Name.com, Inc.**, registrato l'11/09/2026, scadenza 11/09/2027, `client transfer prohibited`;
- delega a `dns1…4.p01.nsone.net` (Netlify DNS; il SOA porta `domains+netlify.netlify.com`);
- **DNSSEC assente** (nessun DS, nessun DNSKEY), nessun CAA, nessun wildcard, nessun BIMI;
- posta **Microsoft 365** (MX, SPF, `autodiscover`, `selector1/2`, TXT `MS=`), **Resend** (`send`, `rsend`,
  `resend._domainkey`), DMARC `p=none`, `status` → Cloudflare Pages. Il backup è in
  `tools/infra/vineawineclub.com.zone`; `verifica-dns.mjs` sul nameserver autorevole: **15/15**.

L'SPF contiene `include:mx.ovh.com`: **si conserva identico** durante la migrazione. Se OVH non invia più posta, è una
pulizia separata, dopo.

**Passo 0, prima di tutto il resto (founder).** Netlify registra i domini tramite Name.com: i dati sono compatibili con
un acquisto fatto **dentro Netlify**, ma non lo provano. Aprire Netlify → Domains → `vineawineclub.com`:

- se è «registrato con Netlify»: la documentazione letta **non dice** se i nameserver si possono puntare altrove da
  pannello, e il trasferimento in uscita passa dal supporto. **Chiedere al supporto Netlify** come impostare i
  nameserver Cloudflare. Il rinnovo automatico usa il metodo di pagamento del team: **non annullare il piano, non
  rimuovere il metodo di pagamento e non eliminare il team** finché il dominio è lì. Un rinnovo mancato spegne tutti i
  record, posta compresa. Il blocco di 60 giorni dalla registrazione è trascorso;
- se è in un account Name.com del founder: i nameserver si cambiano lì.

**Inventario completo (founder).** Le interrogazioni pubbliche non possono elencare una zona (la prova: `rsend` è
emerso solo dai verbali). Nel pannello DNS di Netlify, confrontare **tutti** i record con il file di zona: attesi i 13
del file, con apice e `www` come record `NETLIFY`. Ogni record in più va aggiunto al file e a Cloudflare. L'esportazione
della zona non è documentata: conservare una copia dell'elenco.

## 7. Contenimento Netlify (subito, founder)

Ordine e motivi completi in `docs/SECRETS_PRODUCTION.md` §4. **Verificato il 30/11 con richieste anonime a
`/api/health`: i due deploy da rimuovere rispondono ancora 200**, come l'alias `deploy-preview-335`.

1. Netlify → progetto `timely-lokum-43a12e` → Project configuration → Developer settings → Continuous deployment →
   Build settings → Configure → **Build status: Stopped builds**. Ferma build di produzione, Deploy Preview e deploy di
   ramo (documentato); il deploy pubblicato resta quello.
2. Deploys: confermare quale è pubblicato e attivare **Lock to stop auto publishing**.
3. Restringere `SUPABASE_SERVICE_ROLE_KEY` al solo contesto Production (senza eliminarla).
4. Eliminare `6b0d479ee136b427283abdfe` (#335) e `6b0cc11bae33973bf32286e9` (#334), e ogni altra anteprima dal 29/11
   sera. **Mai** il deploy pubblicato, il sito, il dominio o la zona.
5. Controllo (agente): home e `/api/health` 200; i permalink dei due deploy 404.

Non chiudere, ribasare o ricostruire #335. Non modificare `.github/dependabot.yml` ora: GitHub avvia subito un
controllo quando il file cambia.

**Prezzo da sapere:** con le build ferme, un merge su `main` **non aggiorna più** il sito servito. Fino al cutover, una
correzione urgente richiede di riattivarle di proposito, e solo dopo i punti 3 e 4.

## 8. Cutover: sequenza e ritorno

Ogni fase si chiude con il suo controllo. Una fase rossa **ferma** la sequenza. Il ritorno usa solo credenziali ancora
valide: **le chiavi legacy non si disattivano finché serve poter tornare a Netlify**.

| Fase | Chi | Azione | Controllo | Ritorno |
|---|---|---|---|---|
| **A** contenimento | founder | §7 | permalink 404, sito 200 | riattivare le build |
| **B** Railway | founder, agente | §4 | healthcheck verde, nessun dominio pubblico | eliminare i servizi |
| **C** DNS a Cloudflare, **traffico invariato** | founder, agente | passo 0; aggiungere la zona Free; importare il file di zona; **tutti i record DNS only**; impostazioni del §5; completare con l'inventario Netlify. **Prima** di cambiare delega: `node tools/infra/verifica-dns.mjs --nameserver <ns>.ns.cloudflare.com` tutto OK (interroga i soli nameserver nuovi). Poi cambiare i nameserver | stesso comando e `--solo-posta` senza `--nameserver`; posta Microsoft 365 **in entrata e in uscita**; un'email di accesso Resend ricevuta; `status.` 200; sito 200 ancora da Netlify (in Pages, il dominio `status` resta «Active») | rimettere i nameserver `nsone.net`. **La zona Netlify non si tocca e non si elimina** |
| **D** prova dal dominio | founder | nel tunnel pubblicare il solo `nuovo.vineawineclub.com` | §9 | togliere l'hostname |
| **E** informativa | founder, agente | approvare il testo sull'hosting (sotto) e mergiarlo con il resto fermo su Netlify | testo su Railway | revert |
| **F** cutover | founder | **prima**, il controllo dei limiti Auth del §12; nel tunnel pubblicare apice e `www`; i due record `CNAME` verso Netlify vengono sostituiti da quelli del tunnel, proxied. Solo quei due | `/api/health` e home 200 con `server: cloudflare`; `www` 301; login; `verifica-dns.mjs --solo-posta` | rimettere `@` → `apex-loadbalancer.netlify.com` e `www` → `timely-lokum-43a12e.netlify.app`, **DNS only** |
| **G** collaudo Production autorizzato | founder, agente | **rimuovere `nuovo.`** dal tunnel e dal DNS (non deve restare un secondo ingresso con un proprio ambito di cookie); §9 sull'apice; osservazione di almeno 7 giorni | nessuna regressione, consumi nel previsto | come F |
| **H** revoca legacy | founder | **vietata finché le fasi B, C e D di `SECRETS_PRODUCTION.md` §5.2 non sono verdi** (ramo Edge mergiato e flag acceso, chiavi di backup e payout sostituite): le function usano ancora la `service_role`. Poi fasi E e F. **Chiude il ritorno a Netlify** | backup, payout e upload verdi | solo quanto indicato lì |
| **I** dismissione | founder dopo approvazione finale | §11 | | nessuno |

Rischio del ritorno in F: con il DNS fuori da Netlify, il rinnovo del certificato del sito Netlify non è documentato
nella pagina letta. Il ritorno è affidabile nella finestra breve; non è una seconda infrastruttura da mantenere.

Dopo F cambia soltanto chi serve il dominio: URL Auth di Supabase, `PAYMENT_ALLOWED_ORIGINS`, `AI_ALLOWED_ORIGINS`,
webhook e heartbeat tecnico puntano già a `https://vineawineclub.com`.

**Informativa (fase E, decisione del founder).** `frontend-next/src/lib/legal/contenuti.ts` dice che «Netlify eroga
l'hosting». Il testo va cambiato **al cutover, non prima**. Proposta, da approvare: «Railway esegue l'applicazione in un
data center nell'Unione europea (Paesi Bassi); Cloudflare gestisce DNS, distribuzione e protezione del traffico, che
può essere trattato anche su nodi fuori dall'Unione.» Richiede accettare i DPA dei due fornitori: valutazione legale e
accettazione spettano al founder.

## 9. Collaudo dal dominio (fasi D e G)

Su `nuovo.` valgono dati e account **reali**: è un collaudo Production, lo esegue il founder o chi autorizza. Gli
interruttori restano spenti; nessun pagamento, payout o chiamata AI.

1. `/api/health`, home, `/esplora` e ricerca, scheda annuncio; console del browser **senza violazioni CSP** e senza
   script `cdn-cgi` (se compaiono, una voce del §5 è ancora accesa).
2. Login, ricarica (sessione conservata), logout.
3. Cantina e Cantina 3D; wizard Vendi fino alla foto.
4. **Upload autenticato** Cantina → Vendi → foto: è anche il controllo di WI-018 ancora mancante. Un agente verifica in
   sola lettura una prenotazione e un oggetto nuovi (soli conteggi).
5. Desktop, 375 px, iPhone vero con Safari.
6. `www` e logo di un'email di accesso visibile.
7. Un riavvio del servizio da Railway: il sito torna entro pochi secondi.

I collegamenti nelle email di Auth portano sempre all'apice, quindi in fase D vanno ancora a Netlify: è atteso.

## 10. Costi e controllo della spesa

Listino Railway (documentato): Hobby **5 USD/mese**, con 5 USD di consumo inclusi; RAM 10 USD per GB-mese, CPU 20 USD
per vCPU-mese, traffico in uscita 0,05 USD/GB; log conservati 7 giorni; build gratuite. Cloudflare Free, Tunnel e
Pages: 0 USD.

**Misure sul contenitore locale** (non su Railway): 43 MiB a riposo, 87 MiB dopo 50 pagine e le immagini, picco di
145 MB per l'OCR (spento in produzione), immagine di 531 MB.

**Stima, non misura:** `vinea-web` 0,1–0,25 GB medi (1–2,5 USD), `vinea-tunnel` 0,03–0,06 GB (0,3–0,6 USD, non
misurato), CPU media 0,02–0,05 vCPU (0,4–1 USD), traffico 5 GB (0,25 USD). Consumo **2–4,5 USD**, dentro il credito
incluso: fattura attesa **circa 5 USD/mese**. Va confermata con la pagina Usage dopo 7 giorni. Il costo attuale di
Netlify non è stato letto.

**Limiti proposti:** avviso (soft limit) a **8 USD**; hard limit a **20 USD** (minimo consentito 10). Il soft limit
manda solo un'email; **l'hard limit spegne tutti i servizi, quindi il sito**, con avvisi al 75 %, 90 % e 100 %
(documentato). 20 USD sono circa quattro volte la stima: fermano un'anomalia senza spegnere per un picco normale.
Alzare il limite fa ripartire i servizi.

**Monitoraggio:** metriche CPU, RAM e rete del servizio su Railway; Usage settimanale nel primo mese; l'heartbeat
tecnico esistente continua a chiamare `https://vineawineclub.com/api/health`. L'osservatore indipendente (issue #322)
resta un gate separato. Niente Railway Pro, Cloudflare Pro o altri servizi senza autorizzazione.

## 11. Dismissione di Netlify (solo dopo H e con approvazione finale)

1. Verificare che il dominio non dipenda più da Netlify: delega su Cloudflare e **registrazione al sicuro** (trasferita,
   per esempio a Cloudflare Registrar, o confermata indipendente da piano e team).
2. Netlify: scollegare il repository, eliminare webhook e notifiche, rimuovere il dominio personalizzato, poi il sito
   (con tutti i deploy) e **per ultimo** l'abbonamento. La zona DNS si elimina solo quando non è più autorevole.
3. GitHub: rimuovere l'app Netlify dal repository; Supabase: togliere l'URL `timely-lokum-43a12e.netlify.app` dai
   Redirect URLs.
4. Una PR di pulizia: `netlify.toml`, `netlify-ignore.sh` e i suoi test, `VINEA_NETLIFY_ANTEPRIME`, i rami Netlify di
   `origine-redirect.ts` (e il caso Deploy Preview di `ricevi-media-pubblico.ts`), `Netlify-CDN-Cache-Control`, il
   redirect del vecchio host, i test che leggono `netlify.toml`, `disaster-recovery-preflight.sh`,
   `status-page/README.md` (il DNS passa a Cloudflare: la pagina di stato resta indipendente da Railway ma non più dal
   fornitore DNS del sito), `BETA_NETLIFY.md` come storico.
5. Verifica anonima: il vecchio host e i permalink non rispondono più dal sito.

**Inventario del punto 4, verificato il 3/12 su `057944a`.** La rimozione non è stata preparata come ramo: questi file
sono il ritorno a Netlify e un diff scritto prima del cutover invecchierebbe senza poter essere provato.

| File | Azione alla dismissione |
|---|---|
| `netlify.toml`, `frontend-next/scripts/netlify-ignore.sh`, `src/lib/netlify-ignore.test.ts` | eliminare |
| `src/lib/auth/origine-redirect.ts` e i test di `origine-redirect` / `ritorno-auth` | togliere i rami `netlify-*`; resta `AUTH_REDIRECT_ORIGIN`, che deve continuare a fallire chiuso |
| `src/proxy.ts` | togliere `Netlify-CDN-Cache-Control` |
| `src/lib/images/ricevi-media-pubblico.ts` e test | togliere il caso Deploy Preview |
| `next.config.ts` | conservare `/brand/*` e il 301 di `www`; ripulire solo i riferimenti a Netlify |
| test `accessori-contratto`, `prelaunch-contract`, `metadata`, `csp`, `security-headers` | spostare le attese da `netlify.toml` a `next.config.ts`, senza perdere copertura sugli header |
| `.dockerignore`, `.gitignore`, `eslint.config.mjs`, `scripts/verifica-runtime-ocr.mjs`, `.github/scripts/container-smoke.mjs` | riferimenti residui |
| `.github/scripts/disaster-recovery-preflight.sh` e test, `status-page-check.mjs`, `status-page/README.md` | aggiornare hosting e DNS |
| `tools/infra/vineawineclub.com.zone`, `verifica-dns.mjs` e test | aggiornare apice e `www` dopo il cutover, non prima |

Il testo legale non è in elenco: lo cambia la PR #343.

Eliminare Netlify **non revoca** la vecchia `service_role`: lo fa solo la fase H.

## 12. Limiti e rischi

- **Non verificato:** Railway, tunnel, zona Cloudflare, gateway Supabase con le chiavi nuove, Safari reale, OCR su
  Railway (provato nell'immagine, senza rete, su Docker locale), disponibilità delle Sealed Variables su Hobby.
- **Una sola replica:** un deploy o un riavvio può dare pochi secondi di errore; i limiti di volume di
  `technical-events` e `csp-report` sono per processo.
- **Limiti Auth per IP (ipotesi, non verificata):** `/auth/confirm`, `/auth/recupero`, `/auth/accesso` e
  `/auth/callback` chiamano Supabase dal server; con una sola replica l'IP di uscita è in pratica uno. Molti token
  falsi ma ben formati potrebbero esaurire un limite condiviso e rallentare gli accessi veri. Prima di F: leggere i
  limiti Auth nel pannello Supabase e valutare la regola di rate limit del piano Free su `/auth/*` con azione di
  blocco, non di sfida.
  **Valutazione del 3/12.** Route interessate, tutte `GET`: `/auth/confirm`, `/auth/recupero`, `/auth/accesso`,
  `/auth/callback`. Limiti documentati da Supabase: `/auth/v1/verify` 360/ora per IP con raffiche di 30,
  `/auth/v1/token` 1800/ora per IP con raffiche di 30 (i valori del progetto li legge il founder in Authentication →
  Rate Limits). Cloudflare Free ammette **una sola** regola, conteggio per IP, finestra e blocco di 10 secondi,
  filtro sul path. Proposta: `starts_with(http.request.uri.path, "/auth/")`, 5 richieste in 10 secondi, **Block**.
  Ferma le raffiche, **non** un solo IP paziente (restando sotto soglia supera comunque i 360/ora). La correzione
  completa, se compaiono dei 429, è l'inoltro dell'IP a Supabase (`Sb-Forwarded-For` con secret key, da
  `cf-connecting-ip`, più l'opzione nel pannello): è una modifica al codice di accesso, non fatta e non necessaria
  per il cutover della beta. L'IP di uscita unico di Railway resta un'ipotesi.
- **Rilascio payout:** con `verify_jwt` spento (ramo Edge) il job token è l'unica porta. Il confronto esce subito se
  la lunghezza differisce, quindi la rivela: irrilevante per un token casuale di almeno 32 caratteri. Il founder
  conferma la lunghezza senza mostrarlo.
- **IP del client:** il limite del webhook Stripe usa il primo valore di `x-forwarded-for`, che il chiamante può
  scrivere. Il limite si applica **dopo** la verifica della firma, quindi non apre un varco; con i pagamenti attivi
  conviene usare `cf-connecting-ip`, affidabile qui perché l'origine è raggiungibile solo dal tunnel. Non modificato.
- **Dipendenza:** DNS, protezione e unico ingresso diventano Cloudflare. In un guasto del tunnel il sito è giù; la
  pagina di stato resta su Pages.
- **Build su Railway:** usa gli stessi digest della CI. Un aggiornamento di Node o Bun è una PR sul Dockerfile.
