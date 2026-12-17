// Área C: las reglas nuevas rechazan lo que deben (probado con escrituras
// directas al SDK cliente, simulando a alguien saltándose la UI/consola del
// navegador -- exactamente el escenario que la regla tiene que cubrir, no la
// app). Incluye controles positivos para confirmar que la regla no es más
// restrictiva de lo debido.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { collection, collectionGroup, addDoc, doc, getDoc, getDocs, query, where, orderBy, limit, setDoc, updateDoc, deleteDoc, serverTimestamp, writeBatch } from "firebase/firestore";
import {
  PERSONAS, SEDE_A, SEDE_B, FARM_ID, db, loguearComo, prepararFixturesGlobales, loteDePrueba, fichaDePrueba, cerrarConexiones,
  crearLoteDirecto, borrarLote,
} from "./fixtures.mjs";
import { addActaI131Vial, addActaI131Extraccion, anularActaTransaction, resolverFichaIntento, addActaPaciente, addActaI131Captacion, datosFichaUsada, addActaElucion } from "../../src/services/firestore/actas.js";
import { administrarLutecioTransaction, administrarMibgTransaction } from "../../src/services/firestore/mibgLotes.js";
import { setSedeAuditando, setRol } from "../../src/services/auth.js";
import { LIMITE_FICHAS_USADAS } from "../../src/services/firestore/fichasDescartadas.js";

before(async () => { await prepararFixturesGlobales(); });
after(cerrarConexiones);

async function assertPermissionDenied(fn) {
  try {
    await fn();
    assert.fail("se esperaba que la escritura fuera rechazada por las reglas");
  } catch (e) {
    assert.equal(e.code, "permission-denied", `código inesperado: ${e.code} (${e.message})`);
  }
}

function movimientoBase(overrides = {}) {
  return {
    fecha: serverTimestamp(), sedeId: SEDE_A, farmId: FARM_ID, cantidad: 1, lote: loteDePrueba(),
    sedeNombre: "FUESMEN Central", farmNombre: "MIBI (Sestamibi)",
    usuarioEmail: PERSONAS.tecnicoA.email, usuarioNombre: PERSONAS.tecnicoA.nombre,
    ...overrides,
  };
}

test("técnico NO puede crear un movimiento tipo ingreso directo", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "movimientos"), movimientoBase({ tipo: "ingreso", loteId: "x" }))
  );
});

test("técnico NO puede crear un movimiento tipo anulacion directo", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "movimientos"), movimientoBase({ tipo: "anulacion", anulaId: "x" }))
  );
});

test("técnico NO puede crear un egreso con sedeId de otra sede", async () => {
  await loguearComo(PERSONAS.tecnicoA); // sede central
  await assertPermissionDenied(() =>
    addDoc(collection(db, "movimientos"), movimientoBase({ tipo: "egreso", sedeId: SEDE_B, loteId: "x" }))
  );
});

test("movimiento con cantidad 0 es rechazado", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "movimientos"), movimientoBase({ tipo: "egreso", cantidad: 0, loteId: "x" }))
  );
});

test("movimiento con cantidad negativa es rechazado", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "movimientos"), movimientoBase({ tipo: "egreso", cantidad: -1, loteId: "x" }))
  );
});

// Egreso: cantidad fija = 1 para los motivos de marcación (ver
// movimientoValido/esMotivoDescarte en firestore.rules) -- el descarte
// (Vencimiento/Derrame) conserva cantidad libre. Escrituras directas al SDK
// cliente (saltando ModalEgreso.jsx, que desde esta misma tanda ya fuerza
// cantidad = 1 del lado del cliente para esos motivos) -- exactamente el
// escenario que esta regla tiene que cubrir.
test("egreso motivo de marcación (Estudio) con cantidad 1 -- permitido", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await addDoc(collection(db, "movimientos"), movimientoBase({ tipo: "egreso", motivo: "Estudio", cantidad: 1, loteId: "x" }));
});

test("egreso motivo de marcación (Estudio) con cantidad 2 -- rechazado", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "movimientos"), movimientoBase({ tipo: "egreso", motivo: "Estudio", cantidad: 2, loteId: "x" }))
  );
});

test("egreso motivo de marcación (Otro) con cantidad 2 -- rechazado", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "movimientos"), movimientoBase({ tipo: "egreso", motivo: "Otro", cantidad: 2, loteId: "x" }))
  );
});

test("egreso SIN motivo (bypass directo) con cantidad 2 -- rechazado (ausente no es descarte)", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "movimientos"), movimientoBase({ tipo: "egreso", cantidad: 2, loteId: "x" }))
  );
});

test("egreso SIN motivo (bypass directo) con cantidad 1 -- permitido (sin cambios de comportamiento previo)", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await addDoc(collection(db, "movimientos"), movimientoBase({ tipo: "egreso", cantidad: 1, loteId: "x" }));
});

test("egreso motivo de descarte (Vencimiento) con cantidad 3 -- permitido", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await addDoc(collection(db, "movimientos"), movimientoBase({ tipo: "egreso", motivo: "Vencimiento", cantidad: 3, loteId: "x" }));
});

test("egreso motivo de descarte (Derrame / accidente) con cantidad 5 -- permitido", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await addDoc(collection(db, "movimientos"), movimientoBase({ tipo: "egreso", motivo: "Derrame / accidente", cantidad: 5, loteId: "x" }));
});

// Controles: la cláusula nueva sólo mira tipo == 'egreso' -- ingreso,
// transferencia y anulación no deberían verse afectados por nada de esto,
// sin importar la cantidad (creados por admin, que sí puede esos tipos).
test("ingreso con cantidad 10 -- permitido (sin motivo, tipo distinto de egreso)", async () => {
  await loguearComo(PERSONAS.admin);
  await addDoc(collection(db, "movimientos"), movimientoBase({
    tipo: "ingreso", cantidad: 10, loteId: "x",
    usuarioEmail: PERSONAS.admin.email, usuarioNombre: PERSONAS.admin.nombre,
  }));
});

test("transferencia_salida con cantidad 7 -- permitido (tipo distinto de egreso)", async () => {
  await loguearComo(PERSONAS.admin);
  await addDoc(collection(db, "movimientos"), movimientoBase({
    tipo: "transferencia_salida", cantidad: 7, grupoId: "g1", sedeRelacionada: "italiano",
    usuarioEmail: PERSONAS.admin.email, usuarioNombre: PERSONAS.admin.nombre,
  }));
});

test("acta con mciAdministrados 0 es rechazada", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), {
      tipo: "paciente", fecha: serverTimestamp(), sedeId: SEDE_A,
      usuarioEmail: PERSONAS.tecnicoA.email, mciAdministrados: 0,
      pacienteNombre: "Test", pacienteDni: "1", estudio: "Test",
    })
  );
});

test("acta de paciente sin N° de ficha es rechazada", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), {
      tipo: "paciente", fecha: serverTimestamp(), sedeId: SEDE_A, farmId: FARM_ID, lote: loteDePrueba(),
      usuarioEmail: PERSONAS.tecnicoA.email, mciAdministrados: 10,
      pacienteNombre: "Test", pacienteDni: "1", estudio: "Test",
    })
  );
});

test("acta de paciente con N° de ficha vacío es rechazada", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), {
      tipo: "paciente", fecha: serverTimestamp(), sedeId: SEDE_A, farmId: FARM_ID, lote: loteDePrueba(),
      usuarioEmail: PERSONAS.tecnicoA.email, mciAdministrados: 10, pacienteFicha: "",
      pacienteNombre: "Test", pacienteDni: "1", estudio: "Test",
    })
  );
});

test("control positivo: técnico SÍ puede crear un acta de paciente con N° de ficha", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  const ref = await addDoc(collection(db, "actas"), {
    tipo: "paciente", fecha: serverTimestamp(), sedeId: SEDE_A, farmId: FARM_ID, lote: loteDePrueba(),
    usuarioEmail: PERSONAS.tecnicoA.email, mciAdministrados: 10, pacienteFicha: fichaDePrueba(), fichaIntentoNro: "1", isotopoId: "tc99m",
    pacienteNombre: "Test", pacienteDni: "1", estudio: "Test",
    sitioInyeccion: "DMD",
  });
  const snap = await getDoc(ref);
  assert.ok(snap.exists());
});

test("acta de paciente sin isotopoId es rechazada (siempre presente en actas nuevas)", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), {
      tipo: "paciente", fecha: serverTimestamp(), sedeId: SEDE_A, farmId: FARM_ID, lote: loteDePrueba(),
      usuarioEmail: PERSONAS.tecnicoA.email, mciAdministrados: 10, pacienteFicha: "4521",
      pacienteNombre: "Test", pacienteDni: "1", estudio: "Test",
    })
  );
});

// Excepción sinRadiofarmaco (Tc-99m puro, sin marcar ningún radiofármaco --
// centellograma de tiroides, glóbulos rojos marcados): cerrada. Sólo vale el
// flag en true con farmId/farmNombre/lote AUSENTES, sólo para Tc-99m.
function actaPacienteBase(overrides = {}) {
  return {
    tipo: "paciente", fecha: serverTimestamp(), sedeId: SEDE_A,
    usuarioEmail: PERSONAS.tecnicoA.email, mciAdministrados: 10, pacienteFicha: fichaDePrueba(), fichaIntentoNro: "1", isotopoId: "tc99m",
    pacienteNombre: "Test", pacienteDni: "1", estudio: "Test",
    sitioInyeccion: "DMD",
    ...overrides,
  };
}

test("control positivo: acta de paciente Tc-99m con sinRadiofarmaco=true y SIN farmId/lote es aceptada", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  const ref = await addDoc(collection(db, "actas"), actaPacienteBase({ sinRadiofarmaco: true }));
  const snap = await getDoc(ref);
  assert.ok(snap.exists());
  assert.equal(snap.data().sinRadiofarmaco, true);
  assert.equal(snap.data().farmId, undefined);
  assert.equal(snap.data().lote, undefined);
});

test("sinRadiofarmaco=true junto con farmId es rechazada (el flag y un radiofármaco se contradicen)", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), actaPacienteBase({ sinRadiofarmaco: true, farmId: FARM_ID }))
  );
});

test("sinRadiofarmaco=true junto con lote es rechazada", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), actaPacienteBase({ sinRadiofarmaco: true, lote: loteDePrueba() }))
  );
});

test("sinRadiofarmaco=false sin farmId/lote es rechazada (sólo vale el flag en true)", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), actaPacienteBase({ sinRadiofarmaco: false }))
  );
});

test("sinRadiofarmaco con un valor que no es booleano true es rechazada", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), actaPacienteBase({ sinRadiofarmaco: "true" }))
  );
});

test("acta de paciente Tc-99m sin flag y sin farmId/lote sigue rechazada (regresión: no puede pasar por un olvido)", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), actaPacienteBase())
  );
});

test("acta de paciente Tc-99m con farmId pero sin lote sigue rechazada (regresión)", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), actaPacienteBase({ farmId: FARM_ID }))
  );
});

test("acta de paciente Tc-99m con lote pero sin farmId sigue rechazada (regresión)", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), actaPacienteBase({ lote: loteDePrueba() }))
  );
});

test("sinRadiofarmaco no aplica a Lutecio-177 (sigue exigiendo su lote y médico responsable)", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), actaPacienteBase({ isotopoId: "lu177", medicoResponsable: "Dr. Test", sinRadiofarmaco: true }))
  );
});

test("sinRadiofarmaco no aplica a Marcación (Libro 1): sigue exigiendo farmId, lote y mciMarcacion", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), {
      tipo: "marcacion", fecha: serverTimestamp(), sedeId: SEDE_A,
      usuarioEmail: PERSONAS.tecnicoA.email, mciMarcacion: 10, sinRadiofarmaco: true,
    })
  );
});

// Bloqueo real egreso<->marcación (ver egresoValidoParaMarcar/
// intentoHabilitado en firestore.rules): bug real encontrado por Pablo --
// con 2 egresos + 2 marcaciones reales del mismo lote (stock a 0), se pudo
// crear una TERCERA marcación sin ningún egreso real que la respalde. "1
// egreso = 1 marcación": el id determinístico marcacion_${movId}_${n} hace
// que la propia acta sea el marcador de consumo (mismo patrón exacto que
// MIBG/Lutecio-177) -- anularActaTransaction no necesitó ningún cambio para
// liberarlo: ya crea anula_${acta.id} sin importar la forma del id.
async function crearEgresoDePrueba(lote, overrides = {}) {
  const ref = await addDoc(collection(db, "movimientos"), movimientoBase({ tipo: "egreso", loteId: "x", lote, ...overrides }));
  return ref.id;
}
function marcacionConEgresoBase(egresoMovimientoId, lote, overrides = {}) {
  return {
    tipo: "marcacion", fecha: serverTimestamp(), sedeId: SEDE_A, farmId: FARM_ID, lote, mciMarcacion: 10,
    egresoMovimientoId, intentoNro: "1",
    usuarioEmail: PERSONAS.tecnicoA.email, usuarioNombre: PERSONAS.tecnicoA.nombre,
    ...overrides,
  };
}
function marcacionRef(movId, n) {
  return doc(collection(db, "actas"), `marcacion_${movId}_${n}`);
}

test("control positivo: técnico SÍ puede crear una marcación con un egreso real (mismo farmId/lote/sede) que la respalda", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  const lote = loteDePrueba();
  const movId = await crearEgresoDePrueba(lote);
  await setDoc(marcacionRef(movId, 1), marcacionConEgresoBase(movId, lote));
  const snap = await getDoc(marcacionRef(movId, 1));
  assert.ok(snap.exists());
  assert.equal(snap.data().egresoMovimientoId, movId);
});

test("marcación con egresoMovimientoId de un movimiento inexistente es rechazada", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  const lote = loteDePrueba();
  await assertPermissionDenied(() =>
    setDoc(marcacionRef("no-existe", 1), marcacionConEgresoBase("no-existe", lote))
  );
});

test("marcación con egresoMovimientoId de un movimiento de OTRO farmId es rechazada", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  const lote = loteDePrueba();
  const movId = await crearEgresoDePrueba(lote, { farmId: "otro-farm-inexistente" });
  await assertPermissionDenied(() =>
    setDoc(marcacionRef(movId, 1), marcacionConEgresoBase(movId, lote))
  );
});

test("marcación con egresoMovimientoId de un movimiento de OTRO lote (texto distinto) es rechazada", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  const loteEgreso = loteDePrueba();
  const loteMarcacion = loteDePrueba();
  const movId = await crearEgresoDePrueba(loteEgreso);
  await assertPermissionDenied(() =>
    setDoc(marcacionRef(movId, 1), marcacionConEgresoBase(movId, loteMarcacion))
  );
});

test("marcación con egresoMovimientoId de un movimiento de OTRA sede es rechazada", async () => {
  // El egreso lo crea tecnicoB (su propia sede es SEDE_B -- tecnicoA no
  // puede escribir un movimiento con sedeId ajeno, ver movimientoValido()).
  await loguearComo(PERSONAS.tecnicoB);
  const lote = loteDePrueba();
  const movId = await crearEgresoDePrueba(lote, {
    sedeId: SEDE_B, sedeNombre: "C. Gamma Hospital Italiano",
    usuarioEmail: PERSONAS.tecnicoB.email, usuarioNombre: PERSONAS.tecnicoB.nombre,
  });
  // La marcación la intenta tecnicoA, en SU sede (SEDE_A) -- el egreso
  // referenciado es de otra sede, tiene que rechazar.
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() =>
    setDoc(marcacionRef(movId, 1), marcacionConEgresoBase(movId, lote))
  );
});

test("marcación con egresoMovimientoId de un movimiento que NO es egreso (ingreso) es rechazada", async () => {
  await loguearComo(PERSONAS.admin); // ingreso directo exige isAdmin() en movimientoValido()
  const lote = loteDePrueba();
  const movId = await crearEgresoDePrueba(lote, { tipo: "ingreso", usuarioEmail: PERSONAS.admin.email, usuarioNombre: PERSONAS.admin.nombre, proveedorNombre: "Test" });
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() =>
    setDoc(marcacionRef(movId, 1), marcacionConEgresoBase(movId, lote))
  );
});

test("marcación con egresoMovimientoId de un movimiento ya ANULADO es rechazada", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  const lote = loteDePrueba();
  const movId = await crearEgresoDePrueba(lote);
  await loguearComo(PERSONAS.admin); // anular un movimiento exige isAdmin()
  // Mismo shape exacto que anularMovimientoTransaction (movimientos.js) --
  // movimientoValido() exige cantidad/farmId/lote en CUALQUIER tipo,
  // incluida 'anulacion'.
  await setDoc(doc(db, "movimientos", `anula_${movId}`), {
    tipo: "anulacion", anulaId: movId, sedeId: SEDE_A, farmId: FARM_ID, lote, cantidad: 1,
    fecha: serverTimestamp(), usuarioEmail: PERSONAS.admin.email, usuarioNombre: PERSONAS.admin.nombre,
  });
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() =>
    setDoc(marcacionRef(movId, 1), marcacionConEgresoBase(movId, lote))
  );
});

test("mismo egreso, dos marcaciones activas: la segunda (intento 2, sin anular la 1) es rechazada -- 1 egreso = 1 marcación", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  const lote = loteDePrueba();
  const movId = await crearEgresoDePrueba(lote);
  await setDoc(marcacionRef(movId, 1), marcacionConEgresoBase(movId, lote));
  await assertPermissionDenied(() =>
    setDoc(marcacionRef(movId, 2), marcacionConEgresoBase(movId, lote, { intentoNro: "2" }))
  );
});

test("control positivo: tras anular la marcación activa, el mismo egreso vuelve a estar disponible (intento 2)", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  const lote = loteDePrueba();
  const movId = await crearEgresoDePrueba(lote);
  await setDoc(marcacionRef(movId, 1), marcacionConEgresoBase(movId, lote));

  await loguearComo(PERSONAS.admin);
  await setDoc(doc(db, "actas", `anula_marcacion_${movId}_1`), {
    tipo: "anulacion", anulaId: `marcacion_${movId}_1`, sedeId: SEDE_A, fecha: serverTimestamp(),
    motivo: "Test", usuarioEmail: PERSONAS.admin.email, usuarioNombre: PERSONAS.admin.nombre,
  });

  await loguearComo(PERSONAS.tecnicoA);
  await setDoc(marcacionRef(movId, 2), marcacionConEgresoBase(movId, lote, { intentoNro: "2" }));
  const snap = await getDoc(marcacionRef(movId, 2));
  assert.ok(snap.exists());
});

test("marcación con actaId que no sigue el patrón marcacion_<id>_<n> es rechazada, aunque el egreso sea válido", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  const lote = loteDePrueba();
  const movId = await crearEgresoDePrueba(lote);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), marcacionConEgresoBase(movId, lote))
  );
});

test("marcación con intentoNro fuera de 1..5 es rechazada", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  const lote = loteDePrueba();
  const movId = await crearEgresoDePrueba(lote);
  await assertPermissionDenied(() =>
    setDoc(doc(db, "actas", `marcacion_${movId}_6`), marcacionConEgresoBase(movId, lote, { intentoNro: "6" }))
  );
});

test("marcación SIN egresoMovimientoId y SIN confirmoSinEgreso es rechazada -- el bug real (nunca ninguno de los dos)", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), {
      tipo: "marcacion", fecha: serverTimestamp(), sedeId: SEDE_A, farmId: FARM_ID, lote: loteDePrueba(), mciMarcacion: 10,
      usuarioEmail: PERSONAS.tecnicoA.email, usuarioNombre: PERSONAS.tecnicoA.nombre,
    })
  );
});

test("control positivo: marcación con confirmoSinEgreso=true (sin egresoMovimientoId) es aceptada -- 'Ver todo el stock'", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  const ref = await addDoc(collection(db, "actas"), {
    tipo: "marcacion", fecha: serverTimestamp(), sedeId: SEDE_A, farmId: FARM_ID, lote: loteDePrueba(), mciMarcacion: 10,
    confirmoSinEgreso: true, usuarioEmail: PERSONAS.tecnicoA.email, usuarioNombre: PERSONAS.tecnicoA.nombre,
  });
  const snap = await getDoc(ref);
  assert.ok(snap.exists());
});

test("marcación con confirmoSinEgreso=false (sin egresoMovimientoId) es rechazada -- sólo vale el flag en true", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), {
      tipo: "marcacion", fecha: serverTimestamp(), sedeId: SEDE_A, farmId: FARM_ID, lote: loteDePrueba(), mciMarcacion: 10,
      confirmoSinEgreso: false, usuarioEmail: PERSONAS.tecnicoA.email, usuarioNombre: PERSONAS.tecnicoA.nombre,
    })
  );
});

test("marcación con egresoMovimientoId Y confirmoSinEgreso=true a la vez es rechazada -- se contradicen, XOR estricto", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  const lote = loteDePrueba();
  const movId = await crearEgresoDePrueba(lote);
  await assertPermissionDenied(() =>
    setDoc(marcacionRef(movId, 1), { ...marcacionConEgresoBase(movId, lote), confirmoSinEgreso: true })
  );
});

test("acta de paciente Lutecio-177 sin médico responsable es rechazada", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), {
      tipo: "paciente", fecha: serverTimestamp(), sedeId: SEDE_A, lote: loteDePrueba(),
      usuarioEmail: PERSONAS.tecnicoA.email, mciAdministrados: 10, pacienteFicha: "4521", isotopoId: "lu177",
      pacienteNombre: "Test", pacienteDni: "1", estudio: "Test",
    })
  );
});

// Libro 4: Lutecio-177 ya no acepta lote de texto libre -- exige un lote
// registrado (mismo rigor que MIBG, ver mibgLoteBase/mibgActaBase más abajo
// para el flujo completo con id determinístico lote_${loteId}).
test("acta de paciente Lutecio-177 con médico responsable pero SIN loteDosisUnicaId es rechazada", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), {
      tipo: "paciente", fecha: serverTimestamp(), sedeId: SEDE_A, lote: "LU177-TEST",
      usuarioEmail: PERSONAS.tecnicoA.email, mciAdministrados: 10, pacienteFicha: "4521", isotopoId: "lu177",
      medicoResponsable: "Dra. Test", pacienteNombre: "Test", pacienteDni: "1", estudio: "Test",
    })
  );
});

test("acta con mciMarcacion 0 es rechazada", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), {
      tipo: "marcacion", fecha: serverTimestamp(), sedeId: SEDE_A,
      usuarioEmail: PERSONAS.tecnicoA.email, mciMarcacion: 0,
    })
  );
});

// N° de Ficha (Libro 2): secuencia correlativa asignada por VM RIS, propia
// de CADA SEDE -- corrección de alcance (esto NO es una secuencia global,
// ver nota larga en firestore.rules) -- ver helpers/fichaPaciente.js y
// firestore.rules#fichaUsadaValida/fichaIntentoHabilitado. fichaValida
// (formato, sólo dígitos) se aplica en las 5 ramas de actaValida() que
// tienen pacienteFicha -- se prueba acá con 'paciente' (tc99m) y con
// 'i131_barrido' (representativos; la función es compartida, no hace
// falta repetir en las 5).
function fichaUsadaId(sedeId, ficha, intentoNro) {
  return `${sedeId}_${ficha}_${intentoNro}`;
}
test("acta de paciente con N° de ficha no numérico es rechazada", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), {
      tipo: "paciente", fecha: serverTimestamp(), sedeId: SEDE_A, farmId: FARM_ID, lote: loteDePrueba(),
      usuarioEmail: PERSONAS.tecnicoA.email, mciAdministrados: 10, pacienteFicha: "45B1", fichaIntentoNro: "1", isotopoId: "tc99m",
      pacienteNombre: "Test", pacienteDni: "1", estudio: "Test",
    })
  );
});

test("i131_barrido con N° de ficha no numérico es rechazado", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), {
      tipo: "i131_barrido", fecha: serverTimestamp(), sedeId: SEDE_A,
      usuarioEmail: PERSONAS.tecnicoA.email, pacienteFicha: "45 21", fichaIntentoNro: "1",
      pacienteNombre: "Test", pacienteDni: "1",
    })
  );
});

test("i131_barrido con fichaIntentoNro fuera de 1..5 es rechazado", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), {
      tipo: "i131_barrido", fecha: serverTimestamp(), sedeId: SEDE_A,
      usuarioEmail: PERSONAS.tecnicoA.email, pacienteFicha: fichaDePrueba(), fichaIntentoNro: "6",
      pacienteNombre: "Test", pacienteDni: "1",
    })
  );
});

// fichaIntentoHabilitado: mismo esquema de intento secuencial que
// mibg_${loteId}_${n} (ver nota larga en firestore.rules) -- bug real: un
// marcador único y fijo por número no dejaba ningún id libre para volver a
// guardar la acta después de anularla y corregirla. Acá se prueba con
// 'i131_barrido' (representativo del camino de alta simple/batch, no
// transaccional); MIBG/Lutecio-177 tienen su propia sección más abajo,
// donde el esquema corre DENTRO de una transacción ya existente.
function fichaUsadaDoc(ficha, intentoNro, overrides = {}) {
  return {
    pacienteFicha: ficha, pacienteFichaNum: parseInt(ficha, 10), fichaIntentoNro: intentoNro,
    pacienteNombre: "Paciente Ya Registrado", sedeId: SEDE_A,
    actaId: "test-acta-id", tipo: "paciente", fecha: serverTimestamp(),
    ...overrides,
  };
}
function anulacionFichaDoc(sedeId, ficha, intentoNro, overrides = {}) {
  return {
    tipo: "anulacion", anulaId: `ficha_${sedeId}_${ficha}_${intentoNro}`, sedeId,
    fecha: serverTimestamp(), motivo: "Test", usuarioNombre: "Admin", usuarioEmail: PERSONAS.admin.email,
    ...overrides,
  };
}

test("acta con N° de ficha que YA tiene el intento 1 ACTIVO es rechazada, aunque sea de otro tipo", async () => {
  await loguearComo(PERSONAS.admin);
  const ficha = fichaDePrueba();
  await setDoc(doc(db, "fichasUsadas", fichaUsadaId(SEDE_A, ficha, "1")), fichaUsadaDoc(ficha, "1"));
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), {
      tipo: "i131_barrido", fecha: serverTimestamp(), sedeId: SEDE_A,
      usuarioEmail: PERSONAS.admin.email, pacienteFicha: ficha, fichaIntentoNro: "1",
      pacienteNombre: "Otro Paciente", pacienteDni: "2",
    })
  );
});

test("control positivo: acta con N° de ficha SIN marcador previo se acepta normalmente (intento 1)", async () => {
  await loguearComo(PERSONAS.admin);
  // Fase 1A: leer una acta como admin exige sedeAuditando == la sede de la
  // acta (antes esto hacía match "de prestado" por la propia `sede` del
  // admin en la rama de técnico, sin mirar el rol -- ya corregido).
  await setSedeAuditando(PERSONAS.admin.email, SEDE_A);
  const ficha = fichaDePrueba();
  const ref = await addDoc(collection(db, "actas"), {
    tipo: "i131_barrido", fecha: serverTimestamp(), sedeId: SEDE_A,
    usuarioEmail: PERSONAS.admin.email, pacienteFicha: ficha, fichaIntentoNro: "1",
    pacienteNombre: "Paciente Nuevo", pacienteDni: "3",
  });
  const snap = await getDoc(ref);
  assert.ok(snap.exists());
});

// Regresión del bug de ALCANCE (confirmado con el usuario real): dos sedes
// distintas usan el MISMO N° de Ficha para pacientes distintos, sin chocar
// -- antes de esta corrección esto se rechazaba (unicidad global), y era
// exactamente el comportamiento incorrecto. Prueba el fix real, no sólo la
// ausencia de un choque -- ambas actas tienen que quedar creadas.
test("control positivo: dos sedes distintas pueden usar el MISMO N° de Ficha sin chocar", async () => {
  await loguearComo(PERSONAS.admin);
  // Fase 1A: ver nota de la prueba anterior -- se fija explícito antes del
  // primer getDoc(refA), no sólo antes del de refB.
  await setSedeAuditando(PERSONAS.admin.email, SEDE_A);
  const ficha = fichaDePrueba();
  const refA = await addDoc(collection(db, "actas"), {
    tipo: "i131_barrido", fecha: serverTimestamp(), sedeId: SEDE_A,
    usuarioEmail: PERSONAS.admin.email, pacienteFicha: ficha, fichaIntentoNro: "1",
    pacienteNombre: "Paciente Central", pacienteDni: "1",
  });
  // Sede de trabajo del admin (2026-11-04): el admin (sede central) ya no
  // puede crear una acta en SEDE_B directo -- usa tecnicoB (sede italiano)
  // para esa punta, el test sigue probando lo mismo (dos sedes, mismo N°
  // de Ficha, sin chocar).
  await loguearComo(PERSONAS.tecnicoB);
  const refB = await addDoc(collection(db, "actas"), {
    tipo: "i131_barrido", fecha: serverTimestamp(), sedeId: SEDE_B,
    usuarioEmail: PERSONAS.tecnicoB.email, pacienteFicha: ficha, fichaIntentoNro: "1",
    pacienteNombre: "Paciente Italiano", pacienteDni: "2",
  });
  await loguearComo(PERSONAS.admin);
  assert.ok((await getDoc(refA)).exists());
  // Leer una acta de SEDE_B como admin exige sedeAuditando == SEDE_B (ver
  // firestore.rules) -- acá SÍ es parte de lo que se prueba (el test es
  // justamente sobre dos sedes distintas), así que el swap se justifica,
  // a diferencia de los casos donde SEDE_B era incidental. Se restaura de
  // una para no filtrar estado a los tests que corren después.
  await setSedeAuditando(PERSONAS.admin.email, SEDE_B);
  assert.ok((await getDoc(refB)).exists());
  await setSedeAuditando(PERSONAS.admin.email, SEDE_A);
});

// Regresión directa del bug reportado: anular la acta que usó el intento 1
// de una ficha (misma anulación genérica de siempre, actas/anula_ficha_...)
// tiene que liberar el intento 2 para esa MISMA ficha -- sin esto, el
// marcador único y fijo de la tanda anterior dejaba a la técnica sin poder
// volver a guardar tras corregir un error de DNI.
test("control positivo: anular la acta libera el intento 2 de la misma ficha", async () => {
  await loguearComo(PERSONAS.admin);
  // Fase 1A: ver nota de la primera prueba de este bloque.
  await setSedeAuditando(PERSONAS.admin.email, SEDE_A);
  const ficha = fichaDePrueba();
  const actaRef1 = doc(collection(db, "actas"));
  await setDoc(actaRef1, {
    tipo: "i131_barrido", fecha: serverTimestamp(), sedeId: SEDE_A,
    usuarioEmail: PERSONAS.admin.email, pacienteFicha: ficha, fichaIntentoNro: "1",
    pacienteNombre: "Paciente Uno", pacienteDni: "1",
  });
  await setDoc(doc(db, "fichasUsadas", fichaUsadaId(SEDE_A, ficha, "1")), fichaUsadaDoc(ficha, "1", { pacienteNombre: "Paciente Uno", actaId: actaRef1.id, tipo: "i131_barrido" }));
  // anularActaTransaction real (services/firestore/actas.js) anula la
  // acta Y, en la misma transacción, el intento de ficha -- acá se simulan
  // los dos writes por separado, mismo resultado final.
  await setDoc(doc(db, "actas", `anula_${actaRef1.id}`), { tipo: "anulacion", anulaId: actaRef1.id, sedeId: SEDE_A, fecha: serverTimestamp(), motivo: "Error de DNI", usuarioNombre: "Admin", usuarioEmail: PERSONAS.admin.email });
  await setDoc(doc(db, "actas", `anula_ficha_${SEDE_A}_${ficha}_1`), anulacionFichaDoc(SEDE_A, ficha, "1"));

  const ref2 = await addDoc(collection(db, "actas"), {
    tipo: "i131_barrido", fecha: serverTimestamp(), sedeId: SEDE_A,
    usuarioEmail: PERSONAS.admin.email, pacienteFicha: ficha, fichaIntentoNro: "2",
    pacienteNombre: "Paciente Uno (DNI corregido)", pacienteDni: "10",
  });
  const snap2 = await getDoc(ref2);
  assert.ok(snap2.exists());
});

test("un intento 2 de ficha con el intento 1 activo (no anulado) es rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  const ficha = fichaDePrueba();
  await setDoc(doc(db, "fichasUsadas", fichaUsadaId(SEDE_A, ficha, "1")), fichaUsadaDoc(ficha, "1"));
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), {
      tipo: "i131_barrido", fecha: serverTimestamp(), sedeId: SEDE_A,
      usuarioEmail: PERSONAS.admin.email, pacienteFicha: ficha, fichaIntentoNro: "2",
      pacienteNombre: "Otro Paciente", pacienteDni: "2",
    })
  );
});

// NO hay test automatizado para "marcador fichasUsadas de antes de esta
// corrección (bare `{numero}` de la primera versión, o `{numero}_{intento}`
// sin sede de la segunda) sigue bloqueando" -- porque, a propósito, YA NO
// bloquea nada (ver nota larga en firestore.rules: honrarlos perpetuaría la
// unicidad global que se está corrigiendo). Mismo gap de siempre para
// simular un doc de una tanda anterior por SDK (fichaUsadaValida ya exige
// el formato de id vigente para CUALQUIER escritura nueva) -- sólo que acá
// el resultado esperado cambió: antes bloqueaban (verificado a mano),
// ahora no deberían bloquear nada (no hay forma de probarlo automatizado
// sin datos reales de antes de este fix, tampoco).

