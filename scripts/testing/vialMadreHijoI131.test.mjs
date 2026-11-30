// Stock madre/hijo I-131 (28/11, plan madre/hijo -- Etapa 3a). A
// diferencia de reglas.test.mjs (que escribe documentos crudos para
// probar la REGLA en sí), este archivo ejercita el CÓDIGO del cliente
// real (prepararHijo/usarCapsula/anularActaTransaction, actas.js, y los
// constructores de payload de vialMadreHijoI131.js) contra el emulador
// con las reglas reales -- confirma que el cliente y la regla están de
// acuerdo, no sólo que la regla acepta/rechaza un payload hecho a mano.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { doc, getDoc, setDoc } from "firebase/firestore";
import { PERSONAS, SEDE_A, db, loguearComo, prepararFixturesGlobales, cerrarConexiones, fichaDePrueba } from "./fixtures.mjs";
import { altaStockMadre, prepararHijo, usarCapsula, anularActaTransaction, addActaI131Extraccion, addActaI131DosisBarrido, crearDosisConUsoCapsula } from "../../src/services/firestore/actas.js";
import { construirPayloadMadreSolucion, construirPayloadMadreCapsula, construirPayloadHijo } from "../../src/helpers/vialMadreHijoI131.js";
import { setSedeAuditando } from "../../src/services/auth.js";
import { calcularDesglosePorVial } from "../../src/helpers/decaimientoI131.js";
import { fmtFechaISO } from "../../src/helpers/formato.js";
import { siguienteIntentoCapsula } from "../../src/helpers/capsulaI131.js";

// isoHoy(offsetDias) -- "YYYY-MM-DD" relativo a la hora REAL del sistema al
// correr el archivo (sin fake timers acá) -- D16 (Etapa 3b-2b) es relativo
// a HOY de verdad, así que estos fixtures no pueden usar una fecha fija
// como "2026-11-09" (quedaría "del pasado" apenas corra un día distinto de
// cuando se escribió este test -- mismo riesgo de date-drift ya corregido
// en TabStockViales.test.jsx, 29/11).
function isoHoy(offsetDias = 0) {
  return fmtFechaISO(new Date(Date.now() + offsetDias * 24 * 60 * 60 * 1000));
}

before(async () => {
  await prepararFixturesGlobales();
  // obligatorio para que admin pueda LEER (allow read) actas de SEDE_A que
  // YA existen -- la regla exige sedeAuditando seteado e igual a la sede
  // consultada, aun para admin (mismo motivo que en seedEmulador.mjs).
  // Sin esto, cualquier getDoc/tx.get sobre un doc ya escrito (usarCapsula
  // lee el vial de la cápsula; los tests leen hijo/preparación/
  // anulaciones después de escribirlos) rechaza con permission-denied --
  // confirmado corriendo este archivo solo.
  await loguearComo(PERSONAS.admin);
  await setSedeAuditando(PERSONAS.admin.email, SEDE_A);
});
after(cerrarConexiones);

// sedeNombre (29/11, bug real) -- "FUESMEN Central" es el nombre real de
// SEDE_A en el catálogo (ver fixtures.mjs/seedEmulador.mjs, mismo valor
// que usan los otros tipos de acta de este archivo).
function datosMadreSolucion(overrides = {}) {
  return construirPayloadMadreSolucion({
    sedeId: SEDE_A, sedeNombre: "FUESMEN Central", usuarioEmail: PERSONAS.admin.email, lote: `MADRE-${Date.now()}-${Math.random()}`, proveedor: "IPEN",
    fechaCalibracion: new Date(), actividadCalibrada: 1000,
    volumenInicial: 100, // volumen RECIBIDO (corrección Etapa 3b-1) -- no alícuota/diluyente, eso es del hijo
    ...overrides,
  });
}
function datosHijo(madreId, overrides = {}) {
  return construirPayloadHijo({
    sedeId: SEDE_A, sedeNombre: "FUESMEN Central", usuarioEmail: PERSONAS.admin.email, lote: `HIJO-${Date.now()}-${Math.random()}`, madreId,
    fechaCalibracion: new Date(), actividadCalibrada: 90,
    volumenAlicuota: 0.5, volumenDiluyente: 50,
    actividadCalculada: 90, actividadMedida: 88,
    ...overrides,
  });
}

test("prepararHijo (servicio real): crea el hijo + su preparación en un solo batch -- aceptado", async () => {
  await loguearComo(PERSONAS.admin);
  const madreId = await altaStockMadre(datosMadreSolucion());
  const { hijo, preparacion } = datosHijo(madreId);
  const { hijoId, prepId } = await prepararHijo({ hijo, preparacion });

  const hijoSnap = await getDoc(doc(db, "actas", hijoId));
  const prepSnap = await getDoc(doc(db, "actas", prepId));
  assert.ok(hijoSnap.exists());
  assert.ok(prepSnap.exists());
  assert.equal(hijoSnap.data().madreId, madreId);
  assert.equal(hijoSnap.data().categoria, "diagnostico");
  assert.equal(prepSnap.data().hijoId, hijoId);
  assert.equal(prepId, `prep_${hijoId}`);
});

