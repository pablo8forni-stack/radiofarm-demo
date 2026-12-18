// Regresión del bug real encontrado con evidencia de staging (PC: el "0" de
// Peso terminó en Nombre; celular: terminó en DNI): 4 bloques condicionales
// SIN key, antes de los inputs de Nombre/DNI/Peso/Talla, hacían que React
// reconciliara por POSICIÓN. Cuando fichaEstado pasaba de "verificando" a
// {tipo:"ok"} (async, tras el blur de Ficha) y el bloque "Verificando..."
// desaparecía del árbol, la posición de Nombre/DNI/Peso/Talla en el array de
// hijos se corría -- sin key propia, la key IMPLÍCITA de cada uno (su índice
// en el array) cambiaba, y React podía reutilizar el nodo DOM de un campo
// para representar OTRO. El nodo seguía enfocado en el navegador (React no
// mueve el foco al actualizar props), así que una tecla que llegaba justo
// en ese instante quedaba atribuida al campo equivocado.
//
// En vez de intentar cronometrar un keystroke real contra la promesa (fresco
// en Node/jsdom, poco confiable -- ver intento anterior descartado), este
// test verifica la causa raíz directamente: la IDENTIDAD del nodo DOM de
// cada campo antes y después de que fichaEstado cambie. Si algún campo
// termina con un nodo DOM distinto al que tenía (o el nodo que sigue
// enfocado ya no es el de Peso), React lo reconcilió por posición en vez de
// por identidad -- exactamente la causa del bug real. Esto es 100%
// determinístico: no depende de timing de red ni de la velocidad de tipeo.
import { describe, test, expect, vi, afterEach, beforeEach } from "vitest";
import { cleanup, render, screen, act, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TabPacientes } from "./TabPacientes.jsx";
import { __popstatesPendientesParaTests, __resetParaTests } from "../../hooks/useAtrasCierraNivel.js";

// Mock mínimo -- el QRScanner real necesita cámara/BarcodeDetector, nada de
// eso existe en jsdom. Un botón que invoca onResult con el raw que el test
// necesite alcanza. Default "x" (QR inválido, 1 solo campo): los tests
// viejos de este archivo no abren mostrarQR salvo el de más abajo, que
// depende justamente de que sea inválido -- no se le cambia el default.
// setMockQRRaw (Paso 2, 21/11) permite a los tests nuevos mandar un QR de 6
// campos con un estudio puntual; vi.hoisted porque vi.mock está hoisteado al
// principio del archivo, así que la variable tiene que existir antes.
const { getMockQRRaw, setMockQRRaw } = vi.hoisted(() => {
  let raw = "x";
  return { getMockQRRaw: () => raw, setMockQRRaw: (r) => { raw = r; } };
});
vi.mock("../../components/scanner/QRScanner.jsx", () => ({
  QRScanner: ({ onResult }) => <button onClick={() => onResult(getMockQRRaw())}>MOCK escanear (QR inválido)</button>,
}));

// descargarArchivo real usa Blob/URL.createObjectURL/<a>.click() -- mockeado
// para poder leer el contenido CSV armado (el string tab-delimited) sin
// depender de esos APIs en jsdom.
vi.mock("../../helpers/descargarArchivo.js", () => ({ descargarArchivo: vi.fn() }));

// Stock madre/hijo (29/11, Etapa 3b-2b) -- bandera mockeada, mismo patrón
// que TabStockViales.test.jsx/VialDetalle.test.jsx: false por defecto, así
// todos los tests viejos de este archivo (que no la mencionan) siguen
// viendo el rótulo/comportamiento de siempre sin tocarlos.
let FLAG_MADRE_HIJO = false;
vi.mock("../../helpers/flags.js", () => ({
  vialMadreHijoHabilitada: () => FLAG_MADRE_HIJO,
}));

afterEach(cleanup);
afterEach(() => setMockQRRaw("x"));
afterEach(() => { FLAG_MADRE_HIJO = false; });

function crearDiferida() {
  let resolver;
  const promesa = new Promise((r) => { resolver = r; });
  return { promesa, resolver };
}

// listenX(callback, ...) -- llama el callback con `datos` (por defecto
// vacío) de una y devuelve un unsubscribe no-op, mismo shape que los
// listeners reales de Firestore.
function listenerCon(cb, datos = []) {
  cb(datos);
  return () => {};
}

let resolverFichaIntentoDeferido;
// Datos del listado de Libro 2 para los tests de renderizado -- se
// reasigna en cada test antes de montar el componente (ver
// listenActas más abajo, que sólo la usa para tipo "paciente").
let actasParaListado = [];
// Por tipo de I-131 (ablativaI131/dosisI131/etc., ver TabPacientes.jsx) --
// {} por defecto (listenActas devuelve [] para cualquier tipo no listado
// acá), cada test que necesite datos de un tipo puntual (ver
// avisoI131Previo) la reasigna antes de montar.
let actasI131PorTipo = {};
let anulacionesParaTest = [];
// Marcaciones de Libro 1 "de hoy" para el selector de Lote de Tc-99m (Libro
// 2) -- [] por defecto (ningún lote marcado), cada test de "Ver todos los
// lotes en stock"/"No requiere marcación" la reasigna antes de montar.
let marcacionesHoyParaTest = [];
// A diferencia de los otros listeners de este mock (una sola llamada,
// "foto" fija), este guarda el callback para poder simular un cambio EN
// VIVO (como el listener real de Firestore) -- necesario para probar que
// la restauración al destildar la excepción se omite si el lote dejó de
// figurar como marcado MIENTRAS la excepción estaba activa.
let marcacionesHoyCallbacks = [];
function dispararMarcacionesHoy(datos) {
  marcacionesHoyParaTest = datos;
  marcacionesHoyCallbacks.forEach((cb) => cb(datos));
}
// Mismo motivo que marcacionesHoyCallbacks de arriba, generalizado por tipo
// -- necesario para probar que la restauración de "cápsula sellada" se
// omite si la extracción se vincula a OTRA dosis mientras la excepción
// está activa (extraccionesYaVinculadasIds depende de ablativaI131/
// dosisI131/dosisBarridoI131, todos alimentados por listenActas).
let actasI131Callbacks = {};
function dispararActasI131(tipo, datos) {
  actasI131PorTipo[tipo] = datos;
  (actasI131Callbacks[tipo] || []).forEach((cb) => cb(datos));
}

vi.mock("../../services/firestore/actas.js", () => ({
  listenActas: (tipo, cb) => {
    if (tipo === "paciente") return listenerCon(cb, actasParaListado);
    (actasI131Callbacks[tipo] ||= []).push(cb);
    cb(actasI131PorTipo[tipo] || []);
    return () => { actasI131Callbacks[tipo] = (actasI131Callbacks[tipo] || []).filter((c) => c !== cb); };
  },
  // listenActasSinLimite (Etapa B2, 29/11) -- mismo mock que listenActas
  // de arriba: estos tests prueban la MECÁNICA de vinculación con
  // fixtures chicas, nunca el límite de cantidad en sí (eso está cubierto
  // aparte, scripts/testing/*.mjs). Comparte actasI131PorTipo/Callbacks.
  listenActasSinLimite: (tipo, cb) => {
    (actasI131Callbacks[tipo] ||= []).push(cb);
    cb(actasI131PorTipo[tipo] || []);
    return () => { actasI131Callbacks[tipo] = (actasI131Callbacks[tipo] || []).filter((c) => c !== cb); };
  },
  // Ajuste D (9/11, decaído I-131): mismo mock que listenActas de arriba --
  // ignora `desde` a propósito (los tests de este archivo prueban la
  // MECÁNICA de vinculación/decaimiento con fixtures chicas, no la ventana
  // de tiempo en sí -- eso está cubierto en scripts/testing/*.mjs contra el
  // emulador real y en decaimientoI131.test.js). Comparte actasI131PorTipo/
  // actasI131Callbacks con listenActas -- un mismo tipo (ej. i131_ablativa)
  // puede estar escuchado por las dos funciones a la vez, ambas ven el
  // mismo fixture.
  listenActasDesdeFecha: (tipo, cb) => {
    (actasI131Callbacks[tipo] ||= []).push(cb);
    cb(actasI131PorTipo[tipo] || []);
    return () => { actasI131Callbacks[tipo] = (actasI131Callbacks[tipo] || []).filter((c) => c !== cb); };
  },
  listenAnulacionesActas: (cb) => listenerCon(cb, anulacionesParaTest),
  listenActasMarcacionHoy: (_sedeId, cb) => {
    marcacionesHoyCallbacks.push(cb);
    cb(marcacionesHoyParaTest);
    return () => { marcacionesHoyCallbacks = marcacionesHoyCallbacks.filter((c) => c !== cb); };
  },
  obtenerUltimaFicha: vi.fn(async () => null),
  // El eje de la prueba: NO resuelve hasta que el test llame a .resolver()
  // -- deja fichaEstado en "verificando" el tiempo que el test necesite.
  resolverFichaIntento: vi.fn(() => {
    const d = crearDiferida();
    resolverFichaIntentoDeferido = d;
    return d.promesa;
  }),
  fechaFichaSiguiente: vi.fn(async () => null),
  actasMarcacionPorFecha: vi.fn(async () => []),
  addActaPaciente: vi.fn(async () => {}),
  actasPorRango: vi.fn(async () => []),
  anularActaTransaction: vi.fn(async () => {}),
  addActaI131Ablativa: vi.fn(async () => {}),
  addActaI131Dosis: vi.fn(async () => {}),
  addActaI131Barrido: vi.fn(async () => {}),
  addActaI131DosisBarrido: vi.fn(async () => {}),
  addActaI131Captacion: vi.fn(async () => {}),
  addActaI131Centellograma: vi.fn(async () => {}),
  addActaI131CaptacionCentellograma: vi.fn(async () => {}),
  crearActaI131DiagnosticoConExtraccion: vi.fn(async () => "acta-diagnostico-nueva-id"),
  crearDosisConUsoCapsula: vi.fn(async () => ({ dosisId: "dosis-nueva-id", usoId: "uso-nueva-id" })),
}));

// estadoPorLoteDosisUnica/disponiblesDesdeEstadoPorLote: versión mínima y
// PERMISIVA para este archivo (ignora sin-vencimiento/vencido/no-verificable
// a propósito -- eso ya está cubierto a fondo en scripts/testing/
// transacciones.test.mjs contra el emulador real, y en
// src/hooks/useLotesDisponibles.test.js) -- acá sólo hace falta que un lote
// no anulado quede "disponible" sin reventar ni pegarle a Firestore de
// verdad (la real hace getDoc contra `db`, que no existe en este entorno de
// test). Los tests que necesitan un estado puntual (no-verificable,
// cargando que nunca resuelve, etc.) lo overridean con vi.spyOn, mismo
// patrón que ya usa este archivo para listenMibgLotes/administrarXTransaction.
vi.mock("../../services/firestore/mibgLotes.js", () => ({
  listenMibgLotes: (cb) => listenerCon(cb),
  administrarMibgTransaction: vi.fn(async () => {}),
  administrarLutecioTransaction: vi.fn(async () => {}),
  estadoPorLoteDosisUnica: async (lotes, { anulaciones }) =>
    new Map(lotes.map((l) => [l.id, anulaciones.has(l.id) ? { estado: "anulado", uso: null, error: null } : { estado: "disponible", uso: null, error: null }])),
  disponiblesDesdeEstadoPorLote: (lotes, estadoPorLoteId) =>
    lotes.filter((l) => estadoPorLoteId.get(l.id)?.estado === "disponible"),
}));

const catalogo = {
  farms: [{ id: "mibi", nombre: "MIBI (Sestamibi)", viales_x_kit: null }],
  sedes: { central: { nombre: "FUESMEN Central", short: "Central", activo: true, principal: true, eliminada: false, farmIds: ["mibi"], puntosReorden: {} } },
  stock: { central: { mibi: [] } },
  proveedores: [],
  // Centellograma con DTPA (y no "Renograma con DTPA", caso real que manda
  // el generador externo de QR): ver tests de mapeo de estudio al catálogo
  // (Paso 2, 21/11) en handleQRResult.
  estudios: [{ id: "ecografia", nombre: "Ecografía" }, { id: "centellograma-dtpa", nombre: "Centellograma con DTPA" }],
  // lu177/i131 -- sin esto, isotoposCasoDistinto queda vacío y el link
  // "¿Es un caso distinto a Tc-99m?" no aparece (mismo bug real diagnosticado
  // en staging por un catálogo de radioisotopos vacío, no una regresión de
  // código -- ver TIPOS_I131/isotoposCasoDistinto en TabPacientes.jsx).
  radioisotopos: [{ id: "tc99m", nombre: "Tc-99m" }, { id: "lu177", nombre: "Lutecio-177" }, { id: "i131", nombre: "I-131" }],
};
const usuario = { nombre: "Técnica Test", email: "tecnica@test.local", sede: "central", accesoTerapiaI131: false };
// Dosis de barrido corporal (como los otros 3 diagnósticos "reales") exige
// accesoTerapiaI131 -- con el usuario de arriba (sin acceso) la opción
// queda disabled en el <Sel>, sin poder seleccionarla.
const usuarioConAccesoI131 = { ...usuario, accesoTerapiaI131: true };

function labelInput(label) {
  return screen.getByText(label, { selector: "label" }).nextElementSibling;
}

async function llegarAFormularioConFichaVerificando(user) {
  render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} nav={null} />);
  await user.click(await screen.findByText("+ Manual"));
  const fichaInput = labelInput("N° de Ficha");
  await user.type(fichaInput, "999999");
  fichaInput.blur();
  // fichaEstado ya es "verificando" acá (síncrono) -- resolverFichaIntento
  // sigue en vuelo (la promesa deferida todavía no se resolvió).
  await screen.findByText("Verificando N° de Ficha...");
}

describe("TabPacientes -- reconciliación de campos Ficha/Nombre/DNI/Peso/Talla", () => {
  test("cada campo conserva su PROPIO nodo DOM cuando fichaEstado pasa de 'verificando' a {tipo:'ok'} (no se reconcilia por posición)", async () => {
    const user = userEvent.setup();
    await llegarAFormularioConFichaVerificando(user);

    const nombreAntes = labelInput("Apellido y nombre");
    const dniAntes = labelInput("DNI");
    const pesoAntes = labelInput("Peso (kg)");
    const tallaAntes = labelInput("Talla (cm)");

    // Resuelve la consulta -- dispara el re-render que en el bug original
    // hacía desaparecer el bloque "Verificando..." y corría la posición de
    // Nombre/DNI/Peso/Talla en el array de hijos.
    await act(async () => {
      resolverFichaIntentoDeferido.resolver({ intento: "1" });
      await resolverFichaIntentoDeferido.promesa;
    });
    expect(screen.queryByText("Verificando N° de Ficha...")).toBeNull();

    // Mismo nodo DOM físico para cada campo, antes y después -- si React
    // reconcilió por posición en vez de por key, alguno de estos hubiera
    // terminado apuntando al nodo que ANTES pertenecía a un campo vecino.
    expect(labelInput("Apellido y nombre")).toBe(nombreAntes);
    expect(labelInput("DNI")).toBe(dniAntes);
    expect(labelInput("Peso (kg)")).toBe(pesoAntes);
    expect(labelInput("Talla (cm)")).toBe(tallaAntes);
  });

  test("una tecla que llega justo cuando fichaEstado resuelve queda atribuida al campo que el usuario realmente estaba tocando (Peso), no a otro", async () => {
    const user = userEvent.setup();
    await llegarAFormularioConFichaVerificando(user);

    await user.type(labelInput("Apellido y nombre"), "Garcia Pedro");
    await user.type(labelInput("DNI"), "28668919");

    // La técnica hace foco en Peso y empieza a tipear -- el navegador NO
    // mueve el foco sólo porque React actualice props en un re-render
    // posterior, así que este es el nodo que debería recibir la tecla que
    // "llega tarde", sin importar qué haga React internamente.
    const pesoInput = labelInput("Peso (kg)");
    pesoInput.focus();
    fireEvent.input(pesoInput, { target: { value: "4" } });
    expect(document.activeElement).toBe(pesoInput);

    // Resuelve la consulta -- el bloque "Verificando..." desaparece.
    await act(async () => {
      resolverFichaIntentoDeferido.resolver({ intento: "1" });
      await resolverFichaIntentoDeferido.promesa;
    });

    // La tecla "2" (completando "42") llega DESPUÉS de la reconciliación,
    // dirigida al nodo que sigue teniendo foco real -- exactamente lo que
    // pasa con un keystroke humano que coincide con la respuesta async.
    fireEvent.input(document.activeElement, { target: { value: document.activeElement.value + "2" } });

    expect(labelInput("Peso (kg)").value).toBe("42");
    // Paso B1: tipear DNI después mueve el foco afuera de "Apellido y
    // nombre" -- blur dispara normalizarNombrePaciente (mayúscula).
    expect(labelInput("Apellido y nombre").value).toBe("GARCIA PEDRO");
    expect(labelInput("DNI").value).toBe("28668919");
    expect(labelInput("Talla (cm)").value).toBe("");
  });
});

// Hallazgo real de Pablo (sede de trabajo del admin, 2026-11): anular un
// acta de OTRA sede (sólo visible auditándola, sedeAuditando) y precargar
// sus datos en un registro nuevo de la sede de TRABAJO mezclaría N° de
// Ficha entre sedes -- es correlativo por sede, no global. confirmarAnulacion
// ahora corta antes de precargar si acta.sedeId !== sedeId (usuario.sede).
describe("TabPacientes -- sede de trabajo del admin: anular un acta de OTRA sede no precarga el formulario", () => {
  const catalogoDosSedes = {
    ...catalogo,
    sedes: {
      ...catalogo.sedes,
      italiano: { nombre: "C. Gamma Hospital Italiano", short: "Italiano", activo: true, principal: false, eliminada: false, farmIds: ["mibi"], puntosReorden: {} },
    },
  };
  // sede (trabajo) == central, sedeAuditando == italiano -- exactamente el
  // caso real: el admin sólo puede haber visto esta acta auditando italiano.
  const usuarioAdmin = { nombre: "Admin Test", email: "admin@test.local", sede: "central", sedeAuditando: "italiano" };
  // Control positivo: audita SU PROPIA sede -- el listado (filtrado por
  // sedeEfectiva, ver TabPacientes.jsx) sólo muestra acta de central acá.
  const usuarioAdminPropiaSede = { ...usuarioAdmin, sedeAuditando: "central" };

  afterEach(() => { actasParaListado = []; });

  test("acta de otra sede: Anular NO abre el formulario precargado, avisa con toast", async () => {
    actasParaListado = [{
      id: "acta-italiano", tipo: "paciente", sedeId: "italiano", sedeNombre: "C. Gamma Hospital Italiano",
      pacienteFicha: "555", pacienteNombre: "Paciente Italiano", pacienteDni: "9988",
      fecha: new Date().toISOString(), isotopoId: "tc99m", farmId: "mibi", lote: "LOTE-IT", mciAdministrados: 10,
    }];
    const onToast = vi.fn();
    const user = userEvent.setup();
    render(<TabPacientes catalogo={catalogoDosSedes} usuario={usuarioAdmin} esAdmin onToast={onToast} nav={null} />);

    const botonesAnular = await screen.findAllByRole("button", { name: "Anular" });
    await user.click(botonesAnular[0]);
    await user.type(labelInput("Motivo de la anulación (obligatorio)"), "Test");
    // Paso T (19/11): "Error de carga" -- el guard de sede (abajo) se prueba
    // independientemente del tipo elegido, pero el botón ahora exige elegir
    // uno (acta.pacienteFicha está presente) antes de poder confirmar.
    await user.click(screen.getByRole("button", { name: "Error de carga (mismo paciente)" }));
    await user.click(screen.getByRole("button", { name: "Confirmar anulación" }));

    // No se abre "Nuevo registro de paciente" con los datos precargados --
    // el formulario queda cerrado (confirmarAnulacion corta con `return`
    // antes de setMostrarForm(true)).
    expect(screen.queryByText("Nuevo registro de paciente")).toBeNull();
    expect(onToast).toHaveBeenCalledWith(expect.stringContaining("C. Gamma Hospital Italiano"), "info", 10000);
  });

  test("control positivo: acta de la PROPIA sede sí precarga el formulario", async () => {
    actasParaListado = [{
      id: "acta-central", tipo: "paciente", sedeId: "central", sedeNombre: "FUESMEN Central",
      pacienteFicha: "777", pacienteNombre: "Paciente Central", pacienteDni: "1122",
      fecha: new Date().toISOString(), isotopoId: "tc99m", farmId: "mibi", lote: "LOTE-C", mciAdministrados: 5,
    }];
    const onToast = vi.fn();
    const user = userEvent.setup();
    render(<TabPacientes catalogo={catalogoDosSedes} usuario={usuarioAdminPropiaSede} esAdmin onToast={onToast} nav={null} />);

    const botonesAnular = await screen.findAllByRole("button", { name: "Anular" });
    await user.click(botonesAnular[0]);
    await user.type(labelInput("Motivo de la anulación (obligatorio)"), "Test");
    await user.click(screen.getByRole("button", { name: "Error de carga (mismo paciente)" }));
    await user.click(screen.getByRole("button", { name: "Confirmar anulación" }));

    await screen.findByText("Nuevo registro de paciente");
    expect(labelInput("N° de Ficha").value).toBe("777");
    expect(labelInput("Apellido y nombre").value).toBe("Paciente Central");
  });
});

// Regresión del bug real (confirmado con datos reales de Firestore --
// el documento guardado queda limpio, es puramente de renderizado): en
// filaPaciente (tabla de escritorio) y tarjetaPaciente (tarjeta mobile),
// `(a.peso || a.talla) && ...` y los `{a.peso && ...}`/`{a.talla && ...}`
// internos usaban la truthiness cruda del número. peso=0/talla=0 son datos
// REALES (el paciente fue pesado y midió 0, o no se cargó -- de cualquier
// forma es el valor guardado), pero en JS `0 && x` da `0` (no `false`), y
// React SÍ renderiza un `0` suelto como texto -- quedaba pegado sin espacio
// al nombre (tabla) o al DNI (tarjeta), justo donde no hay otro separador
// en el JSX. El fix compara explícitamente `!= null` en vez de la
// truthiness del número.
describe("TabPacientes -- listado de Libro 2, peso/talla=0 no debe dejar un '0' suelto pegado a Nombre/DNI", () => {
  // Reloj fijo en vez de la hora real: con la hora real, cuando el test corre
  // entre 00:00 y 09:59, tarjetaPaciente (mobile) pega el nombre directo a la
  // hora ("Perez Carlos00:05...") sin separador -- "Carlos0" seguido de un
  // dígito y ":" (hora tipo HH:MM) es ese caso, no el bug de peso/talla=0, y
  // los regex de abajo ya lo excluyen. 00:05 es justamente la hora que antes
  // rompía el test; queda fijada para que actúe como guarda de regresión.
  beforeEach(() => {
    // Sólo Date, no los timers reales (setTimeout/setInterval) -- si no,
    // findAllByText/waitFor (que usan setTimeout por dentro) se cuelgan.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 9, 7, 0, 5, 0));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function actaDePrueba(overrides) {
    return {
      id: "acta-test", tipo: "paciente", sedeId: "central", pacienteFicha: "1",
      pacienteNombre: "Perez Carlos", pacienteDni: "28668919",
      fecha: new Date(), estudio: "Ecografía", farmNombre: "MIBI", usuarioNombre: "Técnica Test",
      ...overrides,
    };
  }

  async function renderConActa(acta) {
    actasParaListado = [acta];
    const utils = render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} nav={null} />);
    // Desktop (tabla) y mobile (tarjeta) se renderizan los dos en simultáneo
    // en jsdom (el hidden/md:hidden es CSS, jsdom no aplica layout) --
    // "Perez Carlos" aparece dos veces, por eso findAllByText en vez de
    // findByText (que tira si hay más de un match).
    await screen.findAllByText("Perez Carlos");
    return utils;
  }

  // "Carlos0" seguido de "kg" es el dato real (0kg), correctamente envuelto
  // en su propio <div> -- en un navegador real queda en su renglón aparte
  // (el <div> es block-level), container.textContent sólo no lo separa con
  // un salto de línea porque no interpreta layout. "Carlos0" NO seguido de
  // "kg" es el bug real: un 0 suelto, sin unidad, colgado directo del
  // nombre porque el <div> contenedor ni siquiera llegó a existir.
  test("peso=0 y talla=0 juntos: no queda ningún '0' pegado al nombre, y '0kg · 0cm' se muestra como dato real", async () => {
    const { container } = await renderConActa(actaDePrueba({ peso: 0, talla: 0 }));
    expect(container.textContent).not.toMatch(/Carlos0(?!kg)(?!\d:)/);
    expect(container.textContent).toContain("0kg · 0cm");
  });

  test("peso=0 con talla real (176): no queda un '0' suelto antes de ' · 176cm'", async () => {
    const { container } = await renderConActa(actaDePrueba({ peso: 0, talla: 176 }));
    expect(container.textContent).not.toMatch(/Carlos0(?!kg)(?!\d:)/);
    expect(container.textContent).not.toMatch(/[^0-9]0 · 176cm/); // "0" suelto (sin "kg") antes del separador
    expect(container.textContent).toContain("0kg · 176cm");
  });

  test("peso real (78) con talla=0: no queda un '0' suelto pegado después de '78kg'", async () => {
    const { container } = await renderConActa(actaDePrueba({ peso: 78, talla: 0 }));
    expect(container.textContent).not.toMatch(/Carlos0(?!\d:)/);
    expect(container.textContent).not.toMatch(/78kg0/);
    expect(container.textContent).toContain("78kg · 0cm");
  });
});

