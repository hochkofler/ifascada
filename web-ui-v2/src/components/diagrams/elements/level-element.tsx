import { STATE_STYLE } from "../state-style";
import { formatReading, isNoData } from "../tag-state";
import { useAnimatedNumber } from "../use-animated-number";
import { clip } from "./sensor-element";
import type { ElementProps } from "./types";

/** Columna que sube y baja con el valor: tanque, termometro, porcentaje. Marca los limites. */
export function LevelElement({ element, readings, state }: ElementProps) {
  const reading = readings.at(0);
  const shown = useAnimatedNumber(reading?.number ?? null);
  const { w, h } = element;
  const { min, max } = element.scale ?? { min: 0, max: 100 };
  const top = 24;
  const bottom = h - 30;
  const height = Math.max(1, bottom - top);
  const yOf = (v: number) =>
    bottom - Math.min(1, Math.max(0, (v - min) / (max - min || 1))) * height;
  const quiet = state === null || isNoData(state);
  const loud = state === "alarm" || state === "warn";
  const fill = loud ? STATE_STYLE[state].color : "var(--primary)";
  const limits = reading?.limits;
  const marks = [
    { v: limits?.alarm_low, color: "var(--destructive)" },
    { v: limits?.warn_low, color: "var(--warning)" },
    { v: limits?.warn_high, color: "var(--warning)" },
    { v: limits?.alarm_high, color: "var(--destructive)" },
  ].filter((m): m is { v: number; color: string } => m.v != null && m.v >= min && m.v <= max);
  const text = reading ? formatReading(reading, shown) : "—";
  const unit = reading?.text === null && reading.number !== null ? (reading.unit ?? "") : "";
  const value = `${text} ${unit}`.trim();

  return (
    <>
      <rect width={w} height={h} rx={8} fill="var(--card)" fillOpacity={0.9} />
      <text
        x={w / 2}
        y={12}
        dy="0.35em"
        textAnchor="middle"
        fontSize={14}
        fontWeight={600}
        fill="var(--foreground)"
      >
        {clip(element.label, w - 8, 14)}
      </text>
      <rect x={8} y={top} width={w - 16} height={height} rx={4} fill="var(--muted)" />
      {shown !== null && (
        <rect
          x={8}
          y={yOf(shown)}
          width={w - 16}
          height={bottom - yOf(shown)}
          rx={4}
          fill={fill}
          fillOpacity={quiet ? 0.3 : 0.85}
        />
      )}
      <rect
        x={8}
        y={top}
        width={w - 16}
        height={height}
        rx={4}
        fill="none"
        stroke={loud ? STATE_STYLE[state].color : "var(--muted-foreground)"}
        strokeWidth={loud ? 4 : 1.5}
        strokeDasharray={quiet ? "7 5" : undefined}
      />
      {marks.map((m) => (
        // Borde claro: la marca tiene que verse tambien sobre un relleno de su mismo color.
        <g key={m.v}>
          <rect x={1} y={yOf(m.v) - 3.5} width={w - 2} height={7} fill="var(--card)" />
          <rect x={2} y={yOf(m.v) - 2} width={w - 4} height={4} fill={m.color} />
        </g>
      ))}
      <text
        x={w / 2}
        y={h - 14}
        dy="0.35em"
        textAnchor="middle"
        fontSize={Math.min(20, (w - 8) / (value.length * 0.6))}
        fontWeight={600}
        fill={loud ? STATE_STYLE[state].color : "var(--foreground)"}
        opacity={quiet ? 0.6 : 1}
      >
        {value}
      </text>
    </>
  );
}
