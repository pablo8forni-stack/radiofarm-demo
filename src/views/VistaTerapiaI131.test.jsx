// Stock madre/hijo I-131 (28/11, Etapa 3b-1, D6) -- el nombre de la
// pestaña ("Stock de viales" vs. "Stock madre/hijo") y el subtítulo
// quedan detrás de vialMadreHijoHabilitada(); con la bandera apagada,
// idénticos a como eran antes de esta etapa. Las 5 pestañas hijas se
// mockean -- este archivo sólo prueba la barra de tabs en sí.
import { describe, test, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { VistaTerapiaI131 } from "./VistaTerapiaI131.jsx";

afterEach(() => { cleanup(); vi.restoreAllMocks(); FLAG_MADRE_HIJO = false; });

let FLAG_MADRE_HIJO = false;
vi.mock("../helpers/flags.js", () => ({
  vialMadreHijoHabilitada: () => FLAG_MADRE_HIJO,
}));

vi.mock("./terapiaI131/TabRegistrosI131.jsx", () => ({ TabRegistrosI131: () => <div>Registros (mock)</div> }));
vi.mock("./terapiaI131/TabStockViales.jsx", () => ({ TabStockViales: () => <div>Stock (mock)</div> }));
vi.mock("./terapiaI131/TabResultadosCaptacion.jsx", () => ({ TabResultadosCaptacion: () => <div>Captación (mock)</div> }));
vi.mock("./terapiaI131/TabAgendaI131.jsx", () => ({ TabAgendaI131: () => <div>Agenda (mock)</div> }));
vi.mock("./terapiaI131/TabLoteDosisUnica.jsx", () => ({ TabLoteDosisUnica: () => <div>MIBG (mock)</div> }));

const catalogo = { sedes: { central: { nombre: "FUESMEN Central", short: "Central" } } };
// accesoTerapiaI131 true -- así la pestaña de stock aparece (puedeVerStock).
const usuario = { nombre: "Técnica Test", email: "tecnica@test.local", sede: "central", accesoTerapiaI131: true };

// El label se repite en 2 lugares del DOM simultáneos (jsdom no respeta
// el hidden/md:flex de Tailwind): el <button> de escritorio y la <option>
// del <select> mobile -- getByRole("button", {name}) matchea sólo el
// primero, sin ambigüedad.
describe("VistaTerapiaI131 -- bandera APAGADA: idéntica a antes de esta etapa", () => {
  test("pestaña dice 'Stock de viales'", async () => {
    render(<VistaTerapiaI131 catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    expect(await screen.findByRole("button", { name: "Stock de viales" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Stock madre/hijo" })).toBeNull();
  });

  test("subtítulo menciona 'stock de viales'", async () => {
    render(<VistaTerapiaI131 catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    expect(await screen.findByText(/stock de viales con cálculo de decaimiento/)).toBeTruthy();
  });
});

describe("VistaTerapiaI131 -- bandera PRENDIDA: renombre a 'Stock madre/hijo'", () => {
  test("pestaña dice 'Stock madre/hijo'", async () => {
    FLAG_MADRE_HIJO = true;
    render(<VistaTerapiaI131 catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    expect(await screen.findByRole("button", { name: "Stock madre/hijo" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Stock de viales" })).toBeNull();
  });

  test("subtítulo menciona 'stock madre/hijo'", async () => {
    FLAG_MADRE_HIJO = true;
    render(<VistaTerapiaI131 catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    expect(await screen.findByText(/stock madre\/hijo con cálculo de decaimiento/)).toBeTruthy();
  });

  test("al hacer click en la pestaña, sigue renderizando TabStockViales (el mock)", async () => {
    FLAG_MADRE_HIJO = true;
    const user = userEvent.setup();
    render(<VistaTerapiaI131 catalogo={catalogo} usuario={usuario} esAdmin={false} onToast={vi.fn()} />);
    await user.click(await screen.findByRole("button", { name: "Stock madre/hijo" }));
    expect(await screen.findByText("Stock (mock)")).toBeTruthy();
  });
});
