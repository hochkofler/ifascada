import { isRetired } from "@/lib/activity";
import { isAuxiliaryTag } from "@/components/live/live-rows";

export interface HistoryTagGroup {
  /** `device_code`. */
  label: string;
  codes: string[];
  /** Ningun tag del dispositivo reporto en la ultima semana (ver lib/activity.ts). */
  retired: boolean;
}

/**
 * Opciones del selector de tag, agrupadas por dispositivo.
 *
 * Antes era una lista plana de ~50 codigos en el orden en que llegaban, y se autoseleccionaba el
 * primero: en la auditoria era `tag_th_sim02_alm`, una alarma en 0, que con el filtro "Valor > 0"
 * abria la pagina vacia. Ahora:
 *   - dispositivos activos primero (por codigo), los inactivos al final y marcados;
 *   - dentro de cada uno, mediciones antes que alarma/estado/comunicacion;
 * asi el primer codigo -- el que se autoselecciona -- es una medicion con datos recientes.
 */
export function groupHistoryTags(
  tags: readonly { tag_code: string; device_code: string; ts: string | null }[],
  nowMs: number = Date.now()
): HistoryTagGroup[] {
  const byDevice = new Map<string, { codes: string[]; recent: boolean }>();
  for (const tag of tags) {
    const entry = byDevice.get(tag.device_code) ?? { codes: [], recent: false };
    entry.codes.push(tag.tag_code);
    if (!isRetired(tag.ts, nowMs)) entry.recent = true;
    byDevice.set(tag.device_code, entry);
  }
  return Array.from(byDevice, ([label, { codes, recent }]) => ({
    label,
    retired: !recent,
    codes: [...new Set(codes)].sort((a, b) => {
      const rank = Number(isAuxiliaryTag(a)) - Number(isAuxiliaryTag(b));
      return rank !== 0 ? rank : a.localeCompare(b);
    }),
  })).sort((a, b) =>
    a.retired !== b.retired ? Number(a.retired) - Number(b.retired) : a.label.localeCompare(b.label)
  );
}

export type RangePreset = "1h" | "today" | "24h" | "7d";

export const RANGE_PRESETS: readonly RangePreset[] = ["1h", "today", "24h", "7d"];

const pad = (n: number) => String(n).padStart(2, "0");

/** `Date` -> valor de `<input type="datetime-local">` (`2026-10-30T08:05`), en hora local. */
export function toLocalInputValue(d: Date): string {
  return `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * Rangos rapidos. `to` queda vacio ("hasta ahora"): asi el rango no se congela en el instante del
 * clic y un refetch trae lo que llego despues.
 */
export function presetRange(
  preset: RangePreset,
  nowMs: number = Date.now()
): { from: string; to: string } {
  const now = new Date(nowMs);
  let from: Date;
  switch (preset) {
    case "1h":
      from = new Date(nowMs - 3600_000);
      break;
    case "today":
      from = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      break;
    case "24h":
      from = new Date(nowMs - 86_400_000);
      break;
    case "7d":
      from = new Date(nowMs - 7 * 86_400_000);
      break;
  }
  return { from: toLocalInputValue(from), to: "" };
}
