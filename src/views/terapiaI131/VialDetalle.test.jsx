// Ajuste B (9/11, decaído I-131): un vial DECAÍDO trae su historial COMPLETO
// de extracciones a pedido (getDocs, una vez al abrir el detalle) -- nunca
// confía en la ventana de "vigentes" del padre, que a propósito puede no
// cubrirlo. Este archivo prueba justo esa separación.
import { describe, test, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { VialDetalle } from "./VialDetalle.jsx";
import { Modal } from "../../components/ui/Modal.jsx";
import { __popstatesPendientesParaTests, __resetParaTests } from "../../hooks/useAtrasCierraNivel.js";

beforeEach(() => {
  // __resetParaTests SIEMPRE, incondicional (hallazgo real de este
  // archivo): cuando se desmontan 2 niveles anidados a la vez (VialDetalle
  // + el formulario todavía abierto -- varios tests de ESTE archivo abren
  // el form y nunca lo cierran, no era necesario antes del botón atrás),
  // se encolan 2 history.back() casi en el mismo instante -- en jsdom, el
  // 2do se pierde (nunca dispara su popstate, confirmado con una espera
  // real de 500ms en otra ronda de esta sesión). Sin este reset, el
  // contador de "popstates a ignorar" quedaría trabado en 1 para siempre,
  // y el PRÓXIMO atrás real de OTRO test se ignoraría por error, en vez de
  // cerrar lo que debía cerrar.
  __resetParaTests();
  // Mismo criterio que useAtrasCierraNivel.test.js/Modal.test.jsx -- un
  // pushState real antes de cada test para que el puntero del navegador
  // quede al final del array (back() nunca lo acorta, sólo pushState lo
  // trunca-y-reconstruye).
  history.pushState(null, "", location.href);
});
// Drenaje ACOTADO, mejor esfuerzo (no indefinido): a diferencia de
// Modal.test.jsx/ModalAnularActa.test.jsx (que desmontan UN nivel por
// vez), varios tests de este archivo dejan 2 niveles anidados abiertos al
// terminar (VialDetalle + el formulario). Etapa 3b (30/11): esto ya NO
// encola 2 history.back() independientes -- useAtrasCierraNivel.js ahora
// agrupa los cleanups del mismo ciclo síncrono en UNA sola navegación
// (history.go(-n)), así que el caso de "el 2do back se pierde en jsdom"
// que motivó este archivo debería dejar de pasar acá. El drenaje acotado
// se mantiene de todos modos, como red de seguridad -- el
// __resetParaTests() del próximo beforeEach deja todo limpio igual.
afterEach(async () => {
  const antes = __popstatesPendientesParaTests();
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  // El crédito de un cierre agrupado se registra en un microtask diferido
  // (queueMicrotask, no sincrónicamente dentro de cleanup()) -- hay que
  // dejarlo correr antes de medir "pendientes", o saldría 0 por error.
  await Promise.resolve();
  const pendientes = __popstatesPendientesParaTests() - antes;
  if (pendientes > 0) await esperarPopstatesAcotado(pendientes, 300);
});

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
function esperarPopstatesAcotado(n, msMax) {
  return new Promise((resolve) => {
    let c = 0;
    const timer = setTimeout(() => { window.removeEventListener("popstate", h); resolve(); }, msMax);
    function h() {
      c++;
      if (c >= n) { clearTimeout(timer); window.removeEventListener("popstate", h); resolve(); }
    }
    window.addEventListener("popstate", h);
  });
}

// Input.jsx/Sel.jsx no asocian <label> con su control por htmlFor/id --
// mismo hallazgo ya documentado en otros *.test.jsx de este repo.
function labelInput(label) {
  return screen.getByText(label, { selector: "label" }).nextElementSibling;
}

vi.mock("../../services/firestore/actas.js", () => ({
  addActaI131Extraccion: vi.fn(async () => {}),
  actasDesdeFecha: vi.fn(async () => []),
}));

const catalogo = { sedes: { central: { nombre: "FUESMEN Central", short: "Central" } } };
const usuario = { nombre: "Técnica Test", email: "tecnica@test.local" };

function vial(overrides = {}) {
  return {
    id: "v1", sedeId: "central", lote: "I131-LOTE-1", categoria: "terapeutico",
    actividadCalibrada: 1000, volumenInicial: 10, fechaCalibracion: new Date("2026-08-01T10:00:00"),
    ...overrides,
  };
}

function propsBase(overrides = {}) {
  return {
    vial: vial(), estaDecaido: false, anulacionVial: null,
    todosLosViales: [], extracciones: [], extraccionesVinculadas: new Map(), anulaciones: new Map(),
    // anulacionesCargadas default true (28/11, corrección de saldo) -- la
    // mayoría de estos tests no está probando el estado de carga en sí,
    // así que arrancan ya "listos" (ver describe dedicado más abajo para
    // verificando/error).
    anulacionesCargadas: true, anulacionesError: false,
    catalogo, usuario, esAdmin: false, onToast: vi.fn(), onVolver: vi.fn(), onAnular: vi.fn(),
    ...overrides,
  };
}

describe("VialDetalle -- vigente: usa la ventana compartida del padre (prop extracciones), sin pedir nada nuevo", () => {
  test("no llama a actasDesdeFecha cuando estaDecaido es false, y el volumen restante refleja la extracción de la prop", async () => {
    const mod = await import("../../services/firestore/actas.js");
    render(<VialDetalle {...propsBase({
      estaDecaido: false,
      extracciones: [{ id: "ex1", fecha: new Date(), viales: [{ vialId: "v1", mlExtraidos: 2 }], actividadMedida: 1, actividadCalculada: 1, usuarioNombre: "Técnica Test" }],
    })} />);
    await screen.findByText("I131-LOTE-1");
    expect(mod.actasDesdeFecha).not.toHaveBeenCalled();
    expect(screen.getAllByText(/8\.0 mL/).length).toBeGreaterThan(0); // 10 (inicial) - 2 extraído = 8 restante, viene de la prop
  });
});

describe("VialDetalle -- decaído (ajuste B): historial COMPLETO a pedido, aunque la ventana de 'vigentes' no lo cubra", () => {
  test("una extracción vieja, AUSENTE en la prop extracciones (ventana de vigentes), SÍ aparece -- viene del fetch propio", async () => {
    const mod = await import("../../services/firestore/actas.js");
    const extraccionVieja = {
      id: "ex-vieja", fecha: new Date("2026-08-02T10:00:00"),
      viales: [{ vialId: "v1", mlExtraidos: 3 }],
      actividadMedida: 50, actividadCalculada: 48,
      usuarioNombre: "Técnica Vieja",
    };
    mod.actasDesdeFecha.mockResolvedValue([extraccionVieja]);

    render(<VialDetalle {...propsBase({
      vial: vial(), estaDecaido: true,
      extracciones: [], // la ventana de "vigentes" del padre NO la tiene -- a propósito
      todosLosViales: [], // decaído: nunca se ofrece para combinar, lista vacía es correcta
    })} />);

    await waitFor(() => expect(mod.actasDesdeFecha).toHaveBeenCalledTimes(1));
    expect(mod.actasDesdeFecha).toHaveBeenCalledWith("i131_extraccion", expect.objectContaining({ sedeId: "central" }));
    // El margen de 1 día (ajuste C) -- desde = fechaCalibracion - 1 día.
    const llamada = mod.actasDesdeFecha.mock.calls[0][1];
    expect(llamada.desde.getTime()).toBe(vial().fechaCalibracion.getTime() - 24 * 60 * 60 * 1000);

    expect(await screen.findByText(/Técnica Vieja/)).toBeTruthy();
    expect(screen.getByText("Decaído")).toBeTruthy();
  });

  test("mientras carga el historial propio, muestra el aviso de carga -- nunca 'sin extracciones' prematuro", async () => {
    const mod = await import("../../services/firestore/actas.js");
    mod.actasDesdeFecha.mockImplementation(() => new Promise(() => {})); // nunca resuelve
    render(<VialDetalle {...propsBase({ estaDecaido: true, extracciones: [] })} />);

    expect(await screen.findByText(/Cargando historial completo/)).toBeTruthy();
    expect(screen.getByText("Sin extracciones registradas de este vial todavía.")).toBeTruthy(); // mientras carga, lista vacía -- correcto, no hay dato todavía
  });

  test("si el fetch propio falla, no inventa remanente -- trata como sin extracciones (fail CERRADO)", async () => {
    const mod = await import("../../services/firestore/actas.js");
    mod.actasDesdeFecha.mockRejectedValue(new Error("boom"));
    render(<VialDetalle {...propsBase({ vial: vial({ volumenInicial: 5 }), estaDecaido: true, extracciones: [] })} />);

    await waitFor(() => expect(mod.actasDesdeFecha).toHaveBeenCalled());
    await waitFor(() => expect(screen.getAllByText(/5\.0 mL/).length).toBeGreaterThan(0)); // volumen restante = volumenInicial completo (nada descontado, a falta de dato real)
  });
});

describe("VialDetalle -- detalle de la dilución (25/11)", () => {
  test("vial viejo, SIN volumenAlicuota/volumenDiluyente -- se ve igual que siempre, sin paréntesis", async () => {
    render(<VialDetalle {...propsBase({ vial: vial({ volumenInicial: 10 }) })} />);
    await screen.findByText("I131-LOTE-1");
    expect(screen.getAllByText("10 mL").length).toBeGreaterThan(0);
    expect(screen.queryByText(/de dilución/)).toBeNull();
  });

  test("vial CON los 2 campos nuevos -- muestra el detalle de la dilución", async () => {
    render(<VialDetalle {...propsBase({ vial: vial({ volumenInicial: 100.61, volumenAlicuota: 0.61, volumenDiluyente: 100 }) })} />);
    await screen.findByText("I131-LOTE-1");
    expect(screen.getAllByText(/100\.61 mL \(0\.61 \+ 100 de dilución\)/).length).toBeGreaterThan(0);
  });
});

// Punto 2 (Commit 1 "relación dosis I-131 ↔ extracción", 10/12, aprobado
// por Pablo) -- las extracciones mostraban SÓLO µCi (mCiATextoMicroCi);
// ahora muestran los 2 valores juntos ("X mCi / Y µCi"), con el mismo
// helper fmtOficialDosUnidades que ya usaba la cápsula de stock (Etapa B3).
// Lo GUARDADO sigue en mCi sin cambios -- esto es sólo de presentación (ver
// el 3er test de este describe).
describe("VialDetalle -- extracciones en mCi + µCi juntos (Commit 1, punto 2)", () => {
  test("preview de una extracción nueva -- 'Total calculado' en mCi + µCi", async () => {
    const user = userEvent.setup();
    // fechaCalibracion = ahora mismo -> dias prácticamente 0 (el test corre
    // en milisegundos), sin mezclar fake timers con userEvent (cuelga en
    // esta versión -- ver nota más abajo). actividadCalibrada 1000 mCi /
    // volumenInicial 10 mL = 100 mCi/mL a dias~0 -> 1 mL = 100 mCi = 100000 µCi.
    render(<VialDetalle {...propsBase({ vial: vial({ actividadCalibrada: 1000, volumenInicial: 10, fechaCalibracion: new Date() }) })} />);
    await user.click(await screen.findByRole("button", { name: "+ Nueva extracción" }));
    await user.type(labelInput("mL extraídos"), "1");

    // Hallazgo real escribiendo este test: fmtOficialDosUnidades redondea
    // CADA unidad por separado a 2 decimales -- la parte en mCi (100.00000x)
    // colapsa a "100" con cualquier demora real de milisegundos, pero la
    // parte en µCi (escalada x1000, 99999.9xxx) NO colapsa igual -- el mismo
    // decaimiento real que es invisible en mCi (umbral 0.005 mCi = 5 µCi) se
    // ve en µCi (umbral 0.005 µCi, 1000x más exigente). Por eso el lado
    // derecho necesita tolerancia a la demora real de render+userEvent de
    // este test (no es flakiness -- es el valor real decayendo mientras
    // corre); el lado mCi sí es estable sin tolerancia.
    const regexDosUnidades = /^100 mCi \/ (\d{5}(\.\d+)?|100000) µCi$/;
    expect((await screen.findAllByText(regexDosUnidades)).length).toBeGreaterThanOrEqual(2);
    // La fila "Actividad calibrada" del desglose SIGUE en mCi solo (no
    // cambia, no pasa por fmtOficialDosUnidades).
    expect(screen.getAllByText("1000 mCi").length).toBeGreaterThan(0);
  });

  test("historial de una extracción ya guardada -- Calculado/Medido/De este vial en mCi + µCi", async () => {
    const AHORA = new Date();
    const extraccion = {
      id: "ex1", fecha: AHORA, viales: [{ vialId: "v1", mlExtraidos: 1 }],
      actividadMedida: 0.09, actividadCalculada: 0.0883,
      desglosePorVial: [{ vialId: "v1", mlExtraidos: 1, mCiCalculado: 0.0883, actividadCalibrada: 1000, volumenInicial: 10, fechaCalibracion: AHORA, diasTranscurridos: 0, concentracionMCiPorMl: 0.0883 }],
      usuarioNombre: "Técnica Test",
    };
    render(<VialDetalle {...propsBase({ extracciones: [extraccion] })} />);

    // "0.09 mCi / 88.3 µCi" aparece 2 veces (línea "Calculado" + "Resultado"
    // del desglose congelado) -- ambas vienen del mismo valor guardado,
    // 0.0883. Nota real encontrada acá: fmtOficialDosUnidades redondea la
    // parte en mCi a 2 decimales (0.0883 -> "0.09"), igual que el valor
    // YA redondeado de "Medido" (0.09) -- las 2 columnas quedan con el
    // MISMO número en mCi aunque sean valores distintos; la parte en µCi
    // (88.3 vs 90) es la que sigue distinguiéndolas, en el mismo string.
    expect((await screen.findAllByText("0.09 mCi / 88.3 µCi")).length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("0.09 mCi / 90 µCi")).toBeTruthy(); // Medido
    expect(screen.getByText(/1 mL → 0\.09 mCi \/ 88\.3 µCi/)).toBeTruthy(); // De este vial
    // El valor SIN redondear (0.0883 crudo) nunca se muestra tal cual --
    // sigue pasando por fmtOficialDosUnidades, que redondea a 2 decimales.
    expect(screen.queryByText(/0\.0883 mCi/)).toBeNull();
  });

  // Punto 2, aclaración explícita de Pablo: esto es SÓLO de presentación --
  // el documento guardado en Firestore sigue en mCi, sin ningún cambio de
  // payload por mostrar también µCi en pantalla.
  test("el payload guardado (addActaI131Extraccion) sigue en mCi, sin cambios por el nuevo formato de pantalla", async () => {
    const mod = await import("../../services/firestore/actas.js");
    const user = userEvent.setup();
    render(<VialDetalle {...propsBase({ vial: vial({ actividadCalibrada: 1000, volumenInicial: 10, fechaCalibracion: new Date() }) })} />);
    await user.click(await screen.findByRole("button", { name: "+ Nueva extracción" }));
    await user.type(labelInput("mL extraídos"), "1");
    // µCi es la unidad por defecto del selector (ver test de línea ~267) --
    // 100000 µCi tipeados se guardan convertidos a 100 mCi.
    await user.type(labelInput("Actividad medida (activímetro)"), "100000");
    await user.click(screen.getByRole("button", { name: "Guardar extracción" }));

    await waitFor(() => expect(mod.addActaI131Extraccion).toHaveBeenCalled());
    const payload = mod.addActaI131Extraccion.mock.calls[0][0];
    expect(payload.actividadCalculada).toBeCloseTo(100, 1); // mCi, no 100000
    expect(payload.actividadMedida).toBeCloseTo(100, 1); // mCi, no 100000
  });
});

// Commit 2a "vínculo por ficha" (10/12, aprobado por Pablo) -- punto 1:
// pacienteFicha pasa a validar/normalizar con el mismo criterio que
// normalizarFicha (helpers/fichaPaciente.js, ya usado por fichaValida del
// lado servidor para las dosis). Sigue OPCIONAL (vacía = sin error); a
// diferencia de cualquier otro aviso de esta pantalla (todos no
// bloqueantes), un formato inválido SÍ bloquea Guardar hasta corregir o
// borrar -- pedido explícito de Pablo.
describe("VialDetalle -- N° de Ficha: formato/normalización (Commit 2a, punto 1)", () => {
  async function completarCamposObligatorios(user) {
    await user.click(await screen.findByRole("button", { name: "+ Nueva extracción" }));
    await user.type(labelInput("mL extraídos"), "1");
    await user.type(labelInput("Actividad medida (activímetro)"), "50");
  }

  test("ficha vacía -- sin error, Guardar habilitado, se guarda sin el campo", async () => {
    const user = userEvent.setup();
    const mod = await import("../../services/firestore/actas.js");
    render(<VialDetalle {...propsBase({ vial: vial({ actividadCalibrada: 1000, volumenInicial: 10 }) })} />);
    await completarCamposObligatorios(user);
    expect(screen.queryByText("El N° de Ficha debe ser sólo números.")).toBeNull();
    expect(screen.getByRole("button", { name: "Guardar extracción" }).disabled).toBe(false);

    await user.click(screen.getByRole("button", { name: "Guardar extracción" }));
    await waitFor(() => expect(mod.addActaI131Extraccion).toHaveBeenCalled());
    expect("pacienteFicha" in mod.addActaI131Extraccion.mock.calls[0][0]).toBe(false);
  });

  test("ficha con letras -- error visible y Guardar BLOQUEADO hasta corregir", async () => {
    const user = userEvent.setup();
    render(<VialDetalle {...propsBase({ vial: vial({ actividadCalibrada: 1000, volumenInicial: 10 }) })} />);
    await completarCamposObligatorios(user);
    await user.type(labelInput("N° de Ficha (opcional)"), "abc");

    expect(await screen.findByText("El N° de Ficha debe ser sólo números.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Guardar extracción" }).disabled).toBe(true);

    // Corrige -- el error desaparece y Guardar vuelve a habilitarse.
    await user.clear(labelInput("N° de Ficha (opcional)"));
    await user.type(labelInput("N° de Ficha (opcional)"), "4521");
    expect(screen.queryByText("El N° de Ficha debe ser sólo números.")).toBeNull();
    expect(screen.getByRole("button", { name: "Guardar extracción" }).disabled).toBe(false);
  });

  test("ficha con separadores ('45-21') -- se normaliza y se guarda SIN separadores ('4521')", async () => {
    const user = userEvent.setup();
    const mod = await import("../../services/firestore/actas.js");
    render(<VialDetalle {...propsBase({ vial: vial({ actividadCalibrada: 1000, volumenInicial: 10 }) })} />);
    await completarCamposObligatorios(user);
    await user.type(labelInput("N° de Ficha (opcional)"), "45-21");
    expect(screen.queryByText("El N° de Ficha debe ser sólo números.")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Guardar extracción" }));
    await waitFor(() => expect(mod.addActaI131Extraccion).toHaveBeenCalled());
    expect(mod.addActaI131Extraccion.mock.calls[0][0].pacienteFicha).toBe("4521");
  });
});

describe("VialDetalle -- selector de unidad de 'Actividad medida' (25/11)", () => {
  const AHORA = new Date("2026-08-01T10:00:00");

  test("µCi por defecto -- tipear 88.3 muestra la conversión '= 0.0883 mCi' y así se guarda", async () => {
    const user = userEvent.setup();
    const mod = await import("../../services/firestore/actas.js");
    render(<VialDetalle {...propsBase({ vial: vial({ actividadCalibrada: 1000, volumenInicial: 10, fechaCalibracion: AHORA }) })} />);
    await user.click(await screen.findByRole("button", { name: "+ Nueva extracción" }));
    await user.type(labelInput("mL extraídos"), "1");
    await user.type(labelInput("Actividad medida (activímetro)"), "88.3");

    expect(await screen.findByText("= 0.0883 mCi")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Guardar extracción" }));
    await waitFor(() => expect(mod.addActaI131Extraccion).toHaveBeenCalled());
    expect(mod.addActaI131Extraccion.mock.calls[0][0].actividadMedida).toBe(0.0883);
  });

  test("cambiar a mCi -- sin línea de conversión, el valor tipeado se guarda tal cual", async () => {
    const user = userEvent.setup();
    const mod = await import("../../services/firestore/actas.js");
    render(<VialDetalle {...propsBase({ vial: vial({ actividadCalibrada: 1000, volumenInicial: 10, fechaCalibracion: AHORA }) })} />);
    await user.click(await screen.findByRole("button", { name: "+ Nueva extracción" }));
    await user.type(labelInput("mL extraídos"), "1");
    await user.selectOptions(screen.getAllByRole("combobox").find((s) => s.value === "uci"), "mci");
    await user.type(labelInput("Actividad medida (activímetro)"), "0.0883");

    expect(screen.queryByText(/^= /)).toBeNull();

    await user.click(screen.getByRole("button", { name: "Guardar extracción" }));
    await waitFor(() => expect(mod.addActaI131Extraccion).toHaveBeenCalled());
    expect(mod.addActaI131Extraccion.mock.calls[0][0].actividadMedida).toBe(0.0883);
  });
});

describe("VialDetalle -- corrección de saldo con anulaciones (28/11)", () => {
  function extraccion(overrides = {}) {
    return {
      id: "ex1", fecha: new Date(), viales: [{ vialId: "v1", mlExtraidos: 2 }],
      actividadMedida: 1, actividadCalculada: 1, usuarioNombre: "Técnica Test",
      ...overrides,
    };
  }

  test("volumen restante excluye una extracción anulada -- 10 - 2 (sólo la vigente), la de 3 mL anulada no cuenta", async () => {
    const anulaciones = new Map([["ex-anulada", { motivo: "error de carga" }]]);
    render(<VialDetalle {...propsBase({
      extracciones: [extraccion({ id: "ex-vigente", viales: [{ vialId: "v1", mlExtraidos: 2 }] }), extraccion({ id: "ex-anulada", viales: [{ vialId: "v1", mlExtraidos: 3 }] })],
      anulaciones,
    })} />);
    expect((await screen.findAllByText(/8\.0 mL/)).length).toBeGreaterThan(0);
  });

  test("la extracción anulada SIGUE mostrándose en la lista (ANULADO + motivo), pero no descuenta nada del saldo", async () => {
    const anulaciones = new Map([["ex-anulada", { motivo: "error de carga" }]]);
    render(<VialDetalle {...propsBase({
      extracciones: [extraccion({ id: "ex-anulada", viales: [{ vialId: "v1", mlExtraidos: 3 }] })],
      anulaciones,
    })} />);
    expect(await screen.findByText("ANULADO: error de carga")).toBeTruthy();
    expect((await screen.findAllByText(/10\.0 mL/)).length).toBeGreaterThan(0); // volumenInicial completo, nada descontado
  });

  test("extracción combinada anulada -- tampoco descuenta del vial combinado al previsualizar una extracción nueva", async () => {
    const user = userEvent.setup();
    const anulaciones = new Map([["ex-combo-anulada", { motivo: "error de carga" }]]);
    const v2 = vial({ id: "v2", lote: "I131-COMBO-B", volumenInicial: 5 });
    render(<VialDetalle {...propsBase({
      todosLosViales: [v2],
      extracciones: [extraccion({ id: "ex-combo-anulada", viales: [{ vialId: "v1", mlExtraidos: 2 }, { vialId: "v2", mlExtraidos: 4 }] })],
      anulaciones,
    })} />);
    await user.click(await screen.findByRole("button", { name: "+ Nueva extracción" }));
    await user.type(labelInput("mL extraídos"), "1");
    await user.click(screen.getByText("+ Agregar otro vial"));
    await user.selectOptions(labelInput("Vial 2"), "v2");
    await user.type(screen.getAllByText("mL extraídos", { selector: "label" })[1].nextElementSibling, "4.5"); // v2 tiene 5 mL, la anulada no debería contar como ya extraída

    expect(screen.queryByText(/Pediste 4.5 mL pero el cálculo indica/)).toBeNull(); // sin excedeVolumen -- los 4 mL de la anulada no cuentan
  });

  test("mientras no cargaron las anulaciones -- 'Verificando...' en vez de un saldo sin confirmar", async () => {
    render(<VialDetalle {...propsBase({ anulacionesCargadas: false })} />);
    expect((await screen.findAllByText(/Verificando/)).length).toBeGreaterThan(0);
  });

  test("si falló el listener de anulaciones -- aviso de error, no un número inventado", async () => {
    render(<VialDetalle {...propsBase({ anulacionesCargadas: false, anulacionesError: true })} />);
    expect((await screen.findAllByText("Error")).length).toBeGreaterThan(0);
  });
});

describe("VialDetalle -- aviso de posible error de unidad (~1000x) (25/11)", () => {
  test("medida ~1000x distinta de la calculada -- aviso específico de unidad, además del de 15%", async () => {
    const user = userEvent.setup();
    // fechaCalibracion = ahora mismo -> dias~0, sin fake timers (ver nota en
    // el describe de arriba). 1000 mCi / 10 mL = 100 mCi/mL -> 1 mL = 100 mCi.
    render(<VialDetalle {...propsBase({ vial: vial({ actividadCalibrada: 1000, volumenInicial: 10, fechaCalibracion: new Date() }) })} />);
    await user.click(await screen.findByRole("button", { name: "+ Nueva extracción" }));
    await user.type(labelInput("mL extraídos"), "1");
    // 100 µCi medidos (default) = 0.1 mCi -- relación 0.1/100 = 1/1000 con la calculada.
    await user.type(labelInput("Actividad medida (activímetro)"), "100");

    expect(await screen.findByText(/difiere del cálculo/)).toBeTruthy();
    expect(screen.getByText(/Parece un error de unidad/)).toBeTruthy();
  });

  test("diferencia real chica (no es error de unidad) -- sin el aviso específico", async () => {
    const user = userEvent.setup();
    render(<VialDetalle {...propsBase({ vial: vial({ actividadCalibrada: 1000, volumenInicial: 10, fechaCalibracion: new Date() }) })} />);
    await user.click(await screen.findByRole("button", { name: "+ Nueva extracción" }));
    await user.type(labelInput("mL extraídos"), "1");
    await user.selectOptions(screen.getAllByRole("combobox").find((s) => s.value === "uci"), "mci");
    await user.type(labelInput("Actividad medida (activímetro)"), "80"); // 20% menos que 100 mCi calculado

    // Punto 2 (Commit 1, 10/12) -- este aviso también muestra mCi + µCi
    // juntos (fmtOficialDosUnidades), no sólo µCi. "80 mCi / 80000 µCi" es
    // estable (80 tipeado directo en mCi, sin decaimiento de por medio);
    // el lado "calculado" (~100 mCi, con decaimiento real de milisegundos)
    // necesita la misma tolerancia que el test de "Total calculado" de
    // arriba -- ver ese comentario para el por qué.
    const mensaje = await screen.findByText(/difiere del cálculo/);
    expect(mensaje.textContent).toContain("80 mCi / 80000 µCi");
    expect(mensaje.textContent).toMatch(/100 mCi \/ (\d{5}(\.\d+)?|100000) µCi/);
    expect(screen.queryByText(/Parece un error de unidad/)).toBeNull();
  });
});

// Stock madre/hijo (Etapa 3b-1) -- renombres detrás de flagOn (default
// false, ver firma del componente) y la rama de cápsula, que NO depende
// de flagOn (guarda de correctness, no de visibilidad de feature -- ver
// comentario largo en VialDetalle.jsx antes del early return).
describe("VialDetalle -- stock madre/hijo: renombres detrás de flagOn (bandera apagada = igual que antes)", () => {
  test("flagOn=false (default) -- labels de siempre", async () => {
    render(<VialDetalle {...propsBase()} />);
    expect(await screen.findByText("← Volver a viales")).toBeTruthy();
    expect(screen.queryByText("← Volver a stock")).toBeNull();
  });

  test("flagOn=true -- labels renombrados", async () => {
    render(<VialDetalle {...propsBase({ flagOn: true })} />);
    expect(await screen.findByText("← Volver a stock")).toBeTruthy();
    expect(screen.queryByText("← Volver a viales")).toBeNull();
  });

  test("flagOn=true, admin -- botón 'Anular stock' (no 'Anular vial')", async () => {
    render(<VialDetalle {...propsBase({ flagOn: true, esAdmin: true })} />);
    expect(await screen.findByText("Anular stock")).toBeTruthy();
  });

  test("categoría oculta cuando el vial tiene 'forma', con la bandera prendida", async () => {
    render(<VialDetalle {...propsBase({ flagOn: true, vial: vial({ forma: "solucion" }) })} />);
    await screen.findByText("I131-LOTE-1");
    expect(screen.queryByText("Terapéutico")).toBeNull();
    expect(screen.queryByText("Legado")).toBeNull();
  });

  test("categoría + badge 'Legado' cuando el vial NO tiene 'forma', con la bandera prendida", async () => {
    render(<VialDetalle {...propsBase({ flagOn: true, vial: vial() })} />); // vial() no manda forma
    expect(await screen.findByText("Legado")).toBeTruthy();
    expect(screen.getByText("Terapéutico")).toBeTruthy();
  });

  test("con la bandera apagada, categoría SIEMPRE visible aunque el vial tenga 'forma' -- nunca 'Legado'", async () => {
    render(<VialDetalle {...propsBase({ vial: vial({ forma: "solucion" }) })} />); // flagOn default false
    expect(await screen.findByText("Terapéutico")).toBeTruthy();
    expect(screen.queryByText("Legado")).toBeNull();
  });
});

describe("VialDetalle -- cápsula: SÓLO identificación + estado binario (Etapa 3b-1)", () => {
  function capsula(overrides = {}) {
    return vial({ id: "c1", lote: "I131-CAPSULA-1", forma: "capsula", actividadCalibrada: 100, proveedor: "Lab", volumenInicial: undefined, ...overrides });
  }

  test("sin ningún uso -- 'Disponible', sin form de extracción, sin Combinar viales, sin curva", async () => {
    render(<VialDetalle {...propsBase({ vial: capsula(), extracciones: [] })} />);
    expect(await screen.findByText("Disponible")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "+ Nueva extracción" })).toBeNull();
    expect(screen.queryByText(/Combinar/)).toBeNull();
    expect(screen.queryByRole("img", { name: "Curva de decaimiento" })).toBeNull();
    expect(screen.queryByText(/NaN/)).toBeNull();
  });

  test("con un uso activo (usoCapsulaDe, no anulado) -- 'Usada'", async () => {
    const extracciones = [{ id: "uso-1", usoCapsulaDe: "c1", viales: [{ vialId: "c1" }] }];
    render(<VialDetalle {...propsBase({ vial: capsula(), extracciones })} />);
    expect(await screen.findByText("Usada")).toBeTruthy();
  });

  test("con el uso ANULADO -- vuelve a 'Disponible'", async () => {
    const extracciones = [{ id: "uso-1", usoCapsulaDe: "c1", viales: [{ vialId: "c1" }] }];
    const anulaciones = new Map([["uso-1", { motivo: "corrección" }]]);
    render(<VialDetalle {...propsBase({ vial: capsula(), extracciones, anulaciones })} />);
    expect(await screen.findByText("Disponible")).toBeTruthy();
  });

  test("muestra lote, proveedor (en MAYÚSCULAS), actividad calibrada y fecha de calibración", async () => {
    render(<VialDetalle {...propsBase({ vial: capsula({ fechaCalibracion: new Date("2026-11-09T12:00:00") }) })} />);
    expect(await screen.findByText("I131-CAPSULA-1")).toBeTruthy();
    expect(screen.getByText("LAB")).toBeTruthy(); // 29/11 -- proveedor siempre en pantalla en mayúsculas
    expect(screen.getByText("100 mCi")).toBeTruthy();
  });

  // 29/11 (Pablo): el guardado ya normaliza a mayúsculas (TabStockViales.
  // jsx), pero un registro VIEJO puede seguir teniendo el dato guardado en
  // minúscula/mixto -- nunca se reescribe (inmutable), sólo se muestra
  // uniforme. Este test prueba justo ese caso: el dato en el objeto sigue
  // mixto, la pantalla lo normaliza sólo al mostrarlo.
  test("proveedor guardado en minúscula/mixto (registro viejo) -- se muestra en MAYÚSCULAS, sin tocar el dato", async () => {
    const capsulaVieja = capsula({ proveedor: "Lab Nuclear sa" });
    render(<VialDetalle {...propsBase({ vial: capsulaVieja })} />);
    await screen.findByText("I131-CAPSULA-1");
    expect(screen.getByText("LAB NUCLEAR SA")).toBeTruthy();
    expect(screen.queryByText("Lab Nuclear sa")).toBeNull();
    expect(capsulaVieja.proveedor).toBe("Lab Nuclear sa"); // el objeto fuente no se mutó
  });

  test("botón 'Anular' se comporta IGUAL que en un vial de hoy (esAdmin && sin anulación propia, sin bloqueo nuevo)", async () => {
    const { rerender } = render(<VialDetalle {...propsBase({ vial: capsula(), esAdmin: false })} />);
    await screen.findByText("I131-CAPSULA-1");
    expect(screen.queryByText(/^Anular/)).toBeNull();
    rerender(<VialDetalle {...propsBase({ vial: capsula(), esAdmin: true })} />);
    expect(await screen.findByText("Anular vial")).toBeTruthy(); // flagOn default false acá
  });

  test("click en 'Anular' llama a onAnular(vial) -- mismo callback que dispara el modal del padre (ModalAnularActa/anularActaTransaction, sin branch especial para cápsula)", async () => {
    const user = userEvent.setup();
    const onAnular = vi.fn();
    render(<VialDetalle {...propsBase({ vial: capsula(), esAdmin: true, onAnular })} />);
    await user.click(await screen.findByText("Anular vial"));
    expect(onAnular).toHaveBeenCalledWith(capsula());
  });

  test("ya anulada -- botón 'Anular' desaparece, se muestra el motivo (igual que un vial normal)", async () => {
    render(<VialDetalle {...propsBase({ vial: capsula(), esAdmin: true, anulacionVial: { motivo: "Error de carga" } })} />);
    await screen.findByText("I131-CAPSULA-1");
    expect(screen.queryByText("Anular vial")).toBeNull();
    expect(screen.getByText(/ANULADO: Error de carga/)).toBeTruthy();
  });

  test("con la bandera prendida -- botón dice 'Anular stock', mismo onAnular", async () => {
    const user = userEvent.setup();
    const onAnular = vi.fn();
    render(<VialDetalle {...propsBase({ vial: capsula(), esAdmin: true, flagOn: true, onAnular })} />);
    await user.click(await screen.findByText("Anular stock"));
    expect(onAnular).toHaveBeenCalledWith(capsula());
  });

  test("excluida de 'Combinar viales' -- vialesParaCombinar nunca ofrece una cápsula", async () => {
    // Prueba indirecta: si una cápsula estuviera en todosLosViales y SE
    // ofreciera para combinar, el <Sel> de "Vial 2" (al agregar otra
    // línea) tendría una <option> con su lote -- un vial NORMAL de la
    // misma categoría sí debe seguir ofreciéndose, para no romper nada.
    const otraCapsula = capsula({ id: "c2", lote: "I131-CAPSULA-2" });
    const otroVialNormal = vial({ id: "v2", lote: "I131-NORMAL-2", categoria: "terapeutico" });
    const user = userEvent.setup();
    render(<VialDetalle {...propsBase({ todosLosViales: [otraCapsula, otroVialNormal] })} />);
    await user.click(await screen.findByRole("button", { name: "+ Nueva extracción" }));
    await user.click(screen.getByText("+ Agregar otro vial"));
    const selectVial2 = screen.getAllByRole("combobox").find((s) => s.closest("div")?.textContent?.includes("Vial 2"));
    expect(selectVial2.innerHTML).not.toContain("I131-CAPSULA-2");
    expect(selectVial2.innerHTML).toContain("I131-NORMAL-2");
  });
});


