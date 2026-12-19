import { describe, test, expect, beforeEach } from "vitest";
import {
  registrarLog,
  obtenerLogsTexto,
  limpiarLogs,
  registrarImagen,
  obtenerImagenes,
  limpiarImagenes,
  purgarDebugUnaVez,
} from "./debugLog.js";

const KEY_LOGS = "radiofarm_debug_logs";
const KEY_IMAGENES = "radiofarm_debug_imagenes";
const KEY_PURGADO = "radiofarm_debug_purgado_v1";

beforeEach(() => {
  localStorage.clear();
});

describe("debugLog -- registrarLog/obtenerLogsTexto/limpiarLogs", () => {
  test("registra una línea y se puede leer de vuelta", () => {
    registrarLog("[test] hola");
    expect(obtenerLogsTexto()).toContain("[test] hola");
  });

  test("varias líneas quedan en orden, cada una con su propio renglón", () => {
    registrarLog("[test] uno");
    registrarLog("[test] dos");
    const lineas = obtenerLogsTexto().split("\n");
    expect(lineas).toHaveLength(2);
    expect(lineas[0]).toContain("uno");
    expect(lineas[1]).toContain("dos");
  });

  test("tope de 300 líneas -- la más vieja se descarta", () => {
    for (let i = 0; i < 305; i++) registrarLog(`[test] linea ${i}`);
    const lineas = obtenerLogsTexto().split("\n");
    expect(lineas).toHaveLength(300);
    expect(lineas[0]).toContain("linea 5");
    expect(lineas.at(-1)).toContain("linea 304");
  });

  test("limpiarLogs borra la clave -- obtenerLogsTexto vuelve a estar vacío", () => {
    registrarLog("[test] algo");
    limpiarLogs();
    expect(obtenerLogsTexto()).toBe("");
    expect(localStorage.getItem(KEY_LOGS)).toBeNull();
  });
});

describe("debugLog -- registrarImagen/obtenerImagenes/limpiarImagenes", () => {
  test("registra una imagen y la devuelve con ok=true y el tamaño real", () => {
    const resultado = registrarImagen("data:image/jpeg;base64,AAAA", "etiqueta 1");
    expect(resultado.ok).toBe(true);
    expect(resultado.bytes).toBe("data:image/jpeg;base64,AAAA".length);
    expect(resultado.totalEnBuffer).toBe(1);
    expect(obtenerImagenes()).toHaveLength(1);
    expect(obtenerImagenes()[0]).toMatchObject({ dataUrl: "data:image/jpeg;base64,AAAA", etiqueta: "etiqueta 1" });
  });

  test("tope de 6 imágenes -- las más viejas se descartan", () => {
    for (let i = 0; i < 8; i++) registrarImagen(`data:image/jpeg;base64,img${i}`, `etiqueta ${i}`);
    const imagenes = obtenerImagenes();
    expect(imagenes).toHaveLength(6);
    expect(imagenes[0].etiqueta).toBe("etiqueta 2");
    expect(imagenes.at(-1).etiqueta).toBe("etiqueta 7");
  });

  test("limpiarImagenes borra la clave -- obtenerImagenes vuelve a estar vacío", () => {
    registrarImagen("data:image/jpeg;base64,AAAA", "etiqueta");
    limpiarImagenes();
    expect(obtenerImagenes()).toEqual([]);
    expect(localStorage.getItem(KEY_IMAGENES)).toBeNull();
  });
});

describe("debugLog -- purgarDebugUnaVez", () => {
  test("con logs/imágenes viejos y sin marca de control: los borra y setea la marca", () => {
    localStorage.setItem(KEY_LOGS, JSON.stringify(["linea vieja"]));
    localStorage.setItem(KEY_IMAGENES, JSON.stringify([{ dataUrl: "x", etiqueta: "y", hora: "z" }]));

    purgarDebugUnaVez();

    expect(localStorage.getItem(KEY_LOGS)).toBeNull();
    expect(localStorage.getItem(KEY_IMAGENES)).toBeNull();
    expect(localStorage.getItem(KEY_PURGADO)).toBe("1");
  });

  test("con la marca ya puesta: no vuelve a tocar nada (no borra logs nuevos)", () => {
    localStorage.setItem(KEY_PURGADO, "1");
    registrarLog("[test] log legítimo posterior a la purga");

    purgarDebugUnaVez();

    expect(obtenerLogsTexto()).toContain("log legítimo posterior a la purga");
  });

  test("llamarla dos veces seguidas -- la segunda vez no hace nada (idempotente)", () => {
    localStorage.setItem(KEY_LOGS, JSON.stringify(["linea vieja"]));
    purgarDebugUnaVez();

    registrarLog("[test] log nuevo tras la primera purga");
    purgarDebugUnaVez();

    expect(obtenerLogsTexto()).toContain("log nuevo tras la primera purga");
  });
});
