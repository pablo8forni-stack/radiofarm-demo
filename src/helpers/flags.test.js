import { describe, test, expect, vi, afterEach } from "vitest";
import { vialMadreHijoHabilitada } from "./flags.js";

// Mismo patrón que VistaAdministrativaFichas.test.jsx usa para
// VITE_EMISION_FICHAS_HABILITADA (vi.stubEnv).
describe("vialMadreHijoHabilitada()", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test("apagada por defecto (variable ausente)", () => {
    vi.stubEnv("VITE_VIAL_MADRE_HIJO_HABILITADA", undefined);
    expect(vialMadreHijoHabilitada()).toBe(false);
  });

  test("'0' -- apagada", () => {
    vi.stubEnv("VITE_VIAL_MADRE_HIJO_HABILITADA", "0");
    expect(vialMadreHijoHabilitada()).toBe(false);
  });

  test("'1' exacto -- prendida", () => {
    vi.stubEnv("VITE_VIAL_MADRE_HIJO_HABILITADA", "1");
    expect(vialMadreHijoHabilitada()).toBe(true);
  });

  test("cualquier otro valor ('true', 'si', etc.) -- apagada (sólo '1' exacto prende)", () => {
    vi.stubEnv("VITE_VIAL_MADRE_HIJO_HABILITADA", "true");
    expect(vialMadreHijoHabilitada()).toBe(false);
  });
});
