import { useQueries } from "@tanstack/react-query";
import { useMemo } from "react";
import { fetchTagHistory, type TagHistory, type TagHistoryRange } from "@/lib/api-client";
import type { CompareColumn } from "./export-history";

export interface TagSeries {
  tagCode: string;
  rows: TagHistory[];
}

/**
 * Historico de varios tags a la vez, para la tabla de comparacion y el grafico.
 *
 * Mismo `queryKey` que la consulta de un solo tag de la ruta: el tag principal no se pide dos
 * veces, y pasar de "Tabla" a "Grafico" no vuelve a llamar al central.
 */
export function useCompareHistories(
  columns: readonly CompareColumn[],
  range: TagHistoryRange,
  fetchLimit: number
) {
  const queries = useQueries({
    queries: columns.map((col) => ({
      queryKey: ["history-events", col.tagCode, fetchLimit, range.from, range.to],
      queryFn: () => fetchTagHistory(col.tagCode, fetchLimit, 0, range),
    })),
  });

  // `queries` es un array nuevo en cada render; `stamp` cambia solo cuando llegan datos.
  const stamp = queries.map((q) => q.dataUpdatedAt).join(",");
  const series: TagSeries[] = useMemo(
    () => columns.map((col, i) => ({ tagCode: col.tagCode, rows: queries[i]?.data ?? [] })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [columns, stamp]
  );

  return {
    series,
    loading: queries.some((q) => q.isLoading),
    error: queries.some((q) => q.isError),
  };
}