// Flujo REAL (Etapa 3b-2a, decisión 1 de Pablo, 29/11) -- a diferencia del
// test de arriba (valores arbitrarios), acá actividadCalculada sale de
// calcularDesglosePorVial(madre, alícuota) -- el MISMO cálculo que
// TabStockViales.jsx usa en pantalla -- y hijo.actividadCalibrada ==
// preparacion.actividadMedida (un solo valor tipeado, no dos).
test("prepararHijo (servicio real, flujo 'Preparar stock hijo' de la pantalla): actividadCalculada por decaimiento real del madre, actividadCalibrada == medida", async () => {
  await loguearComo(PERSONAS.admin);
  const madreId = await altaStockMadre(datosMadreSolucion({ actividadCalibrada: 1000, volumenInicial: 100 }));
  const madreSnap = await getDoc(doc(db, "actas", madreId));
  const madre = { id: madreId, ...madreSnap.data() };

  const volumenAlicuota = 0.5;
  const ahora = new Date();
  const desglose = calcularDesglosePorVial(madre, volumenAlicuota, ahora);
  const actividadMedida = 4.9; // lo que confirma el activímetro, independiente de la calculada

  const { hijo, preparacion } = construirPayloadHijo({
    sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email, lote: `HIJO-REAL-${Date.now()}`, madreId,
    fechaCalibracion: ahora,
    actividadCalibrada: actividadMedida, // decisión 1: ES la medida
    volumenAlicuota, volumenDiluyente: 50,
    actividadCalculada: desglose.mCiCalculado,
    actividadMedida,
  });
  const { hijoId, prepId } = await prepararHijo({ hijo, preparacion });

  const hijoSnap = await getDoc(doc(db, "actas", hijoId));
  const prepSnap = await getDoc(doc(db, "actas", prepId));
  assert.ok(hijoSnap.exists());
  assert.equal(hijoSnap.data().actividadCalibrada, actividadMedida);
  // 0 días transcurridos (fechaCalibracion=ahora): actividadCalculada ==
  // (actividadCalibrada/volumenInicial)*alícuota = (1000/100)*0.5 = 5.
  assert.ok(Math.abs(prepSnap.data().actividadCalculada - 5) < 0.01);
  assert.equal(prepSnap.data().actividadMedida, actividadMedida);
});

// Bug real (29/11, encontrado en prueba manual de Etapa 3b-2a): un madre/
// hijo/cápsula sin `sedeNombre` hace que VialDetalle.jsx#guardarExtraccion
// (que copia `sedeNombre: vial.sedeNombre` tal cual) mande un
// `sedeNombre: undefined` EXPLÍCITO -- el SDK de Firestore lo rechaza
// client-side, ANTES de llegar al servidor (mismo error en el emulador
// que en producción real, no es un tema de catálogo de prueba). Este
// test reproduce el camino EXACTO de VialDetalle.jsx -- helper propio en
// vez de importar el componente (esto es un script .mjs de Node, no un
// test de React) -- y confirma que el fix (sedeNombre ahora opcional en
// los 3 constructores) lo resuelve.
function extraccionComoVialDetalle(vial, { ml, actividadCalculada, actividadMedida }) {
  // Mismo payload exacto que VialDetalle.jsx:218-227 (post-fix: spread
  // condicional de sedeNombre, nunca un undefined explícito).
  return addActaI131Extraccion({
    sedeId: vial.sedeId,
    ...(vial.sedeNombre != null ? { sedeNombre: vial.sedeNombre } : {}),
    viales: [{ vialId: vial.id, mlExtraidos: ml }],
    actividadCalculada, actividadMedida,
    usuarioNombre: PERSONAS.admin.nombre, usuarioEmail: PERSONAS.admin.email, observacion: "",
  });
}

test("BUG REAL reproducido: madre SIN sedeNombre -- la extracción de paciente rechaza con 'Unsupported field value: undefined'", async () => {
  await loguearComo(PERSONAS.admin);
  // A propósito SIN sedeNombre -- simula el estado de los 3 constructores
  // ANTES del fix (o cualquier llamador que lo omita).
  const madreId = await altaStockMadre(construirPayloadMadreSolucion({
    sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email, lote: `MADRE-SINNOMBRE-${Date.now()}`, proveedor: "IPEN",
    fechaCalibracion: new Date(), actividadCalibrada: 1000, volumenInicial: 100,
  }));
  const madreSnap = await getDoc(doc(db, "actas", madreId));
  const madre = { id: madreId, ...madreSnap.data() };
  assert.equal(madre.sedeNombre, undefined, "control: el madre de este test NO tiene sedeNombre");

  // addActaI131Extraccion (actas.js) hace batch.set() con el payload tal
  // cual -- SIN el spread condicional (ese fix vive en VialDetalle.jsx,
  // que no podemos importar acá) esto reproduce el error real pasando
  // sedeNombre crudo, como hacía el código ANTES del fix de VialDetalle.jsx.
  // async () =>, no () => -- addActaI131Extraccion (actas.js) NO es async;
  // batch.set() tira SÍNCRONO con un campo undefined explícito, antes de
  // devolver ninguna promise. assert.rejects necesita que la función que le
  // pasan DEVUELVA una promise para poder esperarla -- envuelta en una
  // arrow async, ese throw síncrono se convierte en el rechazo de la
  // arrow misma, que es lo que assert.rejects sabe inspeccionar. Sin este
  // envoltorio, el throw síncrono escapaba crudo y tiraba abajo el test en
  // vez de quedar atrapado por la aserción (hallado 29/11 corriendo
  // test:emulator completo).
  await assert.rejects(
    async () => addActaI131Extraccion({
      sedeId: madre.sedeId, sedeNombre: madre.sedeNombre, // undefined explícito -- el bug real
      viales: [{ vialId: madre.id, mlExtraidos: 1 }],
      actividadCalculada: 100, actividadMedida: 98,
      usuarioNombre: PERSONAS.admin.nombre, usuarioEmail: PERSONAS.admin.email, observacion: "",
    }),
    /invalid data|undefined/i
  );
});

