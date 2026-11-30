// Collaudo ospitato WI-018: firme prima e dopo il cutover, client in cache, Storage,
// revoca concorrente, esiti incerti, rimozione e recupero dei lease.
// Gira SOLO su uno stack effimero con dati sintetici: banco locale, oppure una
// funzione temporanea su una Preview autorizzata, dove le chiavi restano
// nell'ambiente della funzione. Fasi, in ordine: prepara (schema precedente a
// WI-018), poi, applicate le migration, cutover, corrente, revoca, incerte,
// rimozione, tempi, finale.

export type Db = { q: (testo: string) => Promise<Record<string, unknown>[]>; chiudi: () => Promise<void> };
export type Ambiente = { url: string; anon: string; service: string; apriDb: () => Promise<Db> };

const REF_PRODUZIONE = "pijnmcllmfgjmgsvtcej";
const MESSAGGIO_FIRMA = "Pubblicazione senza validazione.";

const b64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const PNG = b64("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVQImWPo1DDr1DBjgFAAGp4DnSlYQw4AAAAASUVORK5CYII=");
const PNG2 = b64("iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEElEQVQImWMQqZ4JQQxwFgBCVgbxsUgqkQAAAABJRU5ErkJggg==");
const WEBP = b64("UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA=");
const WEBP2 = b64("UklGRjoAAABXRUJQVlA4IC4AAADQAQCdASoDAAIAAUAmJaACdLoB+AADsAD+71Ev/iGej1Ml3/00jxpHjSPlNAAA");

