import { describe, test, expect } from "vitest";
import {
  construirPayloadMadreSolucion, construirPayloadMadreCapsula,
  construirPayloadHijo, construirPayloadUsoCapsula,
} from "./vialMadreHijoI131.js";

describe("construirPayloadMadreSolucion() -- categoria SIEMPRE 'terapeutico', guarda en mCi/mL, volumenInicial es el RECIBIDO (sin alícuota/diluyente)", () => {
  const base = {
    sedeId: "sede-a", usuarioEmail: "tec@test.local", lote: "L1", proveedor: "IPEN",
    fechaCalibracion: new Date("2026-11-09T12:00:00"),
    volumenInicial: 100,
  };

  test("actividadCalibrada en mCi (unidad por defecto) -- se guarda tal cual", () => {
    const p = construirPayloadMadreSolucion({ ...base, actividadCalibrada: 1000 });
    expect(p.actividadCalibrada).toBe(1000);
    expect(p.categoria).toBe("terapeutico");
    expect(p.forma).toBe("solucion");
  });

  test("actividadCalibrada tipeada en µCi -- se guarda convertida a mCi, nunca el valor crudo", () => {
    const p = construirPayloadMadreSolucion({ ...base, actividadCalibrada: 1000000, unidadActividadCalibrada: "uci" });
    expect(p.actividadCalibrada).toBe(1000); // 1.000.000 µCi == 1000 mCi
  });

  test("volumenInicial es el volumen RECIBIDO, tal cual, SIN alícuota ni diluyente", () => {
    const p = construirPayloadMadreSolucion({ ...base, actividadCalibrada: 1000, volumenInicial: 123.45 });
    expect(p.volumenInicial).toBe(123.45);
    expect("volumenAlicuota" in p).toBe(false);
    expect("volumenDiluyente" in p).toBe(false);
  });

  // sedeNombre (29/11, bug real -- Etapa 3b-2a): VialDetalle.jsx#
  // guardarExtraccion copia `sedeNombre: vial.sedeNombre` tal cual al
  // armar una extracción nueva -- si el vial no lo tiene, el SDK de
  // Firestore rechaza un `undefined` explícito ("Unsupported field
  // value"). Opcional (ausente del doc si no se pasa, nunca `undefined`
  // explícito) para no romper ningún llamador existente.
  test("sedeNombre: ausente si no se pasa (nunca undefined explícito)", () => {
    const p = construirPayloadMadreSolucion({ ...base, actividadCalibrada: 1000 });
    expect("sedeNombre" in p).toBe(false);
  });

  test("sedeNombre: presente tal cual si se pasa", () => {
    const p = construirPayloadMadreSolucion({ ...base, actividadCalibrada: 1000, sedeNombre: "FUESMEN Central" });
    expect(p.sedeNombre).toBe("FUESMEN Central");
  });
});

describe("construirPayloadMadreCapsula() -- categoria SIEMPRE 'terapeutico', SIN ningún campo de volumen", () => {
  test("forma 'capsula', sin volumenInicial/volumenAlicuota/volumenDiluyente", () => {
    const p = construirPayloadMadreCapsula({
      sedeId: "sede-a", usuarioEmail: "tec@test.local", lote: "C1", proveedor: "Lab",
      fechaCalibracion: new Date("2026-11-09T12:00:00"), actividadCalibrada: 100,
    });
    expect(p.forma).toBe("capsula");
    expect(p.categoria).toBe("terapeutico");
    expect("volumenInicial" in p).toBe(false);
    expect("volumenAlicuota" in p).toBe(false);
    expect("volumenDiluyente" in p).toBe(false);
  });

  test("actividadCalibrada en µCi -- convertida a mCi", () => {
    const p = construirPayloadMadreCapsula({
      sedeId: "sede-a", usuarioEmail: "tec@test.local", lote: "C2", proveedor: "Lab",
      fechaCalibracion: new Date("2026-11-09T12:00:00"), actividadCalibrada: 100000, unidadActividadCalibrada: "uci",
    });
    expect(p.actividadCalibrada).toBe(100); // 100.000 µCi == 100 mCi
  });

  test("sedeNombre: ausente si no se pasa; presente tal cual si se pasa (29/11, bug real)", () => {
    const sinNombre = construirPayloadMadreCapsula({
      sedeId: "sede-a", usuarioEmail: "tec@test.local", lote: "C3", proveedor: "Lab",
      fechaCalibracion: new Date("2026-11-09T12:00:00"), actividadCalibrada: 100,
    });
    expect("sedeNombre" in sinNombre).toBe(false);
    const conNombre = construirPayloadMadreCapsula({
      sedeId: "sede-a", usuarioEmail: "tec@test.local", lote: "C4", proveedor: "Lab",
      fechaCalibracion: new Date("2026-11-09T12:00:00"), actividadCalibrada: 100, sedeNombre: "FUESMEN Central",
    });
    expect(conNombre.sedeNombre).toBe("FUESMEN Central");
  });
});

