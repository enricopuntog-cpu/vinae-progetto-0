import type { Geografia } from "./geografia";

/**
 * Una geografia di prova, con la stessa FORMA di quella che il database serve
 * (`public.wine_countries`/`wine_regions` e i loro alias) e con i casi che il
 * mandato WI-EXECUTION-09 nomina: omonimie (Mosella in Francia e in Germania),
 * duplicati di fonte (Burgundy/Bourgogne), sinonimi (Piedmont), un territorio
 * che esiste solo in un paese (Rioja in Spagna, La Rioja in Argentina).
 */
export const GEO: Geografia = {
  paesi: [
    { iso: "IT", nome: "Italia", alias: ["Italy"] },
    { iso: "FR", nome: "Francia", alias: ["France"] },
    { iso: "DE", nome: "Germania", alias: ["Germany", "Deutschland"] },
    { iso: "ES", nome: "Spagna", alias: ["Spain", "España"] },
    { iso: "US", nome: "Stati Uniti", alias: ["United States", "USA"] },
    { iso: "AR", nome: "Argentina", alias: [] },
    { iso: "AU", nome: "Australia", alias: [] },
    { iso: "GE", nome: "Georgia", alias: [] },
  ],
  regioni: [
    { paese: "IT", nome: "Piemonte", alias: ["Piedmont"] },
    { paese: "IT", nome: "Toscana", alias: ["Tuscany"] },
    { paese: "IT", nome: "Sicilia", alias: ["Sicily"] },
    { paese: "IT", nome: "Emilia-Romagna", alias: ["Emilia Romagna"] },
    { paese: "IT", nome: "Valle d'Aosta", alias: ["Aosta Valley"] },
    { paese: "FR", nome: "Bordeaux", alias: [] },
    { paese: "FR", nome: "Borgogna", alias: ["Burgundy", "Bourgogne"] },
    { paese: "FR", nome: "Mosella", alias: ["Moselle"] },
    { paese: "DE", nome: "Mosella", alias: ["Mosel"] },
    { paese: "DE", nome: "Rheingau", alias: [] },
    { paese: "ES", nome: "Rioja", alias: [] },
    { paese: "AR", nome: "La Rioja", alias: [] },
    { paese: "AR", nome: "Mendoza", alias: [] },
    { paese: "US", nome: "California", alias: [] },
    { paese: "AU", nome: "South Australia", alias: [] },
  ],
};

/** Un paese con le sole regioni date: per i test che non hanno bisogno del resto del mondo. */
export const geografiaItaliana = (regioni: readonly string[]): Geografia => ({
  paesi: [{ iso: "IT", nome: "Italia", alias: ["Italy"] }],
  regioni: regioni.map((nome) => ({ paese: "IT", nome, alias: [] })),
});
