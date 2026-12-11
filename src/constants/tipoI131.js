// Badge (label + color) de cada tipo de registro de I-131 -- lo usan tanto
// el listado unificado de Libro 2 (Pacientes) como la vista de consulta
// "Gestión I-131", para no mantener las mismas 6 etiquetas en dos archivos.
// Colores distintos entre Ablativa (30-200 mCi) y Dosis terapéutica
// (5-15 mCi) a propósito: son rangos de actividad muy distintos, no
// deberían confundirse a simple vista en un listado compartido.
export const TIPO_LABEL_I131 = {
  i131_ablativa: { label: "Ablativa I-131", color: "red" },
  i131_dosis: { label: "Dosis Hiper", color: "orange" },
  i131_barrido: { label: "Barrido I-131", color: "teal" },
  // Registro simple de una sola vez (día de administración) -- el barrido
  // en sí, 2-3 días después, no genera ningún acta nueva (ver
  // esTipoDiagnosticoI131 en firestore.rules). "cyan" -- único color sin usar
  // todavía en este mapa.
  i131_dosis_barrido: { label: "Dosis de barrido corporal", color: "cyan" },
  i131_mibg: { label: "MIBG", color: "red" },
  i131_captacion: { label: "Captación I-131", color: "blue" },
  i131_centellograma: { label: "Centellograma I-131", color: "green" },
  i131_captacion_centellograma: { label: "Capt.+Centellograma I-131", color: "purple" },
  i131_captacion_resultado: { label: "Resultado %Captación", color: "blue" },
  i131_seguimiento_fin: { label: "Fin de seguimiento", color: "gray" },
};

// Commit 3 "Barrido corporal / SPECT-CT" (10/12, aprobado por Pablo) -- una
// sola pestaña/tipo (i131_dosis_barrido sigue siendo UN solo tipo, NUNCA 2),
// con un campo propio subtipoBarrido ("barrido" | "spect_ct") que decide
// cuál de estos 2 textos mostrar en cada acta CONCRETA -- badges, Libro 2,
// historial, impresos y CSV. Ausente/cualquier otro valor (acta vieja, de
// antes de este campo) -> SIEMPRE "barrido" (decisión explícita de Pablo),
// nunca un 3er texto genérico ni un crash. TIPO_LABEL_I131.i131_dosis_barrido
// (arriba) queda SIN TOCAR -- sigue siendo el label genérico por tipo-id
// puro (listas de tipos, filtros, agenda), nunca el de una acta concreta.
export const SUBTIPO_BARRIDO_LABEL = {
  barrido: { label: "Dosis para barrido corporal", color: "cyan" },
  spect_ct: { label: "Dosis para SPECT-CT I-131", color: "cyan" },
};

// tipoLabelInfo(a) -- drop-in para cualquier lugar que hoy indexe
// TIPO_LABEL_I131[a.tipo] con una ACTA CONCRETA (no con un tipo-id suelto de
// una lista/filtro, que sigue usando TIPO_LABEL_I131 directo sin cambios).
// Mismo shape ({label, color} o undefined) que TIPO_LABEL_I131[a.tipo] para
// cualquier tipo que no sea i131_dosis_barrido -- reemplazo exacto, sin
// comportamiento nuevo para el resto de los 9 tipos de este mapa.
export function tipoLabelInfo(a) {
  if (a.tipo === "i131_dosis_barrido") return SUBTIPO_BARRIDO_LABEL[a.subtipoBarrido] || SUBTIPO_BARRIDO_LABEL.barrido;
  return TIPO_LABEL_I131[a.tipo];
}

// Terapéutico (dosis ablativa/hipertiroidismo) vs. diagnóstico (solución de
// captación, ~10 mCi/100 mL) -- mismo modelo de vial+decaimiento para los
// dos (ver TabStockViales.jsx), sólo se distinguen por este campo. Viales
// viejos sin `categoria` (anteriores a este campo) se tratan como
// terapéutico por ausencia, mismo criterio que isotopoId/unidadActividad
// faltantes en actas más viejas. Vive acá (no en TabStockViales.jsx) para
// que VialDetalle.jsx pueda importarlo sin crear un ciclo entre los dos.
export const CATEGORIA_VIAL_LABEL = {
  terapeutico: { label: "Terapéutico", color: "blue" },
  diagnostico: { label: "Diagnóstico", color: "purple" },
};
export const categoriaVial = (v) => v.categoria || "terapeutico";

// Stock madre/hijo I-131 (28/11, plan madre/hijo, Etapa 3b-1) -- un vial
// "legado" es cualquiera cargado ANTES de este sistema: nunca tiene el
// campo `forma` (ni 'solucion' ni 'capsula'), porque firestore.rules lo
// dejó opcional a propósito para no migrar nada (Etapa 1). Todo lo nuevo
// (madre, hijo, cápsula) SIEMPRE lo tiene -- confirmado leyendo los 3
// constructores de vialMadreHijoI131.js. `forma: ''` (string vacío, caso
// de borde improbable pero real si algún día alguien manda el campo vacío
// por error) también cuenta como legado -- `!v.forma` es falsy para
// cualquier string vacío, no sólo para `undefined`.
export const esVialLegado = (v) => !v.forma;

// Control de secuencia de %Captación (Parte C) -- 3 momentos fijos por
// dosis, en orden. "48h" es el último posible: sólo al guardarlo se ofrece
// "Finalizar seguimiento". Compartido entre TabResultadosCaptacion.jsx (la
// carga) y HistorialPacienteI131.jsx (el CSV/vista consolidada) para no
// mantener el mismo mapa en los dos.
export const MOMENTOS_CAPTACION = ["hora", "24h", "48h"];
export const MOMENTO_LABEL = { hora: "Hora", "24h": "24 h", "48h": "48 h" };
