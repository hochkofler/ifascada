import type { TFunction } from "i18next";
import { ConnectivityDot } from "@/components/live/connectivity-dot";
import { formatServerDateTime } from "@/lib/datetime";
import { formatAge } from "@/lib/activity";
import { deviceStateLabel } from "@/lib/status-labels";
import { ColumnDisplayType, type ColumnDefinition } from "@/components/data-table/types";
import type { ConnectionRow } from "./connection-rows";

const SEVERITY_KEYS: Record<string, string> = {
  info: "connections.severity.info",
  warn: "connections.severity.warn",
  warning: "connections.severity.warn",
  error: "connections.severity.error",
  critical: "connections.severity.critical",
};

function severityLabel(t: TFunction, severity: string): string {
  const key = SEVERITY_KEYS[severity.toLowerCase()];
  return key ? t(key) : severity;
}

/** Estado mostrado: si el edge no reporta, el ultimo estado que mando no se puede creer. */
function stateText(t: TFunction, row: ConnectionRow): string {
  return row.edgeDown ? t("connections.edgeDown") : deviceStateLabel(t, row.state);
}

export function getConnectionColumns(
  t: TFunction,
  nowMs: number = Date.now()
): ColumnDefinition<ConnectionRow>[] {
  return [
    {
      accessorKey: "lamp",
      header: "",
      type: ColumnDisplayType.String,
      width: 44,
      filterable: false,
      sortable: false,
      cell: (_value, row) => (
        <ConnectivityDot
          state={row.lamp}
          title={t("connections.stateTooltip", { state: stateText(t, row) })}
        />
      ),
    },
    {
      accessorKey: "connectionId",
      header: t("connections.columns.connection"),
      type: ColumnDisplayType.String,
      sortable: true,
      cell: (_value, row) => (
        <span className="font-mono text-xs font-medium">{row.connectionId}</span>
      ),
    },
    {
      accessorKey: "edge",
      header: t("live.edge"),
      type: ColumnDisplayType.String,
      width: 160,
      sortable: true,
      cell: (_value, row) => <span className="font-mono text-xs">{row.edge}</span>,
    },
    {
      accessorKey: "state",
      header: t("connections.columns.state"),
      type: ColumnDisplayType.String,
      width: 160,
      sortable: true,
      cell: (_value, row) => (
        <span className={row.edgeDown ? "text-xs italic text-muted-foreground" : "text-xs"}>
          {stateText(t, row)}
        </span>
      ),
    },
    {
      accessorKey: "severity",
      header: t("connections.columns.severity"),
      type: ColumnDisplayType.String,
      width: 110,
      sortable: true,
      cell: (_value, row) => <span className="text-xs">{severityLabel(t, row.severity)}</span>,
    },
    {
      // La columna que justifica la pantalla: cuando una conexion falla, aca esta el motivo.
      accessorKey: "message",
      header: t("connections.columns.message"),
      type: ColumnDisplayType.String,
      cell: (_value, row) => (
        <span className="text-xs text-muted-foreground">{row.message || "-"}</span>
      ),
    },
    {
      accessorKey: "lastChange",
      header: t("connections.columns.lastChange"),
      type: ColumnDisplayType.String,
      width: 200,
      sortable: true,
      cell: (_value, row) => (
        <span className="flex flex-col font-mono text-xs leading-tight text-muted-foreground">
          <span>{row.lastChange ? formatServerDateTime(row.lastChange) : "-"}</span>
          {row.lastChange && <span>{formatAge(t, row.lastChange, nowMs)}</span>}
        </span>
      ),
    },
  ];
}