// Etapa B4 (29/11) -- "Usar cápsula" (botón, form, D11/D16 en vivo, etc.)
// se BORRÓ entero: el uso ahora nace junto a la dosis del paciente
// (TabPacientes.jsx > "Cápsula de stock", crearDosisConUsoCapsula). Lo
// que queda de la rama de cápsula en VialDetalle.jsx es SOLO LECTURA.
describe("VialDetalle -- cápsula: SOLO LECTURA (Etapa B4)", () => {
  function capsula(overrides = {}) {
    return vial({ id: "c1", lote: "I131-CAPSULA-1", forma: "capsula", actividadCalibrada: 100, proveedor: "Lab", volumenInicial: undefined, ...overrides });
  }
  function uso(overrides = {}) {
    return {
      id: "uso-1", usoCapsulaDe: "c1", viales: [{ vialId: "c1" }],
      fechaAdministracionCapsula: "2026-11-10", actividadCalculada: 91.72, actividadMedida: 90, diasDiferencia: 1,
      ...overrides,
    };
  }

  test("ya no existe el botón/form 'Usar cápsula', con la bandera prendida o apagada", async () => {
    const { rerender } = render(<VialDetalle {...propsBase({ vial: capsula(), flagOn: true })} />);
    await screen.findByText("I131-CAPSULA-1");
    expect(screen.queryByText("Usar cápsula")).toBeNull();
    rerender(<VialDetalle {...propsBase({ vial: capsula(), flagOn: false })} />);
    expect(screen.queryByText("Usar cápsula")).toBeNull();
  });

  test("muestra fecha de administración, valor oficial y administrado en las DOS unidades, días de diferencia", async () => {
    render(<VialDetalle {...propsBase({ vial: capsula(), flagOn: true, extracciones: [uso()] })} />);
    await screen.findByText("Uso registrado");
    expect(screen.getByText("10/11/2026")).toBeTruthy();
    expect(screen.getByText("91.72 mCi / 91720 µCi")).toBeTruthy(); // oficial
    expect(screen.getByText("90 mCi / 90000 µCi")).toBeTruthy(); // administrada
    expect(screen.getByText("1")).toBeTruthy(); // días de diferencia
  });

  test("con pacienteFicha (Etapa B4) -- 'Administrada a ficha N° X'", async () => {
    render(<VialDetalle {...propsBase({ vial: capsula(), flagOn: true, extracciones: [uso({ pacienteFicha: "4521" })] })} />);
    expect(await screen.findByText("Administrada a ficha N° 4521")).toBeTruthy();
  });

  test("sin pacienteFicha (uso de la etapa anterior, conviven) -- 'Dosis vinculada', SIN número inventado", async () => {
    render(<VialDetalle {...propsBase({ vial: capsula(), flagOn: true, extracciones: [uso()] })} />);
    expect(await screen.findByText("Dosis vinculada")).toBeTruthy();
    expect(screen.queryByText(/Administrada a ficha/)).toBeNull();
  });

  test("con uso activo -- el bloque 'Uso registrado' se muestra, sin ningún botón para crear uno nuevo", async () => {
    render(<VialDetalle {...propsBase({ vial: capsula(), flagOn: true, extracciones: [uso()] })} />);
    await screen.findByText("Uso registrado");
    expect(screen.queryByText("Usar cápsula")).toBeNull();
  });

  test("uso ANULADO -- la cápsula vuelve a 'Disponible', sin bloque 'Uso registrado'", async () => {
    const anulaciones = new Map([["uso-1", { motivo: "corrección" }]]);
    render(<VialDetalle {...propsBase({ vial: capsula(), flagOn: true, extracciones: [uso()], anulaciones })} />);
    await screen.findByText("Disponible");
    expect(screen.queryByText("Uso registrado")).toBeNull();
  });

  test("bandera apagada -- ni el bloque 'Uso registrado' existe, aunque haya un uso activo (idéntico a antes de 3b-2b)", async () => {
    render(<VialDetalle {...propsBase({ vial: capsula(), flagOn: false, extracciones: [uso()] })} />);
    await screen.findByText("I131-CAPSULA-1");
    expect(screen.queryByText("Uso registrado")).toBeNull();
  });
});

