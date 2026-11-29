// Fecha local del dispositivo en "YYYY-MM-DD" -- toISOString() convierte a
// UTC antes de recortar, así que en Argentina (UTC-3) cualquier hora desde
// las 21:00 en adelante ya cae en el día siguiente en UTC y desfasaba el
// filtro de fecha default de Actas contra fmtFechaISO() de abajo, que sí
// arma la fecha con componentes locales (getFullYear/getMonth/getDate).
export const hoy = () => {
  const d = new Date();
  const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, "0"), day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
};

export const fmtF = (iso) => {
  if (!iso) return "—";
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
};

// Fecha en palabras ("5 de agosto de 2026") -- a diferencia de fmtF
// (numérica), no deja lugar a leer día y mes al revés. Pensada para la
// vista previa de importación de turnos (ImportarTurnosI131.jsx): un
// DD/MM invertido en el archivo original se nota a simple vista acá, cosa
// que "05/08/2026" no deja ver.
export const fmtFLarga = (iso) => {
  if (!iso) return "—";
  const d = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("es-AR", { day: "numeric", month: "long", year: "numeric" });
};

// hour12:false EXPLÍCITO -- confirmado con evidencia real (reporte de
// hora ambigua en Libro 1) que "es-AR" solo NO alcanza para garantizar
// 24hs: el default de hour12 no es confiable entre navegadores/
// dispositivos reales, aunque el locale debería resolverlo solo. Mismo
// criterio que ya usaba debugLog.js (nunca tuvo este problema).
export const fmtHora = (fecha) => {
  if (!fecha) return "—";
  const d = typeof fecha?.toDate === "function" ? fecha.toDate() : new Date(fecha);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit", hour12: false });
};

// Acepta tanto ISO string como Firestore Timestamp (tiene .toDate()).
export const fmtTs = (fecha) => {
  if (!fecha) return "—";
  const d = typeof fecha?.toDate === "function" ? fecha.toDate() : new Date(fecha);
  if (Number.isNaN(d.getTime())) return "—";
  return `${d.toLocaleDateString("es-AR")} ${fmtHora(fecha)}`;
};

export const diasV = (f) => {
  if (!f) return null;
  const h = new Date();
  h.setHours(0, 0, 0, 0);
  return Math.ceil((new Date(f + "T00:00:00") - h) / 86400000);
};

// Días enteros ENTRE dos fechas "YYYY-MM-DD" (fechaB - fechaA) -- mismo
// truco que diasV de arriba ("T00:00:00" fuerza el parseo en horario LOCAL,
// nunca UTC; sin eso, new Date("2026-11-09") cae a las 00:00 UTC, que en
// Argentina -UTC-3- ya es el día anterior). Pensada para stock madre/hijo
// I-131 (cápsula, D11): diferenciaDias(fechaEtiqueta, fechaAdministracion).
export const diferenciaDias = (fechaA, fechaB) => {
  const a = new Date(`${fechaA}T00:00:00`);
  const b = new Date(`${fechaB}T00:00:00`);
  return Math.round((b - a) / 86400000);
};

// Fecha de un doc de Firestore (Timestamp o ISO) a "YYYY-MM-DD" en horario local.
export const fmtFechaISO = (fecha) => {
  if (!fecha) return "";
  const d = typeof fecha?.toDate === "function" ? fecha.toDate() : new Date(fecha);
  if (Number.isNaN(d.getTime())) return "";
  const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, "0"), day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
};

export const slugify = (s) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");

// Mayúscula la primera letra de cada palabra (nombre y apellido en un mismo
// campo) sin tocar el resto de lo tipeado -- no fuerza minúsculas, así no
// pelea con apellidos que ya traen mayúsculas propias.
// Sin uso hoy (9/11 -- paso B1, nombres de pacientes en mayúscula completa):
// era la función que usaban TabPacientes.jsx y TabAgendaI131.jsx para el
// nombre del paciente, reemplazada ahí por normalizarNombrePaciente. No se
// borra sin que Pablo lo confirme -- ver reporte.
export const capitalizarPalabras = (s) => s.replace(/(^|\s)\S/g, (c) => c.toUpperCase());

// Nombre de paciente en MAYÚSCULA COMPLETA (9/11, decisión de Pablo -- VM
// RIS ya entrega los nombres así, la administrativa copia campo por campo).
// .toLocaleUpperCase("es") -- NO .toUpperCase() liso -- para que "ñ"/vocales
// con tilde salgan bien en cualquier navegador (ver TabPacientes.test.jsx
// para el caso real "ñ"+acento en distintas posiciones). trim() +
// replace(/\s+/g," ") recorta puntas y colapsa espacios dobles -- cambia el
// LARGO del string a propósito, por eso esta función se llama sólo en
// onBlur/guardar, nunca en onChange (ahí correría el riesgo de saltar el
// cursor en un input controlado en celular -- ver TabPacientes.jsx).
export const normalizarNombrePaciente = (s) =>
  (s || "").trim().replace(/\s+/g, " ").toLocaleUpperCase("es");

// Agrupa una lista YA ordenada (no reordena nada) en bloques por fecha,
// insertando un separador cada vez que la fecha cambia respecto al item
// anterior -- pensado para listas que ya vienen ordenadas por fecha desde
// Firestore (ver listenActas), donde alcanza con detectar el cambio en un
// solo recorrido en vez de volver a agrupar/ordenar todo.
export const agruparPorFecha = (items, fechaDe) => {
  const grupos = [];
  for (const item of items) {
    const f = fechaDe(item);
    const ultimo = grupos[grupos.length - 1];
    if (!ultimo || ultimo.fecha !== f) grupos.push({ fecha: f, items: [item] });
    else ultimo.items.push(item);
  }
  return grupos;
};
