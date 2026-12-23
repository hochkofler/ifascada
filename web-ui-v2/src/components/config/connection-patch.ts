import { isJsonObject, type JsonObject } from "./json-object";

export const DRIVER_TYPES = ["S7", "ModbusTCP", "ModbusRTU", "SerialAscii", "Simulator"] as const;
export type DriverType = (typeof DRIVER_TYPES)[number];

/** El central compara el driver sin distinguir mayúsculas. `null`: driver no soportado. */
export function toDriverType(value: string): DriverType | null {
  const wanted = value.trim().toLowerCase();
  return DRIVER_TYPES.find((driver) => driver.toLowerCase() === wanted) ?? null;
}

/** Valores tal como se escriben en pantalla. Los que el driver no usa quedan en "". */
export type ConnectionFormValues = {
  host: string;
  port: string;
  rack: string;
  slot: string;
  unitId: string;
  serialPort: string;
  baudRate: string;
  dataBits: string;
  stopBits: string;
  parity: string;
  tagIds: string;
  frameMode: string;
  terminator: string;
  startRegex: string;
  endRegex: string;
  maxLen: string;
  readTimeoutMs: string;
  regex: string;
  signGroup: string;
  valueGroup: string;
  unitGroup: string;
  requestTimeoutMs: string;
  reconnectDelayMs: string;
  maxRetries: string;
};

const EMPTY: ConnectionFormValues = {
  host: "",
  port: "",
  rack: "",
  slot: "",
  unitId: "",
  serialPort: "",
  baudRate: "",
  dataBits: "",
  stopBits: "",
  parity: "",
  tagIds: "",
  frameMode: "",
  terminator: "",
  startRegex: "",
  endRegex: "",
  maxLen: "",
  readTimeoutMs: "",
  regex: "",
  signGroup: "",
  valueGroup: "",
  unitGroup: "",
  requestTimeoutMs: "",
  reconnectDelayMs: "",
  maxRetries: "",
};

const NAMED_CONTROL: Record<string, string> = { "\r": "\\r", "\n": "\\n", "\t": "\\t" };

/**
 * Deja visibles los caracteres de control. La barra también se escapa: así `\r` escrito como dos
 * caracteres (el error que tiene lcc01) se ve distinto de un retorno de carro.
 */
export function showControlChars(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\\\x00-\x1f\x7f]/g, (char) => {
    if (char === "\\") return "\\\\";
    return NAMED_CONTROL[char] ?? `\\x${char.charCodeAt(0).toString(16).padStart(2, "0")}`;
  });
}

export function parseControlChars(s: string): string {
  return s.replace(/\\(?:([rnt\\])|x([0-9a-fA-F]{2}))/g, (_match, named?: string, hex?: string) => {
    if (hex !== undefined) return String.fromCharCode(parseInt(hex, 16));
    return { r: "\r", n: "\n", t: "\t" }[named!] ?? "\\";
  });
}

type Kind = {
  show: (value: unknown) => string | undefined;
  parse: (text: string) => unknown;
};

const scalar = (value: unknown) =>
  typeof value === "string" || typeof value === "number" ? String(value) : undefined;

const TEXT: Kind = { show: scalar, parse: (text) => text.trim() };
/** Regex: sin recortar ni escapar, los espacios y las barras son parte del patrón. */
const VERBATIM: Kind = { show: scalar, parse: (text) => text };
const CONTROL: Kind = {
  show: (value) => (typeof value === "string" ? showControlChars(value) : undefined),
  parse: parseControlChars,
};
const LOWER: Kind = { show: (v) => scalar(v)?.trim().toLowerCase(), parse: (text) => text };
const UPPER: Kind = { show: (v) => scalar(v)?.trim().toUpperCase(), parse: (text) => text };
const INTEGER: Kind = {
  show: scalar,
  // Lo que no es un número pasa como texto: el formulario lo rechaza y el JSON lo deja a la vista.
  parse: (text) => (/^\d+$/.test(text.trim()) ? Number(text) : text),
};
const LIST: Kind = {
  show: (value) =>
    Array.isArray(value) ? value.filter((v) => typeof v === "string").join(", ") : undefined,
  parse: (text) =>
    text
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean),
};

