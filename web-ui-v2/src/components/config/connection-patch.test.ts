import { describe, expect, it } from "vitest";
import { applyMergePatch, type JsonObject } from "./json-object";
import {
  buildConnectionPatch,
  parseControlChars,
  readConnectionForm,
  showControlChars,
  toDriverType,
  type ConnectionFormValues,
  type DriverType,
} from "./connection-patch";

/** La regex de crates/central-server/migrations/0022_prd01_scale_test_com3.sql. */
const REGEX_0022 = String.raw`^[[:space:]]*K\*?[[:space:]]*([+-])?[[:space:]]*([0-9]+(?:[.][0-9]+)?)[[:space:]]*([A-Za-z]+)[[:space:]]*$`;

const scale = (): JsonObject => ({
  transport: {
    serial: { port: "COM3", baud_rate: 9600, data_bits: 8, stop_bits: 1, parity: "N" },
  },
  frame: { mode: "line", terminator: "\r", max_len: 128, read_timeout_ms: 100 },
  parser: { regex: REGEX_0022, sign_group: 1, value_group: 2, unit_group: 3 },
  timeouts: { request_timeout_ms: 200, reconnect_delay_ms: 1000, max_retries: null },
  automations: [{ id: "print", trigger: { op: "gt" } }],
});

function patch(driver: DriverType, metadata: JsonObject, over: Partial<ConnectionFormValues>) {
  const before = readConnectionForm(driver, metadata);
  return buildConnectionPatch(driver, metadata, before, { ...before, ...over });
}

describe("caracteres de control", () => {
  it.each([
    ["\r", "\\r"],
    ["\r\n", "\\r\\n"],
    ["\t;", "\\t;"],
    ["\x03", "\\x03"],
    // Lo que quedó en lcc01: una barra y una «r», no un retorno de carro.
    ["\\r", "\\\\r"],
  ])("%j se muestra %j y vuelve igual", (raw, shown) => {
    expect(showControlChars(raw)).toBe(shown);
    expect(parseControlChars(shown)).toBe(raw);
  });

  it("lo que no es un escape conocido queda como está", () => {
    expect(parseControlChars("\\r\\n")).toBe("\r\n");
    expect(parseControlChars("a\\q\\")).toBe("a\\q\\");
  });
});

describe("toDriverType", () => {
  it("no distingue mayúsculas y rechaza lo no soportado", () => {
    expect(toDriverType(" modbusrtu ")).toBe("ModbusRTU");
    expect(toDriverType("EscPos")).toBeNull();
  });
});

describe("readConnectionForm", () => {
  it("usa los valores por defecto de cada driver", () => {
    expect(readConnectionForm("S7", {})).toMatchObject({
      host: "",
      port: "102",
      rack: "0",
      slot: "1",
      requestTimeoutMs: "1500",
      reconnectDelayMs: "1000",
      maxRetries: "",
    });
    expect(readConnectionForm("ModbusTCP", {})).toMatchObject({ port: "502", unitId: "1" });
    expect(readConnectionForm("ModbusRTU", {})).toMatchObject({
      serialPort: "",
      baudRate: "9600",
      dataBits: "8",
      stopBits: "1",
      parity: "N",
    });
    expect(readConnectionForm("SerialAscii", {})).toMatchObject({
      frameMode: "line",
      terminator: "\\r\\n",
      maxLen: "128",
      readTimeoutMs: "20",
      regex: String.raw`^\s*([+-])?\s*(\d+(?:\.\d+)?)\s*([A-Za-z]+)\s*$`,
      signGroup: "1",
      valueGroup: "2",
      unitGroup: "3",
    });
  });

  it("lee la balanza de 0022 con el terminador visible y la regex sin alterar", () => {
    expect(readConnectionForm("SerialAscii", scale())).toMatchObject({
      serialPort: "COM3",
      terminator: "\\r",
      regex: REGEX_0022,
      requestTimeoutMs: "200",
      readTimeoutMs: "100",
    });
  });

  it("con la clave transport ignora lo que quedó en la raíz, igual que el central", () => {
    const metadata = { transport: { host: "10.0.0.1" }, host: "10.0.0.9", port: 5 };
    expect(readConnectionForm("S7", metadata)).toMatchObject({ host: "10.0.0.1", port: "102" });
  });
});

