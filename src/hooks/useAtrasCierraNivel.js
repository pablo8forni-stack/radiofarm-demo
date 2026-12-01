import { useEffect, useRef } from "react";

// Botón atrás de Android (PWA en display:standalone, sin router, sin ninguna
// entrada de historial hoy -- confirmado por investigación de lectura previa)
// cierra la app en vez de volver al nivel anterior (modal, VialDetalle,
// formulario inline). Esta es la ÚNICA pieza que toca el History API en todo
// el repo -- Pablo aprobó el plan "opción C ampliada": sólo modales/detalle/
// formularios inline, NUNCA la navegación entre pestañas/subpestañas
// (App.jsx, `vista`/`tab`) ni firestore.rules.
//
// Diseño (pila compartida a nivel de MÓDULO, no de componente): popstate es
// un evento global del navegador -- necesita saber cuál es el nivel "de más
// arriba" entre TODOS los que estén abiertos a la vez (ej. un modal de
// anular sobre VialDetalle), no sólo el de la instancia que lo montó.
//
// Límite conocido, documentado a propósito (barrido de los 32 consumidores
// de Modal.jsx + VialDetalle, Commit 2, 30/11 -- NINGÚN caso real hoy, pero
// queda escrito para quien agregue uno nuevo): si un nivel HIJO y su nivel
// PADRE se abrieran en el MISMO commit (los 2 montando por primera vez a la
// vez, nunca uno vía un click posterior sobre el otro ya montado), React
// corre los efectos de los hijos ANTES que los del padre -- el hijo
// pushearía primero, el padre después, dejando al PADRE como tope de pila
// (al revés de lo visual: el hijo está arriba en pantalla). Hoy esto no
// pasa en ningún lugar del repo -- cada modal abre por un click explícito
// DESPUÉS de que la pantalla/nivel que lo contiene ya está montado, nunca
// en el mismo render. Si algún día se agrega un caso que viole esto, hay
// que abrir ese nivel hijo en un efecto separado que corra DESPUÉS del
// padre, o pasarle su apertura como callback desde el padre ya montado.
const pila = [];

// Contador de "popstates programáticos a ignorar" (ajuste obligatorio de
// Pablo, 30/11): history.back()/history.go() son ASÍNCRONOS y disparan su
// propio popstate más adelante -- sin este contador, cerrar con la X un
// modal apilado sobre VialDetalle saca el modal de la pila, llama a
// history.back(), y el popstate resultante (que llega DESPUÉS, ya con el
// modal afuera) cerraría VialDetalle por error, porque para ese momento ya
// es el nuevo tope de pila. Cada vez que ESTE módulo mueve el historial por
// su cuenta (nunca el usuario), incrementa el contador ANTES de la llamada;
// el handler global, si lo ve en 1 o más, lo decrementa y no toca la pila.
let popstatesProgramaticosAIgnorar = 0;

// Autolimpieza del contador (Etapa 3b, 30/11, hallazgo real -- NO sólo
// hipotético en jsdom, ver comentario largo de consumirCicloDeCierre más
// abajo): si el popstate esperado para un crédito nunca llega (un
// navegador real podría perder una navegación encolada igual que jsdom, no
// confirmado todavía sin dispositivo), ese crédito quedaría trabado para
// siempre -- el PRÓXIMO atrás real del usuario se ignoraría por error en
// vez de cerrar lo que corresponde. Cola FIFO de timers, uno por crédito
// (nunca un solo timer global): consumirCreditoPorPopstate() saca y cancela
// el MÁS VIEJO -- asume que las navegaciones programáticas resuelven más o
// menos en el orden en que se encolaron, igual que cualquier cola de
// trabajo async. Al vencer, un timer decrementa 1 -- NUNCA resetea el
// contador entero a 0 -- para no pisar el crédito de otro ciclo que
// legítimamente sigue en vuelo.
//
// 500ms (plazo a ajustar con la prueba en Android real, por eso es una
// constante con nombre, no un número suelto): en nuestras propias pruebas
// (jsdom) un history.back()/go() resuelve en milisegundos, nunca cerca de
// esto -- da margen amplio sin demora perceptible para la técnica si el
// popstate de verdad nunca llega.
//
// Riesgo residual DOCUMENTADO, no resuelto (decisión explícita de Pablo:
// sin el Set de estados esperados, sólo el contador simple) -- si el
// popstate llega TARDE, después de que su timer ya decrementó el crédito,
// manejarPopState ya no tiene forma de reconocerlo como "propio": lo trata
// como un atrás real del usuario y cierra lo que esté en el tope de la
// pila en ese momento, sin relación con la navegación original. Cubierto
// con un test que DOCUMENTA este comportamiento tal cual es, no que lo
// arregla (ver useAtrasCierraNivel.test.js).
export const TIMEOUT_AUTOLIMPIEZA_CREDITO_MS = 500;
const colaDeCreditos = []; // ids de setTimeout, en el orden en que se registraron

