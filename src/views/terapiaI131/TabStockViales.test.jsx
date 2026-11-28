// "Decaído" de I-131 (9/11) -- estados, "Ver anteriores" plegado, acceso a
// todo el historial, el vencimiento NUNCA filtra nada. La mecánica de
// decaimiento en sí (umbral, margen de ventana) ya está probada a fondo en
// decaimientoI131.test.js -- acá sólo se prueba que el componente la usa
// bien (qué se ve, qué queda plegado, qué sigue accesible).
import { describe, test, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TabStockViales } from "./TabStockViales.jsx";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  ENTREGAR_ANULACIONES = true;
  FALLAR_ANULACIONES = false;
});

function listenerCon(cb, datos = []) {
  cb(datos);
  return () => {};
}

let vialesParaTest = [];
let extraccionesParaTest = [];
let anulacionesParaTest = [];
// ENTREGAR_ANULACIONES/FALLAR_ANULACIONES (28/11, corrección de saldo):
// mismo patrón ya usado en TabElucion.test.jsx para simular "el listener
// todavía no trajo su primer snapshot" / "el listener falló".
let ENTREGAR_ANULACIONES = true;
let FALLAR_ANULACIONES = false;
vi.mock("../../services/firestore/actas.js", () => ({
  listenActas: (tipo, cb) => listenerCon(cb, []),
  listenActasSinLimite: (tipo, cb) => { if (tipo === "i131_vial") return listenerCon(cb, vialesParaTest); return listenerCon(cb, []); },
  listenActasDesdeFecha: (tipo, cb) => listenerCon(cb, extraccionesParaTest),
  actasDesdeFecha: vi.fn(async () => []),
  listenAnulacionesActas: (cb, _opts, onError) => {
    if (FALLAR_ANULACIONES) { onError?.(); return () => {}; }
    if (ENTREGAR_ANULACIONES) cb(anulacionesParaTest);
    return () => {};
  },
  addActaI131Vial: vi.fn(async () => {}),
  anularActaTransaction: vi.fn(async () => {}),
}));

const catalogo = { sedes: { central: { nombre: "FUESMEN Central", short: "Central" } } };
const usuario = { nombre: "Técnica Test", email: "tecnica@test.local", sede: "central" };

const HOY = new Date("2026-11-09T12:00:00");
const DIA_MS = 24 * 60 * 60 * 1000;

function vial(overrides = {}) {
  return {
    id: "v1", sedeId: "central", lote: "I131-LOTE-1", categoria: "terapeutico",
    actividadCalibrada: 1000, volumenInicial: 10, fechaCalibracion: HOY, fechaVencimiento: null,
    ...overrides,
  };
}

describe("TabStockViales -- vigentes visibles, decaídos plegados bajo 'Ver anteriores'", () => {
  test("un vial vigente se ve directo; uno decaído (actividad calibrada baja, muchos días) queda plegado", async () => {
    vialesParaTest = [
      vial({ id: "vigente", lote: "I131-VIGENTE", fechaCalibracion: HOY }),
      vial({ id: "decaido", lote: "I131-DECAIDO", actividadCalibrada: 5, fechaCalibracion: new Date(HOY.getTime() - 60 * DIA_MS) }),
    ];
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);

    expect((await screen.findAllByText("I131-VIGENTE")).length).toBeGreaterThan(0);
    expect(screen.queryByText("I131-DECAIDO")).toBeNull(); // plegado por defecto
    expect(screen.getByRole("button", { name: "Ver anteriores (1)" })).toBeTruthy();
  });

  test("tocar 'Ver anteriores' muestra el decaído, con badge 'Decaído', y sigue siendo clickeable", async () => {
    const user = userEvent.setup();
    vialesParaTest = [vial({ id: "decaido", lote: "I131-DECAIDO", actividadCalibrada: 5, fechaCalibracion: new Date(HOY.getTime() - 60 * DIA_MS) })];
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);

    await user.click(await screen.findByRole("button", { name: /Ver anteriores/ }));
    expect((await screen.findAllByText("I131-DECAIDO")).length).toBeGreaterThan(0);
    expect(screen.getAllByText("Decaído").length).toBeGreaterThan(0);

    // Sigue siendo posible entrar al detalle y, si fuera admin, anular --
    // "Ver anteriores" nunca saca al vial de circulación, sólo lo pliega.
    await user.click(screen.getAllByText("I131-DECAIDO")[0]);
    expect(await screen.findByText(/Volver a viales/)).toBeTruthy();
  });
});