type Field = { key: keyof ConnectionFormValues; json: string; kind: Kind; fallback: string };
type Group = {
  /** De dónde se leen los valores vigentes. */
  read: string[];
  /** Dónde se escriben. */
  write: string[];
  /** Si el destino todavía no existe se escribe el grupo entero, no solo lo que cambió. */
  whole: boolean;
  fields: Field[];
};

const field = (
  key: keyof ConnectionFormValues,
  json: string,
  kind: Kind,
  fallback: string
): Field => ({ key, json, kind, fallback });

const HOST = field("host", "host", TEXT, "");

const TRANSPORT_FIELDS: Record<DriverType, Field[]> = {
  S7: [
    HOST,
    field("port", "port", INTEGER, "102"),
    field("rack", "rack", INTEGER, "0"),
    field("slot", "slot", INTEGER, "1"),
  ],
  ModbusTCP: [
    HOST,
    field("port", "port", INTEGER, "502"),
    field("unitId", "unit_id", INTEGER, "1"),
  ],
  ModbusRTU: [],
  SerialAscii: [],
  Simulator: [field("tagIds", "tag_ids", LIST, "")],
};

const SERIAL_FIELDS: Field[] = [
  field("serialPort", "port", TEXT, ""),
  field("baudRate", "baud_rate", INTEGER, "9600"),
  field("dataBits", "data_bits", INTEGER, "8"),
  field("stopBits", "stop_bits", INTEGER, "1"),
  field("parity", "parity", UPPER, "N"),
];

const FRAME_FIELDS: Field[] = [
  field("frameMode", "mode", LOWER, "line"),
  field("terminator", "terminator", CONTROL, "\\r\\n"),
  field("startRegex", "start_regex", VERBATIM, ""),
  field("endRegex", "end_regex", VERBATIM, ""),
  field("maxLen", "max_len", INTEGER, "128"),
];

/** `default_scale_regex` de driver-config. */
const DEFAULT_REGEX = String.raw`^\s*([+-])?\s*(\d+(?:\.\d+)?)\s*([A-Za-z]+)\s*$`;

const PARSER_FIELDS: Field[] = [
  field("regex", "regex", VERBATIM, DEFAULT_REGEX),
  field("signGroup", "sign_group", INTEGER, "1"),
  field("valueGroup", "value_group", INTEGER, "2"),
  field("unitGroup", "unit_group", INTEGER, "3"),
];

/** Tiempos: valen dentro de su objeto y, si ahí no están, en la raíz (formato antiguo). */
type TimeField = {
  key: keyof ConnectionFormValues;
  parent: string;
  json: string;
  rootJson: string;
  fallback: string;
};

const TIMEOUT_FIELDS: TimeField[] = [
  {
    key: "requestTimeoutMs",
    parent: "timeouts",
    json: "request_timeout_ms",
    rootJson: "timeout_ms",
    fallback: "1500",
  },
  {
    key: "reconnectDelayMs",
    parent: "timeouts",
    json: "reconnect_delay_ms",
    rootJson: "reconnect_delay_ms",
    fallback: "1000",
  },
  {
    key: "maxRetries",
    parent: "timeouts",
    json: "max_retries",
    rootJson: "max_retries",
    fallback: "",
  },
];

const READ_TIMEOUT: TimeField = {
  key: "readTimeoutMs",
  parent: "frame",
  json: "read_timeout_ms",
  rootJson: "read_timeout_ms",
  fallback: "20",
};

function getPath(root: JsonObject, path: string[]): unknown {
  return path.reduce<unknown>((at, key) => (isJsonObject(at) ? at[key] : undefined), root);
}

function nest(path: string[], leaf: JsonObject): JsonObject {
  return path.reduceRight<JsonObject>((inner, key) => ({ [key]: inner }), leaf);
}

/** El parser por campos (versión 2) no entra en el formulario: se edita como JSON. */
export function usesFieldParser(metadata: JsonObject): boolean {
  return getPath(metadata, ["parser", "version"]) === 2;
}

/**
 * Sigue a `build_transport_for_runtime` del central: escribir en otro lado crearía un `transport`
 * que taparía lo que ya estaba, o quedaría donde nadie lo lee.
 */