// Dosis de barrido corporal: 7° tipo diagnóstico -- mismos campos que
// Captación/Centellograma/Captación y Centellograma (µCi), pero SIN el
// picker "Dosis relacionada" (nunca hay una dosis previa que vincular, ver
// sinVinculoDosis en TIPOS_I131). Regresión: confirma que partir el bloque
// categoria==="diagnostico" en dos no le rompió el picker a los otros 3.
describe("TabPacientes -- Gestión I-131, Dosis de barrido corporal no muestra 'Dosis relacionada'", () => {
  async function abrirYElegirIsotopoI131(user) {
    render(<TabPacientes catalogo={catalogo} usuario={usuarioConAccesoI131} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await user.click(await screen.findByText("+ Manual"));
    await user.click(screen.getByText("¿Es un caso distinto a Tc-99m?"));
    await user.selectOptions(labelInput("Isótopo"), "i131");
  }

  test("Dosis de barrido corporal: sin 'Dosis relacionada', con Actividad administrada en mCi (no µCi -- bug real corregido)", async () => {
    const user = userEvent.setup();
    await abrirYElegirIsotopoI131(user);
    await user.selectOptions(labelInput("Tipo de registro"), "dosis_barrido");

    expect(screen.getByText("Actividad administrada (mCi)")).toBeTruthy();
    expect(screen.queryByText("Actividad administrada (µCi)")).toBeNull();
    expect(screen.queryByText("Dosis relacionada (opcional)")).toBeNull();
  });

  test("control positivo -- Captación SÍ sigue mostrando 'Dosis relacionada' (no se rompió con el split)", async () => {
    const user = userEvent.setup();
    await abrirYElegirIsotopoI131(user);
    await user.selectOptions(labelInput("Tipo de registro"), "captacion");

    expect(screen.getByText("Actividad administrada (µCi)")).toBeTruthy();
    expect(screen.getByText("Dosis relacionada (opcional)")).toBeTruthy();
  });
});

// Vínculo lote-paciente (extraccionId/sinExtraccionVial): XOR obligatorio
// para Dosis ablativa/Dosis terapéutica/Dosis de barrido corporal -- nunca
// los dos juntos, nunca ninguno (ver firestore.rules#vinculoExtraccionI131Valido).
// Captación/Centellograma/Captación y Centellograma quedan FUERA de este
// vínculo (ya tienen el suyo propio, dosisActaId).
describe("TabPacientes -- Gestión I-131, vínculo a Extracción (Dosis ablativa/terapéutica/barrido corporal)", () => {
  async function abrirYElegirIsotopoI131(user) {
    render(<TabPacientes catalogo={catalogo} usuario={usuarioConAccesoI131} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await user.click(await screen.findByText("+ Manual"));
    await user.click(screen.getByText("¿Es un caso distinto a Tc-99m?"));
    await user.selectOptions(labelInput("Isótopo"), "i131");
  }

  test("Dosis de barrido corporal muestra 'Extracción relacionada' + 'cápsula sellada'", async () => {
    const user = userEvent.setup();
    await abrirYElegirIsotopoI131(user);
    await user.selectOptions(labelInput("Tipo de registro"), "dosis_barrido");

    expect(screen.getByText("Extracción relacionada")).toBeTruthy();
    expect(screen.getByText("Es una cápsula sellada (sin extracción de vial)")).toBeTruthy();
  });

  test("control positivo -- Captación NO muestra el vínculo a Extracción (ya tiene el suyo propio, dosisActaId)", async () => {
    const user = userEvent.setup();
    await abrirYElegirIsotopoI131(user);
    await user.selectOptions(labelInput("Tipo de registro"), "captacion");

    expect(screen.queryByText("Extracción relacionada")).toBeNull();
    expect(screen.queryByText("Es una cápsula sellada (sin extracción de vial)")).toBeNull();
  });

  test("tildar 'cápsula sellada' limpia y deshabilita el Sel de Extracción relacionada", async () => {
    const user = userEvent.setup();
    await abrirYElegirIsotopoI131(user);
    await user.selectOptions(labelInput("Tipo de registro"), "dosis_barrido");

    const checkbox = screen.getByText("Es una cápsula sellada (sin extracción de vial)").previousElementSibling;
    await user.click(checkbox);

    expect(labelInput("Extracción relacionada").value).toBe("");
    expect(labelInput("Extracción relacionada").disabled).toBe(true);
  });
});

// Ajuste D (9/11, plan "decaído" de I-131): "Extracción relacionada" ya NO
// sólo excluye vinculadas -- también excluye decaídas, por la actividad
// PROPIA de la extracción (nunca por el estado del vial de origen, que acá
// ni se calcula). La mecánica de "ya vinculada" acotada por tiempo (en vez
// de los 3 listeners limitados a 150) está probada contra el emulador real
// en scripts/testing/transacciones.test.mjs -- acá sólo la DECISIÓN de
// qué se oculta y por qué.
describe("TabPacientes -- 'Extracción relacionada' también oculta las decaídas (ajuste D)", () => {
  async function abrirPickerExtraccion(user) {
    render(<TabPacientes catalogo={catalogo} usuario={usuarioConAccesoI131} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await user.click(await screen.findByText("+ Manual"));
    await user.click(screen.getByText("¿Es un caso distinto a Tc-99m?"));
    await user.selectOptions(labelInput("Isótopo"), "i131");
    await user.selectOptions(labelInput("Tipo de registro"), "dosis_barrido");
  }

  beforeEach(() => { actasI131PorTipo.i131_vial = []; });
  afterEach(() => { actasI131PorTipo = {}; actasI131Callbacks = {}; anulacionesParaTest = []; });

  test("decaída (actividad medida chica, hace muchos días) -- no aparece, aunque nunca fue vinculada", async () => {
    actasI131PorTipo.i131_extraccion = [{
      id: "ex-decaida", tipo: "i131_extraccion", fecha: new Date(Date.now() - 100 * 24 * 60 * 60 * 1000),
      actividadMedida: 2, actividadCalculada: 2, viales: [],
    }];
    const user = userEvent.setup();
    await abrirPickerExtraccion(user);

    expect(screen.queryByRole("option", { name: /mCi medido/ })).toBeNull();
  });

  test("reciente, con actividad alta -- SÍ aparece", async () => {
    actasI131PorTipo.i131_extraccion = [{
      id: "ex-vigente", tipo: "i131_extraccion", fecha: new Date(),
      actividadMedida: 50, actividadCalculada: 50, viales: [],
    }];
    const user = userEvent.setup();
    await abrirPickerExtraccion(user);

    expect(screen.getByRole("option", { name: /mCi medido/ })).toBeTruthy();
  });

  // Fail-open explícito (pedido de Pablo): sin actividadMedida NI
  // actividadCalculada (dato viejo/malformado), nunca se oculta por error.
  test("sin actividadMedida ni actividadCalculada -- NO se oculta (falla abierto)", async () => {
    actasI131PorTipo.i131_extraccion = [{
      id: "ex-sin-dato", tipo: "i131_extraccion", fecha: new Date(Date.now() - 300 * 24 * 60 * 60 * 1000), viales: [],
    }];
    const user = userEvent.setup();
    await abrirPickerExtraccion(user);

    expect(screen.getByRole("option", { name: /0\.00 mCi medido/ })).toBeTruthy();
  });

  // No es un vial decaído lo que oculta la extracción -- es la actividad
  // PROPIA de la extracción. Esta pantalla ni siquiera calcula el
  // decaimiento del vial de origen -- este test deja constancia de que el
  // criterio correcto (actividad propia) es el único que puede aplicar.
  test("extracción reciente con actividad alta -- se muestra sin importar cuán viejo sea el vial de origen", async () => {
    // actividadCalibrada real (1000 mCi) a propósito -- sin esto, un vial
    // "decaído por fórmula" mal implementado (si alguna vez alguien
    // filtrara por el vial en vez de por la extracción) no se notaría:
    // decaidoPorTeorica(actividadCalibrada=undefined) da NaN, nunca
    // "decaído", y este test no probaría nada real.
    actasI131PorTipo.i131_vial = [{ id: "vial-viejo", sedeId: "central", lote: "I131-VIAL-VIEJO", fechaCalibracion: new Date(Date.now() - 200 * 24 * 60 * 60 * 1000), actividadCalibrada: 1000, volumenInicial: 10 }];
    actasI131PorTipo.i131_extraccion = [{
      id: "ex-de-vial-viejo", tipo: "i131_extraccion", fecha: new Date(),
      actividadMedida: 80, actividadCalculada: 80, viales: [{ vialId: "vial-viejo", mlExtraidos: 1 }],
    }];
    const user = userEvent.setup();
    await abrirPickerExtraccion(user);

    expect(screen.getByText(/I131-VIAL-VIEJO/)).toBeTruthy();
  });
});

// D13 (29/11, Etapa 3b-2b): sugerir actividadAdministrada = valor OFICIAL
// de un uso de cápsula (actividadCalculada) SOLO al elegir la extracción
// (nunca reactivo) y SOLO si el campo está vacío (nunca pisa lo ya
// tipeado). El picker excluye preparaciones de stock hijo (hijoId) pero
// NO usos de cápsula (usoCapsulaDe) -- ver extraccionesDisponibles.
// Etapa B4 (29/11, AJUSTE): el picker viejo "Extracción relacionada" ya NO
// ofrece usos de cápsula -- antes (3b-2b/B3) sí los ofrecía, con su propio
// D13 (sugerir el oficial). Ese D13 queda muerto (nunca puede dispararse,
// el uso nunca llega al picker); el D13 que sigue vivo es el de "Cápsula
// de stock" (ver su propio describe, Etapa B3, más abajo).
describe("TabPacientes -- 'Extracción relacionada' excluye usos de cápsula (Etapa B4)", () => {
  async function abrirPickerI131(user) {
    render(<TabPacientes catalogo={catalogo} usuario={usuarioConAccesoI131} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await user.click(await screen.findByText("+ Manual"));
    await user.click(screen.getByText("¿Es un caso distinto a Tc-99m?"));
    await user.selectOptions(labelInput("Isótopo"), "i131");
    await user.selectOptions(labelInput("Tipo de registro"), "dosis_barrido");
  }

  beforeEach(() => {
    actasI131PorTipo.i131_vial = [];
    actasI131PorTipo.i131_extraccion = [
      { id: "uso-cap1", tipo: "i131_extraccion", fecha: new Date(), actividadMedida: 90, actividadCalculada: 91.72, usoCapsulaDe: "capsula-1", dosisActaId: "dosis-1", viales: [{ vialId: "capsula-1" }] },
      { id: "ex-normal1", tipo: "i131_extraccion", fecha: new Date(), actividadMedida: 50, actividadCalculada: 50, viales: [{ vialId: "v-normal" }] },
      { id: "prep-hijo1", tipo: "i131_extraccion", fecha: new Date(), actividadMedida: 48, actividadCalculada: 50, hijoId: "hijo-1", viales: [{ vialId: "madre-1" }] },
    ];
  });
  afterEach(() => { actasI131PorTipo = {}; actasI131Callbacks = {}; anulacionesParaTest = []; });

  test("el picker excluye preparaciones (hijoId) Y usos de cápsula (usoCapsulaDe), ofrece una extracción normal", async () => {
    const user = userEvent.setup();
    await abrirPickerI131(user);
    const valores = Array.from(labelInput("Extracción relacionada").querySelectorAll("option")).map((o) => o.value);
    expect(valores).not.toContain("uso-cap1");
    expect(valores).not.toContain("prep-hijo1");
    expect(valores).toContain("ex-normal1");
  });

  // Hallazgo real, verificado con evidencia (pedido explícito de Pablo):
  // SIN el filtro !e.usoCapsulaDe de arriba, anular la dosis que
  // referencia al uso lo saca de extraccionesYaVinculadasIds (ese Set
  // sólo excluye mientras la acta que lo referencia esté sin anular,
  // !anulaciones.has(a.id)) -- y el uso, que NUNCA se anula a sí mismo
  // sólo porque su dosis se anuló, pasaría todos los demás filtros
  // (no tiene hijoId, no está anulado él mismo) y REAPARECERÍA acá. Este
  // test prueba que, CON el filtro nuevo, sigue excluido aunque la dosis
  // que lo vinculaba ya esté anulada -- exactamente el escenario que sin
  // el fix hubiera fallado.
  test("tras anular la dosis que lo vinculaba, el uso de cápsula SIGUE excluido (no reaparece)", async () => {
    anulacionesParaTest = [{ anulaId: "dosis-1", motivo: "Corrección de prueba" }];
    const user = userEvent.setup();
    await abrirPickerI131(user);
    const valores = Array.from(labelInput("Extracción relacionada").querySelectorAll("option")).map((o) => o.value);
    expect(valores).not.toContain("uso-cap1");
  });
});

describe("TabPacientes -- rótulo de 'cápsula sellada' según la bandera madre/hijo (Etapa 3b-2b)", () => {
  async function abrirPickerI131(user) {
    render(<TabPacientes catalogo={catalogo} usuario={usuarioConAccesoI131} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await user.click(await screen.findByText("+ Manual"));
    await user.click(screen.getByText("¿Es un caso distinto a Tc-99m?"));
    await user.selectOptions(labelInput("Isótopo"), "i131");
    await user.selectOptions(labelInput("Tipo de registro"), "dosis_barrido");
  }

  test("bandera APAGADA -- rótulo de siempre", async () => {
    const user = userEvent.setup();
    await abrirPickerI131(user);
    expect(screen.getByText("Es una cápsula sellada (sin extracción de vial)")).toBeTruthy();
  });

  test("bandera PRENDIDA -- rótulo nuevo", async () => {
    FLAG_MADRE_HIJO = true;
    const user = userEvent.setup();
    await abrirPickerI131(user);
    expect(screen.getByText("Cápsula sin stock cargado (lote anterior al sistema)")).toBeTruthy();
    expect(screen.queryByText("Es una cápsula sellada (sin extracción de vial)")).toBeNull();
  });
});

// "Cápsula de stock" (Etapa B3, 29/11) -- 3ª opción XOR, detrás de
// vialMadreHijoHabilitada(), SOLO para los 3 tipos con requiereExtraccion
// (ablativa, dosis, dosis_barrido).
describe("TabPacientes -- 'Cápsula de stock' (Etapa B3)", () => {
  function capsulaVial(overrides = {}) {
    return { id: "cap-1", tipo: "i131_vial", sedeId: "central", forma: "capsula", lote: "CAPSULA-B3", actividadCalibrada: 100, fechaCalibracion: new Date(), ...overrides };
  }
  async function abrirPickerI131(user, tipo = "dosis_barrido") {
    render(<TabPacientes catalogo={catalogo} usuario={usuarioConAccesoI131} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await user.click(await screen.findByText("+ Manual"));
    await user.click(screen.getByText("¿Es un caso distinto a Tc-99m?"));
    await user.selectOptions(labelInput("Isótopo"), "i131");
    await user.selectOptions(labelInput("Tipo de registro"), tipo);
    // Commit 3 (10/12) -- subtipoBarrido ahora es obligatorio para
    // dosis_barrido; estos tests prueban el mecanismo de cápsula, no el
    // selector nuevo (que tiene su propio describe aparte) -- se elige
    // "barrido" por defecto para no romper el flujo de Guardar de cada uno.
    if (tipo === "dosis_barrido") await user.selectOptions(labelInput("Barrido corporal o SPECT-CT (obligatorio)"), "barrido");
  }
  async function elegirFechaReal(valorDatetimeLocal) {
    fireEvent.click(screen.getByText("Es una carga con fecha distinta"));
    fireEvent.change(labelInput("Fecha real de atención"), { target: { value: valorDatetimeLocal } });
  }

  beforeEach(() => { FLAG_MADRE_HIJO = true; actasI131PorTipo.i131_vial = []; actasI131PorTipo.i131_extraccion = []; });
  afterEach(() => { actasI131PorTipo = {}; actasI131Callbacks = {}; anulacionesParaTest = []; });

  test("aparece con la bandera prendida, para los 3 tipos con requiereExtraccion (ablativa/dosis/dosis_barrido)", async () => {
    const user = userEvent.setup();
    for (const tipo of ["ablativa", "dosis", "dosis_barrido"]) {
      cleanup();
      await abrirPickerI131(user, tipo);
      expect(screen.getByText("Cápsula de stock")).toBeTruthy();
    }
  });

  test("NO aparece para un tipo sin requiereExtraccion (Captación), aunque la bandera esté prendida", async () => {
    const user = userEvent.setup();
    await abrirPickerI131(user, "captacion");
    expect(screen.queryByText("Cápsula de stock")).toBeNull();
  });

  test("bandera APAGADA -- el selector no existe, idéntico a antes de esta etapa", async () => {
    FLAG_MADRE_HIJO = false;
    const user = userEvent.setup();
    await abrirPickerI131(user);
    expect(screen.queryByText("Cápsula de stock")).toBeNull();
  });

  test("lista SOLO cápsulas disponibles -- excluye usada (uso activo) y anulada", async () => {
    actasI131PorTipo.i131_vial = [
      capsulaVial({ id: "cap-disponible", lote: "DISPONIBLE" }),
      capsulaVial({ id: "cap-usada", lote: "USADA" }),
      capsulaVial({ id: "cap-anulada", lote: "ANULADA" }),
    ];
    actasI131PorTipo.i131_extraccion = [
      { id: "uso-activo", tipo: "i131_extraccion", fecha: new Date(), usoCapsulaDe: "cap-usada", actividadCalculada: 98, actividadMedida: 98, viales: [{ vialId: "cap-usada" }] },
    ];
    anulacionesParaTest = [{ anulaId: "cap-anulada", motivo: "error" }];
    const user = userEvent.setup();
    await abrirPickerI131(user);
    const valores = Array.from(labelInput("Cápsula de stock").querySelectorAll("option")).map((o) => o.value);
    expect(valores).toContain("cap-disponible");
    expect(valores).not.toContain("cap-usada");
    expect(valores).not.toContain("cap-anulada");
  });

  test("D13: al elegir, sugiere actividadAdministrada = oficial SOLO si el campo está vacío", async () => {
    actasI131PorTipo.i131_vial = [capsulaVial()]; // 0 días -- oficial == actividadCalibrada == 100
    const user = userEvent.setup();
    await abrirPickerI131(user);
    await user.selectOptions(labelInput("Cápsula de stock"), "cap-1");
    expect(labelInput("Actividad administrada (mCi)").value).toBe("100");
  });

  test("D13: con el campo YA tipeado -- NO lo pisa", async () => {
    actasI131PorTipo.i131_vial = [capsulaVial()];
    const user = userEvent.setup();
    await abrirPickerI131(user);
    await user.type(labelInput("Actividad administrada (mCi)"), "5");
    await user.selectOptions(labelInput("Cápsula de stock"), "cap-1");
    expect(labelInput("Actividad administrada (mCi)").value).toBe("5");
  });

  test("vista previa del valor oficial en las DOS unidades", async () => {
    actasI131PorTipo.i131_vial = [capsulaVial()];
    const user = userEvent.setup();
    await abrirPickerI131(user);
    await user.selectOptions(labelInput("Cápsula de stock"), "cap-1");
    expect(await screen.findByText(/100 mCi \/ 100000 µCi/)).toBeTruthy();
  });

  test("aviso NO bloqueante >15% entre oficial y administrada, con pareceErrorDeUnidad", async () => {
    actasI131PorTipo.i131_vial = [capsulaVial()]; // oficial = 100
    const user = userEvent.setup();
    await abrirPickerI131(user);
    await user.selectOptions(labelInput("Cápsula de stock"), "cap-1");
    const input = labelInput("Actividad administrada (mCi)");
    await user.clear(input);
    await user.type(input, "50"); // bien lejos del oficial (100)
    expect(await screen.findByText(/difiere del valor oficial de la cápsula en más de un 15%/)).toBeTruthy();
  });

  test("D11: etiqueta con fecha futura respecto de HOY -- bloqueado, mensaje claro, Guardar deshabilitado", async () => {
    // Etiqueta 5 días en el futuro -- fechaParaOficial (hoy, sin
    // fechaRealAtencion) queda ANTES de la etiqueta.
    actasI131PorTipo.i131_vial = [capsulaVial({ fechaCalibracion: new Date(Date.now() + 5 * 24 * 60 * 60 * 1000) })];
    const user = userEvent.setup();
    await abrirPickerI131(user);
    await user.selectOptions(labelInput("Cápsula de stock"), "cap-1");
    expect(await screen.findByText(/no puede ser anterior a la fecha de la etiqueta/)).toBeTruthy();
    expect(screen.getByText("Guardar registro").disabled).toBe(true);
  });

  test("fecha FUTURA (fechaRealAtencion) -- bloqueada SOLO porque hay una cápsula elegida", async () => {
    actasI131PorTipo.i131_vial = [capsulaVial()];
    const user = userEvent.setup();
    await abrirPickerI131(user);
    await user.selectOptions(labelInput("Cápsula de stock"), "cap-1");
    const mañana = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const iso = `${mañana.getFullYear()}-${String(mañana.getMonth() + 1).padStart(2, "0")}-${String(mañana.getDate()).padStart(2, "0")}T10:00`;
    await elegirFechaReal(iso);
    expect(await screen.findByText(/no puede ser futura/)).toBeTruthy();
    expect(screen.getByText("Guardar registro").disabled).toBe(true);
  });

  test("fecha FUTURA (fechaRealAtencion), SIN cápsula elegida -- NO se bloquea (la excepción es sólo con cápsula)", async () => {
    const user = userEvent.setup();
    await abrirPickerI131(user);
    const mañana = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const iso = `${mañana.getFullYear()}-${String(mañana.getMonth() + 1).padStart(2, "0")}-${String(mañana.getDate()).padStart(2, "0")}T10:00`;
    await elegirFechaReal(iso);
    expect(screen.queryByText(/no puede ser futura/)).toBeNull();
  });

  test("Lote / cápsula se autocompleta de SOLO LECTURA con el lote de la cápsula elegida", async () => {
    actasI131PorTipo.i131_vial = [capsulaVial({ lote: "CAPSULA-AUTOCOMPLETADA" })];
    const user = userEvent.setup();
    await abrirPickerI131(user, "dosis");
    await user.selectOptions(labelInput("Cápsula de stock"), "cap-1");
    const loteInput = labelInput("Lote / cápsula");
    expect(loteInput.value).toBe("CAPSULA-AUTOCOMPLETADA");
    expect(loteInput.disabled).toBe(true);
  });

  test("XOR: elegir una cápsula de stock limpia 'Extracción relacionada' (sin dejarla deshabilitada -- se puede volver a elegir directo)", async () => {
    actasI131PorTipo.i131_vial = [capsulaVial()];
    actasI131PorTipo.i131_extraccion = [{ id: "ex1", tipo: "i131_extraccion", fecha: new Date(), actividadMedida: 10, viales: [] }];
    const user = userEvent.setup();
    await abrirPickerI131(user);
    await user.selectOptions(labelInput("Extracción relacionada"), "ex1");
    await user.selectOptions(labelInput("Cápsula de stock"), "cap-1");
    expect(labelInput("Extracción relacionada").value).toBe("");
    expect(labelInput("Extracción relacionada").disabled).toBe(false);
  });

  test("XOR: elegir 'Extracción relacionada' limpia la cápsula de stock ya elegida (sin dejarla deshabilitada)", async () => {
    actasI131PorTipo.i131_vial = [capsulaVial()];
    actasI131PorTipo.i131_extraccion = [{ id: "ex1", tipo: "i131_extraccion", fecha: new Date(), actividadMedida: 10, viales: [] }];
    const user = userEvent.setup();
    await abrirPickerI131(user);
    await user.selectOptions(labelInput("Cápsula de stock"), "cap-1");
    await user.selectOptions(labelInput("Extracción relacionada"), "ex1");
    expect(labelInput("Cápsula de stock").value).toBe("");
    expect(labelInput("Cápsula de stock").disabled).toBe(false);
  });

  test("XOR: tildar 'cápsula sellada' limpia la cápsula de stock ya elegida", async () => {
    actasI131PorTipo.i131_vial = [capsulaVial()];
    const user = userEvent.setup();
    await abrirPickerI131(user);
    await user.selectOptions(labelInput("Cápsula de stock"), "cap-1");
    const checkbox = screen.getByLabelText("Cápsula sin stock cargado (lote anterior al sistema)");
    fireEvent.click(checkbox);
    expect(labelInput("Cápsula de stock").value).toBe("");
  });

  test("fecha: usa fechaRealAtencion (sólo día) en vez de hoy para el oficial, cuando fue informada", async () => {
    // Etiqueta 2 días antes de HOY -- con fechaRealAtencion == HOY (sin
    // informar), el oficial sería "2 días de diferencia"; informando
    // fechaRealAtencion == fecha de la ETIQUETA, pasa a ser "0 días".
    const etiqueta = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    actasI131PorTipo.i131_vial = [capsulaVial({ fechaCalibracion: etiqueta })];
    const user = userEvent.setup();
    await abrirPickerI131(user);
    await user.selectOptions(labelInput("Cápsula de stock"), "cap-1");
    expect(await screen.findByText(/2 días de diferencia/)).toBeTruthy();

    const iso = `${etiqueta.getFullYear()}-${String(etiqueta.getMonth() + 1).padStart(2, "0")}-${String(etiqueta.getDate()).padStart(2, "0")}T09:00`;
    await elegirFechaReal(iso);
    expect(await screen.findByText(/0 días de diferencia/)).toBeTruthy();
  });

  test("Guardar llama a crearDosisConUsoCapsula con capsula/intentoNro/fechaParaOficial correctos", async () => {
    const mod = await import("../../services/firestore/actas.js");
    actasI131PorTipo.i131_vial = [capsulaVial()];
    const user = userEvent.setup();
    await abrirPickerI131(user);
    await user.selectOptions(labelInput("Cápsula de stock"), "cap-1");
    await user.type(labelInput("N° de Ficha"), "888001");
    await user.type(labelInput("Apellido y nombre"), "Paciente Capsula");
    await user.type(labelInput("DNI"), "1");
    await act(async () => {
      resolverFichaIntentoDeferido.resolver({ intento: "1" });
      await resolverFichaIntentoDeferido.promesa;
    });
    await user.click(screen.getByText("Guardar registro"));
    await waitFor(() => expect(mod.crearDosisConUsoCapsula).toHaveBeenCalled());
    const args = mod.crearDosisConUsoCapsula.mock.calls[0][0];
    expect(args.tipoDosis).toBe("i131_dosis_barrido");
    expect(args.capsula.id).toBe("cap-1");
    expect(args.intentoNro).toBe(1);
    expect(args.datosDosis.extraccionId).toBeUndefined(); // lo resuelve el servicio, no la pantalla
  });
});

// Mismo patrón de CasilleroExcepcion (sólo el input interactivo, texto sin
// interacción, no se pierde la extracción ya vinculada) aplicado acá.
describe("TabPacientes -- 'Es una cápsula sellada' (CasilleroExcepcion): sólo el cuadradito activa la excepción", () => {
  beforeEach(() => {
    actasI131PorTipo.i131_extraccion = [{ id: "ex1", tipo: "i131_extraccion", fecha: new Date(), actividadMedida: 10, viales: [] }];
    actasI131PorTipo.i131_vial = [];
  });
  afterEach(() => {
    actasI131PorTipo = {};
    actasI131Callbacks = {};
    anulacionesParaTest = [];
  });

  async function abrirYVincularExtraccion(user) {
    render(<TabPacientes catalogo={catalogo} usuario={usuarioConAccesoI131} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await user.click(await screen.findByText("+ Manual"));
    await user.click(screen.getByText("¿Es un caso distinto a Tc-99m?"));
    await user.selectOptions(labelInput("Isótopo"), "i131");
    await user.selectOptions(labelInput("Tipo de registro"), "dosis_barrido");
    await user.selectOptions(labelInput("Extracción relacionada"), "ex1");
  }

  test("tocar el texto 'Es una cápsula sellada' NO activa la excepción", async () => {
    const user = userEvent.setup();
    await abrirYVincularExtraccion(user);

    await user.click(screen.getByText("Es una cápsula sellada (sin extracción de vial)"));

    expect(labelInput("Extracción relacionada").value).toBe("ex1");
    expect(screen.queryByText("Se guardará como cápsula sellada, sin extracción de vial.")).toBeNull();
  });

  test("tocar el cuadradito SÍ activa la excepción, y muestra el aviso", async () => {
    const user = userEvent.setup();
    await abrirYVincularExtraccion(user);

    const checkbox = screen.getByLabelText("Es una cápsula sellada (sin extracción de vial)");
    await user.click(checkbox);

    expect(labelInput("Extracción relacionada").value).toBe("");
    expect(labelInput("Extracción relacionada").disabled).toBe(true);
    expect(screen.getByText("Se guardará como cápsula sellada, sin extracción de vial.")).toBeTruthy();
  });

  test("Espacio con foco en el cuadradito también activa la excepción", async () => {
    const user = userEvent.setup();
    await abrirYVincularExtraccion(user);

    const checkbox = screen.getByLabelText("Es una cápsula sellada (sin extracción de vial)");
    checkbox.focus();
    await user.keyboard(" ");

    expect(screen.getByText("Se guardará como cápsula sellada, sin extracción de vial.")).toBeTruthy();
  });

  test("restauración válida: tildar y destildar sin cambiar nada más devuelve la extracción vinculada", async () => {
    const user = userEvent.setup();
    await abrirYVincularExtraccion(user);

    const checkbox = screen.getByLabelText("Es una cápsula sellada (sin extracción de vial)");
    await user.click(checkbox);
    await user.click(checkbox);

    expect(labelInput("Extracción relacionada").value).toBe("ex1");
  });

  test("restauración omitida: si la extracción se vincula a otra dosis mientras la excepción estaba activa, el campo queda vacío", async () => {
    const user = userEvent.setup();
    await abrirYVincularExtraccion(user);

    const checkbox = screen.getByLabelText("Es una cápsula sellada (sin extracción de vial)");
    await user.click(checkbox);
    // Mientras la excepción está activa, otra carga vincula esa misma
    // extracción a otra dosis -- extraccionesYaVinculadasIds (derivado de
    // ablativaI131/dosisI131/dosisBarridoI131) pasa a excluirla de
    // extraccionesDisponibles.
    await act(async () => {
      dispararActasI131("i131_dosis_barrido", [{ id: "otra", tipo: "i131_dosis_barrido", extraccionId: "ex1", fecha: new Date() }]);
    });
    await user.click(checkbox);

    expect(labelInput("Extracción relacionada").value).toBe("");
  });
});

function haceDias(n) {
  return { toDate: () => new Date(Date.now() - n * 24 * 60 * 60 * 1000) };
}

// Aviso informativo por DNI (avisoI131Previo): NUNCA auto-completa nada --
// sólo un cartel. Costo real cero (filtra actasI131PorTipo, ya "en
// memoria" vía el mock de listenActas, ninguna consulta nueva).
describe("TabPacientes -- aviso informativo de I-131 previo por DNI", () => {
  beforeEach(() => { actasI131PorTipo = {}; anulacionesParaTest = []; });

  async function abrirFormYEscribirDni(user, dniValor) {
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await user.click(await screen.findByText("+ Manual"));
    await user.type(labelInput("DNI"), dniValor);
  }

  test("muestra el aviso -- registro de I-131 no anulado del mismo DNI, dentro de los últimos 10 días", async () => {
    actasI131PorTipo.i131_captacion = [{ id: "a1", tipo: "i131_captacion", pacienteDni: "12345678", fecha: haceDias(3) }];
    const user = userEvent.setup();
    await abrirFormYEscribirDni(user, "12345678");
    expect(await screen.findByText(/Este DNI tiene un registro de I-131/)).toBeTruthy();
    expect(screen.getByText(/Captación/)).toBeTruthy();
  });

  test("NO muestra el aviso si el único registro de ese DNI está anulado", async () => {
    actasI131PorTipo.i131_captacion = [{ id: "a1", tipo: "i131_captacion", pacienteDni: "12345678", fecha: haceDias(3) }];
    anulacionesParaTest = [{ id: "anula_a1", anulaId: "a1", motivo: "Test" }];
    const user = userEvent.setup();
    await abrirFormYEscribirDni(user, "12345678");
    expect(screen.queryByText(/Este DNI tiene un registro de I-131/)).toBeNull();
  });

  test("NO muestra el aviso si el registro tiene más de 10 días", async () => {
    actasI131PorTipo.i131_captacion = [{ id: "a1", tipo: "i131_captacion", pacienteDni: "12345678", fecha: haceDias(15) }];
    const user = userEvent.setup();
    await abrirFormYEscribirDni(user, "12345678");
    expect(screen.queryByText(/Este DNI tiene un registro de I-131/)).toBeNull();
  });

  test("NO muestra el aviso para un DNI distinto", async () => {
    actasI131PorTipo.i131_captacion = [{ id: "a1", tipo: "i131_captacion", pacienteDni: "99999999", fecha: haceDias(3) }];
    const user = userEvent.setup();
    await abrirFormYEscribirDni(user, "12345678");
    expect(screen.queryByText(/Este DNI tiene un registro de I-131/)).toBeNull();
  });
});

// Peso/Talla: se sacaron de los 8 tipos de I-131 (las técnicas de esa
// sección no toman esos datos) -- siguen para Tc-99m plano (caso por
// defecto del form) y Lutecio-177.
describe("TabPacientes -- Peso/Talla ausentes para I-131, presentes para Tc-99m", () => {
  test("Tc-99m (caso por defecto, sin tocar el toggle): Peso y Talla siguen visibles", async () => {
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await userEvent.setup().click(await screen.findByText("+ Manual"));
    expect(screen.getByText("Peso (kg)")).toBeTruthy();
    expect(screen.getByText("Talla (cm)")).toBeTruthy();
  });

  test("I-131 (cualquier tipo, ej. Captación): Peso y Talla NO se muestran", async () => {
    const user = userEvent.setup();
    render(<TabPacientes catalogo={catalogo} usuario={usuarioConAccesoI131} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await user.click(await screen.findByText("+ Manual"));
    await user.click(screen.getByText("¿Es un caso distinto a Tc-99m?"));
    await user.selectOptions(labelInput("Isótopo"), "i131");
    await user.selectOptions(labelInput("Tipo de registro"), "captacion");

    expect(screen.queryByText("Peso (kg)")).toBeNull();
    expect(screen.queryByText("Talla (cm)")).toBeNull();
  });
});

// Bug real reportado por Pablo: el texto al lado del casillero estaba
// DENTRO del <label> que envuelve el <input> -- tocar el texto, o un poco
// por debajo del selector de Lote (pegado por un gap de 4px), tildaba la
// excepción sin querer. CasilleroExcepcion.jsx separa el texto a un <span>
// sin interacción; estos tests cubren los 3 casos reales -- texto, input,
// teclado -- más que el estado elegido (farmId/lote) no se pierda.
//
// El selector de Lote es ListaSeleccionable (un combobox armado a mano, no
// un <select>) -- labelInput("Lote") no sirve acá (apunta al <div> que
// envuelve el botón, no a un elemento con .value). Se lee/elige por rol.
function botonLote() {
  return screen.getByRole("combobox", { name: "Lote" });
}
async function elegirLotePorTexto(user, textoInicial) {
  await user.click(botonLote());
  await user.click(await screen.findByRole("option", { name: new RegExp("^" + textoInicial) }));
}

describe("TabPacientes -- 'No requiere marcación de radiofármaco' (CasilleroExcepcion): sólo el cuadradito activa la excepción", () => {
  beforeEach(() => {
    catalogo.stock.central.mibi = [{ lote: "LOTE1", cantidad: 10, vencimiento: "2026-12-31" }];
    marcacionesHoyParaTest = [{ id: "m1", farmId: "mibi", lote: "LOTE1", fecha: new Date() }];
  });
  afterEach(() => {
    catalogo.stock.central.mibi = [];
    catalogo.sedes.central.farmIds = ["mibi"];
    marcacionesHoyParaTest = [];
    marcacionesHoyCallbacks = [];
  });

  async function abrirFormularioYElegirLote(user) {
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await user.click(await screen.findByText("+ Manual"));
    await user.selectOptions(labelInput("Radiofármaco utilizado"), "mibi");
    await elegirLotePorTexto(user, "LOTE1");
  }

  test("tocar el texto 'No requiere marcación...' NO activa la excepción", async () => {
    const user = userEvent.setup();
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await user.click(await screen.findByText("+ Manual"));

    await user.click(screen.getByText("No requiere marcación de radiofármaco (Tc-99m puro)"));

    // Si se hubiera activado, el Sel "Radiofármaco utilizado" desaparecería.
    expect(screen.getByText("Radiofármaco utilizado")).toBeTruthy();
    expect(screen.queryByText("Se guardará SIN marcación de radiofármaco.")).toBeNull();
  });

  test("tocar el cuadradito SÍ activa la excepción, y muestra el aviso", async () => {
    const user = userEvent.setup();
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await user.click(await screen.findByText("+ Manual"));

    const checkbox = screen.getByLabelText("No requiere marcación de radiofármaco (Tc-99m puro)");
    await user.click(checkbox);

    expect(screen.queryByText("Radiofármaco utilizado")).toBeNull();
    expect(screen.getByText("Se guardará SIN marcación de radiofármaco.")).toBeTruthy();
  });

  test("Espacio con foco en el cuadradito también activa la excepción", async () => {
    const user = userEvent.setup();
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await user.click(await screen.findByText("+ Manual"));

    const checkbox = screen.getByLabelText("No requiere marcación de radiofármaco (Tc-99m puro)");
    checkbox.focus();
    await user.keyboard(" ");

    expect(screen.getByText("Se guardará SIN marcación de radiofármaco.")).toBeTruthy();
  });

  test("restauración válida: tildar y destildar sin cambiar nada más devuelve el radiofármaco y el lote elegidos", async () => {
    const user = userEvent.setup();
    await abrirFormularioYElegirLote(user);
    expect(labelInput("Radiofármaco utilizado").value).toBe("mibi");
    expect(botonLote().textContent).toMatch(/^LOTE1/);

    const checkbox = screen.getByLabelText("No requiere marcación de radiofármaco (Tc-99m puro)");
    await user.click(checkbox);
    await user.click(checkbox);

    expect(labelInput("Radiofármaco utilizado").value).toBe("mibi");
    expect(botonLote().textContent).toMatch(/^LOTE1/);
  });

  test("restauración omitida: si el lote dejó de figurar como marcado mientras la excepción estaba activa, el campo queda vacío", async () => {
    const user = userEvent.setup();
    await abrirFormularioYElegirLote(user);

    const checkbox = screen.getByLabelText("No requiere marcación de radiofármaco (Tc-99m puro)");
    await user.click(checkbox);
    // Mientras la excepción está activa, Libro 1 deja de tener marcaciones
    // de hoy para este lote (p. ej. alguien deshizo esa marcación) -- el
    // listener real dispara con el array actualizado.
    await act(async () => { dispararMarcacionesHoy([]); });
    await user.click(checkbox);

    expect(labelInput("Radiofármaco utilizado").value).toBe("mibi");
    expect(botonLote().textContent).toContain("Seleccionar lote...");
  });

  test("restauración omitida: si el radiofármaco dejó de estar habilitado en la sede mientras la excepción estaba activa, ni el radiofármaco ni el lote se restauran", async () => {
    const user = userEvent.setup();
    await abrirFormularioYElegirLote(user);

    const checkbox = screen.getByLabelText("No requiere marcación de radiofármaco (Tc-99m puro)");
    await user.click(checkbox);
    // Mientras la excepción está activa, alguien desactiva "mibi" para
    // esta sede desde Configuración -- farmsDeSede ya no lo ofrece, así
    // que ni el radiofármaco ni (por lo tanto) el lote pueden restaurarse,
    // aunque ese lote siga figurando como marcado.
    catalogo.sedes.central.farmIds = [];
    await user.click(checkbox);

    expect(labelInput("Radiofármaco utilizado").value).toBe("");
    expect(botonLote().textContent).toContain("Seleccionar lote...");
  });
});

describe("TabPacientes -- 'Ver todos los lotes en stock' (CasilleroExcepcion): sólo el cuadradito activa la excepción", () => {
  beforeEach(() => {
    catalogo.stock.central.mibi = [
      { lote: "LOTE1", cantidad: 10, vencimiento: "2026-12-31" },
      { lote: "LOTE2", cantidad: 5, vencimiento: "2026-12-31" },
    ];
    marcacionesHoyParaTest = [{ id: "m1", farmId: "mibi", lote: "LOTE1", fecha: new Date() }];
  });
  afterEach(() => {
    catalogo.stock.central.mibi = [];
    marcacionesHoyParaTest = [];
    marcacionesHoyCallbacks = [];
  });

  async function abrirYElegirLote1(user) {
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await user.click(await screen.findByText("+ Manual"));
    await user.selectOptions(labelInput("Radiofármaco utilizado"), "mibi");
    await elegirLotePorTexto(user, "LOTE1");
  }

  test("tocar el texto 'Ver todos los lotes en stock' NO activa la excepción", async () => {
    const user = userEvent.setup();
    await abrirYElegirLote1(user);

    await user.click(screen.getByText("Ver todos los lotes en stock (excepcional)"));

    expect(screen.queryByText("Estás eligiendo un lote que no figura como marcado hoy.")).toBeNull();
    expect(botonLote().textContent).toMatch(/^LOTE1/);
  });

  test("tocar el cuadradito SÍ activa la excepción y muestra el aviso", async () => {
    const user = userEvent.setup();
    await abrirYElegirLote1(user);

    const checkbox = screen.getByLabelText("Ver todos los lotes en stock (excepcional)");
    await user.click(checkbox);

    expect(screen.getByText("Estás eligiendo un lote que no figura como marcado hoy.")).toBeTruthy();
    // Al tildar se limpia el lote (cambia la fuente de opciones) -- LOTE2
    // (nunca marcado) ahora es elegible.
    await user.click(botonLote());
    expect(await screen.findByRole("option", { name: /^LOTE2/ })).toBeTruthy();
  });

  test("Espacio con foco en el cuadradito también activa la excepción", async () => {
    const user = userEvent.setup();
    await abrirYElegirLote1(user);

    const checkbox = screen.getByLabelText("Ver todos los lotes en stock (excepcional)");
    checkbox.focus();
    await user.keyboard(" ");

    expect(screen.getByText("Estás eligiendo un lote que no figura como marcado hoy.")).toBeTruthy();
  });

  test("restauración válida: tildar y destildar sin elegir otro lote devuelve LOTE1", async () => {
    const user = userEvent.setup();
    await abrirYElegirLote1(user);

    const checkbox = screen.getByLabelText("Ver todos los lotes en stock (excepcional)");
    await user.click(checkbox);
    await user.click(checkbox);

    expect(botonLote().textContent).toMatch(/^LOTE1/);
  });

  test("restauración omitida: si LOTE1 dejó de figurar como marcado mientras la excepción estaba activa, destildar deja el campo vacío", async () => {
    const user = userEvent.setup();
    await abrirYElegirLote1(user);

    const checkbox = screen.getByLabelText("Ver todos los lotes en stock (excepcional)");
    await user.click(checkbox);
    // El respaldo se toma al tildar (LOTE1) -- si mientras la excepción
    // está activa Libro 1 deja de tener esa marcación (p. ej. se deshizo),
    // LOTE1 ya no es válido para restaurar al destildar.
    await act(async () => { dispararMarcacionesHoy([]); });
    await user.click(checkbox);

    expect(botonLote().textContent).toContain("Seleccionar lote...");
  });
});

// Bug real investigado con Pablo: un reset/proyecto nuevo (o alguien
// borrando lu177/i131 a mano) deja el interruptor "¿Es un caso distinto a
// Tc-99m?" invisible sin ningún aviso -- silencioso. Este aviso ámbar hace
// visible esa falta para CUALQUIER rol (no sólo admin), apenas el catálogo
// terminó de cargar.
describe("TabPacientes -- aviso ámbar cuando faltan los isótopos base (I-131/Lutecio-177)", () => {
  async function abrirFormCon(user, catalogoParcial) {
    render(<TabPacientes catalogo={catalogoParcial} usuario={usuario} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await user.click(await screen.findByText("+ Manual"));
  }

  test("catálogo completo (I-131 y Lutecio-177 presentes): sin aviso", async () => {
    const user = userEvent.setup();
    await abrirFormCon(user, catalogo); // fixture de arriba, con los 3 isótopos

    expect(screen.queryByText(/No se encontró el catálogo de isótopos base/)).toBeNull();
  });

  test("faltan los dos (I-131 y Lutecio-177): aviso con el texto exacto pedido", async () => {
    const user = userEvent.setup();
    const catalogoSinAmbos = { ...catalogo, radioisotopos: [{ id: "tc99m", nombre: "Tc-99m" }] };
    await abrirFormCon(user, catalogoSinAmbos);

    expect(screen.getByText('No se encontró el catálogo de isótopos base: I-131 y Lutecio-177 no están disponibles. Avisá al administrador.')).toBeTruthy();
  });

  test("falta sólo I-131 (Lutecio-177 presente): singular, nombra sólo el que falta", async () => {
    const user = userEvent.setup();
    const catalogoSinI131 = { ...catalogo, radioisotopos: [{ id: "tc99m", nombre: "Tc-99m" }, { id: "lu177", nombre: "Lutecio-177" }] };
    await abrirFormCon(user, catalogoSinI131);

    expect(screen.getByText("No se encontró el catálogo de isótopos base: I-131 no está disponible. Avisá al administrador.")).toBeTruthy();
    // El interruptor sigue ofreciendo Lutecio-177, que sí está disponible.
    expect(screen.getByText("¿Es un caso distinto a Tc-99m?")).toBeTruthy();
  });

  test("catálogo todavía cargando (cargando=true): sin aviso aunque falten los dos", async () => {
    const user = userEvent.setup();
    const catalogoCargando = { ...catalogo, radioisotopos: [], cargando: true };
    await abrirFormCon(user, catalogoCargando);

    expect(screen.queryByText(/No se encontró el catálogo de isótopos base/)).toBeNull();
  });
});

// Bug real encontrado por Pablo (4/11): administrarMibgTransaction/
// administrarLutecioTransaction son transacciones REALES (pueden fallar de
// verdad si otra técnica usó el mismo lote un instante antes) -- pero
// limpiarForm()/setMostrarForm(false) corrían SIN esperar la promesa, así
// que el formulario se cerraba igual aunque la transacción fallara, dejando
// sólo un toast de error sobre una pantalla vacía. Ahora esperan el
// resultado: si falla, el formulario queda abierto con los datos cargados;
// si tiene éxito, se cierra y limpia como siempre.
describe("TabPacientes -- MIBG/Lutecio-177: el formulario espera la transacción antes de cerrarse", () => {
  test("MIBG: si la transacción FALLA, el formulario queda abierto con los datos cargados", async () => {
    const mibgLotesMod = await import("../../services/firestore/mibgLotes.js");
    vi.spyOn(mibgLotesMod, "listenMibgLotes").mockImplementation((cb) => listenerCon(cb, [
      { id: "lote-mibg-1", sedeId: "central", isotopoId: "mibg", numeroLote: "123-45678", proveedor: "IPEN", actividadCalibrada: 20, volumen: 2, fechaHoraCalibracion: new Date(), fecha: new Date() },
    ]));
    vi.spyOn(mibgLotesMod, "administrarMibgTransaction").mockRejectedValueOnce(new Error("Este lote ya fue administrado a otro paciente -- elegí otro."));

    const user = userEvent.setup();
    const onToast = vi.fn();
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={onToast} nav={null} />);
    await user.click(await screen.findByText("+ Manual"));
    const fichaInput = labelInput("N° de Ficha");
    await user.type(fichaInput, "999999");
    fichaInput.blur();
    await screen.findByText("Verificando N° de Ficha...");
    await act(async () => {
      resolverFichaIntentoDeferido.resolver({ intento: "1" });
      await resolverFichaIntentoDeferido.promesa;
    });
    await user.type(labelInput("Apellido y nombre"), "Paciente MIBG Test");
    await user.type(labelInput("DNI"), "12345678");
    await user.click(screen.getByText("¿Es un caso distinto a Tc-99m?"));
    await user.selectOptions(labelInput("Isótopo"), "i131");
    await user.selectOptions(labelInput("Tipo de registro"), "mibg");
    // Sitio de inyección (9/11): obligatorio para MIBG -- sin esto, Guardar
    // queda bloqueado en todos estos tests.
    await user.selectOptions(labelInput("Sitio de inyección"), "DMD");
    await user.selectOptions(labelInput("Lote de MIBG disponible"), "lote-mibg-1");
    await user.type(labelInput("Dosis administrada (mCi)"), "10");

    await user.click(screen.getByRole("button", { name: "Guardar registro" }));
    await vi.waitFor(() => expect(onToast).toHaveBeenCalledWith(expect.stringContaining("ya fue administrado"), "error"));

    // El formulario sigue abierto, con los datos todavía cargados, y el
    // botón se volvió a habilitar (ya no dice "Guardando...").
    const boton = screen.getByRole("button", { name: "Guardar registro" });
    expect(boton).toBeTruthy();
    expect(boton.disabled).toBe(false);
    // Paso B1: ya pasó por blur (foco se movió a otros campos) -- mayúscula.
    expect(labelInput("Apellido y nombre").value).toBe("PACIENTE MIBG TEST");
    expect(labelInput("DNI").value).toBe("12345678");
  });

  // Bug real encontrado por Pablo tras el fix anterior: con el formulario
  // quedando abierto durante la transacción (en vez de cerrarse al
  // instante), un doble clic/doble tap (frecuente desde el celular)
  // disparaba DOS transacciones reales -- la primera tenía éxito, la
  // segunda rechazaba con "ya fue administrado", y la técnica veía un error
  // sobre algo que en realidad se guardó bien. transaccionEnCursoRef corta
  // el segundo guardar() de forma SÍNCRONA (no sólo vía el state del
  // botón), para cubrir un doble tap real que dispare los dos clics antes
  // de que React re-renderice con el botón disabled.
  test("MIBG: doble clic rápido invoca la transacción UNA sola vez", async () => {
    const mibgLotesMod = await import("../../services/firestore/mibgLotes.js");
    vi.spyOn(mibgLotesMod, "listenMibgLotes").mockImplementation((cb) => listenerCon(cb, [
      { id: "lote-mibg-dc", sedeId: "central", isotopoId: "mibg", numeroLote: "123-45678", proveedor: "IPEN", actividadCalibrada: 20, volumen: 2, fechaHoraCalibracion: new Date(), fecha: new Date() },
    ]));
    let resolverTransaccion;
    const espiaTransaccion = vi.spyOn(mibgLotesMod, "administrarMibgTransaction")
      .mockImplementation(() => new Promise((resolve) => { resolverTransaccion = resolve; }));

    const user = userEvent.setup();
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await user.click(await screen.findByText("+ Manual"));
    const fichaInput = labelInput("N° de Ficha");
    await user.type(fichaInput, "999995");
    fichaInput.blur();
    await screen.findByText("Verificando N° de Ficha...");
    await act(async () => {
      resolverFichaIntentoDeferido.resolver({ intento: "1" });
      await resolverFichaIntentoDeferido.promesa;
    });
    await user.type(labelInput("Apellido y nombre"), "Paciente Doble Clic");
    await user.type(labelInput("DNI"), "99999991");
    await user.click(screen.getByText("¿Es un caso distinto a Tc-99m?"));
    await user.selectOptions(labelInput("Isótopo"), "i131");
    await user.selectOptions(labelInput("Tipo de registro"), "mibg");
    // Sitio de inyección (9/11): obligatorio para MIBG -- sin esto, Guardar
    // queda bloqueado en todos estos tests.
    await user.selectOptions(labelInput("Sitio de inyección"), "DMD");
    await user.selectOptions(labelInput("Lote de MIBG disponible"), "lote-mibg-dc");
    await user.type(labelInput("Dosis administrada (mCi)"), "10");

    const boton = screen.getByRole("button", { name: "Guardar registro" });
    // Dos .click() nativos en el MISMO bloque act(), sin ningún await entre
    // uno y el otro -- simula un doble tap real, donde los dos eventos
    // pueden llegar antes de que React re-renderice con disabled=true.
    await act(async () => {
      boton.click();
      boton.click();
    });

    expect(espiaTransaccion).toHaveBeenCalledTimes(1);
    // Resolver DENTRO de act() y esperarla -- sin esto, la continuación
    // (.then() de guardar()) queda como una promesa colgada que se resuelve
    // en un microtask POSTERIOR a que este test ya terminó, y se filtra al
    // siguiente test del archivo (bug real de higiene de test encontrado
    // armando los tests del paso 5 -- otro test más adelante se volvía
    // flaky/colgaba por esta continuación ajena interviniendo a mitad de
    // camino).
    await act(async () => { resolverTransaccion(); await Promise.resolve(); });
  });

  // Bug real encontrado por Pablo tras el fix del doble clic: con sólo el
  // botón "Guardar registro" protegido, "Cancelar" (y la X de cerrar)
  // seguían activos mientras la transacción vieja estaba en vuelo --
  // Guardar, Cancelar, abrir un formulario NUEVO y empezar a cargarlo, y
  // cuando la transacción vieja terminaba, su .then() ejecutaba
  // limpiarForm()/setMostrarForm(false) y borraba el formulario nuevo, que
  // además quedaba con el botón trabado en "Guardando..." al reabrir.
  test("MIBG: 'Cancelar' queda deshabilitado mientras la transacción está pendiente, se habilita al resolverse", async () => {
    const mibgLotesMod = await import("../../services/firestore/mibgLotes.js");
    vi.spyOn(mibgLotesMod, "listenMibgLotes").mockImplementation((cb) => listenerCon(cb, [
      { id: "lote-mibg-cancel", sedeId: "central", isotopoId: "mibg", numeroLote: "123-45678", proveedor: "IPEN", actividadCalibrada: 20, volumen: 2, fechaHoraCalibracion: new Date(), fecha: new Date() },
    ]));
    let resolverTransaccion;
    vi.spyOn(mibgLotesMod, "administrarMibgTransaction")
      .mockImplementation(() => new Promise((resolve) => { resolverTransaccion = resolve; }));

    const user = userEvent.setup();
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await user.click(await screen.findByText("+ Manual"));
    const fichaInput = labelInput("N° de Ficha");
    await user.type(fichaInput, "999993");
    fichaInput.blur();
    await screen.findByText("Verificando N° de Ficha...");
    await act(async () => {
      resolverFichaIntentoDeferido.resolver({ intento: "1" });
      await resolverFichaIntentoDeferido.promesa;
    });
    await user.type(labelInput("Apellido y nombre"), "Paciente Cancelar Test");
    await user.type(labelInput("DNI"), "99999993");
    await user.click(screen.getByText("¿Es un caso distinto a Tc-99m?"));
    await user.selectOptions(labelInput("Isótopo"), "i131");
    await user.selectOptions(labelInput("Tipo de registro"), "mibg");
    // Sitio de inyección (9/11): obligatorio para MIBG -- sin esto, Guardar
    // queda bloqueado en todos estos tests.
    await user.selectOptions(labelInput("Sitio de inyección"), "DMD");
    await user.selectOptions(labelInput("Lote de MIBG disponible"), "lote-mibg-cancel");
    await user.type(labelInput("Dosis administrada (mCi)"), "10");

    await user.click(screen.getByRole("button", { name: "Guardar registro" }));

    // Transacción todavía PENDIENTE -- "Cancelar" tiene que estar
    // deshabilitado (si no, el escenario de arriba es posible).
    const botonCancelar = screen.getByRole("button", { name: "Cancelar" });
    expect(botonCancelar.disabled).toBe(true);

    await act(async () => {
      resolverTransaccion();
      await Promise.resolve();
    });

    // Resuelta -- el formulario se cerró (éxito), "Cancelar" ya no existe.
    expect(screen.queryByRole("button", { name: "Cancelar" })).toBeNull();
  });

  test("MIBG: si la transacción tiene éxito, el formulario se cierra y limpia", async () => {
    const mibgLotesMod = await import("../../services/firestore/mibgLotes.js");
    vi.spyOn(mibgLotesMod, "listenMibgLotes").mockImplementation((cb) => listenerCon(cb, [
      { id: "lote-mibg-2", sedeId: "central", isotopoId: "mibg", numeroLote: "123-45678", proveedor: "IPEN", actividadCalibrada: 20, volumen: 2, fechaHoraCalibracion: new Date(), fecha: new Date() },
    ]));
    vi.spyOn(mibgLotesMod, "administrarMibgTransaction").mockResolvedValueOnce();

    const user = userEvent.setup();
    const onToast = vi.fn();
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={onToast} nav={null} />);
    await user.click(await screen.findByText("+ Manual"));
    const fichaInput = labelInput("N° de Ficha");
    await user.type(fichaInput, "999998");
    fichaInput.blur();
    await screen.findByText("Verificando N° de Ficha...");
    await act(async () => {
      resolverFichaIntentoDeferido.resolver({ intento: "1" });
      await resolverFichaIntentoDeferido.promesa;
    });
    await user.type(labelInput("Apellido y nombre"), "Paciente MIBG OK");
    await user.type(labelInput("DNI"), "87654321");
    await user.click(screen.getByText("¿Es un caso distinto a Tc-99m?"));
    await user.selectOptions(labelInput("Isótopo"), "i131");
    await user.selectOptions(labelInput("Tipo de registro"), "mibg");
    // Sitio de inyección (9/11): obligatorio para MIBG -- sin esto, Guardar
    // queda bloqueado en todos estos tests.
    await user.selectOptions(labelInput("Sitio de inyección"), "DMD");
    await user.selectOptions(labelInput("Lote de MIBG disponible"), "lote-mibg-2");
    await user.type(labelInput("Dosis administrada (mCi)"), "10");

    await user.click(screen.getByRole("button", { name: "Guardar registro" }));
    await vi.waitFor(() => expect(onToast).toHaveBeenCalledWith("MIBG registrado — consultalo en la pestaña Gestión I-131"));

    expect(screen.queryByRole("button", { name: "Guardar registro" })).toBeNull();
  });

  test("Lutecio-177: si la transacción FALLA, el formulario queda abierto con los datos cargados", async () => {
    const mibgLotesMod = await import("../../services/firestore/mibgLotes.js");
    vi.spyOn(mibgLotesMod, "listenMibgLotes").mockImplementation((cb) => listenerCon(cb, [
      { id: "lote-lu-1", sedeId: "central", isotopoId: "lutecio177", numeroLote: "LPS261101E-25", numeroVial: 5, proveedor: "Tecnonuclear", actividadCalibrada: 150, volumen: 10, fechaHoraCalibracion: new Date(), fecha: new Date() },
    ]));
    vi.spyOn(mibgLotesMod, "administrarLutecioTransaction").mockRejectedValueOnce(new Error("Este lote ya fue administrado a otro paciente -- elegí otro."));

    const user = userEvent.setup();
    const onToast = vi.fn();
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={onToast} nav={null} />);
    await user.click(await screen.findByText("+ Manual"));
    const fichaInput = labelInput("N° de Ficha");
    await user.type(fichaInput, "999997");
    fichaInput.blur();
    await screen.findByText("Verificando N° de Ficha...");
    await act(async () => {
      resolverFichaIntentoDeferido.resolver({ intento: "1" });
      await resolverFichaIntentoDeferido.promesa;
    });
    await user.type(labelInput("Apellido y nombre"), "Paciente Lutecio Test");
    await user.type(labelInput("DNI"), "11223344");
    await user.click(screen.getByText("¿Es un caso distinto a Tc-99m?"));
    await user.selectOptions(labelInput("Isótopo"), "lu177");
    await user.type(labelInput("Médico responsable"), "Dr. Test");
    // Sitio de inyección (9/11): obligatorio para Lutecio-177 -- sin esto,
    // Guardar queda bloqueado en todos estos tests.
    await user.selectOptions(labelInput("Sitio de inyección"), "DMD");
    await user.selectOptions(labelInput("Lote de Lutecio-177 disponible"), "lote-lu-1");
    await user.type(labelInput("Dosis administrada (mCi)"), "1.5");

    await user.click(screen.getByRole("button", { name: "Guardar registro" }));
    await vi.waitFor(() => expect(onToast).toHaveBeenCalledWith(expect.stringContaining("ya fue administrado"), "error"));

    const boton = screen.getByRole("button", { name: "Guardar registro" });
    expect(boton).toBeTruthy();
    expect(boton.disabled).toBe(false);
    // Paso B1: ya pasó por blur (foco se movió a otros campos) -- mayúscula.
    expect(labelInput("Apellido y nombre").value).toBe("PACIENTE LUTECIO TEST");
    expect(labelInput("Médico responsable").value).toBe("Dr. Test");
  });

  test("Lutecio-177: doble clic rápido invoca la transacción UNA sola vez", async () => {
    const mibgLotesMod = await import("../../services/firestore/mibgLotes.js");
    vi.spyOn(mibgLotesMod, "listenMibgLotes").mockImplementation((cb) => listenerCon(cb, [
      { id: "lote-lu-dc", sedeId: "central", isotopoId: "lutecio177", numeroLote: "LPS261101E-25", numeroVial: 7, proveedor: "Tecnonuclear", actividadCalibrada: 150, volumen: 10, fechaHoraCalibracion: new Date(), fecha: new Date() },
    ]));
    let resolverTransaccion;
    const espiaTransaccion = vi.spyOn(mibgLotesMod, "administrarLutecioTransaction")
      .mockImplementation(() => new Promise((resolve) => { resolverTransaccion = resolve; }));

    const user = userEvent.setup();
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await user.click(await screen.findByText("+ Manual"));
    const fichaInput = labelInput("N° de Ficha");
    await user.type(fichaInput, "999994");
    fichaInput.blur();
    await screen.findByText("Verificando N° de Ficha...");
    await act(async () => {
      resolverFichaIntentoDeferido.resolver({ intento: "1" });
      await resolverFichaIntentoDeferido.promesa;
    });
    await user.type(labelInput("Apellido y nombre"), "Paciente Lutecio Doble Clic");
    await user.type(labelInput("DNI"), "99999992");
    await user.click(screen.getByText("¿Es un caso distinto a Tc-99m?"));
    await user.selectOptions(labelInput("Isótopo"), "lu177");
    await user.type(labelInput("Médico responsable"), "Dr. Test");
    // Sitio de inyección (9/11): obligatorio para Lutecio-177 -- sin esto,
    // Guardar queda bloqueado en todos estos tests.
    await user.selectOptions(labelInput("Sitio de inyección"), "DMD");
    await user.selectOptions(labelInput("Lote de Lutecio-177 disponible"), "lote-lu-dc");
    await user.type(labelInput("Dosis administrada (mCi)"), "1.5");

    const boton = screen.getByRole("button", { name: "Guardar registro" });
    await act(async () => {
      boton.click();
      boton.click();
    });

    expect(espiaTransaccion).toHaveBeenCalledTimes(1);
    // Ver comentario equivalente en el test de MIBG (misma causa real).
    await act(async () => { resolverTransaccion(); await Promise.resolve(); });
  });

  test("Lutecio-177: si la transacción tiene éxito, el formulario se cierra y limpia", async () => {
    const mibgLotesMod = await import("../../services/firestore/mibgLotes.js");
    vi.spyOn(mibgLotesMod, "listenMibgLotes").mockImplementation((cb) => listenerCon(cb, [
      { id: "lote-lu-2", sedeId: "central", isotopoId: "lutecio177", numeroLote: "LPS261101E-25", numeroVial: 6, proveedor: "Tecnonuclear", actividadCalibrada: 150, volumen: 10, fechaHoraCalibracion: new Date(), fecha: new Date() },
    ]));
    vi.spyOn(mibgLotesMod, "administrarLutecioTransaction").mockResolvedValueOnce();

    const user = userEvent.setup();
    const onToast = vi.fn();
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={onToast} nav={null} />);
    await user.click(await screen.findByText("+ Manual"));
    const fichaInput = labelInput("N° de Ficha");
    await user.type(fichaInput, "999996");
    fichaInput.blur();
    await screen.findByText("Verificando N° de Ficha...");
    await act(async () => {
      resolverFichaIntentoDeferido.resolver({ intento: "1" });
      await resolverFichaIntentoDeferido.promesa;
    });
    await user.type(labelInput("Apellido y nombre"), "Paciente Lutecio OK");
    await user.type(labelInput("DNI"), "55667788");
    await user.click(screen.getByText("¿Es un caso distinto a Tc-99m?"));
    await user.selectOptions(labelInput("Isótopo"), "lu177");
    await user.type(labelInput("Médico responsable"), "Dr. Test");
    // Sitio de inyección (9/11): obligatorio para Lutecio-177 -- sin esto,
    // Guardar queda bloqueado en todos estos tests.
    await user.selectOptions(labelInput("Sitio de inyección"), "DMD");
    await user.selectOptions(labelInput("Lote de Lutecio-177 disponible"), "lote-lu-2");
    await user.type(labelInput("Dosis administrada (mCi)"), "1.5");

    await user.click(screen.getByRole("button", { name: "Guardar registro" }));
    await vi.waitFor(() => expect(onToast).toHaveBeenCalledWith("Lutecio-177 registrado — consultalo en Libro 4"));

    expect(screen.queryByRole("button", { name: "Guardar registro" })).toBeNull();
  });
});

// Paso 5: useLotesDisponibles enchufado en los pickers MIBG/Lutecio-177 (ver
// mibgCandidatos/lutecio en TabPacientes.jsx). Estos tests cubren MIBG como
// representativo -- Lutecio-177 usa exactamente el mismo hook/wiring, misma
// clase de bug si algo se rompe acá se rompería igual allá.
async function llegarAFormMibg(user, numeroFicha) {
  await user.click(await screen.findByText("+ Manual"));
  const fichaInput = labelInput("N° de Ficha");
  await user.type(fichaInput, numeroFicha);
  fichaInput.blur();
  await screen.findByText("Verificando N° de Ficha...");
  await act(async () => {
    resolverFichaIntentoDeferido.resolver({ intento: "1" });
    await resolverFichaIntentoDeferido.promesa;
  });
  await user.type(labelInput("Apellido y nombre"), "Paciente Picker Test");
  await user.type(labelInput("DNI"), "11112222");
  await user.click(screen.getByText("¿Es un caso distinto a Tc-99m?"));
  await user.selectOptions(labelInput("Isótopo"), "i131");
  await user.selectOptions(labelInput("Tipo de registro"), "mibg");
  // Sitio de inyección (9/11): obligatorio para MIBG -- sin esto, Guardar
  // queda bloqueado para TODOS los tests que usan este helper.
  await user.selectOptions(labelInput("Sitio de inyección"), "DMD");
}

async function llegarAFormLutecio(user, numeroFicha) {
  await user.click(await screen.findByText("+ Manual"));
  const fichaInput = labelInput("N° de Ficha");
  await user.type(fichaInput, numeroFicha);
  fichaInput.blur();
  await screen.findByText("Verificando N° de Ficha...");
  await act(async () => {
    resolverFichaIntentoDeferido.resolver({ intento: "1" });
    await resolverFichaIntentoDeferido.promesa;
  });
  await user.type(labelInput("Apellido y nombre"), "Paciente Picker Lutecio Test");
  await user.type(labelInput("DNI"), "33334444");
  await user.click(screen.getByText("¿Es un caso distinto a Tc-99m?"));
  await user.selectOptions(labelInput("Isótopo"), "lu177");
  await user.type(labelInput("Médico responsable"), "Dr. Picker Test");
  // Sitio de inyección (9/11): obligatorio para Lutecio-177 -- sin esto,
  // Guardar queda bloqueado para TODOS los tests que usan este helper.
  await user.selectOptions(labelInput("Sitio de inyección"), "DMD");
}

const loteMibgBase = (id, numeroLote) => ({
  id, sedeId: "central", isotopoId: "mibg", numeroLote, fechaVencimiento: "2027-01-01",
  actividadCalibrada: 20, volumen: 2, fechaHoraCalibracion: new Date(), fecha: new Date(),
});
const loteLutecioBase = (id, numeroLote) => ({
  id, sedeId: "central", isotopoId: "lutecio177", numeroLote, fechaVencimiento: "2027-01-01",
  actividadCalibrada: 150, volumen: 10, fechaHoraCalibracion: new Date(), fecha: new Date(),
});

// vi.spyOn sobre estadoPorLoteDosisUnica NO se restaura solo entre tests (el
// afterEach de arriba sólo hace cleanup()) -- sin esto, el mock de un test
// (ej. una promesa que nunca resuelve, para simular cargando) se filtraba al
// siguiente test y lo hacía fallar por timeout. Alcance acotado a este
// describe exterior -- no toca el comportamiento de los tests ya existentes
// arriba.
describe("TabPacientes -- paso 5: picker MIBG/Lutecio con useLotesDisponibles", () => {
  // beforeEach (no sólo afterEach): un vi.spyOn sin restaurar de un test de
  // OTRO describe, más arriba en el archivo (ej. "doble clic rápido", que
  // deja administrarMibgTransaction devolviendo una promesa que nunca se
  // vuelve a resolver) se filtra igual -- afterEach sólo protege entre
  // tests DE ESTE describe, no contra lo que ya venía sucio de antes.
  beforeEach(() => { vi.restoreAllMocks(); });
  afterEach(() => { vi.restoreAllMocks(); });

describe("TabPacientes -- picker de MIBG con useLotesDisponibles: cargando", () => {
  test("cargando=true: muestra 'Verificando lotes…', no ofrece ninguna opción, nunca dice 'no hay disponibles'", async () => {
    const mibgLotesMod = await import("../../services/firestore/mibgLotes.js");
    vi.spyOn(mibgLotesMod, "listenMibgLotes").mockImplementation((cb) => listenerCon(cb, [loteMibgBase("lote-cargando", "CARGANDO-1")]));
    vi.spyOn(mibgLotesMod, "estadoPorLoteDosisUnica").mockImplementation(() => new Promise(() => {})); // nunca resuelve en este test

    const user = userEvent.setup();
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await llegarAFormMibg(user, "900001");

    expect(await screen.findByText("Verificando lotes…")).toBeTruthy();
    expect(screen.queryByText("CARGANDO-1")).toBeNull();
    expect(screen.queryByText("Lote de MIBG disponible")).toBeNull(); // el Sel ni se renderiza mientras carga
    expect(screen.queryByText(/No hay lotes de MIBG disponibles/)).toBeNull(); // nunca "vacío" mientras todavía no se sabe
  });
});

describe("TabPacientes -- picker de MIBG: guardar bloqueado mientras carga", () => {
  test("sin ningún lote elegido: Guardar deshabilitado mientras cargando=true", async () => {
    const mibgLotesMod = await import("../../services/firestore/mibgLotes.js");
    vi.spyOn(mibgLotesMod, "listenMibgLotes").mockImplementation((cb) => listenerCon(cb, [loteMibgBase("lote-bloq", "BLOQ-1")]));
    vi.spyOn(mibgLotesMod, "estadoPorLoteDosisUnica").mockImplementation(() => new Promise(() => {}));

    const user = userEvent.setup();
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await llegarAFormMibg(user, "900002");
    await user.type(labelInput("Dosis administrada (mCi)"), "5");

    expect(screen.getByRole("button", { name: "Guardar registro" }).disabled).toBe(true);
  });

  // Caso que de verdad aísla la cláusula `mibg.cargando` del disabled (la
  // de arriba también pasaría sólo con el chequeo de "sin lote elegido" --
  // ver mutación verificada en el informe): un lote QUEDA elegido (de una
  // corrida ya resuelta) y un recálculo nuevo entra en vuelo sin que la
  // selección se haya limpiado todavía (el efecto de limpieza se frena
  // mientras cargando=true, ver TabPacientes.jsx) -- con un lote elegido Y
  // cargando=true a la vez, Guardar tiene que seguir bloqueado.
  test("con un lote YA elegido: un recálculo nuevo en vuelo igual bloquea Guardar", async () => {
    const mibgLotesMod = await import("../../services/firestore/mibgLotes.js");
    let emitirLotes;
    vi.spyOn(mibgLotesMod, "listenMibgLotes").mockImplementation((cb) => {
      emitirLotes = cb;
      cb([loteMibgBase("lote-elegido", "ELEGIDO-1")]);
      return () => {};
    });
    // Por CONTENIDO, no por orden global de llamada (el hook de Lutecio-177,
    // candidatos vacíos, llama a esto en paralelo todo el tiempo -- ver
    // mismo motivo en el test de "refrescar()" más abajo).
    vi.spyOn(mibgLotesMod, "estadoPorLoteDosisUnica").mockImplementation(async (lotes) => {
      if (!lotes.some((l) => l.id === "lote-elegido")) return new Map();
      if (lotes.length === 1) return new Map([["lote-elegido", { estado: "disponible", uso: null, error: null }]]);
      return new Promise(() => {}); // el conjunto cambió (lote-nuevo apareció) -- esta corrida queda en vuelo
    });

    const user = userEvent.setup();
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await llegarAFormMibg(user, "900008");
    await user.selectOptions(labelInput("Lote de MIBG disponible"), "lote-elegido");
    await user.type(labelInput("Dosis administrada (mCi)"), "5");
    expect(screen.getByRole("button", { name: "Guardar registro" }).disabled).toBe(false);

    // Un lote NUEVO aparece (otra carga) -- cambia el conjunto de
    // candidatos, dispara un recálculo que queda en vuelo (nunca resuelve
    // en este test) SIN tocar la selección ya hecha.
    await act(async () => { emitirLotes([loteMibgBase("lote-elegido", "ELEGIDO-1"), loteMibgBase("lote-nuevo", "NUEVO-1")]); });

    // El Sel ya ni se renderiza (cargando=true, "Verificando lotes…") -- la
    // selección interna sigue en "lote-elegido" (el efecto de limpieza se
    // frena mientras cargando), pero lo que importa acá es que Guardar se
    // bloquea de nuevo pese a que HABÍA un lote elegido.
    await screen.findByText("Verificando lotes…");
    expect(screen.getByRole("button", { name: "Guardar registro" }).disabled).toBe(true);
  });
});

describe("TabPacientes -- picker de MIBG: vacío real", () => {
  test("cargando=false y sin lotes -- mensaje claro de que no hay disponibles", async () => {
    const mibgLotesMod = await import("../../services/firestore/mibgLotes.js");
    vi.spyOn(mibgLotesMod, "listenMibgLotes").mockImplementation((cb) => listenerCon(cb, []));

    const user = userEvent.setup();
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await llegarAFormMibg(user, "900003");

    expect(await screen.findByText(/No hay lotes de MIBG disponibles/)).toBeTruthy();
    expect(screen.queryByText("Verificando lotes…")).toBeNull();
  });
});

describe("TabPacientes -- picker de MIBG: aviso de no-verificable", () => {
  test("lote no-verificable: aviso visible y claro, nunca aparece como opción elegible", async () => {
    const mibgLotesMod = await import("../../services/firestore/mibgLotes.js");
    vi.spyOn(mibgLotesMod, "listenMibgLotes").mockImplementation((cb) => listenerCon(cb, [loteMibgBase("lote-nv", "NOVERIF-1")]));
    vi.spyOn(mibgLotesMod, "estadoPorLoteDosisUnica").mockResolvedValue(
      new Map([["lote-nv", { estado: "no-verificable", uso: null, error: new Error("permission-denied simulado") }]])
    );

    const user = userEvent.setup();
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await llegarAFormMibg(user, "900004");

    expect(await screen.findByText(/no se pud.*verificar/)).toBeTruthy();
    expect(screen.queryByText("NOVERIF-1")).toBeNull();
  });
});

describe("TabPacientes -- picker de MIBG: lote usado que desaparece tras refrescar()", () => {
  test("tras guardar con éxito, el lote usado ya no se ofrece al reabrir el formulario", async () => {
    const mibgLotesMod = await import("../../services/firestore/mibgLotes.js");
    vi.spyOn(mibgLotesMod, "listenMibgLotes").mockImplementation((cb) => listenerCon(cb, [loteMibgBase("lote-refrescar", "REFRESCAR-1")]));
    // Implementación por CONTENIDO (no por orden de llamada global): el hook
    // de Lutecio-177 (candidatos vacíos, se ejecuta en paralelo todo el
    // tiempo) también llama a estadoPorLoteDosisUnica -- mockResolvedValueOnce
    // encadenado se mezclaría con esas llamadas ajenas. Sólo cuenta las
    // llamadas que de verdad incluyen el lote de este test.
    let llamadasConEsteLote = 0;
    vi.spyOn(mibgLotesMod, "estadoPorLoteDosisUnica").mockImplementation(async (lotes) => {
      if (!lotes.some((l) => l.id === "lote-refrescar")) return new Map();
      llamadasConEsteLote++;
      const estado = llamadasConEsteLote === 1 ? "disponible" : "usado";
      return new Map([["lote-refrescar", { estado, uso: estado === "usado" ? { pacienteNombre: "Otro Paciente" } : null, error: null }]]);
    });
    // Explícito, no implícito -- un vi.spyOn SIN restaurar de un test de
    // OTRO describe (ej. "doble clic rápido", que deja esta función
    // devolviendo una promesa que nunca se vuelve a resolver) puede
    // filtrarse igual aunque este describe tenga su propio beforeEach/
    // afterEach con restoreAllMocks (bug real de este archivo encontrado
    // armando este test: colgaba sin razón aparente hasta que esto se hizo
    // explícito acá).
    vi.spyOn(mibgLotesMod, "administrarMibgTransaction").mockResolvedValue({});

    const user = userEvent.setup();
    const onToast = vi.fn();
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={onToast} nav={null} />);
    await llegarAFormMibg(user, "900005");
    await user.selectOptions(labelInput("Lote de MIBG disponible"), "lote-refrescar");
    await user.type(labelInput("Dosis administrada (mCi)"), "5");
    await user.click(screen.getByRole("button", { name: "Guardar registro" }));
    await vi.waitFor(() => expect(onToast).toHaveBeenCalledWith("MIBG registrado — consultalo en la pestaña Gestión I-131"), { timeout: 3000 });

    // La segunda llamada (con ESTE lote) es refrescar() -- confirma que se disparó.
    await vi.waitFor(() => expect(llamadasConEsteLote).toBe(2));

    await llegarAFormMibg(user, "900006");
    await screen.findByText(/No hay lotes de MIBG disponibles/);
    expect(screen.queryByText("REFRESCAR-1")).toBeNull();
  });
});

describe("TabPacientes -- picker de MIBG: la selección se limpia si el lote deja de estar disponible", () => {
  // OJO -- leer el .value del <select> NO alcanza acá: el DOM resetea el
  // value a "" en cuanto el valor controlado no matchea NINGUNA <option>
  // existente, sin importar si el estado interno (mibgLoteSeleccionado) de
  // verdad se limpió o quedó colgado en "lote-se-va" -- en los dos casos el
  // <select> se ve igual (muestra la primera opción, "Seleccionar lote...").
  // Encontrado armando este test: con el efecto de limpieza DESACTIVADO a
  // mano, el assert sobre .value pasaba igual, sin detectar nada. El chequeo
  // real: completar el resto del formulario ANTES de que el lote
  // desaparezca, y mirar el disabled de Guardar -- si mibgLoteSeleccionado
  // sigue siendo la string vieja (truthy, aunque inválida), Guardar quedaría
  // HABILITADO; si se limpió a "", queda deshabilitado.
  test("el lote elegido desaparece del conjunto de candidatos -- Guardar se bloquea (la selección interna se limpió, no sólo el <select> visual)", async () => {
    const mibgLotesMod = await import("../../services/firestore/mibgLotes.js");
    let emitirLotes;
    vi.spyOn(mibgLotesMod, "listenMibgLotes").mockImplementation((cb) => {
      emitirLotes = cb;
      cb([loteMibgBase("lote-se-va", "SEVA-1")]);
      return () => {};
    });

    const user = userEvent.setup();
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await llegarAFormMibg(user, "900007");
    await user.selectOptions(labelInput("Lote de MIBG disponible"), "lote-se-va");
    await user.type(labelInput("Dosis administrada (mCi)"), "5"); // completo ANTES de que el lote desaparezca
    expect(screen.getByRole("button", { name: "Guardar registro" }).disabled).toBe(false);

    // El lote desaparece del listener (otra técnica lo movió/usó un instante
    // antes, el conjunto de candidatos cambia) -- useLotesDisponibles
    // recalcula solo, y el efecto de "limpiar selección" la vacía.
    await act(async () => { emitirLotes([]); });
    await vi.waitFor(() => expect(screen.queryByText(/No hay lotes de MIBG disponibles/)).toBeTruthy());

    // Un render más -- el efecto de limpieza corre DESPUÉS del render que
    // muestra "No hay lotes" (cargando=false), su propio setMibgLoteSeleccionado("")
    // todavía puede no haberse reflejado en el DOM en el instante exacto del
    // assert anterior.
    await vi.waitFor(() => expect(screen.getByRole("button", { name: "Guardar registro" }).disabled).toBe(true));
  });
});

// Punto 1 (Pablo): sin esto, useLotesDisponibles corría SIEMPRE que la
// pantalla estaba montada, aunque nadie hubiera abierto el form o estuviera
// en Tc-99m -- ~446 lecturas puntuales por cada apertura real de la pestaña.
describe("TabPacientes -- picker MIBG/Lutecio: SIN candidatos cuando el form correspondiente no está abierto", () => {
  // El hook SIGUE llamando a estadoPorLoteDosisUnica al montar (siempre lo
  // hizo, ver useLotesDisponibles.js) -- lo que cambia es CON QUÉ: antes
  // recibía los 2 lotes reales (172+154 candidatos reales en staging,
  // ~446 lecturas); con SIN_CANDIDATOS recibe un array vacío, así que la
  // llamada es instantánea y de CERO lecturas puntuales (el loop interno
  // sobre `lotes` nunca itera). Por eso el assert es "con array vacío", no
  // "nunca se llama" -- esto último sería falso y un test así fallaría
  // siempre, sin reflejar la mejora real.
  test("form cerrado (pantalla recién montada): estadoPorLoteDosisUnica sólo se llama con un array VACÍO (cero lecturas)", async () => {
    const mibgLotesMod = await import("../../services/firestore/mibgLotes.js");
    vi.spyOn(mibgLotesMod, "listenMibgLotes").mockImplementation((cb) => listenerCon(cb, [loteMibgBase("lote-x", "X-1"), loteLutecioBase("lote-y", "Y-1")]));
    const espia = vi.spyOn(mibgLotesMod, "estadoPorLoteDosisUnica");

    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await screen.findByText("+ Manual");
    await act(async () => { await Promise.resolve(); });

    expect(espia.mock.calls.length).toBeGreaterThan(0);
    for (const [lotesPasados] of espia.mock.calls) expect(lotesPasados).toEqual([]);
  });

  test("form abierto pero en Tc-99m (tipo por defecto, ni MIBG ni Lutecio): estadoPorLoteDosisUnica sólo se llama con un array VACÍO", async () => {
    const mibgLotesMod = await import("../../services/firestore/mibgLotes.js");
    vi.spyOn(mibgLotesMod, "listenMibgLotes").mockImplementation((cb) => listenerCon(cb, [loteMibgBase("lote-x", "X-1"), loteLutecioBase("lote-y", "Y-1")]));
    const espia = vi.spyOn(mibgLotesMod, "estadoPorLoteDosisUnica");

    const user = userEvent.setup();
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await user.click(await screen.findByText("+ Manual")); // Tc-99m es el default, no se toca nada más
    await act(async () => { await Promise.resolve(); });

    expect(espia.mock.calls.length).toBeGreaterThan(0);
    for (const [lotesPasados] of espia.mock.calls) expect(lotesPasados).toEqual([]);
  });
});

// Punto 2 (Pablo): si la transacción falla porque el lote ya estaba usado,
// el picker no debe seguir ofreciéndolo -- refrescar() también en el .catch.
describe("TabPacientes -- refrescar() tras un error (lote ya usado) -- MIBG y Lutecio-177", () => {
  test("MIBG: si la transacción falla, refrescar() se dispara igual", async () => {
    const mibgLotesMod = await import("../../services/firestore/mibgLotes.js");
    vi.spyOn(mibgLotesMod, "listenMibgLotes").mockImplementation((cb) => listenerCon(cb, [loteMibgBase("lote-mibg-catch", "CATCH-1")]));
    let llamadas = 0;
    vi.spyOn(mibgLotesMod, "estadoPorLoteDosisUnica").mockImplementation(async (lotes) => {
      if (!lotes.some((l) => l.id === "lote-mibg-catch")) return new Map();
      llamadas++;
      return new Map([["lote-mibg-catch", { estado: "disponible", uso: null, error: null }]]);
    });
    vi.spyOn(mibgLotesMod, "administrarMibgTransaction").mockRejectedValueOnce(new Error("Este lote ya fue administrado a otro paciente -- elegí otro."));

    const user = userEvent.setup();
    const onToast = vi.fn();
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={onToast} nav={null} />);
    await llegarAFormMibg(user, "900013");
    await user.selectOptions(labelInput("Lote de MIBG disponible"), "lote-mibg-catch");
    await user.type(labelInput("Dosis administrada (mCi)"), "5");
    await user.click(screen.getByRole("button", { name: "Guardar registro" }));
    await vi.waitFor(() => expect(onToast).toHaveBeenCalledWith(expect.stringContaining("ya fue administrado"), "error"), { timeout: 3000 });

    await vi.waitFor(() => expect(llamadas).toBe(2)); // la segunda llamada (con este lote) es refrescar() tras el error
  });

  test("Lutecio-177: si la transacción falla, refrescar() se dispara igual", async () => {
    const mibgLotesMod = await import("../../services/firestore/mibgLotes.js");
    vi.spyOn(mibgLotesMod, "listenMibgLotes").mockImplementation((cb) => listenerCon(cb, [loteLutecioBase("lote-lu-catch", "LU-CATCH-1")]));
    let llamadas = 0;
    vi.spyOn(mibgLotesMod, "estadoPorLoteDosisUnica").mockImplementation(async (lotes) => {
      if (!lotes.some((l) => l.id === "lote-lu-catch")) return new Map();
      llamadas++;
      return new Map([["lote-lu-catch", { estado: "disponible", uso: null, error: null }]]);
    });
    vi.spyOn(mibgLotesMod, "administrarLutecioTransaction").mockRejectedValueOnce(new Error("Este lote ya fue administrado a otro paciente -- elegí otro."));

    const user = userEvent.setup();
    const onToast = vi.fn();
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={onToast} nav={null} />);
    await llegarAFormLutecio(user, "900014");
    await user.selectOptions(labelInput("Lote de Lutecio-177 disponible"), "lote-lu-catch");
    await user.type(labelInput("Dosis administrada (mCi)"), "1.5");
    await user.click(screen.getByRole("button", { name: "Guardar registro" }));
    await vi.waitFor(() => expect(onToast).toHaveBeenCalledWith(expect.stringContaining("ya fue administrado"), "error"), { timeout: 3000 });

    await vi.waitFor(() => expect(llamadas).toBe(2));
  });
});

// Punto 3 (Pablo): equivalentes de Lutecio-177 a los 7 tests de MIBG --
// mismo hook, mismo wiring, misma clase de bug si algo se rompe.
describe("TabPacientes -- picker de Lutecio-177: guardar bloqueado mientras carga (con lote ya elegido)", () => {
  test("con un lote YA elegido: un recálculo nuevo en vuelo igual bloquea Guardar", async () => {
    const mibgLotesMod = await import("../../services/firestore/mibgLotes.js");
    let emitirLotes;
    vi.spyOn(mibgLotesMod, "listenMibgLotes").mockImplementation((cb) => {
      emitirLotes = cb;
      cb([loteLutecioBase("lote-lu-elegido", "LU-ELEGIDO-1")]);
      return () => {};
    });
    vi.spyOn(mibgLotesMod, "estadoPorLoteDosisUnica").mockImplementation(async (lotes) => {
      if (!lotes.some((l) => l.id === "lote-lu-elegido")) return new Map();
      if (lotes.length === 1) return new Map([["lote-lu-elegido", { estado: "disponible", uso: null, error: null }]]);
      return new Promise(() => {}); // el conjunto cambió -- esta corrida queda en vuelo
    });

    const user = userEvent.setup();
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await llegarAFormLutecio(user, "900009");
    await user.selectOptions(labelInput("Lote de Lutecio-177 disponible"), "lote-lu-elegido");
    await user.type(labelInput("Dosis administrada (mCi)"), "1.5");
    expect(screen.getByRole("button", { name: "Guardar registro" }).disabled).toBe(false);

    await act(async () => { emitirLotes([loteLutecioBase("lote-lu-elegido", "LU-ELEGIDO-1"), loteLutecioBase("lote-lu-nuevo", "LU-NUEVO-1")]); });

    await screen.findByText("Verificando lotes…");
    expect(screen.getByRole("button", { name: "Guardar registro" }).disabled).toBe(true);
  });
});

describe("TabPacientes -- picker de Lutecio-177: la selección se limpia si el lote deja de estar disponible", () => {
  // Mismo motivo que el test equivalente de MIBG -- leer .value del
  // <select> no distingue "se limpió" de "quedó colgada" (el DOM resetea
  // el value visual en los dos casos, por no matchear ninguna <option>).
  // El chequeo real es el disabled de Guardar, con el resto del formulario
  // ya completo ANTES de que el lote desaparezca.
  test("el lote elegido desaparece del conjunto de candidatos -- Guardar se bloquea (la selección interna se limpió)", async () => {
    const mibgLotesMod = await import("../../services/firestore/mibgLotes.js");
    let emitirLotes;
    vi.spyOn(mibgLotesMod, "listenMibgLotes").mockImplementation((cb) => {
      emitirLotes = cb;
      cb([loteLutecioBase("lote-lu-se-va", "LU-SEVA-1")]);
      return () => {};
    });

    const user = userEvent.setup();
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await llegarAFormLutecio(user, "900010");
    await user.selectOptions(labelInput("Lote de Lutecio-177 disponible"), "lote-lu-se-va");
    await user.type(labelInput("Dosis administrada (mCi)"), "1.5");
    expect(screen.getByRole("button", { name: "Guardar registro" }).disabled).toBe(false);

    await act(async () => { emitirLotes([]); });
    await vi.waitFor(() => expect(screen.queryByText(/No hay lotes de Lutecio-177 disponibles/)).toBeTruthy());

    await vi.waitFor(() => expect(screen.getByRole("button", { name: "Guardar registro" }).disabled).toBe(true));
  });
});

describe("TabPacientes -- picker de Lutecio-177: lote usado que desaparece tras refrescar() (éxito)", () => {
  test("tras guardar con éxito, el lote usado ya no se ofrece al reabrir el formulario", async () => {
    const mibgLotesMod = await import("../../services/firestore/mibgLotes.js");
    vi.spyOn(mibgLotesMod, "listenMibgLotes").mockImplementation((cb) => listenerCon(cb, [loteLutecioBase("lote-lu-refrescar", "LU-REFRESCAR-1")]));
    let llamadasConEsteLote = 0;
    vi.spyOn(mibgLotesMod, "estadoPorLoteDosisUnica").mockImplementation(async (lotes) => {
      if (!lotes.some((l) => l.id === "lote-lu-refrescar")) return new Map();
      llamadasConEsteLote++;
      const estado = llamadasConEsteLote === 1 ? "disponible" : "usado";
      return new Map([["lote-lu-refrescar", { estado, uso: estado === "usado" ? { pacienteNombre: "Otro Paciente" } : null, error: null }]]);
    });
    vi.spyOn(mibgLotesMod, "administrarLutecioTransaction").mockResolvedValue({});

    const user = userEvent.setup();
    const onToast = vi.fn();
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={onToast} nav={null} />);
    await llegarAFormLutecio(user, "900011");
    await user.selectOptions(labelInput("Lote de Lutecio-177 disponible"), "lote-lu-refrescar");
    await user.type(labelInput("Dosis administrada (mCi)"), "1.5");
    await user.click(screen.getByRole("button", { name: "Guardar registro" }));
    await vi.waitFor(() => expect(onToast).toHaveBeenCalledWith("Lutecio-177 registrado — consultalo en Libro 4"), { timeout: 3000 });
    await vi.waitFor(() => expect(llamadasConEsteLote).toBe(2));

    await llegarAFormLutecio(user, "900012");
    await screen.findByText(/No hay lotes de Lutecio-177 disponibles/);
    expect(screen.queryByText("LU-REFRESCAR-1")).toBeNull();
  });
});

// Punto A (Pablo): admin con sedeAuditando distinta de usuario.sede -- los
// pickers no lanzan ninguna lectura y muestran un único aviso fijo, sin Sel
// ni "no hay lotes disponibles" (sería falso en este caso: no es que no
// haya lotes, es que no se puede ofrecer ningún picker real para la sede de
// trabajo mientras se está auditando otra).
const usuarioAdminOtraSede = { ...usuario, sede: "central", sedeAuditando: "italiano" };

describe("TabPacientes -- admin auditando sede distinta de la propia: picker MIBG", () => {
  test("no lanza ninguna lectura puntual, muestra el aviso fijo, sin Sel ni 'no hay lotes'", async () => {
    const mibgLotesMod = await import("../../services/firestore/mibgLotes.js");
    vi.spyOn(mibgLotesMod, "listenMibgLotes").mockImplementation((cb) => listenerCon(cb, [loteMibgBase("lote-x", "X-1")]));
    const espia = vi.spyOn(mibgLotesMod, "estadoPorLoteDosisUnica");

    const user = userEvent.setup();
    render(<TabPacientes catalogo={catalogo} usuario={usuarioAdminOtraSede} esAdmin={true} onToast={vi.fn()} nav={null} />);
    await llegarAFormMibg(user, "900015");

    expect(await screen.findByText(/Estás auditando/)).toBeTruthy();
    expect(screen.queryByText("Lote de MIBG disponible")).toBeNull();
    expect(screen.queryByText(/No hay lotes de MIBG disponibles/)).toBeNull();
    expect(screen.queryByText("Verificando lotes…")).toBeNull();
    for (const [lotesPasados] of espia.mock.calls) expect(lotesPasados).toEqual([]);
  });
});

describe("TabPacientes -- admin auditando sede distinta de la propia: picker Lutecio-177", () => {
  test("no lanza ninguna lectura puntual, muestra el aviso fijo, sin Sel ni 'no hay lotes'", async () => {
    const mibgLotesMod = await import("../../services/firestore/mibgLotes.js");
    vi.spyOn(mibgLotesMod, "listenMibgLotes").mockImplementation((cb) => listenerCon(cb, [loteLutecioBase("lote-y", "Y-1")]));
    const espia = vi.spyOn(mibgLotesMod, "estadoPorLoteDosisUnica");

    const user = userEvent.setup();
    render(<TabPacientes catalogo={catalogo} usuario={usuarioAdminOtraSede} esAdmin={true} onToast={vi.fn()} nav={null} />);
    await llegarAFormLutecio(user, "900017");

    expect(await screen.findByText(/Estás auditando/)).toBeTruthy();
    expect(screen.queryByText("Lote de Lutecio-177 disponible")).toBeNull();
    expect(screen.queryByText(/No hay lotes de Lutecio-177 disponibles/)).toBeNull();
    expect(screen.queryByText("Verificando lotes…")).toBeNull();
    for (const [lotesPasados] of espia.mock.calls) expect(lotesPasados).toEqual([]);
  });
});

}); // cierra "TabPacientes -- paso 5: picker MIBG/Lutecio con useLotesDisponibles"

// Paso B1 (9/11, decisión de Pablo): nombres de pacientes en MAYÚSCULA
// COMPLETA. El valor crudo tipeado NUNCA se transforma en onChange (sólo se
// VE en mayúscula por CSS, className="uppercase") -- normalizarNombrePaciente
// (trim + colapso de espacios + mayúscula con locale "es") corre recién en
// onBlur, y de nuevo en guardar() como red de seguridad para el caso en que
// el campo nunca llegó a perder el foco antes de guardar.
describe("TabPacientes -- normalización de nombre de paciente en MAYÚSCULA (paso B1)", () => {
  beforeEach(() => {
    catalogo.stock.central.mibi = [{ lote: "LOTE-NOMBRE", cantidad: 10, vencimiento: "2026-12-31" }];
    marcacionesHoyParaTest = [{ id: "m1", farmId: "mibi", lote: "LOTE-NOMBRE", fecha: new Date() }];
  });
  afterEach(() => {
    catalogo.stock.central.mibi = [];
    marcacionesHoyParaTest = [];
    marcacionesHoyCallbacks = [];
  });

  async function llegarAFormularioConFichaOk(user, numeroFicha) {
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await user.click(await screen.findByText("+ Manual"));
    const fichaInput = labelInput("N° de Ficha");
    await user.type(fichaInput, numeroFicha);
    fichaInput.blur();
    await screen.findByText("Verificando N° de Ficha...");
    await act(async () => {
      resolverFichaIntentoDeferido.resolver({ intento: "1" });
      await resolverFichaIntentoDeferido.promesa;
    });
  }

  test("mientras se tipea, el valor crudo NO se transforma (se ve en mayúscula sólo por CSS)", async () => {
    const user = userEvent.setup();
    await llegarAFormularioConFichaOk(user, "900101");
    const nombreInput = labelInput("Apellido y nombre");

    await user.type(nombreInput, "maría   josé");
    // Mutación: si normalizarNombrePaciente se aplicara en onChange, el
    // valor ya estaría recortado/colapsado/en mayúscula ACÁ, antes de salir
    // del campo -- este assert tiene que fallar si eso pasa.
    expect(nombreInput.value).toBe("maría   josé");
    expect(nombreInput.className).toContain("uppercase");
  });

  test("'García Núñez' -> blur -> 'GARCÍA NÚÑEZ' (acentos y ñ se conservan)", async () => {
    const user = userEvent.setup();
    await llegarAFormularioConFichaOk(user, "900102");
    const nombreInput = labelInput("Apellido y nombre");

    await user.type(nombreInput, "García Núñez");
    fireEvent.blur(nombreInput);
    expect(nombreInput.value).toBe("GARCÍA NÚÑEZ");
  });

  test("'  maría   josé ' -> blur -> 'MARÍA JOSÉ' (recorta puntas y colapsa espacios dobles)", async () => {
    const user = userEvent.setup();
    await llegarAFormularioConFichaOk(user, "900103");
    const nombreInput = labelInput("Apellido y nombre");

    fireEvent.input(nombreInput, { target: { value: "  maría   josé " } });
    fireEvent.blur(nombreInput);
    expect(nombreInput.value).toBe("MARÍA JOSÉ");
  });

  test("guardar() normaliza aunque el campo nunca haya pasado por blur (mutación: sacar la normalización de guardar() rompe este test)", async () => {
    const { addActaPaciente } = await import("../../services/firestore/actas.js");
    const user = userEvent.setup();
    await llegarAFormularioConFichaOk(user, "900104");

    await user.type(labelInput("DNI"), "30111222");
    await user.selectOptions(labelInput("Radiofármaco utilizado"), "mibi");
    await elegirLotePorTexto(user, "LOTE-NOMBRE");
    await user.selectOptions(labelInput("Estudio"), "Ecografía");
    await user.type(labelInput("Dosis administrada (mCi)"), "10");
    await user.selectOptions(labelInput("Sitio de inyección"), "DMD");

    // fireEvent.input (no userEvent.type + blur): deja cargado el nombre sin
    // disparar el evento blur de React en ningún momento -- el caso real
    // que guardar() tiene que seguir cubriendo igual.
    const nombreInput = labelInput("Apellido y nombre");
    fireEvent.input(nombreInput, { target: { value: "ana   gomez" } });
    expect(nombreInput.value).toBe("ana   gomez");

    // fireEvent.click (no userEvent.click): dispara el onClick de React sin
    // simular el cambio de foco que un click real movería -- nombreInput
    // sigue sin haber pasado por blur en ningún momento de este test.
    fireEvent.click(screen.getByRole("button", { name: "Guardar registro" }));
    await vi.waitFor(() => expect(addActaPaciente).toHaveBeenCalledTimes(1));
    expect(addActaPaciente.mock.calls[0][0].pacienteNombre).toBe("ANA GOMEZ");
  });
});

// "Sitio de inyección" (9/11, decisión de Pablo): obligatorio de ahora en
// adelante para Tc-99m/MIBG/Lutecio-177, NUNCA para I-131 oral. Sólo
// cliente -- firestore.rules queda sin tocar (ver Paso 0 del pedido: las
// reglas actuales ya aceptan un campo extra no declarado).
describe("TabPacientes -- sitio de inyección", () => {
  const admin = { nombre: "Admin Test", email: "admin@test.local", sede: "central", sedeAuditando: "central" };

  beforeEach(() => {
    catalogo.stock.central.mibi = [{ lote: "LOTE-SITIO", cantidad: 10, vencimiento: "2026-12-31" }];
    marcacionesHoyParaTest = [{ id: "m1", farmId: "mibi", lote: "LOTE-SITIO", fecha: new Date() }];
  });
  afterEach(() => {
    catalogo.stock.central.mibi = [];
    marcacionesHoyParaTest = [];
    marcacionesHoyCallbacks = [];
    actasParaListado = [];
    actasI131PorTipo = {};
    actasI131Callbacks = {};
  });

  async function llegarAFormConFichaOk(user, numeroFicha, usuarioDeTest = usuario) {
    render(<TabPacientes catalogo={catalogo} usuario={usuarioDeTest} esAdmin={usuarioDeTest === admin} onToast={vi.fn()} nav={null} />);
    await user.click(await screen.findByText("+ Manual"));
    const fichaInput = labelInput("N° de Ficha");
    await user.type(fichaInput, numeroFicha);
    fichaInput.blur();
    await screen.findByText("Verificando N° de Ficha...");
    await act(async () => {
      resolverFichaIntentoDeferido.resolver({ intento: "1" });
      await resolverFichaIntentoDeferido.promesa;
    });
  }

  async function completarTc99mBasico(user, { dni = "30111222" } = {}) {
    await user.type(labelInput("Apellido y nombre"), "Paciente Sitio Test");
    await user.type(labelInput("DNI"), dni);
    await user.selectOptions(labelInput("Radiofármaco utilizado"), "mibi");
    await elegirLotePorTexto(user, "LOTE-SITIO");
    await user.selectOptions(labelInput("Estudio"), "Ecografía");
    await user.type(labelInput("Dosis administrada (mCi)"), "10");
  }

  test("Tc-99m sin sitio de inyección: Guardar queda deshabilitado y no guarda", async () => {
    const { addActaPaciente } = await import("../../services/firestore/actas.js");
    const user = userEvent.setup();
    await llegarAFormConFichaOk(user, "800001");
    await completarTc99mBasico(user);

    const boton = screen.getByRole("button", { name: "Guardar registro" });
    expect(boton.disabled).toBe(true);
    fireEvent.click(boton);
    expect(addActaPaciente).not.toHaveBeenCalled();
  });

  test("Tc-99m con sitio de inyección: guarda y el payload trae sitioInyeccion", async () => {
    const { addActaPaciente } = await import("../../services/firestore/actas.js");
    const user = userEvent.setup();
    await llegarAFormConFichaOk(user, "800002");
    await completarTc99mBasico(user, { dni: "30111223" });
    await user.selectOptions(labelInput("Sitio de inyección"), "DMD");

    await user.click(screen.getByRole("button", { name: "Guardar registro" }));
    await vi.waitFor(() => expect(addActaPaciente).toHaveBeenCalledTimes(1));
    expect(addActaPaciente.mock.calls[0][0].sitioInyeccion).toBe("DMD");
    expect(addActaPaciente.mock.calls[0][0]).not.toHaveProperty("sitioInyeccionOtro");
  });

  test("OTRO sin '¿Cuál?': Guardar queda deshabilitado", async () => {
    const { addActaPaciente } = await import("../../services/firestore/actas.js");
    const user = userEvent.setup();
    await llegarAFormConFichaOk(user, "800003");
    await completarTc99mBasico(user, { dni: "30111224" });
    await user.selectOptions(labelInput("Sitio de inyección"), "OTRO");

    const boton = screen.getByRole("button", { name: "Guardar registro" });
    expect(boton.disabled).toBe(true);
    fireEvent.click(boton);
    expect(addActaPaciente).not.toHaveBeenCalled();
  });

  test("OTRO con texto en '¿Cuál?': guarda y manda sitioInyeccionOtro", async () => {
    const { addActaPaciente } = await import("../../services/firestore/actas.js");
    const user = userEvent.setup();
    await llegarAFormConFichaOk(user, "800004");
    await completarTc99mBasico(user, { dni: "30111225" });
    await user.selectOptions(labelInput("Sitio de inyección"), "OTRO");
    await user.type(labelInput("¿Cuál?"), "Vena yugular externa");

    await user.click(screen.getByRole("button", { name: "Guardar registro" }));
    await vi.waitFor(() => expect(addActaPaciente).toHaveBeenCalledTimes(1));
    expect(addActaPaciente.mock.calls[0][0].sitioInyeccion).toBe("OTRO");
    expect(addActaPaciente.mock.calls[0][0].sitioInyeccionOtro).toBe("Vena yugular externa");
  });

  test("I-131 (Captación, no MIBG): el campo no aparece y el payload NO trae sitioInyeccion", async () => {
    const { addActaI131Captacion } = await import("../../services/firestore/actas.js");
    const user = userEvent.setup();
    render(<TabPacientes catalogo={catalogo} usuario={usuarioConAccesoI131} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await user.click(await screen.findByText("+ Manual"));
    const fichaInput = labelInput("N° de Ficha");
    await user.type(fichaInput, "800005");
    fichaInput.blur();
    await screen.findByText("Verificando N° de Ficha...");
    await act(async () => {
      resolverFichaIntentoDeferido.resolver({ intento: "1" });
      await resolverFichaIntentoDeferido.promesa;
    });
    await user.type(labelInput("Apellido y nombre"), "Paciente I131 Sitio");
    await user.type(labelInput("DNI"), "30111226");
    await user.click(screen.getByText("¿Es un caso distinto a Tc-99m?"));
    await user.selectOptions(labelInput("Isótopo"), "i131");
    await user.selectOptions(labelInput("Tipo de registro"), "captacion");

    expect(screen.queryByText("Sitio de inyección")).toBeNull();

    await user.type(labelInput("Actividad administrada (µCi)"), "10");
    await user.click(screen.getByRole("button", { name: "Guardar registro" }));
    await vi.waitFor(() => expect(addActaI131Captacion).toHaveBeenCalledTimes(1));
    expect(addActaI131Captacion.mock.calls[0][0]).not.toHaveProperty("sitioInyeccion");
  });

  test("alta nueva ('+ Manual'): el select de sitio NO ofrece 'No registrado'", async () => {
    const user = userEvent.setup();
    await llegarAFormConFichaOk(user, "800006");
    expect(screen.queryByRole("option", { name: "No registrado" })).toBeNull();
  });

  // Fixture de MIBG vieja (sin sitioInyeccion) para los tests de recarga --
  // ver confirmarAnulacion en TabPacientes.jsx (el flujo detectado, ver
  // reporte: precarga desde una acta real que se está anulando).
  function actaMibgVieja(overrides = {}) {
    return {
      id: "acta-mibg-vieja", tipo: "i131_mibg", sedeId: "central",
      pacienteFicha: "500", pacienteNombre: "PACIENTE MIBG VIEJO", pacienteDni: "5551111",
      fecha: new Date(), mibgLoteId: "lote-mibg-recarga", actividadCalibrada: 20, actividadAdministrada: 15,
      usuarioNombre: "Tec",
      ...overrides,
    };
  }

  async function abrirAnularYConfirmar(user) {
    const botonesAnular = await screen.findAllByRole("button", { name: "Anular" });
    await user.click(botonesAnular[0]);
    await user.type(labelInput("Motivo de la anulación (obligatorio)"), "Test sitio");
    // Paso T (19/11): todos los llamadores de este helper esperan que se
    // reabra el formulario precargado después -- "Error de carga" (nunca
    // "Estudio no realizado", que no reabre nada, ver tipoAnulacion_*.test.jsx).
    await user.click(screen.getByRole("button", { name: "Error de carga (mismo paciente)" }));
    await user.click(screen.getByRole("button", { name: "Confirmar anulación" }));
    // confirmarAnulacion dispara resolverYSetFichaEstado (mismo mock
    // deferido que la verificación de Ficha en "+ Manual") -- sin
    // resolverlo, fichaEstado queda en "verificando" y Guardar sigue
    // bloqueado por ESE motivo, sin importar el sitio de inyección.
    await screen.findByText("Nuevo registro de paciente");
    await act(async () => {
      resolverFichaIntentoDeferido.resolver({ intento: "2" });
      await resolverFichaIntentoDeferido.promesa;
    });
  }

  test("recarga de acta MIBG vieja (sin sitioInyeccion): el select SÍ ofrece 'No registrado', y guarda con NR", async () => {
    const mibgLotesMod = await import("../../services/firestore/mibgLotes.js");
    vi.spyOn(mibgLotesMod, "listenMibgLotes").mockImplementation((cb) => listenerCon(cb, [
      { id: "lote-mibg-recarga", sedeId: "central", isotopoId: "mibg", numeroLote: "NR-1", proveedor: "IPEN", actividadCalibrada: 20, volumen: 2, fechaHoraCalibracion: new Date(), fecha: new Date() },
    ]));
    vi.spyOn(mibgLotesMod, "administrarMibgTransaction").mockResolvedValueOnce();
    const { anularActaTransaction } = await import("../../services/firestore/actas.js");

    actasI131PorTipo.i131_mibg = [actaMibgVieja()];
    const user = userEvent.setup();
    render(<TabPacientes catalogo={catalogo} usuario={admin} esAdmin onToast={vi.fn()} nav={null} />);

    await abrirAnularYConfirmar(user);
    expect(anularActaTransaction).toHaveBeenCalled();

    expect(screen.getByRole("option", { name: "No registrado" })).toBeTruthy();
    await user.selectOptions(labelInput("Sitio de inyección"), "NR");

    await user.click(screen.getByRole("button", { name: "Guardar registro" }));
    await vi.waitFor(() => expect(mibgLotesMod.administrarMibgTransaction).toHaveBeenCalledTimes(1));
    expect(mibgLotesMod.administrarMibgTransaction.mock.calls[0][1].sitioInyeccion).toBe("NR");
  });

  test("después de una recarga de acta vieja, abrir '+ Manual' no ofrece 'No registrado' (el flag se resetea)", async () => {
    actasI131PorTipo.i131_mibg = [actaMibgVieja()];
    const user = userEvent.setup();
    render(<TabPacientes catalogo={catalogo} usuario={admin} esAdmin onToast={vi.fn()} nav={null} />);

    await abrirAnularYConfirmar(user);
    expect(screen.getByRole("option", { name: "No registrado" })).toBeTruthy();

    // Cancelar (limpiarForm) y abrir un alta nueva -- NR no tiene que seguir
    // ofrecido.
    await user.click(screen.getByRole("button", { name: "Cancelar" }));
    await user.click(await screen.findByText("+ Manual"));
    expect(screen.queryByRole("option", { name: "No registrado" })).toBeNull();
  });

  test("recarga de acta MIBG que YA trae sitioInyeccion: precarga el sitio y no ofrece NR", async () => {
    const mibgLotesMod = await import("../../services/firestore/mibgLotes.js");
    vi.spyOn(mibgLotesMod, "listenMibgLotes").mockImplementation((cb) => listenerCon(cb, [
      { id: "lote-mibg-recarga", sedeId: "central", isotopoId: "mibg", numeroLote: "NR-2", proveedor: "IPEN", actividadCalibrada: 20, volumen: 2, fechaHoraCalibracion: new Date(), fecha: new Date() },
    ]));

    actasI131PorTipo.i131_mibg = [actaMibgVieja({ id: "acta-mibg-con-sitio", sitioInyeccion: "PCD" })];
    const user = userEvent.setup();
    render(<TabPacientes catalogo={catalogo} usuario={admin} esAdmin onToast={vi.fn()} nav={null} />);

    await abrirAnularYConfirmar(user);

    expect(labelInput("Sitio de inyección").value).toBe("PCD");
    expect(screen.queryByRole("option", { name: "No registrado" })).toBeNull();
  });

  // Defensa de guardar() (no sólo el estado del select): un caso real puede
  // dejar sitioInyeccion="NR" sin permiso -- escanear una pulsera (QRScanner)
  // MIENTRAS se está corrigiendo una acta vieja con NR ya elegido resetea
  // permiteSitioNR a false (handleQRResult) sin tocar sitioInyeccion. Ver el
  // mock de QRScanner al principio del archivo (el botón "MOCK escanear"
  // invoca onResult con un QR inválido, que de cualquier forma resetea
  // permiteSitioNR -- ver handleQRResult en TabPacientes.jsx).
  test("interrupción por QR durante una recarga con NR seleccionado: Guardar queda deshabilitado (el select no es la única barrera)", async () => {
    const mibgLotesMod = await import("../../services/firestore/mibgLotes.js");
    vi.spyOn(mibgLotesMod, "listenMibgLotes").mockImplementation((cb) => listenerCon(cb, [
      { id: "lote-mibg-recarga", sedeId: "central", isotopoId: "mibg", numeroLote: "NR-3", proveedor: "IPEN", actividadCalibrada: 20, volumen: 2, fechaHoraCalibracion: new Date(), fecha: new Date() },
    ]));
    actasI131PorTipo.i131_mibg = [actaMibgVieja()];
    const user = userEvent.setup();
    render(<TabPacientes catalogo={catalogo} usuario={admin} esAdmin onToast={vi.fn()} nav={null} />);

    await abrirAnularYConfirmar(user);
    await user.selectOptions(labelInput("Sitio de inyección"), "NR");
    expect(screen.getByRole("button", { name: "Guardar registro" }).disabled).toBe(false);

    await user.click(screen.getByText("Escanear pulsera"));
    await user.click(screen.getByText("MOCK escanear (QR inválido)"));

    // El QR inválido también dispara precargarSugerenciaFicha (parte de su
    // rama de error) y deja N° de Ficha vacío -- se vuelve a cargar una
    // ficha válida para que lo ÚNICO que pueda seguir bloqueando Guardar
    // sea la desalineación sitio/permiso que este test realmente cubre.
    const fichaInput = labelInput("N° de Ficha");
    await user.type(fichaInput, "501");
    fichaInput.blur();
    await screen.findByText("Verificando N° de Ficha...");
    await act(async () => {
      resolverFichaIntentoDeferido.resolver({ intento: "1" });
      await resolverFichaIntentoDeferido.promesa;
    });

    expect(screen.getByRole("button", { name: "Guardar registro" }).disabled).toBe(true);
  });

  test("CSV de Libro 2: 'Sitio de inyección' con la etiqueta (no el código), antes de las 5 columnas de anulación (Paso CSV, 19/11)", async () => {
    const { descargarArchivo } = await import("../../helpers/descargarArchivo.js");
    // filtroFecha arranca en hoy() -- el acta de hoy con sitioInyeccion
    // "OTRO" + texto libre confirma además que el CSV muestra la etiqueta
    // completa ("Otro: ..."), no el código crudo.
    actasParaListado = [{
      id: "acta-csv", tipo: "paciente", sedeId: "central", pacienteFicha: "900",
      pacienteNombre: "Paciente CSV", pacienteDni: "1234",
      fecha: new Date(), isotopoId: "tc99m", farmId: "mibi", lote: "LOTE-CSV", mciAdministrados: 10,
      sitioInyeccion: "OTRO", sitioInyeccionOtro: "Vena yugular externa",
    }];
    const user = userEvent.setup();
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} nav={null} />);

    await user.click(await screen.findByRole("button", { name: "↓ CSV" }));
    expect(descargarArchivo).toHaveBeenCalledTimes(1);
    const contenido = descargarArchivo.mock.calls[0][0];
    const [header, fila] = contenido.split("\r\n");
    const columnasHeader = header.split("\t");
    const columnasFila = fila.split("\t");

    // "Sitio de inyección" ya no es la ÚLTIMA columna -- quedó 5 posiciones
    // antes del final, seguida de Estado/Tipo/Motivo/Reemplaza/Dosis (vigente).
    const i = columnasHeader.length - 1 - 5;
    expect(columnasHeader[i]).toBe("Sitio de inyección");
    expect(columnasFila[i]).toBe("Otro: Vena yugular externa");
  });

  // Hueco de pruebas real (encontrado investigando el reporte de bug de
  // Pablo en staging, build 4b05843): hasta acá sólo había un test de
  // recarga de acta VIEJA para MIBG -- Tc-99m/Lutecio-177 comparten la
  // misma rama "else" de confirmarAnulacion pero nunca tuvieron su propio
  // test. Corrida de forma aislada, SÍ ofrece NR -- no reproduce el bug
  // reportado (ver reporte para el detalle de qué más se probó).
  test("recarga de acta Tc-99m vieja (sin sitioInyeccion): el select SÍ ofrece 'No registrado'", async () => {
    actasParaListado = [{
      id: "acta-tc99m-vieja", tipo: "paciente", sedeId: "central", pacienteFicha: "600",
      pacienteNombre: "PACIENTE TC99M VIEJO", pacienteDni: "6661111",
      fecha: new Date(), isotopoId: "tc99m", farmId: "mibi", lote: "LOTE-REPRO", mciAdministrados: 10,
      usuarioNombre: "Tec",
      // sin sitioInyeccion -- acta vieja
    }];
    const user = userEvent.setup();
    render(<TabPacientes catalogo={catalogo} usuario={admin} esAdmin onToast={vi.fn()} nav={null} />);

    await abrirAnularYConfirmar(user);

    expect(screen.queryByRole("option", { name: "No registrado" })).toBeTruthy();
  });

  // Misma sesión de página: primero una recarga de acta CON sitio, Cancelar,
  // y DESPUÉS una recarga de acta VIEJA sin sitio -- confirma que el orden
  // de los clics no deja un permiteSitioNR mal seteado de la carga anterior.
  // Tampoco reproduce el bug reportado.
  test("recarga CON sitio + Cancelar, después recarga VIEJA sin sitio, en la misma sesión", async () => {
    actasParaListado = [
      {
        id: "acta-tc99m-con-sitio", tipo: "paciente", sedeId: "central", pacienteFicha: "601",
        pacienteNombre: "PACIENTE CON SITIO", pacienteDni: "6662222",
        fecha: new Date(), isotopoId: "tc99m", farmId: "mibi", lote: "LOTE-REPRO2", mciAdministrados: 10,
        usuarioNombre: "Tec", sitioInyeccion: "PCD",
      },
      {
        id: "acta-tc99m-vieja2", tipo: "paciente", sedeId: "central", pacienteFicha: "602",
        pacienteNombre: "PACIENTE VIEJO 2", pacienteDni: "6663333",
        fecha: new Date(), isotopoId: "tc99m", farmId: "mibi", lote: "LOTE-REPRO2", mciAdministrados: 10,
        usuarioNombre: "Tec",
      },
    ];
    const user = userEvent.setup();
    render(<TabPacientes catalogo={catalogo} usuario={admin} esAdmin onToast={vi.fn()} nav={null} />);

    // actasOrdenadas ordena por ficha DESCENDENTE -- "602" (vieja2) va
    // PRIMERO, "601" (con-sitio) SEGUNDO. El mock de anularActaTransaction
    // no actualiza anulacionesParaTest, así que la lista y el orden de los
    // botones no cambian entre pasos -- se verifica con el nombre precargado.
    const botones = await screen.findAllByRole("button", { name: "Anular" });

    // 1) Anular la que YA trae sitio ("PACIENTE CON SITIO", índice 1).
    await user.click(botones[1]);
    await user.type(labelInput("Motivo de la anulación (obligatorio)"), "Test 1");
    await user.click(screen.getByRole("button", { name: "Error de carga (mismo paciente)" }));
    await user.click(screen.getByRole("button", { name: "Confirmar anulación" }));
    await screen.findByText("Nuevo registro de paciente");
    await act(async () => {
      resolverFichaIntentoDeferido.resolver({ intento: "1" });
      await resolverFichaIntentoDeferido.promesa;
    });
    expect(labelInput("Apellido y nombre").value).toBe("PACIENTE CON SITIO");
    expect(labelInput("Sitio de inyección").value).toBe("PCD");
    expect(screen.queryByRole("option", { name: "No registrado" })).toBeNull();

    // Cancelar.
    await user.click(screen.getByRole("button", { name: "Cancelar" }));

    // 2) Anular la VIEJA, sin sitio ("PACIENTE VIEJO 2", índice 0 -- misma
    // lista, mismo orden, ver nota de arriba).
    await user.click(botones[0]);
    await user.type(labelInput("Motivo de la anulación (obligatorio)"), "Test 2");
    await user.click(screen.getByRole("button", { name: "Error de carga (mismo paciente)" }));
    await user.click(screen.getByRole("button", { name: "Confirmar anulación" }));
    await screen.findByText("Nuevo registro de paciente");
    await act(async () => {
      resolverFichaIntentoDeferido.resolver({ intento: "1" });
      await resolverFichaIntentoDeferido.promesa;
    });
    expect(labelInput("Apellido y nombre").value).toBe("PACIENTE VIEJO 2");

    expect(screen.queryByRole("option", { name: "No registrado" })).toBeTruthy();
  });
});

