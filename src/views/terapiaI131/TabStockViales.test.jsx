// "Decaído" de I-131 (9/11) -- estados, "Ver anteriores" plegado, acceso a
// todo el historial, el vencimiento NUNCA filtra nada. La mecánica de
// decaimiento en sí (umbral, margen de ventana) ya está probada a fondo en
// decaimientoI131.test.js -- acá sólo se prueba que el componente la usa
// bien (qué se ve, qué queda plegado, qué sigue accesible).
import { describe, test, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TabStockViales } from "./TabStockViales.jsx";
import { __popstatesPendientesParaTests, __pilaLongitudParaTests } from "../../hooks/useAtrasCierraNivel.js";

// Botón atrás de Android (Commit 4a, 1/12) -- TabStockViales.jsx ahora usa
// useAtrasCierraNivel directamente (los 3 formularios inline), así que
// cualquier test de este archivo que deje uno abierto al terminar queda con
// un history.back() asíncrono pendiente en el cleanup implícito de
// render() -- mismo hallazgo real ya documentado en Modal.test.jsx/
// ModalAnularActa.test.jsx/VialDetalle.test.jsx. pushState previo (mismo
// motivo que esos archivos): mantiene el puntero del navegador al final del
// array para que un back() colgado de un test no trunque el pushState del
// siguiente.
beforeEach(() => {
  history.pushState(null, "", location.href);
});

afterEach(async () => {
  const antes = __popstatesPendientesParaTests();
  cleanup();
  // El crédito de un cierre agrupado se registra en un microtask diferido
  // (Etapa 3b) -- sin este await, "pendientes" saldría 0 por error.
  await Promise.resolve();
  const pendientes = __popstatesPendientesParaTests() - antes;
  if (pendientes > 0) await esperarPopstates(pendientes);
  vi.restoreAllMocks();
  ENTREGAR_ANULACIONES = true;
  FALLAR_ANULACIONES = false;
  FLAG_MADRE_HIJO = false;
  // Ajuste 29/11 -- hallado escribiendo los tests de cápsula usada/vieja:
  // sin este reset, extraccionesParaTest (u otro de los 3) quedaba con el
  // valor del test ANTERIOR si el siguiente no lo reasignaba explícito --
  // antes nunca importaba (todos los tests viejos reasignaban los 3 a la
  // vez), pero con la cápsula, una extracción/anulación que quedó pegada
  // de un test anterior alcanza para cambiar si queda en vigentes o en
  // decaidos. Reset explícito acá, nunca más implícito.
  vialesParaTest = [];
  extraccionesParaTest = [];
  anulacionesParaTest = [];
});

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
  altaStockMadre: vi.fn(async () => "madre-nueva-id"),
  prepararHijo: vi.fn(async () => ({ hijoId: "hijo-nuevo-id", prepId: "prep_hijo-nuevo-id" })),
  anularActaTransaction: vi.fn(async () => {}),
}));

// Stock madre/hijo (Etapa 3b-1) -- bandera mockeada, igual patrón que
// ENTREGAR_ANULACIONES arriba. false por defecto: la prioridad #1 de esta
// etapa es que, SIN mockear nada, la pantalla se comporte idéntica a
// antes de esta etapa (ver describe "bandera APAGADA" más abajo).
let FLAG_MADRE_HIJO = false;
vi.mock("../../helpers/flags.js", () => ({
  vialMadreHijoHabilitada: () => FLAG_MADRE_HIJO,
}));

const catalogo = { sedes: { central: { nombre: "FUESMEN Central", short: "Central" } } };
const usuario = { nombre: "Técnica Test", email: "tecnica@test.local", sede: "central" };

const HOY = new Date("2026-11-09T12:00:00");
const DIA_MS = 24 * 60 * 60 * 1000;
// AHORA (29/11, ajuste de robustez) -- a diferencia de HOY (fecha
// absoluta fija, usada en los tests viejos que comparan contra el texto
// formateado exacto), useAhoraAlVolverVisible() del componente lee la
// hora REAL del sistema (sin fake timers en este archivo) -- un fixture
// de cápsula "disponible/reciente" anclado a HOY se corre cada día que
// pasa de verdad y, a los ~61 días reales de diferencia (100 mCi cruza el
// umbral de 0,5 mCi), el test empieza a fallar solo. AHORA = la hora real
// al cargar el archivo -- siempre "recién calibrada" sin importar cuándo
// se corra esto.
const AHORA = new Date();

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

