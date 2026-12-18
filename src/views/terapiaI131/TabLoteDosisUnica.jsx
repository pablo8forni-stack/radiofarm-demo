import { useEffect, useMemo, useState } from "react";
import { Badge } from "../../components/ui/Badge.jsx";
import { Btn } from "../../components/ui/Btn.jsx";
import { Input } from "../../components/ui/Input.jsx";
import { Sel } from "../../components/ui/Sel.jsx";
import { Modal } from "../../components/ui/Modal.jsx";
import { ModalAnularActa } from "../../components/actas/ModalAnularActa.jsx";
import { fmtF, fmtTs } from "../../helpers/formato.js";
import { listenActas, anularActaTransaction, listenAnulacionesActas } from "../../services/firestore/actas.js";
import { addMibgLote, listenMibgLotes } from "../../services/firestore/mibgLotes.js";
import { normalizarNumeroLoteDosisUnica, loteVialYaExiste, numeroVialEsEnteroPositivo, ordenarLotesPorCarga, calibracionEsFutura } from "../../helpers/mibgLote.js";
import { actividadCalibradaHaciaAtras } from "../../helpers/decaimientoLu177.js";
import { useEstadoListadoLotes } from "../../hooks/useEstadoListadoLotes.js";
import { useAtrasCierraNivel } from "../../hooks/useAtrasCierraNivel.js";
import { MOLECULAS_LUTECIO } from "../../constants/moleculaLutecio.js";

// concentracionCalibracion/actividadAdministracion/fechaHoraAdministracion y
// calibradaTocada son EFÍMEROS -- sólo existen acá para calcular
// actividadCalibrada (que sí se guarda, como siempre); guardar() más abajo
// nunca los lee, así que nunca viajan a Firestore. Si algún día RadioFarm
// absorbe el libro aparte que llevan los físicos (dosis administrada vs.
// remanente), ahí se diseña la trazabilidad completa del cálculo con ese
// panorama entero a la vista -- no antes, a medias, sin saber qué necesita.
const VACIO = {
  numeroLote: "", numeroVial: "", proveedor: "", actividadCalibrada: "", volumen: "", fechaHoraCalibracion: "", fechaVencimiento: "", conformidad: null, obs: "",
  concentracionCalibracion: "", actividadAdministracion: "", fechaHoraAdministracion: "", calibradaTocada: false,
  molecula: "", moleculaOtro: "",
  fechaHoraVencimiento: "",
};

// Paso 6 (9/11): estados del LISTADO -- vienen de useEstadoListadoLotes
// (estadoDe() más abajo). estadoMibgLote (helpers/mibgLote.js) sigue
// existiendo tal cual, sin tocar -- lo sigue usando la impresión de Libro 4
// (ImprimibleLibro4Lutecio.jsx), fuera de alcance de este paso.
// "vencido-sin-uso"/"sin-vencimiento" llevan además un recuadro ámbar de
// atención en el render (ver más abajo, junto a cada fila); "no-verificable"
// lleva un botón "Reintentar" al lado del badge.
const ESTADO_LOTE = {
  disponible: { label: "Disponible", color: "green" },
  usado: { label: "Usado", color: "gray" },
  anulado: { label: "Anulado", color: "red" },
  "vencido-sin-uso": { label: "Vencido sin uso", color: "orange" },
  "sin-vencimiento": { label: "Sin vencimiento", color: "purple" },
  verificando: { label: "Verificando…", color: "gray" },
  "no-verificable": { label: "No se pudo verificar", color: "orange" },
};

const TAMANO_PAGINA = 30;

// Qué tipo de acta "usa" un lote de dosis única, y en qué campo queda el
// vínculo -- distinto según isótopo porque MIBG ya estaba en producción con
// su propio namespace (tipo i131_mibg, campo mibgLoteId) cuando se agregó
// Lutecio-177 (que reusa el 'paciente' de siempre, campo loteDosisUnicaId,
// ver TabPacientes.jsx). Ver administrarLoteDosisUnicaTransaction en
// mibgLotes.js -- misma asimetría, mismo motivo.
const TIPO_USO = { mibg: "i131_mibg", lutecio177: "paciente" };
const CAMPO_LOTE_ID = { mibg: "mibgLoteId", lutecio177: "loteDosisUnicaId" };
// Mismo prefijo que ya usa usoActivoDeLote/administrarLoteDosisUnicaTransaction
// (mibgLotes.js) para los ids determinísticos de las actas de uso.
const PREFIJO_USO = { mibg: "mibg_", lutecio177: "lote_" };

