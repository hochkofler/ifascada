import { describe, expect, it } from "vitest";
import type { TagHistory } from "@/lib/api-client";
import { alignHistories } from "./align-history";

function sample(tag: string, ts: string, value: unknown): TagHistory {
  return { ts, tag_code: tag, value, quality_status: "Good", site_code: "s", edge_code: "e" };
}

describe("alignHistories", () => {
  it("junta en una fila las lecturas del mismo ciclo, que llegan con microsegundos de diferencia", () => {
    const rows = alignHistories([
      {
        tagCode: "temp",
        rows: [
          sample("temp", "2026-12-21T12:36:40.997419Z", 17.9),
          sample("temp", "2026-12-21T12:36:34.986896Z", 18.0),
        ],
      },
      {
        tagCode: "hr",
        rows: [
          sample("hr", "2026-12-21T12:36:40.997368Z", 57.0),
          sample("hr", "2026-12-21T12:36:34.986812Z", 57.2),
        ],
      },
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[0].ts).toBe("2026-12-21T12:36:40.997419Z");
    expect(rows[0].values).toEqual({ temp: 17.9, hr: 57.0 });
    expect(rows[1].values).toEqual({ temp: 18.0, hr: 57.2 });
  });

  it("lecturas que no coinciden quedan en filas separadas, con hueco en el otro tag", () => {
    const rows = alignHistories([
      { tagCode: "a", rows: [sample("a", "2026-12-21T12:00:10Z", 1)] },
      { tagCode: "b", rows: [sample("b", "2026-12-21T12:00:05Z", 2)] },
    ]);
    expect(rows.map((r) => r.values)).toEqual([{ a: 1 }, { b: 2 }]);
  });

  it("dos lecturas del MISMO tag nunca se mezclan en una fila aunque esten cerca", () => {
    const rows = alignHistories([
      {
        tagCode: "a",
        rows: [sample("a", "2026-12-21T12:00:00.500Z", 1), sample("a", "2026-12-21T12:00:00.100Z", 2)],
      },
    ]);
    expect(rows.map((r) => r.values)).toEqual([{ a: 1 }, { a: 2 }]);
  });

  it("ordena de la mas reciente a la mas antigua, como el historico de un solo tag", () => {
    const rows = alignHistories([
      { tagCode: "a", rows: [sample("a", "2026-12-21T12:00:00Z", 1)] },
      { tagCode: "b", rows: [sample("b", "2026-12-21T13:00:00Z", 2)] },
    ]);
    expect(rows.map((r) => r.ts)).toEqual(["2026-12-21T13:00:00Z", "2026-12-21T12:00:00Z"]);
  });

  it("respeta la tolerancia que se le pase", () => {
    const series = [
      { tagCode: "a", rows: [sample("a", "2026-12-21T12:00:02Z", 1)] },
      { tagCode: "b", rows: [sample("b", "2026-12-21T12:00:00Z", 2)] },
    ];
    expect(alignHistories(series)).toHaveLength(2);
    expect(alignHistories(series, 3000)).toHaveLength(1);
  });

  it("cada fila tiene una clave estable y unica", () => {
    const rows = alignHistories([
      {
        tagCode: "a",
        rows: [sample("a", "2026-12-21T12:00:00Z", 1), sample("a", "2026-12-21T12:00:00Z", 2)],
      },
    ]);
    expect(new Set(rows.map((r) => r.rowKey)).size).toBe(2);
  });
});
