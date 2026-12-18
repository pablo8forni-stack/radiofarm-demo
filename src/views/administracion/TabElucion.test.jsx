import { describe, test, expect, vi, afterEach, beforeEach } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TabElucion } from "./TabElucion.jsx";
import { __popstatesPendientesParaTests, __resetParaTests } from "../../hooks/useAtrasCierraNivel.js";

// descargarArchivo real usa Blob/URL.createObjectURL/<a>.click() -- mockeado
// para poder inspeccionar el CSV generado (mismo patrón que
// TabPacientes.test.jsx, CSV con anuladas, e7985c6).
vi.mock("../../helpers/descargarArchivo.js", () => ({ descargarArchivo: vi.fn() }));

let ACTAS = [];
let ANULACIONES = [];
let MARCADOR_EXISTE = false;
let ENTREGAR_ACTAS = true; // false simula "el listener todavía no trajo su primer snapshot"
let ENTREGAR_ANULACIONES = true;
// FALLAR_ANULACIONES (CSV con anuladas, 25/11): simula que el listener de
// anulaciones nunca pudo conectar -- dispara el 3er argumento (onError) en
// vez de entregar datos.
let FALLAR_ANULACIONES = false;
// Guarda el callback de listenActas aunque ENTREGAR_ACTAS esté en false --
// para el test de timeout que necesita simular una entrega TARDÍA (el
// listener responde recién después de que ya venció el timeout de 15s).
let callbackActas = null;

vi.mock("../../services/firestore/actas.js", () => ({
  listenActas: (_tipo, cb) => { callbackActas = cb; if (ENTREGAR_ACTAS) cb(ACTAS); return () => {}; },
  listenAnulacionesActas: (cb, _opts, onError) => {
    if (FALLAR_ANULACIONES) { onError?.(); return () => {}; }
    if (ENTREGAR_ANULACIONES) cb(ANULACIONES);
    return () => {};
  },
  loteGeneradorYaRegistrado: vi.fn(async () => MARCADOR_EXISTE),
  addActaElucion: vi.fn(async () => {}),
  actasPorRango: vi.fn(async () => []),
  anularActaTransaction: vi.fn(async () => {}),
}));

afterEach(() => {
  cleanup();
  ACTAS = [];
  ANULACIONES = [];
  MARCADOR_EXISTE = false;
  ENTREGAR_ACTAS = true;
  ENTREGAR_ANULACIONES = true;
  FALLAR_ANULACIONES = false;
  callbackActas = null;
  vi.clearAllMocks();
  vi.useRealTimers();
});

const CATALOGO = { sedes: { central: { nombre: "FUESMEN Central", short: "Central", eluye: true } } };
const USUARIO = { nombre: "Tecnico Test", email: "tec@x.com", sede: "central" };
const USUARIO_ADMIN = { nombre: "Admin Test", email: "admin@x.com", sede: "central", sedeAuditando: "central" };

const LABEL_MO99 = "Actividad de Mo-99 calibrada (mCi)";

function actaElucion(overrides = {}) {
  return {
    id: "e1", tipo: "elucion", sedeId: "central", sedeNombre: "FUESMEN Central",
    loteGenerador: "1-11111", actividadEluida: 740, volumen: 10, usuarioNombre: "Tec", fecha: { toDate: () => new Date() },
    ...overrides,
  };
}

// Input.jsx no asocia <label> e <input> por htmlFor/id (mismo hallazgo ya
// documentado en ModalAnularActa.test.jsx) -- getByLabelText no funciona
// con este componente, hay que ubicar por el texto del <label> y su
// hermano siguiente.
function labelInput(label) {
  return screen.getByText(label, { selector: "label" }).nextElementSibling;
}

async function abrirFormYTiparLote(user, lote = "1-11111") {
  await user.click(screen.getByRole("button", { name: "+ Registrar elución" }));
  await user.type(labelInput("Lote/serie del generador"), lote);
  await user.tab(); // dispara onBlur -> normaliza y fija loteVerificado
}