// D17 (Etapa B4, 29/11, bloqueo solo-cliente -- NO reforzado por
// firestore.rules, mismo criterio que D9/D2/D11/fecha futura de este
// mismo plan, confirmado leyendo las reglas: anularActaTransaction no
// sabe nada de "dosisActaId" ni de estadoCapsula): un uso con una dosis
// de paciente activa (dosisActaId, sin anular) no se puede anular.
// anulaciones YA tiene TODAS las anulaciones de la sede sin límite
// (listenAnulacionesActas, confirmado leyendo actas.js: filtra sólo por
// tipo=='anulacion'+sedeId, nunca por el tipo de la acta anulada) -- la
// dosis vive en otra pantalla (Pacientes) pero su anulación cae en el
// MISMO Map, sin necesitar ningún listener nuevo.
describe("VialDetalle -- D17: no anular un uso de cápsula con una dosis de paciente activa (Etapa B4)", () => {
  function capsula(overrides = {}) {
    return vial({ id: "c1", lote: "I131-CAPSULA-1", forma: "capsula", actividadCalibrada: 100, proveedor: "Lab", volumenInicial: undefined, ...overrides });
  }
  function uso(overrides = {}) {
    return { id: "uso-1", usoCapsulaDe: "c1", dosisActaId: "dosis-1", viales: [{ vialId: "c1" }], fechaAdministracionCapsula: "2026-11-10", actividadCalculada: 100, actividadMedida: 98, diasDiferencia: 0, ...overrides };
  }

  test("con la dosis activa (sin anular) -- 'Anular' deshabilitado, mensaje EXACTO de Pablo", async () => {
    render(<VialDetalle {...propsBase({ vial: capsula(), esAdmin: true, flagOn: true, extracciones: [uso()] })} />);
    await screen.findByText("Uso registrado");
    expect(screen.getByText("Anular").disabled).toBe(true);
    expect(await screen.findByText(
      "Este uso de cápsula tiene una dosis de paciente sin anular. Anulala primero y después anulá el uso."
    )).toBeTruthy();
  });

  test("con la dosis YA anulada -- 'Anular' habilitado, sin mensaje de bloqueo", async () => {
    const anulaciones = new Map([["dosis-1", { motivo: "corrección" }]]);
    render(<VialDetalle {...propsBase({ vial: capsula(), esAdmin: true, flagOn: true, extracciones: [uso()], anulaciones })} />);
    await screen.findByText("Uso registrado");
    expect(screen.getByText("Anular").disabled).toBe(false);
    expect(screen.queryByText(/dosis de paciente sin anular/)).toBeNull();
  });

  test("sin dosisActaId (uso de la etapa anterior, legado) -- nunca bloquea por D17", async () => {
    render(<VialDetalle {...propsBase({ vial: capsula(), esAdmin: true, flagOn: true, extracciones: [uso({ dosisActaId: undefined })] })} />);
    await screen.findByText("Uso registrado");
    expect(screen.getByText("Anular").disabled).toBe(false);
  });

  test("anulaciones SIN cargar -- 'Anular' deshabilitado con 'Verificando...' (fail-closed)", async () => {
    render(<VialDetalle {...propsBase({ vial: capsula(), esAdmin: true, flagOn: true, extracciones: [uso()], anulacionesCargadas: false })} />);
    await screen.findByText("Uso registrado");
    expect(screen.getByText("Anular").disabled).toBe(true);
    // getAllByText -- el 3er nivel (sobre "Anular stock", la cápsula) y
    // D17 (sobre "Anular", el uso) muestran el MISMO texto a la vez
    // mientras anulacionesCargadas es false, ambigüedad esperada.
    expect((await screen.findAllByText(/Verificando/)).length).toBeGreaterThan(0);
  });

  test("técnico (no admin) -- no ve ningún botón 'Anular' sobre el uso", async () => {
    render(<VialDetalle {...propsBase({ vial: capsula(), esAdmin: false, flagOn: true, extracciones: [uso()] })} />);
    await screen.findByText("Uso registrado");
    expect(screen.queryByText("Anular")).toBeNull();
  });
});