test("FIX confirmado: madre CON sedeNombre (construirPayloadMadreSolucion) -- la extracción de paciente se guarda sin error", async () => {
  await loguearComo(PERSONAS.admin);
  const madreId = await altaStockMadre(datosMadreSolucion());
  const madreSnap = await getDoc(doc(db, "actas", madreId));
  const madre = { id: madreId, ...madreSnap.data() };
  assert.equal(madre.sedeNombre, "FUESMEN Central");

  // addActaI131Extraccion (actas.js) no devuelve la ref (batch.commit()
  // resuelve a undefined, mismo límite que addActaI131Vial) -- alcanza
  // con que NO rechace para confirmar el fix; el contenido exacto del
  // doc ya está cubierto por los tests de construirPayloadHijo/
  // MadreSolucion (vitest).
  await extraccionComoVialDetalle(madre, { ml: 1, actividadCalculada: 100, actividadMedida: 98 });
});

test("FIX confirmado: hijo CON sedeNombre (construirPayloadHijo) -- extracción de paciente sobre el HIJO se guarda sin error", async () => {
  await loguearComo(PERSONAS.admin);
  const madreId = await altaStockMadre(datosMadreSolucion());
  const { hijo, preparacion } = datosHijo(madreId);
  const { hijoId } = await prepararHijo({ hijo, preparacion });
  const hijoSnap = await getDoc(doc(db, "actas", hijoId));
  const hijoDoc = { id: hijoId, ...hijoSnap.data() };
  assert.equal(hijoDoc.sedeNombre, "FUESMEN Central");

  // Extracción de PACIENTE normal sobre el hijo (no la preparación) --
  // mismo flujo que "+ Nueva extracción" de VialDetalle.jsx sobre
  // cualquier vial, acá ejercitado sobre un hijo real.
  await extraccionComoVialDetalle(hijoDoc, { ml: 0.1, actividadCalculada: 10, actividadMedida: 9.8 });
});

test("usarCapsula NO está afectado por este bug -- nunca copia vial.sedeNombre (confirmado leyendo el código)", async () => {
  await loguearComo(PERSONAS.admin);
  // Cápsula SIN sedeNombre a propósito (mismo estado que antes del fix) --
  // usarCapsula no lo necesita, nunca lo lee del vial.
  const capsulaId = await altaStockMadre(construirPayloadMadreCapsula({
    sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email, lote: `CAPSULA-SINNOMBRE-${Date.now()}`, proveedor: "Lab",
    fechaCalibracion: new Date(), actividadCalibrada: 100,
  }));
  const r = await usarCapsula(capsulaId, {
    fechaAdministracion: isoHoy(0), actividadMedida: 98, unidadActividadMedida: "mci",
    sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email,
  });
  assert.equal(r.intentoNro, "1");
});

// Regla de negocio confirmada por Pablo (28/11, revisión de Etapa 3a): la
// actividad y la fecha de la ETIQUETA son las YA cargadas en el ingreso
// del madre cápsula (actividadCalibrada/fechaCalibracion) -- usarCapsula
// las lee del vial, `datos` ya NO lleva actividadEtiqueta/fechaEtiqueta.
function capsulaDePrueba(overrides = {}) {
  return construirPayloadMadreCapsula({
    sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email, lote: `CAPSULA-${Date.now()}-${Math.random()}`, proveedor: "Lab",
    fechaCalibracion: new Date(), actividadCalibrada: 100,
    ...overrides,
  });
}

test("usarCapsula (servicio real), 0 días (misma fecha que la etiqueta), intento 1 -- aceptado", async () => {
  await loguearComo(PERSONAS.admin);
  const capsulaId = await altaStockMadre(capsulaDePrueba());
  const r = await usarCapsula(capsulaId, {
    fechaAdministracion: isoHoy(0), // misma fecha que fechaCalibracion del vial
    actividadMedida: 98, unidadActividadMedida: "mci",
    sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email,
  });
  assert.equal(r.intentoNro, "1");
  const usoSnap = await getDoc(doc(db, "actas", r.id));
  assert.ok(usoSnap.exists());
  assert.equal(usoSnap.data().usoCapsulaDe, capsulaId);
  assert.equal(usoSnap.data().diasDiferencia, 0);
  assert.equal(usoSnap.data().actividadCalculada, 100); // 0 días -- sin corrección, tal cual el ingreso
  assert.equal(usoSnap.data().actividadEtiqueta, 100); // copia congelada, tomada del vial
  assert.equal(usoSnap.data().fechaEtiqueta, isoHoy(0));
});