// Colección fichasUsadas -- marcador create-only, mismo patrón que
// generadoresVistos. La LECTURA sigue siendo GLOBAL (sin scoping por sede,
// ver nota en firestore.rules) -- eso no cambió con la corrección de
// alcance; lo que pasó a ser por sede es la UNICIDAD (la clave del id), no
// quién puede leer un marcador puntual.
test("control positivo: técnico SÍ puede crear un marcador fichasUsadas válido en su sede", async () => {
  await loguearComo(PERSONAS.tecnicoA); // sede central == SEDE_A
  const ficha = fichaDePrueba();
  const ref = doc(db, "fichasUsadas", fichaUsadaId(SEDE_A, ficha, "1"));
  await setDoc(ref, fichaUsadaDoc(ficha, "1", { usuarioEmail: PERSONAS.tecnicoA.email }));
  const snap = await getDoc(ref);
  assert.ok(snap.exists());
});

// Fase 1B: pacienteDni, OPCIONAL a propósito -- el test de arriba (sin el
// campo, fichaUsadaDoc no lo incluye por defecto) ya prueba el caso "cliente
// viejo": sigue pasando sin cambios. Estos dos prueban los bordes nuevos.
test("fichasUsadas CON pacienteDni válido es aceptado", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  const ficha = fichaDePrueba();
  const ref = doc(db, "fichasUsadas", fichaUsadaId(SEDE_A, ficha, "1"));
  await setDoc(ref, fichaUsadaDoc(ficha, "1", { usuarioEmail: PERSONAS.tecnicoA.email, pacienteDni: "12345678" }));
  const snap = await getDoc(ref);
  assert.equal(snap.data().pacienteDni, "12345678");
});

test("fichasUsadas con pacienteDni vacío (string vacío) es rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  const ficha = fichaDePrueba();
  await assertPermissionDenied(() =>
    setDoc(doc(db, "fichasUsadas", fichaUsadaId(SEDE_A, ficha, "1")), fichaUsadaDoc(ficha, "1", { pacienteDni: "" }))
  );
});

test("fichasUsadas con id que no coincide con sedeId_pacienteFicha_fichaIntentoNro es rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  const ficha = fichaDePrueba();
  await assertPermissionDenied(() =>
    setDoc(doc(db, "fichasUsadas", fichaUsadaId(SEDE_A, ficha, "1") + "X"), fichaUsadaDoc(ficha, "1"))
  );
});

test("fichasUsadas con pacienteFicha no numérico es rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  await assertPermissionDenied(() =>
    setDoc(doc(db, "fichasUsadas", fichaUsadaId(SEDE_A, "45B1", "1")), fichaUsadaDoc("45B1", "1"))
  );
});

test("fichasUsadas con fichaIntentoNro fuera de 1..5 es rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  const ficha = fichaDePrueba();
  await assertPermissionDenied(() =>
    setDoc(doc(db, "fichasUsadas", fichaUsadaId(SEDE_A, ficha, "6")), fichaUsadaDoc(ficha, "6"))
  );
});

test("fichasUsadas sin pacienteFichaNum es rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  const ficha = fichaDePrueba();
  const { pacienteFichaNum: _n, ...sinNum } = fichaUsadaDoc(ficha, "1");
  await assertPermissionDenied(() => setDoc(doc(db, "fichasUsadas", fichaUsadaId(SEDE_A, ficha, "1")), sinNum));
});

test("técnico NO puede crear un marcador fichasUsadas de OTRA sede", async () => {
  await loguearComo(PERSONAS.tecnicoA); // sede central == SEDE_A
  const ficha = fichaDePrueba();
  await assertPermissionDenied(() =>
    setDoc(doc(db, "fichasUsadas", fichaUsadaId(SEDE_B, ficha, "1")), fichaUsadaDoc(ficha, "1", { sedeId: SEDE_B, usuarioEmail: PERSONAS.tecnicoA.email }))
  );
});

test("fichasUsadas no admite update ni delete (create-only)", async () => {
  await loguearComo(PERSONAS.admin);
  const ficha = fichaDePrueba();
  const ref = doc(db, "fichasUsadas", fichaUsadaId(SEDE_A, ficha, "1"));
  await setDoc(ref, fichaUsadaDoc(ficha, "1"));
  await assertPermissionDenied(() => updateDoc(ref, { pacienteNombre: "Otro" }));
  await assertPermissionDenied(() => deleteDoc(ref));
});

// Fase 1A: la lectura de fichasUsadas pasó de global a restringida por
// sede -- ningún flujo real leía entre sedes (listenUltimaFicha/
// obtenerUltimaFicha/fechaFichaSiguiente/listenFichasUsadasRecientes, las 4
// ya filtraban por sedeId), así que esto no le quita nada a nadie. Este
// test afirmaba justo el comportamiento viejo que se decidió cambiar -- se
// invierte para afirmar el nuevo.
test("control positivo/negativo: fichasUsadas ahora es por sede -- técnico de OTRA sede NO puede leer un marcador de otra sede, técnico de la MISMA sede sí", async () => {
  await loguearComo(PERSONAS.admin);
  const ficha = fichaDePrueba();
  await setDoc(doc(db, "fichasUsadas", fichaUsadaId(SEDE_A, ficha, "1")), fichaUsadaDoc(ficha, "1", { sedeId: SEDE_A }));

  await loguearComo(PERSONAS.tecnicoB); // sede italiano == SEDE_B
  await assertPermissionDenied(() => getDoc(doc(db, "fichasUsadas", fichaUsadaId(SEDE_A, ficha, "1"))));

  await loguearComo(PERSONAS.tecnicoA); // sede central == SEDE_A
  const snap = await getDoc(doc(db, "fichasUsadas", fichaUsadaId(SEDE_A, ficha, "1")));
  assert.ok(snap.exists(), "la propia sede sigue pudiendo leer sus marcadores, sin cambios");
});

// Integración de punta a punta del mecanismo real (crearActaConFicha en
// services/firestore/actas.js): acta + marcador en el MISMO batch. Un
// segundo batch con el mismo intento de ficha tiene que fallar ENTERO -- ni
// la acta ni el marcador quedan creados (atómico).
test("control positivo: batch acta+marcador de ficha (mecanismo real) se acepta, y un segundo batch con el mismo intento se rechaza entero", async () => {
  await loguearComo(PERSONAS.admin);
  // Fase 1A: ver nota de la primera prueba de este bloque.
  await setSedeAuditando(PERSONAS.admin.email, SEDE_A);
  const ficha = fichaDePrueba();

  const batch1 = writeBatch(db);
  const actaRef1 = doc(collection(db, "actas"));
  batch1.set(actaRef1, {
    tipo: "i131_barrido", fecha: serverTimestamp(), sedeId: SEDE_A,
    usuarioEmail: PERSONAS.admin.email, pacienteFicha: ficha, fichaIntentoNro: "1",
    pacienteNombre: "Paciente Uno", pacienteDni: "1",
  });
  batch1.set(doc(db, "fichasUsadas", fichaUsadaId(SEDE_A, ficha, "1")), fichaUsadaDoc(ficha, "1", { pacienteNombre: "Paciente Uno", actaId: actaRef1.id, tipo: "i131_barrido" }));
  await batch1.commit();
  assert.ok((await getDoc(actaRef1)).exists());
  assert.ok((await getDoc(doc(db, "fichasUsadas", fichaUsadaId(SEDE_A, ficha, "1")))).exists());

  const batch2 = writeBatch(db);
  const actaRef2 = doc(collection(db, "actas"));
  batch2.set(actaRef2, {
    tipo: "i131_barrido", fecha: serverTimestamp(), sedeId: SEDE_A,
    usuarioEmail: PERSONAS.admin.email, pacienteFicha: ficha, fichaIntentoNro: "1",
    pacienteNombre: "Paciente Dos", pacienteDni: "2",
  });
  batch2.set(doc(db, "fichasUsadas", fichaUsadaId(SEDE_A, ficha, "1")), fichaUsadaDoc(ficha, "1", { pacienteNombre: "Paciente Dos", actaId: actaRef2.id, tipo: "i131_barrido" }));
  await assertPermissionDenied(() => batch2.commit());

  // Ni la segunda acta ni ningún cambio al marcador quedaron -- atómico.
  assert.equal((await getDoc(actaRef2)).exists(), false);
  const fichaSnap = await getDoc(doc(db, "fichasUsadas", fichaUsadaId(SEDE_A, ficha, "1")));
  assert.equal(fichaSnap.data().pacienteNombre, "Paciente Uno", "el marcador original no debería haber cambiado");
});

// Controles positivos: si estos fallaran, la regla estaría siendo más
// restrictiva de lo debido (rompería egreso real de técnico, o cualquier
// operación de admin). Los docs que crean quedan en Firestore -- movimientos
// es create-only para todos, ni el admin los puede borrar (ver fixtures.mjs);
// se limpian con `npm run staging:reset` cuando haga falta.
test("control positivo: técnico SÍ puede crear un egreso válido en su propia sede", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await addDoc(collection(db, "movimientos"), movimientoBase({ tipo: "egreso", loteId: "x" }));
});

test("control positivo: admin SÍ puede crear ingreso y anulación directo", async () => {
  await loguearComo(PERSONAS.admin);
  await addDoc(collection(db, "movimientos"), movimientoBase({
    tipo: "ingreso", loteId: "x", usuarioEmail: PERSONAS.admin.email, usuarioNombre: PERSONAS.admin.nombre,
  }));
  await addDoc(collection(db, "movimientos"), movimientoBase({
    tipo: "anulacion", anulaId: "x", usuarioEmail: PERSONAS.admin.email, usuarioNombre: PERSONAS.admin.nombre,
  }));
});

// Auditoría de seguridad: la regla de lotes no validaba contenido -- un
// técnico con su propia sesión (sin pasar por la UI) podía subir `cantidad`
// (crear stock de la nada) o cambiar lote/vencimiento/farmId de un lote
// existente. Estos tests ejercitan la regla directo con updateDoc, sin pasar
// por egresoTransaction, para aislar la regla en sí de la lógica de la app.
test("técnico NO puede subir la cantidad de un lote directamente", async () => {
  await loguearComo(PERSONAS.admin);
  const { loteId, ref } = await crearLoteDirecto(SEDE_A, FARM_ID, 5);

  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() => updateDoc(ref, { cantidad: 6 }));

  await loguearComo(PERSONAS.admin);
  await borrarLote(SEDE_A, loteId);
});

test("técnico NO puede cambiar farmId/lote/vencimiento de un lote (aunque la cantidad baje)", async () => {
  await loguearComo(PERSONAS.admin);
  const { loteId, ref } = await crearLoteDirecto(SEDE_A, FARM_ID, 5);

  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() => updateDoc(ref, { cantidad: 3, lote: "OTRO-LOTE" }));
  await assertPermissionDenied(() => updateDoc(ref, { vencimiento: "2099-01-01" }));

  await loguearComo(PERSONAS.admin);
  await borrarLote(SEDE_A, loteId);
});

test("control positivo: técnico SÍ puede bajar la cantidad de un lote de su sede (egreso directo)", async () => {
  await loguearComo(PERSONAS.admin);
  const { loteId, ref } = await crearLoteDirecto(SEDE_A, FARM_ID, 5);

  await loguearComo(PERSONAS.tecnicoA);
  await updateDoc(ref, { cantidad: 3 });
  const snap = await getDoc(ref);
  assert.equal(snap.data().cantidad, 3);

  await loguearComo(PERSONAS.admin);
  await borrarLote(SEDE_A, loteId);
});

test("control positivo: admin SÍ puede subir la cantidad de un lote (anulación/transferencia)", async () => {
  await loguearComo(PERSONAS.admin);
  const { loteId, ref } = await crearLoteDirecto(SEDE_A, FARM_ID, 5);
  await updateDoc(ref, { cantidad: 8 });
  const snap = await getDoc(ref);
  assert.equal(snap.data().cantidad, 8);
  await borrarLote(SEDE_A, loteId);
});

// Auditoría de seguridad: las actas tienen nombre/DNI de pacientes (Libro 2)
// -- Ley 25.326. Antes cualquier técnico autenticado podía leer actas de
// CUALQUIER sede con su propia sesión (la regla vieja sólo pedía tieneAcceso()).
// confirmoSinEgreso:true -- desde el bloqueo real egreso↔marcación (ver
// egresoValidoParaMarcar/actaValida en firestore.rules), una marcación
// exige egresoMovimientoId O confirmoSinEgreso explícito, nunca ninguno.
// Estos tests son de PERMISOS DE LECTURA, no del bloqueo en sí -- cualquier
// acta válida alcanza, confirmoSinEgreso es la forma más simple de armar
// una.
function actaBase(overrides = {}) {
  return { tipo: "marcacion", fecha: serverTimestamp(), farmId: FARM_ID, lote: loteDePrueba(), mciMarcacion: 10, confirmoSinEgreso: true, ...overrides };
}

test("técnico NO puede leer un acta de otra sede", async () => {
  await loguearComo(PERSONAS.tecnicoA); // sede central
  const actaRef = await addDoc(collection(db, "actas"), actaBase({ sedeId: SEDE_A, usuarioEmail: PERSONAS.tecnicoA.email }));

  await loguearComo(PERSONAS.tecnicoB); // sede italiano
  await assertPermissionDenied(() => getDoc(actaRef));
});

test("control positivo: técnico SÍ puede leer un acta de su propia sede", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  const actaRef = await addDoc(collection(db, "actas"), actaBase({ sedeId: SEDE_A, usuarioEmail: PERSONAS.tecnicoA.email }));
  const snap = await getDoc(actaRef);
  assert.ok(snap.exists());
});

test("control positivo: admin SÍ puede leer actas de cualquier sede", async () => {
  await loguearComo(PERSONAS.tecnicoB);
  const actaRef = await addDoc(collection(db, "actas"), actaBase({ sedeId: SEDE_B, usuarioEmail: PERSONAS.tecnicoB.email }));

  // SEDE_B es acá parte de lo que se prueba ("cualquier sede") -- swap de
  // sedeAuditando, restaurado de una para no afectar los tests siguientes.
  await loguearComo(PERSONAS.admin);
  await setSedeAuditando(PERSONAS.admin.email, SEDE_B);
  const snap = await getDoc(actaRef);
  assert.ok(snap.exists());
  await setSedeAuditando(PERSONAS.admin.email, SEDE_A);
});

// Anulación de actas: mismo criterio admin-only que movimientos (nunca update
// de la original -- actas sigue create-only, la anulación es un acta nueva
// tipo "anulacion" vinculada por anulaId).
test("técnico NO puede crear una anulación de acta directo, ni en su propia sede", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  const actaRef = await addDoc(collection(db, "actas"), actaBase({ sedeId: SEDE_A, usuarioEmail: PERSONAS.tecnicoA.email }));

  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), {
      tipo: "anulacion", fecha: serverTimestamp(), sedeId: SEDE_A,
      anulaId: actaRef.id, motivo: "Test", usuarioEmail: PERSONAS.tecnicoA.email,
    })
  );
});

test("control positivo: admin SÍ puede crear una anulación de acta", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  const actaRef = await addDoc(collection(db, "actas"), actaBase({ sedeId: SEDE_A, usuarioEmail: PERSONAS.tecnicoA.email }));

  await loguearComo(PERSONAS.admin);
  await setDoc(doc(db, "actas", `anula_${actaRef.id}`), {
    tipo: "anulacion", fecha: serverTimestamp(), sedeId: SEDE_A,
    anulaId: actaRef.id, motivo: "Test", usuarioEmail: PERSONAS.admin.email,
  });
});

test("anulación de acta sin anulaId es rechazada (incluso siendo admin)", async () => {
  await loguearComo(PERSONAS.admin);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), {
      tipo: "anulacion", fecha: serverTimestamp(), sedeId: SEDE_A,
      motivo: "Test", usuarioEmail: PERSONAS.admin.email,
    })
  );
});

// Auditoría de seguridad, hallazgo #4b: antes la regla validaba anulaId
// (contenido) pero nunca el id DEL DOCUMENTO en sí -- vía SDK directo
// (addDoc, id al azar) se podía crear una anulación con forma válida que
// exists('anula_' + id) de las otras reglas nunca iba a encontrar.
test("anulación de acta con id que no es anula_${anulaId} es rechazada (bypass del id determinístico)", async () => {
  await loguearComo(PERSONAS.admin);
  const actaRef = await addDoc(collection(db, "actas"), actaBase({ sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email }));
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), {
      tipo: "anulacion", fecha: serverTimestamp(), sedeId: SEDE_A,
      anulaId: actaRef.id, motivo: "Test", usuarioEmail: PERSONAS.admin.email,
    })
  );
});

// Libro 3 (Elución): actividadCalibrada sólo es obligatoria en la primera
// elución de cada lote/serie -- lo decide el marcador generadoresVistos (id
// determinístico sedeId_loteGenerador). Mismo criterio de sede que el resto
// de actas para crear el marcador.
function elucionBase(overrides = {}) {
  return {
    tipo: "elucion", fecha: serverTimestamp(), sedeId: SEDE_A,
    loteGenerador: `GEN-${loteDePrueba()}`, actividadEluida: 740, volumen: 10,
    usuarioEmail: PERSONAS.tecnicoA.email, ...overrides,
  };
}

test("elución de un lote nuevo SIN actividadCalibrada es rechazada", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() => addDoc(collection(db, "actas"), elucionBase()));
});

// Fecha de calibración/Fecha de vencimiento/Número de generador: 3 campos
// nuevos (Pablo, 2/10), mismo gate que actividadCalibrada -- sólo
// obligatorios en la primera elución de cada lote/serie, nunca una clave de
// detección propia (siguen dependiendo 100% de que loteGenerador sea
// nuevo). numeroGenerador es un dato DISTINTO de loteGenerador -- la
// etiqueta física trae los dos números por separado.
const DATOS_GENERADOR_PRIMERA_VEZ = {
  actividadCalibrada: 1850, fechaCalibracion: "2026-10-01", fechaVencimiento: "2026-10-08", numeroGenerador: "240017992",
};

test("elución de un lote nuevo CON actividadCalibrada pero SIN fechaCalibracion es rechazada", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), elucionBase({ actividadCalibrada: 1850, fechaVencimiento: "2026-10-08", numeroGenerador: "240017992" }))
  );
});

test("elución de un lote nuevo CON actividadCalibrada pero SIN fechaVencimiento es rechazada", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), elucionBase({ actividadCalibrada: 1850, fechaCalibracion: "2026-10-01", numeroGenerador: "240017992" }))
  );
});

test("elución de un lote nuevo CON actividadCalibrada pero SIN numeroGenerador es rechazada", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), elucionBase({ actividadCalibrada: 1850, fechaCalibracion: "2026-10-01", fechaVencimiento: "2026-10-08" }))
  );
});

test("control positivo: elución de un lote nuevo CON los 4 datos (actividad, fechas, número de generador) se acepta", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  const ref = await addDoc(collection(db, "actas"), elucionBase(DATOS_GENERADOR_PRIMERA_VEZ));
  const snap = await getDoc(ref);
  assert.equal(snap.data().fechaCalibracion, "2026-10-01");
  assert.equal(snap.data().fechaVencimiento, "2026-10-08");
  assert.equal(snap.data().numeroGenerador, "240017992");
});

// Fase elución 24/11 -- hallazgo de la investigación: la regla acepta un
// acta con los 4 campos AUNQUE el marcador ya exista (el || de
// actaValida() ya está satisfecho por loteGeneradorVisto, nunca prohíbe el
// lado derecho). No había ningún test de esto -- sólo existían los de "lote
// ya visto SIN los campos".
test("control positivo: elución de un lote YA visto QUE IGUAL trae los 4 datos -- se acepta igual", async () => {
  await loguearComo(PERSONAS.admin);
  const lote = `GEN-${loteDePrueba()}`;
  await setDoc(doc(db, "generadoresVistos", `${SEDE_A}_${lote.toUpperCase()}`), {
    sedeId: SEDE_A, loteGenerador: lote, usuarioEmail: PERSONAS.admin.email, ...DATOS_GENERADOR_PRIMERA_VEZ,
  });

  await loguearComo(PERSONAS.tecnicoA);
  const ref = await addDoc(collection(db, "actas"), elucionBase({ loteGenerador: lote, ...DATOS_GENERADOR_PRIMERA_VEZ }));
  const snap = await getDoc(ref);
  assert.equal(snap.data().actividadCalibrada, 1850);
  assert.equal(snap.data().fechaCalibracion, "2026-10-01");
  assert.equal(snap.data().numeroGenerador, "240017992");
});

// Servicio (no sólo la regla cruda): addActaElucion con esPrimeraVez=false
// y los 4 campos en `data` -- el batch sólo debe tocar el acta, el
// marcador tiene que quedar BIT A BIT igual (create-only, un 2do create
// sobre el mismo id rechazaría TODO el batch si esto estuviera mal).
test("servicio addActaElucion(datos+4campos, false) con marcador YA existente -- guarda el acta, NO modifica el marcador", async () => {
  await loguearComo(PERSONAS.admin);
  const lote = `GEN-${loteDePrueba()}`;
  const markerRef = doc(db, "generadoresVistos", `${SEDE_A}_${lote.toUpperCase()}`);
  await setDoc(markerRef, {
    sedeId: SEDE_A, loteGenerador: lote, usuarioEmail: PERSONAS.admin.email, ...DATOS_GENERADOR_PRIMERA_VEZ,
  });
  const markerAntes = (await getDoc(markerRef)).data();

  await loguearComo(PERSONAS.tecnicoA);
  await addActaElucion({
    sedeId: SEDE_A, sedeNombre: "FUESMEN Central", loteGenerador: lote,
    actividadEluida: 740, volumen: 10, usuarioNombre: PERSONAS.tecnicoA.nombre, usuarioEmail: PERSONAS.tecnicoA.email, observacion: "recarga de prueba 24/11",
    actividadCalibrada: 1850, fechaCalibracion: "2026-11-01", fechaVencimiento: "2026-11-08", numeroGenerador: "240017992",
  }, false);

  const markerDespues = (await getDoc(markerRef)).data();
  assert.deepEqual(markerDespues, markerAntes, "el marcador no debería haber cambiado");

  const snap = await getDocs(query(collection(db, "actas"), where("tipo", "==", "elucion"), where("sedeId", "==", SEDE_A), where("observacion", "==", "recarga de prueba 24/11")));
  assert.equal(snap.docs.length, 1);
  assert.equal(snap.docs[0].data().actividadCalibrada, 1850);
  assert.equal(snap.docs[0].data().numeroGenerador, "240017992");
});

// Auditoría de seguridad, hallazgo #6a: el toggle "Elución habilitada" de
// Configuración > Sedes activas sólo se chequeaba en la UI (puedeAbrirForm
// en TabElucion.jsx) -- una sede con eluye=false (recibe por delivery, no
// eluye su propio generador) podía igual crear actas de elución vía SDK
// directo. SEDE_B tiene eluye=false en los fixtures (sólo Central eluye,
// igual que en producción).
test("elución en una sede que no eluye (eluye=false) es rechazada, aunque sea admin", async () => {
  await loguearComo(PERSONAS.admin);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), elucionBase({
      sedeId: SEDE_B, ...DATOS_GENERADOR_PRIMERA_VEZ, usuarioEmail: PERSONAS.admin.email,
    }))
  );
});

test("control positivo: elución de un lote YA visto no necesita actividadCalibrada ni los 3 campos nuevos", async () => {
  await loguearComo(PERSONAS.admin);
  const lote = `GEN-${loteDePrueba()}`;
  await setDoc(doc(db, "generadoresVistos", `${SEDE_A}_${lote.toUpperCase()}`), {
    sedeId: SEDE_A, loteGenerador: lote, usuarioEmail: PERSONAS.admin.email, ...DATOS_GENERADOR_PRIMERA_VEZ,
  });

  await loguearComo(PERSONAS.tecnicoA);
  await addDoc(collection(db, "actas"), elucionBase({ loteGenerador: lote }));
});

// Regresión de un bug real: un teclado de celular autocapitalizó/autocorrigió
// distinto entre dos cargas del "mismo" lote ("Gen2026014" vs "gen2026014"),
// y como el id determinístico no normalizaba mayúsculas, el marcador de la
// primera nunca se encontraba en la segunda. El id tiene que ser insensible
// a mayúsculas/minúsculas.
test("control positivo: elución de un lote ya visto con otra capitalización tampoco necesita actividadCalibrada", async () => {
  await loguearComo(PERSONAS.admin);
  const lote = `Gen${loteDePrueba()}`;
  await setDoc(doc(db, "generadoresVistos", `${SEDE_A}_${lote.toUpperCase()}`), {
    sedeId: SEDE_A, loteGenerador: lote, usuarioEmail: PERSONAS.admin.email, ...DATOS_GENERADOR_PRIMERA_VEZ,
  });

  await loguearComo(PERSONAS.tecnicoA);
  await addDoc(collection(db, "actas"), elucionBase({ loteGenerador: lote.toLowerCase() }));
});

test("técnico NO puede crear un marcador generadoresVistos de otra sede", async () => {
  await loguearComo(PERSONAS.tecnicoA); // sede central
  const lote = `GEN-${loteDePrueba()}`;
  await assertPermissionDenied(() =>
    setDoc(doc(db, "generadoresVistos", `${SEDE_B}_${lote}`), {
      sedeId: SEDE_B, loteGenerador: lote, usuarioEmail: PERSONAS.tecnicoA.email,
    })
  );
});

// Auditoría de seguridad, hallazgo #5 (mitigación, no cierre total -- ver
// nota larga en firestore.rules#generadorValido): antes el marcador sólo
// exigía sede propia, así que se podía pre-crear vía SDK directo y saltear
// la actividadCalibrada obligatoria de la primera elución real de ese
// generador. Ahora el marcador exige su PROPIA actividadCalibrada > 0
// (denormalizada, ver addActaElucion) y que el id tenga el formato exacto
// sedeId_LOTE -- sube el costo de fabricar uno falso, no lo hace imposible.
test("marcador generadoresVistos sin actividadCalibrada es rechazado, aunque sea admin", async () => {
  await loguearComo(PERSONAS.admin);
  const lote = `GEN-${loteDePrueba()}`;
  await assertPermissionDenied(() =>
    setDoc(doc(db, "generadoresVistos", `${SEDE_A}_${lote.toUpperCase()}`), {
      sedeId: SEDE_A, loteGenerador: lote, usuarioEmail: PERSONAS.admin.email,
    })
  );
});

test("marcador generadoresVistos con actividadCalibrada pero sin fechaCalibracion/fechaVencimiento/numeroGenerador es rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  const lote = `GEN-${loteDePrueba()}`;
  await assertPermissionDenied(() =>
    setDoc(doc(db, "generadoresVistos", `${SEDE_A}_${lote.toUpperCase()}`), {
      sedeId: SEDE_A, loteGenerador: lote, usuarioEmail: PERSONAS.admin.email, actividadCalibrada: 1850,
    })
  );
});

test("control positivo: marcador generadoresVistos con los 3 campos nuevos denormalizados se acepta", async () => {
  await loguearComo(PERSONAS.admin);
  const lote = `GEN-${loteDePrueba()}`;
  const ref = doc(db, "generadoresVistos", `${SEDE_A}_${lote.toUpperCase()}`);
  await setDoc(ref, {
    sedeId: SEDE_A, loteGenerador: lote, usuarioEmail: PERSONAS.admin.email, ...DATOS_GENERADOR_PRIMERA_VEZ,
  });
  const snap = await getDoc(ref);
  assert.equal(snap.data().fechaCalibracion, "2026-10-01");
  assert.equal(snap.data().fechaVencimiento, "2026-10-08");
  assert.equal(snap.data().numeroGenerador, "240017992");
});

test("marcador generadoresVistos con id que no matchea sedeId_LOTE es rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  const lote = `GEN-${loteDePrueba()}`;
  await assertPermissionDenied(() =>
    setDoc(doc(db, "generadoresVistos", `${SEDE_A}_no-matchea`), {
      sedeId: SEDE_A, loteGenerador: lote, usuarioEmail: PERSONAS.admin.email, actividadCalibrada: 1850,
    })
  );
});

// Cartel de fichas faltantes (Libro 2, Pablo 4/10): descartar una ficha
// como "salteada por VM RIS" vive FUERA de actas (mismo criterio que
// generadoresVistos) -- nunca toca fichasUsadas. Sólo admin, motivo
// obligatorio, mismo esquema de intentoNro (1..5) que fichasUsadas/MIBG
// para poder deshacer y volver a descartar sin quedar bloqueado para
// siempre por el id determinístico create-only.
function descarteBase(overrides = {}) {
  return {
    sedeId: SEDE_A, numero: fichaDePrueba(), intentoNro: "1",
    motivo: "VM RIS saltea números por error, confirmado con guardia", usuarioEmail: PERSONAS.admin.email,
    ...overrides,
  };
}

test("técnico (no admin) NO puede crear un descarte de ficha", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  const numero = fichaDePrueba();
  await assertPermissionDenied(() =>
    setDoc(doc(db, "fichasDescartadas", `${SEDE_A}_${numero}_1`), descarteBase({ numero, usuarioEmail: PERSONAS.tecnicoA.email }))
  );
});

test("control positivo: admin SÍ puede crear un descarte de ficha", async () => {
  await loguearComo(PERSONAS.admin);
  const numero = fichaDePrueba();
  const ref = doc(db, "fichasDescartadas", `${SEDE_A}_${numero}_1`);
  await setDoc(ref, descarteBase({ numero }));
  const snap = await getDoc(ref);
  assert.ok(snap.exists());
  assert.equal(snap.data().motivo, "VM RIS saltea números por error, confirmado con guardia");
});

test("descarte sin motivo es rechazado, aunque sea admin", async () => {
  await loguearComo(PERSONAS.admin);
  const numero = fichaDePrueba();
  await assertPermissionDenied(() =>
    setDoc(doc(db, "fichasDescartadas", `${SEDE_A}_${numero}_1`), descarteBase({ numero, motivo: "" }))
  );
});

test("descarte con numero no numérico (texto libre) es rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  await assertPermissionDenied(() =>
    setDoc(doc(db, "fichasDescartadas", `${SEDE_A}_abc_1`), descarteBase({ numero: "abc" }))
  );
});

test("descarte con id que no matchea sedeId_numero_intentoNro es rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  const numero = fichaDePrueba();
  await assertPermissionDenied(() =>
    setDoc(doc(db, "fichasDescartadas", `${SEDE_A}_no-matchea`), descarteBase({ numero }))
  );
});

test("descarte con intentoNro '2' sin que el intento '1' esté anulado es rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  const numero = fichaDePrueba();
  await setDoc(doc(db, "fichasDescartadas", `${SEDE_A}_${numero}_1`), descarteBase({ numero }));
  await assertPermissionDenied(() =>
    setDoc(doc(db, "fichasDescartadas", `${SEDE_A}_${numero}_2`), descarteBase({ numero, intentoNro: "2" }))
  );
});

test("fichasDescartadas no admite update ni delete (create-only)", async () => {
  await loguearComo(PERSONAS.admin);
  const numero = fichaDePrueba();
  const ref = doc(db, "fichasDescartadas", `${SEDE_A}_${numero}_1`);
  await setDoc(ref, descarteBase({ numero }));
  await assertPermissionDenied(() => setDoc(ref, descarteBase({ numero, motivo: "Otro motivo" })));
  await assertPermissionDenied(() => deleteDoc(ref));
});

test("técnico sin rol especial SÍ puede LEER fichasDescartadas de su sede (visible para cualquier usuario)", async () => {
  await loguearComo(PERSONAS.admin);
  const numero = fichaDePrueba();
  const ref = doc(db, "fichasDescartadas", `${SEDE_A}_${numero}_1`);
  await setDoc(ref, descarteBase({ numero }));

  await loguearComo(PERSONAS.tecnicoA); // sede central == SEDE_A
  const snap = await getDoc(ref);
  assert.ok(snap.exists());
});

// Deshacer un descarte reutiliza 100% anularActaTransaction (actas.js) --
// crea actas/anula_descarte_${sedeId}_${numero}_${intentoNro}. Confirmado
// mirando firestore.rules#actaValida: la rama 'anulacion' NO exige que
// anulaId corresponda a una acta existente, así que un anulaId
// "descarte_..." (nunca es el id de ninguna acta real) se acepta.
test("técnico (no admin) NO puede deshacer un descarte (admin-only, misma regla que cualquier anulación)", async () => {
  await loguearComo(PERSONAS.admin);
  const numero = fichaDePrueba();
  await setDoc(doc(db, "fichasDescartadas", `${SEDE_A}_${numero}_1`), descarteBase({ numero }));

  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), {
      tipo: "anulacion", anulaId: `descarte_${SEDE_A}_${numero}_1`, sedeId: SEDE_A,
      fecha: serverTimestamp(), motivo: "Fue un error", usuarioEmail: PERSONAS.tecnicoA.email,
    })
  );
});

test("control positivo: admin SÍ puede deshacer un descarte, y después puede volver a descartar la misma ficha (intentoNro 2)", async () => {
  await loguearComo(PERSONAS.admin);
  const numero = fichaDePrueba();
  await setDoc(doc(db, "fichasDescartadas", `${SEDE_A}_${numero}_1`), descarteBase({ numero }));

  // Deshacer -- mismo id determinístico 'anula_' + anulaId que usa el resto
  // del sistema para anulaciones.
  await setDoc(doc(db, "actas", `anula_descarte_${SEDE_A}_${numero}_1`), {
    tipo: "anulacion", anulaId: `descarte_${SEDE_A}_${numero}_1`, sedeId: SEDE_A,
    fecha: serverTimestamp(), motivo: "Fue un error, el paciente nunca se cargó", usuarioEmail: PERSONAS.admin.email,
  });

  // Sin esto, el id determinístico del intento 1 (create-only) dejaría la
  // ficha bloqueada para siempre -- nunca se podría volver a descartar.
  const ref2 = doc(db, "fichasDescartadas", `${SEDE_A}_${numero}_2`);
  await setDoc(ref2, descarteBase({ numero, intentoNro: "2" }));
  const snap = await getDoc(ref2);
  assert.ok(snap.exists());
});

