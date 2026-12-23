import { describe, expect, it } from "vitest";
import type { TagHistory } from "@/lib/api-client";
import {
  axisForSeries,
  nearestIndex,
  niceTicks,
  paddedExtent,
  splitOnGaps,
  timeTicks,
  toPoints,
} from "./chart-geometry";

function row(ts: string, value: unknown): TagHistory {
  return { ts, value, tag_code: "t", site_code: "s", edge_code: "e", quality_status: "Good" };
}

describe("toPoints", () => {
  it("ordena de la mas antigua a la mas reciente y descarta lo que no es numero", () => {
    const pts = toPoints([
      row("2026-12-21T12:00:10Z", 2),
      row("2026-12-21T12:00:05Z", "ERROR"),
      row("2026-12-21T12:00:00Z", "1.5 degC"),
    ]);
    expect(pts.map((p) => p.v)).toEqual([1.5, 2]);
    expect(pts[0].t).toBeLessThan(pts[1].t);
  });
});

describe("splitOnGaps", () => {
  const at = (s: number, v = 1) => ({ t: s * 1000, v, raw: v });

  it("una serie pareja queda en un solo tramo", () => {
    expect(splitOnGaps([at(0), at(6), at(12), at(18)])).toHaveLength(1);
  });

  // Un edge callado es operacion normal: unir con una linea recta los dos lados del silencio
  // dibujaria valores que nadie midio.
  it("corta la linea donde hubo un silencio mucho mas largo que el ritmo habitual", () => {
    const segs = splitOnGaps([at(0), at(6), at(12), at(600), at(606)]);
    expect(segs.map((s) => s.length)).toEqual([3, 2]);
  });

  it("tolera series de 0 o 1 punto", () => {
    expect(splitOnGaps([])).toEqual([]);
    expect(splitOnGaps([at(0)])).toHaveLength(1);
  });
});

describe("paddedExtent", () => {
  it("agrega margen arriba y abajo", () => {
    const [lo, hi] = paddedExtent([10, 20]);
    expect(lo).toBeLessThan(10);
    expect(hi).toBeGreaterThan(20);
  });

  it("un valor constante igual tiene un rango visible", () => {
    const [lo, hi] = paddedExtent([1, 1, 1]);
    expect(hi - lo).toBeGreaterThan(0);
  });

  it("sin valores devuelve un rango por defecto", () => {
    expect(paddedExtent([])).toEqual([0, 1]);
  });
});

describe("niceTicks", () => {
  it("devuelve numeros redondos dentro del rango", () => {
    expect(niceTicks(16.7, 19.3, 5)).toEqual([17, 17.5, 18, 18.5, 19]);
  });

  it("funciona con rangos grandes", () => {
    expect(niceTicks(0, 100, 5)).toEqual([0, 20, 40, 60, 80, 100]);
  });
});

describe("timeTicks", () => {
  it("una hora se marca cada 10 minutos, en minutos redondos", () => {
    const from = Date.parse("2026-12-21T12:03:00Z");
    const to = Date.parse("2026-12-21T13:03:00Z");
    const ticks = timeTicks(from, to, 6);
    expect(ticks.length).toBeGreaterThanOrEqual(4);
    expect(ticks.length).toBeLessThanOrEqual(7);
    for (const t of ticks) {
      expect(t % 60_000).toBe(0);
      expect(t).toBeGreaterThanOrEqual(from);
      expect(t).toBeLessThanOrEqual(to);
    }
  });

  // La Paz es UTC-4: con paso de 6 h, las marcas caen en 00/06/12/18 de La Paz, no de UTC.
  it("alinea las marcas a la hora de la planta, no a la de UTC ni a la de la PC", () => {
    const from = Date.parse("2026-12-20T00:00:00Z");
    const to = Date.parse("2026-12-21T06:00:00Z");
    const ticks = timeTicks(from, to, 6);
    expect(new Date(ticks[0]).toISOString()).toBe("2026-12-20T04:00:00.000Z");
  });

  it("varios dias se marcan con un paso de horas o dias", () => {
    const from = Date.parse("2026-12-14T00:00:00Z");
    const to = Date.parse("2026-12-21T00:00:00Z");
    const ticks = timeTicks(from, to, 6);
    expect(ticks[1] - ticks[0]).toBeGreaterThanOrEqual(12 * 3600_000);
  });
});

describe("axisForSeries", () => {
  it("un tag usa el eje izquierdo", () => {
    expect(axisForSeries(1)).toEqual(["left"]);
  });

  // Temperatura (~18) contra humedad (~60) en un solo eje dejaria las dos casi planas.
  it("dos tags usan un eje cada uno", () => {
    expect(axisForSeries(2)).toEqual(["left", "right"]);
  });

  it("tres o mas comparten el eje: es para ver la misma magnitud en varios equipos", () => {
    expect(axisForSeries(3)).toEqual(["left", "left", "left"]);
  });
});

describe("nearestIndex", () => {
  const pts = [0, 10, 20, 30].map((t) => ({ t, v: t, raw: t }));

  it("encuentra el punto mas cercano a un instante", () => {
    expect(nearestIndex(pts, 12)).toBe(1);
    expect(nearestIndex(pts, 16)).toBe(2);
    expect(nearestIndex(pts, -5)).toBe(0);
    expect(nearestIndex(pts, 99)).toBe(3);
  });

  it("serie vacia devuelve -1", () => {
    expect(nearestIndex([], 5)).toBe(-1);
  });
});
