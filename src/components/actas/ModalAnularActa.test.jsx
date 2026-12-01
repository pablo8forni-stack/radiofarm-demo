import { describe, test, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ModalAnularActa } from "./ModalAnularActa.jsx";
import { __popstatesPendientesParaTests } from "../../hooks/useAtrasCierraNivel.js";

beforeEach(() => {
  history.pushState(null, "", location.href);
});
// Modal.jsx (botón atrás, Commit 2) ya usa useAtrasCierraNivel por dentro --
// cualquier test de este archivo que monte <ModalAnularActa> deja un
// history.back() asíncrono pendiente en su cleanup implícito; sin drenarlo
// acá, se filtra al test que corre después (mismo hallazgo real que en
// Modal.test.jsx/useAtrasCierraNivel.test.js).
afterEach(async () => {
  const antes = __popstatesPendientesParaTests();
  cleanup();
  // Etapa 3b (30/11): ver el mismo comentario en Modal.test.jsx -- el
  // crédito de un cierre agrupado se registra en un microtask diferido,
  // no sincrónicamente dentro de cleanup().
  await Promise.resolve();
  const pendientes = __popstatesPendientesParaTests() - antes;
  if (pendientes > 0) await esperarPopstatesParaDrenar(pendientes);
});
function esperarPopstatesParaDrenar(n) {
  return new Promise((resolve) => {
    let c = 0;
    function h() { c++; if (c >= n) { window.removeEventListener("popstate", h); resolve(); } }
    window.addEventListener("popstate", h);
  });
}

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

// Paso T (19/11): el selector de tipo de anulación depende SOLO de
// acta.pacienteFicha -- ya presente en Tc-99m/Lutecio-177 ("paciente") y
// los 8 subtipos de I-131 oral (incluido MIBG), ausente en elución,
// marcación y los dos anuladores de lotes (mibg_lote/lote_dosis_unica). No
// hace falta levantar cada pantalla real: este test cubre el gate
// directamente sobre el modal compartido por las 7.
const ACTA_CON_FICHA = { id: "a1", fecha: new Date(), pacienteFicha: "123" };
const ACTA_SIN_FICHA = { id: "a2", fecha: new Date() };

// Input.jsx no asocia <label> e <input> por htmlFor/id (confirmado
// probando getByLabelText, que no los encuentra) -- mismo helper que ya usa
// TabPacientes.test.jsx para este mismo componente.
function labelInput(label) {
  return screen.getByText(label, { selector: "label" }).nextElementSibling;
}