// Confirmación empírica contra staging real (Pablo, punto 2, 6/10) -- no es
// un test de reglas de permisos, es una característica de la QUERY que usa
// el cartel en vivo (listenFichasUsadasRecientes): limit(LIMITE_FICHAS_USADAS)
// ordenado por pacienteFichaNum DESCENDENTE. Una ficha con dígitos de MENOS
// (número bajo) cae al fondo de ese orden y queda afuera de la ventana --
// confirmado acá corriendo la MISMA query real (no sólo razonado en teoría),
// sembrando más entradas de las que entran en la ventana. Brecha aceptada:
// el aviso al tipear (TabPacientes.jsx, mismo umbral) la cubre en origen,
// el cartel en vivo no la ve.
test("una ficha con dígitos de menos (número bajo) queda FUERA de la ventana real del listener -- brecha aceptada, cubierta por el aviso al tipear", async () => {
  await loguearComo(PERSONAS.admin);
  // fichaDePrueba() devuelve STRING (bug real encontrado acá mismo: sin el
  // parseInt, `base + i` más abajo concatenaba texto en vez de sumar) --
  // parseInt es seguro, son ~16 dígitos (Date.now() + sufijo), bien por
  // debajo de Number.MAX_SAFE_INTEGER (~9e15).
  const base = parseInt(fichaDePrueba(), 10); // número alto (epoch-like), consistente con datos reales
  // Aleatorio (no un literal fijo como "7") para no chocar con un doc ya
  // existente de una corrida anterior de este mismo test -- create-only
  // rechazaría el batch entero si el id ya existiera.
  const numeroBajo = String(1000 + Math.floor(Math.random() * 8999)); // "dígitos de menos" -- claramente aislado y chico frente a base

  // writeBatch (un solo round-trip) en vez de LIMITE_FICHAS_USADAS+1
  // setDoc secuenciales -- lo mismo semánticamente, mucho más rápido.
  const batch = writeBatch(db);
  batch.set(doc(db, "fichasUsadas", `${SEDE_A}_${numeroBajo}_1`), {
    sedeId: SEDE_A, pacienteFicha: numeroBajo, pacienteFichaNum: parseInt(numeroBajo, 10),
    fichaIntentoNro: "1", pacienteNombre: "Test Digitos De Menos", actaId: "test-digitos-menos", tipo: "paciente", fecha: serverTimestamp(),
  });
  // Más entradas ALTAS que LIMITE_FICHAS_USADAS, para garantizar que la
  // ventana de verdad se llena con números por encima del bajo, sin
  // depender de cuánta data real ya exista en staging al momento de correr.
  for (let i = 0; i < LIMITE_FICHAS_USADAS + 5; i++) {
    const n = base + i;
    batch.set(doc(db, "fichasUsadas", `${SEDE_A}_${n}_1`), {
      sedeId: SEDE_A, pacienteFicha: String(n), pacienteFichaNum: n,
      fichaIntentoNro: "1", pacienteNombre: "Test Digitos De Menos Alto", actaId: `test-alto-${i}`, tipo: "paciente", fecha: serverTimestamp(),
    });
  }
  await batch.commit();

  // Misma query EXACTA que listenFichasUsadasRecientes (services/firestore/fichasDescartadas.js).
  const snap = await getDocs(query(
    collection(db, "fichasUsadas"),
    where("sedeId", "==", SEDE_A),
    orderBy("pacienteFichaNum", "desc"),
    limit(LIMITE_FICHAS_USADAS)
  ));
  const numerosEnVentana = snap.docs.map((d) => d.data().pacienteFichaNum);
  assert.ok(!numerosEnVentana.includes(parseInt(numeroBajo, 10)), "el número bajo (dígitos de menos) NO debe aparecer en la ventana real del listener");
  assert.ok(numerosEnVentana.includes(base + LIMITE_FICHAS_USADAS + 4), "los números altos recién sembrados SÍ deben estar en la ventana");
});

// Gestión I-131: 6 tipos planos, no un campo "subtipo" -- ver nota larga en
// firestore.rules#actaValida. Ablativa/Dosis (mCi) y los 3 diagnósticos (µCi)
// exigen tieneAccesoI131() (admin o técnico con el flag accesoTerapiaI131);
// Barrido corporal no, cualquier técnico de la sede puede cargarlo. Médico
// responsable ya NO es requisito de ninguno de los 6 (se sacó del formulario).
// pacienteFicha/fichaIntentoNro con default DINÁMICO (fichaDePrueba(), no
// un valor fijo): cada llamada usa un número propio, así los controles
// positivos de este bloque (que sí llegan a crear el marcador fichasUsadas)
// no chocan entre sí ni entre corridas -- ver fichaDePrueba en fixtures.mjs.
function i131Base(tipo, overrides = {}) {
  return {
    tipo, fecha: serverTimestamp(), sedeId: SEDE_A,
    pacienteFicha: fichaDePrueba(), fichaIntentoNro: "1", pacienteNombre: "Test I131", pacienteDni: "2",
    ...overrides,
  };
}

test("técnico sin accesoTerapiaI131 NO puede crear una Dosis terapéutica de I-131", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), i131Base("i131_dosis", {
      usuarioEmail: PERSONAS.tecnicoA.email, actividadAdministrada: 10, unidadActividad: "mCi", lote: "I131-TEST",
    }))
  );
});

test("técnico sin accesoTerapiaI131 NO puede crear una Dosis ablativa de I-131", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), i131Base("i131_ablativa", {
      usuarioEmail: PERSONAS.tecnicoA.email, actividadAdministrada: 150, unidadActividad: "mCi", lote: "I131-TEST",
    }))
  );
});

test("técnico sin accesoTerapiaI131 NO puede crear una Captación de I-131", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), i131Base("i131_captacion", {
      usuarioEmail: PERSONAS.tecnicoA.email, actividadAdministrada: 90, unidadActividad: "uCi",
    }))
  );
});

test("control positivo: técnico sin accesoTerapiaI131 SÍ puede crear un Barrido corporal de I-131", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  const ref = await addDoc(collection(db, "actas"), i131Base("i131_barrido", { usuarioEmail: PERSONAS.tecnicoA.email }));
  const snap = await getDoc(ref);
  assert.ok(snap.exists());
});

test("Dosis terapéutica de I-131 con unidadActividad 'uCi' (en vez de 'mCi') es rechazada, aunque tenga el permiso", async () => {
  await loguearComo(PERSONAS.admin);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), i131Base("i131_dosis", {
      usuarioEmail: PERSONAS.admin.email, actividadAdministrada: 10, unidadActividad: "uCi", lote: "I131-TEST",
    }))
  );
});

test("Captación de I-131 con unidadActividad 'mCi' (en vez de 'uCi') es rechazada, aunque tenga el permiso", async () => {
  await loguearComo(PERSONAS.admin);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), i131Base("i131_captacion", {
      usuarioEmail: PERSONAS.admin.email, actividadAdministrada: 90, unidadActividad: "mCi",
    }))
  );
});

test("control positivo: técnico CON accesoTerapiaI131 SÍ puede crear una Dosis terapéutica de I-131", async () => {
  await loguearComo(PERSONAS.admin);
  await setDoc(doc(db, "roles", PERSONAS.tecnicoA.email), { accesoTerapiaI131: true }, { merge: true });

  await loguearComo(PERSONAS.tecnicoA);
  const ref = await addDoc(collection(db, "actas"), i131Base("i131_dosis", {
    usuarioEmail: PERSONAS.tecnicoA.email, actividadAdministrada: 10, unidadActividad: "mCi", lote: "I131-TEST", sinExtraccionVial: true,
  }));
  const snap = await getDoc(ref);
  assert.ok(snap.exists());

  // Deja el flag como estaba para no filtrar estado a otros tests del archivo.
  await loguearComo(PERSONAS.admin);
  await setDoc(doc(db, "roles", PERSONAS.tecnicoA.email), { accesoTerapiaI131: false }, { merge: true });
});

test("control positivo: admin SÍ puede crear una Dosis ablativa de I-131 sin el flag", async () => {
  await loguearComo(PERSONAS.admin);
  // SEDE_B era incidental acá -- el punto real es el bypass de
  // accesoTerapiaI131 para admin, no la sede. SEDE_A evita el swap de
  // sedeAuditando que sólo hace falta cuando la sede SÍ es parte de lo
  // que se prueba (ver los dos tests de "cualquier sede" más arriba).
  const ref = await addDoc(collection(db, "actas"), i131Base("i131_ablativa", {
    sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email, actividadAdministrada: 150, unidadActividad: "mCi", lote: "I131-TEST", indicacion: "Ca. de tiroides", sinExtraccionVial: true,
  }));
  const snap = await getDoc(ref);
  assert.ok(snap.exists());
});

test("control positivo: admin SÍ puede crear una Captación de I-131 sin el flag", async () => {
  await loguearComo(PERSONAS.admin);
  const ref = await addDoc(collection(db, "actas"), i131Base("i131_captacion", {
    sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email, actividadAdministrada: 90, unidadActividad: "uCi",
  }));
  const snap = await getDoc(ref);
  assert.ok(snap.exists());
});

// Dosis de barrido corporal: registro simple, ya NO agrupado dentro de
// esTipoDiagnosticoI131() -- rama propia en actaValida() (bug real
// encontrado en producción por Pablo: al copiar la forma de Captación/
// Centellograma para este tipo, la unidad µCi quedó mal heredada también
// -- es una dosis de escala terapéutica, va en mCi). Mismos requisitos de
// ficha/nombre/dni/actividad/tieneAccesoI131() que un diagnóstico, pero
// unidadActividad exige 'mCi', no 'uCi'. Nunca lleva dosisActaId (el
// control positivo de abajo no lo manda -- eso ya prueba que no es
// requisito) ni tiene seguimiento posterior.
test("técnico sin accesoTerapiaI131 NO puede crear una Dosis de barrido corporal", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), i131Base("i131_dosis_barrido", {
      usuarioEmail: PERSONAS.tecnicoA.email, actividadAdministrada: 10, unidadActividad: "mCi",
    }))
  );
});

test("Dosis de barrido corporal con unidadActividad 'uCi' (en vez de 'mCi') es rechazada, aunque tenga el permiso -- el bug real que motivó este fix", async () => {
  await loguearComo(PERSONAS.admin);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), i131Base("i131_dosis_barrido", {
      usuarioEmail: PERSONAS.admin.email, actividadAdministrada: 10000, unidadActividad: "uCi",
    }))
  );
});

test("control positivo: técnico CON accesoTerapiaI131 SÍ puede crear una Dosis de barrido corporal", async () => {
  await loguearComo(PERSONAS.admin);
  await setDoc(doc(db, "roles", PERSONAS.tecnicoA.email), { accesoTerapiaI131: true }, { merge: true });

  await loguearComo(PERSONAS.tecnicoA);
  const ref = await addDoc(collection(db, "actas"), i131Base("i131_dosis_barrido", {
    usuarioEmail: PERSONAS.tecnicoA.email, actividadAdministrada: 10, unidadActividad: "mCi", sinExtraccionVial: true,
  }));
  const snap = await getDoc(ref);
  assert.ok(snap.exists());
  assert.equal(snap.data().dosisActaId, undefined);

  await loguearComo(PERSONAS.admin);
  await setDoc(doc(db, "roles", PERSONAS.tecnicoA.email), { accesoTerapiaI131: false }, { merge: true });
});

test("control positivo: admin SÍ puede crear una Dosis de barrido corporal sin el flag", async () => {
  await loguearComo(PERSONAS.admin);
  const ref = await addDoc(collection(db, "actas"), i131Base("i131_dosis_barrido", {
    sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email, actividadAdministrada: 10, unidadActividad: "mCi", sinExtraccionVial: true,
  }));
  const snap = await getDoc(ref);
  assert.ok(snap.exists());
});

// Vínculo lote-paciente (Dosis ablativa/Dosis terapéutica/Dosis de barrido
// corporal, Pablo 1/10): hasta ahora la extracción real de Parte A
// (i131_extraccion) y la dosis administrada en Libro 2 eran dos registros
// sin ningún vínculo real -- sólo correlacionados a ojo por dos strings
// libres sin validar. extraccionId vive en la acta de Libro 2 (create-only,
// se crea DESPUÉS de la extracción real) y apunta hacia atrás a la
// extracción ya existente. XOR obligatorio con sinExtraccionVial (cápsula
// sellada, caso real que no pasa por Stock de viales) -- mismo criterio que
// sinRadiofarmaco/confirmoSinEgreso: nunca los dos juntos, nunca ninguno.
test("Dosis terapéutica de I-131 sin extraccionId ni sinExtraccionVial es rechazada (XOR obligatorio)", async () => {
  await loguearComo(PERSONAS.admin);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), i131Base("i131_dosis", {
      usuarioEmail: PERSONAS.admin.email, actividadAdministrada: 10, unidadActividad: "mCi", lote: "I131-TEST",
    }))
  );
});

test("Dosis ablativa de I-131 sin extraccionId ni sinExtraccionVial es rechazada", async () => {
  await loguearComo(PERSONAS.admin);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), i131Base("i131_ablativa", {
      usuarioEmail: PERSONAS.admin.email, actividadAdministrada: 150, unidadActividad: "mCi", lote: "I131-TEST",
    }))
  );
});

test("Dosis de barrido corporal sin extraccionId ni sinExtraccionVial es rechazada", async () => {
  await loguearComo(PERSONAS.admin);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), i131Base("i131_dosis_barrido", {
      usuarioEmail: PERSONAS.admin.email, actividadAdministrada: 10, unidadActividad: "mCi",
    }))
  );
});

test("Dosis terapéutica de I-131 con extraccionId Y sinExtraccionVial juntos es rechazada", async () => {
  await loguearComo(PERSONAS.admin);
  const v = await addDoc(collection(db, "actas"), vialBase({ sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email, lote: "VINC-1" }));
  const ext = await addDoc(collection(db, "actas"), extraccionBase(v.id, { sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email }));
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), i131Base("i131_dosis", {
      usuarioEmail: PERSONAS.admin.email, actividadAdministrada: 10, unidadActividad: "mCi", lote: "I131-TEST",
      extraccionId: ext.id, sinExtraccionVial: true,
    }))
  );
});

test("Dosis terapéutica de I-131 con extraccionId apuntando a un id inexistente es rechazada", async () => {
  await loguearComo(PERSONAS.admin);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), i131Base("i131_dosis", {
      usuarioEmail: PERSONAS.admin.email, actividadAdministrada: 10, unidadActividad: "mCi", lote: "I131-TEST",
      extraccionId: "no-existe-123",
    }))
  );
});

test("Dosis terapéutica de I-131 con extraccionId apuntando a un acta que NO es i131_extraccion es rechazada", async () => {
  await loguearComo(PERSONAS.admin);
  // Un vial (i131_vial) existe como documento real, pero no es una
  // extracción -- vinculoExtraccionI131Valido tiene que distinguir "existe"
  // de "es del tipo correcto" (get().data.tipo), no sólo exists().
  const v = await addDoc(collection(db, "actas"), vialBase({ sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email, lote: "VINC-2" }));
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), i131Base("i131_dosis", {
      usuarioEmail: PERSONAS.admin.email, actividadAdministrada: 10, unidadActividad: "mCi", lote: "I131-TEST",
      extraccionId: v.id,
    }))
  );
});

test("control positivo: Dosis terapéutica de I-131 con extraccionId de una extracción real es aceptada", async () => {
  await loguearComo(PERSONAS.admin);
  const v = await addDoc(collection(db, "actas"), vialBase({ sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email, lote: "VINC-3" }));
  const ext = await addDoc(collection(db, "actas"), extraccionBase(v.id, { sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email }));
  const ref = await addDoc(collection(db, "actas"), i131Base("i131_dosis", {
    sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email, actividadAdministrada: 10, unidadActividad: "mCi", lote: "I131-TEST",
    extraccionId: ext.id,
  }));
  const snap = await getDoc(ref);
  assert.equal(snap.data().extraccionId, ext.id);
});

test("control positivo: Dosis ablativa de I-131 con extraccionId de una extracción real es aceptada", async () => {
  await loguearComo(PERSONAS.admin);
  const v = await addDoc(collection(db, "actas"), vialBase({ sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email, lote: "VINC-4" }));
  const ext = await addDoc(collection(db, "actas"), extraccionBase(v.id, { sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email }));
  const ref = await addDoc(collection(db, "actas"), i131Base("i131_ablativa", {
    sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email, actividadAdministrada: 150, unidadActividad: "mCi", lote: "I131-TEST",
    extraccionId: ext.id,
  }));
  const snap = await getDoc(ref);
  assert.equal(snap.data().extraccionId, ext.id);
});

test("control positivo: Dosis de barrido corporal con extraccionId de una extracción real es aceptada", async () => {
  await loguearComo(PERSONAS.admin);
  const v = await addDoc(collection(db, "actas"), vialBase({ sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email, lote: "VINC-5" }));
  const ext = await addDoc(collection(db, "actas"), extraccionBase(v.id, { sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email }));
  const ref = await addDoc(collection(db, "actas"), i131Base("i131_dosis_barrido", {
    sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email, actividadAdministrada: 10, unidadActividad: "mCi",
    extraccionId: ext.id,
  }));
  const snap = await getDoc(ref);
  assert.equal(snap.data().extraccionId, ext.id);
});

test("control positivo: admin SÍ puede crear un Centellograma de I-131, vinculado a una dosis", async () => {
  await loguearComo(PERSONAS.admin);
  const dosisRef = await addDoc(collection(db, "actas"), i131Base("i131_dosis", {
    sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email, actividadAdministrada: 10, unidadActividad: "mCi", lote: "I131-TEST", sinExtraccionVial: true,
  }));
  const ref = await addDoc(collection(db, "actas"), i131Base("i131_centellograma", {
    sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email, actividadAdministrada: 90, unidadActividad: "uCi", dosisActaId: dosisRef.id,
  }));
  const snap = await getDoc(ref);
  assert.equal(snap.data().dosisActaId, dosisRef.id);
});

test("control positivo: admin SÍ puede crear un registro de Captación y Centellograma de I-131", async () => {
  await loguearComo(PERSONAS.admin);
  const ref = await addDoc(collection(db, "actas"), i131Base("i131_captacion_centellograma", {
    sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email, actividadAdministrada: 100, unidadActividad: "uCi",
  }));
  const snap = await getDoc(ref);
  assert.ok(snap.exists());
});

// Stock de viales I-131 (espacio de cálculo, Parte A): a diferencia del
// resto de las actas, acá ni la LECTURA queda abierta a cualquier técnico de
// la sede -- hace falta tieneAccesoI131() también (ver esTipoStockI131 y el
// allow read de /actas). "extraccion" no exige medicoResponsable ni farmId,
// pero sí una lista `viales` no vacía y los dos campos de actividad
// (calculada y medida, siempre por separado).
function vialBase(overrides = {}) {
  return {
    tipo: "i131_vial", fecha: serverTimestamp(), sedeId: SEDE_A,
    lote: "TEST-VIAL-1", categoria: "terapeutico", fechaCalibracion: new Date(),
    actividadCalibrada: 1000, volumenInicial: 10,
    ...overrides,
  };
}

function extraccionBase(vialId, overrides = {}) {
  return {
    tipo: "i131_extraccion", fecha: serverTimestamp(), sedeId: SEDE_A,
    viales: [{ vialId, mlExtraidos: 1 }],
    actividadCalculada: 90, actividadMedida: 88,
    ...overrides,
  };
}

// Regresión: addActaI131Vial/addActaI131Extraccion pasaban antes por
// crearActaConFicha (misma función que los 6 tipos de registro de paciente),
// que siempre intentaba escribir un marcador en fichasUsadas usando
// data.pacienteFicha/fichaIntentoNro -- campos que un vial/extracción nunca
// tienen. El SDK cliente rechaza cualquier set() con un campo undefined
// antes de llegar al servidor, así que esto nunca lo hubiera atrapado un
// test contra addDoc crudo (como el resto de este archivo): hace falta
// llamar la función real de src/ para reproducirlo.
test("addActaI131Vial (servicio real) no falla por pacienteFicha undefined", async () => {
  await loguearComo(PERSONAS.admin);
  // Sede de trabajo del admin (2026-11-04): SEDE_A (propia), antes SEDE_B
  // -- era incidental, el punto del test no tiene nada que ver con sede.
  await addActaI131Vial(vialBase({ sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email, lote: "REGRESION-VIAL" }));
});

test("addActaI131Extraccion (servicio real) no falla por pacienteFicha undefined", async () => {
  await loguearComo(PERSONAS.admin);
  // Sede de trabajo del admin (2026-11-04): SEDE_A (propia), antes SEDE_B.
  const v = await addDoc(collection(db, "actas"), vialBase({ sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email, lote: "REGRESION-EXT" }));
  await addActaI131Extraccion(extraccionBase(v.id, { sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email }));
});

// Dilución (25/11, Pablo) -- volumenAlicuota/volumenDiluyente son 2 campos
// NUEVOS que el cliente agrega al payload de i131_vial (ver TabStockViales
// #guardarVial). La regla de i131_vial (firestore.rules:822-828) exige
// campos obligatorios, NUNCA usa hasOnly()/hasAll() -- así que acepta estos
// 2 campos extra sin que haya hecho falta tocar la regla. Este test lo
// confirma contra la regla real, no sólo por lectura de código.
test("i131_vial con volumenAlicuota y volumenDiluyente (dilución) -- se acepta igual, sin tocar la regla", async () => {
  await loguearComo(PERSONAS.admin);
  const ref = await addDoc(collection(db, "actas"), vialBase({
    sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email, lote: "TEST-DILUCION",
    volumenInicial: 100.61, volumenAlicuota: 0.61, volumenDiluyente: 100,
  }));
  const snap = await getDoc(ref);
  assert.equal(snap.data().volumenInicial, 100.61);
  assert.equal(snap.data().volumenAlicuota, 0.61);
  assert.equal(snap.data().volumenDiluyente, 100);
});

test("técnico sin accesoTerapiaI131 NO puede crear un vial de I-131", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), vialBase({ usuarioEmail: PERSONAS.tecnicoA.email }))
  );
});

test("control positivo: admin SÍ puede crear un vial de I-131", async () => {
  await loguearComo(PERSONAS.admin);
  // SEDE_B incidental -- el punto es el bypass de accesoTerapiaI131, ver
  // nota igual en las pruebas "sin el flag" de arriba.
  const ref = await addDoc(collection(db, "actas"), vialBase({ sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email }));
  const snap = await getDoc(ref);
  assert.ok(snap.exists());
});

test("vial de I-131 con actividadCalibrada 0 es rechazado (incluso siendo admin)", async () => {
  await loguearComo(PERSONAS.admin);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), vialBase({ sedeId: SEDE_B, usuarioEmail: PERSONAS.admin.email, actividadCalibrada: 0 }))
  );
});

test("técnico sin accesoTerapiaI131 NO puede LEER un vial de I-131 de su propia sede", async () => {
  await loguearComo(PERSONAS.admin);
  const ref = await addDoc(collection(db, "actas"), vialBase({ usuarioEmail: PERSONAS.admin.email }));

  await loguearComo(PERSONAS.tecnicoA); // sede central == SEDE_A
  await assertPermissionDenied(() => getDoc(ref));
});

test("control positivo: técnico CON accesoTerapiaI131 SÍ puede crear y leer un vial de su sede", async () => {
  await loguearComo(PERSONAS.admin);
  await setDoc(doc(db, "roles", PERSONAS.tecnicoA.email), { accesoTerapiaI131: true }, { merge: true });

  await loguearComo(PERSONAS.tecnicoA);
  const ref = await addDoc(collection(db, "actas"), vialBase({ usuarioEmail: PERSONAS.tecnicoA.email }));
  const snap = await getDoc(ref);
  assert.ok(snap.exists());

  await loguearComo(PERSONAS.admin);
  await setDoc(doc(db, "roles", PERSONAS.tecnicoA.email), { accesoTerapiaI131: false }, { merge: true });
});

test("técnico sin accesoTerapiaI131 NO puede crear una extracción de I-131", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), extraccionBase("vial-inexistente", { usuarioEmail: PERSONAS.tecnicoA.email }))
  );
});

test("extracción de I-131 sin viales (lista vacía) es rechazada, aunque sea admin", async () => {
  await loguearComo(PERSONAS.admin);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), extraccionBase("x", { usuarioEmail: PERSONAS.admin.email, viales: [] }))
  );
});

test("extracción de I-131 sin actividadMedida es rechazada, aunque sea admin", async () => {
  await loguearComo(PERSONAS.admin);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), {
      tipo: "i131_extraccion", fecha: serverTimestamp(), sedeId: SEDE_A,
      usuarioEmail: PERSONAS.admin.email,
      viales: [{ vialId: "x", mlExtraidos: 1 }], actividadCalculada: 90,
      // actividadMedida deliberadamente ausente (no "undefined" -- el SDK
      // rechaza esa key antes de llegar al servidor con un error distinto).
    })
  );
});

test("control positivo: admin SÍ puede crear una extracción de I-131 combinando dos viales", async () => {
  await loguearComo(PERSONAS.admin);
  // SEDE_B incidental -- el punto real es combinar dos viales, no la sede.
  const v1 = await addDoc(collection(db, "actas"), vialBase({ sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email, lote: "V1" }));
  const v2 = await addDoc(collection(db, "actas"), vialBase({ sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email, lote: "V2" }));
  const ref = await addDoc(collection(db, "actas"), extraccionBase(v1.id, {
    sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email,
    viales: [{ vialId: v1.id, mlExtraidos: 1 }, { vialId: v2.id, mlExtraidos: 0.5 }],
    vialIds: [v1.id, v2.id],
  }));
  const snap = await getDoc(ref);
  assert.equal(snap.data().viales.length, 2);
});

// Un vial anulado no puede recibir extracciones nuevas (vialesI131NoAnulados)
// -- ver nota larga en firestore.rules. anularActaTransaction crea el
// marcador con id determinístico anula_${vialId}, mismo mecanismo que el
// resto de las actas.
test("extracción de I-131 sobre un vial anulado es rechazada, aunque sea admin", async () => {
  await loguearComo(PERSONAS.admin);
  // Sede de trabajo del admin (2026-11-04): SEDE_A (propia) -- incidental,
  // el punto real es el vial anulado, no la sede.
  const v = await addDoc(collection(db, "actas"), vialBase({ sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email, lote: "ANULADO-1" }));
  await setDoc(doc(db, "actas", `anula_${v.id}`), {
    tipo: "anulacion", anulaId: v.id, sedeId: SEDE_A, fecha: serverTimestamp(),
    motivo: "Test", usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin",
  });
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), extraccionBase(v.id, { sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email }))
  );
});

test("extracción de I-131 combinando dos viales donde UNO está anulado es rechazada", async () => {
  await loguearComo(PERSONAS.admin);
  // Sede de trabajo del admin (2026-11-04): SEDE_A (propia), incidental.
  const v1 = await addDoc(collection(db, "actas"), vialBase({ sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email, lote: "OK-1" }));
  const v2 = await addDoc(collection(db, "actas"), vialBase({ sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email, lote: "ANULADO-2" }));
  await setDoc(doc(db, "actas", `anula_${v2.id}`), {
    tipo: "anulacion", anulaId: v2.id, sedeId: SEDE_A, fecha: serverTimestamp(),
    motivo: "Test", usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin",
  });
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), extraccionBase(v1.id, {
      sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email,
      viales: [{ vialId: v1.id, mlExtraidos: 1 }, { vialId: v2.id, mlExtraidos: 0.5 }],
      vialIds: [v1.id, v2.id],
    }))
  );
});

test("extracción de I-131 con más de 4 viales combinados es rechazada (tope fijo)", async () => {
  await loguearComo(PERSONAS.admin);
  // Sede de trabajo del admin (2026-11-04): SEDE_A (propia), incidental.
  const viales = [];
  for (let i = 0; i < 5; i++) {
    viales.push(await addDoc(collection(db, "actas"), vialBase({ sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email, lote: `TOPE-${i}` })));
  }
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), extraccionBase(viales[0].id, {
      sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email,
      viales: viales.map((v) => ({ vialId: v.id, mlExtraidos: 0.5 })),
      vialIds: viales.map((v) => v.id),
    }))
  );
});

test("control positivo: extracción de I-131 combinando 4 viales (el tope) es aceptada", async () => {
  await loguearComo(PERSONAS.admin);
  // SEDE_B incidental -- el punto real es el tope de 4 viales, no la sede.
  const viales = [];
  for (let i = 0; i < 4; i++) {
    viales.push(await addDoc(collection(db, "actas"), vialBase({ sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email, lote: `CUATRO-${i}` })));
  }
  const ref = await addDoc(collection(db, "actas"), extraccionBase(viales[0].id, {
    sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email,
    viales: viales.map((v) => ({ vialId: v.id, mlExtraidos: 0.5 })),
    vialIds: viales.map((v) => v.id),
  }));
  const snap = await getDoc(ref);
  assert.equal(snap.data().viales.length, 4);
});

// Stock diagnóstico (Parte B): mismo tipo i131_vial, distinguido sólo por
// `categoria` -- no hay tipo de acta aparte, así que lo único que hace falta
// probar acá es que la regla exige un valor válido de la lista.
test("vial de I-131 sin categoria es rechazado (incluso siendo admin)", async () => {
  await loguearComo(PERSONAS.admin);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), {
      tipo: "i131_vial", fecha: serverTimestamp(), sedeId: SEDE_B,
      usuarioEmail: PERSONAS.admin.email, lote: "SIN-CATEGORIA",
      fechaCalibracion: new Date(), actividadCalibrada: 10, volumenInicial: 100,
    })
  );
});

test("vial de I-131 con categoria inválida es rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), vialBase({ sedeId: SEDE_B, usuarioEmail: PERSONAS.admin.email, categoria: "otra" }))
  );
});

test("control positivo: admin SÍ puede crear un vial de I-131 categoría diagnóstico", async () => {
  await loguearComo(PERSONAS.admin);
  // SEDE_B incidental -- el punto real es categoria: "diagnostico", no la sede.
  const ref = await addDoc(collection(db, "actas"), vialBase({
    sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email, categoria: "diagnostico", actividadCalibrada: 10, volumenInicial: 100,
  }));
  const snap = await getDoc(ref);
  assert.equal(snap.data().categoria, "diagnostico");
});

// =====================================================================
// Stock madre/hijo I-131 (28/11, Pablo -- Etapa 1 del plan madre/hijo) --
// madre con `forma` ('solucion'|'capsula'), hijo con `madreId` (siempre
// diagnóstico, D14), preparación con id determinístico prep_<hijoId>
// escrita en el MISMO batch que el hijo (atomicidad), cascada de
// anulación en los dos sentidos (D1 + su inverso), y uso único de
// cápsula reusando intentoHabilitado()/usoAnuladoDosisUnica con prefijo
// 'capsula_' (mismo patrón que mibg_/lote_, sin tocar esas funciones).
//
// No-regresión (ya cubierta por tests existentes en este archivo, no
// duplicada acá): "control positivo: admin SÍ puede crear un vial de
// I-131" (línea ~1743, vial SIN forma/madreId/proveedor -- payload real
// de TabStockViales.jsx:224-253) y "addActaI131Extraccion (servicio
// real) no falla..." (línea ~1711, extracción SIN hijoId/usoCapsulaDe --
// payload real de VialDetalle#guardarExtraccion). Las dos siguen
// aceptándose sin cambios con la regla nueva.
function madreBase(overrides = {}) {
  return {
    tipo: "i131_vial", fecha: serverTimestamp(), sedeId: SEDE_A,
    lote: "TEST-MADRE", categoria: "terapeutico", fechaCalibracion: new Date(),
    actividadCalibrada: 1000, forma: "solucion", volumenInicial: 10, proveedor: "IPEN",
    ...overrides,
  };
}
function capsulaBase(overrides = {}) {
  return {
    tipo: "i131_vial", fecha: serverTimestamp(), sedeId: SEDE_A,
    lote: "TEST-CAPSULA", categoria: "terapeutico", fechaCalibracion: new Date(),
    actividadCalibrada: 1000, forma: "capsula", proveedor: "Lab",
    ...overrides,
  };
}
// Hijo + su preparación en UN SOLO writeBatch -- mismo patrón que haría
// el cliente real (doc(actasCol) antes de escribir, para poder armar el
// id determinístico prep_<hijoId> de la preparación). El hijo lleva
// forma:'solucion' a propósito (es conceptualmente una solución diluida,
// ver plan) -- necesario para que D5 (hijo de hijo) tenga algo real que
// rechazar en el test correspondiente.
// actividadCalibrada (hijo) == actividadCalculada (prep) == 90 y
// volumenInicial calculado (nunca hardcodeado) por default -- para que la
// FIXTURE misma sea consistente con los 2 controles de Etapa 1b (cota de
// actividad ±50% y volumenInicial==alicuota+diluyente). Los tests que
// quieren romper esa consistencia a propósito la pisan vía overrides.
async function crearHijoConPreparacion({ madreId, mlExtraidos = 0.61, volumenDiluyente = 100, overridesHijo = {}, overridesPrep = {}, usuarioEmail }) {
  const hijoRef = doc(collection(db, "actas"));
  const prepRef = doc(db, "actas", `prep_${hijoRef.id}`);
  const batch = writeBatch(db);
  const volumenInicial = Math.round((mlExtraidos + volumenDiluyente) * 1000) / 1000;
  batch.set(hijoRef, {
    tipo: "i131_vial", fecha: serverTimestamp(), sedeId: SEDE_A, usuarioEmail,
    lote: "TEST-HIJO", categoria: "diagnostico", fechaCalibracion: new Date(),
    actividadCalibrada: 90, forma: "solucion", volumenInicial, volumenAlicuota: mlExtraidos, volumenDiluyente,
    madreId,
    ...overridesHijo,
  });
  batch.set(prepRef, {
    tipo: "i131_extraccion", fecha: serverTimestamp(), sedeId: SEDE_A, usuarioEmail,
    viales: [{ vialId: madreId, mlExtraidos }], actividadCalculada: 90, actividadMedida: 88, hijoId: hijoRef.id,
    ...overridesPrep,
  });
  await batch.commit();
  return { hijoRef, prepRef };
}

