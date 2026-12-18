import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { Badge } from "../../components/ui/Badge.jsx";
import { Btn } from "../../components/ui/Btn.jsx";
import { Input } from "../../components/ui/Input.jsx";
import { Sel } from "../../components/ui/Sel.jsx";
import { ListaSeleccionable } from "../../components/ui/ListaSeleccionable.jsx";
import { CasilleroExcepcion } from "../../components/ui/CasilleroExcepcion.jsx";
import { dedupeLotesPorFarm } from "../../helpers/dedupeLotesPorFarm.js";
import { QRScanner } from "../../components/scanner/QRScanner.jsx";
import { ModalAnularActa } from "../../components/actas/ModalAnularActa.jsx";
import { CartelFichasFaltantes } from "../../components/actas/CartelFichasFaltantes.jsx";
import { fmtF, fmtTs, fmtHora, fmtFechaISO, hoy, normalizarNombrePaciente, agruparPorFecha } from "../../helpers/formato.js";
import { descargarArchivo } from "../../helpers/descargarArchivo.js";
import { nombreArchivoLibro } from "../../helpers/nombreArchivoLibro.js";
import { parseQR } from "../../helpers/qr.js";
import { matchEstudioCatalogo } from "../../helpers/catalogoEstudio.js";
import { prepararSonidoEscaneo } from "../../helpers/feedbackEscaneo.js";
import { registrarLog } from "../../helpers/debugLog.js";
import { farmsDeSede } from "../../helpers/stock.js";
import { normalizarFicha, compararPorSedeYFichaDescendente } from "../../helpers/fichaPaciente.js";
import { crearGuardDeSecuencia } from "../../helpers/guardSecuencia.js";
import { SUBTIPO_BARRIDO_LABEL, tipoLabelInfo } from "../../constants/tipoI131.js";
import { UMBRAL_SOSPECHA } from "../../helpers/huecosFicha.js";
import { TEXTO_SIN_RADIOFARMACO } from "../../constants/sinRadiofarmaco.js";
import { SITIOS_INYECCION, etiquetaSitioInyeccionDeActa } from "../../constants/sitioInyeccion.js";
import { etiquetaTipoAnulacion } from "../../constants/tipoAnulacion.js";
import {
  listenActas, listenActasSinLimite, addActaPaciente, actasPorRango, anularActaTransaction, listenAnulacionesActas,
  addActaI131Ablativa, addActaI131Dosis, addActaI131Barrido, addActaI131DosisBarrido,
  addActaI131Captacion, addActaI131Centellograma, addActaI131CaptacionCentellograma,
  resolverFichaIntento, obtenerUltimaFicha, listenActasMarcacionHoy, fechaFichaSiguiente, actasMarcacionPorFecha,
  crearDosisConUsoCapsula, crearActaI131DiagnosticoConExtraccion,
} from "../../services/firestore/actas.js";
import { listenMibgLotes, administrarMibgTransaction, administrarLutecioTransaction } from "../../services/firestore/mibgLotes.js";
import { useLotesDisponibles } from "../../hooks/useLotesDisponibles.js";
import { useActasDesdeFecha } from "../../hooks/useActasDesdeFecha.js";
import { useAhoraAlVolverVisible } from "../../hooks/useAhoraAlVolverVisible.js";
import { useAtrasCierraNivel } from "../../hooks/useAtrasCierraNivel.js";
import { aFecha, estaDecaidaExtraccion, fechaMenosMargenDias, diasTranscurridos, actividadOficialExtraccion } from "../../helpers/decaimientoI131.js";
import { pareceErrorDeUnidad, fmtOficialDosUnidades, microCiAMCi, mCiAMicroCi } from "../../helpers/unidadesI131.js";
import { vialMadreHijoHabilitada } from "../../helpers/flags.js";
import { estadoCapsula, calcularCapsulaOficial, fechaCapsulaEsFutura, siguienteIntentoCapsula } from "../../helpers/capsulaI131.js";

const TIMEOUT_BUSQUEDA_MS = 20000;
const MSJ_TIMEOUT_BUSQUEDA = "La consulta tardó demasiado, puede haber un problema de conexión -- intentá cerrar las otras pestañas de RadioFarm que tengas abiertas y reintentá.";

// Sin esto, una consulta que nunca resuelve (ver nota en exportarRango) deja
// el botón trabado en "Buscando..." para siempre, sin ningún error visible.
function conTimeout(promesa, ms, mensaje) {
  let idTimeout;
  const timeout = new Promise((_, reject) => { idTimeout = setTimeout(() => reject(new Error(mensaje)), ms); });
  return Promise.race([promesa, timeout]).finally(() => clearTimeout(idTimeout));
}

function tsMillis(fecha) {
  if (!fecha) return 0;
  const d = typeof fecha?.toDate === "function" ? fecha.toDate() : new Date(fecha);
  return Number.isNaN(d.getTime()) ? 0 : d.getTime();
}

// buscarExtraccionesPorFicha (Commit 2a "vínculo por ficha", 10/12,
// aprobado por Pablo) -- PURA y reutilizable a propósito, pensada para el
// futuro Commit 2b (captación/centellograma): no sabe nada de madre/hijo,
// de tipo de dosis, ni de decaimiento -- sólo recibe una lista ya filtrada
// de candidatas (sede, no anuladas, no ya vinculadas, no preparaciones de
// hijo ni usos de cápsula -- ver extraccionesCandidatas) y una ficha ya
// normalizada, y compara normalizarFicha() de LOS 2 LADOS (punto 6 del
// plan): una extracción vieja guardada con separadores ("45-21", antes de
// este commit pacienteFicha no se normalizaba al guardar) tiene que seguir
// coincidiendo con una ficha nueva tipeada "4521".
function buscarExtraccionesPorFicha(candidatas, fichaNormalizadaBuscada) {
  if (!fichaNormalizadaBuscada) return [];
  return candidatas.filter((e) => normalizarFicha(e.pacienteFicha) === fichaNormalizadaBuscada);
}

// Componentes LOCALES (no toISOString(), que convierte a UTC y desfasa la
// hora mostrada -- mismo motivo por el que hoy()/fmtFechaISO en
// helpers/formato.js tampoco usan toISOString()) -- para precargar el
// <input type="datetime-local"> de "Fecha real de atención" con el
// momento actual.
function ahoraComoDatetimeLocal() {
  const d = new Date();
  const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, "0"), day = String(d.getDate()).padStart(2, "0");
  const h = String(d.getHours()).padStart(2, "0"), min = String(d.getMinutes()).padStart(2, "0");
  return `${y}-${m}-${day}T${h}:${min}`;
}

// Conformidad de un lote (MIBG/Lutecio-177) -- 3 estados, no 2: además de
// Sí/No, los lotes de MIBG cargados antes de que este campo existiera no
// tienen el dato (null/undefined), y eso no es lo mismo que "No conforme"
// -- mostrarlo en rojo alarmaría por algo que nunca se cargó, no por un
// problema real. "Sin dato" queda neutro a propósito.
function textoConformidad(lote) {
  if (lote.conformidad === true) return { texto: "Sí", clase: "text-green-700 font-semibold" };
  if (lote.conformidad === false) return { texto: "No conforme", clase: "text-red-600 font-semibold" };
  return { texto: "Sin dato", clase: "text-gray-400" };
}

// Tabla que maneja los 6 tipos de registro de I-131 -- categoria decide qué
// campos pide el formulario y cómo se guarda (ver guardar()); requierePermiso
// decide el gate de accesoTerapiaI131, tanto acá (deshabilita la opción)
// como en la regla de Firestore (tieneAccesoI131(), respaldo server-side).
// Barrido corporal es el único sin permiso especial.
// MIBG (131I-MIBG) es su propia categoria -- sin fn genérica: no es un alta
// simple, es administrarMibgTransaction(loteId, data) (ver guardar()), la
// única de las 8 que necesita leer el lote elegido antes de escribir.
// Dosis de barrido corporal: mismos campos que un diagnóstico simple (µCi,
// sin lote propio) -- registro de una sola vez, el día de la
// administración; el barrido en sí (2-3 días después) no genera ningún
// acta nueva. A diferencia de Captación/Centellograma/Captación y
// Centellograma, NUNCA lleva vínculo a una dosis anterior (no tiene
// sentido: no hay ninguna) ni seguimiento posterior -- por eso
// `sinVinculoDosis: true` le oculta el picker "Dosis relacionada" más abajo
// (ver JSX, categoria === "diagnostico").
const TIPOS_I131 = [
  // requiereExtraccion: true -- estos 3 son los únicos que administran
  // material físico de Parte A (vial/cápsula) a una escala terapéutica; ver
  // extraccionesDisponibles/firestore.rules#vinculoExtraccionI131Valido.
  // XOR obligatorio con sinExtraccionVial (cápsula sellada, sin pasar por
  // Stock de viales) -- nunca ninguno de los dos, nunca los dos juntos.
  { id: "ablativa", label: "Dosis ablativa", categoria: "dosis", requierePermiso: true, requiereExtraccion: true, fn: addActaI131Ablativa },
  { id: "dosis", label: "Dosis terapéutica de hipertiroidismo", categoria: "dosis", requierePermiso: true, requiereExtraccion: true, fn: addActaI131Dosis },
  { id: "barrido", label: "Barrido corporal", categoria: "barrido", requierePermiso: false, fn: addActaI131Barrido },
  // unidadMci: true -- bug real encontrado por Pablo (Sosa Nancy, prod):
  // al copiar la forma de Captación/Centellograma (categoria "diagnostico",
  // µCi) para este tipo, la unidad quedó mal heredada también -- es una
  // dosis de escala terapéutica (como Ablativa/Dosis terapéutica), no una
  // lectura diagnóstica de trazador. Único tipo dentro de categoria
  // "diagnostico" que va en mCi -- ver guardar()/el label condicional más
  // abajo, y esTipoDosisI131/i131_dosis_barrido en firestore.rules (ramas
  // separadas ahí también, ya no comparte esTipoDiagnosticoI131).
  // Commit 3 (10/12) -- label renombrado a "Dosis para barrido corporal"
  // (igual que SUBTIPO_BARRIDO_LABEL.barrido.label, ver constants/tipoI131.js)
  // -- esta es la opción GENÉRICA de "Tipo de registro", elegida ANTES de
  // que exista ningún subtipoBarrido; una vez adentro, el <Sel> nuevo
  // "Barrido corporal" / "SPECT-CT I-131" decide el subtipo real de la
  // acta. Sigue siendo UN solo tipo (i131_dosis_barrido), nunca 2.
  // Ajuste de Pablo (post-Commit 3): el texto de ESTA opción (elegida antes
  // de que exista ningún subtipoBarrido) nombra los 2 subtipos, para que la
  // técnica sepa que SPECT-CT está ahí -- único lugar que dice esto así.
  // Insignias/libros/impresos/CSV/toast siguen mostrando el subtipo real de
  // CADA acta vía tipoLabelInfo(a)/SUBTIPO_BARRIDO_LABEL, sin tocar.
  { id: "dosis_barrido", label: "Dosis para barrido corporal / SPECT-CT", categoria: "diagnostico", requierePermiso: true, sinVinculoDosis: true, requiereExtraccion: true, unidadMci: true, fn: addActaI131DosisBarrido },
  { id: "mibg", label: "MIBG", categoria: "mibg", requierePermiso: false, fn: null },
  { id: "captacion", label: "Captación", categoria: "diagnostico", requierePermiso: true, fn: addActaI131Captacion },
  { id: "centellograma", label: "Centellograma", categoria: "diagnostico", requierePermiso: true, fn: addActaI131Centellograma },
  { id: "capt_centellograma", label: "Captación y Centellograma", categoria: "diagnostico", requierePermiso: true, fn: addActaI131CaptacionCentellograma },
];

// Commit 2b, Paso 2 (12/12, aprobado por Pablo) -- Decisión 10: estos 3,
// y SOLO con la bandera madre/hijo prendida, exigen un vínculo único y
// obligatorio a una extracción real de vial hijo (sin alternativas: ni
// selector manual, ni "cápsula de stock", ni checkbox de excepción --
// eso sigue siendo exclusivo de ablativa/dosis/dosis_barrido, sin
// cambios). No es un campo más de TIPOS_I131 porque depende de flagOn
// en tiempo de ejecución, no es estático -- ver requiereExtraccionEfectivo/
// esDiagnosticoRestringidoHijo más abajo.
const TIPOS_DIAGNOSTICO_RESTRINGIDOS_HIJO = ["captacion", "centellograma", "capt_centellograma"];

// INSTRUMENTACIÓN TEMPORAL (Pablo, investigación del lector QR lento con
// wifi sin internet en Android) -- mismo flag que QRScanner.jsx (?debugQR=1
// en la URL), duplicado acá a propósito: es instrumentación de usar y
// tirar, no amerita un módulo compartido nuevo. Apagada por defecto.
const DEBUG_QR = typeof window !== "undefined" && new URLSearchParams(window.location.search).get("debugQR") === "1";

// Referencia ESTABLE (nunca una nueva en cada render) -- se le pasa al hook
// de disponibilidad cuando el picker correspondiente (MIBG o Lutecio-177)
// no está siendo mostrado, para que useLotesDisponibles vea un conjunto
// vacío sin disparar ninguna lectura puntual. Ver mibgCandidatos/lutecioCandidatos.
const SIN_CANDIDATOS = [];