// Mensaje de error de los 4 flujos OPTIMISTAS de guardar() (bug real
// reportado por Pablo en staging, 19/11): el formulario ya se cierra antes
// de que la promesa resuelva (fire-and-forget, offline-safe, a propósito --
// no se toca), así que si el server rechaza, el .catch tiene que decir QUÉ
// registro falló -- mismo patrón en los 4 (Tc-99m, dosis, diagnóstico,
// barrido), nunca en MIBG/Lutecio-177 (esos SÍ esperan la transacción real
// antes de cerrar, no son optimistas, no se tocan acá).
describe("TabPacientes -- mensaje de error de los 4 flujos optimistas de guardar()", () => {
  beforeEach(() => {
    catalogo.stock.central.mibi = [{ lote: "LOTE-ERR", cantidad: 10, vencimiento: "2026-12-31" }];
    marcacionesHoyParaTest = [{ id: "m1", farmId: "mibi", lote: "LOTE-ERR", fecha: new Date() }];
  });
  afterEach(() => {
    catalogo.stock.central.mibi = [];
    marcacionesHoyParaTest = [];
    marcacionesHoyCallbacks = [];
    actasI131PorTipo = {};
    actasI131Callbacks = {};
  });

  // guardar() llama onToast DOS veces en estos 4 flujos: primero el éxito
  // optimista (síncrono, antes de que la promesa resuelva), después el
  // error real del .catch -- se busca la ÚLTIMA llamada, no la primera.
  function assertMensajeError(onToast, { ficha, nombreMayuscula, original }) {
    expect(onToast).toHaveBeenCalledTimes(2);
    const [msg, tipo, duracion] = onToast.mock.calls[onToast.mock.calls.length - 1];
    expect(msg).toContain(`ficha ${ficha}`);
    expect(msg).toContain(nombreMayuscula);
    expect(msg).toContain("Volvé a cargarla");
    expect(msg).toContain(original);
    expect(tipo).toBe("error");
    expect(duracion).toBe(12000);
  }

  test("Tc-99m (addActaPaciente): el toast de error trae ficha, nombre en MAYÚSCULA y el mensaje original", async () => {
    const actasMod = await import("../../services/firestore/actas.js");
    vi.spyOn(actasMod, "addActaPaciente").mockRejectedValueOnce(new Error("permisos insuficientes"));
    const user = userEvent.setup();
    const onToast = vi.fn();
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={onToast} nav={null} />);
    await user.click(await screen.findByText("+ Manual"));
    const fichaInput = labelInput("N° de Ficha");
    await user.type(fichaInput, "700001");
    fichaInput.blur();
    await screen.findByText("Verificando N° de Ficha...");
    await act(async () => {
      resolverFichaIntentoDeferido.resolver({ intento: "1" });
      await resolverFichaIntentoDeferido.promesa;
    });
    await user.type(labelInput("Apellido y nombre"), "perez pedro");
    await user.type(labelInput("DNI"), "30111222");
    await user.selectOptions(labelInput("Radiofármaco utilizado"), "mibi");
    await elegirLotePorTexto(user, "LOTE-ERR");
    await user.selectOptions(labelInput("Estudio"), "Ecografía");
    await user.type(labelInput("Dosis administrada (mCi)"), "10");
    await user.selectOptions(labelInput("Sitio de inyección"), "DMD");

    await user.click(screen.getByRole("button", { name: "Guardar registro" }));
    await vi.waitFor(() => expect(actasMod.addActaPaciente).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(onToast).toHaveBeenCalledTimes(2));

    assertMensajeError(onToast, { ficha: "700001", nombreMayuscula: "PEREZ PEDRO", original: "permisos insuficientes" });
  });

  test("I-131 'dosis' (Dosis ablativa, addActaI131Ablativa): el toast de error trae ficha, nombre en MAYÚSCULA y el mensaje original", async () => {
    const actasMod = await import("../../services/firestore/actas.js");
    vi.spyOn(actasMod, "addActaI131Ablativa").mockRejectedValueOnce(new Error("permisos insuficientes"));
    const user = userEvent.setup();
    const onToast = vi.fn();
    render(<TabPacientes catalogo={catalogo} usuario={usuarioConAccesoI131} esAdmin={false} onToast={onToast} nav={null} />);
    await user.click(await screen.findByText("+ Manual"));
    const fichaInput = labelInput("N° de Ficha");
    await user.type(fichaInput, "700002");
    fichaInput.blur();
    await screen.findByText("Verificando N° de Ficha...");
    await act(async () => {
      resolverFichaIntentoDeferido.resolver({ intento: "1" });
      await resolverFichaIntentoDeferido.promesa;
    });
    await user.type(labelInput("Apellido y nombre"), "gomez ana");
    await user.type(labelInput("DNI"), "30111223");
    await user.click(screen.getByText("¿Es un caso distinto a Tc-99m?"));
    await user.selectOptions(labelInput("Isótopo"), "i131");
    await user.selectOptions(labelInput("Tipo de registro"), "ablativa");
    await user.type(labelInput("Actividad administrada (mCi)"), "100");
    await user.type(labelInput("Lote / cápsula"), "I131-ERR-1");
    const checkboxCapsula = screen.getByLabelText("Es una cápsula sellada (sin extracción de vial)");
    await user.click(checkboxCapsula);

    await user.click(screen.getByRole("button", { name: "Guardar registro" }));
    await vi.waitFor(() => expect(actasMod.addActaI131Ablativa).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(onToast).toHaveBeenCalledTimes(2));

    assertMensajeError(onToast, { ficha: "700002", nombreMayuscula: "GOMEZ ANA", original: "permisos insuficientes" });
  });

  test("I-131 'diagnostico' (Captación, addActaI131Captacion): el toast de error trae ficha, nombre en MAYÚSCULA y el mensaje original", async () => {
    const actasMod = await import("../../services/firestore/actas.js");
    vi.spyOn(actasMod, "addActaI131Captacion").mockRejectedValueOnce(new Error("permisos insuficientes"));
    const user = userEvent.setup();
    const onToast = vi.fn();
    render(<TabPacientes catalogo={catalogo} usuario={usuarioConAccesoI131} esAdmin={false} onToast={onToast} nav={null} />);
    await user.click(await screen.findByText("+ Manual"));
    const fichaInput = labelInput("N° de Ficha");
    await user.type(fichaInput, "700003");
    fichaInput.blur();
    await screen.findByText("Verificando N° de Ficha...");
    await act(async () => {
      resolverFichaIntentoDeferido.resolver({ intento: "1" });
      await resolverFichaIntentoDeferido.promesa;
    });
    await user.type(labelInput("Apellido y nombre"), "lopez juan");
    await user.type(labelInput("DNI"), "30111224");
    await user.click(screen.getByText("¿Es un caso distinto a Tc-99m?"));
    await user.selectOptions(labelInput("Isótopo"), "i131");
    await user.selectOptions(labelInput("Tipo de registro"), "captacion");
    await user.type(labelInput("Actividad administrada (µCi)"), "10");

    await user.click(screen.getByRole("button", { name: "Guardar registro" }));
    await vi.waitFor(() => expect(actasMod.addActaI131Captacion).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(onToast).toHaveBeenCalledTimes(2));

    assertMensajeError(onToast, { ficha: "700003", nombreMayuscula: "LOPEZ JUAN", original: "permisos insuficientes" });
  });

  test("I-131 'barrido' (Barrido corporal, addActaI131Barrido): el toast de error trae ficha, nombre en MAYÚSCULA y el mensaje original", async () => {
    const actasMod = await import("../../services/firestore/actas.js");
    vi.spyOn(actasMod, "addActaI131Barrido").mockRejectedValueOnce(new Error("permisos insuficientes"));
    const user = userEvent.setup();
    const onToast = vi.fn();
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={onToast} nav={null} />);
    await user.click(await screen.findByText("+ Manual"));
    const fichaInput = labelInput("N° de Ficha");
    await user.type(fichaInput, "700004");
    fichaInput.blur();
    await screen.findByText("Verificando N° de Ficha...");
    await act(async () => {
      resolverFichaIntentoDeferido.resolver({ intento: "1" });
      await resolverFichaIntentoDeferido.promesa;
    });
    await user.type(labelInput("Apellido y nombre"), "diaz maria");
    await user.type(labelInput("DNI"), "30111225");
    await user.click(screen.getByText("¿Es un caso distinto a Tc-99m?"));
    await user.selectOptions(labelInput("Isótopo"), "i131");
    // "barrido" ya es el "Tipo de registro" por defecto -- no hace falta
    // seleccionarlo, y no requiere actividadAdministrada ni extracción
    // (ver guardar(), rama final "else").

    await user.click(screen.getByRole("button", { name: "Guardar registro" }));
    await vi.waitFor(() => expect(actasMod.addActaI131Barrido).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(onToast).toHaveBeenCalledTimes(2));

    assertMensajeError(onToast, { ficha: "700004", nombreMayuscula: "DIAZ MARIA", original: "permisos insuficientes" });
  });
});