test("stock madre con 'forma' pero SIN proveedor -- rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  const { proveedor: _proveedor, ...sinProveedor } = madreBase({ usuarioEmail: PERSONAS.admin.email, lote: "SIN-PROVEEDOR" });
  await assertPermissionDenied(() => addDoc(collection(db, "actas"), sinProveedor));
});

test("control positivo: stock hijo + su preparación en el MISMO batch -- se aceptan juntos (atomicidad)", async () => {
  await loguearComo(PERSONAS.admin);
  const madreRef = await addDoc(collection(db, "actas"), madreBase({ usuarioEmail: PERSONAS.admin.email, lote: "TEST-MADRE-1" }));
  const { hijoRef } = await crearHijoConPreparacion({ madreId: madreRef.id, usuarioEmail: PERSONAS.admin.email });
  const snap = await getDoc(hijoRef);
  assert.ok(snap.exists());
  // control positivo adicional (hijo con 'forma' y SIN proveedor -- excepción por madreId).
  assert.equal(snap.data().proveedor, undefined);
});

test("stock hijo SIN su preparación en el mismo batch -- rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  const madreRef = await addDoc(collection(db, "actas"), madreBase({ usuarioEmail: PERSONAS.admin.email, lote: "TEST-MADRE-2" }));
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), {
      tipo: "i131_vial", fecha: serverTimestamp(), sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email,
      lote: "TEST-HIJO-2", categoria: "diagnostico", fechaCalibracion: new Date(), actividadCalibrada: 5,
      forma: "solucion", volumenInicial: 100.61, volumenAlicuota: 0.61, volumenDiluyente: 100, madreId: madreRef.id,
    })
  );
});

test("preparación de stock hijo HUÉRFANA (sin que exista el hijo real) -- rechazada", async () => {
  await loguearComo(PERSONAS.admin);
  const madreRef = await addDoc(collection(db, "actas"), madreBase({ usuarioEmail: PERSONAS.admin.email, lote: "TEST-MADRE-3" }));
  const hijoIdFalso = doc(collection(db, "actas")).id; // nunca se escribe
  await assertPermissionDenied(() =>
    setDoc(doc(db, "actas", `prep_${hijoIdFalso}`), {
      tipo: "i131_extraccion", fecha: serverTimestamp(), sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email,
      viales: [{ vialId: madreRef.id, mlExtraidos: 0.61 }], actividadCalculada: 90, actividadMedida: 88, hijoId: hijoIdFalso,
    })
  );
});

test("un stock hijo no puede ser madre de otro stock hijo (D5)", async () => {
  await loguearComo(PERSONAS.admin);
  const madreRef = await addDoc(collection(db, "actas"), madreBase({ usuarioEmail: PERSONAS.admin.email, lote: "D5-MADRE" }));
  const { hijoRef: hijo1Ref } = await crearHijoConPreparacion({ madreId: madreRef.id, usuarioEmail: PERSONAS.admin.email });
  await assertPermissionDenied(() => crearHijoConPreparacion({ madreId: hijo1Ref.id, usuarioEmail: PERSONAS.admin.email }));
});

test("stock hijo contra un madre ANULADO -- rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  const madreRef = await addDoc(collection(db, "actas"), madreBase({ usuarioEmail: PERSONAS.admin.email, lote: "ANULADO-MADRE" }));
  await setDoc(doc(db, "actas", `anula_${madreRef.id}`), {
    tipo: "anulacion", anulaId: madreRef.id, sedeId: SEDE_A, fecha: serverTimestamp(),
    motivo: "Test", usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin",
  });
  await assertPermissionDenied(() => crearHijoConPreparacion({ madreId: madreRef.id, usuarioEmail: PERSONAS.admin.email }));
});

test("stock hijo con categoria distinta de 'diagnostico' -- rechazado (D14)", async () => {
  await loguearComo(PERSONAS.admin);
  const madreRef = await addDoc(collection(db, "actas"), madreBase({ usuarioEmail: PERSONAS.admin.email, lote: "D14-MADRE" }));
  await assertPermissionDenied(() =>
    crearHijoConPreparacion({ madreId: madreRef.id, usuarioEmail: PERSONAS.admin.email, overridesHijo: { categoria: "terapeutico" } })
  );
});

test("anular SÓLO la preparación de un stock hijo (sin anular el hijo) -- rechazado (D1)", async () => {
  await loguearComo(PERSONAS.admin);
  const madreRef = await addDoc(collection(db, "actas"), madreBase({ usuarioEmail: PERSONAS.admin.email, lote: "TEST-MADRE-4" }));
  const { prepRef } = await crearHijoConPreparacion({ madreId: madreRef.id, usuarioEmail: PERSONAS.admin.email });
  await assertPermissionDenied(() =>
    setDoc(doc(db, "actas", `anula_${prepRef.id}`), {
      tipo: "anulacion", anulaId: prepRef.id, sedeId: SEDE_A, fecha: serverTimestamp(),
      motivo: "Test", usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin",
    })
  );
});

test("anular SÓLO el hijo (sin anular su preparación) -- rechazado (D1, sentido inverso)", async () => {
  await loguearComo(PERSONAS.admin);
  const madreRef = await addDoc(collection(db, "actas"), madreBase({ usuarioEmail: PERSONAS.admin.email, lote: "TEST-MADRE-5" }));
  const { hijoRef } = await crearHijoConPreparacion({ madreId: madreRef.id, usuarioEmail: PERSONAS.admin.email });
  await assertPermissionDenied(() =>
    setDoc(doc(db, "actas", `anula_${hijoRef.id}`), {
      tipo: "anulacion", anulaId: hijoRef.id, sedeId: SEDE_A, fecha: serverTimestamp(),
      motivo: "Test", usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin",
    })
  );
});

test("control positivo: anular el hijo + su preparación juntos en el MISMO batch -- aceptado", async () => {
  await loguearComo(PERSONAS.admin);
  const madreRef = await addDoc(collection(db, "actas"), madreBase({ usuarioEmail: PERSONAS.admin.email, lote: "TEST-MADRE-6" }));
  const { hijoRef, prepRef } = await crearHijoConPreparacion({ madreId: madreRef.id, usuarioEmail: PERSONAS.admin.email });
  const batch = writeBatch(db);
  batch.set(doc(db, "actas", `anula_${hijoRef.id}`), {
    tipo: "anulacion", anulaId: hijoRef.id, sedeId: SEDE_A, fecha: serverTimestamp(),
    motivo: "Corrección", usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin",
  });
  batch.set(doc(db, "actas", `anula_${prepRef.id}`), {
    tipo: "anulacion", anulaId: prepRef.id, sedeId: SEDE_A, fecha: serverTimestamp(),
    motivo: "Corrección", usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin",
  });
  await batch.commit();
  const snap = await getDoc(doc(db, "actas", `anula_${hijoRef.id}`));
  assert.ok(snap.exists());
});

test("uso de stock hijo cápsula, intento 1 -- aceptado", async () => {
  await loguearComo(PERSONAS.admin);
  const capsulaRef = await addDoc(collection(db, "actas"), capsulaBase({ usuarioEmail: PERSONAS.admin.email, lote: "CAPSULA-1" }));
  const usoRef = doc(db, "actas", `capsula_${capsulaRef.id}_1`);
  await setDoc(usoRef, {
    tipo: "i131_extraccion", fecha: serverTimestamp(), sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email,
    viales: [{ vialId: capsulaRef.id }], actividadCalculada: 1000, actividadMedida: 980,
    usoCapsulaDe: capsulaRef.id, intentoNro: "1",
  });
  const snap = await getDoc(usoRef);
  assert.ok(snap.exists());
});

test("uso de cápsula, intento 2 SIN anular el intento 1 -- rechazado (doble uso)", async () => {
  await loguearComo(PERSONAS.admin);
  const capsulaRef = await addDoc(collection(db, "actas"), capsulaBase({ usuarioEmail: PERSONAS.admin.email, lote: "CAPSULA-2" }));
  await setDoc(doc(db, "actas", `capsula_${capsulaRef.id}_1`), {
    tipo: "i131_extraccion", fecha: serverTimestamp(), sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email,
    viales: [{ vialId: capsulaRef.id }], actividadCalculada: 1000, actividadMedida: 980,
    usoCapsulaDe: capsulaRef.id, intentoNro: "1",
  });
  await assertPermissionDenied(() =>
    setDoc(doc(db, "actas", `capsula_${capsulaRef.id}_2`), {
      tipo: "i131_extraccion", fecha: serverTimestamp(), sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email,
      viales: [{ vialId: capsulaRef.id }], actividadCalculada: 1000, actividadMedida: 980,
      usoCapsulaDe: capsulaRef.id, intentoNro: "2",
    })
  );
});

test("anular el uso de cápsula (intento 1) habilita el intento 2", async () => {
  await loguearComo(PERSONAS.admin);
  const capsulaRef = await addDoc(collection(db, "actas"), capsulaBase({ usuarioEmail: PERSONAS.admin.email, lote: "CAPSULA-3" }));
  await setDoc(doc(db, "actas", `capsula_${capsulaRef.id}_1`), {
    tipo: "i131_extraccion", fecha: serverTimestamp(), sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email,
    viales: [{ vialId: capsulaRef.id }], actividadCalculada: 1000, actividadMedida: 980,
    usoCapsulaDe: capsulaRef.id, intentoNro: "1",
  });
  await setDoc(doc(db, "actas", `anula_capsula_${capsulaRef.id}_1`), {
    tipo: "anulacion", anulaId: `capsula_${capsulaRef.id}_1`, sedeId: SEDE_A, fecha: serverTimestamp(),
    motivo: "Test, se recarga", usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin",
  });
  const uso2Ref = doc(db, "actas", `capsula_${capsulaRef.id}_2`);
  await setDoc(uso2Ref, {
    tipo: "i131_extraccion", fecha: serverTimestamp(), sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email,
    viales: [{ vialId: capsulaRef.id }], actividadCalculada: 1000, actividadMedida: 980,
    usoCapsulaDe: capsulaRef.id, intentoNro: "2",
  });
  const snap = await getDoc(uso2Ref);
  assert.ok(snap.exists());
});

test("uso de cápsula sobre un vial con forma distinta de 'capsula' -- rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  const madreRef = await addDoc(collection(db, "actas"), madreBase({ usuarioEmail: PERSONAS.admin.email, lote: "NO-CAPSULA" }));
  await assertPermissionDenied(() =>
    setDoc(doc(db, "actas", `capsula_${madreRef.id}_1`), {
      tipo: "i131_extraccion", fecha: serverTimestamp(), sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email,
      viales: [{ vialId: madreRef.id }], actividadCalculada: 1000, actividadMedida: 980,
      usoCapsulaDe: madreRef.id, intentoNro: "1",
    })
  );
});

// D13: la dosis del paciente se vincula al USO de la cápsula (no a la
// preparación) por extraccionId -- vinculoExtraccionI131Valido (firestore.
// rules:627-632) sólo exige exists()+tipo=='i131_extraccion', nunca
// mlExtraidos/viales/sedeId -- confirmado que una extracción de cápsula
// (sin mlExtraidos) pasa sin que haga falta tocar la regla.
test("D13: una extracción de cápsula (sin mlExtraidos) se vincula desde una dosis ablativa por extraccionId", async () => {
  await loguearComo(PERSONAS.admin);
  const capsulaRef = await addDoc(collection(db, "actas"), capsulaBase({ usuarioEmail: PERSONAS.admin.email, lote: "CAPSULA-D13" }));
  const usoRef = doc(db, "actas", `capsula_${capsulaRef.id}_1`);
  await setDoc(usoRef, {
    tipo: "i131_extraccion", fecha: serverTimestamp(), sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email,
    viales: [{ vialId: capsulaRef.id }], actividadCalculada: 1000, actividadMedida: 980,
    usoCapsulaDe: capsulaRef.id, intentoNro: "1",
  });
  const ref = await addDoc(collection(db, "actas"), {
    tipo: "i131_ablativa", fecha: serverTimestamp(), sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email,
    pacienteFicha: fichaDePrueba(), fichaIntentoNro: "1", pacienteNombre: "Paciente Cápsula", pacienteDni: "30999888",
    actividadAdministrada: 100, unidadActividad: "mCi", lote: "CAPSULA-D13",
    extraccionId: usoRef.id,
  });
  const snap = await getDoc(ref);
  assert.ok(snap.exists());
});

// Etapa B1 (29/11, Pablo aprobó tocar firestore.rules LOCAL -- plan
// "propuesta B atómica" de stock madre/hijo I-131): uso de cápsula + dosis
// de paciente + fichasUsadas en un SOLO writeBatch plano, con extraccionId
// apuntando al uso que se crea en ESE MISMO batch -- extraccionI131Valida
// ahora usa existsAfter/getAfter (ver firestore.rules) para poder validar
// esto. Mismo patrón de batch manual que crearHijoConPreparacion más
// arriba, pero con los 3 docs (uso + dosis + ficha) en vez de 2.
function fichaUsadaBase(sedeId, pacienteFicha, fichaIntentoNro, actaId, tipo) {
  return {
    pacienteFicha, pacienteFichaNum: parseInt(pacienteFicha, 10), fichaIntentoNro,
    pacienteNombre: "Paciente Batch B1", sedeId, actaId, tipo, fecha: serverTimestamp(),
  };
}
function batchUsoYDosis({ capsulaId, usuarioEmail, intentoNro = "1", extraccionIdOverride, tipoDosis = "i131_dosis_barrido" }) {
  const usoRef = doc(db, "actas", `capsula_${capsulaId}_${intentoNro}`);
  const dosisRef = doc(collection(db, "actas"));
  const pacienteFicha = fichaDePrueba();
  const fichaRef = doc(db, "fichasUsadas", `${SEDE_A}_${pacienteFicha}_1`);
  const batch = writeBatch(db);
  batch.set(usoRef, {
    tipo: "i131_extraccion", fecha: serverTimestamp(), sedeId: SEDE_A, usuarioEmail,
    viales: [{ vialId: capsulaId }], actividadCalculada: 100, actividadMedida: 98,
    usoCapsulaDe: capsulaId, intentoNro,
  });
  batch.set(dosisRef, {
    tipo: tipoDosis, fecha: serverTimestamp(), sedeId: SEDE_A, usuarioEmail,
    pacienteFicha, fichaIntentoNro: "1", pacienteNombre: "Paciente Batch B1", pacienteDni: "1",
    actividadAdministrada: 98, unidadActividad: "mCi",
    extraccionId: extraccionIdOverride !== undefined ? extraccionIdOverride : usoRef.id,
  });
  batch.set(fichaRef, fichaUsadaBase(SEDE_A, pacienteFicha, "1", dosisRef.id, tipoDosis));
  return { batch, usoRef, dosisRef, fichaRef };
}

test("B1(a): batch uso+dosis+ficha, extraccionId al uso creado en el MISMO batch -- ACEPTADO con TÉCNICO con accesoTerapiaI131", async () => {
  await loguearComo(PERSONAS.admin);
  await setDoc(doc(db, "roles", PERSONAS.tecnicoA.email), { accesoTerapiaI131: true }, { merge: true });

  // Cápsula creada POR el propio técnico (no por admin con usuarioEmail
  // ajeno) -- actaValida exige d.usuarioEmail == request.auth.token.email,
  // así que hay que crearla ya logueado como tecnicoA.
  await loguearComo(PERSONAS.tecnicoA);
  let capsulaRef;
  try {
    capsulaRef = await addDoc(collection(db, "actas"), capsulaBase({ usuarioEmail: PERSONAS.tecnicoA.email, lote: "B1-TEC" }));
    const { batch, dosisRef } = batchUsoYDosis({ capsulaId: capsulaRef.id, usuarioEmail: PERSONAS.tecnicoA.email });
    await batch.commit();
    const dosisSnap = await getDoc(dosisRef);
    assert.ok(dosisSnap.exists());
  } finally {
    // SIEMPRE se ejecuta, incluso si la aserción de arriba falla -- evita
    // dejar accesoTerapiaI131 pegado en `true` para el resto del archivo
    // (causa real de una falla en cascada encontrada al correr esto: un
    // test de permisos, mucho más abajo, dependía de que tecnicoA NO
    // tuviera el flag).
    await loguearComo(PERSONAS.admin);
    await setDoc(doc(db, "roles", PERSONAS.tecnicoA.email), { accesoTerapiaI131: false }, { merge: true });
  }
});

test("B1(a): mismo batch -- ACEPTADO con ADMIN (con sedeAuditando)", async () => {
  await loguearComo(PERSONAS.admin);
  await setSedeAuditando(PERSONAS.admin.email, SEDE_A);
  const capsulaRef = await addDoc(collection(db, "actas"), capsulaBase({ usuarioEmail: PERSONAS.admin.email, lote: "B1-ADMIN" }));
  const { batch, dosisRef } = batchUsoYDosis({ capsulaId: capsulaRef.id, usuarioEmail: PERSONAS.admin.email });
  await batch.commit();
  const dosisSnap = await getDoc(dosisRef);
  assert.ok(dosisSnap.exists());
});

test("B1(b): extraccionId apuntando a un id que NUNCA se crea (ni antes, ni en este batch) -- RECHAZADO", async () => {
  await loguearComo(PERSONAS.admin);
  await setSedeAuditando(PERSONAS.admin.email, SEDE_A);
  const capsulaRef = await addDoc(collection(db, "actas"), capsulaBase({ usuarioEmail: PERSONAS.admin.email, lote: "B1-INEXISTENTE" }));
  const { batch } = batchUsoYDosis({ capsulaId: capsulaRef.id, usuarioEmail: PERSONAS.admin.email, extraccionIdOverride: "este-id-nunca-se-crea-b1" });
  await assertPermissionDenied(() => batch.commit());
});

test("B1(c): extraccionId apunta a un doc creado en el MISMO batch pero de tipo distinto de i131_extraccion -- RECHAZADO", async () => {
  await loguearComo(PERSONAS.admin);
  await setSedeAuditando(PERSONAS.admin.email, SEDE_A);
  const capsulaRef = await addDoc(collection(db, "actas"), capsulaBase({ usuarioEmail: PERSONAS.admin.email, lote: "B1-TIPO-DISTINTO" }));
  // extraccionId apunta a un i131_vial nuevo, creado en el MISMO batch --
  // existsAfter() lo encuentra igual (se crea en este batch), pero
  // getAfter().data.tipo es 'i131_vial', no 'i131_extraccion'.
  const otroVialRef = doc(collection(db, "actas"));
  const { batch, dosisRef } = batchUsoYDosis({ capsulaId: capsulaRef.id, usuarioEmail: PERSONAS.admin.email, extraccionIdOverride: otroVialRef.id });
  batch.set(otroVialRef, vialBase({ usuarioEmail: PERSONAS.admin.email, lote: "B1-VIAL-EN-BATCH" }));
  await assertPermissionDenied(() => batch.commit());
  const dosisSnap = await getDoc(dosisRef);
  assert.ok(!dosisSnap.exists());
});

test("B1(d): intento n=2 mientras el intento 1 sigue activo y SIN anular -- RECHAZADO (batch completo, no sólo el uso)", async () => {
  await loguearComo(PERSONAS.admin);
  await setSedeAuditando(PERSONAS.admin.email, SEDE_A);
  const capsulaRef = await addDoc(collection(db, "actas"), capsulaBase({ usuarioEmail: PERSONAS.admin.email, lote: "B1-INTENTO2" }));
  const { batch: batch1 } = batchUsoYDosis({ capsulaId: capsulaRef.id, usuarioEmail: PERSONAS.admin.email });
  await batch1.commit(); // intento 1: queda activo, sin anular

  const { batch: batch2, dosisRef: dosisRef2 } = batchUsoYDosis({ capsulaId: capsulaRef.id, usuarioEmail: PERSONAS.admin.email, intentoNro: "2" });
  await assertPermissionDenied(() => batch2.commit());
  // El batch entero se cae -- la 2ª dosis tampoco quedó escrita.
  const dosis2Snap = await getDoc(dosisRef2);
  assert.ok(!dosis2Snap.exists());
});

test("B1(e): dos batches distintos al MISMO capsula_<vialId>_1 -- el segundo RECHAZADO (create-only)", async () => {
  await loguearComo(PERSONAS.admin);
  await setSedeAuditando(PERSONAS.admin.email, SEDE_A);
  const capsulaRef = await addDoc(collection(db, "actas"), capsulaBase({ usuarioEmail: PERSONAS.admin.email, lote: "B1-CHOQUE" }));
  const { batch: batch1 } = batchUsoYDosis({ capsulaId: capsulaRef.id, usuarioEmail: PERSONAS.admin.email });
  await batch1.commit(); // "técnico 1" -- gana la carrera

  // "técnico 2" -- mismo capsula_<id>_1 (no recalculó n a tiempo, caso de
  // 2 técnicos eligiendo la misma cápsula casi en simultáneo).
  const { batch: batch2, dosisRef: dosisRef2 } = batchUsoYDosis({ capsulaId: capsulaRef.id, usuarioEmail: PERSONAS.admin.email });
  await assertPermissionDenied(() => batch2.commit());
  const dosis2Snap = await getDoc(dosisRef2);
  assert.ok(!dosis2Snap.exists()); // pierde TODO el batch, no sólo el uso
});

// Etapa 1b (28/11, Pablo) -- tests negativos adicionales + los 2 controles
// opcionales (cota de actividad hijo/preparación, consistencia de
// volúmenes), aplicados tras verificar unidades y redondeo (ver informe).
test("preparación con mlExtraidos distinto del volumenAlicuota del hijo -- rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  const madreRef = await addDoc(collection(db, "actas"), madreBase({ usuarioEmail: PERSONAS.admin.email, lote: "1B-A" }));
  await assertPermissionDenied(() =>
    crearHijoConPreparacion({
      madreId: madreRef.id, mlExtraidos: 0.61, usuarioEmail: PERSONAS.admin.email,
      overridesPrep: { viales: [{ vialId: madreRef.id, mlExtraidos: 0.50 }] },
    })
  );
});

test("preparación con mlExtraidos == 0 (volumenAlicuota del hijo también 0) -- rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  const madreRef = await addDoc(collection(db, "actas"), madreBase({ usuarioEmail: PERSONAS.admin.email, lote: "1B-B" }));
  await assertPermissionDenied(() =>
    crearHijoConPreparacion({ madreId: madreRef.id, mlExtraidos: 0, usuarioEmail: PERSONAS.admin.email })
  );
});

// Ningún actor real puede escribir 2 sedeId distintos en el mismo batch --
// la regla general "cada acta va a la sede del propio actor" (actaValida,
// chequeo de arriba) ya lo bloquea antes de llegar a esta rama. Este test
// confirma el resultado (rechazado), aunque no aísla el chequeo nuevo del
// viejo -- no hay forma de aislarlo más (ver informe).
test("preparación de OTRA sede que el hijo -- rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  const madreRef = await addDoc(collection(db, "actas"), madreBase({ usuarioEmail: PERSONAS.admin.email, lote: "1B-C" }));
  await assertPermissionDenied(() =>
    crearHijoConPreparacion({
      madreId: madreRef.id, usuarioEmail: PERSONAS.admin.email,
      overridesPrep: { sedeId: SEDE_B },
    })
  );
});

test("stock hijo de OTRA sede que su madre -- rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  const madreRef = await addDoc(collection(db, "actas"), madreBase({ usuarioEmail: PERSONAS.admin.email, lote: "1B-D" }));
  await setDoc(doc(db, "roles", PERSONAS.tecnicoB.email), { accesoTerapiaI131: true }, { merge: true });

  await loguearComo(PERSONAS.tecnicoB);
  await assertPermissionDenied(() =>
    crearHijoConPreparacion({
      madreId: madreRef.id, usuarioEmail: PERSONAS.tecnicoB.email,
      overridesHijo: { sedeId: SEDE_B }, overridesPrep: { sedeId: SEDE_B },
    })
  );

  await loguearComo(PERSONAS.admin);
  await setDoc(doc(db, "roles", PERSONAS.tecnicoB.email), { accesoTerapiaI131: false }, { merge: true });
});

test("stock hijo cuyo madre tiene forma 'capsula' -- rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  const capsulaRef = await addDoc(collection(db, "actas"), capsulaBase({ usuarioEmail: PERSONAS.admin.email, lote: "1B-E" }));
  await assertPermissionDenied(() =>
    crearHijoConPreparacion({ madreId: capsulaRef.id, usuarioEmail: PERSONAS.admin.email })
  );
});

test("preparación de stock hijo con viales.size() == 2 -- rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  const madreRef = await addDoc(collection(db, "actas"), madreBase({ usuarioEmail: PERSONAS.admin.email, lote: "1B-F" }));
  await assertPermissionDenied(() =>
    crearHijoConPreparacion({
      madreId: madreRef.id, usuarioEmail: PERSONAS.admin.email,
      overridesPrep: { viales: [{ vialId: madreRef.id, mlExtraidos: 0.3 }, { vialId: madreRef.id, mlExtraidos: 0.31 }] },
    })
  );
});

test("preparación cuyo hijoId apunta a un hijo cuyo madreId es OTRO vial -- rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  const madre1Ref = await addDoc(collection(db, "actas"), madreBase({ usuarioEmail: PERSONAS.admin.email, lote: "1B-G1" }));
  const madre2Ref = await addDoc(collection(db, "actas"), madreBase({ usuarioEmail: PERSONAS.admin.email, lote: "1B-G2" }));
  await assertPermissionDenied(() =>
    crearHijoConPreparacion({
      madreId: madre1Ref.id, usuarioEmail: PERSONAS.admin.email,
      overridesPrep: { viales: [{ vialId: madre2Ref.id, mlExtraidos: 0.61 }] },
    })
  );
});

test("uso de cápsula de OTRA sede que el vial -- rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  const capsulaRef = await addDoc(collection(db, "actas"), capsulaBase({ usuarioEmail: PERSONAS.admin.email, lote: "1B-H" }));
  await setDoc(doc(db, "roles", PERSONAS.tecnicoB.email), { accesoTerapiaI131: true }, { merge: true });

  await loguearComo(PERSONAS.tecnicoB);
  await assertPermissionDenied(() =>
    setDoc(doc(db, "actas", `capsula_${capsulaRef.id}_1`), {
      tipo: "i131_extraccion", fecha: serverTimestamp(), sedeId: SEDE_B, usuarioEmail: PERSONAS.tecnicoB.email,
      viales: [{ vialId: capsulaRef.id }], actividadCalculada: 1000, actividadMedida: 980,
      usoCapsulaDe: capsulaRef.id, intentoNro: "1",
    })
  );

  await loguearComo(PERSONAS.admin);
  await setDoc(doc(db, "roles", PERSONAS.tecnicoB.email), { accesoTerapiaI131: false }, { merge: true });
});

test("control positivo: stock hijo con proveedor presente (no se exige, pero tampoco rompe) -- aceptado", async () => {
  await loguearComo(PERSONAS.admin);
  const madreRef = await addDoc(collection(db, "actas"), madreBase({ usuarioEmail: PERSONAS.admin.email, lote: "1B-I" }));
  const { hijoRef } = await crearHijoConPreparacion({
    madreId: madreRef.id, usuarioEmail: PERSONAS.admin.email,
    overridesHijo: { proveedor: "Lab Casero" },
  });
  const snap = await getDoc(hijoRef);
  assert.ok(snap.exists());
  assert.equal(snap.data().proveedor, "Lab Casero");
});

// Cota gruesa de actividad (actividadCalibrada del hijo vs. actividadCalculada
// de su preparación, ±50%) -- ver archivo:línea de la verificación de
// unidades en el informe.
test("control positivo: cota de actividad hijo vs. preparación DENTRO de ±50% -- aceptado", async () => {
  await loguearComo(PERSONAS.admin);
  const madreRef = await addDoc(collection(db, "actas"), madreBase({ usuarioEmail: PERSONAS.admin.email, lote: "1B-COTA-OK" }));
  // prep.actividadCalculada = 90 (default) -> diff = 30, tope = 0.5*90 = 45.
  const { hijoRef } = await crearHijoConPreparacion({
    madreId: madreRef.id, usuarioEmail: PERSONAS.admin.email,
    overridesHijo: { actividadCalibrada: 120 },
  });
  const snap = await getDoc(hijoRef);
  assert.ok(snap.exists());
});

test("cota de actividad: hijo x1000 respecto de la preparación -- rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  const madreRef = await addDoc(collection(db, "actas"), madreBase({ usuarioEmail: PERSONAS.admin.email, lote: "1B-COTA-1000" }));
  await assertPermissionDenied(() =>
    crearHijoConPreparacion({
      madreId: madreRef.id, usuarioEmail: PERSONAS.admin.email,
      overridesHijo: { actividadCalibrada: 90000 },
    })
  );
});

test("cota de actividad: hijo x0,001 respecto de la preparación -- rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  const madreRef = await addDoc(collection(db, "actas"), madreBase({ usuarioEmail: PERSONAS.admin.email, lote: "1B-COTA-0001" }));
  await assertPermissionDenied(() =>
    crearHijoConPreparacion({
      madreId: madreRef.id, usuarioEmail: PERSONAS.admin.email,
      overridesHijo: { actividadCalibrada: 0.09 },
    })
  );
});

// Consistencia de volúmenes (volumenInicial == volumenAlicuota +
// volumenDiluyente, redondeado a 3 decimales -- unidadesI131.js:31-33).
test("control positivo: volumenInicial == volumenAlicuota + volumenDiluyente -- aceptado", async () => {
  await loguearComo(PERSONAS.admin);
  const madreRef = await addDoc(collection(db, "actas"), madreBase({ usuarioEmail: PERSONAS.admin.email, lote: "1B-VOL-OK" }));
  const { hijoRef } = await crearHijoConPreparacion({ madreId: madreRef.id, mlExtraidos: 0.61, volumenDiluyente: 100, usuarioEmail: PERSONAS.admin.email });
  const snap = await getDoc(hijoRef);
  assert.ok(snap.exists());
  assert.equal(snap.data().volumenInicial, 100.61);
});

test("volúmenes inconsistentes: volumenInicial no coincide con alicuota + diluyente -- rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  const madreRef = await addDoc(collection(db, "actas"), madreBase({ usuarioEmail: PERSONAS.admin.email, lote: "1B-VOL-BAD" }));
  await assertPermissionDenied(() =>
    crearHijoConPreparacion({
      madreId: madreRef.id, mlExtraidos: 0.61, volumenDiluyente: 100, usuarioEmail: PERSONAS.admin.email,
      overridesHijo: { volumenInicial: 50 },
    })
  );
});

test("volumenDiluyente negativo -- rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  const madreRef = await addDoc(collection(db, "actas"), madreBase({ usuarioEmail: PERSONAS.admin.email, lote: "1B-VOL-NEG" }));
  // volumenInicial = 0.61 + (-0.3) = 0.31: POSITIVO y consistente con la
  // suma, a propósito -- para que lo único que falle sea volumenDiluyente
  // >= 0, no la consistencia ni el volumenInicial > 0 de la rama 'solucion'.
  await assertPermissionDenied(() =>
    crearHijoConPreparacion({
      madreId: madreRef.id, mlExtraidos: 0.61, volumenDiluyente: -0.3, usuarioEmail: PERSONAS.admin.email,
      overridesHijo: { volumenInicial: 0.31 },
    })
  );
});

test("control positivo: volumenDiluyente == 0 -- aceptado", async () => {
  await loguearComo(PERSONAS.admin);
  const madreRef = await addDoc(collection(db, "actas"), madreBase({ usuarioEmail: PERSONAS.admin.email, lote: "1B-VOL-0" }));
  const { hijoRef } = await crearHijoConPreparacion({ madreId: madreRef.id, mlExtraidos: 0.61, volumenDiluyente: 0, usuarioEmail: PERSONAS.admin.email });
  const snap = await getDoc(hijoRef);
  assert.ok(snap.exists());
  assert.equal(snap.data().volumenDiluyente, 0);
});
// =====================================================================

// =====================================================================
// Commit 2b, PASO 1 (11/12) -- guardián usosDx/uso_dx_{extraccionId}_{n}:
// evita que la misma extracción de vial hijo alimente dos estudios
// diagnósticos (Captación/Centellograma/Captación+Centellograma) a la
// vez, con liberación en cascada al anular (mismo esquema de intento
// secuencial que capsula_/mibg_/fichasUsadas). SOLO reglas -- el campo
// extraccionId/sinExtraccionVial/usoDxIntentoNro en estos 3 tipos sigue
// siendo OPCIONAL en este paso, Paso 2 (pantalla) todavía no existe.
async function crearHijoConExtraccion({ usuarioEmail, lote = "2B-HIJO" }) {
  const madreRef = await addDoc(collection(db, "actas"), madreBase({ usuarioEmail, lote: `${lote}-MADRE` }));
  const { hijoRef } = await crearHijoConPreparacion({ madreId: madreRef.id, usuarioEmail });
  const extraccionRef = await addDoc(collection(db, "actas"), extraccionBase(hijoRef.id, { sedeId: SEDE_A, usuarioEmail }));
  return { madreRef, hijoRef, extraccionRef };
}
function usoDxBase(extraccionId, intentoNro, overrides = {}) {
  return { extraccionId, intentoNro, sedeId: SEDE_A, fecha: serverTimestamp(), ...overrides };
}