test("usarCapsula: 1 día después de la etiqueta -- corregido por decaimiento y redondeado a 2 decimales", async () => {
  await loguearComo(PERSONAS.admin);
  const capsulaId = await altaStockMadre(capsulaDePrueba());
  const r = await usarCapsula(capsulaId, {
    fechaAdministracion: isoHoy(1), // 1 día después
    actividadMedida: 90, unidadActividadMedida: "mci",
    sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email,
  });
  const usoSnap = await getDoc(doc(db, "actas", r.id));
  assert.equal(usoSnap.data().diasDiferencia, 1);
  // actividadTeorica(100, 1) = 91.72022... -> redondeado 91.72 (mismo valor que capsulaI131.test.js).
  assert.equal(usoSnap.data().actividadCalculada, 91.72);
});

test("usarCapsula: actividadCalibrada del madre tipeada en µCi -- la etiqueta copiada en el uso queda en mCi, nunca el valor crudo", async () => {
  await loguearComo(PERSONAS.admin);
  const capsulaId = await altaStockMadre(capsulaDePrueba({ actividadCalibrada: 100000, unidadActividadCalibrada: "uci" })); // 100.000 µCi == 100 mCi
  const madreSnap = await getDoc(doc(db, "actas", capsulaId));
  assert.equal(madreSnap.data().actividadCalibrada, 100); // confirma que el madre YA quedó en mCi
  const r = await usarCapsula(capsulaId, {
    fechaAdministracion: isoHoy(0),
    actividadMedida: 98, unidadActividadMedida: "mci",
    sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email,
  });
  const usoSnap = await getDoc(doc(db, "actas", r.id));
  assert.equal(usoSnap.data().actividadEtiqueta, 100); // copiada del madre, ya en mCi
  assert.equal(usoSnap.data().actividadCalculada, 100);
});

test("usarCapsula: doble uso SIN anular el intento 1 -- rechazado (mensaje amigable)", async () => {
  await loguearComo(PERSONAS.admin);
  const capsulaId = await altaStockMadre(capsulaDePrueba());
  const datosUso = { fechaAdministracion: isoHoy(0), actividadMedida: 98, unidadActividadMedida: "mci", sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email };
  await usarCapsula(capsulaId, datosUso);
  await assert.rejects(() => usarCapsula(capsulaId, datosUso), /ya fue usada/i);
});

test("usarCapsula: anular el uso (intento 1) habilita el intento 2 -- aceptado", async () => {
  await loguearComo(PERSONAS.admin);
  const capsulaId = await altaStockMadre(capsulaDePrueba());
  const datosUso = { fechaAdministracion: isoHoy(0), actividadMedida: 98, unidadActividadMedida: "mci", sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email };
  const uso1 = await usarCapsula(capsulaId, datosUso);
  await anularActaTransaction({ id: uso1.id, sedeId: SEDE_A, tipo: "i131_extraccion" }, "Corrección de prueba", PERSONAS.admin);
  const uso2 = await usarCapsula(capsulaId, datosUso);
  assert.equal(uso2.intentoNro, "2");
});

test("usarCapsula: fecha de administración PASADA, admin + motivo -- aceptada (D16)", async () => {
  await loguearComo(PERSONAS.admin);
  // Etiqueta 5 días en el real-pasado -- lejos de D11, para ejercitar
  // sólo D16 (relativo a HOY, independiente de la etiqueta).
  const capsulaId = await altaStockMadre(capsulaDePrueba({ fechaCalibracion: new Date(Date.now() - 5 * 24 * 60 * 60 * 1000) }));
  const r = await usarCapsula(capsulaId, {
    fechaAdministracion: isoHoy(-1), actividadMedida: 98, unidadActividadMedida: "mci",
    sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email,
    esAdmin: true, motivo: "Carga demorada, paciente real de ayer",
  });
  assert.equal(r.intentoNro, "1");
  const usoSnap = await getDoc(doc(db, "actas", r.id));
  assert.equal(usoSnap.data().motivoFechaRetroactiva, "Carga demorada, paciente real de ayer");
});

test("usarCapsula: fecha de administración PASADA, SIN admin -- rechazada (D16)", async () => {
  await loguearComo(PERSONAS.admin);
  const capsulaId = await altaStockMadre(capsulaDePrueba({ fechaCalibracion: new Date(Date.now() - 5 * 24 * 60 * 60 * 1000) }));
  await assert.rejects(
    () => usarCapsula(capsulaId, {
      fechaAdministracion: isoHoy(-1), actividadMedida: 98, unidadActividadMedida: "mci",
      sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email,
      // esAdmin no se manda -- simula a un técnico (VialDetalle.jsx siempre
      // resuelve esAdmin desde la prop real del componente).
    }),
    /sólo un admin/i
  );
});

test("usarCapsula: fecha de administración +4 días en el futuro -- rechazada (D16)", async () => {
  await loguearComo(PERSONAS.admin);
  const capsulaId = await altaStockMadre(capsulaDePrueba());
  await assert.rejects(
    () => usarCapsula(capsulaId, {
      fechaAdministracion: isoHoy(4), actividadMedida: 98, unidadActividadMedida: "mci",
      sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email, esAdmin: true,
    }),
    /no puede ser más de 3 días en el futuro/i
  );
});

