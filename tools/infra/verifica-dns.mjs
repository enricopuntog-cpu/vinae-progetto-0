#!/usr/bin/env node
// INFRA-01 — parità DNS di vineawineclub.com. Sola lettura, solo record pubblici, nessuna dipendenza.
//
//   node tools/infra/verifica-dns.mjs --nameserver ada.ns.cloudflare.com
//       interroga QUEL nameserver, anche prima del cambio di delega, e lo confronta con la zona versionata
//   node tools/infra/verifica-dns.mjs --solo-posta [--nameserver ...]
//       solo i record di posta e di verifica: è il controllo da ripetere dopo il cutover del sito
//
// Apice e `www`: gli indirizzi si leggono dal nameserver in esame e con `--sito netlify` (predefinito) a CIASCUNO di
// essi si apre una richiesta HTTPS, senza passare dal DNS di sistema: deve rispondere Netlify, quindi un bersaglio
// errato o un record rimasto proxied si vedono prima della delega. Con `--sito qualsiasi` basta che esistano.
// Esce 1 se un record manca o differisce.
import { readFileSync } from "node:fs";
import { Resolver } from "node:dns/promises";
import { request as richiestaHttps } from "node:https";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const ZONA = "vineawineclub.com";
const SITO = new Set([ZONA, `www.${ZONA}`]);
const pulisci = (nome) => nome.toLowerCase().replace(/\.$/, "");

/** Legge il sottoinsieme di file di zona usato qui: nome, tipo (CNAME, MX, TXT) e valore. */
export function leggiZona(testo, origine = ZONA) {
  const record = [];
  for (const riga of testo.split(/\r?\n/)) {
    if (!riga.trim() || riga.startsWith(";") || riga.startsWith("$")) continue;
    const m = /^(\S+)\s+(CNAME|MX|TXT)\s+(.+?)\s*$/.exec(riga);
    if (!m) throw new Error(`riga di zona non riconosciuta: ${riga}`);
    const [, relativo, tipo, grezzo] = m;
    const nome = relativo === "@" ? origine : `${relativo}.${origine}`;
    let valore;
    if (tipo === "TXT") valore = [...grezzo.matchAll(/"([^"]*)"/g)].map((x) => x[1]).join("");
    else if (tipo === "MX") {
      const [priorita, host] = grezzo.split(/\s+/);
      valore = `${Number(priorita)} ${pulisci(host)}`;
    } else valore = pulisci(grezzo);
    record.push({ nome, tipo, valore });
  }
  return record;
}

export const eRecordDelSito = (r) => SITO.has(r.nome) && r.tipo === "CNAME";

async function leggi(resolver, nome, tipo) {
  try {
    if (tipo === "CNAME") return (await resolver.resolveCname(nome)).map(pulisci);
    if (tipo === "MX") return (await resolver.resolveMx(nome)).map((r) => `${r.priority} ${pulisci(r.exchange)}`);
    if (tipo === "TXT") return (await resolver.resolveTxt(nome)).map((parti) => parti.join(""));
    return await resolver.resolve4(nome);
  } catch (errore) {
    if (["ENODATA", "ENOTFOUND"].includes(errore.code)) return [];
    throw errore;
  }
}

/** Confronta i record attesi con ciò che risponde `leggiRecord(nome, tipo)`. */
export async function confronta(attesi, leggiRecord) {
  const esiti = [];
  const mx = attesi.filter((r) => r.tipo === "MX");
  for (const r of attesi) {
    const trovati = await leggiRecord(r.nome, r.tipo);
    esiti.push({ ...r, ok: trovati.includes(r.valore), trovati });
  }
  // Un MX in più sposterebbe la posta, e un secondo SPF la farebbe respingere: non basta che quelli attesi ci siano.
  for (const nome of new Set(mx.map((r) => r.nome))) {
    const trovati = await leggiRecord(nome, "MX");
    const attesiQui = mx.filter((r) => r.nome === nome).length;
    esiti.push({ nome, tipo: "MX", valore: `esattamente ${attesiQui}`, ok: trovati.length === attesiQui, trovati });
    const spf = (await leggiRecord(nome, "TXT")).filter((t) => t.startsWith("v=spf1"));
    esiti.push({ nome, tipo: "TXT", valore: "un solo SPF", ok: spf.length === 1, trovati: spf });
  }
  return esiti;
}

