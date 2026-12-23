import { STATE_STYLE } from "../state-style";
import { clip } from "./sensor-element";
import type { ElementProps } from "./types";

/** Ambiente o area: se tine con el peor estado de sus variables. Va detras de los sensores. */
export function ZoneElement({ element, state }: ElementProps) {
  const { w, h } = element;
  const loud = state === "alarm" || state === "warn";
  const color = loud ? STATE_STYLE[state].color : "var(--muted-foreground)";
  return (
    <>
      <rect
        width={w}
        height={h}
        rx={4}
        fill={color}
        fillOpacity={loud ? 0.22 : 0.07}
        stroke={color}
        strokeWidth={loud ? 4 : 1.5}
        strokeOpacity={loud ? 1 : 0.6}
        style={{ transition: "fill 400ms, fill-opacity 400ms" }}
      />
      <text x={10} y={18} dy="0.35em" fontSize={18} fontWeight={600} fill="var(--foreground)">
        {clip(element.label, w - 20, 18)}
      </text>
    </>
  );
}
