// WI-EXECUTION-19 D — contratto del controllo di assenza (dead-man's switch), SIMULATO.
//
// Il controllo vero vive FUORI da Railway, Supabase e GitHub (Healthchecks.io nel disegno raccomandato, VPM_022C_OBS_01.md) e non è
// creato. Questo modulo è il suo contratto in codice puro, per provare che la finestra, la tolleranza e le anomalie fanno ciò che il
// documento WI_EXECUTION_19_ABSENCE_CONTROL.md dichiara. Nessuna rete, nessun orologio: l'istante è un parametro.
//
// Contratto (lo stesso di un controllo a periodo e tolleranza):
//   - un segnale = un istante, senza corpo; arriva solo a esito verde dell'osservatore (`presenzaSeVerde`);
//   - stato `in_attesa` fino al primo segnale (un controllo mai visto non è verde);
//   - `ok` se l'ultimo segnale è più giovane del periodo;
//   - `in_tolleranza` se più vecchio del periodo ma entro periodo + tolleranza (ritardi del cron, di GitHub, di Railway);
//   - `assente` oltre: è l'allarme P0, UNA volta per episodio; il ritorno di un segnale lo chiude (un episodio nuovo è un altro avviso);
//   - un segnale con istante nel futuro (orologio sballato) non vale come presenza: è un'anomalia, non un verde.

export const STATI = Object.freeze({ attesa: "in_attesa", ok: "ok", tolleranza: "in_tolleranza", assente: "assente" });

/** Parametri raccomandati: osservatore ogni 30 minuti con 30 di tolleranza (WI-016, VPM_022C_OBS_01.md). */
export const CONTROLLO_OSSERVATORE = Object.freeze({ periodoMinuti: 30, tolleranzaMinuti: 30 });

const MINUTO = 60_000;

export function statoControllo({ periodoMinuti, tolleranzaMinuti }, segnali, adesso) {
  const t = adesso instanceof Date ? adesso.getTime() : adesso;
  const validi = [];
  const anomalie = [];
  for (const s of segnali) {
    const v = s instanceof Date ? s.getTime() : s;
    if (!Number.isFinite(v)) anomalie.push("segnale_illeggibile");
    else if (v > t) anomalie.push("segnale_nel_futuro");
    else validi.push(v);
  }
  if (validi.length === 0) return { stato: STATI.attesa, minutiDalSegnale: null, anomalie: [...new Set(anomalie)] };
  const minuti = (t - Math.max(...validi)) / MINUTO;
  const stato = minuti <= periodoMinuti ? STATI.ok : minuti <= periodoMinuti + tolleranzaMinuti ? STATI.tolleranza : STATI.assente;
  return { stato, minutiDalSegnale: Math.floor(minuti), anomalie: [...new Set(anomalie)] };
}

/** Gli avvisi che il controllo invierebbe scorrendo il tempo a passi di un minuto: uno per episodio di assenza, uno al ritorno. */
export function avvisiNelTempo(controllo, segnali, da, a) {
  const avvisi = [];
  let assente = false;
  const inizio = Number(da);
  const fine = Number(a);
  if (!Number.isFinite(inizio) || !Number.isFinite(fine)) throw new TypeError('avvisiNelTempo: intervallo non valido');
  for (let t = inizio; t <= fine; t += MINUTO) {
    const fino = segnali.filter((s) => s <= t);
    const { stato } = statoControllo(controllo, fino, t);
    if (stato === STATI.assente && !assente) {
      assente = true;
      avvisi.push({ al: t, tipo: "assenza" });
    } else if (stato !== STATI.assente && assente && stato !== STATI.attesa) {
      assente = false;
      avvisi.push({ al: t, tipo: "ripresa" });
    }
  }
  return avvisi;
}
