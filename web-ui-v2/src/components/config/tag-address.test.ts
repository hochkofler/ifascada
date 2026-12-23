import { describe, expect, it } from "vitest";
import type { DriverType } from "./connection-patch";
import { changeAddress, formatAddress, newAddress, parseAddress } from "./tag-address";

describe("parseAddress y formatAddress", () => {
  it.each<[DriverType, string]>([
    ["S7", "v:8036:f32"],
    ["S7", "db3:88.1:bool"],
    ["S7", "v:8036:f32|valid=v:8336:i16=1"],
    ["ModbusTCP", "hr:100:i16:0.1"],
    ["ModbusTCP", "hr:100:u16:0.1:-5"],
    ["ModbusRTU", "hr:8:u32:high_first:0.1:0"],
    ["ModbusRTU", "ir:8:f32:low_first"],
    ["ModbusTCP", "coil:7:bool"],
    ["SerialAscii", "scale:compound"],
    ["SerialAscii", "field:peso"],
  ])("%s %s se reproduce igual", (driver, source) => {
    expect(formatAddress(driver, parseAddress(driver, source)!)).toBe(source);
  });

  it("separa los campos", () => {
    expect(formatAddress("S7", { area: "v", offset: "8036", type: "f32" })).toBe("v:8036:f32");
    expect(parseAddress("ModbusTCP", "hr:100:i16:0.1")).toMatchObject({
      area: "hr",
      address: "100",
      type: "i16",
      scale: "0.1",
    });
  });

  it("conserva la condición valid al cambiar solo la posición", () => {
    const fields = parseAddress("S7", "v:8036:f32|valid=v:8336:i16=1")!;
    expect(formatAddress("S7", { ...fields, offset: "8040" })).toBe(
      "v:8040:f32|valid=v:8336:i16=1"
    );
  });

  it("reconoce los nombres equivalentes de la gramática", () => {
    expect(parseAddress("S7", "E:1:REAL")).toMatchObject({ area: "i", type: "f32" });
    expect(parseAddress("ModbusTCP", "holding:1:u32le")).toMatchObject({
      area: "hr",
      type: "u32",
      wordOrder: "low_first",
    });
    expect(parseAddress("ModbusTCP", "hr:1:f32-le")).toMatchObject({
      type: "f32",
      wordOrder: "low_first",
    });
    expect(parseAddress("ModbusTCP", "hr:1:uint16")).toMatchObject({ type: "u16" });
    expect(parseAddress("ModbusTCP", "hr:1:float32")).toMatchObject({ type: "f32" });
    expect(parseAddress("ModbusTCP", "hr:1:u32le:be")).toMatchObject({ wordOrder: "high_first" });
    expect(parseAddress("SerialAscii", "raw")).toMatchObject({ area: "scale", type: "raw" });
  });

  it.each<[DriverType, string]>([
    ["S7", "x:1:u8"],
    ["S7", "db0:1:u8"],
    ["S7", "v:1"],
    ["S7", "v:88:bool"],
    ["S7", "v:88.9:bool"],
    ["S7", "v:88.1:u8"],
    ["S7", "v:8036:f32|foo=1"],
    ["S7", "v:8036:f32|valid=v:8336:i16"],
    ["ModbusTCP", "hr:100"],
    ["ModbusTCP", "hr:70000:u16"],
    ["ModbusTCP", "hr:1:bool"],
    ["ModbusTCP", "hr:1:u16:low_first"],
    ["ModbusTCP", "hr:1:u16:0"],
    ["ModbusTCP", "coil:1:bool:2.0"],
    ["ModbusTCP", "hr:1:u16:"],
    ["ModbusTCP", "hr:1:uint32le"],
    ["ModbusTCP", "hr:1:int32_le"],
    ["ModbusTCP", "hr:1:float32le"],
    ["ModbusTCP", "hr:1:float16"],
    ["SerialAscii", "field:"],
    ["SerialAscii", "otro"],
    ["Simulator", "lo que sea"],
  ])("%s %s queda solo como texto", (driver, source) => {
    expect(parseAddress(driver, source)).toBeNull();
  });
});

describe("changeAddress", () => {
  it("al pasar a bits y volver acomoda la posición de S7", () => {
    const start = parseAddress("S7", "v:88:u8")!;
    const bit = changeAddress("S7", start, "type", "bool");
    expect(formatAddress("S7", bit)).toBe("v:88.0:bool");
    expect(formatAddress("S7", changeAddress("S7", bit, "type", "i16"))).toBe("v:88:i16");
  });

  it("al pasar a coils fuerza bool y quita la escala", () => {
    const start = parseAddress("ModbusTCP", "hr:7:u32:low_first:0.1:3")!;
    const coil = changeAddress("ModbusTCP", start, "area", "coil");
    expect(formatAddress("ModbusTCP", coil)).toBe("coil:7:bool");
    expect(formatAddress("ModbusTCP", changeAddress("ModbusTCP", coil, "area", "ir"))).toBe(
      "ir:7:u16"
    );
  });

  it("sin 32 bits no hay orden de palabras", () => {
    const start = parseAddress("ModbusTCP", "hr:7:u32:low_first")!;
    expect(formatAddress("ModbusTCP", changeAddress("ModbusTCP", start, "type", "i16"))).toBe(
      "hr:7:i16"
    );
  });

  it("un desplazamiento sin escala escribe escala 1", () => {
    const start = parseAddress("ModbusTCP", "hr:7:i16")!;
    expect(formatAddress("ModbusTCP", changeAddress("ModbusTCP", start, "scaleOffset", "-5"))).toBe(
      "hr:7:i16:1:-5"
    );
  });

  it("un tag nuevo empieza sin posición, para no apuntar a la 0 por descuido", () => {
    expect(formatAddress("S7", newAddress("S7")!)).toBe("v::f32");
    expect(formatAddress("ModbusRTU", newAddress("ModbusRTU")!)).toBe("hr::u16");
    expect(formatAddress("SerialAscii", newAddress("SerialAscii")!)).toBe("scale:compound");
    expect(newAddress("Simulator")).toBeNull();
  });
});
