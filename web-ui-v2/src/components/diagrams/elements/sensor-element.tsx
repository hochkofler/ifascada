import { useTranslation } from "react-i18next";
import { formatAge } from "@/lib/activity";
import { STATE_STYLE, readingGlyph } from "../state-style";
import { formatReading, isNoData, type TagReading } from "../tag-state";
import { useAnimatedNumber } from "../use-animated-number";
import type { ElementProps } from "./types";

/** Recorta por ancho estimado: SVG no tiene puntos suspensivos. */
export function clip(text: string, width: number, fontSize: number): string {
  const max = Math.max(1, Math.floor(width / (fontSize * 0.56)));
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Tarjeta: titulo y una fila por variable, con el numero animado. */
export function SensorElement({ element, readings, state, nowMs }: ElementProps) {
  const { t } = useTranslation();
  const { w, h } = element;
  const rows = Math.max(1, readings.length);
  const head = Math.min(h * 0.34, 34);
  const quiet = state !== null && isNoData(state);
  const style = STATE_STYLE[state ?? "nolimits"];
  const loud = state === "alarm" || state === "warn";
  const lastTs = readings
    .map((r) => r.tag?.ts ?? "")
    .sort()
    .at(-1);
  // Sin dato, la tarjeta dice por que: la edad si es viejo, el motivo si la lectura no sirve.
  const age = state === "stale" ? formatAge(t, lastTs, nowMs) : "";
  const note = quiet
    ? age || t(state === "bad" ? "diagrams.invalidShort" : "diagrams.state.missing")
    : "";
  const titleSize = head * 0.5;
  const noteWidth = note.length * titleSize * 0.5;

  return (
    <>
      <rect
        width={w}
        height={h}
        rx={8}
        fill="var(--card)"
        stroke={loud ? style.color : "var(--muted-foreground)"}
        strokeWidth={loud ? 4 : 1.5}
        strokeDasharray={quiet ? "7 5" : undefined}
        strokeOpacity={loud ? 1 : 0.6}
      />
      {loud && (
        <path
          d={`M0,${String(head)}V8a8,8 0 0 1 8,-8H${String(w - 8)}a8,8 0 0 1 8,8V${String(head)}Z`}
          fill={style.color}
        />
      )}
      <text
        x={10}
        y={head / 2}
        dy="0.35em"
        fontSize={titleSize}
        fontWeight={600}
        fill={loud ? style.on : "var(--foreground)"}
      >
        {clip(element.label, w - 20 - noteWidth, titleSize)}
      </text>
      {note && (
        <text
          x={w - 10}
          y={head / 2}
          dy="0.35em"
          textAnchor="end"
          fontSize={titleSize * 0.9}
          fill="var(--muted-foreground)"
        >
          {note}
        </text>
      )}
      {readings.length > 0 && !quiet && (
        <Heartbeat
          key={lastTs}
          x={w - 14}
          y={head / 2}
          color={loud ? style.on : "var(--muted-foreground)"}
        />
      )}
      {readings.map((r, i) => (
        <ReadingRow
          key={r.key}
          reading={r}
          y={head + ((h - head) / rows) * i}
          width={w}
          height={(h - head) / rows}
        />
      ))}
    </>
  );
}

/** Un destello por lectura nueva: el plano se ve vivo aunque el valor no cambie. */
function Heartbeat({ x, y, color }: { x: number; y: number; color: string }) {
  return <circle className="diagram-heartbeat" cx={x} cy={y} r={4} fill={color} />;
}

function ReadingRow({
  reading,
  y,
  width,
  height,
}: {
  reading: TagReading;
  y: number;
  width: number;
  height: number;
}) {
  const shown = useAnimatedNumber(reading.number);
  const text = formatReading(reading, shown);
  const unit = reading.text === null && reading.number !== null ? (reading.unit ?? "") : "";
  const label = reading.ref.label ?? "";
  // El valor se achica para entrar: un numero recortado es un numero falso.
  const labelWidth = label ? width * 0.32 : 0;
  const room = width - 44 - labelWidth;
  const chars = text.length + unit.length * 0.6 + 0.5;
  const size = Math.max(8, Math.min(height * 0.7, room / (chars * 0.6)));
  const quiet = isNoData(reading.state);
  const loud = reading.state === "alarm" || reading.state === "warn";
  const mid = y + height / 2;

  return (
    <g opacity={quiet ? 0.6 : 1}>
      {label && (
        <text
          x={10}
          y={mid}
          dy="0.35em"
          fontSize={Math.min(16, height * 0.4)}
          fill="var(--muted-foreground)"
        >
          {clip(label, labelWidth, Math.min(16, height * 0.4))}
        </text>
      )}
      <text
        x={width - 30}
        y={mid}
        dy="0.35em"
        textAnchor="end"
        fontSize={size}
        fontWeight={600}
        fill={loud ? STATE_STYLE[reading.state].color : "var(--foreground)"}
        style={{ fontVariantNumeric: "tabular-nums" }}
      >
        {text}
        {unit && (
          <tspan fontSize={size * 0.6} fontWeight={400} dx={size * 0.15}>
            {unit}
          </tspan>
        )}
      </text>
      <text
        x={width - 10}
        y={mid}
        dy="0.35em"
        textAnchor="end"
        fontSize={14}
        fill={STATE_STYLE[reading.state].color}
      >
        {readingGlyph(reading)}
      </text>
    </g>
  );
}
