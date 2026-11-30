import { collection, doc, getDoc, getDocs, onSnapshot, orderBy, limit, query, runTransaction, setDoc, where, serverTimestamp, writeBatch } from "firebase/firestore";
import { db } from "../../firebase.js";
import { conMensajeDeContingencia } from "../../helpers/erroresRed.js";
import { hoy, fmtFechaISO } from "../../helpers/formato.js";
import { normalizarLoteSeisDigitos } from "../../helpers/lote.js";
import { calcularCapsulaOficial, validarRangoFechaAdministracionCapsula, fechaCapsulaEsFutura } from "../../helpers/capsulaI131.js";
import { construirPayloadUsoCapsula } from "../../helpers/vialMadreHijoI131.js";

const actasCol = collection(db, "actas");
const generadoresCol = collection(db, "generadoresVistos");
const fichasUsadasCol = collection(db, "fichasUsadas");
// El id determinístico no puede depender de mayúsculas/espacios ni de
// guion-sí/guion-no tal como los tipeó cada quien -- eso hacía que el
// sistema tratara el mismo lote real como "generador nuevo" dos veces
// (pedía de nuevo la calibración). normalizarLoteSeisDigitos (helpers/
// lote.js, compartida con Ingreso en Inventario -- misma regla real del
// mismo proveedor, no una coincidencia) resuelve esto. El campo
// loteGenerador de la propia acta (lo que se ve en listado/CSV) usa esa
// misma normalización desde TabElucion.jsx -- acá sólo arma el id interno.
const generadorRef = (sedeId, loteGenerador) => doc(generadoresCol, `${sedeId}_${normalizarLoteSeisDigitos(loteGenerador)}`);
const PAGINA = 150;