describe("construirPayloadHijo() -- hijo SIEMPRE 'diagnostico', mlExtraidos == volumenAlicuota, mCi/mL siempre", () => {
  const base = {
    sedeId: "sede-a", usuarioEmail: "tec@test.local", lote: "H1", madreId: "madre-1",
    fechaCalibracion: new Date("2026-11-09T12:00:00"),
    volumenAlicuota: 0.61, volumenDiluyente: 100,
  };

  test("hijo: categoria diagnostico, forma solucion, madreId, volumenInicial consistente", () => {
    const { hijo } = construirPayloadHijo({ ...base, actividadCalibrada: 90, actividadCalculada: 90, actividadMedida: 88 });
    expect(hijo.categoria).toBe("diagnostico");
    expect(hijo.forma).toBe("solucion");
    expect(hijo.madreId).toBe("madre-1");
    expect(hijo.volumenInicial).toBe(100.61);
    expect(hijo.actividadCalibrada).toBe(90);
  });

  test("preparacion: viales[0].mlExtraidos == volumenAlicuota del hijo, siempre", () => {
    const { preparacion } = construirPayloadHijo({ ...base, actividadCalibrada: 90, actividadCalculada: 90, actividadMedida: 88 });
    expect(preparacion.viales).toEqual([{ vialId: "madre-1", mlExtraidos: 0.61 }]);
  });

  test("actividadCalibrada (hijo) y actividadCalculada/actividadMedida (preparacion) en µCi -- las 3 se guardan en mCi", () => {
    const { hijo, preparacion } = construirPayloadHijo({
      ...base,
      actividadCalibrada: 90000, unidadActividadCalibrada: "uci",
      actividadCalculada: 90000, unidadActividadCalculada: "uci",
      actividadMedida: 88000, unidadActividadMedida: "uci",
    });
    expect(hijo.actividadCalibrada).toBe(90); // 90.000 µCi == 90 mCi
    expect(preparacion.actividadCalculada).toBe(90);
    expect(preparacion.actividadMedida).toBe(88); // 88.000 µCi == 88 mCi
  });

  test("hijo y preparación no llevan tipo/fecha/hijoId -- eso lo pone el servicio (prepararHijo)", () => {
    const { hijo, preparacion } = construirPayloadHijo({ ...base, actividadCalibrada: 90, actividadCalculada: 90, actividadMedida: 88 });
    expect("tipo" in hijo).toBe(false);
    expect("fecha" in hijo).toBe(false);
    expect("tipo" in preparacion).toBe(false);
    expect("hijoId" in preparacion).toBe(false);
  });

  test("sedeNombre (29/11, bug real): ausente en hijo Y preparación si no se pasa; presente en AMBOS si se pasa", () => {
    const sinNombre = construirPayloadHijo({ ...base, actividadCalibrada: 90, actividadCalculada: 90, actividadMedida: 88 });
    expect("sedeNombre" in sinNombre.hijo).toBe(false);
    expect("sedeNombre" in sinNombre.preparacion).toBe(false);
    const conNombre = construirPayloadHijo({ ...base, actividadCalibrada: 90, actividadCalculada: 90, actividadMedida: 88, sedeNombre: "FUESMEN Central" });
    expect(conNombre.hijo.sedeNombre).toBe("FUESMEN Central");
    expect(conNombre.preparacion.sedeNombre).toBe("FUESMEN Central");
  });
});

describe("construirPayloadUsoCapsula() -- SIN mlExtraidos, actividadMedida siempre en mCi", () => {
  test("viales[0] sólo tiene vialId, sin mlExtraidos", () => {
    const p = construirPayloadUsoCapsula({
      sedeId: "sede-a", usuarioEmail: "tec@test.local", vialId: "capsula-1",
      actividadCalculada: 91.72, actividadMedida: 90,
      actividadEtiqueta: 100, fechaEtiqueta: "2026-11-09", fechaAdministracionCapsula: "2026-11-10", diasDiferencia: 1,
    });
    expect(p.viales).toEqual([{ vialId: "capsula-1" }]);
    expect(p.usoCapsulaDe).toBe("capsula-1");
  });

  test("actividadMedida en µCi -- convertida a mCi; actividadCalculada llega ya resuelta, no se toca", () => {
    const p = construirPayloadUsoCapsula({
      sedeId: "sede-a", usuarioEmail: "tec@test.local", vialId: "capsula-1",
      actividadCalculada: 91.72, actividadMedida: 90000, unidadActividadMedida: "uci",
      actividadEtiqueta: 100, fechaEtiqueta: "2026-11-09", fechaAdministracionCapsula: "2026-11-10", diasDiferencia: 1,
    });
    expect(p.actividadMedida).toBe(90); // 90.000 µCi == 90 mCi
    expect(p.actividadCalculada).toBe(91.72);
  });
});
