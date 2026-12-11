import { describe, test, expect } from "vitest";
import { esVialLegado, tipoLabelInfo, TIPO_LABEL_I131, SUBTIPO_BARRIDO_LABEL } from "./tipoI131.js";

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

// tipoLabelInfo (Commit 3 "Barrido corporal / SPECT-CT", 10/12, aprobado por
// Pablo) -- drop-in de TIPO_LABEL_I131[a.tipo] para cualquier ACTA concreta,
// con una rama especial sólo para i131_dosis_barrido (subtipoBarrido).
describe("tipoLabelInfo() -- Commit 3, Barrido corporal / SPECT-CT", () => {
  test("i131_dosis_barrido con subtipoBarrido:'barrido' -- 'Dosis para barrido corporal'", () => {
    expect(tipoLabelInfo({ tipo: "i131_dosis_barrido", subtipoBarrido: "barrido" })).toEqual(SUBTIPO_BARRIDO_LABEL.barrido);
    expect(tipoLabelInfo({ tipo: "i131_dosis_barrido", subtipoBarrido: "barrido" }).label).toBe("Dosis para barrido corporal");
  });

  test("i131_dosis_barrido con subtipoBarrido:'spect_ct' -- 'Dosis para SPECT-CT I-131'", () => {
    expect(tipoLabelInfo({ tipo: "i131_dosis_barrido", subtipoBarrido: "spect_ct" })).toEqual(SUBTIPO_BARRIDO_LABEL.spect_ct);
    expect(tipoLabelInfo({ tipo: "i131_dosis_barrido", subtipoBarrido: "spect_ct" }).label).toBe("Dosis para SPECT-CT I-131");
  });

  test("i131_dosis_barrido SIN subtipoBarrido (acta vieja, de antes de este campo) -- 'Dosis para barrido corporal', nunca un crash", () => {
    expect(tipoLabelInfo({ tipo: "i131_dosis_barrido" }).label).toBe("Dosis para barrido corporal");
  });

  test("i131_dosis_barrido con subtipoBarrido inválido/desconocido -- también cae en 'barrido' (fail-safe, nunca un 3er texto)", () => {
    expect(tipoLabelInfo({ tipo: "i131_dosis_barrido", subtipoBarrido: "algo-raro" }).label).toBe("Dosis para barrido corporal");
  });

  test("cualquier otro tipo -- se comporta EXACTAMENTE igual que TIPO_LABEL_I131[a.tipo] (regresión, nada nuevo)", () => {
    expect(tipoLabelInfo({ tipo: "i131_ablativa" })).toBe(TIPO_LABEL_I131.i131_ablativa);
    expect(tipoLabelInfo({ tipo: "i131_barrido" })).toBe(TIPO_LABEL_I131.i131_barrido); // el tipo VIEJO, no confundir
    expect(tipoLabelInfo({ tipo: "paciente" })).toBe(undefined); // tipo fuera del mapa -- mismo undefined de siempre
  });
});