// Orden del listado (29/11, Pablo, AJUSTADO detrás de la bandera): lo más
// nuevo por fecha/hora de CARGA (v.fecha) arriba -- NUNCA por fecha de
// calibración (v.fechaCalibracion, un dato tipeado a mano que puede no
// coincidir con el orden real de carga) -- pero SÓLO con la bandera
// prendida. Apagada, el listado queda EXACTAMENTE como estaba antes de
// esta corrección (por diasTranscurridos(fechaCalibracion) ascendente).
describe("TabStockViales -- orden del listado: lo más nuevo por fecha de CARGA arriba (detrás de la bandera)", () => {
  test("bandera PRENDIDA: vial calibrado hace MÁS tiempo pero CARGADO después queda arriba (criterio = fecha de carga, no de calibración)", async () => {
    FLAG_MADRE_HIJO = true;
    vialesParaTest = [
      // Calibración vieja (10 días), pero CARGADO el último (hace 1 día).
      vial({ id: "v1", lote: "I131-ORDEN-CALIB-VIEJA", fechaCalibracion: new Date(AHORA.getTime() - 10 * DIA_MS), fecha: new Date(AHORA.getTime() - 1 * DIA_MS) }),
      // Calibración reciente (1 día), pero CARGADO antes (hace 10 días).
      vial({ id: "v2", lote: "I131-ORDEN-CALIB-RECIENTE", fechaCalibracion: new Date(AHORA.getTime() - 1 * DIA_MS), fecha: new Date(AHORA.getTime() - 10 * DIA_MS) }),
    ];
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    const lotesEnOrden = [...new Set((await screen.findAllByText(/^I131-ORDEN-/)).map((el) => el.textContent))];
    // Por fecha de CARGA (lo único correcto): el cargado hace 1 día va
    // primero, aunque su calibración sea la más vieja de los dos.
    expect(lotesEnOrden).toEqual(["I131-ORDEN-CALIB-VIEJA", "I131-ORDEN-CALIB-RECIENTE"]);
  });

  test("bandera APAGADA: el mismo caso de arriba queda en el orden VIEJO (por días de calibración, ascendente)", async () => {
    FLAG_MADRE_HIJO = false;
    vialesParaTest = [
      vial({ id: "v1", lote: "I131-ORDEN-CALIB-VIEJA", fechaCalibracion: new Date(AHORA.getTime() - 10 * DIA_MS), fecha: new Date(AHORA.getTime() - 1 * DIA_MS) }),
      vial({ id: "v2", lote: "I131-ORDEN-CALIB-RECIENTE", fechaCalibracion: new Date(AHORA.getTime() - 1 * DIA_MS), fecha: new Date(AHORA.getTime() - 10 * DIA_MS) }),
    ];
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    const lotesEnOrden = [...new Set((await screen.findAllByText(/^I131-ORDEN-/)).map((el) => el.textContent))];
    // Por días de calibración ascendente (criterio viejo): el de
    // calibración más RECIENTE (menos días transcurridos) va primero --
    // exactamente al revés que con la bandera prendida.
    expect(lotesEnOrden).toEqual(["I131-ORDEN-CALIB-RECIENTE", "I131-ORDEN-CALIB-VIEJA"]);
  });

  test("bandera PRENDIDA: mismo criterio aplica al plegado 'Ver anteriores' (decaídos)", async () => {
    FLAG_MADRE_HIJO = true;
    const user = userEvent.setup();
    vialesParaTest = [
      vial({ id: "v1", lote: "I131-ORDEN-DEC-A", actividadCalibrada: 5, fechaCalibracion: new Date(HOY.getTime() - 60 * DIA_MS), fecha: new Date(AHORA.getTime() - 1 * DIA_MS) }),
      vial({ id: "v2", lote: "I131-ORDEN-DEC-B", actividadCalibrada: 5, fechaCalibracion: new Date(HOY.getTime() - 90 * DIA_MS), fecha: new Date(AHORA.getTime() - 2 * DIA_MS) }),
    ];
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    await user.click(await screen.findByRole("button", { name: /Ver anteriores/ }));
    const lotesEnOrden = [...new Set((await screen.findAllByText(/^I131-ORDEN-DEC-/)).map((el) => el.textContent))];
    expect(lotesEnOrden).toEqual(["I131-ORDEN-DEC-A", "I131-ORDEN-DEC-B"]); // A se cargó después (hace 1 día) -- va primero
  });

  // Ajuste de Pablo (29/11): una acta recién cargada localmente, con
  // serverTimestamp() todavía sin confirmar, llega con fecha null en el
  // primer snapshot optimista -- tiene que verse como la MÁS NUEVA
  // (arriba), no como la más vieja (abajo).
  test("bandera PRENDIDA: vial con fecha NULA (serverTimestamp sin confirmar) se ordena ARRIBA, como el más nuevo", async () => {
    FLAG_MADRE_HIJO = true;
    vialesParaTest = [
      vial({ id: "v1", lote: "I131-ORDEN-CONFIRMADO", fechaCalibracion: HOY, fecha: new Date(AHORA.getTime() - 1 * DIA_MS) }),
      vial({ id: "v2", lote: "I131-ORDEN-PENDIENTE", fechaCalibracion: HOY, fecha: null }),
    ];
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    const lotesEnOrden = [...new Set((await screen.findAllByText(/^I131-ORDEN-/)).map((el) => el.textContent))];
    expect(lotesEnOrden).toEqual(["I131-ORDEN-PENDIENTE", "I131-ORDEN-CONFIRMADO"]);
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

// Stock madre/hijo (Etapa 3b-1, D6) -- prioridad #1 de esta etapa: con la
// bandera apagada, la pantalla tiene que ser IDÉNTICA a como era antes.
// FLAG_MADRE_HIJO ya arranca en false (default del mock) y afterEach lo
// resetea -- estos tests no necesitan tocarlo.
describe("TabStockViales -- bandera APAGADA: idéntica a antes de esta etapa", () => {
  test("botón sigue diciendo '+ Nuevo vial' -- nunca '+ Nuevo stock madre' ni 'Preparar stock hijo'", async () => {
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    expect(await screen.findByText("+ Nuevo vial")).toBeTruthy();
    expect(screen.queryByText("+ Nuevo stock madre")).toBeNull();
    expect(screen.queryByText("Preparar stock hijo")).toBeNull();
    expect(screen.queryByText(/lote anterior al sistema madre\/hijo/i)).toBeNull();
  });

  test("categoría SIEMPRE visible, aunque el vial de prueba tenga 'forma' -- nunca badge 'Legado'", async () => {
    vialesParaTest = [vial({ id: "v1", lote: "I131-FORMA-1", forma: "solucion", fechaCalibracion: AHORA })];
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    expect((await screen.findAllByText("Terapéutico")).length).toBeGreaterThan(0);
    expect(screen.queryByText("Legado")).toBeNull();
  });

  test("header de la lista sigue diciendo 'Viales', no 'Stock'", async () => {
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    expect(await screen.findByText("Viales")).toBeTruthy();
  });

  test("form legado abre SIN checkbox de confirmación", async () => {
    const user = userEvent.setup();
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    await user.click(await screen.findByText("+ Nuevo vial"));
    expect(await screen.findByText("Nuevo vial de I-131")).toBeTruthy();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  // Ajuste 29/11 (cápsula usada/vieja -> "Ver anteriores"): esa lógica NO
  // depende de flagOn (guarda de correctness, misma razón que el resto de
  // la rama de cápsula) -- sigue aplicándose igual sin la bandera.
  test("cápsula usada/vieja se mueve a 'Ver anteriores' igual, aunque la bandera esté apagada", async () => {
    vialesParaTest = [vial({ id: "c1", lote: "I131-CAPSULA-SINFLAG", forma: "capsula", actividadCalibrada: 100, fechaCalibracion: AHORA })];
    extraccionesParaTest = [{ id: "uso-1", usoCapsulaDe: "c1", viales: [{ vialId: "c1" }] }];
    const user = userEvent.setup();
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    expect(screen.queryByText("I131-CAPSULA-SINFLAG")).toBeNull();
    await user.click(await screen.findByRole("button", { name: /Ver anteriores/ }));
    expect((await screen.findAllByText("I131-CAPSULA-SINFLAG")).length).toBeGreaterThan(0);
  });
});

describe("TabStockViales -- bandera PRENDIDA: stock madre/hijo (Etapa 3b-1)", () => {
  test("2 botones: '+ Nuevo stock madre' y 'Cargar vial (lote anterior al sistema madre/hijo)'", async () => {
    FLAG_MADRE_HIJO = true;
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    expect(await screen.findByText("+ Nuevo stock madre")).toBeTruthy();
    expect(await screen.findByText("Cargar vial (lote anterior al sistema madre/hijo)")).toBeTruthy();
    expect(screen.queryByText("+ Nuevo vial")).toBeNull();
  });

  test("header de la lista dice 'Stock'", async () => {
    FLAG_MADRE_HIJO = true;
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    expect(await screen.findByText("Stock")).toBeTruthy();
  });

  test("selector de forma: 'solución' muestra Volumen recibido; 'cápsula' no muestra ningún campo de volumen", async () => {
    FLAG_MADRE_HIJO = true;
    const user = userEvent.setup();
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    await user.click(await screen.findByText("+ Nuevo stock madre"));
    expect(await screen.findByText("Volumen recibido (mL)", { selector: "label" })).toBeTruthy();
    await user.selectOptions(labelInput("Forma"), "capsula");
    expect(screen.queryByText("Volumen recibido (mL)", { selector: "label" })).toBeNull();
  });

  test("guardar con forma solución llama altaStockMadre con volumenInicial, SIN alícuota/diluyente", async () => {
    FLAG_MADRE_HIJO = true;
    const { altaStockMadre } = await import("../../services/firestore/actas.js");
    const user = userEvent.setup();
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    await user.click(await screen.findByText("+ Nuevo stock madre"));
    await user.type(labelInput("Lote (como viene del proveedor)"), "MADRE-TEST-1");
    await user.type(labelInput("Fecha y hora de calibración"), "2026-11-09T10:00");
    await user.type(labelInput("Actividad calibrada (mCi)"), "1000");
    // Minúscula a propósito -- prueba la normalización a MAYÚSCULAS (29/11).
    await user.type(labelInput("Proveedor"), "ipen");
    await user.type(labelInput("Volumen recibido (mL)"), "100");
    await user.click(screen.getByText("Guardar stock madre"));
    await waitFor(() => expect(altaStockMadre).toHaveBeenCalled());
    const payload = altaStockMadre.mock.calls[0][0];
    expect(payload.forma).toBe("solucion");
    expect(payload.categoria).toBe("terapeutico");
    expect(payload.volumenInicial).toBe(100);
    expect("volumenAlicuota" in payload).toBe(false);
    expect("volumenDiluyente" in payload).toBe(false);
    // sedeNombre (29/11, bug real) -- si faltara, VialDetalle.jsx#
    // guardarExtraccion rechazaría con "Unsupported field value:
    // undefined" al registrar cualquier extracción sobre este madre.
    expect(payload.sedeNombre).toBe("FUESMEN Central");
    expect(payload.proveedor).toBe("IPEN"); // 29/11 -- normalizado al guardar
  });

  test("Proveedor se convierte a MAYÚSCULAS mientras se tipea (Etapa B4) -- lo que se ve es lo que se guarda", async () => {
    FLAG_MADRE_HIJO = true;
    const user = userEvent.setup();
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    await user.click(await screen.findByText("+ Nuevo stock madre"));
    await user.type(labelInput("Proveedor"), "ipen");
    // El VALOR EN PANTALLA ya está en mayúsculas apenas se tipea, antes
    // de guardar -- no sólo al guardar (eso ya estaba cubierto por los
    // 2 tests de arriba, que sólo miran el payload final).
    expect(labelInput("Proveedor").value).toBe("IPEN");
  });

  test("guardar con forma cápsula llama altaStockMadre sin ningún campo de volumen", async () => {
    FLAG_MADRE_HIJO = true;
    const { altaStockMadre } = await import("../../services/firestore/actas.js");
    const user = userEvent.setup();
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    await user.click(await screen.findByText("+ Nuevo stock madre"));
    await user.selectOptions(labelInput("Forma"), "capsula");
    await user.type(labelInput("Lote (como viene del proveedor)"), "CAPSULA-TEST-1");
    await user.type(labelInput("Fecha y hora de calibración"), "2026-11-09T10:00");
    await user.type(labelInput("Actividad calibrada (mCi)"), "100");
    // Mixto a propósito -- prueba la normalización a MAYÚSCULAS (29/11).
    await user.type(labelInput("Proveedor"), "Lab Nuclear");
    await user.click(screen.getByText("Guardar stock madre"));
    await waitFor(() => expect(altaStockMadre).toHaveBeenCalled());
    const payload = altaStockMadre.mock.calls[0][0];
    expect(payload.forma).toBe("capsula");
    expect("volumenInicial" in payload).toBe(false);
    expect(payload.sedeNombre).toBe("FUESMEN Central"); // 29/11, bug real
    expect(payload.proveedor).toBe("LAB NUCLEAR"); // 29/11 -- normalizado al guardar
  });

  test("vial legado (sin forma) -- categoría visible + badge 'Legado'", async () => {
    FLAG_MADRE_HIJO = true;
    vialesParaTest = [vial({ id: "v2", lote: "I131-LEGADO-1", fechaCalibracion: AHORA })]; // sin forma
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    expect((await screen.findAllByText("Legado")).length).toBeGreaterThan(0);
    expect((await screen.findAllByText("Terapéutico")).length).toBeGreaterThan(0);
  });

  test("vial con 'forma' (madre/hijo nuevo) -- SIN badge de categoría ni 'Legado'", async () => {
    FLAG_MADRE_HIJO = true;
    vialesParaTest = [vial({ id: "v1", lote: "I131-NUEVO-1", forma: "solucion", fechaCalibracion: AHORA })];
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    await screen.findAllByText("I131-NUEVO-1");
    expect(screen.queryByText("Terapéutico")).toBeNull();
    expect(screen.queryByText("Legado")).toBeNull();
  });

  test("form legado exige el checkbox de confirmación antes de habilitar Guardar", async () => {
    FLAG_MADRE_HIJO = true;
    const user = userEvent.setup();
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    await user.click(await screen.findByText("Cargar vial (lote anterior al sistema madre/hijo)"));
    expect(await screen.findByText("Cargar vial (lote anterior al sistema madre/hijo)", { selector: "h3" })).toBeTruthy();
    expect(screen.queryByText("Nuevo vial de I-131")).toBeNull();
    const checkbox = screen.getByRole("checkbox");
    expect(checkbox.checked).toBe(false);
    await user.type(labelInput("Lote (como viene del proveedor)"), "LEGADO-TEST-1");
    await user.type(labelInput("Fecha y hora de calibración"), "2026-11-09T10:00");
    await user.type(labelInput("Actividad calibrada (mCi)"), "1000");
    await user.type(labelInput("Volumen extraído del vial original (mL)"), "0.61");
    await user.type(labelInput("Volumen de agua a diluir (mL)"), "100");
    expect(screen.getByText("Guardar vial").disabled).toBe(true);
    await user.click(checkbox);
    expect(screen.getByText("Guardar vial").disabled).toBe(false);
  });

  test("cápsula: badge Disponible/Usada, sin columnas de volumen, nunca NaN", async () => {
    FLAG_MADRE_HIJO = true;
    vialesParaTest = [vial({ id: "c1", lote: "I131-CAPSULA-1", forma: "capsula", actividadCalibrada: 100, fechaCalibracion: AHORA })];
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    expect((await screen.findAllByText("Disponible")).length).toBeGreaterThan(0);
    expect(screen.queryByText(/NaN/)).toBeNull();
  });

  // Ajuste 29/11 -- cápsula USADA/vieja va a "Ver anteriores", mismo
  // criterio que un vial normal (decaidoPorTeorica) para la edad, y
  // estadoCapsula() === "usada" (con anulaciones ya cargadas) para el uso.
  test("cápsula USADA -- va a 'Ver anteriores', con badge 'Usada' y sigue clickeable", async () => {
    FLAG_MADRE_HIJO = true;
    vialesParaTest = [vial({ id: "c1", lote: "I131-CAPSULA-USADA", forma: "capsula", actividadCalibrada: 100, fechaCalibracion: AHORA })];
    extraccionesParaTest = [{ id: "uso-1", usoCapsulaDe: "c1", viales: [{ vialId: "c1" }] }];
    const user = userEvent.setup();
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    await screen.findByRole("button", { name: /Ver anteriores/ }); // no está en la lista principal
    expect(screen.queryByText("I131-CAPSULA-USADA")).toBeNull();
    await user.click(screen.getByRole("button", { name: /Ver anteriores/ }));
    expect((await screen.findAllByText("I131-CAPSULA-USADA")).length).toBeGreaterThan(0);
    expect((await screen.findAllByText("Usada")).length).toBeGreaterThan(0);
    await user.click(screen.getAllByText("I131-CAPSULA-USADA")[0]);
    expect(await screen.findByText(/Volver a stock/)).toBeTruthy(); // sigue siendo clickeable, entra al detalle (flagOn=true acá)
  });

  test("cápsula USADA con el uso ANULADO -- vuelve a la lista principal como Disponible", async () => {
    FLAG_MADRE_HIJO = true;
    vialesParaTest = [vial({ id: "c1", lote: "I131-CAPSULA-REANULADA", forma: "capsula", actividadCalibrada: 100, fechaCalibracion: AHORA })];
    extraccionesParaTest = [{ id: "uso-1", usoCapsulaDe: "c1", viales: [{ vialId: "c1" }] }];
    anulacionesParaTest = [{ anulaId: "uso-1", motivo: "corrección", sedeId: "central" }];
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    expect((await screen.findAllByText("I131-CAPSULA-REANULADA")).length).toBeGreaterThan(0); // directo en la principal
    expect((await screen.findAllByText("Disponible")).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: /Ver anteriores/ })).toBeNull();
  });

  test("cápsula DISPONIBLE vieja (actividad baja, calibrada hace 60 días) -- va a 'Ver anteriores'", async () => {
    FLAG_MADRE_HIJO = true;
    vialesParaTest = [vial({
      id: "c1", lote: "I131-CAPSULA-VIEJA", forma: "capsula",
      actividadCalibrada: 1, fechaCalibracion: new Date(AHORA.getTime() - 60 * DIA_MS),
    })];
    const user = userEvent.setup();
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    expect(screen.queryByText("I131-CAPSULA-VIEJA")).toBeNull();
    await user.click(await screen.findByRole("button", { name: /Ver anteriores/ }));
    expect((await screen.findAllByText("I131-CAPSULA-VIEJA")).length).toBeGreaterThan(0);
    expect(screen.queryByText(/NaN/)).toBeNull(); // nunca lee _remanente de volumen acá tampoco
  });

  test("cápsula DISPONIBLE reciente -- queda en la lista principal", async () => {
    FLAG_MADRE_HIJO = true;
    vialesParaTest = [vial({ id: "c1", lote: "I131-CAPSULA-RECIENTE", forma: "capsula", actividadCalibrada: 100, fechaCalibracion: AHORA })];
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    expect((await screen.findAllByText("I131-CAPSULA-RECIENTE")).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: /Ver anteriores/ })).toBeNull();
  });

  test("con las anulaciones SIN cargar todavía -- la cápsula usada NO se mueve, queda en la principal", async () => {
    FLAG_MADRE_HIJO = true;
    ENTREGAR_ANULACIONES = false; // el listener todavía no entregó su primer snapshot
    vialesParaTest = [vial({ id: "c1", lote: "I131-CAPSULA-CARGANDO", forma: "capsula", actividadCalibrada: 100, fechaCalibracion: AHORA })];
    extraccionesParaTest = [{ id: "uso-1", usoCapsulaDe: "c1", viales: [{ vialId: "c1" }] }];
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    expect((await screen.findAllByText("I131-CAPSULA-CARGANDO")).length).toBeGreaterThan(0); // sigue en la principal
    expect(screen.queryByRole("button", { name: /Ver anteriores/ })).toBeNull();
  });

  // Integración real (verificación pedida por Pablo, 28/11): click en una
  // fila de cápsula -> entra a VialDetalle -> "Anular stock" -> el MISMO
  // ModalAnularActa de siempre -> confirmar -> anularActaTransaction. Sin
  // ningún mock de ModalAnularActa/Modal -- se renderiza real, para
  // probar el camino completo, no sólo que el botón exista.
  test("integración completa: click en cápsula -> Anular -> confirmar -- mismo modal/anulación que un vial normal", async () => {
    FLAG_MADRE_HIJO = true;
    const { anularActaTransaction } = await import("../../services/firestore/actas.js");
    vialesParaTest = [vial({ id: "c1", lote: "I131-CAPSULA-INT", forma: "capsula", actividadCalibrada: 100, proveedor: "Lab", fechaCalibracion: AHORA })];
    const usuarioAdmin = { ...usuario, sedeAuditando: "central" };
    const user = userEvent.setup();
    render(<TabStockViales catalogo={catalogo} usuario={usuarioAdmin} esAdmin={true} onToast={vi.fn()} />);
    await user.click((await screen.findAllByText("I131-CAPSULA-INT"))[0]);
    await user.click(await screen.findByText("Anular stock"));
    expect(await screen.findByText("Anular acta")).toBeTruthy(); // título del Modal, el mismo de siempre
    await user.type(labelInput("Motivo de la anulación (obligatorio)"), "Prueba de integración");
    await user.click(screen.getByText("Confirmar anulación"));
    await waitFor(() => expect(anularActaTransaction).toHaveBeenCalled());
    const [acta, motivo] = anularActaTransaction.mock.calls[0];
    expect(acta.id).toBe("c1");
    expect(motivo).toBe("Prueba de integración");
  });
});

describe("TabStockViales -- Preparar stock hijo (Etapa 3b-2a)", () => {
  function madre(overrides = {}) {
    return vial({ id: "m1", lote: "MADRE-1", forma: "solucion", volumenInicial: 10, actividadCalibrada: 1000, fechaCalibracion: AHORA, ...overrides });
  }
  async function abrirFormHijo(user) {
    await user.click(await screen.findByText("Preparar stock hijo"));
  }

  test("selector de madre excluye legado, cápsula y madre anulado", async () => {
    FLAG_MADRE_HIJO = true;
    vialesParaTest = [
      madre(),
      vial({ id: "leg1", lote: "LEGADO-1" }), // sin forma
      vial({ id: "cap1", lote: "CAPSULA-1", forma: "capsula", actividadCalibrada: 100, fechaCalibracion: AHORA }),
      vial({ id: "m2", lote: "MADRE-ANULADA", forma: "solucion", volumenInicial: 10, fechaCalibracion: AHORA }),
    ];
    anulacionesParaTest = [{ anulaId: "m2", motivo: "error", sedeId: "central" }];
    const user = userEvent.setup();
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    await abrirFormHijo(user);
    const selMadre = labelInput("Stock madre");
    expect(selMadre.innerHTML).toContain("MADRE-1");
    expect(selMadre.innerHTML).not.toContain("LEGADO-1");
    expect(selMadre.innerHTML).not.toContain("CAPSULA-1");
    expect(selMadre.innerHTML).not.toContain("MADRE-ANULADA");
  });

  test("madre vencido: aparece en el selector, muestra aviso, NO bloquea", async () => {
    FLAG_MADRE_HIJO = true;
    vialesParaTest = [madre({ id: "m3", lote: "MADRE-VENCIDA", fechaVencimiento: "2020-01-01" })];
    const user = userEvent.setup();
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    await abrirFormHijo(user);
    await user.selectOptions(labelInput("Stock madre"), "m3");
    // Match específico -- el badge rojo "Vencido" de la fila en la lista
    // principal (desktop+mobile) también contiene "vencido", ambiguo con
    // un match genérico /vencido/i.
    expect(await screen.findByText(/Este stock madre está vencido/)).toBeTruthy();
    await user.type(labelInput("Lote del stock hijo"), "H1");
    await user.type(labelInput("Volumen alícuota del madre (mL)"), "0.5");
    await user.type(labelInput("Volumen de diluyente (mL)"), "50");
    await user.type(labelInput("Actividad medida (activímetro)"), "80");
    expect(screen.getByText("Guardar stock hijo").disabled).toBe(false); // vencido no bloquea
  });

  test("muestra el saldo del madre (volumenInicial - extraído)", async () => {
    FLAG_MADRE_HIJO = true;
    vialesParaTest = [madre()];
    extraccionesParaTest = [{ id: "ex1", viales: [{ vialId: "m1", mlExtraidos: 3 }] }];
    const user = userEvent.setup();
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    await abrirFormHijo(user);
    await user.selectOptions(labelInput("Stock madre"), "m1");
    expect(await screen.findByText(/7\.00 mL/)).toBeTruthy(); // 10 - 3
  });

  test("alícuota > saldo -- bloquea el guardado con mensaje claro", async () => {
    FLAG_MADRE_HIJO = true;
    vialesParaTest = [madre()]; // 10 mL de saldo
    const user = userEvent.setup();
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    await abrirFormHijo(user);
    await user.selectOptions(labelInput("Stock madre"), "m1");
    await user.type(labelInput("Lote del stock hijo"), "H1");
    await user.type(labelInput("Volumen alícuota del madre (mL)"), "11"); // excede
    await user.type(labelInput("Volumen de diluyente (mL)"), "50");
    await user.type(labelInput("Actividad medida (activímetro)"), "80");
    expect(await screen.findByText(/sólo tiene 10\.00 mL disponibles/)).toBeTruthy();
    expect(screen.getByText("Guardar stock hijo").disabled).toBe(true);
  });

  test("alícuota == saldo -- permite guardar", async () => {
    FLAG_MADRE_HIJO = true;
    vialesParaTest = [madre()]; // 10 mL de saldo
    const user = userEvent.setup();
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    await abrirFormHijo(user);
    await user.selectOptions(labelInput("Stock madre"), "m1");
    await user.type(labelInput("Lote del stock hijo"), "H1");
    await user.type(labelInput("Volumen alícuota del madre (mL)"), "10"); // exacto
    await user.type(labelInput("Volumen de diluyente (mL)"), "50");
    await user.type(labelInput("Actividad medida (activímetro)"), "80");
    expect(screen.queryByText(/disponibles/)).toBeNull();
    expect(screen.getByText("Guardar stock hijo").disabled).toBe(false);
  });

  test("guardar llama prepararHijo con el payload correcto -- hijo 'diagnostico', actividadCalibrada == medida, mCi/mL, entrada en µCi convertida", async () => {
    FLAG_MADRE_HIJO = true;
    const { prepararHijo } = await import("../../services/firestore/actas.js");
    vialesParaTest = [madre()];
    const user = userEvent.setup();
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    await abrirFormHijo(user);
    await user.selectOptions(labelInput("Stock madre"), "m1");
    await user.type(labelInput("Lote del stock hijo"), "H1");
    await user.type(labelInput("Volumen alícuota del madre (mL)"), "0.5");
    await user.type(labelInput("Volumen de diluyente (mL)"), "50");
    // Selector de actividad medida por defecto es µCi (ver formHijo.unidadActividadMedida).
    await user.type(labelInput("Actividad medida (activímetro)"), "80000"); // 80.000 µCi == 80 mCi
    await user.click(screen.getByText("Guardar stock hijo"));
    await waitFor(() => expect(prepararHijo).toHaveBeenCalled());
    const { hijo, preparacion } = prepararHijo.mock.calls[0][0];
    expect(hijo.categoria).toBe("diagnostico");
    expect(hijo.madreId).toBe("m1");
    expect(hijo.actividadCalibrada).toBe(80); // == actividad medida, ya en mCi (decisión 1)
    expect(hijo.volumenAlicuota).toBe(0.5);
    expect(hijo.volumenDiluyente).toBe(50);
    expect(hijo.volumenInicial).toBe(50.5);
    expect(preparacion.actividadMedida).toBe(80);
    expect(preparacion.viales).toEqual([{ vialId: "m1", mlExtraidos: 0.5 }]);
    // sedeNombre (29/11, bug real) -- en AMBOS docs, hijo y preparación.
    expect(hijo.sedeNombre).toBe("FUESMEN Central");
    expect(preparacion.sedeNombre).toBe("FUESMEN Central");
    // actividadCalculada viene de calcularDesglosePorVial(madre, 0.5) -- 0
    // días transcurridos (fechaCalibracion=AHORA), así que es
    // (actividadCalibrada/volumenInicial)*alicuota = (1000/10)*0.5 = 50.
    expect(preparacion.actividadCalculada).toBeCloseTo(50, 1);
  });

  test("sin ningún madre candidato -- botón visible pero DESHABILITADO, con leyenda", async () => {
    FLAG_MADRE_HIJO = true;
    vialesParaTest = []; // sin ningún stock madre solución
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    const boton = await screen.findByText("Preparar stock hijo");
    expect(boton.disabled).toBe(true);
    expect(screen.getByText("Primero cargá un stock madre solución")).toBeTruthy();
  });

  test("con un madre candidato -- botón habilitado, sin leyenda", async () => {
    FLAG_MADRE_HIJO = true;
    vialesParaTest = [madre()];
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    const boton = await screen.findByText("Preparar stock hijo");
    expect(boton.disabled).toBe(false);
    expect(screen.queryByText("Primero cargá un stock madre solución")).toBeNull();
  });
});

describe("TabStockViales -- Preparar stock hijo: fecha/hora de preparación (29/11)", () => {
  function madre(overrides = {}) {
    return vial({ id: "m1", lote: "MADRE-1", forma: "solucion", volumenInicial: 10, actividadCalibrada: 1000, fechaCalibracion: AHORA, ...overrides });
  }
  async function abrirFormHijo(user) {
    await user.click(await screen.findByText("Preparar stock hijo"));
  }
  function fmtDT(d) {
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  async function completarCamposObligatorios(user) {
    await user.selectOptions(labelInput("Stock madre"), "m1");
    await user.type(labelInput("Lote del stock hijo"), "H1");
    await user.type(labelInput("Volumen alícuota del madre (mL)"), "0.5");
    await user.type(labelInput("Volumen de diluyente (mL)"), "50");
    await user.type(labelInput("Actividad medida (activímetro)"), "80");
  }

  test("fecha futura -- bloqueada, con mensaje claro", async () => {
    FLAG_MADRE_HIJO = true;
    vialesParaTest = [madre()];
    const user = userEvent.setup();
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    await abrirFormHijo(user);
    await completarCamposObligatorios(user);
    fireEvent.change(labelInput("Fecha y hora de preparación"), { target: { value: fmtDT(new Date(Date.now() + DIA_MS)) } });
    expect(await screen.findByText(/no puede ser futura/)).toBeTruthy();
    expect(screen.getByText("Guardar stock hijo").disabled).toBe(true);
  });

  test("mismo día, antes de ahora -- permitida", async () => {
    FLAG_MADRE_HIJO = true;
    vialesParaTest = [madre()];
    const user = userEvent.setup();
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    await abrirFormHijo(user);
    await completarCamposObligatorios(user);
    fireEvent.change(labelInput("Fecha y hora de preparación"), { target: { value: fmtDT(new Date(Date.now() - 60 * 1000)) } });
    expect(screen.queryByText(/no puede ser futura/)).toBeNull();
    expect(screen.queryByText(/anterior a hoy/)).toBeNull();
    expect(screen.getByText("Guardar stock hijo").disabled).toBe(false);
  });

  test("día anterior -- bloqueada, con mensaje claro", async () => {
    FLAG_MADRE_HIJO = true;
    vialesParaTest = [madre()];
    const user = userEvent.setup();
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    await abrirFormHijo(user);
    await completarCamposObligatorios(user);
    fireEvent.change(labelInput("Fecha y hora de preparación"), { target: { value: fmtDT(new Date(Date.now() - DIA_MS)) } });
    expect(await screen.findByText(/anterior a hoy/)).toBeTruthy();
    expect(screen.getByText("Guardar stock hijo").disabled).toBe(true);
  });
});

// Botón atrás de Android (plan aprobado por Pablo, 30/11, Commit 4a) -- los
// 3 formularios inline de esta pantalla (mostrarFormVial/Madre/Hijo) como
// niveles propios de useAtrasCierraNivel. En los 3, el callback cableado es
// EXACTAMENTE el mismo que ya usan la X y "Cancelar" visibles (sólo
// setMostrarFormX(false), ver TabStockViales.jsx) -- el mecanismo en sí ya
// está probado a fondo en useAtrasCierraNivel.test.js/Modal.test.jsx; esto
// prueba el cableado real de ESTA pantalla y sus interacciones propias
// (2 formularios a la vez, convivencia con VialDetalle/ModalAnularActa,
// bandera apagada/prendida).
function madreDeTest(overrides = {}) {
  return vial({ id: "m1", lote: "MADRE-1", forma: "solucion", volumenInicial: 10, actividadCalibrada: 1000, fechaCalibracion: AHORA, ...overrides });
}

describe("TabStockViales -- botón atrás de Android (Commit 4a)", () => {
  test("form 'Nuevo vial' (bandera apagada): un atrás lo cierra, igual que Cancelar", async () => {
    const user = userEvent.setup();
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    await user.click(await screen.findByText("+ Nuevo vial"));
    expect(await screen.findByText("Nuevo vial de I-131")).toBeTruthy();

    const esperar = esperarPopstates(1);
    history.back();
    await esperar;

    expect(screen.queryByText("Nuevo vial de I-131")).toBeNull();
    expect(await screen.findByText("+ Nuevo vial")).toBeTruthy(); // volvió a la lista
  });

  test("form 'Nuevo stock madre' (bandera prendida): un atrás lo cierra, igual que Cancelar", async () => {
    FLAG_MADRE_HIJO = true;
    const user = userEvent.setup();
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    await user.click(await screen.findByText("+ Nuevo stock madre"));
    expect(await screen.findByText("Nuevo stock madre de I-131")).toBeTruthy();

    const esperar = esperarPopstates(1);
    history.back();
    await esperar;

    expect(screen.queryByText("Nuevo stock madre de I-131")).toBeNull();
  });

  test("form 'Preparar stock hijo' (bandera prendida): un atrás lo cierra, igual que Cancelar", async () => {
    FLAG_MADRE_HIJO = true;
    vialesParaTest = [madreDeTest()];
    const user = userEvent.setup();
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    await user.click(await screen.findByText("Preparar stock hijo"));
    expect(await screen.findByText("Preparar stock hijo de I-131")).toBeTruthy();

    const esperar = esperarPopstates(1);
    history.back();
    await esperar;

    expect(screen.queryByText("Preparar stock hijo de I-131")).toBeNull();
  });

  // Representativo de los 3 (el mecanismo bloqueado/desbloqueado en sí ya
  // está probado a fondo en useAtrasCierraNivel.test.js/Modal.test.jsx) --
  // confirma que ESTE consumidor está realmente cableado con guardandoVial,
  // no sólo que compila.
  test("con guardandoVial=true (addActaI131Vial todavía en vuelo) un atrás no cierra el form; al terminar, se cierra solo (éxito)", async () => {
    const mod = await import("../../services/firestore/actas.js");
    let resolverGuardar;
    mod.addActaI131Vial.mockImplementation(() => new Promise((r) => { resolverGuardar = r; }));
    const user = userEvent.setup();
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    await user.click(await screen.findByText("+ Nuevo vial"));
    await user.type(labelInput("Lote (como viene del proveedor)"), "22/24");
    await user.type(labelInput("Fecha y hora de calibración"), "2026-11-25T10:00");
    await user.type(labelInput("Actividad calibrada (mCi)"), "10");
    await user.type(labelInput("Volumen extraído del vial original (mL)"), "0.61");
    await user.type(labelInput("Volumen de agua a diluir (mL)"), "100");
    await user.click(screen.getByRole("button", { name: "Guardar vial" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Cancelar" }).disabled).toBe(true));

    const esperarBloqueo = esperarPopstates(2); // atrás real (ignorado, bloqueado) + go(1) de restauración
    history.back();
    await esperarBloqueo;
    expect(screen.getByText("Nuevo vial de I-131")).toBeTruthy(); // atrás bloqueado -- sigue abierto

    // El cierre por éxito también desmonta el nivel -- mismo mecanismo de
    // cleanup que cualquier otro cierre, con su propio history.go(-1)
    // asíncrono (Etapa 3b). Hay que esperar ESE popstate antes de que
    // termine el test -- sin esto, el crédito queda pendiente y se filtra
    // al test siguiente (mismo hallazgo real ya documentado en los otros
    // *.test.jsx de esta etapa).
    const esperarCierre = esperarPopstates(1);
    resolverGuardar();
    await esperarCierre;
    expect(screen.queryByText("Nuevo vial de I-131")).toBeNull(); // éxito -- se cerró solo
  });

  // Punto 1 del pedido de Pablo: SÍ pueden estar los 3 abiertos a la vez --
  // ningún botón se deshabilita ni cierra a los otros al abrir uno nuevo.
  // Orden de la pila = orden CRONOLÓGICO de apertura (no el orden de los
  // hooks en el código) -- un atrás cierra el ÚLTIMO abierto primero (LIFO),
  // igual criterio que cualquier otro apilado de este mecanismo.
  test("2 formularios abiertos a la vez (Vial + Madre): el atrás cierra el ÚLTIMO abierto primero", async () => {
    FLAG_MADRE_HIJO = true;
    const user = userEvent.setup();
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);

    await user.click(await screen.findByText("Cargar vial (lote anterior al sistema madre/hijo)"));
    expect(await screen.findByText("Cargar vial (lote anterior al sistema madre/hijo)", { selector: "h3" })).toBeTruthy();
    await user.click(screen.getByText("+ Nuevo stock madre"));
    expect(await screen.findByText("Nuevo stock madre de I-131")).toBeTruthy();
    // los 2 siguen abiertos a la vez -- abrir el 2do no cerró al 1ro.
    expect(screen.getByText("Cargar vial (lote anterior al sistema madre/hijo)", { selector: "h3" })).toBeTruthy();

    let esperar = esperarPopstates(1);
    history.back(); // 1er atrás -- cierra el último abierto (Madre)
    await esperar;
    expect(screen.queryByText("Nuevo stock madre de I-131")).toBeNull();
    expect(screen.getByText("Cargar vial (lote anterior al sistema madre/hijo)", { selector: "h3" })).toBeTruthy(); // el otro, sin tocar

    esperar = esperarPopstates(1);
    history.back(); // 2do atrás -- ahora el vial
    await esperar;
    expect(screen.queryByText("Cargar vial (lote anterior al sistema madre/hijo)", { selector: "h3" })).toBeNull();
  });

  // Punto 2: convivencia con VialDetalle (vialSeleccionadoId) y con
  // ModalAnularActa (mAnular). Un formulario que quedó abierto (nunca se
  // cerró, sólo se tocó un vial de la lista) se OCULTA al entrar al detalle
  // (otra rama de JSX) pero sigue "abierto" para el hook -- su entrada de
  // pila queda tal cual, debajo de lo que se apile encima. 3 niveles acá:
  // formulario (abajo) -> VialDetalle -> ModalAnularActa (arriba). El atrás
  // los cierra de arriba hacia abajo, y el formulario reaparece tal cual
  // había quedado.
  test("convivencia con VialDetalle + ModalAnularActa: un formulario abierto queda debajo, orden de pila correcto", async () => {
    FLAG_MADRE_HIJO = true;
    vialesParaTest = [vial({ id: "v1", lote: "I131-CONVIVENCIA", fechaCalibracion: AHORA })]; // legado, sin forma
    const usuarioAdmin = { ...usuario, sedeAuditando: "central" };
    const user = userEvent.setup();
    render(<TabStockViales catalogo={catalogo} usuario={usuarioAdmin} esAdmin={true} onToast={vi.fn()} />);

    await user.click(await screen.findByText("Cargar vial (lote anterior al sistema madre/hijo)"));
    expect(await screen.findByText("Cargar vial (lote anterior al sistema madre/hijo)", { selector: "h3" })).toBeTruthy();

    await user.click((await screen.findAllByText("I131-CONVIVENCIA"))[0]);
    expect(await screen.findByText(/Volver a stock/)).toBeTruthy();
    // el formulario deja de RENDERIZARSE (otra rama), pero no se cerró.
    expect(screen.queryByText("Cargar vial (lote anterior al sistema madre/hijo)", { selector: "h3" })).toBeNull();

    await user.click(await screen.findByText("Anular stock"));
    expect(await screen.findByText("Anular acta")).toBeTruthy();

    let esperar = esperarPopstates(1);
    history.back(); // 1er atrás -- cierra SOLO ModalAnularActa
    await esperar;
    expect(screen.queryByText("Anular acta")).toBeNull();
    expect(await screen.findByText(/Volver a stock/)).toBeTruthy(); // VialDetalle, sin tocar

    esperar = esperarPopstates(1);
    history.back(); // 2do atrás -- cierra VialDetalle, vuelve a la lista
    await esperar;
    expect(screen.queryByText(/Volver a stock/)).toBeNull();
    expect(await screen.findByText("Cargar vial (lote anterior al sistema madre/hijo)", { selector: "h3" })).toBeTruthy(); // reaparece tal cual

    esperar = esperarPopstates(1);
    history.back(); // 3er atrás -- ahora sí cierra el formulario
    await esperar;
    expect(screen.queryByText("Cargar vial (lote anterior al sistema madre/hijo)", { selector: "h3" })).toBeNull();
  });

  // Punto 5: con la bandera apagada, los botones de madre/hijo no existen
  // -- mostrarFormMadre/mostrarFormHijo nunca pueden pasar a true, así que
  // sus 2 useAtrasCierraNivel nunca empujan nada a la pila. __pilaLongitudParaTests
  // confirma esto DIRECTO (no por inferencia de cuántos atrás hicieron falta).
  test("bandera APAGADA: sin nivel fantasma -- sólo el form de vial llega a aportar a la pila", async () => {
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    await screen.findByText("+ Nuevo vial");
    expect(__pilaLongitudParaTests()).toBe(0);

    const user = userEvent.setup();
    await user.click(screen.getByText("+ Nuevo vial"));
    expect(__pilaLongitudParaTests()).toBe(1); // sólo el form de vial

    const esperar = esperarPopstates(1);
    history.back();
    await esperar;
    expect(__pilaLongitudParaTests()).toBe(0);
  });

  // Punto 5, caso "prendida": abrir y cerrar madre y, por separado, hijo,
  // deja la pila en 0 cada vez -- ninguno de los 2 deja un residuo.
  test("bandera PRENDIDA: abrir y cerrar madre y, por separado, hijo, deja la pila en 0 cada vez", async () => {
    FLAG_MADRE_HIJO = true;
    vialesParaTest = [madreDeTest()];
    const user = userEvent.setup();
    render(<TabStockViales catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    expect(__pilaLongitudParaTests()).toBe(0);

    await user.click(await screen.findByText("+ Nuevo stock madre"));
    expect(__pilaLongitudParaTests()).toBe(1);
    let esperar = esperarPopstates(1);
    history.back();
    await esperar;
    expect(__pilaLongitudParaTests()).toBe(0);

    await user.click(await screen.findByText("Preparar stock hijo"));
    expect(__pilaLongitudParaTests()).toBe(1);
    esperar = esperarPopstates(1);
    history.back();
    await esperar;
    expect(__pilaLongitudParaTests()).toBe(0);
  });
});