describe("TabStockViales -- la fecha de vencimiento NUNCA filtra ni oculta nada", () => {
  test("un vial VENCIDO pero vigente por decaimiento (poca actividad extraída, calibración reciente) sigue visible, sin pasar por 'Ver anteriores'", async () => {
    vialesParaTest = [vial({
      id: "vencido-no-decaido", lote: "I131-VENCIDO-VIGENTE",
      fechaCalibracion: HOY, fechaVencimiento: "2020-01-01", // vencido hace años
    })];
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);

    // Visible de entrada (no plegado) -- el vencimiento es sólo informativo.
    expect((await screen.findAllByText("I131-VENCIDO-VIGENTE")).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: /Ver anteriores/ })).toBeNull();
    expect(screen.getAllByText("Vencido").length).toBeGreaterThan(0); // se muestra, pero no oculta
  });
});

describe("TabStockViales -- Combinar viales nunca ofrece un vial decaído", () => {
  test("abrir el detalle de un vial vigente y 'Agregar otro vial' no incluye el decaído de la misma categoría", async () => {
    const user = userEvent.setup();
    vialesParaTest = [
      vial({ id: "vigente-A", lote: "I131-VIGENTE-A", fechaCalibracion: HOY }),
      vial({ id: "decaido-B", lote: "I131-DECAIDO-B", actividadCalibrada: 5, fechaCalibracion: new Date(HOY.getTime() - 60 * DIA_MS) }),
    ];
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    await user.click((await screen.findAllByText("I131-VIGENTE-A"))[0]);

    await user.click(await screen.findByRole("button", { name: /\+ Nueva extracción/ }));
    await user.click(screen.getByText("+ Agregar otro vial"));

    const opciones = screen.getAllByRole("option").map((o) => o.textContent);
    expect(opciones).not.toContain("I131-DECAIDO-B");
  });
});

// Input.jsx no asocia <label> e <input> por htmlFor/id -- mismo hallazgo ya
// documentado en otros *.test.jsx de este repo (ej. TabElucion.test.jsx).
function labelInput(label) {
  return screen.getByText(label, { selector: "label" }).nextElementSibling;
}

