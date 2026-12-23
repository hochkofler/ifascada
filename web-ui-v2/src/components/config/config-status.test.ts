import { describe, expect, it } from "vitest";
import "@/lib/i18n";
import i18n from "@/lib/i18n";
import type { ApplyState, ConnectionNode, EdgeSummary, TagNode } from "@/lib/config-schemas";
import { applyStateText, connectionStatus, tagStatus } from "./config-status";

const connection = (over: Partial<ConnectionNode> = {}): ConnectionNode => ({
  code: "plc",
  name: "PLC",
  revision: "1",
  metadata_json: {},
  enabled: true,
  in_published: true,
  ever_published: true,
  driver_type: "S7",
  editable: true,
  state: "connected",
  severity: "info",
  reason: null,
  last_change_at: null,
  devices: [],
  ...over,
});

const tag = (over: Partial<TagNode> = {}): TagNode => ({
  code: "temp",
  name: "Temp",
  revision: "1",
  metadata_json: {},
  enabled: true,
  in_published: true,
  ever_published: true,
  canonical: null,
  value_type: "f32",
  source: "v:8036:f32",
  unit: "°C",
  value: 22.4,
  quality: "good",
  ts: "2026-12-23T10:00:00Z",
  ...over,
});

const edge = (apply_state: ApplyState, pending_changes = 0): EdgeSummary => ({
  site_code: "plant-a",
  edge_code: "th-mp01",
  name: "th-mp01",
  revision: "1",
  last_seen_at: null,
  online: true,
  published_version: 2,
  pending_changes,
  apply_state,
  reported_hash: null,
  agent_version: null,
});

const text = (key: string) => i18n.t(key);

describe("connectionStatus", () => {
  it("conectada, sin distinguir mayúsculas", () => {
    const status = connectionStatus(connection({ state: "Connected", severity: "INFO" }), true);
    expect(status.lamp).toBe("good");
    expect(text(status.labelKey)).toBe("Conectada");
  });

  it("con falla y motivo muestra el motivo", () => {
    const status = connectionStatus(
      connection({ state: "FAILED", severity: "Error", reason: "timeout al abrir" }),
      true
    );
    expect(status).toMatchObject({ lamp: "bad", detail: "timeout al abrir" });
    expect(text(status.labelKey)).toBe("Con falla");
  });

  it("con falla sin motivo pide actualizar el edge", () => {
    const status = connectionStatus(connection({ state: "failed", severity: "error" }), true);
    expect(status.lamp).toBe("bad");
    expect(status.detail).toBeUndefined();
    expect(text(status.labelKey)).toBe("Con falla, sin detalle: este edge necesita actualizarse");
  });

  it.each([
    ["connecting", "Conectando"],
    ["Disconnected", "Desconectada"],
  ])("%s es una advertencia", (state, label) => {
    const status = connectionStatus(connection({ state }), true);
    expect(status.lamp).toBe("warn");
    expect(text(status.labelKey)).toBe(label);
  });

  it("un estado desconocido no se pinta de sano", () => {
    expect(connectionStatus(connection({ state: "raro" }), true)).toMatchObject({
      lamp: "warn",
      detail: "raro",
    });
  });

  it("con el edge apagado nunca muestra conectada", () => {
    const status = connectionStatus(connection(), false);
    expect(status.lamp).toBe("off");
    expect(text(status.labelKey)).toBe("Sin datos del edge");
  });

  it("sin fila de estado no hay datos del edge", () => {
    const status = connectionStatus(connection({ state: null, severity: null }), true);
    expect(status.lamp).toBe("off");
    expect(text(status.labelKey)).toBe("Sin datos del edge");
  });

  it("desactivada gana a sin aplicar, sin datos y estado real", () => {
    const status = connectionStatus(connection({ enabled: false, in_published: false }), false);
    expect(status.lamp).toBe("off");
    expect(text(status.labelKey)).toBe("Desactivada");
  });

  it("sin aplicar gana a sin datos del edge", () => {
    const status = connectionStatus(connection({ in_published: false }), false);
    expect(text(status.labelKey)).toBe("Sin aplicar");
  });
});

describe("tagStatus", () => {
  it.each([
    ["good", "good", "Buena"],
    ["GOOD", "good", "Buena"],
    ["Uncertain", "warn", "Incierta"],
    ["bad", "bad", "Mala"],
    ["error", "bad", "Error"],
    ["otra", "warn", "Desconocida"],
  ])("calidad %s", (quality, lamp, label) => {
    const status = tagStatus(tag({ quality }), true);
    expect(status.lamp).toBe(lamp);
    expect(text(status.labelKey)).toBe(label);
  });

  it("sin lectura es sin datos", () => {
    const status = tagStatus(tag({ value: null, quality: null, ts: null }), true);
    expect(status.lamp).toBe("off");
    expect(text(status.labelKey)).toBe("Sin datos");
  });

  it("respeta la prioridad desactivado → sin aplicar → sin datos del edge", () => {
    expect(text(tagStatus(tag({ enabled: false, in_published: false }), false).labelKey)).toBe(
      "Desactivado"
    );
    expect(text(tagStatus(tag({ in_published: false }), false).labelKey)).toBe("Sin aplicar");
    expect(text(tagStatus(tag(), false).labelKey)).toBe("Sin datos del edge");
  });
});

describe("applyStateText", () => {
  it.each([
    ["applied", 0, "ok", "Al día"],
    ["unmanaged", 0, "info", "Sin versiones publicadas"],
    ["applying", 0, "info", "Aplicando"],
    [
      "waiting_restart",
      0,
      "warn",
      "Esperando reinicio: este edge no tiene supervisor activo, reinícielo en la PC",
    ],
    ["waiting_edge", 0, "info", "Se aplicará cuando el edge encienda"],
    ["not_applied", 0, "error", "No aplicada"],
    ["not_applied", 2, "error", "No aplicada"],
    ["applied", 3, "warn", "3 cambios sin aplicar"],
    ["applied", 1, "warn", "1 cambio sin aplicar"],
  ] as const)("%s con %i pendientes", (state, pending, tone, label) => {
    const result = applyStateText(edge(state, pending));
    expect(result.tone).toBe(tone);
    expect(i18n.t(result.labelKey, { count: pending })).toBe(label);
  });
});
