import { formatServerTick } from "@/lib/datetime";
import { describeValue, type ValueLabels } from "@/lib/value-labels";
import {
  axisForSeries,
  niceTicks,
  paddedExtent,
  splitOnGaps,
  timeTicks,
  toPoints,
  type Axis,
  type ChartPoint,
} from "./chart-geometry";
import type { TagSeries } from "./use-compare-histories";

export interface ChartSeriesModel {
  tagCode: string;
  color: string;
  axis: Axis;
  labels: ValueLabels | null;
  points: ChartPoint[];
  /** Un `d` de SVG por tramo continuo (ver splitOnGaps). */
  paths: string[];
}

export interface AxisModel {
  color: string | null;
  ticks: { y: number; label: string }[];
}

export interface ChartModel {
  plot: { left: number; top: number; width: number; height: number };
  x0: number;
  x1: number;
  xTicks: { x: number; label: string }[];
  left: AxisModel | null;
  right: AxisModel | null;
  series: ChartSeriesModel[];
  xOf: (t: number) => number;
  yOf: (axis: Axis, v: number) => number;
}

const PALETTE = 6;
export const seriesColor = (i: number) => `var(--chart-${String((i % PALETTE) + 1)})`;

const fmtNumber = (v: number) => String(Number(v.toFixed(4)));

/** Escalones para un tag con significado: el valor se mantiene hasta la lectura siguiente. */
function stepPath(pts: readonly ChartPoint[], x: (t: number) => number, y: (v: number) => number) {
  return pts
    .map((p, i) =>
      i === 0 ? `M${x(p.t)},${y(p.v)}` : `H${x(p.t)}V${y(p.v)}`
    )
    .join("");
}

function linePath(pts: readonly ChartPoint[], x: (t: number) => number, y: (v: number) => number) {
  return pts.map((p, i) => `${i === 0 ? "M" : "L"}${x(p.t)},${y(p.v)}`).join("");
}

/**
 * Convierte el historico de uno o varios tags en todo lo que el SVG necesita dibujar: escalas,
 * marcas de los ejes y un trazo por tramo continuo de cada serie.
 *
 * Un tag con significados (estado, comunicacion) se dibuja en escalones -- un codigo no tiene
 * valores intermedios entre 1 y 2 -- y sus marcas del eje llevan el nombre en vez del numero.
 */
export function buildChartModel(
  series: readonly TagSeries[],
  labelsByTag: ReadonlyMap<string, ValueLabels | null>,
  size: { width: number; height: number }
): ChartModel | null {
  const withPoints = series
    .map((s) => ({ tagCode: s.tagCode, points: toPoints(s.rows) }))
    .filter((s) => s.points.length > 0);
  if (withPoints.length === 0) return null;

  const axes = axisForSeries(withPoints.length);
  const hasRight = axes.includes("right");
  const plot = {
    left: 64,
    top: 12,
    width: Math.max(size.width - 64 - (hasRight ? 64 : 16), 50),
    height: Math.max(size.height - 12 - 28, 50),
  };

  const allT = withPoints.flatMap((s) => [s.points[0].t, s.points[s.points.length - 1].t]);
  let x0 = Math.min(...allT);
  let x1 = Math.max(...allT);
  if (x0 === x1) {
    x0 -= 30_000;
    x1 += 30_000;
  }
  const xOf = (t: number) => plot.left + ((t - x0) / (x1 - x0)) * plot.width;

  const extents = new Map<Axis, [number, number]>();
  for (const axis of new Set(axes)) {
    const values = withPoints.filter((_, i) => axes[i] === axis).flatMap((s) => s.points.map((p) => p.v));
    extents.set(axis, paddedExtent(values));
  }
  const yOf = (axis: Axis, v: number) => {
    const [lo, hi] = extents.get(axis) ?? [0, 1];
    return plot.top + plot.height - ((v - lo) / (hi - lo)) * plot.height;
  };

  const models: ChartSeriesModel[] = withPoints.map((s, i) => {
    const labels = labelsByTag.get(s.tagCode) ?? null;
    const axis = axes[i];
    const y = (v: number) => yOf(axis, v);
    const draw = labels ? stepPath : linePath;
    return {
      tagCode: s.tagCode,
      color: seriesColor(i),
      axis,
      labels,
      points: s.points,
      paths: splitOnGaps(s.points).map((seg) => draw(seg, xOf, y)),
    };
  });

  const axisModel = (axis: Axis): AxisModel | null => {
    const owners = models.filter((m) => m.axis === axis);
    if (owners.length === 0) return null;
    const [lo, hi] = extents.get(axis) ?? [0, 1];
    // Un eje compartido por varias series no toma el color de ninguna; uno propio, si.
    const only = owners.length === 1 ? owners[0] : null;
    const ticks = niceTicks(lo, hi, 5).map((v) => ({
      y: yOf(axis, v),
      label: (only?.labels && describeValue(v, only.labels)) || fmtNumber(v),
    }));
    return { color: hasRight && only ? only.color : null, ticks };
  };

  const span = x1 - x0;
  return {
    plot,
    x0,
    x1,
    xTicks: timeTicks(x0, x1, Math.max(2, Math.floor(plot.width / 110))).map((t) => ({
      x: xOf(t),
      label: formatServerTick(t, span),
    })),
    left: axisModel("left"),
    right: axisModel("right"),
    series: models,
    xOf,
    yOf,
  };
}