describe("TabStockViales -- dilución del vial nuevo (25/11)", () => {
  async function abrirFormVial(user) {
    await user.click(await screen.findByRole("button", { name: "+ Nuevo vial" }));
  }

  test("alícuota vacía o 0 -- Guardar deshabilitado (obligatoria, > 0)", async () => {
    const user = userEvent.setup();
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    await abrirFormVial(user);
    await user.type(labelInput("Lote (como viene del proveedor)"), "22/24");
    await user.type(labelInput("Fecha y hora de calibración"), "2026-11-25T10:00");
    await user.type(labelInput("Actividad calibrada (mCi)"), "10");
    await user.type(labelInput("Volumen de agua a diluir (mL)"), "100");

    expect(screen.getByRole("button", { name: "Guardar vial" }).disabled).toBe(true); // falta alícuota

    await user.type(labelInput("Volumen extraído del vial original (mL)"), "0");
    expect(screen.getByRole("button", { name: "Guardar vial" }).disabled).toBe(true); // 0 no es válido PARA LA ALÍCUOTA (debe ser > 0)
  });

  test("diluyente vacío -- Guardar deshabilitado; diluyente en 0 -- válido, Guardar habilitado", async () => {
    const user = userEvent.setup();
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    await abrirFormVial(user);
    await user.type(labelInput("Lote (como viene del proveedor)"), "22/24");
    await user.type(labelInput("Fecha y hora de calibración"), "2026-11-25T10:00");
    await user.type(labelInput("Actividad calibrada (mCi)"), "10");
    await user.type(labelInput("Volumen extraído del vial original (mL)"), "0.61");

    expect(screen.getByRole("button", { name: "Guardar vial" }).disabled).toBe(true); // diluyente vacío -- inválido, NO default

    await user.type(labelInput("Volumen de agua a diluir (mL)"), "0");
    expect(screen.getByRole("button", { name: "Guardar vial" }).disabled).toBe(false); // 0 ES válido para el diluyente
  });

  test("volumen total mostrado sin artefactos de punto flotante (0.61 + 100 -> 100.61, no 100.61000000000001)", async () => {
    const user = userEvent.setup();
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    await abrirFormVial(user);
    await user.type(labelInput("Volumen extraído del vial original (mL)"), "0.61");
    await user.type(labelInput("Volumen de agua a diluir (mL)"), "100");

    expect(await screen.findByText("Volumen total:")).toBeTruthy();
    expect(screen.getByText("100.61 mL")).toBeTruthy();
  });

  test("al guardar, el payload lleva volumenInicial = total, más volumenAlicuota y volumenDiluyente por separado", async () => {
    const user = userEvent.setup();
    const mod = await import("../../services/firestore/actas.js");
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    await abrirFormVial(user);
    await user.type(labelInput("Lote (como viene del proveedor)"), "22/24");
    await user.type(labelInput("Fecha y hora de calibración"), "2026-11-25T10:00");
    await user.type(labelInput("Actividad calibrada (mCi)"), "10");
    await user.type(labelInput("Volumen extraído del vial original (mL)"), "0.61");
    await user.type(labelInput("Volumen de agua a diluir (mL)"), "100");
    await user.click(screen.getByRole("button", { name: "Guardar vial" }));

    await waitFor(() => expect(mod.addActaI131Vial).toHaveBeenCalled());
    const payload = mod.addActaI131Vial.mock.calls[0][0];
    expect(payload.volumenInicial).toBe(100.61);
    expect(payload.volumenAlicuota).toBe(0.61);
    expect(payload.volumenDiluyente).toBe(100);
  });
});

describe("TabStockViales -- paginación/listado completo (ajuste A)", () => {
  test("usa listenActasSinLimite para los viales -- NO listenActas (limitado a 150)", async () => {
    const mod = await import("../../services/firestore/actas.js");
    const spySinLimite = vi.spyOn(mod, "listenActasSinLimite");
    const spyLimitado = vi.spyOn(mod, "listenActas");
    vialesParaTest = [vial()];
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    await screen.findAllByText("I131-LOTE-1");

    expect(spySinLimite).toHaveBeenCalledWith("i131_vial", expect.anything(), expect.objectContaining({ sedeId: "central" }));
    expect(spyLimitado.mock.calls.some(([tipo]) => tipo === "i131_vial")).toBe(false);
  });
});

