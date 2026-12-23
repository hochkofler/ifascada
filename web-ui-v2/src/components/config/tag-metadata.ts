import type { DriverType } from "./connection-patch";
import { isJsonObject, type JsonObject } from "./json-object";
import { parseAddress } from "./tag-address";

export const UPDATE_MODES = ["polling", "polling_on_change", "on_change", "on_message"] as const;
export const VALUE_TYPES = ["float", "integer", "boolean", "string"] as const;

const MODE_ALIAS: Record<string, string> = {
  onchange: "on_change",
  onmessage: "on_message",
  pollingonchange: "polling_on_change",
};

/** Lo que en un tag termina en `metadata_json`. La dirección influye en `pipeline`. */
export type TagMetadataFields = { source: string; updateMode: string; intervalMs: string };

/** El intervalo solo cuenta en los modos con sondeo. */
export const usesInterval = (mode: string) => mode.startsWith("polling");

export function readUpdateFields(metadata: JsonObject): Omit<TagMetadataFields, "source"> {
  const mode =
    typeof metadata.update_mode === "string"
      ? metadata.update_mode.trim().toLowerCase()
      : "polling";
  const interval = metadata.interval_ms;
  return {
    updateMode: MODE_ALIAS[mode] ?? mode,
    intervalMs: typeof interval === "number" ? String(interval) : "1000",
  };
}

const isCompound = (source: string) => /^(scale:)?compound$/.test(source.trim().toLowerCase());

/** Muestra «valor unidad», como la balanza de la migración 0022. */
const COMPOUND_PIPELINE = { trim: true, format: "{value} {unit}", extract: "scale:compound" };

/**
 * `scale:compound` entrega un JSON y necesita `pipeline.extract` para mostrarse como peso. Con
 * cualquier otra salida ese mismo `extract` haría fallar todas las lecturas.
 */
function pipelinePatch(metadata: JsonObject, before: string, after: string): JsonObject {
  if (isCompound(before) === isCompound(after)) return {};
  const pipeline = isJsonObject(metadata.pipeline) ? metadata.pipeline : {};
  if (isCompound(after)) {
    const { extract } = COMPOUND_PIPELINE;
    return { pipeline: "format" in pipeline ? { extract } : COMPOUND_PIPELINE };
  }
  const extract = typeof pipeline.extract === "string" ? pipeline.extract.trim().toLowerCase() : "";
  if (!["scale:compound", "compound_json"].includes(extract)) return {};
  return {
    pipeline:
      pipeline.format === COMPOUND_PIPELINE.format
        ? { extract: null, format: null, trim: null }
        : { extract: null },
  };
}

export function buildTagMetadataPatch(
  metadata: JsonObject,
  before: TagMetadataFields,
  after: TagMetadataFields
): JsonObject {
  const patch = pipelinePatch(metadata, before.source, after.source);
  if (after.updateMode !== before.updateMode) patch.update_mode = after.updateMode;
  if (usesInterval(after.updateMode) && after.intervalMs !== before.intervalMs) {
    // Lo que no es un número pasa como texto: el formulario lo rechaza y el JSON lo deja a la vista.
    const text = after.intervalMs.trim();
    patch.interval_ms = /^\d+$/.test(text) ? Number(text) : after.intervalMs;
  }
  return patch;
}

/** Tipo de valor que entrega el driver para esa dirección; `null` si no se puede saber. */
export function suggestValueType(driver: DriverType, source: string): string | null {
  const address = parseAddress(driver, source);
  if (!address) return null;
  if (driver === "SerialAscii") {
    if (address.area === "field") return null;
    return address.type === "value" ? "float" : "string";
  }
  if (address.type === "bool") return "boolean";
  const scaled = address.scale !== undefined || address.scaleOffset !== undefined;
  return address.type === "f32" || scaled ? "float" : "integer";
}
