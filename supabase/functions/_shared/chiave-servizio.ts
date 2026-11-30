// INFRA-01 — la chiave privilegiata del client amministrativo delle Edge Function, in un punto solo.
//
// La adozione delle secret key nuove è ESPLICITA. Un merge distribuisce le function entro un minuto e
// `SUPABASE_SECRET_KEYS` può esistere già nel loro ambiente: finché il secret `VINEA_USE_NEW_SUPABASE_KEYS`
// non vale esattamente "true", si usa la `service_role` di prima. Il nome non può iniziare con `SUPABASE_`,
// prefisso riservato alla piattaforma.
//
// Acceso, non si ripiega sulla legacy: un ripiego nasconderebbe la configurazione sbagliata fino al giorno in
// cui le chiavi legacy vengono disattivate. Gli errori nominano la variabile e mai un valore.
//
// La secret key nuova non è un JWT: va a PostgREST, Auth e Storage, dove `apikey` e `Authorization` identici
// sono ammessi (supabase-js fa così). Non autorizza `verify_jwt` verso un'altra function.

export const FLAG_CHIAVI_NUOVE = "VINEA_USE_NEW_SUPABASE_KEYS";

const nomeMancante = (nome: string) => new Error(`Configurazione server mancante: ${nome}`);

export const chiaveServizio = (leggi: (nome: string) => string | undefined): string => {
  if (leggi(FLAG_CHIAVI_NUOVE) !== "true") {
    const legacy = leggi("SUPABASE_SERVICE_ROLE_KEY");
    if (!legacy) throw nomeMancante("SUPABASE_SERVICE_ROLE_KEY");
    return legacy;
  }

  let chiave: unknown;
  try {
    chiave = (JSON.parse(leggi("SUPABASE_SECRET_KEYS") ?? "") as { default?: unknown } | null)?.default;
  } catch {
    // Il messaggio di `JSON.parse` può riportare un pezzo del valore: non si propaga.
    chiave = undefined;
  }
  if (typeof chiave !== "string" || !chiave.startsWith("sb_secret_")) {
    throw nomeMancante("SUPABASE_SECRET_KEYS");
  }
  return chiave;
};
