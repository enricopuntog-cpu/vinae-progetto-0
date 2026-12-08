/**
 * WI-EXECUTION-11 — la provenienza dichiarata che non coincide con la scheda condivisa.
 *
 * Una Regione valida non è una provenienza verificata: la scheda condivisa è la dichiarazione di chi l'ha creata e
 * nessun altro utente la altera aggiungendo una bottiglia. Se l'utente porta un Paese o una Regione diversi, il
 * database li conserva come sua nota privata (e, con il consenso, come proposta al curatore) e lo dice nell'esito.
 * Qui si legge quell'esito e si scrive il messaggio per l'utente. Nessuna scelta sul dato: la decide la curatela.
 */

import { STATI_GEOGRAFIA_DICHIARATA, type StatoGeografiaDichiarata } from "@/services/types";

/** Estrae lo stato dalla risposta della porta, ignorando ogni forma inattesa. */
export function statoGeografiaDichiarata(esito: unknown): StatoGeografiaDichiarata | null {
  if (typeof esito !== "object" || esito === null) return null;
  const geografia = (esito as { geografia?: unknown }).geografia;
  if (typeof geografia !== "object" || geografia === null) return null;
  const stato = (geografia as { stato?: unknown }).stato;
  return STATI_GEOGRAFIA_DICHIARATA.includes(stato as StatoGeografiaDichiarata)
    ? (stato as StatoGeografiaDichiarata)
    : null;
}

/** Il messaggio per l'utente; `null` quando la provenienza coincide e non c'è nulla da aggiungere. */
export function messaggioGeografiaDichiarata(
  stato: StatoGeografiaDichiarata | undefined,
  { partner = false }: { partner?: boolean } = {},
): string | null {
  switch (stato) {
    case undefined:
      return null;
    case "dichiarata":
      return partner
        ? "La scheda condivisa di questo vino non ha ancora una provenienza e resta com'è. La tua indicazione è salvata come nota privata del tuo account e arriva al catalogo solo se acconsenti alla proposta."
        : "La scheda condivisa di questo vino non ha ancora una provenienza. La tua indicazione è salvata come nota personale: non modifica la scheda.";
    case "in_conflitto":
      return partner
        ? "La scheda condivisa di questo vino riporta un'altra provenienza: la scheda non è cambiata e la tua indicazione è salvata come nota privata. Arriva al catalogo solo se acconsenti alla proposta nell'inserimento delle scorte."
        : "La scheda condivisa di questo vino riporta un'altra provenienza. La tua indicazione è salvata come nota personale e la scheda non è cambiata; se acconsenti, un curatore la rivede.";
  }
}
