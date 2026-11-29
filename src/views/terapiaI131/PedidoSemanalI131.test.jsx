// Stock madre/hijo I-131 (28/11, Etapa 3b-1, D6) -- el banner menciona el
// nombre de la pantalla de stock por nombre ("Stock de viales" vs. "Stock
// madre/hijo") -- queda detrás de vialMadreHijoHabilitada(), idéntico a
// como era antes de esta etapa con la bandera apagada.
import { describe, test, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { PedidoSemanalI131 } from "./PedidoSemanalI131.jsx";

afterEach(() => { cleanup(); vi.restoreAllMocks(); FLAG_MADRE_HIJO = false; });

let FLAG_MADRE_HIJO = false;
vi.mock("../../helpers/flags.js", () => ({
  vialMadreHijoHabilitada: () => FLAG_MADRE_HIJO,
}));

vi.mock("../../services/firestore/pedidosSemanales.js", () => ({
  listenPedidoSemanal: (_sedeId, _semana, cb) => { cb(null); return () => {}; },
  guardarPedidoSemanal: vi.fn(async () => {}),
}));

describe("PedidoSemanalI131 -- bandera APAGADA: idéntico a antes de esta etapa", () => {
  test("el banner menciona 'Stock de viales'", async () => {
    render(<PedidoSemanalI131 sedeId="central" semana="2026-11-09" turnosSemana={[]} onToast={vi.fn()} />);
    expect(await screen.findByText(/"Stock de viales"/)).toBeTruthy();
    expect(screen.queryByText(/"Stock madre\/hijo"/)).toBeNull();
  });
});

describe("PedidoSemanalI131 -- bandera PRENDIDA: menciona 'Stock madre/hijo'", () => {
  test("el banner menciona 'Stock madre/hijo'", async () => {
    FLAG_MADRE_HIJO = true;
    render(<PedidoSemanalI131 sedeId="central" semana="2026-11-09" turnosSemana={[]} onToast={vi.fn()} />);
    expect(await screen.findByText(/"Stock madre\/hijo"/)).toBeTruthy();
    expect(screen.queryByText(/"Stock de viales"/)).toBeNull();
  });
});
