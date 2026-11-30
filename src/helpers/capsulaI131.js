// Stock hijo cápsula de I-131 (28/11, plan madre/hijo, Etapa 3a) --
// funciones puras, SEPARADAS de decaimientoI131.js a propósito: una
// cápsula no tiene volumenInicial (firestore.rules lo prohíbe, ver
// Etapa 1), así que nunca pasa por estadoDecaimientoVial/actividadRestante
// (esas dividen por volumen) -- sólo reusa actividadTeorica (decaimiento
// puro por tiempo, vida media 8,02 d), que no necesita volumen.
import { actividadTeorica } from "./decaimientoI131.js";
import { diferenciaDias } from "./formato.js";

// D16 (plan madre/hijo, Etapa 3b-2b): rango de la fecha de administración
// de un USO de cápsula, SIEMPRE relativo a HOY -- a propósito una función
// DISTINTA de calcularCapsulaOficial/D11 de abajo, que es relativo a la
// fecha de la ETIQUETA. Futuro: bloqueo duro para cualquiera -- un uso
// nunca se registra "por adelantado", sin excepción de admin. Pasado
// (cualquier día antes de hoy): sólo un admin, y sólo con un motivo no
// vacío (mismo criterio que el motivo de anulación) -- un técnico nunca
// puede cargar una fecha ya pasada. Pura y testeable a propósito: tanto el
// servicio (usarCapsula, actas.js) como la pantalla (VialDetalle.jsx)
// llaman a ESTA MISMA función para no poder desalinearse entre sí (la
// pantalla bloquea el botón ANTES de llegar al servicio, pero el
// servicio vuelve a validar igual -- nunca confía sólo en el cliente).
export function validarRangoFechaAdministracionCapsula({ fechaAdministracion, hoy, esAdmin, motivo }) {
  const diasDesdeHoy = diferenciaDias(hoy, fechaAdministracion);
  if (diasDesdeHoy > 3) {
    return { ok: false, razon: "futura", mensaje: "La fecha de administración no puede ser más de 3 días en el futuro." };
  }
  if (diasDesdeHoy < 0) {
    if (!esAdmin) {
      return { ok: false, razon: "pasada_sin_admin", mensaje: "Sólo un admin puede registrar una fecha de administración pasada." };
    }
    if (!motivo || !motivo.trim()) {
      return { ok: false, razon: "pasada_sin_motivo", mensaje: "Ingresá un motivo para usar una fecha de administración pasada." };
    }
    return { ok: true, esRetroactiva: true };
  }
  return { ok: true, esRetroactiva: false };
}

// D11 (plan madre/hijo): la cápsula se etiqueta con una actividad oficial
// para un día dado (actividadEtiqueta/fechaEtiqueta). Si se administra otro
// día, se corrige por decaimiento (diasDiferencia > 0); si se administra
// ANTES del día de la etiqueta (diasDiferencia < 0), no hay corrección
// válida -- eso es un error de carga, se bloquea (D11, mensaje claro en el
// servicio, no acá). 0 días: el valor de la etiqueta tal cual, sin pasar
// por actividadTeorica (evita cualquier ruido de punto flotante en el caso
// más común).
// Error máximo documentado (D11, aritmética confirmada 28/11): la
// ambigüedad de ±1 día entero (sin hora) produce un error RELATIVO máximo
// de 1 - e^(-ln(2)/8,02) ≈ 8,3% del valor corregido -- nunca "puntos
// porcentuales" aditivos, es multiplicativo (factor de decaimiento de 1
// día).
// Redondeo a 2 decimales (28/11, Etapa 3a -- revisión de Pablo) -- mismo
// idioma Math.round(x*N)/N que ya usan volumenTotalDilucion/microCiAMCi
// (unidadesI131.js) para evitar artefactos tipo 0.0883000000000001. NO es
// a prueba de todos los empates x,xx5 (1.005*100 da 100.49999999999999 en
// punto flotante, así que Math.round lo baja a 1.00, no 1.01 -- ver tests)
// -- mismo riesgo conocido y aceptado que el resto de esta app, nunca
// resuelto con un epsilon extra porque ningún otro redondeo de acá lo
// hace. Se usa SOLO sobre el valor YA corregido por decaimiento
// (diasDiferencia > 0) -- con 0 días el valor del ingreso se guarda tal
// cual, sin tocar.
export function redondearActividadOficial(valor) {
  return Math.round(valor * 100) / 100;
}