test("addActaI131DosisBarrido (servicio real) vinculada a extraccionId de un USO DE CÁPSULA -- aceptada (D13)", async () => {
  await loguearComo(PERSONAS.admin);
  const capsulaId = await altaStockMadre(capsulaDePrueba());
  const uso = await usarCapsula(capsulaId, {
    fechaAdministracion: isoHoy(0), actividadMedida: 98, unidadActividadMedida: "mci",
    sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email,
  });
  // No valida nada especial de "es un uso de cápsula" del lado de la regla
  // (vinculoExtraccionI131Valido sólo exige que extraccionId apunte a
  // CUALQUIER i131_extraccion existente) -- este test confirma justamente
  // eso: el mismo camino normal acepta un uso de cápsula sin fricción.
  await addActaI131DosisBarrido({
    sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email,
    pacienteFicha: fichaDePrueba(), fichaIntentoNro: "1", pacienteNombre: "Paciente Cápsula", pacienteDni: "1",
    actividadAdministrada: 98, unidadActividad: "mCi",
    extraccionId: uso.id,
  });
});

test("usarCapsula: fechaAdministracion ANTERIOR a la de la etiqueta del madre -- bloqueado por el servicio (D11), nada se escribe", async () => {
  await loguearComo(PERSONAS.admin);
  const capsulaId = await altaStockMadre(capsulaDePrueba());
  await assert.rejects(
    () => usarCapsula(capsulaId, {
      fechaAdministracion: isoHoy(-1), // 1 día ANTES de fechaCalibracion (hoy, ver capsulaDePrueba)
      actividadMedida: 98, unidadActividadMedida: "mci",
      sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email,
    }),
    /no puede ser anterior/i
  );
  // Confirma que ni el intento 1 quedó escrito.
  const usoSnap = await getDoc(doc(db, "actas", `capsula_${capsulaId}_1`));
  assert.ok(!usoSnap.exists());
});

test("anularActaTransaction (servicio real): anular un stock hijo arrastra su preparación -- aceptado", async () => {
  await loguearComo(PERSONAS.admin);
  const madreId = await altaStockMadre(datosMadreSolucion());
  const { hijo, preparacion } = datosHijo(madreId);
  const { hijoId, prepId } = await prepararHijo({ hijo, preparacion });

  await anularActaTransaction({ id: hijoId, sedeId: SEDE_A, tipo: "i131_vial", madreId }, "Corrección de prueba", PERSONAS.admin);

  const anulaHijoSnap = await getDoc(doc(db, "actas", `anula_${hijoId}`));
  const anulaPrepSnap = await getDoc(doc(db, "actas", `anula_prep_${hijoId}`));
  assert.ok(anulaHijoSnap.exists());
  assert.ok(anulaPrepSnap.exists());
  assert.equal(anulaPrepSnap.data().anulaId, prepId);
});

test("anularActaTransaction (servicio real): anular un stock madre NO arrastra a sus hijos", async () => {
  await loguearComo(PERSONAS.admin);
  const madreId = await altaStockMadre(datosMadreSolucion());
  const { hijo, preparacion } = datosHijo(madreId);
  const { hijoId, prepId } = await prepararHijo({ hijo, preparacion });

  await anularActaTransaction({ id: madreId, sedeId: SEDE_A, tipo: "i131_vial" }, "Corrección de prueba", PERSONAS.admin);

  const anulaMadreSnap = await getDoc(doc(db, "actas", `anula_${madreId}`));
  const anulaHijoSnap = await getDoc(doc(db, "actas", `anula_${hijoId}`));
  const anulaPrepSnap = await getDoc(doc(db, "actas", `anula_prep_${hijoId}`));
  assert.ok(anulaMadreSnap.exists());
  assert.ok(!anulaHijoSnap.exists(), "el hijo NO debería quedar anulado por arrastre (D10)");
  assert.ok(!anulaPrepSnap.exists(), "la preparación NO debería quedar anulada por arrastre (D10)");
  // El hijo y su preparación siguen vigentes y legibles, sin cambios.
  const hijoSnap = await getDoc(doc(db, "actas", hijoId));
  const prepSnap = await getDoc(doc(db, "actas", prepId));
  assert.ok(hijoSnap.exists());
  assert.ok(prepSnap.exists());
});

test("anularActaTransaction (servicio real): anular una preparación SUELTA -- rechazado con error claro, sin llegar a Firestore", async () => {
  await loguearComo(PERSONAS.admin);
  const madreId = await altaStockMadre(datosMadreSolucion());
  const { hijo, preparacion } = datosHijo(madreId);
  const { hijoId, prepId } = await prepararHijo({ hijo, preparacion });

  await assert.rejects(
    () => anularActaTransaction({ id: prepId, sedeId: SEDE_A, tipo: "i131_extraccion", hijoId }, "Intento inválido", PERSONAS.admin),
    /no se puede anular la preparación/i
  );
  // Confirma que ni siquiera se intentó escribir nada: el hijo sigue sin
  // ninguna anulación propia.
  const anulaHijoSnap = await getDoc(doc(db, "actas", `anula_${hijoId}`));
  assert.ok(!anulaHijoSnap.exists());
});

