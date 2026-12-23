import type { TagCurrent } from "@/lib/api-client";
import type { TagLimits } from "@/lib/diagrams-api";
import { describeValue, readValueLabels } from "@/lib/value-labels";
import { parseValueWithUnit } from "@/lib/value-formatting";
import { refKey, type DiagramElement, type TagRef } from "./diagram-model";

/**
 * Estado de una variable en el plano.
 *
 * `stale`, `bad` y `missing` nunca son alarma: los edges corren bajo solicitud, asi que un sensor
 * callado es operacion normal. Tampoco se evaluan limites sobre un valor viejo: el ultimo numero
 * conocido no dice como esta el ambiente ahora.
 */
export type TagState = "alarm" | "warn" | "stale" | "bad" | "missing" | "nolimits" | "normal";

const SEVERITY: Record<TagState, number> = {
  alarm: 6,
  warn: 5,
  bad: 4,
  missing: 3,
  stale: 2,
  nolimits: 1,
  normal: 0,
};

export const isNoData = (s: TagState) => s === "stale" || s === "bad" || s === "missing";

export interface TagReading {
  ref: TagRef;
  key: string;
  state: TagState;
  /** Lado por el que se salio de rango. */
  side: "low" | "high" | null;
  number: number | null;
  unit: string | null;
  /** Texto en vez de numero: un estado con nombre, o un valor no numerico. */
  text: string | null;
  tag: TagCurrent | undefined;
  limits: TagLimits | undefined;
}

export function evaluateLimits(
  value: number,
  limits: TagLimits | undefined
): { state: TagState; side: "low" | "high" | null } {
  const { alarm_low: ll, warn_low: l, warn_high: h, alarm_high: hh } = limits ?? {};
  // Llegar al limite cuenta como superarlo: es la lectura mas segura.
  if (hh != null && value >= hh) return { state: "alarm", side: "high" };
  if (ll != null && value <= ll) return { state: "alarm", side: "low" };
  if (h != null && value >= h) return { state: "warn", side: "high" };
  if (l != null && value <= l) return { state: "warn", side: "low" };
  const any = ll != null || l != null || h != null || hh != null;
  return { state: any ? "normal" : "nolimits", side: null };
}

export function readTag(
  ref: TagRef,
  tags: ReadonlyMap<string, TagCurrent>,
  limits: ReadonlyMap<string, TagLimits>
): TagReading {
  const key = refKey(ref);
  const tag = tags.get(key);
  const tagLimits = limits.get(key);
  const base = { ref, key, tag, limits: tagLimits, side: null, unit: null, text: null };
  if (!tag) return { ...base, state: "missing", number: null };

  const quality = (tag.quality.status ?? "").toLowerCase();
  const invalid = quality === "bad" || quality === "error";
  const parsed = parseValueWithUnit(tag.value);
  const meaning = describeValue(tag.value, readValueLabels(tag.metadata_json));
  const reading = {
    ...base,
    number: parsed?.number ?? null,
    unit: parsed?.unit ?? tag.unit ?? null,
    text: meaning ?? (parsed || tag.value == null ? null : String(tag.value)),
  };
  if (tag.tag_status.toLowerCase() !== "connected") {
    // Un valor invalido no se muestra ni siquiera como "ultimo conocido".
    return invalid
      ? { ...reading, state: "stale", number: null, text: null }
      : { ...reading, state: "stale" };
  }
  if (invalid) return { ...reading, state: "bad", number: null, text: null };
  if (parsed === null) return { ...reading, state: reading.text ? "nolimits" : "missing" };
  return { ...reading, ...evaluateLimits(parsed.number, tagLimits) };
}

/** El peor estado manda. Un elemento sin variables (texto, zona decorativa) no tiene estado. */
export function worstState(readings: readonly TagReading[]): TagState | null {
  return readings.reduce<TagState | null>(
    (worst, r) => (worst === null || SEVERITY[r.state] > SEVERITY[worst] ? r.state : worst),
    null
  );
}

export function formatReading(reading: TagReading, shown: number | null = reading.number): string {
  if (reading.text !== null) return reading.text;
  if (shown === null || reading.number === null) return "—";
  // Los float32 del PLC llegan como 21.600000381: un decimal alcanza salvo que se pida otra cosa.
  const decimals = reading.ref.decimals ?? (Number.isInteger(reading.number) ? 0 : 1);
  return shown.toFixed(decimals);
}

export interface DiagramSummary {
  alarm: number;
  warn: number;
  nodata: number;
  nolimits: number;
  total: number;
}

/** Cuenta variables, no elementos: la misma puesta en una zona y en su tarjeta suma una vez. */
export function summarize(
  elements: readonly DiagramElement[],
  read: (ref: TagRef) => TagReading
): DiagramSummary {
  const byKey = new Map(elements.flatMap((e) => e.tags).map((ref) => [refKey(ref), ref]));
  const out: DiagramSummary = { alarm: 0, warn: 0, nodata: 0, nolimits: 0, total: byKey.size };
  for (const ref of byKey.values()) {
    const { state } = read(ref);
    if (isNoData(state)) out.nodata++;
    else if (state !== "normal") out[state as "alarm" | "warn" | "nolimits"]++;
  }
  return out;
}
