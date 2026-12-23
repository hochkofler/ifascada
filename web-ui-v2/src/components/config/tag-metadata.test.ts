import { describe, expect, it } from "vitest";
import { buildTagMetadataPatch, readUpdateFields, suggestValueType } from "./tag-metadata";

const pipeline = { trim: true, format: "{value} {unit}", extract: "scale:compound" };

describe("readUpdateFields", () => {
  it("usa los valores por defecto del edge y normaliza los alias", () => {
    expect(readUpdateFields({})).toEqual({ updateMode: "polling", intervalMs: "1000" });
    expect(readUpdateFields({ update_mode: "OnChange", interval_ms: 250 })).toEqual({
      updateMode: "on_change",
      intervalMs: "250",
    });
  });
});

describe("buildTagMetadataPatch", () => {
  const before = { source: "scale:compound", updateMode: "on_message", intervalMs: "1000" };
  const metadata = { update_mode: "on_message", pipeline, automations: [1] };

  it("solo incluye lo modificado", () => {
    expect(buildTagMetadataPatch(metadata, before, before)).toEqual({});
    expect(
      buildTagMetadataPatch(metadata, before, {
        ...before,
        updateMode: "polling",
        intervalMs: "50",
      })
    ).toEqual({ update_mode: "polling", interval_ms: 50 });
  });

  it("sin sondeo no envía el intervalo, aunque haya quedado vacío o mal escrito", () => {
    const from = { ...before, updateMode: "polling" };
    for (const intervalMs of ["", "abc", "5"]) {
      const after = { ...from, updateMode: "on_change", intervalMs };
      expect(buildTagMetadataPatch({}, from, after)).toEqual({ update_mode: "on_change" });
    }
  });

  it("un intervalo mal escrito queda a la vista al abrir el JSON, no como null", () => {
    const from = { ...before, updateMode: "polling" };
    for (const intervalMs of ["", "abc"]) {
      expect(buildTagMetadataPatch({}, from, { ...from, intervalMs })).toEqual({
        interval_ms: intervalMs,
      });
    }
  });

  it("reconoce extract sin importar espacios ni mayúsculas, como el edge", () => {
    for (const extract of [" Scale:Compound ", "COMPOUND_JSON"]) {
      expect(
        buildTagMetadataPatch({ pipeline: { extract } }, before, {
          ...before,
          source: "scale:value",
        })
      ).toEqual({ pipeline: { extract: null } });
    }
  });

  it("al dejar scale:compound quita la extracción, que haría fallar cada lectura", () => {
    expect(buildTagMetadataPatch(metadata, before, { ...before, source: "scale:value" })).toEqual({
      pipeline: { extract: null, format: null, trim: null },
    });
    const own = {
      pipeline: { extract: "scale:compound", format: "{value} kg", range: { min: 0 } },
    };
    expect(buildTagMetadataPatch(own, before, { ...before, source: "scale:raw" })).toEqual({
      pipeline: { extract: null },
    });
  });

  it("al pasar a scale:compound agrega lo de la balanza de 0022", () => {
    const from = { ...before, source: "" };
    expect(buildTagMetadataPatch({}, from, before)).toEqual({ pipeline });
    expect(buildTagMetadataPatch({ pipeline: { format: "{value}" } }, from, before)).toEqual({
      pipeline: { extract: "scale:compound" },
    });
  });
});

describe("suggestValueType", () => {
  it("sale de la dirección", () => {
    expect(suggestValueType("S7", "v:1:f32")).toBe("float");
    expect(suggestValueType("S7", "v:1.0:bool")).toBe("boolean");
    expect(suggestValueType("S7", "v:1:i16")).toBe("integer");
    expect(suggestValueType("ModbusTCP", "hr:1:i16:0.1")).toBe("float");
    expect(suggestValueType("SerialAscii", "scale:compound")).toBe("string");
    expect(suggestValueType("SerialAscii", "scale:value")).toBe("float");
    expect(suggestValueType("Simulator", "x")).toBeNull();
    expect(suggestValueType("S7", "v::bool")).toBeNull();
  });
});
