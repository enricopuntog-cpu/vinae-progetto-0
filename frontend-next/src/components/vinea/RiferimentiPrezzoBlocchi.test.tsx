import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { apriDom, chiudiDom } from "@/test/dom";
import { valutaRiferimenti, type OsservazioneRiferimento } from "@/lib/prezzi/riferimenti";

apriDom();
const { cleanup, render, screen } = await import("@testing-library/react");
const { RiferimentiPrezzoBlocchi } = await import("./RiferimentiPrezzoBlocchi");

afterEach(cleanup);
afterAll(chiudiDom);

const ADESSO = new Date("2026-12-09T12:00:00Z");
const S = { vinoId: "pw", annata: 2018, formatoMl: 750, valuta: "eur" };
let n = 0;
const o = (categoria: OsservazioneRiferimento["categoria"], centesimi: number, x: Partial<OsservazioneRiferimento> = {}): OsservazioneRiferimento => ({
  id: `o${++n}`, categoria, centesimi, valuta: "eur", osservatoIl: "2026-11-01T10:00:00Z", fonte: `f${n % 3}`, vinoId: "pw", annata: 2018,
  nonMillesimato: false, formatoMl: 750, lottoBottiglie: null, imposteIncluse: null, commissioniAstaCents: null, spedizioneCents: null,
  condizione: null, condizioneBase: null, evento: null, ...x,
});

describe("WI-EXECUTION-15 D — blocchi di riferimento separati", () => {
  it("senza dati: un solo messaggio onesto, nessun prezzo e nessuno zero", () => {
    render(<RiferimentiPrezzoBlocchi r={valutaRiferimenti(S, [], ADESSO)} collegamento={false} esternaAbilitata />);
    const t = screen.getByRole("status").textContent ?? "";
    expect(t).toContain("Nessun riferimento di mercato disponibile");
    expect(t).toContain("non è ancora collegato al catalogo");
    expect(t).toContain("Dati insufficienti: 0 vendite concluse comparabili");
    expect(t).not.toMatch(/0,00\s?€/);
    expect(screen.queryByTestId("blocco-aste")).toBeNull();
  });

  it("ogni categoria sta nel proprio blocco e dichiara cosa non è; asta con commissioni a parte; costo personale da solo", () => {
    const r = valutaRiferimenti(
      S,
      [
        o("richiesto_privato", 30000), o("richiesto_privato", 31000), o("richiesto_privato", 32000),
        o("retail_pubblicato", 26000, { imposteIncluse: true }), o("retail_pubblicato", 27000, { imposteIncluse: true }), o("retail_pubblicato", 28000, { imposteIncluse: true }),
        o("asta_aggiudicata", 60000, { lottoBottiglie: 6, commissioniAstaCents: 12000 }),
      ],
      ADESSO,
      { centesimi: 9000, valuta: "eur" },
    );
    render(<RiferimentiPrezzoBlocchi r={r} collegamento esternaAbilitata />);
    expect(screen.getByTestId("blocco-richiesti").textContent).toContain("Sono richieste, non vendite");
    expect(screen.getByTestId("blocco-retail").textContent).toContain("Imposte incluse");
    expect(screen.getByTestId("blocco-aste").textContent).toContain("commissioni");
    expect(screen.getByTestId("blocco-aste").textContent).toContain("a parte");
    expect(screen.getByTestId("blocco-costo-personale").textContent).toContain("privato");
    expect(screen.getByTestId("blocco-realizzato").textContent).toContain("Dati insufficienti");
    expect(screen.queryByTestId("nessun-riferimento")).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("non cambiano il prezzo che scegli tu");
  });

  it("le esclusioni e i duplicati sono dichiarati, non nascosti", () => {
    const r = valutaRiferimenti(S, [o("richiesto_privato", 1000, { annata: 2017 }), o("asta_aggiudicata", 1000)], ADESSO);
    render(<RiferimentiPrezzoBlocchi r={r} collegamento esternaAbilitata />);
    expect(screen.getByTestId("riferimenti-esclusi").textContent).toContain("annata diversa");
    expect(screen.getByTestId("riferimenti-esclusi").textContent).toContain("lotto non indicato");
  });
});
