// Modal.jsx -- botón atrás de Android (plan aprobado por Pablo, 30/11,
// Commit 2). useAtrasCierraNivel ya vive adentro del propio componente, así
// que esto cubre de una sola vez a los 32 consumidores que ya existen hoy --
// ninguno de sus tests propios se tocó para este commit (confirmado con la
// corrida completa de la suite, ver informe).
import { describe, test, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, render, screen, fireEvent } from "@testing-library/react";
import { Modal } from "./Modal.jsx";
import { useAtrasCierraNivel } from "../../hooks/useAtrasCierraNivel.js";

function esperarPopstates(n = 1) {
  return new Promise((resolve) => {
    let c = 0;
    function h() {
      c++;
      if (c >= n) {
        window.removeEventListener("popstate", h);
        resolve();
      }
    }
    window.addEventListener("popstate", h);
  });
}

// Mismo criterio que useAtrasCierraNivel.test.js -- un pushState real antes
// de cada test para que el puntero del navegador quede al final del array
// (back() nunca lo acorta, sólo pushState lo trunca-y-reconstruye); sin
// esto, el pushState del test siguiente podría truncar una entrada colgada
// del anterior y dar un .length que no corresponde a lo que ESE test hizo
// (hallazgo real de la sesión que armó useAtrasCierraNivel, Commit 1).
beforeEach(() => {
  history.pushState(null, "", location.href);
});
afterEach(cleanup);

// Componente de prueba chico -- representa "otro nivel ya abierto" (en
// producción sería VialDetalle o cualquier formulario inline) para el caso
// de apilamiento, sin necesitar montar una pantalla real completa.
function OtroNivel({ cerrar }) {
  useAtrasCierraNivel(true, cerrar);
  return null;
}

describe("Modal -- atrás cierra el modal (botón atrás de Android)", () => {
  test("un atrás llama a onClose, igual que la X", async () => {
    const onClose = vi.fn();
    render(<Modal open title="T" onClose={onClose}>contenido</Modal>);

    const esperar = esperarPopstates(1);
    history.back();
    await esperar;

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("la X sigue funcionando y no deja una entrada de historial colgada", async () => {
    const estadoPrevio = history.state;
    const onClose = vi.fn();
    const { rerender } = render(<Modal open title="T" onClose={onClose}>contenido</Modal>);
    expect(onClose).not.toHaveBeenCalled();

    const esperar = esperarPopstates(1); // history.back() interno del cleanup, tras onClose + rerender
    fireEvent.click(screen.getByRole("button")); // la X es el único <button> de este modal (children es sólo texto)
    expect(onClose).toHaveBeenCalledTimes(1); // la X llama a onClose directo, sin pasar por el hook

    // El consumidor real recién deja de pasar open=true DESPUÉS de que su
    // propio onClose corrió (setMostrarX(false)) -- se simula ese 2º paso
    // con un rerender DEL MISMO árbol, igual que useAtrasCierraNivel.test.js
    // (un render() nuevo montaría un 2º Modal independiente, dejando el
    // 1ro sin desmontar -- no es lo que pasa en producción).
    rerender(<Modal open={false} title="T" onClose={onClose}>contenido</Modal>);
    await esperar;
    expect(history.state).toEqual(estadoPrevio);
  });

  test("bloqueadoCierre=true: un atrás no cierra el modal", async () => {
    const onClose = vi.fn();
    const { unmount } = render(<Modal open title="T" onClose={onClose} bloqueadoCierre>contenido</Modal>);

    const esperar = esperarPopstates(2); // atrás real + go(1) de restauración
    history.back();
    await esperar;

    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByText("contenido")).toBeTruthy(); // sigue abierto

    // Drenado explícito -- sigue "bloqueado y abierto" al terminar el test;
    // sin esto, el cleanup() implícito de afterEach dispara un
    // history.back() async sin que nadie lo espere, que puede filtrarse al
    // test siguiente (mismo hallazgo real que en useAtrasCierraNivel.test.js).
    const esperarCierre = esperarPopstates(1);
    unmount();
    await esperarCierre;
  });

  test("modal apilado sobre otro nivel (ej. VialDetalle): 1er atrás cierra SOLO el modal; el otro nivel sigue abierto", async () => {
    const cerrarOtroNivel = vi.fn();
    const onCloseModal = vi.fn();
    render(<OtroNivel cerrar={cerrarOtroNivel} />);
    render(<Modal open title="T" onClose={onCloseModal}>contenido</Modal>);

    let esperar = esperarPopstates(1);
    history.back();
    await esperar;
    expect(onCloseModal).toHaveBeenCalledTimes(1);
    expect(cerrarOtroNivel).not.toHaveBeenCalled();

    esperar = esperarPopstates(1);
    history.back(); // 2do atrás -- ahora sí le toca al otro nivel
    await esperar;
    expect(cerrarOtroNivel).toHaveBeenCalledTimes(1);
  });
});
