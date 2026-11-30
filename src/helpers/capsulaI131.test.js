import { describe, test, expect } from "vitest";
import { calcularCapsulaOficial, estadoCapsula, redondearActividadOficial, validarRangoFechaAdministracionCapsula } from "./capsulaI131.js";

describe("redondearActividadOficial() -- 2 decimales, Math.round(x*100)/100", () => {
  test("ya redondo -- sin cambios", () => {
    expect(redondearActividadOficial(91.72)).toBe(91.72);
  });

  test("3er decimal hacia abajo", () => {
    expect(redondearActividadOficial(77.16054090969453)).toBe(77.16);
  });

  test("3er decimal hacia arriba", () => {
    expect(redondearActividadOficial(91.72022001375252)).toBe(91.72);
  });

  test("borde x,xx5 -- 91.725 redondea a 91.73 (Math.round, ties hacia +Infinity)", () => {
    expect(redondearActividadOficial(91.725)).toBe(91.73);
  });

  test("borde x,xx5 -- CASO CONOCIDO donde el punto flotante lo baja: 1.005 da 1 (no 1.01)", () => {
    // 1.005 en punto flotante es en realidad 1.00499999999999989... --
    // mismo riesgo conocido y aceptado que volumenTotalDilucion/
    // microCiAMCi (unidadesI131.js), documentado acá a propósito en vez
    // de ocultarlo con un valor "prolijo".
    expect(redondearActividadOficial(1.005)).toBe(1);
  });
});

describe("calcularCapsulaOficial() -- D11, plan madre/hijo I-131", () => {
  test("0 días -- el valor de la etiqueta tal cual, SIN redondear", () => {
    const r = calcularCapsulaOficial({ actividadEtiqueta: 100.567, fechaEtiqueta: "2026-11-09", fechaAdministracion: "2026-11-09" });
    expect(r).toEqual({ diasDiferencia: 0, actividadOficial: 100.567, corregida: false, bloqueado: false });
  });

  test("1 día después -- corregido por decaimiento (vida media 8,02 d) y redondeado a 2 decimales", () => {
    const r = calcularCapsulaOficial({ actividadEtiqueta: 100, fechaEtiqueta: "2026-11-09", fechaAdministracion: "2026-11-10" });
    expect(r.diasDiferencia).toBe(1);
    expect(r.corregida).toBe(true);
    expect(r.bloqueado).toBe(false);
    // actividadTeorica(100, 1) = 91.72022001375252 -> redondeado 91.72 (confirmado, Pablo).
    expect(r.actividadOficial).toBe(91.72);
    // Error máximo documentado (D11): ~8,3% relativo por día entero.
    expect((100 - r.actividadOficial) / 100).toBeCloseTo(0.083, 2);
  });

  test("varios días después -- sigue corrigiendo y redondeando, cada vez menos actividad", () => {
    const r3 = calcularCapsulaOficial({ actividadEtiqueta: 100, fechaEtiqueta: "2026-11-09", fechaAdministracion: "2026-11-12" });
    expect(r3.diasDiferencia).toBe(3);
    expect(r3.corregida).toBe(true);
    expect(r3.actividadOficial).toBe(77.16);
  });

  test("día ANTES de la etiqueta -- bloqueado, sin actividadOficial (D11)", () => {
    const r = calcularCapsulaOficial({ actividadEtiqueta: 100, fechaEtiqueta: "2026-11-09", fechaAdministracion: "2026-11-08" });
    expect(r.diasDiferencia).toBe(-1);
    expect(r.bloqueado).toBe(true);
    expect(r.actividadOficial).toBeNull();
    expect(r.corregida).toBe(false);
  });
});