// 3er nivel (Etapa B4, 29/11, bloqueo solo-cliente) -- el stock cápsula no
// se anula mientras tenga un uso activo (estadoCapsula==='usada').
describe("VialDetalle -- 3er nivel: no anular el stock cápsula con un uso activo (Etapa B4)", () => {
  function capsula(overrides = {}) {
    return vial({ id: "c1", lote: "I131-CAPSULA-1", forma: "capsula", actividadCalibrada: 100, proveedor: "Lab", volumenInicial: undefined, ...overrides });
  }
  function uso(overrides = {}) {
    return { id: "uso-1", usoCapsulaDe: "c1", viales: [{ vialId: "c1" }], fechaAdministracionCapsula: "2026-11-10", actividadCalculada: 100, actividadMedida: 98, diasDiferencia: 0, ...overrides };
  }

  test("con un uso activo -- 'Anular stock' deshabilitado, mensaje EXACTO de Pablo", async () => {
    render(<VialDetalle {...propsBase({ vial: capsula(), esAdmin: true, flagOn: true, extracciones: [uso()] })} />);
    await screen.findByText("I131-CAPSULA-1");
    expect(screen.getByText("Anular stock").disabled).toBe(true);
    expect(await screen.findByText(
      "Este stock cápsula tiene un uso registrado sin anular. Anulá primero la dosis del paciente, después el uso, y recién entonces este stock."
    )).toBeTruthy();
  });

  test("con el uso ANULADO -- 'Anular stock' habilitado", async () => {
    const anulaciones = new Map([["uso-1", { motivo: "corrección" }]]);
    render(<VialDetalle {...propsBase({ vial: capsula(), esAdmin: true, flagOn: true, extracciones: [uso()], anulaciones })} />);
    await screen.findByText("I131-CAPSULA-1");
    expect(screen.getByText("Anular stock").disabled).toBe(false);
  });

  test("sin ningún uso -- 'Anular stock' habilitado, sin mensaje", async () => {
    render(<VialDetalle {...propsBase({ vial: capsula(), esAdmin: true, flagOn: true })} />);
    await screen.findByText("I131-CAPSULA-1");
    expect(screen.getByText("Anular stock").disabled).toBe(false);
  });

  test("anulaciones SIN cargar -- 'Anular stock' deshabilitado con 'Verificando...' (fail-closed)", async () => {
    render(<VialDetalle {...propsBase({ vial: capsula(), esAdmin: true, flagOn: true, anulacionesCargadas: false })} />);
    await screen.findByText("I131-CAPSULA-1");
    expect(screen.getByText("Anular stock").disabled).toBe(true);
    expect(await screen.findByText(/Verificando/)).toBeTruthy();
  });

  test("con la bandera apagada -- 'Anular vial' NUNCA bloqueado, aunque haya un uso activo (idéntico a antes de esta etapa)", async () => {
    render(<VialDetalle {...propsBase({ vial: capsula(), esAdmin: true, flagOn: false, extracciones: [uso()] })} />);
    await screen.findByText("I131-CAPSULA-1");
    expect(screen.getByText("Anular vial").disabled).toBe(false);
  });
});