describe("TabStockViales -- corrección de saldo con anulaciones (28/11)", () => {
  test("extracción vigente resta del saldo; extracción anulada no resta nada", async () => {
    vialesParaTest = [vial({ id: "v1", lote: "I131-SALDO-1", volumenInicial: 10 })];
    extraccionesParaTest = [
      { id: "ex-vigente", viales: [{ vialId: "v1", mlExtraidos: 2 }] },
      { id: "ex-anulada", viales: [{ vialId: "v1", mlExtraidos: 3 }] },
    ];
    anulacionesParaTest = [{ anulaId: "ex-anulada", motivo: "error de carga", sedeId: "central" }];
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    expect((await screen.findAllByText(/8\.0 mL/)).length).toBeGreaterThan(0); // 10 - 2 (sólo la vigente)
  });

  test("ejemplo de Pablo: 1,0 mL anulada + recarga 0,1 mL -- descuenta sólo 0,1", async () => {
    vialesParaTest = [vial({ id: "v1", lote: "I131-SALDO-2", volumenInicial: 10 })];
    extraccionesParaTest = [
      { id: "ex-mal-cargada", viales: [{ vialId: "v1", mlExtraidos: 1.0 }] },
      { id: "ex-recarga", viales: [{ vialId: "v1", mlExtraidos: 0.1 }] },
    ];
    anulacionesParaTest = [{ anulaId: "ex-mal-cargada", motivo: "error de carga", sedeId: "central" }];
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    expect((await screen.findAllByText(/9\.9 mL/)).length).toBeGreaterThan(0); // 10 - 0.1, no 10 - 1.1
  });

  test("extracción combinada de 2 viales anulada -- ninguno de los 2 la cuenta", async () => {
    vialesParaTest = [
      vial({ id: "v1", lote: "I131-COMBO-A", volumenInicial: 10 }),
      vial({ id: "v2", lote: "I131-COMBO-B", volumenInicial: 5 }),
    ];
    extraccionesParaTest = [{ id: "ex-combo", viales: [{ vialId: "v1", mlExtraidos: 4 }, { vialId: "v2", mlExtraidos: 2 }] }];
    anulacionesParaTest = [{ anulaId: "ex-combo", motivo: "error de carga", sedeId: "central" }];
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    expect((await screen.findAllByText(/10\.0 mL/)).length).toBeGreaterThan(0); // v1 intacto
    expect((await screen.findAllByText(/5\.0 mL/)).length).toBeGreaterThan(0); // v2 intacto
  });

  test("anulación de otro día igual excluye -- el Map no filtra por fecha", async () => {
    vialesParaTest = [vial({ id: "v1", lote: "I131-SALDO-3", volumenInicial: 10 })];
    extraccionesParaTest = [{ id: "ex-vieja", viales: [{ vialId: "v1", mlExtraidos: 4 }] }];
    anulacionesParaTest = [{ anulaId: "ex-vieja", motivo: "corrección posterior", sedeId: "central", fecha: new Date("2026-11-20T10:00:00") }];
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    expect((await screen.findAllByText(/10\.0 mL/)).length).toBeGreaterThan(0);
  });

  test("mientras el listener de anulaciones no entregó -- 'Verificando...' en vez de un saldo sin confirmar", async () => {
    ENTREGAR_ANULACIONES = false;
    vialesParaTest = [vial({ id: "v1", lote: "I131-SALDO-4", volumenInicial: 10 })];
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    expect((await screen.findAllByText("Verificando...")).length).toBeGreaterThan(0);
  });

  test("si el listener de anulaciones falla -- aviso de error, no un saldo inventado", async () => {
    FALLAR_ANULACIONES = true;
    vialesParaTest = [vial({ id: "v1", lote: "I131-SALDO-5", volumenInicial: 10 })];
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    expect((await screen.findAllByText("Error")).length).toBeGreaterThan(0);
  });

  test("cambiar de sede resetea el estado de carga de anulaciones -- no hereda el de la sede anterior", async () => {
    const catalogo2 = { sedes: { ...catalogo.sedes, italiano: { nombre: "Hospital Italiano", short: "Italiano" } } };
    vialesParaTest = [
      vial({ id: "v1", lote: "I131-SALDO-6", sedeId: "central", volumenInicial: 10 }),
      vial({ id: "v2", lote: "I131-SALDO-6B", sedeId: "italiano", volumenInicial: 10 }),
    ];
    const { rerender } = render(<TabStockViales catalogo={catalogo2} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    expect((await screen.findAllByText("I131-SALDO-6")).length).toBeGreaterThan(0); // ya cargado para "central"

    ENTREGAR_ANULACIONES = false; // la sede nueva todavía no entregó su propio snapshot
    rerender(<TabStockViales catalogo={catalogo2} usuario={{ ...usuario, sede: "italiano" }} esAdmin={false} onToast={vi.fn()} />);

    expect((await screen.findAllByText("Verificando...")).length).toBeGreaterThan(0);
  });
});
