import type { TagHistory } from "@/lib/api-client";
import { numericValue } from "@/lib/value-formatting";
import { serverUtcOffsetMs } from "@/lib/datetime";

/** Un punto del grafico: instante en ms, valor numerico, y el valor crudo para el tooltip. */
export interface ChartPoint {
  t: number;
  v: number;
  raw: unknown;
}

/** Lecturas de un tag -> puntos ordenados en el tiempo. Lo que no es numero no se grafica. */
export function toPoints(rows: readonly TagHistory[]): ChartPoint[] {
  const out: ChartPoint[] = [];
  for (const row of rows) {
    const v = numericValue(row.value);
    const t = Date.parse(row.ts);
    if (v !== null && !Number.isNaN(t)) out.push({ t, v, raw: row.value });
  }
  return out.sort((a, b) => a.t - b.t);
}

/**
 * Parte la serie en tramos donde hubo un silencio largo.
 *
 * "Largo" es relativo al ritmo del propio tag: mas de `factor` veces la mediana del intervalo
 * entre lecturas. Asi funciona igual para un termohigrometro que lee cada 6 s y para una bascula
 * que reporta cada pesada. Un edge sin reportar es operacion normal y el grafico lo muestra como
 * hueco, en vez de unir con una recta valores que nadie midio.
 */
export function splitOnGaps(points: readonly ChartPoint[], factor = 5): ChartPoint[][] {
  if (points.length === 0) return [];
  if (points.length < 3) return [points.slice()];

  const deltas = points
    .slice(1)
    .map((p, i) => p.t - points[i].t)
    .sort((a, b) => a - b);
  const median = deltas[Math.floor(deltas.length / 2)];
  const limit = Math.max(median * factor, 1);

  const segments: ChartPoint[][] = [[points[0]]];
  for (let i = 1; i < points.length; i++) {
    if (points[i].t - points[i - 1].t > limit) segments.push([]);
    segments[segments.length - 1].push(points[i]);
  }
  return segments;
}

/** Rango del eje con un 8% de aire; un valor constante igual recibe un rango visible. */
export function paddedExtent(values: readonly number[]): [number, number] {
  if (values.length === 0) return [0, 1];
  let lo = Math.min(...values);
  let hi = Math.max(...values);
  if (lo === hi) {
    const pad = Math.abs(lo) * 0.05 || 1;
    return [lo - pad, hi + pad];
  }
  const pad = (hi - lo) * 0.08;
  lo -= pad;
  hi += pad;
  return [lo, hi];
}

/**
 * Marcas "redondas" (1, 2, 5 x 10^n) dentro de [min, max], cerca de `count` marcas. Mismo
 * criterio que `d3.ticks`: el paso ideal se lleva al 1/2/5 mas cercano en escala logaritmica.
 */
export function niceTicks(min: number, max: number, count = 5): number[] {
  const span = max - min;
  if (!(span > 0)) return [min];
  const raw = span / Math.max(count, 1);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const err = raw / mag;
  const step = (err >= Math.sqrt(50) ? 10 : err >= Math.sqrt(10) ? 5 : err >= Math.sqrt(2) ? 2 : 1) * mag;
  const first = Math.ceil(min / step) * step;
  const out: number[] = [];
  for (let v = first; v <= max + step * 1e-9; v += step) {
    out.push(Number(v.toFixed(10)));
  }
  return out;
}

const MIN = 60_000;
const HOUR = 60 * MIN;
const TIME_STEPS = [
  MIN,
  5 * MIN,
  10 * MIN,
  15 * MIN,
  30 * MIN,
  HOUR,
  3 * HOUR,
  6 * HOUR,
  12 * HOUR,
  24 * HOUR,
  2 * 24 * HOUR,
  7 * 24 * HOUR,
];

/**
 * Marcas del eje de tiempo en instantes redondos de la hora de la PLANTA (12:00, 12:10...; ver
 * lib/datetime.ts), con el paso mas chico que no se pase de `count` marcas.
 */
export function timeTicks(from: number, to: number, count = 6): number[] {
  const span = to - from;
  if (!(span > 0)) return [from];
  const step = TIME_STEPS.find((s) => span / s <= count) ?? TIME_STEPS[TIME_STEPS.length - 1];
  // Redondear sobre la hora de pared de la planta y volver a UTC.
  const offset = serverUtcOffsetMs(from);
  const first = Math.ceil((from + offset) / step) * step - offset;
  const out: number[] = [];
  for (let t = first; t <= to; t += step) out.push(t);
  return out;
}

export type Axis = "left" | "right";

/**
 * Que eje usa cada serie. Dos tags llevan un eje cada uno: suelen ser magnitudes distintas
 * (temperatura ~18, humedad ~60) y en un eje compartido las dos quedarian casi planas. Con tres o
 * mas, el caso tipico es la misma magnitud en varios equipos, que se compara mejor en un eje.
 */
export function axisForSeries(count: number): Axis[] {
  if (count === 2) return ["left", "right"];
  return Array.from({ length: count }, () => "left");
}

/** Indice del punto mas cercano al instante `t` (busqueda binaria), o -1 si no hay puntos. */
export function nearestIndex(points: readonly ChartPoint[], t: number): number {
  if (points.length === 0) return -1;
  let lo = 0;
  let hi = points.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].t < t) lo = mid + 1;
    else hi = mid;
  }
  if (lo > 0 && t - points[lo - 1].t <= points[lo].t - t) return lo - 1;
  return lo;
}