// Paso T (19/11): tipo de anulación obligatorio para actas con ficha --
// "Error de carga" sigue el comportamiento de siempre (reabre precargado +
// reemplazaA); "Estudio no realizado" SOLO anula, sin reabrir nada ni
// mandar reemplazaA (no hay nada que reemplazar: el paciente no vino).
describe("TabPacientes -- Paso T: tipo de anulación (Error de carga / Estudio no realizado)", () => {
  const adminPasoT = { nombre: "Admin Test", email: "admin@test.local", sede: "central", sedeAuditando: "central" };
  const actaConFicha = {
    id: "acta-paso-t", tipo: "paciente", sedeId: "central", pacienteFicha: "300",
    pacienteNombre: "PACIENTE ORIGINAL", pacienteDni: "30999888",
    fecha: new Date(), isotopoId: "tc99m", farmId: "mibi", lote: "LOTE-PASO-T",
    mciAdministrados: 10, estudio: "Ecografía", sitioInyeccion: "DMD", usuarioNombre: "Tec",
  };

  beforeEach(() => { actasParaListado = [actaConFicha]; anulacionesParaTest = []; });
  afterEach(() => {
    actasParaListado = []; anulacionesParaTest = []; actasI131PorTipo = {};
    catalogo.stock.central.mibi = []; marcacionesHoyParaTest = [];
  });

  async function anular(user, tipoLabel) {
    const botonesAnular = await screen.findAllByRole("button", { name: "Anular" });
    await user.click(botonesAnular[0]);
    await user.type(labelInput("Motivo de la anulación (obligatorio)"), "Motivo Paso T");
    await user.click(screen.getByRole("button", { name: tipoLabel }));
    await user.click(screen.getByRole("button", { name: "Confirmar anulación" }));
  }

  test("'Error de carga': reabre el formulario precargado y manda reemplazaA al guardar", async () => {
    const { anularActaTransaction, addActaPaciente } = await import("../../services/firestore/actas.js");
    const user = userEvent.setup();
    render(<TabPacientes catalogo={catalogo} usuario={adminPasoT} esAdmin onToast={vi.fn()} nav={null} />);

    await anular(user, "Error de carga (mismo paciente)");

    expect(anularActaTransaction).toHaveBeenCalledWith(actaConFicha, "Motivo Paso T", adminPasoT, "error_carga");
    await screen.findByText("Nuevo registro de paciente");
    await act(async () => {
      resolverFichaIntentoDeferido.resolver({ intento: "2" });
      await resolverFichaIntentoDeferido.promesa;
    });

    await user.click(screen.getByRole("button", { name: "Guardar registro" }));
    await vi.waitFor(() => expect(addActaPaciente).toHaveBeenCalledTimes(1));
    expect(addActaPaciente.mock.calls[0][0].reemplazaA).toBe("acta-paso-t");
  });

  // reemplazaA SOLO si la ficha del guardado sigue siendo la de la acta
  // anulada -- si el técnico cambia el N° de Ficha en el formulario ya
  // reabierto (tipeo, o decide cargar OTRO paciente en vez de corregir),
  // ya no es una corrección de esa acta puntual.
  test("'Error de carga' pero cambia el N° de ficha antes de guardar: NO manda reemplazaA", async () => {
    const { addActaPaciente } = await import("../../services/firestore/actas.js");
    const user = userEvent.setup();
    render(<TabPacientes catalogo={catalogo} usuario={adminPasoT} esAdmin onToast={vi.fn()} nav={null} />);

    await anular(user, "Error de carga (mismo paciente)");
    await screen.findByText("Nuevo registro de paciente");
    await act(async () => {
      resolverFichaIntentoDeferido.resolver({ intento: "2" });
      await resolverFichaIntentoDeferido.promesa;
    });

    const fichaInput = labelInput("N° de Ficha");
    await user.clear(fichaInput);
    await user.type(fichaInput, "999999");
    fichaInput.blur();
    await act(async () => {
      resolverFichaIntentoDeferido.resolver({ intento: "1" });
      await resolverFichaIntentoDeferido.promesa;
    });

    await user.click(screen.getByRole("button", { name: "Guardar registro" }));
    await vi.waitFor(() => expect(addActaPaciente).toHaveBeenCalledTimes(1));
    expect(addActaPaciente.mock.calls[0][0]).not.toHaveProperty("reemplazaA");
  });

  test("Cancelar la recarga y cargar un paciente distinto ('+ Manual'): NO manda reemplazaA", async () => {
    const { addActaPaciente } = await import("../../services/firestore/actas.js");
    catalogo.stock.central.mibi = [{ lote: "LOTE-OTRO", cantidad: 10, vencimiento: "2026-12-31" }];
    marcacionesHoyParaTest = [{ id: "m-paso-t", farmId: "mibi", lote: "LOTE-OTRO", fecha: new Date() }];
    const user = userEvent.setup();
    render(<TabPacientes catalogo={catalogo} usuario={adminPasoT} esAdmin onToast={vi.fn()} nav={null} />);

    await anular(user, "Error de carga (mismo paciente)");
    await screen.findByText("Nuevo registro de paciente");
    await act(async () => {
      resolverFichaIntentoDeferido.resolver({ intento: "2" });
      await resolverFichaIntentoDeferido.promesa;
    });
    await user.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(screen.queryByText("Nuevo registro de paciente")).toBeNull();

    await user.click(await screen.findByText("+ Manual"));
    const fichaInput = labelInput("N° de Ficha");
    await user.clear(fichaInput);
    await user.type(fichaInput, "400");
    fichaInput.blur();
    await act(async () => {
      resolverFichaIntentoDeferido.resolver({ intento: "1" });
      await resolverFichaIntentoDeferido.promesa;
    });
    await user.type(labelInput("Apellido y nombre"), "otro paciente");
    await user.type(labelInput("DNI"), "11112222");
    await user.selectOptions(labelInput("Radiofármaco utilizado"), "mibi");
    await elegirLotePorTexto(user, "LOTE-OTRO");
    await user.selectOptions(labelInput("Estudio"), "Ecografía");
    await user.type(labelInput("Dosis administrada (mCi)"), "10");
    await user.selectOptions(labelInput("Sitio de inyección"), "DMD");

    await user.click(screen.getByRole("button", { name: "Guardar registro" }));
    await vi.waitFor(() => expect(addActaPaciente).toHaveBeenCalledTimes(1));
    expect(addActaPaciente.mock.calls[0][0]).not.toHaveProperty("reemplazaA");
  });

  test("'Estudio no realizado': NO reabre el formulario, NO manda reemplazaA, toast de ficha liberada", async () => {
    const { anularActaTransaction } = await import("../../services/firestore/actas.js");
    const onToast = vi.fn();
    const user = userEvent.setup();
    render(<TabPacientes catalogo={catalogo} usuario={adminPasoT} esAdmin onToast={onToast} nav={null} />);

    await anular(user, "Estudio no realizado (ficha liberada)");

    expect(anularActaTransaction).toHaveBeenCalledWith(actaConFicha, "Motivo Paso T", adminPasoT, "estudio_no_realizado");
    expect(screen.queryByText("Nuevo registro de paciente")).toBeNull();
    expect(onToast).toHaveBeenCalledWith(
      "Ficha N° 300 liberada. Asegurate de que la administrativa reasigne el número en VM RIS; si no está, reasignalo vos.",
      "info", 25000
    );
  });

  test("muestra el tipo de anulación en la fila (pantalla)", async () => {
    anulacionesParaTest = [{ id: "anula_acta-paso-t", anulaId: "acta-paso-t", motivo: "Motivo viejo", tipoAnulacion: "error_carga" }];
    render(<TabPacientes catalogo={catalogo} usuario={adminPasoT} esAdmin onToast={vi.fn()} nav={null} />);

    // El texto está repartido en 3 nodos (ANULADO{...etiqueta...}: {motivo}),
    // así que no hay un único nodo con el string completo -- se matchea por
    // textContent del contenedor, no por getByText de un string literal.
    expect(await screen.findAllByText((_, el) => el?.textContent === "ANULADO (Error de carga (mismo paciente)): Motivo viejo")).not.toHaveLength(0);
  });

  test("anulación vieja sin tipoAnulacion: se muestra igual que siempre, sin paréntesis", async () => {
    anulacionesParaTest = [{ id: "anula_acta-paso-t", anulaId: "acta-paso-t", motivo: "Motivo viejo" }];
    render(<TabPacientes catalogo={catalogo} usuario={adminPasoT} esAdmin onToast={vi.fn()} nav={null} />);

    expect(await screen.findAllByText((_, el) => el?.textContent === "ANULADO: Motivo viejo")).not.toHaveLength(0);
  });

  // Punto 4d: "Estudio no realizado" en MIBG/Lutecio-177 (acta CON lote) --
  // el toast agrega la aclaración de que el lote sigue disponible, mismo
  // criterio que confirmarAnulacion ya usa para "error_carga" (tieneLote).
  test("'Estudio no realizado' en MIBG (acta con lote): el toast agrega que el lote sigue disponible para reasignar", async () => {
    actasI131PorTipo.i131_mibg = [{
      id: "acta-mibg-paso-t", tipo: "i131_mibg", sedeId: "central", pacienteFicha: "901",
      pacienteNombre: "Paciente MIBG Paso T", pacienteDni: "40111333",
      fecha: new Date(), mibgLoteId: "lote-mibg-paso-t", actividadCalibrada: 20, actividadAdministrada: 15, usuarioNombre: "Tec",
    }];
    const onToast = vi.fn();
    const user = userEvent.setup();
    render(<TabPacientes catalogo={catalogo} usuario={adminPasoT} esAdmin onToast={onToast} nav={null} />);

    const botonesAnular = await screen.findAllByRole("button", { name: "Anular" });
    await user.click(botonesAnular[0]);
    await user.type(labelInput("Motivo de la anulación (obligatorio)"), "Motivo MIBG");
    await user.click(screen.getByRole("button", { name: "Estudio no realizado (ficha liberada)" }));
    await user.click(screen.getByRole("button", { name: "Confirmar anulación" }));

    expect(onToast).toHaveBeenCalledWith(
      "Ficha N° 901 liberada. Asegurate de que la administrativa reasigne el número en VM RIS; si no está, reasignalo vos. El lote sigue disponible para reasignar.",
      "info", 25000
    );
  });

  // "Error de carga" NUNCA debe mostrar el texto de "Ficha liberada" --
  // ese tipo recarga el MISMO paciente, no libera nada.
  test("'Error de carga' NO muestra el texto de 'Ficha liberada' (eso es sólo de 'Estudio no realizado')", async () => {
    const onToast = vi.fn();
    const user = userEvent.setup();
    render(<TabPacientes catalogo={catalogo} usuario={adminPasoT} esAdmin onToast={onToast} nav={null} />);

    const botonesAnular = await screen.findAllByRole("button", { name: "Anular" });
    await user.click(botonesAnular[0]);
    await user.type(labelInput("Motivo de la anulación (obligatorio)"), "Motivo error de carga");
    await user.click(screen.getByRole("button", { name: "Error de carga (mismo paciente)" }));
    await user.click(screen.getByRole("button", { name: "Confirmar anulación" }));

    expect(onToast.mock.calls.some(([msg]) => msg.includes("liberada"))).toBe(false);
  });
});