test("control positivo: Captación + guardián usosDx juntos, en el mismo batch, con extracción de vial HIJO -- aceptado", async () => {
  await loguearComo(PERSONAS.admin);
  const { extraccionRef } = await crearHijoConExtraccion({ usuarioEmail: PERSONAS.admin.email, lote: "2B-CASO1" });
  const captRef = doc(collection(db, "actas"));
  const batch = writeBatch(db);
  batch.set(captRef, i131Base("i131_captacion", {
    usuarioEmail: PERSONAS.admin.email, actividadAdministrada: 100, unidadActividad: "uCi",
    extraccionId: extraccionRef.id, usoDxIntentoNro: "1",
  }));
  batch.set(doc(db, "usosDx", `uso_dx_${extraccionRef.id}_1`), usoDxBase(extraccionRef.id, "1", { usuarioEmail: PERSONAS.admin.email }));
  await batch.commit();
  const snap = await getDoc(captRef);
  assert.ok(snap.exists());
});

test("Captación + guardián con extracción de vial MADRE (no hijo) -- rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  const madreRef = await addDoc(collection(db, "actas"), madreBase({ usuarioEmail: PERSONAS.admin.email, lote: "2B-CASO2-MADRE" }));
  const extraccionRef = await addDoc(collection(db, "actas"), extraccionBase(madreRef.id, { sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email }));
  const captRef = doc(collection(db, "actas"));
  const batch = writeBatch(db);
  batch.set(captRef, i131Base("i131_captacion", {
    usuarioEmail: PERSONAS.admin.email, actividadAdministrada: 100, unidadActividad: "uCi",
    extraccionId: extraccionRef.id, usoDxIntentoNro: "1",
  }));
  batch.set(doc(db, "usosDx", `uso_dx_${extraccionRef.id}_1`), usoDxBase(extraccionRef.id, "1", { usuarioEmail: PERSONAS.admin.email }));
  await assertPermissionDenied(() => batch.commit());
});

// Cubre específicamente el !exists()/existsAfter() de vinculoDiagnosticoI131Valido:
// sin ese !exists(), una SEGUNDA acta diagnóstica podría apuntar al
// guardián que ya creó una PRIMERA (legítima), sin crear uno propio en
// su propio batch -- reusando gratis la misma extracción.
test("Captación SIN crear su propio guardián, apuntando a un uso_dx ya existente de un uso anterior legítimo -- rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  const { extraccionRef } = await crearHijoConExtraccion({ usuarioEmail: PERSONAS.admin.email, lote: "2B-CASO3" });
  const batch1 = writeBatch(db);
  const capt1Ref = doc(collection(db, "actas"));
  batch1.set(capt1Ref, i131Base("i131_captacion", {
    usuarioEmail: PERSONAS.admin.email, actividadAdministrada: 100, unidadActividad: "uCi",
    extraccionId: extraccionRef.id, usoDxIntentoNro: "1",
  }));
  batch1.set(doc(db, "usosDx", `uso_dx_${extraccionRef.id}_1`), usoDxBase(extraccionRef.id, "1", { usuarioEmail: PERSONAS.admin.email }));
  await batch1.commit();

  // Segunda acta, MISMO extraccionId/intento, SIN escribir un guardián
  // nuevo en este batch -- el guardián de la línea de arriba ya existe
  // de ANTES de esta escritura (exists() sería true), así que el
  // !exists() de vinculoDiagnosticoI131Valido tiene que rechazarla.
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), i131Base("i131_centellograma", {
      usuarioEmail: PERSONAS.admin.email, actividadAdministrada: 100, unidadActividad: "uCi",
      extraccionId: extraccionRef.id, usoDxIntentoNro: "1",
    }))
  );
});

test("anular la Captación del caso 1 libera el guardián (anula_uso_dx_..._1) y habilita el intento '2' para la MISMA extracción", async () => {
  await loguearComo(PERSONAS.admin);
  const { extraccionRef } = await crearHijoConExtraccion({ usuarioEmail: PERSONAS.admin.email, lote: "2B-CASO4" });
  const captRef = doc(collection(db, "actas"));
  const batchAlta = writeBatch(db);
  batchAlta.set(captRef, i131Base("i131_captacion", {
    usuarioEmail: PERSONAS.admin.email, actividadAdministrada: 100, unidadActividad: "uCi",
    extraccionId: extraccionRef.id, usoDxIntentoNro: "1",
  }));
  batchAlta.set(doc(db, "usosDx", `uso_dx_${extraccionRef.id}_1`), usoDxBase(extraccionRef.id, "1", { usuarioEmail: PERSONAS.admin.email }));
  await batchAlta.commit();

  // Cascada manual (Paso 2/anularActaTransaction todavía no la conoce --
  // se prueba la REGLA, no el servicio): anular la acta Y su guardián en
  // el mismo batch, igual que exige anulaCascadaUsoDx.
  const batchAnula = writeBatch(db);
  batchAnula.set(doc(db, "actas", `anula_${captRef.id}`), {
    tipo: "anulacion", anulaId: captRef.id, sedeId: SEDE_A, fecha: serverTimestamp(),
    motivo: "Test", usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin",
  });
  batchAnula.set(doc(db, "actas", `anula_uso_dx_${extraccionRef.id}_1`), {
    tipo: "anulacion", anulaId: `uso_dx_${extraccionRef.id}_1`, sedeId: SEDE_A, fecha: serverTimestamp(),
    motivo: "Test", usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin",
  });
  await batchAnula.commit();

  // Caso 5: con el intento '1' anulado, una NUEVA acta + guardián con la
  // MISMA extracción e intentoNro '2' se acepta -- la corrección
  // (anular y recargar) nunca queda bloqueada para siempre.
  const capt2Ref = doc(collection(db, "actas"));
  const batch2 = writeBatch(db);
  batch2.set(capt2Ref, i131Base("i131_captacion", {
    usuarioEmail: PERSONAS.admin.email, actividadAdministrada: 100, unidadActividad: "uCi",
    extraccionId: extraccionRef.id, usoDxIntentoNro: "2",
  }));
  batch2.set(doc(db, "usosDx", `uso_dx_${extraccionRef.id}_2`), usoDxBase(extraccionRef.id, "2", { usuarioEmail: PERSONAS.admin.email }));
  await batch2.commit();
  const snap = await getDoc(capt2Ref);
  assert.ok(snap.exists());
});

test("intento '6' para el guardián usosDx es rechazado (tope fijo de la lista, mismo criterio que capsula_/mibg_/ficha)", async () => {
  await loguearComo(PERSONAS.admin);
  const { extraccionRef } = await crearHijoConExtraccion({ usuarioEmail: PERSONAS.admin.email, lote: "2B-CASO6" });
  await assertPermissionDenied(() =>
    setDoc(doc(db, "usosDx", `uso_dx_${extraccionRef.id}_6`), usoDxBase(extraccionRef.id, "6", { usuarioEmail: PERSONAS.admin.email }))
  );
});

test("extracción con 2 viales combinados (madre+hijo) -- el guardián NO se puede crear (viales.size() != 1)", async () => {
  await loguearComo(PERSONAS.admin);
  const madreRef = await addDoc(collection(db, "actas"), madreBase({ usuarioEmail: PERSONAS.admin.email, lote: "2B-CASO7-MADRE" }));
  const { hijoRef } = await crearHijoConPreparacion({ madreId: madreRef.id, usuarioEmail: PERSONAS.admin.email });
  const extraccionRef = await addDoc(collection(db, "actas"), extraccionBase(madreRef.id, {
    sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email,
    viales: [{ vialId: madreRef.id, mlExtraidos: 1 }, { vialId: hijoRef.id, mlExtraidos: 0.5 }],
  }));
  await assertPermissionDenied(() =>
    setDoc(doc(db, "usosDx", `uso_dx_${extraccionRef.id}_1`), usoDxBase(extraccionRef.id, "1", { usuarioEmail: PERSONAS.admin.email }))
  );
});

test("control: Captación sin extraccionId ni sinExtraccionVial sigue aceptándose igual que hoy (vínculo opcional en PASO 1)", async () => {
  await loguearComo(PERSONAS.admin);
  const ref = await addDoc(collection(db, "actas"), i131Base("i131_captacion", {
    usuarioEmail: PERSONAS.admin.email, actividadAdministrada: 100, unidadActividad: "uCi",
  }));
  const snap = await getDoc(ref);
  assert.ok(snap.exists());
});
// =====================================================================

// Resultados de %Captación (Parte B): mismo gate estricto que Stock de
// viales (lectura y escritura, ver esTipoStockI131), vinculado por
// dosisActaId al registro diagnóstico original.
function resultadoCaptacionBase(overrides = {}) {
  return {
    tipo: "i131_captacion_resultado", fecha: serverTimestamp(), sedeId: SEDE_A,
    dosisActaId: "dosis-test", momento: "hora",
    pacienteDni: "30111222", pacienteNombre: "Paciente Test",
    cuentasPaciente: 12500, fondo: 150,
    cuentasEstandar: 98000, volumenAdministrado: 1.2, porcentajeCaptacion: 13.29,
    ...overrides,
  };
}

test("técnico sin accesoTerapiaI131 NO puede crear un resultado de %Captación", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), resultadoCaptacionBase({ usuarioEmail: PERSONAS.tecnicoA.email }))
  );
});

test("resultado de %Captación sin dosisActaId es rechazado, aunque sea admin", async () => {
  await loguearComo(PERSONAS.admin);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), resultadoCaptacionBase({ usuarioEmail: PERSONAS.admin.email, dosisActaId: "" }))
  );
});

test("resultado de %Captación con cuentasEstandar 0 es rechazado (denominador)", async () => {
  await loguearComo(PERSONAS.admin);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), resultadoCaptacionBase({ usuarioEmail: PERSONAS.admin.email, cuentasEstandar: 0 }))
  );
});

test("resultado de %Captación con volumenAdministrado 0 es rechazado (denominador)", async () => {
  await loguearComo(PERSONAS.admin);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), resultadoCaptacionBase({ usuarioEmail: PERSONAS.admin.email, volumenAdministrado: 0 }))
  );
});

test("control positivo: resultado de %Captación con cuentasPaciente/fondo en 0 es aceptado", async () => {
  await loguearComo(PERSONAS.admin);
  const dosisActaId = `dosis-ceros-${Date.now()}`;
  const ref = doc(db, "actas", `captacion_${dosisActaId}_hora`);
  // SEDE_B incidental -- el punto real es aceptar cuentasPaciente/fondo=0
  // como dato real, no la sede.
  await setDoc(ref, resultadoCaptacionBase({
    sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email, dosisActaId, cuentasPaciente: 0, fondo: 0, porcentajeCaptacion: 0,
  }));
  const snap = await getDoc(ref);
  assert.ok(snap.exists());
});

test("técnico sin accesoTerapiaI131 NO puede LEER un resultado de %Captación de su propia sede", async () => {
  await loguearComo(PERSONAS.admin);
  const dosisActaId = `dosis-lectura-${Date.now()}`;
  const ref = doc(db, "actas", `captacion_${dosisActaId}_hora`);
  await setDoc(ref, resultadoCaptacionBase({ usuarioEmail: PERSONAS.admin.email, dosisActaId }));

  await loguearComo(PERSONAS.tecnicoA); // sede central == SEDE_A
  await assertPermissionDenied(() => getDoc(ref));
});

test("control positivo: técnico CON accesoTerapiaI131 SÍ puede crear y leer un resultado de %Captación de su sede", async () => {
  await loguearComo(PERSONAS.admin);
  await setDoc(doc(db, "roles", PERSONAS.tecnicoA.email), { accesoTerapiaI131: true }, { merge: true });

  await loguearComo(PERSONAS.tecnicoA);
  const dosisActaId = `dosis-crear-leer-${Date.now()}`;
  const ref = doc(db, "actas", `captacion_${dosisActaId}_hora`);
  await setDoc(ref, resultadoCaptacionBase({ usuarioEmail: PERSONAS.tecnicoA.email, dosisActaId }));
  const snap = await getDoc(ref);
  assert.ok(snap.exists());

  await loguearComo(PERSONAS.admin);
  await setDoc(doc(db, "roles", PERSONAS.tecnicoA.email), { accesoTerapiaI131: false }, { merge: true });
});

test("resultado de %Captación con momento inválido es rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), resultadoCaptacionBase({ usuarioEmail: PERSONAS.admin.email, momento: "72h" }))
  );
});

test("resultado de %Captación sin pacienteDni es rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), resultadoCaptacionBase({ usuarioEmail: PERSONAS.admin.email, pacienteDni: "" }))
  );
});

// Control de secuencia (Parte C): el id determinístico
// captacion_${dosisActaId}_${momento} + allow update: false es lo que
// bloquea un segundo intento del mismo momento -- no hay validación de
// "ya existe" en la regla, es la colisión de id la que lo rechaza.
test("cargar el mismo momento dos veces para la misma dosis es rechazado (id determinístico)", async () => {
  await loguearComo(PERSONAS.admin);
  const dosisActaId = `dosis-dedup-${Date.now()}`;
  const ref = doc(db, "actas", `captacion_${dosisActaId}_hora`);
  await setDoc(ref, resultadoCaptacionBase({ usuarioEmail: PERSONAS.admin.email, dosisActaId }));
  await assertPermissionDenied(() =>
    setDoc(ref, resultadoCaptacionBase({ usuarioEmail: PERSONAS.admin.email, dosisActaId }))
  );
});

test("control positivo: los 3 momentos (hora/24h/48h) de una misma dosis se pueden cargar sin chocar entre sí", async () => {
  await loguearComo(PERSONAS.admin);
  const dosisActaId = `dosis-secuencia-${Date.now()}`;
  for (const momento of ["hora", "24h", "48h"]) {
    const ref = doc(db, "actas", `captacion_${dosisActaId}_${momento}`);
    await setDoc(ref, resultadoCaptacionBase({ usuarioEmail: PERSONAS.admin.email, dosisActaId, momento }));
    const snap = await getDoc(ref);
    assert.ok(snap.exists());
  }
});

// Auditoría de seguridad, hallazgo #4a: la regla validaba dosisActaId/
// momento (contenido) pero nunca el id DEL DOCUMENTO -- vía SDK directo
// (addDoc, id al azar) se podía crear un resultado con forma válida que
// esquivaba la protección real de "un momento por dosis" (choque de id).
test("resultado de %Captación con id que no es captacion_${dosisActaId}_${momento} es rechazado (bypass del id determinístico)", async () => {
  await loguearComo(PERSONAS.admin);
  const dosisActaId = `dosis-bypass-${Date.now()}`;
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), resultadoCaptacionBase({ usuarioEmail: PERSONAS.admin.email, dosisActaId }))
  );
});

// "Finalizar seguimiento" (Parte C): evento nuevo e inmutable vinculado por
// dosisActaId, nunca una edición del resultado 48h -- ver nota en
// addActaI131SeguimientoFin (services/firestore/actas.js).
function seguimientoFinBase(overrides = {}) {
  return {
    tipo: "i131_seguimiento_fin", fecha: serverTimestamp(), sedeId: SEDE_A,
    dosisActaId: "dosis-fin-test", pacienteDni: "30111222", pacienteNombre: "Paciente Test",
    ...overrides,
  };
}

test("técnico sin accesoTerapiaI131 NO puede crear un i131_seguimiento_fin", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), seguimientoFinBase({ usuarioEmail: PERSONAS.tecnicoA.email }))
  );
});

test("i131_seguimiento_fin sin dosisActaId es rechazado, aunque sea admin", async () => {
  await loguearComo(PERSONAS.admin);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), seguimientoFinBase({ usuarioEmail: PERSONAS.admin.email, dosisActaId: "" }))
  );
});

test("i131_seguimiento_fin sin pacienteNombre es rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), seguimientoFinBase({ usuarioEmail: PERSONAS.admin.email, pacienteNombre: "" }))
  );
});

test("control positivo: admin SÍ puede finalizar el seguimiento de una dosis (id determinístico fin_${dosisActaId})", async () => {
  await loguearComo(PERSONAS.admin);
  const dosisActaId = `dosis-fin-ok-${Date.now()}`;
  const ref = doc(db, "actas", `fin_${dosisActaId}`);
  // Sin ninguna lectura cargada -- motivoFinalizacionIncompleta obligatorio
  // (ver bloque "Finalizar seguimiento incompleto" más abajo para el caso
  // real, hora+24h sin 48h). Esto es sólo el control de id determinístico,
  // no del motivo en sí.
  await setDoc(ref, seguimientoFinBase({ usuarioEmail: PERSONAS.admin.email, dosisActaId, motivoFinalizacionIncompleta: "Test" }));
  const snap = await getDoc(ref);
  assert.ok(snap.exists());
});

// Mismo patrón de una línea que #4a/#1, agregado al cierre de la tanda: sin
// esto, un cierre con id al azar se ve "finalizado" en pantalla (la acta
// existe con forma válida) pero exists('fin_' + dosisActaId) de la regla
// nunca lo ve, dejando pasar resultados de %Captación después del cierre.
test("i131_seguimiento_fin con id que no es fin_${dosisActaId} es rechazado (bypass del id determinístico)", async () => {
  await loguearComo(PERSONAS.admin);
  const dosisActaId = `dosis-fin-bypass-${Date.now()}`;
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), seguimientoFinBase({ usuarioEmail: PERSONAS.admin.email, dosisActaId }))
  );
});

test("finalizar el seguimiento dos veces para la misma dosis es rechazado (id determinístico)", async () => {
  await loguearComo(PERSONAS.admin);
  const dosisActaId = `dosis-fin-dup-${Date.now()}`;
  const ref = doc(db, "actas", `fin_${dosisActaId}`);
  await setDoc(ref, seguimientoFinBase({ usuarioEmail: PERSONAS.admin.email, dosisActaId, motivoFinalizacionIncompleta: "Test" }));
  await assertPermissionDenied(() =>
    setDoc(ref, seguimientoFinBase({ usuarioEmail: PERSONAS.admin.email, dosisActaId, motivoFinalizacionIncompleta: "Test" }))
  );
});

test("una vez finalizado el seguimiento de una dosis, no se puede cargar un nuevo resultado de %Captación para esa dosis", async () => {
  await loguearComo(PERSONAS.admin);
  const dosisActaId = `dosis-bloqueada-${Date.now()}`;
  await setDoc(doc(db, "actas", `fin_${dosisActaId}`), seguimientoFinBase({ usuarioEmail: PERSONAS.admin.email, dosisActaId, motivoFinalizacionIncompleta: "Test" }));
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), resultadoCaptacionBase({ usuarioEmail: PERSONAS.admin.email, dosisActaId, momento: "48h" }))
  );
});

// --- Finalizar seguimiento incompleto (motivoFinalizacionIncompleta) ---
// Caso real: un paciente internado no vuelve a las 48hs para la tercera
// lectura. El botón "Finalizar seguimiento" está siempre visible en el
// cliente, pero la regla exige un motivo no vacío cuando falta alguna de
// las 3 lecturas (seguimientoCompleto() via los ids determinísticos
// captacion_${dosisActaId}_${momento}) -- mismo patrón de transparencia que
// confirmoSinEgreso/sinRadiofarmaco.
test("control positivo: finalizar con las 3 lecturas completas NO requiere motivo", async () => {
  await loguearComo(PERSONAS.admin);
  const dosisActaId = `dosis-fin-completo-${Date.now()}`;
  for (const momento of ["hora", "24h", "48h"]) {
    await setDoc(
      doc(db, "actas", `captacion_${dosisActaId}_${momento}`),
      resultadoCaptacionBase({ usuarioEmail: PERSONAS.admin.email, dosisActaId, momento })
    );
  }
  const ref = doc(db, "actas", `fin_${dosisActaId}`);
  await setDoc(ref, seguimientoFinBase({ usuarioEmail: PERSONAS.admin.email, dosisActaId }));
  const snap = await getDoc(ref);
  assert.ok(snap.exists());
});

test("finalizar incompleto (falta la lectura de 48h) SIN motivo es rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  const dosisActaId = `dosis-fin-incompleto-sin-motivo-${Date.now()}`;
  for (const momento of ["hora", "24h"]) {
    await setDoc(
      doc(db, "actas", `captacion_${dosisActaId}_${momento}`),
      resultadoCaptacionBase({ usuarioEmail: PERSONAS.admin.email, dosisActaId, momento })
    );
  }
  await assertPermissionDenied(() =>
    setDoc(doc(db, "actas", `fin_${dosisActaId}`), seguimientoFinBase({ usuarioEmail: PERSONAS.admin.email, dosisActaId }))
  );
});

test("finalizar incompleto con motivoFinalizacionIncompleta vacío es rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  const dosisActaId = `dosis-fin-motivo-vacio-${Date.now()}`;
  await setDoc(
    doc(db, "actas", `captacion_${dosisActaId}_hora`),
    resultadoCaptacionBase({ usuarioEmail: PERSONAS.admin.email, dosisActaId, momento: "hora" })
  );
  await assertPermissionDenied(() =>
    setDoc(doc(db, "actas", `fin_${dosisActaId}`), seguimientoFinBase({ usuarioEmail: PERSONAS.admin.email, dosisActaId, motivoFinalizacionIncompleta: "" }))
  );
});

test("control positivo: finalizar incompleto (hora+24h, sin 48h) CON motivo es aceptado", async () => {
  await loguearComo(PERSONAS.admin);
  const dosisActaId = `dosis-fin-incompleto-con-motivo-${Date.now()}`;
  for (const momento of ["hora", "24h"]) {
    await setDoc(
      doc(db, "actas", `captacion_${dosisActaId}_${momento}`),
      resultadoCaptacionBase({ usuarioEmail: PERSONAS.admin.email, dosisActaId, momento })
    );
  }
  const ref = doc(db, "actas", `fin_${dosisActaId}`);
  await setDoc(ref, seguimientoFinBase({ usuarioEmail: PERSONAS.admin.email, dosisActaId, motivoFinalizacionIncompleta: "Paciente internado, no pudo volver a las 48hs" }));
  const snap = await getDoc(ref);
  assert.ok(snap.exists());
  assert.strictEqual(snap.data().motivoFinalizacionIncompleta, "Paciente internado, no pudo volver a las 48hs");
});

test("finalizar sin ninguna lectura cargada (0 de 3) SIN motivo es rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  const dosisActaId = `dosis-fin-sin-lecturas-${Date.now()}`;
  await assertPermissionDenied(() =>
    setDoc(doc(db, "actas", `fin_${dosisActaId}`), seguimientoFinBase({ usuarioEmail: PERSONAS.admin.email, dosisActaId }))
  );
});

// Agenda de turnos (Parte C): a diferencia de TODO lo demás en el sistema,
// turnos es una colección mutable de verdad -- create/update/delete
// habilitados, no create-only. Gate por accesoAgendaI131, permiso SEPARADO
// de accesoTerapiaI131 (ver firestore.rules#turnoValido).
function turnoBase(overrides = {}) {
  return {
    sedeId: SEDE_A, fechaTurno: "2026-08-03", pacienteNombre: "Test Turno", pacienteDni: "1",
    tipoDosis: "i131_dosis", estado: "confirmado",
    ...overrides,
  };
}

test("técnico sin accesoAgendaI131 NO puede crear un turno", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() => addDoc(collection(db, "turnos"), turnoBase()));
});

test("turno con tipoDosis inválido es rechazado, aunque sea admin", async () => {
  await loguearComo(PERSONAS.admin);
  await assertPermissionDenied(() => addDoc(collection(db, "turnos"), turnoBase({ sedeId: SEDE_B, tipoDosis: "otra" })));
});

test("turno con estado inválido es rechazado, aunque sea admin", async () => {
  await loguearComo(PERSONAS.admin);
  await assertPermissionDenied(() => addDoc(collection(db, "turnos"), turnoBase({ sedeId: SEDE_B, estado: "otro" })));
});

test("control positivo: admin SÍ puede crear un turno sin el flag", async () => {
  await loguearComo(PERSONAS.admin);
  const ref = await addDoc(collection(db, "turnos"), turnoBase({ sedeId: SEDE_B }));
  const snap = await getDoc(ref);
  assert.ok(snap.exists());
});

test("control positivo: técnico CON accesoAgendaI131 (pero SIN accesoTerapiaI131) SÍ puede crear y leer un turno de su sede", async () => {
  await loguearComo(PERSONAS.admin);
  await setDoc(doc(db, "roles", PERSONAS.tecnicoA.email), { accesoAgendaI131: true, accesoTerapiaI131: false }, { merge: true });

  await loguearComo(PERSONAS.tecnicoA);
  const ref = await addDoc(collection(db, "turnos"), turnoBase());
  const snap = await getDoc(ref);
  assert.ok(snap.exists());

  await loguearComo(PERSONAS.admin);
  await setDoc(doc(db, "roles", PERSONAS.tecnicoA.email), { accesoAgendaI131: false }, { merge: true });
});

test("técnico sin accesoAgendaI131 NO puede LEER un turno de su propia sede", async () => {
  await loguearComo(PERSONAS.admin);
  const ref = await addDoc(collection(db, "turnos"), turnoBase());

  await loguearComo(PERSONAS.tecnicoA); // sede central == SEDE_A
  await assertPermissionDenied(() => getDoc(ref));
});

test("técnico CON accesoAgendaI131 NO puede editar un turno de otra sede", async () => {
  await loguearComo(PERSONAS.admin);
  await setDoc(doc(db, "roles", PERSONAS.tecnicoA.email), { accesoAgendaI131: true }, { merge: true });
  const ref = await addDoc(collection(db, "turnos"), turnoBase({ sedeId: SEDE_B }));

  await loguearComo(PERSONAS.tecnicoA); // sede central == SEDE_A
  await assertPermissionDenied(() => updateDoc(ref, { estado: "cancelado" }));

  await loguearComo(PERSONAS.admin);
  await setDoc(doc(db, "roles", PERSONAS.tecnicoA.email), { accesoAgendaI131: false }, { merge: true });
});

test("control positivo: técnico CON accesoAgendaI131 SÍ puede editar (reprogramar) un turno de su sede", async () => {
  await loguearComo(PERSONAS.admin);
  await setDoc(doc(db, "roles", PERSONAS.tecnicoA.email), { accesoAgendaI131: true }, { merge: true });

  await loguearComo(PERSONAS.tecnicoA);
  const ref = await addDoc(collection(db, "turnos"), turnoBase());
  await updateDoc(ref, { estado: "reprogramado", fechaTurno: "2026-08-10" });
  const snap = await getDoc(ref);
  assert.equal(snap.data().estado, "reprogramado");

  await loguearComo(PERSONAS.admin);
  await setDoc(doc(db, "roles", PERSONAS.tecnicoA.email), { accesoAgendaI131: false }, { merge: true });
});

test("técnico CON accesoAgendaI131 NO puede eliminar un turno de otra sede", async () => {
  await loguearComo(PERSONAS.admin);
  await setDoc(doc(db, "roles", PERSONAS.tecnicoA.email), { accesoAgendaI131: true }, { merge: true });
  const ref = await addDoc(collection(db, "turnos"), turnoBase({ sedeId: SEDE_B }));

  await loguearComo(PERSONAS.tecnicoA); // sede central == SEDE_A
  await assertPermissionDenied(() => deleteDoc(ref));

  await loguearComo(PERSONAS.admin);
  await setDoc(doc(db, "roles", PERSONAS.tecnicoA.email), { accesoAgendaI131: false }, { merge: true });
});

test("control positivo: técnico CON accesoAgendaI131 SÍ puede eliminar un turno de su sede (no es create-only)", async () => {
  await loguearComo(PERSONAS.admin);
  await setDoc(doc(db, "roles", PERSONAS.tecnicoA.email), { accesoAgendaI131: true }, { merge: true });

  await loguearComo(PERSONAS.tecnicoA);
  const ref = await addDoc(collection(db, "turnos"), turnoBase());
  await deleteDoc(ref); // no debe tirar -- si tirara, el test fallaría acá mismo

  await loguearComo(PERSONAS.admin);
  await setDoc(doc(db, "roles", PERSONAS.tecnicoA.email), { accesoAgendaI131: false }, { merge: true });
});

// Simulación "Pedido semanal" (Agenda, Parte C) -- PROYECCIÓN de material
// que todavía no llegó, un solo doc por sede+semana con id determinístico
// sedeId_semana (no addDoc), mutable como turnos. Mismo gate/scoping que
// turnos (accesoAgendaI131), pero campos todos opcionales salvo sedeId/
// semana -- el pedido se completa de a poco durante la semana.
function pedidoSemanalRef(sedeId, semana) {
  return doc(db, "pedidosSemanales", `${sedeId}_${semana}`);
}
function pedidoSemanalBase(overrides = {}) {
  return { sedeId: SEDE_A, semana: "2026-08-03", ...overrides };
}

test("técnico sin accesoAgendaI131 NO puede crear un pedidoSemanal", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() =>
    setDoc(pedidoSemanalRef(SEDE_A, "2026-08-03"), pedidoSemanalBase())
  );
});

test("pedidoSemanal sin semana es rechazado, aunque sea admin", async () => {
  await loguearComo(PERSONAS.admin);
  await assertPermissionDenied(() =>
    setDoc(pedidoSemanalRef(SEDE_B, "2026-08-03"), pedidoSemanalBase({ sedeId: SEDE_B, semana: "" }))
  );
});

test("pedidoSemanal con actividadEsperadaMartes no numérica es rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  await assertPermissionDenied(() =>
    setDoc(pedidoSemanalRef(SEDE_B, "2026-08-03"), pedidoSemanalBase({ sedeId: SEDE_B, actividadEsperadaMartes: "500" }))
  );
});

test("pedidoSemanal con fechaHoraLlegadaJueves que no es timestamp es rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  await assertPermissionDenied(() =>
    setDoc(pedidoSemanalRef(SEDE_B, "2026-08-03"), pedidoSemanalBase({ sedeId: SEDE_B, fechaHoraLlegadaJueves: "2026-08-06T10:00" }))
  );
});

test("control positivo: admin SÍ puede crear un pedidoSemanal con sólo sedeId+semana (resto opcional)", async () => {
  await loguearComo(PERSONAS.admin);
  const ref = pedidoSemanalRef(SEDE_B, "2026-08-03");
  await setDoc(ref, pedidoSemanalBase({ sedeId: SEDE_B }));
  const snap = await getDoc(ref);
  assert.ok(snap.exists());
});

// Auditoría de seguridad, hallazgo #3: resource.data.sedeId sobre un
// resource inexistente (semana sin pedido cargado todavía) daba
// permission-denied en vez de "no existe" para un técnico -- sólo se había
// probado como admin, porque isAdmin() cortocircuita antes de evaluar esa
// cláusula.
test("control positivo: técnico CON accesoAgendaI131 SÍ puede LEER (como 'no existe') un pedidoSemanal de una semana sin cargar en su sede", async () => {
  await loguearComo(PERSONAS.admin);
  await setDoc(doc(db, "roles", PERSONAS.tecnicoA.email), { accesoAgendaI131: true }, { merge: true });

  await loguearComo(PERSONAS.tecnicoA);
  const ref = pedidoSemanalRef(SEDE_A, "2026-09-14"); // semana sin doc cargado
  const snap = await getDoc(ref);
  assert.equal(snap.exists(), false);

  await loguearComo(PERSONAS.admin);
  await setDoc(doc(db, "roles", PERSONAS.tecnicoA.email), { accesoAgendaI131: false }, { merge: true });
});

test("técnico sin accesoAgendaI131 NO puede LEER un pedidoSemanal de su propia sede", async () => {
  await loguearComo(PERSONAS.admin);
  const ref = pedidoSemanalRef(SEDE_A, "2026-08-03");
  await setDoc(ref, pedidoSemanalBase());

  await loguearComo(PERSONAS.tecnicoA); // sede central == SEDE_A
  await assertPermissionDenied(() => getDoc(ref));
});

test("técnico CON accesoAgendaI131 NO puede editar un pedidoSemanal de otra sede", async () => {
  await loguearComo(PERSONAS.admin);
  await setDoc(doc(db, "roles", PERSONAS.tecnicoA.email), { accesoAgendaI131: true }, { merge: true });
  const ref = pedidoSemanalRef(SEDE_B, "2026-08-03");
  await setDoc(ref, pedidoSemanalBase({ sedeId: SEDE_B }));

  await loguearComo(PERSONAS.tecnicoA); // sede central == SEDE_A
  await assertPermissionDenied(() => setDoc(ref, { actividadEsperadaMartes: 300 }, { merge: true }));

  await loguearComo(PERSONAS.admin);
  await setDoc(doc(db, "roles", PERSONAS.tecnicoA.email), { accesoAgendaI131: false }, { merge: true });
});

test("control positivo: técnico CON accesoAgendaI131 SÍ puede crear y luego corregir el pedidoSemanal de su sede (mutable, no create-only)", async () => {
  await loguearComo(PERSONAS.admin);
  await setDoc(doc(db, "roles", PERSONAS.tecnicoA.email), { accesoAgendaI131: true }, { merge: true });

  await loguearComo(PERSONAS.tecnicoA);
  const ref = pedidoSemanalRef(SEDE_A, "2026-08-03");
  await setDoc(ref, pedidoSemanalBase({ actividadEsperadaMartes: 400, fechaHoraLlegadaMartes: new Date() }), { merge: true });
  await setDoc(ref, { actividadEsperadaMartes: 350 }, { merge: true }); // corrige el número a medida que se conoce mejor la demanda
  const snap = await getDoc(ref);
  assert.equal(snap.data().actividadEsperadaMartes, 350);

  await loguearComo(PERSONAS.admin);
  await setDoc(doc(db, "roles", PERSONAS.tecnicoA.email), { accesoAgendaI131: false }, { merge: true });
});

test("técnico CON accesoAgendaI131 NO puede eliminar un pedidoSemanal de otra sede", async () => {
  await loguearComo(PERSONAS.admin);
  await setDoc(doc(db, "roles", PERSONAS.tecnicoA.email), { accesoAgendaI131: true }, { merge: true });
  const ref = pedidoSemanalRef(SEDE_B, "2026-08-10");
  await setDoc(ref, pedidoSemanalBase({ sedeId: SEDE_B, semana: "2026-08-10" }));

  await loguearComo(PERSONAS.tecnicoA); // sede central == SEDE_A
  await assertPermissionDenied(() => deleteDoc(ref));

  await loguearComo(PERSONAS.admin);
  await setDoc(doc(db, "roles", PERSONAS.tecnicoA.email), { accesoAgendaI131: false }, { merge: true });
});

