import { describe, test, expect } from "vitest";
import { esVialLegado } from "./tipoI131.js";

describe("esVialLegado() -- stock madre/hijo I-131, Etapa 3b-1", () => {
  test("con forma ('solucion' o 'capsula') -- no es legado", () => {
    expect(esVialLegado({ forma: "solucion" })).toBe(false);
    expect(esVialLegado({ forma: "capsula" })).toBe(false);
  });

  test("sin el campo forma -- es legado", () => {
    expect(esVialLegado({ lote: "L1" })).toBe(true);
  });

  test("forma: '' (string vacío) -- cuenta como legado", () => {
    expect(esVialLegado({ forma: "" })).toBe(true);
  });
});
