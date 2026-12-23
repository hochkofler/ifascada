import { describe, expect, it } from "vitest";
import type { TagCurrent } from "@/lib/api-client";
import type { TagLimits } from "@/lib/diagrams-api";
import type { DiagramElement, TagRef } from "./diagram-model";
import { evaluateLimits, formatReading, readTag, summarize, worstState } from "./tag-state";

const ref: TagRef = { edge: "e", device: "d", tag: "temp" };
const key = "e|d|temp";

function limits(ll: number | null, l: number | null, h: number | null, hh: number | null) {
  return { alarm_low: ll, warn_low: l, warn_high: h, alarm_high: hh } as TagLimits;
}
function tag(patch: Partial<TagCurrent> = {}): TagCurrent {
  return {
    edge_code: "e",
    device_code: "d",
    tag_code: "temp",
    ts: "2026-12-23T12:00:00Z",
    value: 21.600000381,
    quality: { status: "Good" },
    metadata_json: {},
    tag_status: "connected",
    unit: "°C",
    ...patch,
  } as TagCurrent;
}
const read = (t: TagCurrent | undefined, l?: TagLimits, r: TagRef = ref) =>
  readTag(r, new Map(t ? [[key, t]] : []), new Map(l ? [[key, l]] : []));

describe("evaluateLimits", () => {
  const all = limits(15, 18, 25, 30);
  it.each([
    [15, "alarm", "low"],
    [18, "warn", "low"],
    [18.1, "normal", null],
    [24.9, "normal", null],
    [25, "warn", "high"],
    [30, "alarm", "high"],
  ])("%s -> %s", (value, state, side) => {
    expect(evaluateLimits(value, all)).toEqual({ state, side });
  });
  it("respeta un limite en cero y funciona con uno solo", () => {
    expect(evaluateLimits(-1, limits(0, null, null, null)).state).toBe("alarm");
    expect(evaluateLimits(5, limits(0, null, null, null)).state).toBe("normal");
  });
  it("sin limites no afirma que este normal", () => {
    expect(evaluateLimits(5, undefined).state).toBe("nolimits");
    expect(evaluateLimits(5, limits(null, null, null, null)).state).toBe("nolimits");
  });
});

describe("readTag", () => {
  const hot = limits(null, null, null, 20);
  it("un valor viejo fuera de rango es sin dato, no alarma, y conserva el ultimo valor", () => {
    const r = read(tag({ tag_status: "disconnected" }), hot);
    expect(r.state).toBe("stale");
    expect(formatReading(r)).toBe("21.6");
  });
  it("una calidad mala no muestra el numero ni dispara alarma", () => {
    for (const status of ["connected", "stale"]) {
      const r = read(tag({ quality: { status: "Bad" }, tag_status: status }), hot);
      expect(r.state).toBe(status === "connected" ? "bad" : "stale");
      expect(formatReading(r)).toBe("—");
    }
  });
  it("un tag que ya no existe queda sin datos", () => {
    expect(read(undefined).state).toBe("missing");
  });
  it("usa la unidad del valor antes que la del catalogo", () => {
    expect(read(tag()).unit).toBe("°C");
    expect(read(tag({ value: '{"value":330,"unit":"g"}' })).unit).toBe("g");
  });
  it("muestra el significado de un codigo y los decimales pedidos", () => {
    const coded = tag({ value: 1, metadata_json: { value_labels: { "1": "Comunica" } } });
    expect(formatReading(read(coded))).toBe("Comunica");
    expect(formatReading(read(tag(), undefined, { ...ref, decimals: 3 }))).toBe("21.600");
    expect(formatReading(read(tag({ value: 1250 })))).toBe("1250");
    expect(formatReading(read(tag({ value: true })))).toBe("true");
  });
});

describe("resumen", () => {
  it("la alarma manda sobre un vecino sin dato", () => {
    const alarm = read(tag(), limits(null, null, null, 20));
    expect(worstState([read(undefined), alarm])).toBe("alarm");
    expect(worstState([])).toBeNull();
  });
  it("cuenta una vez una variable repetida en dos elementos", () => {
    const el = (id: string) => ({ id, tags: [ref] }) as unknown as DiagramElement;
    const s = summarize([el("a"), el("b")], () => read(tag(), limits(null, null, null, 20)));
    expect(s).toEqual({ alarm: 1, warn: 0, nodata: 0, nolimits: 0, total: 1 });
  });
});
