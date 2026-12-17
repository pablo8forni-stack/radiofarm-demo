// Molécula de Lutecio-177 (16/12): sólo aplica a mibg_lote con
// isotopoId === "lutecio177" -- MIBG nunca pide ni valida este campo. Mismo
// patrón OTRO+texto libre que ya usa Sitio de inyección (ver
// constants/sitioInyeccion.js, referencia exacta de este archivo). Lista
// PROVISORIA -- las técnicas pueden pedir cambios, por eso vive en una sola
// constante y no repartida por los formularios.
export const MOLECULAS_LUTECIO = [
  { codigo: "DOTATATE", etiqueta: "Lu-177 Dotatate" },
  { codigo: "PSMA", etiqueta: "Lu-177 PSMA" },
  { codigo: "LU_FAP_2286", etiqueta: "Lu-FAP-2286" },
  { codigo: "OTRO", etiqueta: "Otro" },
];

const ETIQUETA_POR_CODIGO = new Map(MOLECULAS_LUTECIO.map((m) => [m.codigo, m.etiqueta]));

// "—" para lotes viejos (sin el campo, de antes de este cambio) o un código
// que ya no exista en la lista -- nunca revienta, nunca muestra el código crudo.
export const etiquetaMoleculaLutecio = (codigo) => ETIQUETA_POR_CODIGO.get(codigo) || "—";

// Misma etiqueta de arriba, pero a partir del lote completo -- cuando el
// código es OTRO, le agrega el texto libre (moleculaOtro) en vez de mostrar
// sólo "Otro" a secas. Un único lugar para esta regla, reusado por
// ImprimibleLibro4Lutecio.jsx -- evita repetir el "si es OTRO, sumale el
// texto" en cada lugar que lo necesite.
export const etiquetaMoleculaLutecioDeLote = (lote) => {
  if (!lote?.molecula) return "—";
  const base = etiquetaMoleculaLutecio(lote.molecula);
  return lote.molecula === "OTRO" && lote.moleculaOtro ? `${base}: ${lote.moleculaOtro}` : base;
};
