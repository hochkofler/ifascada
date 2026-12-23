import type { DriverType } from "./connection-patch";

/**
 * Espejo de la gramática de `crates/driver-config` para armar la dirección con campos. La que
 * decide es la del central, que la valida antes de publicar.
 */
export type AddressFields = {
  /** S7: v, db<N>, m, i, q. Modbus: hr, ir, coil, di. Serie: scale, field. */
  area: string;
  /** Tipo de dato; en serie, la salida de la balanza o el nombre del campo. */
  type: string;
  /** S7: byte, o byte.bit en bool. */
  offset?: string;
  /** Modbus: número de registro o bit. */
  address?: string;
  wordOrder?: string;
  scale?: string;
  /** Modbus: lo que se suma después de escalar. */
  scaleOffset?: string;
  /** S7: condición `|valid=...`, tal como está escrita. */
  suffix?: string;
};

export const S7_AREAS = ["v", "db", "m", "i", "q"] as const;
export const S7_TYPES = ["bool", "u8", "i16", "u16", "i32", "u32", "f32"] as const;
export const MODBUS_AREAS = ["hr", "ir", "coil", "di"] as const;
export const MODBUS_REGISTER_TYPES = ["u16", "i16", "u32", "i32", "f32"] as const;
export const SCALE_OUTPUTS = ["compound", "value", "unit", "raw"] as const;

const S7_AREA_ALIAS: Record<string, string> = { v: "v", m: "m", i: "i", e: "i", q: "q", a: "q" };
const S7_TYPE_ALIAS: Record<string, string> = {
  byte: "u8",
  int: "i16",
  word: "u16",
  dint: "i32",
  dword: "u32",
  real: "f32",
};
const MODBUS_AREA_ALIAS: Record<string, string> = {
  hr: "hr",
  holding: "hr",
  ir: "ir",
  input: "ir",
  coil: "coil",
  di: "di",
  discrete: "di",
};
const MODBUS_TYPE_ALIAS: Record<string, string> = {
  uint16: "u16",
  int16: "i16",
  uint32: "u32",
  int32: "i32",
  float32: "f32",
};
const LOW_FIRST = ["low_first", "lowfirst", "lf", "little", "le"];
const HIGH_FIRST = ["high_first", "highfirst", "hf", "big", "be"];

const has = (list: readonly string[], value: string) => list.includes(value);
const normalize = (text: string) => text.trim().toLowerCase();

function isUnsigned(text: string, max: number): boolean {
  return /^\d+$/.test(text) && Number(text) <= max;
}

const isDecimal = (text: string) => /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(text);

const isBitArea = (area: string) => area === "coil" || area === "di";
const is32Bit = (type: string) => /^[uif]32$/.test(type);

function parseS7Point(source: string): AddressFields | null {
  const parts = source.split(":").map((part) => part.trim());
  if (parts.length !== 3) return null;
  const areaText = parts[0]!.toLowerCase();
  const offset = parts[1]!;
  const typeText = parts[2]!.toLowerCase();

  const db = /^db(\d+)$/.exec(areaText);
  const area = db ? `db${Number(db[1])}` : S7_AREA_ALIAS[areaText];
  if (area === undefined) return null;
  if (db && (Number(db[1]) < 1 || Number(db[1]) > 0xffff)) return null;

  const type = S7_TYPE_ALIAS[typeText] ?? typeText;
  if (!has(S7_TYPES, type)) return null;
  const [byte, bit] = type === "bool" ? (/^(\d+)\.([0-7])$/.exec(offset) ?? []).slice(1) : [offset];
  if (byte === undefined || !isUnsigned(byte, 0xffffffff)) return null;
  return { area, offset: bit === undefined ? byte : `${byte}.${bit}`, type };
}

function parseS7(source: string): AddressFields | null {
  const [pointText, ...options] = source.split("|");
  const point = parseS7Point(pointText!);
  if (!point) return null;
  for (const option of options) {
    const condition = /^valid=(.*)=\s*[+-]?\d+\s*$/.exec(option.trim());
    if (!condition || !parseS7Point(condition[1]!)) return null;
  }
  return options.length === 0 ? point : { ...point, suffix: `|${options.join("|")}` };
}

