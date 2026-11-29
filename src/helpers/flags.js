// Bandera de stock madre/hijo I-131 (28/11, plan madre/hijo, Etapa 3a) --
// función dedicada y testeable (vi.stubEnv) en vez del chequeo inline que
// ya existe para VITE_EMISION_FICHAS_HABILITADA (VistaAdministrativaFichas.
// jsx:85): esta bandera hace falta en más de un lugar (constructores de
// payload Y pantallas futuras), así que conviene una sola función en vez
// de repetir el === "1" en cada archivo. Apagada por defecto (ausente,
// "0" o cualquier otro valor -- sólo "1" exacto la prende), igual criterio
// que la de fichas.
export function vialMadreHijoHabilitada() {
  return import.meta.env.VITE_VIAL_MADRE_HIJO_HABILITADA === "1";
}
