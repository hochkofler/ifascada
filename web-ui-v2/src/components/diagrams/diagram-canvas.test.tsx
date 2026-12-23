import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@/lib/i18n";
import type { TagCurrent } from "@/lib/api-client";
import type { TagLimits } from "@/lib/diagrams-api";
import { deviceOptions, sensorPatch } from "./catalog-options";
import { DiagramCanvas } from "./diagram-canvas";
import { emptyDefinition, type TagRef } from "./diagram-model";
import { newElement } from "./element-registry";
import { parseLimits } from "./limits-form";
import { readTag } from "./tag-state";

const NOW = Date.parse("2026-12-23T12:00:00Z");
const tag = (code: string, value: unknown, patch: Partial<TagCurrent> = {}) =>
  ({
    edge_code: "e",
    device_code: "TH-B01",
    tag_code: code,
    value,
    unit: "°C",
    ts: "2026-12-23T11:40:00Z",
    quality: { status: "Good" },
    metadata_json: {},
    tag_status: "connected",
    ...patch,
  }) as TagCurrent;

function setup(t: TagCurrent, onOpen = vi.fn()) {
  const tags = new Map([["e|TH-B01|temp", t]]);
  const limits = new Map([["e|TH-B01|temp", { alarm_high: 30 } as TagLimits]]);
  const ref: TagRef = { edge: "e", device: "TH-B01", tag: "temp" };
  const base = emptyDefinition();
  const definition = {
    ...base,
    elements: [
      newElement("sensor", base, { label: "TH-B01", tags: [ref] }),
      newElement("tipo_futuro", base, {}),
    ],
  };
  render(
    <DiagramCanvas
      definition={definition}
      background={null}
      nowMs={NOW}
      onOpen={onOpen}
      read={(r) => readTag(r, tags, limits)}
    />
  );
  return { onOpen };
}

describe("DiagramCanvas", () => {
  it("un sensor fuera de rango se anuncia como alarma y abre su detalle con el teclado", async () => {
    const { onOpen } = setup(tag("temp", 31.24));
    const el = screen.getByRole("button", { name: "TH-B01 · 31.2 °C · Alarma" });
    el.focus();
    await userEvent.keyboard("{Enter}");
    expect(onOpen).toHaveBeenCalledOnce();
  });
  it("un sensor callado muestra la edad del dato y no es alarma", () => {
    setup(tag("temp", 31.24, { tag_status: "disconnected" }));
    expect(screen.getByRole("button", { name: /Sin dato reciente/ })).toBeInTheDocument();
    expect(screen.getByText("hace 20 min")).toBeInTheDocument();
    expect(document.querySelector(".diagram-alarm-ring")).toBeNull();
  });
  it("dibuja un aviso para un tipo que no conoce", () => {
    setup(tag("temp", 20));
    expect(screen.getByText("Elemento no compatible")).toBeInTheDocument();
  });
});

it("la tarjeta de un equipo trae sus mediciones y no sus estados", () => {
  const [option] = deviceOptions(
    [tag("th_b01_alm", 0), tag("th_b01_temp", 21), tag("th_b01_hr", 50)],
    NOW
  );
  expect(sensorPatch(option, 6).tags?.map((r) => r.tag)).toEqual(["th_b01_hr", "th_b01_temp"]);
});

describe("parseLimits", () => {
  const draft = { alarm_low: "", warn_low: "", warn_high: "25,5", alarm_high: "30" };
  it("vacio es sin limite, cero es cero, y acepta coma", () => {
    expect(parseLimits({ ...draft, alarm_low: "0" })).toEqual({
      values: { alarm_low: 0, warn_low: null, warn_high: 25.5, alarm_high: 30 },
    });
  });
  it("rechaza texto y orden invertido", () => {
    expect(parseLimits({ ...draft, warn_low: "abc" })).toEqual({ error: "number" });
    expect(parseLimits({ ...draft, alarm_low: "40" })).toEqual({ error: "order" });
  });
});