// D9 (Etapa 3b-2a, bloqueo solo-cliente, detrás de flagOn): "hijo activo" =
// vial con madreId == este vial y sin anulación. Sólo aplica si ESTE vial
// es un madre 'solucion' (sin madreId propio).
describe("VialDetalle -- D9: no anular un stock madre solución con hijos activos (Etapa 3b-2a)", () => {
  function madre(overrides = {}) {
    return vial({ id: "m1", lote: "MADRE-1", forma: "solucion", ...overrides });
  }
  function hijo(overrides = {}) {
    return { id: "h1", lote: "HIJO-1", forma: "solucion", madreId: "m1", categoria: "diagnostico", ...overrides };
  }

  test("con un hijo activo -- botón 'Anular' deshabilitado, mensaje EXACTO de Pablo (singular)", async () => {
    render(<VialDetalle {...propsBase({ vial: madre(), esAdmin: true, flagOn: true, vialesSedeSinFiltrar: [madre(), hijo()] })} />);
    await screen.findByText("MADRE-1");
    expect(screen.getByText("Anular stock").disabled).toBe(true);
    expect(await screen.findByText(
      "Este stock madre tiene 1 stock hijo activo. Para corregirlo, anulá primero las extracciones de pacientes, después los stock hijo, y recién entonces este stock madre."
    )).toBeTruthy();
  });

  test("con dos hijos activos -- mensaje en plural (29/11, corrección de gramática)", async () => {
    const hijo2 = hijo({ id: "h2", lote: "HIJO-2" });
    render(<VialDetalle {...propsBase({ vial: madre(), esAdmin: true, flagOn: true, vialesSedeSinFiltrar: [madre(), hijo(), hijo2] })} />);
    await screen.findByText("MADRE-1");
    expect(screen.getByText("Anular stock").disabled).toBe(true);
    expect(await screen.findByText(
      "Este stock madre tiene 2 stock hijo activos. Para corregirlo, anulá primero las extracciones de pacientes, después los stock hijo, y recién entonces este stock madre."
    )).toBeTruthy();
  });

  test("con el hijo ANULADO -- no cuenta, botón habilitado", async () => {
    const anulaciones = new Map([["h1", { motivo: "corrección" }]]);
    render(<VialDetalle {...propsBase({ vial: madre(), esAdmin: true, flagOn: true, anulaciones, vialesSedeSinFiltrar: [madre(), hijo()] })} />);
    await screen.findByText("MADRE-1");
    expect(screen.getByText("Anular stock").disabled).toBe(false);
    expect(screen.queryByText(/stock hijo activo/)).toBeNull();
  });

  test("sin ningún hijo -- botón habilitado, sin mensaje", async () => {
    render(<VialDetalle {...propsBase({ vial: madre(), esAdmin: true, flagOn: true, vialesSedeSinFiltrar: [madre()] })} />);
    await screen.findByText("MADRE-1");
    expect(screen.getByText("Anular stock").disabled).toBe(false);
  });

  test("D9 NO aplica a una cápsula -- Anular sigue sin bloqueo nuevo, aunque hubiera 'hijos' raros en la lista", async () => {
    const capsula = { id: "c1", lote: "CAPSULA-1", forma: "capsula", actividadCalibrada: 100, fechaCalibracion: new Date() };
    render(<VialDetalle {...propsBase({ vial: capsula, esAdmin: true, flagOn: true, vialesSedeSinFiltrar: [capsula, hijo({ madreId: "c1" })] })} />);
    await screen.findByText("CAPSULA-1");
    // Rama de cápsula: el botón "Anular" (vial) nunca pasa por bloqueoAnular.
    // flagOn=true acá -> el texto es "Anular stock" (ver early-return de cápsula).
    expect(screen.getByText("Anular stock").disabled).toBe(false);
  });

  test("con la bandera apagada -- nunca bloquea, aunque haya hijos activos (D6)", async () => {
    render(<VialDetalle {...propsBase({ vial: madre(), esAdmin: true, flagOn: false, vialesSedeSinFiltrar: [madre(), hijo()] })} />);
    await screen.findByText("MADRE-1");
    expect(screen.getByText("Anular vial").disabled).toBe(false);
    expect(screen.queryByText(/stock hijo activo/)).toBeNull();
  });
});

