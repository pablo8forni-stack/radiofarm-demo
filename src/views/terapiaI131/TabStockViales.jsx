import { useEffect, useMemo, useState } from "react";
import { Badge } from "../../components/ui/Badge.jsx";
import { Btn } from "../../components/ui/Btn.jsx";
import { Input } from "../../components/ui/Input.jsx";
import { Sel } from "../../components/ui/Sel.jsx";
import { ModalAnularActa } from "../../components/actas/ModalAnularActa.jsx";
import { fmtF, fmtTs, diasV } from "../../helpers/formato.js";
import { listenActas, listenActasSinLimite, addActaI131Vial, altaStockMadre, prepararHijo, anularActaTransaction, listenAnulacionesActas } from "../../services/firestore/actas.js";
import {
  aFecha, diasTranscurridos, actividadTeorica, calcularDesglosePorVial, volumenExtraidoDe,
  decaidoPorTeorica, estadoDecaimientoVial, fechaMenosMargenDias,
} from "../../helpers/decaimientoI131.js";
import { useActasDesdeFecha } from "../../hooks/useActasDesdeFecha.js";
import { useAhoraAlVolverVisible } from "../../hooks/useAhoraAlVolverVisible.js";
import { AvisoGuiaNoOficial } from "./DesgloseCalculo.jsx";
import { VialDetalle } from "./VialDetalle.jsx";
import { CATEGORIA_VIAL_LABEL, categoriaVial, esVialLegado } from "../../constants/tipoI131.js";
import { mCiATextoMicroCi, microCiAMCi, volumenTotalDilucion, pareceErrorDeUnidad } from "../../helpers/unidadesI131.js";
import { vialMadreHijoHabilitada } from "../../helpers/flags.js";
import { construirPayloadMadreSolucion, construirPayloadMadreCapsula, construirPayloadHijo } from "../../helpers/vialMadreHijoI131.js";
import { estadoCapsula } from "../../helpers/capsulaI131.js";
import { useAtrasCierraNivel } from "../../hooks/useAtrasCierraNivel.js";

// volumenAlicuota/volumenDiluyente (25/11, Pablo): reemplazan al viejo campo
// único "Volumen inicial" en el FORMULARIO -- volumenInicial sigue
// existiendo igual que siempre en el payload (ver guardarVial), calculado
// como la suma de estos dos. Preparación real: se toma una alícuota del
// vial original (p. ej. 0,61 mL con 10 mCi) y se diluye en agua (p. ej. 100
// mL) -- toda la actividad pasa a la dilución, nada se pierde.
const VACIO_VIAL = { lote: "", categoria: "terapeutico", fechaCalibracion: "", actividadCalibrada: "", volumenAlicuota: "", volumenDiluyente: "", fechaVencimiento: "", obs: "" };

// Orden del listado (29/11, Pablo, detrás de vialMadreHijoHabilitada() --
// ver porCategoriaYOrden) -- lo más nuevo arriba, por fecha/hora de CARGA
// (v.fecha, el serverTimestamp real de cuándo se cargó el acta), NUNCA por
// fecha de calibración (v.fechaCalibracion, un dato tipeado a mano que
// puede no coincidir con el orden real de carga -- ej.: cargar hoy un
// vial calibrado hace 3 días DESPUÉS de uno calibrado ayer; con el orden
// viejo, el de ayer quedaba arriba por tener menos días transcurridos,
// aunque el de hace 3 días se cargó más tarde). Mismo patrón tsMillis ya
// repetido en otros archivos de este repo (TabPacientes.jsx,
// HistorialPacienteI131.jsx, etc.) -- no hay un helper compartido.
// Sentinel MAX_SAFE_INTEGER (no 0) para fecha ausente (29/11, ajuste de
// Pablo) -- un acta recién cargada localmente, con el serverTimestamp()
// todavía sin confirmar por el servidor, llega con `fecha` null en el
// primer snapshot optimista. 0 la mandaba al FINAL (la más vieja posible);
// el criterio real es "es la más nueva posible, todavía no tiene marca de
// tiempo confirmada" -- por eso el sentinel más GRANDE, no el más chico.
// Dos actas pendientes a la vez (sentinel igual) restan 0 entre sí -- el
// sort es estable, mantienen su orden relativo original, nunca NaN.
function tsMillis(fecha) {
  if (!fecha) return Number.MAX_SAFE_INTEGER;
  const d = typeof fecha?.toDate === "function" ? fecha.toDate() : new Date(fecha);
  return Number.isNaN(d.getTime()) ? Number.MAX_SAFE_INTEGER : d.getTime();
}

// Stock madre/hijo I-131 (28/11, Etapa 3b-1) -- form NUEVO, detrás de
// vialMadreHijoHabilitada(). Un stock madre es LO QUE LLEGA: sin
// alícuota/diluyente (eso es la dilución del stock HIJO, Etapa 3b-2) y
// sin selector de categoría (el constructor fuerza 'terapeutico' siempre,
// ver vialMadreHijoI131.js). volumenInicial sólo aplica a forma
// 'solucion' -- 'capsula' nunca lleva ningún campo de volumen.
const VACIO_MADRE = { forma: "solucion", lote: "", fechaCalibracion: "", actividadCalibrada: "", volumenInicial: "", proveedor: "" };