describe("ModalAnularActa -- tipo de anulación", () => {
  test("acta CON pacienteFicha (Tc-99m/MIBG/I-131): muestra el selector, Confirmar deshabilitado sin elegir tipo", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    render(<ModalAnularActa acta={ACTA_CON_FICHA} resumen="Paciente Test" onConfirm={onConfirm} onClose={() => {}} />);

    expect(screen.getByText("Tipo de anulación (obligatorio)")).toBeTruthy();
    await user.type(labelInput("Motivo de la anulación (obligatorio)"), "Test");
    expect(screen.getByRole("button", { name: "Confirmar anulación" }).disabled).toBe(true);

    await user.click(screen.getByRole("button", { name: "Error de carga (mismo paciente)" }));
    expect(screen.getByRole("button", { name: "Confirmar anulación" }).disabled).toBe(false);
  });

  test("acta SIN pacienteFicha (elución/marcación/lotes): no muestra el selector, Confirmar se habilita sólo con motivo", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    render(<ModalAnularActa acta={ACTA_SIN_FICHA} resumen="Movimiento Test" onConfirm={onConfirm} onClose={() => {}} />);

    expect(screen.queryByText("Tipo de anulación (obligatorio)")).toBeNull();
    expect(screen.getByRole("button", { name: "Confirmar anulación" }).disabled).toBe(true);
    await user.type(labelInput("Motivo de la anulación (obligatorio)"), "Test");
    expect(screen.getByRole("button", { name: "Confirmar anulación" }).disabled).toBe(false);

    await user.click(screen.getByRole("button", { name: "Confirmar anulación" }));
    expect(onConfirm).toHaveBeenCalledWith(ACTA_SIN_FICHA, "Test", null);
  });

  test("al confirmar, quita el foco del input de Motivo (Paso 1c -- cierra el teclado virtual en celular)", async () => {
    // user.click (userEvent) ya simula la secuencia completa mousedown ->
    // focus del elemento tocado, así que el foco saldría del input igual sin
    // nuestro arreglo -- probado: con la línea de blur() sacada, un test con
    // user.click seguía pasando. fireEvent.click, en cambio, sólo dispara el
    // evento 'click' sin tocar el foco -- deja el input con el foco hasta
    // que ALGO lo saque, que es justo lo que hay que probar que hace confirmar().
    const onConfirm = vi.fn();
    render(<ModalAnularActa acta={ACTA_SIN_FICHA} resumen="Movimiento Test" onConfirm={onConfirm} onClose={() => {}} />);

    const motivoInput = labelInput("Motivo de la anulación (obligatorio)");
    fireEvent.change(motivoInput, { target: { value: "Test" } });
    motivoInput.focus();
    expect(document.activeElement).toBe(motivoInput);

    fireEvent.click(screen.getByRole("button", { name: "Confirmar anulación" }));
    expect(document.activeElement).not.toBe(motivoInput);
  });

  test("elige 'Estudio no realizado' y confirma: onConfirm recibe ese tipo", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    render(<ModalAnularActa acta={ACTA_CON_FICHA} resumen="Paciente Test" onConfirm={onConfirm} onClose={() => {}} />);

    await user.type(labelInput("Motivo de la anulación (obligatorio)"), "No vino");
    await user.click(screen.getByRole("button", { name: "Estudio no realizado (ficha liberada)" }));
    await user.click(screen.getByRole("button", { name: "Confirmar anulación" }));

    expect(onConfirm).toHaveBeenCalledWith(ACTA_CON_FICHA, "No vino", "estudio_no_realizado");
  });
});

// Botón atrás de Android (plan aprobado por Pablo, 30/11, Commit 2b) --
// test REPRESENTATIVO del cableado de bloqueadoCierre en los 9 modales de
// esta etapa: no hace falta uno igual por cada uno, el mecanismo en sí ya
// está probado a fondo en Modal.test.jsx -- esto prueba el caso real de UN
// consumidor concreto, con su propio flag `enviando` y su propio
// onConfirm asíncrono de verdad.
describe("ModalAnularActa -- botón atrás respeta bloqueadoCierre (enviando)", () => {
  test("con enviando=true (onConfirm todavía en vuelo) un atrás no cierra el modal; al terminar, sí", async () => {
    const onClose = vi.fn();
    let resolverConfirm;
    const onConfirm = vi.fn(() => new Promise((r) => { resolverConfirm = r; }));
    render(<ModalAnularActa acta={ACTA_SIN_FICHA} resumen="Movimiento Test" onConfirm={onConfirm} onClose={onClose} />);

    await userEvent.setup().type(labelInput("Motivo de la anulación (obligatorio)"), "Test");
    fireEvent.click(screen.getByRole("button", { name: "Confirmar anulación" }));
    // enviando=true mientras onConfirm no resolvió -- el propio botón
    // "Cancelar" ya lo confirma (mismo criterio que el atrás debe respetar).
    await waitFor(() => expect(screen.getByRole("button", { name: "Cancelar" }).disabled).toBe(true));

    let esperar = esperarPopstates(2); // atrás real + go(1) de restauración
    history.back();
    await esperar;

    expect(onClose).not.toHaveBeenCalled(); // atrás bloqueado -- el modal sigue abierto

    resolverConfirm();
    await waitFor(() => expect(screen.getByRole("button", { name: "Cancelar" }).disabled).toBe(false));

    esperar = esperarPopstates(1);
    history.back();
    await esperar;
    expect(onClose).toHaveBeenCalledTimes(1); // destrabado, ahora sí cierra
  });
});