function parseModbus(source: string): AddressFields | null {
  const parts = source.split(":").map((part) => part.trim());
  if (parts.length < 3) return null;
  const area = MODBUS_AREA_ALIAS[parts[0]!.toLowerCase()];
  const address = parts[1]!;
  if (area === undefined || !isUnsigned(address, 0xffff)) return null;

  const typeText = parts[2]!.toLowerCase();
  // El sufijo de orden solo existe en la forma corta: `u32le` sí, `uint32le` no.
  const low = /^([uif]32)[_-]?le$/.exec(typeText);
  const type = low ? low[1]! : (MODBUS_TYPE_ALIAS[typeText] ?? typeText);
  const fields: AddressFields = { area, address, type };
  if (low) fields.wordOrder = "low_first";

  const rest = parts.slice(3);
  const order = rest[0]?.toLowerCase() ?? "";
  if (has(LOW_FIRST, order) || has(HIGH_FIRST, order)) {
    if (!is32Bit(fields.type)) return null;
    fields.wordOrder = has(LOW_FIRST, order) ? "low_first" : "high_first";
    rest.shift();
  }
  if (rest.length > 2 || !rest.every(isDecimal)) return null;
  const [scale, scaleOffset] = rest;
  if (scale !== undefined) fields.scale = scale;
  if (scaleOffset !== undefined) fields.scaleOffset = scaleOffset;

  if (isBitArea(area)) {
    const scaled = Number(scale ?? 1) !== 1 || Number(scaleOffset ?? 0) !== 0;
    return fields.type === "bool" && !scaled ? fields : null;
  }
  return has(MODBUS_REGISTER_TYPES, fields.type) && Number(scale ?? 1) !== 0 ? fields : null;
}

function parseSerial(source: string): AddressFields | null {
  const text = source.trim();
  if (/^field:./i.test(text)) return { area: "field", type: text.slice("field:".length) };
  const output = normalize(text).replace(/^scale:/, "");
  return has(SCALE_OUTPUTS, output) ? { area: "scale", type: output } : null;
}

/** `null`: no sigue la gramática del driver, o el driver no tiene; solo se edita como texto. */
export function parseAddress(driver: DriverType, source: string): AddressFields | null {
  switch (driver) {
    case "S7":
      return parseS7(source);
    case "ModbusTCP":
    case "ModbusRTU":
      return parseModbus(source);
    case "SerialAscii":
      return parseSerial(source);
    case "Simulator":
      return null;
  }
}

export function formatAddress(driver: DriverType, fields: AddressFields): string {
  const { area, type } = fields;
  switch (driver) {
    case "S7":
      return `${area}:${fields.offset ?? ""}:${type}${fields.suffix ?? ""}`;
    case "ModbusTCP":
    case "ModbusRTU": {
      const parts = [area, fields.address ?? "", type];
      if (fields.wordOrder) parts.push(fields.wordOrder);
      // El desplazamiento va en la segunda posición: sin escala hay que escribir la neutra.
      if (fields.scale || fields.scaleOffset) parts.push(fields.scale || "1");
      if (fields.scaleOffset) parts.push(fields.scaleOffset);
      return parts.join(":");
    }
    case "SerialAscii":
    case "Simulator":
      return `${area}:${type}`;
  }
}

/** Cambia un campo y acomoda los que dependen de él, para no armar una dirección imposible. */
export function changeAddress(
  driver: DriverType,
  fields: AddressFields,
  key: keyof AddressFields,
  value: string
): AddressFields {
  const next: AddressFields = { ...fields, [key]: value };
  if (driver === "S7") {
    if (key === "type") {
      const [byte = "", bit = "0"] = (next.offset ?? "").split(".");
      next.offset = value === "bool" && byte !== "" ? `${byte}.${bit}` : byte;
    }
    return next;
  }
  if (driver === "ModbusTCP" || driver === "ModbusRTU") {
    if (isBitArea(next.area)) {
      return { area: next.area, address: next.address, type: "bool" };
    }
    if (next.type === "bool") next.type = "u16";
    if (!is32Bit(next.type)) delete next.wordOrder;
  }
  return next;
}

/** Dirección inicial de un tag nuevo. `null` si el driver no usa campos. */
export function newAddress(driver: DriverType): AddressFields | null {
  switch (driver) {
    case "S7":
      return { area: "v", offset: "", type: "f32" };
    case "ModbusTCP":
    case "ModbusRTU":
      return { area: "hr", address: "", type: "u16" };
    case "SerialAscii":
      return { area: "scale", type: "compound" };
    case "Simulator":
      return null;
  }
}
