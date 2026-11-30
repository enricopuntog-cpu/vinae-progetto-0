/**
 * WI-020 — il revisore guarda la foto consensata: stessa catena di controlli dell'analisi, copia ridisegnata senza
 * metadati, traccia della visione prima della consegna. Fixture sintetiche, `sharp` vero.
 */
import { describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import sharp from "sharp";
import { gestisciRichiestaVisione, visioneReale, type DipendenzeVisione } from "./richiesta-visione";

const etichetta = readFileSync(join(import.meta.dir, "..", "vendi", "foto-etichetta", "__fixtures__", "etichetta-di-prova.png"));
const IMPRONTA = createHash("sha256").update(etichetta).digest("hex");
const RICHIESTA = "30000000-0000-4000-8000-000000000001";
const PERCORSO = "30000000-0000-4000-8000-000000000003/etichetta.png";
const FOTO = {
  foto_id: "30000000-0000-4000-8000-000000000002",
  byte: etichetta.length,
  mime: "image/png",
  revisore: "admin:prova",
  dichiarato: { produttore: "P", nome: "N", annata: 2019 },
  annuncio: null,
};

const richiesta = (corpo: unknown = { richiestaId: RICHIESTA }, intestazioni: Record<string, string> = {}) =>
  new Request("http://localhost:3000/api/admin/autenticita/foto", {
    method: "POST",
    headers: { host: "localhost:3000", origin: "http://localhost:3000", "content-type": "application/json", ...intestazioni },
    body: typeof corpo === "string" ? corpo : JSON.stringify(corpo),
  });

function banco(opzioni: {
  utente?: boolean; porta?: { data?: unknown; error?: { code: string } }; riferimento?: unknown;
  byte?: Uint8Array | null; visione?: string;
} = {}) {
  const chiamate: string[] = [];
  const registrate: Record<string, unknown>[] = [];
  const sessione = {
    auth: { getUser: async () => ({ data: { user: opzioni.utente === false ? null : { id: "u" } } }) },
    rpc: async (nome: string) => {
      chiamate.push(`sessione:${nome}`);
      return { data: null, error: null, ...(opzioni.porta ?? { data: FOTO }) };
    },
  } as unknown as SupabaseClient;
  const servizio = {
    rpc: async (nome: string, args: Record<string, unknown>) => {
      chiamate.push(`servizio:${nome}`);
      if (nome === "autenticita_foto_riferimento") {
        return {
          data: opzioni.riferimento === undefined ? { percorso: PERCORSO, sha256: IMPRONTA } : opzioni.riferimento,
          error: null,
        };
      }
      registrate.push(args);
      return { data: opzioni.visione ?? "registrata", error: null };
    },
    storage: {
      from: () => ({
        download: async () => {
          chiamate.push("servizio:download");
          const byte = opzioni.byte === undefined ? etichetta : opzioni.byte;
          return byte ? { data: new Blob([new Uint8Array(byte)]), error: null } : { data: null, error: {} };
        },
      }),
    },
  } as unknown as SupabaseClient;
  const deps: DipendenzeVisione = {
    origineConsentita: (r) => r.headers.get("origin") === "http://localhost:3000",
    sessione: async () => sessione,
    servizio: () => servizio,
    mostra: visioneReale,
  };
  return { deps, chiamate, registrate };
}

const stato = async (r: Response) => [r.status, ((await r.json()) as { stato: string }).stato];

describe("visione della foto consensata (solo revisore)", () => {
  it("origine estranea, corpo non valido o sessione assente: nessuna lettura del file", async () => {
    const b = banco();
    expect((await gestisciRichiestaVisione(richiesta(undefined, { origin: "https://altro.test" }), b.deps)).status).toBe(403);
    expect((await gestisciRichiestaVisione(richiesta({ richiestaId: RICHIESTA, percorso: "x" }), b.deps)).status).toBe(400);
    expect((await gestisciRichiestaVisione(richiesta(), banco({ utente: false }).deps)).status).toBe(401);
    expect(b.chiamate).toEqual([]);
  });

  it("non revisore, interruttore spento, consenso ritirato: nessuno scarico e nessuna immagine", async () => {
    const casi = [
      [{ error: { code: "42501" } }, 403, "non_autorizzato"],
      [{ error: { code: "P0001" } }, 409, "non_attiva"],
      [{ data: null }, 409, "foto_non_disponibile"],
    ] as const;
    for (const [porta, status, atteso] of casi) {
      const b = banco({ porta: porta as never });
      expect(await stato(await gestisciRichiestaVisione(richiesta(), b.deps))).toEqual([status, atteso]);
      expect(b.chiamate).not.toContain("servizio:download");
    }
    const revocata = banco({ riferimento: null });
    expect(await stato(await gestisciRichiestaVisione(richiesta(), revocata.deps))).toEqual([409, "foto_non_disponibile"]);
    expect(revocata.chiamate).not.toContain("servizio:download");
  });

  it("consegna una copia JPEG senza metadati, non memorizzabile, legata all'impronta consensata e tracciata", async () => {
    const b = banco();
    const r = await gestisciRichiestaVisione(richiesta(), b.deps);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("image/jpeg");
    expect(r.headers.get("cache-control")).toBe("private, no-store");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(r.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(r.headers.get("x-vinea-sha256")).toBe(IMPRONTA);
    const copia = Buffer.from(await r.arrayBuffer());
    const info = await sharp(copia).metadata();
    expect([info.format, info.exif, info.xmp, info.icc]).toEqual(["jpeg", undefined, undefined, undefined]);
    expect(copia.includes(Buffer.from(PERCORSO.split("/")[0]!))).toBe(false);
    expect(b.registrate).toEqual([{ p_foto: FOTO.foto_id, p_sha256: IMPRONTA, p_revisore: FOTO.revisore }]);
    expect(b.chiamate).toEqual([
      "sessione:azienda_admin_autenticita_foto", "servizio:autenticita_foto_riferimento", "servizio:download",
      "servizio:autenticita_foto_visione_registra",
    ]);
  });

  it("se il ritiro vince fra scarico e consegna, l'immagine non esce", async () => {
    const b = banco({ visione: "non_piu_valida" });
    const r = await gestisciRichiestaVisione(richiesta(), b.deps);
    expect(r.headers.get("content-type")).toContain("application/json");
    expect(await stato(r)).toEqual([409, "non_piu_valida"]);
  });

  it("byte diversi da quelli consensati, anche della stessa lunghezza: nulla da mostrare e nessuna traccia", async () => {
    const alterati = Buffer.from(etichetta);
    alterati[alterati.length - 1] ^= 1;
    const b = banco({ byte: alterati });
    expect(await stato(await gestisciRichiestaVisione(richiesta(), b.deps))).toEqual([409, "non_piu_valida"]);
    expect(b.registrate).toEqual([]);
  });

  it("con l'acquisizione reale spenta una foto che non è una fixture non si mostra", async () => {
    const altra = await sharp(etichetta).jpeg({ quality: 90 }).toBuffer();
    const impronta = createHash("sha256").update(altra).digest("hex");
    const b = banco({ byte: altra, riferimento: { percorso: PERCORSO, sha256: impronta } });
    b.deps.sessione = banco({ porta: { data: { ...FOTO, byte: altra.length, mime: "image/jpeg" } } }).deps.sessione;
    expect(await stato(await gestisciRichiestaVisione(richiesta(), b.deps))).toEqual([409, "acquisizione_disattivata"]);
    expect(b.registrate).toEqual([]);
  });
});