// Punto 4 (revisión Pablo, 28/11): mismos servicios, pero con un usuario
// NO admin -- PERSONAS.tecnicoA (fixtures.mjs), con accesoTerapiaI131
// otorgado TEMPORALMENTE (mismo mecanismo que ya usa reglas.test.mjs,
// "control positivo: técnico CON accesoTerapiaI131 SÍ puede crear y leer
// un vial de su sede"). tecnicoA es de SEDE_A -- no necesita
// setSedeAuditando (eso sólo hace falta para ADMIN leyendo otra sede; un
// técnico lee/escribe su PROPIA sede siempre).
test("altaStockMadre/prepararHijo/usarCapsula (servicio real) -- con TÉCNICO (no admin) con accesoTerapiaI131", async () => {
  await loguearComo(PERSONAS.admin);
  await setDoc(doc(db, "roles", PERSONAS.tecnicoA.email), { accesoTerapiaI131: true }, { merge: true });

  await loguearComo(PERSONAS.tecnicoA);
  const madreId = await altaStockMadre(datosMadreSolucion({ usuarioEmail: PERSONAS.tecnicoA.email }));
  const madreSnap = await getDoc(doc(db, "actas", madreId));
  assert.ok(madreSnap.exists(), "altaStockMadre con técnico -- aceptado");

  const { hijo, preparacion } = datosHijo(madreId, { usuarioEmail: PERSONAS.tecnicoA.email });
  preparacion.usuarioEmail = PERSONAS.tecnicoA.email;
  const { hijoId } = await prepararHijo({ hijo, preparacion });
  const hijoSnap = await getDoc(doc(db, "actas", hijoId));
  assert.ok(hijoSnap.exists(), "prepararHijo con técnico -- aceptado");

  const capsulaId = await altaStockMadre(capsulaDePrueba({ usuarioEmail: PERSONAS.tecnicoA.email }));
  const r = await usarCapsula(capsulaId, {
    fechaAdministracion: isoHoy(0), actividadMedida: 98, unidadActividadMedida: "mci",
    sedeId: SEDE_A, usuarioEmail: PERSONAS.tecnicoA.email,
  });
  assert.equal(r.intentoNro, "1", "usarCapsula intento 1 con técnico -- aceptado");

  await loguearComo(PERSONAS.admin);
  await setDoc(doc(db, "roles", PERSONAS.tecnicoA.email), { accesoTerapiaI131: false }, { merge: true });
});

// anularActaTransaction exige isAdmin() explícito (firestore.rules,
// actaValida: "d.tipo == 'anulacion' ? isAdmin() : ..." -- admin-only,
// MISMO patrón que el resto del sistema, ver "técnico sin rol NO puede
// anular un lote de MIBG" en reglas.test.mjs). Pablo pidió probar esto
// con técnico -- lo pruebo tal cual, documentando el resultado real en
// vez de forzarlo con admin: se espera (y se confirma) que RECHACE,
// porque anular SIEMPRE fue admin-only, no es un bug de esta etapa.
test("anularActaTransaction de un hijo -- con TÉCNICO (no admin): rechazado (anulación es admin-only, mismo patrón que todo el sistema)", async () => {
  await loguearComo(PERSONAS.admin);
  await setDoc(doc(db, "roles", PERSONAS.tecnicoA.email), { accesoTerapiaI131: true }, { merge: true });
  const madreId = await altaStockMadre(datosMadreSolucion());
  const { hijo, preparacion } = datosHijo(madreId);
  const { hijoId } = await prepararHijo({ hijo, preparacion });

  await loguearComo(PERSONAS.tecnicoA);
  // anularActaTransaction pasa por conMensajeDeContingencia -- un
  // permission-denied real llega acá como el mensaje AMIGABLE (sin
  // .code), mismo criterio que administrarMibgTransaction/sedeAuditando
  // desalineada en transacciones.test.mjs -- se verifica el MENSAJE, no
  // el código crudo.
  await assert.rejects(
    () => anularActaTransaction({ id: hijoId, sedeId: SEDE_A, tipo: "i131_vial", madreId }, "Intento con técnico", PERSONAS.tecnicoA),
    /no tiene permiso/i
  );

  await loguearComo(PERSONAS.admin);
  await setDoc(doc(db, "roles", PERSONAS.tecnicoA.email), { accesoTerapiaI131: false }, { merge: true });
});

// Etapa B2 (29/11, Pablo aprobó tocar firestore.rules en la ronda
// anterior -- existsAfter/getAfter en extraccionI131Valida -- y ahora
// aprueba el SERVICIO atómico en sí): crearDosisConUsoCapsula ejercitado
// con el código real contra las reglas reales.
function datosDosisBarridoBase(overrides = {}) {
  return {
    sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email,
    pacienteFicha: fichaDePrueba(), fichaIntentoNro: "1", pacienteNombre: "Paciente B2", pacienteDni: "1",
    actividadAdministrada: 98, unidadActividad: "mCi",
    ...overrides,
  };
}

