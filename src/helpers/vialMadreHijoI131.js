// Constructores de payload para stock madre/hijo I-131 (28/11, plan
// madre/hijo, Etapa 3a) -- funciones PURAS (sin Firestore, sin throw por
// motivos de negocio: eso es trabajo del servicio, no de acá). El único
// trabajo que hacen además de armar la forma del documento es la
// conversión de unidad: SIEMPRE devuelven actividadCalibrada/
// actividadCalculada/actividadMedida en mCi y volúmenes en mL, aunque el
// selector de pantalla esté en µCi -- la cota de ±50% de firestore.rules
// (Etapa 1b) asume esa unidad (ver TabStockViales.jsx:401, VialDetalle.
// jsx:171/185), así que una conversión salteada ahí rompería esa cota en
// silencio.
import { microCiAMCi, volumenTotalDilucion } from "./unidadesI131.js";

function aMCi(valor, unidad) {
  return unidad === "uci" ? microCiAMCi(valor) : valor;
}

// Stock madre, forma 'solucion' -- SIEMPRE categoria 'terapeutico' (no es
// un parámetro: forzarlo acá, en un solo lugar, evita que un llamador se
// olvide). Corrección de modelo (Etapa 3b-1, revisión de Pablo): un stock
// madre es LO QUE LLEGA -- vuelumenInicial es el volumen RECIBIDO, tal
// cual se tipea, NUNCA calculado desde alícuota+diluyente (eso es la
// dilución, que pertenece sólo al stock HIJO -- ver construirPayloadHijo
// más abajo, que sigue usando volumenTotalDilucion). Antes esta función
// recibía volumenAlicuota/volumenDiluyente por error de diseño; ya no los
// acepta ni los emite -- firestore.rules nunca los exigió para un madre
// sin madreId (sólo volumenInicial>0, confirmado leyendo la regla).
// sedeNombre (29/11, bug real encontrado en prueba manual -- Etapa 3b-2a):
// addActaI131Vial/guardarVial (TabStockViales.jsx, form legado) SIEMPRE lo
// guarda (catalogo.sedes[usuario.sede]?.nombre); estos 3 constructores no
// lo pedían, así que un madre/hijo/cápsula nuevo quedaba SIN el campo. El
// problema real no es que falte en el doc (eso no rompe nada por sí
// solo) -- es que VialDetalle.jsx#guardarExtraccion copia
// `sedeNombre: vial.sedeNombre` tal cual al armar una extracción nueva, y
// el SDK de Firestore rechaza un campo con valor `undefined` explícito
// ("Unsupported field value: undefined") ANTES de llegar al servidor --
// reproducido con cualquier vial (emulador o producción, no es un tema de
// catálogo/entorno de prueba). Opcional (`sedeNombre` queda ausente del
// doc si no se pasa, igual que antes) para no romper ningún llamador
// existente que no lo tenga a mano.
export function construirPayloadMadreSolucion({
  sedeId, usuarioEmail, lote, proveedor, fechaCalibracion,
  actividadCalibrada, unidadActividadCalibrada = "mci",
  volumenInicial, sedeNombre,
}) {
  return {
    sedeId, usuarioEmail, lote, proveedor, fechaCalibracion,
    categoria: "terapeutico", forma: "solucion",
    actividadCalibrada: aMCi(actividadCalibrada, unidadActividadCalibrada),
    volumenInicial,
    ...(sedeNombre != null ? { sedeNombre } : {}),
  };
}

// Stock madre, forma 'capsula' -- SIN ningún campo de volumen (firestore.
// rules lo prohíbe explícitamente para esta forma, Etapa 1).
export function construirPayloadMadreCapsula({
  sedeId, usuarioEmail, lote, proveedor, fechaCalibracion,
  actividadCalibrada, unidadActividadCalibrada = "mci",
  sedeNombre,
}) {
  return {
    sedeId, usuarioEmail, lote, proveedor, fechaCalibracion,
    categoria: "terapeutico", forma: "capsula",
    actividadCalibrada: aMCi(actividadCalibrada, unidadActividadCalibrada),
    ...(sedeNombre != null ? { sedeNombre } : {}),
  };
}

// Stock hijo + su preparación -- SIEMPRE categoria 'diagnostico' (D14,
// forzado acá igual que 'terapeutico' arriba). mlExtraidos de la
// preparación == volumenAlicuota del hijo, siempre (la regla lo exige,
// firestore.rules). Devuelve { hijo, preparacion } SIN tipo/fecha/hijoId
// -- esos 3 campos los pone el servicio (prepararHijo, actas.js) al
// escribir, mismo criterio que addActaI131Vial/addActaI131Extraccion ya
// usan con tipo/fecha.
export function construirPayloadHijo({
  sedeId, usuarioEmail, lote, madreId, fechaCalibracion,
  actividadCalibrada, unidadActividadCalibrada = "mci",
  volumenAlicuota, volumenDiluyente,
  actividadCalculada, unidadActividadCalculada = "mci",
  actividadMedida, unidadActividadMedida = "mci",
  sedeNombre,
}) {
  const volumenInicial = volumenTotalDilucion(volumenAlicuota, volumenDiluyente);
  return {
    hijo: {
      sedeId, usuarioEmail, lote, madreId, fechaCalibracion,
      categoria: "diagnostico", forma: "solucion",
      actividadCalibrada: aMCi(actividadCalibrada, unidadActividadCalibrada),
      volumenAlicuota, volumenDiluyente, volumenInicial,
      ...(sedeNombre != null ? { sedeNombre } : {}),
    },
    preparacion: {
      sedeId, usuarioEmail,
      viales: [{ vialId: madreId, mlExtraidos: volumenAlicuota }],
      actividadCalculada: aMCi(actividadCalculada, unidadActividadCalculada),
      actividadMedida: aMCi(actividadMedida, unidadActividadMedida),
      ...(sedeNombre != null ? { sedeNombre } : {}),
    },
  };
}

// Uso de stock hijo cápsula -- actividadCalculada ya llega resuelta (D8/
// D11: valor oficial, corregido por decaimiento si hizo falta -- ver
// calcularCapsulaOficial, capsulaI131.js) desde el servicio, nunca se
// recalcula acá. SIN mlExtraidos (la regla lo prohíbe para este caso,
// Etapa 1): viales lleva un solo elemento con sólo vialId.
// motivoFechaRetroactiva (29/11, Etapa 3b-2b, D16): opcional, igual
// criterio que sedeNombre -- spread condicional, nunca un `undefined`
// explícito. El servicio (usarCapsula) sólo lo pasa cuando la fecha de
// administración resultó ser retroactiva (ver validarRangoFechaAdministracionCapsula,
// capsulaI131.js); en cualquier otro caso el campo queda ausente del doc.
export function construirPayloadUsoCapsula({
  sedeId, usuarioEmail, vialId,
  actividadCalculada,
  actividadMedida, unidadActividadMedida = "mci",
  actividadEtiqueta, fechaEtiqueta, fechaAdministracionCapsula, diasDiferencia,
  motivoFechaRetroactiva,
}) {
  return {
    sedeId, usuarioEmail,
    viales: [{ vialId }],
    usoCapsulaDe: vialId,
    actividadCalculada,
    actividadMedida: aMCi(actividadMedida, unidadActividadMedida),
    actividadEtiqueta, fechaEtiqueta, fechaAdministracionCapsula, diasDiferencia,
    ...(motivoFechaRetroactiva != null ? { motivoFechaRetroactiva } : {}),
  };
}
