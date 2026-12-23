import type { TagReading, TagState } from "./tag-state";

export interface StateStyle {
  color: string;
  /** Texto sobre `color`. */
  on: string;
  /** El estado no depende solo del color: tambien tiene un simbolo. */
  glyph: string;
}

/** Color solo para lo anormal (ISA-101): un plano sano se ve gris. */
export const STATE_STYLE: Record<TagState, StateStyle> = {
  alarm: { color: "var(--destructive)", on: "var(--background)", glyph: "!" },
  warn: { color: "var(--warning)", on: "var(--background)", glyph: "!" },
  bad: { color: "var(--muted-foreground)", on: "var(--background)", glyph: "?" },
  missing: { color: "var(--muted-foreground)", on: "var(--background)", glyph: "?" },
  stale: { color: "var(--muted-foreground)", on: "var(--background)", glyph: "–" },
  nolimits: { color: "var(--border)", on: "var(--foreground)", glyph: "" },
  normal: { color: "var(--success)", on: "var(--background)", glyph: "✓" },
};

/** Flecha de por donde se salio de rango; si no aplica, el simbolo del estado. */
export function readingGlyph(reading: TagReading): string {
  if (reading.side === "high") return "▲";
  if (reading.side === "low") return "▼";
  return STATE_STYLE[reading.state].glyph;
}
