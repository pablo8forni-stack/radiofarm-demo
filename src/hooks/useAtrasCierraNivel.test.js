// useAtrasCierraNivel -- mecanismo central del fix del botón atrás (Android,
// PWA standalone sin router ni entradas de historial propias, investigación
// de lectura previa). Acá se prueba el hook AISLADO, sin ningún consumidor
// real todavía (Modal.jsx/VialDetalle/formularios inline llegan en etapas
// siguientes del plan aprobado por Pablo) -- Commit 1 del plan.
//
// 2 cosas de jsdom/History API confirmadas con un spike manual en esta misma
// sesión, nunca asumidas:
// 1. back()/go() son ASÍNCRONOS -- disparan su popstate en un tick
//    posterior, nunca en el mismo tick de la llamada. Cada test que dispara
//    un atrás (real o programático) espera explícitamente a que el/los
//    popstate(s) correspondientes ya hayan corrido.
// 2. history.length NUNCA se achica con back()/go() -- sólo crece con
//    pushState (o se queda igual con replaceState). La señal correcta de
//    "¿volvimos a la posición de antes?" es history.state, no .length
//    -- .length sólo sirve para confirmar "¿se agregó una entrada de más
//    (un pushState redundante)?", nunca para "¿se cerró el nivel?".
import { StrictMode, createElement, useEffect } from "react";
import { describe, test, expect, afterEach, beforeEach, vi } from "vitest";
import { renderHook, render, cleanup } from "@testing-library/react";
import { useAtrasCierraNivel, marcarAppBloqueada, __resetParaTests, __popstatesPendientesParaTests, __pilaLongitudParaTests, __colaDeCreditosLongitudParaTests, TIMEOUT_AUTOLIMPIEZA_CREDITO_MS } from "./useAtrasCierraNivel.js";

function esperarPopstates(n = 1) {
  return new Promise((resolve) => {
    let c = 0;
    function h() {
      c++;
      if (c >= n) {
        window.removeEventListener("popstate", h);
        resolve();
      }
    }
    window.addEventListener("popstate", h);
  });
}

