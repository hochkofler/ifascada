import type { TFunction } from "i18next";

/**
 * Etiquetas legibles para los literales que manda el backend (calidad OPC, estados de edge /
 * dispositivo / conexion, motivos de calidad mala).
 *
 * Antes se mostraban crudos y en ingles ("Good", "connected", "failed") en una app que por lo
 * demas esta en espanol, y el motivo de una calidad mala (`CommunicationFailure`) no se mostraba
 * en ningun lado. Un literal que no esta en la tabla se devuelve tal cual: si el backend agrega
 * uno nuevo, mejor verlo crudo que esconderlo.
 */
const QUALITY_KEYS: Record<string, string> = {
  good: "status.quality.good",
  bad: "status.quality.bad",
  uncertain: "status.quality.uncertain",
  error: "status.quality.error",
};

const STATE_KEYS: Record<string, string> = {
  connected: "status.state.connected",
  stale: "status.state.stale",
  disconnected: "status.state.disconnected",
  failed: "status.state.failed",
  connecting: "status.state.connecting",
  // edge_current_state.status puede traer "online" u "ok" segun la ruta de ingesta que lo
  // escribio (ver lib/connectivity.ts): para el operador significan lo mismo.
  online: "status.state.online",
  ok: "status.state.online",
  degraded: "status.state.degraded",
  offline: "status.state.offline",
  unknown: "status.state.unknown",
};

const REASON_KEYS: Record<string, string> = {
  communicationfailure: "status.reason.communicationFailure",
  configurationerror: "status.reason.configurationError",
  devicefailure: "status.reason.deviceFailure",
  invalid: "status.reason.invalid",
};

function lookup(t: TFunction, table: Record<string, string>, raw: string): string {
  const key = table[raw.trim().toLowerCase()];
  return key ? t(key) : raw;
}

export function qualityLabel(t: TFunction, status: string | null | undefined): string {
  if (!status) return t("status.quality.unknown");
  return lookup(t, QUALITY_KEYS, status);
}

export function deviceStateLabel(t: TFunction, state: string | null | undefined): string {
  if (!state) return t("status.state.unknown");
  return lookup(t, STATE_KEYS, state);
}

export function reasonLabel(t: TFunction, reason: string | null | undefined): string {
  if (!reason) return "";
  return lookup(t, REASON_KEYS, reason);
}
