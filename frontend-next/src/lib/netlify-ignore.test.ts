/**
 * Il comando `ignore` di Netlify eseguito davvero: le anteprime sono chiuse per difetto e Production si costruisce
 * come prima. Uscita 0 = build annullato.
 */
import { describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const radice = join(import.meta.dir, "..", "..");
const SEGRETO = "chiave-finta-che-non-deve-comparire";

const esegui = (env: Record<string, string | undefined>) => {
  const r = spawnSync("bash", ["scripts/netlify-ignore.sh"], {
    cwd: radice,
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", ...env } as unknown as NodeJS.ProcessEnv,
  });
  return { annullato: r.status === 0, uscita: `${r.stdout}${r.stderr}` };
};

describe("comando ignore di Netlify", () => {
  it("è quello dichiarato in netlify.toml", () => {
    expect(readFileSync(join(radice, "..", "netlify.toml"), "utf8")).toContain('ignore = "bash scripts/netlify-ignore.sh"');
  });

  it("anteprime e deploy di ramo non partono per difetto, con o senza chiave", () => {
    for (const CONTEXT of ["deploy-preview", "branch-deploy", "dev", ""]) {
      expect(esegui({ CONTEXT }).annullato).toBe(true);
      expect(esegui({ CONTEXT, VINEA_NETLIFY_ANTEPRIME: "true" }).annullato).toBe(true);
    }
  });

  it("anche se consentite, non partono quando la chiave privilegiata è visibile, e il valore non si stampa", () => {
    const r = esegui({ CONTEXT: "deploy-preview", VINEA_NETLIFY_ANTEPRIME: "consentite", SUPABASE_SERVICE_ROLE_KEY: SEGRETO });
    expect(r.annullato).toBe(true);
    expect(r.uscita).not.toContain(SEGRETO);
  });

  it("consentite e senza chiave, partono", () => {
    expect(esegui({ CONTEXT: "deploy-preview", VINEA_NETLIFY_ANTEPRIME: "consentite" }).annullato).toBe(false);
  });

  it("Production si costruisce anche con la chiave; senza un riferimento precedente non si salta mai", () => {
    for (const extra of [{}, { CACHED_COMMIT_REF: "abc", COMMIT_REF: "abc" }, { COMMIT_REF: "abc" }]) {
      const r = esegui({ CONTEXT: "production", SUPABASE_SERVICE_ROLE_KEY: SEGRETO, ...extra });
      expect(r.annullato).toBe(false);
      expect(r.uscita).not.toContain(SEGRETO);
    }
  });

  it("Production con un riferimento sconosciuto al repository: nel dubbio si costruisce", () => {
    expect(esegui({ CONTEXT: "production", CACHED_COMMIT_REF: "0".repeat(40), COMMIT_REF: "1".repeat(40) }).annullato)
      .toBe(false);
  });
});