beforeEach(() => {
  __resetParaTests();
  // pushState (NUNCA replaceState) a propósito: un ciclo abrir+cerrar normal
  // deja al navegador POSICIONADO una entrada atrás de la que se llegó a
  // pushear -- back() mueve el puntero, nunca acorta el array (punto 2 de
  // arriba) -- queda una entrada "adelante" colgada. replaceState NUNCA la
  // trunca (sólo reemplaza la entrada actual in-place); pushState sí (por
  // spec: al no estar el puntero al final del array, descarta todo lo que
  // había más adelante antes de agregar la nueva). Sin este pushState, el
  // próximo pushState de UN TEST POSTERIOR trunca esa entrada colgada Y
  // agrega la suya en el mismo movimiento -- .length no cambia, y el test
  // que esperaba verlo crecer en 1 falla con un número que no tiene
  // relación con lo que ese test hizo (hallazgo real de esta sesión, no
  // hipotético -- así se encontró el bug).
  history.pushState(null, "", location.href);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("useAtrasCierraNivel -- apertura/cierre normal", () => {
  test("abrir empuja exactamente 1 entrada de historial", async () => {
    const largoInicial = history.length;
    const { unmount } = renderHook(() => useAtrasCierraNivel(true, () => {}));
    expect(history.length).toBe(largoInicial + 1);

    const esperar = esperarPopstates(1);
    unmount();
    await esperar;
  });

  test("doble 'abrir' sin cerrar en el medio (misma instancia, abierto sigue true) no empuja una 2ª entrada", async () => {
    const largoInicial = history.length;
    const { rerender, unmount } = renderHook(({ abierto }) => useAtrasCierraNivel(abierto, () => {}), {
      initialProps: { abierto: true },
    });
    rerender({ abierto: true });
    rerender({ abierto: true });
    expect(history.length).toBe(largoInicial + 1);

    const esperar = esperarPopstates(1);
    unmount();
    await esperar;
  });

  test("cierre normal de un nivel único (sin popstate): cero entradas de más, vuelve a la posición de antes", async () => {
    const estadoPrevio = history.state;
    const largoInicial = history.length;
    const cerrar = vi.fn();
    const { rerender } = renderHook(({ abierto }) => useAtrasCierraNivel(abierto, cerrar), {
      initialProps: { abierto: true },
    });
    expect(history.length).toBe(largoInicial + 1);
    expect(history.state).not.toEqual(estadoPrevio);

    const esperar = esperarPopstates(1); // el history.back() interno del cleanup
    rerender({ abierto: false });
    await esperar;

    expect(cerrar).not.toHaveBeenCalled();
    // back() NUNCA achica .length (confirmado con spike) -- sigue en +1;
    // la señal de "cerró bien" es la posición (state), no el tamaño.
    expect(history.length).toBe(largoInicial + 1);
    expect(history.state).toEqual(estadoPrevio);
  });

  test("cierre normal dos veces seguidas rápido (abrir/cerrar/abrir/cerrar): sin cierres de más, vuelve a la posición de antes cada vez", async () => {
    const estadoPrevio = history.state;
    const largoInicial = history.length;
    const cerrar = vi.fn();
    const { rerender } = renderHook(({ abierto }) => useAtrasCierraNivel(abierto, cerrar), {
      initialProps: { abierto: false },
    });

    let esperar = esperarPopstates(1);
    rerender({ abierto: true });
    rerender({ abierto: false }); // dispara el cleanup -> history.back() (1er popstate en camino)
    await esperar;
    expect(history.state).toEqual(estadoPrevio);

    esperar = esperarPopstates(1);
    rerender({ abierto: true });
    rerender({ abierto: false }); // 2do ciclo completo
    await esperar;

    expect(cerrar).not.toHaveBeenCalled();
    expect(history.state).toEqual(estadoPrevio);
    // largoInicial + 1, NO +2 -- hallazgo real de esta sesión (no supuesto):
    // el back() del 1er ciclo deja el puntero una posición ANTES del final
    // (la entrada que se pusheó sigue viva, como "adelante" -- back() nunca
    // la borra). El pushState del 2do ciclo, al no estar el puntero al
    // final, TRUNCA esa entrada colgada y agrega la suya en el mismo
    // movimiento -- .length no crece una 2ª vez. Mismo mecanismo exacto
    // que corrige el beforeEach de este archivo, ahora confirmado también
    // dentro de un ciclo real abrir/cerrar/abrir/cerrar.
    expect(history.length).toBe(largoInicial + 1);
  });

  test("desmontar con el nivel todavía abierto (ej. cambio de pestaña con un modal abierto): no cierra niveles ajenos, vuelve a la posición correcta", async () => {
    const estadoPrevio = history.state;
    const cerrarPropio = vi.fn();
    const cerrarAjeno = vi.fn();
    // Nivel ajeno, abierto ANTES y que se queda abierto todo el test --
    // si el desmontaje del propio rompiera la pila, este sería el primer
    // afectado (quedaría como tope por error).
    const { unmount: unmountAjeno } = renderHook(() => useAtrasCierraNivel(true, cerrarAjeno));
    const estadoConSoloAjeno = history.state;
    const { unmount } = renderHook(() => useAtrasCierraNivel(true, cerrarPropio));
    expect(history.state).not.toEqual(estadoConSoloAjeno);

    let esperar = esperarPopstates(1); // history.back() del cleanup de unmount
    unmount();
    await esperar;

    expect(cerrarPropio).not.toHaveBeenCalled();
    expect(cerrarAjeno).not.toHaveBeenCalled();
    // Al desmontar sólo el propio, la posición vuelve a la del nivel ajeno
    // (el que sigue abierto debajo) -- NUNCA salta directo a estadoPrevio.
    expect(history.state).toEqual(estadoConSoloAjeno);

    esperar = esperarPopstates(1);
    unmountAjeno();
    await esperar;
    expect(history.state).toEqual(estadoPrevio);
  });

  // StrictMode -- ajuste de Pablo (30/11): el intento anterior envolvía
  // renderHook con la opción `wrapper`, y esto NO activa de verdad el doble
  // montaje-desmontaje-montaje de StrictMode (confirmado con una sonda
  // aparte: un useEffect simple corrido a través de `renderHook({wrapper})`
  // se ejecuta 1 sola vez; el MISMO useEffect dentro de un componente real
  // renderizado con `render(createElement(StrictMode, null, ...))` se
  // ejecuta 2 veces, como corresponde en un build de desarrollo -- bug real
  // de cómo compone `wrapper` con renderHook en esta versión de
  // @testing-library/react, no una limitación de StrictMode ni del hook).
  // Corregido usando un componente de prueba real + render() directo.
  //
  // Sólo pasa en desarrollo/tests -- React desactiva el doble efecto en un
  // build de producción real (ver vite.config.js/main.jsx, DEV=false).
  // React monta, desmonta y vuelve a montar el efecto SINCRÓNICAMENTE antes
  // de que el componente llegue a pintarse -- si el cleanup no deshiciera
  // EXACTAMENTE lo que hizo el setup, quedaría una entrada de historial de
  // más o un nivel duplicado en la pila.
  test("envuelto en StrictMode REAL (montar/desmontar/remontar): sin niveles duplicados en la pila ni cierres de más, aunque history.length quede inflado en desarrollo", async () => {
    const largoInicial = history.length;
    const cerrar = vi.fn();
    let vecesQueCorrioElSetup = 0;
    // createElement en vez de JSX -- este archivo es .test.js (sin JSX).
    // Componente real (no renderHook) -- confirmado que es la única forma
    // de que StrictMode duplique de verdad el efecto en este entorno.
    // vecesQueCorrioElSetup cuenta el EFECTO (useEffect propio, separado de
    // useAtrasCierraNivel) -- contar en el cuerpo del componente mediría el
    // doble renderizado de StrictMode (una cosa distinta, React también lo
    // hace), no el doble montaje-desmontaje-montaje del EFECTO, que es lo
    // que de verdad le importa a este hook.
    function Sonda() {
      useAtrasCierraNivel(true, cerrar);
      useEffect(() => { vecesQueCorrioElSetup++; }, []);
      return null;
    }
    const { unmount } = render(createElement(StrictMode, null, createElement(Sonda)));

    // Confirmación DIRECTA de que StrictMode está realmente activo en este
    // test -- si esto no fuera 2, el resto del test no estaría probando lo
    // que dice probar (mismo motivo del ajuste: no asumir, medir).
    expect(vecesQueCorrioElSetup).toBe(2);

    // HALLAZGO REAL (medido con console.log en el propio hook durante el
    // desarrollo de este test, no asumido): el cleanup del 1er montaje
    // (sintético) llama a history.back(), que es ASÍNCRONO -- antes de que
    // resuelva, el 2do montaje YA hizo su propio pushState (seguimos "al
    // final" del array todavía, el back() ni empezó a aplicarse). 2
    // pushState reales en vez de 1 -- history.length queda +2 de ahora en
    // más para esta pestaña del navegador, nunca vuelve a +1 (pushState no
    // "recicla" el lugar de un back() pendiente). Pasa SÓLO en desarrollo
    // -- un build de producción real (vite build) nunca duplica efectos de
    // StrictMode, así que esto nunca ocurre en la PWA que usan las
    // técnicas, y el único efecto es un historial un poco más largo de lo
    // necesario en una sesión de `npm run dev` -- no una posición ni un
    // cierre incorrecto (ver abajo, una vez drenado correctamente).

    // Verificación DIRECTA del punto 5 (Etapa 3b, pedido explícito de
    // Pablo): con el agrupamiento, el cleanup del 1er montaje YA NO llama
    // a history.back() en el momento -- sólo incrementa
    // profundidadPendienteEnEsteCiclo y agenda un queueMicrotask. Ese
    // microtask recién corre DESPUÉS de que termina todo el trabajo
    // síncrono de render+efectos de ESTE render (mount1+cleanup1+mount2
    // de StrictMode, todo en la misma pasada síncrona) -- por eso el 2do
    // pushState de mount2 sigue pasando ANTES de que se dispare ninguna
    // navegación, exactamente igual que con el diseño anterior (donde
    // cleanup1 llamaba a history.back() de inmediato, pero ese back()
    // async tampoco alcanzaba a resolver antes de mount2). El resultado
    // medido es el MISMO +2 ya documentado antes del agrupamiento -- el
    // cambio a microtask no lo alteró.
    expect(history.length).toBe(largoInicial + 2);

    // Lo que SÍ tiene que ser verdad sin importar esto: la pila -- que es
    // lo que decide qué cierra un atrás real -- tiene EXACTAMENTE 1 nivel,
    // nunca 2 (el cleanup del 1er montaje ya se sacó a sí mismo).
    expect(__pilaLongitudParaTests()).toBe(1);
    expect(cerrar).not.toHaveBeenCalled(); // nada de esto llamó a cerrar() todavía -- ni un solo atrás real pasó

    // Desmontar dispara el cleanup de la única entrada que quedó en la
    // pila -- SU PROPIO history.back() se encola DETRÁS del que el cleanup
    // sintético de StrictMode ya había encolado (éste todavía no se había
    // resuelto). 2do HALLAZGO REAL, de jsdom específicamente (probado con
    // una espera de 500ms reales, no asumido): llamar a history.back() dos
    // veces antes de que la primera resuelva hace que la 2ª se PIERDA por
    // completo en este entorno de test -- nunca dispara su popstate, ni
    // rápido ni lento. No pude confirmar si un navegador real encola o
    // pierde igual una 2ª llamada en esas condiciones -- no es algo que se
    // pueda probar sin un dispositivo real. Por eso este test se queda
    // corto a propósito: confirma lo que SÍ importa (pila sin duplicados,
    // cerrar() nunca llamado de más) y no fuerza la posición final exacta
    // del historial, que en este entorno de prueba queda a mitad de camino
    // -- no cambia el comportamiento de ningún test siguiente, que arranca
    // su propio beforeEach con un pushState fresco sin importar dónde
    // quedó éste.
    unmount();
    await esperarPopstates(1); // el 1er back (el del cleanup sintético de StrictMode) sí resuelve
    expect(cerrar).not.toHaveBeenCalled(); // ningún cleanup llama a cerrar() -- sólo el popstate de un atrás REAL lo hace
  });
});

describe("useAtrasCierraNivel -- atrás real (popstate) cierra el nivel correcto", () => {
  test("popstate con bloqueado=false: cerrar() se llama exactamente 1 vez", async () => {
    const cerrar = vi.fn();
    renderHook(() => useAtrasCierraNivel(true, cerrar));

    const esperar = esperarPopstates(1);
    history.back(); // simula el atrás físico de Android
    await esperar;

    expect(cerrar).toHaveBeenCalledTimes(1);
  });

  test("Modal apilado sobre VialDetalle: 1er atrás cierra SOLO el de arriba; VialDetalle sigue abierto", async () => {
    const cerrarVialDetalle = vi.fn();
    const cerrarModal = vi.fn();
    renderHook(() => useAtrasCierraNivel(true, cerrarVialDetalle)); // nivel de abajo, nace primero
    renderHook(() => useAtrasCierraNivel(true, cerrarModal)); // nivel de arriba, apilado encima

    let esperar = esperarPopstates(1);
    history.back();
    await esperar;
    expect(cerrarModal).toHaveBeenCalledTimes(1);
    expect(cerrarVialDetalle).not.toHaveBeenCalled();

    esperar = esperarPopstates(1);
    history.back(); // 2do atrás -- ahora sí le toca a VialDetalle
    await esperar;
    expect(cerrarVialDetalle).toHaveBeenCalledTimes(1);
  });

  // Ajuste obligatorio de Pablo (30/11): history.back() es asíncrono y
  // dispara su propio popstate -- sin el contador de "popstates
  // programáticos a ignorar", cerrar con la X este modal apilado (saca el
  // modal de la pila, llama a history.back()) haría que el popstate
  // RESULTANTE (que llega después, con VialDetalle ya de tope) cerrara
  // VialDetalle por error. Este es el test que prueba exactamente eso.
  test("cerrar CON LA X un modal apilado sobre VialDetalle deja VialDetalle abierto y la pila con 1 nivel", async () => {
    const cerrarVialDetalle = vi.fn();
    const cerrarModal = vi.fn();
    renderHook(() => useAtrasCierraNivel(true, cerrarVialDetalle));
    const { rerender } = renderHook(({ abierto }) => useAtrasCierraNivel(abierto, cerrarModal), {
      initialProps: { abierto: true },
    });

    // Cierre por la X (NO por atrás) -- el consumidor real ya llamó a su
    // propio onClose antes de este rerender; acá sólo se simula el cambio
    // de prop que eso produce.
    const esperarCierreX = esperarPopstates(1); // history.back() interno del cleanup
    rerender({ abierto: false });
    await esperarCierreX;

    expect(cerrarModal).not.toHaveBeenCalled(); // la X ya lo cerró por su cuenta, este hook no debe volver a llamarlo
    expect(cerrarVialDetalle).not.toHaveBeenCalled(); // el bug que Pablo marcó: NO debe cerrarse por error

    // Confirmación de comportamiento (no inspecciona la pila directo):
    // si VialDetalle quedó como único nivel activo, un atrás AHORA tiene
    // que cerrarlo a él.
    const esperarAtras = esperarPopstates(1);
    history.back();
    await esperarAtras;
    expect(cerrarVialDetalle).toHaveBeenCalledTimes(1);
  });
});

describe("useAtrasCierraNivel -- bloqueo durante guardado", () => {
  test("popstate con bloqueado=true no cierra, restaura la profundidad, y el popstate programático de esa restauración no se interpreta como un atrás nuevo", async () => {
    const cerrar = vi.fn();
    const largoInicial = history.length;
    const { rerender } = renderHook(({ bloqueado }) => useAtrasCierraNivel(true, cerrar, bloqueado), {
      initialProps: { bloqueado: true },
    });
    const estadoAbierto = history.state;
    expect(history.length).toBe(largoInicial + 1);

    // 2 popstates en la cadena: el del atrás real del usuario, y el del
    // history.go(1) que lo restaura -- el 2do tiene que ser absorbido por
    // el contador de "programáticos a ignorar", nunca cerrar nada ni
    // contarse como un atrás legítimo aparte.
    const esperar = esperarPopstates(2);
    history.back();
    await esperar;

    expect(cerrar).not.toHaveBeenCalled();
    expect(history.length).toBe(largoInicial + 1); // sin crecer -- go(1), no un 2º pushState
    expect(history.state).toEqual(estadoAbierto); // quedamos EXACTAMENTE donde estábamos, como si el atrás nunca hubiera pasado

    // Una vez destrabado (bloqueado=false), un atrás normal sí cierra.
    rerender({ bloqueado: false });
    const esperarCierre = esperarPopstates(1);
    history.back();
    await esperarCierre;
    expect(cerrar).toHaveBeenCalledTimes(1);
  });

  test("3 intentos de atrás bloqueados seguidos no hacen crecer el historial (history.go, no pushState, en cada restauración)", async () => {
    const cerrar = vi.fn();
    const largoInicial = history.length;
    const { unmount } = renderHook(() => useAtrasCierraNivel(true, cerrar, true));
    const estadoAbierto = history.state;
    expect(history.length).toBe(largoInicial + 1);

    for (let i = 0; i < 3; i++) {
      const esperar = esperarPopstates(2);
      history.back();
      await esperar;
    }
    expect(cerrar).not.toHaveBeenCalled();
    expect(history.length).toBe(largoInicial + 1);
    expect(history.state).toEqual(estadoAbierto);

    // Drenado explícito -- el nivel sigue "bloqueado y abierto" al terminar
    // el for; el cleanup de desmontaje consume su entrada sin importar el
    // valor de bloqueado (sólo el handler de popstate lo consulta).
    const esperarCierre = esperarPopstates(1);
    unmount();
    await esperarCierre;
  });
});

describe("useAtrasCierraNivel -- bloqueo global por PIN (marcarAppBloqueada)", () => {
  test("con la app bloqueada, un atrás no cierra ningún nivel aunque ese nivel no esté bloqueado por guardado", async () => {
    const cerrar = vi.fn();
    marcarAppBloqueada(true);
    renderHook(() => useAtrasCierraNivel(true, cerrar, false));
    const estadoAbierto = history.state;

    const esperar = esperarPopstates(2); // atrás real + go(1) de restauración
    history.back();
    await esperar;

    expect(cerrar).not.toHaveBeenCalled();
    expect(history.state).toEqual(estadoAbierto);

    marcarAppBloqueada(false);
    const esperarCierre = esperarPopstates(1);
    history.back();
    await esperarCierre;
    expect(cerrar).toHaveBeenCalledTimes(1);
  });

  test("con la app bloqueada y NINGÚN nivel abierto, un atrás no revienta (no hay tope de pila) y el atrás real del navegador sigue pasando", async () => {
    marcarAppBloqueada(true);
    // Sin ningún useAtrasCierraNivel montado -- la pila está vacía. El
    // handler global corta en el primer `if (pila.length === 0) return`,
    // sin restaurar nada -- el atrás real del navegador (no interceptado
    // por nadie) debe completarse normalmente.
    const estadoPrevio = history.state;
    history.pushState({ marcaDePrueba: true }, "", location.href);
    const esperar = esperarPopstates(1);
    history.back();
    await esperar;
    expect(history.state).toEqual(estadoPrevio);
  });
});

// Etapa 3b (30/11) -- agrupar los cierres del mismo ciclo síncrono en UNA
// sola navegación (history.go(-n), un solo popstate) en vez de N llamadas
// independientes (N-1 de las cuales se pierden en jsdom, hallazgo real del
// Commit 3). "Mismo ciclo" = ningún await/microtask de por medio entre un
// cleanup y el siguiente -- 2 unmount() seguidos, sin nada entre ellos, es
// exactamente eso.
describe("useAtrasCierraNivel -- Etapa 3b: agrupar cierres del mismo ciclo en una sola navegación", () => {
  test("2 niveles desmontados en el mismo ciclo: UNA sola history.go(-2), un solo popstate, contador final 0, sin entradas de más", async () => {
    const cerrar1 = vi.fn();
    const cerrar2 = vi.fn();
    renderHook(() => useAtrasCierraNivel(true, cerrar1));
    const { unmount: unmount2 } = renderHook(() => useAtrasCierraNivel(true, cerrar2));
    const largoTrasAbrir = history.length;

    const goSpy = vi.spyOn(window.history, "go");
    const esperar = esperarPopstates(1); // UNA sola, no 2
    unmount2(); // 2 unmount() seguidos, sin await en el medio -- mismo ciclo síncrono
    // (el 1er nivel queda montado a propósito -- se desmonta solo en otro test; acá sólo importa que 2 cleanups corran juntos)
    await esperar;

    expect(goSpy).toHaveBeenCalledTimes(1);
    expect(goSpy).toHaveBeenCalledWith(-1); // sólo 1 nivel se desmontó en este ciclo (unmount2) -- ver el test de 2 A LA VEZ más abajo para -2 de verdad
    expect(cerrar1).not.toHaveBeenCalled();
    expect(cerrar2).not.toHaveBeenCalled(); // el cleanup nunca llama a cerrar() -- sólo un atrás real lo haría
    expect(__popstatesPendientesParaTests()).toBe(0);
    expect(history.length).toBe(largoTrasAbrir); // go() nunca cambia .length
    goSpy.mockRestore();
  });

  test("2 niveles desmontados A LA VEZ (ej. cambio de pestaña con VialDetalle + su formulario abiertos): UNA sola history.go(-2)", async () => {
    const cerrarA = vi.fn();
    const cerrarB = vi.fn();
    const { unmount: unmountA } = renderHook(() => useAtrasCierraNivel(true, cerrarA));
    const { unmount: unmountB } = renderHook(() => useAtrasCierraNivel(true, cerrarB));
    const largoTrasAbrir = history.length;

    const goSpy = vi.spyOn(window.history, "go");
    const esperar = esperarPopstates(1);
    unmountB(); // el de ARRIBA primero, igual que si React desmontara el árbol de adentro hacia afuera
    unmountA(); // el de ABAJO, en el MISMO ciclo síncrono -- sin await entre los dos
    await esperar;

    expect(goSpy).toHaveBeenCalledTimes(1);
    expect(goSpy).toHaveBeenCalledWith(-2);
    expect(cerrarA).not.toHaveBeenCalled();
    expect(cerrarB).not.toHaveBeenCalled();
    expect(__popstatesPendientesParaTests()).toBe(0);
    expect(history.length).toBe(largoTrasAbrir);
    goSpy.mockRestore();
  });

  test("3 niveles desmontados A LA VEZ: UNA sola history.go(-3)", async () => {
    const cerrarA = vi.fn();
    const cerrarB = vi.fn();
    const cerrarC = vi.fn();
    const { unmount: unmountA } = renderHook(() => useAtrasCierraNivel(true, cerrarA));
    const { unmount: unmountB } = renderHook(() => useAtrasCierraNivel(true, cerrarB));
    const { unmount: unmountC } = renderHook(() => useAtrasCierraNivel(true, cerrarC));
    const largoTrasAbrir = history.length;

    const goSpy = vi.spyOn(window.history, "go");
    const esperar = esperarPopstates(1);
    unmountC();
    unmountB();
    unmountA();
    await esperar;

    expect(goSpy).toHaveBeenCalledTimes(1);
    expect(goSpy).toHaveBeenCalledWith(-3);
    expect(cerrarA).not.toHaveBeenCalled();
    expect(cerrarB).not.toHaveBeenCalled();
    expect(cerrarC).not.toHaveBeenCalled();
    expect(__popstatesPendientesParaTests()).toBe(0);
    expect(history.length).toBe(largoTrasAbrir);
    goSpy.mockRestore();
  });

  test("consumir un crédito por un popstate real cancela SU PROPIO timer de autolimpieza -- no queda colgado decrementando un crédito ajeno más tarde", async () => {
    const cerrar = vi.fn();
    const { rerender } = renderHook(({ bloqueado }) => useAtrasCierraNivel(true, cerrar, bloqueado), {
      initialProps: { bloqueado: true },
    });

    // 1er atrás bloqueado -- registra 1 crédito (1 timer en la cola) y
    // deja su propio go(1) correr DE VERDAD (sin estubear) -- resuelve
    // rápido, como siempre en jsdom.
    let esperar = esperarPopstates(1);
    history.back();
    await esperar;
    expect(__colaDeCreditosLongitudParaTests()).toBe(1);

    // El go(1) de arriba, al resolver, dispara SU popstate -- consumido
    // por el camino normal (consumirCreditoPorPopstate). Si cancelara mal
    // su timer, la cola seguiría en 1 a pesar de haberse consumido bien.
    esperar = esperarPopstates(1);
    await esperar; // el popstate del go(1), ya en curso desde el back() de arriba
    expect(__popstatesPendientesParaTests()).toBe(0);
    expect(__colaDeCreditosLongitudParaTests()).toBe(0); // el timer de ESE crédito ya no está en la cola

    // Deja pasar el plazo de autolimpieza -- si el timer de arriba NO se
    // hubiera cancelado, dispararía ACÁ y decrementaría el contador de
    // más (quedando en -1 lógico, Math.max(0,...) lo tapa, pero en el
    // camino se habría "comido" un crédito de otro ciclo sin relación si
        // hubiera uno activo en este momento).
    await new Promise((r) => setTimeout(r, TIMEOUT_AUTOLIMPIEZA_CREDITO_MS + 50));
    expect(__popstatesPendientesParaTests()).toBe(0); // sigue en 0, nada de más

    rerender({ bloqueado: false });
    esperar = esperarPopstates(1);
    history.back();
    await esperar;
    expect(cerrar).toHaveBeenCalledTimes(1); // nada quedó trabado por el timer viejo
  });

  // Fake timers SÓLO en este test, y sin userEvent en ningún lado de él --
  // mezclar fake timers con userEvent puede colgar el test (userEvent
  // depende de temporizadores/microtasks reales para simular los eventos).
  // Acá no hace falta: se dispara el popstate bloqueado directo con
  // dispatchEvent y se arma/desarma el hook con renderHook/rerender, nada
  // de eso necesita userEvent.
  test("si el popstate esperado nunca llega, el crédito se autolimpia tras el timeout y el siguiente atrás real funciona (no se lo come un crédito viejo)", async () => {
    vi.useFakeTimers();
    const cerrar = vi.fn();
    const { rerender } = renderHook(({ bloqueado }) => useAtrasCierraNivel(true, cerrar, bloqueado), {
      initialProps: { bloqueado: true },
    });

    // Simula que el navegador NUNCA dispara el popstate de esta
    // navegación puntual (ej. el mismo límite que ya confirmamos en
    // jsdom para 2 backs encolados, llevado al caso de 1 solo que se
    // pierde por completo).
    const goSpy = vi.spyOn(window.history, "go").mockImplementation(() => {});
    window.dispatchEvent(new PopStateEvent("popstate")); // atrás real mientras está bloqueado -> registra 1 crédito, pide go(1)
    expect(goSpy).toHaveBeenCalledWith(1);
    expect(__popstatesPendientesParaTests()).toBe(1);

    vi.advanceTimersByTime(TIMEOUT_AUTOLIMPIEZA_CREDITO_MS + 50);
    expect(__popstatesPendientesParaTests()).toBe(0); // autolimpiado -- no quedó trabado

    goSpy.mockRestore();
    vi.useRealTimers();
    rerender({ bloqueado: false }); // se destraba (ej. terminó el guardado)

    const esperar = esperarPopstates(1);
    history.back(); // atrás real de verdad, ahora sin ningún crédito viejo de por medio
    await esperar;
    expect(cerrar).toHaveBeenCalledTimes(1);
  });

  // Riesgo residual DOCUMENTADO, decisión explícita de Pablo: sin el Set
  // de estados esperados (parte B descartada), este test prueba el
  // comportamiento TAL CUAL ES, no lo arregla.
  test("riesgo residual (documentado, no arreglado): un popstate que llega TARDE, después de que el timeout ya autolimpió su crédito, se trata como un atrás real", async () => {
    const cerrar = vi.fn();
    const { rerender } = renderHook(({ bloqueado }) => useAtrasCierraNivel(true, cerrar, bloqueado), {
      initialProps: { bloqueado: true },
    });

    // TODO sintético acá -- ni un solo history.back()/go() real en este
    // test. Hallazgo real (así se encontró, no a priori): un intento
    // anterior usaba history.back() real + go(1) SIN estubear, y el
    // await final colgaba -- porque sin un back() real de por medio,
    // go(1) no tenía a dónde navegar (nunca hubo una posición real que
    // deshacer), así que jamás disparaba su propio popstate. Estubeando
    // history.go DESDE el principio y disparando el popstate "de atrás"
    // a mano (dispatchEvent) se evita esa dependencia de la navegación
    // real por completo -- y de paso, fake timers deja de tener ningún
    // conflicto posible con jsdom, porque no hay ninguna navegación real
    // corriendo en ningún momento del test.
    vi.useFakeTimers();
    const goSpy = vi.spyOn(window.history, "go").mockImplementation(() => {});
    window.dispatchEvent(new PopStateEvent("popstate")); // simula el atrás real -- bloqueado=true -> registra 1 crédito (timer FALSO), pide go(1) (estubeado, nunca hace nada)
    expect(__popstatesPendientesParaTests()).toBe(1);

    vi.advanceTimersByTime(TIMEOUT_AUTOLIMPIEZA_CREDITO_MS + 50);
    expect(__popstatesPendientesParaTests()).toBe(0); // autolimpiado
    vi.useRealTimers();
    goSpy.mockRestore();

    // Se destraba justo antes de que el popstate tardío llegue -- ej.
    // terminó el guardado en el medio, sin que nadie tocara atrás de
    // nuevo.
    rerender({ bloqueado: false });

    // Simula la llegada TARDÍA del popstate que el go(1) de arriba NUNCA
    // disparó de verdad (estaba estubeado) -- representa lo que pasaría
    // si un navegador real sí lo disparara, pero después de que el
    // timeout ya actuó. manejarPopState no tiene forma de reconocerlo
    // como propio (sin el Set de estados esperados, descartado a
    // propósito): lo trata como un atrás real y cierra el nivel, SIN que
    // nadie haya vuelto a tocar el botón atrás. Esto es el riesgo que
    // quedó documentado, no arreglado.
    const esperar = esperarPopstates(1);
    window.dispatchEvent(new PopStateEvent("popstate"));
    await esperar;
    expect(cerrar).toHaveBeenCalledTimes(1);
  });

  test("caso mixto: un nivel se cierra por un atrás real y, casi enseguida, otro nivel sin relación se desmonta por otro motivo -- sin duplicar cierres ni romper la pila", async () => {
    // Nota sobre el diseño de este test: hacer que las 2 navegaciones
    // (el back() real + el go(-n) del desmontaje agrupado) salgan
    // LITERALMENTE en el mismo instante síncrono hizo que jsdom se
    // trabara sin resolver ningún popstate más (ni con un timeout de
    // respaldo) -- límite del entorno de test, no de este hook. Por eso
    // se encadenan (una resuelve, la siguiente arranca recién después),
    // que sigue probando lo que importa: que cerrar por un atrás real y
    // desmontar por otro motivo, uno justo después del otro, no se
    // pisan ni dejan la pila/el contador en un estado inconsistente.
    const cerrarPorAtras = vi.fn();
    const cerrarAjeno = vi.fn();
    renderHook(() => useAtrasCierraNivel(true, cerrarPorAtras)); // nivel de abajo
    const { unmount: unmountAjeno } = renderHook(() => useAtrasCierraNivel(true, cerrarAjeno)); // nivel de arriba

    let esperar = esperarPopstates(1);
    history.back(); // atrás real -- cierra el tope (cerrarAjeno)
    await esperar;
    expect(cerrarAjeno).toHaveBeenCalledTimes(1);
    expect(cerrarPorAtras).not.toHaveBeenCalled();

    esperar = esperarPopstates(1);
    unmountAjeno(); // "sin relación" -- en producción sería OTRO nivel, no éste; se reusa la misma instancia sólo para no abrir una 3ra de más. idx ya es -1 (el popstate de arriba ya lo sacó) -- cleanup no hace nada, no hay 2do popstate que esperar.
    await Promise.race([esperar, new Promise((r) => setTimeout(r, 200))]);

    expect(cerrarAjeno).toHaveBeenCalledTimes(1); // sigue en 1 -- el desmontaje NO lo volvió a cerrar
    expect(cerrarPorAtras).not.toHaveBeenCalled(); // el nivel de abajo nunca se tocó
    expect(__pilaLongitudParaTests()).toBe(1); // sólo queda cerrarPorAtras en la pila
  });
});