describe("buildConnectionPatch", () => {
  it.each<[DriverType, JsonObject]>([
    ["SerialAscii", scale()],
    ["S7", { host: "10.0.0.1" }],
    ["ModbusRTU", { serial: { port: "COM10" } }],
    ["ModbusTCP", {}],
    ["Simulator", { transport: { tag_ids: ["a"] } }],
  ])("sin cambios en %s devuelve {}", (driver, metadata) => {
    expect(patch(driver, metadata, {})).toEqual({});
  });

  it("incluye solo el campo modificado y al aplicarlo se conserva lo demás", () => {
    const change = patch("SerialAscii", scale(), { requestTimeoutMs: "500" });
    expect(change).toEqual({ timeouts: { request_timeout_ms: 500 } });
    expect(applyMergePatch(scale(), change)).toEqual({
      ...scale(),
      timeouts: { request_timeout_ms: 500, reconnect_delay_ms: 1000, max_retries: null },
    });
  });

  it("S7 sin transport: el cambio va en la raíz", () => {
    const metadata = { host: "10.0.0.1", rack: 0, slot: 2, tag_map: {} };
    expect(patch("S7", metadata, { host: "10.0.0.2" })).toEqual({ host: "10.0.0.2" });
  });

  it("Modbus RTU con serial en la raíz: el cambio va en ese serial", () => {
    const metadata = { serial: { port: "COM10", baud_rate: 19200 }, protocol: { unit_id: 1 } };
    expect(patch("ModbusRTU", metadata, { serialPort: "COM4" })).toEqual({
      serial: { port: "COM4" },
    });
  });

  it("SerialAscii con serial en la raíz: lo lleva completo a transport, donde lo lee el edge", () => {
    const metadata = { serial: { port: "COM6", baud_rate: 19200 } };
    expect(readConnectionForm("SerialAscii", metadata)).toMatchObject({
      serialPort: "COM6",
      baudRate: "19200",
    });
    expect(patch("SerialAscii", metadata, { serialPort: "COM4" })).toEqual({
      transport: {
        serial: { port: "COM4", baud_rate: 19200, data_bits: 8, stop_bits: 1, parity: "N" },
      },
    });
  });

  it("con metadata vacía escribe el transporte completo", () => {
    expect(patch("S7", {}, { host: "10.0.0.1" })).toEqual({
      transport: { host: "10.0.0.1", port: 102, rack: 0, slot: 1 },
    });
    expect(patch("ModbusTCP", {}, { host: "10.0.0.1" })).toEqual({
      transport: { host: "10.0.0.1", port: 502, unit_id: 1 },
    });
    expect(patch("ModbusRTU", {}, { serialPort: "COM3" })).toEqual({
      transport: {
        serial: { port: "COM3", baud_rate: 9600, data_bits: 8, stop_bits: 1, parity: "N" },
      },
    });
  });

  it("en modo formato antiguo no crea transport aunque falte el host", () => {
    expect(patch("S7", { slot: 2 }, { host: "10.0.0.1" })).toMatchObject({ host: "10.0.0.1" });
    expect(patch("S7", { slot: 2 }, { host: "10.0.0.1" })).not.toHaveProperty("transport");
  });

  it("el terminador se guarda como carácter real y la regex tal cual", () => {
    expect(patch("SerialAscii", scale(), { terminator: "\\r\\n" })).toEqual({
      frame: { terminator: "\r\n" },
    });
    expect(patch("SerialAscii", {}, { regex: REGEX_0022 })).toEqual({
      parser: { regex: REGEX_0022 },
    });
  });

  it("otra forma de escribir el mismo valor no es un cambio", () => {
    expect(patch("SerialAscii", scale(), { terminator: "\\x0d", baudRate: "09600" })).toEqual({});
  });

  it("los tiempos en formato antiguo se cambian donde están vigentes", () => {
    const metadata = { transport: {}, timeout_ms: 700, timeouts: { reconnect_delay_ms: 5 } };
    expect(readConnectionForm("S7", metadata)).toMatchObject({
      requestTimeoutMs: "700",
      reconnectDelayMs: "5",
    });
    expect(patch("S7", metadata, { requestTimeoutMs: "800", reconnectDelayMs: "6" })).toEqual({
      timeout_ms: 800,
      timeouts: { reconnect_delay_ms: 6 },
    });
    expect(patch("SerialAscii", { read_timeout_ms: 40 }, { readTimeoutMs: "50" })).toEqual({
      read_timeout_ms: 50,
    });
  });

  it("vaciar los reintentos los quita de todos lados", () => {
    const metadata = { transport: {}, max_retries: 9, timeouts: { max_retries: 3 } };
    expect(patch("S7", metadata, { maxRetries: "" })).toEqual({
      max_retries: null,
      timeouts: { max_retries: null },
    });
    expect(patch("S7", metadata, { maxRetries: "5" })).toEqual({ timeouts: { max_retries: 5 } });
  });

  it("con parser de campos (versión 2) no toca el parser", () => {
    const metadata = { parser: { version: 2, fields: { peso: { regex: "x" } } } };
    expect(patch("SerialAscii", metadata, { regex: "otra", signGroup: "4" })).toEqual({});
  });

  it("los tags simulados se guardan como lista", () => {
    const metadata = { transport: { tag_ids: ["a"], profiles: { a: { constant: 1 } } } };
    expect(patch("Simulator", metadata, { tagIds: "a, b ,," })).toEqual({
      transport: { tag_ids: ["a", "b"] },
    });
  });
});
