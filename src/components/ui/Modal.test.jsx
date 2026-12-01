// Modal.jsx -- botón atrás de Android (plan aprobado por Pablo, 30/11,
// Commit 2). useAtrasCierraNivel ya vive adentro del propio componente, así
// que esto cubre de una sola vez a los 32 consumidores que ya existen hoy --
// ninguno de sus tests propios se tocó para este commit (confirmado con la
// corrida completa de la suite, ver informe).
import { describe, test, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, render, screen, fireEvent } from "@testing-library/react";
import { Modal } from "./Modal.jsx";
import { useAtrasCierraNivel, __popstatesPendientesParaTests } from "../../hooks/useAtrasCierraNivel.js";

function esperarPopstates(n = 1) {
  if (n === 0) return Promise.resolve();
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

// Drenaje genérico (pedido explícito de Pablo, 30/11): ningún test debería
// depender de que CADA UNO se acuerde de desmontar y esperar a mano. Se lee
// el contador de "popstates programáticos a ignorar" ANTES de cleanup()
// (debería ser 0 si el test anterior drenó bien -- si no lo es, es una
// señal real de que algo quedó mal) y DESPUÉS -- la diferencia es
// exactamente cuántos popstate van a llegar por los cleanups que cleanup()
// disparó recién, sin que este archivo necesite saber de antemano cuántos
// niveles quedaron montados en cada test.
afterEach(async () => {
  const antes = __popstatesPendientesParaTests();
  cleanup();
  // Etapa 3b (30/11): el crédito de "ignorar" de un cierre agrupado ya NO
  // se registra sincrónicamente dentro de cleanup() -- queda diferido a un
  // queueMicrotask (ver useAtrasCierraNivel.js), para poder agrupar varios
  // niveles que se desmontan en el mismo ciclo en UNA sola navegación. Sin
  // dejar correr ese microtask antes de medir, "pendientes" saldría 0 por
  // error, aunque un crédito esté a punto de registrarse.
  await Promise.resolve();
  const pendientes = __popstatesPendientesParaTests() - antes;
  await esperarPopstates(pendientes);
});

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

  test("la X sigue funcionando: cierra, vuelve a la posición de antes, y un atrás posterior no vuelve a llamar a onClose", async () => {
    const estadoPrevio = history.state;
    const onClose = vi.fn();
    // rerender del MISMO árbol -- un render() nuevo montaría un 2º Modal
    // independiente y dejaría el 1ro sin desmontar, con lo que el popstate
    // esperado más abajo vendría de otro lado (o de nada, y el test
    // colgaría hasta el timeout) -- no es lo que pasa en producción, donde
    // el MISMO componente pasa de open=true a open=false.
    const { rerender } = render(<Modal open title="T" onClose={onClose}>contenido</Modal>);

    const esperarCierreX = esperarPopstates(1); // history.back() interno del cleanup, disparado por el rerender de abajo
    fireEvent.click(screen.getByRole("button")); // la X es el único <button> de este modal (children es sólo texto)
    // (1) onClose se llamó una vez por la X -- directo, la X llama a
    // onClose ella misma, nunca a través del hook.
    expect(onClose).toHaveBeenCalledTimes(1);

    // El consumidor real recién pasa a open=false DESPUÉS de que su propio
    // onClose ya corrió (setMostrarX(false)) -- se simula ese 2º paso con
    // un rerender del MISMO árbol.
    rerender(<Modal open={false} title="T" onClose={onClose}>contenido</Modal>);
    await esperarCierreX;
    // (2) tras el cierre, la posición del historial vuelve a la de antes.
    expect(history.state).toEqual(estadoPrevio);

    // (3) un atrás posterior NO vuelve a llamar a onClose -- la pila ya no
    // tiene nada de este nivel (se sacó al cerrar), así que este atrás es
    // un no-op para el módulo (pila vacía en este test aislado).
    const esperarAtrasPosterior = esperarPopstates(1);
    history.back();
    await esperarAtrasPosterior;
    expect(onClose).toHaveBeenCalledTimes(1); // sigue en 1, no en 2
  });

  test("bloqueadoCierre=true: un atrás no cierra el modal", async () => {
    const onClose = vi.fn();
    render(<Modal open title="T" onClose={onClose} bloqueadoCierre>contenido</Modal>);

    const esperar = esperarPopstates(2); // atrás real + go(1) de restauración
    history.back();
    await esperar;

    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByText("contenido")).toBeTruthy(); // sigue abierto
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