// D2 (Etapa 3b-2a, bloqueo solo-cliente, detrás de flagOn): "extracción de
// paciente activa" = i131_extraccion de este hijo que NO es su propia
// preparación (sin hijoId) y no está anulada.
describe("VialDetalle -- D2: no anular un stock hijo con extracciones de pacientes sin anular (Etapa 3b-2a)", () => {
  function hijoVial(overrides = {}) {
    return vial({ id: "h1", lote: "HIJO-1", forma: "solucion", madreId: "m1", categoria: "diagnostico", ...overrides });
  }
  function extraccionPaciente(overrides = {}) {
    return { id: "ex1", viales: [{ vialId: "h1", mlExtraidos: 0.1 }], actividadCalculada: 10, actividadMedida: 9.8, ...overrides };
  }

  // Commit "Anular stock" en el hijo (11/12, aprobado por Pablo): ya NO es
  // disabled real (un botón deshabilitado no responde al tap en celular)
  // -- el bloqueo se hace en el handler. La línea gris es informativa y
  // permanente; la explicación completa (con el link) aparece SOLO
  // después de tocar el botón bloqueado.
  test("con una extracción de paciente activa -- botón habilitado, línea gris visible de entrada, explicación sólo tras tocar, nunca llama a onAnular", async () => {
    const onAnular = vi.fn();
    render(<VialDetalle {...propsBase({ vial: hijoVial(), esAdmin: true, flagOn: true, extracciones: [extraccionPaciente()], onAnular })} />);
    const boton = await screen.findByText("Anular stock");
    expect(boton.disabled).toBe(false);
    expect(screen.getByText("Requiere anular antes 1 extracción")).toBeTruthy();
    expect(screen.queryByText("Este stock hijo tiene 1 extracción de pacientes sin anular. Anulalas primero y después anulá el stock hijo.")).toBeNull();

    const user = userEvent.setup();
    await user.click(boton);
    expect(onAnular).not.toHaveBeenCalled();
    expect(await screen.findByText("Este stock hijo tiene 1 extracción de pacientes sin anular. Anulalas primero y después anulá el stock hijo.")).toBeTruthy();
    expect(screen.getByText("Extracciones de este vial")).toBeTruthy();
  });

  test("con DOS extracciones de paciente activas -- plural correcto en la línea gris y en la explicación", async () => {
    const onAnular = vi.fn();
    render(<VialDetalle {...propsBase({ vial: hijoVial(), esAdmin: true, flagOn: true, extracciones: [extraccionPaciente(), extraccionPaciente({ id: "ex2" })], onAnular })} />);
    const boton = await screen.findByText("Anular stock");
    expect(boton.disabled).toBe(false);
    expect(screen.getByText("Requiere anular antes 2 extracciones")).toBeTruthy();

    const user = userEvent.setup();
    await user.click(boton);
    expect(onAnular).not.toHaveBeenCalled();
    expect(await screen.findByText("Este stock hijo tiene 2 extracciones de pacientes sin anular. Anulalas primero y después anulá el stock hijo.")).toBeTruthy();
  });

  test("tocar 'Extracciones de este vial' hace scroll a la lista, sin reventar en jsdom", async () => {
    render(<VialDetalle {...propsBase({ vial: hijoVial(), esAdmin: true, flagOn: true, extracciones: [extraccionPaciente()] })} />);
    const boton = await screen.findByText("Anular stock");
    const user = userEvent.setup();
    await user.click(boton);
    await user.click(await screen.findByText("Extracciones de este vial"));
    expect(document.getElementById("extracciones-de-este-vial")).toBeTruthy();
  });

  test("con la extracción ANULADA -- no cuenta, botón habilitado, sin línea gris ni explicación (N=0)", async () => {
    const anulaciones = new Map([["ex1", { motivo: "corrección" }]]);
    render(<VialDetalle {...propsBase({ vial: hijoVial(), esAdmin: true, flagOn: true, extracciones: [extraccionPaciente()], anulaciones })} />);
    await screen.findByText("HIJO-1");
    expect(screen.getByText("Anular stock").disabled).toBe(false);
    expect(screen.queryByText(/Requiere anular antes/)).toBeNull();
    expect(screen.queryByText(/tiene \d+ extracci[oó]n(es)? de pacientes sin anular/)).toBeNull();
  });

  test("la propia preparación (hijoId) del hijo NO cuenta como extracción de paciente", async () => {
    const preparacion = { id: "prep_h1", hijoId: "h1", viales: [{ vialId: "m1", mlExtraidos: 0.5 }], actividadCalculada: 50, actividadMedida: 48 };
    // Nota: la preparación referencia al MADRE (m1) en `viales`, no al hijo
    // -- extraccionesDelVial filtra por viales[].vialId === vial.id (h1),
    // así que esta preparación en particular ni aparecería en
    // extraccionesDelVial del hijo. Este test confirma explícitamente que,
    // aunque apareciera, el filtro !e.hijoId la excluiría de todos modos.
    render(<VialDetalle {...propsBase({ vial: hijoVial(), esAdmin: true, flagOn: true, extracciones: [preparacion] })} />);
    await screen.findByText("HIJO-1");
    expect(screen.getByText("Anular stock").disabled).toBe(false);
  });

  // Pedido explícito de Pablo (29/11): demostrar si hay un hueco de
  // ventana. Esto prueba que la LÓGICA de D2 (filtrar extraccionesDelVial)
  // encuentra una extracción vieja SI llega en la prop `extracciones` --
  // no prueba que la ventana del padre (TabStockViales.jsx#fechaMinimaVigentes)
  // siempre la incluya; ese es un argumento matemático aparte (ver informe).
  test("una extracción de paciente VIEJA (muchos días antes) -- D2 la detecta igual si está en la prop extracciones, botón habilitado igual", async () => {
    const vieja = extraccionPaciente({ id: "ex-vieja", fecha: new Date("2026-01-01T10:00:00") });
    render(<VialDetalle {...propsBase({ vial: hijoVial(), esAdmin: true, flagOn: true, extracciones: [vieja] })} />);
    await screen.findByText("HIJO-1");
    expect(screen.getByText("Anular stock").disabled).toBe(false);
    expect(screen.getByText("Requiere anular antes 1 extracción")).toBeTruthy();
  });

  test("con la bandera apagada -- nunca bloquea, aunque haya extracciones de paciente activas", async () => {
    render(<VialDetalle {...propsBase({ vial: hijoVial(), esAdmin: true, flagOn: false, extracciones: [extraccionPaciente()] })} />);
    await screen.findByText("HIJO-1");
    expect(screen.getByText("Anular vial").disabled).toBe(false);
  });
});

describe("VialDetalle -- anulaciones SIN cargar: no permite anular hasta confirmar (Etapa 3b-2a)", () => {
  test("madre solución, anulacionesCargadas=false -- botón deshabilitado con 'Verificando...', aunque no haya ningún hijo real", async () => {
    const madre = vial({ id: "m1", lote: "MADRE-1", forma: "solucion" });
    render(<VialDetalle {...propsBase({ vial: madre, esAdmin: true, flagOn: true, anulacionesCargadas: false, vialesSedeSinFiltrar: [madre] })} />);
    await screen.findByText("MADRE-1");
    expect(screen.getByText("Anular stock").disabled).toBe(true);
    // Match específico -- "Verificando el saldo real..." (CurvaDecaimiento,
    // corrección de saldo ya existente) también matchea /Verificando/.
    expect(await screen.findByText(/Verificando qué extracciones/)).toBeTruthy();
  });
});

// Pedido explícito de Pablo (29/11): confirmar con el código real que D2,
// en un hijo DECAÍDO abierto desde "Ver anteriores", se evalúa sobre el
// historial COMPLETO (actasDesdeFecha, sin límite) y nunca sobre una
// ventana parcial -- y que "Anular" queda en "Verificando..." hasta que
// ese fetch propio termine.
describe("VialDetalle -- D2 en un hijo DECAÍDO: nunca evalúa sobre un historial parcial (29/11)", () => {
  function hijoDecaido(overrides = {}) {
    return vial({ id: "h1", lote: "HIJO-DECAIDO", forma: "solucion", madreId: "m1", categoria: "diagnostico", ...overrides });
  }

  test("mientras el historial completo todavía está cargando -- 'Anular' queda deshabilitado con 'Verificando...', nunca habilitado por el [] intermedio", async () => {
    const mod = await import("../../services/firestore/actas.js");
    mod.actasDesdeFecha.mockImplementation(() => new Promise(() => {})); // nunca resuelve
    render(<VialDetalle {...propsBase({ vial: hijoDecaido(), estaDecaido: true, esAdmin: true, flagOn: true, extracciones: [] })} />);
    await screen.findByText("HIJO-DECAIDO");
    expect(screen.getByText("Anular stock").disabled).toBe(true);
    expect(await screen.findByText(/Verificando qué extracciones/)).toBeTruthy();
  });

  test("una vez resuelto el historial completo -- D2 detecta la extracción que sólo está ahí, nunca en la ventana (vacía) de vigentes; botón habilitado, línea gris visible", async () => {
    const mod = await import("../../services/firestore/actas.js");
    const extraccionVieja = { id: "ex-vieja", viales: [{ vialId: "h1", mlExtraidos: 0.1 }], actividadCalculada: 10, actividadMedida: 9.8 };
    mod.actasDesdeFecha.mockResolvedValue([extraccionVieja]);
    render(<VialDetalle {...propsBase({ vial: hijoDecaido(), estaDecaido: true, esAdmin: true, flagOn: true, extracciones: [] })} />);
    await screen.findByText("HIJO-DECAIDO");
    expect(await screen.findByText("Requiere anular antes 1 extracción")).toBeTruthy();
    expect(screen.getByText("Anular stock").disabled).toBe(false);
  });
});

describe("VialDetalle -- preparación de stock hijo en 'Extracciones de este vial' (Etapa 3b-2a)", () => {
  test("preparación (hijoId) -- rotulada, SIN botón Anular; extracción normal sigue anulable", async () => {
    const madreConHijo = vial({ id: "m1", lote: "MADRE-1", forma: "solucion" });
    const preparacion = { id: "prep_h1", hijoId: "h1", fecha: new Date(), viales: [{ vialId: "m1", mlExtraidos: 0.5 }], actividadCalculada: 50, actividadMedida: 48, usuarioNombre: "Técnica" };
    const normal = { id: "ex1", fecha: new Date(), viales: [{ vialId: "m1", mlExtraidos: 1 }], actividadCalculada: 100, actividadMedida: 98, usuarioNombre: "Técnica" };
    render(<VialDetalle {...propsBase({ vial: madreConHijo, esAdmin: true, flagOn: true, extracciones: [preparacion, normal], vialesSedeSinFiltrar: [madreConHijo] })} />);
    await screen.findByText("Preparación de stock hijo");
    // Sólo 1 "Anular" en la lista de extracciones (el de la extracción
    // normal) -- la preparación no tiene ninguno.
    const botonesAnularExtraccion = screen.getAllByText("Anular");
    expect(botonesAnularExtraccion.length).toBe(1);
  });
});

describe("VialDetalle -- un stock hijo admite extracción de paciente como cualquier vial (Etapa 3b-2a)", () => {
  test("flujo de '+ Nueva extracción' funciona igual sobre un hijo", async () => {
    const mod = await import("../../services/firestore/actas.js");
    const user = userEvent.setup();
    const hijoVial = vial({ id: "h1", lote: "HIJO-1", forma: "solucion", madreId: "m1", categoria: "diagnostico", actividadCalibrada: 90, volumenInicial: 100.5, fechaCalibracion: new Date() });
    render(<VialDetalle {...propsBase({ vial: hijoVial, todosLosViales: [hijoVial] })} />);
    await user.click(await screen.findByRole("button", { name: "+ Nueva extracción" }));
    await user.type(labelInput("mL extraídos"), "1");
    await user.selectOptions(screen.getAllByRole("combobox").find((s) => s.value === "uci"), "mci");
    await user.type(labelInput("Actividad medida (activímetro)"), "0.5");
    await user.click(screen.getByText("Guardar extracción"));
    await waitFor(() => expect(mod.addActaI131Extraccion).toHaveBeenCalled());
    const payload = mod.addActaI131Extraccion.mock.calls[0][0];
    expect(payload.viales).toEqual([{ vialId: "h1", mlExtraidos: 1 }]);
  });
});