function registrarCreditoAIgnorar() {
  popstatesProgramaticosAIgnorar++;
  const timerId = setTimeout(() => {
    const idx = colaDeCreditos.indexOf(timerId);
    if (idx !== -1) colaDeCreditos.splice(idx, 1);
    popstatesProgramaticosAIgnorar = Math.max(0, popstatesProgramaticosAIgnorar - 1);
  }, TIMEOUT_AUTOLIMPIEZA_CREDITO_MS);
  colaDeCreditos.push(timerId);
}

function consumirCreditoPorPopstate() {
  popstatesProgramaticosAIgnorar = Math.max(0, popstatesProgramaticosAIgnorar - 1);
  const timerId = colaDeCreditos.shift(); // FIFO -- el crédito más viejo se consume primero
  if (timerId != null) clearTimeout(timerId);
}

// Agrupamiento de cierres del mismo ciclo (Etapa 3b, 30/11): cuando 2+
// niveles se desmontan en el MISMO ciclo síncrono de React (ej. cambio de
// pestaña con VialDetalle + su formulario todavía abiertos -- App.jsx deja
// de renderizar TODO ese subárbol de una sola vez), cada cleanup llamaba a
// su PROPIO history.back() -- N llamadas encoladas casi al mismo tiempo,
// antes de que la primera resuelva. Hallazgo real de esta sesión: en
// jsdom, sólo la 1ª de ellas dispara su popstate -- las siguientes se
// PIERDEN por completo (confirmado con una espera real de 500ms en una
// ronda anterior). Si un navegador real hace lo mismo, el contador de
// arriba quedaría permanentemente desincronizado.
//
// Arreglo: en vez de navegar en cada cleanup, se acumula cuántos niveles
// se cerraron en este ciclo y se hace UNA sola navegación -- history.go(-n)
// dispara exactamente 1 popstate sin importar cuántos pasos salte (a
// diferencia de n llamadas a back()/go(1), que en jsdom pierden todas
// menos la primera). queueMicrotask (no un setTimeout(,0)) -- React corre
// TODOS los cleanups de un mismo desmontaje de forma síncrona, sin ceder
// el control entre uno y otro; para cuando el microtask llega a correr, ya
// pasaron todos los cleanups de ESE ciclo y profundidadPendienteEnEsteCiclo
// tiene el total correcto. Un cierre que llega en un ciclo DISTINTO (ej.
// un atrás real mucho después) encuentra el contador ya en 0 -- arranca su
// propio ciclo, con su propio go(-1) y su propio crédito, sin tocar nada
// de esto.
let profundidadPendienteEnEsteCiclo = 0;

function consumirCicloDeCierre() {
  const n = profundidadPendienteEnEsteCiclo;
  profundidadPendienteEnEsteCiclo = 0;
  if (n === 0) return; // defensivo -- no debería poder pasar
  registrarCreditoAIgnorar();
  history.go(-n);
}

// Bloqueo de PIN (useAppLock, decisión de Pablo 30/11): "atrás" se trata
// exactamente igual que el bloqueo de guardado de un nivel puntual -- no
// cierra nada, restaura la profundidad -- pero es un bloqueo GLOBAL (no de
// un nivel de la pila en particular, puede no haber ningún nivel abierto y
// aun así corresponder ignorar el atrás si la pantalla de PIN está encima
// de todo). Set vía marcarAppBloqueada() -- ver useAppLock.js en una etapa
// posterior; esta pieza queda lista y probada acá, todavía sin cablear.
let appBloqueada = false;

let contadorId = 0;
let listenerGlobalRegistrado = false;

function restaurarProfundidadSinNuevaEntrada() {
  // history.go(1) en vez de un 2º pushState: el popstate que nos trajo acá
  // ya movió el cursor de historial UNA posición atrás, pero la entrada
  // "de adelante" (donde estábamos antes de ese popstate) sigue existiendo
  // en la pila de sesión del navegador -- nadie hizo pushState/replaceState
  // en el medio, así que go(1) vuelve a ESA MISMA entrada en vez de crear
  // una nueva. Un 2º pushState en cambio haría crecer history.length en 1
  // por cada intento de atrás bloqueado (ej. 3 toques de atrás mientras
  // guarda = 3 entradas de más que después habría que desenredar) -- go(1)
  // no tiene ese problema, la profundidad real de la pila nunca cambia por
  // esto.
  registrarCreditoAIgnorar();
  history.go(1);
}

function manejarPopState() {
  if (popstatesProgramaticosAIgnorar > 0) {
    consumirCreditoPorPopstate();
    return;
  }
  if (pila.length === 0) return;
  const tope = pila[pila.length - 1];
  if (appBloqueada || tope.bloqueadoRef.current) {
    restaurarProfundidadSinNuevaEntrada();
    return;
  }
  pila.pop();
  // Mismo callback que ya usa el botón visible (X/Cancelar/Volver) -- nunca
  // un camino paralelo, por diseño explícito del plan aprobado.
  tope.cerrarRef.current();
}