// Lote de dosis única -- MIBG (131I-MIBG, neuroblastoma/feocromocitoma/
// paraganglioma) y Lutecio-177 (Libro 4, Teragnosis) comparten la misma
// colección mibg_lote (nombre histórico) y el mismo modelo, distinguidos por
// isotopoId. Abierto a CUALQUIER técnico con rol válido en su sede, SIN
// tieneAccesoI131() -- mismo criterio que Barrido corporal. mibg_lote es
// create-only (sin update/delete); la administración a un paciente usa un id
// determinístico -- mibg_${loteId}_${intentoNro} (tipo i131_mibg) para MIBG,
// lote_${loteId}_${intentoNro} (tipo paciente) para Lutecio-177, intentoNro
// acotado a 1..5, progresión estrictamente secuencial: crear el intento N
// (N>1) exige que el intento N-1 exista Y esté anulado (ver
// intentoHabilitado en firestore.rules) -- así sólo el intento activo más
// alto puede estar sin anular en cualquier momento, sin tocar el lote.
function mibgLoteBase(overrides = {}) {
  return {
    sedeId: SEDE_A, numeroLote: loteDePrueba(), proveedor: "IPEN",
    actividadCalibrada: 150, volumen: 10, fechaHoraCalibracion: new Date(),
    fechaVencimiento: "2027-01-01", isotopoId: "mibg", conformidad: true, observacion: "",
    // molecula (16/12): SÓLO la exige moleculaLutecioValida() cuando
    // isotopoId == 'lutecio177' -- acá va de default para que los tests de
    // Lutecio-177 de ABAJO (ya escritos antes de este campo) no tengan que
    // tocarse uno por uno; para MIBG es un campo extra inocuo (la regla no
    // usa hasOnly(), ignora de más). Los tests de este campo la sacan/cambian
    // explícitamente, ver más abajo.
    molecula: "DOTATATE",
    // fechaHoraVencimiento (17/12): mismo criterio que molecula de arriba --
    // SÓLO la exige fechaHoraVencimientoLutecioValida() cuando isotopoId ==
    // 'lutecio177'; va de default (posterior a fechaHoraCalibracion de
    // arriba, "ahora") para que los tests de Lutecio-177 YA escritos no
    // tengan que tocarse uno por uno. Para MIBG es un campo extra inocuo.
    fechaHoraVencimiento: new Date(Date.now() + 24 * 60 * 60 * 1000),
    ...overrides,
  };
}

test("control positivo: técnico SIN accesoTerapiaI131 SÍ puede crear un lote de MIBG en su sede", async () => {
  await loguearComo(PERSONAS.tecnicoA); // sede central == SEDE_A
  const ref = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({ usuarioEmail: PERSONAS.tecnicoA.email, usuarioNombre: PERSONAS.tecnicoA.nombre }));
  const snap = await getDoc(ref);
  assert.ok(snap.exists());
});

test("técnico NO puede crear un lote de MIBG en otra sede", async () => {
  await loguearComo(PERSONAS.tecnicoA); // sede central == SEDE_A
  await assertPermissionDenied(() =>
    addDoc(collection(db, "mibg_lote"), mibgLoteBase({ sedeId: SEDE_B, usuarioEmail: PERSONAS.tecnicoA.email, usuarioNombre: PERSONAS.tecnicoA.nombre }))
  );
});

test("lote de MIBG sin numeroLote es rechazado, aunque sea admin", async () => {
  await loguearComo(PERSONAS.admin);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "mibg_lote"), mibgLoteBase({ usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin", numeroLote: "" }))
  );
});

test("lote de MIBG con actividadCalibrada 0 es rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "mibg_lote"), mibgLoteBase({ usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin", actividadCalibrada: 0 }))
  );
});

test("lote de MIBG con fechaHoraCalibracion que no es timestamp es rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "mibg_lote"), mibgLoteBase({ usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin", fechaHoraCalibracion: "2026-08-06T10:00" }))
  );
});

test("lote sin isotopoId es rechazado, aunque sea admin", async () => {
  await loguearComo(PERSONAS.admin);
  // undefined no es un valor válido para el SDK de Firestore (tira excepción
  // propia, no permission-denied) -- hay que OMITIR la clave, no pasarla en
  // undefined.
  const { isotopoId: _isotopoId, ...sinIsotopoId } = mibgLoteBase({ usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" });
  await assertPermissionDenied(() => addDoc(collection(db, "mibg_lote"), sinIsotopoId));
});

test("lote con isotopoId inválido es rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "mibg_lote"), mibgLoteBase({ usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin", isotopoId: "otro" }))
  );
});

test("control positivo: lote con isotopoId 'lutecio177' es aceptado", async () => {
  await loguearComo(PERSONAS.admin);
  const ref = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({ usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin", isotopoId: "lutecio177" }));
  const snap = await getDoc(ref);
  assert.ok(snap.exists());
});

// Molécula de Lutecio-177 (16/12, moleculaLutecioValida() en firestore.rules,
// ver constants/moleculaLutecio.js) -- mismo patrón OTRO+texto libre que
// sitioInyeccionValido(). SÓLO se exige/valida cuando isotopoId ==
// 'lutecio177'; para MIBG no existe ninguna rama nueva (último test de este
// bloque).
test("lote de Lutecio-177 sin molécula es rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  const { molecula: _molecula, ...sinMolecula } = mibgLoteBase({ usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin", isotopoId: "lutecio177" });
  await assertPermissionDenied(() => addDoc(collection(db, "mibg_lote"), sinMolecula));
});

test("control positivo: lote de Lutecio-177 con molécula preset (LU_FAP_2286) es aceptado", async () => {
  await loguearComo(PERSONAS.admin);
  const ref = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({ usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin", isotopoId: "lutecio177", molecula: "LU_FAP_2286" }));
  const snap = await getDoc(ref);
  assert.ok(snap.exists());
});

test("control positivo: lote de Lutecio-177 con molécula preset (PSMA) es aceptado", async () => {
  await loguearComo(PERSONAS.admin);
  const ref = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({ usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin", isotopoId: "lutecio177", molecula: "PSMA" }));
  const snap = await getDoc(ref);
  assert.ok(snap.exists());
});

test("lote de Lutecio-177 con molécula OTRO sin texto libre es rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "mibg_lote"), mibgLoteBase({ usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin", isotopoId: "lutecio177", molecula: "OTRO", moleculaOtro: "" }))
  );
});

test("lote de Lutecio-177 con molécula OTRO y texto de más de 40 caracteres es rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "mibg_lote"), mibgLoteBase({
      usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin", isotopoId: "lutecio177",
      molecula: "OTRO", moleculaOtro: "a".repeat(41),
    }))
  );
});

test("control positivo: lote de Lutecio-177 con molécula OTRO y texto válido (<=40) es aceptado", async () => {
  await loguearComo(PERSONAS.admin);
  const ref = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({
    usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin", isotopoId: "lutecio177",
    molecula: "OTRO", moleculaOtro: "Lu-177-PSMA",
  }));
  const snap = await getDoc(ref);
  assert.ok(snap.exists());
});

test("control positivo: lote de MIBG sigue aceptándose sin el campo molécula, igual que antes de este cambio", async () => {
  await loguearComo(PERSONAS.admin);
  const { molecula: _molecula, ...sinMolecula } = mibgLoteBase({ usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }); // isotopoId default: 'mibg'
  const ref = await addDoc(collection(db, "mibg_lote"), sinMolecula);
  const snap = await getDoc(ref);
  assert.ok(snap.exists());
});

// Hora real de vencimiento (17/12, fechaHoraVencimientoLutecioValida() en
// firestore.rules) -- SÓLO se exige/valida cuando isotopoId == 'lutecio177'
// (último test de este bloque: MIBG sin cambios). fechaVencimiento (string,
// día calendario) sigue sin tocarse -- este es un campo NUEVO y aparte.
test("lote de Lutecio-177 sin fechaHoraVencimiento es rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  const { fechaHoraVencimiento: _fhv, ...sinFechaHoraVencimiento } = mibgLoteBase({ usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin", isotopoId: "lutecio177" });
  await assertPermissionDenied(() => addDoc(collection(db, "mibg_lote"), sinFechaHoraVencimiento));
});

test("control positivo: lote de Lutecio-177 con fechaHoraVencimiento POSTERIOR a fechaHoraCalibracion es aceptado", async () => {
  await loguearComo(PERSONAS.admin);
  const fechaHoraCalibracion = new Date();
  const ref = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({
    usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin", isotopoId: "lutecio177",
    fechaHoraCalibracion, fechaHoraVencimiento: new Date(fechaHoraCalibracion.getTime() + 60 * 60 * 1000),
  }));
  const snap = await getDoc(ref);
  assert.ok(snap.exists());
});

test("lote de Lutecio-177 con fechaHoraVencimiento ANTERIOR a fechaHoraCalibracion es rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  const fechaHoraCalibracion = new Date();
  await assertPermissionDenied(() =>
    addDoc(collection(db, "mibg_lote"), mibgLoteBase({
      usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin", isotopoId: "lutecio177",
      fechaHoraCalibracion, fechaHoraVencimiento: new Date(fechaHoraCalibracion.getTime() - 60 * 60 * 1000),
    }))
  );
});

test("lote de Lutecio-177 con fechaHoraVencimiento IGUAL a fechaHoraCalibracion es rechazado (tiene que ser estrictamente posterior)", async () => {
  await loguearComo(PERSONAS.admin);
  const mismaFecha = new Date();
  await assertPermissionDenied(() =>
    addDoc(collection(db, "mibg_lote"), mibgLoteBase({
      usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin", isotopoId: "lutecio177",
      fechaHoraCalibracion: mismaFecha, fechaHoraVencimiento: mismaFecha,
    }))
  );
});

test("control positivo: lote de MIBG sigue aceptándose sin fechaHoraVencimiento, igual que antes de este cambio", async () => {
  await loguearComo(PERSONAS.admin);
  const { fechaHoraVencimiento: _fhv, ...sinFechaHoraVencimiento } = mibgLoteBase({ usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }); // isotopoId default: 'mibg'
  const ref = await addDoc(collection(db, "mibg_lote"), sinFechaHoraVencimiento);
  const snap = await getDoc(ref);
  assert.ok(snap.exists());
});

test("lote 'No conforme' sin observación es rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "mibg_lote"), mibgLoteBase({ usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin", conformidad: false, observacion: "" }))
  );
});

test("control positivo: lote 'No conforme' CON observación es aceptado", async () => {
  await loguearComo(PERSONAS.admin);
  const ref = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({
    usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin", conformidad: false, observacion: "Vino con actividad menor a la pedida",
  }));
  const snap = await getDoc(ref);
  assert.ok(snap.exists());
});

test("lote sin conformidad (ni sí ni no) es rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  const { conformidad: _conformidad, ...sinConformidad } = mibgLoteBase({ usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" });
  await assertPermissionDenied(() => addDoc(collection(db, "mibg_lote"), sinConformidad));
});

test("técnico NO puede LEER un lote de MIBG de otra sede", async () => {
  // Sede de trabajo del admin (2026-11-04): admin (sede central) ya no
  // puede crear un mibg_lote en SEDE_B -- usa tecnicoB (sede italiano) para
  // esa punta, el test sigue probando lo mismo.
  await loguearComo(PERSONAS.tecnicoB);
  const ref = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({ sedeId: SEDE_B, usuarioEmail: PERSONAS.tecnicoB.email, usuarioNombre: PERSONAS.tecnicoB.nombre }));

  await loguearComo(PERSONAS.tecnicoA); // sede central == SEDE_A
  await assertPermissionDenied(() => getDoc(ref));
});

test("mibg_lote no admite update ni delete (create-only)", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  const ref = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({ usuarioEmail: PERSONAS.tecnicoA.email, usuarioNombre: PERSONAS.tecnicoA.nombre }));
  await assertPermissionDenied(() => updateDoc(ref, { actividadCalibrada: 999 }));
  await assertPermissionDenied(() => deleteDoc(ref));
});

// pacienteFicha/fichaIntentoNro con default DINÁMICO -- mismo motivo que
// i131Base más arriba (evitar choques entre controles positivos).
function mibgActaBase(loteId, overrides = {}) {
  return {
    tipo: "i131_mibg", fecha: serverTimestamp(), sedeId: SEDE_A,
    pacienteFicha: fichaDePrueba(), fichaIntentoNro: "1", pacienteNombre: "Paciente MIBG", pacienteDni: "1",
    mibgLoteId: loteId,
    // actividadCalibrada: referencia denormalizada del lote (lo que llegó).
    // actividadAdministrada: lo que el técnico tipeó como realmente
    // inyectado -- corrección de diseño, antes se copiaba uno como si fuera
    // el otro.
    actividadCalibrada: 150, actividadAdministrada: 90,
    // intentoNro: número de intento acotado 1..5 -- ver comentario arriba y
    // intentoHabilitado en firestore.rules. Default "1" (primer intento);
    // los tests que reproducen el bug de re-administración lo pisan a "2".
    intentoNro: "1",
    sitioInyeccion: "DMD",
    ...overrides,
  };
}

test("control positivo: técnico SIN accesoTerapiaI131 SÍ puede administrar MIBG (crear i131_mibg)", async () => {
  await loguearComo(PERSONAS.tecnicoA); // sede central == SEDE_A
  const lote = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({ usuarioEmail: PERSONAS.tecnicoA.email, usuarioNombre: PERSONAS.tecnicoA.nombre }));
  const ref = doc(db, "actas", `mibg_${lote.id}_1`);
  await setDoc(ref, mibgActaBase(lote.id, { usuarioEmail: PERSONAS.tecnicoA.email, usuarioNombre: PERSONAS.tecnicoA.nombre }));
  const snap = await getDoc(ref);
  assert.ok(snap.exists());

  // Y cualquier técnico de la sede puede LEERLA de vuelta, sin accesoTerapiaI131.
  const releido = await getDoc(ref);
  assert.ok(releido.exists());
});

// Corrección de diseño posterior a la auditoría v4: antes se copiaba
// actividadCalibrada (lo que llegó) como si fuera lo administrado. Ahora son
// dos campos, los dos obligatorios.
test("i131_mibg sin actividadAdministrada es rechazado, aunque tenga actividadCalibrada", async () => {
  await loguearComo(PERSONAS.admin);
  const lote = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({ usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }));
  const { actividadAdministrada: _actividadAdministrada, ...sinActividadAdministrada } = mibgActaBase(lote.id, { usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" });
  await assertPermissionDenied(() =>
    setDoc(doc(db, "actas", `mibg_${lote.id}_1`), sinActividadAdministrada)
  );
});

// Auditoría de seguridad, hallazgo #1: la regla validaba que el lote
// existiera/no estuviera anulado/fuera de la sede correcta, pero NUNCA que
// el id del ACTA fuera mibg_${mibgLoteId}_${intentoNro} -- toda la garantía
// anti-doble-administración descansa en ese id (allow update: false), pero
// antes de este fix sólo el cliente lo construía. Vía SDK directo (addDoc,
// id al azar) se podían crear N actas apuntando al mismo lote.
test("i131_mibg con id que no es mibg_${mibgLoteId}_${intentoNro} es rechazado (bypass del id determinístico)", async () => {
  await loguearComo(PERSONAS.admin);
  const lote = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({ usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }));
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), mibgActaBase(lote.id, { usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }))
  );
});

test("i131_mibg sin mibgLoteId es rechazado, aunque sea admin", async () => {
  await loguearComo(PERSONAS.admin);
  const lote = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({ usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }));
  await assertPermissionDenied(() =>
    setDoc(doc(db, "actas", `mibg_${lote.id}_1`), mibgActaBase("", { usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }))
  );
});

test("i131_mibg con mibgLoteId de un lote inexistente es rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  await assertPermissionDenied(() =>
    setDoc(doc(db, "actas", "mibg_no-existe_1"), mibgActaBase("no-existe", { usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }))
  );
});

test("i131_mibg con mibgLoteId de un lote de OTRA sede es rechazado", async () => {
  // Sede de trabajo del admin (2026-11-04): el lote lo crea tecnicoB (sede
  // italiano) -- admin ya no puede crear un mibg_lote ahí directo. El resto
  // del test no cambia: la acta se declara en SEDE_A (la propia del admin),
  // apuntando a un lote que en realidad es de SEDE_B.
  await loguearComo(PERSONAS.tecnicoB);
  const loteDeB = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({ sedeId: SEDE_B, usuarioEmail: PERSONAS.tecnicoB.email, usuarioNombre: PERSONAS.tecnicoB.nombre }));
  await loguearComo(PERSONAS.admin);
  // sedeId de la acta declarado como SEDE_A, pero el lote es de SEDE_B.
  await assertPermissionDenied(() =>
    setDoc(doc(db, "actas", `mibg_${loteDeB.id}_1`), mibgActaBase(loteDeB.id, { sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }))
  );
});

test("un lote de MIBG ya usado no se puede volver a administrar en el mismo intentoNro (choca con allow update:false)", async () => {
  await loguearComo(PERSONAS.admin);
  const lote = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({ usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }));
  const ref = doc(db, "actas", `mibg_${lote.id}_1`);
  await setDoc(ref, mibgActaBase(lote.id, { usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }));
  await assertPermissionDenied(() =>
    setDoc(ref, mibgActaBase(lote.id, { pacienteNombre: "Otro Paciente", usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }))
  );
});

// Bug real reportado en producción: con administrarLoteDosisUnicaTransaction
// buscando siempre intentoNro "1" fijo, anular la administración de un lote
// y volver a administrarlo chocaba contra ese mismo id ocupado para siempre
// (allow update:false). La regla debe rechazar un SEGUNDO intento mientras
// el primero sigue ACTIVO (sin anular) -- éste es ese caso.
test("un lote de MIBG con intentoNro 1 activo (no anulado) rechaza un intentoNro 2 (intentoHabilitado)", async () => {
  await loguearComo(PERSONAS.admin);
  const lote = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({ usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }));
  await setDoc(doc(db, "actas", `mibg_${lote.id}_1`), mibgActaBase(lote.id, { usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }));
  await assertPermissionDenied(() =>
    setDoc(doc(db, "actas", `mibg_${lote.id}_2`), mibgActaBase(lote.id, { intentoNro: "2", usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }))
  );
});

// Regresión directa del bug reportado: anular el intento 1 debe liberar un
// intentoNro 2 legítimo para el MISMO lote, sin chocar contra intentoHabilitado.
test("control positivo: anular el intentoNro 1 de MIBG permite administrar un intentoNro 2 del mismo lote", async () => {
  await loguearComo(PERSONAS.admin);
  const lote = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({ usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }));
  await setDoc(doc(db, "actas", `mibg_${lote.id}_1`), mibgActaBase(lote.id, { usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }));
  await setDoc(doc(db, "actas", `anula_mibg_${lote.id}_1`), anulacionDoc(`mibg_${lote.id}_1`, SEDE_A, "Dosis mal cargada, se corrige"));

  const ref2 = doc(db, "actas", `mibg_${lote.id}_2`);
  await setDoc(ref2, mibgActaBase(lote.id, { intentoNro: "2", pacienteNombre: "Paciente MIBG (corregido)", usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }));
  const snap = await getDoc(ref2);
  assert.ok(snap.exists());
});

// Caso COMBINADO -- el más caro en llamadas de esta rama: lote en
// intentoNro=2 (corrigiendo el 1) Y ficha en fichaIntentoNro=2 (mismo
// número de ficha reutilizado tras anular) A LA VEZ. Es la rama con más
// chequeos de intento apilados de todo el sistema (lote + ficha, además de
// mibg_lote/tieneAcceso/isAdmin) -- verificado empíricamente contra
// staging antes de esta tanda que no dispara el tope de document-access
// calls (ver esquema-intentos-lote-dosis-unica.md).
test("control positivo: lote en intentoNro=2 Y ficha en fichaIntentoNro=2 a la vez (caso combinado más caro)", async () => {
  await loguearComo(PERSONAS.admin);
  const ficha = fichaDePrueba();
  const lote = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({ usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }));

  await setDoc(doc(db, "actas", `mibg_${lote.id}_1`), mibgActaBase(lote.id, { pacienteFicha: ficha, fichaIntentoNro: "1", usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }));
  await setDoc(doc(db, "fichasUsadas", fichaUsadaId(SEDE_A, ficha, "1")), fichaUsadaDoc(ficha, "1", { pacienteNombre: "Paciente MIBG", actaId: `mibg_${lote.id}_1`, tipo: "i131_mibg" }));

  await setDoc(doc(db, "actas", `anula_mibg_${lote.id}_1`), anulacionDoc(`mibg_${lote.id}_1`, SEDE_A, "Dosis mal cargada, se corrige"));
  await setDoc(doc(db, "actas", `anula_ficha_${SEDE_A}_${ficha}_1`), anulacionFichaDoc(SEDE_A, ficha, "1"));

  const ref2 = doc(db, "actas", `mibg_${lote.id}_2`);
  await setDoc(ref2, mibgActaBase(lote.id, {
    intentoNro: "2", pacienteFicha: ficha, fichaIntentoNro: "2",
    pacienteNombre: "Paciente MIBG (corregido)", usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin",
  }));
  const snap = await getDoc(ref2);
  assert.ok(snap.exists());
});

test("i131_mibg con intentoNro fuera de 1..5 es rechazado", async () => {
  await loguearComo(PERSONAS.admin);
  const lote = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({ usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }));
  await assertPermissionDenied(() =>
    setDoc(doc(db, "actas", `mibg_${lote.id}_6`), mibgActaBase(lote.id, { intentoNro: "6", usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }))
  );
});

test("un lote de MIBG anulado no se puede administrar", async () => {
  await loguearComo(PERSONAS.admin);
  const lote = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({ usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }));
  // Anulación del lote -- mismo mecanismo anula_${id} que el resto del sistema,
  // admin-only (ver rama 'anulacion' de actaValida()).
  await setDoc(doc(db, "actas", `anula_${lote.id}`), {
    tipo: "anulacion", anulaId: lote.id, sedeId: SEDE_A, fecha: serverTimestamp(),
    motivo: "Test: lote mal cargado", usuarioNombre: "Admin", usuarioEmail: PERSONAS.admin.email,
  });
  await assertPermissionDenied(() =>
    setDoc(doc(db, "actas", `mibg_${lote.id}_1`), mibgActaBase(lote.id, { usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }))
  );
});

test("técnico sin rol NO puede anular un lote de MIBG (admin-only, mismo patrón que todo el sistema)", async () => {
  await loguearComo(PERSONAS.admin);
  const lote = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({ usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }));

  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() =>
    setDoc(doc(db, "actas", `anula_${lote.id}`), {
      tipo: "anulacion", anulaId: lote.id, sedeId: SEDE_A, fecha: serverTimestamp(),
      motivo: "Intento sin ser admin", usuarioNombre: PERSONAS.tecnicoA.nombre, usuarioEmail: PERSONAS.tecnicoA.email,
    })
  );
});

// Corrección de diseño posterior a la auditoría v4: anular la administración
// a un paciente y anular el LOTE pasan a ser acciones INDEPENDIENTES (antes
// de esta corrección, una cascada obligatoria las ataba) -- el lote es la
// llegada del vial (fecha, actividad de llegada), la acta es la dosis
// realmente inyectada, dos hechos distintos. Ninguna de las dos anulaciones
// depende de la otra, en ningún orden.
function anulacionDoc(id, sedeId, motivo) {
  return { tipo: "anulacion", anulaId: id, sedeId, fecha: serverTimestamp(), motivo, usuarioNombre: "Admin", usuarioEmail: PERSONAS.admin.email };
}

// Hueco real encontrado en producción: anular un lote con una administración
// ACTIVA dejaba al paciente apuntando a un lote inválido, sin ningún aviso.
// Ahora se bloquea server-side (ver loteTieneAdministracionActiva en
// firestore.rules) -- primero hay que anular la acta del paciente en Libro
// 2, después sí se puede corregir el lote.
test("un lote de MIBG con administración activa NO se puede anular (el paciente quedaría con un lote inválido)", async () => {
  await loguearComo(PERSONAS.admin);
  const lote = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({ usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }));
  await setDoc(doc(db, "actas", `mibg_${lote.id}_1`), mibgActaBase(lote.id, { usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }));

  await assertPermissionDenied(() =>
    setDoc(doc(db, "actas", `anula_${lote.id}`), anulacionDoc(lote.id, SEDE_A, "Lote mal cargado"))
  );
});

// Mismo bloqueo pero con una corrección de por medio (intento 2 activo tras
// anular el 1) -- confirma que loteTieneAdministracionActiva encuentra el
// intento activo más alto, no sólo el primero.
test("un lote de MIBG con intento 2 activo (tras corregir el intento 1) tampoco se puede anular", async () => {
  await loguearComo(PERSONAS.admin);
  const lote = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({ usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }));
  await setDoc(doc(db, "actas", `mibg_${lote.id}_1`), mibgActaBase(lote.id, { usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }));
  await setDoc(doc(db, "actas", `anula_mibg_${lote.id}_1`), anulacionDoc(`mibg_${lote.id}_1`, SEDE_A, "Dosis mal cargada, se corrige"));
  await setDoc(doc(db, "actas", `mibg_${lote.id}_2`), mibgActaBase(lote.id, { intentoNro: "2", usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }));

  await assertPermissionDenied(() =>
    setDoc(doc(db, "actas", `anula_${lote.id}`), anulacionDoc(lote.id, SEDE_A, "Lote mal cargado"))
  );
});

test("control positivo: anular un lote de MIBG SÍ se acepta después de anular la administración activa", async () => {
  await loguearComo(PERSONAS.admin);
  const lote = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({ usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }));
  await setDoc(doc(db, "actas", `mibg_${lote.id}_1`), mibgActaBase(lote.id, { usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }));
  await setDoc(doc(db, "actas", `anula_mibg_${lote.id}_1`), anulacionDoc(`mibg_${lote.id}_1`, SEDE_A, "Dosis mal cargada, se corrige"));

  const ref = doc(db, "actas", `anula_${lote.id}`);
  await setDoc(ref, anulacionDoc(lote.id, SEDE_A, "Lote mal cargado -- ahora sí, la administración ya está anulada"));
  const snap = await getDoc(ref);
  assert.ok(snap.exists());
});

test("control positivo: anular la acta de MIBG NO anula el lote (quedan independientes)", async () => {
  await loguearComo(PERSONAS.admin);
  const lote = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({ usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }));
  await setDoc(doc(db, "actas", `mibg_${lote.id}_1`), mibgActaBase(lote.id, { usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }));

  await setDoc(doc(db, "actas", `anula_mibg_${lote.id}_1`), anulacionDoc(`mibg_${lote.id}_1`, SEDE_A, "Dosis mal cargada, se corrige"));

  const loteAnulaSnap = await getDoc(doc(db, "actas", `anula_${lote.id}`));
  assert.equal(loteAnulaSnap.exists(), false, "el lote no debería quedar anulado sólo porque se anuló la acta que lo usó");
});

// Libro 4 -- Lutecio-177: mismo lote de dosis única que MIBG (misma
// colección mibg_lote, isotopoId 'lutecio177'), pero la acta que lo
// "usa" es el 'paciente' de siempre (isotopoId 'lu177'), con su propio
// namespace de id determinístico -- lote_${loteId}_${intentoNro}, campo
// loteDosisUnicaId -- para no compartir el namespace mibg_${loteId} ya usado
// por MIBG en producción. Mismas garantías: bypass del id, sede, anulado,
// doble uso ACTIVO, intentoNro acotado. Anulación del lote y de la acta son
// independientes (ver anulacionDoc, arriba, en el bloque de MIBG).
// pacienteFicha/fichaIntentoNro con default DINÁMICO -- mismo motivo que
// i131Base/mibgActaBase más arriba (evitar choques entre controles
// positivos y entre corridas).
function lutecioActaBase(loteId, overrides = {}) {
  return {
    tipo: "paciente", fecha: serverTimestamp(), sedeId: SEDE_A, isotopoId: "lu177",
    pacienteFicha: fichaDePrueba(), fichaIntentoNro: "1", pacienteNombre: "Paciente Lutecio", pacienteDni: "2",
    medicoResponsable: "Dra. Test",
    // mciAdministrados: lo que el técnico tipeó como realmente inyectado.
    // actividadCalibrada: referencia denormalizada del lote (lo que llegó) --
    // corrección de diseño, antes no existía este segundo campo para Lutecio.
    mciAdministrados: 90, actividadCalibrada: 150,
    lote: "LU177-TEST", loteDosisUnicaId: loteId,
    // intentoNro: ver mibgActaBase, mismo esquema y mismo tope de 5.
    intentoNro: "1",
    sitioInyeccion: "DMD",
    ...overrides,
  };
}

test("control positivo: técnico SIN accesoTerapiaI131 SÍ puede administrar Lutecio-177 (Libro 4)", async () => {
  await loguearComo(PERSONAS.tecnicoA); // sede central == SEDE_A
  const lote = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({ isotopoId: "lutecio177", usuarioEmail: PERSONAS.tecnicoA.email, usuarioNombre: PERSONAS.tecnicoA.nombre }));
  const ref = doc(db, "actas", `lote_${lote.id}_1`);
  await setDoc(ref, lutecioActaBase(lote.id, { usuarioEmail: PERSONAS.tecnicoA.email, usuarioNombre: PERSONAS.tecnicoA.nombre }));
  const snap = await getDoc(ref);
  assert.ok(snap.exists());
});

// Corrección de diseño posterior a la auditoría v4: mismo criterio que MIBG
// -- actividadCalibrada (referencia del lote) es ahora un campo separado y
// obligatorio, ya no se confunde con mciAdministrados (lo que el técnico
// tipeó como realmente inyectado).
test("acta de Lutecio-177 sin actividadCalibrada es rechazada, aunque tenga mciAdministrados", async () => {
  await loguearComo(PERSONAS.admin);
  const lote = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({ isotopoId: "lutecio177", usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }));
  const { actividadCalibrada: _actividadCalibrada, ...sinActividadCalibrada } = lutecioActaBase(lote.id, { usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" });
  await assertPermissionDenied(() =>
    setDoc(doc(db, "actas", `lote_${lote.id}_1`), sinActividadCalibrada)
  );
});

test("acta de Lutecio-177 con id que no es lote_${loteDosisUnicaId}_${intentoNro} es rechazada (bypass del id determinístico)", async () => {
  await loguearComo(PERSONAS.admin);
  const lote = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({ isotopoId: "lutecio177", usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }));
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), lutecioActaBase(lote.id, { usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }))
  );
});

test("acta de Lutecio-177 con loteDosisUnicaId de un lote de OTRA sede es rechazada", async () => {
  // Sede de trabajo del admin (2026-11-04): el lote lo crea tecnicoB (sede
  // italiano), mismo motivo que el equivalente de MIBG arriba.
  await loguearComo(PERSONAS.tecnicoB);
  const loteDeB = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({ isotopoId: "lutecio177", sedeId: SEDE_B, usuarioEmail: PERSONAS.tecnicoB.email, usuarioNombre: PERSONAS.tecnicoB.nombre }));
  await loguearComo(PERSONAS.admin);
  await assertPermissionDenied(() =>
    setDoc(doc(db, "actas", `lote_${loteDeB.id}_1`), lutecioActaBase(loteDeB.id, { sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }))
  );
});

test("un lote de Lutecio-177 ya usado no se puede volver a administrar en el mismo intentoNro (choca con allow update:false)", async () => {
  await loguearComo(PERSONAS.admin);
  const lote = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({ isotopoId: "lutecio177", usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }));
  const ref = doc(db, "actas", `lote_${lote.id}_1`);
  await setDoc(ref, lutecioActaBase(lote.id, { usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }));
  await assertPermissionDenied(() =>
    setDoc(ref, lutecioActaBase(lote.id, { pacienteNombre: "Otro Paciente", usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }))
  );
});

// Misma regresión que MIBG (ver bloque de arriba) para el namespace lote_.
test("un lote de Lutecio-177 con intentoNro 1 activo (no anulado) rechaza un intentoNro 2 (intentoHabilitado)", async () => {
  await loguearComo(PERSONAS.admin);
  const lote = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({ isotopoId: "lutecio177", usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }));
  await setDoc(doc(db, "actas", `lote_${lote.id}_1`), lutecioActaBase(lote.id, { usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }));
  await assertPermissionDenied(() =>
    setDoc(doc(db, "actas", `lote_${lote.id}_2`), lutecioActaBase(lote.id, { intentoNro: "2", usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }))
  );
});

test("control positivo: anular el intentoNro 1 de Lutecio-177 permite administrar un intentoNro 2 del mismo lote", async () => {
  await loguearComo(PERSONAS.admin);
  const lote = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({ isotopoId: "lutecio177", usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }));
  await setDoc(doc(db, "actas", `lote_${lote.id}_1`), lutecioActaBase(lote.id, { usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }));
  await setDoc(doc(db, "actas", `anula_lote_${lote.id}_1`), anulacionDoc(`lote_${lote.id}_1`, SEDE_A, "Dosis mal cargada, se corrige"));

  const ref2 = doc(db, "actas", `lote_${lote.id}_2`);
  await setDoc(ref2, lutecioActaBase(lote.id, { intentoNro: "2", pacienteNombre: "Paciente Lutecio (corregido)", usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }));
  const snap = await getDoc(ref2);
  assert.ok(snap.exists());
});

test("acta de Lutecio-177 con intentoNro fuera de 1..5 es rechazada", async () => {
  await loguearComo(PERSONAS.admin);
  const lote = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({ isotopoId: "lutecio177", usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }));
  await assertPermissionDenied(() =>
    setDoc(doc(db, "actas", `lote_${lote.id}_0`), lutecioActaBase(lote.id, { intentoNro: "0", usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }))
  );
});