// Paso 2 (21/11): mapeo de estudio al catálogo en handleQRResult -- el texto
// crudo del QR (generador externo, fuera de este repo) puede no coincidir
// letra por letra con catalogo.estudios. Ver matchEstudioCatalogo
// (helpers/catalogoEstudio.js) para los tests unitarios del helper puro;
// acá sólo el uso en el componente (handleQRResult + aviso junto al Select).
describe("TabPacientes -- Paso 2: mapeo de estudio al catálogo (handleQRResult)", () => {
  async function llegarAFormViaQR(user, raw, onToast = vi.fn()) {
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={onToast} nav={null} />);
    setMockQRRaw(raw);
    await user.click(screen.getByText("Escanear pulsera"));
    await user.click(screen.getByText("MOCK escanear (QR inválido)"));
    return onToast;
  }

  test("QR con estudio que matchea tras normalizar (sin tilde, minúsculas) -- asigna el nombre EXACTO del catálogo, sin aviso", async () => {
    const user = userEvent.setup();
    const onToast = await llegarAFormViaQR(user, "Paciente QR|30999001|70|170|ecografia|900101");
    expect(labelInput("Estudio").value).toBe("Ecografía");
    expect(screen.queryByText(/no está en el catálogo/)).toBeNull();
    expect(onToast).toHaveBeenCalledWith("Pulsera leída correctamente", "success");
  });

  test("QR con estudio que no matchea ningún nombre del catálogo (caso real: el generador manda 'Renograma con DTPA', el catálogo dice 'Centellograma con DTPA') -- estudio queda vacío y aparece el aviso", async () => {
    const user = userEvent.setup();
    await llegarAFormViaQR(user, "Paciente QR|30999002|70|170|Renograma con DTPA|900102");
    expect(labelInput("Estudio").value).toBe("");
    expect(screen.getByText('El estudio del QR ("Renograma con DTPA") no está en el catálogo: elegí uno.')).toBeTruthy();
  });

  // "Otro" no sale de catalogo.estudios -- es una opción fija de la UI, así
  // que nunca puede "matchear" ahí. Un QR con ese texto literal se trata
  // igual que cualquier texto sin match (aviso + vacío), nunca se asume que
  // el técnico quiso decir la opción "Otro" del Select.
  test("QR con estudio literal 'Otro' -- tampoco matchea, mismo aviso que cualquier texto sin match", async () => {
    const user = userEvent.setup();
    await llegarAFormViaQR(user, "Paciente QR|30999003|70|170|Otro|900103");
    expect(labelInput("Estudio").value).toBe("");
    expect(screen.getByText('El estudio del QR ("Otro") no está en el catálogo: elegí uno.')).toBeTruthy();
  });

  test("QR sin estudio (formato viejo de 5 campos) -- no hay texto que avisar, el campo sólo queda vacío", async () => {
    const user = userEvent.setup();
    await llegarAFormViaQR(user, "Paciente QR|30999004|70|170");
    expect(labelInput("Estudio").value).toBe("");
    expect(screen.queryByText(/no está en el catálogo/)).toBeNull();
  });

  test("elegir una opción del Select a mano limpia el aviso", async () => {
    const user = userEvent.setup();
    await llegarAFormViaQR(user, "Paciente QR|30999005|70|170|Renograma con DTPA|900105");
    expect(screen.getByText(/no está en el catálogo/)).toBeTruthy();

    await user.selectOptions(labelInput("Estudio"), "Ecografía");

    expect(screen.queryByText(/no está en el catálogo/)).toBeNull();
  });

  // Defensa real de guardar() (no sólo el aviso visual): un estudio sin
  // match NUNCA llega a tener un valor ajeno al catálogo -- queda vacío, y
  // "!estudio" en guardar() (ya existente, sin cambios) alcanza para
  // bloquear el guardado. Resto del formulario completo (sinRadiofarmaco
  // evita depender de stock/marcación, fuera del alcance de este Paso) para
  // aislar que el bloqueo es POR el estudio, no por otra cosa.
  test("estudio sin match deja Guardar deshabilitado aunque el resto del formulario esté completo", async () => {
    const { addActaPaciente } = await import("../../services/firestore/actas.js");
    const user = userEvent.setup();
    await llegarAFormViaQR(user, "Paciente QR|30999006|70|170|Renograma con DTPA|900106");
    await act(async () => {
      resolverFichaIntentoDeferido.resolver({ intento: "1" });
      await resolverFichaIntentoDeferido.promesa;
    });
    await user.click(screen.getByLabelText("No requiere marcación de radiofármaco (Tc-99m puro)"));
    await user.selectOptions(labelInput("Sitio de inyección"), "DMD");
    await user.type(labelInput("Dosis administrada (mCi)"), "10");

    const boton = screen.getByRole("button", { name: "Guardar registro" });
    expect(boton.disabled).toBe(true);
    fireEvent.click(boton);
    expect(addActaPaciente).not.toHaveBeenCalled();
  });

  // Control del test anterior: MISMO flujo, pero con un QR que SÍ matchea
  // -- si este también quedara deshabilitado, el disabled de arriba podría
  // deberse a cualquier otro campo del formulario, no al estudio. Prueba
  // que el bloqueo está aislado al estudio sin match.
  test("control: mismo flujo que el test anterior pero con un estudio que SÍ matchea -- Guardar queda habilitado y guarda", async () => {
    const { addActaPaciente } = await import("../../services/firestore/actas.js");
    const user = userEvent.setup();
    await llegarAFormViaQR(user, "Paciente QR|30999007|70|170|ecografia|900107");
    await act(async () => {
      resolverFichaIntentoDeferido.resolver({ intento: "1" });
      await resolverFichaIntentoDeferido.promesa;
    });
    await user.click(screen.getByLabelText("No requiere marcación de radiofármaco (Tc-99m puro)"));
    await user.selectOptions(labelInput("Sitio de inyección"), "DMD");
    await user.type(labelInput("Dosis administrada (mCi)"), "10");

    const boton = screen.getByRole("button", { name: "Guardar registro" });
    expect(boton.disabled).toBe(false);
    await user.click(boton);
    await vi.waitFor(() => expect(addActaPaciente).toHaveBeenCalledTimes(1));
    expect(addActaPaciente.mock.calls[0][0].estudio).toBe("Ecografía");
  });
});

