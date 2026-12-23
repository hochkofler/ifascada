import { describe, expect, it } from "vitest";
import { CANONICAL_RE, proposeCanonical, proposeTagCode } from "./code-proposals";

describe("proposeTagCode", () => {
  it("une equipo y tag sin acentos ni signos", () => {
    expect(proposeTagCode("TH-B01", "Temperatura")).toBe("tag_th_b01_temperatura");
    expect(proposeTagCode("CC-IN-BALA18-25", " Presión (máx.) ")).toBe(
      "tag_cc_in_bala18_25_presion_max"
    );
    expect(proposeTagCode("TH-B01", "")).toBe("tag_th_b01");
  });

  it("cumple el formato y el largo que acepta el central", () => {
    for (const name of ["Tamaño", "ñ", "Señal ".repeat(40) + "12"]) {
      expect(proposeTagCode("Báscula nº 1", name)).toMatch(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/);
    }
    expect(proposeTagCode("B1", "Señal ".repeat(40) + "12")).toMatch(/12$/);
  });
});

describe("proposeCanonical", () => {
  it("cumple siempre el formato que valida el central", () => {
    expect(
      proposeCanonical({ site: "plant-a", device: "TH-B01", signal: "Humedad relativa" })
    ).toBe("PLANT_A.GEN.GEN.TH_B01.HUMEDAD.PV");
    for (const text of ["", "x", "ñ", "Señal con un nombre larguísimo 12", "---"]) {
      expect(
        proposeCanonical({ site: text, area: text, line: text, device: text, signal: text })
      ).toMatch(CANONICAL_RE);
    }
  });

  it("al recortar conserva el número final, para no repetir el código entre equipos parecidos", () => {
    const of = (device: string, signal: string) =>
      proposeCanonical({ site: "plant-a", area: "prod", line: "l1", device, signal });
    expect(of("CC-IN-BALATEST-01", "Temperatura 1")).toBe(
      "PLANT_A.PROD.L1.CC_IN_BALATEST01.TEMPERA1.PV"
    );
    expect(of("CC-IN-BALATEST-02", "Temperatura 2")).toBe(
      "PLANT_A.PROD.L1.CC_IN_BALATEST02.TEMPERA2.PV"
    );
  });
});