export async function esegui(fase: string, amb: Ambiente) {
  if (amb.url.includes(REF_PRODUZIONE)) throw new Error("Rifiutato: l'ambiente è Production.");
  const prove: string[] = [];
  const misure: Record<string, unknown> = {};
  const db = await amb.apriDb();
  const sql = async (testo: string) => await db.q(testo);
  const uno = async (testo: string) => {
    const righe = await sql(testo);
    return righe.length ? String(Object.values(righe[0])[0]) : "";
  };
  const ok = (condizione: unknown, etichetta: string) => {
    if (!condizione) throw new Error(`asserzione fallita: ${etichetta}`);
  };
  const passa = (etichetta: string) => prove.push(etichetta);

  const uuid = (v: string) => { ok(/^[a-f0-9-]{36}$/.test(v), "identificatore non valido"); return v; };
  const chiaveValida = (v: string) => { ok(/^[a-f0-9/-]+\.(png|webp|jpg)$/.test(v), "percorso non valido"); return v; };
  const bucketValido = (v: string) => { ok(["annunci", "partner-vetrine"].includes(v), "bucket non valido"); return v; };

  type Opz = { method?: string; token?: string; body?: unknown; mime?: string; headers?: Record<string, string> };
  const richiesta = (percorso: string, { method = "GET", token = amb.anon, body, mime, headers = {} }: Opz = {}) =>
    fetch(new URL(percorso, amb.url), {
      method,
      signal: AbortSignal.timeout(15_000),
      headers: {
        apikey: token === amb.service ? amb.service : amb.anon,
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { "Content-Type": mime ?? "application/json" }),
        ...headers,
      },
      body: body === undefined ? undefined : mime ? (body as BodyInit) : JSON.stringify(body),
    });
  const riuscita = async (r: Response, etichetta: string) => {
    if (!r.ok) {
      const testo = (await r.text()).slice(0, 160).replace(/[0-9a-f-]{36}/g, "<id>");
      throw new Error(`${etichetta}: HTTP ${r.status} ${testo}`);
    }
    return r;
  };
  const negata = async (r: Response, etichetta: string) => {
    await r.body?.cancel();
    ok([400, 401, 403, 404].includes(r.status), `${etichetta}: atteso rifiuto, HTTP ${r.status}`);
  };
  const negataDallaGuardia = async (r: Response, motivi: string[], etichetta: string) => {
    const status = r.status;
    const corpo = await r.json().catch(() => ({}));
    ok(!r.ok && status < 500 && motivi.some((m) => [corpo.message, corpo.error].includes(m)),
      `${etichetta}: HTTP ${status}, diagnosi della guardia assente (${String(corpo.message ?? corpo.error).slice(0, 90)})`);
  };
  const rpc = (nome: string, body: unknown, token = amb.service) =>
    richiesta(`/rest/v1/rpc/media_pubblici_${nome}`, { method: "POST", body, token });
  // Una porta senza valore di ritorno può rispondere con un corpo vuoto.
  const rpcJson = async (nome: string, body: unknown) => JSON.parse((await (await riuscita(await rpc(nome, body), nome)).text()) || "null");

  const hash = async (bytes: ArrayBuffer | Uint8Array) =>
    Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as BufferSource)),
      (b) => b.toString(16).padStart(2, "0")).join("");
  const pubblico = (bucket: string, key: string, busta = "") =>
    richiesta(`/storage/v1/object/public/${bucket}/${key}${busta}`);
  const hashPubblico = async (bucket: string, key: string, etichetta: string) =>
    await hash(await (await riuscita(await pubblico(bucket, key), etichetta)).arrayBuffer());
  const carica = (bucket: string, key: string, bytes: Uint8Array, mime: string, token = amb.service, method = "POST", headers = {}) =>
    richiesta(`/storage/v1/object/${bucket}/${key}`, { method, token, body: bytes, mime, headers });
  const identita = async (bucket: string, key: string) =>
    await uno(`select id::text || ':' || version from storage.objects where bucket_id='${bucketValido(bucket)}' and name='${chiaveValida(key)}'`);
  const eliminaFisico = (bucket: string, key: string, token = amb.service) =>
    richiesta(`/storage/v1/object/${bucket}/${key}`, { method: "DELETE", token });

  type Utente = { id: string; email: string; jwt: string };
  const accedi = async (id: string, email: string): Promise<string> => {
    const password = `Aa1!${crypto.randomUUID()}`;
    await riuscita(await richiesta(`/auth/v1/admin/users/${uuid(id)}`, { method: "PUT", token: amb.service, body: { password } }), "credenziale sintetica");
    const login = await riuscita(await richiesta("/auth/v1/token?grant_type=password", { method: "POST", body: { email, password } }), "login sintetico");
    return (await login.json()).access_token;
  };
  const nuovoUtente = async (nome: string, conAccesso = true): Promise<Utente> => {
    const marca = crypto.randomUUID().slice(0, 8);
    const email = `wi018-${nome}-${marca}@e2e-12g.test`;
    const r = await riuscita(await richiesta("/auth/v1/admin/users", {
      method: "POST", token: amb.service,
      body: { email, password: `Aa1!${crypto.randomUUID()}`, email_confirm: true, user_metadata: { username: `wi018-${nome}-${marca}`, dob: "1980-01-01" } },
    }), "utente sintetico");
    const { id } = await r.json();
    // Il limite di Auth sugli accessi è per indirizzo: si accede solo quando serve.
    return { id, email, jwt: conAccesso ? await accedi(id, email) : "" };
  };

  const prenota = async (titolare: string, bucket = "annunci", partner: string | null = null, mime = "image/png", id = crypto.randomUUID()) =>
    await rpcJson("prenota", { p_titolare: titolare, p_bucket: bucket, p_partner: partner, p_richiesta: id, p_mime: mime });
  const inizia = async (titolare: string, bucket: string, percorso: string) =>
    await rpcJson("inizia", { p_titolare: titolare, p_bucket: bucket, p_percorso: percorso, p_usa_ingresso: false });
  const valida = async (bucket: string, percorso: string, byte: number) =>
    await rpcJson("valida", { p_bucket: bucket, p_percorso: percorso, p_byte: byte });
  const esito = async (bucket: string, percorso: string) => await rpcJson("esito", { p_bucket: bucket, p_percorso: percorso });
  const preparaValidata = async (titolare: string, bucket = "annunci", partner: string | null = null) => {
    const [bytes, mime] = bucket === "annunci" ? [PNG, "image/png"] : [WEBP, "image/webp"];
    const p = await prenota(titolare, bucket, partner, mime);
    ok(p.stato === "riservato", `prenotazione ${p.stato}`);
    ok((await inizia(titolare, bucket, p.percorso)).stato === "in_validazione", "lease");
    ok((await valida(bucket, p.percorso, bytes.length)) === true, "validazione");
    return { percorso: chiaveValida(p.percorso), bytes, mime };
  };
  const statoManifest = async (percorso: string) =>
    await uno(`select coalesce((select stato || '/' || uscita_incerta from private.media_pubblici_upload where percorso='${chiaveValida(percorso)}'), 'assente')`);
  /** Chiusura operativa di un impegno incerto, solo dopo il riscontro che l'oggetto è assente. */
  const attesta = async (bucket: string, percorso: string) => {
    ok((await identita(bucket, percorso)) === "", "oggetto presente prima dell'attestazione");
    return await uno(`select private.media_pubblici_attesta_rimozione('${bucketValido(bucket)}', '${chiaveValida(percorso)}', false, 'collaudo-wi018')`);
  };
  const incerte = async () => Number(await uno("select count(*) from private.media_pubblici_upload where uscita_incerta"));

  const creaPartner = async (titolare: Utente, admin: Utente) => {
    await sql(`insert into public.user_roles (user_id, role) values ('${uuid(admin.id)}', 'admin') on conflict do nothing`);
    const invito = await (await riuscita(await richiesta("/rest/v1/rpc/partner_admin_invito_crea",
      { method: "POST", token: admin.jwt, body: { p_email: titolare.email } }), "invito Partner")).json();
    return uuid(await (await riuscita(await richiesta("/rest/v1/rpc/partner_invito_accetta",
      { method: "POST", token: titolare.jwt, body: { p_token: invito.token } }), "accettazione invito")).json());
  };
  /** Porta il Partner appena invitato ad «attivo» con le porte del programma Partner. */
  const attiva = async (partnerId: string, titolare: Utente, admin: Utente) => {
    // Basta un prefisso diverso a ogni corsa: è un dato fittizio, non un segreto.
    const prefisso = String(Date.now()).slice(-10);
    const piva = await uno(`select '${prefisso}' || d from generate_series(0, 9) d where private.partita_iva_valida('${prefisso}' || d::text) limit 1`);
    const porta = async (nome: string, body: unknown, jwt: string) =>
      await (await riuscita(await richiesta(`/rest/v1/rpc/${nome}`, { method: "POST", token: jwt, body }), nome)).body?.cancel();
    await porta("partner_dati_aggiorna", {
      p_ragione_sociale: "Collaudo Srl", p_nome_commerciale: "Enoteca collaudo", p_partita_iva: piva,
      p_email_commerciale: `commerciale.${titolare.email}`, p_tipologia: "enoteca", p_sede_indirizzo: "Via Prova 1",
      p_sede_cap: "12051", p_sede_citta: "Alba", p_sede_provincia: "CN",
    }, titolare.jwt);
    await porta("partner_invia_verifica", {}, titolare.jwt);
    await porta("partner_admin_decidi", { p_partner_id: partnerId, p_azione: "approva" }, admin.jwt);
  };
  const salvaVetrina = (jwt: string, logo: string | null, foto: string[], testo: string) =>
    richiesta("/rest/v1/rpc/vetrina_partner_salva", {
      method: "POST", token: jwt,
      body: { p_presentazione: testo, p_descrizione: null, p_logo: logo, p_copertina: null, p_foto: foto },
    });

  const leggiStato = async () => JSON.parse(await uno("select v::text from collaudo_wi018.stato where k='cutover'"));

  try {
    if (fase === "prepara") {
      ok((await uno("select coalesce(to_regclass('private.media_pubblici_upload')::text, 'assente')")) === "assente", "lo schema WI-018 è già presente: non è il pre-cutover");
      misure.ledger_prima = await uno("select count(*) || ' ' || max(version) from supabase_migrations.schema_migrations");
      const titolare = await nuovoUtente("cutover");
      const admin = await nuovoUtente("admin");
      const partnerId = await creaPartner(titolare, admin);
      const storico: Record<string, unknown>[] = [];
      for (const bucket of ["annunci", "partner-vetrine"]) {
        const partner = bucket === "partner-vetrine";
        const cartella = partner ? `${titolare.id}/${partnerId}` : titolare.id;
        const [file, mime, est] = partner ? [WEBP, "image/webp", "webp"] : [PNG, "image/png", "png"];
        const nuovo = () => `${cartella}/${crypto.randomUUID()}.${est}`;
        const esistente = nuovo(), percorso = nuovo(), diretto = nuovo();
        const firma = async (k: string) => {
          const { url } = await (await riuscita(await richiesta(`/storage/v1/object/upload/sign/${bucket}/${k}`,
            { method: "POST", token: titolare.jwt, body: {} }), "firma pre-cutover")).json();
          ok(typeof url === "string" && url.startsWith(`/object/upload/sign/${bucket}/${k}?`), "formato firma");
          const token = new URL(url, amb.url).searchParams.get("token")!;
          const { exp } = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
          ok(exp > Date.now() / 1000 + 3000, "validità residua della firma");
          return url as string;
        };
        const urlPositivo = await firma(esistente);
        const url = await firma(percorso);
        await riuscita(await richiesta("/storage/v1" + urlPositivo, { method: "PUT", body: file, mime }), "firma spendibile prima del cutover");
        await riuscita(await carica(bucket, diretto, file, mime, titolare.jwt), "upload diretto del client precedente");
        ok((await hashPubblico(bucket, esistente, "lettura pre-cutover")) === (await hash(file)), "bytes pre-cutover");
        storico.push({ bucket, esistente, diretto, percorso, url, identita: await identita(bucket, esistente), identitaDiretto: await identita(bucket, diretto) });
        passa(`pre-cutover: firma spendibile e upload diretto riuscito (${bucket})`);
      }
      const vetrina = storico[1];
      await riuscita(await salvaVetrina(titolare.jwt, String(vetrina.esistente), [String(vetrina.diretto)], "Vetrina storica"), "vetrina con media storici prima del cutover");
      passa("pre-cutover: vetrina salvata con due media storici");
      await sql("create schema if not exists collaudo_wi018");
      await sql("create table if not exists collaudo_wi018.stato (k text primary key, v jsonb not null)");
      await sql("revoke all on schema collaudo_wi018 from public");
      const stato = { titolare: { id: titolare.id, email: titolare.email }, partnerId, storico };
      await sql(`insert into collaudo_wi018.stato (k, v) values ('cutover', $j$${JSON.stringify(stato)}$j$::jsonb) on conflict (k) do update set v = excluded.v`);

    } else if (fase === "cutover") {
      misure.ledger_dopo = await uno("select count(*) || ' ' || max(version) from supabase_migrations.schema_migrations");
      const { titolare, partnerId, storico } = await leggiStato();
      const jwt = await accedi(titolare.id, titolare.email);
      for (const riga of storico) {
        const { bucket, esistente, diretto, percorso, url } = riga;
        const partner = bucket === "partner-vetrine";
        const [file, diversa, mime] = partner ? [WEBP, WEBP2, "image/webp"] : [PNG, PNG2, "image/png"];
        await negataDallaGuardia(await richiesta("/storage/v1" + url, { method: "PUT", body: file, mime }), [MESSAGGIO_FIRMA], "firma pre-cutover");
        await negata(await pubblico(bucket, percorso), "lettura dopo il rifiuto");
        ok((await identita(bucket, percorso)) === "", "metadato pubblico inatteso");
        passa(`firma pre-cutover ancora valida respinta dalla guardia (${bucket})`);

        const nuovoDiretto = `${diretto.slice(0, diretto.lastIndexOf("/"))}/${crypto.randomUUID()}.${partner ? "webp" : "png"}`;
        await negata(await carica(bucket, nuovoDiretto, file, mime, jwt), "upload diretto del client in cache");
        await negata(await richiesta(`/storage/v1/object/upload/sign/${bucket}/${nuovoDiretto}`, { method: "POST", token: jwt, body: {} }), "nuova firma del client in cache");
        await negata(await carica(bucket, esistente, diversa, mime, jwt, "PUT"), "sostituzione client del media storico");
        await negata(await eliminaFisico(bucket, esistente, jwt), "rimozione client del media storico");
        passa(`client in cache: upload, firma, sostituzione e rimozione rifiutati (${bucket})`);

        await negataDallaGuardia(await carica(bucket, esistente, diversa, mime, amb.service, "PUT"), ["Versione del media immutabile.", MESSAGGIO_FIRMA], "sostituzione di servizio");
        await negata(await carica(bucket, esistente, diversa, mime, amb.service, "POST", { "x-upsert": "true" }), "upsert di servizio");
        for (const [k, id] of [[esistente, riga.identita], [diretto, riga.identitaDiretto]]) {
          ok((await hashPubblico(bucket, k, "lettura storica")) === (await hash(file)), "bytes storici invariati");
          ok((await identita(bucket, k)) === id, "identità e versione storiche invariate");
        }
        passa(`media storici: stesso URL, byte, identità e versione (${bucket})`);

        const p = await prenota(titolare.id, bucket, partner ? partnerId : null, mime);
        ok(p.stato === "riservato", "ammissione post-cutover");
        ok((await inizia(titolare.id, bucket, p.percorso)).stato === "in_validazione", "lease post-cutover");
        ok((await valida(bucket, p.percorso, diversa.length)) === true, "validazione post-cutover");
        await riuscita(await carica(bucket, p.percorso, diversa, mime), "pubblicazione server hosted");
        ok((await esito(bucket, p.percorso)) === true, "manifest confermato");
        ok((await hashPubblico(bucket, p.percorso, "lettura nuova")) === (await hash(diversa)), "bytes pubblicati");
        passa(`pubblicazione dal percorso server autorizzato (${bucket})`);
      }
      const [, v] = storico;
      await riuscita(await salvaVetrina(jwt, v.esistente, [v.diretto], "Vetrina storica aggiornata"), "salvataggio vetrina storica dopo il cutover");
      passa("vetrina con media storici ancora salvabile dopo il cutover");

    } else if (fase === "corrente") {
      const proprietario = await nuovoUtente("a");
      const altro = await nuovoUtente("b");
      const vecchio = `${proprietario.id}/${crypto.randomUUID()}.png`;
      await negata(await carica("annunci", vecchio, PNG, "image/png", proprietario.jwt), "scrittura pubblica client");
      await negata(await richiesta(`/storage/v1/object/upload/sign/annunci/${vecchio}`, { method: "POST", token: proprietario.jwt, body: {} }), "firma pubblica client");
      await negata(await carica("partner-vetrine", vecchio, PNG, "image/png", proprietario.jwt), "scrittura diretta Partner");
      await negata(await carica("media-pubblici-ingresso", `annunci/${vecchio}`, PNG, "image/png", proprietario.jwt), "ingresso senza firma");
      await negata(await pubblico("annunci", vecchio), "lettura dopo rifiuto");
      passa("ingressi diretti e nuove firme pubbliche chiusi");

      const id = crypto.randomUUID();
      const payload = { p_titolare: proprietario.id, p_bucket: "annunci", p_partner: null, p_richiesta: id, p_mime: "image/png", p_ricezione: false };
      await negata(await rpc("prenota", payload, proprietario.jwt), "RPC di servizio da authenticated");
      await negata(await rpc("prenota", payload, amb.anon), "RPC di servizio da anon");
      const pre = await rpcJson("prenota", payload);
      ok(pre.stato === "riservato", "prenotazione");
      const key = chiaveValida(pre.percorso);
      const ingresso = `annunci/${key}`;
      await negata(await carica("annunci", key, PNG, "image/png"), "pubblicazione prima della validazione");
      await negata(await pubblico("annunci", key), "prenotazione senza oggetto");
      passa("prenotazione e privilegi RPC");

      await negata(await richiesta(`/storage/v1/object/upload/sign/media-pubblici-ingresso/${ingresso}`, { method: "POST", token: amb.service, body: {} }), "firma privata server");
      await negata(await carica("media-pubblici-ingresso", ingresso, PNG, "image/png"), "scrittura privata server");
      await negata(await richiesta(`/storage/v1/object/authenticated/media-pubblici-ingresso/${ingresso}`, { token: altro.jwt }), "ingresso cross-user");
      const dismessa = await rpc("inizia", { p_titolare: proprietario.id, p_bucket: "annunci", p_percorso: key, p_usa_ingresso: true });
      ok(!dismessa.ok, "porta di ingresso dismessa"); await dismessa.body?.cancel();
      passa("porte di ingresso dismesse");

      ok((await inizia(altro.id, "annunci", key)).stato === "scaduto", "claim cross-user");
      const claim = await Promise.all([inizia(proprietario.id, "annunci", key), inizia(proprietario.id, "annunci", key)]);
      ok(claim.map((c) => c.stato).sort().join() === "in_validazione,occupato", "claim concorrenti");
      passa("claim concorrenti e proprietà");

      await negata(await rpc("valida", { p_bucket: "annunci", p_percorso: key, p_byte: PNG.length }, proprietario.jwt), "validazione dal client");
      ok((await valida("annunci", key, PNG.length)) === true, "validazione server");
      await riuscita(await carica("annunci", key, PNG, "image/png"), "pubblicazione server");
      // Risposta di pubblicazione "persa": l'esito arriva solo dal manifest.
      ok((await esito("annunci", key)) === true, "riconciliazione dal manifest");
      const replay = await rpcJson("prenota", payload);
      ok(replay.stato === "pubblicato" && replay.percorso === key, "replay della richiesta");
      ok((await hashPubblico("annunci", key, "lettura")) === (await hash(PNG)), "bytes");
      await negata(await carica("annunci", key, PNG, "image/png", proprietario.jwt, "PUT"), "sostituzione client");
      await negata(await carica("annunci", key, PNG2, "image/png", amb.service, "POST", { "x-upsert": "true" }), "sostituzione versione");
      ok((await statoManifest(key)) === "pubblicato/false", "impegno chiuso");
      passa("pubblicazione, risposta persa riconciliata, replay e immutabilità");

      const interrotto = await prenota(proprietario.id);
      ok((await esito("annunci", interrotto.percorso)) === false, "rilascio");
      await negata(await carica("annunci", interrotto.percorso, PNG, "image/png"), "pubblicazione dopo rilascio");
      ok((await statoManifest(interrotto.percorso)) === "assente", "prenotazione liberata");
      passa("upload interrotto prima dell'invio: capacità liberata");

      const primo = await prenota(proprietario.id);
      ok(primo.stato === "riservato", "prima");
      const ultimi = await Promise.all([prenota(proprietario.id), prenota(proprietario.id)]);
      ok(ultimi.map((u) => u.stato).sort().join() === "occupato,riservato", "ultimo posto");
      passa("due richieste competono per l'ultima prenotazione");
      for (const u of [primo, ...ultimi]) if (u.percorso) await esito("annunci", u.percorso);

      for (let i = 0; i < 61; i++) {
        const r = await rpc("esito", { p_bucket: "annunci", p_percorso: `${crypto.randomUUID()}/assente.png` });
        await riuscita(r, `porta media del server, chiamata ${i + 1}`); await r.body?.cancel();
      }
      passa("61 chiamate di servizio consecutive senza il limite per indirizzo");

    } else if (fase === "revoca") {
      const admin = await nuovoUtente("admin-revoca");
      const titolare = await nuovoUtente("revoca");
      const partnerId = await creaPartner(titolare, admin);
      await attiva(partnerId, titolare, admin);
      const T = uuid(titolare.id);
      const riattiva = async () => { await sql(`update public.profiles set stato_utente='attivo' where id='${T}'`); };

      const prima = await preparaValidata(T);
      await sql(`update public.profiles set stato_utente='sospeso' where id='${T}'`);
      await negata(await carica("annunci", prima.percorso, prima.bytes, prima.mime), "pubblicazione dopo sospensione");
      ok((await identita("annunci", prima.percorso)) === "", "nessun oggetto");
      ok((await esito("annunci", prima.percorso)) === false && (await statoManifest(prima.percorso)) === "scaduto/true", "impegno conservato");
      await riattiva();
      ok((await attesta("annunci", prima.percorso)) !== "false", "attestazione");
      passa("sospensione confermata prima del commit: nessun oggetto, impegno conservato e poi attestato");

      /** Tiene aperta una transazione che modifica la riga e, intanto, tenta il commit su Storage. */
      const duranteCommit = async (modifica: string, tentativo: () => Promise<Response>) => {
        const blocco = await amb.apriDb();
        try {
          await blocco.q("set application_name = 'wi018_blocco'");
          const transazione = blocco.q(`begin; ${modifica}; select pg_sleep(1.6); commit;`);
          let visto = false;
          for (let i = 0; i < 40 && !visto; i++) {
            visto = (await uno("select count(*) from pg_stat_activity where application_name='wi018_blocco' and wait_event='PgSleep'")) === "1";
            if (!visto) await new Promise((r) => setTimeout(r, 25));
          }
          ok(visto, "la transazione concorrente non è in corso");
          const inizio = Date.now();
          const risposta = await tentativo();
          const attesaMs = Date.now() - inizio;
          await transazione;
          return { risposta, attesaMs };
        } finally {
          await blocco.chiudi();
        }
      };

      const sosp = await preparaValidata(T);
      const a = await duranteCommit(`update public.profiles set stato_utente='sospeso' where id='${T}'`,
        () => carica("annunci", sosp.percorso, sosp.bytes, sosp.mime));
      await negata(a.risposta, "revoca concorrente");
      misure.attesa_sotto_sospensione_ms = a.attesaMs;
      ok((await identita("annunci", sosp.percorso)) === "", "oggetto pubblicato nonostante la revoca");
      await negata(await pubblico("annunci", sosp.percorso), "lettura pubblica dopo revoca");
      ok(a.attesaMs >= 700, `il commit non ha atteso la revoca (${a.attesaMs} ms)`);
      await esito("annunci", sosp.percorso);
      await riattiva();
      await attesta("annunci", sosp.percorso);
      passa("sospensione confermata mentre il commit attende: Storage respinge e non pubblica");

      const bio = await preparaValidata(T);
      const b = await duranteCommit(`update public.profiles set bio='collaudo wi018' where id='${T}'`,
        () => carica("annunci", bio.percorso, bio.bytes, bio.mime));
      misure.attesa_sotto_salvataggio_profilo_ms = b.attesaMs;
      await riuscita(b.risposta, "pubblicazione durante il salvataggio del profilo");
      await b.risposta.body?.cancel();
      ok((await esito("annunci", bio.percorso)) === true && (await statoManifest(bio.percorso)) === "pubblicato/false", "impegno chiuso");
      passa("salvataggio del proprio profilo in corso: pubblicazione riuscita senza impegno residuo");

      const vp = await preparaValidata(T, "partner-vetrine", partnerId);
      const c = await duranteCommit(
        `select set_config('request.jwt.claims', '{"sub":"${uuid(admin.id)}","role":"authenticated"}', true); select public.partner_admin_decidi('${partnerId}', 'sospendi', 'collaudo wi018')`,
        () => carica("partner-vetrine", vp.percorso, vp.bytes, vp.mime));
      await negata(c.risposta, "revoca Partner concorrente");
      misure.attesa_sotto_sospensione_partner_ms = c.attesaMs;
      ok((await identita("partner-vetrine", vp.percorso)) === "", "oggetto Partner pubblicato nonostante la sospensione");
      await esito("partner-vetrine", vp.percorso);
      await attesta("partner-vetrine", vp.percorso);
      ok((await uno(`select stato::text from private.partners where id='${partnerId}'`)) === "sospeso", "sospensione confermata");
      passa("sospensione Partner dalla porta amministrativa mentre il commit attende: Storage respinge e non pubblica");
      misure.impegni_incerti_dopo = await incerte();

    } else if (fase === "incerte") {
      ok((await incerte()) === 0, "impegni incerti preesistenti");
      const x = await nuovoUtente("incerto");
      const persi: string[] = [];
      for (let i = 0; i < 2; i++) {
        const v = await preparaValidata(x.id);
        ok((await esito("annunci", v.percorso)) === false, "esito senza oggetto");
        ok((await statoManifest(v.percorso)) === "scaduto/true", "impegno incerto");
        persi.push(v.percorso);
      }
      ok((await prenota(x.id)).stato === "storage_sospeso", "breaker per titolare");
      const altro = await nuovoUtente("estraneo");
      const libero = await prenota(altro.id);
      ok(libero.stato === "riservato", "altro titolare non bloccato");
      await esito("annunci", libero.percorso);
      passa("due scritture incerte fermano il solo titolare");
      // La scrittura ritardata non può completarsi su un impegno chiuso.
      await negataDallaGuardia(await carica("annunci", persi[0], PNG, "image/png"), [MESSAGGIO_FIRMA], "scrittura ritardata");
      passa("scrittura ritardata su impegno chiuso respinta dalla guardia");
      misure.inventario_operatore = await sql("select bucket, uscite_incerte::int as uscite_incerte, byte_impegnati::int as byte_impegnati from private.media_pubblici_impegni");
      ok((await attesta("annunci", persi[0])) !== "false", "attestazione");
      const dopo = await prenota(x.id);
      ok(dopo.stato === "riservato", "breaker riaperto");
      await esito("annunci", dopo.percorso);
      await attesta("annunci", persi[1]);
      passa("attestazione operativa riapre il titolare");

      const globali: { u: string; p: string }[] = [];
      for (let i = 0; i < 8; i++) {
        const u = await nuovoUtente(`glob${i}`, false);
        for (let j = 0; j < 2; j++) {
          const v = await preparaValidata(u.id);
          await esito("annunci", v.percorso);
          globali.push({ u: u.id, p: v.percorso });
        }
      }
      ok((await incerte()) === 16, "sedici impegni");
      ok((await prenota(altro.id)).stato === "storage_sospeso", "breaker globale");
      await attesta("annunci", globali[0].p);
      const riaperto = await prenota(altro.id);
      ok(riaperto.stato === "riservato", "breaker globale riaperto");
      await esito("annunci", riaperto.percorso);
      for (const g of globali.slice(1)) await attesta("annunci", g.p);
      ok((await incerte()) === 0, "impegni chiusi");
      passa("sedici scritture incerte fermano tutti; una attestazione riapre sotto soglia");

    } else if (fase === "rimozione") {
      const u = await nuovoUtente("rimozione");
      const pubblica = async () => {
        const v = await preparaValidata(u.id);
        await riuscita(await carica("annunci", v.percorso, v.bytes, v.mime), "pubblicazione");
        ok((await esito("annunci", v.percorso)) === true, "confermata");
        return v.percorso;
      };
      const uno_ = await pubblica();
      await negata(await eliminaFisico("annunci", uno_, u.jwt), "DELETE del client");
      const senzaClaim = await eliminaFisico("annunci", uno_);
      ok(!senzaClaim.ok, "DELETE di servizio senza claim"); await senzaClaim.body?.cancel();
      ok((await identita("annunci", uno_)) !== "", "oggetto ancora presente");
      passa("DELETE senza impegno di rimozione rifiutato anche al server");
      const claim = await rpcJson("prepara_rimozione", { p_titolare: u.id, p_bucket: "annunci", p_percorsi: [uno_] });
      ok(Array.isArray(claim) && claim.length === 1 && claim[0] === uno_, "claim");
      await riuscita(await eliminaFisico("annunci", uno_), "DELETE fisico");
      ok((await identita("annunci", uno_)) === "", "metadato assente");
      const diretta = await richiesta(`/storage/v1/object/annunci/${uno_}`, { token: amb.service });
      ok(!diretta.ok, "oggetto ancora scaricabile dall'origine"); await diretta.body?.cancel();
      await rpcJson("chiude_rimozione", { p_bucket: "annunci", p_percorsi: [uno_] });
      ok((await rpcJson("rimozione_pendente", { p_titolare: u.id, p_bucket: "annunci", p_percorsi: [uno_] })) === false, "chiusa");
      ok((await statoManifest(uno_)) === "assente", "manifest chiuso");
      const cdn = await pubblico("annunci", uno_, "?v=collaudo");
      misure.url_pubblico_dopo_delete_http = cdn.status; await cdn.body?.cancel();
      passa("rimozione con DELETE fisico confermato e impegno chiuso");

      // Autonomia di WI-018: una copia abbandonata si recupera col traffico del titolare, senza WI-019.
      const abbandonata = await pubblica();
      await sql(`update private.media_pubblici_upload set scadenza = clock_timestamp() - interval '1 second' where percorso = '${abbandonata}'`);
      const ordinario = await rpcJson("prepara_rimozione", { p_titolare: u.id, p_bucket: "annunci", p_percorsi: null });
      ok(ordinario.length === 1 && ordinario[0] === abbandonata, "recupero ordinario");
      await riuscita(await eliminaFisico("annunci", abbandonata), "DELETE del recupero");
      await rpcJson("chiude_rimozione", { p_bucket: "annunci", p_percorsi: [abbandonata] });
      ok((await statoManifest(abbandonata)) === "assente", "recuperata");
      passa("copia abbandonata recuperata dal percorso ordinario, senza manutenzione WI-019");

    } else if (fase === "tempi") {
      const u = await nuovoUtente("tempi");
      const altro = await nuovoUtente("tempi-b");
      const t0 = Date.now();
      const primo = await prenota(u.id);
      const secondo = await prenota(u.id);
      ok(primo.stato === "riservato" && secondo.stato === "riservato", "due prenotazioni");
      ok((await prenota(u.id)).stato === "occupato", "terzo posto negato");
      await new Promise((r) => setTimeout(r, 23_500 - (Date.now() - t0)));
      const preso = Date.now() - t0;
      ok((await inizia(u.id, "annunci", primo.percorso)).stato === "in_validazione", "lease preso al limite");
      misure.lease_preso_a_ms = preso;
      let ammesso = -1;
      let tentativi = 0;
      await new Promise((r) => setTimeout(r, 40_000));
      while (Date.now() - t0 < 85_000 && ammesso < 0) {
        const p = await prenota(u.id);
        tentativi++;
        if (p.stato === "riservato") {
          const s = await inizia(u.id, "annunci", p.percorso);
          if (s.stato === "in_validazione") ammesso = Date.now() - t0;
          await esito("annunci", p.percorso);
        }
        if (ammesso < 0) await new Promise((r) => setTimeout(r, 2_000));
      }
      misure.nuova_validazione_ammessa_a_ms = ammesso;
      misure.tentativi_di_riammissione = tentativi;
      ok(ammesso > 0, "recupero non osservato entro 85 s");
      ok((await valida("annunci", primo.percorso, PNG.length)) === false, "il lease scaduto non valida più");
      await negata(await carica("annunci", primo.percorso, PNG, "image/png"), "il lease scaduto non pubblica");
      await negata(await carica("annunci", secondo.percorso, PNG, "image/png"), "la prenotazione scaduta non pubblica");
      const indipendente = await prenota(altro.id);
      ok(indipendente.stato === "riservato", "altro titolare"); await esito("annunci", indipendente.percorso);
      await esito("annunci", primo.percorso); await esito("annunci", secondo.percorso);
      passa("recupero dei lease misurato e fencing del lease scaduto");

    } else if (fase === "finale") {
      const { storico } = await leggiStato();
      for (const riga of storico) {
        const file = riga.bucket === "partner-vetrine" ? WEBP : PNG;
        for (const [k, id] of [[riga.esistente, riga.identita], [riga.diretto, riga.identitaDiretto]]) {
          ok((await hashPubblico(riga.bucket, k, "lettura storica finale")) === (await hash(file)), "bytes");
          ok((await identita(riga.bucket, k)) === id, "identità");
        }
      }
      passa("4 media storici invariati a fine collaudo");
      misure.impegni = await sql("select bucket, uscite_incerte::int as uscite_incerte, rimozioni_pendenti::int as rimozioni_pendenti, rimozioni_esaurite::int as rimozioni_esaurite, ingressi_storici::int as ingressi_storici from private.media_pubblici_impegni");
      misure.soglie = await sql("select bucket, to_jsonb(l) - 'bucket' as limiti from private.media_pubblici_limiti l order by bucket");
      misure.ledger = await uno("select count(*) || ' ' || max(version) from supabase_migrations.schema_migrations");
      misure.versione_storage = await uno("select count(*) || ' ' || coalesce(max(name), '') from storage.migrations");
    } else {
      throw new Error("fase non riconosciuta");
    }
    return { fase, esito: "ok", prove: prove.length, elenco: prove, misure };
  } catch (errore) {
    return {
      fase, esito: "errore", prove: prove.length, elenco: prove, misure,
      errore: String((errore as Error).message ?? errore).replace(/[0-9a-f-]{36}/g, "<id>").slice(0, 400),
    };
  } finally {
    await db.chiudi();
  }
}
