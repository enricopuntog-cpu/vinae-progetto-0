/**
 * WI-EXECUTION-11 / A.2 — lo stato della provenienza dichiarata che il database restituisce, e il messaggio all'utente.
 */
import { describe, expect, it } from "bun:test";
import { messaggioGeografiaDichiarata, statoGeografiaDichiarata } from "./dichiarata";

describe("statoGeografiaDichiarata", () => {
  it("legge i due stati ammessi", () => {
    expect(statoGeografiaDichiarata({ geografia: { stato: "dichiarata" } })).toBe("dichiarata");
    expect(statoGeografiaDichiarata({ geografia: { stato: "in_conflitto" } })).toBe("in_conflitto");
  });
  it("ignora ogni altra forma: assente, stato sconosciuto, tipi sbagliati", () => {
    expect(statoGeografiaDichiarata({})).toBeNull();
    expect(statoGeografiaDichiarata({ geografia: { stato: "coincide" } })).toBeNull();
    expect(statoGeografiaDichiarata({ geografia: "dichiarata" })).toBeNull();
    expect(statoGeografiaDichiarata({ geografia: null })).toBeNull();
    expect(statoGeografiaDichiarata(null)).toBeNull();
    expect(statoGeografiaDichiarata("in_conflitto")).toBeNull();
  });
});

describe("messaggioGeografiaDichiarata", () => {
  it("nessun messaggio quando la provenienza coincide", () => {
    expect(messaggioGeografiaDichiarata(undefined)).toBeNull();
  });
  it("dice che la scheda non è cambiata e che l'indicazione è una nota personale", () => {
    expect(messaggioGeografiaDichiarata("in_conflitto")).toContain("la scheda non è cambiata");
    expect(messaggioGeografiaDichiarata("in_conflitto")).toContain("nota personale");
    expect(messaggioGeografiaDichiarata("dichiarata")).toContain("non modifica la scheda");
  });
  it("il Partner non ha una nota personale: il messaggio non la promette", () => {
    expect(messaggioGeografiaDichiarata("in_conflitto", { partner: true })).not.toContain("nota personale");
    expect(messaggioGeografiaDichiarata("dichiarata", { partner: true })).not.toContain("nota personale");
  });
});