export function calcularCapsulaOficial({ actividadEtiqueta, fechaEtiqueta, fechaAdministracion }) {
  const diasDiferencia = diferenciaDias(fechaEtiqueta, fechaAdministracion);
  if (diasDiferencia < 0) {
    return { diasDiferencia, actividadOficial: null, corregida: false, bloqueado: true };
  }
  if (diasDiferencia === 0) {
    return { diasDiferencia, actividadOficial: actividadEtiqueta, corregida: false, bloqueado: false };
  }
  const corregido = actividadTeorica(actividadEtiqueta, diasDiferencia);
  return { diasDiferencia, actividadOficial: redondearActividadOficial(corregido), corregida: true, bloqueado: false };
}

// Estado binario de la cápsula (disponible/usada) -- SIN pasar por
// estadoDecaimientoVial (esa función espera volumenInicial, que una
// cápsula nunca tiene). `extracciones` ya viene filtrada a las de la
// propia sede (mismo criterio que el resto de la pantalla); `anulaciones`
// es el Map/Set anulaId->doc ya armado en pantalla (mismo patrón que
// loteTieneVigenteConDatos, elucionGenerador.js). Un uso ANULADO libera la
// cápsula de nuevo -- no hay estado "vencida" (D8: a diferencia de un
// vial, la cápsula no decae por volumen, y el plan no pidió vencimiento
// propio para ella).
export function estadoCapsula(capsulaId, extracciones, anulaciones) {
  const usoActivo = extracciones.some((e) => e.usoCapsulaDe === capsulaId && !anulaciones.has(e.id));
  return usoActivo ? "usada" : "disponible";
}

const CAP_INTENTOS_CAPSULA = 5;

// Próximo intento n (1..5) para un uso de cápsula -- MISMO criterio que ya
// usa usarCapsula del lado del servicio (actas.js), reescrito como función
// PURA sobre datos YA CARGADOS en el cliente (Etapa B2, 29/11): el id
// capsula_<vialId>_<n> es determinístico y create-only (firestore.rules) --
// una vez escrito, ese id queda usado PARA SIEMPRE así esté anulado (no se
// reescribe, se pasa al siguiente n). Recorre n=1..5: si el id todavía no
// existe en `extracciones`, ese n está libre. Si existe y está anulado
// (anulaciones.has), se descarta y sigue al próximo n. Si existe y NO está
// anulado, la cápsula tiene un uso ACTIVO -- no hay ningún n disponible
// (null); en la práctica esto no debería pasar nunca si el llamador sólo
// ofrece cápsulas con estadoCapsula()==='disponible', pero la función es
// defensiva igual. Si los 5 ya existen y los 5 están anulados, también
// devuelve null -- el servicio (crearDosisConUsoCapsula) da el mensaje
// amigable en cualquiera de los 2 casos, sin distinguirlos (la pantalla ya
// filtra lo primero antes de llegar acá).
export function siguienteIntentoCapsula(vialId, extracciones, anulaciones) {
  for (let n = 1; n <= CAP_INTENTOS_CAPSULA; n++) {
    const id = `capsula_${vialId}_${n}`;
    const existe = extracciones.some((e) => e.id === id);
    if (!existe) return n;
    if (!anulaciones.has(id)) return null;
  }
  return null;
}

// Fecha futura (Etapa B2/B3, 29/11, decisión de Pablo) -- EXCEPCIÓN
// SOLO-CLIENTE más (no reforzada por firestore.rules, mismo criterio que
// D9/D2/D11 de este mismo plan): a diferencia de una carga tardía normal
// (fechaRealAtencion de un día anterior, sin cápsula -- eso sigue sin
// ninguna validación, como siempre), una fecha FUTURA sólo se bloquea
// cuando hay una cápsula de stock elegida, porque el valor OFICIAL
// (calcularCapsulaOficial) depende de esta fecha para decaer la etiqueta
// -- no tiene sentido "oficial" de un día que todavía no llegó. Pantalla
// (TabPacientes.jsx) y servicio (crearDosisConUsoCapsula, actas.js) llaman
// a ESTA MISMA función para no poder desalinearse (mismo criterio ya
// usado para D11/D16 en la ronda anterior).
export function fechaCapsulaEsFutura(fechaParaOficial, hoyISO) {
  return diferenciaDias(hoyISO, fechaParaOficial) > 0;
}