/** Intestazione `server` di `https://nome/api/health` chiesta a QUELL'indirizzo: nome e certificato restano quelli veri. */
export function serverAllIndirizzo(nome, indirizzo) {
  return new Promise((risolvi) => {
    const richiesta = richiestaHttps({
      host: nome, servername: nome, path: "/api/health", timeout: 15_000,
      lookup: (_host, opzioni, esito) =>
        opzioni?.all ? esito(null, [{ address: indirizzo, family: 4 }]) : esito(null, indirizzo, 4),
    }, (risposta) => {
      risposta.resume();
      risolvi(String(risposta.headers.server ?? ""));
    });
    richiesta.on("timeout", () => richiesta.destroy(new Error("timeout")));
    // Un indirizzo che non risponde o non ha il certificato del dominio è una differenza, non un guasto del controllo.
    richiesta.on("error", (errore) => risolvi(`errore: ${errore.code ?? errore.message}`));
    richiesta.end();
  });
}

/** Netlify risponde con indirizzi del suo bilanciatore che cambiano: si prova chi risponde, non un indirizzo fisso. */
export async function confrontaSito(record, indirizziDi, serverDi, modo) {
  const esiti = [];
  for (const r of record) {
    const indirizzi = await indirizziDi(r.nome);
    const servitori = modo === "netlify" ? await Promise.all(indirizzi.map((ip) => serverDi(r.nome, ip))) : [];
    const ok = indirizzi.length > 0 && servitori.every((s) => s.toLowerCase() === "netlify");
    esiti.push({
      nome: r.nome, tipo: "A", ok,
      valore: modo === "netlify" ? "ogni indirizzo servito da Netlify" : "almeno un indirizzo",
      trovati: indirizzi.map((ip, i) => (servitori.length ? `${ip} (${servitori[i] || "senza server"})` : ip)),
    });
  }
  return esiti;
}

async function principale(argomenti) {
  const opzione = (nome) => {
    const i = argomenti.indexOf(nome);
    return i === -1 ? null : argomenti[i + 1];
  };
  const resolver = new Resolver({ timeout: 5000, tries: 3 });
  const pubblico = new Resolver({ timeout: 5000, tries: 3 });
  pubblico.setServers(["1.1.1.1", "8.8.8.8"]);
  const nameserver = opzione("--nameserver");
  if (nameserver) resolver.setServers(await pubblico.resolve4(nameserver));
  else resolver.setServers(["1.1.1.1", "8.8.8.8"]);

  const zona = leggiZona(readFileSync(join(dirname(fileURLToPath(import.meta.url)), `${ZONA}.zone`), "utf8"));
  const esiti = await confronta(zona.filter((r) => !eRecordDelSito(r)), (n, t) => leggi(resolver, n, t));

  if (!argomenti.includes("--solo-posta")) {
    esiti.push(...await confrontaSito(
      zona.filter(eRecordDelSito), (nome) => leggi(resolver, nome, "A"), serverAllIndirizzo, opzione("--sito") ?? "netlify",
    ));
  }

  for (const e of esiti) {
    console.log(`${e.ok ? "OK  " : "DIFF"} ${e.tipo.padEnd(5)} ${e.nome}${e.ok ? "" : `\n     atteso:  ${e.valore}\n     trovato: ${e.trovati.join(" | ") || "(nulla)"}`}`);
  }
  const differenze = esiti.filter((e) => !e.ok).length;
  console.log(`\n${esiti.length - differenze}/${esiti.length} controlli conformi (${nameserver ?? "resolver pubblici"}).`);
  if (differenze) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  principale(process.argv.slice(2)).catch((errore) => {
    console.error(`::error::${errore.code ?? ""} ${errore.message}`);
    process.exitCode = 1;
  });
}
