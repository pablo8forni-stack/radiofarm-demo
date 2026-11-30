// Ajuste B (9/11, decaído I-131): un vial DECAÍDO trae su historial COMPLETO
// de extracciones a pedido (getDocs, una vez al abrir el detalle) -- nunca
// confía en la ventana de "vigentes" del padre, que a propósito puede no
// cubrirlo. Este archivo prueba justo esa separación.
import { describe, test, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { VialDetalle } from "./VialDetalle.jsx";

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); });

// Input.jsx/Sel.jsx no asocian <label> con su control por htmlFor/id --
// mismo hallazgo ya documentado en otros *.test.jsx de este repo.
function labelInput(label) {
  return screen.getByText(label, { selector: "label" }).nextElementSibling;
}

vi.mock("../../services/firestore/actas.js", () => ({
  addActaI131Extraccion: vi.fn(async () => {}),
  actasDesdeFecha: vi.fn(async () => []),
  usarCapsula: vi.fn(async () => ({ id: "uso-nuevo-id", intentoNro: "1" })),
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

describe("VialDetalle -- extracciones en µCi, no mCi (25/11)", () => {
  test("preview de una extracción nueva -- 'Total calculado' en µCi", async () => {
    const user = userEvent.setup();
    // fechaCalibracion = ahora mismo -> dias prácticamente 0 (el test corre
    // en milisegundos), sin mezclar fake timers con userEvent (cuelga en
    // esta versión -- ver nota más abajo). actividadCalibrada 1000 mCi /
    // volumenInicial 10 mL = 100 mCi/mL a dias~0 -> 1 mL = 100 mCi = 100000 µCi.
    render(<VialDetalle {...propsBase({ vial: vial({ actividadCalibrada: 1000, volumenInicial: 10, fechaCalibracion: new Date() }) })} />);
    await user.click(await screen.findByRole("button", { name: "+ Nueva extracción" }));
    await user.type(labelInput("mL extraídos"), "1");

    // "100000.0 µCi" aparece 2 veces (línea "Total calculado" + "Resultado"
    // del desglose de esta línea, al haber una sola) -- ambas en µCi.
    expect((await screen.findAllByText("100000.0 µCi")).length).toBeGreaterThanOrEqual(2);
    // La fila "Actividad calibrada" del desglose SIGUE en mCi (no cambia).
    expect(screen.getAllByText("1000 mCi").length).toBeGreaterThan(0);
  });

  test("historial de una extracción ya guardada -- Calculado/Medido/De este vial en µCi", async () => {
    const AHORA = new Date();
    const extraccion = {
      id: "ex1", fecha: AHORA, viales: [{ vialId: "v1", mlExtraidos: 1 }],
      actividadMedida: 0.09, actividadCalculada: 0.0883,
      desglosePorVial: [{ vialId: "v1", mlExtraidos: 1, mCiCalculado: 0.0883, actividadCalibrada: 1000, volumenInicial: 10, fechaCalibracion: AHORA, diasTranscurridos: 0, concentracionMCiPorMl: 0.0883 }],
      usuarioNombre: "Técnica Test",
    };
    render(<VialDetalle {...propsBase({ extracciones: [extraccion] })} />);

    // "88.3 µCi" aparece 2 veces (línea "Calculado" + "Resultado" del
    // desglose congelado) -- ambas vienen del mismo valor guardado, 0.0883.
    expect((await screen.findAllByText("88.3 µCi")).length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("90.0 µCi")).toBeTruthy(); // Medido
    expect(screen.getByText(/1 mL → 88\.3 µCi/)).toBeTruthy(); // De este vial
    expect(screen.queryByText(/0\.0883 mCi/)).toBeNull();
    expect(screen.queryByText(/0\.09 mCi/)).toBeNull();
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

    expect(await screen.findByText(/difiere del cálculo/)).toBeTruthy();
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

// "Usar cápsula" (Etapa 3b-2b) -- D11 (relativo a la ETIQUETA, ya probado a
// fondo como función pura en capsulaI131.test.js) y D16 (relativo a HOY,
// ídem) acá sólo se prueba que la PANTALLA los usa bien: qué se bloquea, qué
// mensaje se ve, qué se manda al servicio. isoHoy(offset) -- mismo criterio
// que AHORA en TabStockViales.test.jsx (hora real al cargar el archivo, para
// no depender de una fecha fija que un día se vuelve "vieja" de verdad).
function isoHoy(offsetDias = 0) {
  const d = new Date(Date.now() + offsetDias * 24 * 60 * 60 * 1000);
  const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, "0"), day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

describe("VialDetalle -- 'Usar cápsula' (Etapa 3b-2b)", () => {
  // Etiqueta 10 días en el real-pasado -- lejos de cualquier borde de D16
  // (±3 días de HOY), así que estos tests ejercitan D16 sin pisar D11.
  function capsulaUsable(overrides = {}) {
    return vial({ id: "c1", lote: "I131-CAPSULA-1", forma: "capsula", actividadCalibrada: 100, proveedor: "Lab", volumenInicial: undefined, fechaCalibracion: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000), ...overrides });
  }
  async function abrirFormUsarCapsula(user) {
    await user.click(await screen.findByText("Usar cápsula"));
  }

  test("con la bandera APAGADA -- el botón 'Usar cápsula' no existe (idéntico a antes de esta etapa)", async () => {
    render(<VialDetalle {...propsBase({ vial: capsulaUsable(), flagOn: false })} />);
    await screen.findByText("I131-CAPSULA-1");
    expect(screen.queryByText("Usar cápsula")).toBeNull();
  });

  test("con la bandera prendida, disponible -- el botón existe y abre el form con fecha por defecto HOY", async () => {
    const user = userEvent.setup();
    render(<VialDetalle {...propsBase({ vial: capsulaUsable(), flagOn: true })} />);
    await abrirFormUsarCapsula(user);
    expect(labelInput("Fecha de administración").value).toBe(isoHoy(0));
  });

  test("D11: fecha ANTERIOR a la etiqueta -- bloqueada, con mensaje, sin importar D16", async () => {
    const user = userEvent.setup();
    // Etiqueta HOY -- administración 1 día antes es simultáneamente un
    // error de D11 (anterior a la etiqueta); el mensaje tiene que ser el
    // de D11, no el de D16 (mismo orden que el servicio).
    render(<VialDetalle {...propsBase({ vial: capsulaUsable({ fechaCalibracion: new Date() }), flagOn: true })} />);
    await abrirFormUsarCapsula(user);
    fireEvent.change(labelInput("Fecha de administración"), { target: { value: isoHoy(-1) } });
    expect(await screen.findByText(/no puede ser anterior a la fecha de la etiqueta/)).toBeTruthy();
    expect(screen.getByText("Guardar uso").disabled).toBe(true);
  });

  test("vista previa: 1 día después de la etiqueta -- días de diferencia, oficial redondeado y aviso de ambigüedad ±8,3%", async () => {
    const user = userEvent.setup();
    render(<VialDetalle {...propsBase({ vial: capsulaUsable({ fechaCalibracion: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000) }), flagOn: true })} />);
    await abrirFormUsarCapsula(user);
    fireEvent.change(labelInput("Fecha de administración"), { target: { value: isoHoy(-9) } }); // 1 día después de la etiqueta (hoy-10), 9 días antes de hoy
    expect(await screen.findByText("1 día de diferencia con la etiqueta.")).toBeTruthy();
    expect(screen.getByText("91720.0 µCi")).toBeTruthy(); // actividadTeorica(100, 1) = 91.72 mCi -> mCiATextoMicroCi
    expect(screen.getByText(/ambigüedad de ±1 día entero/)).toBeTruthy();
  });

  test("D16: hoy + 4 días -- bloqueada, incluso para admin", async () => {
    const user = userEvent.setup();
    render(<VialDetalle {...propsBase({ vial: capsulaUsable(), flagOn: true, esAdmin: true })} />);
    await abrirFormUsarCapsula(user);
    fireEvent.change(labelInput("Fecha de administración"), { target: { value: isoHoy(4) } });
    expect(await screen.findByText(/no puede ser más de 3 días en el futuro/)).toBeTruthy();
    expect(screen.getByText("Guardar uso").disabled).toBe(true);
  });

  test("D16: fecha pasada, SIN admin -- bloqueada, sin campo de motivo", async () => {
    const user = userEvent.setup();
    render(<VialDetalle {...propsBase({ vial: capsulaUsable(), flagOn: true, esAdmin: false })} />);
    await abrirFormUsarCapsula(user);
    fireEvent.change(labelInput("Fecha de administración"), { target: { value: isoHoy(-1) } });
    expect(await screen.findByText(/Sólo un admin puede registrar una fecha de administración pasada/)).toBeTruthy();
    expect(screen.queryByText("Motivo de la fecha retroactiva (obligatorio)")).toBeNull();
    expect(screen.getByText("Guardar uso").disabled).toBe(true);
  });

  test("D16: fecha pasada, admin SIN motivo -- bloqueada, con el campo visible", async () => {
    const user = userEvent.setup();
    render(<VialDetalle {...propsBase({ vial: capsulaUsable(), flagOn: true, esAdmin: true })} />);
    await abrirFormUsarCapsula(user);
    fireEvent.change(labelInput("Fecha de administración"), { target: { value: isoHoy(-1) } });
    expect(await screen.findByText("Motivo de la fecha retroactiva (obligatorio)")).toBeTruthy();
    expect(screen.getByText(/ingresá un motivo/i)).toBeTruthy();
    expect(screen.getByText("Guardar uso").disabled).toBe(true);
  });

  test("D16: fecha pasada, admin CON motivo -- permitida", async () => {
    const user = userEvent.setup();
    render(<VialDetalle {...propsBase({ vial: capsulaUsable(), flagOn: true, esAdmin: true })} />);
    await abrirFormUsarCapsula(user);
    fireEvent.change(labelInput("Fecha de administración"), { target: { value: isoHoy(-1) } });
    await user.type(labelInput("Motivo de la fecha retroactiva (obligatorio)"), "Carga demorada");
    await user.type(labelInput("Valor medido (activímetro)"), "98000"); // µCi default
    expect(screen.queryByText(/ingresá un motivo/i)).toBeNull();
    expect(screen.getByText("Guardar uso").disabled).toBe(false);
  });

  test("aviso >15% entre medido y oficial -- no bloqueante", async () => {
    const user = userEvent.setup();
    render(<VialDetalle {...propsBase({ vial: capsulaUsable(), flagOn: true })} />);
    await abrirFormUsarCapsula(user);
    // 0 días -- oficial == actividadEtiqueta == 100 mCi. Medido muy por
    // debajo (50 mCi, unidad mCi) para forzar el >15%.
    await user.selectOptions(screen.getAllByRole("combobox").find((s) => s.value === "uci"), "mci");
    await user.type(labelInput("Valor medido (activímetro)"), "50");
    expect(await screen.findByText(/difiere del valor oficial en más de un 15%/)).toBeTruthy();
    expect(screen.getByText("Guardar uso").disabled).toBe(false); // aviso, nunca bloqueo
  });

  test("Guardar llama a usarCapsula con esAdmin/motivo, y cierra el form", async () => {
    const mod = await import("../../services/firestore/actas.js");
    const user = userEvent.setup();
    const onToast = vi.fn();
    render(<VialDetalle {...propsBase({ vial: capsulaUsable(), flagOn: true, esAdmin: true, onToast })} />);
    await abrirFormUsarCapsula(user);
    fireEvent.change(labelInput("Fecha de administración"), { target: { value: isoHoy(-1) } });
    await user.type(labelInput("Motivo de la fecha retroactiva (obligatorio)"), "Carga demorada");
    await user.type(labelInput("Valor medido (activímetro)"), "98000");
    await user.click(screen.getByText("Guardar uso"));
    await waitFor(() => expect(mod.usarCapsula).toHaveBeenCalled());
    const [vialId, datos] = mod.usarCapsula.mock.calls[0];
    expect(vialId).toBe("c1");
    expect(datos.esAdmin).toBe(true);
    expect(datos.motivo).toBe("Carga demorada");
    expect(datos.fechaAdministracion).toBe(isoHoy(-1));
    expect(onToast).toHaveBeenCalledWith("Uso de cápsula registrado");
    // El form se cierra (setMostrarUsarCapsula(false)) -- el botón "Usar
    // cápsula" vuelve a aparecer en SU LUGAR porque este test no simula al
    // padre empujando el uso nuevo de vuelta por la prop `extracciones`
    // (eso es responsabilidad del listener real, fuera de este componente).
    await waitFor(() => expect(screen.queryByText("Fecha de administración")).toBeNull());
  });
});

describe("VialDetalle -- uso de cápsula registrado (punto C, Etapa 3b-2b)", () => {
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

  test("muestra fecha de administración, valor oficial, medido y días de diferencia", async () => {
    render(<VialDetalle {...propsBase({ vial: capsula(), flagOn: true, extracciones: [uso()] })} />);
    await screen.findByText("Uso registrado");
    expect(screen.getByText("10/11/2026")).toBeTruthy();
    expect(screen.getByText("91720.0 µCi")).toBeTruthy();
    expect(screen.getByText("90000.0 µCi")).toBeTruthy();
    expect(screen.getByText("1")).toBeTruthy();
  });

  test("con motivoFechaRetroactiva -- se muestra", async () => {
    render(<VialDetalle {...propsBase({ vial: capsula(), flagOn: true, extracciones: [uso({ motivoFechaRetroactiva: "Carga demorada" })] })} />);
    await screen.findByText("Uso registrado");
    expect(screen.getByText(/Fecha retroactiva: Carga demorada/)).toBeTruthy();
  });

  test("sin motivoFechaRetroactiva -- no se muestra nada de retroactiva", async () => {
    render(<VialDetalle {...propsBase({ vial: capsula(), flagOn: true, extracciones: [uso()] })} />);
    await screen.findByText("Uso registrado");
    expect(screen.queryByText(/Fecha retroactiva/)).toBeNull();
  });

  test("admin -- botón 'Anular' visible, llama a onAnular con el acta del USO (no del vial)", async () => {
    const user = userEvent.setup();
    const onAnular = vi.fn();
    render(<VialDetalle {...propsBase({ vial: capsula(), flagOn: true, esAdmin: true, extracciones: [uso()], onAnular })} />);
    await screen.findByText("Uso registrado");
    await user.click(screen.getByText("Anular"));
    expect(onAnular).toHaveBeenCalledWith(uso());
  });

  test("no admin -- sin botón 'Anular' sobre el uso", async () => {
    render(<VialDetalle {...propsBase({ vial: capsula(), flagOn: true, esAdmin: false, extracciones: [uso()] })} />);
    await screen.findByText("Uso registrado");
    expect(screen.queryByText("Anular")).toBeNull();
  });

  test("con uso activo -- el botón 'Usar cápsula' no se vuelve a ofrecer", async () => {
    render(<VialDetalle {...propsBase({ vial: capsula(), flagOn: true, extracciones: [uso()] })} />);
    await screen.findByText("Uso registrado");
    expect(screen.queryByText("Usar cápsula")).toBeNull();
  });

  test("uso ANULADO -- la cápsula vuelve a 'Disponible' y el botón 'Usar cápsula' reaparece", async () => {
    const anulaciones = new Map([["uso-1", { motivo: "corrección" }]]);
    render(<VialDetalle {...propsBase({ vial: capsula(), flagOn: true, extracciones: [uso()], anulaciones })} />);
    await screen.findByText("Disponible");
    expect(screen.getByText("Usar cápsula")).toBeTruthy();
    expect(screen.queryByText("Uso registrado")).toBeNull();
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

  test("con una extracción de paciente activa -- botón deshabilitado, mensaje EXACTO de Pablo", async () => {
    render(<VialDetalle {...propsBase({ vial: hijoVial(), esAdmin: true, flagOn: true, extracciones: [extraccionPaciente()] })} />);
    await screen.findByText("HIJO-1");
    expect(screen.getByText("Anular stock").disabled).toBe(true);
    expect(await screen.findByText("Este stock hijo tiene extracciones de pacientes sin anular. Anulalas primero y después anulá el stock hijo.")).toBeTruthy();
  });

  test("con la extracción ANULADA -- no cuenta, botón habilitado", async () => {
    const anulaciones = new Map([["ex1", { motivo: "corrección" }]]);
    render(<VialDetalle {...propsBase({ vial: hijoVial(), esAdmin: true, flagOn: true, extracciones: [extraccionPaciente()], anulaciones })} />);
    await screen.findByText("HIJO-1");
    expect(screen.getByText("Anular stock").disabled).toBe(false);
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
  test("una extracción de paciente VIEJA (muchos días antes) -- D2 la detecta igual si está en la prop extracciones", async () => {
    const vieja = extraccionPaciente({ id: "ex-vieja", fecha: new Date("2026-01-01T10:00:00") });
    render(<VialDetalle {...propsBase({ vial: hijoVial(), esAdmin: true, flagOn: true, extracciones: [vieja] })} />);
    await screen.findByText("HIJO-1");
    expect(screen.getByText("Anular stock").disabled).toBe(true);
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

  test("una vez resuelto el historial completo -- D2 bloquea por una extracción que sólo está ahí, nunca en la ventana (vacía) de vigentes", async () => {
    const mod = await import("../../services/firestore/actas.js");
    const extraccionVieja = { id: "ex-vieja", viales: [{ vialId: "h1", mlExtraidos: 0.1 }], actividadCalculada: 10, actividadMedida: 9.8 };
    mod.actasDesdeFecha.mockResolvedValue([extraccionVieja]);
    render(<VialDetalle {...propsBase({ vial: hijoDecaido(), estaDecaido: true, esAdmin: true, flagOn: true, extracciones: [] })} />);
    await screen.findByText("HIJO-DECAIDO");
    expect(await screen.findByText("Este stock hijo tiene extracciones de pacientes sin anular. Anulalas primero y después anulá el stock hijo.")).toBeTruthy();
    expect(screen.getByText("Anular stock").disabled).toBe(true);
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