// Lote de dosis única -- componente COMPARTIDO entre "Gestión I-131 > MIBG"
// (isotopoId="mibg") y "Actas ARN > Libro 4 — Lutecio-177"
// (isotopoId="lutecio177"): mismo modelo de datos y mismos principios
// (create-only, sin curva de decaimiento ni balance HAY/SACADO/QUEDAN --
// cada vial es una dosis completa para un único paciente, se administra al
// llegar), pero DOS pestañas separadas y visualmente distintas a propósito
// -- I-131 y Lutecio-177 nunca deben mezclarse en la navegación aunque
// compartan la colección mibg_lote por debajo (nombre histórico, ver nota en
// mibgLotes.js). Abierta a CUALQUIER técnico (sin accesoTerapiaI131/
// accesoAgendaI131). "Disponible"/"Usado"/etc. nunca se guardan como campo --
// se resuelven por lote (useEstadoListadoLotes, paso 6, 9/11): anulado sale
// gratis de un listener en vivo (listenAnulacionesActas); el resto sale de
// una lectura puntual (usoActivoDeLote), re-verificada sólo cuando hace
// falta -- primera carga, "Ver más", una anulación que afecta a ESE lote, o
// un uso nuevo señalado por listenActas (ver ajuste A en useEstadoListadoLotes.js,
// ese listener ya NO es la fuente del estado, sólo un aviso de "revisá este
// lote de nuevo"). Por eso el estado puede quedar desactualizado un rato si
// el cambio ocurre en otra sesión mientras esta pantalla no recalcula nada
// de ese lote puntual -- ver el comentario largo del hook para el detalle.
export function TabLoteDosisUnica({ catalogo, usuario, esAdmin, onToast, isotopoId, titulo, descripcion, placeholderLote, placeholderActividad = "150", onIrALibro2 }) {
  const [lotesTodos, setLotesTodos] = useState([]);
  const [usosRaw, setUsosRaw] = useState([]);
  const [anulacionesRaw, setAnulacionesRaw] = useState([]);
  const [mAnular, setMAnular] = useState(null);
  const [loteBloqueado, setLoteBloqueado] = useState(null);
  // Ver comentario largo equivalente en TabPacientes.jsx.
  const sedeEfectiva = esAdmin ? usuario.sedeAuditando : usuario.sede;
  const [mostrarForm, setMostrarForm] = useState(false);
  const [form, setForm] = useState(VACIO);
  const [guardando, setGuardando] = useState(false);
  // Paginación del listado (paso 6, 9/11): 30 lotes visibles + "Ver más".
  // Se reinicia a 1 página al cambiar de sede/isótopo -- mismo scopeKey que
  // usa useEstadoListadoLotes más abajo para reiniciar su cache.
  const [paginas, setPaginas] = useState(1);
  const scopeKey = `${sedeEfectiva}|${isotopoId}`;
  useEffect(() => { setPaginas(1); }, [scopeKey]);

  useEffect(() => { if (sedeEfectiva) return listenMibgLotes(setLotesTodos, { sedeId: sedeEfectiva }); }, [sedeEfectiva]);
  useEffect(() => { if (sedeEfectiva) return listenActas(TIPO_USO[isotopoId], setUsosRaw, { sedeId: sedeEfectiva }); }, [isotopoId, sedeEfectiva]);
  useEffect(() => { if (sedeEfectiva) return listenAnulacionesActas(setAnulacionesRaw, { sedeId: sedeEfectiva }); }, [sedeEfectiva]);

  const anulaciones = useMemo(() => new Map(anulacionesRaw.map((a) => [a.anulaId, a])), [anulacionesRaw]);

  // Filtro por isótopo SIEMPRE client-side (nunca en la query) -- ver nota en
  // mibgLotes.js#listenMibgLotes: los lotes de MIBG ya en producción no
  // tienen isotopoId, y se interpretan como 'mibg' por ausencia.
  const lotes = useMemo(() => lotesTodos.filter((l) => (l.isotopoId || "mibg") === isotopoId), [lotesTodos, isotopoId]);
  // 'paciente' trae los 3 isótopos mezclados (tc99m/lu177/i131) -- para
  // Lutecio-177 hay que filtrar además por isotopoId=='lu177' (para MIBG,
  // TIPO_USO ya scopeó la consulta a i131_mibg exclusivamente, no hace falta
  // filtrar de nuevo). !anulaciones.has(u.id): un uso anulado no cuenta como
  // señal -- anular la administración es independiente de anular el lote.
  //
  // Paso 6 (9/11, ajuste A de Pablo): este listener (listenActas, limit 150)
  // YA NO es la fuente del estado "Usado" -- eso sale siempre de una lectura
  // puntual (usoActivoDeLote, dentro de useEstadoListadoLotes). `usos` acá
  // sólo sirve para derivar `idsConUsoRaw`, el AVISO de "revisá este lote de
  // nuevo" que el hook usa para invalidar un lote puntual que tenía cacheado
  // un estado sin uso. Mantenerlo en vivo es justamente lo que permite
  // detectar una administración nueva sin tener que releer TODA la página
  // visible por las dudas.
  const usos = useMemo(
    () => (isotopoId === "lutecio177" ? usosRaw.filter((u) => u.isotopoId === "lu177" && u.loteDosisUnicaId && !anulaciones.has(u.id)) : usosRaw.filter((u) => !anulaciones.has(u.id))),
    [usosRaw, isotopoId, anulaciones]
  );
  const idsConUsoRaw = useMemo(() => new Set(usos.map((u) => u[CAMPO_LOTE_ID[isotopoId]])), [usos, isotopoId]);

  // Orden de carga -- el último cargado primero, ver ordenarLotesPorCarga
  // (helpers/mibgLote.js) para el porqué del caso fecha pendiente/null.
  const lotesFiltrados = useMemo(
    () => ordenarLotesPorCarga(lotes.filter((l) => !sedeEfectiva || l.sedeId === sedeEfectiva)),
    [lotes, sedeEfectiva]
  );
  // Ventana visible de la paginación -- useEstadoListadoLotes sólo verifica
  // estos, nunca el historial completo de la sede.
  const lotesVisibles = useMemo(() => lotesFiltrados.slice(0, paginas * TAMANO_PAGINA), [lotesFiltrados, paginas]);
  const hayMas = lotesVisibles.length < lotesFiltrados.length;

  const { estadoPorLote, reintentar } = useEstadoListadoLotes(lotesVisibles, {
    anulaciones, prefijo: PREFIJO_USO[isotopoId], idsConUsoSegunListener: idsConUsoRaw, scopeKey,
  });

  function estadoDe(lote) {
    return estadoPorLote.get(lote.id)?.estado || "verificando";
  }

  // Doble chequeo con el `uso` resuelto por useEstadoListadoLotes (además
  // del gate en el botón "Anular" más abajo): la regla server-side
  // (loteTieneAdministracionActiva, firestore.rules) es la garantía real,
  // esto es sólo para un mensaje amigable. A diferencia de la versión
  // anterior (que leía `usoPorLoteId`, derivado del listener limitado a 150
  // actas), este `uso` viene de una lectura puntual -- correcto más allá de
  // las 150, pero NO se re-verifica solo si alguien administra el lote justo
  // mientras este modal está abierto (ver riesgo documentado en
  // useEstadoListadoLotes.js) -- el botón "Anular" ya está deshabilitado
  // mientras el estado no esté resuelto, así que este caso es un margen muy
  // acotado en el tiempo.
  async function confirmarAnulacion(lote, motivo) {
    const uso = estadoPorLote.get(lote.id)?.uso;
    if (uso) {
      onToast(`Este lote tiene una administración activa (Paciente: ${uso.pacienteNombre}, ${fmtTs(uso.fecha)}) -- anulá primero ese registro en Libro 2.`, "error", 8000);
      setMAnular(null);
      return;
    }
    try {
      await anularActaTransaction(lote, motivo, usuario);
      onToast("Lote anulado", "info", 6000);
      setMAnular(null);
    } catch (e) {
      onToast(e.message, "error");
    }
  }

  function pedirAnulacion(lote) {
    const uso = estadoPorLote.get(lote.id)?.uso;
    if (uso) { setLoteBloqueado({ lote, uso }); return; }
    setMAnular(lote);
  }

  // Cálculo principal (sólo Lutecio-177, ver placeholderLote/isotopoId):
  // MBq/mL en calibración × volumen = MBq totales, /37 = mCi. Autocompleta
  // "Actividad calibrada (mCi)" EN VIVO mientras no se haya tocado a mano
  // (calibradaTocada) -- mismo patrón ya usado para la sugerencia de N° de
  // Ficha en TabPacientes.jsx: una vez que la técnica edita el campo
  // directamente, se deja de pisar por el resto de esta carga.
  useEffect(() => {
    if (isotopoId !== "lutecio177" || form.calibradaTocada) return;
    const conc = parseFloat(form.concentracionCalibracion);
    const vol = parseFloat(form.volumen);
    if (!conc || !vol) return;
    const mCi = (conc * vol) / 37;
    setForm((f) => (f.calibradaTocada ? f : { ...f, actividadCalibrada: mCi.toFixed(2) }));
  }, [isotopoId, form.concentracionCalibracion, form.volumen, form.calibradaTocada]);

  // Verificación cruzada (sólo Lutecio-177): recalcula la actividad de
  // calibración HACIA ATRÁS desde la actividad de administración -- si
  // difiere de lo que quedó en "Actividad calibrada (mCi)" en más de 15%
  // (mismo umbral ya usado para el aviso activímetro-vs-calculado en
  // VialDetalle.jsx), es sólo una guía -- nunca bloquea "Guardar lote", la
  // decisión final es de la técnica.
  const cruzadaMCi = useMemo(() => {
    if (isotopoId !== "lutecio177") return null;
    const actAdmin = parseFloat(form.actividadAdministracion);
    if (!actAdmin || !form.fechaHoraAdministracion || !form.fechaHoraCalibracion) return null;
    const mbq = actividadCalibradaHaciaAtras(actAdmin, form.fechaHoraCalibracion, form.fechaHoraAdministracion);
    return mbq / 37;
  }, [isotopoId, form.actividadAdministracion, form.fechaHoraAdministracion, form.fechaHoraCalibracion]);
  const actividadCalibradaActual = parseFloat(form.actividadCalibrada) || 0;
  const difierenMucho = cruzadaMCi != null && actividadCalibradaActual > 0 &&
    Math.abs(cruzadaMCi - actividadCalibradaActual) > actividadCalibradaActual * 0.15;

  // N° de vial: distingue viales de un mismo lote de producción (ej. vial 5
  // y vial 6 de LPS261101E-25, caso real de Pablo, 4/11 -- sin esto eran
  // indistinguibles en el picker de TabPacientes.jsx). Opcional para los DOS
  // isótopos (16/12: antes era obligatorio para Lutecio-177 -- algunos
  // proveedores no lo indican en la etiqueta, y bloquear la carga por un dato
  // que no siempre existe era peor que dejarlo opcional, igual que MIBG
  // siempre fue). El servidor nunca lo exigió -- campo opcional en
  // firestore.rules, ver mibgLoteValido, sin cambios ahí. Si se tipea, igual
  // tiene que ser entero positivo, para cualquiera de los dos isótopos.
  const numeroVialIngresado = form.numeroVial.trim() !== "";
  // Validación pura, testeada aparte (numeroVialEsEnteroPositivo,
  // helpers/mibgLote.js) -- no depende de cómo normalice el navegador un
  // <input type="number"> (eso lo decide el navegador, no este código).
  const numeroVialNum = numeroVialIngresado ? Number(form.numeroVial) : null;
  const numeroVialEsValido = !numeroVialIngresado || numeroVialEsEnteroPositivo(form.numeroVial);

  // Molécula (16/12, sólo Lutecio-177 -- ver constants/moleculaLutecio.js):
  // mismo patrón OTRO+texto libre que ya usa Sitio de inyección
  // (constants/sitioInyeccion.js), sin ninguna relación con el campo de
  // arriba. MIBG nunca la pide ni la valida -- no hay otra molécula hoy
  // mezclada en esa colección.
  const moleculaRequerida = isotopoId === "lutecio177";
  const moleculaFalta = moleculaRequerida && (!form.molecula || (form.molecula === "OTRO" && !form.moleculaOtro.trim()));

  // Hora real de vencimiento (17/12, sólo Lutecio-177 -- ver
  // fechaHoraVencimientoLutecioValida en firestore.rules y el criterio dual
  // en mibgLotes.js#loteVencido). "Fecha de vencimiento" (fechaVencimiento,
  // type="date") sigue existiendo tal cual del lado del dato -- este es un
  // campo NUEVO y aparte, la hora real que trae la etiqueta. MIBG no lo pide
  // ni lo valida. Sanidad cronológica: tiene que ser POSTERIOR a la
  // calibración (nunca igual ni anterior) -- mismo chequeo server-side en
  // firestore.rules.
  const fechaHoraVencimientoRequerida = isotopoId === "lutecio177";
  const fechaHoraVencimientoFalta = fechaHoraVencimientoRequerida && !form.fechaHoraVencimiento;
  const fechaHoraVencimientoNoPosterior = fechaHoraVencimientoRequerida && form.fechaHoraVencimiento && form.fechaHoraCalibracion &&
    new Date(form.fechaHoraVencimiento) <= new Date(form.fechaHoraCalibracion);

  // Valor EFECTIVO de fechaVencimiento (18/12, fix de UX): el formulario
  // mostraba DOS campos de vencimiento para Lutecio-177 (el date-only de
  // siempre + el datetime-local nuevo), confuso y redundante -- a partir de
  // ahora, para Lutecio-177 el único campo visible es "Fecha/hora de
  // vencimiento", y fechaVencimiento (el string "YYYY-MM-DD" que sigue
  // guardándose igual, sin tocar su tipo en ningún otro lado) se deriva de
  // ahí. slice(0, 10) sobre el propio string del input ("YYYY-MM-DDTHH:mm",
  // ya en hora LOCAL del navegador) -- NUNCA new Date(...).toISOString(),
  // que convierte a UTC antes de cortar y puede correr el día calendario en
  // Argentina (UTC-3), mismo riesgo ya documentado en
  // aInputDatetimeLocal/VialDetalle.jsx. Para MIBG, sigue siendo
  // directamente form.fechaVencimiento (el <Input type="date"> de siempre).
  const fechaVencimientoEfectiva = isotopoId === "lutecio177" ? form.fechaHoraVencimiento.slice(0, 10) : form.fechaVencimiento;

  // Aviso NO bloqueante -- mismo numeroLote normalizado + mismo numeroVial +
  // misma sede, en un lote no anulado. Comparación local (lotesTodos no
  // tiene límite ni filtro de isótopo todavía), sin ninguna lectura nueva.
  //
  // guardando: bug real encontrado por Pablo (parpadeo justo al tocar
  // "Guardar lote") -- listenMibgLotes es un onSnapshot EN VIVO, que
  // Firestore dispara con el lote recién escrito (ya en el caché local)
  // ANTES de que la promesa de addMibgLote resuelva -- en ese instante,
  // form.numeroLote/numeroVialNum todavía tienen lo recién tipeado
  // (setForm(VACIO) corre después del await, al terminar guardar()), así
  // que el lote que se está guardando se compara contra sí mismo y matchea.
  // No mostrar el aviso mientras guardando sea true evita ese falso
  // positivo momentáneo.
  const vialDuplicado = useMemo(() => {
    if (guardando || !numeroVialEsValido || !numeroVialNum) return false;
    return loteVialYaExiste(lotesTodos, { numeroLote: form.numeroLote, numeroVial: numeroVialNum, sedeId: sedeEfectiva, anulaciones });
  }, [lotesTodos, form.numeroLote, numeroVialNum, numeroVialEsValido, sedeEfectiva, anulaciones, guardando]);

  // Exigir > 0 (no sólo "truthy") en actividad calibrada y volumen -- antes
  // guardar() hacía return silencioso con un negativo/cero (el botón
  // quedaba habilitado igual, el usuario tocaba y no pasaba nada, sin
  // ningún aviso). Ahora deshabilita el botón y avisa, mismo patrón que el
  // N° de vial. Sólo se considera "inválido" si HAY algo tipeado -- vacío ya
  // deshabilita el botón por el chequeo de abajo, sin necesitar este aviso.
  const actividadCalibradaInvalida = form.actividadCalibrada !== "" && !(parseFloat(form.actividadCalibrada) > 0);
  const volumenInvalido = form.volumen !== "" && !(parseFloat(form.volumen) > 0);

  // Aviso NO bloqueante (regla de negocio de Pablo) -- una calibración
  // posterior a este momento es casi seguro un error de tipeo, pero nunca
  // bloquea "Guardar lote": si hace falta corregirla después, se anula el
  // lote (igual que cualquier otro dato mal cargado acá). calibracionEsFutura
  // es pura y testeada aparte (helpers/mibgLote.js) -- acá sólo se le pasa
  // "ahora" en cada render, no hay reloj que mantener vivo mientras el
  // formulario está abierto sin tocar este campo.
  const calibracionFutura = useMemo(
    () => calibracionEsFutura(form.fechaHoraCalibracion, new Date()),
    [form.fechaHoraCalibracion]
  );

  async function guardar() {
    if (!form.numeroLote.trim() || !form.proveedor.trim() || !form.actividadCalibrada || !form.volumen || !form.fechaHoraCalibracion || !fechaVencimientoEfectiva) return;
    if (form.conformidad === null) return;
    if (!form.conformidad && !form.obs.trim()) return;
    if (!numeroVialEsValido) return;
    if (moleculaFalta) return;
    if (fechaHoraVencimientoFalta || fechaHoraVencimientoNoPosterior) return;
    const actividadCalibradaNum = parseFloat(form.actividadCalibrada);
    const volumenNum = parseFloat(form.volumen);
    if (!(actividadCalibradaNum > 0) || !(volumenNum > 0)) return;
    setGuardando(true);
    try {
      await addMibgLote({
        sedeId: usuario.sede, sedeNombre: catalogo.sedes[usuario.sede]?.nombre,
        isotopoId,
        // Normalizado OTRA VEZ acá (no sólo al tipear/salir del campo) --
        // defensivo, mismo criterio que normalizarLoteSeisDigitos en
        // stock.js/actas.js, por si algo lo saltó del lado del formulario.
        numeroLote: normalizarNumeroLoteDosisUnica(form.numeroLote), proveedor: form.proveedor.trim(),
        actividadCalibrada: actividadCalibradaNum,
        volumen: volumenNum,
        fechaHoraCalibracion: new Date(form.fechaHoraCalibracion),
        fechaVencimiento: fechaVencimientoEfectiva,
        conformidad: form.conformidad,
        usuarioNombre: usuario.nombre, usuarioEmail: usuario.email, observacion: form.obs.trim(),
        ...(numeroVialNum != null ? { numeroVial: numeroVialNum } : {}),
        ...(moleculaRequerida ? { molecula: form.molecula, ...(form.molecula === "OTRO" ? { moleculaOtro: form.moleculaOtro.trim() } : {}) } : {}),
        ...(fechaHoraVencimientoRequerida ? { fechaHoraVencimiento: new Date(form.fechaHoraVencimiento) } : {}),
      });
      onToast("Lote registrado");
      setMostrarForm(false);
      setForm(VACIO);
    } catch (e) {
      onToast(e.message || "No se pudo registrar el lote", "error");
    } finally {
      setGuardando(false);
    }
  }

  // Botón atrás de Android (18/12, Commit 4b -- ver useAtrasCierraNivel.js)
  // -- "+ Registrar lote nuevo" como nivel propio (no envuelto en el
  // <Modal> compartido -- ModalAnularActa y el <Modal> inline "No se puede
  // anular" de más abajo ya están cubiertos por su propio wiring interno).
  // Mismo callback EXACTO que ya usan la X (línea ~368) y "Cancelar" (línea
  // ~512) del formulario, mismo flag guardando que ya los deshabilita
  // durante el guardado. ANTES del early-return de abajo (reglas de hooks).
  useAtrasCierraNivel(mostrarForm, () => setMostrarForm(false), guardando);

  if (esAdmin && !sedeEfectiva) {
    return (
      <div className="bg-amber-50 border border-amber-100 rounded-xl px-4 py-3 text-sm text-amber-700">
        Elegí qué sede vas a auditar en Configuración antes de ver este libro.
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="bg-blue-50 border border-blue-100 rounded-xl px-4 py-3 text-xs text-blue-700">
        {descripcion}
      </div>

      <div className="flex flex-col md:flex-row gap-3 md:items-center md:justify-between">
        {esAdmin ? (
          <div className="w-full md:w-auto text-xs text-gray-400">
            Auditando <span className="font-semibold text-gray-600">{catalogo.sedes[sedeEfectiva]?.short || "—"}</span> · cambiar en Configuración
          </div>
        ) : <div />}
        <Btn size="sm" onClick={() => setMostrarForm(true)} className="w-full md:w-auto">+ Registrar lote nuevo</Btn>
      </div>

      {mostrarForm && (
        <div className="bg-white border border-blue-100 rounded-2xl p-5 shadow-sm flex flex-col gap-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-gray-800">Nuevo lote de {titulo}</h3>
            <button onClick={() => setMostrarForm(false)} className="text-gray-400 hover:text-gray-600 rounded-lg hover:bg-gray-100 transition min-w-11 min-h-11 md:min-w-0 md:min-h-0 flex items-center justify-center">
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {/* Mayúsculas EN VIVO (onChange) -- .toUpperCase() nunca cambia
                la longitud del string, así que el cursor nunca se corre, sin
                necesitar tocar selectionStart. El trim/recorte de espacios
                (que SÍ cambia la longitud) queda para onBlur y para
                guardar() -- mismo patrón ya probado en ModalIngreso.jsx con
                normalizarLoteSeisDigitos, sólo que acá el normalizador es el
                propio (normalizarNumeroLoteDosisUnica, helpers/mibgLote.js). */}
            <Input label="N° de lote" value={form.numeroLote}
              onChange={(e) => setForm((f) => ({ ...f, numeroLote: e.target.value.toUpperCase() }))}
              onBlur={() => setForm((f) => ({ ...f, numeroLote: normalizarNumeroLoteDosisUnica(f.numeroLote) }))}
              placeholder={placeholderLote} />
            {/* Opcional para los DOS isótopos (16/12, ver comentario largo en
                guardar()) -- algunos proveedores de Lutecio-177 no lo indican
                en la etiqueta. Si se tipea, igual tiene que ser entero
                positivo. */}
            <Input label="N° de vial (opcional)" type="number" min={1} step={1}
              value={form.numeroVial} onChange={(e) => setForm((f) => ({ ...f, numeroVial: e.target.value }))} placeholder="5"
              hint={isotopoId === "lutecio177" ? "Completalo si tu proveedor lo indica en la etiqueta." : undefined} />
            <Input label="Proveedor" value={form.proveedor} onChange={(e) => setForm((f) => ({ ...f, proveedor: e.target.value }))} placeholder="Ej: IPEN" />
            {/* Molécula (16/12, sólo Lutecio-177 -- ver
                constants/moleculaLutecio.js): mismo patrón OTRO+texto libre
                que Sitio de inyección (TabPacientes.jsx), límite 40
                caracteres en "¿Cuál?". MIBG no la pide ni la valida. */}
            {isotopoId === "lutecio177" && (<>
              <Sel
                label="Molécula"
                value={form.molecula}
                onChange={(e) => setForm((f) => ({ ...f, molecula: e.target.value, ...(e.target.value !== "OTRO" ? { moleculaOtro: "" } : {}) }))}
              >
                <option value="">Seleccionar...</option>
                {MOLECULAS_LUTECIO.map((m) => (
                  <option key={m.codigo} value={m.codigo}>{m.etiqueta}</option>
                ))}
              </Sel>
              {form.molecula === "OTRO" && (
                <Input
                  label="¿Cuál?"
                  value={form.moleculaOtro}
                  onChange={(e) => setForm((f) => ({ ...f, moleculaOtro: e.target.value.slice(0, 40) }))}
                  placeholder="Ej: Lu-177-PSMA"
                />
              )}
            </>)}
            <Input label="Actividad calibrada (mCi)" type="number" min={0} step={0.1} value={form.actividadCalibrada}
              onChange={(e) => setForm((f) => ({ ...f, actividadCalibrada: e.target.value, calibradaTocada: true }))} placeholder={placeholderActividad} />
            <Input label="Volumen (mL)" type="number" min={0} step={0.1} value={form.volumen} onChange={(e) => setForm((f) => ({ ...f, volumen: e.target.value }))} placeholder="10" />
            <Input label="Fecha/hora de calibración" type="datetime-local" value={form.fechaHoraCalibracion} onChange={(e) => setForm((f) => ({ ...f, fechaHoraCalibracion: e.target.value }))} />
            {/* Dentro del grid, junto al campo (no al final del formulario
                con los demás avisos) -- se ve mientras se está tipeando la
                calibración, no después de llenar todo lo demás. sm:col-span-2
                para que no compita por la mitad de fila con "Fecha de
                vencimiento": empuja ese campo a la fila siguiente sólo
                mientras el aviso está visible. */}
            {calibracionFutura && (
              <div className="sm:col-span-2 -mt-1 text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-1.5">
                La fecha/hora de calibración es posterior a este momento. Revisá que sea correcta; podés guardar igual.
              </div>
            )}
            {/* Fecha de vencimiento (date-only): visible SOLO para MIBG
                (18/12, fix de UX) -- para Lutecio-177 el único campo de
                vencimiento en pantalla es "Fecha/hora de vencimiento" de
                abajo; fechaVencimiento se deriva solo (fechaVencimientoEfectiva,
                ver comentario largo más arriba), nunca se pide dos veces. */}
            {isotopoId !== "lutecio177" && (
              <Input label="Fecha de vencimiento" type="date" value={form.fechaVencimiento} onChange={(e) => setForm((f) => ({ ...f, fechaVencimiento: e.target.value }))} />
            )}
            {/* Hora real de vencimiento (17/12, sólo Lutecio-177 -- ver
                comentario largo junto a fechaHoraVencimientoFalta más
                arriba). Mismo patrón exacto que "Fecha/hora de
                calibración": type="datetime-local", conversión a Date() al
                guardar. */}
            {isotopoId === "lutecio177" && (
              <Input label="Fecha/hora de vencimiento" type="datetime-local" value={form.fechaHoraVencimiento}
                onChange={(e) => setForm((f) => ({ ...f, fechaHoraVencimiento: e.target.value }))} />
            )}
          </div>
          {!numeroVialEsValido && (
            <div className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-1.5">
              El N° de vial tiene que ser un número entero mayor a 0.
            </div>
          )}
          {actividadCalibradaInvalida && (
            <div className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-1.5">
              La actividad calibrada tiene que ser mayor a 0.
            </div>
          )}
          {volumenInvalido && (
            <div className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-1.5">
              El volumen tiene que ser mayor a 0.
            </div>
          )}
          {vialDuplicado && (
            <div className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-1.5">
              Ya existe un lote activo con el mismo N° de lote y N° de vial en esta sede -- revisá que no sea un error de tipeo.
            </div>
          )}
          {fechaHoraVencimientoNoPosterior && (
            <div className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-1.5">
              La fecha/hora de vencimiento tiene que ser posterior a la fecha/hora de calibración.
            </div>
          )}

          {isotopoId === "lutecio177" && (
            <div className="border border-gray-100 rounded-xl p-3 flex flex-col gap-3 bg-gray-50/50">
              <p className="text-xs font-semibold text-gray-600">
                Datos de la etiqueta (opcional) -- calcula "Actividad calibrada (mCi)" sola, para no convertir MBq→mCi a mano.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Input label="Concentración en calibración (MBq/mL)" type="number" min={0} step={0.01}
                  value={form.concentracionCalibracion} onChange={(e) => setForm((f) => ({ ...f, concentracionCalibracion: e.target.value }))} />
                <Input label="Actividad en administración (MBq)" type="number" min={0} step={0.01}
                  value={form.actividadAdministracion} onChange={(e) => setForm((f) => ({ ...f, actividadAdministracion: e.target.value }))} />
                <Input label="Fecha/hora de administración" type="datetime-local"
                  value={form.fechaHoraAdministracion} onChange={(e) => setForm((f) => ({ ...f, fechaHoraAdministracion: e.target.value }))} />
              </div>
              {cruzadaMCi != null && (
                <div className="text-xs text-gray-500">
                  Verificación cruzada (hacia atrás desde administración): <span className="font-semibold text-gray-700">{cruzadaMCi.toFixed(2)} mCi</span>
                </div>
              )}
              {difierenMucho && (
                <div className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-1.5">
                  Los datos no cierran entre sí -- revisá lo tipeado.
                </div>
              )}
            </div>
          )}
          <div>
            <label className="text-base font-semibold text-gray-600 mb-1.5 block">¿Lo recibido coincide con lo pedido?</label>
            <div className="flex gap-2">
              <Btn size="sm" variant={form.conformidad === true ? "primary" : "outline"} onClick={() => setForm((f) => ({ ...f, conformidad: true }))}>Sí, conforme</Btn>
              <Btn size="sm" variant={form.conformidad === false ? "danger" : "outline"} onClick={() => setForm((f) => ({ ...f, conformidad: false }))}>No conforme</Btn>
            </div>
          </div>
          <Input
            label={`Observación${form.conformidad === false ? " (obligatoria -- detallá la no conformidad)" : " (opcional)"}`}
            value={form.obs} onChange={(e) => setForm((f) => ({ ...f, obs: e.target.value }))}
          />
          <div className="flex gap-2 justify-end">
            <Btn variant="outline" onClick={() => setMostrarForm(false)} disabled={guardando}>Cancelar</Btn>
            <Btn onClick={guardar} disabled={
              guardando || !form.numeroLote.trim() || !form.proveedor.trim() || !form.actividadCalibrada || !form.volumen ||
              !form.fechaHoraCalibracion || !fechaVencimientoEfectiva || form.conformidad === null || (!form.conformidad && !form.obs.trim()) ||
              !numeroVialEsValido || actividadCalibradaInvalida || volumenInvalido || moleculaFalta ||
              fechaHoraVencimientoFalta || fechaHoraVencimientoNoPosterior
            }>
              {guardando ? "Guardando..." : "Guardar lote"}
            </Btn>
          </div>
        </div>
      )}

      <div className="bg-white rounded-2xl shadow-sm border border-gray-100">
        <div className="px-4 py-3 border-b border-gray-100 flex items-center justify-between">
          <span className="text-xs font-bold text-gray-500 uppercase tracking-wide">Lotes de {titulo}</span>
          <Badge color="blue">{lotesFiltrados.length}</Badge>
        </div>
        <div className="divide-y divide-gray-50">
          {lotesVisibles.map((l) => {
            const estadoId = estadoDe(l);
            const estado = ESTADO_LOTE[estadoId];
            const anulacion = anulaciones.get(l.id);
            const uso = estadoPorLote.get(l.id)?.uso;
            // Mientras no se sabe si hay una administración activa real
            // (todavía verificando, o la lectura puntual falló), no se
            // ofrece "Anular" -- el servidor lo rechazaría igual
            // (loteTieneAdministracionActiva, firestore.rules) pero evita un
            // rechazo confuso con un estado que el cliente ni siquiera pudo
            // confirmar.
            const anularDeshabilitado = estadoId === "verificando" || estadoId === "no-verificable";
            return (
              <div key={l.id} className={`p-4 flex flex-col gap-1.5 ${anulacion ? "opacity-50" : ""}`}>
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="text-sm font-semibold text-gray-800">{l.numeroLote}{l.numeroVial ? ` · Vial ${l.numeroVial}` : ""}</div>
                  <div className="flex items-center gap-2">
                    <Badge color={estado.color}>{estado.label}</Badge>
                    {estadoId === "no-verificable" && (
                      <button onClick={() => reintentar(l.id)} className="text-xs text-blue-600 hover:text-blue-800 font-semibold">
                        Reintentar
                      </button>
                    )}
                  </div>
                </div>
                <div className="text-xs text-gray-500">
                  {fmtTs(l.fecha)} · {l.sedeNombre} · Proveedor: {l.proveedor}
                </div>
                <div className="text-xs text-gray-700">
                  {l.actividadCalibrada} mCi en {l.volumen} mL · Calibrado {fmtTs(l.fechaHoraCalibracion)} · Vence {fmtF(l.fechaVencimiento)}
                </div>
                {l.conformidad === false && <div className="text-xs text-red-600 font-semibold">No conforme</div>}
                {/* Vencido sin uso: anomalía real (los lotes de MIBG/Lutecio-177
                    no se vencen en la práctica, se usan siempre -- decisión de
                    Pablo, 9/11). Sin vencimiento: no se puede verificar si
                    expiró -- mismo criterio de bloqueo que el picker del paso
                    5 (ahí ese lote nunca se ofrece como disponible). Mismo
                    estilo de aviso ya usado 4 veces en este archivo. */}
                {estadoId === "vencido-sin-uso" && (
                  <div className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-1.5">
                    Este lote venció sin ninguna administración registrada -- revisar.
                  </div>
                )}
                {estadoId === "sin-vencimiento" && (
                  <div className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-1.5">
                    No se puede administrar: falta la fecha de vencimiento del lote.
                  </div>
                )}
                {uso && <div className="text-xs text-gray-500">Usado en: Ficha {uso.pacienteFicha || "—"} · {uso.pacienteNombre} · {fmtTs(uso.fecha)}</div>}
                {l.observacion && <div className="text-xs text-gray-400 italic">{l.observacion}</div>}
                {anulacion && <div className="text-xs text-orange-500 font-semibold">ANULADO: {anulacion.motivo}</div>}
                <div className="text-xs text-gray-400">{l.usuarioNombre}</div>
                {esAdmin && estadoId !== "anulado" && (
                  <div className="flex justify-end mt-0.5">
                    <button onClick={() => pedirAnulacion(l)} disabled={anularDeshabilitado}
                      className="text-xs text-orange-500 hover:text-orange-700 font-semibold px-2 py-1 rounded-lg hover:bg-orange-50 transition min-h-11 md:min-h-0 disabled:opacity-40 disabled:hover:bg-transparent disabled:cursor-not-allowed">
                      Anular
                    </button>
                  </div>
                )}
              </div>
            );
          })}
          {lotesFiltrados.length === 0 && (
            <div className="text-center py-12 text-gray-400 text-sm">Sin lotes de {titulo} registrados todavía.</div>
          )}
        </div>
        {hayMas && (
          <div className="px-4 py-3 border-t border-gray-100 flex justify-center">
            <Btn variant="outline" size="sm" onClick={() => setPaginas((p) => p + 1)} className="min-h-11 md:min-h-0">
              Ver {Math.min(TAMANO_PAGINA, lotesFiltrados.length - lotesVisibles.length)} más
            </Btn>
          </div>
        )}
      </div>

      {mAnular && (
        <ModalAnularActa
          acta={mAnular}
          resumen={`Lote ${mAnular.numeroLote} — ${mAnular.actividadCalibrada} mCi`}
          onConfirm={confirmarAnulacion}
          onClose={() => setMAnular(null)}
        />
      )}

      {/* Bloqueo de anulación con administración activa (ver
          firestore.rules#loteTieneAdministracionActiva): el paciente no
          puede quedar apuntando a un lote inválido -- primero hay que anular
          esa administración en Libro 2, con el atajo de abajo para no tener
          que buscarla a mano. */}
      {loteBloqueado && (
        <Modal open title="No se puede anular" onClose={() => setLoteBloqueado(null)} size="sm">
          <div className="flex flex-col gap-4">
            <div className="bg-orange-50 border border-orange-100 rounded-xl px-4 py-3 text-xs text-orange-800">
              Este lote tiene una administración activa -- Paciente: <span className="font-bold">{loteBloqueado.uso.pacienteNombre}</span>, {fmtTs(loteBloqueado.uso.fecha)}. Anulá primero ese registro en Libro 2 antes de poder corregir el lote.
            </div>
            <div className="flex gap-2 justify-end">
              <Btn variant="outline" onClick={() => setLoteBloqueado(null)}>Cerrar</Btn>
              {onIrALibro2 && (
                <Btn onClick={() => {
                  onIrALibro2("pacientes", { busqueda: loteBloqueado.uso.pacienteDni });
                  setLoteBloqueado(null);
                }}>
                  Ir a Libro 2
                </Btn>
              )}
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
