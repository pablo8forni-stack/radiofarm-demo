import { useAtrasCierraNivel } from "../../hooks/useAtrasCierraNivel.js";

// bloqueadoCierre (botón atrás de Android, plan aprobado por Pablo
// 30/11 -- Commit 2, sólo el mecanismo acá adentro, SIN cablearlo todavía
// en ningún consumidor, eso es el Commit 2b): mientras es true, un atrás
// no cierra el modal -- pensado para que cada uno de los 32 consumidores
// de este componente pase su propio flag de guardado/envío ya existente
// (enviando/guardando, ver el plan). Antes del `if (!open)` a propósito --
// reglas de hooks, nunca se puede llamar un hook condicionalmente; el hook
// mismo ya sabe no hacer nada mientras open sea false.
export function Modal({ open, title, onClose, children, size = "md", bloqueadoCierre = false }) {
  useAtrasCierraNivel(open, onClose, bloqueadoCierre);
  if (!open) return null;
  const w = { sm: "max-w-sm", md: "max-w-md", lg: "max-w-lg", xl: "max-w-2xl" };
  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 backdrop-blur-sm p-4">
      <div className={`bg-white rounded-2xl shadow-2xl w-full ${w[size]} overflow-hidden`}>
        <div className="flex items-center justify-between px-6 py-4 border-b border-gray-100">
          <h2 className="text-sm font-bold text-gray-800">{title}</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 rounded-lg hover:bg-gray-100 transition min-w-11 min-h-11 md:min-w-0 md:min-h-0 flex items-center justify-center">
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
        <div className="px-6 py-5 max-h-[75vh] overflow-y-auto">{children}</div>
      </div>
    </div>
  );
}
