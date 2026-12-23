import { describe, it, expect } from "vitest";
import i18n from "./i18n";
import { deviceStateLabel, qualityLabel, reasonLabel } from "./status-labels";

const t = i18n.t.bind(i18n);

describe("qualityLabel", () => {
  it("traduce las calidades OPC que manda el backend, sin importar mayusculas", () => {
    expect(qualityLabel(t, "Good")).toBe("Buena");
    expect(qualityLabel(t, "bad")).toBe("Mala");
    expect(qualityLabel(t, "Uncertain")).toBe("Incierta");
  });
  it("sin calidad dice desconocida en vez de dejar la celda vacia", () => {
    expect(qualityLabel(t, null)).toBe("Desconocida");
    expect(qualityLabel(t, "")).toBe("Desconocida");
  });
  it("un literal nuevo del backend se muestra tal cual: mejor crudo que escondido", () => {
    expect(qualityLabel(t, "Substituted")).toBe("Substituted");
  });
});

describe("deviceStateLabel", () => {
  it("traduce los estados de dispositivo y de conexion", () => {
    expect(deviceStateLabel(t, "connected")).toBe("Conectado");
    expect(deviceStateLabel(t, "stale")).toBe("Desactualizado");
    expect(deviceStateLabel(t, "disconnected")).toBe("Desconectado");
    expect(deviceStateLabel(t, "failed")).toBe("Fallida");
  });
  it("traduce los estados del edge", () => {
    expect(deviceStateLabel(t, "online")).toBe("En línea");
    expect(deviceStateLabel(t, "ok")).toBe("En línea");
    expect(deviceStateLabel(t, "degraded")).toBe("Degradado");
  });
  it("un estado desconocido se muestra tal cual", () => {
    expect(deviceStateLabel(t, "rebooting")).toBe("rebooting");
  });
});

describe("reasonLabel", () => {
  it("traduce el motivo de calidad mala que hoy queda escondido", () => {
    expect(reasonLabel(t, "CommunicationFailure")).toBe("Sin comunicación");
  });
  it("sin motivo devuelve vacio", () => {
    expect(reasonLabel(t, null)).toBe("");
  });
  it("un motivo desconocido se muestra tal cual", () => {
    expect(reasonLabel(t, "DeviceBusy")).toBe("DeviceBusy");
  });
});