// Paso CSV con anuladas (19/11): el CSV de Libro 2 hoy incluye las filas
// anuladas (correcto, no se cambia) pero no decía CUÁL -- 5 columnas
// nuevas al final, después de "Sitio de inyección", sin reordenar nada
// existente (ver test fijo más arriba, "antes de las 5 columnas...").
describe("TabPacientes -- Paso CSV con anuladas", () => {
  const ACTA_VIGENTE = {
    id: "acta-csv-vigente", tipo: "paciente", sedeId: "central", pacienteFicha: "950",
    pacienteNombre: "Paciente Vigente", pacienteDni: "1", fecha: new Date(),
    isotopoId: "tc99m", farmId: "mibi", lote: "LOTE-CSV-1", mciAdministrados: 10, sitioInyeccion: "DMD", usuarioNombre: "Tec",
  };
  const ACTA_ANULADA_CON_TIPO = {
    id: "acta-csv-anulada", tipo: "paciente", sedeId: "central", pacienteFicha: "951",
    pacienteNombre: "Paciente Anulado", pacienteDni: "2", fecha: new Date(),
    isotopoId: "tc99m", farmId: "mibi", lote: "LOTE-CSV-2", mciAdministrados: 7, sitioInyeccion: "DMD", usuarioNombre: "Tec",
  };
  const ACTA_ANULADA_SIN_TIPO = {
    id: "acta-csv-anulada-vieja", tipo: "paciente", sedeId: "central", pacienteFicha: "952",
    pacienteNombre: "Paciente Anulado Viejo", pacienteDni: "3", fecha: new Date(),
    isotopoId: "tc99m", farmId: "mibi", lote: "LOTE-CSV-3", mciAdministrados: 8, sitioInyeccion: "DMD", usuarioNombre: "Tec",
  };
  const ACTA_RECARGA = {
    id: "acta-csv-recarga", tipo: "paciente", sedeId: "central", pacienteFicha: "953", fichaIntentoNro: "2",
    pacienteNombre: "Paciente Recarga", pacienteDni: "4", fecha: new Date(),
    isotopoId: "tc99m", farmId: "mibi", lote: "LOTE-CSV-4", mciAdministrados: 9, sitioInyeccion: "DMD", usuarioNombre: "Tec",
    reemplazaA: "acta-csv-original",
  };
  const ACTA_INTENTO2_SIN_REEMPLAZAA = {
    id: "acta-csv-intento2-otro-paciente", tipo: "paciente", sedeId: "central", pacienteFicha: "954", fichaIntentoNro: "2",
    pacienteNombre: "Paciente Distinto", pacienteDni: "5", fecha: new Date(),
    isotopoId: "tc99m", farmId: "mibi", lote: "LOTE-CSV-5", mciAdministrados: 6, sitioInyeccion: "DMD", usuarioNombre: "Tec",
    // SIN reemplazaA -- simula "estudio no realizado" + reasignación a OTRO
    // paciente: el intento 2 existe, pero NO reemplaza nada de este registro.
  };

  afterEach(() => { actasParaListado = []; anulacionesParaTest = []; });

  function columnas(contenido, indiceFila = 0) {
    const [header, ...filas] = contenido.split("\r\n");
    return { columnasHeader: header.split("\t"), columnasFila: filas[indiceFila].split("\t") };
  }

  function porHeader(columnasHeader, columnasFila, nombre) {
    return columnasFila[columnasHeader.indexOf(nombre)];
  }

  test("header termina en Estado/Tipo de anulación/Motivo de anulación/Reemplaza/Dosis (vigente)", async () => {
    actasParaListado = [ACTA_VIGENTE];
    const { descargarArchivo } = await import("../../helpers/descargarArchivo.js");
    const user = userEvent.setup();
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await user.click(await screen.findByRole("button", { name: "↓ CSV" }));
    const { columnasHeader } = columnas(descargarArchivo.mock.calls[0][0]);
    expect(columnasHeader.slice(-5)).toEqual(["Estado", "Tipo de anulación", "Motivo de anulación", "Reemplaza", "Dosis/Actividad (vigente)"]);
  });

  test("fila vigente: Estado=Vigente, los 3 de anulación vacíos, Dosis (vigente) = Dosis/Actividad", async () => {
    actasParaListado = [ACTA_VIGENTE];
    const { descargarArchivo } = await import("../../helpers/descargarArchivo.js");
    const user = userEvent.setup();
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await user.click(await screen.findByRole("button", { name: "↓ CSV" }));
    const { columnasHeader, columnasFila } = columnas(descargarArchivo.mock.calls[0][0]);
    expect(porHeader(columnasHeader, columnasFila, "Estado")).toBe("Vigente");
    expect(porHeader(columnasHeader, columnasFila, "Tipo de anulación")).toBe("");
    expect(porHeader(columnasHeader, columnasFila, "Motivo de anulación")).toBe("");
    expect(porHeader(columnasHeader, columnasFila, "Reemplaza")).toBe("");
    expect(porHeader(columnasHeader, columnasFila, "Dosis/Actividad (vigente)")).toBe(porHeader(columnasHeader, columnasFila, "Dosis/Actividad"));
  });

  test("fila anulada con tipo: Estado=Anulada, Tipo=etiqueta, Motivo=motivo, Dosis (vigente) vacío", async () => {
    actasParaListado = [ACTA_ANULADA_CON_TIPO];
    anulacionesParaTest = [{ id: "anula_acta-csv-anulada", anulaId: "acta-csv-anulada", motivo: "Error de carga real", tipoAnulacion: "error_carga" }];
    const { descargarArchivo } = await import("../../helpers/descargarArchivo.js");
    const user = userEvent.setup();
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await user.click(await screen.findByRole("button", { name: "↓ CSV" }));
    const { columnasHeader, columnasFila } = columnas(descargarArchivo.mock.calls[0][0]);
    expect(porHeader(columnasHeader, columnasFila, "Estado")).toBe("Anulada");
    expect(porHeader(columnasHeader, columnasFila, "Tipo de anulación")).toBe("Error de carga (mismo paciente)");
    expect(porHeader(columnasHeader, columnasFila, "Motivo de anulación")).toBe("Error de carga real");
    expect(porHeader(columnasHeader, columnasFila, "Dosis/Actividad (vigente)")).toBe("");
  });

  test("fila anulada SIN tipo (acta vieja, de antes del Paso T): Estado=Anulada, Tipo vacío, Motivo presente", async () => {
    actasParaListado = [ACTA_ANULADA_SIN_TIPO];
    anulacionesParaTest = [{ id: "anula_acta-csv-anulada-vieja", anulaId: "acta-csv-anulada-vieja", motivo: "Motivo de antes" }];
    const { descargarArchivo } = await import("../../helpers/descargarArchivo.js");
    const user = userEvent.setup();
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await user.click(await screen.findByRole("button", { name: "↓ CSV" }));
    const { columnasHeader, columnasFila } = columnas(descargarArchivo.mock.calls[0][0]);
    expect(porHeader(columnasHeader, columnasFila, "Estado")).toBe("Anulada");
    expect(porHeader(columnasHeader, columnasFila, "Tipo de anulación")).toBe("");
    expect(porHeader(columnasHeader, columnasFila, "Motivo de anulación")).toBe("Motivo de antes");
  });

  test("recarga con reemplazaA, fichaIntentoNro=2: Reemplaza = 'Ficha X, intento 1'", async () => {
    actasParaListado = [ACTA_RECARGA];
    const { descargarArchivo } = await import("../../helpers/descargarArchivo.js");
    const user = userEvent.setup();
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await user.click(await screen.findByRole("button", { name: "↓ CSV" }));
    const { columnasHeader, columnasFila } = columnas(descargarArchivo.mock.calls[0][0]);
    expect(porHeader(columnasHeader, columnasFila, "Reemplaza")).toBe("Ficha 953, intento 1");
  });

  // Corrección de Pablo al plan: NO derivar "Reemplaza" sólo de
  // fichaIntentoNro -- un intento 2 también existe cuando la ficha se
  // liberó ("estudio no realizado") y se reasignó a OTRO paciente. Sin
  // reemplazaA guardado, afirmar un reemplazo sería falso.
  test("'Reemplaza' vacío cuando fichaIntentoNro es '2' pero NO hay reemplazaA (ficha reasignada a otro paciente)", async () => {
    actasParaListado = [ACTA_INTENTO2_SIN_REEMPLAZAA];
    const { descargarArchivo } = await import("../../helpers/descargarArchivo.js");
    const user = userEvent.setup();
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await user.click(await screen.findByRole("button", { name: "↓ CSV" }));
    const { columnasHeader, columnasFila } = columnas(descargarArchivo.mock.calls[0][0]);
    expect(porHeader(columnasHeader, columnasFila, "Reemplaza")).toBe("");
  });

  // Export por RANGO (decisión 4): la anulación se trae del Map `anulaciones`
  // ya cargado por sede SIN filtro de fecha (listenAnulacionesActas) -- cero
  // lecturas nuevas. Esto cubre justo el caso que preocupaba: una anulación
  // ocurrida un día DESPUÉS del rango exportado sigue marcando "Anulada".
  test("export por rango: acta anulada cuya anulación es POSTERIOR al rango sigue saliendo 'Anulada'", async () => {
    const actasMod = await import("../../services/firestore/actas.js");
    vi.spyOn(actasMod, "actasPorRango").mockImplementation(async (tipo) => (tipo === "paciente" ? [ACTA_ANULADA_CON_TIPO] : []));
    // La anulación "ocurre" (según su propio campo fecha) días después del
    // rango buscado -- intencional: listenAnulacionesActas no filtra por
    // fecha, así que esto no debería importarle a la pantalla.
    anulacionesParaTest = [{ id: "anula_acta-csv-anulada", anulaId: "acta-csv-anulada", motivo: "Anulada después", tipoAnulacion: "error_carga", fecha: new Date("2026-12-31") }];
    const { descargarArchivo } = await import("../../helpers/descargarArchivo.js");
    const user = userEvent.setup();
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} nav={null} />);

    await user.click(screen.getByRole("button", { name: "Ver todos" }));
    await user.type(labelInput("Desde"), "2026-11-01");
    await user.type(labelInput("Hasta"), "2026-11-10");
    await user.click(screen.getByRole("button", { name: "Buscar" }));
    await screen.findByText(/Se encontraron 1 registro/);
    await user.click(screen.getByRole("button", { name: "↓ Descargar CSV" }));

    expect(descargarArchivo).toHaveBeenCalledTimes(1);
    const { columnasHeader, columnasFila } = columnas(descargarArchivo.mock.calls[0][0]);
    expect(porHeader(columnasHeader, columnasFila, "Estado")).toBe("Anulada");
  });

  // Guard (punto 3 del pedido de Pablo): reemplazaA presente pero
  // fichaIntentoNro ausente o no numérico -- "Reemplaza" vacío, NUNCA
  // "Ficha X, intento NaN". No debería poder pasar por la UI real (el
  // chequeo de ficha en guardar() ya exige fichaEstado.tipo === "ok"), pero
  // una escritura directa por SDK (o un dato corrupto viejo) sí podría
  // dejar esta combinación en Firestore.
  test("'Reemplaza' vacío (nunca 'intento NaN') si reemplazaA está pero fichaIntentoNro falta o no es numérico", async () => {
    actasParaListado = [
      { ...ACTA_RECARGA, id: "acta-csv-sin-intento", fichaIntentoNro: undefined },
      { ...ACTA_RECARGA, id: "acta-csv-intento-no-numerico", fichaIntentoNro: "dos" },
    ];
    const { descargarArchivo } = await import("../../helpers/descargarArchivo.js");
    const user = userEvent.setup();
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await user.click(await screen.findByRole("button", { name: "↓ CSV" }));
    const contenido = descargarArchivo.mock.calls[0][0];
    const [header, ...filas] = contenido.split("\r\n");
    const columnasHeader = header.split("\t");
    for (const fila of filas) {
      const valor = porHeader(columnasHeader, fila.split("\t"), "Reemplaza");
      expect(valor).toBe("");
      expect(valor).not.toContain("NaN");
    }
  });

  // Punto 1: carrera de carga del Map de anulaciones -- antes del primer
  // snapshot, anulacionesRaw arranca en [] (todo saldría "Vigente" sin
  // aviso). Ahora el botón queda deshabilitado y con otro label hasta que
  // llegue ese primer snapshot (o el error).
  test("'↓ CSV' queda deshabilitado con label '(verificando...)' antes del primer snapshot de anulaciones", async () => {
    const actasMod = await import("../../services/firestore/actas.js");
    // mockImplementationOnce: nunca llama a cb -- simula que el snapshot
    // todavía no llegó, sin tocar el mock por defecto que usan los otros
    // ~100 tests de este archivo (ésos sí necesitan la entrega síncrona).
    vi.spyOn(actasMod, "listenAnulacionesActas").mockImplementationOnce(() => () => {});
    actasParaListado = [ACTA_VIGENTE];
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} nav={null} />);

    const boton = await screen.findByRole("button", { name: "↓ CSV (verificando...)" });
    expect(boton.disabled).toBe(true);
  });

  test("'↓ CSV' queda deshabilitado con label '(error)' si el listener de anulaciones falla", async () => {
    const actasMod = await import("../../services/firestore/actas.js");
    vi.spyOn(actasMod, "listenAnulacionesActas").mockImplementationOnce((_cb, _opts, onError) => {
      onError(new Error("permission-denied"));
      return () => {};
    });
    actasParaListado = [ACTA_VIGENTE];
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} nav={null} />);

    const boton = await screen.findByRole("button", { name: "↓ CSV (error)" });
    expect(boton.disabled).toBe(true);
  });
});