test("un lote de Lutecio-177 anulado no se puede administrar", async () => {
  await loguearComo(PERSONAS.admin);
  const lote = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({ isotopoId: "lutecio177", usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }));
  await setDoc(doc(db, "actas", `anula_${lote.id}`), anulacionDoc(lote.id, SEDE_A, "Test: lote mal cargado"));
  await assertPermissionDenied(() =>
    setDoc(doc(db, "actas", `lote_${lote.id}_1`), lutecioActaBase(lote.id, { usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }))
  );
});

// Mismo bloqueo que MIBG (ver bloque de arriba), namespace lote_.
test("un lote de Lutecio-177 con administración activa NO se puede anular (el paciente quedaría con un lote inválido)", async () => {
  await loguearComo(PERSONAS.admin);
  const lote = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({ isotopoId: "lutecio177", usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }));
  await setDoc(doc(db, "actas", `lote_${lote.id}_1`), lutecioActaBase(lote.id, { usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }));

  await assertPermissionDenied(() =>
    setDoc(doc(db, "actas", `anula_${lote.id}`), anulacionDoc(lote.id, SEDE_A, "Lote mal cargado"))
  );
});

test("un lote de Lutecio-177 con intento 2 activo (tras corregir el intento 1) tampoco se puede anular", async () => {
  await loguearComo(PERSONAS.admin);
  const lote = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({ isotopoId: "lutecio177", usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }));
  await setDoc(doc(db, "actas", `lote_${lote.id}_1`), lutecioActaBase(lote.id, { usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }));
  await setDoc(doc(db, "actas", `anula_lote_${lote.id}_1`), anulacionDoc(`lote_${lote.id}_1`, SEDE_A, "Dosis mal cargada, se corrige"));
  await setDoc(doc(db, "actas", `lote_${lote.id}_2`), lutecioActaBase(lote.id, { intentoNro: "2", usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }));

  await assertPermissionDenied(() =>
    setDoc(doc(db, "actas", `anula_${lote.id}`), anulacionDoc(lote.id, SEDE_A, "Lote mal cargado"))
  );
});

test("control positivo: anular un lote de Lutecio-177 SÍ se acepta después de anular la administración activa", async () => {
  await loguearComo(PERSONAS.admin);
  const lote = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({ isotopoId: "lutecio177", usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }));
  await setDoc(doc(db, "actas", `lote_${lote.id}_1`), lutecioActaBase(lote.id, { usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }));
  await setDoc(doc(db, "actas", `anula_lote_${lote.id}_1`), anulacionDoc(`lote_${lote.id}_1`, SEDE_A, "Dosis mal cargada, se corrige"));

  const ref = doc(db, "actas", `anula_${lote.id}`);
  await setDoc(ref, anulacionDoc(lote.id, SEDE_A, "Lote mal cargado -- ahora sí, la administración ya está anulada"));
  const snap = await getDoc(ref);
  assert.ok(snap.exists());
});

test("control positivo: anular la acta de Lutecio-177 NO anula el lote (quedan independientes)", async () => {
  await loguearComo(PERSONAS.admin);
  const lote = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({ isotopoId: "lutecio177", usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }));
  await setDoc(doc(db, "actas", `lote_${lote.id}_1`), lutecioActaBase(lote.id, { usuarioEmail: PERSONAS.admin.email, usuarioNombre: "Admin" }));

  await setDoc(doc(db, "actas", `anula_lote_${lote.id}_1`), anulacionDoc(`lote_${lote.id}_1`, SEDE_A, "Dosis mal cargada, se corrige"));

  const loteAnulaSnap = await getDoc(doc(db, "actas", `anula_${lote.id}`));
  assert.equal(loteAnulaSnap.exists(), false, "el lote no debería quedar anulado sólo porque se anuló la acta que lo usó");
});

// radioisotopos: mismo criterio que proveedores -- lectura para cualquiera
// con acceso, escritura sólo admin.
test("técnico NO puede escribir en radioisotopos", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() => setDoc(doc(db, "radioisotopos", "test-iso"), { nombre: "Test" }));
});

test("control positivo: admin SÍ puede escribir en radioisotopos", async () => {
  await loguearComo(PERSONAS.admin);
  await setDoc(doc(db, "radioisotopos", "test-iso"), { nombre: "Test" });
  const snap = await getDoc(doc(db, "radioisotopos", "test-iso"));
  assert.ok(snap.exists());
  await deleteDoc(doc(db, "radioisotopos", "test-iso"));
});

// estudios: mismo criterio -- lectura para cualquiera con acceso, escritura
// sólo admin. A diferencia de radioisotopos, el id no tiene significado
// especial (el acta guarda el nombre, no el id).
test("técnico NO puede escribir en estudios", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() => setDoc(doc(db, "estudios", "test-estudio"), { nombre: "Test" }));
});

test("control positivo: admin SÍ puede escribir en estudios", async () => {
  await loguearComo(PERSONAS.admin);
  await setDoc(doc(db, "estudios", "test-estudio"), { nombre: "Test" });
  const snap = await getDoc(doc(db, "estudios", "test-estudio"));
  assert.ok(snap.exists());
  await deleteDoc(doc(db, "estudios", "test-estudio"));
});

// =====================================================================
// Fase 1A -- rol "administrativa". Casos positivos/negativos con el rol
// real (PERSONAS.administrativa, no admin), más el barrido negativo de
// escrituras pedido explícitamente: TODAS las colecciones del sistema,
// incluido su propio doc de rol. Confirmado antes de agregar esto como
// test permanente con corridas sueltas en el emulador (ver historial de
// la investigación) -- acá queda como regresión de verdad.
// =====================================================================

test("administrativa: LEE anulaciones de su propia sede", async () => {
  await loguearComo(PERSONAS.admin);
  await setSedeAuditando(PERSONAS.admin.email, SEDE_A);
  const anulaRef = doc(db, "actas", "anula_sweepAdm1");
  await setDoc(anulaRef, { tipo: "anulacion", anulaId: "sweepAdm1", sedeId: SEDE_A, fecha: serverTimestamp(), motivo: "test", usuarioNombre: "x", usuarioEmail: PERSONAS.admin.email });

  await loguearComo(PERSONAS.administrativa);
  const snap = await getDoc(anulaRef);
  assert.ok(snap.exists());
});

test("administrativa: NO lee anulaciones de OTRA sede", async () => {
  await loguearComo(PERSONAS.admin);
  const anulaRef = doc(db, "actas", "anula_sweepAdm2");
  await setDoc(anulaRef, { tipo: "anulacion", anulaId: "sweepAdm2", sedeId: SEDE_B, fecha: serverTimestamp(), motivo: "test", usuarioNombre: "x", usuarioEmail: PERSONAS.admin.email });

  await loguearComo(PERSONAS.administrativa); // sede central == SEDE_A
  await assertPermissionDenied(() => getDoc(anulaRef));
});

test("administrativa: NO lee actas tipo paciente de su propia sede", async () => {
  await loguearComo(PERSONAS.admin);
  await setSedeAuditando(PERSONAS.admin.email, SEDE_A);
  const ref = await addDoc(collection(db, "actas"), {
    tipo: "paciente", fecha: serverTimestamp(), sedeId: SEDE_A, farmId: FARM_ID, lote: loteDePrueba(),
    usuarioEmail: PERSONAS.admin.email, pacienteFicha: fichaDePrueba(), fichaIntentoNro: "1",
    pacienteNombre: "X", pacienteDni: "1", isotopoId: "tc99m", mciAdministrados: 1, estudio: "Test",
    sitioInyeccion: "DMD",
  });

  await loguearComo(PERSONAS.administrativa);
  await assertPermissionDenied(() => getDoc(ref));
});

test("administrativa: LEE fichasUsadas de su propia sede, NO de otra", async () => {
  await loguearComo(PERSONAS.admin);
  const ficha = fichaDePrueba();
  await setDoc(doc(db, "fichasUsadas", fichaUsadaId(SEDE_A, ficha, "1")), fichaUsadaDoc(ficha, "1", { sedeId: SEDE_A }));
  const fichaOtra = fichaDePrueba();
  await setDoc(doc(db, "fichasUsadas", fichaUsadaId(SEDE_B, fichaOtra, "1")), fichaUsadaDoc(fichaOtra, "1", { sedeId: SEDE_B }));

  await loguearComo(PERSONAS.administrativa);
  const propia = await getDoc(doc(db, "fichasUsadas", fichaUsadaId(SEDE_A, ficha, "1")));
  assert.ok(propia.exists());
  await assertPermissionDenied(() => getDoc(doc(db, "fichasUsadas", fichaUsadaId(SEDE_B, fichaOtra, "1"))));
});

test("administrativa: SIN accesoAgendaI131, no puede crear turno ni pedidoSemanal", async () => {
  await loguearComo(PERSONAS.administrativa);
  await assertPermissionDenied(() => addDoc(collection(db, "turnos"), {
    sedeId: SEDE_A, fechaTurno: "2027-01-01", pacienteNombre: "X", pacienteDni: "1", tipoDosis: "i131_barrido", estado: "confirmado",
  }));
  await assertPermissionDenied(() => setDoc(doc(db, "pedidosSemanales", `${SEDE_A}_sweep1`), { sedeId: SEDE_A, semana: "sweep1" }));
});

test("administrativa: CON accesoAgendaI131, SÍ puede crear turno y pedidoSemanal de su sede, NO de otra sede", async () => {
  await loguearComo(PERSONAS.admin);
  await setRol(PERSONAS.administrativa.email, { nombre: PERSONAS.administrativa.nombre, rol: "administrativa", sede: SEDE_A, accesoAgendaI131: true });

  await loguearComo(PERSONAS.administrativa);
  await addDoc(collection(db, "turnos"), {
    sedeId: SEDE_A, fechaTurno: "2027-01-01", pacienteNombre: "X", pacienteDni: "1", tipoDosis: "i131_barrido", estado: "confirmado",
  });
  await setDoc(doc(db, "pedidosSemanales", `${SEDE_A}_sweep2`), { sedeId: SEDE_A, semana: "sweep2" });
  await assertPermissionDenied(() => addDoc(collection(db, "turnos"), {
    sedeId: SEDE_B, fechaTurno: "2027-01-01", pacienteNombre: "X", pacienteDni: "1", tipoDosis: "i131_barrido", estado: "confirmado",
  }));

  // Se restaura el flag a false -- no filtrar estado a los tests que corren después.
  await loguearComo(PERSONAS.admin);
  await setRol(PERSONAS.administrativa.email, { nombre: PERSONAS.administrativa.nombre, rol: "administrativa", sede: SEDE_A, accesoAgendaI131: false });
});

// Barrido negativo COMPLETO de escrituras -- todas las colecciones del
// sistema, incluido su propio doc de rol (para descartar que pueda
// cambiarse el rol a sí misma). Confirmado 23/23 correcto en una corrida
// suelta antes de agregar esto como test permanente.
test("administrativa: barrido negativo de escrituras sobre TODAS las colecciones", async () => {
  await loguearComo(PERSONAS.admin);
  const { loteId } = await crearLoteDirecto(SEDE_A, FARM_ID, 5);
  await setDoc(doc(db, "mibg_lote", "sweepMibgLote1"), {
    sedeId: SEDE_A, numeroLote: "L1", proveedor: "x", actividadCalibrada: 10, volumen: 5,
    fechaHoraCalibracion: serverTimestamp(), fechaVencimiento: "2027-01-01", isotopoId: "mibg",
    observacion: "", conformidad: true, usuarioEmail: PERSONAS.admin.email,
  });

  await loguearComo(PERSONAS.administrativa);

  // roles -- su propio doc.
  await assertPermissionDenied(() => setDoc(doc(db, "roles", PERSONAS.administrativa.email), { rol: "admin" }, { merge: true }));
  await assertPermissionDenied(() => setDoc(doc(db, "roles", PERSONAS.administrativa.email), { sede: SEDE_B }, { merge: true }));
  await assertPermissionDenied(() => setDoc(doc(db, "roles", "otro.sweep@x.com"), { rol: "tecnico", sede: SEDE_A, nombre: "x" }));

  // catálogos -- sólo admin escribe.
  await assertPermissionDenied(() => setDoc(doc(db, "farms", "farmSweep"), { nombre: "x", viales_x_kit: 1 }));
  await assertPermissionDenied(() => addDoc(collection(db, "proveedores"), { nombre: "x" }));
  await assertPermissionDenied(() => setDoc(doc(db, "radioisotopos", "isoSweep"), { nombre: "x" }));
  await assertPermissionDenied(() => addDoc(collection(db, "estudios"), { nombre: "x" }));
  await assertPermissionDenied(() => updateDoc(doc(db, "sedes", SEDE_A), { activo: true }));

  // lotes -- ni leer ni escribir.
  await assertPermissionDenied(() => getDoc(doc(db, "sedes", SEDE_A, "lotes", loteId)));
  await assertPermissionDenied(() => updateDoc(doc(db, "sedes", SEDE_A, "lotes", loteId), { cantidad: 1 }));

  // movimientos -- ni leer ni crear.
  await assertPermissionDenied(() => getDocs(query(collection(db, "movimientos"), where("sedeId", "==", SEDE_A))));
  await assertPermissionDenied(() => addDoc(collection(db, "movimientos"), {
    tipo: "egreso", sedeId: SEDE_A, farmId: FARM_ID, lote: "x", loteId, cantidad: 1, motivo: "Estudio",
    usuarioEmail: PERSONAS.administrativa.email, fecha: serverTimestamp(),
  }));

  // mibg_lote -- ni leer (uno real) ni crear.
  await assertPermissionDenied(() => getDoc(doc(db, "mibg_lote", "sweepMibgLote1")));
  await assertPermissionDenied(() => setDoc(doc(db, "mibg_lote", "sweepMibgLote2"), {
    sedeId: SEDE_A, numeroLote: "L2", proveedor: "x", actividadCalibrada: 1, volumen: 1,
    fechaHoraCalibracion: serverTimestamp(), fechaVencimiento: "2027-01-01", isotopoId: "mibg",
    observacion: "", conformidad: true, usuarioEmail: PERSONAS.administrativa.email,
  }));

  // actas -- crear.
  await assertPermissionDenied(() => addDoc(collection(db, "actas"), {
    tipo: "paciente", fecha: serverTimestamp(), sedeId: SEDE_A, farmId: FARM_ID, lote: loteDePrueba(),
    usuarioEmail: PERSONAS.administrativa.email, pacienteFicha: fichaDePrueba(), fichaIntentoNro: "1",
    pacienteNombre: "X", pacienteDni: "1", isotopoId: "tc99m", mciAdministrados: 1, estudio: "Test",
  }));

  // fichasUsadas -- crear un marcador falso bloquearía un número real.
  const fichaFalsa = fichaDePrueba();
  await assertPermissionDenied(() => setDoc(
    doc(db, "fichasUsadas", fichaUsadaId(SEDE_A, fichaFalsa, "1")),
    fichaUsadaDoc(fichaFalsa, "1", { sedeId: SEDE_A, pacienteNombre: "Fantasma" })
  ));

  // generadoresVistos -- crear.
  await assertPermissionDenied(() => setDoc(doc(db, "generadoresVistos", `${SEDE_A}_LOTESWEEP`), {
    sedeId: SEDE_A, loteGenerador: "LOTESWEEP", actividadCalibrada: 1,
    fechaCalibracion: "2027-01-01", fechaVencimiento: "2027-01-02", numeroGenerador: "N1",
  }));

  // fichasDescartadas -- ya exigía admin, confirma que sigue así.
  await assertPermissionDenied(() => setDoc(doc(db, "fichasDescartadas", `${SEDE_A}_999_1`), {
    sedeId: SEDE_A, numero: "999", intentoNro: "1", motivo: "x", usuarioEmail: PERSONAS.administrativa.email,
  }));

  // auditoria -- sólo admin.
  await assertPermissionDenied(() => addDoc(collection(db, "auditoria"), { tipo: "restauracion_backup", usuarioEmail: PERSONAS.administrativa.email }));
});

// Aislamiento entre sedes (movimientos/lotes/fichasDescartadas, 2026-11-03):
// las reglas no filtran -- una query sin el where que la regla exige se
// rechaza ENTERA, no parcial. Cada bloque prueba eso con queries reales
// (list), nunca con documentos sueltos, salvo donde se indica.
test("aislamiento entre sedes: movimientos", async () => {
  await loguearComo(PERSONAS.admin);
  await addDoc(collection(db, "movimientos"), {
    fecha: serverTimestamp(), tipo: "ingreso", sedeId: SEDE_A, sedeNombre: "Central",
    farmId: FARM_ID, farmNombre: "MIBI", cantidad: 1, lote: "AISL-A", loteId: "aisl-a",
    usuarioEmail: PERSONAS.admin.email, usuarioNombre: PERSONAS.admin.nombre,
  });
  // Sede de trabajo del admin (2026-11-04): 'ingreso' ya exige
  // d.sedeId==miRol().sede para admin, así que esta segunda punta (sede
  // ajena, SEDE_B) usa 'transferencia_entrada' -- tipo exceptuado de esa
  // restricción, sigue sirviendo igual para probar que técnico no puede
  // leer movimientos de otra sede.
  await addDoc(collection(db, "movimientos"), {
    fecha: serverTimestamp(), tipo: "transferencia_entrada", sedeId: SEDE_B, sedeNombre: "Italiano",
    sedeRelacionada: "Central", grupoId: "aisl-grupo",
    farmId: FARM_ID, farmNombre: "MIBI", cantidad: 1, lote: "AISL-B", loteId: "aisl-b",
    usuarioEmail: PERSONAS.admin.email, usuarioNombre: PERSONAS.admin.nombre,
  });

  await loguearComo(PERSONAS.tecnicoA); // sede central == SEDE_A
  await getDocs(query(collection(db, "movimientos"), where("sedeId", "==", SEDE_A), orderBy("fecha", "desc"), limit(50)));
  await assertPermissionDenied(() =>
    getDocs(query(collection(db, "movimientos"), orderBy("fecha", "desc"), limit(50)))
  );
  await assertPermissionDenied(() =>
    getDocs(query(collection(db, "movimientos"), where("sedeId", "==", SEDE_B), orderBy("fecha", "desc"), limit(50)))
  );

  await loguearComo(PERSONAS.admin);
  await getDocs(query(collection(db, "movimientos"), orderBy("fecha", "desc"), limit(50)));
});

test("aislamiento entre sedes: lotes (nested sedes/{sedeId}/lotes)", async () => {
  await loguearComo(PERSONAS.tecnicoA); // sede central == SEDE_A
  await getDocs(collection(db, "sedes", SEDE_A, "lotes"));
  await assertPermissionDenied(() => getDocs(collection(db, "sedes", SEDE_B, "lotes")));

  await loguearComo(PERSONAS.admin);
  await getDocs(collection(db, "sedes", SEDE_B, "lotes"));
});

test("aislamiento entre sedes: lotes (collectionGroup, usado hoy sólo por admin)", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  // Sin where posible (el doc de lote no guarda sedeId) -- la query entera
  // se rechaza para técnico, por eso el cliente (CatalogoContext.jsx) ya no
  // usa collectionGroup para este rol.
  await assertPermissionDenied(() => getDocs(collectionGroup(db, "lotes")));

  await loguearComo(PERSONAS.admin);
  await getDocs(collectionGroup(db, "lotes"));
});

test("aislamiento entre sedes: fichasDescartadas", async () => {
  await loguearComo(PERSONAS.admin);
  await setDoc(doc(db, "fichasDescartadas", `${SEDE_A}_888_1`), {
    sedeId: SEDE_A, numero: "888", intentoNro: "1", motivo: "aislamiento",
    usuarioEmail: PERSONAS.admin.email, fecha: serverTimestamp(),
  });

  await loguearComo(PERSONAS.tecnicoA);
  await getDocs(query(collection(db, "fichasDescartadas"), where("sedeId", "==", SEDE_A), limit(100)));
  await assertPermissionDenied(() => getDocs(query(collection(db, "fichasDescartadas"), limit(100))));

  await loguearComo(PERSONAS.administrativa); // misma sede que tecnicoA (central)
  await getDocs(query(collection(db, "fichasDescartadas"), where("sedeId", "==", SEDE_A), limit(100)));

  await loguearComo(PERSONAS.admin);
  await getDocs(query(collection(db, "fichasDescartadas"), limit(100)));
});

// Sede de trabajo del admin (2026-11-04): sedeAuditando es sólo para ver;
// todo lo que el admin registra va a los libros de su propia sede
// (roles/{email}.sede), nunca a la que esté auditando. Excepciones:
// transferencias (origen/destino libres) y anular/descartar (cualquier
// sede). PERSONAS.admin tiene sede==SEDE_A -- adminSedeB (definido acá,
// sede==SEDE_B) existe sólo para probar que NINGUNA de las dos puntas de
// una transferencia necesita ser la sede de quien la hace. adminSinSede se
// crea con firebase-admin (bypassa el rechazo client-side de valores
// undefined, y las reglas) para simular una cuenta real mal dada de alta.
const adminSedeB = { email: "admin.italiano.test@radiofarm.local", nombre: "Admin Italiano Test", rol: "admin", sede: SEDE_B };
const adminSinSede = { email: "admin.sinsede.test@radiofarm.local", nombre: "Admin Sin Sede Test", rol: "admin" };

async function crearRolAdminSinSede() {
  process.env.FIRESTORE_EMULATOR_HOST = "127.0.0.1:8080";
  const { initializeApp: initAdminApp, getApps: getAdminApps } = await import("firebase-admin/app");
  const { getFirestore: getAdminFirestore } = await import("firebase-admin/firestore");
  if (!getAdminApps().length) initAdminApp({ projectId: "radiofarm-fuesmen-staging" });
  // set() sin 'sede' -- a propósito, el campo queda AUSENTE del doc, no
  // sólo vacío (simula una cuenta de admin dada de alta sin ese campo, el
  // caso que el guard 'sede' in miRol() tiene que cubrir).
  await getAdminFirestore().doc(`roles/${adminSinSede.email}`).set({ nombre: adminSinSede.nombre, rol: "admin" });
}

test("SETUP sede de trabajo: adminSedeB y adminSinSede", async () => {
  await loguearComo(PERSONAS.admin);
  await setRol(adminSedeB.email, { nombre: adminSedeB.nombre, rol: "admin", sede: SEDE_B });
  await crearRolAdminSinSede();
});

test("movimientos: admin crea 'ingreso' en sede ajena -- rechazado; en la propia -- permitido", async () => {
  await loguearComo(PERSONAS.admin); // sede central == SEDE_A
  await assertPermissionDenied(() =>
    addDoc(collection(db, "movimientos"), movimientoBase({
      tipo: "ingreso", sedeId: SEDE_B, loteId: "x", usuarioEmail: PERSONAS.admin.email, usuarioNombre: PERSONAS.admin.nombre,
    }))
  );
  await addDoc(collection(db, "movimientos"), movimientoBase({
    tipo: "ingreso", sedeId: SEDE_A, loteId: "x", usuarioEmail: PERSONAS.admin.email, usuarioNombre: PERSONAS.admin.nombre,
  }));
});

test("movimientos: admin crea 'egreso' en sede ajena -- rechazado; en la propia -- permitido", async () => {
  await loguearComo(PERSONAS.admin);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "movimientos"), movimientoBase({
      tipo: "egreso", cantidad: 1, sedeId: SEDE_B, loteId: "x", usuarioEmail: PERSONAS.admin.email, usuarioNombre: PERSONAS.admin.nombre,
    }))
  );
  await addDoc(collection(db, "movimientos"), movimientoBase({
    tipo: "egreso", cantidad: 1, sedeId: SEDE_A, loteId: "x", usuarioEmail: PERSONAS.admin.email, usuarioNombre: PERSONAS.admin.nombre,
  }));
});

test("movimientos: transferencia -- NINGUNA punta es la sede de quien la hace (ni origen ni destino)", async () => {
  // adminSedeB (sede==italiano) hace una transferencia entre central y
  // "espanol" -- NI origen NI destino son su propia sede (italiano). Si
  // alguna de las dos coincidiera con su sede, esa punta pasaría igual sin
  // necesitar la excepción y el test no probaría nada nuevo.
  await loguearComo(adminSedeB);
  await addDoc(collection(db, "movimientos"), movimientoBase({
    tipo: "transferencia_salida", sedeId: SEDE_A, sedeRelacionada: "Español", grupoId: "g-wot",
    usuarioEmail: adminSedeB.email, usuarioNombre: adminSedeB.nombre,
  }));
  await addDoc(collection(db, "movimientos"), movimientoBase({
    tipo: "transferencia_entrada", sedeId: "espanol", sedeRelacionada: "Central", grupoId: "g-wot",
    usuarioEmail: adminSedeB.email, usuarioNombre: adminSedeB.nombre,
  }));
});

test("movimientos: admin anula un movimiento de una sede que no es la suya -- permitido", async () => {
  await loguearComo(PERSONAS.tecnicoB); // sede italiano -- crea el movimiento a anular
  const mov = await addDoc(collection(db, "movimientos"), movimientoBase({
    tipo: "egreso", cantidad: 1, sedeId: SEDE_B, loteId: "x", usuarioEmail: PERSONAS.tecnicoB.email, usuarioNombre: PERSONAS.tecnicoB.nombre,
  }));
  await loguearComo(PERSONAS.admin); // sede central -- anula uno de italiano
  await addDoc(collection(db, "movimientos"), movimientoBase({
    tipo: "anulacion", sedeId: SEDE_B, anulaId: mov.id, usuarioEmail: PERSONAS.admin.email, usuarioNombre: PERSONAS.admin.nombre,
  }));
});

test("movimientos: admin SIN sede cargada -- cualquier ingreso/egreso rechazado limpio (permission-denied)", async () => {
  await loguearComo(adminSinSede);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "movimientos"), movimientoBase({
      tipo: "ingreso", sedeId: SEDE_A, loteId: "x", usuarioEmail: adminSinSede.email, usuarioNombre: adminSinSede.nombre,
    }))
  );
});

test("actas: admin crea 'paciente' en sede ajena -- rechazado; en la propia -- permitido", async () => {
  await loguearComo(PERSONAS.admin); // sede central == SEDE_A
  const ficha1 = fichaDePrueba();
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), {
      tipo: "paciente", fecha: serverTimestamp(), sedeId: SEDE_B,
      usuarioEmail: PERSONAS.admin.email, mciAdministrados: 1, isotopoId: "tc99m", sinRadiofarmaco: true,
      pacienteFicha: ficha1, fichaIntentoNro: "1", pacienteNombre: "Test", pacienteDni: "1",
    })
  );
  const ficha2 = fichaDePrueba();
  await addDoc(collection(db, "actas"), {
    tipo: "paciente", fecha: serverTimestamp(), sedeId: SEDE_A,
    usuarioEmail: PERSONAS.admin.email, mciAdministrados: 1, isotopoId: "tc99m", sinRadiofarmaco: true,
    pacienteFicha: ficha2, fichaIntentoNro: "1", pacienteNombre: "Test", pacienteDni: "1",
    sitioInyeccion: "NA",
  });
});

test("actas: admin crea 'marcacion' en sede ajena -- rechazado; en la propia -- permitido", async () => {
  await loguearComo(PERSONAS.admin);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), {
      tipo: "marcacion", fecha: serverTimestamp(), sedeId: SEDE_B,
      usuarioEmail: PERSONAS.admin.email, lote: loteDePrueba(), farmId: FARM_ID, mciMarcacion: 1, confirmoSinEgreso: true,
    })
  );
  await addDoc(collection(db, "actas"), {
    tipo: "marcacion", fecha: serverTimestamp(), sedeId: SEDE_A,
    usuarioEmail: PERSONAS.admin.email, lote: loteDePrueba(), farmId: FARM_ID, mciMarcacion: 1, confirmoSinEgreso: true,
  });
});

test("actas: admin crea 'elucion' en sede ajena -- rechazado", async () => {
  // adminSedeB (sede==italiano, NO eluye) intenta en SEDE_A (central, SÍ
  // eluye) -- así el rechazo es por sede de trabajo, no por el flag
  // `eluye` de la sede (que daría el mismo permission-denied por otro
  // motivo y no probaría nada nuevo).
  await loguearComo(adminSedeB);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), {
      tipo: "elucion", fecha: serverTimestamp(), sedeId: SEDE_A,
      usuarioEmail: adminSedeB.email, loteGenerador: loteDePrueba(), actividadEluida: 1, volumen: 1, actividadCalibrada: 1,
      fechaCalibracion: "2027-01-01", fechaVencimiento: "2027-01-02", numeroGenerador: "N1",
    })
  );
});

test("actas: admin anula un acta de una sede que no es la suya -- permitido", async () => {
  await loguearComo(PERSONAS.tecnicoB); // sede italiano -- crea el acta a anular
  const ficha = fichaDePrueba();
  const actaRef = await addDoc(collection(db, "actas"), {
    tipo: "i131_barrido", fecha: serverTimestamp(), sedeId: SEDE_B,
    usuarioEmail: PERSONAS.tecnicoB.email, pacienteFicha: ficha, fichaIntentoNro: "1",
    pacienteNombre: "Test Italiano", pacienteDni: "1",
  });
  await loguearComo(PERSONAS.admin); // sede central -- anula una de italiano
  // id determinístico obligatorio (actaId == 'anula_' + d.anulaId), no un
  // addDoc con id al azar -- ver actaValida(), rama 'anulacion'.
  await setDoc(doc(db, "actas", `anula_${actaRef.id}`), {
    tipo: "anulacion", fecha: serverTimestamp(), sedeId: SEDE_B,
    usuarioEmail: PERSONAS.admin.email, anulaId: actaRef.id, motivo: "Test",
  });
});

test("actas: admin SIN sede cargada -- cualquier registro rechazado limpio (permission-denied)", async () => {
  await loguearComo(adminSinSede);
  const ficha = fichaDePrueba();
  await assertPermissionDenied(() =>
    addDoc(collection(db, "actas"), {
      tipo: "paciente", fecha: serverTimestamp(), sedeId: SEDE_A,
      usuarioEmail: adminSinSede.email, mciAdministrados: 1, isotopoId: "tc99m", sinRadiofarmaco: true,
      pacienteFicha: ficha, fichaIntentoNro: "1", pacienteNombre: "Test", pacienteDni: "1",
    })
  );
});

test("mibg_lote: admin crea lote en sede ajena -- rechazado; en la propia -- permitido", async () => {
  await loguearComo(PERSONAS.admin);
  await assertPermissionDenied(() =>
    addDoc(collection(db, "mibg_lote"), mibgLoteBase({ sedeId: SEDE_B, usuarioEmail: PERSONAS.admin.email, usuarioNombre: PERSONAS.admin.nombre }))
  );
  await addDoc(collection(db, "mibg_lote"), mibgLoteBase({ sedeId: SEDE_A, usuarioEmail: PERSONAS.admin.email, usuarioNombre: PERSONAS.admin.nombre }));
});

test("fichasDescartadas: descartar/deshacer en cualquier sede sigue permitido (excepción, sin cambios)", async () => {
  await loguearComo(PERSONAS.admin); // sede central
  const numero = fichaDePrueba();
  await setDoc(doc(db, "fichasDescartadas", `${SEDE_B}_${numero}_1`), {
    sedeId: SEDE_B, numero, intentoNro: "1", motivo: "excepción sede de trabajo",
    usuarioEmail: PERSONAS.admin.email,
  });
});

// fichasUsadas: CERRADO (2026-11-04) -- admin lee su sede de trabajo Y la
// que esté auditando, nunca una tercera. Consultas REALES (list, where
// sedeId), no sólo get -- las reglas no filtran, una query sin el where
// que la regla exige se rechaza entera.
test("fichasUsadas: admin lee su sede de trabajo (list real, sin sedeAuditando puesta)", async () => {
  await loguearComo(PERSONAS.admin); // sede central == SEDE_A
  await setSedeAuditando(PERSONAS.admin.email, "");
  await getDocs(query(collection(db, "fichasUsadas"), where("sedeId", "==", SEDE_A), orderBy("pacienteFichaNum", "desc"), limit(10)));
});

test("fichasUsadas: admin lee la sede que está auditando, distinta de la propia (list real)", async () => {
  await loguearComo(PERSONAS.admin); // sede central
  await setSedeAuditando(PERSONAS.admin.email, SEDE_B);
  await getDocs(query(collection(db, "fichasUsadas"), where("sedeId", "==", SEDE_B), orderBy("pacienteFichaNum", "desc"), limit(10)));
  await setSedeAuditando(PERSONAS.admin.email, SEDE_A); // restaura, no filtrar estado a otros tests
});

test("fichasUsadas: admin NO puede leer una TERCERA sede (ni propia ni auditada) -- list real rechazada", async () => {
  await loguearComo(adminSedeB); // sede italiano
  await setSedeAuditando(adminSedeB.email, SEDE_A); // audita central -- ninguna es espanol
  await assertPermissionDenied(() =>
    getDocs(query(collection(db, "fichasUsadas"), where("sedeId", "==", "espanol"), orderBy("pacienteFichaNum", "desc"), limit(10)))
  );
});

test("fichasUsadas: admin SIN sede cargada Y sin sedeAuditando -- list real rechazada limpio", async () => {
  await loguearComo(adminSinSede);
  await assertPermissionDenied(() =>
    getDocs(query(collection(db, "fichasUsadas"), where("sedeId", "==", SEDE_A), orderBy("pacienteFichaNum", "desc"), limit(10)))
  );
});