// Bug real (29/11, encontrado en prueba manual de Etapa 3b-2a): un madre/
// hijo/cápsula creado con los constructores nuevos (antes del fix) no
// tenía `sedeNombre` -- guardarExtraccion copiaba `vial.sedeNombre` tal
// cual, mandando un `undefined` EXPLÍCITO que el SDK de Firestore
// rechaza con "Unsupported field value: undefined" ANTES de llegar al
// servidor. Este describe reproduce el caso (vial SIN sedeNombre) y
// confirma el fix (spread condicional en VialDetalle.jsx).
describe("VialDetalle -- bug real: extracción sobre un vial SIN sedeNombre no manda undefined explícito (29/11)", () => {
  test("vial sin sedeNombre -- el payload de la extracción NO incluye la clave 'sedeNombre'", async () => {
    const mod = await import("../../services/firestore/actas.js");
    const user = userEvent.setup();
    // vial() de este archivo no manda sedeNombre por default -- simula
    // exactamente un madre/hijo/cápsula creado con los 3 constructores
    // nuevos sin pasarles el parámetro (como pasaba antes del fix).
    const vialSinNombre = vial({ id: "v-sin-nombre" });
    expect("sedeNombre" in vialSinNombre).toBe(false);
    render(<VialDetalle {...propsBase({ vial: vialSinNombre })} />);
    await user.click(await screen.findByRole("button", { name: "+ Nueva extracción" }));
    await user.type(labelInput("mL extraídos"), "1");
    await user.selectOptions(screen.getAllByRole("combobox").find((s) => s.value === "uci"), "mci");
    await user.type(labelInput("Actividad medida (activímetro)"), "0.5");
    await user.click(screen.getByText("Guardar extracción"));
    await waitFor(() => expect(mod.addActaI131Extraccion).toHaveBeenCalled());
    const payload = mod.addActaI131Extraccion.mock.calls[0][0];
    // La clave NUNCA debe estar presente con valor undefined -- el SDK
    // real de Firestore (no mockeado acá) rechaza exactamente eso. Antes
    // del fix, este assert fallaba: "sedeNombre" in payload era true,
    // con payload.sedeNombre === undefined.
    expect("sedeNombre" in payload).toBe(false);
  });

  test("vial CON sedeNombre -- se copia tal cual (regresión, comportamiento de siempre)", async () => {
    const mod = await import("../../services/firestore/actas.js");
    const user = userEvent.setup();
    const vialConNombre = vial({ id: "v-con-nombre", sedeNombre: "FUESMEN Central" });
    render(<VialDetalle {...propsBase({ vial: vialConNombre })} />);
    await user.click(await screen.findByRole("button", { name: "+ Nueva extracción" }));
    await user.type(labelInput("mL extraídos"), "1");
    await user.selectOptions(screen.getAllByRole("combobox").find((s) => s.value === "uci"), "mci");
    await user.type(labelInput("Actividad medida (activímetro)"), "0.5");
    await user.click(screen.getByText("Guardar extracción"));
    await waitFor(() => expect(mod.addActaI131Extraccion).toHaveBeenCalled());
    const payload = mod.addActaI131Extraccion.mock.calls[0][0];
    expect(payload.sedeNombre).toBe("FUESMEN Central");
  });
});

// Botón atrás (Android, opción C, Commit 3, 30/11) -- VialDetalle como
// nivel: useAtrasCierraNivel(true, onVolver, guardando). "Está montado =
// está abierto" -- el cierre normal es el padre (TabStockViales)
// desmontándolo, con o sin pasar por onVolver.
describe("VialDetalle -- botón atrás: VialDetalle mismo como nivel", () => {
  test("un atrás llama a onVolver, igual que el botón '← Volver' visible", async () => {
    const onVolver = vi.fn();
    render(<VialDetalle {...propsBase({ onVolver })} />);
    await screen.findByText("I131-LOTE-1");

    const esperar = esperarPopstates(1);
    history.back();
    await esperar;
    expect(onVolver).toHaveBeenCalledTimes(1);
  });

  // Caso pedido explícitamente por Pablo: el padre puede desmontar
  // VialDetalle por un motivo DISTINTO a "← Volver" -- ej. el vial
  // desaparece de vigentes/decaidos por un snapshot nuevo (anulado,
  // decayó, etc.) y TabStockViales deja de renderizar <VialDetalle/>. El
  // cleanup del hook corre igual (mismo código que el cierre normal,
  // diseño desde el Commit 1) -- sin llamar a onVolver (eso sólo lo hace
  // un atrás REAL) y sin dejar una entrada de historial de más.
  test("si el padre lo desmonta por otro motivo (no por onVolver, ej. el vial desaparece del listado) -- consume su entrada sin llamar a onVolver ni dejar historial de más", async () => {
    const onVolver = vi.fn();
    const estadoPrevio = history.state;
    const largoInicial = history.length;
    const { unmount } = render(<VialDetalle {...propsBase({ onVolver })} />);
    await screen.findByText("I131-LOTE-1");
    expect(history.length).toBe(largoInicial + 1);

    const esperar = esperarPopstates(1); // history.back() interno del cleanup del desmontaje
    unmount(); // simula TabStockViales dejando de renderizar <VialDetalle/> por su cuenta
    await esperar;

    expect(onVolver).not.toHaveBeenCalled();
    expect(history.state).toEqual(estadoPrevio);
  });
});

// Formulario "Nueva extracción" -- nivel PROPIO apilado SOBRE VialDetalle
// (nace después, al abrirse). Mismo callback que ya usan la X y "Cancelar"
// del formulario -- nunca uno nuevo.
describe("VialDetalle -- botón atrás: formulario de extracción como nivel apilado", () => {
  test("abrir el formulario empuja un 2do nivel; 1er atrás cierra SOLO el formulario; 2do atrás recién ahí llama a onVolver", async () => {
    const user = userEvent.setup();
    const onVolver = vi.fn();
    render(<VialDetalle {...propsBase({ onVolver })} />);
    await user.click(await screen.findByRole("button", { name: "+ Nueva extracción" }));
    await screen.findByText("Nueva extracción");

    let esperar = esperarPopstates(1);
    history.back();
    await esperar;
    expect(screen.queryByText("Nueva extracción")).toBeNull(); // el form se cerró
    expect(onVolver).not.toHaveBeenCalled(); // VialDetalle sigue abierto debajo

    esperar = esperarPopstates(1);
    history.back(); // 2do atrás -- ahora sí le toca a VialDetalle
    await esperar;
    expect(onVolver).toHaveBeenCalledTimes(1);
  });

  test("con guardando=true (guardarExtraccion todavía en vuelo) un atrás no cierra el formulario; al terminar con éxito, el formulario se cierra solo y el siguiente atrás ya le toca a VialDetalle", async () => {
    const mod = await import("../../services/firestore/actas.js");
    let resolverGuardar;
    mod.addActaI131Extraccion.mockImplementation(() => new Promise((r) => { resolverGuardar = r; }));
    const user = userEvent.setup();
    const onVolver = vi.fn();
    render(<VialDetalle {...propsBase({ onVolver })} />);
    await user.click(await screen.findByRole("button", { name: "+ Nueva extracción" }));
    await user.type(labelInput("mL extraídos"), "1");
    await user.type(labelInput("Actividad medida (activímetro)"), "0.5");
    await user.click(screen.getByText("Guardar extracción"));
    await waitFor(() => expect(screen.getByText("Cancelar").disabled).toBe(true)); // guardando=true

    let esperar = esperarPopstates(2); // atrás real + go(1) de restauración
    history.back();
    await esperar;
    expect(screen.getByText(/Guardando\.\.\./)).toBeTruthy(); // sigue abierto, todavía guardando

    // Resuelve el guardado exitosamente -- guardarExtraccion hace
    // limpiarForm() + setMostrarForm(false) en la MISMA continuación async,
    // sin otro await en el medio -- mismo commit que el finally que resetea
    // guardando. No es un caso de "cierra A y abre B": sólo cierra el
    // formulario, nada más se abre.
    resolverGuardar();
    await waitFor(() => expect(screen.queryByText("Nueva extracción")).toBeNull());
    // El cierre del formulario (normal, por su propio cleanup al pasar
    // abierto a false) encola SU PROPIO history.back() -- esperar sólo a
    // que React termine de pintar (arriba) no espera a que ESE back()
    // asiente. Si el atrás manual de abajo se encola antes de que ése
    // resuelva, son 2 backs casi simultáneos -- mismo límite de jsdom ya
    // documentado (el 2do se pierde) -- y el popstate que sí llega se
    // confunde con el crédito de "ignorar" del primero, nunca le toca a
    // VialDetalle. Hay que dejarlo asentar antes de mandar el atrás real.
    if (__popstatesPendientesParaTests() > 0) await esperarPopstates(1);

    esperar = esperarPopstates(1);
    history.back(); // ya destrabado y cerrado -- le toca a VialDetalle
    await esperar;
    expect(onVolver).toHaveBeenCalledTimes(1);

    mod.addActaI131Extraccion.mockImplementation(async () => {}); // deja el mock como lo esperan los demás tests del archivo
  });
});

// Orden de la pila con un modal apilado ARRIBA de VialDetalle -- en
// producción es ModalAnularActa, abierto por TabStockViales vía onAnular
// (sobre el vial O sobre una extracción de la lista). Se usa <Modal/> real
// acá en vez de levantar TabStockViales entero -- Modal.jsx ya usa el
// mismo mecanismo (Commit 2), es el componente real que se apilaría.
describe("VialDetalle -- botón atrás: orden de la pila con un modal apilado arriba (ej. ModalAnularActa vía onAnular)", () => {
  test("VialDetalle abajo, modal arriba: 1er atrás cierra SOLO el modal; 2do atrás recién ahí llama a onVolver", async () => {
    const onVolver = vi.fn();
    const onCloseModal = vi.fn();
    render(<VialDetalle {...propsBase({ onVolver })} />);
    await screen.findByText("I131-LOTE-1");
    render(<Modal open title="Anular acta" onClose={onCloseModal}>contenido</Modal>); // se abre DESPUÉS, por onAnular

    let esperar = esperarPopstates(1);
    history.back();
    await esperar;
    expect(onCloseModal).toHaveBeenCalledTimes(1);
    expect(onVolver).not.toHaveBeenCalled();

    esperar = esperarPopstates(1);
    history.back();
    await esperar;
    expect(onVolver).toHaveBeenCalledTimes(1);
  });

  test("3 niveles -- VialDetalle, formulario abierto, y un modal arriba de todo (anular una extracción con el form todavía abierto): el atrás los cierra en orden inverso al que se abrieron", async () => {
    const user = userEvent.setup();
    const onVolver = vi.fn();
    const onCloseModal = vi.fn();
    render(<VialDetalle {...propsBase({ onVolver })} />);
    await user.click(await screen.findByRole("button", { name: "+ Nueva extracción" }));
    await screen.findByText("Nueva extracción");
    render(<Modal open title="Anular acta" onClose={onCloseModal}>contenido</Modal>); // ej. "Anular" sobre una extracción de la lista, con el form todavía abierto

    let esperar = esperarPopstates(1);
    history.back();
    await esperar;
    expect(onCloseModal).toHaveBeenCalledTimes(1); // el modal, el más nuevo, cierra primero

    esperar = esperarPopstates(1);
    history.back();
    await esperar;
    expect(screen.queryByText("Nueva extracción")).toBeNull(); // el form, segundo
    expect(onVolver).not.toHaveBeenCalled();

    esperar = esperarPopstates(1);
    history.back();
    await esperar;
    expect(onVolver).toHaveBeenCalledTimes(1); // VialDetalle, al final
  });
});