describe("validarRangoFechaAdministracionCapsula() -- D16, plan madre/hijo I-131 (Etapa 3b-2b)", () => {
  test("hoy -- permitida, para cualquiera", () => {
    const r = validarRangoFechaAdministracionCapsula({ fechaAdministracion: "2026-11-09", hoy: "2026-11-09", esAdmin: false, motivo: "" });
    expect(r).toEqual({ ok: true, esRetroactiva: false });
  });

  test("hoy + 3 días -- permitida, para cualquiera (borde del rango)", () => {
    const r = validarRangoFechaAdministracionCapsula({ fechaAdministracion: "2026-11-12", hoy: "2026-11-09", esAdmin: false, motivo: "" });
    expect(r).toEqual({ ok: true, esRetroactiva: false });
  });

  test("hoy + 4 días -- bloqueada, incluso para admin", () => {
    const r = validarRangoFechaAdministracionCapsula({ fechaAdministracion: "2026-11-13", hoy: "2026-11-09", esAdmin: true, motivo: "cualquiera" });
    expect(r.ok).toBe(false);
    expect(r.razon).toBe("futura");
    expect(r.mensaje).toMatch(/no puede ser más de 3 días en el futuro/i);
  });

  test("fecha pasada, SIN admin -- bloqueada (un técnico nunca puede)", () => {
    const r = validarRangoFechaAdministracionCapsula({ fechaAdministracion: "2026-11-08", hoy: "2026-11-09", esAdmin: false, motivo: "" });
    expect(r.ok).toBe(false);
    expect(r.razon).toBe("pasada_sin_admin");
    expect(r.mensaje).toMatch(/sólo un admin/i);
  });

  test("fecha pasada, admin SIN motivo -- bloqueada", () => {
    const r = validarRangoFechaAdministracionCapsula({ fechaAdministracion: "2026-11-08", hoy: "2026-11-09", esAdmin: true, motivo: "" });
    expect(r.ok).toBe(false);
    expect(r.razon).toBe("pasada_sin_motivo");
    expect(r.mensaje).toMatch(/ingresá un motivo/i);
  });

  test("fecha pasada, admin SIN motivo (sólo espacios) -- bloqueada, igual que vacío", () => {
    const r = validarRangoFechaAdministracionCapsula({ fechaAdministracion: "2026-11-08", hoy: "2026-11-09", esAdmin: true, motivo: "   " });
    expect(r.ok).toBe(false);
    expect(r.razon).toBe("pasada_sin_motivo");
  });

  test("fecha pasada, admin CON motivo -- permitida, marcada como retroactiva", () => {
    const r = validarRangoFechaAdministracionCapsula({ fechaAdministracion: "2026-11-08", hoy: "2026-11-09", esAdmin: true, motivo: "Carga demorada" });
    expect(r).toEqual({ ok: true, esRetroactiva: true });
  });
});

describe("estadoCapsula() -- binario (disponible/usada), sin pasar por estadoDecaimientoVial", () => {
  const capsulaId = "capsula-1";

  test("sin ningún uso -- disponible", () => {
    expect(estadoCapsula(capsulaId, [], new Map())).toBe("disponible");
  });

  test("con un uso activo (no anulado) -- usada", () => {
    const extracciones = [{ id: "uso-1", usoCapsulaDe: capsulaId }];
    expect(estadoCapsula(capsulaId, extracciones, new Map())).toBe("usada");
  });

  test("con un uso ANULADO -- vuelve a disponible", () => {
    const extracciones = [{ id: "uso-1", usoCapsulaDe: capsulaId }];
    const anulaciones = new Map([["uso-1", {}]]);
    expect(estadoCapsula(capsulaId, extracciones, anulaciones)).toBe("disponible");
  });

  test("extracciones de OTRA cápsula no afectan el estado de ésta", () => {
    const extracciones = [{ id: "uso-1", usoCapsulaDe: "otra-capsula" }];
    expect(estadoCapsula(capsulaId, extracciones, new Map())).toBe("disponible");
  });

  test("no entra ninguna lógica de volumen -- no tira si el objeto no tiene volumenInicial/volumenRestante", () => {
    // No usa estadoDecaimientoVial/actividadRestante en absoluto -- este
    // test confirma que ninguna cápsula necesita esos campos para calcular
    // su estado.
    expect(() => estadoCapsula(capsulaId, [{ id: "uso-1", usoCapsulaDe: capsulaId }], new Map())).not.toThrow();
  });
});