describe("TabElucion -- pedirDatos (24/11)", () => {
  test("marcador NO existe -> pide los 4 datos", async () => {
    const user = userEvent.setup();
    MARCADOR_EXISTE = false;
    render(<TabElucion catalogo={CATALOGO} usuario={USUARIO} esAdmin={false} onToast={vi.fn()} />);
    await abrirFormYTiparLote(user);
    expect(await screen.findByText(LABEL_MO99, { selector: "label" })).toBeTruthy();
  });

  test("marcador existe + SIN vigente con datos -> pide los 4 datos igual", async () => {
    const user = userEvent.setup();
    MARCADOR_EXISTE = true;
    ACTAS = []; // nada vigente con actividadCalibrada para ese lote
    render(<TabElucion catalogo={CATALOGO} usuario={USUARIO} esAdmin={false} onToast={vi.fn()} />);
    await abrirFormYTiparLote(user);
    expect(await screen.findByText(LABEL_MO99, { selector: "label" })).toBeTruthy();
  });

  test("marcador existe + vigente CON datos -> NO pide los 4 datos", async () => {
    const user = userEvent.setup();
    MARCADOR_EXISTE = true;
    ACTAS = [actaElucion({ actividadCalibrada: 1850 })];
    render(<TabElucion catalogo={CATALOGO} usuario={USUARIO} esAdmin={false} onToast={vi.fn()} />);
    await abrirFormYTiparLote(user);
    await screen.findByText("Actividad de Tc-99m eluida (mCi)", { selector: "label" }); // el form ya renderizó
    expect(screen.queryByText(LABEL_MO99, { selector: "label" })).toBeNull();
  });

  test("la vigente con datos está ANULADA -> vuelve a pedir los 4 datos", async () => {
    const user = userEvent.setup();
    MARCADOR_EXISTE = true;
    ACTAS = [actaElucion({ id: "e1", actividadCalibrada: 1850 })];
    ANULACIONES = [{ anulaId: "e1", motivo: "error de carga", sedeId: "central" }];
    render(<TabElucion catalogo={CATALOGO} usuario={USUARIO} esAdmin={false} onToast={vi.fn()} />);
    await abrirFormYTiparLote(user);
    expect(await screen.findByText(LABEL_MO99, { selector: "label" })).toBeTruthy();
  });
});

describe("TabElucion -- validación de fechas del generador (25/11)", () => {
  async function tiparDatosGenerador({ fechaCalibracion, fechaVencimiento }) {
    fireEvent.change(labelInput(LABEL_MO99), { target: { value: "1850" } });
    fireEvent.change(labelInput("Fecha de calibración"), { target: { value: fechaCalibracion } });
    fireEvent.change(labelInput("Fecha de vencimiento"), { target: { value: fechaVencimiento } });
    fireEvent.change(labelInput("Número de generador"), { target: { value: "240017992" } });
    fireEvent.change(labelInput("Actividad de Tc-99m eluida (mCi)"), { target: { value: "740" } });
    fireEvent.change(labelInput("Volumen (ml)"), { target: { value: "10" } });
  }

  test("vencimiento anterior a calibración -- mensaje bajo el campo y Guardar deshabilitado", async () => {
    const user = userEvent.setup();
    MARCADOR_EXISTE = false;
    render(<TabElucion catalogo={CATALOGO} usuario={USUARIO} esAdmin={false} onToast={vi.fn()} />);
    await abrirFormYTiparLote(user);
    await screen.findByText(LABEL_MO99, { selector: "label" });

    await tiparDatosGenerador({ fechaCalibracion: "2026-11-08", fechaVencimiento: "2026-11-01" });

    expect(screen.getByText("La fecha de vencimiento no puede ser anterior a la de calibración.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Guardar elución" }).disabled).toBe(true);
  });

  test("vencimiento igual o posterior a calibración -- sin mensaje, Guardar habilitado", async () => {
    const user = userEvent.setup();
    MARCADOR_EXISTE = false;
    render(<TabElucion catalogo={CATALOGO} usuario={USUARIO} esAdmin={false} onToast={vi.fn()} />);
    await abrirFormYTiparLote(user);
    await screen.findByText(LABEL_MO99, { selector: "label" });

    await tiparDatosGenerador({ fechaCalibracion: "2026-11-01", fechaVencimiento: "2026-11-08" });

    expect(screen.queryByText("La fecha de vencimiento no puede ser anterior a la de calibración.")).toBeNull();
    expect(screen.getByRole("button", { name: "Guardar elución" }).disabled).toBe(false);
  });
});

