#!/usr/bin/env node
// INFRA-01 — ferma la build dell'immagine se una variabile PUBBLICA contiene una credenziale server. Il Dockerfile
// controlla i nomi degli `ARG`; qui si controlla l'errore umano sui valori (publishable e secret scambiate, o la
// `service_role` legacy nello slot della anon), che finirebbe nel bundle del browser al primo build.
// Stampa soltanto il NOME della variabile, mai il valore né una sua parte.
import { pathToFileURL } from "node:url";

const PREFISSI_SERVER = ["sb_secret_", "sk_live_", "sk_test_", "rk_live_", "rk_test_", "whsec_"];

const eServiceRole = (valore) => {
  const parti = valore.split(".");
  if (parti.length !== 3) return false;
  try {
    return JSON.parse(Buffer.from(parti[1], "base64url").toString("utf8"))?.role === "service_role";
  } catch {
    return false;
  }
};

/** Nomi, ordinati, delle variabili pubbliche che contengono una credenziale server. */
export const pubblicheConSegreto = (ambiente) =>
  Object.entries(ambiente)
    .filter(([nome]) => nome.startsWith("NEXT_PUBLIC_"))
    .filter(([, valore]) => {
      const pulito = String(valore ?? "").trim().replace(/^["']|["']$/g, "");
      return PREFISSI_SERVER.some((prefisso) => pulito.startsWith(prefisso)) || eServiceRole(pulito);
    })
    .map(([nome]) => nome)
    .sort();

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const sbagliate = pubblicheConSegreto(process.env);
  if (sbagliate.length) {
    console.error(`::error::Credenziale server in una variabile pubblica: ${sbagliate.join(", ")}. Build fermata.`);
    console.error("Correggere il valore nella piattaforma. Se l'immagine o il sito sono già stati pubblicati con quel valore, quella chiave va sostituita.");
    process.exit(1);
  }
}