// Commit 1 "relación dosis I-131 ↔ extracción" (10/12, aprobado por Pablo,
// sólo pantalla, sin tocar firestore.rules).
//
// Punto 1 -- mensaje de lista vacía en "Extracción relacionada" y "Cápsula
// de stock", mismo patrón que el ya existente de MIBG: antes, ninguno de
// los 2 avisaba nada, sólo quedaba "Seleccionar..." sin pista de qué falta.
describe("TabPacientes -- Commit 1 (10/12), punto 1: mensaje de lista vacía en Extracción relacionada/Cápsula de stock", () => {
  async function abrirPickerI131(user, tipo = "dosis_barrido") {
    render(<TabPacientes catalogo={catalogo} usuario={usuarioConAccesoI131} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await user.click(await screen.findByText("+ Manual"));
    await user.click(screen.getByText("¿Es un caso distinto a Tc-99m?"));
    await user.selectOptions(labelInput("Isótopo"), "i131");
    await user.selectOptions(labelInput("Tipo de registro"), tipo);
  }
  afterEach(() => { actasI131PorTipo = {}; actasI131Callbacks = {}; });

  test("sin ninguna extracción disponible -- aviso con el camino a seguir", async () => {
    const user = userEvent.setup();
    await abrirPickerI131(user);
    expect(screen.getByText(/No hay extracciones disponibles para vincular/)).toBeTruthy();
  });

  test("con al menos una extracción disponible -- el aviso de extracción no aparece (regresión)", async () => {
    actasI131PorTipo.i131_extraccion = [{ id: "ex1", tipo: "i131_extraccion", fecha: new Date(), actividadMedida: 50, viales: [] }];
    const user = userEvent.setup();
    await abrirPickerI131(user);
    expect(screen.queryByText(/No hay extracciones disponibles para vincular/)).toBeNull();
  });

  test("bandera prendida, sin ninguna cápsula disponible -- aviso propio de Cápsula de stock", async () => {
    FLAG_MADRE_HIJO = true;
    const user = userEvent.setup();
    await abrirPickerI131(user);
    expect(screen.getByText(/No hay cápsulas disponibles en esta sede/)).toBeTruthy();
  });

  test("bandera prendida, con una cápsula disponible -- el aviso de cápsula no aparece (regresión)", async () => {
    FLAG_MADRE_HIJO = true;
    actasI131PorTipo.i131_vial = [{ id: "cap1", sedeId: "central", lote: "CAP-1", forma: "capsula", actividadCalibrada: 100, fechaCalibracion: new Date() }];
    const user = userEvent.setup();
    await abrirPickerI131(user);
    expect(screen.queryByText(/No hay cápsulas disponibles en esta sede/)).toBeNull();
  });

  test("bandera apagada -- no existe el bloque de Cápsula de stock ni su aviso", async () => {
    const user = userEvent.setup();
    await abrirPickerI131(user);
    expect(screen.queryByText(/No hay cápsulas disponibles/)).toBeNull();
  });
});

// Punto 4 -- aviso NO bloqueante si la extracción elegida viene de un vial
// HIJO (madreId presente) en vez de un vial MADRE. "Es hijo" = tiene
// madreId (único campo que lo marca); un vial legado o una cápsula nunca
// lo tienen, así que nunca disparan el aviso.
describe("TabPacientes -- Commit 1 (10/12), punto 4: aviso de origen madre/hijo en Extracción relacionada", () => {
  async function abrirPickerYElegir(user, extraccionId) {
    render(<TabPacientes catalogo={catalogo} usuario={usuarioConAccesoI131} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await user.click(await screen.findByText("+ Manual"));
    await user.click(screen.getByText("¿Es un caso distinto a Tc-99m?"));
    await user.selectOptions(labelInput("Isótopo"), "i131");
    await user.selectOptions(labelInput("Tipo de registro"), "dosis_barrido");
    await user.selectOptions(labelInput("Extracción relacionada"), extraccionId);
  }
  afterEach(() => { actasI131PorTipo = {}; actasI131Callbacks = {}; anulacionesParaTest = []; });

  test("extracción de un vial MADRE (sin madreId) -- sin aviso", async () => {
    actasI131PorTipo.i131_vial = [{ id: "madre1", sedeId: "central", lote: "MADRE-1", forma: "solucion", fechaCalibracion: new Date() }];
    actasI131PorTipo.i131_extraccion = [{ id: "ex1", tipo: "i131_extraccion", fecha: new Date(), actividadMedida: 50, viales: [{ vialId: "madre1" }] }];
    const user = userEvent.setup();
    await abrirPickerYElegir(user, "ex1");
    expect(screen.queryByText(/viene de un vial HIJO/)).toBeNull();
  });

  test("extracción de un vial HIJO (madreId presente) -- aviso NO bloqueante", async () => {
    actasI131PorTipo.i131_vial = [{ id: "hijo1", sedeId: "central", lote: "HIJO-1", forma: "solucion", madreId: "madre1", fechaCalibracion: new Date() }];
    actasI131PorTipo.i131_extraccion = [{ id: "ex1", tipo: "i131_extraccion", fecha: new Date(), actividadMedida: 50, viales: [{ vialId: "hijo1" }] }];
    const user = userEvent.setup();
    await abrirPickerYElegir(user, "ex1");
    expect(await screen.findByText(/viene de un vial HIJO/)).toBeTruthy();
  });

  test("extracción combinada (madre + hijo) -- aviso si CUALQUIERA de los viales es hijo", async () => {
    actasI131PorTipo.i131_vial = [
      { id: "madre1", sedeId: "central", lote: "MADRE-1", forma: "solucion", fechaCalibracion: new Date() },
      { id: "hijo1", sedeId: "central", lote: "HIJO-1", forma: "solucion", madreId: "madre1", fechaCalibracion: new Date() },
    ];
    actasI131PorTipo.i131_extraccion = [{ id: "ex1", tipo: "i131_extraccion", fecha: new Date(), actividadMedida: 50, viales: [{ vialId: "madre1" }, { vialId: "hijo1" }] }];
    const user = userEvent.setup();
    await abrirPickerYElegir(user, "ex1");
    expect(await screen.findByText(/viene de un vial HIJO/)).toBeTruthy();
  });

  test("vial de origen no encontrado (dato corrupto o fuera de ventana) -- sin aviso, sin crash", async () => {
    actasI131PorTipo.i131_vial = [];
    actasI131PorTipo.i131_extraccion = [{ id: "ex1", tipo: "i131_extraccion", fecha: new Date(), actividadMedida: 50, viales: [{ vialId: "vial-inexistente" }] }];
    const user = userEvent.setup();
    await abrirPickerYElegir(user, "ex1");
    expect(screen.queryByText(/viene de un vial HIJO/)).toBeNull();
  });
});

// Punto 5 -- resolver dinámicamente a qué lote quedó vinculada una Dosis de
// barrido corporal/SPECT-CT ya guardada (antes, siempre "—" fijo -- ver el
// comentario viejo de detalleRegistro, confirmado desactualizado). i131_barrido
// (el tipo VIEJO, sin requiereExtraccion) sigue en "—" sin cambios -- son 2
// tipos distintos que antes compartían la misma rama.
describe("TabPacientes -- Commit 1 (10/12), punto 5: lote vinculado de Dosis de barrido corporal/SPECT-CT en el listado", () => {
  afterEach(() => { actasI131PorTipo = {}; actasI131Callbacks = {}; anulacionesParaTest = []; });

  test("con extracción real vinculada -- muestra 'Lote: <lote del vial>'", async () => {
    actasI131PorTipo.i131_vial = [{ id: "v1", sedeId: "central", lote: "LOTE-BARRIDO-1", fechaCalibracion: new Date() }];
    actasI131PorTipo.i131_extraccion = [{ id: "ex1", tipo: "i131_extraccion", fecha: new Date(), actividadMedida: 50, viales: [{ vialId: "v1" }] }];
    actasI131PorTipo.i131_dosis_barrido = [{
      id: "db1", tipo: "i131_dosis_barrido", sedeId: "central", pacienteFicha: "1", pacienteNombre: "Paciente Test", pacienteDni: "11111111",
      fecha: new Date(), extraccionId: "ex1", actividadAdministrada: 1, unidadActividad: "mCi", usuarioNombre: "Tec",
    }];
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} nav={null} />);
    expect(await screen.findByText("Lote: LOTE-BARRIDO-1")).toBeTruthy();
  });

  test("con cápsula de stock vinculada (usoCapsulaDe) -- muestra el lote de la cápsula", async () => {
    actasI131PorTipo.i131_vial = [{ id: "cap1", sedeId: "central", lote: "CAPSULA-BARRIDO-1", forma: "capsula", fechaCalibracion: new Date() }];
    actasI131PorTipo.i131_extraccion = [{ id: "uso1", tipo: "i131_extraccion", fecha: new Date(), actividadMedida: 1, usoCapsulaDe: "cap1", viales: [{ vialId: "cap1" }] }];
    actasI131PorTipo.i131_dosis_barrido = [{
      id: "db2", tipo: "i131_dosis_barrido", sedeId: "central", pacienteFicha: "2", pacienteNombre: "Paciente Cápsula", pacienteDni: "22222222",
      fecha: new Date(), extraccionId: "uso1", actividadAdministrada: 1, unidadActividad: "mCi", usuarioNombre: "Tec",
    }];
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} nav={null} />);
    expect(await screen.findByText("Lote: CAPSULA-BARRIDO-1")).toBeTruthy();
  });

  test("sinExtraccionVial (cápsula sellada, legado) -- sigue en '—', caso legítimo sin vial", async () => {
    actasI131PorTipo.i131_dosis_barrido = [{
      id: "db3", tipo: "i131_dosis_barrido", sedeId: "central", pacienteFicha: "3", pacienteNombre: "Paciente Legado", pacienteDni: "33333333",
      fecha: new Date(), sinExtraccionVial: true, actividadAdministrada: 1, unidadActividad: "mCi", usuarioNombre: "Tec",
    }];
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} nav={null} />);
    // findAllByText, no findByText -- el nombre se repite (fila de escritorio
    // + tarjeta mobile, ambas siempre en el DOM).
    await screen.findAllByText("Paciente Legado");
    expect(screen.getAllByText("—").length).toBeGreaterThan(0);
  });

  test("extraccionId roto (doc inexistente o fuera de ventana) -- '—', nunca crash", async () => {
    actasI131PorTipo.i131_dosis_barrido = [{
      id: "db4", tipo: "i131_dosis_barrido", sedeId: "central", pacienteFicha: "4", pacienteNombre: "Paciente Roto", pacienteDni: "44444444",
      fecha: new Date(), extraccionId: "ex-inexistente", actividadAdministrada: 1, unidadActividad: "mCi", usuarioNombre: "Tec",
    }];
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} nav={null} />);
    expect((await screen.findAllByText("Paciente Roto")).length).toBeGreaterThan(0); // no crashea
    expect(screen.getAllByText("—").length).toBeGreaterThan(0);
  });

  test("i131_barrido (tipo viejo, sin requiereExtraccion) -- sigue en '—' sin cambios, aunque tenga extraccionId por error de datos", async () => {
    actasI131PorTipo.i131_vial = [{ id: "v1", sedeId: "central", lote: "NUNCA-DEBERIA-VERSE", fechaCalibracion: new Date() }];
    actasI131PorTipo.i131_extraccion = [{ id: "ex1", tipo: "i131_extraccion", fecha: new Date(), actividadMedida: 50, viales: [{ vialId: "v1" }] }];
    actasI131PorTipo.i131_barrido = [{
      id: "barr1", tipo: "i131_barrido", sedeId: "central", pacienteFicha: "5", pacienteNombre: "Paciente Barrido Viejo", pacienteDni: "55555555",
      fecha: new Date(), extraccionId: "ex1", actividadAdministrada: 1, unidadActividad: "uCi", usuarioNombre: "Tec",
    }];
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await screen.findAllByText("Paciente Barrido Viejo");
    expect(screen.queryByText("Lote: NUNCA-DEBERIA-VERSE")).toBeNull();
  });
});

