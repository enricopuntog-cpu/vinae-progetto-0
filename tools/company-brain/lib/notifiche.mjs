// WI-019 — politica di notifica decisa dal founder, come funzione pura sui casi di `brain.notifiche_incidenti()`:
// P0 avviso subito, con escalation finché nessuno lo prende in carico; P1 una notifica con evidenze e azione;
// P2 un riepilogo al massimo ogni 24 ore; P3 nessuna notifica. Un incidente correlato è un solo caso. Il canale non è
// scelto: questo modulo non invia nulla da sé, e si registra soltanto ciò che un canale conferma di avere recapitato.

export const POLITICA = { escalationMinuti: 30, riepilogoOre: 24 };

const rango = (severita) => Number(String(severita).slice(1));
const minutiDa = (istante, ora) => (ora.getTime() - Date.parse(istante)) / 60_000;

const estratto = ({ incidente, codici, anomalie, occorrenze, dal, azione }) =>
  ({ incidente, codici, anomalie, occorrenze, dal, azione });

export function pianificaNotifiche(casi, ora, politica = POLITICA) {
  const messaggi = [];
  const riepilogo = [];
  let ultimoRiepilogo = null;
  for (const c of casi) {
    if (c.ultimo_riepilogo && (!ultimoRiepilogo || Date.parse(c.ultimo_riepilogo) > Date.parse(ultimoRiepilogo))) {
      ultimoRiepilogo = c.ultimo_riepilogo;
    }
    // «già detto» = recapitato a questa gravità o a una più alta
    const detti = (c.recapiti ?? []).filter((r) => rango(r.severita) <= rango(c.severita));
    if (c.severita === "P0") {
      if (detti.length === 0) messaggi.push({ tipo: "immediata", severita: "P0", casi: [estratto(c)] });
      else if (!c.presa_in_carico && detti.every((r) => minutiDa(r.il, ora) >= politica.escalationMinuti)) {
        messaggi.push({ tipo: "escalation", severita: "P0", casi: [estratto(c)] });
      }
    } else if (c.severita === "P1") {
      if (detti.length === 0) messaggi.push({ tipo: "notifica", severita: "P1", casi: [estratto(c)] });
    } else if (c.severita === "P2" && detti.every((r) => minutiDa(r.il, ora) >= politica.riepilogoOre * 60)) {
      riepilogo.push(estratto(c));
    }
  }
  messaggi.sort((a, b) => rango(a.severita) - rango(b.severita));
  if (riepilogo.length && (!ultimoRiepilogo || minutiDa(ultimoRiepilogo, ora) >= politica.riepilogoOre * 60)) {
    messaggi.push({ tipo: "riepilogo", severita: "P2", casi: riepilogo });
  }
  return messaggi;
}

/**
 * `canale` = { nome, invia(messaggio) -> { consegnata, riferimento } }. Un invio fallito o non confermato non si
 * registra, quindi torna al giro successivo. `registra` scrive un recapito per ogni caso del messaggio.
 */
export async function consegna(piano, canale, registra) {
  const esito = { consegnate: 0, non_consegnate: 0, casi_registrati: 0, non_registrati: 0 };
  for (const messaggio of piano) {
    let risposta;
    try {
      risposta = await canale.invia(messaggio);
    } catch {
      risposta = null;
    }
    if (risposta?.consegnata !== true || !risposta.riferimento) {
      esito.non_consegnate++;
      continue;
    }
    esito.consegnate++;
    for (const caso of messaggio.casi) {
      let registrato;
      try {
        registrato = await registra({ incidente: caso.incidente, severita: messaggio.severita, tipo: messaggio.tipo,
          canale: canale.nome, riferimento: risposta.riferimento });
      } catch {
        registrato = false;
      }
      if (registrato === false) esito.non_registrati++;
      else esito.casi_registrati++;
    }
  }
  return esito;
}