test("crearDosisConUsoCapsula (servicio real) -- ACEPTADO con TÉCNICO con accesoTerapiaI131, dosisActaId guardado en el uso", async () => {
  await loguearComo(PERSONAS.admin);
  await setDoc(doc(db, "roles", PERSONAS.tecnicoA.email), { accesoTerapiaI131: true }, { merge: true });

  // Cápsula creada por el propio técnico -- actaValida exige
  // d.usuarioEmail == request.auth.token.email (mismo hallazgo real de
  // la ronda anterior, B1).
  await loguearComo(PERSONAS.tecnicoA);
  try {
    const capsulaId = await altaStockMadre(capsulaDePrueba({ usuarioEmail: PERSONAS.tecnicoA.email }));
    const r = await crearDosisConUsoCapsula({
      tipoDosis: "i131_dosis_barrido",
      datosDosis: datosDosisBarridoBase({ usuarioEmail: PERSONAS.tecnicoA.email }),
      capsula: { id: capsulaId, actividadCalibrada: 100, fechaCalibracion: new Date() },
      intentoNro: 1, fechaParaOficial: isoHoy(0),
    });
    const dosisSnap = await getDoc(doc(db, "actas", r.dosisId));
    const usoSnap = await getDoc(doc(db, "actas", r.usoId));
    assert.ok(dosisSnap.exists());
    assert.ok(usoSnap.exists());
    assert.equal(usoSnap.data().usoCapsulaDe, capsulaId);
    assert.equal(usoSnap.data().dosisActaId, r.dosisId);
    assert.equal(dosisSnap.data().extraccionId, r.usoId);
    assert.equal(usoSnap.data().actividadMedida, 98); // == actividadAdministrada, sin "medido" aparte (decisión de Pablo)
  } finally {
    await loguearComo(PERSONAS.admin);
    await setDoc(doc(db, "roles", PERSONAS.tecnicoA.email), { accesoTerapiaI131: false }, { merge: true });
  }
});

test("crearDosisConUsoCapsula (servicio real) -- ACEPTADO con ADMIN (con sedeAuditando)", async () => {
  await loguearComo(PERSONAS.admin);
  await setSedeAuditando(PERSONAS.admin.email, SEDE_A);
  const capsulaId = await altaStockMadre(capsulaDePrueba());
  const r = await crearDosisConUsoCapsula({
    tipoDosis: "i131_ablativa",
    datosDosis: { ...datosDosisBarridoBase(), lote: "B2-ADMIN-LOTE", indicacion: "Ca. de tiroides" },
    capsula: { id: capsulaId, actividadCalibrada: 100, fechaCalibracion: new Date() },
    intentoNro: 1, fechaParaOficial: isoHoy(0),
  });
  const dosisSnap = await getDoc(doc(db, "actas", r.dosisId));
  assert.ok(dosisSnap.exists());
  assert.equal(dosisSnap.data().tipo, "i131_ablativa");
});

test("crearDosisConUsoCapsula: intento 2 tras anular DOSIS y USO del intento 1 (en ese orden) -- ACEPTADO", async () => {
  await loguearComo(PERSONAS.admin);
  await setSedeAuditando(PERSONAS.admin.email, SEDE_A);
  const capsulaId = await altaStockMadre(capsulaDePrueba());
  const uno = await crearDosisConUsoCapsula({
    tipoDosis: "i131_dosis_barrido", datosDosis: datosDosisBarridoBase(),
    capsula: { id: capsulaId, actividadCalibrada: 100, fechaCalibracion: new Date() },
    intentoNro: 1, fechaParaOficial: isoHoy(0),
  });
  // Orden escalonado pedido por Pablo: primero la DOSIS, después el USO
  // (sin cascada -- 2 anulaciones independientes, Etapa B4 agrega el
  // bloqueo D17, no una cascada).
  await anularActaTransaction({ id: uno.dosisId, sedeId: SEDE_A, tipo: "i131_dosis_barrido" }, "Corrección de prueba", PERSONAS.admin);
  await anularActaTransaction({ id: uno.usoId, sedeId: SEDE_A, tipo: "i131_extraccion" }, "Corrección de prueba", PERSONAS.admin);

  const dos = await crearDosisConUsoCapsula({
    tipoDosis: "i131_dosis_barrido", datosDosis: datosDosisBarridoBase(),
    capsula: { id: capsulaId, actividadCalibrada: 100, fechaCalibracion: new Date() },
    intentoNro: 2, fechaParaOficial: isoHoy(0),
  });
  const usoSnap = await getDoc(doc(db, "actas", dos.usoId));
  assert.ok(usoSnap.exists());
  assert.equal(usoSnap.data().intentoNro, "2");
});

