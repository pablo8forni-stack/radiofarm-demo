import { useEffect, useMemo, useState } from "react";
import { Badge } from "../../components/ui/Badge.jsx";
import { Btn } from "../../components/ui/Btn.jsx";
import { Input } from "../../components/ui/Input.jsx";
import { Sel } from "../../components/ui/Sel.jsx";
import { fmtF, fmtTs, hoy, fmtFechaISO } from "../../helpers/formato.js";
import { addActaI131Extraccion, actasDesdeFecha, usarCapsula } from "../../services/firestore/actas.js";
import { diasTranscurridos, actividadRestante, volumenExtraidoDe, calcularDesglosePorVial, fechaMenosMargenDias } from "../../helpers/decaimientoI131.js";
import { DesgloseCalculo, AvisoGuiaNoOficial } from "./DesgloseCalculo.jsx";
import { CurvaDecaimiento } from "./CurvaDecaimiento.jsx";
import { CATEGORIA_VIAL_LABEL, categoriaVial, esVialLegado, TIPO_LABEL_I131 } from "../../constants/tipoI131.js";
import { mCiATextoMicroCi, microCiAMCi, pareceErrorDeUnidad } from "../../helpers/unidadesI131.js";
import { estadoCapsula, calcularCapsulaOficial, validarRangoFechaAdministracionCapsula } from "../../helpers/capsulaI131.js";

const LINEA_VACIA = () => ({ vialId: "", ml: "" });

// Detalle de la dilución (25/11, Pablo) -- SOLO si el vial tiene los 2
// campos nuevos (volumenAlicuota/volumenDiluyente); los viales viejos (los
// 13 ya cargados, y cualquiera sembrado directo sin estos campos) no tienen
// nada que mostrar acá, se ven igual que siempre. Nunca recalcula el total
// -- vial.volumenInicial ya es la suma guardada (ver TabStockViales#guardarVial).
function detalleDilucion(v) {
  if (v.volumenAlicuota == null || v.volumenDiluyente == null) return null;
  return `${v.volumenAlicuota} + ${v.volumenDiluyente} de dilución`;
}

