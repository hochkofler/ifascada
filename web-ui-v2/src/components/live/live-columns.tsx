import type { TFunction } from "i18next";
import { ConnectivityDot } from "@/components/live/connectivity-dot";
import { formatServerDateTime } from "@/lib/datetime";
import { formatAge } from "@/lib/activity";
import { deviceStateLabel, qualityLabel, reasonLabel } from "@/lib/status-labels";
import { cn } from "@/lib/utils";
import { ColumnDisplayType, type ColumnDefinition } from "@/components/data-table/types";
import type { LiveRow } from "./live-rows";

/** Estado o calidad de la fila, ya traducido. */
function qualityText(t: TFunction, row: LiveRow): string {
  if (row.kind !== "tag") return deviceStateLabel(t, row.quality);
  const quality = qualityLabel(t, row.quality);
  const reason = reasonLabel(t, row.qualityReason);
  return reason ? `${quality} · ${reason}` : quality;
}

function DetailCell({ t, row }: { t: TFunction; row: LiveRow }) {
  if (row.kind === "edge") {
    return <span className="text-xs text-muted-foreground">{t("live.noDevicesForEdge")}</span>;
  }
  if (row.kind === "device" && row.counts) {
    return (
      <span className="text-xs text-muted-foreground">
        {t("live.tagCounts", { ...row.counts })}
      </span>
    );
  }
  // Calidad mala: el numero no sirve, asi que no se muestra. "—" mas el motivo, y NUNCA con los
  // colores de alarma -- la calidad es informacion; una alarma es otra cosa.
  if (row.valueState === "bad") {
    return (
      <span className="text-xs text-muted-foreground">
        — {reasonLabel(t, row.qualityReason) || t("live.valueUnavailable")}
      </span>
    );
  }
  return (
    <span
      title={row.valueState === "stale" ? t("live.lastKnownValue") : undefined}
      className={cn(
        "text-xs",
        row.kind === "tag" ? "font-mono tabular-nums" : "text-muted-foreground",
        // Ultimo valor conocido de algo que ya no reporta: atenuado, para que no se lea como
        // vigente. La edad en la columna de fecha dice cuanto tiene.
        row.valueState === "stale" && "italic text-muted-foreground opacity-70"
      )}
    >
      {row.detail}
    </span>
  );
}

/**
 * Columnas de la grilla en vivo. Device y tag comparten columnas pero muestran cosas distintas,
 * asi que cada celda ramifica por `row.kind`. El texto crudo viene en la fila (ver live-rows.ts);
 * aca se traduce y se decide como se ve.
 *
 * `nowMs` llega desde la pagina, que vuelve a armar las columnas en cada poll: asi la edad
 * relativa ("hace 14 min") avanza sola sin un timer propio.
 */
export function getLiveColumns(
  t: TFunction,
  nowMs: number = Date.now()
): ColumnDefinition<LiveRow>[] {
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
          title={t("live.deviceStateTooltip", { state: qualityText(t, row) })}
        />
      ),
    },
    {
      accessorKey: "code",
      header: t("live.columns.code"),
      type: ColumnDisplayType.String,
      sortable: true,
      cell: (_value, row) => (
        <span
          className={
            row.kind === "device"
              ? "font-mono text-xs font-medium"
              : "font-mono text-xs text-muted-foreground"
          }
        >
          {row.code}
        </span>
      ),
    },
    {
      accessorKey: "edge",
      header: t("live.edge"),
      type: ColumnDisplayType.String,
      width: 140,
      sortable: true,
      cell: (_value, row) => <span className="font-mono text-xs">{row.edge}</span>,
    },
    {
      accessorKey: "detail",
      header: t("live.columns.detail"),
      type: ColumnDisplayType.String,
      cell: (_value, row) => <DetailCell t={t} row={row} />,
    },
    {
      accessorKey: "quality",
      header: t("live.columns.quality"),
      type: ColumnDisplayType.String,
      width: 160,
      sortable: true,
      cell: (_value, row) => <span className="text-xs">{qualityText(t, row)}</span>,
    },
    {
      accessorKey: "lastSeen",
      header: t("live.lastSeen"),
      type: ColumnDisplayType.String,
      width: 200,
      sortable: true,
      // "-" solo cuando de verdad no hay fecha; nunca una celda vacia (ver live-rows.ts).
      cell: (_value, row) => (
        <span className="flex flex-col font-mono text-xs leading-tight text-muted-foreground">
          <span>{row.lastSeen ? formatServerDateTime(row.lastSeen) : "-"}</span>
          {row.lastSeen && (
            <span className={cn(row.valueState !== "live" && "text-foreground")}>
              {formatAge(t, row.lastSeen, nowMs)}
            </span>
          )}
        </span>
      ),
    },
  ];
}
