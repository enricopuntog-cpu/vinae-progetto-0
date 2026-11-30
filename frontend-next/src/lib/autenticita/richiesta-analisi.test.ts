import { describe, expect, it } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { gestisciRichiestaAnalisi, type DipendenzeRichiesta } from "./richiesta-analisi";

const RICHIESTA = "30000000-0000-4000-8000-000000000001";
/** Il percorso comincia con l'identificativo del proprietario: la porta del revisore non lo consegna (R2). */
const PERCORSO = "30000000-0000-4000-8000-000000000003/etichetta.png";
const FOTO = {
  foto_id: "30000000-0000-4000-8000-000000000002",
  byte: 10,
  mime: "image/png",
  revisore: "admin:prova",
  dichiarato: { produttore: "P", nome: "N", annata: 2019 },
  annuncio: null,
};

const richiesta = (corpo: unknown = { richiestaId: RICHIESTA }, intestazioni: Record<string, string> = {}) =>
  new Request("http://localhost:3000/api/admin/autenticita/analisi", {
    method: "POST",
    headers: { host: "localhost:3000", origin: "http://localhost:3000", "content-type": "application/json", ...intestazioni },
    body: typeof corpo === "string" ? corpo : JSON.stringify(corpo),
  });

function banco(opzioni: {
  utente?: boolean; porta?: { data?: unknown; error?: { code: string } }; analisi?: unknown; percorso?: string | null;
} = {}) {
  const analizzate: { percorso: string }[] = [];
  const chiamate: string[] = [];
  const sessione = {
    auth: { getUser: async () => ({ data: { user: opzioni.utente === false ? null : { id: "u" } } }) },
    rpc: async (nome: string) => {
      chiamate.push(`sessione:${nome}`);
      return { data: null, error: null, ...(opzioni.porta ?? { data: FOTO }) };
    },
  } as unknown as SupabaseClient;
  const deps: DipendenzeRichiesta = {
    origineConsentita: (r) => r.headers.get("origin") === "http://localhost:3000",
    sessione: async () => sessione,
    servizio: () => ({
      rpc: async (nome: string, args: { p_foto: string }) => {
        chiamate.push(`servizio:${nome}:${args.p_foto}`);
        const percorso = opzioni.percorso === undefined ? PERCORSO : opzioni.percorso;
        return { data: percorso === null ? null : { percorso, sha256: "b".repeat(64) }, error: null };
      },
    }) as unknown as SupabaseClient,
    analizza: async (foto) => {
      analizzate.push({ percorso: foto.percorso });
      chiamate.push("analizza");
      return (opzioni.analisi ?? { stato: "registrata", sha256: "a".repeat(64), esito: { autenticita: "non_determinabile" } }) as never;
    },
  };
  return { deps, chiamate, analizzate };
}

describe("richiesta di analisi della foto (solo revisore)", () => {
  it("origine estranea, corpo non valido o sessione assente: nulla viene interrogato", async () => {
    const b = banco();
    expect((await gestisciRichiestaAnalisi(richiesta(undefined, { origin: "https://altro.test" }), b.deps)).status).toBe(403);
    for (const corpo of ["{", { richiestaId: "../x" }, { richiestaId: RICHIESTA, percorso: "x" }, "x".repeat(2000)]) {
      expect((await gestisciRichiestaAnalisi(richiesta(corpo), b.deps)).status).toBe(400);
    }
    expect((await gestisciRichiestaAnalisi(richiesta(), banco({ utente: false }).deps)).status).toBe(401);
    expect(b.chiamate).toEqual([]);
  });

  it("la decide il database: non revisore 403, interruttore spento 409, foto non più valida 409, mai un'analisi", async () => {
    const casi = [
      [{ error: { code: "42501" } }, 403, "non_autorizzato"],
      [{ error: { code: "P0001" } }, 409, "non_attiva"],
      [{ error: { code: "PGRST202" } }, 503, "non_disponibile"],
      [{ data: null }, 409, "foto_non_disponibile"],
    ] as const;
    for (const [porta, status, stato] of casi) {
      const b = banco({ porta: porta as never });
      const r = await gestisciRichiestaAnalisi(richiesta(), b.deps);
      expect([r.status, ((await r.json()) as { stato: string }).stato]).toEqual([status, stato]);
      expect(b.chiamate).not.toContain("analizza");
    }
  });

  it("successo: esito senza percorso né byte, non memorizzabile", async () => {
    const r = await gestisciRichiestaAnalisi(richiesta(), banco().deps);
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    const testo = await r.text();
    expect(testo).toContain("non_determinabile");
    expect(testo).not.toContain(PERCORSO);
  });

  it("il percorso lo legge il solo server, per la foto autorizzata; se non c'è più, nessuna analisi", async () => {
    const b = banco();
    await gestisciRichiestaAnalisi(richiesta(), b.deps);
    expect(b.chiamate).toEqual([
      "sessione:azienda_admin_autenticita_foto", `servizio:autenticita_foto_riferimento:${FOTO.foto_id}`, "analizza",
    ]);
    expect(b.analizzate).toEqual([{ percorso: PERCORSO }]);
    const sparita = banco({ percorso: null });
    const r = await gestisciRichiestaAnalisi(richiesta(), sparita.deps);
    expect([r.status, ((await r.json()) as { stato: string }).stato]).toEqual([409, "foto_non_disponibile"]);
    expect(sparita.analizzate).toEqual([]);
  });

  it("un corpo oltre il tetto si interrompe appena lo supera, senza leggerlo tutto e senza interrogare nulla", async () => {
    let pezzi = 0;
    let annullato = false;
    const corpo = new ReadableStream<Uint8Array>({
      pull: (c) => {
        pezzi++;
        c.enqueue(new Uint8Array(150).fill(120));
        if (pezzi > 1000) c.close();
      },
      cancel: () => { annullato = true; },
    });
    const b = banco();
    const r = await gestisciRichiestaAnalisi(new Request("http://localhost:3000/api/admin/autenticita/analisi", {
      method: "POST", headers: { host: "localhost:3000", origin: "http://localhost:3000" }, body: corpo,
    }), b.deps);
    expect(r.status).toBe(400);
    expect(annullato).toBe(true);
    expect(pezzi).toBeLessThan(10);
    expect(b.chiamate).toEqual([]);
  });

  it("acquisizione spenta, foto cambiata o OCR assente sono esiti dichiarati, non successi", async () => {
    for (const [stato, status] of [
      ["acquisizione_disattivata", 409], ["non_piu_valida", 409], ["ocr_non_disponibile", 503], ["registrazione_non_riuscita", 503],
    ] as const) {
      expect((await gestisciRichiestaAnalisi(richiesta(), banco({ analisi: { stato } }).deps)).status).toBe(status);
    }
  });

  it("un'analisi alla volta: la seconda concorrente riceve 429 e non decodifica", async () => {
    let sblocca = () => {};
    const attesa = new Promise<void>((r) => (sblocca = r));
    const b = banco();
    const lenta: DipendenzeRichiesta = {
      ...b.deps,
      analizza: async () => {
        await attesa;
        return { stato: "non_piu_valida" };
      },
    };
    const prima = gestisciRichiestaAnalisi(richiesta(), lenta);
    await new Promise((r) => setTimeout(r, 10));
    expect((await gestisciRichiestaAnalisi(richiesta(), b.deps)).status).toBe(429);
    sblocca();
    await prima;
    expect((await gestisciRichiestaAnalisi(richiesta(), b.deps)).status).toBe(200);
  });
});