test("fichasUsadas: técnico y administrativa sin cambios -- su propia sede sigue permitida (list real)", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await getDocs(query(collection(db, "fichasUsadas"), where("sedeId", "==", SEDE_A), orderBy("pacienteFichaNum", "desc"), limit(10)));
  await loguearComo(PERSONAS.administrativa);
  await getDocs(query(collection(db, "fichasUsadas"), where("sedeId", "==", SEDE_A), orderBy("pacienteFichaNum", "desc"), limit(10)));
});

// ===========================================================================
// Sitio de inyección (endurecimiento de reglas, ~20-21/11, Opción B para
// NR) -- SOLO reglas, sin deploy a ningún proyecto. sitioInyeccionValido()
// se aplica una sola vez en 'paciente' (Tc-99m y Lutecio-177 juntos) y una
// sola vez en 'i131_mibg' -- nunca en el resto de I-131 oral ni en
// 'marcacion'/'elucion'/'anulacion'. Los controles de "I-131 oral y
// marcacion/elucion sin el campo siguen aceptados" NO se repiten acá --
// ya los cubren, sin tocarlos, varios tests preexistentes de este mismo
// archivo (ej. "control positivo: anular la acta libera el intento 2 de
// la misma ficha" crea un i131_barrido sin sitioInyeccion y sigue
// pasando; lo mismo elucionBase() en sus propios tests).
// ===========================================================================

const CODIGOS_SITIO_SIN_NR = ["DMD", "DMI", "PCD", "PCI", "MUD", "MUI", "NA"];

for (const codigo of CODIGOS_SITIO_SIN_NR) {
  test(`sitio de inyección -- Tc-99m con '${codigo}' es aceptado`, async () => {
    await loguearComo(PERSONAS.tecnicoA);
    const ref = await addDoc(collection(db, "actas"), actaPacienteBase({ sitioInyeccion: codigo, farmId: FARM_ID, lote: loteDePrueba() }));
    const snap = await getDoc(ref);
    assert.ok(snap.exists());
    assert.equal(snap.data().sitioInyeccion, codigo);
  });

  test(`sitio de inyección -- Lutecio-177 con '${codigo}' es aceptado`, async () => {
    await loguearComo(PERSONAS.tecnicoA);
    const lote = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({ isotopoId: "lutecio177", usuarioEmail: PERSONAS.tecnicoA.email, usuarioNombre: PERSONAS.tecnicoA.nombre }));
    const ref = doc(db, "actas", `lote_${lote.id}_1`);
    await setDoc(ref, lutecioActaBase(lote.id, { sitioInyeccion: codigo, usuarioEmail: PERSONAS.tecnicoA.email, usuarioNombre: PERSONAS.tecnicoA.nombre }));
    const snap = await getDoc(ref);
    assert.ok(snap.exists());
    assert.equal(snap.data().sitioInyeccion, codigo);
  });

  test(`sitio de inyección -- MIBG con '${codigo}' es aceptado`, async () => {
    await loguearComo(PERSONAS.tecnicoA);
    const lote = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({ usuarioEmail: PERSONAS.tecnicoA.email, usuarioNombre: PERSONAS.tecnicoA.nombre }));
    const ref = doc(db, "actas", `mibg_${lote.id}_1`);
    await setDoc(ref, mibgActaBase(lote.id, { sitioInyeccion: codigo, usuarioEmail: PERSONAS.tecnicoA.email, usuarioNombre: PERSONAS.tecnicoA.nombre }));
    const snap = await getDoc(ref);
    assert.ok(snap.exists());
    assert.equal(snap.data().sitioInyeccion, codigo);
  });
}

// Caso borde del plan: Tc-99m sin radiofármaco SÍ puede usar NA -- la
// excepción sinRadiofarmaco y sitioInyeccionValido son chequeos
// independientes dentro del mismo && de actaValida, sin conflicto entre sí.
test("sitio de inyección -- Tc-99m sinRadiofarmaco=true con 'NA' es aceptado", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  const ref = await addDoc(collection(db, "actas"), actaPacienteBase({ sinRadiofarmaco: true, sitioInyeccion: "NA" }));
  const snap = await getDoc(ref);
  assert.ok(snap.exists());
  assert.equal(snap.data().sitioInyeccion, "NA");
});

test("sitio de inyección -- OTRO con sitioInyeccionOtro de 1 carácter es aceptado", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  const ref = await addDoc(collection(db, "actas"), actaPacienteBase({ farmId: FARM_ID, lote: loteDePrueba(), sitioInyeccion: "OTRO", sitioInyeccionOtro: "X" }));
  assert.ok((await getDoc(ref)).exists());
});

test("sitio de inyección -- OTRO con sitioInyeccionOtro de 40 caracteres (límite) es aceptado", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  const ref = await addDoc(collection(db, "actas"), actaPacienteBase({ farmId: FARM_ID, lote: loteDePrueba(), sitioInyeccion: "OTRO", sitioInyeccionOtro: "X".repeat(40) }));
  assert.ok((await getDoc(ref)).exists());
});

// NR en intento 2 -- probado sólo con Tc-99m, representativo: fichaIntentoHabilitado
// es la MISMA función compartida por 'paciente' e 'i131_mibg' (ver
// firestore.rules), no hay lógica distinta por tipo que probar acá. Mismo
// patrón que "control positivo: anular la acta libera el intento 2 de la
// misma ficha" (más arriba en este archivo) para dejar el intento 1 anulado
// sin necesitar crear la acta 1 real.
test("sitio de inyección -- NR en intento 2 (ficha con el intento 1 anulado) es aceptado -- Tc-99m", async () => {
  await loguearComo(PERSONAS.admin);
  await setSedeAuditando(PERSONAS.admin.email, SEDE_A);
  const ficha = fichaDePrueba();
  await setDoc(doc(db, "fichasUsadas", fichaUsadaId(SEDE_A, ficha, "1")), fichaUsadaDoc(ficha, "1"));
  await setDoc(doc(db, "actas", `anula_ficha_${SEDE_A}_${ficha}_1`), anulacionFichaDoc(SEDE_A, ficha, "1"));

  const ref = await addDoc(collection(db, "actas"), actaPacienteBase({
    pacienteFicha: ficha, fichaIntentoNro: "2", farmId: FARM_ID, lote: loteDePrueba(),
    sitioInyeccion: "NR", usuarioEmail: PERSONAS.admin.email,
  }));
  const snap = await getDoc(ref);
  assert.ok(snap.exists());
  assert.equal(snap.data().sitioInyeccion, "NR");
});

// --- Negativas ---

test("sitio de inyección -- Tc-99m sin el campo es rechazada", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  const { sitioInyeccion: _s, ...sinSitio } = actaPacienteBase({ farmId: FARM_ID, lote: loteDePrueba() });
  await assertPermissionDenied(() => addDoc(collection(db, "actas"), sinSitio));
});

test("sitio de inyección -- Lutecio-177 sin el campo es rechazada", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  const lote = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({ isotopoId: "lutecio177", usuarioEmail: PERSONAS.tecnicoA.email, usuarioNombre: PERSONAS.tecnicoA.nombre }));
  const { sitioInyeccion: _s, ...sinSitio } = lutecioActaBase(lote.id, { usuarioEmail: PERSONAS.tecnicoA.email, usuarioNombre: PERSONAS.tecnicoA.nombre });
  await assertPermissionDenied(() => setDoc(doc(db, "actas", `lote_${lote.id}_1`), sinSitio));
});

test("sitio de inyección -- MIBG sin el campo es rechazada", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  const lote = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({ usuarioEmail: PERSONAS.tecnicoA.email, usuarioNombre: PERSONAS.tecnicoA.nombre }));
  const { sitioInyeccion: _s, ...sinSitio } = mibgActaBase(lote.id, { usuarioEmail: PERSONAS.tecnicoA.email, usuarioNombre: PERSONAS.tecnicoA.nombre });
  await assertPermissionDenied(() => setDoc(doc(db, "actas", `mibg_${lote.id}_1`), sinSitio));
});

test("sitio de inyección -- código inválido ('GLUTEO') es rechazado", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() => addDoc(collection(db, "actas"), actaPacienteBase({ farmId: FARM_ID, lote: loteDePrueba(), sitioInyeccion: "GLUTEO" })));
});

test("sitio de inyección -- código vacío ('') es rechazado", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() => addDoc(collection(db, "actas"), actaPacienteBase({ farmId: FARM_ID, lote: loteDePrueba(), sitioInyeccion: "" })));
});

test("sitio de inyección -- OTRO sin sitioInyeccionOtro es rechazado", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() => addDoc(collection(db, "actas"), actaPacienteBase({ farmId: FARM_ID, lote: loteDePrueba(), sitioInyeccion: "OTRO" })));
});

test("sitio de inyección -- OTRO con sitioInyeccionOtro de 41 caracteres es rechazado", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() => addDoc(collection(db, "actas"), actaPacienteBase({ farmId: FARM_ID, lote: loteDePrueba(), sitioInyeccion: "OTRO", sitioInyeccionOtro: "X".repeat(41) })));
});

test("sitio de inyección -- NR en intento 1 es rechazado -- Tc-99m", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  await assertPermissionDenied(() => addDoc(collection(db, "actas"), actaPacienteBase({ farmId: FARM_ID, lote: loteDePrueba(), sitioInyeccion: "NR" })));
});

test("sitio de inyección -- NR en intento 1 es rechazado -- Lutecio-177", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  const lote = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({ isotopoId: "lutecio177", usuarioEmail: PERSONAS.tecnicoA.email, usuarioNombre: PERSONAS.tecnicoA.nombre }));
  await assertPermissionDenied(() => setDoc(doc(db, "actas", `lote_${lote.id}_1`), lutecioActaBase(lote.id, { sitioInyeccion: "NR", usuarioEmail: PERSONAS.tecnicoA.email, usuarioNombre: PERSONAS.tecnicoA.nombre })));
});

test("sitio de inyección -- NR en intento 1 es rechazado -- MIBG", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  const lote = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({ usuarioEmail: PERSONAS.tecnicoA.email, usuarioNombre: PERSONAS.tecnicoA.nombre }));
  await assertPermissionDenied(() => setDoc(doc(db, "actas", `mibg_${lote.id}_1`), mibgActaBase(lote.id, { sitioInyeccion: "NR", usuarioEmail: PERSONAS.tecnicoA.email, usuarioNombre: PERSONAS.tecnicoA.nombre })));
});

// --- Control crítico (Paso 0, punto 2 del pedido) ---

// Simula una acta ANTERIOR al endurecimiento (sin sitioInyeccion) con el SDK
// admin, bypaseando las reglas a propósito SOLO para plantar el dato -- la
// app real nunca escribe así. Mismo patrón ya usado en transacciones.test.mjs
// (crearLoteSinVencimientoDirecto), mismo guard: sólo contra el emulador
// local, nunca contra staging/producción.
test("sitio de inyección -- control: anular una acta VIEJA (sin sitioInyeccion) sigue aceptado", async () => {
  if (process.env.USE_FIRESTORE_EMULATOR !== "1") {
    throw new Error("Este test sólo corre contra el emulador local -- nunca contra staging/producción.");
  }
  const { initializeApp, getApps } = await import("firebase-admin/app");
  const { getFirestore } = await import("firebase-admin/firestore");
  if (!getApps().length) initializeApp({ projectId: "radiofarm-fuesmen-staging" });
  const ficha = fichaDePrueba();
  const actaViejaRef = getFirestore().collection("actas").doc();
  await actaViejaRef.set({
    tipo: "paciente", fecha: new Date(), sedeId: SEDE_A,
    usuarioEmail: PERSONAS.tecnicoA.email, mciAdministrados: 10,
    pacienteFicha: ficha, fichaIntentoNro: "1", isotopoId: "tc99m",
    pacienteNombre: "Paciente Vieja Sin Sitio", pacienteDni: "1", estudio: "Test",
    farmId: FARM_ID, lote: loteDePrueba(),
    // sin sitioInyeccion a propósito -- simula una acta de antes del endurecimiento.
  });

  await loguearComo(PERSONAS.admin);
  const anulaRef = doc(db, "actas", `anula_${actaViejaRef.id}`);
  await setDoc(anulaRef, {
    tipo: "anulacion", anulaId: actaViejaRef.id, sedeId: SEDE_A,
    fecha: serverTimestamp(), motivo: "Test control sitio", usuarioNombre: "Admin", usuarioEmail: PERSONAS.admin.email,
  });
  assert.ok((await getDoc(anulaRef)).exists());
});

// ===========================================================================
// Regresión real (bug encontrado por Pablo en staging, 19/11): el test de
// arriba ("control: anular una acta VIEJA...") planta la acta vieja SIN su
// fichasUsadas -- eso resultó ser justo el caso que NO pasa con una acta
// real cargada por la app (crearActaConFicha siempre escribe acta +
// fichasUsadas juntos en el mismo batch). El caso que de verdad hay que
// cubrir es: acta vieja CON fichasUsadas real (sin sitioInyeccion, de antes
// del 18/11), anulada con la función REAL -- ahí resolverFichaIntento SÍ
// tiene que avanzar a intento 2, y NR en ese intento 2 tiene que guardar.
// Se planta sólo la PRIMERA escritura (acta+fichasUsadas) con el SDK admin,
// simulando el estado en que habría quedado una carga real de antes de este
// cambio -- todo lo demás (anular, resolver intento, recargar) usa las
// funciones REALES del cliente, nunca addDoc/setDoc crudo.
// ===========================================================================
test("sitio de inyección -- recarga REAL (cadena completa) de acta Tc-99m vieja con fichasUsadas real: resolverFichaIntento da '2', NR se guarda", async () => {
  if (process.env.USE_FIRESTORE_EMULATOR !== "1") {
    throw new Error("Este test sólo corre contra el emulador local -- nunca contra staging/producción.");
  }
  const { initializeApp, getApps } = await import("firebase-admin/app");
  const { getFirestore } = await import("firebase-admin/firestore");
  if (!getApps().length) initializeApp({ projectId: "radiofarm-fuesmen-staging" });
  const admin = getFirestore();

  const ficha = fichaDePrueba();
  const dataActaVieja = {
    sedeId: SEDE_A, usuarioEmail: PERSONAS.tecnicoA.email, mciAdministrados: 10,
    pacienteFicha: ficha, fichaIntentoNro: "1", isotopoId: "tc99m",
    pacienteNombre: "Paciente Real Vieja", pacienteDni: "1", estudio: "Test",
    sinRadiofarmaco: true,
    // SIN sitioInyeccion -- simula una carga real de antes del 18/11.
  };
  const actaRef = admin.collection("actas").doc();
  await actaRef.set({ ...dataActaVieja, tipo: "paciente", fecha: new Date() });
  // fichasUsadas con datosFichaUsada REAL (services/firestore/actas.js) --
  // la misma forma exacta que escribe crearActaConFicha -- esto es justo lo
  // que le faltaba al acta de staging (plantada con addDoc crudo, sin esto).
  // datosFichaUsada() pone fecha: serverTimestamp() del SDK CLIENTE -- el
  // SDK admin no sabe serializar ese sentinel, se pisa con un Date plano
  // sólo para este plantado (datosFichaUsada real sigue siendo la fuente
  // de la FORMA del resto de los campos).
  await admin.collection("fichasUsadas").doc(fichaUsadaId(SEDE_A, ficha, "1"))
    .set({ ...datosFichaUsada(dataActaVieja, "paciente", actaRef.id), fecha: new Date() });

  // 1) Anular con la función REAL del cliente (no un setDoc a mano).
  await loguearComo(PERSONAS.admin);
  await setSedeAuditando(PERSONAS.admin.email, SEDE_A);
  await anularActaTransaction({ id: actaRef.id, ...dataActaVieja, tipo: "paciente" }, "Test regresión real", PERSONAS.admin);

  // 2) resolverFichaIntento REAL tiene que dar intento 2 -- a diferencia
  // del caso de staging, acá SÍ hay un fichasUsadas real para detectar
  // como anulado.
  await loguearComo(PERSONAS.tecnicoA);
  const resultado = await resolverFichaIntento(SEDE_A, ficha);
  assert.deepEqual(resultado, { intento: "2" });

  // 3) Recargar con NR en intento 2, con addActaPaciente REAL -- tiene que
  // guardar. addActaPaciente/crearActaConFicha no devuelven un ref (el
  // batch.commit() resuelve a undefined) -- se confirma por el marcador
  // fichasUsadas del intento 2 (id determinístico) y desde ahí se llega a
  // la acta real para confirmar sitioInyeccion.
  await addActaPaciente({
    sedeId: SEDE_A, sedeNombre: "FUESMEN Central",
    pacienteFicha: ficha, fichaIntentoNro: resultado.intento,
    pacienteNombre: "Paciente Real Corregido", pacienteDni: "2",
    isotopoId: "tc99m", sinRadiofarmaco: true, estudio: "Test", mciAdministrados: 10,
    sitioInyeccion: "NR",
    usuarioNombre: PERSONAS.tecnicoA.nombre, usuarioEmail: PERSONAS.tecnicoA.email,
  });
  const fichaUsada2Snap = await getDoc(doc(db, "fichasUsadas", fichaUsadaId(SEDE_A, ficha, "2")));
  assert.ok(fichaUsada2Snap.exists(), "la recarga con NR en intento 2 tiene que haber guardado");
  const actaFinalSnap = await getDoc(doc(db, "actas", fichaUsada2Snap.data().actaId));
  assert.equal(actaFinalSnap.data().sitioInyeccion, "NR");
});

// Control negativo con la MISMA cadena real (no addDoc crudo): una ficha
// NUEVA, sin ningún historial -- resolverFichaIntento da intento 1 de
// entrada (correctamente, nunca se usó antes) y NR en ese intento 1 sigue
// rechazado. Contraste directo con el test de arriba: la diferencia entre
// "se guarda" y "se rechaza" es exclusivamente el intento resuelto.
test("sitio de inyección -- control negativo (cadena real): ficha NUEVA sin historial, NR en intento 1 sigue rechazado", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  const ficha = fichaDePrueba();
  const resultado = await resolverFichaIntento(SEDE_A, ficha);
  assert.deepEqual(resultado, { intento: "1" });
  await assertPermissionDenied(() => addActaPaciente({
    sedeId: SEDE_A, sedeNombre: "FUESMEN Central",
    pacienteFicha: ficha, fichaIntentoNro: resultado.intento,
    pacienteNombre: "Paciente Nuevo Sin Historial", pacienteDni: "3",
    isotopoId: "tc99m", sinRadiofarmaco: true, estudio: "Test", mciAdministrados: 10,
    sitioInyeccion: "NR",
    usuarioNombre: PERSONAS.tecnicoA.nombre, usuarioEmail: PERSONAS.tecnicoA.email,
  }));
});

// Misma cadena para Lutecio-177 -- NO se duplica para MIBG además porque
// fichaIntentoHabilitado/resolverFichaIntento son la MISMA función
// compartida por los 3 tipos (ver firestore.rules), ya ejercitada arriba
// con Tc-99m; lo único que cambia acá es la transacción de guardado real
// (administrarLutecioTransaction, que resuelve fichaIntentoNro INTERNO a
// su propia transacción con el mismo algoritmo). Cubrir Lutecio-177 además
// de Tc-99m alcanza para confirmar que ninguno de los 2 caminos de guardado
// (batch vs. transacción) tiene un bug propio distinto.
test("sitio de inyección -- recarga REAL (cadena completa) de acta Lutecio-177 vieja con fichasUsadas real: resolverFichaIntento da '2', NR se guarda", async () => {
  if (process.env.USE_FIRESTORE_EMULATOR !== "1") {
    throw new Error("Este test sólo corre contra el emulador local -- nunca contra staging/producción.");
  }
  const { initializeApp, getApps } = await import("firebase-admin/app");
  const { getFirestore } = await import("firebase-admin/firestore");
  if (!getApps().length) initializeApp({ projectId: "radiofarm-fuesmen-staging" });
  const admin = getFirestore();

  await loguearComo(PERSONAS.tecnicoA);
  const lote = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({ isotopoId: "lutecio177", usuarioEmail: PERSONAS.tecnicoA.email, usuarioNombre: PERSONAS.tecnicoA.nombre }));

  const ficha = fichaDePrueba();
  const actaId = `lote_${lote.id}_1`;
  const dataActaVieja = {
    sedeId: SEDE_A, isotopoId: "lu177",
    pacienteFicha: ficha, fichaIntentoNro: "1", pacienteNombre: "Paciente Lutecio Vieja", pacienteDni: "1",
    medicoResponsable: "Dr. Test", mciAdministrados: 90, actividadCalibrada: 150,
    lote: "LU177-TEST-VIEJA", loteDosisUnicaId: lote.id, intentoNro: "1",
    // SIN sitioInyeccion -- simula una carga real de antes del 18/11.
  };
  await admin.collection("actas").doc(actaId).set({ ...dataActaVieja, tipo: "paciente", fecha: new Date() });
  await admin.collection("fichasUsadas").doc(fichaUsadaId(SEDE_A, ficha, "1"))
    .set({ ...datosFichaUsada(dataActaVieja, "paciente", actaId), fecha: new Date() });

  await loguearComo(PERSONAS.admin);
  await setSedeAuditando(PERSONAS.admin.email, SEDE_A);
  await anularActaTransaction({ id: actaId, ...dataActaVieja, tipo: "paciente" }, "Test regresión real lutecio", PERSONAS.admin);

  await loguearComo(PERSONAS.tecnicoA);
  const resultado = await resolverFichaIntento(SEDE_A, ficha);
  assert.deepEqual(resultado, { intento: "2" });

  await administrarLutecioTransaction(lote.id, {
    sedeId: SEDE_A, sedeNombre: "FUESMEN Central",
    pacienteFicha: ficha, pacienteNombre: "Paciente Lutecio Corregido", pacienteDni: "2",
    peso: 70, talla: 170, mciAdministrados: 90, actividadCalibrada: 150,
    isotopoId: "lu177", lote: "LU177-TEST-VIEJA", medicoResponsable: "Dr. Test",
    sitioInyeccion: "NR",
    usuarioNombre: PERSONAS.tecnicoA.nombre, usuarioEmail: PERSONAS.tecnicoA.email,
  });
  const fichaUsada2Snap = await getDoc(doc(db, "fichasUsadas", fichaUsadaId(SEDE_A, ficha, "2")));
  assert.ok(fichaUsada2Snap.exists(), "la recarga con NR en intento 2 tiene que haber guardado");
  const actaFinalSnap = await getDoc(doc(db, "actas", fichaUsada2Snap.data().actaId));
  assert.equal(actaFinalSnap.data().sitioInyeccion, "NR");
});

// ===========================================================================
// Paso T (19/11, SOLO CLIENTE -- firestore.rules SIN NINGÚN CAMBIO acá):
// tipoAnulacion/reemplazaA son campos nuevos que el cliente ya manda, pero
// ninguna regla los conoce todavía. Se verifica -- no se asume -- que las
// reglas ACTUALES los aceptan como campo extra sin validar: ningún
// allow create de `actas`/`fichasUsadas` restringe el conjunto de campos
// (confirmado leyendo firestore.rules -- no hay ningún hasOnly()/size()
// sobre actaValida/fichaUsadaValida/anulación). Permanentes a pedido de
// Pablo (Paso 0 del Paso T): si una futura regla agrega esa restricción sin
// contemplar estos 2 campos, estos tests avisan rompiendo.
// ===========================================================================

test("Paso T -- tipoAnulacion (campo extra, reglas SIN cambios): Tc-99m acepta la anulación con tipoAnulacion en los 2 docs", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  const ficha = fichaDePrueba();
  await addActaPaciente({
    sedeId: SEDE_A, sedeNombre: "FUESMEN Central",
    pacienteFicha: ficha, fichaIntentoNro: "1", pacienteNombre: "Paso T Tc99m", pacienteDni: "1",
    isotopoId: "tc99m", sinRadiofarmaco: true, estudio: "Test", mciAdministrados: 10, sitioInyeccion: "DMD",
    usuarioNombre: PERSONAS.tecnicoA.nombre, usuarioEmail: PERSONAS.tecnicoA.email,
  });
  const fichaUsadaSnap = await getDoc(doc(db, "fichasUsadas", fichaUsadaId(SEDE_A, ficha, "1")));
  const actaId = fichaUsadaSnap.data().actaId;

  await loguearComo(PERSONAS.admin);
  await setSedeAuditando(PERSONAS.admin.email, SEDE_A);
  await anularActaTransaction({ id: actaId, sedeId: SEDE_A, pacienteFicha: ficha, fichaIntentoNro: "1" }, "Test Paso T", PERSONAS.admin, "error_carga");

  const anulaActaSnap = await getDoc(doc(db, "actas", `anula_${actaId}`));
  assert.equal(anulaActaSnap.data().tipoAnulacion, "error_carga");
  const anulaFichaSnap = await getDoc(doc(db, "actas", `anula_ficha_${SEDE_A}_${ficha}_1`));
  assert.equal(anulaFichaSnap.data().tipoAnulacion, "error_carga");
});

test("Paso T -- tipoAnulacion (campo extra, reglas SIN cambios): Lutecio-177 acepta la anulación con tipoAnulacion en los 2 docs", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  const lote = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({ isotopoId: "lutecio177", usuarioEmail: PERSONAS.tecnicoA.email, usuarioNombre: PERSONAS.tecnicoA.nombre }));
  const ficha = fichaDePrueba();
  await administrarLutecioTransaction(lote.id, {
    sedeId: SEDE_A, sedeNombre: "FUESMEN Central",
    pacienteFicha: ficha, pacienteNombre: "Paso T Lutecio", pacienteDni: "1",
    peso: 70, talla: 170, mciAdministrados: 90, actividadCalibrada: 150,
    isotopoId: "lu177", lote: "LU177-PASO-T", medicoResponsable: "Dr. Test", sitioInyeccion: "DMD",
    usuarioNombre: PERSONAS.tecnicoA.nombre, usuarioEmail: PERSONAS.tecnicoA.email,
  });
  const actaId = `lote_${lote.id}_1`;

  await loguearComo(PERSONAS.admin);
  await setSedeAuditando(PERSONAS.admin.email, SEDE_A);
  await anularActaTransaction({ id: actaId, sedeId: SEDE_A, pacienteFicha: ficha, fichaIntentoNro: "1" }, "Test Paso T", PERSONAS.admin, "error_carga");

  const anulaActaSnap = await getDoc(doc(db, "actas", `anula_${actaId}`));
  assert.equal(anulaActaSnap.data().tipoAnulacion, "error_carga");
  const anulaFichaSnap = await getDoc(doc(db, "actas", `anula_ficha_${SEDE_A}_${ficha}_1`));
  assert.equal(anulaFichaSnap.data().tipoAnulacion, "error_carga");
});

test("Paso T -- tipoAnulacion (campo extra, reglas SIN cambios): MIBG acepta la anulación con tipoAnulacion en los 2 docs", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  const numeroLote = loteDePrueba();
  const lote = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({ numeroLote, usuarioEmail: PERSONAS.tecnicoA.email, usuarioNombre: PERSONAS.tecnicoA.nombre }));
  const ficha = fichaDePrueba();
  await administrarMibgTransaction(lote.id, {
    sitioInyeccion: "DMD",
    sedeId: SEDE_A, sedeNombre: "FUESMEN Central",
    pacienteFicha: ficha, pacienteNombre: "Paso T MIBG", pacienteDni: "1",
    numeroLote, actividadCalibrada: 150, volumen: 10, actividadAdministrada: 18,
    usuarioNombre: PERSONAS.tecnicoA.nombre, usuarioEmail: PERSONAS.tecnicoA.email, observacion: "",
  });
  const actaId = `mibg_${lote.id}_1`;

  await loguearComo(PERSONAS.admin);
  await setSedeAuditando(PERSONAS.admin.email, SEDE_A);
  await anularActaTransaction({ id: actaId, sedeId: SEDE_A, pacienteFicha: ficha, fichaIntentoNro: "1" }, "Test Paso T", PERSONAS.admin, "error_carga");

  const anulaActaSnap = await getDoc(doc(db, "actas", `anula_${actaId}`));
  assert.equal(anulaActaSnap.data().tipoAnulacion, "error_carga");
  const anulaFichaSnap = await getDoc(doc(db, "actas", `anula_ficha_${SEDE_A}_${ficha}_1`));
  assert.equal(anulaFichaSnap.data().tipoAnulacion, "error_carga");
});

test("Paso T -- tipoAnulacion (campo extra, reglas SIN cambios): I-131 oral (Captación) acepta la anulación con tipoAnulacion en los 2 docs", async () => {
  await loguearComo(PERSONAS.admin);
  await setSedeAuditando(PERSONAS.admin.email, SEDE_A);
  const ficha = fichaDePrueba();
  await addActaI131Captacion(i131Base("i131_captacion", {
    pacienteFicha: ficha, usuarioEmail: PERSONAS.admin.email, actividadAdministrada: 90, unidadActividad: "uCi",
  }));
  const fichaUsadaSnap = await getDoc(doc(db, "fichasUsadas", fichaUsadaId(SEDE_A, ficha, "1")));
  const actaId = fichaUsadaSnap.data().actaId;

  await anularActaTransaction({ id: actaId, sedeId: SEDE_A, pacienteFicha: ficha, fichaIntentoNro: "1" }, "Test Paso T", PERSONAS.admin, "error_carga");

  const anulaActaSnap = await getDoc(doc(db, "actas", `anula_${actaId}`));
  assert.equal(anulaActaSnap.data().tipoAnulacion, "error_carga");
  const anulaFichaSnap = await getDoc(doc(db, "actas", `anula_ficha_${SEDE_A}_${ficha}_1`));
  assert.equal(anulaFichaSnap.data().tipoAnulacion, "error_carga");
});

test("Paso T -- reemplazaA (campo extra, reglas SIN cambios): addActaPaciente lo acepta y lo guarda", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  const ficha = fichaDePrueba();
  await addActaPaciente({
    sedeId: SEDE_A, sedeNombre: "FUESMEN Central",
    pacienteFicha: ficha, fichaIntentoNro: "1", pacienteNombre: "Paso T reemplazaA", pacienteDni: "1",
    isotopoId: "tc99m", sinRadiofarmaco: true, estudio: "Test", mciAdministrados: 10, sitioInyeccion: "DMD",
    usuarioNombre: PERSONAS.tecnicoA.nombre, usuarioEmail: PERSONAS.tecnicoA.email,
    reemplazaA: "acta-anulada-de-prueba",
  });
  const fichaUsadaSnap = await getDoc(doc(db, "fichasUsadas", fichaUsadaId(SEDE_A, ficha, "1")));
  const actaSnap = await getDoc(doc(db, "actas", fichaUsadaSnap.data().actaId));
  assert.equal(actaSnap.data().reemplazaA, "acta-anulada-de-prueba");
});

test("Paso T -- reemplazaA (campo extra, reglas SIN cambios): administrarLutecioTransaction lo acepta y lo guarda", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  const lote = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({ isotopoId: "lutecio177", usuarioEmail: PERSONAS.tecnicoA.email, usuarioNombre: PERSONAS.tecnicoA.nombre }));
  const ficha = fichaDePrueba();
  await administrarLutecioTransaction(lote.id, {
    sedeId: SEDE_A, sedeNombre: "FUESMEN Central",
    pacienteFicha: ficha, pacienteNombre: "Paso T Lutecio reemplazaA", pacienteDni: "1",
    peso: 70, talla: 170, mciAdministrados: 90, actividadCalibrada: 150,
    isotopoId: "lu177", lote: "LU177-PASO-T-2", medicoResponsable: "Dr. Test", sitioInyeccion: "DMD",
    usuarioNombre: PERSONAS.tecnicoA.nombre, usuarioEmail: PERSONAS.tecnicoA.email,
    reemplazaA: "acta-anulada-de-prueba",
  });
  const actaSnap = await getDoc(doc(db, "actas", `lote_${lote.id}_1`));
  assert.equal(actaSnap.data().reemplazaA, "acta-anulada-de-prueba");
});

test("Paso T -- reemplazaA (campo extra, reglas SIN cambios): administrarMibgTransaction lo acepta y lo guarda", async () => {
  await loguearComo(PERSONAS.tecnicoA);
  const numeroLote = loteDePrueba();
  const lote = await addDoc(collection(db, "mibg_lote"), mibgLoteBase({ numeroLote, usuarioEmail: PERSONAS.tecnicoA.email, usuarioNombre: PERSONAS.tecnicoA.nombre }));
  const ficha = fichaDePrueba();
  await administrarMibgTransaction(lote.id, {
    sitioInyeccion: "DMD",
    sedeId: SEDE_A, sedeNombre: "FUESMEN Central",
    pacienteFicha: ficha, pacienteNombre: "Paso T MIBG reemplazaA", pacienteDni: "1",
    numeroLote, actividadCalibrada: 150, volumen: 10, actividadAdministrada: 18,
    usuarioNombre: PERSONAS.tecnicoA.nombre, usuarioEmail: PERSONAS.tecnicoA.email, observacion: "",
    reemplazaA: "acta-anulada-de-prueba",
  });
  const actaSnap = await getDoc(doc(db, "actas", `mibg_${lote.id}_1`));
  assert.equal(actaSnap.data().reemplazaA, "acta-anulada-de-prueba");
});

test("Paso T -- reemplazaA (campo extra, reglas SIN cambios): addActaI131Captacion lo acepta y lo guarda", async () => {
  await loguearComo(PERSONAS.admin);
  const ficha = fichaDePrueba();
  await addActaI131Captacion(i131Base("i131_captacion", {
    pacienteFicha: ficha, usuarioEmail: PERSONAS.admin.email, actividadAdministrada: 90, unidadActividad: "uCi",
    reemplazaA: "acta-anulada-de-prueba",
  }));
  const fichaUsadaSnap = await getDoc(doc(db, "fichasUsadas", fichaUsadaId(SEDE_A, ficha, "1")));
  const actaSnap = await getDoc(doc(db, "actas", fichaUsadaSnap.data().actaId));
  assert.equal(actaSnap.data().reemplazaA, "acta-anulada-de-prueba");
});
