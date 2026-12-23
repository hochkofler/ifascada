import { describe, it, expect } from "vitest";
import { groupHistoryTags, presetRange, toLocalInputValue } from "./history-options";

const NOW = Date.parse("2026-10-30T15:00:00Z");

function tag(tag_code: string, device_code: string, ts: string) {
  return { tag_code, device_code, ts };
}

describe("groupHistoryTags", () => {
  const recent = "2026-10-30T14:59:00Z";
  const old = "2026-08-01T00:00:00Z";
  const tags = [
    tag("tag_th_sim02_alm", "TH-SIM-02", recent),
    tag("tag_th_sim02_temp", "TH-SIM-02", recent),
    tag("tag_th_sim01_hr", "TH-SIM-01", recent),
    tag("tag_viejo", "dev-test", old),
  ];

  it("agrupa por dispositivo, con los dispositivos ordenados", () => {
    const groups = groupHistoryTags(tags, NOW);
    expect(groups.map((g) => g.label)).toEqual(["TH-SIM-01", "TH-SIM-02", "dev-test"]);
  });

  it("dentro de cada dispositivo, las mediciones antes que alarma/estado", () => {
    const groups = groupHistoryTags(tags, NOW);
    expect(groups[1].codes).toEqual(["tag_th_sim02_temp", "tag_th_sim02_alm"]);
  });

  it("los dispositivos sin datos en la ultima semana van al final y marcados", () => {
    const groups = groupHistoryTags(tags, NOW);
    expect(groups.at(-1)).toMatchObject({ label: "dev-test", retired: true });
    expect(groups[0].retired).toBe(false);
  });

  it("el primer codigo es una medicion activa: es lo que se autoselecciona", () => {
    const first = groupHistoryTags(tags, NOW)[0].codes[0];
    expect(first).toBe("tag_th_sim01_hr");
  });
});

describe("presetRange", () => {
  it("ultima hora: desde hace una hora, hasta ahora (sin tope)", () => {
    const r = presetRange("1h", NOW);
    expect(r.to).toBe("");
    expect(new Date(r.from).getTime()).toBe(NOW - 3600_000);
  });

  it("24 h y 7 dias", () => {
    expect(new Date(presetRange("24h", NOW).from).getTime()).toBe(NOW - 86_400_000);
    expect(new Date(presetRange("7d", NOW).from).getTime()).toBe(NOW - 7 * 86_400_000);
  });

  it("hoy: desde la medianoche local", () => {
    const from = new Date(presetRange("today", NOW).from);
    expect(from.getHours()).toBe(0);
    expect(from.getMinutes()).toBe(0);
    expect(from.getTime()).toBeLessThanOrEqual(NOW);
  });
});

describe("toLocalInputValue", () => {
  it("da el formato que espera <input type=datetime-local>, en hora local", () => {
    const d = new Date(2026, 9, 30, 8, 5);
    expect(toLocalInputValue(d)).toBe("2026-10-30T08:05");
  });
});
