import { describe, test, expect } from "vitest";
import { render } from "@testing-library/react";
import { ImprimibleLibro2Pacientes } from "./ImprimibleLibro2Pacientes.jsx";

const ts = { toDate: () => new Date("2026-09-24T19:00:00") };
const base = {
  fecha: ts, pacienteFicha: "100", pacienteNombre: "Perez Ana", pacienteDni: "1", tipo: "paciente", isotopoId: "tc99m",
  estudio: "Centellograma de tiroides", mciAdministrados: 5, usuarioNombre: "Tec",
};

function renderLibro(actas) {
  return render(
    <ImprimibleLibro2Pacientes
      actas={actas} anulaciones={new Map()} lotesPorId={new Map()} sedeNombre="Central" mesTexto="Septiembre 2026"
      nombreResponsable="Resp" catalogo={{ radioisotopos: [] }}
    />
  );
}

describe("ImprimibleLibro2Pacientes -- columna Radiofármaco/Lote", () => {
  test("acta con sinRadiofarmaco muestra 'Sin marcación de radiofármaco' (sin paréntesis) y no un '—' que se lea como olvido", () => {
    const { container } = renderLibro([{ id: "a1", ...base, sinRadiofarmaco: true }]);
    expect(container.textContent).toContain("Sin marcación de radiofármaco");
    expect(container.textContent).not.toContain("Tc-99m puro");
  });

  test("acta normal sigue mostrando radiofármaco (lote)", () => {
    const { container } = renderLibro([{ id: "a2", ...base, farmNombre: "MIBI (Sestamibi)", lote: "L123" }]);
    expect(container.textContent).toContain("MIBI (Sestamibi) (L123)");
    expect(container.textContent).not.toContain("Sin marcación de radiofármaco");
  });
});

// Commit 3 "Barrido corporal / SPECT-CT I-131" (10/12, aprobado por Pablo)
// -- consumidor nuevo encontrado: tipoTextoCSV (actasFormatoImpresion.js),
// usado por esta misma columna, ahora pasa por tipoLabelInfo(a).
describe("ImprimibleLibro2Pacientes -- Commit 3 (10/12): Barrido corporal / SPECT-CT I-131", () => {
  const actaDosisBarrido = {
    id: "db1", tipo: "i131_dosis_barrido", fecha: ts, pacienteFicha: "200", pacienteNombre: "Paciente DB", pacienteDni: "2",
    actividadAdministrada: 1.5, unidadActividad: "mCi", usuarioNombre: "Tec",
  };

  test("subtipoBarrido:'spect_ct' -- imprime 'Dosis para SPECT-CT I-131'", () => {
    const { container } = renderLibro([{ ...actaDosisBarrido, subtipoBarrido: "spect_ct" }]);
    expect(container.textContent).toContain("Dosis para SPECT-CT I-131");
  });

  test("SIN subtipoBarrido (acta vieja) -- imprime 'Dosis para barrido corporal', nunca crashea", () => {
    const { container } = renderLibro([actaDosisBarrido]);
    expect(container.textContent).toContain("Dosis para barrido corporal");
  });
});
