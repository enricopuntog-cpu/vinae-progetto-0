// Aiuto dei test (WI-EXECUTION-17): un processo che conta N richieste nel registro condiviso.
import { recordRequest } from '../../acquisition/ledger.mjs';

const [path, n] = process.argv.slice(2);
for (let i = 0; i < Number(n); i += 1) recordRequest(path, Date.now());