// Detalle de un vial: desglose transparente del cálculo, curva de
// decaimiento sin tope fijo, y el formulario de extracción -- que soporta
// combinar mL de varios viales en una sola extracción (caso real relevado:
// "completan 150 mCi con lote 241"). El aviso de "guía, no reemplaza al
// activímetro" va siempre visible acá, no en un modal que se cierra y se
// olvida.
//
// estaDecaido (9/11, ajuste B del plan): el vial decaído NO está cubierto
// por la ventana de "vigentes" del padre (TabStockViales.jsx, a propósito --
// ver fechaMinimaVigentes ahí) -- `extracciones` (prop) puede no incluir ni
// una sola extracción de ESTE vial si decayó hace mucho. Por eso, sólo para
// este caso, se pide acá mismo el historial COMPLETO una vez al abrir el
// detalle (getDocs, no listener -- "a pedido", nada debería seguir
// extrayendo de un vial decaído). `todosLosViales` (para Combinar viales) ya
// llega filtrado a vigentes desde el padre -- un vial decaído nunca se
// ofrece para combinar, pero la línea 0 (el vial actual) sigue siendo él
// mismo sin importar si está en esa lista o no.
export function VialDetalle({ vial, estaDecaido, anulacionVial, todosLosViales, vialesSedeSinFiltrar = [], extracciones, extraccionesVinculadas, anulaciones, anulacionesCargadas, anulacionesError, catalogo, usuario, esAdmin, onToast, flagOn = false, onVolver, onAnular }) {
  // estadoAnulaciones (28/11, corrección de saldo) -- igual criterio que
  // TabStockViales.jsx#estadoAnulaciones: "ok" sólo con el primer snapshot
  // de anulaciones ya confirmado. Sólo tapa los NÚMEROS de saldo (Volumen
  // restante/Actividad restante ahora mismo) y el aviso de excedeVolumen --
  // el resto de la pantalla (combinar viales, tipear la extracción) sigue
  // funcionando igual (decisión de Pablo).
  const estadoAnulaciones = anulacionesError ? "error" : !anulacionesCargadas ? "verificando" : "ok";
  const [mostrarForm, setMostrarForm] = useState(false);
  const [lineas, setLineas] = useState([{ vialId: vial.id, ml: "" }]);
  // Selector de unidad (25/11, Pablo): el activímetro cambia de unidad según
  // la dosis -- µCi por defecto (lo más común en estas extracciones chicas),
  // mCi como alternativa. El campo guardado (actividadMedida) SIGUE siendo
  // mCi siempre -- acá sólo se guarda lo que la técnica tipeó + en qué
  // unidad, para poder convertir antes de guardar (ver actividadMedidaEnMCi).
  const [actividadMedida, setActividadMedida] = useState("");
  const [unidadActividadMedida, setUnidadActividadMedida] = useState("uci");
  const [pacienteFicha, setPacienteFicha] = useState("");
  const [obs, setObs] = useState("");
  const [guardando, setGuardando] = useState(false);
  // [] por default (no null) -- así extraccionesDeEsteVial nunca necesita
  // armar un array nuevo con `?? []` en cada render (eso disparaba el
  // useMemo de abajo de más, sin ningún cambio real de datos).
  const [extraccionesPropias, setExtraccionesPropias] = useState([]);
  const [cargandoHistorialDecaido, setCargandoHistorialDecaido] = useState(false);
  // "Usar cápsula" (Etapa 3b-2b) -- hooks declarados ACÁ (nunca en la rama
  // de cápsula más abajo, por la regla de React de no condicionar hooks),
  // aunque sólo se usen en esa rama. fechaAdminCapsula arranca en "ahora"
  // (hoy(), "YYYY-MM-DD" -- D16 default); unidadMedidaCapsula arranca en
  // µCi, mismo criterio que unidadActividadMedida de arriba.
  const [mostrarUsarCapsula, setMostrarUsarCapsula] = useState(false);
  const [fechaAdminCapsula, setFechaAdminCapsula] = useState(() => hoy());
  const [actividadMedidaCapsula, setActividadMedidaCapsula] = useState("");
  const [unidadMedidaCapsula, setUnidadMedidaCapsula] = useState("uci");
  const [motivoFechaRetroactivaCapsula, setMotivoFechaRetroactivaCapsula] = useState("");
  const [guardandoUsoCapsula, setGuardandoUsoCapsula] = useState(false);

  useEffect(() => {
    if (!estaDecaido) { setExtraccionesPropias([]); setCargandoHistorialDecaido(false); return; }
    let activo = true;
    setCargandoHistorialDecaido(true);
    actasDesdeFecha("i131_extraccion", { sedeId: vial.sedeId, desde: fechaMenosMargenDias(vial.fechaCalibracion) })
      .then((todas) => { if (activo) setExtraccionesPropias(todas); })
      // Fallar CERRADO -- sin poder confirmar el historial real, mejor
      // mostrar "sin extracciones" (y dejar ver el aviso de carga fallida más
      // abajo) que inventar un remanente de más.
      .catch(() => { if (activo) setExtraccionesPropias([]); })
      .finally(() => { if (activo) setCargandoHistorialDecaido(false); });
    return () => { activo = false; };
  }, [estaDecaido, vial.id, vial.sedeId, vial.fechaCalibracion]);

  // Vigente: usa la ventana compartida del padre (ya completa para
  // vigentes). Decaído: usa SU propio historial recién pedido -- nunca la
  // ventana de vigentes, que a propósito puede no cubrir su fecha.
  const extraccionesDeEsteVial = estaDecaido ? extraccionesPropias : extracciones;

  // Corrección de saldo (28/11, Pablo): una extracción ANULADA es siempre
  // un error de carga -- nunca debe descontar del saldo (la dosis real
  // salió por la recarga). extraccionesDeEsteVial (SIN filtrar) sigue
  // usándose para MOSTRAR la lista completa más abajo (extraccionesDelVial
  // tiene que seguir incluyendo las anuladas, tachadas) -- estas 2 versiones
  // filtradas son SOLO para los cálculos de saldo/volumen disponible.
  const extraccionesDeEsteVialVigentes = useMemo(
    () => extraccionesDeEsteVial.filter((e) => !anulaciones.has(e.id)),
    [extraccionesDeEsteVial, anulaciones]
  );
  const extraccionesPropVigentes = useMemo(
    () => extracciones.filter((e) => !anulaciones.has(e.id)),
    [extracciones, anulaciones]
  );

  const extraccionesDelVial = useMemo(
    () => extraccionesDeEsteVial.filter((e) => (e.viales || []).some((p) => p.vialId === vial.id)),
    [extraccionesDeEsteVial, vial.id]
  );

  // Guardrail sólo client-side (confirmado, sin validación server-side): al
  // combinar viales en una misma extracción, sólo se ofrecen otros de la
  // MISMA categoría que el actual -- mezclar mL de un vial terapéutico con
  // uno diagnóstico en una sola extracción no tiene sentido clínico.
  // Decaídos nunca entran acá (ver comentario de todosLosViales arriba).
  // Stock madre/hijo (Etapa 3b-1): una cápsula nunca se combina con nada
  // (no tiene mL que combinar, firestore.rules la prohíbe explícitamente)
  // -- excluida SIEMPRE, no depende de flagOn (misma lógica de
  // correctness que el resto de las guardas de cápsula de este archivo).
  const vialesParaCombinar = useMemo(
    () => todosLosViales.filter((v) => categoriaVial(v) === categoriaVial(vial) && v.forma !== "capsula"),
    [todosLosViales, vial]
  );

  // D9/D2 (Etapa 3b-2a, bloqueos solo-cliente -- firestore.rules NO los
  // refuerza, confirmado en el plan: sin forma barata de acotar el
  // conjunto de hijos/extracciones de un vial en una regla). Detrás de
  // flagOn -- a diferencia de la rama de cápsula (guarda de correctness),
  // esto es una restricción de NEGOCIO nueva: con la bandera apagada tiene
  // que bloquear exactamente como hoy (nunca). "Hijo activo" = vial con
  // madreId == este vial y sin anulación -- sólo puede haber alguno si
  // ESTE vial es un madre 'solucion' (D5 ya impide hijo-de-hijo, así que
  // ningún otro forma/madreId propio llega a tener hijos). "Extracción de
  // paciente activa" = i131_extraccion de ESTE vial que NO es su propia
  // preparación (sin hijoId) y no está anulada -- sólo tiene sentido si
  // ESTE vial ES un hijo (tiene madreId); un madre no filtra por esto.
  const hijosActivos = useMemo(() => {
    if (!flagOn || vial.forma !== "solucion" || vial.madreId) return [];
    return vialesSedeSinFiltrar.filter((v) => v.madreId === vial.id && !anulaciones.has(v.id));
  }, [flagOn, vial, vialesSedeSinFiltrar, anulaciones]);
  const extraccionesPacienteActivasDelHijo = useMemo(() => {
    if (!flagOn || !vial.madreId) return [];
    return extraccionesDelVial.filter((e) => !e.hijoId && !anulaciones.has(e.id));
  }, [flagOn, vial, extraccionesDelVial, anulaciones]);
  // Mensajes EXACTOS (29/11, Pablo) -- orden escalonado: extracciones de
  // pacientes -> hijos -> madre -> recarga. Gramática (29/11, ajuste):
  // singular/plural de "stock hijo activo(s)".
  function textoHijosActivos(n) {
    return `Este stock madre tiene ${n} stock hijo activo${n === 1 ? "" : "s"}. Para corregirlo, anulá primero las extracciones de pacientes, después los stock hijo, y recién entonces este stock madre.`;
  }
  // "Verificando" bloquea ACÁ también -- mismo criterio que ya tapa los
  // números de saldo, pero esta vez tapando la posibilidad misma de
  // anular (no sólo un número), por 2 motivos independientes que pueden
  // estar cargando a la vez: (1) anulacionesCargadas=false -- hijosActivos/
  // extraccionesPacienteActivasDelHijo podrían estar contando de más
  // mientras el Map de anulaciones todavía no tiene el primer snapshot
  // confirmado; (2) cargandoHistorialDecaido=true (ajuste 29/11, hallazgo
  // real) -- para un HIJO decaído, extraccionesDelVial viene de
  // extraccionesPropias (su propio historial completo, pedido a actasDesdeFecha,
  // ver el useEffect de arriba), que arranca en [] mientras carga -- sin
  // este chequeo, D2 evaluaría sobre un historial VACÍO durante ese
  // instante (falso negativo: dejaría anular con extracciones activas que
  // todavía no llegaron) en vez de tapar la decisión hasta tener el dato
  // real completo.
  const bloqueoAnular = !flagOn ? null
    : !anulacionesCargadas || cargandoHistorialDecaido ? "Verificando qué extracciones/stock hijo están anulados..."
    : hijosActivos.length > 0 ? textoHijosActivos(hijosActivos.length)
    : extraccionesPacienteActivasDelHijo.length > 0 ? "Este stock hijo tiene extracciones de pacientes sin anular. Anulalas primero y después anulá el stock hijo."
    : null;

  const volumenExtraido = volumenExtraidoDe(vial.id, extraccionesDeEsteVialVigentes);
  const volumenRestante = Math.max(0, vial.volumenInicial - volumenExtraido);
  const dias = diasTranscurridos(vial.fechaCalibracion);
  const actRestante = actividadRestante(vial, volumenRestante);

  function limpiarForm() {
    setLineas([{ vialId: vial.id, ml: "" }]);
    setActividadMedida(""); setUnidadActividadMedida("uci"); setPacienteFicha(""); setObs("");
  }

  // Valor realmente guardado (mCi, campo actividadMedida sin cambios de
  // nombre ni de regla) -- convertido desde µCi si ésa es la unidad
  // elegida. microCiAMCi ya redondea a 9 decimales para evitar artefactos
  // de punto flotante en lo que efectivamente queda en Firestore.
  const actividadMedidaNum = parseFloat(actividadMedida) || 0;
  const actividadMedidaEnMCi = unidadActividadMedida === "uci" ? microCiAMCi(actividadMedidaNum) : actividadMedidaNum;

  function agregarLinea() {
    setLineas((ls) => [...ls, LINEA_VACIA()]);
  }
  function quitarLinea(i) {
    setLineas((ls) => ls.filter((_, idx) => idx !== i));
  }
  function cambiarLinea(i, campo, valor) {
    setLineas((ls) => ls.map((l, idx) => (idx === i ? { ...l, [campo]: valor } : l)));
  }

  // Vista previa en vivo, un desglose por línea -- transparencia obligatoria
  // (nunca mostrar sólo el resultado). volumenDisponible de cada vial ya
  // descuenta lo extraído hasta ahora, para poder avisar si se está pidiendo
  // de más -- aviso nada más, sin bloqueo duro (ver nota en TabStockViales
  // sobre por qué no hay transacción acá).
  const previaLineas = lineas.map((l) => {
    // La línea 0 es siempre EL vial actual, exista o no en todosLosViales
    // (un vial decaído ya no aparece ahí a propósito -- ver comentario de
    // todosLosViales más arriba, pero sigue siendo el vial de esta pantalla).
    const v = l.vialId === vial.id ? vial : todosLosViales.find((x) => x.id === l.vialId);
    const ml = parseFloat(l.ml);
    if (!v || !ml || ml <= 0) return { ...l, valido: false };
    // Cada vial usa SU propia fuente de extracciones correcta: el actual
    // (línea 0) puede estar decaído y tener su propio historial completo
    // recién pedido; los combinados (líneas 1+) son siempre vigentes, ya
    // cubiertos por la ventana compartida del padre. Ambas YA excluyen
    // anuladas (ver extraccionesDeEsteVialVigentes/extraccionesPropVigentes).
    const extraccionesDeV = v.id === vial.id ? extraccionesDeEsteVialVigentes : extraccionesPropVigentes;
    const volDisponible = Math.max(0, v.volumenInicial - volumenExtraidoDe(v.id, extraccionesDeV));
    const desglose = calcularDesglosePorVial(v, ml);
    // excedeVolumen sólo se evalúa con estadoAnulaciones=="ok" -- mientras
    // no se confirmó el primer snapshot de anulaciones, volDisponible
    // podría estar de menos (una anulada todavía contando) y mostraría un
    // aviso de "excede" falso. Mejor no avisar nada que avisar mal.
    return { ...l, valido: true, vial: v, desglose, excedeVolumen: estadoAnulaciones === "ok" && ml > volDisponible, volDisponible };
  });
  const actividadCalculadaTotal = previaLineas.filter((l) => l.valido).reduce((s, l) => s + l.desglose.mCiCalculado, 0);
  const hayLineaValida = previaLineas.some((l) => l.valido);
  const hayLineaIncompleta = lineas.some((l) => !l.vialId || !l.ml);

  async function guardarExtraccion() {
    const validas = previaLineas.filter((l) => l.valido);
    if (!validas.length || !actividadMedida) return;
    setGuardando(true);
    try {
      await addActaI131Extraccion({
        sedeId: vial.sedeId,
        // Bug real (29/11, encontrado en prueba manual de Etapa 3b-2a):
        // copiar vial.sedeNombre tal cual -- si el vial no lo tiene (hoy
        // corregido en los 3 constructores de madre/hijo/cápsula, pero
        // defensivo acá también por si cualquier otro vial, viejo o
        // futuro, quedara sin el campo por el motivo que sea) -- el SDK
        // de Firestore rechaza un valor `undefined` EXPLÍCITO con
        // "Unsupported field value: undefined", antes de llegar al
        // servidor. Mismo patrón ya usado abajo para pacienteFicha
        // (spread condicional, nunca el campo con undefined a propósito).
        ...(vial.sedeNombre != null ? { sedeNombre: vial.sedeNombre } : {}),
        viales: validas.map((l) => ({ vialId: l.vialId, mlExtraidos: parseFloat(l.ml) })),
        vialIds: validas.map((l) => l.vialId),
        desglosePorVial: validas.map((l) => l.desglose),
        actividadCalculada: actividadCalculadaTotal,
        actividadMedida: actividadMedidaEnMCi,
        ...(pacienteFicha.trim() ? { pacienteFicha: pacienteFicha.trim() } : {}),
        usuarioNombre: usuario.nombre, usuarioEmail: usuario.email, observacion: obs.trim(),
      });
      onToast("Extracción registrada");
      limpiarForm();
      setMostrarForm(false);
    } catch (e) {
      onToast(e.message || "No se pudo registrar la extracción", "error");
    } finally {
      setGuardando(false);
    }
  }

  // Stock madre/hijo (Etapa 3b-1): una cápsula se muestra con SÓLO datos
  // de identificación + estado binario -- nunca el form de extracción, ni
  // "Combinar viales", ni la curva de decaimiento por volumen (todas esas
  // 3 cosas asumen volumenInicial, que una cápsula no tiene). Este early
  // return va DESPUÉS de todos los hooks (useState/useEffect/useMemo de
  // arriba, que corren igual sin importar la forma -- React no permite
  // saltearlos condicionalmente) y ANTES del JSX principal. NO depende de
  // flagOn -- es una guarda de correctness (evitar NaN en volumenRestante/
  // actRestante, nunca calculados ni mostrados acá), no de visibilidad de
  // feature; el botón "Anular" se comporta EXACTAMENTE igual que en un
  // vial de hoy (esAdmin && !anulacionVial, sin ningún bloqueo nuevo --
  // confirmado que hoy un vial con extracciones tampoco bloquea su propia
  // anulación).
  if (vial.forma === "capsula") {
    const estado = estadoCapsula(vial.id, extracciones, anulaciones);
    // Uso activo (punto C, Etapa 3b-2b) -- MISMA fuente que estadoCapsula
    // de arriba (extracciones, la prop -- nunca extraccionesDelVial/
    // propias): D8 dice que una cápsula nunca "decae" (no hay estado
    // vencida), así que estaDecaido siempre es false para una cápsula y la
    // ventana compartida del padre ya alcanza, sin pedir historial propio.
    const usoActivo = extracciones.find((e) => e.usoCapsulaDe === vial.id && !anulaciones.has(e.id));
    // Vista previa en vivo del form "Usar cápsula" -- D11 (relativo a la
    // ETIQUETA) y D16 (relativo a HOY) son chequeos INDEPENDIENTES; D11 se
    // muestra primero porque es un error de carga sobre el propio dato de
    // la etiqueta (mismo orden que el servicio, ver actas.js#usarCapsula).
    const fechaEtiquetaCapsula = fmtFechaISO(vial.fechaCalibracion);
    const oficialCapsula = fechaAdminCapsula
      ? calcularCapsulaOficial({ actividadEtiqueta: vial.actividadCalibrada, fechaEtiqueta: fechaEtiquetaCapsula, fechaAdministracion: fechaAdminCapsula })
      : null;
    const rangoCapsula = fechaAdminCapsula && !oficialCapsula?.bloqueado
      ? validarRangoFechaAdministracionCapsula({ fechaAdministracion: fechaAdminCapsula, hoy: hoy(), esAdmin, motivo: motivoFechaRetroactivaCapsula })
      : { ok: true };
    // Independiente de rangoCapsula.ok/razon a propósito -- esos dependen
    // de si YA hay un motivo válido tipeado, pero el campo de motivo tiene
    // que seguir visible mientras se tipea (si dependiera de rangoCapsula,
    // el input desaparecería apenas el primer caracter lo volviera válido).
    const esFechaPasadaCapsula = !!fechaAdminCapsula && fechaAdminCapsula < hoy();
    const actividadMedidaCapsulaNum = parseFloat(actividadMedidaCapsula) || 0;
    const actividadMedidaCapsulaEnMCi = unidadMedidaCapsula === "uci" ? microCiAMCi(actividadMedidaCapsulaNum) : actividadMedidaCapsulaNum;
    const maxFechaCapsula = fmtFechaISO(new Date(Date.now() + 3 * 86400000));

    function limpiarFormCapsula() {
      setFechaAdminCapsula(hoy()); setActividadMedidaCapsula(""); setUnidadMedidaCapsula("uci"); setMotivoFechaRetroactivaCapsula("");
    }

    async function guardarUsoCapsula() {
      if (!fechaAdminCapsula || !actividadMedidaCapsula) return;
      if (oficialCapsula?.bloqueado || !rangoCapsula.ok) return;
      setGuardandoUsoCapsula(true);
      try {
        await usarCapsula(vial.id, {
          fechaAdministracion: fechaAdminCapsula,
          actividadMedida: actividadMedidaCapsulaNum, unidadActividadMedida: unidadMedidaCapsula,
          sedeId: vial.sedeId, usuarioEmail: usuario.email,
          esAdmin, motivo: motivoFechaRetroactivaCapsula,
        });
        onToast("Uso de cápsula registrado");
        limpiarFormCapsula();
        setMostrarUsarCapsula(false);
      } catch (e) {
        onToast(e.message || "No se pudo registrar el uso de la cápsula", "error");
      } finally {
        setGuardandoUsoCapsula(false);
      }
    }

    return (
      <div className="flex flex-col gap-4">
        <div className="flex items-center gap-2">
          <button onClick={onVolver} className="text-xs text-blue-600 hover:text-blue-800 font-semibold flex items-center gap-1 min-h-11 md:min-h-0">
            {flagOn ? "← Volver a stock" : "← Volver a viales"}
          </button>
        </div>
        <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-5">
          <div className="flex items-start justify-between gap-3 mb-3">
            <div>
              <div className="flex items-center gap-2">
                <span className="font-mono font-bold text-gray-800 text-lg">{vial.lote}</span>
                <Badge color="purple">Cápsula</Badge>
                <Badge color={estado === "usada" ? "gray" : "green"}>{estado === "usada" ? "Usada" : "Disponible"}</Badge>
              </div>
              <div className="text-xs text-gray-400">{catalogo.sedes[vial.sedeId]?.short || "—"}</div>
            </div>
            {esAdmin && !anulacionVial && (
              <button onClick={() => onAnular(vial)} className="text-xs text-orange-500 hover:text-orange-700 font-semibold px-2 py-1 rounded-lg hover:bg-orange-50 transition min-h-11 md:min-h-0">
                {flagOn ? "Anular stock" : "Anular vial"}
              </button>
            )}
          </div>
          {anulacionVial && (
            <div className="text-xs text-orange-500 font-semibold mb-3">ANULADO: {anulacionVial.motivo}</div>
          )}
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
            <div><div className="text-gray-400">Calibración</div><div className="font-semibold text-gray-700">{fmtTs(vial.fechaCalibracion)}</div></div>
            <div><div className="text-gray-400">Actividad calibrada</div><div className="font-semibold text-gray-700">{vial.actividadCalibrada} mCi</div></div>
            {/* .toUpperCase() en LECTURA (29/11, Pablo) -- el guardado ya
                normaliza a mayúsculas (TabStockViales.jsx#guardarStockMadre),
                pero un registro viejo (antes de este cambio) puede seguir
                teniendo el dato en minúscula/mixto -- nunca se reescribe,
                sólo se muestra uniforme. */}
            <div><div className="text-gray-400">Proveedor</div><div className="font-semibold text-gray-700">{vial.proveedor ? vial.proveedor.toUpperCase() : "—"}</div></div>
          </div>
        </div>

        {/* "Usar cápsula"/uso registrado (Etapa 3b-2b) -- detrás de flagOn,
            a diferencia de la tarjeta de arriba (guarda de correctness,
            siempre visible): esto es FEATURE nueva, con la bandera apagada
            la pantalla queda idéntica a como estaba antes de esta etapa. */}
        {flagOn && (
          <>
            {usoActivo ? (
              <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-5">
                <div className="flex items-center justify-between mb-3">
                  <span className="text-xs font-bold text-gray-500 uppercase tracking-wide">Uso registrado</span>
                  {esAdmin && !anulaciones.has(usoActivo.id) && (
                    <button onClick={() => onAnular(usoActivo)} className="text-xs text-orange-500 hover:text-orange-700 font-semibold px-2 py-1 rounded-lg hover:bg-orange-50 transition min-h-11 md:min-h-0">
                      Anular
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                  <div><div className="text-gray-400">Fecha de administración</div><div className="font-semibold text-gray-700">{fmtF(usoActivo.fechaAdministracionCapsula)}</div></div>
                  <div><div className="text-gray-400">Valor oficial</div><div className="font-bold text-blue-700">{mCiATextoMicroCi(usoActivo.actividadCalculada)}</div></div>
                  <div><div className="text-gray-400">Medido (activímetro)</div><div className="font-semibold text-gray-700">{mCiATextoMicroCi(usoActivo.actividadMedida)}</div></div>
                  <div><div className="text-gray-400">Días de diferencia</div><div className="font-semibold text-gray-700">{usoActivo.diasDiferencia}</div></div>
                </div>
                {usoActivo.motivoFechaRetroactiva && (
                  <div className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-1.5 mt-3 w-fit">Fecha retroactiva: {usoActivo.motivoFechaRetroactiva}</div>
                )}
              </div>
            ) : (
              !anulacionVial && (
                <div className="flex justify-end">
                  <Btn onClick={() => setMostrarUsarCapsula(true)} disabled={mostrarUsarCapsula}>Usar cápsula</Btn>
                </div>
              )
            )}

            {mostrarUsarCapsula && !usoActivo && !anulacionVial && (
              <div className="bg-white border border-blue-100 rounded-2xl p-5 shadow-sm flex flex-col gap-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-bold text-gray-800">Usar cápsula</h3>
                  <button onClick={() => { setMostrarUsarCapsula(false); limpiarFormCapsula(); }} className="text-gray-400 hover:text-gray-600 rounded-lg hover:bg-gray-100 transition min-w-11 min-h-11 md:min-w-0 md:min-h-0 flex items-center justify-center">
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <Input
                    label="Fecha de administración" type="date" value={fechaAdminCapsula}
                    min={fechaEtiquetaCapsula || undefined} max={maxFechaCapsula}
                    onChange={(e) => setFechaAdminCapsula(e.target.value)}
                  />
                </div>

                {oficialCapsula?.bloqueado && (
                  <div className="text-sm text-red-600 font-semibold bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                    La fecha de administración no puede ser anterior a la fecha de la etiqueta de la cápsula.
                  </div>
                )}

                {!oficialCapsula?.bloqueado && oficialCapsula && (
                  <div className="bg-blue-50 border border-blue-100 rounded-xl px-4 py-3 flex flex-col gap-1">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-blue-700">Valor oficial (vista previa)</span>
                      <span className="font-bold text-blue-700 text-lg">{mCiATextoMicroCi(oficialCapsula.actividadOficial)}</span>
                    </div>
                    <span className="text-xs text-gray-500">{oficialCapsula.diasDiferencia} día{oficialCapsula.diasDiferencia !== 1 ? "s" : ""} de diferencia con la etiqueta.</span>
                    {oficialCapsula.corregida && (
                      <span className="text-xs text-amber-700">La ambigüedad de ±1 día entero (sin hora) en estas fechas implica un error de hasta ~8,3% relativo.</span>
                    )}
                  </div>
                )}

                {!oficialCapsula?.bloqueado && esFechaPasadaCapsula && esAdmin && (
                  <Input label="Motivo de la fecha retroactiva (obligatorio)" value={motivoFechaRetroactivaCapsula} onChange={(e) => setMotivoFechaRetroactivaCapsula(e.target.value)} placeholder="Ej: carga demorada, paciente real de ayer" />
                )}

                {!oficialCapsula?.bloqueado && !rangoCapsula.ok && (
                  <div className="text-sm text-red-600 font-semibold bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                    {rangoCapsula.mensaje}
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="flex flex-col gap-1">
                    <div className="grid grid-cols-[1fr_auto] gap-2 items-end">
                      <Input label="Valor medido (activímetro)" type="number" min={0} step={0.01} value={actividadMedidaCapsula} onChange={(e) => setActividadMedidaCapsula(e.target.value)} placeholder="Confirmá con el activímetro" />
                      <Sel value={unidadMedidaCapsula} onChange={(e) => setUnidadMedidaCapsula(e.target.value)}>
                        <option value="uci">µCi</option>
                        <option value="mci">mCi</option>
                      </Sel>
                    </div>
                    {unidadMedidaCapsula === "uci" && actividadMedidaCapsula && (
                      <span className="text-xs text-gray-400">= {actividadMedidaCapsulaEnMCi} mCi</span>
                    )}
                  </div>
                </div>

                {!oficialCapsula?.bloqueado && oficialCapsula && actividadMedidaCapsula && Math.abs(actividadMedidaCapsulaEnMCi - oficialCapsula.actividadOficial) > oficialCapsula.actividadOficial * 0.15 && (
                  <div className="text-sm text-amber-700 font-semibold bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                    La actividad medida difiere del valor oficial en más de un 15% ({mCiATextoMicroCi(actividadMedidaCapsulaEnMCi)} medido vs. {mCiATextoMicroCi(oficialCapsula.actividadOficial)} oficial). Se guarda igual, sin ocultar la diferencia.
                    {pareceErrorDeUnidad(actividadMedidaCapsulaEnMCi, oficialCapsula.actividadOficial) && (
                      <div className="mt-1">Parece un error de unidad: revisá si el valor está en µCi o mCi.</div>
                    )}
                  </div>
                )}

                <div className="flex gap-2 justify-end">
                  <Btn variant="outline" onClick={() => { setMostrarUsarCapsula(false); limpiarFormCapsula(); }} disabled={guardandoUsoCapsula}>Cancelar</Btn>
                  <Btn onClick={guardarUsoCapsula} disabled={guardandoUsoCapsula || !fechaAdminCapsula || !actividadMedidaCapsula || oficialCapsula?.bloqueado || !rangoCapsula.ok}>
                    {guardandoUsoCapsula ? "Guardando..." : "Guardar uso"}
                  </Btn>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-2">
        <button onClick={onVolver} className="text-xs text-blue-600 hover:text-blue-800 font-semibold flex items-center gap-1 min-h-11 md:min-h-0">
          {flagOn ? "← Volver a stock" : "← Volver a viales"}
        </button>
      </div>

      <AvisoGuiaNoOficial />

      <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-5">
        <div className="flex items-start justify-between gap-3 mb-3">
          <div>
            <div className="flex items-center gap-2">
              <span className="font-mono font-bold text-gray-800 text-lg">{vial.lote}</span>
              {/* Stock madre/hijo (Etapa 3b-1): categoría se oculta cuando
                  el vial tiene `forma` (madre/hijo nuevos, D6) -- SIEMPRE
                  visible en legado o con la bandera apagada. */}
              {(!flagOn || esVialLegado(vial)) && (
                <Badge color={CATEGORIA_VIAL_LABEL[categoriaVial(vial)].color}>{CATEGORIA_VIAL_LABEL[categoriaVial(vial)].label}</Badge>
              )}
              {flagOn && esVialLegado(vial) && <Badge color="teal">Legado</Badge>}
              {estaDecaido && <Badge color="gray">Decaído</Badge>}
            </div>
            <div className="text-xs text-gray-400">{catalogo.sedes[vial.sedeId]?.short || "—"}</div>
          </div>
          {esAdmin && !anulacionVial && (
            <button
              onClick={() => onAnular(vial)}
              disabled={!!bloqueoAnular}
              title={bloqueoAnular || undefined}
              className="text-xs text-orange-500 hover:text-orange-700 font-semibold px-2 py-1 rounded-lg hover:bg-orange-50 transition min-h-11 md:min-h-0 disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent"
            >
              {flagOn ? "Anular stock" : "Anular vial"}
            </button>
          )}
        </div>
        {anulacionVial && (
          <div className="text-xs text-orange-500 font-semibold mb-3">ANULADO: {anulacionVial.motivo}</div>
        )}
        {/* D9/D2 (Etapa 3b-2a): bloqueo escalonado -- mensaje EXACTO
            (textos de Pablo, 29/11), nunca se inventa uno nuevo. */}
        {esAdmin && !anulacionVial && bloqueoAnular && (
          <div className="text-xs text-amber-700 font-medium bg-amber-50 border border-amber-200 rounded-xl px-3 py-2 mb-3">
            {bloqueoAnular}
          </div>
        )}
        {cargandoHistorialDecaido && (
          <div className="text-xs text-gray-400 mb-3">Cargando historial completo de extracciones…</div>
        )}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs mb-4">
          <div><div className="text-gray-400">Calibración</div><div className="font-semibold text-gray-700">{fmtTs(vial.fechaCalibracion)}</div></div>
          <div><div className="text-gray-400">Actividad calibrada</div><div className="font-semibold text-gray-700">{vial.actividadCalibrada} mCi</div></div>
          <div><div className="text-gray-400">Volumen inicial</div><div className="font-semibold text-gray-700">{vial.volumenInicial} mL{detalleDilucion(vial) && ` (${detalleDilucion(vial)})`}</div></div>
          <div><div className="text-gray-400">Volumen restante</div><div className="font-semibold text-gray-700">
            {estadoAnulaciones === "error" ? <span className="text-red-600" title="No se pudo verificar qué extracciones están anuladas -- recargá la página.">Error</span>
              : estadoAnulaciones === "verificando" ? <span className="text-gray-400">Verificando...</span>
              : `${volumenRestante.toFixed(1)} mL`}
          </div></div>
          {vial.fechaVencimiento && (
            <div><div className="text-gray-400">Vencimiento</div><div className="font-semibold text-gray-700">{fmtF(vial.fechaVencimiento)}</div></div>
          )}
        </div>

        <DesgloseCalculo
          titulo="Actividad restante ahora mismo"
          actividadCalibrada={vial.actividadCalibrada}
          volumenInicial={vial.volumenInicial}
          volumenInicialDetalle={detalleDilucion(vial)}
          fechaCalibracion={vial.fechaCalibracion}
          dias={dias}
          filasExtra={[{ label: "Volumen restante", valor: estadoAnulaciones === "ok" ? `${volumenRestante.toFixed(1)} mL` : "Verificando..." }]}
          resultado={actRestante}
          unidadResultado="mCi"
          resultadoTexto={estadoAnulaciones === "error" ? "Error" : estadoAnulaciones === "verificando" ? "Verificando..." : undefined}
        />

        <div className="mt-4">
          <CurvaDecaimiento vial={vial} volumenRestanteMl={volumenRestante} estadoAnulaciones={estadoAnulaciones} />
        </div>
      </div>

      {anulacionVial ? (
        <div className="text-xs text-orange-700 font-medium bg-orange-50 border border-orange-200 rounded-xl px-4 py-3">
          {flagOn ? "Este stock" : "Este vial"} fue anulado ({anulacionVial.motivo}) — no se pueden registrar nuevas extracciones sobre él.
        </div>
      ) : (
        <div className="flex justify-end">
          <Btn onClick={() => setMostrarForm(true)} disabled={mostrarForm || volumenRestante <= 0}>+ Nueva extracción</Btn>
        </div>
      )}

      {mostrarForm && (
        <div className="bg-white border border-blue-100 rounded-2xl p-5 shadow-sm flex flex-col gap-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-gray-800">Nueva extracción</h3>
            <button onClick={() => { setMostrarForm(false); limpiarForm(); }} className="text-gray-400 hover:text-gray-600 rounded-lg hover:bg-gray-100 transition min-w-11 min-h-11 md:min-w-0 md:min-h-0 flex items-center justify-center">
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
            </button>
          </div>

          <AvisoGuiaNoOficial />

          {lineas.map((l, i) => {
            const previa = previaLineas[i];
            return (
              <div key={i} className="border border-gray-100 rounded-xl p-3 flex flex-col gap-3">
                <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto_auto] gap-3 items-end">
                  <Sel label={`Vial ${i + 1}`} value={l.vialId} onChange={(e) => cambiarLinea(i, "vialId", e.target.value)} disabled={i === 0}>
                    <option value="">Seleccionar vial...</option>
                    {vialesParaCombinar.map((v) => <option key={v.id} value={v.id}>{v.lote}</option>)}
                  </Sel>
                  <Input label="mL extraídos" type="number" min={0} step={0.1} value={l.ml} onChange={(e) => cambiarLinea(i, "ml", e.target.value)} placeholder="1.5" />
                  {lineas.length > 1 && (
                    <Btn variant="outline" size="sm" onClick={() => quitarLinea(i)}>Quitar</Btn>
                  )}
                </div>
                {previa?.valido && (
                  <>
                    {previa.excedeVolumen && (
                      <div className="text-sm text-red-600 font-semibold bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                        Pediste {l.ml} mL pero el cálculo indica sólo {previa.volDisponible.toFixed(1)} mL disponibles en este vial. Revisá antes de guardar.
                      </div>
                    )}
                    <DesgloseCalculo
                      titulo={`Cálculo para ${previa.vial.lote}`}
                      actividadCalibrada={previa.vial.actividadCalibrada}
                      volumenInicial={previa.vial.volumenInicial}
                      volumenInicialDetalle={detalleDilucion(previa.vial)}
                      fechaCalibracion={previa.vial.fechaCalibracion}
                      dias={previa.desglose.diasTranscurridos}
                      filasExtra={[{ label: "mL extraídos (esta línea)", valor: l.ml }]}
                      resultadoTexto={mCiATextoMicroCi(previa.desglose.mCiCalculado)}
                    />
                  </>
                )}
              </div>
            );
          })}

          <div>
            <Btn variant="outline" size="sm" onClick={agregarLinea}>+ Agregar otro vial</Btn>
          </div>

          {hayLineaValida && (
            <div className="bg-blue-50 border border-blue-100 rounded-xl px-4 py-3 flex items-center justify-between">
              <span className="text-xs font-semibold text-blue-700">Total calculado</span>
              <span className="font-bold text-blue-700 text-lg">{mCiATextoMicroCi(actividadCalculadaTotal)}</span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="flex flex-col gap-1">
              <div className="grid grid-cols-[1fr_auto] gap-2 items-end">
                <Input label="Actividad medida (activímetro)" type="number" min={0} step={0.01} value={actividadMedida} onChange={(e) => setActividadMedida(e.target.value)} placeholder="Confirmá con el activímetro" />
                <Sel value={unidadActividadMedida} onChange={(e) => setUnidadActividadMedida(e.target.value)}>
                  <option value="uci">µCi</option>
                  <option value="mci">mCi</option>
                </Sel>
              </div>
              {/* Confirmación de la conversión (25/11, Pablo) -- sólo tiene
                  sentido cuando se tipeó en µCi (en mCi el campo guardado es
                  el mismo número que se tipeó, no hay nada que confirmar). */}
              {unidadActividadMedida === "uci" && actividadMedida && (
                <span className="text-xs text-gray-400">= {actividadMedidaEnMCi} mCi</span>
              )}
            </div>
            <Input label="N° de Ficha (opcional)" value={pacienteFicha} onChange={(e) => setPacienteFicha(e.target.value)} placeholder="4521" />
          </div>
          {hayLineaValida && actividadMedida && Math.abs(actividadMedidaEnMCi - actividadCalculadaTotal) > actividadCalculadaTotal * 0.15 && (
            <div className="text-sm text-amber-700 font-semibold bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
              La actividad medida difiere del cálculo en más de un 15% ({mCiATextoMicroCi(actividadMedidaEnMCi)} medido vs. {mCiATextoMicroCi(actividadCalculadaTotal)} calculado). Se guarda igual, sin ocultar la diferencia.
              {pareceErrorDeUnidad(actividadMedidaEnMCi, actividadCalculadaTotal) && (
                <div className="mt-1">Parece un error de unidad: revisá si el valor está en µCi o mCi.</div>
              )}
            </div>
          )}
          <Input label="Observación (opcional)" value={obs} onChange={(e) => setObs(e.target.value)} placeholder="Ej: paciente, indicación..." />

          <div className="flex gap-2 justify-end">
            <Btn variant="outline" onClick={() => { setMostrarForm(false); limpiarForm(); }} disabled={guardando}>Cancelar</Btn>
            <Btn onClick={guardarExtraccion} disabled={guardando || !hayLineaValida || hayLineaIncompleta || !actividadMedida}>
              {guardando ? "Guardando..." : "Guardar extracción"}
            </Btn>
          </div>
        </div>
      )}

      <div className="bg-white rounded-2xl shadow-sm border border-gray-100">
        <div className="px-4 py-3 border-b border-gray-100 flex items-center justify-between">
          <span className="text-xs font-bold text-gray-500 uppercase tracking-wide">Extracciones de este {flagOn ? "stock" : "vial"}</span>
          <Badge color="blue">{extraccionesDelVial.length}</Badge>
        </div>
        <div className="divide-y divide-gray-50">
          {extraccionesDelVial.map((e) => {
            const anulacion = anulaciones.get(e.id);
            const desglose = e.desglosePorVial?.find((d) => d.vialId === vial.id);
            const diferenciaGrande = Math.abs(e.actividadMedida - e.actividadCalculada) > e.actividadCalculada * 0.15;
            return (
              <div key={e.id} className={`p-4 flex flex-col gap-2 ${anulacion ? "opacity-50" : ""}`}>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-gray-500">{fmtTs(e.fecha)} · {e.usuarioNombre}</span>
                  {/* Preparación de stock hijo (Etapa 3b-2a): e.hijoId --
                      nunca se anula sola (ya rechazado por servicio/regla,
                      Etapa 3a/Etapa 1), así que acá ni se ofrece el botón.
                      Usos de cápsula/extracciones normales siguen anulables
                      igual que siempre, sin cambios. */}
                  {e.hijoId ? (
                    <span className="text-xs text-blue-600 font-semibold">Preparación de stock hijo</span>
                  ) : (
                    esAdmin && !anulacion && (
                      <button onClick={() => onAnular(e)} className="text-xs text-orange-500 hover:text-orange-700 font-semibold px-2 py-1 rounded-lg hover:bg-orange-50 transition min-h-11 md:min-h-0">
                        Anular
                      </button>
                    )
                  )}
                </div>
                {e.pacienteFicha && <div className="text-xs text-gray-600">Ficha: <span className="font-mono">{e.pacienteFicha}</span></div>}
                {/* Vínculo real (Libro 2, extraccionId) -- a diferencia de
                    pacienteFicha arriba (texto libre, sin validar, nunca
                    confiable), esto viene de una acta real create-only. */}
                {extraccionesVinculadas?.get(e.id) && (() => {
                  const vinc = extraccionesVinculadas.get(e.id);
                  return (
                    <div className="text-xs text-blue-700 bg-blue-50 border border-blue-100 rounded-lg px-2 py-1 w-fit">
                      → Administrada a {vinc.pacienteNombre} (Ficha {vinc.pacienteFicha || "—"}) · {TIPO_LABEL_I131[vinc.tipo]?.label || vinc.tipo}
                    </div>
                  );
                })()}
                {e.viales.length > 1 && (
                  <div className="text-xs text-gray-500">Combinada con {e.viales.length - 1} vial{e.viales.length - 1 !== 1 ? "es" : ""} más: {e.viales.filter((v) => v.vialId !== vial.id).map((v) => todosLosViales.find((tv) => tv.id === v.vialId)?.lote || v.vialId).join(", ")}</div>
                )}
                <div className="flex flex-wrap gap-4 text-xs">
                  <div>Calculado: <span className="font-bold text-blue-700">{mCiATextoMicroCi(e.actividadCalculada)}</span></div>
                  <div>Medido (activímetro): <span className={`font-bold ${diferenciaGrande ? "text-amber-600" : "text-gray-700"}`}>{mCiATextoMicroCi(e.actividadMedida)}</span></div>
                  {desglose && <div>De este vial: <span className="font-semibold text-gray-700">{desglose.mlExtraidos} mL → {mCiATextoMicroCi(desglose.mCiCalculado)}</span></div>}
                </div>
                {diferenciaGrande && (
                  <div className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-1.5 w-fit">
                    Diferencia &gt;15% entre lo calculado y lo medido.
                    {pareceErrorDeUnidad(e.actividadMedida, e.actividadCalculada) && (
                      <div>Parece un error de unidad: revisá si el valor está en µCi o mCi.</div>
                    )}
                  </div>
                )}
                {desglose && (
                  <DesgloseCalculo
                    titulo="Desglose congelado al momento de la extracción"
                    actividadCalibrada={desglose.actividadCalibrada}
                    volumenInicial={desglose.volumenInicial}
                    fechaCalibracion={desglose.fechaCalibracion}
                    dias={desglose.diasTranscurridos}
                    filasExtra={[{ label: "mL extraídos", valor: desglose.mlExtraidos }, { label: "Concentración", valor: `${desglose.concentracionMCiPorMl.toFixed(3)} mCi/mL` }]}
                    resultadoTexto={mCiATextoMicroCi(desglose.mCiCalculado)}
                  />
                )}
                {e.observacion && <div className="text-xs text-gray-400 italic">{e.observacion}</div>}
                {anulacion && <div className="text-xs text-orange-500 font-semibold">ANULADO: {anulacion.motivo}</div>}
              </div>
            );
          })}
          {extraccionesDelVial.length === 0 && (
            <div className="text-center py-10 text-gray-400 text-sm">Sin extracciones registradas de este {flagOn ? "stock" : "vial"} todavía.</div>
          )}
        </div>
      </div>
    </div>
  );
}