// Stock madre/hijo I-131 (28/11, Etapa 3b-2a) -- "Preparar stock hijo",
// detrás de vialMadreHijoHabilitada(). fechaPreparacion default = ahora
// (aInputDatetimeLocal, mismo anti-corrimiento que PedidoSemanalI131.jsx#
// aInputDatetimeLocal -- getFullYear/getMonth/getDate/getHours/getMinutes
// LOCALES, nunca toISOString), editable igual que cualquier datetime-local
// de esta pantalla. actividadMedida (decisión de Pablo, 29/11): ES la
// actividadCalibrada del hijo -- un solo campo, no dos.
function aInputDatetimeLocal(valor) {
  if (!valor) return "";
  const d = valor?.toDate ? valor.toDate() : new Date(valor);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
const VACIO_HIJO = { madreId: "", lote: "", fechaPreparacion: "", volumenAlicuota: "", volumenDiluyente: "", actividadMedida: "", unidadActividadMedida: "uci" };

// Texto del remanente (28/11, corrección de saldo con anulaciones) -- hasta
// que el listener de anulaciones de esta pantalla entregue su primer
// snapshot, el remanente calculado podría estar de más (una extracción
// anulada todavía contando) -- mejor mostrar "Verificando..." que un número
// mal calculado sin aviso. Si el listener falló, un aviso explícito en vez
// de inventar un número. El agrupamiento vigente/decaído en sí NO se
// bloquea por esto (decisión de Pablo) -- sólo el NÚMERO mostrado.
function textoRemanente(valor, estadoAnulaciones, formato) {
  if (estadoAnulaciones === "error") return <span className="text-red-600" title="No se pudo verificar qué extracciones están anuladas -- recargá la página.">Error</span>;
  if (estadoAnulaciones === "verificando") return <span className="text-gray-400">Verificando...</span>;
  return formato(valor);
}

// Badge de estado de una cápsula (disponible/usada, estadoCapsula() ya
// calculado en _estadoCapsula) -- compartido entre desktop/mobile.
function BadgeEstadoCapsula({ estado }) {
  return <Badge color={estado === "usada" ? "gray" : "green"}>{estado === "usada" ? "Usada" : "Disponible"}</Badge>;
}

// Una fila por vial, compartida entre vigentes y el grupo plegado "Ver
// anteriores" (9/11) -- sólo cambia el prop `decaido` (badge "Decaído" +
// Vol. restante "—" si no se leyó dato real, ver TabStockViales#decaidos).
// flagOn (Etapa 3b-1, stock madre/hijo): con la bandera apagada, mostrarCategoria
// y esLegado se resuelven como si el campo `forma` no existiera -- la fila
// queda IDÉNTICA a como era antes de esta etapa, sin importar qué tenga
// guardado el documento real. La rama de cápsula (v.forma==='capsula') es
// la única excepción: no depende de la bandera, porque evitar que
// Vol.inicial/Vol.restante (NaN sin volumenInicial) se muestren es una
// cuestión de no romper la pantalla, no una de visibilidad de feature.
function FilaVialDesktop({ v, anulacion, catalogo, onClick, decaido = false, estadoAnulaciones, flagOn }) {
  const diasVenc = v.fechaVencimiento ? diasV(v.fechaVencimiento) : null;
  const esLegado = flagOn && esVialLegado(v);
  const mostrarCategoria = !flagOn || esLegado;
  if (v.forma === "capsula") {
    return (
      <tr className={`border-b border-gray-50 last:border-0 hover:bg-gray-50/30 cursor-pointer ${anulacion ? "opacity-50" : ""}`} onClick={onClick}>
        <td className="px-3 py-2.5 font-semibold text-gray-800 text-xs font-mono">
          {v.lote}
          {anulacion && <div className="text-xs text-orange-500 font-semibold">ANULADO: {anulacion.motivo}</div>}
        </td>
        <td className="px-3 py-2.5"><Badge color="purple">Cápsula</Badge></td>
        <td className="px-3 py-2.5 text-xs text-gray-600">{catalogo.sedes[v.sedeId]?.short || "—"}</td>
        <td className="px-3 py-2.5 text-xs text-gray-500">{fmtTs(v.fechaCalibracion)}</td>
        <td className="px-3 py-2.5 text-xs text-gray-700">{v.actividadCalibrada} mCi</td>
        <td className="px-3 py-2.5" colSpan={3}><BadgeEstadoCapsula estado={v._estadoCapsula} /></td>
        <td className="px-3 py-2.5 text-xs"><span className="text-gray-300">—</span></td>
        <td className="px-3 py-2.5 text-right text-xs text-blue-600 font-semibold">Ver →</td>
      </tr>
    );
  }
  return (
    <tr className={`border-b border-gray-50 last:border-0 hover:bg-gray-50/30 cursor-pointer ${anulacion ? "opacity-50" : ""}`} onClick={onClick}>
      <td className="px-3 py-2.5 font-semibold text-gray-800 text-xs font-mono">
        {v.lote}
        {anulacion && <div className="text-xs text-orange-500 font-semibold">ANULADO: {anulacion.motivo}</div>}
      </td>
      <td className="px-3 py-2.5 flex items-center gap-1">
        {mostrarCategoria && <Badge color={CATEGORIA_VIAL_LABEL[categoriaVial(v)].color}>{CATEGORIA_VIAL_LABEL[categoriaVial(v)].label}</Badge>}
        {esLegado && <Badge color="teal">Legado</Badge>}
        {decaido && <Badge color="gray">Decaído</Badge>}
      </td>
      <td className="px-3 py-2.5 text-xs text-gray-600">{catalogo.sedes[v.sedeId]?.short || "—"}</td>
      <td className="px-3 py-2.5 text-xs text-gray-500">{fmtTs(v.fechaCalibracion)}</td>
      <td className="px-3 py-2.5 text-xs text-gray-700">{v.actividadCalibrada} mCi</td>
      <td className="px-3 py-2.5 text-xs text-gray-700">{v.volumenInicial} mL</td>
      <td className="px-3 py-2.5 text-xs text-gray-700">
        {textoRemanente(v._remanente.volumenRestante, estadoAnulaciones, (val) => (val == null ? "—" : `${val.toFixed(1)} mL`))}
      </td>
      <td className="px-3 py-2.5">
        {textoRemanente(v._remanente.actividadRestante, estadoAnulaciones, (val) => (
          <><span className="font-bold text-blue-700 text-sm">{val.toFixed(1)}</span><span className="text-xs text-gray-400 ml-1">mCi</span></>
        ))}
      </td>
      <td className="px-3 py-2.5 text-xs">
        {/* Sólo informativa (decisión de Pablo, 9/11) -- nunca determina
            "Decaído", nunca oculta ni deshabilita nada. */}
        {diasVenc == null ? <span className="text-gray-300">—</span>
          : diasVenc < 0 ? <Badge color="red">Vencido</Badge>
          : diasVenc <= 5 ? <Badge color="orange">Vence {diasVenc}d</Badge>
          : <span className="text-gray-500">{fmtF(v.fechaVencimiento)}</span>}
      </td>
      <td className="px-3 py-2.5 text-right text-xs text-blue-600 font-semibold">Ver →</td>
    </tr>
  );
}

function FilaVialMobile({ v, anulacion, catalogo, onClick, decaido = false, estadoAnulaciones, flagOn }) {
  const esLegado = flagOn && esVialLegado(v);
  const mostrarCategoria = !flagOn || esLegado;
  if (v.forma === "capsula") {
    return (
      <button onClick={onClick} className={`w-full text-left p-4 flex flex-col gap-1.5 ${anulacion ? "opacity-50" : ""}`}>
        <div className="flex items-center justify-between gap-2">
          <span className="font-semibold text-gray-800 text-sm font-mono">{v.lote}</span>
          <span className="text-xs text-blue-600 font-semibold">Ver →</span>
        </div>
        <div className="flex items-center gap-1">
          <Badge color="purple">Cápsula</Badge>
          <BadgeEstadoCapsula estado={v._estadoCapsula} />
        </div>
        <div className="text-xs text-gray-500">{catalogo.sedes[v.sedeId]?.short || "—"} · Calibrado {fmtTs(v.fechaCalibracion)}</div>
        <div className="text-xs text-gray-700">{v.actividadCalibrada} mCi (etiqueta)</div>
        {anulacion && <div className="text-xs text-orange-500 font-semibold">ANULADO: {anulacion.motivo}</div>}
      </button>
    );
  }
  return (
    <button onClick={onClick} className={`w-full text-left p-4 flex flex-col gap-1.5 ${anulacion ? "opacity-50" : ""}`}>
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold text-gray-800 text-sm font-mono">{v.lote}</span>
        <span className="text-xs text-blue-600 font-semibold">Ver →</span>
      </div>
      <div className="flex items-center gap-1">
        {mostrarCategoria && <Badge color={CATEGORIA_VIAL_LABEL[categoriaVial(v)].color}>{CATEGORIA_VIAL_LABEL[categoriaVial(v)].label}</Badge>}
        {esLegado && <Badge color="teal">Legado</Badge>}
        {decaido && <Badge color="gray">Decaído</Badge>}
      </div>
      <div className="text-xs text-gray-500">{catalogo.sedes[v.sedeId]?.short || "—"} · Calibrado {fmtTs(v.fechaCalibracion)}</div>
      <div className="text-xs text-gray-700">
        Restante: {textoRemanente(v._remanente.actividadRestante, estadoAnulaciones, (val) => <span className="font-bold text-blue-700">{val.toFixed(1)} mCi</span>)}
        {estadoAnulaciones === "ok" && v._remanente.volumenRestante != null && <> en {v._remanente.volumenRestante.toFixed(1)} mL</>}
      </div>
      {anulacion && <div className="text-xs text-orange-500 font-semibold">ANULADO: {anulacion.motivo}</div>}
    </button>
  );
}

// Stock de viales I-131 -- Parte A del "espacio de cálculo": digitaliza la
// planilla "Yodo-131 Recibido" en papel. Toda la pestaña (lectura y
// escritura) queda gateada por accesoTerapiaI131 desde el wrapper
// (VistaTerapiaI131.jsx) y respaldado server-side (ver esTipoStockI131 en
// firestore.rules) -- es inventario de material controlado, no un registro
// de atención puntual como el resto de Gestión I-131.
export function TabStockViales({ catalogo, usuario, esAdmin, onToast }) {
  const [viales, setViales] = useState([]);
  const [anulacionesRaw, setAnulacionesRaw] = useState([]);
  // anulacionesCargadas/anulacionesError (28/11, corrección de saldo):
  // mismo patrón que e7985c6 -- hasta que el listener entregue su primer
  // snapshot, el remanente calculado podría estar de más (ver
  // textoRemanente). Se resetean a false cada vez que cambia sedeEfectiva
  // (mismo useEffect de abajo) -- auditar otra sede espera SU propio
  // primer snapshot, no hereda el de la sede anterior.
  const [anulacionesCargadas, setAnulacionesCargadas] = useState(false);
  const [anulacionesError, setAnulacionesError] = useState(false);
  // Sólo para el índice inverso extraccionId -> acta de dosis (ver
  // extraccionesVinculadas más abajo) -- este vínculo se guarda en Libro 2
  // (TabPacientes.jsx), acá sólo se lee para mostrarlo del lado de Parte A.
  const [ablativaI131, setAblativaI131] = useState([]);
  const [dosisI131, setDosisI131] = useState([]);
  const [dosisBarridoI131, setDosisBarridoI131] = useState([]);
  // Commit 2b, Paso 2 (12/12, aprobado por Pablo) -- mismo motivo que los
  // 3 de arriba: Captación/Centellograma/Captación y Centellograma ahora
  // también pueden traer extraccionId (vial hijo), y "Extracciones de
  // este vial" tiene que mostrar ese vínculo igual que ya muestra el de
  // Libro 2. <10 actas/semana, sólo Sede Central (confirmado por Pablo) --
  // 3 listeners más, costo insignificante.
  const [captacionI131, setCaptacionI131] = useState([]);
  const [centellogramaI131, setCentellogramaI131] = useState([]);
  const [captCentellogramaI131, setCaptCentellogramaI131] = useState([]);
  const [mAnular, setMAnular] = useState(null);
  // Ver comentario largo equivalente en TabPacientes.jsx.
  const sedeEfectiva = esAdmin ? usuario.sedeAuditando : usuario.sede;
  const [filtroCategoria, setFiltroCategoria] = useState("");
  const [vialSeleccionadoId, setVialSeleccionadoId] = useState(null);
  const [mostrarFormVial, setMostrarFormVial] = useState(false);
  const [formVial, setFormVial] = useState(VACIO_VIAL);
  const [guardandoVial, setGuardandoVial] = useState(false);
  // Confirmación obligatoria del form legado (Etapa 3b-1) -- sólo exigida
  // con la bandera prendida (ver guardarVial más abajo); con la bandera
  // apagada este state existe pero nunca se consulta, así que el form
  // legado se comporta IDÉNTICO a hoy.
  const [confirmoLegado, setConfirmoLegado] = useState(false);
  // Stock madre/hijo (Etapa 3b-1) -- form nuevo, "+ Nuevo stock madre".
  const [mostrarFormMadre, setMostrarFormMadre] = useState(false);
  const [formMadre, setFormMadre] = useState(VACIO_MADRE);
  const [guardandoMadre, setGuardandoMadre] = useState(false);
  // Stock madre/hijo (Etapa 3b-2a) -- form nuevo, "Preparar stock hijo".
  const [mostrarFormHijo, setMostrarFormHijo] = useState(false);
  const [formHijo, setFormHijo] = useState(VACIO_HIJO);
  const [guardandoHijo, setGuardandoHijo] = useState(false);
  // "Ver anteriores" (decaídos) -- plegado por defecto, SIN persistir la
  // preferencia (decisión de Pablo, 9/11): vuelve a plegarse en cada visita.
  const [mostrarAnteriores, setMostrarAnteriores] = useState(false);
  const ahora = useAhoraAlVolverVisible();
  // D6 (stock madre/hijo): con la bandera apagada, TODO lo nuevo de esta
  // etapa queda invisible/inactivo -- un solo booleano leído una vez por
  // render, nunca recalculado por fila (ver FilaVialDesktop/Mobile, que lo
  // reciben como prop en vez de leer la bandera cada una).
  const flagOn = vialMadreHijoHabilitada();

  // Ajuste A (9/11): listenActasSinLimite, NO listenActas -- los viales de
  // I-131 entran pocos por semana (confirmado con Pablo), así que el límite
  // de 150 acá era puro bug, no una optimización real: un vial viejo (fuera
  // de las 150 actas i131_vial más recientes de la sede) desaparecía del
  // listado principal Y de "Combinar viales" sin aviso. Con "Ver anteriores"
  // (más abajo) prometiendo acceso a TODO el historial, hacía falta
  // corregir esto primero -- un listado "completo" que en realidad sigue
  // limitado a 150 sería mentira.
  useEffect(() => { if (sedeEfectiva) return listenActasSinLimite("i131_vial", setViales, { sedeId: sedeEfectiva }); }, [sedeEfectiva]);
  useEffect(() => { if (sedeEfectiva) return listenActas("i131_ablativa", setAblativaI131, { sedeId: sedeEfectiva }); }, [sedeEfectiva]);
  useEffect(() => { if (sedeEfectiva) return listenActas("i131_dosis", setDosisI131, { sedeId: sedeEfectiva }); }, [sedeEfectiva]);
  useEffect(() => { if (sedeEfectiva) return listenActas("i131_dosis_barrido", setDosisBarridoI131, { sedeId: sedeEfectiva }); }, [sedeEfectiva]);
  useEffect(() => { if (sedeEfectiva) return listenActas("i131_captacion", setCaptacionI131, { sedeId: sedeEfectiva }); }, [sedeEfectiva]);
  useEffect(() => { if (sedeEfectiva) return listenActas("i131_centellograma", setCentellogramaI131, { sedeId: sedeEfectiva }); }, [sedeEfectiva]);
  useEffect(() => { if (sedeEfectiva) return listenActas("i131_captacion_centellograma", setCaptCentellogramaI131, { sedeId: sedeEfectiva }); }, [sedeEfectiva]);
  useEffect(() => {
    if (!sedeEfectiva) return undefined;
    setAnulacionesCargadas(false); setAnulacionesError(false);
    return listenAnulacionesActas(
      (datos) => { setAnulacionesRaw(datos); setAnulacionesCargadas(true); },
      { sedeId: sedeEfectiva },
      () => setAnulacionesError(true)
    );
  }, [sedeEfectiva]);
  // Para las 2 columnas de remanente (ver textoRemanente) y para
  // VialDetalle (más abajo) -- "ok" sólo una vez que el listener de
  // anulaciones de ESTA pantalla confirmó su primer snapshot.
  const estadoAnulaciones = anulacionesError ? "error" : !anulacionesCargadas ? "verificando" : "ok";

  const anulaciones = useMemo(() => new Map(anulacionesRaw.map((a) => [a.anulaId, a])), [anulacionesRaw]);
  // Índice inverso extraccionId -> acta de dosis (Libro 2) -- el vínculo en
  // sí vive del otro lado (dosisActa.extraccionId), acá sólo se arma el
  // mapa para mostrarlo en "Extracciones de este vial". Una acta anulada no
  // cuenta como vínculo vigente (ver mismo criterio en TabPacientes.jsx#
  // extraccionesYaVinculadasIds).
  const extraccionesVinculadas = useMemo(() => {
    const todas = [...ablativaI131, ...dosisI131, ...dosisBarridoI131, ...captacionI131, ...centellogramaI131, ...captCentellogramaI131];
    return new Map(todas.filter((a) => a.extraccionId && !anulaciones.has(a.id)).map((a) => [a.extraccionId, a]));
  }, [ablativaI131, dosisI131, dosisBarridoI131, captacionI131, centellogramaI131, captCentellogramaI131, anulaciones]);

  const vialesPropios = useMemo(() => viales.filter((v) => !sedeEfectiva || v.sedeId === sedeEfectiva), [viales, sedeEfectiva]);

  // Paso 1, GRATIS (sin leer ninguna extracción) -- ver decaidoPorTeorica,
  // decaimientoI131.js, para la demostración de por qué esto nunca da un
  // falso "vigente". La mayoría de los viales viejos se resuelven acá,
  // cero lecturas.
  const candidatosVigentesPorTeorica = useMemo(
    () => vialesPropios.filter((v) => !decaidoPorTeorica(v, ahora)),
    [vialesPropios, ahora]
  );

  // Ventana de tiempo (ajuste C: 1 día de margen) desde la calibración MÁS
  // VIEJA entre los candidatos vigentes -- ninguna extracción de ESOS
  // viales puede tener fecha anterior a la propia calibración del vial
  // (ver demostración completa en el reporte de la Fase 1). null si no hay
  // ningún candidato -- ahí no hace falta ninguna lectura de extracciones.
  const fechaMinimaVigentes = useMemo(() => {
    if (candidatosVigentesPorTeorica.length === 0) return null;
    const minima = candidatosVigentesPorTeorica.reduce((min, v) => {
      const f = aFecha(v.fechaCalibracion);
      return !min || f < min ? f : min;
    }, null);
    return fechaMenosMargenDias(minima);
  }, [candidatosVigentesPorTeorica]);

  // Ajuste E: listener en vivo (onSnapshot vía useActasDesdeFecha), NUNCA
  // getDocs -- esta lista alimenta "Combinar viales" y el remanente en
  // pantalla; si otra sesión extrae mientras esta pantalla está abierta,
  // tiene que reflejarse sola. Acotada por TIEMPO, sin límite de cantidad --
  // inmune al bug de la ventana de 150 (ver reporte de la Fase 1).
  const extraccionesVigentes = useActasDesdeFecha("i131_extraccion", { sedeId: sedeEfectiva, desde: fechaMinimaVigentes });
  // Corrección de saldo (28/11, Pablo): una extracción ANULADA es siempre un
  // error de carga -- la dosis real salió por la recarga, no por la
  // anulada, así que la anulada nunca debe descontar del saldo. Filtrado
  // ACÁ (no en decaimientoI131.js, que no se toca) para que volumenExtraidoDe/
  // estadoDecaimientoVial reciban la lista ya correcta sin cambiar su firma.
  // extraccionesVigentes (SIN filtrar) sigue yendo tal cual a VialDetalle
  // como prop `extracciones` -- esa pantalla necesita las anuladas también,
  // para seguir mostrándolas tachadas en "Extracciones de este vial"
  // (ver VialDetalle.jsx, que hace su propio filtrado para el cálculo).
  const extraccionesVigentesNoAnuladas = useMemo(
    () => extraccionesVigentes.filter((e) => !anulaciones.has(e.id)),
    [extraccionesVigentes, anulaciones]
  );

  // "Preparar stock hijo" (Etapa 3b-2a) -- candidatos a madre: SOLO forma
  // 'solucion' (nunca cápsula, nunca legado -- esVialLegado(v) es true
  // cuando falta `forma`, así que ya queda afuera con el !v.madreId de al
  // lado no hace falta repetirlo) y SIN madreId propio (D5: un hijo no
  // puede ser madre de otro) y no anulado. Vencido NO se filtra acá --
  // sigue siendo elegible, el aviso (sin bloqueo) se muestra aparte una
  // vez elegido.
  const madresDisponibles = useMemo(
    () => vialesPropios.filter((v) => v.forma === "solucion" && !v.madreId && !anulaciones.has(v.id)),
    [vialesPropios, anulaciones]
  );
  const madreSeleccionada = useMemo(
    () => madresDisponibles.find((m) => m.id === formHijo.madreId) || null,
    [madresDisponibles, formHijo.madreId]
  );
  // D4 (solo pantalla): saldo en mL del madre, mismo cálculo que ya usa
  // VialDetalle.jsx para cualquier vial (volumenExtraidoDe +
  // extraccionesVigentesNoAnuladas, que YA cuenta las preparaciones --
  // son i131_extraccion con mlExtraidos como cualquier otra).
  const volumenRestanteMadre = useMemo(() => {
    if (!madreSeleccionada) return null;
    return Math.max(0, madreSeleccionada.volumenInicial - volumenExtraidoDe(madreSeleccionada.id, extraccionesVigentesNoAnuladas));
  }, [madreSeleccionada, extraccionesVigentesNoAnuladas]);

  // Paso 2: de los candidatos "vigentes por teórica", cuáles son REALMENTE
  // vigentes una vez descontadas las extracciones de verdad -- acá sí puede
  // aparecer un decaído de más (teórica alta pero mucho volumen ya
  // extraído). vigentes/decaidos quedan con viales "enriquecidos"
  // (_remanente) para no recalcular de nuevo en el render.
  const { vigentes, decaidos } = useMemo(() => {
    const vig = [], dec = [];
    vialesPropios.forEach((v) => {
      // Cápsula (Etapa 3b-1, ajuste 29/11): estado binario (estadoCapsula(),
      // ya probado en Etapa 3a) para decidir USADA -> "Ver anteriores";
      // decaidoPorTeorica (mismo criterio que cualquier vial -- sólo usa
      // actividadCalibrada/fechaCalibracion, nunca volumen, así que es
      // seguro correrlo acá) para DISPONIBLE vieja -> "Ver anteriores"
      // también. NUNCA pasa por estadoDecaimientoVial (esa sí espera
      // volumenInicial, que una cápsula no tiene -- firestore.rules lo
      // prohíbe, Etapa 1): el `return` de abajo sigue cortando antes de
      // llegar a esa función, así que nunca hay NaN. anulacionesCargadas:
      // mientras el listener de anulaciones no entregó su primer snapshot,
      // NO se mueve por "usada" (estadoCapsula podría estar calculando
      // sobre un Map de anulaciones todavía vacío/incompleto) -- queda en
      // vigentes hasta confirmar, para no aparecer/desaparecer de golpe
      // (mismo motivo que ya gatea los NÚMEROS de saldo en viales
      // normales, acá gatea la UBICACIÓN en la lista). decaidoPorTeorica
      // NO depende de anulaciones, así que esa mitad del criterio corre
      // siempre, cargadas o no.
      if (v.forma === "capsula") {
        const estadoCaps = estadoCapsula(v.id, extraccionesVigentesNoAnuladas, anulaciones);
        const vaADecaidos = (anulacionesCargadas && estadoCaps === "usada") || decaidoPorTeorica(v, ahora);
        (vaADecaidos ? dec : vig).push({ ...v, _estadoCapsula: estadoCaps });
        return;
      }
      if (decaidoPorTeorica(v, ahora)) {
        // Decaído gratis -- no hay lectura real de SU remanente (puede
        // estar fuera de la ventana de extraccionesVigentes a propósito,
        // ver fechaMinimaVigentes). Se muestra la cota teórica (siempre
        // < umbral en esta rama) en vez de pedir una lectura sólo para una
        // fila plegada -- volumen real queda sin dato (null), nunca inventado.
        const dias = diasTranscurridos(v.fechaCalibracion, ahora);
        dec.push({ ...v, _remanente: { volumenRestante: null, actividadRestante: actividadTeorica(v.actividadCalibrada, dias), estaDecaido: true } });
        return;
      }
      const remanente = estadoDecaimientoVial(v, extraccionesVigentesNoAnuladas, ahora);
      (remanente.estaDecaido ? dec : vig).push({ ...v, _remanente: remanente });
    });
    return { vigentes: vig, decaidos: dec };
  }, [vialesPropios, extraccionesVigentesNoAnuladas, ahora, anulaciones, anulacionesCargadas]);

  // Orden detrás de la bandera (29/11, ajuste de Pablo): con la bandera
  // apagada, el listado queda EXACTAMENTE como estaba antes de este
  // cambio (por días de calibración, ascendente) -- "bandera apagada =
  // idéntico a hoy" aplica también a esta corrección chica, no sólo a las
  // pantallas nuevas de madre/hijo.
  // ordenNuevo como PARÁMETRO explícito, no por closure sobre flagOn --
  // así la función no depende de nada del scope del componente, y los
  // useMemo de abajo sólo necesitan listar flagOn (no la función en sí).
  function porCategoriaYOrden(lista, categoria, ordenNuevo) {
    const filtrada = lista.filter((v) => !categoria || categoriaVial(v) === categoria);
    return ordenNuevo
      ? filtrada.sort((a, b) => tsMillis(b.fecha) - tsMillis(a.fecha))
      : filtrada.sort((a, b) => diasTranscurridos(a.fechaCalibracion) - diasTranscurridos(b.fechaCalibracion));
  }
  const vigentesFiltrados = useMemo(() => porCategoriaYOrden(vigentes, filtroCategoria, flagOn), [vigentes, filtroCategoria, flagOn]);
  const decaidosFiltrados = useMemo(() => porCategoriaYOrden(decaidos, filtroCategoria, flagOn), [decaidos, filtroCategoria, flagOn]);

  async function confirmarAnulacion(acta, motivo) {
    try {
      await anularActaTransaction(acta, motivo, usuario);
      onToast("Registro anulado", "info", 6000);
      setMAnular(null);
    } catch (e) {
      onToast(e.message, "error");
    }
  }

  function abrirNuevoVial() {
    setFormVial({ ...VACIO_VIAL, });
    setConfirmoLegado(false);
    setMostrarFormVial(true);
  }

  // Stock madre/hijo (Etapa 3b-1).
  function abrirNuevoMadre() {
    setFormMadre(VACIO_MADRE);
    setMostrarFormMadre(true);
  }

  // Validación de la dilución (25/11, Pablo): alícuota obligatoria y > 0;
  // diluyente obligatorio, 0 ES válido -- por eso el chequeo de "falta"
  // compara contra "" (string vacío), nunca contra el valor parseado (0 es
  // falsy en JS, pero acá es un dato real, no una ausencia).
  const volumenAlicuotaOk = parseFloat(formVial.volumenAlicuota) > 0;
  const volumenDiluyenteOk = formVial.volumenDiluyente !== "" && parseFloat(formVial.volumenDiluyente) >= 0;
  const volumenTotalVial = volumenAlicuotaOk && volumenDiluyenteOk
    ? volumenTotalDilucion(parseFloat(formVial.volumenAlicuota), parseFloat(formVial.volumenDiluyente))
    : null;

  async function guardarVial() {
    // confirmoLegado sólo se exige con la bandera prendida (Etapa 3b-1) --
    // con la bandera apagada este form es, bit a bit, el de siempre: sin
    // checkbox, sin este chequeo adicional.
    if (!formVial.lote.trim() || !formVial.fechaCalibracion || !formVial.actividadCalibrada || !volumenAlicuotaOk || !volumenDiluyenteOk) return;
    if (flagOn && !confirmoLegado) return;
    setGuardandoVial(true);
    try {
      await addActaI131Vial({
        sedeId: usuario.sede, sedeNombre: catalogo.sedes[usuario.sede]?.nombre,
        lote: formVial.lote.trim(), categoria: formVial.categoria,
        fechaCalibracion: new Date(formVial.fechaCalibracion),
        actividadCalibrada: parseFloat(formVial.actividadCalibrada) || 0,
        // volumenInicial sigue siendo el TOTAL, como siempre (no se toca
        // decaimientoI131.js ni se reinterpreta nada para los 13 viales ya
        // cargados) -- volumenAlicuota/volumenDiluyente se agregan aparte,
        // sólo para poder reconstruir el detalle de la dilución en pantalla
        // (ver VialDetalle.jsx). La regla de i131_vial (firestore.rules)
        // exige los campos de siempre nada más -- no usa hasOnly(), así que
        // acepta estos 2 campos extra sin tocar nada ahí.
        volumenInicial: volumenTotalVial,
        volumenAlicuota: parseFloat(formVial.volumenAlicuota),
        volumenDiluyente: parseFloat(formVial.volumenDiluyente),
        fechaVencimiento: formVial.fechaVencimiento || null,
        usuarioNombre: usuario.nombre, usuarioEmail: usuario.email, observacion: formVial.obs.trim(),
      });
      onToast("Vial registrado");
      setMostrarFormVial(false);
      setFormVial(VACIO_VIAL);
    } catch (e) {
      onToast(e.message || "No se pudo registrar el vial", "error");
    } finally {
      setGuardandoVial(false);
    }
  }

  // Stock madre/hijo (Etapa 3b-1) -- un stock madre es LO QUE LLEGA: sin
  // alícuota/diluyente (eso es la dilución del stock hijo, Etapa 3b-2) y
  // sin selector de categoría (construirPayloadMadreSolucion/Capsula
  // fuerzan 'terapeutico' siempre). volumenInicial sólo se pide/valida
  // para forma 'solucion' -- 'capsula' nunca lo pide.
  const madreVolumenOk = formMadre.forma !== "solucion" || (formMadre.volumenInicial !== "" && parseFloat(formMadre.volumenInicial) > 0);

  async function guardarStockMadre() {
    if (!formMadre.lote.trim() || !formMadre.fechaCalibracion || !formMadre.actividadCalibrada || !formMadre.proveedor.trim() || !madreVolumenOk) return;
    setGuardandoMadre(true);
    try {
      const datosBase = {
        sedeId: usuario.sede, sedeNombre: catalogo.sedes[usuario.sede]?.nombre, usuarioEmail: usuario.email,
        // Proveedor en MAYÚSCULAS (29/11, pedido de Pablo) -- normalizado
        // al GUARDAR, nunca reescrito en los registros ya existentes (son
        // inmutables); lo viejo en minúscula/mixto se sigue viendo igual
        // en el doc, pero VialDetalle.jsx lo muestra en mayúsculas en
        // pantalla con .toUpperCase() al leer, sin tocar el dato guardado.
        lote: formMadre.lote.trim(), proveedor: formMadre.proveedor.trim().toUpperCase(),
        fechaCalibracion: new Date(formMadre.fechaCalibracion),
        actividadCalibrada: parseFloat(formMadre.actividadCalibrada) || 0,
      };
      const payload = formMadre.forma === "capsula"
        ? construirPayloadMadreCapsula(datosBase)
        : construirPayloadMadreSolucion({ ...datosBase, volumenInicial: parseFloat(formMadre.volumenInicial) || 0 });
      await altaStockMadre(payload);
      onToast("Stock madre registrado");
      setMostrarFormMadre(false);
      setFormMadre(VACIO_MADRE);
    } catch (e) {
      onToast(e.message || "No se pudo registrar el stock madre", "error");
    } finally {
      setGuardandoMadre(false);
    }
  }

  // "Preparar stock hijo" (Etapa 3b-2a).
  function abrirNuevoHijo() {
    setFormHijo({ ...VACIO_HIJO, fechaPreparacion: aInputDatetimeLocal(new Date()) });
    setMostrarFormHijo(true);
  }

  // Mismo criterio de "falta" que el form legado (compara contra "" string
  // vacío, nunca contra el valor parseado -- 0 es falsy en JS pero acá es
  // un dato real para el diluyente).
  const alicuotaHijoOk = parseFloat(formHijo.volumenAlicuota) > 0;
  const diluyenteHijoOk = formHijo.volumenDiluyente !== "" && parseFloat(formHijo.volumenDiluyente) >= 0;
  const volumenTotalHijo = alicuotaHijoOk && diluyenteHijoOk
    ? volumenTotalDilucion(parseFloat(formHijo.volumenAlicuota), parseFloat(formHijo.volumenDiluyente))
    : null;
  // D4 (solo pantalla, 29/11): la alícuota pedida NUNCA puede exceder el
  // saldo real del madre -- a diferencia del aviso de "excede volumen" que
  // ya existe en VialDetalle.jsx (sólo avisa, no bloquea), acá Pablo pidió
  // bloqueo duro -- el guardado no pasa aunque se fuerce el click.
  const alicuotaExcedeSaldoMadre = madreSeleccionada && alicuotaHijoOk && volumenRestanteMadre != null
    && parseFloat(formHijo.volumenAlicuota) > volumenRestanteMadre;
  // Actividad calculada de la alícuota: MISMO cálculo que cualquier
  // extracción de vial hoy (calcularDesglosePorVial, decaimiento real
  // desde la calibración del madre) -- decisión 1 de Pablo, 29/11. Sólo
  // lectura, nunca se tipea.
  const desgloseHijo = madreSeleccionada && alicuotaHijoOk
    ? calcularDesglosePorVial(madreSeleccionada, parseFloat(formHijo.volumenAlicuota), ahora)
    : null;
  // actividadMedida (decisión 1): ES hijo.actividadCalibrada -- un solo
  // campo tipeado, nunca dos. Selector µCi/mCi igual que VialDetalle.jsx
  // (actividadMedida de cualquier extracción) -- default µCi, el hijo es
  // siempre diagnóstico (números chicos).
  const actividadMedidaHijoNum = parseFloat(formHijo.actividadMedida) || 0;
  const actividadMedidaHijoEnMCi = formHijo.unidadActividadMedida === "uci" ? microCiAMCi(actividadMedidaHijoNum) : actividadMedidaHijoNum;
  const diasVencimientoMadre = madreSeleccionada?.fechaVencimiento ? diasV(madreSeleccionada.fechaVencimiento) : null;
  // Fecha/hora de preparación (bloqueo duro, 29/11): nunca futura; hacia
  // atrás SOLO dentro del MISMO día que "ahora" (local) -- nunca un día
  // anterior. new Date(formHijo.fechaPreparacion) interpreta el string de
  // datetime-local en horario LOCAL (tiene componente de hora, a
  // diferencia de un "YYYY-MM-DD" puro) -- mismo criterio que guardarHijo
  // ya usa para construir fechaCalibracion.
  const fechaPreparacionDate = formHijo.fechaPreparacion ? new Date(formHijo.fechaPreparacion) : null;
  const fechaPreparacionEsFutura = !!fechaPreparacionDate && fechaPreparacionDate.getTime() > ahora.getTime();
  const fechaPreparacionEsMismoDia = !!fechaPreparacionDate
    && fechaPreparacionDate.getFullYear() === ahora.getFullYear()
    && fechaPreparacionDate.getMonth() === ahora.getMonth()
    && fechaPreparacionDate.getDate() === ahora.getDate();
  const fechaPreparacionInvalida = !!fechaPreparacionDate && (fechaPreparacionEsFutura || !fechaPreparacionEsMismoDia);

  async function guardarHijo() {
    if (!madreSeleccionada || !formHijo.lote.trim() || !formHijo.fechaPreparacion || !alicuotaHijoOk || !diluyenteHijoOk || !formHijo.actividadMedida) return;
    if (alicuotaExcedeSaldoMadre || fechaPreparacionInvalida) return;
    setGuardandoHijo(true);
    try {
      const { hijo, preparacion } = construirPayloadHijo({
        sedeId: usuario.sede, sedeNombre: catalogo.sedes[usuario.sede]?.nombre, usuarioEmail: usuario.email,
        lote: formHijo.lote.trim(), madreId: madreSeleccionada.id,
        fechaCalibracion: new Date(formHijo.fechaPreparacion),
        // Ya convertidas a mCi acá (aMCi de vialMadreHijoI131.js haría lo
        // mismo si pasáramos la unidad cruda, pero actividadMedidaHijoEnMCi
        // ya está resuelta -- unidad "mci" default, sin doble conversión).
        actividadCalibrada: actividadMedidaHijoEnMCi,
        volumenAlicuota: parseFloat(formHijo.volumenAlicuota),
        volumenDiluyente: parseFloat(formHijo.volumenDiluyente),
        actividadCalculada: desgloseHijo?.mCiCalculado ?? 0,
        actividadMedida: actividadMedidaHijoEnMCi,
      });
      await prepararHijo({ hijo, preparacion });
      onToast("Stock hijo registrado");
      setMostrarFormHijo(false);
      setFormHijo(VACIO_HIJO);
    } catch (e) {
      onToast(e.message || "No se pudo registrar el stock hijo", "error");
    } finally {
      setGuardandoHijo(false);
    }
  }

  // Del listado enriquecido (vigentes/decaidos), no de `viales` crudo -- así
  // el detalle ya sabe si el vial elegido está decaído (vialSeleccionado.
  // _remanente.estaDecaido) sin tener que recalcularlo de nuevo.
  const vialSeleccionado = vialSeleccionadoId ? [...vigentes, ...decaidos].find((v) => v.id === vialSeleccionadoId) : null;

  // Botón atrás de Android (Commit 4a, aprobado por Pablo) -- los 3
  // formularios inline de esta pantalla como niveles propios de
  // useAtrasCierraNivel. En los 3, el callback es EXACTAMENTE el mismo que
  // ya usan la X y "Cancelar" visibles del formulario (sólo
  // setMostrarFormX(false); ninguno de los 3 resetea su form ni ningún
  // estado auxiliar al cerrar -- confirmoLegado se resetea sólo al volver a
  // ABRIR el form legado, abrirNuevoVial más arriba, así que dejarlo sin
  // tocar al cerrar es el mismo comportamiento de siempre que ya tenían la
  // X y Cancelar). guardandoX como 3er argumento, mismo flag que ya
  // deshabilita su propio Cancelar visible. Los 3 hooks van ANTES del
  // early-return de vialSeleccionado (reglas de hooks) -- mientras
  // VialDetalle está abierto, un formulario que quedó abierto por debajo
  // (el usuario nunca lo cerró, sólo tocó un vial de la lista) sigue
  // "abierto" para el hook y su entrada de pila queda tal cual, debajo de
  // la que VialDetalle apila encima.
  useAtrasCierraNivel(mostrarFormVial, () => setMostrarFormVial(false), guardandoVial);
  useAtrasCierraNivel(mostrarFormMadre, () => setMostrarFormMadre(false), guardandoMadre);
  useAtrasCierraNivel(mostrarFormHijo, () => setMostrarFormHijo(false), guardandoHijo);

  // Antes esto era un `if (vialSeleccionado) return <VialDetalle .../>` --
  // un return temprano separado del resto del JSX. Eso dejaba
  // ModalAnularActa (más abajo) en una rama que el detalle de vial nunca
  // alcanzaba: tocar "Anular" ahí actualizaba el estado sin ningún error,
  // pero el modal nunca llegaba a renderizarse. Ahora todo vive en un único
  // return, con el modal siempre disponible sin importar qué vista esté
  // activa.
  if (vialSeleccionado) {
    return (
      <div className="flex flex-col gap-4">
        <VialDetalle
          vial={vialSeleccionado}
          // Cápsula (Etapa 3b-1): nunca tiene _remanente (no es volumétrico,
          // ver el push de arriba con _estadoCapsula) -- ?. evita el crash
          // real que esto tenía antes de este fix (confirmado con un test
          // de integración, no a ojo): sin esto, entrar al detalle de una
          // cápsula tiraba "Cannot read properties of undefined (reading
          // 'estaDecaido')". estaDecaido=false para cápsula no importa --
          // VialDetalle corta en su propio early-return de forma==='capsula'
          // antes de usar esta prop para nada.
          estaDecaido={vialSeleccionado._remanente?.estaDecaido}
          anulacionVial={anulaciones.get(vialSeleccionado.id)}
          // Combinar viales (más abajo, VialDetalle.jsx) ya NO ofrece
          // decaídos -- se filtra ACÁ, pasando sólo vigentes, en vez de en
          // VialDetalle (que tendría que recalcular el estado de cada uno
          // de nuevo). Ver ajuste del plan "Combinar viales sin decaídos".
          todosLosViales={vigentes.filter((v) => v.sedeId === vialSeleccionado.sedeId && !anulaciones.get(v.id))}
          // D9 (Etapa 3b-2a): todosLosViales de arriba ya viene filtrado por
          // categoriaVial (para "Combinar viales") -- un hijo es SIEMPRE
          // 'diagnostico' mientras su madre es 'terapeutico', así que ESE
          // filtro los excluye y D9 nunca encontraría a sus hijos. Este prop
          // NUEVO lleva TODOS los i131_vial de la sede (vigentes Y
          // decaídos, cualquier categoría) sin ese filtro -- sólo para que
          // VialDetalle pueda buscar "¿tiene hijos activos?" (D9); no se usa
          // para Combinar viales, que sigue intacto con todosLosViales.
          vialesSedeSinFiltrar={vialesPropios}
          extracciones={extraccionesVigentes}
          extraccionesVinculadas={extraccionesVinculadas}
          anulaciones={anulaciones}
          anulacionesCargadas={anulacionesCargadas}
          anulacionesError={anulacionesError}
          catalogo={catalogo}
          usuario={usuario}
          esAdmin={esAdmin}
          onToast={onToast}
          flagOn={flagOn}
          onVolver={() => setVialSeleccionadoId(null)}
          onAnular={(acta) => setMAnular(acta)}
        />
        {mAnular && (
          <ModalAnularActa
            acta={mAnular}
            resumen={mAnular.tipo === "i131_vial" ? `Vial ${mAnular.lote}` : `Extracción — ${mAnular.actividadCalculada != null ? mCiATextoMicroCi(mAnular.actividadCalculada) : "—"} calc.`}
            onConfirm={confirmarAnulacion}
            onClose={() => setMAnular(null)}
          />
        )}
      </div>
    );
  }

  if (esAdmin && !sedeEfectiva) {
    return (
      <div className="bg-amber-50 border border-amber-100 rounded-xl px-4 py-3 text-sm text-amber-700">
        Elegí qué sede vas a auditar en Configuración antes de ver esta sección.
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <AvisoGuiaNoOficial />

      <div className="flex flex-col md:flex-row gap-3 md:items-center md:justify-between">
        <div className="flex flex-col gap-2 md:flex-row md:items-center">
          <div className="w-full md:w-auto">
            <Sel value={filtroCategoria} onChange={(e) => setFiltroCategoria(e.target.value)}>
              <option value="">Todas las categorías</option>
              <option value="terapeutico">Sólo terapéutico</option>
              <option value="diagnostico">Sólo diagnóstico</option>
            </Sel>
          </div>
          {esAdmin && (
            <div className="w-full md:w-auto text-xs text-gray-400">
              Auditando <span className="font-semibold text-gray-600">{catalogo.sedes[sedeEfectiva]?.short || "—"}</span> · cambiar en Configuración
            </div>
          )}
        </div>
        {flagOn ? (
          <div className="flex flex-col sm:flex-row gap-2 w-full md:w-auto">
            <Btn size="sm" onClick={abrirNuevoMadre} className="w-full md:w-auto">+ Nuevo stock madre</Btn>
            <div className="flex flex-col gap-1 w-full md:w-auto">
              <Btn size="sm" variant="outline" onClick={abrirNuevoHijo} disabled={madresDisponibles.length === 0} className="w-full md:w-auto">Preparar stock hijo</Btn>
              {/* Deshabilitado, no oculto -- la técnica tiene que entender
                  POR QUÉ no puede, no sólo que el botón no está (pedido de
                  Pablo, 29/11). */}
              {madresDisponibles.length === 0 && (
                <span className="text-xs text-gray-400">Primero cargá un stock madre solución</span>
              )}
            </div>
            <Btn size="sm" variant="outline" onClick={abrirNuevoVial} className="w-full md:w-auto">Cargar vial (lote anterior al sistema madre/hijo)</Btn>
          </div>
        ) : (
          <Btn size="sm" onClick={abrirNuevoVial} className="w-full md:w-auto">+ Nuevo vial</Btn>
        )}
      </div>

      {mostrarFormMadre && (
        <div className="bg-white border border-blue-100 rounded-2xl p-5 shadow-sm">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-sm font-bold text-gray-800">Nuevo stock madre de I-131</h3>
            <button onClick={() => setMostrarFormMadre(false)} className="text-gray-400 hover:text-gray-600 rounded-lg hover:bg-gray-100 transition min-w-11 min-h-11 md:min-w-0 md:min-h-0 flex items-center justify-center">
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Sel label="Forma" value={formMadre.forma} onChange={(e) => setFormMadre((f) => ({ ...f, forma: e.target.value }))}>
              <option value="solucion">Solución</option>
              <option value="capsula">Cápsula</option>
            </Sel>
            <Input label="Lote (como viene del proveedor)" value={formMadre.lote} onChange={(e) => setFormMadre((f) => ({ ...f, lote: e.target.value }))} placeholder="Ej: 22/24 (4-17992)" />
            <Input label="Fecha y hora de calibración" type="datetime-local" value={formMadre.fechaCalibracion} onChange={(e) => setFormMadre((f) => ({ ...f, fechaCalibracion: e.target.value }))} />
            <Input label="Actividad calibrada (mCi)" type="number" min={0} step={0.1} value={formMadre.actividadCalibrada} onChange={(e) => setFormMadre((f) => ({ ...f, actividadCalibrada: e.target.value }))} placeholder="1000" />
            {/* MAYÚSCULAS mientras se tipea (29/11, Etapa B4, pedido de
                Pablo) -- lo que se VE es lo que se guarda, sin sorpresa al
                revisar después (antes sólo se normalizaba al guardar,
                TabStockViales.jsx#guardarStockMadre, igual de mayúscula al
                final pero el campo mostraba lo tipeado tal cual mientras
                tanto). */}
            <Input label="Proveedor" value={formMadre.proveedor} onChange={(e) => setFormMadre((f) => ({ ...f, proveedor: e.target.value.toUpperCase() }))} placeholder="Ej: IPEN" />
            {/* Un stock madre es LO QUE LLEGA -- volumen RECIBIDO tal cual,
                nunca calculado desde alícuota+diluyente (eso es la
                dilución del stock hijo, Etapa 3b-2). Sólo aplica a
                'solucion' -- 'capsula' no tiene ningún campo de volumen. */}
            {formMadre.forma === "solucion" && (
              <Input label="Volumen recibido (mL)" type="number" min={0} step={0.01} value={formMadre.volumenInicial} onChange={(e) => setFormMadre((f) => ({ ...f, volumenInicial: e.target.value }))} placeholder="100" />
            )}
          </div>
          <div className="flex gap-2 justify-end mt-4">
            <Btn variant="outline" onClick={() => setMostrarFormMadre(false)} disabled={guardandoMadre}>Cancelar</Btn>
            <Btn onClick={guardarStockMadre} disabled={guardandoMadre || !formMadre.lote.trim() || !formMadre.fechaCalibracion || !formMadre.actividadCalibrada || !formMadre.proveedor.trim() || !madreVolumenOk}>
              {guardandoMadre ? "Guardando..." : "Guardar stock madre"}
            </Btn>
          </div>
        </div>
      )}

      {mostrarFormHijo && (
        <div className="bg-white border border-blue-100 rounded-2xl p-5 shadow-sm">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-sm font-bold text-gray-800">Preparar stock hijo de I-131</h3>
            <button onClick={() => setMostrarFormHijo(false)} className="text-gray-400 hover:text-gray-600 rounded-lg hover:bg-gray-100 transition min-w-11 min-h-11 md:min-w-0 md:min-h-0 flex items-center justify-center">
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Sel label="Stock madre" value={formHijo.madreId} onChange={(e) => setFormHijo((f) => ({ ...f, madreId: e.target.value }))}>
              <option value="">Seleccionar...</option>
              {madresDisponibles.map((m) => <option key={m.id} value={m.id}>{m.lote}</option>)}
            </Sel>
            <Input label="Lote del stock hijo" value={formHijo.lote} onChange={(e) => setFormHijo((f) => ({ ...f, lote: e.target.value }))} placeholder="Ej: 22/24-H1" />
          </div>
          {madreSeleccionada && (
            <div className="mt-3 flex flex-col gap-1">
              <div className="text-xs text-gray-500">
                Saldo del madre: {volumenRestanteMadre == null ? "—" : <span className="font-semibold text-gray-700">{volumenRestanteMadre.toFixed(2)} mL</span>}
              </div>
              {/* Vencido: sólo aviso (decisión de Pablo, 29/11) -- nunca
                  bloquea, igual criterio que la columna "Vencimiento" del
                  listado principal. */}
              {diasVencimientoMadre != null && diasVencimientoMadre < 0 && (
                <div className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-1.5 w-fit">
                  Este stock madre está vencido. Se puede seguir usando, revisá antes de preparar.
                </div>
              )}
            </div>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-3">
            <div>
              <Input label="Fecha y hora de preparación" type="datetime-local" value={formHijo.fechaPreparacion} onChange={(e) => setFormHijo((f) => ({ ...f, fechaPreparacion: e.target.value }))} />
              {fechaPreparacionEsFutura && (
                <div className="text-xs text-red-600 mt-1">La fecha de preparación no puede ser futura.</div>
              )}
              {!fechaPreparacionEsFutura && fechaPreparacionInvalida && (
                <div className="text-xs text-red-600 mt-1">La fecha de preparación no puede ser de un día anterior a hoy.</div>
              )}
            </div>
            <Input label="Volumen alícuota del madre (mL)" type="number" min={0} step={0.01} value={formHijo.volumenAlicuota} onChange={(e) => setFormHijo((f) => ({ ...f, volumenAlicuota: e.target.value }))} placeholder="0.61" />
            <Input label="Volumen de diluyente (mL)" type="number" min={0} step={0.1} value={formHijo.volumenDiluyente} onChange={(e) => setFormHijo((f) => ({ ...f, volumenDiluyente: e.target.value }))} placeholder="100" />
            {volumenTotalHijo != null && (
              <div className="sm:col-span-2 text-xs text-gray-500">Volumen total del hijo: <span className="font-semibold text-gray-700">{volumenTotalHijo} mL</span></div>
            )}
          </div>
          {/* D4 (bloqueo duro, 29/11): a diferencia del aviso de "excede
              volumen" de VialDetalle.jsx (sólo avisa), acá el guardado NO
              pasa aunque se fuerce el click -- ver disabled de Guardar. */}
          {alicuotaExcedeSaldoMadre && (
            <div className="mt-2 text-sm text-red-600 font-semibold bg-red-50 border border-red-200 rounded-lg px-3 py-2">
              Pediste {formHijo.volumenAlicuota} mL pero el stock madre sólo tiene {volumenRestanteMadre.toFixed(2)} mL disponibles. No se puede guardar así.
            </div>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-3">
            <div className="flex flex-col gap-1">
              <div className="grid grid-cols-[1fr_auto] gap-2 items-end">
                <Input label="Actividad medida (activímetro)" type="number" min={0} step={0.01} value={formHijo.actividadMedida} onChange={(e) => setFormHijo((f) => ({ ...f, actividadMedida: e.target.value }))} placeholder="Confirmá con el activímetro" />
                <Sel value={formHijo.unidadActividadMedida} onChange={(e) => setFormHijo((f) => ({ ...f, unidadActividadMedida: e.target.value }))}>
                  <option value="uci">µCi</option>
                  <option value="mci">mCi</option>
                </Sel>
              </div>
              {formHijo.unidadActividadMedida === "uci" && formHijo.actividadMedida && (
                <span className="text-xs text-gray-400">= {actividadMedidaHijoEnMCi} mCi (queda como actividad calibrada del hijo)</span>
              )}
            </div>
            <div className="text-xs text-gray-500">
              Actividad calculada de la alícuota (decaimiento del madre): <span className="font-semibold text-gray-700">{desgloseHijo ? mCiATextoMicroCi(desgloseHijo.mCiCalculado) : "—"}</span>
            </div>
          </div>
          {/* Mismo aviso de posible error de unidad (~1000x) y de diferencia
              >15% que VialDetalle.jsx ya usa para medida vs. calculada --
              acá "calculada" es desgloseHijo.mCiCalculado en vez de
              actividadCalculadaTotal, mismo criterio. */}
          {desgloseHijo && formHijo.actividadMedida && Math.abs(actividadMedidaHijoEnMCi - desgloseHijo.mCiCalculado) > desgloseHijo.mCiCalculado * 0.15 && (
            <div className="mt-2 text-sm text-amber-700 font-semibold bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
              La actividad medida difiere del cálculo en más de un 15% ({mCiATextoMicroCi(actividadMedidaHijoEnMCi)} medido vs. {mCiATextoMicroCi(desgloseHijo.mCiCalculado)} calculado). Se guarda igual, sin ocultar la diferencia.
              {pareceErrorDeUnidad(actividadMedidaHijoEnMCi, desgloseHijo.mCiCalculado) && (
                <div className="mt-1">Parece un error de unidad: revisá si el valor está en µCi o mCi.</div>
              )}
            </div>
          )}
          <div className="flex gap-2 justify-end mt-4">
            <Btn variant="outline" onClick={() => setMostrarFormHijo(false)} disabled={guardandoHijo}>Cancelar</Btn>
            <Btn
              onClick={guardarHijo}
              disabled={guardandoHijo || !madreSeleccionada || !formHijo.lote.trim() || !formHijo.fechaPreparacion || !alicuotaHijoOk || !diluyenteHijoOk || !formHijo.actividadMedida || alicuotaExcedeSaldoMadre || fechaPreparacionInvalida}
            >
              {guardandoHijo ? "Guardando..." : "Guardar stock hijo"}
            </Btn>
          </div>
        </div>
      )}

      {mostrarFormVial && (
        <div className="bg-white border border-blue-100 rounded-2xl p-5 shadow-sm">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-sm font-bold text-gray-800">{flagOn ? "Cargar vial (lote anterior al sistema madre/hijo)" : "Nuevo vial de I-131"}</h3>
            <button onClick={() => setMostrarFormVial(false)} className="text-gray-400 hover:text-gray-600 rounded-lg hover:bg-gray-100 transition min-w-11 min-h-11 md:min-w-0 md:min-h-0 flex items-center justify-center">
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input label="Lote (como viene del proveedor)" value={formVial.lote} onChange={(e) => setFormVial((f) => ({ ...f, lote: e.target.value }))} placeholder="Ej: 22/24 (4-17992)" />
            <Sel label="Categoría" value={formVial.categoria} onChange={(e) => setFormVial((f) => ({ ...f, categoria: e.target.value }))}>
              <option value="terapeutico">Terapéutico</option>
              <option value="diagnostico">Diagnóstico (solución de captación)</option>
            </Sel>
            <Input label="Fecha y hora de calibración" type="datetime-local" value={formVial.fechaCalibracion} onChange={(e) => setFormVial((f) => ({ ...f, fechaCalibracion: e.target.value }))} />
            <Input label="Actividad calibrada (mCi)" type="number" min={0} step={0.1} value={formVial.actividadCalibrada} onChange={(e) => setFormVial((f) => ({ ...f, actividadCalibrada: e.target.value }))} placeholder="1000" />
            {/* Dilución (25/11, Pablo): se toma una alícuota del vial
                original y se diluye en agua -- toda la actividad pasa a la
                dilución. volumenInicial (lo que usa el cálculo de
                decaimiento) sigue siendo la SUMA de estos dos, nunca se
                precarga ningún default. */}
            <Input label="Volumen extraído del vial original (mL)" type="number" min={0} step={0.01} value={formVial.volumenAlicuota} onChange={(e) => setFormVial((f) => ({ ...f, volumenAlicuota: e.target.value }))} placeholder="0.61" />
            <Input label="Volumen de agua a diluir (mL)" type="number" min={0} step={0.1} value={formVial.volumenDiluyente} onChange={(e) => setFormVial((f) => ({ ...f, volumenDiluyente: e.target.value }))} placeholder="100" />
            {volumenTotalVial != null && (
              <div className="sm:col-span-2 text-xs text-gray-500">Volumen total: <span className="font-semibold text-gray-700">{volumenTotalVial} mL</span></div>
            )}
            <Input label="Fecha de vencimiento (opcional)" type="date" value={formVial.fechaVencimiento} onChange={(e) => setFormVial((f) => ({ ...f, fechaVencimiento: e.target.value }))} />
            <Input label="Observación (opcional)" value={formVial.obs} onChange={(e) => setFormVial((f) => ({ ...f, obs: e.target.value }))} placeholder="Ej: remito N°..." />
          </div>
          {flagOn && (
            <label className="flex items-start gap-2 mt-4 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2.5 cursor-pointer">
              <input type="checkbox" checked={confirmoLegado} onChange={(e) => setConfirmoLegado(e.target.checked)} className="mt-0.5 min-w-[1rem] min-h-[1rem]" />
              <span className="font-medium">Confirmo que es un lote anterior al sistema madre/hijo -- si es un lote NUEVO, usá "+ Nuevo stock madre" en vez de este formulario.</span>
            </label>
          )}
          <div className="flex gap-2 justify-end mt-4">
            <Btn variant="outline" onClick={() => setMostrarFormVial(false)} disabled={guardandoVial}>Cancelar</Btn>
            <Btn onClick={guardarVial} disabled={guardandoVial || !formVial.lote.trim() || !formVial.fechaCalibracion || !formVial.actividadCalibrada || !volumenAlicuotaOk || !volumenDiluyenteOk || (flagOn && !confirmoLegado)}>
              {guardandoVial ? "Guardando..." : "Guardar vial"}
            </Btn>
          </div>
        </div>
      )}

      <div className="bg-white rounded-2xl shadow-sm border border-gray-100">
        <div className="px-4 py-3 border-b border-gray-100 flex items-center justify-between">
          <span className="text-xs font-bold text-gray-500 uppercase tracking-wide">{flagOn ? "Stock" : "Viales"}</span>
          <Badge color="blue">{vigentesFiltrados.length}</Badge>
        </div>
        {/* Desktop: tabla. */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-sm min-w-[860px]">
            <thead>
              <tr className="border-b border-gray-100 bg-gray-50/60">
                {["Lote", "Categoría", "Sede", "Calibración", "Act. calibrada", "Vol. inicial", "Vol. restante", "Act. restante (calc.)", "Vencimiento", ""].map((h, i) => (
                  <th key={i} className="px-3 py-3 text-xs font-bold text-gray-500 uppercase tracking-wide text-left">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {vigentesFiltrados.map((v) => (
                <FilaVialDesktop key={v.id} v={v} anulacion={anulaciones.get(v.id)} catalogo={catalogo} onClick={() => setVialSeleccionadoId(v.id)} estadoAnulaciones={estadoAnulaciones} flagOn={flagOn} />
              ))}
              {mostrarAnteriores && decaidosFiltrados.map((v) => (
                <FilaVialDesktop key={v.id} v={v} anulacion={anulaciones.get(v.id)} catalogo={catalogo} onClick={() => setVialSeleccionadoId(v.id)} decaido estadoAnulaciones={estadoAnulaciones} flagOn={flagOn} />
              ))}
            </tbody>
          </table>
        </div>
        {/* Mobile: tarjeta por vial. */}
        <div className="md:hidden divide-y divide-gray-50">
          {vigentesFiltrados.map((v) => (
            <FilaVialMobile key={v.id} v={v} anulacion={anulaciones.get(v.id)} catalogo={catalogo} onClick={() => setVialSeleccionadoId(v.id)} estadoAnulaciones={estadoAnulaciones} flagOn={flagOn} />
          ))}
          {mostrarAnteriores && decaidosFiltrados.map((v) => (
            <FilaVialMobile key={v.id} v={v} anulacion={anulaciones.get(v.id)} catalogo={catalogo} onClick={() => setVialSeleccionadoId(v.id)} decaido estadoAnulaciones={estadoAnulaciones} flagOn={flagOn} />
          ))}
        </div>
        {vigentesFiltrados.length === 0 && decaidosFiltrados.length === 0 && (
          <div className="text-center py-12 text-gray-400 text-sm">{flagOn ? "Sin stock registrado todavía." : "Sin viales registrados todavía."}</div>
        )}
        {/* "Ver anteriores" (9/11) -- plegado por defecto, SIN persistir la
            preferencia. El listado nunca OCULTA un vial decaído del todo --
            siempre queda accesible (ver y anular) con un clic, sólo no
            compite visualmente con los vigentes. */}
        {decaidosFiltrados.length > 0 && (
          <div className="border-t border-gray-100 px-4 py-3">
            <button onClick={() => setMostrarAnteriores((m) => !m)} className="text-xs text-blue-600 hover:text-blue-800 font-semibold min-h-11 md:min-h-0">
              {mostrarAnteriores ? "Ocultar anteriores" : `Ver anteriores (${decaidosFiltrados.length})`}
            </button>
          </div>
        )}
      </div>

      {mAnular && (
        <ModalAnularActa
          acta={mAnular}
          resumen={mAnular.tipo === "i131_vial" ? `Vial ${mAnular.lote}` : `Extracción — ${mAnular.actividadCalculada != null ? mCiATextoMicroCi(mAnular.actividadCalculada) : "—"} calc.`}
          onConfirm={confirmarAnulacion}
          onClose={() => setMAnular(null)}
        />
      )}
    </div>
  );
}