function asegurarListenerGlobal() {
  if (listenerGlobalRegistrado) return;
  window.addEventListener("popstate", manejarPopState);
  listenerGlobalRegistrado = true;
}
asegurarListenerGlobal();

// Llamado desde useAppLock/App.jsx (etapa posterior, todavía sin cablear) --
// mientras bloqueada=true, un atrás con la pila NO vacía se trata como un
// nivel bloqueado por guardado (no cierra, restaura la profundidad). Con la
// pila VACÍA, manejarPopState corta antes de llegar a este chequeo (ver
// `if (pila.length === 0) return;` arriba) -- en la raíz, con la pantalla
// de PIN encima, el atrás sigue cerrando la app, igual que en la raíz sin
// PIN. Decisión de Pablo (30/11): ese comportamiento es aceptable, no hace
// falta interceptarlo.
export function marcarAppBloqueada(bloqueada) {
  appBloqueada = bloqueada;
}

// abierto: boolean -- true mientras este nivel deba "ocupar" un paso de
// atrás. cerrar: callback visible existente (onClose/onVolver) -- nunca se
// inventa uno nuevo. bloqueado: true mientras una operación de guardado
// esté en curso para ESTE nivel puntual (ver tabla de flags ya existentes
// en el plan) -- atrás no hace nada mientras sea true.
export function useAtrasCierraNivel(abierto, cerrar, bloqueado = false) {
  const cerrarRef = useRef(cerrar);
  cerrarRef.current = cerrar;
  const bloqueadoRef = useRef(bloqueado);
  bloqueadoRef.current = bloqueado;

  useEffect(() => {
    if (!abierto) return undefined;
    const id = ++contadorId;
    history.pushState({ __atrasCierraNivel: id }, "", location.href);
    pila.push({ id, cerrarRef, bloqueadoRef });
    // El cleanup corre TANTO si `abierto` pasa a false (cierre normal, por
    // X/Cancelar/guardado exitoso -- el consumidor ya llamó a su propio
    // cerrar() antes de que este efecto se re-ejecute) COMO si el
    // componente se desmonta estando todavía abierto (ej. cambio de
    // pestaña con un modal abierto) -- mismo código para los 2 casos,
    // pedido explícito de Pablo, consecuencia directa de cómo React ya
    // trata limpieza-por-cambio-de-deps y limpieza-por-desmontaje por
    // igual.
    return () => {
      const idx = pila.findIndex((e) => e.id === id);
      // idx === -1: el propio handler de popstate ya sacó esta entrada de
      // la pila y ya llamó a cerrar() -- no hay nada más que limpiar, y
      // sobre todo NO hay que tocar el historial de nuevo (esa entrada de
      // historial ya la consumió el popstate real del usuario).
      if (idx === -1) return;
      pila.splice(idx, 1);
      if (profundidadPendienteEnEsteCiclo === 0) queueMicrotask(consumirCicloDeCierre);
      profundidadPendienteEnEsteCiclo++;
    };
  }, [abierto]);
}

// Sólo para tests -- limpia el estado de módulo (pila, contador, bloqueo
// global, cola de timers de autolimpieza y ciclo de cierre pendiente)
// entre test cases. Nunca se usa en código de producción.
export function __resetParaTests() {
  pila.length = 0;
  popstatesProgramaticosAIgnorar = 0;
  appBloqueada = false;
  profundidadPendienteEnEsteCiclo = 0;
  colaDeCreditos.forEach((timerId) => clearTimeout(timerId));
  colaDeCreditos.length = 0;
}

// Sólo para tests -- lee el contador de "popstates programáticos a
// ignorar" SIN consumirlo. Permite a un afterEach genérico drenar
// exactamente los popstates que un cleanup() recién disparó (ver
// Modal.test.jsx): se lee el contador antes y después de cleanup(), la
// diferencia es cuántos popstate hay que esperar -- sin asumir de antemano
// cuántos niveles quedaron montados en ese test.
export function __popstatesPendientesParaTests() {
  return popstatesProgramaticosAIgnorar;
}

// Sólo para tests -- cuántos niveles hay registrados en la pila ahora
// mismo. Pensado para el caso StrictMode (ver useAtrasCierraNivel.test.js):
// confirmar DIRECTO que no quedó un nivel duplicado, sin inferirlo
// encadenando más atrás reales (que resultaron frágiles -- la posición real
// del navegador puede quedar momentáneamente desalineada del bookkeeping de
// la pila durante el montaje-desmontaje-montaje sincrónico de StrictMode,
// ver el comentario largo en el test).
export function __pilaLongitudParaTests() {
  return pila.length;
}

// Sólo para tests -- cuántos timers de autolimpieza hay pendientes en la
// cola FIFO ahora mismo. Confirma que consumirCreditoPorPopstate cancela
// el timer del crédito que acaba de consumir (y no deja ninguno
// "colgado" que después, al vencer solo, decremente un crédito de otro
// ciclo sin relación).
export function __colaDeCreditosLongitudParaTests() {
  return colaDeCreditos.length;
}