function groupsFor(driver: DriverType, metadata: JsonObject): Group[] {
  if (driver === "ModbusRTU" || driver === "SerialAscii") {
    const inTransport = ["transport", "serial"];
    const legacy = getPath(metadata, inTransport) === undefined && "serial" in metadata;
    const read = legacy ? ["serial"] : inTransport;
    // El central solo entrega el `serial` de la raíz a ModbusRTU; en SerialAscii lo ignora.
    const write = driver === "ModbusRTU" ? read : inTransport;
    const serial = { read, write, whole: true, fields: SERIAL_FIELDS };
    if (driver === "ModbusRTU") return [serial];
    const frame = { read: ["frame"], write: ["frame"], whole: false, fields: FRAME_FIELDS };
    const parser = { read: ["parser"], write: ["parser"], whole: false, fields: PARSER_FIELDS };
    return usesFieldParser(metadata) ? [serial, frame] : [serial, frame, parser];
  }
  const nested = "transport" in metadata || Object.keys(metadata).length === 0;
  const path = nested ? ["transport"] : [];
  return [{ read: path, write: path, whole: true, fields: TRANSPORT_FIELDS[driver] }];
}

const isUnsigned = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0;

function timeFieldsFor(driver: DriverType): TimeField[] {
  return driver === "SerialAscii" ? [...TIMEOUT_FIELDS, READ_TIMEOUT] : TIMEOUT_FIELDS;
}

function readTime(metadata: JsonObject, { parent, json, rootJson, fallback }: TimeField): string {
  const value = [getPath(metadata, [parent, json]), metadata[rootJson]].find(isUnsigned);
  return value === undefined ? fallback : String(value);
}

function timePatch(metadata: JsonObject, time: TimeField, text: string): JsonObject {
  const nested = getPath(metadata, [time.parent, time.json]);
  const root = metadata[time.rootJson];
  if (text.trim() === "") {
    // Quitar solo el vigente dejaría a la vista el otro.
    return {
      ...(root === undefined ? {} : { [time.rootJson]: null }),
      ...(nested === undefined ? {} : { [time.parent]: { [time.json]: null } }),
    };
  }
  const value = INTEGER.parse(text);
  return !isUnsigned(nested) && isUnsigned(root)
    ? { [time.rootJson]: value }
    : { [time.parent]: { [time.json]: value } };
}

export function readConnectionForm(driver: DriverType, metadata: JsonObject): ConnectionFormValues {
  const values = { ...EMPTY };
  for (const { read, fields } of groupsFor(driver, metadata)) {
    const source = getPath(metadata, read);
    for (const { key, json, kind, fallback } of fields) {
      values[key] = (isJsonObject(source) ? kind.show(source[json]) : undefined) ?? fallback;
    }
  }
  for (const time of timeFieldsFor(driver)) values[time.key] = readTime(metadata, time);
  return values;
}

const sameValue = (kind: Kind, a: string, b: string) =>
  JSON.stringify(kind.parse(a)) === JSON.stringify(kind.parse(b));

/** `metadata_patch` con solo lo que cambió entre `before` y `after`; `{}` si no cambió nada. */
export function buildConnectionPatch(
  driver: DriverType,
  metadata: JsonObject,
  before: ConnectionFormValues,
  after: ConnectionFormValues
): JsonObject {
  let patch: JsonObject = {};
  for (const { write, whole, fields } of groupsFor(driver, metadata)) {
    const changed = fields.filter(({ key, kind }) => !sameValue(kind, before[key], after[key]));
    if (changed.length === 0) continue;
    const missing = !isJsonObject(getPath(metadata, write));
    const sent = whole && missing ? fields : changed;
    const leaf = Object.fromEntries(
      sent.map(({ key, json, kind }) => [json, kind.parse(after[key])])
    );
    patch = mergePatches(patch, nest(write, leaf));
  }
  for (const time of timeFieldsFor(driver)) {
    if (sameValue(INTEGER, before[time.key], after[time.key])) continue;
    patch = mergePatches(patch, timePatch(metadata, time, after[time.key]));
  }
  return patch;
}

/** Une dos parches conservando los `null`, que en un parche significan «borrar». */
function mergePatches(a: JsonObject, b: JsonObject): JsonObject {
  const out = { ...a };
  for (const [key, value] of Object.entries(b)) {
    const current = out[key];
    out[key] = isJsonObject(current) && isJsonObject(value) ? mergePatches(current, value) : value;
  }
  return out;
}
