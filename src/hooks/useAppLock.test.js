// Botón atrás de Android (18/12, Commit 5 -- ver marcarAppBloqueada en
// useAtrasCierraNivel.js, hasta esta sesión sin cablear): marcarAppBloqueada
// se sincroniza al VALOR de `bloqueado` (useEffect), no a cada call-site de
// setBloqueado -- cubre de una sola vez el estado inicial (puede arrancar
// en true sin pasar por chequear(), ver useState(() => hayPinConfigurado(uid)
// && debeBloquear())) y el que dispara chequear() más adelante. Se mockea
// useAtrasCierraNivel.js entero (su propia pila/popstate no es el objeto de
// esta prueba, ya cubierta en useAtrasCierraNivel.test.js) y se espía sólo
// marcarAppBloqueada.
import { describe, test, expect, vi, afterEach } from "vitest";
import { renderHook, act, cleanup } from "@testing-library/react";
import { useAppLock } from "./useAppLock.js";

let PIN_CONFIGURADO = false;
let DEBE_BLOQUEAR = false;
vi.mock("../helpers/appLock.js", () => ({
  hayPinConfigurado: () => PIN_CONFIGURADO,
  debeBloquear: () => DEBE_BLOQUEAR,
  marcarActividad: vi.fn(),
  msDesdeUltimaActividad: () => 0,
  TIMEOUT_MS: 5 * 60 * 1000,
}));

const marcarAppBloqueada = vi.fn();
vi.mock("./useAtrasCierraNivel.js", () => ({
  marcarAppBloqueada: (...args) => marcarAppBloqueada(...args),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  PIN_CONFIGURADO = false;
  DEBE_BLOQUEAR = false;
});

describe("useAppLock -- marcarAppBloqueada sincronizado al VALOR de bloqueado", () => {
  test("estado inicial YA bloqueado (PIN configurado + debeBloquear=true desde el primer render) -- marcarAppBloqueada(true) sin pasar por chequear()", () => {
    PIN_CONFIGURADO = true;
    DEBE_BLOQUEAR = true;
    const { result } = renderHook(() => useAppLock("uid-1"));
    expect(result.current.bloqueado).toBe(true);
    expect(marcarAppBloqueada).toHaveBeenCalledWith(true);
  });

  test("estado inicial sin bloquear -- marcarAppBloqueada(false)", () => {
    PIN_CONFIGURADO = true;
    DEBE_BLOQUEAR = false;
    renderHook(() => useAppLock("uid-1"));
    expect(marcarAppBloqueada).toHaveBeenCalledWith(false);
  });

  test("sin PIN configurado -- nunca bloqueado, marcarAppBloqueada(false)", () => {
    PIN_CONFIGURADO = false;
    renderHook(() => useAppLock("uid-1"));
    expect(marcarAppBloqueada).toHaveBeenCalledWith(false);
  });

  // chequear() (tick/visibilitychange/pageshow/focus) sólo ESCRIBE
  // setBloqueado(true) -- nunca lo pone en false por su cuenta (ver su
  // propio comentario en useAppLock.js). dispatchEvent("visibilitychange")
  // dispara chequear() de inmediato, sin necesitar fake timers.
  test("chequear() (ej. visibilitychange) encuentra debeBloquear()=true DESPUÉS del render inicial -- marcarAppBloqueada(true)", () => {
    PIN_CONFIGURADO = true;
    DEBE_BLOQUEAR = false; // arranca sin bloquear
    const { result } = renderHook(() => useAppLock("uid-1"));
    expect(result.current.bloqueado).toBe(false);
    marcarAppBloqueada.mockClear();

    DEBE_BLOQUEAR = true; // "venció" el timeout mientras tanto
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });

    expect(result.current.bloqueado).toBe(true);
    expect(marcarAppBloqueada).toHaveBeenCalledWith(true);
  });

  test("desbloquear() pone bloqueado en false -- marcarAppBloqueada(false) de nuevo", () => {
    PIN_CONFIGURADO = true;
    DEBE_BLOQUEAR = true;
    const { result } = renderHook(() => useAppLock("uid-1"));
    expect(result.current.bloqueado).toBe(true);
    marcarAppBloqueada.mockClear();

    act(() => { result.current.desbloquear(); });

    expect(result.current.bloqueado).toBe(false);
    expect(marcarAppBloqueada).toHaveBeenCalledWith(false);
  });

  // terminarSetup() se llama al crear el PIN por primera vez (necesitaConfigurarPin
  // pasa a false) -- en ese punto bloqueado YA es false (sin PIN configurado
  // todavía, hayPinConfigurado(uid) es false), así que setBloqueado(false) no
  // CAMBIA el valor -- el useEffect de marcarAppBloqueada (atado al VALOR,
  // no al call-site) no se vuelve a disparar sin un cambio real. Se confirma
  // que sigue en false y que no se dispara una llamada extra sin sentido
  // (ej. un true espurio), no una 2da llamada con false.
  test("terminarSetup() mantiene bloqueado en false (ya lo era) -- sin llamada extra a marcarAppBloqueada", () => {
    PIN_CONFIGURADO = false; // necesitaConfigurarPin=true, bloqueado arranca en false
    DEBE_BLOQUEAR = false;
    const { result } = renderHook(() => useAppLock("uid-1"));
    marcarAppBloqueada.mockClear();

    act(() => { result.current.terminarSetup(); });

    expect(result.current.bloqueado).toBe(false);
    expect(result.current.necesitaConfigurarPin).toBe(false);
    expect(marcarAppBloqueada).not.toHaveBeenCalled();
  });
});