// tipo: "paciente" | "marcacion". El filtro de fecha se aplica client-side
// sobre la página traída (como en VistaHistorial). El de sede SIEMPRE se
// aplica server-side, admin incluido -- un libro de actas es de UNA sede a
// la vez, nunca varias mezcladas (ni siquiera para admin). Para admin,
// sedeId tiene que ser sedeAuditando (roles/{email}), NO usuario.sede --
// la regla de Firestore ahora exige exactamente esa comparación para el
// caso admin (ver firestore.rules); pasar cualquier otra cosa rompe la
// consulta entera con permission-denied.
export function listenActas(tipo, callback, { sedeId } = {}) {
  const q = query(actasCol, where("tipo", "==", tipo), where("sedeId", "==", sedeId), orderBy("fecha", "desc"), limit(PAGINA));
  return onSnapshot(q, (snap) => {
    callback(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
  });
}

// Sin el limit(PAGINA) de arriba -- para tipos de acta donde el volumen real
// es chico (I-131: viales de Stock, Parte A -- "entran pocos por semana",
// confirmado con Pablo, 9/11) y por eso el límite de 150 no es una
// optimización, es directamente un bug: un vial viejo (fuera de las 150
// actas más recientes DE CUALQUIER tipo i131_vial de la sede) desaparecía
// del listado principal y de "Combinar viales", sin aviso. NO usar esto para
// tipos de volumen real alto (paciente/marcacion) -- ahí el límite sigue
// siendo necesario, ver listenActas arriba.
export function listenActasSinLimite(tipo, callback, { sedeId } = {}) {
  const q = query(actasCol, where("tipo", "==", tipo), where("sedeId", "==", sedeId), orderBy("fecha", "desc"));
  return onSnapshot(q, (snap) => {
    callback(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
  });
}

// Acotada por TIEMPO (fecha >= desde), nunca por cantidad -- a diferencia de
// listenActas/listenActasSinLimite de arriba. Pensada para los casos donde
// hace falta estar seguro de no perder ningún acta relevante sin leer la
// colección entera: "desde" tiene que ser una cota que, por construcción,
// cubra todo lo relevante (ver decaidoPorTeorica + fechaMenosMargenDias en
// decaimientoI131.js -- ahí está la demostración de por qué una ventana de
// tiempo, bien elegida, nunca excluye un acta que importe, sin importar
// cuántas haya). Mismo índice compuesto que ya usa listenActasMarcacionHoy
// (tipo, sedeId, fecha), ver firestore.indexes.json -- no hace falta uno
// nuevo. onSnapshot (no getDocs): esto alimenta vistas que deben actualizarse
// solas si otra sesión escribe mientras están abiertas (ver TabStockViales.jsx,
// TabPacientes.jsx).
export function listenActasDesdeFecha(tipo, callback, { sedeId, desde }) {
  const q = query(actasCol, where("tipo", "==", tipo), where("sedeId", "==", sedeId), where("fecha", ">=", desde));
  return onSnapshot(q, (snap) => {
    callback(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
  });
}

// Misma consulta que listenActasDesdeFecha, pero puntual (getDocs, no
// listener) -- para el detalle de un vial YA decaído (VialDetalle.jsx): ahí
// no hace falta quedar escuchando en vivo (nada debería seguir extrayendo de
// un vial decaído), sólo traer el historial completo una vez, al abrir el
// detalle ("a pedido", pedido explícito de Pablo).
export async function actasDesdeFecha(tipo, { sedeId, desde }) {
  const snap = await getDocs(query(actasCol, where("tipo", "==", tipo), where("sedeId", "==", sedeId), where("fecha", ">=", desde)));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

// Sólo las marcaciones (Libro 1) de HOY, de una sede -- fuente del selector
// de lote en Libro 2 (TabPacientes.jsx): el lote que un técnico puede
// elegir para un paciente es el que efectivamente se marcó hoy, no lo que
// haya en stock (confirmado como regla del negocio -- el evento que manda
// es la Marcación, no el Egreso). Filtro por farmId SIEMPRE client-side
// (no en la query) -- el volumen de marcaciones de un solo día es chico, no
// hace falta acotar server-side por eso. El rango de fecha (>=/<=) sí exige
// su propio índice compuesto (tipo,sedeId,fecha ASC) -- distinto del
// (tipo,sedeId,fecha DESC) que ya usa listenActas, confirmado con el error
// real de Firestore al probar sin él (ver firestore.indexes.json).
// Listener (no getDocs suelto): si se
// marca un lote nuevo mientras el form de Libro 2 está abierto, tiene que
// aparecer solo, sin recargar. "Hoy" se recalcula en cada llamada (no hay
// caché de la fecha) -- no hace falta ningún botón de "reiniciar", cambia
// de día solo.
//
// Caso real a tener en cuenta: el sedeId acá es el de "Guardar en sede"
// (TabPacientes.jsx), NO sedeAuditando -- un admin puede elegir guardar en
// una sede distinta de la que está auditando (soportado a propósito, ver
// comentario en ese banner). Si diverge, la regla de Firestore para admin
// (sedeId == sedeAuditando) rechaza esta consulta puntual -- comportamiento
// correcto, no un bug: si se está guardando en OTRA sede, no hay ninguna
// marcación de HOY de esa sede que este admin pueda ver para sugerir, así
// que una lista vacía (en vez de un error sin manejar) es la respuesta
// correcta -- el checkbox "ver todos los lotes en stock" sigue disponible
// para ese caso.
export function listenActasMarcacionHoy(sedeId, callback) {
  const desde = new Date(`${hoy()}T00:00:00`);
  const hasta = new Date(`${hoy()}T23:59:59.999`);
  const q = query(actasCol, where("tipo", "==", "marcacion"), where("sedeId", "==", sedeId), where("fecha", ">=", desde), where("fecha", "<=", hasta));
  return onSnapshot(q, (snap) => {
    callback(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
  }, () => callback([]));
}

// Para exportar CSV de un rango completo en modo "Ver todos" (sin el límite
// de PAGINA que tiene el listener de pantalla) -- getDocs suelto, no listener.
// sedeId siempre obligatorio, admin incluido -- mismo criterio que
// listenActas (ver comentario ahí): un libro es de UNA sede a la vez.
export async function actasPorRango(tipo, { desde, hasta, sedeId }) {
  const snap = await getDocs(query(
    actasCol,
    where("tipo", "==", tipo),
    where("sedeId", "==", sedeId),
    where("fecha", ">=", new Date(`${desde}T00:00:00`)),
    where("fecha", "<=", new Date(`${hasta}T23:59:59.999`)),
    orderBy("fecha", "desc"),
  ));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

// Un solo día de Marcación (Libro 1) para una sede -- caso especial de
// actasPorRango con tipo fijo "marcacion" y desde == hasta. Usado por
// TabPacientes.jsx SOLO cuando hay una fecha real de atención distinta de
// hoy (carga tardía, ver fechaFichaSiguiente/mostrarFechaReal): un día
// pasado no cambia, no amerita el listener en vivo que sí usa
// listenActasMarcacionHoy para el caso normal. Mismo shape de índice
// compuesto (tipo, sedeId, fecha) que ya usan listenActas/actasPorRango/
// listenActasMarcacionHoy -- no debería requerir ningún índice nuevo.
export function actasMarcacionPorFecha(sedeId, fecha) {
  return actasPorRango("marcacion", { desde: fecha, hasta: fecha, sedeId });
}

// Historial completo de I-131 por paciente (Parte C, para auditorías ARN) --
// consulta acotada directamente por pacienteDni + tipo (nunca trae el
// histórico de otros pacientes). Requiere el índice compuesto
// (tipo, pacienteDni, fecha desc) -- o (tipo, sedeId, pacienteDni, fecha
// desc) para técnico -- ver firestore.indexes.json.
// Antes existía acá una "excepción" para que admin pasara sedeId=null y
// viera TODAS las sedes de un mismo DNI -- bug real, encontrado con
// evidencia de staging: firestore.rules exige resource.data.sedeId ==
// miRol().sedeAuditando para admin, y Firestore no puede validar esa
// condición en una consulta sin ningún filtro where("sedeId", ...) --
// rechazaba las 10 consultas de HistorialPacienteI131 con permission-denied,
// para cualquier paciente, siempre (nunca funcionó en la práctica, sólo se
// notó al probar con un paciente de MIBG). Confirmado con Pablo: admin ve
// el historial sólo de la sede que está auditando en ese momento, igual
// que el resto de la app -- ver sedeEfectiva en TabRegistrosI131.jsx, el
// único llamador. El `if` de abajo queda igual (sigue soportando sedeId
// vacío si algún llamador futuro lo necesitara), pero ya no hay ningún
// caso real que lo ejercite.
//
// fromCache (snap.metadata.fromCache): con persistencia offline habilitada
// (ver firebase.js), un getDocs() sin conexión NO tira error -- devuelve en
// silencio lo último guardado en IndexedDB de este dispositivo, como si
// fuera una lectura fresca y completa. Probado contra staging real con la
// red del browser cortada (Playwright context.setOffline): el resultado
// completo (330 registros de prueba) volvió sin ningún error. Devolver este
// flag es lo único que le permite a HistorialPacienteI131.jsx avisar que el
// historial puede estar desactualizado, en vez de mostrarlo como confirmado.
export async function actasPorPacienteDni(tipo, { dni, sedeId, esAdmin }) {
  const clausulas = [where("tipo", "==", tipo), where("pacienteDni", "==", dni)];
  if (!esAdmin || sedeId) clausulas.push(where("sedeId", "==", sedeId));
  const snap = await getDocs(query(actasCol, ...clausulas, orderBy("fecha", "desc")));
  return { docs: snap.docs.map((d) => ({ id: d.id, ...d.data() })), fromCache: snap.metadata.fromCache };
}

// N° de Ficha (Libro 2): CORREGIDO para ser por sede, no global (confirmado
// con el usuario real -- cada sede lleva su propio libro de Actas en VM
// RIS, con numeración correlativa independiente; el mismo número se repite
// legítimamente entre sedes distintas). El id lleva sedeId como prefijo
// (mismo criterio que generadorRef arriba), así que la unicidad es por
// (sede, número), no por número solo -- ver nota larga en firestore.rules
// sobre por qué los marcadores de antes de esta corrección (sin sedeId en
// el id) quedan huérfanos, sin backfill.
//
// Mismo esquema de intento secuencial que mibg_${loteId}_${n}/
// lote_${loteId}_${n} (ver firestore.rules#fichaIntentoHabilitado) -- bug
// real: un marcador único y fijo por número (diseño original) no dejaba
// ningún id libre para volver a guardar la acta después de anularla y
// corregirla (ej. error de DNI). Cada intento es su propio marcador
// inmutable en su propia colección (fichasUsadas, lectura GLOBAL a
// propósito -- eso no cambió, sólo la unicidad pasó a ser por sede -- ver
// firestore.rules).
// data.pacienteFicha/fichaIntentoNro llegan YA resueltos desde el
// llamador (TabPacientes.jsx via resolverFichaIntento, o
// administrarLoteDosisUnicaTransaction en mibgLotes.js), nunca se
// recalculan acá para no tener dos fuentes de verdad sobre qué id
// corresponde.
const CAP_FICHA_INTENTOS = 5;
export const fichaUsadaRef = (sedeId, pacienteFicha, fichaIntentoNro) => doc(fichasUsadasCol, `${sedeId}_${pacienteFicha}_${fichaIntentoNro}`);
// Anulación de un intento de ficha -- vive en `actas` (mismo namespace
// `anula_...` de siempre), NO dentro de fichasUsadas: reusa la rama
// genérica 'anulacion' de actaValida() sin necesitar ninguna regla nueva.
// Ver anularActaTransaction más abajo, que la crea en la MISMA
// transacción que la anulación de la acta cuando corresponde.
export const anulaFichaRef = (sedeId, pacienteFicha, fichaIntentoNro) => doc(actasCol, `anula_ficha_${sedeId}_${pacienteFicha}_${fichaIntentoNro}`);

// Fase 1B: pacienteDni, mismo string que ya va en la acta (data.pacienteDni
// llega de TabPacientes.jsx ya con .trim(), ningún normalizado nuevo acá --
// a propósito, para no inventar una segunda fuente de verdad sobre el
// formato). Riesgo a futuro, sin resolver ahora: si algún día se cruza
// contra el padrón de VM RIS, un DNI con puntos/ceros a la izquierda/
// espacios internos tipeados distinto en cada sistema puede no matchear
// como string exacto -- recién sería un problema real al hacer ese cruce,
// no antes.
//
// Spread condicional, NO `pacienteDni: data.pacienteDni` directo -- bug
// real encontrado probando el caso "cliente viejo" (data sin el campo): el
// SDK de Firestore rechaza client-side (antes de llegar al servidor)
// cualquier valor `undefined` en un campo, así que escribirlo siempre
// rompía la escritura ENTERA para cualquier llamador que no mande DNI --
// exactamente lo opuesto de "campo opcional". Omitir la clave del todo
// cuando no viene definida es lo que de verdad la hace opcional.
export function datosFichaUsada(data, tipo, actaId) {
  return {
    pacienteFicha: data.pacienteFicha, pacienteFichaNum: parseInt(data.pacienteFicha, 10),
    fichaIntentoNro: data.fichaIntentoNro,
    pacienteNombre: data.pacienteNombre, sedeId: data.sedeId, actaId, tipo,
    ...(data.pacienteDni != null ? { pacienteDni: data.pacienteDni } : {}),
    fecha: serverTimestamp(),
  };
}

// Pre-chequeo amigable del lado cliente (aviso inmediato antes de intentar
// guardar, TabPacientes.jsx#chequearFicha) -- resuelve el PRIMER intento
// libre (1..5) para este número, igual que hace
// administrarLoteDosisUnicaTransaction en mibgLotes.js pero con getDoc
// suelto en vez de tx.get (no hay ninguna transacción abierta acá: los
// tipos que usan esto -- paciente/tc99m, los 6 de I-131 salvo MIBG -- son
// altas simples offline-safe, sin lectura previa real; esto es sólo para
// UX, la garantía real sigue siendo el choque server-side). La garantía
// real es la regla de Firestore, no esto -- si el estado cambió entre el
// chequeo y el guardado (carrera rara), el batch de guardado falla solo y
// se ve un error genérico, mismo riesgo residual que el resto del sistema.
//
// Devuelve { intento } si hay uno libre, o { bloqueadaPor } con los datos
// de quién lo tiene activo, o { agotado: true } si los 5 intentos están
// ocupados y activos.
export async function resolverFichaIntento(sedeId, pacienteFicha) {
  for (let n = 1; n <= CAP_FICHA_INTENTOS; n++) {
    const snap = await getDoc(fichaUsadaRef(sedeId, pacienteFicha, String(n)));
    if (!snap.exists()) return { intento: String(n) };
    const anulaSnap = await getDoc(anulaFichaRef(sedeId, pacienteFicha, String(n)));
    if (!anulaSnap.exists()) return { bloqueadaPor: snap.data() };
  }
  return { agotado: true };
}

// Sugerencia de precarga (ver TabPacientes.jsx#precargarSugerenciaFicha) --
// filtrada por sede (la del formulario activo), requiere el índice
// compuesto sedeId+pacienteFichaNum en firestore.indexes.json. Los
// marcadores de antes de la corrección de alcance por sede siguen
// contando acá (ya tenían sedeId como campo, sólo no estaba en el id), así
// que la sugerencia no "vuelve a cero" para ninguna sede -- ver nota larga
// más arriba sobre por qué en cambio SÍ dejan de bloquear.
export function listenUltimaFicha(sedeId, callback) {
  const q = query(fichasUsadasCol, where("sedeId", "==", sedeId), orderBy("pacienteFichaNum", "desc"), limit(1));
  return onSnapshot(q, (snap) => callback(snap.empty ? null : snap.docs[0].data().pacienteFichaNum));
}

// Versión one-shot (getDocs, no onSnapshot) del mismo query -- para
// refrescar la sugerencia de una sede recién elegida SIN esperar al
// primer snapshot del listener de arriba (que tras un cambio de sede
// todavía no llegó, mismo tipo de desfasaje que ya nos mordió con
// sedeId -- ver TabPacientes.jsx#precargarSugerenciaFicha). Mismo índice
// compuesto, ninguno nuevo.
export async function obtenerUltimaFicha(sedeId) {
  const q = query(fichasUsadasCol, where("sedeId", "==", sedeId), orderBy("pacienteFichaNum", "desc"), limit(1));
  const snap = await getDocs(q);
  return snap.empty ? null : snap.docs[0].data().pacienteFichaNum;
}

// Detección de carga tardía (Libro 2, TabPacientes.jsx): compara contra la
// ficha SIGUIENTE (N+1), no la anterior -- como el N° de Ficha no se
// reinicia por día (secuencia continua de VM RIS), comparar contra N-1
// daría un falso positivo todos los días para el primer paciente de la
// mañana (la ficha de ayer SIEMPRE es "de otro día", sin que eso implique
// ningún atraso real). N+1 sólo da señal real cuando alguien YA cargó el
// paciente siguiente -- evidencia genuina de estar completando un hueco.
// Misma fecha propia del marcador (fichasUsadas.fecha, ver
// datosFichaUsada) -- no hace falta ningún lookup al acta vinculada. Si
// N+1 tiene más de un marcador (reintentos tras anular), toma el de fecha
// más reciente -- el intento que probablemente quedó vigente; no es 100%
// infalible ante un caso raro (anular y reintentar otro día), pero es
// razonable para un aviso informativo, no bloqueante.
export async function fechaFichaSiguiente(sedeId, pacienteFicha) {
  const siguiente = parseInt(pacienteFicha, 10) + 1;
  const snap = await getDocs(query(fichasUsadasCol, where("sedeId", "==", sedeId), where("pacienteFichaNum", "==", siguiente)));
  if (snap.empty) return null;
  return snap.docs.map((d) => d.data().fecha).reduce((masReciente, f) => (!masReciente || f.toMillis() > masReciente.toMillis() ? f : masReciente), null);
}

// Crea la acta Y el marcador de ficha usada en el MISMO batch -- si el
// marcador choca (ficha ya usada por otra acta en ese mismo intento), el
// batch entero se rechaza, así que la acta tampoco se crea. Sigue siendo
// offline-safe (un solo batch, sin lectura previa) -- data.fichaIntentoNro
// ya viene resuelto por el llamador (ver resolverFichaIntento arriba).
function crearActaConFicha(tipo, data) {
  const batch = writeBatch(db);
  const actaRef = doc(actasCol);
  batch.set(actaRef, { ...data, tipo, fecha: serverTimestamp() });
  batch.set(fichaUsadaRef(data.sedeId, data.pacienteFicha, data.fichaIntentoNro), datosFichaUsada(data, tipo, actaRef.id));
  return batch.commit();
}

export function addActaPaciente(data) {
  return crearActaConFicha("paciente", data);
}

// Bug real encontrado (Pablo, evidencia propia): con 2 egresos + 2
// marcaciones reales (stock a 0), se pudo crear una TERCERA marcación del
// mismo lote sin ningún egreso real que la respalde -- el selector de
// TabMarcacion.jsx deduplicaba por texto de lote (perdía la cuenta de
// cuántos egresos existían) y el servidor no exigía nada contra
// movimientos/stock. "1 egreso = 1 marcación", confirmado -- firestore.rules
// (movimientoValido/esMotivoDescarte) exige cantidad == 1 para los egresos
// de marcación desde su creación; el descarte conserva cantidad libre, pero
// nunca es candidato de marcación. Los egresos de antes de esa regla pueden
// tener cantidad > 1 igual, sin que cambie nada acá.
//
// data.egresoMovimientoId (camino normal) o data.confirmoSinEgreso (checkbox
// "Ver todo el stock", TabMarcacion.jsx) -- exactamente uno de los dos,
// nunca ambos, nunca ninguno (ver firestore.rules#actaValida). El llamador
// (guardar() en TabMarcacion.jsx) ya arma `data` con uno u otro, nunca los
// dos juntos.
//
// Camino confirmoSinEgreso: alta simple offline-safe, sin lectura previa --
// igual que siempre, sólo que ahora el flag queda persistido (transparente,
// nunca un agujero silencioso).
//
// Camino egresoMovimientoId: mismo patrón EXACTO que
// administrarLoteDosisUnicaTransaction (mibgLotes.js) -- la propia acta de
// marcación ES el marcador de "este egreso ya se usó"
// (marcacion_${egresoMovimientoId}_${n}, intentos 1..5, create-only,
// progresión secuencial vía anulación). anularActaTransaction no necesitó
// ningún cambio para esto: ya crea anula_${acta.id} sin importar la forma
// del id, así que anular una marcación con este id determinístico libera el
// egreso automáticamente (intentoHabilitado, en las reglas, ya sabe leer
// ese mismo patrón -- lo comparte con MIBG/Lutecio-177).
const CAP_INTENTOS_MARCACION = 5;

export function addActaMarcacion(data) {
  if (data.confirmoSinEgreso) {
    const batch = writeBatch(db);
    batch.set(doc(actasCol), { ...data, tipo: "marcacion", fecha: serverTimestamp() });
    return batch.commit();
  }
  const { egresoMovimientoId, ...resto } = data;
  const movimientoRef = doc(db, "movimientos", egresoMovimientoId);
  const anulaMovRef = doc(db, "movimientos", `anula_${egresoMovimientoId}`);
  return conMensajeDeContingencia(() =>
    runTransaction(db, async (tx) => {
      const movSnap = await tx.get(movimientoRef);
      if (!movSnap.exists()) throw new Error("El egreso elegido ya no existe.");
      if (movSnap.data().tipo !== "egreso") throw new Error("La referencia elegida no es un egreso.");
      const anulaMovSnap = await tx.get(anulaMovRef);
      if (anulaMovSnap.exists()) throw new Error("Este egreso fue anulado -- no se puede usar para una marcación.");

      for (let n = 1; n <= CAP_INTENTOS_MARCACION; n++) {
        const marcacionRef = doc(actasCol, `marcacion_${egresoMovimientoId}_${n}`);
        const marcacionSnap = await tx.get(marcacionRef);
        if (!marcacionSnap.exists()) {
          tx.set(marcacionRef, { ...resto, tipo: "marcacion", egresoMovimientoId, intentoNro: String(n), fecha: serverTimestamp() });
          return;
        }
        const anulaSnap = await tx.get(doc(actasCol, `anula_marcacion_${egresoMovimientoId}_${n}`));
        if (!anulaSnap.exists()) throw new Error("Este egreso ya fue usado en otra marcación.");
      }
      throw new Error("Este egreso ya tuvo demasiadas correcciones -- contactá soporte.");
    })
  );
}

// Gestión I-131: 7 tipos planos (mismo criterio que transferencia_salida/
// transferencia_entrada en movimientos, no un campo "subtipo") -- cada uno
// tiene su propio requisito de campos y de permiso en actaValida(). Dosis
// terapéutica de hipertiroidismo/ablativa y los 4 diagnósticos (Captación/
// Centellograma/Captación y Centellograma/Dosis de barrido corporal)
// exigen accesoTerapiaI131 (o admin) del lado servidor; Barrido corporal no.
function addActaI131(tipo, data) {
  return crearActaConFicha(tipo, data);
}

// unidadActividad la fija el llamador según el tipo (nunca a elección del
// técnico) -- ver nota en TabPacientes.jsx#guardar. La regla de Firestore
// valida que coincida con lo esperado para cada tipo, no confía en el valor
// que mande el cliente.
export const addActaI131Ablativa = (data) => addActaI131("i131_ablativa", data);
export const addActaI131Dosis = (data) => addActaI131("i131_dosis", data);
export const addActaI131Barrido = (data) => addActaI131("i131_barrido", data);
// Dosis de barrido corporal: registro simple de una sola vez (día de la
// administración) -- mismos campos que un diagnóstico simple (ver
// esTipoDiagnosticoI131 en firestore.rules), nunca dosisActaId (nunca hay
// una dosis previa que vincular) ni seguimiento posterior.
export const addActaI131DosisBarrido = (data) => addActaI131("i131_dosis_barrido", data);
export const addActaI131Captacion = (data) => addActaI131("i131_captacion", data);
export const addActaI131Centellograma = (data) => addActaI131("i131_centellograma", data);
export const addActaI131CaptacionCentellograma = (data) => addActaI131("i131_captacion_centellograma", data);

// Stock de viales I-131 (espacio de cálculo, Parte A) -- mismo writeBatch
// simple, sin lectura previa. "vial" es create-only igual que todo lo demás
// (corrección de un error de carga = anular + volver a cargar, mismo patrón
// que el resto de las actas). "extraccion" no bloquea por transacción contra
// otra extracción concurrente del mismo vial -- decisión explícita, ver nota
// en TabStockViales.jsx: es un acto manual/supervisado, no un depósito
// compartido de alta concurrencia. Su desglosePorVial queda congelado con los
// valores calculados en el momento de guardar, para que una consulta futura
// nunca recalcule (y por lo tanto nunca cambie) el número ya mostrado/usado.
//
// NO pasan por addActaI131()/crearActaConFicha (bug real, visto al probar
// "Nuevo vial de I-131"): un vial y una extracción no son registros de
// paciente, nunca tienen pacienteFicha/fichaIntentoNro -- crearActaConFicha
// intentaba igual escribir un marcador en fichasUsadas con esos campos
// undefined, y el SDK cliente de Firestore rechaza cualquier set() con un
// campo undefined antes de llegar al server. Mismo patrón simple que
// addActaMarcacion: un único set() del acta, sin marcador de ficha.
export function addActaI131Vial(data) {
  const batch = writeBatch(db);
  batch.set(doc(actasCol), { ...data, tipo: "i131_vial", fecha: serverTimestamp() });
  return batch.commit();
}

export function addActaI131Extraccion(data) {
  const batch = writeBatch(db);
  batch.set(doc(actasCol), { ...data, tipo: "i131_extraccion", fecha: serverTimestamp() });
  return batch.commit();
}

// Stock madre/hijo I-131 (28/11, plan madre/hijo, Etapa 3a) -- alta de un
// stock madre (solución o cápsula). Escritura idéntica a addActaI131Vial
// (mismo batch de 1 doc, tipo i131_vial) -- implementación propia, en vez
// de delegar, SOLO para poder devolver el id del doc creado (prepararHijo
// lo necesita para armar madreId); addActaI131Vial no se toca porque su
// valor de retorno hoy no lo usa ningún llamador (TabStockViales.jsx sólo
// espera que termine) y no hace falta arriesgar ese cambio ahí.
export function altaStockMadre(data) {
  const ref = doc(actasCol);
  const batch = writeBatch(db);
  batch.set(ref, { ...data, tipo: "i131_vial", fecha: serverTimestamp() });
  return batch.commit().then(() => ref.id);
}

// prepararHijo: UN writeBatch que crea el stock hijo (id nuevo,
// doc(actasCol)) y su preparación (id determinístico prep_<hijoId>) --
// nunca uno sin el otro, mismo patrón de atomicidad que ya usa
// administrarLoteDosisUnicaTransaction para lote+ficha, pero con batch en
// vez de transacción (no hace falta leer nada antes de escribir: el id del
// hijo es nuevo, no hay intento secuencial que resolver). `hijo`/
// `preparacion` vienen de construirPayloadHijo (vialMadreHijoI131.js) --
// este servicio sólo les pone tipo/fecha/hijoId, igual que
// addActaI131Vial/addActaI131Extraccion ya hacen con tipo/fecha.
export function prepararHijo({ hijo, preparacion }) {
  const hijoRef = doc(actasCol);
  const prepRef = doc(actasCol, `prep_${hijoRef.id}`);
  const batch = writeBatch(db);
  batch.set(hijoRef, { ...hijo, tipo: "i131_vial", fecha: serverTimestamp() });
  batch.set(prepRef, { ...preparacion, tipo: "i131_extraccion", hijoId: hijoRef.id, fecha: serverTimestamp() });
  return batch.commit().then(() => ({ hijoId: hijoRef.id, prepId: prepRef.id }));
}

// usarCapsula: mismo esquema de intento secuencial 1..5 que
// administrarLoteDosisUnicaTransaction (mibgLotes.js) ya usa para MIBG/
// Lutecio-177 -- id determinístico `capsula_${vialId}_${n}`, se busca el
// primer intento SIN acta creada todavía, verificando de paso que ningún
// intento anterior siga activo (existe y no anulado). A diferencia de esa
// función, acá NO hay ficha de paciente que resolver -- el uso de la
// cápsula es una extracción más (como cualquier i131_extraccion), la
// ficha/nombre/DNI del paciente viven en el acta de dosis que se vincula
// DESPUÉS por extraccionId (D13, ya confirmado sin cambio de reglas).
// Regla de negocio confirmada por Pablo (28/11, revisión): la actividad y
// la fecha de la ETIQUETA son las YA cargadas en el ingreso del madre
// cápsula (actividadCalibrada/fechaCalibracion) -- NUNCA se vuelven a
// tipear acá. Se leen DEL VIAL dentro de la MISMA transacción (mismo
// tx.get ya usado para chequear forma/anulación), así que
// calcularCapsulaOficial también corre adentro, y si bloquea
// (diasDiferencia < 0) se tira el error ANTES de cualquier tx.set --
// ninguna escritura queda a mitad de camino.
// fmtFechaISO (formato.js) convierte el Timestamp guardado a "YYYY-MM-DD"
// en horario LOCAL (getFullYear/getMonth/getDate, nunca UTC) -- mismo
// anti-corrimiento que diasV/diferenciaDias; verificado que
// fechaCalibracion se guarda como Date/Timestamp (TabStockViales.jsx:283,
// `new Date(formVial.fechaCalibracion)` sobre un <input type=
// "datetime-local">, sin sufijo de zona -- se interpreta en horario LOCAL
// al crear el Date, y fmtFechaISO lo vuelve a leer con los mismos
// getters locales, así que el día no se corre en ninguna de las 2 puntas).
const CAP_INTENTOS_CAPSULA = 5;

export function usarCapsula(vialId, datos) {
  const { fechaAdministracion, actividadMedida, unidadActividadMedida, sedeId, usuarioEmail, esAdmin, motivo } = datos;
  return conMensajeDeContingencia(() =>
    runTransaction(db, async (tx) => {
      const vialSnap = await tx.get(doc(actasCol, vialId));
      if (!vialSnap.exists()) throw new Error("Este stock de cápsula no existe.");
      const vial = vialSnap.data();
      if (vial.forma !== "capsula") throw new Error("Este vial no es un stock de cápsula.");
      const anulaVialSnap = await tx.get(doc(actasCol, `anula_${vialId}`));
      if (anulaVialSnap.exists()) throw new Error("Esta cápsula fue anulada -- no se puede usar.");

      const actividadEtiqueta = vial.actividadCalibrada;
      const fechaEtiqueta = fmtFechaISO(vial.fechaCalibracion);
      const oficial = calcularCapsulaOficial({ actividadEtiqueta, fechaEtiqueta, fechaAdministracion });
      if (oficial.bloqueado) {
        throw new Error("La fecha de administración no puede ser anterior a la fecha de la etiqueta de la cápsula.");
      }
      // D16 (29/11, Etapa 3b-2b): rango de la fecha de administración,
      // SIEMPRE relativo a HOY -- independiente del chequeo de arriba
      // (D11, relativo a la fecha de la ETIQUETA). D11 se evalúa primero
      // porque es un error de carga sobre el propio dato de la etiqueta;
      // D16 es una política de ventana operativa, evaluada después.
      const rango = validarRangoFechaAdministracionCapsula({ fechaAdministracion, hoy: hoy(), esAdmin, motivo });
      if (!rango.ok) throw new Error(rango.mensaje);
      const payloadUso = construirPayloadUsoCapsula({
        sedeId, usuarioEmail, vialId,
        actividadCalculada: oficial.actividadOficial,
        actividadMedida, unidadActividadMedida,
        actividadEtiqueta, fechaEtiqueta, fechaAdministracionCapsula: fechaAdministracion, diasDiferencia: oficial.diasDiferencia,
        motivoFechaRetroactiva: rango.esRetroactiva ? motivo.trim() : undefined,
      });

      for (let n = 1; n <= CAP_INTENTOS_CAPSULA; n++) {
        const usoRef = doc(actasCol, `capsula_${vialId}_${n}`);
        const usoSnap = await tx.get(usoRef);
        if (!usoSnap.exists()) {
          tx.set(usoRef, { ...payloadUso, tipo: "i131_extraccion", intentoNro: String(n), fecha: serverTimestamp() });
          return { id: usoRef.id, intentoNro: String(n) };
        }
        const anulaUsoSnap = await tx.get(doc(actasCol, `anula_${usoRef.id}`));
        if (!anulaUsoSnap.exists()) throw new Error("Esta cápsula ya fue usada -- no se puede volver a usar.");
      }
      throw new Error("Esta cápsula ya tuvo demasiadas correcciones de uso -- contactá soporte.");
    })
  );
}

// crearDosisConUsoCapsula -- "propuesta B atómica" (29/11, Etapa B2,
// aprobada por Pablo): el uso de la cápsula y la dosis de paciente que lo
// referencia se escriben JUNTOS, en UN SOLO writeBatch PLANO -- SIN
// transacción y SIN ninguna lectura previa, mismo criterio offline-safe
// que crearActaConFicha. La garantía real contra 2 técnicos eligiendo la
// misma cápsula a la vez es el id create-only capsula_<vialId>_<n>
// (firestore.rules, allow update:false) -- no una lectura: si ambos
// calculan el mismo n (ninguno vio todavía el write del otro), el que
// llega después pierde TODO el batch (uso + dosis + fichasUsadas caen
// juntos), nunca sólo una parte.
//
// `capsula` ({ id, actividadCalibrada, fechaCalibracion }) y `intentoNro`
// ya vienen resueltos por el llamador con datos YA CARGADOS en memoria
// (vialesI131/extraccionesI131, TabPacientes.jsx) -- ver
// siguienteIntentoCapsula (capsulaI131.js), mismo criterio que
// fichaIntentoNro ya resuelto por resolverFichaIntento antes de llegar
// acá. `datosDosis` es el mismo payload que ya arma TabPacientes.jsx para
// addActaI131Ablativa/Dosis/DosisBarrido (sedeId, usuarioEmail,
// pacienteFicha, fichaIntentoNro, pacienteNombre, pacienteDni,
// actividadAdministrada YA en mCi -- estos 3 tipos siempre la tipean en
// mCi, nunca µCi, ver TabPacientes.jsx#guardar -- lote/indicacion si
// aplica, observacion), SIN extraccionId/sinExtraccionVial (los resuelve
// esta función). `fechaParaOficial` ("YYYY-MM-DD") es fechaRealAtencion
// recortada a día si se informó, o hoy() si no -- la resuelve el
// llamador (TabPacientes.jsx), nunca esta función.
//
// D11 (fecha anterior a la etiqueta) y fecha futura (D13/B3, excepción
// SOLO-CLIENTE más, ver fechaCapsulaEsFutura) se validan AQUÍ TAMBIÉN,
// con mensaje claro -- nunca confía sólo en que la pantalla ya los haya
// bloqueado antes de llamar.
//
// fichasUsadas: NO se llama a crearActaConFicha (ésa arma y commitea SU
// PROPIO batch de 2 escrituras, no se puede inyectar una 3ª adentro) --
// se reusan fichaUsadaRef/datosFichaUsada (los mismos helpers que
// crearActaConFicha ya usa internamente) para no duplicar la fórmula del
// marcador, sólo se las agrega como una escritura más de este batch.
//
// async (29/11, hallazgo real al escribir los tests de emulador) -- NO
// una función plana: los 3 `throw` de abajo (D11, fecha futura, intento
// agotado) son chequeos SÍNCRONOS, antes de llegar a ningún batch.commit().
// Sin `async`, esos throw escapan CRUDOS (nunca se convierten en una
// promise rechazada) -- igual que el bug real ya encontrado y corregido
// en addActaI131Extraccion esta misma sesión: rompían el patrón fire-and-
// forget (`.then().catch()`) que TabPacientes.jsx#guardar() necesita,
// porque el throw pasa ANTES de que exista ningún `.catch()` que lo
// atrape.
export async function crearDosisConUsoCapsula({ tipoDosis, datosDosis, capsula, intentoNro, fechaParaOficial }) {
  const fechaEtiqueta = fmtFechaISO(capsula.fechaCalibracion);
  const oficial = calcularCapsulaOficial({ actividadEtiqueta: capsula.actividadCalibrada, fechaEtiqueta, fechaAdministracion: fechaParaOficial });
  if (oficial.bloqueado) {
    throw new Error("La fecha de administración no puede ser anterior a la fecha de la etiqueta de la cápsula.");
  }
  if (fechaCapsulaEsFutura(fechaParaOficial, hoy())) {
    throw new Error("La fecha de administración no puede ser futura.");
  }
  if (!(intentoNro >= 1 && intentoNro <= 5)) {
    throw new Error("Esta cápsula ya tuvo demasiadas correcciones de uso -- contactá soporte.");
  }

  const dosisRef = doc(actasCol);
  const usoRef = doc(actasCol, `capsula_${capsula.id}_${intentoNro}`);
  const payloadUso = construirPayloadUsoCapsula({
    sedeId: datosDosis.sedeId, usuarioEmail: datosDosis.usuarioEmail, vialId: capsula.id,
    actividadCalculada: oficial.actividadOficial,
    // Decisión de Pablo (Etapa B2): el valor medido en el activímetro ES
    // la actividadAdministrada de la dosis -- no hay un "medido" aparte,
    // así que el uso copia ese MISMO valor (ya en mCi, sin conversión).
    actividadMedida: datosDosis.actividadAdministrada, unidadActividadMedida: "mci",
    actividadEtiqueta: capsula.actividadCalibrada, fechaEtiqueta, fechaAdministracionCapsula: fechaParaOficial, diasDiferencia: oficial.diasDiferencia,
  });

  const batch = writeBatch(db);
  batch.set(usoRef, { ...payloadUso, tipo: "i131_extraccion", intentoNro: String(intentoNro), dosisActaId: dosisRef.id, fecha: serverTimestamp() });
  batch.set(dosisRef, { ...datosDosis, extraccionId: usoRef.id, tipo: tipoDosis, fecha: serverTimestamp() });
  batch.set(fichaUsadaRef(datosDosis.sedeId, datosDosis.pacienteFicha, datosDosis.fichaIntentoNro), datosFichaUsada(datosDosis, tipoDosis, dosisRef.id));
  return batch.commit().then(() => ({ dosisId: dosisRef.id, usoId: usoRef.id }));
}

// Resultado de %Captación (espacio de cálculo, Parte B) -- vinculado por
// dosisActaId al registro original de Captación/Centellograma/Captación y
// Centellograma (mismo patrón que dosisActaId ya usa para vincular un
// Barrido/diagnóstico a la dosis que lo motivó). porcentajeCaptacion se
// calcula y congela en el cliente al guardar -- a diferencia del
// decaimiento, esta fórmula no depende de cuándo se consulta, así que no
// hay riesgo de que "cambie"; se guarda igual para no recalcular en cada
// render y para que el CSV lo tenga directo.
//
// Id determinístico `captacion_${dosisActaId}_${momento}` (Parte C, control
// de secuencia hora/24h/48h) -- mismo truco que anula_${id}/generadoresVistos:
// si alguien intenta cargar el mismo momento dos veces para el mismo caso,
// el segundo intento choca con un doc inmutable ya existente y las reglas lo
// rechazan solas (allow update: false), sin necesitar lógica de dedup aparte.
const resultadoCaptacionRef = (dosisActaId, momento) => doc(actasCol, `captacion_${dosisActaId}_${momento}`);

export function addActaI131CaptacionResultado(data) {
  return setDoc(resultadoCaptacionRef(data.dosisActaId, data.momento), { ...data, tipo: "i131_captacion_resultado", fecha: serverTimestamp() });
}

// "Finalizar seguimiento" (Parte C): evento nuevo e inmutable, nunca una
// edición del resultado 48h -- el nombre describe exactamente lo que hace,
// bloquea cargar más resultados de %Captación para ESTE dosisActaId
// puntual (no cierra nada más amplio del paciente). Id determinístico
// `fin_${dosisActaId}` -- la regla de i131_captacion_resultado usa
// exists() contra este mismo path para rechazar altas nuevas una vez
// finalizado, mismo mecanismo que loteGeneradorVisto en Elución.
const seguimientoFinRef = (dosisActaId) => doc(actasCol, `fin_${dosisActaId}`);

export function addActaI131SeguimientoFin(data) {
  return setDoc(seguimientoFinRef(data.dosisActaId), { ...data, tipo: "i131_seguimiento_fin", fecha: serverTimestamp() });
}

// Libro 3 (Elución Mo-99/Tc-99m). getDoc directo por id determinístico
// (sedeId_loteGenerador), no una query -- funciona aunque el lote tenga
// meses de historial, no depende de estar dentro de los últimos PAGINA
// registros. Lo usa el formulario para decidir si pedir actividadCalibrada;
// la regla de Firestore hace el mismo chequeo del lado servidor
// (loteGeneradorVisto en firestore.rules), así que esto es sólo para la UI.
export async function loteGeneradorYaRegistrado(sedeId, loteGenerador) {
  const snap = await getDoc(generadorRef(sedeId, loteGenerador));
  return snap.exists();
}

// Mismo writeBatch simple que marcación/paciente (sin lectura previa,
// offline-safe). Si es la primera elución de este lote/serie en la sede, el
// mismo batch crea el marcador -- la regla exige actividadCalibrada
// exactamente cuando ese marcador todavía no existe, así que hay que
// crearlo en el mismo batch que la propia acta, no después. El marcador
// también lleva su PROPIA actividadCalibrada (denormalizada de la acta) --
// mitigación de la auditoría (hallazgo #5): sin backend no se puede exigir
// "este write ocurre en el mismo batch que una elución válida", así que en
// cambio se sube el costo de pre-crear un marcador falso vía SDK directo
// (además del id exacto, ahora hace falta un número > 0 plausible).
export function addActaElucion(data, esPrimeraVez) {
  const batch = writeBatch(db);
  batch.set(doc(actasCol), { ...data, tipo: "elucion", fecha: serverTimestamp() });
  if (esPrimeraVez) {
    batch.set(generadorRef(data.sedeId, data.loteGenerador), {
      sedeId: data.sedeId, loteGenerador: data.loteGenerador, primeraFecha: serverTimestamp(), usuarioEmail: data.usuarioEmail,
      actividadCalibrada: data.actividadCalibrada,
      // fechaCalibracion/fechaVencimiento/numeroGenerador: mismo criterio de
      // denormalización que actividadCalibrada ya tenía (ver firestore.rules
      // #generadorValido) -- numeroGenerador es el dato IMPRESO en la
      // etiqueta física, distinto de loteGenerador, puramente informativo.
      fechaCalibracion: data.fechaCalibracion, fechaVencimiento: data.fechaVencimiento, numeroGenerador: data.numeroGenerador,
    });
  }
  return batch.commit();
}

// Anulaciones de actas: mismo espíritu que movimientos (requisito 8,
// inmutabilidad) -- actas sigue create-only, nunca se edita ni se borra la
// original. Anular crea un acta nueva, tipo "anulacion", vinculada por
// anulaId con id determinístico (`anula_${actaId}`): si dos admins anulan la
// misma acta casi al mismo tiempo, la transacción rechaza al segundo intento
// en vez de pisar el motivo del primero. No hace falta el mismo mecanismo de
// operacionId que egreso/transferencia -- acá el id de la propia acta ya es
// una clave estable, no generada por el cliente en cada click.
// Si la acta que se anula tiene pacienteFicha/fichaIntentoNro (los 5 tipos
// que pasan por crearActaConFicha/administrarLoteDosisUnicaTransaction),
// en la MISMA transacción se anula también ESE intento de ficha
// (actas/anula_ficha_${sedeId}_${numero}_${intento}, ver fichaAnulada en
// firestore.rules) -- así el siguiente intento queda libre para corregir
// (ej. error de DNI), mismo mecanismo que ya libera un lote de MIBG/
// Lutecio-177 al anular su acta de uso. Genérica: los tipos SIN ficha
// (marcación, elución, lotes, movimientos) no llevan estos campos, así
// que acá no pasa nada extra para ellos.
// tipoAnulacion (Paso T, 19/11, sólo cliente -- firestore.rules todavía no
// lo exige): undefined para los 5 llamadores sin ficha (elución, marcación,
// lotes MIBG/Lutecio-177) -- el spread condicional evita escribir un
// `undefined` crudo, mismo motivo que pacienteDni en datosFichaUsada más
// arriba. Va en LOS DOS tx.set (acta y ficha) para que ambos marcadores de
// anulación lleven el mismo dato, igual que ya pasa con motivo.
// D1 (stock madre/hijo, 28/11, Etapa 3a): una preparación (i131_extraccion
// con hijoId) nunca se anula sola -- firestore.rules ya la rechaza
// (anulaCascadaMadreHijo, Etapa 1), esto corta ACÁ para devolver un error
// claro en vez de un permission-denied crudo. Hay que anular el stock
// hijo completo (ver más abajo: arrastra su preparación en la misma
// transacción). D9 (madre con hijos activos) NO se bloquea acá -- sin
// forma barata de listar los hijos de un madre sin índice nuevo, queda
// como excepción sólo-cliente documentada en el plan (juicio humano).
export function anularActaTransaction(acta, motivo, usuario, tipoAnulacion) {
  if (acta.tipo === "i131_extraccion" && acta.hijoId) {
    return Promise.reject(new Error("No se puede anular la preparación de un stock hijo por separado -- anulá el stock hijo completo."));
  }
  const anulacionRef = doc(actasCol, `anula_${acta.id}`);
  const fichaAnulaRef = acta.pacienteFicha && acta.fichaIntentoNro
    ? anulaFichaRef(acta.sedeId, acta.pacienteFicha, acta.fichaIntentoNro)
    : null;
  // D1, sentido hijo -> preparación: anular un stock hijo (i131_vial con
  // madreId) arrastra, en la MISMA transacción, la anulación de su
  // preparación (id determinístico prep_<hijoId>, igual que fichaAnulaRef
  // arrastra la ficha). Un madre (sin madreId) NUNCA arrastra a sus hijos
  // (D10) -- por eso este chequeo es sólo 'i131_vial' + 'madreId', nunca al
  // revés. Un uso de cápsula (i131_extraccion con usoCapsulaDe, sin
  // hijoId) no entra en ninguna de las 2 ramas -- se anula como cualquier
  // extracción, sin arrastrar nada.
  const prepAnulaRef = acta.tipo === "i131_vial" && acta.madreId
    ? doc(actasCol, `anula_prep_${acta.id}`)
    : null;
  return conMensajeDeContingencia(() =>
    runTransaction(db, async (tx) => {
      const yaAnuladaSnap = await tx.get(anulacionRef);
      if (yaAnuladaSnap.exists()) throw new Error("Esta acta ya fue anulada.");
      tx.set(anulacionRef, {
        tipo: "anulacion", anulaId: acta.id, sedeId: acta.sedeId,
        fecha: serverTimestamp(), motivo,
        ...(tipoAnulacion ? { tipoAnulacion } : {}),
        usuarioNombre: usuario.nombre, usuarioEmail: usuario.email,
      });
      if (fichaAnulaRef) {
        // anulaId tiene que coincidir con `actaId == 'anula_' + d.anulaId`
        // en firestore.rules -- mismo prefijo de sede que fichaAnulaRef
        // (línea 299), sin el 'anula_' inicial.
        tx.set(fichaAnulaRef, {
          tipo: "anulacion", anulaId: `ficha_${acta.sedeId}_${acta.pacienteFicha}_${acta.fichaIntentoNro}`, sedeId: acta.sedeId,
          fecha: serverTimestamp(), motivo,
          ...(tipoAnulacion ? { tipoAnulacion } : {}),
          usuarioNombre: usuario.nombre, usuarioEmail: usuario.email,
        });
      }
      if (prepAnulaRef) {
        tx.set(prepAnulaRef, {
          tipo: "anulacion", anulaId: `prep_${acta.id}`, sedeId: acta.sedeId,
          fecha: serverTimestamp(), motivo,
          ...(tipoAnulacion ? { tipoAnulacion } : {}),
          usuarioNombre: usuario.nombre, usuarioEmail: usuario.email,
        });
      }
    })
  );
}

// Listener chico y compartido (Libro 1 y Libro 2) sólo para saber qué actas
// están anuladas -- no se mezcla con listenActas porque ese filtra por
// tipo "paciente"/"marcacion" y las anulaciones son su propio tipo. Sin
// límite ni orderBy: son poco frecuentes (correcciones, no carga normal), y
// a diferencia del listener paginado de movimientos, una anulación vieja
// nunca deja de reflejarse por haber quedado fuera de una página.
// onError (Paso CSV con anuladas, 19/11): opcional, default no-op -- ningún
// llamador existente (8, ver grep) lo pasaba ni lo necesita; sólo
// TabPacientes.jsx/TabRegistrosI131.jsx lo usan para no exportar un CSV
// que diría "Vigente" en TODAS las filas si este listener nunca pudo
// conectar (antes: sin este 3er argumento, onSnapshot no tenía ningún
// manejo de error -- un fallo quedaba completamente silencioso, sin
// avisar ni acá ni en los otros 7 llamadores).
export function listenAnulacionesActas(callback, { sedeId } = {}, onError = () => {}) {
  return onSnapshot(query(actasCol, where("tipo", "==", "anulacion"), where("sedeId", "==", sedeId)), (snap) => {
    callback(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
  }, onError);
}

// Mismo dato que listenAnulacionesActas pero puntual (getDocs, no listener)
// -- para la impresión mensual (ver components/impresion/), que arma el
// documento una vez, no necesita quedar escuchando. A propósito SIN acotar
// por fecha: una anulación puede ocurrir en un mes distinto al del acta
// original (se anula semanas después), y el archivo impreso de un mes tiene
// que reflejar el estado ACTUAL de cada acta de ese mes, igual que la
// pantalla -- no el estado que tenía al momento de imprimir un mes anterior.
export async function anulacionesPorSede(sedeId) {
  const snap = await getDocs(query(actasCol, where("tipo", "==", "anulacion"), where("sedeId", "==", sedeId)));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}
