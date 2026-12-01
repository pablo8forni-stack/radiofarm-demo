// ModalSeguridad -- fix de try/finally (30/11, hallazgo real): sin esto,
// un rechazo de guardarPin dejaba `guardando` en true para siempre --
// bloqueando el botón "Cambiar PIN" hasta recargar la página entera, porque
// este modal nunca se desmonta (App.jsx lo renderiza siempre, sólo cambia
// `open`). Sin catch a propósito -- no agrega ningún aviso nuevo al
// usuario (pendiente aparte, sin resolver: hoy no hay ningún aviso visible
// si guardarPin falla).
import { describe, test, expect, vi, afterEach } from "vitest";
import { cleanup, render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ModalSeguridad } from "./ModalSeguridad.jsx";

afterEach(cleanup);

vi.mock("../helpers/appLock.js", () => ({
  guardarPin: vi.fn(),
  verificarPin: vi.fn(),
  biometriaDisponible: vi.fn().mockResolvedValue(false),
  hayBiometriaRegistrada: vi.fn().mockReturnValue(false),
  registrarBiometria: vi.fn(),
  borrarBiometria: vi.fn(),
}));

function labelInput(label) {
  return screen.getByText(label, { selector: "label" }).nextElementSibling;
}

describe("ModalSeguridad -- cambiarPin, reset de guardando con error", () => {
  test("si guardarPin rechaza, guardando vuelve a false y el botón 'Cambiar PIN' queda disponible de nuevo", async () => {
    const user = userEvent.setup();
    const appLock = await import("../helpers/appLock.js");
    appLock.verificarPin.mockResolvedValue(true);
    // Promesa controlada a mano -- con mockRejectedValue a secas, el
    // reject ya está "resuelto" desde antes de hacer click, y un
    // waitFor() de "ya no está deshabilitado" puede pasar de pura
    // casualidad ANTES de que guardando llegue a valer true (hallazgo
    // real: así fallaba este test aun con el fix puesto, y por el motivo
    // equivocado pasaba con el fix sacado) -- hay que probar el ciclo
    // completo true -> (rechazo) -> false, no sólo el valor final.
    let rechazar;
    appLock.guardarPin.mockImplementation(() => new Promise((_resolve, reject) => { rechazar = reject; }));
    const onToast = vi.fn();

    // El propio reject sigue sin manejarse en el componente (sin catch, a
    // propósito -- fiel al diff aprobado) -- se vuelve una promesa
    // rechazada sin capturar de verdad. Vitest corre en Node, no en el
    // navegador -- lo intercepta acá (process, no window) para que el
    // test no quede reportado como error aparte; no cambia nada de lo que
    // el componente hace con ese rechazo.
    process.once("unhandledRejection", () => {});

    render(<ModalSeguridad open usuario={{ email: "a@a.com", nombre: "Test" }} onClose={() => {}} onToast={onToast} />);

    await user.type(labelInput("PIN actual"), "1234");
    await user.type(labelInput("PIN nuevo"), "5678");
    await user.type(labelInput("Confirmar PIN nuevo"), "5678");

    fireEvent.click(screen.getByRole("button", { name: "Cambiar PIN" }));

    // Confirma que guardando SÍ llegó a true (el botón muestra
    // "Guardando..." y está deshabilitado) -- sin esto, el chequeo final
    // de "disabled: false" no demuestra nada, podría estar pasando porque
    // el ciclo todavía ni arrancó.
    const botonGuardando = await screen.findByRole("button", { name: "Guardando..." });
    expect(botonGuardando.disabled).toBe(true);

    rechazar(new Error("falló guardarPin -- offline"));

    // Tras el rechazo, vuelve a estar habilitado -- confirma que
    // `guardando` volvió a false (antes del fix, se quedaba trabado para
    // siempre, ver el fix de try/finally).
    const boton = await screen.findByRole("button", { name: "Cambiar PIN" });
    expect(boton.disabled).toBe(false);

    // No se mostró ningún toast de éxito -- el camino de error sigue sin
    // avisar nada, intacto (pendiente aparte, no resuelto por este fix).
    expect(onToast).not.toHaveBeenCalledWith("PIN actualizado");
  });

  test("control positivo: con guardarPin exitoso, muestra el toast y limpia los campos", async () => {
    const user = userEvent.setup();
    const appLock = await import("../helpers/appLock.js");
    appLock.verificarPin.mockResolvedValue(true);
    appLock.guardarPin.mockResolvedValue(undefined);
    const onToast = vi.fn();

    render(<ModalSeguridad open usuario={{ email: "a@a.com", nombre: "Test" }} onClose={() => {}} onToast={onToast} />);

    await user.type(labelInput("PIN actual"), "1234");
    await user.type(labelInput("PIN nuevo"), "5678");
    await user.type(labelInput("Confirmar PIN nuevo"), "5678");
    fireEvent.click(screen.getByRole("button", { name: "Cambiar PIN" }));

    await waitFor(() => expect(onToast).toHaveBeenCalledWith("PIN actualizado"));
    expect(labelInput("PIN actual").value).toBe("");
  });
});