describe("TabElucion -- subfila del generador (24/11)", () => {
  // jsdom no evalúa media queries -- la tabla desktop (hidden md:block) y
  // la tarjeta mobile (md:hidden) están las DOS en el DOM a la vez acá, así
  // que cualquier texto que aparezca en ambas vistas matchea 2 veces. Por
  // eso se usa getAllByText en vez de getByText para la subfila.
  test("elución con los 3 datos nuevos -- subfila presente con Generador/Calibrado/Vence (tabla + tarjeta)", async () => {
    ACTAS = [actaElucion({ actividadCalibrada: 1850, fechaCalibracion: "2026-11-01", fechaVencimiento: "2026-11-08", numeroGenerador: "240017992" })];
    render(<TabElucion catalogo={CATALOGO} usuario={USUARIO} esAdmin={false} onToast={vi.fn()} />);
    const subfilas = await screen.findAllByText(/Generador N° 240017992/);
    expect(subfilas.length).toBe(2); // tabla + tarjeta
    expect(subfilas[0].textContent).toContain("Calibrado 01/11/2026");
    expect(subfilas[0].textContent).toContain("Vence 08/11/2026");
  });

  test("elución vieja con SÓLO actividadCalibrada -- SIN subfila (ya está en la columna)", async () => {
    ACTAS = [actaElucion({ actividadCalibrada: 1850 })];
    render(<TabElucion catalogo={CATALOGO} usuario={USUARIO} esAdmin={false} onToast={vi.fn()} />);
    await screen.findAllByText(/1850/); // columna/tarjeta Act. calibrada sí está
    expect(screen.queryByText(/Generador N°/)).toBeNull();
    expect(screen.queryByText(/Calibrado/)).toBeNull();
  });

  test("elución ANULADA con los 3 datos -- la subfila sigue mostrándose, junto con la leyenda ANULADA", async () => {
    ACTAS = [actaElucion({ id: "e1", actividadCalibrada: 1850, fechaCalibracion: "2026-11-01", fechaVencimiento: "2026-11-08", numeroGenerador: "240017992" })];
    ANULACIONES = [{ anulaId: "e1", motivo: "error de carga", sedeId: "central" }];
    render(<TabElucion catalogo={CATALOGO} usuario={USUARIO_ADMIN} esAdmin={true} onToast={vi.fn()} />);
    expect((await screen.findAllByText(/Generador N° 240017992/)).length).toBe(2);
    expect(screen.getAllByText(/ANULADA: error de carga/).length).toBe(2);
  });
});

