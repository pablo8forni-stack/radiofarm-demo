// Privacidad (19/12, hallazgo real): este fallback (Safari/iOS, y
// cualquier navegador de PC sin BarcodeDetector, ver QRScanner.jsx)
// guardaba en localStorage los primeros 60 caracteres REALES del QR
// decodificado (nombre/DNI del paciente en texto plano) y hasta 6
// imágenes de cámara, sin ninguna purga. Este test cubre el fix: el log
// de un decode exitoso sólo guarda conteos (campos/caracteres), nunca el
// contenido, y registrarImagen no se vuelve a invocar.
import { describe, test, expect, vi, afterEach, beforeEach } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import { Html5QrcodeFallback } from "./Html5QrcodeFallback.jsx";
import { obtenerLogsTexto, limpiarLogs, limpiarImagenes } from "../../helpers/debugLog.js";
import * as debugLog from "../../helpers/debugLog.js";

afterEach(cleanup);

let ultimoSuccessCb = null;

vi.mock("html5-qrcode", () => ({
  // function (no arrow) a propósito -- Html5QrcodeFallback.jsx la invoca
  // con "new", y vi.fn().mockImplementation() con una arrow function no
  // es "construible" (TypeError: ... is not a constructor).
  Html5Qrcode: vi.fn().mockImplementation(function () {
    return {
      start: vi.fn((_constraints, _config, successCb) => {
        ultimoSuccessCb = successCb;
        return Promise.resolve();
      }),
      stop: vi.fn(() => Promise.resolve()),
      clear: vi.fn(() => Promise.resolve()),
    };
  }),
}));

beforeEach(() => {
  limpiarLogs();
  limpiarImagenes();
  ultimoSuccessCb = null;
  vi.restoreAllMocks();
});

describe("Html5QrcodeFallback -- privacidad de logs/imágenes", () => {
  test("decode exitoso no guarda el contenido real del QR (sólo campos/caracteres) y nunca registra imágenes", async () => {
    const spyImagen = vi.spyOn(debugLog, "registrarImagen");
    const onResult = vi.fn();
    const onClose = vi.fn();

    render(<Html5QrcodeFallback onResult={onResult} onClose={onClose} />);

    await waitFor(() => expect(ultimoSuccessCb).not.toBeNull());

    const decodedText = "Juan Perez|12345678|2026-12-19";
    ultimoSuccessCb(decodedText);

    await waitFor(() => expect(onResult).toHaveBeenCalledWith(decodedText));

    const texto = obtenerLogsTexto();
    expect(texto).not.toContain("Juan Perez");
    expect(texto).not.toContain("12345678");
    expect(texto).toContain(
      `decode exitoso: ${decodedText.split("|").length} campos, ${decodedText.length} caracteres`
    );
    expect(spyImagen).not.toHaveBeenCalled();
  });
});
