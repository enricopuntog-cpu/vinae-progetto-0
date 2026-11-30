import { describe, expect, it } from "bun:test";

import { autorizzaManutenzione, recuperaMediaSenzaTraffico } from "@/lib/images/manutenzione-media";
import type { ClientMediaPubblici } from "@/lib/images/media-pubblici-server";

const TOKEN = "m".repeat(40);
const richiesta = (intestazione?: string) =>
  new Request("https://sito.example/api/manutenzione/media", {
    method: "POST", headers: intestazione ? { authorization: intestazione } : {},
  });

describe("manutenzione dei media senza traffico", () => {
  it("è spenta se il flag non è esattamente true o il token è assente o corto", () => {
    for (const ambiente of [
      {},
      { MEDIA_MAINTENANCE_ENABLED: "TRUE", MEDIA_MAINTENANCE_TOKEN: TOKEN },
      { MEDIA_MAINTENANCE_ENABLED: "1", MEDIA_MAINTENANCE_TOKEN: TOKEN },
      { MEDIA_MAINTENANCE_ENABLED: "true" },
      { MEDIA_MAINTENANCE_ENABLED: "true", MEDIA_MAINTENANCE_TOKEN: "corto" },
    ]) {
      expect(autorizzaManutenzione(richiesta(`Bearer ${TOKEN}`), ambiente)).toBe("spenta");
    }
  });

  it("accetta soltanto il token esatto", () => {
    const ambiente = { MEDIA_MAINTENANCE_ENABLED: "true", MEDIA_MAINTENANCE_TOKEN: TOKEN };
    expect(autorizzaManutenzione(richiesta(`Bearer ${TOKEN}`), ambiente)).toBe("ammessa");
    for (const intestazione of [undefined, TOKEN, `Bearer ${TOKEN}x`, `Bearer ${TOKEN.slice(1)}`, `Bearer ${"n".repeat(40)}`]) {
      expect(autorizzaManutenzione(richiesta(intestazione), ambiente)).toBe("negata");
    }
  });

  function banco(candidati: { titolare: string; bucket: string }[], falliti: string[] = []) {
    const chiamate: string[] = [];
    const client = {
      rpc: async (nome: string, argomenti: Record<string, unknown>) => {
        if (nome === "media_pubblici_da_recuperare") return { data: candidati };
        chiamate.push(`${nome}:${String(argomenti.p_titolare)}:${String(argomenti.p_percorsi)}`);
        return falliti.includes(String(argomenti.p_titolare)) ? { data: null, error: { code: "57014" } } : { data: [] };
      },
    } as unknown as ClientMediaPubblici;
    return { client, chiamate };
  }

  it("recupera ogni titolare con la porta opportunistica esistente e conta gli esiti", async () => {
    const { client, chiamate } = banco(
      [{ titolare: "a", bucket: "annunci" }, { titolare: "b", bucket: "partner-vetrine" }], ["b"]);
    expect(await recuperaMediaSenzaTraffico(client)).toEqual({ candidati: 2, riusciti: 1, falliti: 1 });
    expect(chiamate).toEqual(["media_pubblici_prepara_rimozione:a:null", "media_pubblici_prepara_rimozione:b:null"]);
  });

  it("il tempo speso a leggere l'elenco conta nel limite, così la risposta precede il chiamante", async () => {
    const { client, chiamate } = banco([{ titolare: "a", bucket: "annunci" }]);
    let istante = 0;
    const lento = {
      rpc: async (nome: string, argomenti: Record<string, unknown>) => {
        if (nome === "media_pubblici_da_recuperare") istante += 13_000;
        return (client.rpc as unknown as (n: string, a: Record<string, unknown>) => Promise<unknown>)(nome, argomenti);
      },
    } as unknown as ClientMediaPubblici;
    expect(await recuperaMediaSenzaTraffico(lento, { adesso: () => istante }))
      .toEqual({ candidati: 1, riusciti: 0, falliti: 0 });
    expect(chiamate).toEqual([]);
  });

  it("si ferma al limite di tempo senza contare come falliti i titolari non tentati", async () => {
    const { client, chiamate } = banco([{ titolare: "a", bucket: "annunci" }, { titolare: "b", bucket: "annunci" }]);
    let istante = 0;
    expect(await recuperaMediaSenzaTraffico(client, { tempoMassimoMs: 100, adesso: () => (istante += 80) }))
      .toEqual({ candidati: 2, riusciti: 1, falliti: 0 });
    expect(chiamate).toHaveLength(1);
  });

  it("un elenco illeggibile o con un bucket sconosciuto non produce un verde", async () => {
    const rotto = { rpc: async () => ({ data: null, error: { code: "42501" } }) } as unknown as ClientMediaPubblici;
    expect(await recuperaMediaSenzaTraffico(rotto)).toBeNull();
    const { client, chiamate } = banco([{ titolare: "a", bucket: "altro" }]);
    expect(await recuperaMediaSenzaTraffico(client)).toEqual({ candidati: 1, riusciti: 0, falliti: 1 });
    expect(chiamate).toEqual([]);
  });
});