// Commit 2a "vínculo por ficha" (10/12, aprobado por Pablo) -- al perder el
// foco del campo N° de Ficha (mismo disparador que la verificación de
// fichasUsadas, NUNCA tecla por tecla), si hay extracciones candidatas
// (mismos 4 filtros de extraccionesDisponibles, SIN el de decaídas) con esa
// misma ficha, se propone vincularlas -- la técnica SIEMPRE confirma
// explícito (nunca automático). Gateado por tipoI131Actual.requiereExtraccion
// (ablativa/dosis/dosis_barrido).
describe("TabPacientes -- Commit 2a (10/12): propuesta de vínculo por ficha en Extracción relacionada", () => {
  function extraccionFicha(overrides = {}) {
    return { id: "ex1", tipo: "i131_extraccion", fecha: new Date(), actividadMedida: 50, actividadCalculada: 50, viales: [], pacienteFicha: "4521", ...overrides };
  }
  async function abrirPickerYTiparFicha(user, ficha, tipo = "ablativa") {
    render(<TabPacientes catalogo={catalogo} usuario={usuarioConAccesoI131} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await user.click(await screen.findByText("+ Manual"));
    await user.click(screen.getByText("¿Es un caso distinto a Tc-99m?"));
    await user.selectOptions(labelInput("Isótopo"), "i131");
    await user.selectOptions(labelInput("Tipo de registro"), tipo);
    const fichaInput = labelInput("N° de Ficha");
    await user.type(fichaInput, ficha);
    fichaInput.blur();
  }
  afterEach(() => { actasI131PorTipo = {}; actasI131Callbacks = {}; anulacionesParaTest = []; });

  test("0 coincidencias -- no aparece ningún aviso (ni propuesta, ni 'no hay extracción con esa ficha')", async () => {
    // No importa que fichaEstado quede "verificando" (ese chequeo usa una
    // promesa deferida en este archivo, resolverFichaIntentoDeferido, que
    // sólo se resuelve a mano en los tests que la necesitan) -- la
    // propuesta por ficha de este commit es SÍNCRONA (fichaParaMatchExtraccion
    // se fija antes del await en chequearFicha), no depende de esa promesa.
    const user = userEvent.setup();
    await abrirPickerYTiparFicha(user, "4521");
    expect(screen.queryByText(/Encontré una extracción con la ficha/)).toBeNull();
    expect(screen.queryByText(/extracciones con la ficha/)).toBeNull();
    expect(screen.queryByText(/no hay.*extracci[oó]n.*ficha/i)).toBeNull();
  });

  test("1 coincidencia -- propone con Vincular/No; 'Vincular' fija la extracción en el picker y la propuesta desaparece", async () => {
    actasI131PorTipo.i131_extraccion = [extraccionFicha({ id: "ex1", pacienteFicha: "4521" })];
    const user = userEvent.setup();
    await abrirPickerYTiparFicha(user, "4521");
    expect(await screen.findByText(/Encontré una extracción con la ficha 4521/)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Vincular" }));
    expect(labelInput("Extracción relacionada").value).toBe("ex1");
    expect(screen.queryByText(/Encontré una extracción con la ficha/)).toBeNull();
  });

  test("1 coincidencia -- 'No' la descarta: no vincula nada y no vuelve a proponerse para esa misma ficha", async () => {
    actasI131PorTipo.i131_extraccion = [extraccionFicha({ id: "ex1", pacienteFicha: "4521" })];
    const user = userEvent.setup();
    await abrirPickerYTiparFicha(user, "4521");
    await screen.findByText(/Encontré una extracción con la ficha 4521/);

    await user.click(screen.getByRole("button", { name: "No" }));
    expect(screen.queryByText(/Encontré una extracción con la ficha/)).toBeNull();
    expect(labelInput("Extracción relacionada").value).toBe("");
  });

  test("varias coincidencias -- bloque separado para elegir, SIN acotar las opciones del picker existente", async () => {
    actasI131PorTipo.i131_extraccion = [
      extraccionFicha({ id: "ex1", pacienteFicha: "4521", fecha: new Date(Date.now() - 1000) }),
      extraccionFicha({ id: "ex2", pacienteFicha: "4521", fecha: new Date() }),
    ];
    const user = userEvent.setup();
    await abrirPickerYTiparFicha(user, "4521");
    expect(await screen.findByText(/Hay 2 extracciones con la ficha 4521/)).toBeTruthy();

    const opciones = Array.from(labelInput("Extracción relacionada").querySelectorAll("option")).map((o) => o.value);
    expect(opciones).toContain("ex1");
    expect(opciones).toContain("ex2"); // el <Sel> sigue intacto, nunca se acota

    const botonesVincular = screen.getAllByRole("button", { name: "Vincular" });
    expect(botonesVincular.length).toBe(2);
    await user.click(botonesVincular[0]);
    expect(labelInput("Extracción relacionada").value).not.toBe("");
  });

  test("coincidencia decaída -- se propone igual, con aviso de días (a diferencia del picker normal, que la oculta)", async () => {
    actasI131PorTipo.i131_extraccion = [extraccionFicha({
      id: "ex-decaida", pacienteFicha: "4521", actividadMedida: 2, actividadCalculada: 2,
      fecha: new Date(Date.now() - 100 * 24 * 60 * 60 * 1000),
    })];
    const user = userEvent.setup();
    await abrirPickerYTiparFicha(user, "4521");
    expect(await screen.findByText(/Encontré una extracción con la ficha 4521/)).toBeTruthy();
    expect(screen.getByText(/Decaída por debajo de 0,5 mCi/)).toBeTruthy();
    expect(screen.getByText(/se hizo hace \d+ días?\./)).toBeTruthy();

    // el picker normal (extraccionesDisponibles) sigue ocultándola -- sólo
    // aparece en la propuesta, el filtro de decaídas de siempre no se tocó.
    const opciones = Array.from(labelInput("Extracción relacionada").querySelectorAll("option")).map((o) => o.value);
    expect(opciones).not.toContain("ex-decaida");
  });

  test("ficha vieja guardada con guiones ('45-21') coincide con la tipeada sin separadores ('4521')", async () => {
    actasI131PorTipo.i131_extraccion = [extraccionFicha({ id: "ex-vieja", pacienteFicha: "45-21" })];
    const user = userEvent.setup();
    await abrirPickerYTiparFicha(user, "4521");
    expect(await screen.findByText(/Encontré una extracción con la ficha 4521/)).toBeTruthy();
  });

  // Punto 8 del plan -- gateado por tipoI131Actual.requiereExtraccion:
  // Captación no usa "Extracción relacionada" (ni la bandera, ni este
  // commit, la cambian), así que completar su ficha nunca debe proponer
  // nada aunque exista una extracción con esa misma ficha.
  test("Captación (sin requiereExtraccion) -- nunca propone, aunque exista una extracción con esa ficha", async () => {
    actasI131PorTipo.i131_extraccion = [extraccionFicha({ id: "ex1", pacienteFicha: "4521" })];
    const user = userEvent.setup();
    await abrirPickerYTiparFicha(user, "4521", "captacion");
    expect(screen.queryByText(/Encontré una extracción con la ficha/)).toBeNull();
    expect(screen.queryByText(/extracciones con la ficha/)).toBeNull();
    expect(screen.queryByText("Extracción relacionada")).toBeNull(); // ni el picker existe para este tipo
  });
});

// Commit "origen visible en la propuesta de vínculo por ficha" (11/12,
// aprobado por Pablo, opción A) -- el origen (madre/hijo/combinado/no
// disponible) tiene que estar ANTES de confirmar, en el propio bloque de
// propuesta, no solo en el aviso ámbar posterior (extraccionTieneOrigenDeHijo,
// que sigue sin tocarse -- ver el describe de esa función más arriba).
describe("TabPacientes -- origen visible en la propuesta de vínculo por ficha (11/12)", () => {
  function extraccionFicha(overrides = {}) {
    return { id: "ex1", tipo: "i131_extraccion", fecha: new Date(), actividadMedida: 50, actividadCalculada: 50, viales: [], pacienteFicha: "4521", ...overrides };
  }
  async function abrirPickerYTiparFicha(user, ficha, tipo = "ablativa") {
    render(<TabPacientes catalogo={catalogo} usuario={usuarioConAccesoI131} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await user.click(await screen.findByText("+ Manual"));
    await user.click(screen.getByText("¿Es un caso distinto a Tc-99m?"));
    await user.selectOptions(labelInput("Isótopo"), "i131");
    await user.selectOptions(labelInput("Tipo de registro"), tipo);
    const fichaInput = labelInput("N° de Ficha");
    await user.type(fichaInput, ficha);
    fichaInput.blur();
  }
  afterEach(() => { actasI131PorTipo = {}; actasI131Callbacks = {}; anulacionesParaTest = []; });

  test("1 coincidencia, extracción de vial MADRE -- 'vial MADRE' visible ANTES de confirmar", async () => {
    actasI131PorTipo.i131_vial = [{ id: "madre1", sedeId: "central", lote: "2026-045", forma: "solucion", fechaCalibracion: new Date() }];
    actasI131PorTipo.i131_extraccion = [extraccionFicha({ viales: [{ vialId: "madre1" }] })];
    const user = userEvent.setup();
    await abrirPickerYTiparFicha(user, "4521");
    expect(await screen.findByText(/extracción de vial MADRE, lote 2026-045/)).toBeTruthy();
  });

  test("1 coincidencia, extracción de vial HIJO -- 'vial HIJO' visible ANTES de confirmar (opción A: se propone igual)", async () => {
    actasI131PorTipo.i131_vial = [{ id: "hijo1", sedeId: "central", lote: "2026-045", forma: "solucion", madreId: "madre1", fechaCalibracion: new Date() }];
    actasI131PorTipo.i131_extraccion = [extraccionFicha({ viales: [{ vialId: "hijo1" }] })];
    const user = userEvent.setup();
    await abrirPickerYTiparFicha(user, "4521");
    expect(await screen.findByText(/extracción de vial HIJO, lote 2026-045/)).toBeTruthy();
  });

  test("1 coincidencia, vial no encontrado -- 'origen no disponible', NUNCA 'vial MADRE' por defecto", async () => {
    actasI131PorTipo.i131_vial = [];
    actasI131PorTipo.i131_extraccion = [extraccionFicha({ viales: [{ vialId: "vial-fantasma" }] })];
    const user = userEvent.setup();
    await abrirPickerYTiparFicha(user, "4521");
    expect(await screen.findByText(/extracción de origen no disponible/)).toBeTruthy();
    expect(screen.queryByText(/extracción de vial MADRE/)).toBeNull();
  });

  // "Combinar viales" (VialDetalle.jsx) permite mezclar madre+hijo en una
  // misma extracción -- caso de origen mixto, sin impedirlo.
  test("1 coincidencia, 'Combinar viales' con origen mixto (madre + hijo) -- 'vial MADRE y HIJO combinados'", async () => {
    actasI131PorTipo.i131_vial = [
      { id: "madre1", sedeId: "central", lote: "2026-045", forma: "solucion", fechaCalibracion: new Date() },
      { id: "hijo1", sedeId: "central", lote: "2026-046", forma: "solucion", madreId: "madre1", fechaCalibracion: new Date() },
    ];
    actasI131PorTipo.i131_extraccion = [extraccionFicha({ viales: [{ vialId: "madre1" }, { vialId: "hijo1" }] })];
    const user = userEvent.setup();
    await abrirPickerYTiparFicha(user, "4521");
    expect(await screen.findByText(/extracción de vial MADRE y HIJO combinados/)).toBeTruthy();
  });

  test("varias coincidencias -- el origen aparece por fila, junto a su botón Vincular", async () => {
    actasI131PorTipo.i131_vial = [
      { id: "madre1", sedeId: "central", lote: "2026-045", forma: "solucion", fechaCalibracion: new Date() },
      { id: "hijo1", sedeId: "central", lote: "2026-046", forma: "solucion", madreId: "madre1", fechaCalibracion: new Date() },
    ];
    actasI131PorTipo.i131_extraccion = [
      extraccionFicha({ id: "ex1", viales: [{ vialId: "madre1" }], fecha: new Date(Date.now() - 1000) }),
      extraccionFicha({ id: "ex2", viales: [{ vialId: "hijo1" }], fecha: new Date() }),
    ];
    const user = userEvent.setup();
    await abrirPickerYTiparFicha(user, "4521");
    expect(await screen.findByText(/Hay 2 extracciones con la ficha 4521/)).toBeTruthy();
    expect(screen.getByText("(vial MADRE)")).toBeTruthy();
    expect(screen.getByText("(vial HIJO)")).toBeTruthy();
  });
});

// Bug real (Pablo, 15/12, reportado en staging con Claudia Vegas): el id
// corto interno de "Captación y Centellograma" en TIPOS_I131 es
// "capt_centellograma" (abreviado, histórico) -- con vínculo a extracción
// de vial hijo, guardar() armaba el tipo de acta como
// `i131_${tipoI131Actual.id}` = "i131_capt_centellograma", un string que
// firestore.rules nunca reconoce (sólo "i131_captacion_centellograma",
// completo -- el mismo que usa addActaI131CaptacionCentellograma en el
// camino SIN vial hijo). El guardado se rechazaba SIEMPRE, para cualquier
// rol -- confirmado contra el emulador real y corregido en
// TabPacientes.jsx:1513 (traduce el id corto al string completo SOLO en
// ese punto, sin tocar TIPOS_I131 ni los demás tipos). Este test cubre
// exactamente el camino que rompía, para que no se rompa de nuevo en
// silencio: Captación y Centellograma + vial hijo, hasta el Guardar real.
describe("TabPacientes -- 'Captación y Centellograma' + vial hijo: tipo de acta correcto (bug real, 15/12)", () => {
  afterEach(() => {
    actasI131PorTipo = {};
    actasI131Callbacks = {};
    anulacionesParaTest = [];
    FLAG_MADRE_HIJO = false;
  });

  test("al guardar vinculado a una extracción de vial hijo, crearActaI131DiagnosticoConExtraccion recibe tipo 'i131_captacion_centellograma' (string COMPLETO, nunca 'i131_capt_centellograma')", async () => {
    FLAG_MADRE_HIJO = true;
    actasI131PorTipo.i131_vial = [{ id: "hijo1", sedeId: "central", lote: "HIJO-1", forma: "solucion", madreId: "madre1", fechaCalibracion: new Date() }];
    actasI131PorTipo.i131_extraccion = [{ id: "ex1", tipo: "i131_extraccion", fecha: new Date(), actividadMedida: 50, actividadCalculada: 50, viales: [{ vialId: "hijo1" }], pacienteFicha: "700010" }];
    const actasMod = await import("../../services/firestore/actas.js");
    const user = userEvent.setup();
    render(<TabPacientes catalogo={catalogo} usuario={usuarioConAccesoI131} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await user.click(await screen.findByText("+ Manual"));
    const fichaInput = labelInput("N° de Ficha");
    await user.type(fichaInput, "700010");
    fichaInput.blur();
    await screen.findByText("Verificando N° de Ficha...");
    await act(async () => {
      resolverFichaIntentoDeferido.resolver({ intento: "1" });
      await resolverFichaIntentoDeferido.promesa;
    });
    await user.type(labelInput("Apellido y nombre"), "perez combinado");
    await user.type(labelInput("DNI"), "30111299");
    await user.click(screen.getByText("¿Es un caso distinto a Tc-99m?"));
    await user.selectOptions(labelInput("Isótopo"), "i131");
    await user.selectOptions(labelInput("Tipo de registro"), "capt_centellograma");

    await user.click(await screen.findByText("Vincular"));
    const actividadInput = labelInput("Actividad administrada (µCi)");
    if (!actividadInput.value) await user.type(actividadInput, "10");

    await user.click(screen.getByRole("button", { name: "Guardar registro" }));
    await vi.waitFor(() => expect(actasMod.crearActaI131DiagnosticoConExtraccion).toHaveBeenCalledTimes(1));
    expect(actasMod.crearActaI131DiagnosticoConExtraccion.mock.calls[0][0].tipo).toBe("i131_captacion_centellograma");
    expect(actasMod.crearActaI131DiagnosticoConExtraccion.mock.calls[0][0].extraccionId).toBe("ex1");
  });
});

// Revisión de Pablo sobre el Commit 2a (misma fecha) -- 3 preguntas
// puntuales antes de commitear: XOR al confirmar una propuesta cuando YA
// había otra vía elegida (cápsula sellada / cápsula de stock / otra
// extracción manual), y qué pasa si la ficha cambia DESPUÉS de confirmar.
describe("TabPacientes -- Commit 2a (revisión): XOR al confirmar y vínculo desactualizado", () => {
  function extraccionFicha(overrides = {}) {
    return { id: "ex1", tipo: "i131_extraccion", fecha: new Date(), actividadMedida: 50, actividadCalculada: 50, viales: [], pacienteFicha: "4521", ...overrides };
  }
  async function abrirAblativa(user) {
    render(<TabPacientes catalogo={catalogo} usuario={usuarioConAccesoI131} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await user.click(await screen.findByText("+ Manual"));
    await user.click(screen.getByText("¿Es un caso distinto a Tc-99m?"));
    await user.selectOptions(labelInput("Isótopo"), "i131");
    await user.selectOptions(labelInput("Tipo de registro"), "ablativa");
  }
  afterEach(() => { actasI131PorTipo = {}; actasI131Callbacks = {}; anulacionesParaTest = []; FLAG_MADRE_HIJO = false; });

  test("sin ningún vínculo previo -- la propuesta NO muestra ningún aviso de 'reemplaza'", async () => {
    actasI131PorTipo.i131_extraccion = [extraccionFicha({ id: "ex1", pacienteFicha: "4521" })];
    const user = userEvent.setup();
    await abrirAblativa(user);
    const fichaInput = labelInput("N° de Ficha");
    await user.type(fichaInput, "4521");
    fichaInput.blur();
    expect(await screen.findByText(/Encontré una extracción con la ficha 4521/)).toBeTruthy();
    expect(screen.queryByText(/reemplaza/)).toBeNull();
  });

  test("punto 1 -- 'Cápsula de stock' ya elegida: avisa 'reemplaza' y Vincular limpia capsulaElegida (XOR)", async () => {
    FLAG_MADRE_HIJO = true;
    actasI131PorTipo.i131_vial = [{ id: "cap1", tipo: "i131_vial", sedeId: "central", forma: "capsula", lote: "CAP-1", actividadCalibrada: 100, fechaCalibracion: new Date() }];
    actasI131PorTipo.i131_extraccion = [extraccionFicha({ id: "ex1", pacienteFicha: "4521" })];
    const user = userEvent.setup();
    await abrirAblativa(user);
    await user.selectOptions(labelInput("Cápsula de stock"), "cap1");

    const fichaInput = labelInput("N° de Ficha");
    await user.type(fichaInput, "4521");
    fichaInput.blur();
    expect(await screen.findByText(/Encontré una extracción con la ficha 4521/)).toBeTruthy();
    expect(screen.getByText(/reemplaza la cápsula de stock ya elegida/)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Vincular" }));
    expect(labelInput("Cápsula de stock").value).toBe(""); // XOR: se limpió
    expect(labelInput("Extracción relacionada").value).toBe("ex1");
  });

  test("punto 1 -- 'cápsula sellada' ya tildada: avisa 'reemplaza' y Vincular la destilda (XOR)", async () => {
    actasI131PorTipo.i131_extraccion = [extraccionFicha({ id: "ex1", pacienteFicha: "4521" })];
    const user = userEvent.setup();
    await abrirAblativa(user);
    const checkbox = screen.getByText("Es una cápsula sellada (sin extracción de vial)").previousElementSibling;
    await user.click(checkbox);
    expect(checkbox.checked).toBe(true);

    const fichaInput = labelInput("N° de Ficha");
    await user.type(fichaInput, "4521");
    fichaInput.blur();
    expect(await screen.findByText(/reemplaza la cápsula sellada ya tildada/)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Vincular" }));
    expect(checkbox.checked).toBe(false); // XOR: se destildó
    expect(labelInput("Extracción relacionada").value).toBe("ex1");
  });

  test("punto 2 -- extracción manual ya elegida (distinta): avisa 'reemplaza' ANTES de confirmar, y Vincular la reemplaza", async () => {
    actasI131PorTipo.i131_extraccion = [
      extraccionFicha({ id: "ex-manual", pacienteFicha: "9999" }),
      extraccionFicha({ id: "ex-ficha", pacienteFicha: "4521" }),
    ];
    const user = userEvent.setup();
    await abrirAblativa(user);
    await user.selectOptions(labelInput("Extracción relacionada"), "ex-manual");
    expect(labelInput("Extracción relacionada").value).toBe("ex-manual");

    const fichaInput = labelInput("N° de Ficha");
    await user.type(fichaInput, "4521");
    fichaInput.blur();
    expect(await screen.findByText(/Encontré una extracción con la ficha 4521/)).toBeTruthy();
    expect(screen.getByText(/reemplaza la extracción ya elegida en el picker/)).toBeTruthy();
    expect(labelInput("Extracción relacionada").value).toBe("ex-manual"); // todavía no cambió nada -- sólo avisó

    await user.click(screen.getByRole("button", { name: "Vincular" }));
    expect(labelInput("Extracción relacionada").value).toBe("ex-ficha");
  });

  test("punto 3 -- cambiar la ficha después de vincular por ficha avisa que puede estar desactualizado, SIN limpiarlo solo", async () => {
    actasI131PorTipo.i131_extraccion = [extraccionFicha({ id: "ex1", pacienteFicha: "4521" })];
    const user = userEvent.setup();
    await abrirAblativa(user);

    const fichaInput = labelInput("N° de Ficha");
    await user.type(fichaInput, "4521");
    fichaInput.blur();
    await user.click(await screen.findByRole("button", { name: "Vincular" }));
    expect(labelInput("Extracción relacionada").value).toBe("ex1");
    expect(screen.queryByText(/La ficha cambió desde que vinculaste/)).toBeNull(); // todavía no cambió nada

    await user.clear(fichaInput);
    await user.type(fichaInput, "9999");
    expect(await screen.findByText(/La ficha cambió desde que vinculaste esta extracción por ficha/)).toBeTruthy();
    expect(labelInput("Extracción relacionada").value).toBe("ex1"); // nunca se limpia solo
  });

  test("punto 3 -- elegir manualmente del picker después de vincular por ficha apaga el aviso de desactualizado", async () => {
    actasI131PorTipo.i131_extraccion = [
      extraccionFicha({ id: "ex1", pacienteFicha: "4521" }),
      extraccionFicha({ id: "ex-otra", pacienteFicha: "7777" }),
    ];
    const user = userEvent.setup();
    await abrirAblativa(user);

    const fichaInput = labelInput("N° de Ficha");
    await user.type(fichaInput, "4521");
    fichaInput.blur();
    await user.click(await screen.findByRole("button", { name: "Vincular" }));

    await user.clear(fichaInput);
    await user.type(fichaInput, "9999");
    await screen.findByText(/La ficha cambió desde que vinculaste esta extracción por ficha/);

    // La técnica elige a mano otra extracción -- decisión explícita, el
    // aviso de "desactualizado" (que hablaba de la vinculación anterior)
    // ya no corresponde.
    await user.selectOptions(labelInput("Extracción relacionada"), "ex-otra");
    expect(screen.queryByText(/La ficha cambió desde que vinculaste/)).toBeNull();
  });
});

// Commit 3 "Barrido corporal / SPECT-CT I-131" (10/12, aprobado por Pablo)
// -- sigue siendo UN solo tipo (i131_dosis_barrido), nunca 2: subtipoBarrido
// ("barrido" | "spect_ct") decide qué texto mostrar/guardar. Ausente (acta
// vieja, de antes de este campo) = "barrido" siempre.
describe("TabPacientes -- Commit 3 (10/12): selector Barrido corporal / SPECT-CT I-131", () => {
  const LABEL_SEL = "Barrido corporal o SPECT-CT (obligatorio)";
  async function abrirYElegirIsotopoI131(user) {
    render(<TabPacientes catalogo={catalogo} usuario={usuarioConAccesoI131} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await user.click(await screen.findByText("+ Manual"));
    await user.click(screen.getByText("¿Es un caso distinto a Tc-99m?"));
    await user.selectOptions(labelInput("Isótopo"), "i131");
  }
  afterEach(() => { actasI131PorTipo = {}; actasI131Callbacks = {}; anulacionesParaTest = []; });

  test("el selector aparece SOLO para dosis_barrido, con las 2 opciones pedidas", async () => {
    const user = userEvent.setup();
    await abrirYElegirIsotopoI131(user);
    await user.selectOptions(labelInput("Tipo de registro"), "ablativa");
    expect(screen.queryByText(LABEL_SEL)).toBeNull();

    await user.selectOptions(labelInput("Tipo de registro"), "dosis_barrido");
    expect(screen.getByText(LABEL_SEL)).toBeTruthy();
    const opciones = Array.from(labelInput(LABEL_SEL).querySelectorAll("option")).map((o) => o.value);
    expect(opciones).toEqual(["", "barrido", "spect_ct"]);
  });

  // Ajuste de Pablo (post-Commit 3) -- único lugar que nombra los 2
  // subtipos juntos: la opción de "Tipo de registro" (elegida ANTES de que
  // exista ningún subtipoBarrido), para que la técnica sepa que SPECT-CT
  // está ahí. Insignias/CSV/impresos/toast NO cambian -- siguen mostrando
  // el subtipo real de cada acta vía tipoLabelInfo (ver los otros tests de
  // este describe), nunca este texto combinado.
  test("la opción 'Tipo de registro' para dosis_barrido dice 'Dosis para barrido corporal / SPECT-CT'", async () => {
    const user = userEvent.setup();
    await abrirYElegirIsotopoI131(user);
    expect(screen.getByRole("option", { name: "Dosis para barrido corporal / SPECT-CT" })).toBeTruthy();
    // Nunca el texto corto (ninguno de los 2 subtipos solos) en ESTA opción.
    expect(screen.queryByRole("option", { name: "Dosis para barrido corporal" })).toBeNull();
    expect(screen.queryByRole("option", { name: "Dosis para SPECT-CT I-131" })).toBeNull();
  });

  test("arranca VACÍO (nunca precargado) y bloquea Guardar hasta elegir", async () => {
    const user = userEvent.setup();
    await abrirYElegirIsotopoI131(user);
    await user.selectOptions(labelInput("Tipo de registro"), "dosis_barrido");
    expect(labelInput(LABEL_SEL).value).toBe("");

    await user.type(labelInput("Actividad administrada (mCi)"), "1.5");
    // Completa TODOS los demás campos obligatorios a propósito -- para que
    // el único motivo posible de disabled=true, en el primer chequeo, sea
    // el subtipo sin elegir (si no se aísla así, un mutation check que
    // borre el chequeo de subtipoBarrido no lo detecta -- hallazgo real
    // escribiendo este test).
    await user.type(labelInput("N° de Ficha"), "10");
    await user.type(labelInput("Apellido y nombre"), "Paciente Test");
    await act(async () => {
      resolverFichaIntentoDeferido.resolver({ intento: "1" });
      await resolverFichaIntentoDeferido.promesa;
    });
    await user.type(labelInput("DNI"), "99999999");
    await user.click(screen.getByText("Es una cápsula sellada (sin extracción de vial)").previousElementSibling);
    expect(screen.getByText("Guardar registro").disabled).toBe(true); // falta elegir subtipo, todo lo demás ya está

    await user.selectOptions(labelInput(LABEL_SEL), "barrido");
    expect(screen.getByText("Guardar registro").disabled).toBe(false); // ahora sí, nada más lo bloquea
  });

  test("se resetea al cambiar 'Tipo de registro' y volver a dosis_barrido", async () => {
    const user = userEvent.setup();
    await abrirYElegirIsotopoI131(user);
    await user.selectOptions(labelInput("Tipo de registro"), "dosis_barrido");
    await user.selectOptions(labelInput(LABEL_SEL), "spect_ct");
    expect(labelInput(LABEL_SEL).value).toBe("spect_ct");

    await user.selectOptions(labelInput("Tipo de registro"), "ablativa");
    await user.selectOptions(labelInput("Tipo de registro"), "dosis_barrido");
    expect(labelInput(LABEL_SEL).value).toBe("");
  });

  async function guardarDosisBarrido(user, { subtipo, actividad = "1.5" }) {
    await abrirYElegirIsotopoI131(user);
    await user.selectOptions(labelInput("Tipo de registro"), "dosis_barrido");
    await user.selectOptions(labelInput(LABEL_SEL), subtipo);
    await user.type(labelInput("Actividad administrada (mCi)"), actividad);
    await user.type(labelInput("N° de Ficha"), "10");
    // Tipear en el próximo campo hace blur de la ficha (dispara chequearFicha) --
    // mismo criterio ya usado en los tests de "Cápsula de stock" de este archivo.
    await user.type(labelInput("Apellido y nombre"), "Paciente Test");
    await act(async () => {
      resolverFichaIntentoDeferido.resolver({ intento: "1" });
      await resolverFichaIntentoDeferido.promesa;
    });
    await user.type(labelInput("DNI"), "99999999");
    const checkbox = screen.getByText("Es una cápsula sellada (sin extracción de vial)").previousElementSibling;
    await user.click(checkbox); // atajo -- XOR resuelto sin tener que armar una extracción de Parte A
    await user.click(screen.getByText("Guardar registro"));
  }

  test("guarda subtipoBarrido correcto -- 'barrido' y 'spect_ct', por separado", async () => {
    const mod = await import("../../services/firestore/actas.js");
    let user = userEvent.setup();
    await guardarDosisBarrido(user, { subtipo: "barrido" });
    await waitFor(() => expect(mod.addActaI131DosisBarrido).toHaveBeenCalled());
    expect(mod.addActaI131DosisBarrido.mock.calls[0][0].subtipoBarrido).toBe("barrido");

    cleanup();
    user = userEvent.setup();
    await guardarDosisBarrido(user, { subtipo: "spect_ct" });
    await waitFor(() => expect(mod.addActaI131DosisBarrido).toHaveBeenCalledTimes(2));
    expect(mod.addActaI131DosisBarrido.mock.calls[1][0].subtipoBarrido).toBe("spect_ct");
  });

  test("el toast de guardado dice el SUBTIPO elegido, no el label genérico de la pestaña", async () => {
    const onToast = vi.fn();
    render(<TabPacientes catalogo={catalogo} usuario={usuarioConAccesoI131} esAdmin={false} onToast={onToast} nav={null} />);
    await userEvent.setup().click(await screen.findByText("+ Manual"));
    const user = userEvent.setup();
    await user.click(screen.getByText("¿Es un caso distinto a Tc-99m?"));
    await user.selectOptions(labelInput("Isótopo"), "i131");
    await user.selectOptions(labelInput("Tipo de registro"), "dosis_barrido");
    await user.selectOptions(labelInput(LABEL_SEL), "spect_ct");
    await user.type(labelInput("Actividad administrada (mCi)"), "1.5");
    await user.type(labelInput("N° de Ficha"), "10");
    await user.type(labelInput("Apellido y nombre"), "Paciente Toast");
    await act(async () => {
      resolverFichaIntentoDeferido.resolver({ intento: "1" });
      await resolverFichaIntentoDeferido.promesa;
    });
    await user.type(labelInput("DNI"), "99999999");
    await user.click(screen.getByText("Es una cápsula sellada (sin extracción de vial)").previousElementSibling);
    await user.click(screen.getByText("Guardar registro"));
    await waitFor(() => expect(onToast).toHaveBeenCalledWith(expect.stringContaining("Dosis para SPECT-CT I-131 registrado")));
  });

  describe("aviso de rango (1 a 2 mCi, NO bloqueante, SOLO para spect_ct)", () => {
    async function elegirSubtipoYActividad(user, subtipo, actividad) {
      await abrirYElegirIsotopoI131(user);
      await user.selectOptions(labelInput("Tipo de registro"), "dosis_barrido");
      await user.selectOptions(labelInput(LABEL_SEL), subtipo);
      await user.type(labelInput("Actividad administrada (mCi)"), actividad);
    }
    const TEXTO_AVISO = /se administra habitualmente entre 1 y 2 mCi/;

    test("spect_ct DENTRO de 1-2 mCi -- sin aviso", async () => {
      const user = userEvent.setup();
      await elegirSubtipoYActividad(user, "spect_ct", "1.5");
      expect(screen.queryByText(TEXTO_AVISO)).toBeNull();
    });

    test("spect_ct FUERA de 1-2 mCi (por debajo) -- aviso, Guardar NUNCA bloqueado por esto", async () => {
      const user = userEvent.setup();
      await elegirSubtipoYActividad(user, "spect_ct", "0.5");
      expect(await screen.findByText(TEXTO_AVISO)).toBeTruthy();
      // completar el resto para confirmar que ESTE aviso no es lo que bloquea.
      await user.type(labelInput("N° de Ficha"), "10");
      await user.type(labelInput("Apellido y nombre"), "Paciente Test");
      await act(async () => {
        resolverFichaIntentoDeferido.resolver({ intento: "1" });
        await resolverFichaIntentoDeferido.promesa;
      });
      await user.type(labelInput("DNI"), "99999999");
      await user.click(screen.getByText("Es una cápsula sellada (sin extracción de vial)").previousElementSibling);
      expect(screen.getByText("Guardar registro").disabled).toBe(false);
    });

    test("spect_ct FUERA de 1-2 mCi (por arriba) -- aviso", async () => {
      const user = userEvent.setup();
      await elegirSubtipoYActividad(user, "spect_ct", "3");
      expect(await screen.findByText(TEXTO_AVISO)).toBeTruthy();
    });

    test("'barrido' fuera de ese rango -- NUNCA aviso (sólo aplica a spect_ct)", async () => {
      const user = userEvent.setup();
      await elegirSubtipoYActividad(user, "barrido", "50");
      expect(screen.queryByText(TEXTO_AVISO)).toBeNull();
    });
  });

  describe("display de una acta ya guardada (insignia + CSV) -- Libro 2", () => {
    function actaDosisBarrido(overrides = {}) {
      return {
        id: "db1", tipo: "i131_dosis_barrido", sedeId: "central",
        pacienteFicha: "10", pacienteNombre: "Paciente DB", pacienteDni: "99999999",
        fecha: new Date(), actividadAdministrada: 1.5, unidadActividad: "mCi", usuarioNombre: "Tec",
        ...overrides,
      };
    }
    afterEach(() => { actasI131PorTipo = {}; actasI131Callbacks = {}; anulacionesParaTest = []; });

    test("subtipoBarrido:'spect_ct' -- insignia 'Dosis para SPECT-CT I-131'", async () => {
      actasI131PorTipo.i131_dosis_barrido = [actaDosisBarrido({ subtipoBarrido: "spect_ct" })];
      render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} nav={null} />);
      expect((await screen.findAllByText("Dosis para SPECT-CT I-131")).length).toBeGreaterThan(0);
    });

    test("SIN subtipoBarrido (acta vieja) -- insignia 'Dosis para barrido corporal', nunca crashea", async () => {
      actasI131PorTipo.i131_dosis_barrido = [actaDosisBarrido()]; // sin el campo
      render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} nav={null} />);
      expect((await screen.findAllByText("Dosis para barrido corporal")).length).toBeGreaterThan(0);
    });

    test("CSV: columna 'Tipo de registro' refleja el subtipo (spect_ct) y el fallback (ausente)", async () => {
      actasI131PorTipo.i131_dosis_barrido = [
        actaDosisBarrido({ id: "db-spect", pacienteFicha: "10", subtipoBarrido: "spect_ct" }),
        actaDosisBarrido({ id: "db-vieja", pacienteFicha: "11" }),
      ];
      const { descargarArchivo } = await import("../../helpers/descargarArchivo.js");
      const user = userEvent.setup();
      render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} nav={null} />);
      await user.click(await screen.findByRole("button", { name: "↓ CSV" }));
      const contenido = descargarArchivo.mock.calls[0][0];
      const [header, ...filas] = contenido.split("\r\n");
      const columnasHeader = header.split("\t");
      const idxTipo = columnasHeader.indexOf("Tipo de registro");
      const idxFicha = columnasHeader.indexOf("N° Ficha");
      const filaSpect = filas.find((f) => f.split("\t")[idxFicha] === "10");
      const filaVieja = filas.find((f) => f.split("\t")[idxFicha] === "11");
      expect(filaSpect.split("\t")[idxTipo]).toBe("Dosis para SPECT-CT I-131");
      expect(filaVieja.split("\t")[idxTipo]).toBe("Dosis para barrido corporal");
    });
  });
});

// Cambio de diseño (12/12, aprobado por Pablo) -- "Hora real de
// administración" ya no se tipea acá (se sacó de los 3 diagnósticos del
// Paso 2, se mudó a VialDetalle.jsx), y el vínculo a una extracción ahora
// autocompleta Actividad administrada/Lote (D13, mismo criterio que
// "Cápsula de stock") y muestra la hora + el aviso >15% para los 6 tipos
// con requiereExtraccionEfectivo (antes el aviso sólo existía para los 3
// diagnósticos restringidos a hijo). Tests nuevos únicamente -- no se
// reescribe nada de los describe existentes.
describe("TabPacientes -- autocompletado desde la extracción vinculada (cambio de diseño, 12/12)", () => {
  function extraccionFicha(overrides = {}) {
    return { id: "ex1", tipo: "i131_extraccion", fecha: new Date(), actividadMedida: 50, actividadCalculada: 50, viales: [], pacienteFicha: "4521", ...overrides };
  }
  async function abrirPickerYTiparFicha(user, ficha, tipo = "ablativa") {
    render(<TabPacientes catalogo={catalogo} usuario={usuarioConAccesoI131} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await user.click(await screen.findByText("+ Manual"));
    await user.click(screen.getByText("¿Es un caso distinto a Tc-99m?"));
    await user.selectOptions(labelInput("Isótopo"), "i131");
    await user.selectOptions(labelInput("Tipo de registro"), tipo);
    const fichaInput = labelInput("N° de Ficha");
    await user.type(fichaInput, ficha);
    fichaInput.blur();
  }
  afterEach(() => { actasI131PorTipo = {}; actasI131Callbacks = {}; anulacionesParaTest = []; });

  test("ablativa -- al vincular por ficha, autocompleta Actividad administrada (mCi) y Lote con los datos de la extracción", async () => {
    actasI131PorTipo.i131_vial = [{ id: "madre1", sedeId: "central", lote: "LOTE-X", forma: "solucion", fechaCalibracion: new Date() }];
    actasI131PorTipo.i131_extraccion = [extraccionFicha({
      id: "ex1", pacienteFicha: "4521", actividadMedida: 10, actividadCalculada: 10,
      fecha: new Date(), horaAdministracion: new Date(), viales: [{ vialId: "madre1" }],
    })];
    const user = userEvent.setup();
    await abrirPickerYTiparFicha(user, "4521", "ablativa");
    await screen.findByText(/Encontré una extracción con la ficha 4521/);
    await user.click(screen.getByRole("button", { name: "Vincular" }));
    expect(labelInput("Actividad administrada (mCi)").value).toBe("10");
    expect(labelInput("Lote / cápsula").value).toBe("LOTE-X");
  });

  test("ablativa -- D13: con Actividad administrada y Lote YA tipeados, vincular no los pisa", async () => {
    actasI131PorTipo.i131_vial = [{ id: "madre1", sedeId: "central", lote: "LOTE-X", forma: "solucion", fechaCalibracion: new Date() }];
    actasI131PorTipo.i131_extraccion = [extraccionFicha({
      id: "ex1", pacienteFicha: "4521", actividadMedida: 10, actividadCalculada: 10,
      fecha: new Date(), horaAdministracion: new Date(), viales: [{ vialId: "madre1" }],
    })];
    const user = userEvent.setup();
    await abrirPickerYTiparFicha(user, "4521", "ablativa");
    await user.type(labelInput("Actividad administrada (mCi)"), "99");
    await user.type(labelInput("Lote / cápsula"), "LOTE-MANUAL");
    await screen.findByText(/Encontré una extracción con la ficha 4521/);
    await user.click(screen.getByRole("button", { name: "Vincular" }));
    expect(labelInput("Actividad administrada (mCi)").value).toBe("99");
    expect(labelInput("Lote / cápsula").value).toBe("LOTE-MANUAL");
  });

  test("dosis (hipertiroidismo) -- extracción con 2 viales: Lote se autocompleta combinado ('LOTE1 + LOTE2')", async () => {
    actasI131PorTipo.i131_vial = [
      { id: "v1", sedeId: "central", lote: "LOTE1", forma: "solucion", fechaCalibracion: new Date() },
      { id: "v2", sedeId: "central", lote: "LOTE2", forma: "solucion", fechaCalibracion: new Date() },
    ];
    actasI131PorTipo.i131_extraccion = [extraccionFicha({
      id: "ex1", pacienteFicha: "4521", actividadMedida: 10, actividadCalculada: 10,
      fecha: new Date(), horaAdministracion: new Date(), viales: [{ vialId: "v1" }, { vialId: "v2" }],
    })];
    const user = userEvent.setup();
    await abrirPickerYTiparFicha(user, "4521", "dosis");
    await screen.findByText(/Encontré una extracción con la ficha 4521/);
    await user.click(screen.getByRole("button", { name: "Vincular" }));
    expect(labelInput("Lote / cápsula").value).toBe("LOTE1 + LOTE2");
  });

  test("captación (diagnóstico restringido a hijo, bandera prendida) -- autocompleta Actividad administrada (µCi), sin campo Lote", async () => {
    FLAG_MADRE_HIJO = true;
    actasI131PorTipo.i131_vial = [{ id: "hijo1", sedeId: "central", lote: "LOTE-HIJO", forma: "solucion", madreId: "madre1", fechaCalibracion: new Date() }];
    actasI131PorTipo.i131_extraccion = [extraccionFicha({
      id: "ex1", pacienteFicha: "4521", actividadMedida: 0.09, actividadCalculada: 0.09,
      fecha: new Date(), horaAdministracion: new Date(), viales: [{ vialId: "hijo1" }],
    })];
    const user = userEvent.setup();
    await abrirPickerYTiparFicha(user, "4521", "captacion");
    await screen.findByText(/Encontré una extracción con la ficha 4521/);
    await user.click(screen.getByRole("button", { name: "Vincular" }));
    expect(labelInput("Actividad administrada (µCi)").value).toBe("90");
    expect(screen.queryByText("Lote / cápsula")).toBeNull();
  });

  test("ablativa, picker manual 'Extracción relacionada' -- el mismo autocompletado también aplica ahí (no sólo al vincular por ficha)", async () => {
    actasI131PorTipo.i131_vial = [{ id: "madre1", sedeId: "central", lote: "LOTE-MANUAL-PICKER", forma: "solucion", fechaCalibracion: new Date() }];
    actasI131PorTipo.i131_extraccion = [extraccionFicha({
      id: "ex1", pacienteFicha: "9999", actividadMedida: 20, actividadCalculada: 20,
      fecha: new Date(), horaAdministracion: new Date(), viales: [{ vialId: "madre1" }],
    })];
    const user = userEvent.setup();
    render(<TabPacientes catalogo={catalogo} usuario={usuarioConAccesoI131} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await user.click(await screen.findByText("+ Manual"));
    await user.click(screen.getByText("¿Es un caso distinto a Tc-99m?"));
    await user.selectOptions(labelInput("Isótopo"), "i131");
    await user.selectOptions(labelInput("Tipo de registro"), "ablativa");
    await user.selectOptions(labelInput("Extracción relacionada"), "ex1");
    expect(labelInput("Actividad administrada (mCi)").value).toBe("20");
    expect(labelInput("Lote / cápsula").value).toBe("LOTE-MANUAL-PICKER");
  });

  test("ablativa -- muestra 'Hora real de administración (de la extracción)' de sólo lectura tras vincular (antes era editable y sólo existía para los 3 diagnósticos)", async () => {
    const hora = new Date("2026-12-01T10:30:00");
    actasI131PorTipo.i131_extraccion = [extraccionFicha({
      id: "ex1", pacienteFicha: "4521", actividadMedida: 10, actividadCalculada: 10,
      fecha: hora, horaAdministracion: hora,
    })];
    const user = userEvent.setup();
    await abrirPickerYTiparFicha(user, "4521", "ablativa");
    await screen.findByText(/Encontré una extracción con la ficha 4521/);
    await user.click(screen.getByRole("button", { name: "Vincular" }));
    expect(screen.getByText(/Hora real de administración \(de la extracción\)/)).toBeTruthy();
  });

  test("ablativa -- aviso >15% aparece si la actividad administrada difiere de la de la extracción decaída (antes nunca existía para dosis)", async () => {
    actasI131PorTipo.i131_extraccion = [extraccionFicha({
      id: "ex1", pacienteFicha: "4521", actividadMedida: 10, actividadCalculada: 10,
      fecha: new Date(), horaAdministracion: new Date(),
    })];
    const user = userEvent.setup();
    await abrirPickerYTiparFicha(user, "4521", "ablativa");
    await user.type(labelInput("Actividad administrada (mCi)"), "50");
    await screen.findByText(/Encontré una extracción con la ficha 4521/);
    await user.click(screen.getByRole("button", { name: "Vincular" }));
    expect(screen.getByText(/difiere de la actividad de la extracción/)).toBeTruthy();
  });

  test("ablativa -- sin aviso cuando la actividad administrada coincide con la oficial decaída", async () => {
    actasI131PorTipo.i131_extraccion = [extraccionFicha({
      id: "ex1", pacienteFicha: "4521", actividadMedida: 10, actividadCalculada: 10,
      fecha: new Date(), horaAdministracion: new Date(),
    })];
    const user = userEvent.setup();
    await abrirPickerYTiparFicha(user, "4521", "ablativa");
    await screen.findByText(/Encontré una extracción con la ficha 4521/);
    await user.click(screen.getByRole("button", { name: "Vincular" }));
    expect(screen.queryByText(/difiere de la actividad de la extracción/)).toBeNull();
  });

  test("extracción vieja SIN horaAdministracion (anterior a este cambio) -- no muestra el dato ni el aviso, y el disabled de Guardar es IDÉNTICO al de una extracción CON horaAdministracion (la hora ya no influye en absoluto)", async () => {
    async function prepararYLeerDisabled(overridesExtraccion) {
      actasI131PorTipo.i131_extraccion = [extraccionFicha({ id: "ex1", pacienteFicha: "4521", actividadMedida: 10, actividadCalculada: 10, ...overridesExtraccion })];
      const user = userEvent.setup();
      await abrirPickerYTiparFicha(user, "4521", "ablativa");
      await screen.findByText(/Encontré una extracción con la ficha 4521/);
      await user.click(screen.getByRole("button", { name: "Vincular" }));
      // Mismos 2 campos completados a mano en los 2 casos -- lo ÚNICO que
      // cambia entre una corrida y la otra es si la extracción vinculada
      // tiene horaAdministracion o no (nunca el resto del formulario).
      await user.type(labelInput("Actividad administrada (mCi)"), "10");
      await user.type(labelInput("Lote / cápsula"), "LOTE-X");
      const sinDatoDeHora = screen.queryByText(/Hora real de administración \(de la extracción\)/) === null;
      const sinAviso = screen.queryByText(/difiere de la actividad de la extracción/) === null;
      const disabled = screen.getByRole("button", { name: "Guardar registro" }).disabled;
      cleanup();
      actasI131PorTipo = {};
      return { disabled, sinDatoDeHora, sinAviso };
    }
    const sinHora = await prepararYLeerDisabled({});
    expect(sinHora.sinDatoDeHora).toBe(true);
    expect(sinHora.sinAviso).toBe(true);
    const conHora = await prepararYLeerDisabled({ horaAdministracion: new Date() });
    expect(sinHora.disabled).toBe(conHora.disabled);
  });
});

// Botón atrás de Android (18/12, Commit 4b -- ver useAtrasCierraNivel.js):
// "Nuevo registro de paciente" como nivel propio (no envuelto en <Modal>).
// Mismo esquema de pruebas que VialDetalle.test.jsx -- reset de la pila +
// 1 pushState real antes de cada test, drenaje acotado de popstates
// pendientes después. Scopeado a ESTE describe (no al archivo entero: el
// resto de TabPacientes.test.jsx no usa el historial para nada).
describe("TabPacientes -- botón atrás: 'Nuevo registro de paciente' como nivel", () => {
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
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await user.click(await screen.findByText("+ Manual"));
    await screen.findByText("Nuevo registro de paciente");

    const esperar = esperarPopstates(1);
    history.back();
    await esperar;

    expect(screen.queryByText("Nuevo registro de paciente")).toBeNull();
  });

  // Reusa el mismo flujo MIBG que los tests de "doble clic"/"Cancelar
  // deshabilitado" de más arriba en este archivo -- es el único camino de
  // guardar() que deja guardandoTransaccionReal en true el tiempo
  // suficiente para probar el bloqueo.
  test("con guardandoTransaccionReal=true (transacción MIBG en vuelo) un atrás no cierra el formulario", async () => {
    const mibgLotesMod = await import("../../services/firestore/mibgLotes.js");
    vi.spyOn(mibgLotesMod, "listenMibgLotes").mockImplementation((cb) => listenerCon(cb, [
      { id: "lote-mibg-atras", sedeId: "central", isotopoId: "mibg", numeroLote: "123-45678", proveedor: "IPEN", actividadCalibrada: 20, volumen: 2, fechaHoraCalibracion: new Date(), fecha: new Date() },
    ]));
    let resolverTransaccion;
    vi.spyOn(mibgLotesMod, "administrarMibgTransaction")
      .mockImplementation(() => new Promise((resolve) => { resolverTransaccion = resolve; }));

    const user = userEvent.setup();
    render(<TabPacientes catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} nav={null} />);
    await user.click(await screen.findByText("+ Manual"));
    const fichaInput = labelInput("N° de Ficha");
    await user.type(fichaInput, "999992");
    fichaInput.blur();
    await screen.findByText("Verificando N° de Ficha...");
    await act(async () => {
      resolverFichaIntentoDeferido.resolver({ intento: "1" });
      await resolverFichaIntentoDeferido.promesa;
    });
    await user.type(labelInput("Apellido y nombre"), "Paciente Atras Test");
    await user.type(labelInput("DNI"), "99999990");
    await user.click(screen.getByText("¿Es un caso distinto a Tc-99m?"));
    await user.selectOptions(labelInput("Isótopo"), "i131");
    await user.selectOptions(labelInput("Tipo de registro"), "mibg");
    await user.selectOptions(labelInput("Sitio de inyección"), "DMD");
    await user.selectOptions(labelInput("Lote de MIBG disponible"), "lote-mibg-atras");
    await user.type(labelInput("Dosis administrada (mCi)"), "10");

    await user.click(screen.getByRole("button", { name: "Guardar registro" }));
    expect(screen.getByRole("button", { name: "Cancelar" }).disabled).toBe(true); // guardandoTransaccionReal=true

    const esperar = esperarPopstates(2); // atrás real + go(1) de restauración
    history.back();
    await esperar;

    // Sigue abierto, con la transacción todavía en vuelo.
    expect(screen.getByRole("button", { name: "Cancelar" }).disabled).toBe(true);

    await act(async () => { resolverTransaccion(); await Promise.resolve(); });
  });
});
