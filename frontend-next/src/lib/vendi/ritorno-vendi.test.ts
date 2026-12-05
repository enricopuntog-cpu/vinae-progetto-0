import { describe, expect, test } from "bun:test";
import { codaRitornoVendi } from "./ritorno-vendi";

const BOTTIGLIA = "cf52243b-e05c-48bc-a466-c23575055ad4";
const coda = (query: string) => codaRitornoVendi(new URLSearchParams(query));

describe("codaRitornoVendi: che cosa di /vendi sopravvive all'accesso", () => {
  test("la bottiglia scelta e la modalità vendita tornano insieme", () => {
    expect(coda(`mode=sell&bottiglia=${BOTTIGLIA}`)).toBe(`?mode=sell&bottiglia=${BOTTIGLIA}`);
    expect(coda("mode=sell")).toBe("?mode=sell");
    expect(coda(`bottiglia=${BOTTIGLIA}`)).toBe(`?bottiglia=${BOTTIGLIA}`);
  });

  test("senza parametri riconosciuti la meta resta la pagina nuda", () => {
    expect(coda("")).toBe("");
    expect(coda("mode=catalog")).toBe("");
  });

  test("nulla di non riconosciuto entra nella meta", () => {
    expect(coda("next=//evil.example&mode=altro&utm_source=x")).toBe("");
    expect(coda("bottiglia=//evil.example")).toBe("");
    expect(coda(`bottiglia=${BOTTIGLIA}%26next%3Dhttps%3A%2F%2Fevil.example`)).toBe("");
    expect(coda(`bottiglia=${BOTTIGLIA}%0A`)).toBe("");
    expect(coda("mode=sell%23frammento")).toBe("");
  });
});
