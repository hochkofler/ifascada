import type { TagCurrent } from "@/lib/api-client";
import { isRetired } from "@/lib/activity";
import { isAuxiliaryTag } from "@/components/live/live-rows";
import { toRef, type DiagramElement } from "./diagram-model";

export interface DeviceOption {
  key: string;
  edge: string;
  device: string;
  tags: TagCurrent[];
}

/** Equipos del sitio con sus variables, mediciones primero. Los retirados van al final. */
export function deviceOptions(tags: readonly TagCurrent[], nowMs: number): DeviceOption[] {
  const byKey = new Map<string, DeviceOption>();
  for (const tag of tags) {
    const key = `${tag.edge_code}|${tag.device_code}`;
    const option = byKey.get(key) ?? {
      key,
      edge: tag.edge_code,
      device: tag.device_code,
      tags: [],
    };
    option.tags.push(tag);
    byKey.set(key, option);
  }
  const retired = (o: DeviceOption) => Number(o.tags.every((tg) => isRetired(tg.ts, nowMs)));
  const aux = (tg: TagCurrent) => Number(isAuxiliaryTag(tg.tag_code));
  for (const o of byKey.values()) {
    o.tags.sort((a, b) => aux(a) - aux(b) || a.tag_code.localeCompare(b.tag_code));
  }
  return [...byKey.values()].sort(
    (a, b) => retired(a) - retired(b) || a.key.localeCompare(b.key, undefined, { numeric: true })
  );
}

/** Tarjeta lista para un equipo: su codigo de titulo y sus mediciones, sin alarmas ni estados. */
export function sensorPatch(option: DeviceOption, maxTags: number): Partial<DiagramElement> {
  const measurements = option.tags.filter((tg) => !isAuxiliaryTag(tg.tag_code));
  const chosen = (measurements.length > 0 ? measurements : option.tags).slice(0, maxTags);
  return { label: option.device, tags: chosen.map(toRef), h: 34 + 38 * chosen.length };
}
