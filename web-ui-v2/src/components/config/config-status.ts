import type { ConnectionNode, EdgeSummary, TagNode } from "@/lib/config-schemas";

/** `off` es gris: apagado, desactivado o sin datos no son una falla. */
export type NodeStatus = {
  lamp: "good" | "warn" | "bad" | "off";
  labelKey: string;
  detail?: string;
};

/**
 * Lo que manda sobre el estado real, en este orden: desactivado → sin aplicar → sin datos del
 * edge. Con el edge apagado, el último estado guardado no se muestra como vigente (misma regla
 * que `connection-rows.ts`).
 */
function overriding(
  node: { enabled: boolean; in_published: boolean },
  edgeOnline: boolean,
  disabledKey: string
): NodeStatus | null {
  if (!node.enabled) return { lamp: "off", labelKey: disabledKey };
  if (!node.in_published) return { lamp: "warn", labelKey: "config.status.notApplied" };
  if (!edgeOnline) return { lamp: "off", labelKey: "config.status.noEdgeData" };
  return null;
}

export function connectionStatus(c: ConnectionNode, edgeOnline: boolean): NodeStatus {
  const forced = overriding(c, edgeOnline, "config.status.connectionDisabled");
  if (forced) return forced;
  // Sin fila en `connection_current_state` el edge todavía no dijo nada de esta conexión.
  if (c.state === null) return { lamp: "off", labelKey: "config.status.noEdgeData" };

  const state = c.state.toLowerCase();
  const severity = c.severity?.toLowerCase();
  if (state === "failed" || severity === "error" || severity === "critical") {
    return c.reason
      ? { lamp: "bad", labelKey: "config.status.failed", detail: c.reason }
      : { lamp: "bad", labelKey: "config.status.failedNoDetail" };
  }
  if (state === "connected") {
    const warned = severity === "warn" || severity === "warning";
    return { lamp: warned ? "warn" : "good", labelKey: "config.status.connected" };
  }
  if (state === "connecting") return { lamp: "warn", labelKey: "config.status.connecting" };
  if (state === "disconnected") return { lamp: "warn", labelKey: "config.status.disconnected" };
  return { lamp: "warn", labelKey: "config.status.unknown", detail: c.state };
}

const QUALITY_LAMP: Record<string, NodeStatus["lamp"]> = {
  good: "good",
  uncertain: "warn",
  bad: "bad",
  error: "bad",
};

/** Un tag con lectura se describe por su calidad (`status.quality.*`). */
export function tagStatus(t: TagNode, edgeOnline: boolean): NodeStatus {
  const forced = overriding(t, edgeOnline, "config.status.tagDisabled");
  if (forced) return forced;
  if (t.ts === null) return { lamp: "off", labelKey: "config.status.noData" };

  const quality = t.quality?.toLowerCase() ?? "";
  const lamp = QUALITY_LAMP[quality];
  return lamp
    ? { lamp, labelKey: `status.quality.${quality}` }
    : { lamp: "warn", labelKey: "status.quality.unknown" };
}

export function applyStateText(e: EdgeSummary): {
  labelKey: string;
  tone: "ok" | "info" | "warn" | "error";
} {
  switch (e.apply_state) {
    case "not_applied":
      return { labelKey: "config.apply.notApplied", tone: "error" };
    case "waiting_restart":
      return { labelKey: "config.apply.waitingRestart", tone: "warn" };
    case "waiting_edge":
      return { labelKey: "config.apply.waitingEdge", tone: "info" };
    case "applying":
      return { labelKey: "config.apply.applying", tone: "info" };
    case "applied":
    case "unmanaged":
      // `count` lo pasa quien traduce: la clave tiene singular y plural.
      if (e.pending_changes > 0) return { labelKey: "config.apply.pending", tone: "warn" };
      return e.apply_state === "applied"
        ? { labelKey: "config.apply.applied", tone: "ok" }
        : { labelKey: "config.apply.unmanaged", tone: "info" };
  }
}