describe("TabElucion -- listeners sin cargar (24/11)", () => {
  test("mientras listenActas no entregó el primer snapshot -- 'Cargando datos del lote...' y Guardar deshabilitado", async () => {
    const user = userEvent.setup();
    ENTREGAR_ACTAS = false; // listenAnulacionesActas sí entrega, pero actasCargadas queda en false
    render(<TabElucion catalogo={CATALOGO} usuario={USUARIO} esAdmin={false} onToast={vi.fn()} />);
    await abrirFormYTiparLote(user);
    expect(await screen.findByText("Cargando datos del lote...")).toBeTruthy();
    expect(screen.queryByText(LABEL_MO99, { selector: "label" })).toBeNull();
    expect(screen.getByRole("button", { name: "Guardar elución" }).disabled).toBe(true);
  });

  test("mientras listenAnulacionesActas no entregó el primer snapshot -- tampoco decide", async () => {
    const user = userEvent.setup();
    ENTREGAR_ANULACIONES = false;
    render(<TabElucion catalogo={CATALOGO} usuario={USUARIO} esAdmin={false} onToast={vi.fn()} />);
    await abrirFormYTiparLote(user);
    expect(await screen.findByText("Cargando datos del lote...")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Guardar elución" }).disabled).toBe(true);
  });

  test("una vez que los dos listeners entregan -- decide normal (acá: marcador no existe -> pide datos)", async () => {
    const user = userEvent.setup();
    render(<TabElucion catalogo={CATALOGO} usuario={USUARIO} esAdmin={false} onToast={vi.fn()} />);
    await abrirFormYTiparLote(user);
    expect(screen.queryByText("Cargando datos del lote...")).toBeNull();
    expect(await screen.findByText(LABEL_MO99, { selector: "label" })).toBeTruthy();
  });
});

describe("TabElucion -- timeout de los listeners (24/11)", () => {
  // userEvent no es compatible con fake timers acá (su propio delay interno
  // usa setTimeout) -- estos 3 tests abren el form y tipean con fireEvent
  // directo, sin userEvent, para poder controlar el reloj a mano con
  // vi.advanceTimersByTimeAsync.
  function abrirFormYTiparLoteSync(lote = "1-11111") {
    fireEvent.click(screen.getByRole("button", { name: "+ Registrar elución" }));
    fireEvent.change(labelInput("Lote/serie del generador"), { target: { value: lote } });
    fireEvent.blur(labelInput("Lote/serie del generador"));
  }

  test("listenActas nunca entrega -- a los 15s aparece el aviso, pide los 4 datos y Guardar se habilita", async () => {
    vi.useFakeTimers();
    ENTREGAR_ACTAS = false; // listenAnulacionesActas sí entrega, pero actasCargadas queda en false para siempre
    render(<TabElucion catalogo={CATALOGO} usuario={USUARIO} esAdmin={false} onToast={vi.fn()} />);
    abrirFormYTiparLoteSync();

    expect(screen.getByText("Cargando datos del lote...")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Guardar elución" }).disabled).toBe(true);

    await act(async () => { await vi.advanceTimersByTimeAsync(15000); });

    expect(screen.queryByText("Cargando datos del lote...")).toBeNull();
    expect(screen.getByText(/No se pudo verificar el historial de este lote/)).toBeTruthy();
    expect(screen.getByText(LABEL_MO99, { selector: "label" })).toBeTruthy(); // pedirDatos forzado a true
    expect(screen.getByRole("button", { name: "Guardar elución" }).disabled).toBe(true); // todavía faltan los campos obligatorios

    // Completando los 4 datos del generador + los campos de siempre, Guardar
    // se habilita -- ya no lo bloquea listosParaDecidir (que ahora es true
    // por el timeout), sólo faltaba llenar el formulario.
    fireEvent.change(labelInput(LABEL_MO99), { target: { value: "1850" } });
    fireEvent.change(labelInput("Fecha de calibración"), { target: { value: "2026-11-01" } });
    fireEvent.change(labelInput("Fecha de vencimiento"), { target: { value: "2026-11-08" } });
    fireEvent.change(labelInput("Número de generador"), { target: { value: "240017992" } });
    fireEvent.change(labelInput("Actividad de Tc-99m eluida (mCi)"), { target: { value: "740" } });
    fireEvent.change(labelInput("Volumen (ml)"), { target: { value: "10" } });
    expect(screen.getByRole("button", { name: "Guardar elución" }).disabled).toBe(false);
  });

  test("listenActas entrega DESPUÉS del timeout -- recalcula normal y retira el aviso", async () => {
    vi.useFakeTimers();
    ENTREGAR_ACTAS = false;
    render(<TabElucion catalogo={CATALOGO} usuario={USUARIO} esAdmin={false} onToast={vi.fn()} />);
    abrirFormYTiparLoteSync();

    await act(async () => { await vi.advanceTimersByTimeAsync(15000); });
    expect(screen.getByText(/No se pudo verificar el historial de este lote/)).toBeTruthy();
    expect(screen.getByText(LABEL_MO99, { selector: "label" })).toBeTruthy();

    // El listener "tardío" responde ahora (mismo callback guardado al
    // suscribirse, nunca se desmontó el componente): hay una elución
    // vigente de ese lote con los 4 datos -> ya no hace falta pedirlos.
    expect(callbackActas).toBeTruthy();
    act(() => { callbackActas([actaElucion({ loteGenerador: "1-11111", actividadCalibrada: 1850 })]); });

    expect(screen.queryByText(/No se pudo verificar el historial de este lote/)).toBeNull();
    expect(screen.queryByText("Cargando datos del lote...")).toBeNull();
    expect(screen.queryByText(LABEL_MO99, { selector: "label" })).toBeNull();
  });

  test("caso normal (los 2 listeners entregan enseguida) -- nunca llega a armarse el timeout", async () => {
    vi.useFakeTimers();
    render(<TabElucion catalogo={CATALOGO} usuario={USUARIO} esAdmin={false} onToast={vi.fn()} />);
    abrirFormYTiparLoteSync();
    await act(async () => {}); // deja resolver el getDoc (promise real) de loteGeneradorYaRegistrado

    expect(screen.queryByText("Cargando datos del lote...")).toBeNull();
    expect(screen.getByText(LABEL_MO99, { selector: "label" })).toBeTruthy();

    await act(async () => { await vi.advanceTimersByTimeAsync(15000); });
    expect(screen.queryByText(/No se pudo verificar el historial de este lote/)).toBeNull();
  });
});

describe("TabElucion -- CSV con anuladas (25/11, patrón de e7985c6)", () => {
  function columnas(contenido, indiceFila = 0) {
    const [header, ...filas] = contenido.split("\r\n");
    return { columnasHeader: header.split("\t"), columnasFila: filas[indiceFila].split("\t") };
  }
  function porHeader(columnasHeader, columnasFila, nombre) {
    return columnasFila[columnasHeader.indexOf(nombre)];
  }

  test("header termina en Estado / Motivo de anulación / Actividad eluida (vigente) -- SIN Tipo de anulación ni Reemplaza", async () => {
    const user = userEvent.setup();
    ACTAS = [actaElucion()];
    render(<TabElucion catalogo={CATALOGO} usuario={USUARIO} esAdmin={false} onToast={vi.fn()} />);
    const { descargarArchivo } = await import("../../helpers/descargarArchivo.js");
    await user.click(await screen.findByRole("button", { name: "↓ CSV" }));
    const { columnasHeader } = columnas(descargarArchivo.mock.calls[0][0]);
    expect(columnasHeader.slice(-3)).toEqual(["Estado", "Motivo de anulación", "Actividad eluida (vigente)"]);
  });

  test("fila vigente: Estado=Vigente, Motivo vacío, Actividad eluida (vigente) = actividad real", async () => {
    const user = userEvent.setup();
    ACTAS = [actaElucion({ id: "e1", actividadEluida: 740 })];
    render(<TabElucion catalogo={CATALOGO} usuario={USUARIO} esAdmin={false} onToast={vi.fn()} />);
    const { descargarArchivo } = await import("../../helpers/descargarArchivo.js");
    await user.click(await screen.findByRole("button", { name: "↓ CSV" }));
    const { columnasHeader, columnasFila } = columnas(descargarArchivo.mock.calls[0][0]);
    expect(porHeader(columnasHeader, columnasFila, "Estado")).toBe("Vigente");
    expect(porHeader(columnasHeader, columnasFila, "Motivo de anulación")).toBe("");
    expect(porHeader(columnasHeader, columnasFila, "Actividad eluida (vigente)")).toBe("740");
  });

  test("fila anulada: Estado=Anulada, Motivo con el motivo real, Actividad eluida (vigente) vacío", async () => {
    const user = userEvent.setup();
    ACTAS = [actaElucion({ id: "e1", actividadEluida: 740 })];
    ANULACIONES = [{ anulaId: "e1", motivo: "error de carga", sedeId: "central" }];
    render(<TabElucion catalogo={CATALOGO} usuario={USUARIO} esAdmin={false} onToast={vi.fn()} />);
    const { descargarArchivo } = await import("../../helpers/descargarArchivo.js");
    await user.click(await screen.findByRole("button", { name: "↓ CSV" }));
    const { columnasHeader, columnasFila } = columnas(descargarArchivo.mock.calls[0][0]);
    expect(porHeader(columnasHeader, columnasFila, "Estado")).toBe("Anulada");
    expect(porHeader(columnasHeader, columnasFila, "Motivo de anulación")).toBe("error de carga");
    expect(porHeader(columnasHeader, columnasFila, "Actividad eluida (vigente)")).toBe("");
  });

  test("export por rango: una anulación POSTERIOR al rango sigue marcando 'Anulada'", async () => {
    const user = userEvent.setup();
    const mod = await import("../../services/firestore/actas.js");
    const actaVieja = actaElucion({ id: "e-vieja", actividadEluida: 500, fecha: { toDate: () => new Date("2026-10-01T10:00:00") } });
    mod.actasPorRango.mockResolvedValue([actaVieja]);
    ANULACIONES = [{ anulaId: "e-vieja", motivo: "corrección posterior", sedeId: "central" }];
    render(<TabElucion catalogo={CATALOGO} usuario={USUARIO} esAdmin={false} onToast={vi.fn()} />);

    await user.click(await screen.findByRole("button", { name: "Ver todos" }));
    await user.type(labelInput("Desde"), "2026-10-01");
    await user.type(labelInput("Hasta"), "2026-10-01");
    await user.click(screen.getByRole("button", { name: "Buscar" }));

    const { descargarArchivo } = await import("../../helpers/descargarArchivo.js");
    await user.click(await screen.findByRole("button", { name: "↓ Descargar CSV" }));
    const { columnasHeader, columnasFila } = columnas(descargarArchivo.mock.calls[0][0]);
    expect(porHeader(columnasHeader, columnasFila, "Estado")).toBe("Anulada");
  });

  test("botón de CSV deshabilitado con '(verificando...)' antes del primer snapshot de anulaciones", async () => {
    ENTREGAR_ANULACIONES = false;
    ACTAS = [actaElucion()];
    render(<TabElucion catalogo={CATALOGO} usuario={USUARIO} esAdmin={false} onToast={vi.fn()} />);
    const boton = await screen.findByRole("button", { name: "↓ CSV (verificando...)" });
    expect(boton.disabled).toBe(true);
  });

  test("botón de CSV con '(error)' y deshabilitado si el listener de anulaciones falla", async () => {
    FALLAR_ANULACIONES = true;
    ACTAS = [actaElucion()];
    render(<TabElucion catalogo={CATALOGO} usuario={USUARIO} esAdmin={false} onToast={vi.fn()} />);
    const boton = await screen.findByRole("button", { name: "↓ CSV (error)" });
    expect(boton.disabled).toBe(true);
  });

  test("cambiar de sede resetea anulacionesCargadas -- la sede nueva vuelve a 'verificando', no hereda la anterior", async () => {
    const CATALOGO_2 = { sedes: { central: { nombre: "FUESMEN Central", short: "Central", eluye: true }, italiano: { nombre: "Hospital Italiano", short: "Italiano", eluye: true } } };
    ACTAS = [actaElucion({ id: "e1", sedeId: "central" }), actaElucion({ id: "e2", sedeId: "italiano", sedeNombre: "Hospital Italiano" })];
    const { rerender } = render(<TabElucion catalogo={CATALOGO_2} usuario={USUARIO} esAdmin={false} onToast={vi.fn()} />);
    expect(await screen.findByRole("button", { name: "↓ CSV" })).toBeTruthy(); // ya cargado para "central"

    ENTREGAR_ANULACIONES = false; // la sede nueva todavía no entregó su propio snapshot
    rerender(<TabElucion catalogo={CATALOGO_2} usuario={{ ...USUARIO, sede: "italiano" }} esAdmin={false} onToast={vi.fn()} />);

    expect(await screen.findByRole("button", { name: "↓ CSV (verificando...)" })).toBeTruthy();
  });
});

// Botón atrás de Android (18/12, Commit 4b -- ver useAtrasCierraNivel.js):
// "Nueva elución" como nivel propio (no envuelto en <Modal>). Mismo
// esquema de pruebas que VialDetalle.test.jsx -- reset de la pila + 1
// pushState real antes de cada test, drenaje acotado de popstates
// pendientes después. Scopeado a ESTE describe.
describe("TabElucion -- botón atrás: 'Nueva elución' como nivel", () => {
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

  test("abrir el formulario y un atrás lo cierra, igual que la X/Cancelar visibles", async () => {
    const user = userEvent.setup();
    render(<TabElucion catalogo={CATALOGO} usuario={USUARIO} esAdmin={false} onToast={vi.fn()} />);
    await abrirFormYTiparLote(user);
    await screen.findByText("Nueva elución");

    const esperar = esperarPopstates(1);
    history.back();
    await esperar;

    expect(screen.queryByText("Nueva elución")).toBeNull();
  });

  test("con guardando=true (addActaElucion en vuelo) un atrás no cierra el formulario", async () => {
    // MARCADOR_EXISTE queda en su default (false, ver afterEach global) --
    // marcadorExiste=false siempre pide los 4 datos del generador (ver
    // calcularPedirDatos), sin depender de que ACTAS tenga un vigente con
    // datos ya cargado. Es el camino más simple a "Guardar elución"
    // habilitado, no hace falta MARCADOR_EXISTE=true acá.
    let resolverGuardar;
    const mod = await import("../../services/firestore/actas.js");
    vi.spyOn(mod, "addActaElucion").mockImplementation(() => new Promise((r) => { resolverGuardar = r; }));

    const user = userEvent.setup();
    render(<TabElucion catalogo={CATALOGO} usuario={USUARIO} esAdmin={false} onToast={vi.fn()} />);
    await abrirFormYTiparLote(user);
    await screen.findByText(LABEL_MO99, { selector: "label" });
    fireEvent.change(labelInput(LABEL_MO99), { target: { value: "1850" } });
    fireEvent.change(labelInput("Fecha de calibración"), { target: { value: "2026-11-01" } });
    fireEvent.change(labelInput("Fecha de vencimiento"), { target: { value: "2026-11-08" } });
    fireEvent.change(labelInput("Número de generador"), { target: { value: "240017992" } });
    fireEvent.change(labelInput("Actividad de Tc-99m eluida (mCi)"), { target: { value: "740" } });
    fireEvent.change(labelInput("Volumen (ml)"), { target: { value: "10" } });
    await waitFor(() => expect(screen.getByRole("button", { name: "Guardar elución" }).disabled).toBe(false));

    await user.click(screen.getByRole("button", { name: "Guardar elución" }));
    await screen.findByText("Guardando...");
    expect(screen.getByRole("button", { name: "Cancelar" }).disabled).toBe(true); // guardando=true

    const esperar = esperarPopstates(2); // atrás real + go(1) de restauración
    history.back();
    await esperar;

    // Sigue abierto, con el guardado todavía en vuelo.
    expect(screen.getByText("Guardando...")).toBeTruthy();

    await act(async () => { resolverGuardar(); await Promise.resolve(); });
  });
});
