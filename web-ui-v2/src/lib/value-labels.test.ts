import { describe, expect, it } from "vitest";
import { describeValue, formatValueWithLabel, readValueLabels } from "./value-labels";

describe("readValueLabels", () => {
  it("lee value_labels y bit_labels del metadata del tag", () => {
    const labels = readValueLabels({
      interval_ms: 5000,
      value_labels: { "1": "Comunica", "2": "Falla" },
      bit_labels: { "8": "Sin comunicacion" },
    });
    expect(labels?.values.get("1")).toBe("Comunica");
    expect(labels?.bits.get(8)).toBe("Sin comunicacion");
  });

  it("devuelve null si el tag no define significados", () => {
    expect(readValueLabels({ interval_ms: 5000 })).toBeNull();
    expect(readValueLabels(undefined)).toBeNull();
  });

  it("ignora entradas mal formadas en vez de romper la pantalla", () => {
    const labels = readValueLabels({
      value_labels: { "1": "Comunica", "2": 7, x: null },
      bit_labels: { "3": "Alta", nope: "x", "-1": "neg", "40": "fuera de rango" },
    });
    expect([...(labels?.values.keys() ?? [])]).toEqual(["1"]);
    expect([...(labels?.bits.keys() ?? [])]).toEqual([3]);
  });

  it("un metadata con value_labels vacio no cuenta como definido", () => {
    expect(readValueLabels({ value_labels: {} })).toBeNull();
  });
});

describe("describeValue", () => {
  const estado = readValueLabels({ value_labels: { "0": "Apagado", "1": "Normal" } });
  const alarmas = readValueLabels({
    bit_labels: { "0": "Temp alta", "1": "Temp baja", "8": "Sin comunicacion" },
  });

  it("traduce un valor enumerado", () => {
    expect(describeValue(1, estado)).toBe("Normal");
    expect(describeValue(0, estado)).toBe("Apagado");
  });

  it("acepta el valor como texto, que es como llega a veces del central", () => {
    expect(describeValue("1", estado)).toBe("Normal");
  });

  it("un valor sin significado definido devuelve null: se muestra el numero solo", () => {
    expect(describeValue(5, estado)).toBeNull();
  });

  it("descompone una mascara de bits en sus senales activas", () => {
    expect(describeValue(256, alarmas)).toBe("Sin comunicacion");
    expect(describeValue(257, alarmas)).toBe("Temp alta, Sin comunicacion");
  });

  it("una mascara en 0 no tiene senales activas", () => {
    expect(describeValue(0, alarmas)).toBeNull();
  });

  it("un bit activo sin nombre se muestra igual, para no esconder una alarma", () => {
    expect(describeValue(4, alarmas)).toBe("Bit 2");
  });

  it("value_labels gana sobre bit_labels si el valor exacto esta definido", () => {
    const ambos = readValueLabels({ value_labels: { "0": "Sin alarmas" }, bit_labels: { "0": "A" } });
    expect(describeValue(0, ambos)).toBe("Sin alarmas");
    expect(describeValue(1, ambos)).toBe("A");
  });

  it("sin significados o sin numero devuelve null", () => {
    expect(describeValue(1, null)).toBeNull();
    expect(describeValue("abc", estado)).toBeNull();
    expect(describeValue(1.5, alarmas)).toBeNull();
  });
});

describe("formatValueWithLabel", () => {
  const estado = readValueLabels({ value_labels: { "1": "Normal" } });

  it("muestra el numero y su significado", () => {
    expect(formatValueWithLabel(1, estado)).toBe("1 · Normal");
  });

  it("sin significado queda igual que antes", () => {
    expect(formatValueWithLabel(3, estado)).toBe("3");
    expect(formatValueWithLabel("17.9 degC", null)).toBe("17.9 degC");
  });
});
