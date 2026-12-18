import { describe, test, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { VistaAdministrativaFichas } from "./VistaAdministrativaFichas.jsx";
import { liberarEmisionStandalone, listenEmisionesFicha, listenEmisionesResueltas, listenFichaUsadaEstado } from "../services/firestore/emisionesFicha.js";
import { __popstatesPendientesParaTests, __resetParaTests } from "../hooks/useAtrasCierraNivel.js";

vi.mock("../services/firestore/actas.js", () => ({
  listenAnulacionesActas: (cb) => { cb([]); return () => {}; },
}));
vi.mock("../services/firestore/fichasDescartadas.js", () => ({
  listenFichasUsadasRecientes: (_sedeId, cb) => { cb([]); return () => {}; },
  listenFichasDescartadas: (_sedeId, cb) => { cb([]); return () => {}; },
}));
vi.mock("../components/actas/CartelFichasFaltantes.jsx", () => ({
  CartelFichasFaltantes: () => null,
}));
vi.mock("../components/actas/ModalEmitirFicha.jsx", () => ({
  ModalEmitirFicha: ({ onClose }) => <div data-testid="modal-emitir"><button onClick={onClose}>cerrar-stub</button></div>,
}));

let EMISIONES = [];
let RESUELTAS = [];
let ESTADOS_FICHA = {}; // numero -> {k, vigente, dni}

vi.mock("../services/firestore/emisionesFicha.js", () => ({
  listenEmisionesFicha: vi.fn((_sedeId, cb) => { cb(EMISIONES); return () => {}; }),
  listenEmisionesResueltas: vi.fn((_sedeId, cb) => { cb(RESUELTAS); return () => {}; }),
  listenFichaUsadaEstado: vi.fn((_sedeId, numero, cb) => { cb(ESTADOS_FICHA[numero] || { k: "0", vigente: false }); return () => {}; }),
  calcularFichaIntentoObservado: vi.fn(async (_sedeId, numero) => ESTADOS_FICHA[numero] || { k: "0", vigente: false }),
  liberarEmisionStandalone: vi.fn(async () => {}),
}));

// Bandera de funcionalidad (23/11): prendida por defecto para no tener que
// repetirlo en cada test existente -- el test específico de "apagada" la
// pisa con otro vi.stubEnv puntual.
beforeEach(() => {
  vi.stubEnv("VITE_EMISION_FICHAS_HABILITADA", "1");
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  EMISIONES = [];
  RESUELTAS = [];
  ESTADOS_FICHA = {};
  vi.clearAllMocks();
});

const USUARIO_ADMINISTRATIVA = { email: "administrativa@x.com", nombre: "Admin Test", rol: "administrativa", sede: "central" };

function emisionBase(overrides = {}) {
  return {
    id: "central_111_1", sedeId: "central", numero: "111", pacienteFichaNum: 111, emisionVersion: "1",
    dni: "11111111", nombre: "Paciente Uno", estudio: "Amiloidosis", usuarioEmail: "administrativa@x.com",
    ...overrides,
  };
}

describe("VistaAdministrativaFichas -- emisión de fichas (Fase 2.1a)", () => {
  test("fila pendiente: Badge 'Pendiente' + botón Liberar", async () => {
    EMISIONES = [emisionBase()];
    render(<VistaAdministrativaFichas usuario={USUARIO_ADMINISTRATIVA} onToast={vi.fn()} />);
    expect(await screen.findByText("Pendiente")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Liberar" })).toBeTruthy();
  });

  test("fila con acta vigente y MISMO DNI: Badge 'Cargada', SIN botón Liberar", async () => {
    EMISIONES = [emisionBase()];
    ESTADOS_FICHA["111"] = { k: "1", vigente: true, dni: "11111111" };
    render(<VistaAdministrativaFichas usuario={USUARIO_ADMINISTRATIVA} onToast={vi.fn()} />);
    expect(await screen.findByText("Cargada")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Liberar" })).toBeNull();
  });

  test("fila con acta vigente y MISMO documento pero con formato DISTINTO (puntos/mayúscula): sigue siendo 'Cargada'", async () => {
    EMISIONES = [emisionBase({ dni: "AB123456" })];
    ESTADOS_FICHA["111"] = { k: "1", vigente: true, dni: "ab.123.456" }; // mismo documento, otro formato
    render(<VistaAdministrativaFichas usuario={USUARIO_ADMINISTRATIVA} onToast={vi.fn()} />);
    expect(await screen.findByText("Cargada")).toBeTruthy();
    expect(screen.queryByText("N° usado por otro paciente")).toBeNull();
  });

  test("fila con acta vigente y OTRO DNI: Badge 'N° usado por otro paciente', CON botón Liberar", async () => {
    EMISIONES = [emisionBase()];
    ESTADOS_FICHA["111"] = { k: "1", vigente: true, dni: "99999999" };
    render(<VistaAdministrativaFichas usuario={USUARIO_ADMINISTRATIVA} onToast={vi.fn()} />);
    expect(await screen.findByText("N° usado por otro paciente")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Liberar" })).toBeTruthy();
  });

  test("fila liberada: Badge 'Liberada' con el motivo tal cual", async () => {
    EMISIONES = [emisionBase()];
    RESUELTAS = [{ id: "central_111_1", estado: "liberada", motivo: "Ficha vencida sin usar" }];
    render(<VistaAdministrativaFichas usuario={USUARIO_ADMINISTRATIVA} onToast={vi.fn()} />);
    expect(await screen.findByText("Liberada")).toBeTruthy();
    expect(screen.getByText("Ficha vencida sin usar")).toBeTruthy();
  });

  test("Liberar: contador de caracteres, deshabilitado sin motivo, llama a liberarEmisionStandalone con motivo recortado", async () => {
    const user = userEvent.setup();
    EMISIONES = [emisionBase()];
    render(<VistaAdministrativaFichas usuario={USUARIO_ADMINISTRATIVA} onToast={vi.fn()} />);
    await user.click(await screen.findByRole("button", { name: "Liberar" }));

    const motivoInput = screen.getByText("Motivo (obligatorio)", { selector: "label" }).nextElementSibling;
    expect(screen.getByRole("button", { name: "Confirmar" }).disabled).toBe(true);
    await user.type(motivoInput, "  Vencida  ");
    expect(screen.getByText("11/300")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Confirmar" }).disabled).toBe(false);

    await user.click(screen.getByRole("button", { name: "Confirmar" }));
    expect(liberarEmisionStandalone).toHaveBeenCalledWith({
      sedeId: "central", numero: "111", emisionVersion: "1", motivo: "  Vencida  ", usuarioEmail: "administrativa@x.com",
    });
  });

  test("Liberar: permission-denied muestra el mensaje de carrera, no un error crudo", async () => {
    const user = userEvent.setup();
    EMISIONES = [emisionBase()];
    const err = new Error("boom");
    err.code = "permission-denied";
    liberarEmisionStandalone.mockRejectedValueOnce(err);
    render(<VistaAdministrativaFichas usuario={USUARIO_ADMINISTRATIVA} onToast={vi.fn()} />);
    await user.click(await screen.findByRole("button", { name: "Liberar" }));
    const motivoInput = screen.getByText("Motivo (obligatorio)", { selector: "label" }).nextElementSibling;
    await user.type(motivoInput, "x");
    await user.click(screen.getByRole("button", { name: "Confirmar" }));
    expect(await screen.findByText(/estado de esta ficha cambió/)).toBeTruthy();
  });

  test("admin SIN sedeAuditando: aviso naranja visible", async () => {
    render(<VistaAdministrativaFichas usuario={{ email: "admin@x.com", rol: "admin", sede: "central" }} onToast={vi.fn()} />);
    expect(await screen.findByText(/Sede en auditoría/)).toBeTruthy();
  });

  test("admin CON sedeAuditando==su sede: sin aviso", async () => {
    render(<VistaAdministrativaFichas usuario={{ email: "admin@x.com", rol: "admin", sede: "central", sedeAuditando: "central" }} onToast={vi.fn()} />);
    expect(screen.queryByText(/Sede en auditoría/)).toBeNull();
  });

  test("Emitir ficha: abre el modal", async () => {
    const user = userEvent.setup();
    render(<VistaAdministrativaFichas usuario={USUARIO_ADMINISTRATIVA} onToast={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Emitir ficha" }));
    expect(screen.getByTestId("modal-emitir")).toBeTruthy();
  });

  test("bandera APAGADA: no renderiza la sección NI abre ningún listener de emisionesFicha", async () => {
    vi.stubEnv("VITE_EMISION_FICHAS_HABILITADA", "0");
    EMISIONES = [emisionBase()];
    render(<VistaAdministrativaFichas usuario={USUARIO_ADMINISTRATIVA} onToast={vi.fn()} />);
    expect(screen.queryByText("Emisión de fichas")).toBeNull();
    expect(screen.queryByRole("button", { name: "Emitir ficha" })).toBeNull();
    expect(listenEmisionesFicha).not.toHaveBeenCalled();
    expect(listenEmisionesResueltas).not.toHaveBeenCalled();
    expect(listenFichaUsadaEstado).not.toHaveBeenCalled();
  });

  test("bandera sin definir (default, como en producción): tampoco renderiza ni escucha", async () => {
    vi.stubEnv("VITE_EMISION_FICHAS_HABILITADA", undefined);
    render(<VistaAdministrativaFichas usuario={USUARIO_ADMINISTRATIVA} onToast={vi.fn()} />);
    expect(screen.queryByText("Emisión de fichas")).toBeNull();
    expect(listenEmisionesFicha).not.toHaveBeenCalled();
  });
});

// Botón atrás de Android (18/12, Commit 4b -- ver useAtrasCierraNivel.js):
// la confirmación inline "Liberar ficha" como nivel propio (no envuelto en
// <Modal>). Mismo esquema de pruebas que VialDetalle.test.jsx -- reset de
// la pila + 1 pushState real antes de cada test, drenaje acotado de
// popstates pendientes después. Scopeado a ESTE describe.
describe("VistaAdministrativaFichas -- botón atrás: confirmación 'Liberar ficha' como nivel", () => {
  beforeEach(() => {
    __resetParaTests();
    history.pushState(null, "", location.href);
  });
  afterEach(async () => {
    const antes = __popstatesPendientesParaTests();
    cleanup();
    await Promise.resolve();
    const pendientes = __popstatesPendientesParaTests() - antes;
    if (pendientes > 0) await esperarPopstatesAcotado(pendientes, 300);
  });

  function esperarPopstates(n = 1) {
    return new Promise((resolve) => {
      let c = 0;
      function h() { c++; if (c >= n) { window.removeEventListener("popstate", h); resolve(); } }
      window.addEventListener("popstate", h);
    });
  }
  function esperarPopstatesAcotado(n, msMax) {
    return new Promise((resolve) => {
      let c = 0;
      const timer = setTimeout(() => { window.removeEventListener("popstate", h); resolve(); }, msMax);
      function h() { c++; if (c >= n) { clearTimeout(timer); window.removeEventListener("popstate", h); resolve(); } }
      window.addEventListener("popstate", h);
    });
  }

  test("abrir 'Liberar' y un atrás cierra la confirmación, igual que 'Cancelar' visible", async () => {
    const user = userEvent.setup();
    EMISIONES = [emisionBase()];
    render(<VistaAdministrativaFichas usuario={USUARIO_ADMINISTRATIVA} onToast={vi.fn()} />);
    await user.click(await screen.findByRole("button", { name: "Liberar" }));
    await screen.findByText("Motivo (obligatorio)", { selector: "label" });

    const esperar = esperarPopstates(1);
    history.back();
    await esperar;

    expect(screen.queryByText("Motivo (obligatorio)", { selector: "label" })).toBeNull();
    expect(screen.getByRole("button", { name: "Liberar" })).toBeTruthy(); // vuelve a su estado de siempre
  });

  test("con enviandoLiberar=true (liberarEmisionStandalone en vuelo) un atrás no cierra la confirmación", async () => {
    let resolverLiberar;
    liberarEmisionStandalone.mockImplementation(() => new Promise((r) => { resolverLiberar = r; }));
    const user = userEvent.setup();
    EMISIONES = [emisionBase()];
    render(<VistaAdministrativaFichas usuario={USUARIO_ADMINISTRATIVA} onToast={vi.fn()} />);
    await user.click(await screen.findByRole("button", { name: "Liberar" }));
    const motivoInput = screen.getByText("Motivo (obligatorio)", { selector: "label" }).nextElementSibling;
    await user.type(motivoInput, "Vencida");
    await user.click(screen.getByRole("button", { name: "Confirmar" }));
    await screen.findByText("Liberando...");
    expect(screen.getByRole("button", { name: "Cancelar" }).disabled).toBe(true); // enviandoLiberar=true

    const esperar = esperarPopstates(2); // atrás real + go(1) de restauración
    history.back();
    await esperar;

    // Sigue abierta, con el envío todavía en vuelo.
    expect(screen.getByText("Liberando...")).toBeTruthy();

    await act(async () => { resolverLiberar(); await Promise.resolve(); });
  });
});
