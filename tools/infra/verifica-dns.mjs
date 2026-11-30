#!/usr/bin/env node
// INFRA-01 — parità DNS di vineawineclub.com. Sola lettura, solo record pubblici, nessuna dipendenza.
//
//   node tools/infra/verifica-dns.mjs --nameserver ada.ns.cloudflare.com
//       interroga QUEL nameserver, anche prima del cambio di delega, e lo confronta con la zona versionata
//   node tools/infra/verifica-dns.mjs --solo-posta [--nameserver ...]
//       solo i record di posta e di verifica: è il controllo da ripetere dopo il cutover del sito
//
// L'apice e `www` si confrontano solo con `--sito netlify` (predefinito: gli indirizzi devono coincidere con quelli
// del bersaglio Netlify); con `--sito qualsiasi` basta che rispondano. Esce 1 se un record manca o differisce.
import { readFileSync } from "node:fs";
import { Resolver } from "node:dns/promises";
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
    for (const r of zona.filter(eRecordDelSito)) {
      const indirizzi = await leggi(resolver, r.nome, "A");
      let ok = indirizzi.length > 0;
      if (ok && (opzione("--sito") ?? "netlify") === "netlify") {
        // Netlify risponde con indirizzi del suo bilanciatore che cambiano: si verifica che il server del dominio sia
        // ancora Netlify, non un indirizzo fisso.
        const risposta = await fetch(`https://${r.nome}/api/health`, { redirect: "manual", signal: AbortSignal.timeout(15000) });
        ok = (risposta.headers.get("server") ?? "").toLowerCase() === "netlify";
      }
      esiti.push({ nome: r.nome, tipo: "A", valore: "sito raggiungibile", ok, trovati: indirizzi });
    }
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
