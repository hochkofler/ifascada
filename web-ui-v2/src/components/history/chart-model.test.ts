import { describe, expect, it } from "vitest";
import type { TagHistory } from "@/lib/api-client";
import { readValueLabels } from "@/lib/value-labels";
import { buildChartModel } from "./chart-model";

function rows(tag: string, values: [number, unknown][]): TagHistory[] {
  return values.map(([s, value]) => ({
    ts: new Date(Date.UTC(2026, 11, 21, 12, 0, s)).toISOString(),
    tag_code: tag,
    value,
    site_code: "s",
    edge_code: "e",
    quality_status: "Good",
  }));
}

const SIZE = { width: 800, height: 320 };

describe("buildChartModel", () => {
  it("sin ningun valor numerico no hay grafico", () => {
    expect(buildChartModel([{ tagCode: "a", rows: rows("a", [[0, "ERROR"]]) }], new Map(), SIZE)).toBeNull();
    expect(buildChartModel([], new Map(), SIZE)).toBeNull();
  });

  it("un tag: una linea, eje izquierdo, sin eje derecho", () => {
    const m = buildChartModel(
      [{ tagCode: "temp", rows: rows("temp", [[0, 17.9], [6, 18.0], [12, 18.1]]) }],
      new Map(),
      SIZE
    );
    expect(m?.series).toHaveLength(1);
    expect(m?.series[0].paths).toHaveLength(1);
    expect(m?.series[0].paths[0]).toMatch(/^M[\d.]+,[\d.]+L/);
    expect(m?.left?.ticks.length).toBeGreaterThan(1);
    expect(m?.right).toBeNull();
  });

  it("dos tags: un eje cada uno, del color de su serie", () => {
    const m = buildChartModel(
      [
        { tagCode: "temp", rows: rows("temp", [[0, 17.9], [6, 18.0]]) },
        { tagCode: "hr", rows: rows("hr", [[0, 57], [6, 58]]) },
      ],
      new Map(),
      SIZE
    );
    expect(m?.series.map((s) => s.axis)).toEqual(["left", "right"]);
    expect(m?.left?.color).toBe(m?.series[0].color);
    expect(m?.right?.color).toBe(m?.series[1].color);
  });

  it("un tag con significados se dibuja en escalones y su eje dice que significa cada valor", () => {
    const labels = readValueLabels({ value_labels: { "1": "Comunica", "2": "Falla" } });
    const m = buildChartModel(
      [{ tagCode: "vis", rows: rows("vis", [[0, 1], [6, 2], [12, 1]]) }],
      new Map([["vis", labels]]),
      SIZE
    );
    expect(m?.series[0].paths[0]).toContain("H");
    expect(m?.left?.ticks.map((t) => t.label)).toEqual(expect.arrayContaining(["Comunica", "Falla"]));
  });

  it("las marcas de tiempo caen dentro del area de dibujo", () => {
    const m = buildChartModel(
      [{ tagCode: "temp", rows: rows("temp", [[0, 1], [3000, 2]]) }],
      new Map(),
      SIZE
    );
    for (const tick of m?.xTicks ?? []) {
      expect(tick.x).toBeGreaterThanOrEqual(m?.plot.left ?? 0);
      expect(tick.x).toBeLessThanOrEqual((m?.plot.left ?? 0) + (m?.plot.width ?? 0) + 0.001);
    }
  });
});
