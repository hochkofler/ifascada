import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { DataTable } from "@/components/data-table/DataTable";
import {
  ColumnDisplayType,
  type ColumnDefinition,
  type ServerHandlers,
  type ServerState,
} from "@/components/data-table/types";
import { formatServerDateTime } from "@/lib/datetime";
import { parseValueWithUnit } from "@/lib/value-formatting";
import { describeValue } from "@/lib/value-labels";
import { alignHistories } from "./align-history";
import type { CompareColumn } from "./export-history";
import type { TagSeries } from "./use-compare-histories";

/** Una fila de la comparacion. Los valores van bajo `v:<tag_code>` para no chocar con `ts`. */
type CompareRow = { rowKey: string; ts: string } & Record<string, unknown>;

const valueKey = (tagCode: string) => `v:${tagCode}`;

const noop = () => {
  /* sin orden ni filtros por columna en esta tabla */
};

/**
 * Varios tags lado a lado, una fila por instante de recoleccion (ver align-history.ts).
 *
 * Es de solo lectura a proposito: la seleccion de filas existe para imprimir tickets, y un ticket
 * es de un solo tag de bascula -- mezclar tags en una seleccion no tiene un significado que la
 * impresora pueda respetar.
 */
export function HistoryCompareTable({
  columns,
  series,
  loading,
  error,
}: {
  columns: CompareColumn[];
  series: TagSeries[];
  loading: boolean;
  error: boolean;
}) {
  const { t } = useTranslation();
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(25);

  const rows: CompareRow[] = useMemo(
    () =>
      alignHistories(series).map((r) => {
        const row: CompareRow = { rowKey: r.rowKey, ts: r.ts };
        for (const [tag, value] of Object.entries(r.values)) row[valueKey(tag)] = value;
        return row;
      }),
    [series]
  );

  useEffect(() => {
    setPage(0);
  }, [series, pageSize]);

  const tableColumns: ColumnDefinition<CompareRow>[] = useMemo(
    () => [
      {
        accessorKey: "ts",
        header: t("history.timestamp"),
        type: ColumnDisplayType.String,
        cell: (value) => formatServerDateTime(String(value)),
      },
      ...columns.map((col): ColumnDefinition<CompareRow> => {
        const unit = rows
          .map((r) => parseValueWithUnit(r[valueKey(col.tagCode)])?.unit)
          .find((u) => u != null);
        return {
          accessorKey: valueKey(col.tagCode),
          header: unit ? `${col.tagCode} (${unit})` : col.tagCode,
          type: ColumnDisplayType.Number,
          cell: (value) => {
            const parsed = parseValueWithUnit(value);
            // Hueco: ese tag no leyo en este instante. Se ve, no se rellena.
            if (!parsed) return <span className="text-muted-foreground">—</span>;
            const meaning = describeValue(value, col.labels);
            return (
              <span className="font-mono tabular-nums">
                {String(parsed.number)}
                {meaning && <span className="text-muted-foreground"> · {meaning}</span>}
              </span>
            );
          },
        };
      }),
    ],
    [columns, rows, t]
  );

  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize));
  const clampedPage = Math.min(page, pageCount - 1);
  const serverState: ServerState = {
    page: clampedPage,
    pageSize,
    sorting: [],
    filters: [],
    globalFilter: "",
  };
  const serverHandlers: ServerHandlers = {
    onPageChange: setPage,
    onPageSizeChange: setPageSize,
    onSortingChange: noop,
    onFiltersChange: noop,
    onGlobalFilterChange: noop,
  };

  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">{t("history.compareHint")}</p>
      <DataTable
        data={rows.slice(clampedPage * pageSize, (clampedPage + 1) * pageSize)}
        columns={tableColumns}
        totalRows={rows.length}
        loading={loading}
        error={error}
        serverState={serverState}
        serverHandlers={serverHandlers}
        showSearch={false}
        defaultFilterable={false}
      />
    </div>
  );
}