test("crearDosisConUsoCapsula: choque de 2 técnicos a la MISMA cápsula -- el segundo RECHAZADO, no queda ni dosis ni ficha", async () => {
  await loguearComo(PERSONAS.admin);
  await setSedeAuditando(PERSONAS.admin.email, SEDE_A);
  const capsulaId = await altaStockMadre(capsulaDePrueba());

  // "Técnico 1" -- gana la carrera.
  const uno = await crearDosisConUsoCapsula({
    tipoDosis: "i131_dosis_barrido", datosDosis: datosDosisBarridoBase(),
    capsula: { id: capsulaId, actividadCalibrada: 100, fechaCalibracion: new Date() },
    intentoNro: 1, fechaParaOficial: isoHoy(0),
  });
  assert.ok((await getDoc(doc(db, "actas", uno.dosisId))).exists());

  // "Técnico 2" -- calculó el mismo n=1 (no vio todavía el write del
  // técnico 1) -- el batch entero se cae, create-only sobre
  // capsula_<id>_1.
  const datosDos = datosDosisBarridoBase();
  await assert.rejects(
    () => crearDosisConUsoCapsula({
      tipoDosis: "i131_dosis_barrido", datosDosis: datosDos,
      capsula: { id: capsulaId, actividadCalibrada: 100, fechaCalibracion: new Date() },
      intentoNro: 1, fechaParaOficial: isoHoy(0),
    }),
    /permission|denied/i
  );
  // Ningún rastro del intento 2 -- ni ficha (mismo pacienteFicha, nunca
  // llegó a existir el marcador).
  const fichaSnap = await getDoc(doc(db, "fichasUsadas", `${SEDE_A}_${datosDos.pacienteFicha}_1`));
  assert.ok(!fichaSnap.exists());
});

test("crearDosisConUsoCapsula: fecha futura -- RECHAZADA por el servicio, mensaje claro, nada se escribe", async () => {
  await loguearComo(PERSONAS.admin);
  await setSedeAuditando(PERSONAS.admin.email, SEDE_A);
  const capsulaId = await altaStockMadre(capsulaDePrueba());
  const datos = datosDosisBarridoBase();
  await assert.rejects(
    () => crearDosisConUsoCapsula({
      tipoDosis: "i131_dosis_barrido", datosDosis: datos,
      capsula: { id: capsulaId, actividadCalibrada: 100, fechaCalibracion: new Date() },
      intentoNro: 1, fechaParaOficial: isoHoy(1), // mañana
    }),
    /no puede ser futura/i
  );
  const usoSnap = await getDoc(doc(db, "actas", `capsula_${capsulaId}_1`));
  assert.ok(!usoSnap.exists());
});

test("crearDosisConUsoCapsula: fecha ANTERIOR a la etiqueta (D11) -- RECHAZADA, nada se escribe", async () => {
  await loguearComo(PERSONAS.admin);
  await setSedeAuditando(PERSONAS.admin.email, SEDE_A);
  // Etiqueta HOY -- fechaParaOficial de ayer es anterior a la etiqueta.
  const capsulaId = await altaStockMadre(capsulaDePrueba({ fechaCalibracion: new Date() }));
  await assert.rejects(
    () => crearDosisConUsoCapsula({
      tipoDosis: "i131_dosis_barrido", datosDosis: datosDosisBarridoBase(),
      capsula: { id: capsulaId, actividadCalibrada: 100, fechaCalibracion: new Date() },
      intentoNro: 1, fechaParaOficial: isoHoy(-1),
    }),
    /no puede ser anterior/i
  );
  const usoSnap = await getDoc(doc(db, "actas", `capsula_${capsulaId}_1`));
  assert.ok(!usoSnap.exists());
});

test("crearDosisConUsoCapsula: intentoNro fuera de rango (los 5 agotados) -- RECHAZADO por el servicio mismo, sin llegar a Firestore", async () => {
  await loguearComo(PERSONAS.admin);
  const capsulaId = await altaStockMadre(capsulaDePrueba());
  await assert.rejects(
    () => crearDosisConUsoCapsula({
      tipoDosis: "i131_dosis_barrido", datosDosis: datosDosisBarridoBase(),
      capsula: { id: capsulaId, actividadCalibrada: 100, fechaCalibracion: new Date() },
      intentoNro: 6, fechaParaOficial: isoHoy(0),
    }),
    /demasiadas correcciones/i
  );
});

// siguienteIntentoCapsula (capsulaI131.js) ejercitado contra datos reales
// del emulador -- confirma que la función pura (ya probada en vitest con
// fixtures a mano) da el mismo resultado que el servicio real espera.
test("siguienteIntentoCapsula (función pura) contra datos reales: n=1 libre, n=2 tras anular el intento 1", async () => {
  await loguearComo(PERSONAS.admin);
  await setSedeAuditando(PERSONAS.admin.email, SEDE_A);
  const capsulaId = await altaStockMadre(capsulaDePrueba());
  assert.equal(siguienteIntentoCapsula(capsulaId, [], new Map()), 1);

  const uno = await crearDosisConUsoCapsula({
    tipoDosis: "i131_dosis_barrido", datosDosis: datosDosisBarridoBase(),
    capsula: { id: capsulaId, actividadCalibrada: 100, fechaCalibracion: new Date() },
    intentoNro: 1, fechaParaOficial: isoHoy(0),
  });
  const usoSnap = await getDoc(doc(db, "actas", uno.usoId));
  const extraccionesLocal = [{ id: uno.usoId, ...usoSnap.data() }];
  assert.equal(siguienteIntentoCapsula(capsulaId, extraccionesLocal, new Map()), null); // activo, sin anular

  await anularActaTransaction({ id: uno.usoId, sedeId: SEDE_A, tipo: "i131_extraccion" }, "Corrección de prueba", PERSONAS.admin);
  const anulacionesLocal = new Map([[uno.usoId, {}]]);
  assert.equal(siguienteIntentoCapsula(capsulaId, extraccionesLocal, anulacionesLocal), 2);
});