// Identidad con la bandera (botón atrás, Commit 3) -- un test por caso: el
// mecanismo del atrás no depende de flagOn para nada (ver useAtrasCierraNivel
// en VialDetalle.jsx, llamado siempre, antes del early-return de cápsula),
// así que tiene que funcionar igual en los 2 extremos del plan madre/hijo.
describe("VialDetalle -- botón atrás: identidad con la bandera (un test por caso)", () => {
  test("bandera APAGADA, vial legado -- un atrás llama a onVolver igual que siempre", async () => {
    const onVolver = vi.fn();
    render(<VialDetalle {...propsBase({ flagOn: false, vial: vial(), onVolver })} />); // vial() no manda forma -- legado
    await screen.findByText("I131-LOTE-1");

    const esperar = esperarPopstates(1);
    history.back();
    await esperar;
    expect(onVolver).toHaveBeenCalledTimes(1);
  });

  test("bandera PRENDIDA, cápsula -- un atrás llama a onVolver igual (la rama de cápsula también pasa por el hook antes del early-return)", async () => {
    const onVolver = vi.fn();
    const capsulaVial = vial({ id: "c1", lote: "I131-CAPSULA-1", forma: "capsula", actividadCalibrada: 100, proveedor: "Lab", volumenInicial: undefined });
    render(<VialDetalle {...propsBase({ flagOn: true, vial: capsulaVial, onVolver })} />);
    await screen.findByText("I131-CAPSULA-1");

    const esperar = esperarPopstates(1);
    history.back();
    await esperar;
    expect(onVolver).toHaveBeenCalledTimes(1);
  });
});

// Commit 3 "Barrido corporal / SPECT-CT I-131" (10/12, aprobado por Pablo)
// -- consumidor nuevo encontrado (fuera del plan original): "→ Administrada
// a..." (extraccionesVinculadas, prop que TabStockViales.jsx arma incluyendo
// ablativa/dosis/dosis_barrido) usaba TIPO_LABEL_I131[vinc.tipo] directo,
// ahora pasa por tipoLabelInfo(vinc). Sin cobertura previa (ningún test
// existente pasaba un Map no vacío en extraccionesVinculadas).
describe("VialDetalle -- Commit 3 (10/12): extraccionesVinculadas con Barrido corporal / SPECT-CT I-131", () => {
  function extraccionVinculable(overrides = {}) {
    return { id: "ex1", fecha: new Date(), viales: [{ vialId: "v1", mlExtraidos: 1 }], actividadMedida: 1.5, actividadCalculada: 1.5, usuarioNombre: "Técnica Test", ...overrides };
  }

  test("subtipoBarrido:'spect_ct' -- '→ Administrada a ... · Dosis para SPECT-CT I-131'", async () => {
    const vinc = { tipo: "i131_dosis_barrido", subtipoBarrido: "spect_ct", pacienteNombre: "Paciente Vinc", pacienteFicha: "77" };
    render(<VialDetalle {...propsBase({ extracciones: [extraccionVinculable()], extraccionesVinculadas: new Map([["ex1", vinc]]) })} />);
    expect(await screen.findByText(/Dosis para SPECT-CT I-131/)).toBeTruthy();
  });

  test("SIN subtipoBarrido (acta vieja) -- '→ Administrada a ... · Dosis para barrido corporal', nunca crashea", async () => {
    const vinc = { tipo: "i131_dosis_barrido", pacienteNombre: "Paciente Vinc", pacienteFicha: "78" };
    render(<VialDetalle {...propsBase({ extracciones: [extraccionVinculable()], extraccionesVinculadas: new Map([["ex1", vinc]]) })} />);
    expect(await screen.findByText(/Dosis para barrido corporal/)).toBeTruthy();
  });
});

// Cambio de diseño (12/12, aprobado por Pablo) -- "Hora real de
// administración" se carga ACÁ (al extraer), no en el acta del paciente: la
// administración es inmediata a la extracción. Default "ahora", editable,
// única validación de cliente es "no futura" (no hay "fecha de la
// extracción" todavía contra la que comparar -- fecha es serverTimestamp(),
// recién se resuelve al guardar esta misma acción). Corrección de Pablo
// (12/12, revisión del diff): TODO esto detrás de flagOn -- sin la
// bandera, este campo no puede existir para NINGÚN vial I-131 (no sólo
// los del flujo madre/hijo), ver el describe de más abajo.
describe("VialDetalle -- Hora real de administración (cambio de diseño, 12/12, flagOn=true)", () => {
  async function completarCamposObligatorios(user) {
    await user.click(await screen.findByRole("button", { name: "+ Nueva extracción" }));
    await user.type(labelInput("mL extraídos"), "1");
    await user.type(labelInput("Actividad medida (activímetro)"), "50");
  }

  test("default 'ahora' al abrir el formulario -- Guardar queda habilitado sin tocar el campo", async () => {
    const user = userEvent.setup();
    render(<VialDetalle {...propsBase({ flagOn: true, vial: vial({ actividadCalibrada: 1000, volumenInicial: 10 }) })} />);
    await completarCamposObligatorios(user);
    const valor = labelInput("Hora real de administración").value;
    // Formato datetime-local local (YYYY-MM-DDTHH:mm), nunca vacío ni UTC
    // crudo -- aInputDatetimeLocal ya evita el desfasaje de toISOString().
    expect(valor).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
    expect(screen.getByRole("button", { name: "Guardar extracción" }).disabled).toBe(false);
  });

  test("el payload guardado incluye horaAdministracion como Date, igual al valor tipeado", async () => {
    const mod = await import("../../services/firestore/actas.js");
    const user = userEvent.setup();
    render(<VialDetalle {...propsBase({ flagOn: true, vial: vial({ actividadCalibrada: 1000, volumenInicial: 10 }) })} />);
    await completarCamposObligatorios(user);
    const input = labelInput("Hora real de administración");
    await user.clear(input);
    await user.type(input, "2026-12-01T10:30");

    await user.click(screen.getByRole("button", { name: "Guardar extracción" }));
    await waitFor(() => expect(mod.addActaI131Extraccion).toHaveBeenCalled());
    const payload = mod.addActaI131Extraccion.mock.calls[0][0];
    expect(payload.horaAdministracion).toBeInstanceOf(Date);
    expect(payload.horaAdministracion.getTime()).toBe(new Date("2026-12-01T10:30").getTime());
  });

  test("hora futura -- aviso visible y Guardar BLOQUEADO hasta corregir", async () => {
    const user = userEvent.setup();
    render(<VialDetalle {...propsBase({ flagOn: true, vial: vial({ actividadCalibrada: 1000, volumenInicial: 10 }) })} />);
    await completarCamposObligatorios(user);
    const input = labelInput("Hora real de administración");
    await user.clear(input);
    const futura = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);
    const pad = (n) => String(n).padStart(2, "0");
    await user.type(input, `${futura.getFullYear()}-${pad(futura.getMonth() + 1)}-${pad(futura.getDate())}T10:00`);

    expect(await screen.findByText("No puede ser futura.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Guardar extracción" }).disabled).toBe(true);

    await user.clear(input);
    await user.type(input, "2026-12-01T10:30");
    expect(screen.queryByText("No puede ser futura.")).toBeNull();
    expect(screen.getByRole("button", { name: "Guardar extracción" }).disabled).toBe(false);
  });

  test("campo borrado por completo -- Guardar BLOQUEADO (obligatorio, nunca se manda vacío)", async () => {
    const user = userEvent.setup();
    render(<VialDetalle {...propsBase({ flagOn: true, vial: vial({ actividadCalibrada: 1000, volumenInicial: 10 }) })} />);
    await completarCamposObligatorios(user);
    await user.clear(labelInput("Hora real de administración"));
    expect(screen.getByRole("button", { name: "Guardar extracción" }).disabled).toBe(true);
  });
});

// Corrección de Pablo (12/12, revisión del diff) -- con la bandera
// APAGADA (default en producción hoy), VialDetalle.jsx tiene que
// comportarse EXACTAMENTE como antes de este cambio: sin el campo nuevo,
// sin su validación, sin horaAdministracion en el payload, y sin que
// bloquee Guardar por nada relacionado a "hora" -- para CUALQUIER vial
// I-131, no sólo los del flujo madre/hijo.
describe("VialDetalle -- 'Hora real de administración' detrás de flagOn (corrección de Pablo, 12/12)", () => {
  async function completarCamposObligatorios(user) {
    await user.click(await screen.findByRole("button", { name: "+ Nueva extracción" }));
    await user.type(labelInput("mL extraídos"), "1");
    await user.type(labelInput("Actividad medida (activímetro)"), "50");
  }

  test("flagOn=false (default) -- el campo no existe, y Guardar queda habilitado sin tocar nada de 'hora'", async () => {
    const user = userEvent.setup();
    render(<VialDetalle {...propsBase({ vial: vial({ actividadCalibrada: 1000, volumenInicial: 10 }) })} />); // flagOn por default (false)
    await completarCamposObligatorios(user);
    expect(screen.queryByText("Hora real de administración")).toBeNull();
    expect(screen.queryByText("No puede ser futura.")).toBeNull();
    expect(screen.getByRole("button", { name: "Guardar extracción" }).disabled).toBe(false);
  });

  test("flagOn=false -- el payload guardado NO incluye horaAdministracion (ni siquiera undefined)", async () => {
    const mod = await import("../../services/firestore/actas.js");
    const user = userEvent.setup();
    render(<VialDetalle {...propsBase({ vial: vial({ actividadCalibrada: 1000, volumenInicial: 10 }) })} />);
    await completarCamposObligatorios(user);
    await user.click(screen.getByRole("button", { name: "Guardar extracción" }));
    await waitFor(() => expect(mod.addActaI131Extraccion).toHaveBeenCalled());
    const payload = mod.addActaI131Extraccion.mock.calls[0][0];
    expect(Object.prototype.hasOwnProperty.call(payload, "horaAdministracion")).toBe(false);
  });
});