export function TabPacientes({ catalogo, usuario, esAdmin, onToast, nav }) {
  // Stock madre/hijo I-131 (29/11, Etapa 3b-2b) -- D13/rótulo del checkbox
  // "cápsula sellada". Llamada directa (no prop): esta pantalla no vive
  // debajo de VistaTerapiaI131.jsx, que es quien hoy resuelve flagOn para
  // sus propias pestañas -- mismo criterio que vialMadreHijoI131.js (los
  // constructores de payload también la llaman directo, sin prop).
  const flagOn = vialMadreHijoHabilitada();
  const [pacientesTodas, setPacientesTodas] = useState([]);
  const [ablativaI131, setAblativaI131] = useState([]);
  const [barridosI131, setBarridosI131] = useState([]);
  const [captacionI131, setCaptacionI131] = useState([]);
  const [centellogramaI131, setCentellogramaI131] = useState([]);
  const [captCentellogramaI131, setCaptCentellogramaI131] = useState([]);
  const [anulacionesRaw, setAnulacionesRaw] = useState([]);
  // anulacionesListas/anulacionesError (Paso CSV con anuladas, 19/11): sin
  // esto, "Vigente" era el estado INICIAL (anulacionesRaw arranca en []) --
  // un CSV exportado antes de que llegue el primer snapshot, o con el
  // listener caído, mostraría TODAS las filas como "Vigente" sin ningún
  // aviso. Se resetean a false/false cada vez que cambia sedeEfectiva (ver
  // el useEffect de abajo) -- auditar otra sede vuelve a esperar SU propio
  // primer snapshot, no hereda el de la sede anterior.
  const [anulacionesListas, setAnulacionesListas] = useState(false);
  const [anulacionesError, setAnulacionesError] = useState(false);
  const [mAnular, setMAnular] = useState(null);
  const [loteExpandidoId, setLoteExpandidoId] = useState(null);
  const [mostrarForm, setMostrarForm] = useState(false);
  const [mostrarQR, setMostrarQR] = useState(false);
  // Instrumentación temporal (ver DEBUG_QR arriba) -- statsQRRef acumula
  // SIEMPRE (mientras DEBUG_QR esté prendido), nunca se resetea sola;
  // statsQRAperturaRef guarda una foto de los contadores al abrir el
  // escáner, así el cierre loguea la DIFERENCIA (lo que pasó mientras
  // estuvo abierto) sin depender de resetear nada en el medio -- evita una
  // carrera entre el render que abre el escáner (ya cuenta ese render) y el
  // efecto que reaccionaría a mostrarQR (que corre después del commit).
  const statsQRRef = useRef({ renders: 0, callbacks: {} });
  const statsQRAperturaRef = useRef(null);
  if (DEBUG_QR) statsQRRef.current.renders++;
  function contarCallback(nombre, setter) {
    if (!DEBUG_QR) return setter;
    return (valor) => {
      statsQRRef.current.callbacks[nombre] = (statsQRRef.current.callbacks[nombre] || 0) + 1;
      setter(valor);
    };
  }
  useEffect(() => {
    if (!DEBUG_QR) return;
    if (mostrarQR) {
      statsQRAperturaRef.current = { renders: statsQRRef.current.renders, callbacks: { ...statsQRRef.current.callbacks } };
      registrarLog("[QR debug] TabPacientes.jsx: escáner abierto, empieza a contar renders/callbacks");
    } else if (statsQRAperturaRef.current) {
      const inicio = statsQRAperturaRef.current;
      const renders = statsQRRef.current.renders - inicio.renders;
      const callbacks = {};
      for (const k of new Set([...Object.keys(statsQRRef.current.callbacks), ...Object.keys(inicio.callbacks)])) {
        callbacks[k] = (statsQRRef.current.callbacks[k] || 0) - (inicio.callbacks[k] || 0);
      }
      registrarLog(`[QR debug] TabPacientes.jsx: escáner cerrado -- renders mientras estuvo abierto: ${renders}, callbacks onSnapshot: ${JSON.stringify(callbacks)}`);
      statsQRAperturaRef.current = null;
    }
  }, [mostrarQR]);
  const [filtroFecha, setFiltroFecha] = useState(hoy());
  // Sede efectiva de ESTA pantalla: fija (usuario.sede) para un técnico;
  // para admin, la que esté auditando ahora (sedeAuditando, elegida en
  // Configuración) -- ya no hay selector propio acá ni opción "todas las
  // sedes" (ver firestore.rules, roles/{email}: un libro es de una sede a
  // la vez, siempre). Puede venir undefined si el admin nunca eligió
  // ninguna -- ver el early return más abajo, antes de armar cualquier
  // query (where(sedeId,"==",undefined) tira excepción del lado cliente).
  const sedeEfectiva = esAdmin ? usuario.sedeAuditando : usuario.sede;
  const [rangoDesde, setRangoDesde] = useState("");
  const [rangoHasta, setRangoHasta] = useState("");
  const [buscandoRango, setBuscandoRango] = useState(false);
  const [errorRango, setErrorRango] = useState(null);
  // null = todavía no se buscó; array (incluso vacío) = resultado en memoria
  // de la última búsqueda, listo para descargar sin volver a consultar.
  const [resultadoRango, setResultadoRango] = useState(null);
  const [busq, setBusq] = useState("");

  function cambiarRango(setter) {
    return (e) => { setter(e.target.value); setResultadoRango(null); setErrorRango(null); };
  }

  const [fichaNro, setFichaNro] = useState("");
  // null | { tipo: "formato" } | { tipo: "usada", data } -- se limpia solo
  // apenas fichaNro cambia (ver onChange más abajo), así nunca queda un
  // error viejo pegado a un valor ya distinto.
  const [fichaEstado, setFichaEstado] = useState(null);
  // fichaParaMatchExtraccion (Commit 2a, 10/12) -- ficha YA normalizada al
  // último blur del campo (null si está vacía o con formato inválido), NO
  // en cada tecla (mismo criterio que fichaEstado/chequearFicha, pedido
  // explícito de Pablo: "igual que la verificación de fichasUsadas"). A
  // diferencia de fichaEstado, esto no dispara ninguna lectura a Firestore
  // -- es sólo la base para buscar en extraccionesCandidatas, ya en
  // memoria -- pero se mantiene en su propio estado (no se deriva
  // directo de fichaNro) para que la propuesta sólo recalcule al blur,
  // no mientras se sigue tipeando.
  const [fichaParaMatchExtraccion, setFichaParaMatchExtraccion] = useState(null);
  // Id de la extracción que la técnica ya descartó con "No" en la propuesta
  // de 1 sola coincidencia -- evita que la misma propuesta vuelva a
  // aparecer sola en cada render mientras la ficha no cambie. Se limpia
  // junto con fichaParaMatchExtraccion (mismos lugares).
  const [propuestaFichaDescartada, setPropuestaFichaDescartada] = useState(null);
  // Guard de secuencia para resolverYSetFichaEstado (ver esa función) --
  // sólo el resultado de la llamada MÁS RECIENTE puede escribir estado; una
  // respuesta tardía de una llamada vieja (con otra ficha) se descarta.
  // Lógica extraída a helpers/guardSecuencia.js (testeada aparte, ver
  // scripts/testing/guardSecuencia.test.mjs) -- useRef sólo guarda LA
  // instancia estable entre renders, no reimplementa el conteo acá.
  const fichaCheckGuard = useRef(crearGuardDeSecuencia()).current;
  // { sedeId, numero } del último guardado CONFIRMADO en esta sesión (los 7
  // tipos comparten la misma secuencia de N° de Ficha por sede -- Tc-99m,
  // los 6 de I-131 y Lutecio-177, ver crearActaConFicha/
  // administrarLoteDosisUnicaTransaction) -- alimenta precargarSugerenciaFicha
  // para no depender de una query justo después de escribir (mismo problema
  // de consistencia eventual encontrado en transacciones.test.mjs -- ver
  // loteId/movimientoId en stock.js). Se escribe SÓLO en el .then() de éxito
  // de cada rama de guardar(), nunca optimista: si el guardado falla, el
  // ref queda como estaba, para no sugerir después un número que en
  // realidad nunca se guardó. useRef (no useState): sólo se lee bajo
  // demanda al abrir el form de nuevo, no necesita re-render. limpiarForm()
  // no lo toca a propósito -- es memoria entre aperturas del form, no
  // estado del formulario en sí.
  const ultimaFichaGuardadaRef = useRef(null);
  // Doble clic/doble tap sobre "Guardar registro" (MIBG/Lutecio-177) -- bug
  // real encontrado por Pablo: con sólo el formulario quedando abierto
  // durante la transacción (no antes), un segundo toque disparaba una
  // SEGUNDA transacción real; la primera tenía éxito, la segunda rechazaba
  // con "ya fue administrado" -- la técnica veía un error sobre algo que en
  // realidad se guardó bien. transaccionEnCursoRef (no sólo el state) corta
  // el segundo guardar() de forma SÍNCRONA, antes de que React llegue a
  // re-renderizar con el botón disabled -- un doble tap real puede disparar
  // los dos onClick en el mismo instante, sin que el primer re-render
  // todavía haya pintado. guardandoTransaccionReal es sólo para la UI
  // (deshabilitar visualmente + cambiar el texto del botón).
  const transaccionEnCursoRef = useRef(false);
  const [guardandoTransaccionReal, setGuardandoTransaccionReal] = useState(false);
  // Detección de carga tardía -- ver fechaFichaSiguiente (actas.js) para el
  // porqué de comparar contra N+1 y no N-1. Dos flags separados en vez de
  // uno solo: atrasoDetectado lo escribe SÓLO resolverYSetFichaEstado (la
  // detección automática), modoManual lo escribe SÓLO el botón "Es una
  // carga con fecha distinta" -- si fuera un único estado, el próximo blur
  // del campo Ficha volvería a correr la detección automática y, al no
  // encontrar atraso, pisaría a false lo que la técnica activó a mano.
  // mostrarFechaReal (si se MUESTRA el campo/cambia el selector de lote,
  // ver más abajo) es sólo la unión de los dos, nunca un estado propio.
  // fechaRealAtencion es el valor en sí, nunca obligatorio, nunca reemplaza
  // a `fecha` (el timestamp automático real).
  const [atrasoDetectado, setAtrasoDetectado] = useState(false);
  const [modoManual, setModoManual] = useState(false);
  const mostrarFechaReal = atrasoDetectado || modoManual;
  const [fechaRealAtencion, setFechaRealAtencion] = useState("");
  // Mismo patrón "tocado a mano, no autopisar" que usa el resto del
  // formulario: una vez que la técnica edita el campo a mano, la precarga
  // automática (ver useEffect más abajo) nunca lo vuelve a pisar --
  // defensa en profundidad además del guard de secuencia de
  // resolverYSetFichaEstado (bug real encontrado con evidencia de Firebase
  // Console: una respuesta tardía de una consulta vieja podía ocultar el
  // campo y, al reaparecer, se re-precargaba con "ahora" sobre el valor ya
  // tipeado). Sólo lo resetea limpiarForm -- ocultar/mostrar el campo por
  // sí solo no lo toca.
  const [fechaRealAtencionTocada, setFechaRealAtencionTocada] = useState(false);
  // Último "sugerida - 1" ya resuelto por precargarSugerenciaFicha (one-shot,
  // ver obtenerUltimaFicha) -- alimenta SÓLO el placeholder de abajo, para
  // el instante en que fichaNro está vacío. Ya no es un listener en tiempo
  // real (listenUltimaFicha se sacó): el camino real de la sugerencia hace
  // rato dejó de depender de él (precargarSugerenciaFicha ya resuelve
  // fresco con un getDocs one-shot cada vez que hace falta), así que
  // mantenerlo como onSnapshot sólo pagaba una lectura incremental por cada
  // ficha nueva de la sede, en cada sesión con Libro 2 abierto, por un
  // placeholder que casi nunca llega a verse (el campo siempre se precarga
  // con un valor real al abrir el form).
  const [ultimaFicha, setUltimaFicha] = useState(null);
  // isotopoId siempre presente al guardar (nunca ausente) -- "tc99m" es el
  // comportamiento por defecto sin selector visible (99% de los casos, cero
  // fricción). mostrarIsotopo sólo controla si el link "¿Es un caso
  // distinto...?" ya se tocó, para revelar el selector -- no se persiste.
  const [mostrarIsotopo, setMostrarIsotopo] = useState(false);
  const [isotopoId, setIsotopoId] = useState("tc99m");
  const [medicoResponsable, setMedicoResponsable] = useState("");
  const [nombre, setNombre] = useState(""); const [dni, setDni] = useState("");
  const [peso, setPeso] = useState(""); const [talla, setTalla] = useState("");
  const [estudio, setEstudio] = useState(""); const [mci, setMci] = useState("");
  // "Otro" no sale de la colección estudios -- es una opción fija de UI que
  // revela este campo. Lo que se guarda en el acta es el texto tipeado acá,
  // nunca el literal "Otro".
  const [estudioOtro, setEstudioOtro] = useState("");
  // Mapeo de estudio al catálogo (Paso 2, 21/11): texto crudo del QR que NO
  // matcheó catalogo.estudios (ver handleQRResult/matchEstudioCatalogo) --
  // null cuando no hay nada que avisar. Se limpia en cuanto el técnico elige
  // cualquier opción del Select (incluido "Otro") o se reinicia el form.
  const [avisoEstudioQR, setAvisoEstudioQR] = useState(null);
  // Sitio de inyección (9/11, decisión de Pablo): obligatorio para Tc-99m/
  // MIBG/Lutecio-177 de ahora en adelante, NUNCA para I-131 oral. "Otro" no
  // sale de la colección -- mismo patrón que estudioOtro arriba.
  const [sitioInyeccion, setSitioInyeccion] = useState("");
  const [sitioInyeccionOtro, setSitioInyeccionOtro] = useState("");
  // permiteSitioNR: SOLO true durante la recarga de una acta ANULADA que no
  // traía sitioInyeccion (acta vieja, de antes de este cambio) -- ver
  // confirmarAnulacion más abajo. Se resetea a false en todos los demás
  // caminos (limpiarForm, handleQRResult, abrirNuevo, cerrar/cancelar,
  // guardado exitoso) para que "No registrado" nunca se ofrezca en una
  // carga nueva de verdad.
  const [permiteSitioNR, setPermiteSitioNR] = useState(false);
  // reemplazaA (Paso T, 19/11): { id, ficha } de la acta anulada que esta
  // carga viene a corregir -- SOLO se setea en confirmarAnulacion cuando el
  // tipo elegido fue "error_carga" (mismo paciente, se reabre el
  // formulario). Nunca con "estudio_no_realizado" (no hay nada que
  // reemplazar: la ficha queda liberada para OTRO paciente, no para una
  // corrección de este). Se guarda la FICHA junto con el id (no sólo el id)
  // porque el técnico puede cambiar el N° de Ficha en el formulario ya
  // reabierto (ej. se equivocó al tipear, o decide cargar un paciente
  // distinto en vez de corregir) -- en guardar() sólo se manda reemplazaA
  // si fichaNormalizada sigue siendo ESA ficha, nunca por la sola presencia
  // del estado (ver guardar() más abajo). Se limpia en limpiarForm() --
  // cubre tanto un guardado exitoso como cancelar la recarga (el botón
  // "Cancelar"/la X ya llaman limpiarForm(), ver más abajo).
  const [reemplazaA, setReemplazaA] = useState(null);
  const [farmId, setFarmId] = useState(""); const [lote, setLote] = useState("");
  const [obs, setObs] = useState("");
  // Sede de trabajo (2026-11, "sede de trabajo del admin"): ya NO es un
  // selector -- un admin registra SIEMPRE en su propia sede (usuario.sede),
  // nunca en la que esté auditando (sedeAuditando, sólo para ver). Antes
  // había un selector "Guardar en sede" acá -- se sacó porque dejaba elegir
  // cualquier sede, contradiciendo esa regla. Constante, no estado: nada
  // dentro de este componente puede cambiarla.
  const sedeId = usuario.sede;
  // Lista de lotes seleccionables (Tc-99m) -- por defecto SÓLO los
  // marcados hoy en Libro 1 (regla de negocio confirmada: el evento que
  // manda es la Marcación, no el Egreso/stock). "Ver todos los lotes en
  // stock" es la vía de escape para un caso excepcional (corrección de un
  // error, lote marcado ayer, etc.) -- apagada por defecto a propósito,
  // para no competir con el flujo normal.
  const [verTodoElStock, setVerTodoElStock] = useState(false);
  // Respaldo del lote elegido antes de borrarlo al tildar "Ver todos los
  // lotes en stock" -- se restaura al destildar SOLO si ese lote sigue
  // figurando como marcado (hoy, o en la fecha real si está ese modo
  // activo). Ref, no state: no debe re-renderizar.
  const backupLoteVerTodoElStock = useRef(null);
  const [marcadosHoyRaw, setMarcadosHoyRaw] = useState([]);
  useEffect(() => { if (sedeId) return listenActasMarcacionHoy(sedeId, contarCallback("marcacionHoy", setMarcadosHoyRaw)); }, [sedeId]);
  // Carga tardía (mostrarFechaReal): mismos lotes marcados, pero de la
  // fecha real de atención en vez de hoy -- getDocs suelto (actasMarcacionPorFecha),
  // NO listener: un día pasado no cambia, no amerita onSnapshot en vivo.
  // Sólo se dispara si mostrarFechaReal está activo -- en el flujo normal
  // este estado queda vacío y sin usarse. Depende de la parte de FECHA de
  // fechaRealAtencion (no del string completo), así que ajustar sólo la
  // hora dentro del mismo día no reconsulta.
  const [marcadosFechaRaw, setMarcadosFechaRaw] = useState([]);
  const fechaRealSolo = fechaRealAtencion ? fechaRealAtencion.slice(0, 10) : "";
  useEffect(() => {
    if (!mostrarFechaReal || !fechaRealSolo || !sedeId) { setMarcadosFechaRaw([]); return; }
    let cancelado = false;
    actasMarcacionPorFecha(sedeId, fechaRealSolo).then((docs) => { if (!cancelado) setMarcadosFechaRaw(docs); });
    return () => { cancelado = true; };
  }, [mostrarFechaReal, fechaRealSolo, sedeId]);
  // Freno real (mismo patrón que TabMarcacion.jsx, mismo motivo): si se usa
  // "Ver todos los lotes en stock" y el lote elegido NO fue marcado hoy en
  // Libro 1, confirmación obligatoria antes de poder guardar -- no sólo
  // texto de advertencia.
  const [confirmoSinMarcacion, setConfirmoSinMarcacion] = useState(false);
  // Excepción explícita (sólo Tc-99m plano): estudios donde NO se marca
  // ningún radiofármaco -- Tc-99m puro directo (p. ej. centellograma de
  // tiroides, glóbulos rojos marcados) -- y por eso no hay nada en Libro 1.
  // Checkbox manual, independiente del Estudio elegido. No es lo mismo que
  // loteSinMarcacion/confirmoSinMarcacion de arriba (ahí el lote SÍ existe,
  // sólo que no se marcó hoy). Se guarda como sinRadiofarmaco: true en el
  // acta, sin farmId/farmNombre/lote (ver firestore.rules#actaValida).
  const [sinRadiofarmaco, setSinRadiofarmaco] = useState(false);
  // Respaldo de farmId/lote antes de borrarlos al tildar "No requiere
  // marcación de radiofármaco" -- se restauran al destildar SOLO si siguen
  // siendo válidos en ese momento (el radiofármaco sigue existiendo en la
  // sede, el lote sigue figurando como marcado). Ref, no state.
  const backupSinRadiofarmaco = useRef(null);
  // Sólo para isotopoId === "i131" -- ver esI131/guardar() más abajo. El N°
  // de Ficha, nombre, DNI, médico responsable y lote ya están arriba
  // (compartidos con Tc-99m/Lutecio, mismo campo/misma numeración diaria
  // correlativa de VM RIS -- ese es justamente el motivo de este cambio).
  const [tipoI131, setTipoI131] = useState("barrido");
  const [actividadAdministrada, setActividadAdministrada] = useState("");
  const [indicacion, setIndicacion] = useState("");
  const [dosisVinculada, setDosisVinculada] = useState("");
  // subtipoBarrido (Commit 3, 10/12, aprobado por Pablo) -- obligatorio
  // SOLO para dosis_barrido ("" = todavía sin elegir, arranca vacío a
  // propósito -- pedido explícito, nunca precargado). Se resetea al
  // cambiar de "Tipo de registro" (ver el useEffect de abajo) y en
  // limpiarForm().
  const [subtipoBarrido, setSubtipoBarrido] = useState("");
  const [dosisI131, setDosisI131] = useState([]);
  const [dosisBarridoI131, setDosisBarridoI131] = useState([]);
  // Vínculo lote-paciente (Dosis ablativa/Dosis terapéutica/Dosis de
  // barrido corporal, ver firestore.rules#vinculoExtraccionI131Valido):
  // XOR obligatorio entre elegir una extracción real de Parte A o tildar
  // "cápsula sellada" -- nunca los dos, nunca ninguno. extraccionesI131/
  // vialesI131 alimentan el picker (necesita el lote de cada vial para
  // mostrar algo legible, ver extraccionesParaVincular).
  const [extraccionVinculada, setExtraccionVinculada] = useState("");
  const [sinExtraccionVial, setSinExtraccionVial] = useState(false);
  // "Cápsula de stock" (Etapa B3, 29/11, detrás de vialMadreHijoHabilitada())
  // -- 3ª opción, mutuamente excluyente con extraccionVinculada/
  // sinExtraccionVial (XOR de 3, no de 2 -- ver guardar()). vialId de la
  // cápsula elegida, "" = ninguna. Sin respaldo/restauración como
  // backupExtraccionVinculada de abajo -- a propósito, es una opción
  // nueva e independiente, no vale la pena la misma mecánica de "volver
  // a lo que había antes".
  const [capsulaElegida, setCapsulaElegida] = useState("");
  // fichaDeVinculoPorFicha (Commit 2a, 10/12, punto 3 de la revisión de
  // Pablo) -- la ficha (ya normalizada) que estaba tipeada en el momento en
  // que la técnica confirmó una propuesta de vínculo por ficha (null si
  // extraccionVinculada no viene de ahí, o todavía no hay ninguna). Si
  // DESPUÉS cambia el campo de ficha sin que la técnica haya tocado el
  // vínculo a mano, queda desactualizado -- ver vinculoPorFichaDesactualizado
  // más abajo, que SÍ reacciona tecla por tecla (es sólo una comparación de
  // 2 strings ya en memoria, no dispara ninguna búsqueda nueva, así que no
  // aplica la restricción de "sólo on-blur" del punto 2). Se limpia al
  // elegir manualmente del <Sel> (la técnica ya decidió algo nuevo a
  // propósito) y en limpiarForm().
  const [fichaDeVinculoPorFicha, setFichaDeVinculoPorFicha] = useState(null);
  // Respaldo de la extracción elegida antes de borrarla al tildar "cápsula
  // sellada" -- se restaura al destildar SOLO si sigue disponible (nadie la
  // vinculó a otra dosis mientras tanto). Ref, no state: no debe
  // re-renderizar ni sobrevivir más que el ciclo tildar/destildar.
  const backupExtraccionVinculada = useRef(null);
  const [extraccionesI131, setExtraccionesI131] = useState([]);
  const [vialesI131, setVialesI131] = useState([]);
  const [mibgI131, setMibgI131] = useState([]);
  const [mibgLotes, setMibgLotes] = useState([]);
  const [mibgLoteSeleccionado, setMibgLoteSeleccionado] = useState("");
  const [lutecioLoteSeleccionado, setLutecioLoteSeleccionado] = useState("");

  useEffect(() => { if (sedeEfectiva) return listenActas("paciente", contarCallback("paciente", setPacientesTodas), { sedeId: sedeEfectiva }); }, [sedeEfectiva]);
  useEffect(() => {
    if (!sedeEfectiva) return;
    setAnulacionesListas(false); setAnulacionesError(false);
    return listenAnulacionesActas(
      contarCallback("anulaciones", (datos) => { setAnulacionesRaw(datos); setAnulacionesListas(true); }),
      { sedeId: sedeEfectiva },
      () => setAnulacionesError(true)
    );
  }, [sedeEfectiva]);
  // Un listener por tipo de I-131 (mismo criterio que dosis/barrido ya
  // tenían) -- dosisI131/ablativaI131 alimentan además el picker "Dosis
  // relacionada" de los 3 diagnósticos originales (ver dosisParaVincular;
  // dosisBarridoI131 NO alimenta ese picker -- Dosis de barrido corporal
  // nunca vincula a una dosis previa, ver TIPOS_I131). Todos se mezclan en
  // el listado principal -- el N° de Ficha es una secuencia correlativa
  // propia de CADA SEDE (asignada por VM RIS -- ver helpers/fichaPaciente.js),
  // así que "Registros del día" tiene que mostrar los 8 tipos intercalados
  // por hora para no dejar saltos de ficha sin explicación visible dentro
  // de la misma sede. La pestaña "Gestión I-131" (consulta) sigue siendo el
  // filtro específico de estos mismos 8 tipos, sin cambios.
  useEffect(() => { if (sedeEfectiva) return listenActas("i131_ablativa", contarCallback("i131_ablativa", setAblativaI131), { sedeId: sedeEfectiva }); }, [sedeEfectiva]);
  useEffect(() => { if (sedeEfectiva) return listenActas("i131_dosis", contarCallback("i131_dosis", setDosisI131), { sedeId: sedeEfectiva }); }, [sedeEfectiva]);
  useEffect(() => { if (sedeEfectiva) return listenActas("i131_barrido", contarCallback("i131_barrido", setBarridosI131), { sedeId: sedeEfectiva }); }, [sedeEfectiva]);
  useEffect(() => { if (sedeEfectiva) return listenActas("i131_dosis_barrido", contarCallback("i131_dosis_barrido", setDosisBarridoI131), { sedeId: sedeEfectiva }); }, [sedeEfectiva]);
  useEffect(() => { if (sedeEfectiva) return listenActas("i131_mibg", contarCallback("i131_mibg", setMibgI131), { sedeId: sedeEfectiva }); }, [sedeEfectiva]);
  useEffect(() => { if (sedeEfectiva) return listenActas("i131_captacion", contarCallback("i131_captacion", setCaptacionI131), { sedeId: sedeEfectiva }); }, [sedeEfectiva]);
  useEffect(() => { if (sedeEfectiva) return listenActas("i131_centellograma", contarCallback("i131_centellograma", setCentellogramaI131), { sedeId: sedeEfectiva }); }, [sedeEfectiva]);
  useEffect(() => { if (sedeEfectiva) return listenActas("i131_captacion_centellograma", contarCallback("i131_captacion_centellograma", setCaptCentellogramaI131), { sedeId: sedeEfectiva }); }, [sedeEfectiva]);
  // Parte A (Stock de viales), sólo para alimentar el picker "Extracción
  // relacionada" de abajo -- esta pantalla no es Gestión I-131 > Stock de
  // viales, no se edita nada acá, sólo se lee para armar el vínculo.
  // listenActasSinLimite detrás de la bandera (Etapa B2, 29/11, costo de
  // lecturas evaluado y aprobado por Pablo en la ronda anterior -- "opción
  // A") -- el selector nuevo "Cápsula de stock" necesita ver TODA cápsula
  // disponible, sin importar hace cuánto se cargó (puede quedar
  // Disponible mucho tiempo; una ventana por cantidad o por fecha la
  // perdería). Bandera apagada: listenActas de siempre, límite 150, sin
  // ningún cambio de comportamiento ni de costo.
  useEffect(() => {
    if (!sedeEfectiva) return;
    const listen = flagOn ? listenActasSinLimite : listenActas;
    return listen("i131_extraccion", contarCallback("i131_extraccion", setExtraccionesI131), { sedeId: sedeEfectiva });
  }, [sedeEfectiva, flagOn]);
  useEffect(() => {
    if (!sedeEfectiva) return;
    const listen = flagOn ? listenActasSinLimite : listenActas;
    return listen("i131_vial", contarCallback("i131_vial", setVialesI131), { sedeId: sedeEfectiva });
  }, [sedeEfectiva, flagOn]);
  // mibgLotes/mibgUsos no se mezclan en actasTodas (mibg_lote no es una
  // acta) -- alimentan tanto el lookup de "lote vinculado" al ver un
  // registro ya guardado (loteVinculadoDe más abajo) como el picker de
  // "Lote disponible" para REGISTRAR. Scopeado por sedeEfectiva (sede
  // AUDITADA para admin): para un técnico es siempre la misma que sedeId
  // (su única sede); para un admin cuya sedeAuditando sea DISTINTA de
  // sedeId (usuario.sede, donde en realidad registra -- ver sedeId más
  // abajo), esta lista nunca tiene los lotes de su propia sede de trabajo
  // -- por eso mibgCandidatos/lutecioCandidatos (más abajo) no ofrecen
  // nada en ese caso (sedeAuditandoDistinta), en vez de armar un listener
  // aparte para la sede de trabajo: firestore.rules sólo deja leer
  // mibg_lote por sedeAuditando para un admin (sin rama por su propia
  // sede), así que esa segunda consulta quedaría denegada igual.
  useEffect(() => { if (sedeEfectiva) return listenMibgLotes(contarCallback("mibgLotes", setMibgLotes), { sedeId: sedeEfectiva }); }, [sedeEfectiva]);

  // Pre-chequeo amigable (aviso inmediato antes de intentar guardar) -- la
  // garantía real es el choque server-side contra el marcador create-only
  // de ese intento puntual (fichaUsadaRef/fichaIntentoHabilitado en
  // firestore.rules), esto es sólo para no hacerle esperar al técnico
  // hasta el intento de guardado. Se dispara al perder el foco del campo,
  // no en cada tecla (evita una consulta por cada dígito tipeado).
  // fichaEstado.intento (cuando tipo=="ok") es el intento 1..5 YA resuelto
  // que guardar() manda tal cual -- Guardar queda deshabilitado hasta que
  // esto resuelva, ver disabled del botón más abajo.
  //
  // Recibe sede y valor a chequear como parámetros explícitos (no los lee
  // del estado) porque confirmarAnulacion/precargarSugerenciaFicha precargan
  // el campo (y a veces la sede) y necesitan disparar el chequeo en el
  // mismo instante -- si leyeran de React state ahí, todavía tendrían el
  // valor viejo (closure stale, un setState no se refleja hasta el próximo
  // render). La unicidad es por (sede, número) -- ver nota larga en
  // firestore.rules -- así que sedeId es tan parte de la consulta como el
  // número mismo.
  // Bug real (hallado con evidencia de Firebase Console, no en teoría):
  // esta función puede dispararse dos veces casi en simultáneo con fichas
  // DISTINTAS -- típicamente precargarSugerenciaFicha (con la ficha
  // SUGERIDA, al abrir el formulario) seguida de inmediato por el blur del
  // técnico sobreescribiendo con la ficha REAL de un paciente atrasado. Las
  // dos consultas a Firestore corren en paralelo y NO hay garantía de que
  // resuelvan en el orden en que arrancaron -- si la de la ficha sugerida
  // (ya irrelevante) resuelve DESPUÉS que la de la ficha real, pisaba
  // silenciosamente atrasoDetectado con el resultado de una ficha que ya no
  // es la que está en pantalla. fichaCheckGuard (mismo espíritu que el
  // "cancelado" de la consulta de marcadosFechaRaw) descarta cualquier
  // resultado que llegue cuando ya no es el más reciente en curso.
  async function resolverYSetFichaEstado(sedeIdChequeo, valorFicha) {
    const miId = fichaCheckGuard.empezar();
    const normalizada = normalizarFicha(valorFicha);
    if (!valorFicha?.trim()) { setFichaEstado(null); setAtrasoDetectado(false); return; }
    if (!normalizada) { setFichaEstado({ tipo: "formato" }); setAtrasoDetectado(false); return; }
    setFichaEstado("verificando");
    const [r, fechaSiguiente] = await Promise.all([
      resolverFichaIntento(sedeIdChequeo, normalizada),
      fechaFichaSiguiente(sedeIdChequeo, normalizada),
    ]);
    if (!fichaCheckGuard.esVigente(miId)) return; // Llegó tarde -- ya hay (o hubo) una consulta más nueva, no pisar su resultado.
    if (r.intento) setFichaEstado({ tipo: "ok", intento: r.intento });
    else if (r.agotado) setFichaEstado({ tipo: "agotado" });
    else setFichaEstado({ tipo: "usada", data: r.bloqueadaPor });
    // Sólo "anterior a hoy" (no sólo "distinto") -- si la ficha siguiente
    // se cargó más tarde HOY mismo, no hay ningún atraso real que señalar.
    const hayAtrasoReal = fechaSiguiente && fmtFechaISO(fechaSiguiente) < hoy();
    setAtrasoDetectado(!!hayAtrasoReal);
  }
  function chequearFicha() {
    // Commit 2a (10/12) -- misma ficha, mismo momento (blur), pero esto NO
    // dispara ninguna lectura: sólo recalcula la base en memoria para la
    // propuesta de "Extracción relacionada" por ficha (ver
    // coincidenciasPorFicha). Sin gatear por tipoI131Actual.requiereExtraccion
    // ACÁ -- ese gateo vive en coincidenciasPorFicha (punto 8 del plan),
    // porque la técnica puede completar la ficha ANTES de elegir el tipo de
    // registro.
    setFichaParaMatchExtraccion(normalizarFicha(fichaNro));
    setPropuestaFichaDescartada(null);
    return resolverYSetFichaEstado(sedeId, fichaNro);
  }

  // Único lugar que precarga/limpia fechaRealAtencion (mismo patrón
  // "tocada" que ya usa el resto del form): al mostrarse el campo (por
  // detección automática o por el botón manual), se precarga con el
  // momento actual -- pero SÓLO si la técnica todavía no lo tocó a mano
  // (fechaRealAtencionTocada), nunca pisando una edición real. Al
  // ocultarse, se limpia para que un valor viejo no quede pegado y se cuele
  // en guardar() si el campo ya no está visible. Además, si "Ver todo el
  // stock" (lotesEnStock = STOCK ACTUAL, no de la fecha real -- ver
  // comentario en su declaración) estaba tildado al entrar en modo fecha
  // real, se apaga a la fuerza: dejarlo prendido ahí reabriría el mismo bug
  // que este modo viene a cerrar (ver lotesDisp).
  useEffect(() => {
    if (mostrarFechaReal) {
      if (!fechaRealAtencionTocada) setFechaRealAtencion(ahoraComoDatetimeLocal());
      if (verTodoElStock) { setVerTodoElStock(false); setLote(""); setConfirmoSinMarcacion(false); }
    } else if (fechaRealAtencion) {
      setFechaRealAtencion("");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mostrarFechaReal]);

  // Precarga el campo N° de Ficha con la sugerencia (último real cargado +
  // 1, de la sede recibida como parámetro) como valor REAL y editable, no
  // sólo placeholder -- así un Tab/clic afuera sin tipear nada la acepta
  // tal cual (ver onFocus del Input más abajo, que selecciona todo para
  // que escribir encima reemplace al instante). Resuelve fichaEstado de
  // una, mismo motivo que confirmarAnulacion ya hace con su propio
  // precargado: si el técnico nunca visita el campo, Guardar no debe
  // quedar esperando un blur que no va a llegar.
  //
  // sedeIdDestino explícito igual (sedeId es constante desde que se sacó
  // el selector "Guardar en sede", pero mantiene el parámetro para no
  // depender implícitamente de una variable de afuera). Usa
  // obtenerUltimaFicha (one-shot) en vez del ultimaFicha reactivo: resuelve
  // antes de que listenUltimaFicha traiga su primer snapshot.
  async function precargarSugerenciaFicha(sedeIdDestino) {
    setFichaNro(""); setFichaEstado(null);
    // Cache de guardar() (ultimaFichaGuardadaRef) sólo si es de la MISMA
    // sede -- si cambió de sede o todavía no hay nada guardado esta sesión,
    // cae a la consulta de siempre (obtenerUltimaFicha, one-shot). Evita la
    // ventana de consistencia eventual de esa query justo después de un
    // guardado propio (bug real encontrado en transacciones.test.mjs -- ver
    // nota en ultimaFichaGuardadaRef más arriba), sin dejar de cubrir el
    // caso de otra sede o de una sesión recién abierta.
    const cache = ultimaFichaGuardadaRef.current;
    const ultima = cache?.sedeId === sedeIdDestino ? cache.numero : await obtenerUltimaFicha(sedeIdDestino);
    setUltimaFicha(ultima);
    const sugerida = ultima != null ? String(ultima + 1) : "";
    setFichaNro(sugerida);
    resolverYSetFichaEstado(sedeIdDestino, sugerida);
  }

  // nav ({busqueda, token}) llega desde "Ir a Libro 2" (bloqueo de anulación
  // de un lote de MIBG/Lutecio-177 con administración activa,
  // TabLoteDosisUnica.jsx) -- limpia el filtro de fecha (la administración
  // puede ser de cualquier día) y precarga el buscador con el DNI del
  // paciente, para no obligar a buscarlo a mano. Ya NO limpia el filtro de
  // sede -- ahora sólo existe sedeEfectiva (fija, o la sede auditada por
  // admin), así que esto sólo encuentra la acta si está en esa misma sede.
  useEffect(() => {
    if (!nav?.token) return;
    setFiltroFecha("");
    setBusq(nav.busqueda || "");
  }, [nav?.token]);

  // Cada colección ya viene ordenada desc por fecha desde el listener, así
  // que sólo hace falta mezclar y volver a ordenar, no reordenar cada una.
  const actasTodas = useMemo(
    () => [...pacientesTodas, ...ablativaI131, ...dosisI131, ...barridosI131, ...dosisBarridoI131, ...mibgI131, ...captacionI131, ...centellogramaI131, ...captCentellogramaI131]
      .sort((a, b) => tsMillis(b.fecha) - tsMillis(a.fecha)),
    [pacientesTodas, ablativaI131, dosisI131, barridosI131, dosisBarridoI131, mibgI131, captacionI131, centellogramaI131, captCentellogramaI131]
  );

  // anulaId -> acta de anulación (motivo, fecha, quién) -- Map en vez de Set
  // porque el listado necesita mostrar el motivo, no sólo saber que existe.
  const anulaciones = useMemo(() => new Map(anulacionesRaw.map((a) => [a.anulaId, a])), [anulacionesRaw]);

  // Admin auditando una sede DISTINTA de la propia (sedeId = usuario.sede,
  // donde siempre registra -- ver sedeId más abajo): firestore.rules sólo
  // deja leer mibg_lote por sedeAuditando para un admin (sin rama por su
  // propia sede), así que mibgLotes (scopeado por sedeEfectiva=sedeAuditando)
  // nunca tiene los lotes de la sede de trabajo en este caso -- no hay un
  // picker real para ofrecer. Se decide ACÁ, antes de armar los candidatos,
  // para no pasarle ningún candidato al hook (SIN_CANDIDATOS, sin lecturas)
  // y mostrar en el JSX un aviso fijo en vez de "no hay lotes disponibles"
  // (ver más abajo en el render -- ese mensaje sería falso en este caso).
  const sedeAuditandoDistinta = esAdmin && !!usuario.sedeAuditando && usuario.sedeAuditando !== sedeId;

  // Candidatos del picker -- sede de trabajo + isótopo + no anulados,
  // armados ACÁ (antes de pasarlos al hook) para que useLotesDisponibles
  // reciba un conjunto ya acotado y con identidad estable (useMemo): si
  // mibgLotes trae una referencia nueva pero el contenido no cambió
  // (reemisión del listener sin cambios reales), useLotesDisponibles ya
  // detecta eso por su cuenta (clave por ids) y no relanza lecturas de más
  // -- lo que de verdad importa acá es no construir un candidato de más
  // (uno anulado, p. ej.) que le haga pagar una lectura puntual innecesaria.
  // anulaciones completo (no sólo del lote): usoActivoDeLote lo necesita
  // para saber si LA ADMINISTRACIÓN (no el lote) fue anulada -- mismo Map
  // que ya usa el resto de esta pantalla, ver TabLoteDosisUnica.jsx para el
  // mismo criterio.
  //
  // SIN_CANDIDATOS mientras el picker correspondiente no está siendo
  // mostrado, o mientras sedeAuditandoDistinta (arriba): evita que el hook
  // dispare lecturas puntuales cuando no hay ningún picker real para
  // mostrar. isotopoId/tipoI131 (no esI131/tipoI131Actual, declarados más
  // abajo en el archivo) porque todavía no existen en este punto.
  const mibgFormAbierto = mostrarForm && isotopoId === "i131" && tipoI131 === "mibg" && !sedeAuditandoDistinta;
  const lutecioFormAbierto = mostrarForm && isotopoId === "lu177" && !sedeAuditandoDistinta;
  const mibgCandidatos = useMemo(
    () => mibgFormAbierto ? mibgLotes.filter((l) => (l.isotopoId || "mibg") === "mibg" && l.sedeId === sedeId && !anulaciones.has(l.id)) : SIN_CANDIDATOS,
    [mibgFormAbierto, mibgLotes, sedeId, anulaciones]
  );
  const lutecioCandidatos = useMemo(
    () => lutecioFormAbierto ? mibgLotes.filter((l) => l.isotopoId === "lutecio177" && l.sedeId === sedeId && !anulaciones.has(l.id)) : SIN_CANDIDATOS,
    [lutecioFormAbierto, mibgLotes, sedeId, anulaciones]
  );
  const mibg = useLotesDisponibles(mibgCandidatos, { anulaciones, prefijo: "mibg_" });
  const lutecio = useLotesDisponibles(lutecioCandidatos, { anulaciones, prefijo: "lote_" });
  // sin-vencimiento/no-verificable -- nunca elegibles (ya excluidos de
  // mibg.disponibles/lutecio.disponibles por el hook), pero necesitan su
  // propio aviso en vez de desaparecer en silencio (ver JSX más abajo).
  const mibgSinVencimiento = useMemo(() => mibgCandidatos.filter((l) => mibg.estadoPorLote.get(l.id)?.estado === "sin-vencimiento"), [mibgCandidatos, mibg.estadoPorLote]);
  const mibgNoVerificables = useMemo(() => mibgCandidatos.filter((l) => mibg.estadoPorLote.get(l.id)?.estado === "no-verificable"), [mibgCandidatos, mibg.estadoPorLote]);
  const lutecioSinVencimiento = useMemo(() => lutecioCandidatos.filter((l) => lutecio.estadoPorLote.get(l.id)?.estado === "sin-vencimiento"), [lutecioCandidatos, lutecio.estadoPorLote]);
  const lutecioNoVerificables = useMemo(() => lutecioCandidatos.filter((l) => lutecio.estadoPorLote.get(l.id)?.estado === "no-verificable"), [lutecioCandidatos, lutecio.estadoPorLote]);
  // Con sedeAuditandoDistinta ya resuelto aparte (arriba, antes de armar
  // los candidatos), "no-verificable" acá sólo puede ser un fallo real de
  // lectura/conexión al verificar el uso del lote (ver usoActivoDeLote,
  // mibgLotes.js) -- no la sede auditada, que ya nunca llega a esta rama.
  const motivoNoVerificable = " -- revisá la conexión y volvé a intentar; si persiste, contactá soporte.";
  // Si el lote elegido deja de estar disponible tras un recálculo (otra
  // técnica lo usó, se anuló, venció, etc.), limpiar la selección -- nunca
  // mientras cargando (el conjunto todavía no se terminó de recalcular, no
  // hay nada confirmado todavía para decidir si el elegido sigue sirviendo).
  useEffect(() => {
    if (mibg.cargando || !mibgLoteSeleccionado) return;
    if (!mibg.disponibles.some((l) => l.id === mibgLoteSeleccionado)) setMibgLoteSeleccionado("");
  }, [mibg.cargando, mibg.disponibles, mibgLoteSeleccionado]);
  useEffect(() => {
    if (lutecio.cargando || !lutecioLoteSeleccionado) return;
    if (!lutecio.disponibles.some((l) => l.id === lutecioLoteSeleccionado)) setLutecioLoteSeleccionado("");
  }, [lutecio.cargando, lutecio.disponibles, lutecioLoteSeleccionado]);

  // Ver el lote vinculado (MIBG o Lutecio-177) al consultar el registro --
  // mibgLotes YA está completo en memoria (sin límite, sin filtro de fecha:
  // listenMibgLotes trae TODOS los lotes de la sede, siempre, porque el
  // picker de arriba lo necesita) así que un lookup por id alcanza, sin
  // get() nuevo ni denormalizar nada en el acta. El lote es inmutable, no
  // hay riesgo de mostrar un dato desactualizado.
  const mibgLotesPorId = useMemo(() => new Map(mibgLotes.map((l) => [l.id, l])), [mibgLotes]);
  const loteVinculadoDe = (a) => mibgLotesPorId.get(a.mibgLoteId || a.loteDosisUnicaId) || null;

  async function confirmarAnulacion(acta, motivo, tipoAnulacion) {
    try {
      // Anular la administración a un paciente (MIBG/Lutecio-177 incluidos)
      // es independiente de anular el lote -- son dos hechos distintos (el
      // lote es la llegada del vial, la acta es la dosis realmente
      // inyectada). El lote NO se toca acá: sigue válido y, apenas se anula
      // esta acta, vuelve a aparecer "disponible" en el picker -- anulaciones
      // (Map reactivo) es dependencia de useLotesDisponibles (ver mibg/lutecio
      // más arriba), así que esto solo ya dispara el recálculo, sin
      // necesitar un refrescar() manual acá -- listo para reasignarlo con el
      // dato de dosis corregido.
      await anularActaTransaction(acta, motivo, usuario, tipoAnulacion);
      setMAnular(null);
      // "Estudio no realizado" (Paso T, 19/11): a diferencia de "error de
      // carga", acá no hay nada que corregir -- el paciente no vino, así
      // que NO se precarga nada ni se reabre el formulario (serían datos de
      // un estudio que nunca pasó). La ficha queda libre como intento
      // siguiente, para este paciente si vuelve u otro distinto -- eso ya lo
      // permite fichaIntentoHabilitado() en firestore.rules sin cambios,
      // ver investigación de Paso T.
      if (tipoAnulacion === "estudio_no_realizado") {
        // mibgLoteId/loteDosisUnicaId (Paso T, punto 4d): mismo chequeo que
        // `tieneLote` más abajo, pero ACÁ arriba (el branch "error_carga"
        // nunca llega a definir esa constante) -- confirmado por código que
        // el lote queda disponible sin ningún paso extra (ver
        // usoActivoDeLote/estadoPorLoteDosisUnica en mibgLotes.js, excluyen
        // la administración anulada).
        const tieneLote = acta.mibgLoteId || acta.loteDosisUnicaId;
        // Texto y duración (Paso 1, 21/11): hay que leer y ACTUAR (reasignar
        // en VM RIS), no sólo enterarse -- 25000ms en vez de 8000, mismo
        // mecanismo de duración ya existente. Riesgo conocido: Toast.jsx
        // arma su timer de descarte una sola vez por montaje (useEffect con
        // deps vacías) -- si otro toast pisa a éste sin desmontarse, hereda
        // el timer del primero, no el de 25000ms.
        onToast(`Ficha N° ${acta.pacienteFicha} liberada. Asegurate de que la administrativa reasigne el número en VM RIS; si no está, reasignalo vos.${tieneLote ? " El lote sigue disponible para reasignar." : ""}`, "info", 25000);
        return;
      }
      // Sede de trabajo (2026-11): hallazgo real de Pablo -- precargar
      // ficha/nombre/DNI de un acta de OTRA sede en un registro nuevo de
      // la sede de trabajo mezclaría N° de Ficha entre sedes (es
      // correlativo POR SEDE, no global: ver fichaValida/fichaUsadaValida
      // en firestore.rules). Sólo se puede ver un acta de otra sede
      // auditándola (sedeAuditando), nunca trabajando ahí -- si eso pasó,
      // NO se precarga nada: la corrección se carga desde los libros de
      // esa otra sede, no desde acá.
      if (acta.sedeId !== sedeId) {
        onToast(
          `Registro anulado. Era de ${catalogo.sedes[acta.sedeId]?.nombre || "otra sede"} -- la corrección se carga desde los libros de esa sede, no desde acá.`,
          "info", 10000
        );
        return;
      }
      const tieneLote = acta.mibgLoteId || acta.loteDosisUnicaId;
      onToast(
        tieneLote
          ? "Registro anulado. El lote sigue siendo válido y quedó disponible para reasignar (a este paciente u otro) con el dato de dosis corregido."
          : "Registro anulado",
        "info", tieneLote ? 10000 : 6000
      );
      // Precarga el formulario con los mismos datos para corregir sólo lo
      // que estaba mal, en vez de tipear todo de nuevo. i131_mibg es el
      // primer subtipo de I-131 con botón Anular en Libro 2 (antes limitado
      // a tipo:"paciente") -- necesita su propia rama, no la reconoce el
      // criterio isotopoId de abajo (los 6 subtipos de I-131 no tienen ese
      // campo, distinguen por tipo).
      // reemplazaA (Paso T): sólo con "error_carga" llegando hasta acá (el
      // otro tipo ya retornó arriba) -- se manda en la acta nueva para
      // trazabilidad, ver guardar(). Guarda también la ficha ORIGINAL de la
      // acta anulada (acta.pacienteFicha, no fichaNormalizada -- ésta
      // última todavía no existe en este punto, es del formulario que se
      // está por reabrir) para poder comparar contra la ficha que el
      // técnico termine tipeando.
      setReemplazaA({ id: acta.id, ficha: acta.pacienteFicha || "" });
      setFichaNro(acta.pacienteFicha || ""); setNombre(acta.pacienteNombre); setDni(acta.pacienteDni);
      // Dispara el chequeo/resolución del intento siguiente de una (no
      // espera a que el técnico toque el campo) -- recién anulamos el
      // intento anterior arriba, así que este chequeo YA lo ve anulado y
      // resuelve el próximo libre. Sin esto, Guardar quedaría deshabilitado
      // hasta que el técnico clickeara el campo de Ficha y saliera de él.
      // sedeId (constante) en vez de acta.sedeId -- la corrección se guarda
      // en la sede de trabajo, no en la del acta original (ver nota arriba).
      resolverYSetFichaEstado(sedeId, acta.pacienteFicha || "");
      setPeso(String(acta.peso ?? "")); setTalla(String(acta.talla ?? "")); setEstudio(acta.estudio || ""); setAvisoEstudioQR(null);
      setObs(acta.observacion || "");
      if (acta.tipo === "i131_mibg") {
        setMostrarIsotopo(true); setIsotopoId("i131"); setTipoI131("mibg");
        setMibgLoteSeleccionado(acta.mibgLoteId || "");
        setActividadAdministrada(String(acta.actividadAdministrada ?? ""));
      } else {
        const iso = acta.isotopoId || "tc99m";
        setMostrarIsotopo(iso !== "tc99m"); setIsotopoId(iso); setMedicoResponsable(acta.medicoResponsable || "");
        // acta.lote/farmId no existen si es sinRadiofarmaco -- lote nunca
        // puede quedar undefined (guardar() y el input controlado hacen .trim()).
        setSinRadiofarmaco(!!acta.sinRadiofarmaco);
        setFarmId(acta.farmId || ""); setLote(acta.lote || ""); setMci(String(acta.mciAdministrados ?? ""));
        if (iso === "lu177") {
          setLutecioLoteSeleccionado(acta.loteDosisUnicaId || "");
          setActividadAdministrada(String(acta.mciAdministrados ?? ""));
        }
      }
      // Sitio de inyección (9/11): "Anular" en este listado sólo existe para
      // tipo "paciente" (Tc-99m/Lutecio-177) o "i131_mibg" (ver el botón más
      // abajo, esAdmin && (a.tipo === "paciente" || a.tipo === "i131_mibg"))
      // -- los dos únicos casos que llegan hasta acá son justo los 3
      // isótopos que llevan este campo, nunca I-131 oral. Si el acta anulada
      // ya trae sitioInyeccion, se precarga normal; si no (acta de antes de
      // este cambio), el select arranca vacío y se habilita "No registrado"
      // SOLO para esta carga puntual.
      if (acta.sitioInyeccion) {
        setSitioInyeccion(acta.sitioInyeccion); setSitioInyeccionOtro(acta.sitioInyeccionOtro || ""); setPermiteSitioNR(false);
      } else {
        setSitioInyeccion(""); setSitioInyeccionOtro(""); setPermiteSitioNR(true);
      }
      setMostrarForm(true);
    } catch (e) {
      onToast(e.message, "error");
    }
  }

  function handleQRResult(raw) {
    setMostrarQR(false);
    // Alta nueva (lectura de pulsera), nunca corrección de acta anulada --
    // "No registrado" no tiene sentido acá, aunque este camino no pase por
    // limpiarForm().
    setPermiteSitioNR(false);
    // Se resetea en cada escaneo -- si quedó de uno anterior sin match y
    // éste matchea (o directamente no reconoce el QR), no tiene que seguir
    // mostrándose.
    setAvisoEstudioQR(null);
    const data = parseQR(raw);
    if (data) {
      setNombre(data.pacienteNombre); setDni(data.pacienteDni);
      setPeso(data.peso); setTalla(data.talla);
      // Mapeo de estudio al catálogo (Paso 2, 21/11): el texto crudo del QR
      // puede no coincidir letra por letra con catalogo.estudios (ej. el
      // generador externo manda "Renograma con DTPA", el catálogo dice
      // "Centellograma con DTPA") -- nunca se asigna el texto crudo. Si
      // matchea (tras normalizar), se asigna el nombre EXACTO del catálogo;
      // si no, el campo queda vacío y se avisa junto al Select (ver JSX de
      // "Estudio" más abajo) en vez de dejar pasar un valor ajeno al
      // catálogo que "!estudio" en guardar() no detectaría por estar lleno.
      const nombresCatalogo = (catalogo.estudios || []).map((es) => es.nombre);
      const estudioMapeado = matchEstudioCatalogo(data.estudio, nombresCatalogo);
      setEstudio(estudioMapeado || "");
      if (data.estudio && !estudioMapeado) setAvisoEstudioQR(data.estudio);
      // Pulseras nuevas traen el N° de Ficha como 6to campo del QR (ver
      // parseQR) -- si viene y es un formato válido, se precarga ESE
      // número en vez de la sugerencia genérica de "último + 1". Un QR
      // viejo de 5 campos (o el campo vacío/no numérico) cae al mismo
      // fallback de siempre. Se valida contra `sedeId` (la sede ACTIVA del
      // formulario, no una global) -- este flujo no cambia de sede, así que
      // el valor de estado es válido acá (sin el riesgo de closure stale
      // que sí aplica en confirmarAnulacion).
      const fichaDelQR = normalizarFicha(data.pacienteFicha);
      if (fichaDelQR) { setFichaNro(fichaDelQR); resolverYSetFichaEstado(sedeId, fichaDelQR); }
      else precargarSugerenciaFicha(sedeId);
      setMostrarForm(true);
      onToast("Pulsera leída correctamente", "success");
    } else {
      onToast("QR no reconocido. Ingresá los datos manualmente.", "error");
      precargarSugerenciaFicha(sedeId);
      setMostrarForm(true);
    }
  }

  function limpiarForm() {
    setFichaNro(""); setFichaEstado(null); setFichaParaMatchExtraccion(null); setPropuestaFichaDescartada(null); setFichaDeVinculoPorFicha(null); setNombre(""); setDni(""); setPeso(""); setTalla(""); setEstudio(""); setEstudioOtro(""); setAvisoEstudioQR(null); setMci(""); setFarmId(""); setLote(""); setObs("");
    setSitioInyeccion(""); setSitioInyeccionOtro(""); setPermiteSitioNR(false);
    setReemplazaA(null);
    setMostrarIsotopo(false); setIsotopoId("tc99m"); setMedicoResponsable("");
    setTipoI131("barrido"); setActividadAdministrada(""); setIndicacion(""); setDosisVinculada(""); setMibgLoteSeleccionado(""); setLutecioLoteSeleccionado(""); setSubtipoBarrido("");
    setExtraccionVinculada(""); setSinExtraccionVial(false); setCapsulaElegida("");
    setVerTodoElStock(false); setConfirmoSinMarcacion(false); setSinRadiofarmaco(false);
    setAtrasoDetectado(false); setModoManual(false); setFechaRealAtencion(""); setFechaRealAtencionTocada(false);
  }

  const esLutecio = isotopoId === "lu177";
  const esI131 = isotopoId === "i131";
  const puedeCargarDosisI131 = esAdmin || !!usuario.accesoTerapiaI131;

  // Lutecio-177 e I-131 son los únicos "casos distintos" de hoy -- lista
  // blanca explícita por id, no "todo lo que no sea tc99m": agregar una fila
  // a radioisotopos no debe hacer aparecer nada acá por sí sola (ver nota en
  // services/firestore/radioisotopos.js). I-131 ya no tiene pestaña propia de
  // carga -- toda la carga de pacientes (sea cual sea el isótopo) vive acá,
  // porque el N° de Ficha es una secuencia única DENTRO DE CADA SEDE,
  // compartida por todos los isótopos de esa sede (no por isótopo); Gestión
  // I-131 pasó a ser sólo una vista de consulta de estos mismos registros
  // (6 tipos, sin cambios de modelo).
  const isotoposCasoDistinto = (catalogo.radioisotopos || []).filter((i) => i.id === "lu177" || i.id === "i131");

  // Bug real investigado con Pablo: un reset/proyecto nuevo puede dejar
  // radioisotopos vacío (scripts/seed.mjs no lo sembraba -- ya corregido
  // aparte) o alguien puede borrar lu177/i131 a mano -- en los dos casos el
  // interruptor "¿Es un caso distinto a Tc-99m?" desaparece sin ningún
  // aviso, silencioso. catalogo.cargando (CatalogoContext.jsx) distingue
  // "todavía no llegó ninguna respuesta de Firestore" (no mostrar nada
  // todavía) de "catálogo confirmado vacío/incompleto" (sí avisar) --
  // onSnapshot entrega su primer snapshot incluso si la colección está
  // vacía o sin conexión con caché local, así que esto no queda colgado
  // esperando red.
  const faltanIsotoposBase = catalogo.cargando ? [] : [
    ...(isotoposCasoDistinto.some((i) => i.id === "i131") ? [] : ["I-131"]),
    ...(isotoposCasoDistinto.some((i) => i.id === "lu177") ? [] : ["Lutecio-177"]),
  ];

  const tipoI131Actual = TIPOS_I131.find((t) => t.id === tipoI131);

  // Sitio de inyección (9/11): Tc-99m (!esI131) y Lutecio-177 (idem, esLutecio
  // siempre cae en !esI131) comparten la rama "else" de confirmarAnulacion y
  // el guardado por addActaPaciente/administrarLutecioTransaction; MIBG es el
  // único "caso distinto" (esI131 con isotopoId "i131") que también lo lleva
  // -- mismo criterio exacto que ya usa la UI de MIBG en la línea de abajo
  // (esI131 && tipoI131Actual.categoria === "mibg"). El resto de I-131 (todas
  // las demás categorías de tipoI131Actual) nunca lo muestra ni lo manda.
  const mostrarSitioInyeccion = !esI131 || tipoI131Actual.categoria === "mibg";

  // Aviso INFORMATIVO (nunca auto-completa ni preselecciona nada -- la
  // técnica decide) si este DNI ya tiene un registro de I-131 en los
  // últimos 10 días, en esta misma sede. Costo real: CERO consultas nuevas
  // -- actasTodas ya está en memoria (listeners de "Registros del día", ver
  // más abajo), así que esto es sólo un filtro sincrónico sobre datos que
  // ya se cargaron por otra razón. a.tipo?.startsWith("i131_") en vez de
  // enumerar los 8 ids -- se mantiene solo si se agrega un tipo más.
  // Excluye anulados (confirmado con Pablo): un registro corregido después
  // no cuenta como "visita reciente real". El caso de confirmarAnulacion
  // (DNI precargado desde la propia acta que se está corrigiendo) queda
  // tal cual, sin ocultar el aviso ahí -- es correcto que lo muestre.
  const DIEZ_DIAS_MS = 10 * 24 * 60 * 60 * 1000;
  const avisoI131Previo = useMemo(() => {
    const dniTrim = dni.trim();
    if (!dniTrim) return null;
    const ahora = Date.now();
    const candidatos = actasTodas.filter((a) =>
      a.tipo?.startsWith("i131_") && a.pacienteDni === dniTrim &&
      !anulaciones.has(a.id) && (ahora - tsMillis(a.fecha)) <= DIEZ_DIAS_MS
    );
    return candidatos.reduce((masReciente, a) => (!masReciente || tsMillis(a.fecha) > tsMillis(masReciente.fecha) ? a : masReciente), null);
  }, [dni, actasTodas, anulaciones]);

  // Aviso al tipear la ficha (Pablo, 6/10 -- "ataja el error de origen"):
  // si el número se aleja más que UMBRAL_SOSPECHA del último conocido de
  // esta sede, avisa -- nunca bloquea Guardar (hay cargas tardías
  // legítimas con fichas más bajas, y VM RIS puede saltear números). CERO
  // consultas nuevas: reutiliza ultimaFicha, que precargarSugerenciaFicha
  // ya resuelve una vez al abrir el form/cambiar de sede para el
  // placeholder -- mismo dato, sin pedir nada más. Mismo umbral que el
  // cartel de fichas sospechosas (helpers/huecosFicha.js), importado, no
  // duplicado.
  const fichaLejana = useMemo(() => {
    if (ultimaFicha == null) return false;
    const n = parseInt(normalizarFicha(fichaNro), 10);
    return Number.isFinite(n) && Math.abs(n - ultimaFicha) > UMBRAL_SOSPECHA;
  }, [fichaNro, ultimaFicha]);

  // Dosis/Ablativas recientes ya cargadas en memoria (mismo límite/sede que
  // el resto de esta pantalla) para vincular un diagnóstico (Captación/
  // Centellograma/Captación y Centellograma) al registro de dosis que lo
  // motivó, sin disparar una consulta nueva -- si hay DNI tipeado, prioriza
  // coincidencias de ese paciente.
  const dosisParaVincular = useMemo(() => {
    const todas = [...dosisI131, ...ablativaI131];
    const propias = dni.trim() ? todas.filter((d) => d.pacienteDni === dni.trim()) : [];
    return (propias.length ? propias : todas).sort((a, b) => tsMillis(b.fecha) - tsMillis(a.fecha));
  }, [dosisI131, ablativaI131, dni]);

  // Extracciones de Parte A disponibles para vincular (Dosis ablativa/Dosis
  // terapéutica/Dosis de barrido corporal) -- a diferencia de
  // dosisParaVincular (donde SÍ tiene sentido que varios diagnósticos
  // aporten al mismo Ablativa), la relación acá es 1 extracción = 1
  // administración: una extracción ya vinculada a OTRA acta de dosis (no
  // anulada) desaparece del picker, para que dos técnicas no liguen la
  // misma preparación real a dos pacientes distintos. Sin marcador
  // determinístico server-side (confirmado con Pablo: las dosis se extraen
  // y se entregan de inmediato, no hay vial "flotando" disponible días
  // después) -- este filtro de cliente alcanza, mismo nivel de guardrail
  // que el combinado de viales en VialDetalle.jsx.
  const vialesI131PorId = useMemo(() => new Map(vialesI131.map((v) => [v.id, v])), [vialesI131]);
  // extraccionesI131PorId (Commit 1 "relación dosis I-131 ↔ extracción",
  // 10/12, aprobado por Pablo) -- para resolver dinámicamente a qué lote
  // quedó vinculada una Dosis de barrido corporal/SPECT-CT ya guardada (ver
  // detalleRegistro) y para el aviso de origen madre/hijo de abajo. Mismo
  // patrón que vialesI131PorId, misma fuente (extraccionesI131, ya en
  // memoria, sin lectura nueva).
  const extraccionesI131PorId = useMemo(() => new Map(extraccionesI131.map((e) => [e.id, e])), [extraccionesI131]);

  // ===========================================================================
  // Ajuste D (9/11, plan "decaído" de I-131) -- "ya vinculada" deja de salir
  // de ablativaI131/dosisI131/dosisBarridoI131 (los MISMOS 3 listeners de
  // arriba, limitados a 150 cada uno -- esos NO se tocan, siguen
  // alimentando dosisParaVincular y el listado principal sin cambios). Para
  // el chequeo de vinculación se abren 3 listeners APARTE, acotados por
  // TIEMPO (no por cantidad) desde la fecha de la extracción NO decaída más
  // vieja -- ninguna dosis puede vincular una extracción con fecha anterior
  // a la propia extracción (no se puede administrar algo que todavía no se
  // extrajo), así que esta ventana nunca excluye una vinculación real, sin
  // importar cuántas actas de ese tipo haya después. Sólo hace falta
  // verificar vinculación de las NO decaídas -- una decaída se oculta
  // igual por el criterio B (ver extraccionesDisponibles), vinculada o no.
  // ===========================================================================
  const ahoraVinculaciones = useAhoraAlVolverVisible();
  const extraccionesNoDecaidas = useMemo(
    () => extraccionesI131.filter((e) => !estaDecaidaExtraccion(e, ahoraVinculaciones)),
    [extraccionesI131, ahoraVinculaciones]
  );
  const fechaMinimaVinculaciones = useMemo(() => {
    if (extraccionesNoDecaidas.length === 0) return null;
    const minima = extraccionesNoDecaidas.reduce((min, e) => {
      const f = aFecha(e.fecha);
      return !min || f < min ? f : min;
    }, null);
    return fechaMenosMargenDias(minima);
  }, [extraccionesNoDecaidas]);
  const ablativaParaVinculacion = useActasDesdeFecha("i131_ablativa", { sedeId: sedeEfectiva, desde: fechaMinimaVinculaciones });
  const dosisParaVinculacion = useActasDesdeFecha("i131_dosis", { sedeId: sedeEfectiva, desde: fechaMinimaVinculaciones });
  const dosisBarridoParaVinculacion = useActasDesdeFecha("i131_dosis_barrido", { sedeId: sedeEfectiva, desde: fechaMinimaVinculaciones });
  const extraccionesYaVinculadasIds = useMemo(() => {
    const todas = [...ablativaParaVinculacion, ...dosisParaVinculacion, ...dosisBarridoParaVinculacion];
    return new Set(todas.filter((a) => a.extraccionId && !anulaciones.has(a.id)).map((a) => a.extraccionId));
  }, [ablativaParaVinculacion, dosisParaVinculacion, dosisBarridoParaVinculacion, anulaciones]);
  // !e.hijoId -- excluye SIEMPRE preparaciones de stock hijo (i131_extraccion
  // con hijoId, ver prepararHijo/actas.js): describen una dilución interna
  // de stock, nunca algo que se le haya extraído a un paciente.
  //
  // !e.usoCapsulaDe (Etapa B4, 29/11, AJUSTE -- antes, 3b-2b/B3, un uso de
  // cápsula SÍ se ofrecía acá igual que cualquier extracción normal). Deja
  // de tener sentido porque ahora cada uso nace JUNTO a su dosis
  // (crearDosisConUsoCapsula, actas.js) -- nunca suelto, esperando que una
  // dosis lo elija después. Si la dosis se anula, el uso queda huérfano
  // pero SIGUE sin anular (D17 lo bloquea hasta que se anule el uso
  // también) -- y sin este filtro, REAPARECERÍA acá listo para vincularse
  // a una dosis NUEVA, lo que D17/el flujo de "Cápsula de stock" no
  // esperan. Confirmado leyendo el código (no hipótesis): extraccionesYaVinculadasIds
  // sólo excluye un extraccionId mientras la acta que lo referencia esté
  // SIN anular (`!anulaciones.has(a.id)`, arriba) -- apenas se anula la
  // dosis, el uso sale de ese Set y, sin este filtro nuevo, pasaría todos
  // los demás filtros de abajo (no tiene hijoId, no está anulado él
  // mismo) y reaparecería en este picker. El camino correcto para
  // re-vincularlo es anular el uso (D17 ya lo exige) y recargar la dosis
  // con "Cápsula de stock" (abajo), no desde este picker viejo.
  // extraccionesCandidatas (Commit 2a, 10/12) -- los mismos 4 filtros de
  // siempre de extraccionesDisponibles, PERO sin el de decaídas: factorizado
  // para reusar en el match por ficha, donde Pablo pidió explícitamente NO
  // aplicar ese filtro (si la ficha coincide, se propone igual aunque esté
  // decaída -- ver el aviso no bloqueante más abajo).
  const extraccionesCandidatas = useMemo(() => {
    return extraccionesI131.filter((e) => !e.hijoId && e.usoCapsulaDe == null && !anulaciones.has(e.id) && !extraccionesYaVinculadasIds.has(e.id));
  }, [extraccionesI131, anulaciones, extraccionesYaVinculadasIds]);
  const extraccionesDisponibles = useMemo(() => {
    return extraccionesCandidatas
      .filter((e) => !estaDecaidaExtraccion(e, ahoraVinculaciones))
      .sort((a, b) => tsMillis(b.fecha) - tsMillis(a.fecha));
  }, [extraccionesCandidatas, ahoraVinculaciones]);
  // esDiagnosticoRestringidoHijo (Decisión 10) -- true SOLO para los 3
  // diagnósticos de TIPOS_DIAGNOSTICO_RESTRINGIDOS_HIJO, y SOLO con la
  // bandera prendida (sin ella no hay concepto de vial hijo, así que
  // nada cambia -- nunca rompe producción). requiereExtraccionEfectivo
  // reemplaza a tipoI131Actual.requiereExtraccion crudo en los 3 puntos
  // de gating (JSX, coincidenciasPorFicha, XOR/vínculo de guardar()).
  const esDiagnosticoRestringidoHijo = flagOn && TIPOS_DIAGNOSTICO_RESTRINGIDOS_HIJO.includes(tipoI131Actual.id);
  const requiereExtraccionEfectivo = tipoI131Actual.requiereExtraccion || esDiagnosticoRestringidoHijo;
  // extraccionesCandidatasHijo -- mismo criterio EXACTO que
  // extraccionI131EsDeVialHijo del servidor (firestore.rules, Paso 1):
  // un solo vial, con madreId. Se apoya en origenExtraccion (definida más
  // abajo, function declaration -- hoisted, se puede usar acá) para no
  // duplicar ese criterio en dos lugares. Sin useMemo a propósito: depende
  // de origenExtraccion, que no está memoizada, así que un array de
  // dependencias real no evitaría el recálculo -- es un filter barato
  // sobre una lista ya chica (mismo criterio que otros cálculos cercanos).
  const extraccionesCandidatasHijo = extraccionesCandidatas.filter((e) => origenExtraccion(e) === "vial HIJO");
  // "Cápsula de stock" (Etapa B3, 29/11) -- 3ª opción XOR, detrás de
  // vialMadreHijoHabilitada(). forma 'capsula', sin anular, disponible
  // (estadoCapsula -- ningún uso activo), de ESTA sede (vialesI131 ya
  // viene filtrado por sedeEfectiva). Con la bandera apagada esta lista
  // queda vacía a propósito (abajo, flagOn gatea todo el bloque de JSX
  // nuevo) -- no hace falta un chequeo extra acá.
  const capsulasDisponibles = useMemo(() => {
    return vialesI131.filter((v) => v.forma === "capsula" && !anulaciones.has(v.id) && estadoCapsula(v.id, extraccionesI131, anulaciones) === "disponible");
  }, [vialesI131, extraccionesI131, anulaciones]);
  const capsulaSeleccionada = useMemo(
    () => capsulasDisponibles.find((v) => v.id === capsulaElegida) || null,
    [capsulasDisponibles, capsulaElegida]
  );
  // Fecha para el oficial (decisión de Pablo, Etapa B3): fechaRealAtencion
  // (sólo día) si fue informada, si no HOY -- nunca al revés, y nunca
  // obligatoria (mismo criterio que el campo general ya tiene). D11 sigue
  // bloqueando fecha anterior a la etiqueta; fecha futura es la ÚNICA
  // validación nueva, y SÓLO aplica habiendo cápsula elegida (ver
  // fechaCapsulaEsFutura, capsulaI131.js).
  const fechaParaOficialCapsula = fechaRealAtencion ? fechaRealAtencion.slice(0, 10) : hoy();
  const oficialCapsula = capsulaSeleccionada
    ? calcularCapsulaOficial({ actividadEtiqueta: capsulaSeleccionada.actividadCalibrada, fechaEtiqueta: fmtFechaISO(capsulaSeleccionada.fechaCalibracion), fechaAdministracion: fechaParaOficialCapsula })
    : null;
  const capsulaEsFutura = capsulaSeleccionada ? fechaCapsulaEsFutura(fechaParaOficialCapsula, hoy()) : false;
  const bloqueoCapsula = !capsulaSeleccionada ? null
    : oficialCapsula?.bloqueado ? "La fecha de administración no puede ser anterior a la fecha de la etiqueta de la cápsula."
    : capsulaEsFutura ? "La fecha real de atención no puede ser futura cuando se usa una cápsula de stock."
    : null;
  function etiquetaExtraccion(e) {
    const lotes = (e.viales || []).map((p) => vialesI131PorId.get(p.vialId)?.lote || "?").join(", ");
    // Ajuste D (9/11): mismo fallback que estaDecaidaExtraccion
    // (decaimientoI131.js) -- una extracción sin actividadMedida NUNCA se
    // oculta por error (falla abierto), así que esta etiqueta tiene que
    // poder mostrarla igual, sin reventar. En la práctica real
    // actividadMedida siempre existe (firestore.rules lo exige > 0 al
    // crear) -- esto es defensivo para el mismo caso borde que ya contempla
    // el filtro de decaimiento.
    const actividad = e.actividadMedida ?? e.actividadCalculada ?? 0;
    return `${lotes} · ${actividad.toFixed(2)} mCi medido · ${fmtTs(e.fecha)}`;
  }

  // coincidenciasPorFicha (Commit 2a "vínculo por ficha", 10/12, aprobado
  // por Pablo) -- gateado por tipoI131Actual.requiereExtraccion (punto 8:
  // sólo ablativa/dosis/dosis_barrido usan "Extracción relacionada"; sin
  // esto, completar la ficha de una Captación propondría igual porque
  // fichaParaMatchExtraccion no sabe nada del tipo elegido). Sobre
  // extraccionesCandidatas (SIN el filtro de decaídas, pedido explícito de
  // Pablo) -- una extracción decaída que coincide por ficha se propone
  // igual, con su propio aviso (ver JSX).
  const coincidenciasPorFicha = useMemo(() => {
    if (!requiereExtraccionEfectivo || !fichaParaMatchExtraccion) return [];
    return buscarExtraccionesPorFicha(esDiagnosticoRestringidoHijo ? extraccionesCandidatasHijo : extraccionesCandidatas, fichaParaMatchExtraccion);
  }, [requiereExtraccionEfectivo, esDiagnosticoRestringidoHijo, fichaParaMatchExtraccion, extraccionesCandidatas, extraccionesCandidatasHijo]);
  // Propuesta de 1 sola coincidencia: no se muestra si ya está vinculada
  // (la técnica ya confirmó, o la eligió manualmente igual) ni si ya la
  // descartó con "No" para esta misma ficha.
  const propuestaFichaUnica = coincidenciasPorFicha.length === 1 && coincidenciasPorFicha[0].id !== extraccionVinculada && coincidenciasPorFicha[0].id !== propuestaFichaDescartada
    ? coincidenciasPorFicha[0]
    : null;
  // Qué vínculo (de los 3, XOR) está activo ahora mismo, en texto -- para
  // avisar explícito si "Vincular" lo va a reemplazar (punto 2 de la
  // revisión de Pablo: "nunca en silencio"). null = nada elegido todavía.
  function descripcionVinculoActual() {
    if (sinExtraccionVial) return "la cápsula sellada ya tildada";
    if (capsulaElegida) return "la cápsula de stock ya elegida";
    if (extraccionVinculada) return "la extracción ya elegida en el picker";
    return null;
  }
  // unidadActividadDelTipo -- mismo criterio EXACTO que guardar() usa para
  // unidadActividad al guardar: categoria "dosis" (ablativa/dosis) siempre
  // mCi; dentro de "diagnostico", sólo dosis_barrido (unidadMci) es mCi,
  // el resto (captación/centellograma/capt_centellograma) es µCi. Se
  // repite acá (en vez de leer unidadActividad de datosDosis, que todavía
  // no existe en este punto del render) porque autocompletarDesdeExtraccion
  // necesita saberlo ANTES de guardar, para mostrar/precargar en la unidad
  // correcta.
  const unidadActividadDelTipo = tipoI131Actual.categoria === "dosis" || !!tipoI131Actual.unidadMci;
  // autocompletarDesdeExtraccion (cambio de diseño 12/12, aprobado por
  // Pablo, generaliza D13/calcularCapsulaOficial a los 6 tipos con
  // requiereExtraccionEfectivo) -- se llama SOLO al vincular (acá y en el
  // onChange del picker manual más abajo), SOLO sugiere si el campo está
  // vacío, nunca pisa lo ya tipeado (mismo criterio D13 exacto). `e` es la
  // extracción recién vinculada -- su horaAdministracion (Decisión del
  // cambio de diseño: se tipea en VialDetalle.jsx al extraer, nunca acá)
  // puede faltar en una extracción vieja (anterior a este cambio) -- en
  // ese caso simplemente no hay nada que autocompletar, falla abierto.
  function autocompletarDesdeExtraccion(e) {
    if (e.horaAdministracion && !actividadAdministrada) {
      const oficial = actividadOficialExtraccion({
        actividadExtraccion: e.actividadMedida ?? e.actividadCalculada ?? 0,
        fechaExtraccion: e.fecha, horaAdministracion: aFecha(e.horaAdministracion),
      });
      if (oficial.actividadOficial != null) {
        setActividadAdministrada(String(unidadActividadDelTipo ? oficial.actividadOficial : Math.round(mCiAMicroCi(oficial.actividadOficial) * 100) / 100));
      }
    }
    // Lote combinado (confirmado por Pablo, 12/12): sólo categoría "dosis"
    // (ablativa/dosis) -- captación/centellograma/dosis_barrido no tienen
    // campo "Lote / cápsula". Grep confirmado antes de implementar: acta.lote
    // es SIEMPRE texto libre/informativo en todo el código (CSV, impresos,
    // historial) -- ningún match exacto depende de él, así que "LOTE1 +
    // LOTE2" es seguro para extracciones combinadas.
    if (tipoI131Actual.categoria === "dosis" && !lote.trim()) {
      const lotesViales = (e.viales || []).map((v) => vialesI131PorId.get(v.vialId)?.lote).filter(Boolean);
      if (lotesViales.length) setLote(lotesViales.join(" + "));
    }
  }
  function vincularPropuestaFicha(e) {
    setExtraccionVinculada(e.id);
    setSinExtraccionVial(false);
    setCapsulaElegida("");
    setFichaDeVinculoPorFicha(fichaParaMatchExtraccion);
    autocompletarDesdeExtraccion(e);
  }
  // Punto 3 de la revisión de Pablo -- si cambió la ficha DESPUÉS de
  // confirmar un vínculo por ficha (y la técnica no tocó el picker a mano
  // desde entonces), el vínculo activo puede ya no corresponder a la ficha
  // en pantalla. Se compara contra normalizarFicha(fichaNro) EN VIVO (no
  // fichaParaMatchExtraccion, que sólo se actualiza al blur) -- esto es
  // sólo una comparación de 2 strings, no dispara ninguna búsqueda nueva.
  const vinculoPorFichaDesactualizado = !!extraccionVinculada && fichaDeVinculoPorFicha != null && normalizarFicha(fichaNro) !== fichaDeVinculoPorFicha;

  // Punto 4 (Commit 1 "relación dosis I-131 ↔ extracción", 10/12, aprobado
  // por Pablo) -- aviso NO BLOQUEANTE si la extracción elegida en
  // "Extracción relacionada" viene de un vial HIJO. Este picker sólo existe
  // para ablativa/dosis/dosis_barrido (los únicos con requiereExtraccion,
  // ver TIPOS_I131) -- captación/centellograma/capt_centellograma no lo
  // usan, así que no hace falta una tabla de mapeo por tipo: los 3 tipos
  // que SÍ lo usan deberían salir siempre de un vial MADRE. "Es hijo" =
  // tiene madreId (único campo que lo marca, ver construirPayloadHijo) --
  // un vial legado (sin `forma`) o una cápsula nunca tienen madreId, así
  // que nunca disparan este aviso. Una extracción puede combinar varios
  // viales ("Combinar viales", VialDetalle.jsx) sin impedir mezclar madre
  // con hijo -- por eso `some()`, no sólo el primero: alcanza con que UNO
  // de los viales sea hijo para avisar. Vial no encontrado en
  // vialesI131PorId (dato corrupto o fuera de la ventana de 150 actas) NUNCA
  // dispara el aviso -- falla abierto, mismo criterio que estaDecaidaExtraccion.
  function extraccionTieneOrigenDeHijo(e) {
    return (e.viales || []).some((p) => !!vialesI131PorId.get(p.vialId)?.madreId);
  }
  // origenExtraccion (Commit "origen visible en la propuesta de vínculo por
  // ficha", 11/12, aprobado por Pablo) -- texto del origen para mostrar
  // ANTES de confirmar el vínculo (bloques de propuesta por ficha, ver
  // JSX), no solo en el aviso ámbar posterior (extraccionTieneOrigenDeHijo
  // arriba, que sigue sin tocarse). Mismos lookups, mismo criterio de
  // "falla abierto": un vial no encontrado en vialesI131PorId NUNCA se
  // muestra como "MADRE" por defecto -- se informa aparte, explícito.
  function origenExtraccion(e) {
    const viales = e.viales || [];
    const resueltos = viales.map((p) => vialesI131PorId.get(p.vialId));
    if (resueltos.some((v) => !v)) return "origen no disponible";
    const hayHijo = resueltos.some((v) => !!v.madreId);
    const hayMadre = resueltos.some((v) => !v.madreId);
    if (hayHijo && hayMadre) return "vial MADRE y HIJO combinados";
    return hayHijo ? "vial HIJO" : "vial MADRE";
  }
  // Sin useMemo a propósito -- cálculo chico (1 lookup + un .some() sobre
  // como mucho un par de viales combinados), recomputarlo en cada render
  // es más simple y más seguro que mantener un array de deps correcto a
  // mano (vialesI131PorId/extraccionesI131PorId/extraccionVinculada).
  const extraccionVinculadaSeleccionada = extraccionVinculada ? extraccionesI131PorId.get(extraccionVinculada) : null;
  const extraccionVinculadaEsDeHijo = extraccionVinculadaSeleccionada ? extraccionTieneOrigenDeHijo(extraccionVinculadaSeleccionada) : false;

  // Cambio de diseño (12/12, aprobado por Pablo) -- generaliza lo que el
  // Paso 2 tenía SOLO para los 3 diagnósticos restringidos a hijo, a los 6
  // tipos con requiereExtraccionEfectivo. horaAdministracion ya NO se tipea
  // acá (se sacó el campo del acta) -- se LEE de la extracción vinculada
  // (VialDetalle.jsx la pide al extraer). Puede faltar en una extracción
  // vieja (anterior a este cambio, incluida la ya probada en staging) --
  // en ese caso oficialExtraccion queda null y el aviso/autocompletado
  // simplemente no aplican, sin bloquear nada (falla abierto, mismo
  // criterio que extraccionTieneOrigenDeHijo/estaDecaidaExtraccion).
  // Sin useMemo a propósito -- mismo criterio que extraccionVinculadaEsDeHijo.
  const horaAdministracionExtraccion = extraccionVinculadaSeleccionada?.horaAdministracion
    ? aFecha(extraccionVinculadaSeleccionada.horaAdministracion)
    : null;
  const oficialExtraccion = (extraccionVinculadaSeleccionada && horaAdministracionExtraccion)
    ? actividadOficialExtraccion({
        actividadExtraccion: extraccionVinculadaSeleccionada.actividadMedida ?? extraccionVinculadaSeleccionada.actividadCalculada ?? 0,
        fechaExtraccion: extraccionVinculadaSeleccionada.fecha, horaAdministracion: horaAdministracionExtraccion,
      })
    : null;
  const UMBRAL_AVISO_ACTIVIDAD_EXTRACCION_PORC = 15;
  // actividadAdministrada se tipea en la unidad del tipo (mCi para
  // ablativa/dosis/dosis_barrido, µCi para captación/centellograma/capt_
  // centellograma, ver unidadActividadDelTipo más arriba) -- conversión a
  // mCi (microCiAMCi, unidadesI131.js, ya redondea artefactos de punto
  // flotante) antes de comparar contra oficialExtraccion (siempre en mCi).
  const actividadAdministradaEnMCi = actividadAdministrada
    ? (unidadActividadDelTipo ? (parseFloat(actividadAdministrada) || 0) : microCiAMCi(parseFloat(actividadAdministrada) || 0))
    : null;
  const difActividadExtraccionPorcentaje = (oficialExtraccion?.actividadOficial != null && oficialExtraccion.actividadOficial > 0 && actividadAdministradaEnMCi != null)
    ? Math.abs(actividadAdministradaEnMCi - oficialExtraccion.actividadOficial) / oficialExtraccion.actividadOficial * 100
    : null;
  const avisoDifActividadExtraccion = difActividadExtraccionPorcentaje != null && difActividadExtraccionPorcentaje > UMBRAL_AVISO_ACTIVIDAD_EXTRACCION_PORC;

  // Al tildar "cápsula sellada": respalda la extracción vinculada antes de
  // borrarla. Al destildar: la restaura SOLO si sigue disponible (nadie la
  // vinculó a otra dosis mientras tanto) -- si no, el campo queda vacío.
  function toggleSinExtraccionVial(checked) {
    if (checked) {
      backupExtraccionVinculada.current = extraccionVinculada;
      setSinExtraccionVial(true);
      setExtraccionVinculada("");
      setCapsulaElegida(""); // XOR de 3 -- tildar la excepción vieja descarta la cápsula de stock elegida
    } else {
      setSinExtraccionVial(false);
      const backup = backupExtraccionVinculada.current;
      backupExtraccionVinculada.current = null;
      if (backup && extraccionesDisponibles.some((e) => e.id === backup)) setExtraccionVinculada(backup);
    }
  }

  function guardar() {
    const fichaNormalizada = normalizarFicha(fichaNro);
    if (!fichaNormalizada || !nombre.trim() || !dni.trim() || fichaEstado?.tipo !== "ok") return;
    // Mensaje de error de los 4 flujos OPTIMISTAS (fire-and-forget, ver más
    // abajo) de este guardar() -- el formulario ya se cerró para cuando el
    // .catch corre, así que sin ficha/nombre el error queda sin decir CUÁL
    // registro falló. fichaNormalizada/nombre quedan capturados por
    // clausura en el momento del click, no se pisan por limpiarForm() de
    // después (ver bug real reportado por Pablo en staging, 19/11).
    function mensajeErrorGuardado(e, fallback) {
      return `NO SE GUARDÓ — ficha ${fichaNormalizada}, ${normalizarNombrePaciente(nombre)}. Volvé a cargarla. (${e.message || fallback})`;
    }
    // reemplazaA (Paso T): sólo se manda si la ficha de ESTE guardado sigue
    // siendo la misma que la de la acta anulada que lo originó -- si el
    // técnico cambió el N° de Ficha en el formulario ya reabierto (error de
    // tipeo, o decidió cargar un paciente distinto en vez de corregir),
    // reemplazaA queda sin mandarse: ya no es una corrección de ESA acta.
    const reemplazaAValido = reemplazaA && reemplazaA.ficha === fichaNormalizada ? reemplazaA.id : null;
    // Sitio de inyección: validado ACÁ (no sólo en el disabled del botón,
    // ver más abajo) -- mismo criterio que el resto de los campos
    // obligatorios de este guardar(). "NR" sólo es válido si permiteSitioNR
    // sigue activo en este mismo render (defensa real, no sólo visual: el
    // valor del select no alcanza por sí solo como barrera).
    if (mostrarSitioInyeccion) {
      if (!sitioInyeccion) return;
      if (sitioInyeccion === "OTRO" && !sitioInyeccionOtro.trim()) return;
      // Caso real que puede dejar esto desalineado sin pasar por la UI del
      // select: escanear una pulsera (QRScanner, ver handleQRResult) MIENTRAS
      // se está corrigiendo una acta vieja con "No registrado" ya elegido --
      // ese escaneo resetea permiteSitioNR a false pero no toca sitioInyeccion,
      // dejando "NR" seleccionado sin permiso. Con error visible (a
      // diferencia del resto de los `return` silenciosos de más arriba, que
      // el botón deshabilitado ya vuelve inalcanzables) porque ACÁ sí puede
      // pasar de verdad -- y se limpia la selección para que quede claro qué
      // hay que volver a elegir.
      if (sitioInyeccion === "NR" && !permiteSitioNR) {
        setSitioInyeccion("");
        onToast("El sitio de inyección se reinició (NR dejó de ser válido) -- volvé a elegirlo.", "error");
        return;
      }
    }
    const sitioInyeccionPayload = mostrarSitioInyeccion
      ? { sitioInyeccion, ...(sitioInyeccion === "OTRO" ? { sitioInyeccionOtro: sitioInyeccionOtro.trim() } : {}) }
      : {};
    if (esI131) {
      const base = {
        sedeId, sedeNombre: catalogo.sedes[sedeId]?.nombre,
        // fichaIntentoNro: sólo hace falta para las 4 categorías que son
        // alta simple (dosis/diagnostico/barrido -- ver crearActaConFicha
        // en actas.js); para "mibg" administrarMibgTransaction lo vuelve a
        // resolver DENTRO de su transacción y pisa este valor, así que
        // mandarlo acá también no hace daño.
        pacienteFicha: fichaNormalizada, fichaIntentoNro: fichaEstado?.intento, pacienteNombre: normalizarNombrePaciente(nombre), pacienteDni: dni.trim(),
        // peso/talla: NUNCA se mandan para I-131 (decisión de Pablo -- las
        // técnicas de esa sección no toman esos datos), aunque hayan quedado
        // cargados en el estado (p. ej. de un escaneo de pulsera anterior en
        // la misma sesión del form) -- sólo afecta a registros nuevos, las
        // actas viejas que ya los tengan cargados quedan como están.
        // Sólo se manda si el usuario completó el campo (caso de carga
        // tardía detectada, ver fechaFichaSiguiente) -- NUNCA reemplaza
        // `fecha` (el timestamp automático real de guardado, inmodificable).
        ...(fechaRealAtencion ? { fechaRealAtencion: new Date(fechaRealAtencion) } : {}),
        // reemplazaA (Paso T, 19/11): sólo presente cuando esta carga viene
        // de confirmarAnulacion con "error de carga" -- alcanza acá también
        // a MIBG (administrarMibgTransaction spreadea `base`, más abajo).
        ...(reemplazaAValido ? { reemplazaA: reemplazaAValido } : {}),
        usuarioNombre: usuario.nombre, usuarioEmail: usuario.email, observacion: obs.trim(),
      };
      if (tipoI131Actual.requierePermiso && !puedeCargarDosisI131) return;
      // Commit 3 "Barrido corporal / SPECT-CT" (10/12, aprobado por Pablo) --
      // selector obligatorio, SOLO para dosis_barrido. Mismo freno que el
      // disabled de Guardar más abajo, acá también por si guardar() se
      // llegara a invocar de otra forma en el futuro.
      if (tipoI131Actual.id === "dosis_barrido" && !subtipoBarrido) return;
      // XOR de 3 (Etapa B3, 29/11) -- extracción real / "cápsula sellada"
      // (legado) / cápsula de stock, exactamente UNA, nunca ninguna ni 2+.
      // Mismo freno que el disabled de Guardar más abajo, acá también por
      // si guardar() se llegara a invocar de otra forma en el futuro.
      const vinculosElegidos = [!!extraccionVinculada, !!sinExtraccionVial, !!capsulaElegida].filter(Boolean).length;
      // Decisión 10 (Commit 2b, Paso 2): captación/centellograma/capt_
      // centellograma con la bandera prendida tienen su PROPIO freno --
      // vínculo único y obligatorio a una extracción de vial hijo, sin
      // XOR de 3 (sin sinExtraccionVial, sin cápsula para estos 3). Los
      // demás con requiereExtraccion (ablativa/dosis/dosis_barrido)
      // siguen con el XOR de siempre, sin tocar.
      if (esDiagnosticoRestringidoHijo) {
        if (!extraccionVinculada) return;
      } else if (tipoI131Actual.requiereExtraccion && vinculosElegidos !== 1) {
        return;
      }
      // Cápsula elegida: D11/fecha futura ya bloqueados en pantalla, pero
      // se revalidan acá también antes de llamar al servicio (nunca
      // confiar sólo en el cliente, mismo criterio que D9/D2/D11 ya
      // establecido) -- y el intento (1..5) se resuelve con los datos YA
      // cargados, sin ninguna lectura nueva (mismo criterio offline-safe).
      const intentoCapsula = capsulaSeleccionada ? siguienteIntentoCapsula(capsulaSeleccionada.id, extraccionesI131, anulaciones) : null;
      if (capsulaSeleccionada && (bloqueoCapsula || intentoCapsula == null)) return;
      const vinculoExtraccion = esDiagnosticoRestringidoHijo
        ? { extraccionId: extraccionVinculada }
        : (tipoI131Actual.requiereExtraccion && !capsulaSeleccionada
            ? (sinExtraccionVial ? { sinExtraccionVial: true } : { extraccionId: extraccionVinculada })
            : {});
      // Copia propia en el acta (cambio de diseño 12/12, aprobado por
      // Pablo, punto 4) -- horaAdministracion y actividadCalculadaExtraccion
      // (la decaída, ANTES de que la técnica confirme/edite actividadAdministrada)
      // quedan congeladas en el acta al crearse, mismo criterio que
      // crearDosisConUsoCapsula ya usa (actividadCalculada vs. actividadMedida
      // en el doc de uso) -- el acta queda auditable sin depender de que la
      // extracción no cambie después. Sólo cuando el vínculo es una
      // EXTRACCIÓN real (nunca con cápsula/sinExtraccionVial) y la
      // extracción tiene horaAdministracion propia (puede faltar en una
      // vieja, anterior a este cambio -- ahí no hay nada que copiar).
      const copiaExtraccion = (extraccionVinculada && horaAdministracionExtraccion)
        ? { horaAdministracion: horaAdministracionExtraccion, ...(oficialExtraccion?.actividadOficial != null ? { actividadCalculadaExtraccion: oficialExtraccion.actividadOficial } : {}) }
        : {};
      if (tipoI131Actual.categoria === "dosis") {
        if (!actividadAdministrada || (!capsulaSeleccionada && !lote.trim())) return;
        const datosDosis = {
          ...base, ...vinculoExtraccion, ...copiaExtraccion, actividadAdministrada: parseFloat(actividadAdministrada) || 0, unidadActividad: "mCi",
          lote: capsulaSeleccionada ? capsulaSeleccionada.lote : lote.trim(), indicacion: indicacion.trim(),
        };
        const promesa = capsulaSeleccionada
          ? crearDosisConUsoCapsula({
              tipoDosis: `i131_${tipoI131Actual.id}`, datosDosis,
              capsula: { id: capsulaSeleccionada.id, actividadCalibrada: capsulaSeleccionada.actividadCalibrada, fechaCalibracion: capsulaSeleccionada.fechaCalibracion },
              intentoNro: intentoCapsula, fechaParaOficial: fechaParaOficialCapsula,
            })
          : tipoI131Actual.fn(datosDosis);
        promesa
          .then(() => { ultimaFichaGuardadaRef.current = { sedeId, numero: parseInt(fichaNormalizada, 10) }; })
          .catch((e) => onToast(mensajeErrorGuardado(e, "No se pudo guardar el registro"), "error", 12000));
        onToast(`${tipoI131Actual.label} registrada — consultala en la pestaña Gestión I-131`);
      } else if (tipoI131Actual.categoria === "diagnostico") {
        if (!actividadAdministrada) return;
        const datosDosis = {
          ...base, ...vinculoExtraccion, ...copiaExtraccion, actividadAdministrada: parseFloat(actividadAdministrada) || 0,
          // unidadMci (sólo Dosis de barrido corporal): mCi, no µCi -- ver
          // nota en TIPOS_I131.
          unidadActividad: tipoI131Actual.unidadMci ? "mCi" : "uCi",
          // sinVinculoDosis (Dosis de barrido corporal): nunca manda
          // dosisActaId, aunque haya quedado un valor de dosisVinculada
          // cargado de un tipo diagnóstico anterior en la misma sesión del
          // form -- no tiene sentido vincular una dosis a este tipo.
          dosisActaId: tipoI131Actual.sinVinculoDosis ? null : (dosisVinculada || null),
          // subtipoBarrido (Commit 3, 10/12) -- SOLO para dosis_barrido,
          // spread condicional (nunca un campo undefined explícito en
          // Firestore, mismo criterio que pacienteFicha/sedeNombre en todo
          // este archivo). Obligatorio para este tipo (ver el return de
          // arriba y el disabled de Guardar) -- nunca llega acá vacío.
          ...(tipoI131Actual.id === "dosis_barrido" ? { subtipoBarrido } : {}),
        };
        // Bug real (Pablo, 15/12): tipoI131Actual.id de "Captación y
        // Centellograma" es "capt_centellograma" (abreviado, histórico) --
        // tiposActa()/esTipoDiagnosticoI131() en firestore.rules sólo
        // reconocen el string COMPLETO "i131_captacion_centellograma"
        // (igual que addActaI131CaptacionCentellograma en actas.js, el
        // camino SIN vial hijo, que lo tiene hardcodeado bien). Con
        // esDiagnosticoRestringidoHijo esta línea armaba el tipo CRUDO
        // desde tipoI131Actual.id -- "i131_capt_centellograma" nunca
        // coincide con ningún tipo válido, así que el guardado se
        // rechazaba SIEMPRE (cualquier rol) apenas había vínculo a vial
        // hijo. Se traduce acá, sin tocar el id corto en TIPOS_I131 (lo
        // usan 12 lugares más, todos funcionando bien hoy).
        const tipoActaI131DiagnosticoHijo = tipoI131Actual.id === "capt_centellograma" ? "captacion_centellograma" : tipoI131Actual.id;
        const promesa = esDiagnosticoRestringidoHijo
          ? crearActaI131DiagnosticoConExtraccion({ tipo: `i131_${tipoActaI131DiagnosticoHijo}`, datosDosis, extraccionId: extraccionVinculada })
          : capsulaSeleccionada
            ? crearDosisConUsoCapsula({
                tipoDosis: `i131_${tipoI131Actual.id}`, datosDosis,
                capsula: { id: capsulaSeleccionada.id, actividadCalibrada: capsulaSeleccionada.actividadCalibrada, fechaCalibracion: capsulaSeleccionada.fechaCalibracion },
                intentoNro: intentoCapsula, fechaParaOficial: fechaParaOficialCapsula,
              })
            : tipoI131Actual.fn(datosDosis);
        promesa
          .then(() => { ultimaFichaGuardadaRef.current = { sedeId, numero: parseInt(fichaNormalizada, 10) }; })
          .catch((e) => onToast(mensajeErrorGuardado(e, "No se pudo guardar el registro"), "error", 12000));
        // Commit 3 -- el toast dice el SUBTIPO elegido para dosis_barrido
        // (pedido explícito de Pablo), no el label genérico de la pestaña
        // ("Dosis para barrido corporal", que es sólo el nombre del <option>
        // de "Tipo de registro" -- ver TIPOS_I131 y SUBTIPO_BARRIDO_LABEL).
        onToast(`${tipoI131Actual.id === "dosis_barrido" ? SUBTIPO_BARRIDO_LABEL[subtipoBarrido].label : tipoI131Actual.label} registrado — consultalo en la pestaña Gestión I-131`);
      } else if (tipoI131Actual.categoria === "mibg") {
        // A diferencia del resto (fire-and-forget, offline-safe), esto es
        // una transacción real -- puede fallar de verdad si otra técnica
        // usó el mismo lote un instante antes. El toast de éxito espera a
        // que la transacción confirme, en vez de mostrarse optimista.
        // actividadCalibrada/volumen se denormalizan del lote como dato de
        // REFERENCIA (lo que llegó); actividadAdministrada es lo que el
        // técnico tipeó como realmente inyectado -- casi nunca coinciden
        // por decaimiento entre la llegada y la administración. Ya no se
        // copia uno como si fuera el otro.
        if (mibg.cargando || !mibgLoteSeleccionado || !actividadAdministrada) return;
        const loteElegido = mibgCandidatos.find((l) => l.id === mibgLoteSeleccionado);
        if (!loteElegido) return;
        // A diferencia del resto de esI131 (dosis/diagnostico/barrido, más
        // abajo en la línea compartida), esto SÍ espera la transacción real
        // antes de cerrar el formulario -- bug real encontrado por Pablo:
        // limpiarForm()/setMostrarForm(false) corrían sin esperar la
        // promesa, así que si el lote ya estaba usado (otra técnica se
        // adelantó), el formulario se cerraba igual y el toast de error
        // aparecía sobre una pantalla vacía -- el técnico tenía que volver a
        // tipear todo para reintentar. Ahora, si falla, el formulario queda
        // abierto con los datos cargados.
        // Ver comentario de transaccionEnCursoRef más arriba -- corta un
        // doble clic/tap ANTES de disparar una segunda transacción real.
        if (transaccionEnCursoRef.current) return;
        transaccionEnCursoRef.current = true;
        setGuardandoTransaccionReal(true);
        administrarMibgTransaction(mibgLoteSeleccionado, {
          ...base, numeroLote: loteElegido.numeroLote, actividadCalibrada: loteElegido.actividadCalibrada, volumen: loteElegido.volumen,
          actividadAdministrada: parseFloat(actividadAdministrada) || 0,
          ...sitioInyeccionPayload,
        })
          .then(() => {
            ultimaFichaGuardadaRef.current = { sedeId, numero: parseInt(fichaNormalizada, 10) };
            onToast("MIBG registrado — consultalo en la pestaña Gestión I-131");
            limpiarForm(); setMostrarForm(false);
            // El lote recién usado sigue teniendo el mismo id -- la clave
            // estable del hook no cambia sola, hace falta refrescar() para
            // que deje de aparecer "disponible" si se vuelve a abrir el form.
            mibg.refrescar();
          })
          .catch((e) => {
            onToast(e.message || "No se pudo registrar la administración de MIBG", "error");
            // Si falló PORQUE el lote ya estaba usado (otra técnica se
            // adelantó un instante antes), el picker no tiene que seguir
            // ofreciéndolo -- mismo refrescar() que tras un éxito, acá
            // también hace falta forzar el recálculo (la clave no cambió
            // sola: el lote sigue teniendo el mismo id).
            mibg.refrescar();
          })
          .finally(() => { transaccionEnCursoRef.current = false; setGuardandoTransaccionReal(false); });
        return;
      } else {
        tipoI131Actual.fn(base)
          .then(() => { ultimaFichaGuardadaRef.current = { sedeId, numero: parseInt(fichaNormalizada, 10) }; })
          .catch((e) => onToast(mensajeErrorGuardado(e, "No se pudo guardar el barrido"), "error", 12000));
        onToast("Barrido corporal registrado — consultalo en la pestaña Gestión I-131");
      }
      limpiarForm(); setMostrarForm(false);
      return;
    }
    if (esLutecio) {
      // Libro 4: mismo rigor que MIBG -- el lote se elige de un picker
      // vinculado (ya no texto libre). mciAdministrados es lo que el
      // técnico tipeó como realmente inyectado; actividadCalibrada se
      // denormaliza del lote sólo como dato de REFERENCIA (lo que llegó) --
      // casi nunca coinciden por decaimiento, ya no se copia uno como si
      // fuera el otro. Transacción real por el mismo motivo que MIBG: puede
      // fallar de verdad si otra técnica usó el mismo lote un instante antes.
      if (lutecio.cargando || !lutecioLoteSeleccionado || !medicoResponsable.trim() || !actividadAdministrada) return;
      const loteElegido = lutecioCandidatos.find((l) => l.id === lutecioLoteSeleccionado);
      if (!loteElegido) return;
      // Mismo motivo que MIBG (ver comentario equivalente más arriba): si la
      // transacción falla (lote ya usado por otra técnica un instante
      // antes), el formulario queda abierto con los datos cargados en vez
      // de cerrarse igual sobre un toast de error.
      // Ver comentario de transaccionEnCursoRef más arriba -- corta un doble
      // clic/tap ANTES de disparar una segunda transacción real.
      if (transaccionEnCursoRef.current) return;
      transaccionEnCursoRef.current = true;
      setGuardandoTransaccionReal(true);
      administrarLutecioTransaction(lutecioLoteSeleccionado, {
        sedeId, sedeNombre: catalogo.sedes[sedeId]?.nombre,
        pacienteFicha: fichaNormalizada, pacienteNombre: normalizarNombrePaciente(nombre), pacienteDni: dni.trim(),
        peso: parseFloat(peso) || 0, talla: parseFloat(talla) || 0,
        mciAdministrados: parseFloat(actividadAdministrada) || 0, actividadCalibrada: loteElegido.actividadCalibrada,
        isotopoId, lote: loteElegido.numeroLote,
        medicoResponsable: medicoResponsable.trim(),
        ...(reemplazaAValido ? { reemplazaA: reemplazaAValido } : {}),
        usuarioNombre: usuario.nombre, usuarioEmail: usuario.email, observacion: obs.trim(),
        ...sitioInyeccionPayload,
      })
        .then(() => {
          ultimaFichaGuardadaRef.current = { sedeId, numero: parseInt(fichaNormalizada, 10) };
          onToast("Lutecio-177 registrado — consultalo en Libro 4");
          limpiarForm(); setMostrarForm(false);
          lutecio.refrescar();
        })
        .catch((e) => {
          onToast(e.message || "No se pudo registrar la administración de Lutecio-177", "error");
          // Ver comentario equivalente en el .catch de MIBG más arriba.
          lutecio.refrescar();
        })
        .finally(() => { transaccionEnCursoRef.current = false; setGuardandoTransaccionReal(false); });
      return;
    }
    if (!mci || !estudio) return;
    if (estudio === "Otro" && !estudioOtro.trim()) return;
    if (!sinRadiofarmaco && (!lote.trim() || !farmId)) return;
    // Mismo freno que el botón (disabled más abajo) -- acá también, por si
    // guardar() se llegara a invocar de otra forma en el futuro.
    if (!sinRadiofarmaco && loteSinMarcacion && !confirmoSinMarcacion) return;
    const farm = catalogo.farms.find((f) => f.id === farmId);
    addActaPaciente({
      sedeId, sedeNombre: catalogo.sedes[sedeId]?.nombre,
      pacienteFicha: fichaNormalizada, fichaIntentoNro: fichaEstado?.intento,
      pacienteNombre: normalizarNombrePaciente(nombre), pacienteDni: dni.trim(),
      peso: parseFloat(peso) || 0, talla: parseFloat(talla) || 0,
      estudio: estudio === "Otro" ? estudioOtro.trim() : estudio, mciAdministrados: parseFloat(mci) || 0,
      isotopoId,
      // sinRadiofarmaco: se omiten farmId/farmNombre/lote por completo (no
      // vacíos) y va el flag explícito -- lo exigen así las reglas, para que
      // un acta sin radiofármaco nunca pueda pasar por un olvido.
      ...(sinRadiofarmaco
        ? { sinRadiofarmaco: true }
        : { lote: lote.trim(), farmId, farmNombre: farm?.nombre || "" }),
      // Antes se perdía silenciosamente para este caso (el más común) --
      // sólo se mandaba en el `base` de la rama esI131, ver arriba.
      ...(fechaRealAtencion ? { fechaRealAtencion: new Date(fechaRealAtencion) } : {}),
      ...(reemplazaAValido ? { reemplazaA: reemplazaAValido } : {}),
      usuarioNombre: usuario.nombre, usuarioEmail: usuario.email, observacion: obs.trim(),
      ...sitioInyeccionPayload,
    })
      .then(() => { ultimaFichaGuardadaRef.current = { sedeId, numero: parseInt(fichaNormalizada, 10) }; })
      .catch((e) => onToast(mensajeErrorGuardado(e, "No se pudo guardar el registro"), "error", 12000));
    onToast("Registro guardado"); limpiarForm(); setMostrarForm(false);
  }

  // Filtro client-side sobre lo que ya está en memoria (dentro de la fecha o
  // rango elegido) -- no dispara ninguna consulta nueva a Firestore. Como
  // "actas" también alimenta el CSV, buscar acá filtra lo que se exporta,
  // igual que ya pasa con el filtro de fecha. El filtro de sede acá es sólo
  // defensivo (la query ya viene acotada a sedeEfectiva server-side).
  const busqNorm = busq.trim().toLowerCase();
  const actas = useMemo(
    () => actasTodas.filter((a) =>
      (!filtroFecha || fmtFechaISO(a.fecha) === filtroFecha) &&
      (!sedeEfectiva || a.sedeId === sedeEfectiva) &&
      (!busqNorm || a.pacienteNombre?.toLowerCase().includes(busqNorm) || a.pacienteDni?.toLowerCase().includes(busqNorm))
    ),
    [actasTodas, filtroFecha, sedeEfectiva, busqNorm]
  );

  // Orden de LISTADO (no de datos): por N° de Ficha DESCENDENTE (la más
  // alta arriba, para ver el último paciente cargado sin scrollear) dentro
  // de cada sede -- ver compararPorSedeYFichaDescendente. El PDF de
  // impresión mensual sigue por fecha real, sin tocar (nunca usó este
  // comparador, ver GenerarActasImpresion.jsx).
  // Deriva de "actas" (que sigue ordenado por fecha desc, tal cual viene de
  // Firestore) SIN tocarla -- "actas" sigue alimentando el CSV tal cual
  // (descargarCSV más abajo), que tiene que reflejar la fecha real de
  // guardado, no este orden visual.
  const actasOrdenadas = useMemo(() => [...actas].sort(compararPorSedeYFichaDescendente), [actas]);

  // Sólo se agrupa por fecha en "Ver todos" -- con un día ya filtrado, todos
  // los registros mostrados comparten fecha y un separador no aportaría nada.
  // agruparPorFecha necesita el array en orden de fecha (detecta grupos por
  // adyacencia) -- por eso agrupa sobre "actas", NUNCA sobre
  // actasOrdenadas -- y el orden por ficha se aplica DESPUÉS, sólo dentro de
  // cada grupo ya armado, sin tocar qué fechas quedan agrupadas juntas.
  const grupos = useMemo(() => {
    if (filtroFecha) return null;
    return agruparPorFecha(actas, (a) => fmtFechaISO(a.fecha))
      .map((g) => ({ ...g, items: [...g.items].sort(compararPorSedeYFichaDescendente) }));
  }, [actas, filtroFecha]);

  // lotesEnStock es STOCK ACTUAL (de HOY, ahora mismo) -- por eso "Ver todo
  // el stock" se oculta por completo en modo fecha real (mostrarFechaReal,
  // ver JSX): ofrecerlo ahí mostraría lotes que no necesariamente existían
  // el día real del estudio, reabriendo el mismo problema que este modo
  // viene a cerrar. El useEffect de arriba ya lo apaga a la fuerza si
  // estaba prendido al entrar en el modo.
  const lotesEnStock = (catalogo.stock[sedeId]?.[farmId] || []).filter((l) => l.cantidad > 0);
  const lotesMarcadosHoy = useMemo(() => dedupeLotesPorFarm(marcadosHoyRaw, farmId, lotesEnStock), [marcadosHoyRaw, farmId, lotesEnStock]);
  const lotesMarcadosFecha = useMemo(() => dedupeLotesPorFarm(marcadosFechaRaw, farmId, lotesEnStock), [marcadosFechaRaw, farmId, lotesEnStock]);
  // En modo fecha real, la lista relevante es la de esa fecha, no la de
  // hoy -- lotesDisp sólo cede el paso a lotesEnStock si "Ver todo el
  // stock" está prendido, cosa que ya no puede pasar en modo fecha real.
  const lotesRelevantes = mostrarFechaReal ? lotesMarcadosFecha : lotesMarcadosHoy;
  const lotesDisp = verTodoElStock ? lotesEnStock : lotesRelevantes;
  // Sin ningún lote marcado para la fecha real elegida (también se
  // olvidaron de cargar Libro 1 ese día): el selector se reemplaza por un
  // campo de texto libre en el JSX (mismo criterio que "Otro" en Estudio)
  // -- no bloquea Guardar, no pide ninguna confirmación extra.
  const sinMarcacionParaFecha = mostrarFechaReal && !verTodoElStock && !!farmId && lotesMarcadosFecha.length === 0;
  // Riesgo real (mismo patrón que TabMarcacion.jsx): con "Ver todos los
  // lotes en stock" activo, el lote elegido puede no estar entre los
  // marcados (hoy, o la fecha real si aplica) en Libro 1 -- hueco de
  // trazabilidad un paso más adelante en la cadena (Egreso → Marcación →
  // Administración). Sólo puede dispararse fuera de modo fecha real (ver
  // arriba), pero compara contra lotesRelevantes por si el modo cambia.
  const loteSinMarcacion = verTodoElStock && !!lote && !lotesRelevantes.some((l) => l.lote === lote);

  // Al tildar "Ver todos los lotes en stock": respalda el lote antes de
  // borrarlo. Al destildar: lo restaura SOLO si sigue figurando como
  // marcado (lotesRelevantes, que vuelve a ser la lista activa apenas se
  // destilda) -- si no, el campo queda vacío en vez de reaparecer con un
  // dato que ya no corresponde.
  function toggleVerTodoElStock(checked) {
    if (checked) {
      backupLoteVerTodoElStock.current = lote;
      setVerTodoElStock(true);
      setLote(""); setConfirmoSinMarcacion(false);
    } else {
      setVerTodoElStock(false);
      const backup = backupLoteVerTodoElStock.current;
      backupLoteVerTodoElStock.current = null;
      if (backup && lotesRelevantes.some((l) => l.lote === backup)) setLote(backup);
    }
  }

  // Al tildar "No requiere marcación de radiofármaco": respalda
  // farmId/lote antes de borrarlos. Al destildar: los restaura SOLO si
  // siguen siendo válidos en ESE momento -- el radiofármaco sigue
  // existiendo en la sede, y el lote sigue figurando como marcado para ese
  // radiofármaco (recalculado a mano acá porque lotesEnStock/lotesRelevantes
  // todavía reflejan el farmId actual, que en este punto sigue vacío).
  function toggleSinRadiofarmaco(checked) {
    if (checked) {
      backupSinRadiofarmaco.current = { farmId, lote };
      setSinRadiofarmaco(true);
      setFarmId(""); setLote(""); setVerTodoElStock(false); setConfirmoSinMarcacion(false);
    } else {
      setSinRadiofarmaco(false);
      const backup = backupSinRadiofarmaco.current;
      backupSinRadiofarmaco.current = null;
      if (backup?.farmId && farmsDeSede(catalogo, sedeId).some((f) => f.id === backup.farmId)) {
        setFarmId(backup.farmId);
        if (backup.lote) {
          const lotesEnStockBackup = (catalogo.stock[sedeId]?.[backup.farmId] || []).filter((l) => l.cantidad > 0);
          const marcadosRawBackup = mostrarFechaReal ? marcadosFechaRaw : marcadosHoyRaw;
          const lotesRelevantesBackup = dedupeLotesPorFarm(marcadosRawBackup, backup.farmId, lotesEnStockBackup);
          if (lotesRelevantesBackup.some((l) => l.lote === backup.lote)) setLote(backup.lote);
        }
      }
    }
  }

  // "tc99m" (o ausente, actas viejas anteriores a este cambio) no se marca
  // con nada -- es el caso de siempre. Sólo Lutecio-177 se distingue en el
  // listado/CSV.
  function nombreIsotopo(a) {
    if (!a.isotopoId || a.isotopoId === "tc99m") return null;
    return catalogo.radioisotopos?.find((i) => i.id === a.isotopoId)?.nombre || a.isotopoId;
  }

  // Badge de tipo de registro -- mismo criterio que TIPO_INFO en Historial
  // (helpers/formato no lo exporta, es chico y sólo se usa acá). null = sin
  // badge (Tc-99m, caso habitual, no aporta nada verlo marcado en cada fila).
  function tipoInfo(a) {
    const info = tipoLabelInfo(a);
    if (info) return info;
    const iso = nombreIsotopo(a);
    return iso ? { label: iso, color: "purple" } : null;
  }

  // Detalle: cada tipo usa esta columna/línea para algo distinto (radiofármaco
  // real para Tc-99m, sólo lote para Lutecio/Dosis-Ablativa I-131, vínculo a
  // la dosis para los 3 diagnósticos) -- se centraliza acá para no repetir la
  // misma cadena de condiciones en la fila y en la tarjeta. i131_barrido (el
  // tipo viejo, sin requiereExtraccion) no lleva vínculo y queda en "—";
  // i131_dosis_barrido SÍ lo resuelve dinámicamente (Commit 1, punto 5,
  // 10/12) -- ver el branch de abajo, no los confundas, son 2 tipos
  // distintos que antes compartían la misma rama por error.
  // sitio: sólo para los 2 tipos que realmente llevan el campo (tipo
  // "paciente" -- Tc-99m/Lutecio-177 -- o "i131_mibg"); null para los 6
  // subtipos de I-131 oral, que nunca lo tuvieron ni lo van a tener.
  function detalleRegistro(a) {
    const sitio = (a.tipo === "paciente" || a.tipo === "i131_mibg") ? etiquetaSitioInyeccionDeActa(a) : null;
    if (a.tipo === "i131_ablativa" || a.tipo === "i131_dosis") return { principal: `Lote: ${a.lote || "—"}`, sub: a.indicacion || null, sitio };
    if (a.tipo === "i131_captacion" || a.tipo === "i131_centellograma" || a.tipo === "i131_captacion_centellograma") {
      return { principal: a.dosisActaId ? "Vinculado a dosis" : "—", sub: null, sitio };
    }
    // i131_barrido (tipo viejo, categoria "barrido", SIN requiereExtraccion
    // -- ver TIPOS_I131) nunca lleva extraccionId, así que sigue en "—" sin
    // cambios. i131_dosis_barrido (Commit 1, punto 5, 10/12) SÍ lo lleva
    // casi siempre (vinculoExtraccion en guardar(), o lo deja
    // crearDosisConUsoCapsula para "Cápsula de stock") -- se resuelve
    // dinámicamente, igual criterio que etiquetaExtraccion() (vialesI131PorId,
    // "?" si el vial no se encuentra). El comentario viejo de este bloque
    // ("Barrido no lleva vínculo... así que siempre queda en '—'") quedó
    // desactualizado para dosis_barrido cuando se le agregó
    // requiereExtraccion -- confirmado leyendo guardar(), no es una
    // limitación real de los datos guardados, sólo faltaba mostrarlo.
    if (a.tipo === "i131_barrido") return { principal: "—", sub: null, sitio };
    if (a.tipo === "i131_dosis_barrido") {
      const extraccion = a.extraccionId ? extraccionesI131PorId.get(a.extraccionId) : null;
      const lote = extraccion ? (extraccion.viales || []).map((p) => vialesI131PorId.get(p.vialId)?.lote || "?").join(", ") : null;
      return { principal: lote ? `Lote: ${lote}` : "—", sub: null, sitio };
    }
    if (a.tipo === "i131_mibg") return { principal: `Lote MIBG: ${a.numeroLote || "—"}`, sub: null, sitio };
    if (a.sinRadiofarmaco) return { principal: TEXTO_SIN_RADIOFARMACO, sub: null, sitio };
    return { principal: a.isotopoId === "lu177" ? null : (a.farmNombre || "—"), sub: a.lote || null, sitio };
  }

  // Misma magnitud física (actividad administrada) para Tc-99m/Lutecio
  // (mciAdministrados, siempre mCi, tipeado a mano) y los 6 tipos de I-131
  // con actividad (actividadAdministrada, mCi para dosis/ablativa/MIBG, µCi
  // para los 3 diagnósticos, todos tipeados a mano) -- se unifica en una
  // sola columna con su unidad real, no un sufijo "mCi" fijo. unidadActividad
  // ausente (actas i131_dosis anteriores a este cambio) se interpreta como
  // mCi, mismo criterio que isotopoId ausente = tc99m. El tercer fallback
  // (actividadCalibrada del lote) es sólo para actas de MIBG previas a que
  // existiera actividadAdministrada como campo separado -- ver corrección de
  // diseño: antes se copiaba la actividad de llegada del lote como si fuera
  // lo administrado, ahora son dos campos distintos. Barrido corporal no
  // administra nada nuevo.
  function dosisRegistro(a) {
    if (a.mciAdministrados != null) return { valor: a.mciAdministrados, unidad: "mCi" };
    if (a.actividadAdministrada != null) return { valor: a.actividadAdministrada, unidad: a.unidadActividad || "mCi" };
    if (a.tipo === "i131_mibg" && a.actividadCalibrada != null) return { valor: a.actividadCalibrada, unidad: "mCi" };
    return null;
  }

  // Panel de detalle del lote vinculado (MIBG/Lutecio-177) -- mismo contenido
  // para desktop (fila extra) y mobile (bloque dentro de la tarjeta). Sólo
  // datos del lote en sí (ver loteVinculadoDe); "Usado en" no aplica acá,
  // ya se sabe -- es justo esta acta.
  function DetalleLote({ lote }) {
    return (
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-1.5 text-xs">
        <div><span className="text-gray-400">Ingreso: </span><span className="text-gray-700">{fmtTs(lote.fecha)}</span></div>
        <div><span className="text-gray-400">N° de lote: </span><span className="text-gray-700 font-mono">{lote.numeroLote}</span></div>
        <div><span className="text-gray-400">Proveedor: </span><span className="text-gray-700">{lote.proveedor}</span></div>
        <div><span className="text-gray-400">Actividad calibrada: </span><span className="text-gray-700">{lote.actividadCalibrada} mCi</span></div>
        <div><span className="text-gray-400">Volumen: </span><span className="text-gray-700">{lote.volumen} mL</span></div>
        <div><span className="text-gray-400">Calibración: </span><span className="text-gray-700">{fmtTs(lote.fechaHoraCalibracion)}</span></div>
        <div><span className="text-gray-400">Vencimiento: </span><span className="text-gray-700">{fmtF(lote.fechaVencimiento)}</span></div>
        <div><span className="text-gray-400">Conformidad: </span><span className={textoConformidad(lote).clase}>{textoConformidad(lote).texto}</span></div>
        <div><span className="text-gray-400">Registrado por: </span><span className="text-gray-700">{lote.usuarioNombre}</span></div>
        {lote.observacion && (
          <div className="col-span-2 sm:col-span-3"><span className="text-gray-400">Observación: </span><span className="text-gray-700 italic">{lote.observacion}</span></div>
        )}
      </div>
    );
  }

  function filaPaciente(a) {
    const anulacion = anulaciones.get(a.id);
    const tipo = tipoInfo(a);
    const { principal, sub, sitio } = detalleRegistro(a);
    const dosis = dosisRegistro(a);
    const lote = loteVinculadoDe(a);
    const expandido = loteExpandidoId === a.id;
    return (
      <Fragment key={a.id}>
        <tr className={`border-b border-gray-50 last:border-0 hover:bg-gray-50/30 ${anulacion ? "opacity-50" : ""}`}>
          <td className="px-3 py-2.5 text-xs text-gray-500 whitespace-nowrap">{fmtTs(a.fecha).split(" ")[1] || ""}</td>
          <td className="px-3 py-2.5">{tipo && <Badge color={tipo.color}>{tipo.label}</Badge>}</td>
          <td className="px-3 py-2.5 text-xs font-mono text-gray-600">{a.pacienteFicha || "—"}</td>
          <td className="px-3 py-2.5 font-semibold text-gray-800 text-xs">
            {lote ? (
              <button onClick={() => setLoteExpandidoId(expandido ? null : a.id)} className="hover:underline hover:text-blue-700 text-left">
                {a.pacienteNombre} {expandido ? "▲" : "▼"}
              </button>
            ) : a.pacienteNombre}
            {/* != null (no la truthiness cruda del número) -- peso/talla=0 es
                un dato real cargado, no "sin dato". `0 && ...` en JS da `0`
                (no `false`), y React SÍ renderiza un 0 suelto como texto --
                bug real encontrado con evidencia de staging: un "0" quedaba
                pegado al nombre del paciente cuando peso Y talla eran 0. */}
            {(a.peso != null || a.talla != null) && <div className="text-xs font-normal text-gray-400">{a.peso != null && `${a.peso}kg`}{a.talla != null && ` · ${a.talla}cm`}</div>}
            {a.medicoResponsable && <div className="text-xs font-normal text-gray-400">Médico: {a.medicoResponsable}</div>}
            {anulacion && <div className="text-xs text-orange-500 font-semibold">ANULADO{etiquetaTipoAnulacion(anulacion.tipoAnulacion) ? ` (${etiquetaTipoAnulacion(anulacion.tipoAnulacion)})` : ""}: {anulacion.motivo}</div>}
          </td>
          <td className="px-3 py-2.5 text-xs font-mono text-gray-500">{a.pacienteDni}</td>
          <td className="px-3 py-2.5 text-xs text-gray-700">{a.estudio || "—"}</td>
          <td className="px-3 py-2.5 text-xs text-gray-700">
            {principal}
            {sub && <div className="text-xs text-gray-400 font-mono mt-0.5">{sub}</div>}
            {sitio && <div className="text-xs text-gray-400 mt-0.5">Sitio: {sitio}</div>}
          </td>
          <td className="px-3 py-2.5">
            {dosis ? (
              <>
                <span className="font-bold text-blue-700 text-sm">{dosis.valor}</span>
                <span className="text-xs text-gray-400 ml-1">{dosis.unidad}</span>
              </>
            ) : <span className="text-xs text-gray-300">—</span>}
          </td>
          <td className="px-3 py-2.5 text-xs text-gray-500">{a.usuarioNombre}</td>
          <td className="px-3 py-2.5 text-right">
            {esAdmin && (a.tipo === "paciente" || a.tipo === "i131_mibg") && !anulacion && (
              <button onClick={() => setMAnular(a)} className="text-xs text-orange-500 hover:text-orange-700 font-semibold px-2 py-1 rounded-lg hover:bg-orange-50 transition min-h-11 md:min-h-0">
                Anular
              </button>
            )}
          </td>
        </tr>
        {expandido && lote && (
          <tr className="bg-gray-50/60 border-b border-gray-50">
            <td colSpan={10} className="px-3 py-3"><DetalleLote lote={lote} /></td>
          </tr>
        )}
      </Fragment>
    );
  }

  function tarjetaPaciente(a) {
    const anulacion = anulaciones.get(a.id);
    const tipo = tipoInfo(a);
    const { principal, sub, sitio } = detalleRegistro(a);
    const dosis = dosisRegistro(a);
    const lote = loteVinculadoDe(a);
    const expandido = loteExpandidoId === a.id;
    return (
      <div key={a.id} className={`p-4 flex flex-col gap-1.5 ${anulacion ? "opacity-50" : ""}`}>
        <div className="flex items-center justify-between gap-2">
          {lote ? (
            <button onClick={() => setLoteExpandidoId(expandido ? null : a.id)} className="font-semibold text-gray-800 text-sm hover:underline hover:text-blue-700 text-left">
              {a.pacienteNombre} {expandido ? "▲" : "▼"}
            </button>
          ) : <span className="font-semibold text-gray-800 text-sm">{a.pacienteNombre}</span>}
          <span className="text-xs text-gray-500 whitespace-nowrap">{fmtTs(a.fecha).split(" ")[1] || ""}</span>
        </div>
        {tipo && <div><Badge color={tipo.color}>{tipo.label}</Badge></div>}
        <div className="text-xs text-gray-500">
          Ficha {a.pacienteFicha || "—"} · DNI {a.pacienteDni}
          {/* != null, mismo motivo que la fila de escritorio -- peso/talla=0
              es un dato real, no puede tratarse como falsy crudo (0 quedaba
              pegado al DNI en la vista mobile, mismo bug real). */}
          {(a.peso != null || a.talla != null) && <> · {a.peso != null ? `${a.peso}kg` : ""}{a.talla != null ? ` ${a.talla}cm` : ""}</>}
        </div>
        {a.estudio && <div className="text-xs text-gray-700">{a.estudio}</div>}
        <div className="text-xs text-gray-700">
          {principal}{sub && ` · ${sub}`}{dosis && <> · <span className="font-bold text-blue-700">{dosis.valor} {dosis.unidad}</span></>}
        </div>
        {sitio && <div className="text-xs text-gray-500">Sitio: {sitio}</div>}
        {a.medicoResponsable && <div className="text-xs text-gray-500">Médico: {a.medicoResponsable}</div>}
        <div className="text-xs text-gray-500">Técnico: {a.usuarioNombre}</div>
        {a.observacion && <div className="text-xs text-gray-400 italic">{a.observacion}</div>}
        {anulacion && <div className="text-xs text-orange-500 font-semibold">ANULADO{etiquetaTipoAnulacion(anulacion.tipoAnulacion) ? ` (${etiquetaTipoAnulacion(anulacion.tipoAnulacion)})` : ""}: {anulacion.motivo}</div>}
        {expandido && lote && (
          <div className="bg-gray-50 rounded-xl p-3 mt-1"><DetalleLote lote={lote} /></div>
        )}
        {esAdmin && (a.tipo === "paciente" || a.tipo === "i131_mibg") && !anulacion && (
          <div className="flex justify-end mt-0.5">
            <button onClick={() => setMAnular(a)} className="text-xs text-orange-500 hover:text-orange-700 font-semibold px-2 py-1 rounded-lg hover:bg-orange-50 transition min-h-11 md:min-h-0">
              Anular
            </button>
          </div>
        )}
      </div>
    );
  }

  function tipoTextoCSV(a) {
    return tipoLabelInfo(a)?.label || nombreIsotopo(a) || "Tc-99m";
  }

  // "Reemplaza" (Paso CSV con anuladas, guard pedido por Pablo): fichaIntentoNro
  // tiene que ser un entero válido para restarle 1 -- si falta o no es
  // numérico (dato corrupto, o reemplazaA puesto a mano por fuera de la UI
  // real, que siempre lo manda junto con un fichaIntentoNro válido), vacío
  // es más seguro que mostrar "intento NaN".
  function textoReemplaza(a) {
    if (!a.reemplazaA) return "";
    const intento = Number(a.fichaIntentoNro);
    if (!Number.isInteger(intento)) return "";
    return `Ficha ${a.pacienteFicha}, intento ${intento - 1}`;
  }

  function filaCSV(a) {
    const d = a.fecha?.toDate ? a.fecha.toDate() : new Date(a.fecha);
    const dosis = dosisRegistro(a);
    const lote = loteVinculadoDe(a);
    // anulaciones (Paso CSV con anuladas, 19/11): el MISMO Map que ya usa la
    // pantalla para pintar "ANULADO" -- viene de listenAnulacionesActas, que
    // trae TODAS las anulaciones de la sede SIN filtro de fecha (ver el
    // useEffect más arriba). Por eso alcanza para el export por rango
    // también (descargarResultadoRango, más abajo, usa este mismo filaCSV):
    // una anulación de un día distinto al del acta (ej. acta del 18, anulada
    // el 19) sigue apareciendo igual, sin ninguna lectura nueva.
    const anulacion = anulaciones.get(a.id);
    return [d.toLocaleDateString("es-AR"), fmtHora(a.fecha),
      a.sedeNombre, tipoTextoCSV(a), a.pacienteFicha || "—", a.pacienteNombre, a.pacienteDni, a.medicoResponsable || "—",
      a.peso ?? "—", a.talla ?? "—", a.estudio || "—", a.sinRadiofarmaco ? TEXTO_SIN_RADIOFARMACO : (a.farmNombre || "—"), a.lote || a.numeroLote || "—",
      dosis?.valor ?? "—", dosis?.unidad ?? "—", a.indicacion || "—", a.dosisActaId || "—", a.usuarioNombre, a.observacion || "—",
      // Lote vinculado (MIBG/Lutecio-177) -- "—" en las filas sin lote (Tc-99m
      // y cualquier otro registro sin este dato), ver loteVinculadoDe.
      lote?.numeroLote ?? "—", lote?.actividadCalibrada ?? "—", lote?.volumen ?? "—",
      lote ? fmtTs(lote.fechaHoraCalibracion) : "—", lote ? fmtF(lote.fechaVencimiento) : "—",
      lote?.proveedor ?? "—", lote ? textoConformidad(lote).texto : "—",
      // Columna nueva (9/11, sitio de inyección) AL FINAL a propósito, no en
      // medio de las columnas ya existentes -- "—" en las actas que nunca
      // llevan el campo (I-131 oral) o son de antes de este cambio, mismo
      // criterio que el resto de las columnas "—".
      etiquetaSitioInyeccionDeActa(a),
      // Estado/Tipo/Motivo (Paso CSV con anuladas): "" (no "—") en Tipo
      // cuando no hay anulación O es una anulación vieja sin tipoAnulacion --
      // a propósito distinto del resto de las columnas, para poder filtrar
      // en Excel por celda vacía sin confundir con un "—" que en otro lado
      // significa "sin dato" (no "sin anular").
      anulacion ? "Anulada" : "Vigente",
      anulacion ? (etiquetaTipoAnulacion(anulacion.tipoAnulacion) || "") : "",
      anulacion ? (anulacion.motivo || "") : "",
      // "Reemplaza": SOLO si el acta misma trae reemplazaA -- derivarlo
      // sólo de fichaIntentoNro (intento N implica intento N-1 anulado)
      // afirmaría un reemplazo falso cuando la ficha se liberó ("estudio no
      // realizado") y se reasignó a OTRO paciente: ese intento 2 también
      // existe, pero no reemplaza nada del paciente de ESTE registro.
      textoReemplaza(a),
      // "Dosis/Actividad (vigente)": mismo valor que "Dosis/Actividad",
      // vacío (nunca 0, nunca "—") en una fila anulada -- para que SUM() de
      // Excel ignore la celda sola, sin que nadie tenga que filtrar por
      // "Estado" a mano.
      anulacion ? "" : (dosis?.valor ?? "—"),
    ];
  }

  function descargarCSV(lista, nombreArchivo) {
    const filas = [
      ["Fecha", "Hora", "Sede", "Tipo de registro", "N° Ficha", "Paciente", "DNI", "Médico responsable", "Peso (kg)", "Talla (cm)", "Estudio", "Radiofármaco", "Lote", "Dosis/Actividad", "Unidad", "Indicación", "Dosis vinculada (id)", "Técnico", "Observación",
       "N° Lote vinculado", "Actividad calibrada (mCi)", "Volumen (mL)", "Fecha/hora calibración", "Vencimiento", "Proveedor", "Conformidad", "Sitio de inyección",
       "Estado", "Tipo de anulación", "Motivo de anulación", "Reemplaza", "Dosis/Actividad (vigente)"],
      ...lista.map(filaCSV),
    ];
    const csv = filas.map((r) => r.map((x) => String(x).replace(/[\t\r\n]/g, " ")).join("\t")).join("\r\n");
    descargarArchivo(csv, nombreArchivo, "text/csv;charset=utf-8");
  }

  // Nombre centralizado (nombreArchivoLibro, helpers/nombreArchivoLibro.js)
  // -- PENDIENTE de confirmación de Pablo, ver diagnóstico del 4/11. Antes
  // era `libro2_pacientes_${filtroFecha || hoy()}.csv`: sin sede, y el
  // `|| hoy()` nunca se usaba en la práctica porque este botón sólo existe
  // con filtroFecha ya puesto (ver el `{filtroFecha ? (...` más abajo).
  // Mismo freno acá dentro que el disabled del botón (más abajo) -- por si
  // exportarCSV se llegara a invocar de otra forma en el futuro. Sin esto,
  // un CSV exportado antes del primer snapshot (o con el listener caído)
  // mostraría TODAS las filas como "Vigente" sin ningún aviso.
  function exportarCSV() {
    if (anulacionesError) { onToast("No se pudo verificar qué actas están anuladas -- no se exportó el CSV. Recargá la página e intentá de nuevo.", "error"); return; }
    if (!anulacionesListas) return;
    descargarCSV(actas, nombreArchivoLibro({ libro: "libro2", extension: "csv", periodo: filtroFecha, sedeShort: catalogo.sedes[sedeEfectiva]?.short }));
    onToast("Libro 2 exportado");
  }

  // Ver nota equivalente en TabMarcacion.jsx: el listener de pantalla está
  // limitado a PAGINA (150), insuficiente para una auditoría de un período
  // largo -- este es un getDocs aparte, sin ese límite, por rango de fechas.
  // Buscar y descargar son dos pasos separados a propósito: ver nota completa
  // en TabMarcacion.jsx#buscarRango.
  // Trae los 9 tipos por separado (misma sede/rango, nueve consultas en
  // paralelo) y los mezcla, igual que el listado en vivo -- una exportación
  // de rango tiene que reflejar la misma secuencia de fichas sin huecos.
  async function buscarRango() {
    if (!rangoDesde || !rangoHasta) return;
    setBuscandoRango(true);
    setErrorRango(null);
    setResultadoRango(null);
    try {
      const opts = { desde: rangoDesde, hasta: rangoHasta, sedeId: sedeEfectiva };
      const tipos = ["paciente", "i131_ablativa", "i131_dosis", "i131_barrido", "i131_dosis_barrido", "i131_mibg", "i131_captacion", "i131_centellograma", "i131_captacion_centellograma"];
      const resultados = await conTimeout(
        Promise.all(tipos.map((t) => actasPorRango(t, opts))),
        TIMEOUT_BUSQUEDA_MS, MSJ_TIMEOUT_BUSQUEDA
      );
      const registros = resultados.flat().sort((a, b) => tsMillis(b.fecha) - tsMillis(a.fecha));
      setResultadoRango(registros);
    } catch (e) {
      setErrorRango(e.message || "No se pudo buscar el rango.");
    } finally {
      setBuscandoRango(false);
    }
  }

  function descargarResultadoRango() {
    if (!resultadoRango?.length) return;
    if (anulacionesError) { onToast("No se pudo verificar qué actas están anuladas -- no se exportó el CSV. Recargá la página e intentá de nuevo.", "error"); return; }
    if (!anulacionesListas) return;
    descargarCSV(resultadoRango, nombreArchivoLibro({ libro: "libro2", extension: "csv", periodo: `${rangoDesde}_a_${rangoHasta}`, sedeShort: catalogo.sedes[sedeEfectiva]?.short }));
    onToast(`Libro 2 exportado: ${resultadoRango.length} registro${resultadoRango.length !== 1 ? "s" : ""}`);
  }

  // Botón atrás de Android (18/12, Commit 4b -- ver useAtrasCierraNivel.js)
  // -- "Nuevo registro de paciente" como nivel propio (no envuelto en el
  // <Modal> compartido). Mismo callback EXACTO que ya usan la X (línea
  // ~2246) y "Cancelar" (línea ~2910) del formulario, mismo flag
  // guardandoTransaccionReal que ya los deshabilita durante el guardado
  // (único para todos los tipos de paciente/isótopo, ver su propio
  // comentario más arriba). ANTES del early-return de abajo (reglas de
  // hooks -- tiene que llamarse en el mismo orden en todos los renders).
  useAtrasCierraNivel(mostrarForm, () => { setMostrarForm(false); limpiarForm(); }, guardandoTransaccionReal);

  // Admin sin sede auditada elegida todavía (nunca entró a Configuración a
  // elegir una) -- sin esto, los useEffect de arriba se saltean armar
  // cualquier query (sedeEfectiva falsy), así que sin este aviso la
  // pantalla quedaría con las listas vacías sin ninguna explicación.
  if (esAdmin && !sedeEfectiva) {
    return (
      <div className="bg-amber-50 border border-amber-100 rounded-xl px-4 py-3 text-sm text-amber-700">
        Elegí qué sede vas a auditar en Configuración antes de ver este libro.
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <CartelFichasFaltantes sedeId={sedeEfectiva} esAdmin={esAdmin} usuario={usuario} anulacionesRaw={anulacionesRaw} onToast={onToast} />
      <div className="flex flex-col md:flex-row gap-3 md:items-center md:justify-between">
        {/* Mobile: fecha+"Ver todos" en una fila, selector de sede en la suya a
            ancho completo -- en vez de los 3 comprimidos como en desktop. */}
        <div className="flex flex-col gap-2 md:flex-row md:items-center">
          <div className="flex gap-2 items-center">
            {filtroFecha && <Input type="date" value={filtroFecha} onChange={(e) => setFiltroFecha(e.target.value)} />}
            <Btn size="sm" variant="outline" onClick={() => setFiltroFecha(filtroFecha ? "" : hoy())}>
              {filtroFecha ? "Ver todos" : "Ver por fecha"}
            </Btn>
          </div>
          {esAdmin && (
            <div className="w-full md:w-auto text-xs text-gray-400">
              Auditando <span className="font-semibold text-gray-600">{catalogo.sedes[sedeEfectiva]?.short || "—"}</span> · cambiar en Configuración
            </div>
          )}
        </div>
        {/* Mobile: la acción principal (Escanear pulsera) va arriba a ancho
            completo; CSV/rango + Manual quedan debajo, compartiendo fila --
            en desktop el wrapper "desaparece" (md:contents) y los 3 botones
            vuelven al mismo orden plano de siempre (CSV/rango, Escanear, Manual). */}
        <div className="flex flex-col gap-2 md:flex-row md:items-center">
          <div className="order-2 md:contents flex flex-wrap gap-2">
            {filtroFecha ? (
              actas.length > 0 && (
                // disabled + label (Paso CSV con anuladas): mismo patrón ya
                // usado por "Buscar"/"Buscando..." más abajo -- un CSV
                // exportado antes del primer snapshot de anulaciones (o con
                // el listener caído) mostraría TODAS las filas como
                // "Vigente" sin aviso, ver exportarCSV().
                <Btn
                  size="sm" variant="outline" onClick={exportarCSV} className="md:order-1"
                  disabled={!anulacionesListas || anulacionesError}
                  title={anulacionesError ? "No se pudo verificar qué actas están anuladas -- recargá la página." : !anulacionesListas ? "Verificando qué actas están anuladas..." : undefined}
                >
                  {anulacionesError ? "↓ CSV (error)" : !anulacionesListas ? "↓ CSV (verificando...)" : "↓ CSV"}
                </Btn>
              )
            ) : (
              <>
                <div className="flex gap-2 items-center md:order-1">
                  <div className="flex-1 md:flex-none"><Input label="Desde" type="date" value={rangoDesde} onChange={cambiarRango(setRangoDesde)} /></div>
                  <span className="text-xs text-gray-400 mt-5">a</span>
                  <div className="flex-1 md:flex-none"><Input label="Hasta" type="date" value={rangoHasta} onChange={cambiarRango(setRangoHasta)} /></div>
                </div>
                <Btn size="sm" variant="outline" onClick={buscarRango} disabled={!rangoDesde || !rangoHasta || buscandoRango} className="md:order-1">
                  {buscandoRango ? "Buscando..." : "Buscar"}
                </Btn>
              </>
            )}
            <Btn size="sm" variant="ghost" onClick={() => { limpiarForm(); precargarSugerenciaFicha(usuario.sede); setMostrarForm(true); }} className="md:order-3">+ Manual</Btn>
          </div>
          <Btn size="sm" variant="primary" onClick={() => { prepararSonidoEscaneo(); setMostrarQR(true); }} className="order-1 md:order-2 w-full md:w-auto">
            <span className="flex items-center gap-1.5 justify-center">
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v1m6 11h2m-6 0h-2v4m0-11v3m0 0h.01M12 12h4.01M16 20h4M4 12h4m12 0h.01M5 8h2a1 1 0 001-1V5a1 1 0 00-1-1H5a1 1 0 00-1 1v2a1 1 0 001 1zm12 0h2a1 1 0 001-1V5a1 1 0 00-1-1h-2a1 1 0 00-1 1v2a1 1 0 001 1zM5 20h2a1 1 0 001-1v-2a1 1 0 00-1-1H5a1 1 0 00-1 1v2a1 1 0 001 1z" />
              </svg>
              Escanear pulsera
            </span>
          </Btn>
        </div>
      </div>

      {errorRango && (
        <div className="bg-red-50 border border-red-200 text-red-700 text-xs rounded-xl px-3 py-2">{errorRango}</div>
      )}

      {resultadoRango !== null && (
        resultadoRango.length > 0 ? (
          <div className="flex flex-col sm:flex-row sm:items-center gap-2 bg-blue-50 border border-blue-100 text-blue-700 text-xs rounded-xl px-3 py-2">
            <span>Se encontraron {resultadoRango.length} registro{resultadoRango.length !== 1 ? "s" : ""} entre {fmtF(rangoDesde)} y {fmtF(rangoHasta)}.</span>
            <Btn
              size="sm" variant="outline" onClick={descargarResultadoRango} className="sm:ml-auto"
              disabled={!anulacionesListas || anulacionesError}
              title={anulacionesError ? "No se pudo verificar qué actas están anuladas -- recargá la página." : !anulacionesListas ? "Verificando qué actas están anuladas..." : undefined}
            >
              {anulacionesError ? "↓ Descargar CSV (error)" : !anulacionesListas ? "↓ Descargar CSV (verificando...)" : "↓ Descargar CSV"}
            </Btn>
          </div>
        ) : (
          <div className="bg-gray-50 border border-gray-200 text-gray-500 text-xs rounded-xl px-3 py-2">
            No se encontraron registros en ese rango.
          </div>
        )
      )}

      <div className="relative w-full sm:w-72">
        <svg className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-4.35-4.35M17 11A6 6 0 1 1 5 11a6 6 0 0 1 12 0z" />
        </svg>
        <input className="w-full pl-9 pr-3 py-2 text-sm border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-400"
          placeholder="Buscar por nombre o DNI..." value={busq} onChange={(e) => setBusq(e.target.value)} />
      </div>

      {mostrarForm && (
        <div className="bg-white border border-blue-100 rounded-2xl p-5 shadow-sm">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-sm font-bold text-gray-800">Nuevo registro de paciente</h3>
            {/* Deshabilitada mientras guardandoTransaccionReal (MIBG/
                Lutecio-177) -- bug real encontrado por Pablo: cerrar ESTE
                formulario (Cancelar o la X) mientras la transacción vieja
                todavía está en vuelo, abrir uno NUEVO y empezar a cargarlo,
                y que .then() de la transacción vieja (que recién corre
                después) termine borrando el formulario nuevo con
                limpiarForm()/setMostrarForm(false) -- quedaba además con el
                botón trabado en "Guardando..." al reabrir. */}
            <button onClick={() => { setMostrarForm(false); limpiarForm(); }} disabled={guardandoTransaccionReal} className="text-gray-400 hover:text-gray-600 rounded-lg hover:bg-gray-100 transition min-w-11 min-h-11 md:min-w-0 md:min-h-0 flex items-center justify-center disabled:opacity-40 disabled:cursor-not-allowed">
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
            </button>
          </div>
          {/* Sede de trabajo (2026-11): el selector "Guardar en sede" se
              sacó -- un admin ya no puede elegir dónde guardar, siempre es
              su propia sede (usuario.sede). El aviso "Ver registros de" de
              arriba sigue siendo sólo un filtro de lectura (sedeAuditando),
              sin relación con dónde se guarda un registro nuevo -- eso ya
              no hace falta aclararlo porque no hay nada que elegir. */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input
              label="N° de Ficha" value={fichaNro}
              onChange={(e) => { setFichaNro(e.target.value); setFichaEstado(null); setFichaParaMatchExtraccion(null); setPropuestaFichaDescartada(null); }}
              onBlur={chequearFicha}
              // Selecciona todo al enfocar: el valor ya viene precargado
              // (sugerencia, dato del QR, o reintento post-anulación, ver
              // precargarSugerenciaFicha/confirmarAnulacion/handleQRResult)
              // como valor real editable, no sólo placeholder -- así un
              // Tab/clic afuera sin tipear nada lo acepta tal cual, y
              // escribir encima lo reemplaza al instante sin borrar primero.
              onFocus={(e) => e.target.select()}
              placeholder={ultimaFicha != null ? String(ultimaFicha + 1) : "4521"}
              // inputMode (no type="number"): sólo pide el teclado numérico
              // del sistema -- el valor sigue siendo string, sin tocar
              // normalizarFicha ni fichaValida (que ya exigen sólo dígitos
              // del lado cliente/servidor). Ficha SIEMPRE es numérica --
              // nunca hubo ni hay ningún caso con letras (normalizarFicha
              // descarta cualquier otra cosa).
              inputMode="numeric"
            />
            {fichaEstado === "verificando" && (
              <div key="ficha-verificando" className="sm:col-span-2 -mt-2 text-xs text-gray-400">Verificando N° de Ficha...</div>
            )}
            {fichaEstado && fichaEstado !== "verificando" && fichaEstado.tipo !== "ok" && (
              <div key="ficha-error" className="sm:col-span-2 -mt-2 text-sm text-red-600">
                {fichaEstado.tipo === "formato"
                  ? "El N° de Ficha debe ser sólo números."
                  : fichaEstado.tipo === "agotado"
                    ? "Este N° de Ficha ya tuvo demasiadas correcciones (5) -- contactá a soporte."
                    : `Este N° de Ficha ya fue usado el ${fmtTs(fichaEstado.data.fecha)} para el paciente ${fichaEstado.data.pacienteNombre}.`}
              </div>
            )}
            {/* No bloquea Guardar -- hay cargas tardías legítimas (ficha
                más baja) y VM RIS puede saltear números. Sólo un aviso. */}
            {fichaLejana && (
              <div key="ficha-lejana" className="sm:col-span-2 -mt-2 text-sm text-amber-700">
                La última ficha de esta sede fue {ultimaFicha}: ¿es correcta la N° {normalizarFicha(fichaNro)}?
              </div>
            )}
            {!mostrarFechaReal && (
              <div key="toggle-fecha-real" className="sm:col-span-2 -mt-2">
                <button type="button" onClick={() => setModoManual(true)} className="text-xs text-blue-600 hover:text-blue-800 underline underline-offset-2">
                  Es una carga con fecha distinta
                </button>
              </div>
            )}
            {mostrarFechaReal && (
              <div key="fecha-real" className="sm:col-span-2">
                <div className="-mt-1 mb-1 text-sm text-amber-600">
                  {atrasoDetectado
                    ? "La ficha siguiente ya fue cargada con fecha anterior a hoy -- si este paciente fue atendido otro día, indicalo acá."
                    : "Indicá la fecha y hora reales en que se atendió a este paciente."}
                </div>
                <Input
                  label="Fecha real de atención" type="datetime-local"
                  value={fechaRealAtencion} onChange={(e) => { setFechaRealAtencion(e.target.value); setFechaRealAtencionTocada(true); }}
                />
                {/* No se ofrece "cancelar" si además hay atraso detectado por
                    el sistema (N+1) -- no tiene sentido descartar una señal
                    real, aunque además se haya activado a mano. */}
                {modoManual && !atrasoDetectado && (
                  <button type="button" onClick={() => setModoManual(false)} className="mt-1 text-xs text-gray-500 hover:text-gray-700 underline underline-offset-2">
                    Usar fecha de hoy
                  </button>
                )}
              </div>
            )}
            <Input
              label="Apellido y nombre"
              value={nombre}
              onChange={(e) => setNombre(e.target.value)}
              onBlur={() => setNombre((n) => normalizarNombrePaciente(n))}
              className="uppercase"
              placeholder="García Juan"
            />
            {/* inputMode="numeric": confirmado con datos reales (601
                actas revisadas, todos los tipos) -- 100% numérico, ningún
                caso con letras hasta hoy. No es una restricción dura (el
                campo sigue aceptando cualquier texto si hiciera falta,
                sólo cambia qué teclado ofrece el sistema por default). */}
            <Input label="DNI" value={dni} onChange={(e) => setDni(e.target.value)} placeholder="28456789" inputMode="numeric" />
            {/* Puramente informativo -- nunca auto-completa nada, la técnica
                decide qué hacer con el dato. Ver avisoI131Previo más arriba. */}
            {avisoI131Previo && (
              <div className="sm:col-span-2 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2 text-sm text-amber-700">
                Este DNI tiene un registro de I-131 del {fmtTs(avisoI131Previo.fecha)} — {tipoLabelInfo(avisoI131Previo)?.label || avisoI131Previo.tipo}.
              </div>
            )}
            {/* Peso/Talla: para Tc-99m/Lutecio-177, opcionales, igual que
                siempre. NO se piden para ninguno de los 8 tipos de I-131
                (decisión de Pablo -- las técnicas de esa sección no toman
                esos datos) -- sólo para registros NUEVOS, sin backfill ni
                ocultamiento retroactivo de actas viejas que ya los tengan
                cargados (ver detalleRegistro/filaCSV/impresión, que ya
                muestran "—" cuando faltan). guardar() ya no los manda en el
                payload de la rama esI131, ver más abajo. */}
            {!esI131 && (<>
            <Input label="Peso (kg)" type="number" min={0} value={peso} onChange={(e) => setPeso(e.target.value)} placeholder="78" />
            <Input label="Talla (cm)" type="number" min={0} value={talla} onChange={(e) => setTalla(e.target.value)} placeholder="172" />
            </>)}
            {/* Sitio de inyección (9/11): obligatorio para Tc-99m/MIBG/
                Lutecio-177 de ahora en adelante -- NUNCA para I-131 oral
                (mostrarSitioInyeccion, ver más arriba). Arranca vacío a
                propósito (sin valor por defecto), para que no se pueda
                guardar por inercia -- la validación real está en guardar(),
                esto es sólo la UI. "NR" (No registrado) sólo aparece
                durante permiteSitioNR (recarga de acta anulada vieja sin el
                campo, ver confirmarAnulacion) -- nunca en carga normal. */}
            {mostrarSitioInyeccion && (<>
            <Sel
              label="Sitio de inyección"
              value={sitioInyeccion}
              onChange={(e) => { setSitioInyeccion(e.target.value); if (e.target.value !== "OTRO") setSitioInyeccionOtro(""); }}
            >
              <option value="">Seleccionar...</option>
              {SITIOS_INYECCION.filter((s) => s.codigo !== "NR" || permiteSitioNR).map((s) => (
                <option key={s.codigo} value={s.codigo}>{s.etiqueta}</option>
              ))}
            </Sel>
            {sitioInyeccion === "OTRO" && (
              <Input
                label="¿Cuál?"
                value={sitioInyeccionOtro}
                onChange={(e) => setSitioInyeccionOtro(e.target.value.slice(0, 40))}
                placeholder="Ej: vena yugular externa"
              />
            )}
            </>)}
            {/* Tc-99m es el 99% de los casos -- sin selector visible por
                defecto, cero fricción. Este link revela el selector de
                isótopo sólo cuando hace falta (Lutecio-177 o I-131, lista
                blanca explícita más arriba). I-131 no tiene pestaña propia de
                carga: el N° de Ficha es una secuencia única dentro de cada
                sede, compartida por todos los isótopos de esa sede, así que
                toda la carga vive acá sin importar el isótopo -- Gestión
                I-131 es sólo una vista de consulta de estos mismos
                registros. */}
            {faltanIsotoposBase.length > 0 && (
              <div className="sm:col-span-2 bg-amber-50 border border-amber-300 text-amber-800 text-sm rounded-xl px-3 py-2">
                No se encontró el catálogo de isótopos base: {faltanIsotoposBase.join(" y ")} no {faltanIsotoposBase.length > 1 ? "están" : "está"} disponible{faltanIsotoposBase.length > 1 ? "s" : ""}. Avisá al administrador.
              </div>
            )}
            {!mostrarIsotopo && isotoposCasoDistinto.length > 0 && (
              <div className="sm:col-span-2">
                <button type="button" onClick={() => setMostrarIsotopo(true)} className="text-xs text-blue-600 hover:text-blue-800 underline underline-offset-2">
                  ¿Es un caso distinto a Tc-99m?
                </button>
              </div>
            )}
            {mostrarIsotopo && (
              <Sel label="Isótopo" value={isotopoId} onChange={(e) => { setIsotopoId(e.target.value); setLote(""); }}>
                <option value="tc99m">Tc-99m (caso habitual)</option>
                {isotoposCasoDistinto.map((i) => <option key={i.id} value={i.id}>{i.nombre}</option>)}
              </Sel>
            )}
            {/* Estudio genérico: sólo aplica a Tc-99m -- ni I-131 ni
                Lutecio-177 lo usan (I-131 tiene su propio "Tipo de registro",
                Lutecio-177 no tiene un equivalente). */}
            {!esI131 && !esLutecio && (
              <>
                <div className="sm:col-span-2">
                  <Sel label="Estudio" value={estudio} onChange={(e) => { setEstudio(e.target.value); setEstudioOtro(""); setAvisoEstudioQR(null); }}>
                    <option value="">Seleccionar estudio...</option>
                    {(catalogo.estudios || []).map((es) => <option key={es.id} value={es.nombre}>{es.nombre}</option>)}
                    {/* "Otro" no sale de la colección -- opción fija, siempre
                        última, revela el campo de texto libre de abajo. */}
                    <option value="Otro">Otro</option>
                  </Sel>
                </div>
                {/* Mapeo de estudio al catálogo (Paso 2, 21/11): el QR trajo
                    un texto que no matcheó ningún nombre del catálogo (ver
                    handleQRResult) -- "Otro" tampoco cuenta como match, así
                    que un QR con "Otro" cae acá igual que cualquier texto
                    sin match. Desaparece al elegir cualquier opción. */}
                {avisoEstudioQR && (
                  <div className="sm:col-span-2 -mt-2 text-sm text-red-600">
                    El estudio del QR ("{avisoEstudioQR}") no está en el catálogo: elegí uno.
                  </div>
                )}
                {estudio === "Otro" && (
                  <div className="sm:col-span-2">
                    <Input label="¿Cuál?" value={estudioOtro} onChange={(e) => setEstudioOtro(e.target.value)} placeholder="Ej: Gammagrafía de paratiroides" />
                  </div>
                )}
              </>
            )}
            {/* 7 opciones ya no entran cómodas en pills -- Sel, mismo criterio
                que usamos en otros lados cuando una lista de opciones crece
                (tabs de Configuración/Actas ARN). Las que requieren
                accesoTerapiaI131 quedan disabled con una nota en el texto si
                el técnico no lo tiene -- admin siempre puede elegir cualquiera.
                MIBG, como Barrido, no tiene ese gate (ver TIPOS_I131). */}
            {esI131 && (
              <div className="sm:col-span-2">
                <Sel label="Tipo de registro" value={tipoI131} onChange={(e) => { setTipoI131(e.target.value); setSubtipoBarrido(""); }}>
                  {TIPOS_I131.map((t) => (
                    <option key={t.id} value={t.id} disabled={t.requierePermiso && !puedeCargarDosisI131}>
                      {t.label}{t.requierePermiso && !puedeCargarDosisI131 ? " (requiere acceso)" : ""}
                    </option>
                  ))}
                </Sel>
              </div>
            )}
            {esLutecio && (
              <Input label="Médico responsable" value={medicoResponsable} onChange={(e) => setMedicoResponsable(e.target.value)} placeholder="Dr./Dra. ..." />
            )}
            {esI131 && tipoI131Actual.categoria === "dosis" && (
              <>
                <Input label="Actividad administrada (mCi)" type="number" min={0} step={0.1} value={actividadAdministrada} onChange={(e) => setActividadAdministrada(e.target.value)} placeholder={tipoI131 === "ablativa" ? "100" : "10"} />
                {/* Autocompletado de SOLO LECTURA con la cápsula elegida
                    (Etapa B3, decisión de Pablo) -- el lote de una cápsula
                    de stock ya se conoce (Stock de viales), no tiene
                    sentido volver a tipearlo a mano. */}
                <Input label="Lote / cápsula" value={capsulaSeleccionada ? capsulaSeleccionada.lote : lote} disabled={!!capsulaSeleccionada} onChange={(e) => setLote(e.target.value)} placeholder="Ej: I131-2026-014" />
                <Input label="Indicación / diagnóstico (opcional)" value={indicacion} onChange={(e) => setIndicacion(e.target.value)} placeholder="Ej: Ca. diferenciado de tiroides" />
              </>
            )}
            {esI131 && tipoI131Actual.categoria === "diagnostico" && (
              <>
                {/* unidadMci (sólo Dosis de barrido corporal): mCi, no
                    µCi -- ver nota en TIPOS_I131/guardar(). */}
                <Input
                  label={tipoI131Actual.unidadMci ? "Actividad administrada (mCi)" : "Actividad administrada (µCi)"}
                  type="number" min={0} step={tipoI131Actual.unidadMci ? 0.1 : 1} value={actividadAdministrada}
                  onChange={(e) => setActividadAdministrada(e.target.value)}
                  placeholder={tipoI131Actual.unidadMci ? "10" : "90"}
                />
                {/* subtipoBarrido (Commit 3, 10/12) -- obligatorio SOLO para
                    dosis_barrido, arranca vacío a propósito (pedido
                    explícito de Pablo, nunca precargado). Decide qué texto
                    se guarda/muestra para ESTA acta (ver SUBTIPO_BARRIDO_LABEL/
                    tipoLabelInfo, constants/tipoI131.js) -- sigue siendo
                    UN solo tipo (i131_dosis_barrido), nunca 2. */}
                {tipoI131Actual.id === "dosis_barrido" && (
                  <div className="sm:col-span-2">
                    <Sel label="Barrido corporal o SPECT-CT (obligatorio)" value={subtipoBarrido} onChange={(e) => setSubtipoBarrido(e.target.value)}>
                      <option value="">Seleccionar...</option>
                      <option value="barrido">Barrido corporal</option>
                      <option value="spect_ct">SPECT-CT I-131</option>
                    </Sel>
                    {/* Aviso NO bloqueante (pedido explícito de Pablo) --
                        SPECT-CT I-131 se administra habitualmente entre 1 y
                        2 mCi; fuera de ese rango se avisa pero se deja
                        guardar igual, sin tocar el disabled de Guardar.
                        Nunca aplica a "barrido" (Pablo: "sin aviso para
                        barrido") ni mientras el campo está vacío. No se
                        registra la hora del estudio (24/48h) -- pedido
                        explícito de Pablo, sin campo nuevo para eso. */}
                    {subtipoBarrido === "spect_ct" && actividadAdministrada && (parseFloat(actividadAdministrada) < 1 || parseFloat(actividadAdministrada) > 2) && (
                      <p className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mt-2">SPECT-CT I-131 se administra habitualmente entre 1 y 2 mCi -- revisá la actividad antes de guardar. Se guarda igual, sin ocultar la diferencia.</p>
                    )}
                  </div>
                )}
                {/* Dosis de barrido corporal nunca vincula a una dosis
                    anterior (no hay ninguna que vincular) -- único caso
                    dentro de "diagnostico" que oculta este picker, ver
                    sinVinculoDosis en TIPOS_I131. */}
                {!tipoI131Actual.sinVinculoDosis && (
                  <div className="sm:col-span-2">
                    <Sel label="Dosis relacionada (opcional)" value={dosisVinculada} onChange={(e) => setDosisVinculada(e.target.value)}>
                      <option value="">Sin vincular</option>
                      {dosisParaVincular.map((d) => (
                        <option key={d.id} value={d.id}>Ficha {d.pacienteFicha} · {d.pacienteNombre} · {fmtTs(d.fecha)}</option>
                      ))}
                    </Sel>
                  </div>
                )}
              </>
            )}
            {/* Vínculo lote-paciente (Dosis ablativa/Dosis terapéutica/Dosis
                de barrido corporal) -- XOR obligatorio entre elegir una
                extracción real de Parte A o tildar "cápsula sellada", mismo
                patrón de transparencia que "No requiere marcación de
                radiofármaco" más abajo (sinRadiofarmaco). Ver
                firestore.rules#vinculoExtraccionI131Valido. */}
            {esI131 && requiereExtraccionEfectivo && (
              <div className="sm:col-span-2 flex flex-col gap-2">
                {/* Commit 2a "vínculo por ficha" (10/12, aprobado por
                    Pablo) -- 1 sola coincidencia: SIEMPRE pide confirmación
                    explícita, nunca vincula sola ("nunca vincular en
                    silencio", pedido de Pablo). Aviso de decaída (punto 4
                    de los ajustes) NO bloquea la propuesta, sólo informa. */}
                {propuestaFichaUnica && (
                  <div className="text-sm text-blue-700 bg-blue-50 border border-blue-100 rounded-lg px-3 py-2 flex flex-col gap-2">
                    <div>Encontré una extracción con la ficha {fichaParaMatchExtraccion}: <span className="font-semibold">extracción de {origenExtraccion(propuestaFichaUnica)}, lote {etiquetaExtraccion(propuestaFichaUnica)}</span>. ¿Vincularla?</div>
                    {estaDecaidaExtraccion(propuestaFichaUnica, ahoraVinculaciones) && (
                      <div className="text-amber-700 font-semibold">Decaída por debajo de 0,5 mCi -- se hizo hace {Math.round(diasTranscurridos(propuestaFichaUnica.fecha, ahoraVinculaciones))} día{Math.round(diasTranscurridos(propuestaFichaUnica.fecha, ahoraVinculaciones)) !== 1 ? "s" : ""}.</div>
                    )}
                    {/* Punto 2 de la revisión de Pablo: "Vincular" nunca
                        reemplaza en silencio -- si ya había algo elegido
                        (manual o una propuesta anterior confirmada), se
                        avisa ACÁ, antes del click, no después. */}
                    {descripcionVinculoActual() && (
                      <div className="text-amber-700 font-semibold">Si confirmás, esto reemplaza {descripcionVinculoActual()} -- nunca queda más de una vinculación activa a la vez.</div>
                    )}
                    <div className="flex gap-2">
                      <Btn size="sm" onClick={() => vincularPropuestaFicha(propuestaFichaUnica)}>Vincular</Btn>
                      <Btn size="sm" variant="outline" onClick={() => setPropuestaFichaDescartada(propuestaFichaUnica.id)}>No</Btn>
                    </div>
                  </div>
                )}
                {/* Varias coincidencias: bloque separado para elegir, SIN
                    tocar las opciones del <Sel> de abajo (decisión de
                    Pablo -- ajuste 1 de la aprobación del plan). */}
                {coincidenciasPorFicha.length > 1 && (
                  <div className="text-sm text-blue-700 bg-blue-50 border border-blue-100 rounded-lg px-3 py-2 flex flex-col gap-2">
                    <div>Hay {coincidenciasPorFicha.length} extracciones con la ficha {fichaParaMatchExtraccion} -- elegí la correcta:</div>
                    {descripcionVinculoActual() && (
                      <div className="text-amber-700 font-semibold">Elegir cualquiera reemplaza {descripcionVinculoActual()}.</div>
                    )}
                    {coincidenciasPorFicha.map((e) => {
                      const decaida = estaDecaidaExtraccion(e, ahoraVinculaciones);
                      const dias = Math.round(diasTranscurridos(e.fecha, ahoraVinculaciones));
                      return (
                        <div key={e.id} className="flex items-center justify-between gap-2">
                          <span>{etiquetaExtraccion(e)}{decaida ? ` -- decaída, hace ${dias} día${dias !== 1 ? "s" : ""}` : ""} <span className="text-xs text-gray-500">({origenExtraccion(e)})</span></span>
                          <Btn size="sm" onClick={() => vincularPropuestaFicha(e)}>Vincular</Btn>
                        </div>
                      );
                    })}
                  </div>
                )}
                {/* Decisión 2 (Commit 2b, Paso 2): captación/centellograma/
                    capt_centellograma NO tienen selector manual, NI
                    checkbox de excepción/cápsula -- la ÚNICA vía es la
                    propuesta automática por ficha de arriba. Todo este
                    bloque (picker + checkbox + cápsula) sigue existiendo
                    TAL CUAL para ablativa/dosis/dosis_barrido. */}
                {!esDiagnosticoRestringidoHijo && (
                  <>
                    <Sel
                      label="Extracción relacionada" value={extraccionVinculada}
                      // disabled SOLO con el checkbox (29/11, Etapa B3,
                      // corrección) -- NUNCA por capsulaElegida: si ese otro
                      // <Sel> deshabilitara ÉSTE, y éste a su vez quedara
                      // deshabilitado por tener un valor, ninguno de los 2
                      // podría volver a elegirse directo (callejón sin
                      // salida, hallado escribiendo el test de XOR cruzado) --
                      // el checkbox SÍ puede deshabilitar los 2 porque siempre
                      // tiene su propia forma de destildarse.
                      disabled={sinExtraccionVial}
                      onChange={(e) => {
                        const id = e.target.value;
                        setExtraccionVinculada(id);
                        // Elección manual (Commit 2a, punto 3) -- la técnica
                        // decidió algo a propósito, ya no corresponde seguir
                        // comparando contra una ficha de una propuesta vieja.
                        setFichaDeVinculoPorFicha(null);
                        if (id) {
                          setSinExtraccionVial(false); setCapsulaElegida("");
                          // Autocompletado (cambio de diseño 12/12) -- mismo
                          // criterio D13 que ya usa "Cápsula de stock" más
                          // abajo, generalizado a la elección manual.
                          const elegida = extraccionesI131PorId.get(id);
                          if (elegida) autocompletarDesdeExtraccion(elegida);
                        }
                        // D13 del picker VIEJO (3b-2b) -- ELIMINADO (Etapa B4):
                        // extraccionesDisponibles ya no incluye ningún
                        // usoCapsulaDe (ver el filtro de arriba), así que esta
                        // rama nunca podía dispararse de verdad. El D13 que
                        // sigue vivo es el de "Cápsula de stock", más abajo.
                      }}
                    >
                      <option value="">Seleccionar...</option>
                      {extraccionesDisponibles.map((e) => (
                        <option key={e.id} value={e.id}>{etiquetaExtraccion(e)}</option>
                      ))}
                    </Sel>
                    {/* Punto 3 de la revisión de Pablo -- la ficha cambió
                        DESPUÉS de confirmar este vínculo por ficha, y la
                        técnica no lo tocó a mano desde entonces: puede ya no
                        corresponder. NO se limpia solo (sería otra forma de
                        actuar en silencio) -- sólo avisa, la técnica decide. */}
                    {vinculoPorFichaDesactualizado && (
                      <p className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">La ficha cambió desde que vinculaste esta extracción por ficha -- revisá que siga correspondiendo, o elegí otra.</p>
                    )}
                    {/* Punto 1 (Commit 1, 10/12) -- mismo patrón que el aviso de
                        MIBG (más abajo, "No hay lotes de MIBG disponibles...")
                        para el caso vacío: hoy no había NINGÚN aviso acá, la
                        técnica sólo veía "Seleccionar..." sin pista de qué
                        falta. */}
                    {extraccionesDisponibles.length === 0 && (
                      <p className="text-sm text-orange-500 -mt-2">No hay extracciones disponibles para vincular en esta sede -- cargá una en Gestión I-131 &gt; Stock de viales antes de registrar esta dosis, o tildá "{flagOn ? "Cápsula sin stock cargado (lote anterior al sistema)" : "Es una cápsula sellada (sin extracción de vial)"}" si corresponde.</p>
                    )}
                    {/* Punto 4 (Commit 1, 10/12) -- aviso NO bloqueante, nunca
                        deshabilita Guardar ni el XOR: sólo informa. */}
                    {extraccionVinculadaEsDeHijo && (
                      <p className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">Esta extracción viene de un vial HIJO -- {tipoI131Actual.label} se extrae habitualmente de un vial MADRE. Revisá que sea la extracción correcta antes de guardar.</p>
                    )}
                    {/* "Cápsula de stock" (Etapa B3, 29/11) -- 3ª opción XOR,
                        SOLO detrás de la bandera: bandera apagada, este
                        bloque entero no existe, idéntico a antes de esta
                        etapa. */}
                    {flagOn && (
                      <>
                        <Sel
                          label="Cápsula de stock" value={capsulaElegida}
                          disabled={sinExtraccionVial} // SOLO el checkbox -- ver comentario en "Extracción relacionada"
                          onChange={(e) => {
                            const id = e.target.value;
                            setCapsulaElegida(id);
                            if (id) { setExtraccionVinculada(""); setSinExtraccionVial(false); }
                            // D13 -- mismo criterio que arriba: sugiere el
                            // oficial SOLO al elegir, SOLO si el campo está
                            // vacío, nunca pisa lo ya tipeado.
                            if (id && !actividadAdministrada) {
                              const cap = capsulasDisponibles.find((v) => v.id === id);
                              if (cap) {
                                const oficial = calcularCapsulaOficial({ actividadEtiqueta: cap.actividadCalibrada, fechaEtiqueta: fmtFechaISO(cap.fechaCalibracion), fechaAdministracion: fechaParaOficialCapsula });
                                if (!oficial.bloqueado) setActividadAdministrada(String(oficial.actividadOficial));
                              }
                            }
                          }}
                        >
                          <option value="">Seleccionar...</option>
                          {capsulasDisponibles.map((v) => (
                            <option key={v.id} value={v.id}>{v.lote} · etiqueta {v.actividadCalibrada} mCi, {fmtTs(v.fechaCalibracion)}</option>
                          ))}
                        </Sel>
                        {/* Punto 1 (Commit 1, 10/12) -- mismo patrón que el de
                            "Extracción relacionada" arriba, mismo motivo. */}
                        {capsulasDisponibles.length === 0 && (
                          <p className="text-sm text-orange-500 -mt-2">No hay cápsulas disponibles en esta sede -- cargá un stock madre de forma Cápsula en Gestión I-131 &gt; Stock de viales, o usá "Extracción relacionada" si corresponde.</p>
                        )}
                        {capsulaSeleccionada && !bloqueoCapsula && oficialCapsula && (
                          <div className="text-sm text-blue-700 bg-blue-50 border border-blue-100 rounded-lg px-3 py-2">
                            Valor oficial: <span className="font-bold">{fmtOficialDosUnidades(oficialCapsula.actividadOficial)}</span> ({oficialCapsula.diasDiferencia} día{oficialCapsula.diasDiferencia !== 1 ? "s" : ""} de diferencia con la etiqueta{oficialCapsula.corregida ? " -- ±1 día de ambigüedad implica hasta ~8,3% de error relativo" : ""}).
                          </div>
                        )}
                        {capsulaSeleccionada && bloqueoCapsula && (
                          <div className="text-sm text-red-600 font-semibold bg-red-50 border border-red-200 rounded-lg px-3 py-2">{bloqueoCapsula}</div>
                        )}
                        {capsulaSeleccionada && !bloqueoCapsula && oficialCapsula && actividadAdministrada && Math.abs((parseFloat(actividadAdministrada) || 0) - oficialCapsula.actividadOficial) > oficialCapsula.actividadOficial * 0.15 && (
                          <div className="text-sm text-amber-700 font-semibold bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                            La actividad administrada difiere del valor oficial de la cápsula en más de un 15% ({fmtOficialDosUnidades(parseFloat(actividadAdministrada) || 0)} administrado vs. {fmtOficialDosUnidades(oficialCapsula.actividadOficial)} oficial). Se guarda igual, sin ocultar la diferencia.
                            {pareceErrorDeUnidad(parseFloat(actividadAdministrada) || 0, oficialCapsula.actividadOficial) && (
                              <div className="mt-1">Parece un error de unidad: revisá si el valor está en µCi o mCi.</div>
                            )}
                          </div>
                        )}
                      </>
                    )}
                    <CasilleroExcepcion
                      className="mt-1 pt-3 border-t border-gray-200"
                      inputClassName="w-4 h-4 accent-blue-600 mt-0.5"
                      textClassName="text-base text-gray-700"
                      checked={sinExtraccionVial} onChange={toggleSinExtraccionVial}
                      etiqueta={flagOn ? "Cápsula sin stock cargado (lote anterior al sistema)" : "Es una cápsula sellada (sin extracción de vial)"}
                      mensajeActivo="Se guardará como cápsula sellada, sin extracción de vial."
                    />
                  </>
                )}
                {/* Decisión 10/2 (Commit 2b, Paso 2): sin coincidencia por
                    ficha, Guardar queda bloqueado -- mensaje exacto
                    acordado. */}
                {esDiagnosticoRestringidoHijo && !extraccionVinculada && coincidenciasPorFicha.length === 0 && (
                  <p className="text-sm text-red-600 font-semibold bg-red-50 border border-red-200 rounded-lg px-3 py-2">Primero se debe registrar la extracción del vial hijo con ese N° de ficha.</p>
                )}
                {/* Cambio de diseño (12/12, aprobado por Pablo) -- hora real
                    de administración, de SÓLO LECTURA (se tipea en
                    VialDetalle.jsx al extraer, nunca acá), y el aviso de
                    diferencia de actividad (umbral 15%, extendido a los 6
                    tipos con requiereExtraccionEfectivo -- antes sólo
                    aplicaba a los 3 diagnósticos). Ambos SOLO cuando el
                    vínculo activo es una extracción real (nunca con cápsula
                    ni "cápsula sellada"/sinExtraccionVial, que tienen su
                    propio aviso análogo más arriba). Si la extracción es
                    vieja (anterior a este cambio) y no tiene horaAdministracion,
                    no se muestra nada -- falla abierto, no bloquea Guardar. */}
                {extraccionVinculadaSeleccionada && horaAdministracionExtraccion && (
                  <div className="text-xs text-gray-600 bg-gray-50 border border-gray-200 rounded-lg px-3 py-2">
                    Hora real de administración (de la extracción): <span className="font-semibold text-gray-700">{fmtTs(horaAdministracionExtraccion)}</span>
                  </div>
                )}
                {avisoDifActividadExtraccion && (
                  <div className="text-sm text-amber-700 font-semibold bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                    La actividad administrada difiere de la actividad de la extracción (decaída a la hora de administración) en más de un {UMBRAL_AVISO_ACTIVIDAD_EXTRACCION_PORC}% ({fmtOficialDosUnidades(actividadAdministradaEnMCi)} administrado vs. {fmtOficialDosUnidades(oficialExtraccion.actividadOficial)} esperado). Se guarda igual, sin ocultar la diferencia.
                    {pareceErrorDeUnidad(actividadAdministradaEnMCi, oficialExtraccion.actividadOficial) && (
                      <div className="mt-1">Parece un error de unidad: revisá si el valor está en µCi o mCi.</div>
                    )}
                  </div>
                )}
              </div>
            )}
            {esI131 && tipoI131Actual.categoria === "mibg" && (
              <div className="sm:col-span-2 flex flex-col gap-3">
                {sedeAuditandoDistinta ? (
                  <p className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-1.5">
                    Estás auditando {catalogo.sedes[usuario.sedeAuditando]?.nombre || "otra sede"}; para registrar en tu sede de trabajo ({catalogo.sedes[sedeId]?.nombre || sedeId}) cambiá la sede auditada en Configuración.
                  </p>
                ) : mibg.cargando ? (
                  <p className="text-sm text-gray-500">Verificando lotes…</p>
                ) : (
                  <>
                    <Sel label="Lote de MIBG disponible" value={mibgLoteSeleccionado} onChange={(e) => setMibgLoteSeleccionado(e.target.value)}>
                      <option value="">Seleccionar lote...</option>
                      {mibg.disponibles.map((l) => (
                        <option key={l.id} value={l.id}>{l.numeroLote}{l.numeroVial ? ` · Vial ${l.numeroVial}` : ""} · {l.actividadCalibrada} mCi en {l.volumen} mL (llegada) · Calibrado {fmtTs(l.fechaHoraCalibracion)}</option>
                      ))}
                    </Sel>
                    {mibg.disponibles.length === 0 && (
                      <p className="text-sm text-orange-500 -mt-2">No hay lotes de MIBG disponibles en esta sede -- registrá uno nuevo en la pestaña "MIBG" de Gestión I-131.</p>
                    )}
                    {mibgSinVencimiento.length > 0 && (
                      <p className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-1.5">
                        {mibgSinVencimiento.length} lote{mibgSinVencimiento.length !== 1 ? "s" : ""} de MIBG sin fecha de vencimiento cargada -- no se puede{mibgSinVencimiento.length !== 1 ? "n" : ""} ofrecer para elegir hasta corregir el dato (pestaña "MIBG" de Gestión I-131).
                      </p>
                    )}
                    {mibgNoVerificables.length > 0 && (
                      <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-1.5">
                        {mibgNoVerificables.length} lote{mibgNoVerificables.length !== 1 ? "s" : ""} de MIBG no se pud{mibgNoVerificables.length !== 1 ? "ieron" : "o"} verificar{motivoNoVerificable}
                      </p>
                    )}
                  </>
                )}
                {/* Distinto de la actividad de llegada del lote (arriba) --
                    casi siempre difiere por decaimiento entre la llegada y el
                    momento real de la administración. Se tipea a mano, nunca
                    se copia sola (ver guardar()). */}
                <Input label="Dosis administrada (mCi)" type="number" min={0} step={0.1} value={actividadAdministrada} onChange={(e) => setActividadAdministrada(e.target.value)} placeholder="Ej: 1.5 (suele ser menor a la actividad de llegada)" />
              </div>
            )}
            {esLutecio && (
              // Libro 4: mismo patrón que MIBG -- lote vinculado (ya no texto
              // libre), no pasa por el catálogo de radiofármacos/stock (ver
              // guardar()). Dosis administrada se tipea a mano, distinta de
              // la actividad de llegada del lote.
              <div className="sm:col-span-2 flex flex-col gap-3">
                {sedeAuditandoDistinta ? (
                  <p className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-1.5">
                    Estás auditando {catalogo.sedes[usuario.sedeAuditando]?.nombre || "otra sede"}; para registrar en tu sede de trabajo ({catalogo.sedes[sedeId]?.nombre || sedeId}) cambiá la sede auditada en Configuración.
                  </p>
                ) : lutecio.cargando ? (
                  <p className="text-sm text-gray-500">Verificando lotes…</p>
                ) : (
                  <>
                    <Sel label="Lote de Lutecio-177 disponible" value={lutecioLoteSeleccionado} onChange={(e) => setLutecioLoteSeleccionado(e.target.value)}>
                      <option value="">Seleccionar lote...</option>
                      {lutecio.disponibles.map((l) => (
                        <option key={l.id} value={l.id}>{l.numeroLote}{l.numeroVial ? ` · Vial ${l.numeroVial}` : ""} · {l.actividadCalibrada} mCi en {l.volumen} mL (llegada) · Calibrado {fmtTs(l.fechaHoraCalibracion)}</option>
                      ))}
                    </Sel>
                    {lutecio.disponibles.length === 0 && (
                      <p className="text-sm text-orange-500 -mt-2">No hay lotes de Lutecio-177 disponibles en esta sede -- registrá uno nuevo en "Libro 4 — Lutecio-177" (Actas ARN).</p>
                    )}
                    {lutecioSinVencimiento.length > 0 && (
                      <p className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-1.5">
                        {lutecioSinVencimiento.length} lote{lutecioSinVencimiento.length !== 1 ? "s" : ""} de Lutecio-177 sin fecha de vencimiento cargada -- no se puede{lutecioSinVencimiento.length !== 1 ? "n" : ""} ofrecer para elegir hasta corregir el dato ("Libro 4 — Lutecio-177", Actas ARN).
                      </p>
                    )}
                    {lutecioNoVerificables.length > 0 && (
                      <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-1.5">
                        {lutecioNoVerificables.length} lote{lutecioNoVerificables.length !== 1 ? "s" : ""} de Lutecio-177 no se pud{lutecioNoVerificables.length !== 1 ? "ieron" : "o"} verificar{motivoNoVerificable}
                      </p>
                    )}
                  </>
                )}
                <Input label="Dosis administrada (mCi)" type="number" min={0} step={0.1} value={actividadAdministrada} onChange={(e) => setActividadAdministrada(e.target.value)} placeholder="Ej: 1.5 (suele ser menor a la actividad de llegada)" />
              </div>
            )}
            {!esI131 && !esLutecio && (
              <>
                {/* Excepción explícita, manual (NO automática según el Estudio):
                    hay estudios donde no se marca ningún radiofármaco y por
                    eso tampoco hay nada en Libro 1. Al tildar se ocultan
                    Radiofármaco/Lote y se limpia lo que hubiera elegido. No
                    se registra de qué elución salió el Tc-99m -- el único
                    rastro sigue siendo Libro 3. */}
                <CasilleroExcepcion
                  className="sm:col-span-2 mb-3 pb-3 border-b border-gray-200"
                  inputClassName="w-4 h-4 accent-blue-600 mt-0.5"
                  textClassName="text-base text-gray-700"
                  checked={sinRadiofarmaco} onChange={toggleSinRadiofarmaco}
                  etiqueta="No requiere marcación de radiofármaco (Tc-99m puro)"
                  mensajeActivo="Se guardará SIN marcación de radiofármaco."
                />
                {!sinRadiofarmaco && (<>
                <Sel label="Radiofármaco utilizado" value={farmId} onChange={(e) => { setFarmId(e.target.value); setLote(""); }}>
                  <option value="">Seleccionar...</option>
                  {farmsDeSede(catalogo, sedeId).map((f) => <option key={f.id} value={f.id}>{f.nombre}</option>)}
                </Sel>
                <div className="flex flex-col gap-1">
                  {sinMarcacionParaFecha ? (
                    // Sin ningún lote marcado en Libro 1 para la fecha real
                    // elegida (también se olvidaron de cargarlo ese día) --
                    // texto libre en vez de selector, mismo criterio que
                    // "Otro" en Estudio: no bloquea Guardar, sin
                    // confirmación extra (a diferencia de "Ver todo el
                    // stock" abajo, que sí la exige).
                    <Input label="Lote (sin marcación registrada para esta fecha)" value={lote} onChange={(e) => setLote(e.target.value)} placeholder="Tipear lote manualmente" />
                  ) : (
                    // ListaSeleccionable, no Sel: sólo acá hace falta mostrar
                    // filas no elegibles (marcaciones viejas del mismo
                    // radiofármaco, ver dedupeLotesPorFarm) sin ocultarlas.
                    // seleccionable sólo viene en falso desde lotesRelevantes
                    // -- en modo "Ver todo el stock" (lotesDisp = lotesEnStock)
                    // ninguna fila lo trae, así que todas quedan elegibles,
                    // sin cambio de comportamiento ahí.
                    <ListaSeleccionable
                      label="Lote" value={lote} disabled={!farmId} placeholder="Seleccionar lote..."
                      onChange={(v) => { setLote(v); setConfirmoSinMarcacion(false); }}
                      options={lotesDisp.map((l) => ({
                        value: l.lote, label: `${l.lote} · Venc: ${fmtF(l.vencimiento)}`,
                        disabled: l.seleccionable === false,
                        disabledHint: l.seleccionable === false ? "ya no es la marcación más reciente" : undefined,
                      }))}
                    />
                  )}
                  {/* Por defecto sólo lo marcado hoy en Libro 1 (regla de
                      negocio confirmada) -- este checkbox es la vía de
                      escape para un caso excepcional (corrección, lote
                      marcado otro día), apagada por defecto a propósito.
                      Oculto por completo en modo fecha real: lotesEnStock es
                      STOCK ACTUAL (de hoy), ofrecerlo ahí reabriría el mismo
                      problema que este modo viene a cerrar -- las únicas dos
                      opciones en ese modo son los lotes de la fecha real, o
                      el texto libre de arriba si no hay ninguno. */}
                  {!mostrarFechaReal && (
                    <CasilleroExcepcion
                      className="mt-3 pt-3 border-t border-gray-200"
                      wrapClassName="flex items-center gap-1.5"
                      inputClassName="w-3.5 h-3.5 accent-blue-600"
                      textClassName="text-base text-gray-500"
                      checked={verTodoElStock} onChange={toggleVerTodoElStock}
                      etiqueta="Ver todos los lotes en stock (excepcional)"
                      mensajeActivo="Estás eligiendo un lote que no figura como marcado hoy."
                    />
                  )}
                  {!mostrarFechaReal && !verTodoElStock && farmId && lotesMarcadosHoy.length === 0 && (
                    <p className="text-sm text-amber-600">Ningún lote de este radiofármaco fue marcado hoy en esta sede.</p>
                  )}
                  {/* Freno real (mismo patrón que TabMarcacion.jsx, no sólo
                      texto): con "Ver todos los lotes en stock" activo y un
                      lote que NO fue marcado (hoy, o la fecha real), esta
                      confirmación es obligatoria para poder guardar. */}
                  {loteSinMarcacion && (
                    <CasilleroExcepcion
                      className="mt-1 bg-red-50 border border-red-200 rounded-xl px-3 py-2"
                      wrapClassName="flex items-start gap-2"
                      inputClassName="w-3.5 h-3.5 accent-red-600 mt-0.5"
                      textClassName="text-base text-red-700"
                      checked={confirmoSinMarcacion} onChange={setConfirmoSinMarcacion}
                      etiqueta="Confirmo que este lote NO fue marcado hoy en Libro 1 -- voy a corregir el registro de Marcación por separado."
                    />
                  )}
                </div>
                </>)}
                <Input label="Dosis administrada (mCi)" type="number" min={0} step={0.1} value={mci} onChange={(e) => setMci(e.target.value)} placeholder="10.5" />
              </>
            )}
            <Input label="Observación (opcional)" value={obs} onChange={(e) => setObs(e.target.value)} placeholder={esI131 && tipoI131 === "barrido" ? "Ej: hallazgos del barrido" : "Ej: paciente con marcapasos"} />
          </div>
          <div className="flex gap-2 justify-end mt-4">
            <Btn variant="outline" onClick={() => { setMostrarForm(false); limpiarForm(); }} disabled={guardandoTransaccionReal}>Cancelar</Btn>
            <Btn onClick={guardar} disabled={
              guardandoTransaccionReal ||
              !normalizarFicha(fichaNro) || !nombre.trim() || !dni.trim() || fichaEstado?.tipo !== "ok" ||
              (mostrarSitioInyeccion && (!sitioInyeccion || (sitioInyeccion === "OTRO" && !sitioInyeccionOtro.trim()) || (sitioInyeccion === "NR" && !permiteSitioNR))) ||
              (esI131
                ? ((tipoI131Actual.requierePermiso && !puedeCargarDosisI131) ||
                   (tipoI131Actual.categoria !== "barrido" && !actividadAdministrada) ||
                   (tipoI131Actual.categoria === "dosis" && !capsulaSeleccionada && !lote.trim()) ||
                   // subtipoBarrido (Commit 3) -- obligatorio SOLO para
                   // dosis_barrido, mismo freno que el return de guardar().
                   (tipoI131Actual.id === "dosis_barrido" && !subtipoBarrido) ||
                   (tipoI131Actual.categoria === "mibg" && (mibg.cargando || !mibgLoteSeleccionado)) ||
                   // Decisión 10 (Commit 2b, Paso 2): vínculo único
                   // obligatorio para captación/centellograma/capt_
                   // centellograma con la bandera -- nunca el XOR de 3 de
                   // ablativa/dosis/dosis_barrido, que sigue igual.
                   (esDiagnosticoRestringidoHijo
                     ? !extraccionVinculada
                     // XOR de 3 (Etapa B3): exactamente una de las 3 opciones.
                     : (tipoI131Actual.requiereExtraccion && [!!extraccionVinculada, !!sinExtraccionVial, !!capsulaElegida].filter(Boolean).length !== 1)) ||
                   // Cápsula elegida -- D11/fecha futura bloquean, y los 5
                   // intentos agotados (o un uso activo sin anular, caso
                   // defensivo) tampoco dejan guardar.
                   (!!capsulaSeleccionada && (!!bloqueoCapsula || siguienteIntentoCapsula(capsulaSeleccionada.id, extraccionesI131, anulaciones) == null)))
                : esLutecio
                  ? (lutecio.cargando || !medicoResponsable.trim() || !lutecioLoteSeleccionado || !actividadAdministrada)
                  : (!mci || !estudio || (estudio === "Otro" && !estudioOtro.trim()) ||
                     (!sinRadiofarmaco && (!lote.trim() || !farmId || (loteSinMarcacion && !confirmoSinMarcacion)))))
            }>{guardandoTransaccionReal ? "Guardando..." : "Guardar registro"}</Btn>
          </div>
        </div>
      )}

      <div className="bg-white rounded-2xl shadow-sm border border-gray-100">
        <div className="px-4 py-3 border-b border-gray-100 flex items-center justify-between">
          <span className="text-xs font-bold text-gray-500 uppercase tracking-wide">
            {filtroFecha ? `Registros del ${fmtF(filtroFecha)}` : "Todos los registros"}
          </span>
          <Badge color="blue">{actas.length} registro{actas.length !== 1 ? "s" : ""}</Badge>
        </div>
        {/* Desktop: tabla de siempre. */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-sm min-w-[840px]">
            <thead>
              <tr className="border-b border-gray-100 bg-gray-50/60">
                {["Hora", "Tipo", "N° Ficha", "Paciente", "DNI", "Estudio", "Detalle", "Dosis (mCi)", "Técnico", ""].map((h, i) => (
                  <th key={i} className="px-3 py-3 text-xs font-bold text-gray-500 uppercase tracking-wide text-left">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {grupos
                ? grupos.flatMap((g) => [
                    <tr key={`sep-${g.fecha}`} className="bg-gray-50">
                      <td colSpan={10} className="px-3 py-2 text-xs font-bold text-gray-600 uppercase tracking-wide">
                        {fmtF(g.fecha)} <span className="font-normal text-gray-400 normal-case">· {g.items.length} registro{g.items.length !== 1 ? "s" : ""}</span>
                      </td>
                    </tr>,
                    ...g.items.map(filaPaciente),
                  ])
                : actasOrdenadas.map(filaPaciente)}
            </tbody>
          </table>
        </div>
        {/* Mobile: tarjeta por paciente en vez de columnas comprimidas. */}
        <div className="md:hidden divide-y divide-gray-50">
          {grupos
            ? grupos.flatMap((g) => [
                <div key={`sep-${g.fecha}`} className="px-4 py-2 bg-gray-50 text-xs font-bold text-gray-600 uppercase tracking-wide">
                  {fmtF(g.fecha)} <span className="font-normal text-gray-400 normal-case">· {g.items.length} registro{g.items.length !== 1 ? "s" : ""}</span>
                </div>,
                ...g.items.map(tarjetaPaciente),
              ])
            : actasOrdenadas.map(tarjetaPaciente)}
        </div>
        {actas.length === 0 && (
          <div className="text-center py-12 text-gray-400 text-sm">
            {filtroFecha ? "No hay registros para la fecha seleccionada." : "No hay registros."}
          </div>
        )}
      </div>

      {mostrarQR && <QRScanner onResult={handleQRResult} onClose={() => setMostrarQR(false)} />}

      {mAnular && (
        <ModalAnularActa
          acta={mAnular}
          resumen={`${mAnular.pacienteNombre} (DNI ${mAnular.pacienteDni})`}
          notaExtra={
            mAnular.sedeId === sedeId
              ? "Elegí 'Error de carga' para reabrir el formulario precargado con estos mismos datos y corregir sólo lo que estaba mal, o 'Estudio no realizado' para sólo liberar la ficha, sin reabrir nada."
              : `Es un registro de ${catalogo.sedes[mAnular.sedeId]?.nombre || "otra sede"} -- no se precarga ningún dato: la corrección se carga desde los libros de esa sede, no desde acá.`
          }
          onConfirm={confirmarAnulacion}
          onClose={() => setMAnular(null)}
        />
      )}
    </div>
  );
}
