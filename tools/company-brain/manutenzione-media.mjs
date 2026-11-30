#!/usr/bin/env bun
// WI-019 — recupero delle foto pubbliche anche senza traffico: chiede al server dell'app di recuperare un lotto.
// Spento per difetto. La cadenza è dell'ospite autorizzato (non ancora scelto); nessun cron è aggiunto.
//
//   VINEA_MAINTENANCE_URL=https://…/api/manutenzione/media VINEA_MAINTENANCE_TOKEN=… \
//       bun tools/company-brain/manutenzione-media.mjs
import { chiamaManutenzione } from "./lib/manutenzione-media.mjs";

const { codice, corpo } = await chiamaManutenzione(process.env);
console.log(JSON.stringify(corpo));
process.exit(codice);
