import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { formatServerDateTime } from "@/lib/datetime";
import { formatValueWithLabel } from "@/lib/value-labels";
import { nearestIndex } from "./chart-geometry";
import { buildChartModel, type ChartModel } from "./chart-model";
import type { CompareColumn } from "./export-history";
import type { TagSeries } from "./use-compare-histories";

const HEIGHT = 340;

/** Ancho real del contenedor, para que el SVG se dibuje a escala 1:1 y el texto no se deforme. */
function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      setWidth(Math.floor(entry.contentRect.width));
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
    };
  }, []);
  return { ref, width };
}

/**
 * Grafico del historico de uno o varios tags: los mismos datos, rango y tags que la tabla.
 *
 * Dibujado a mano en SVG, sin libreria: son a lo sumo unos miles de puntos por tag, y asi no se
 * suma una dependencia ni un tema de colores aparte (usa `--chart-N` de globals.css).
 */
export function HistoryChart({
  columns,
  series,
  loading,
  error,
  hint,
}: {
  columns: CompareColumn[];
  series: TagSeries[];
  loading: boolean;
  error: boolean;
  /** Texto bajo el grafico. Por defecto, el del Historico. */
  hint?: string;
}) {
  const { t } = useTranslation();
  const { ref, width } = useWidth();
  const [hoverT, setHoverT] = useState<number | null>(null);

  const labelsByTag = useMemo(
    () => new Map(columns.map((c) => [c.tagCode, c.labels])),
    [columns]
  );
  const model = useMemo(
    () => (width > 0 ? buildChartModel(series, labelsByTag, { width, height: HEIGHT }) : null),
    [series, labelsByTag, width]
  );

  let body: React.ReactNode;
  if (loading) body = <ChartMessage text={t("history.chart.loading")} />;
  else if (error) body = <ChartMessage text={t("history.chart.error")} />;
  else if (!model) body = width > 0 ? <ChartMessage text={t("history.chart.empty")} /> : null;
  else body = <ChartSvg model={model} width={width} hoverT={hoverT} onHover={setHoverT} />;

  return (
    <div className="space-y-2">
      {model && <ChartLegend model={model} />}
      <div ref={ref} className="relative w-full" style={{ height: HEIGHT }}>
        {body}
        {model && hoverT !== null && <ChartTooltip model={model} t={hoverT} width={width} />}
      </div>
      <p className="text-xs text-muted-foreground">{hint ?? t("history.chart.hint")}</p>
    </div>
  );
}

function ChartMessage({ text }: { text: string }) {
  return (
    <div className="flex h-full items-center justify-center rounded-md border border-dashed text-sm text-muted-foreground">
      {text}
    </div>
  );
}

function ChartLegend({ model }: { model: ChartModel }) {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
      {model.series.map((s) => (
        <span key={s.tagCode} className="inline-flex items-center gap-1.5 font-mono">
          <span className="inline-block h-0.5 w-4 rounded" style={{ background: s.color }} />
          {s.tagCode}
          {s.axis === "right" && <span className="text-muted-foreground">(→)</span>}
        </span>
      ))}
    </div>
  );
}

function ChartSvg({
  model,
  width,
  hoverT,
  onHover,
}: {
  model: ChartModel;
  width: number;
  hoverT: number | null;
  onHover: (t: number | null) => void;
}) {
  const { plot } = model;
  const bottom = plot.top + plot.height;
  const right = plot.left + plot.width;

  return (
    <svg
      width={width}
      height={HEIGHT}
      className="block touch-none select-none text-muted-foreground"
      onPointerMove={(e) => {
        const x = e.clientX - e.currentTarget.getBoundingClientRect().left;
        if (x < plot.left || x > right) return onHover(null);
        onHover(model.x0 + ((x - plot.left) / plot.width) * (model.x1 - model.x0));
      }}
      onPointerLeave={() => {
        onHover(null);
      }}
    >
      <ChartAxes model={model} />
      {model.series.map((s) =>
        s.paths.map((d, i) => (
          <path key={`${s.tagCode}-${String(i)}`} d={d} fill="none" stroke={s.color} strokeWidth={1.75} strokeLinejoin="round" />
        ))
      )}
      {hoverT !== null && (
        <g>
          <line x1={model.xOf(hoverT)} x2={model.xOf(hoverT)} y1={plot.top} y2={bottom} stroke="currentColor" strokeOpacity={0.4} />
          {model.series.map((s) => {
            const p = s.points[nearestIndex(s.points, hoverT)];
            return p ? (
              <circle key={s.tagCode} cx={model.xOf(p.t)} cy={model.yOf(s.axis, p.v)} r={3.5} fill={s.color} stroke="var(--background)" strokeWidth={1.5} />
            ) : null;
          })}
        </g>
      )}
    </svg>
  );
}

function ChartAxes({ model }: { model: ChartModel }) {
  const { plot } = model;
  const bottom = plot.top + plot.height;
  const right = plot.left + plot.width;
  return (
    <g fontSize={11}>
      {model.left?.ticks.map((tk) => (
        <g key={`l${String(tk.y)}`}>
          <line x1={plot.left} x2={right} y1={tk.y} y2={tk.y} stroke="var(--border)" />
          <text x={plot.left - 6} y={tk.y} dy="0.32em" textAnchor="end" fill={model.left?.color ?? "currentColor"}>
            {tk.label}
          </text>
        </g>
      ))}
      {model.right?.ticks.map((tk) => (
        <text key={`r${String(tk.y)}`} x={right + 6} y={tk.y} dy="0.32em" fill={model.right?.color ?? "currentColor"}>
          {tk.label}
        </text>
      ))}
      <line x1={plot.left} x2={right} y1={bottom} y2={bottom} stroke="var(--border)" />
      {model.xTicks.map((tk) => (
        <text key={`x${String(tk.x)}`} x={tk.x} y={bottom + 18} textAnchor="middle" fill="currentColor">
          {tk.label}
        </text>
      ))}
    </g>
  );
}

/** Valores de cada tag en la lectura mas cercana al cursor, con su significado si lo tiene. */
function ChartTooltip({ model, t, width }: { model: ChartModel; t: number; width: number }) {
  const x = model.xOf(t);
  const onLeft = x > width / 2;
  const rows = model.series.flatMap((s) => {
    const p = s.points[nearestIndex(s.points, t)];
    return p ? [{ s, p }] : [];
  });
  return (
    <div
      className="pointer-events-none absolute top-2 z-10 rounded-md border bg-popover px-2.5 py-1.5 text-xs shadow-md"
      style={onLeft ? { right: width - x + 12 } : { left: x + 12 }}
    >
      <div className="mb-1 text-muted-foreground">
        {formatServerDateTime(new Date(rows[0]?.p.t ?? t).toISOString())}
      </div>
      {rows.map(({ s, p }) => (
        <div key={s.tagCode} className="flex items-center gap-1.5 font-mono">
          <span className="inline-block h-2 w-2 rounded-full" style={{ background: s.color }} />
          <span className="text-muted-foreground">{s.tagCode}</span>
          <span className="tabular-nums">{formatValueWithLabel(p.raw, s.labels)}</span>
        </div>
      ))}
    </div>
  );
}
