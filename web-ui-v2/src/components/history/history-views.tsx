import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import type { TagHistory, TagHistoryRange } from "@/lib/api-client";
import type { ValueLabels } from "@/lib/value-labels";
import type { CompareColumn } from "./export-history";
import { HistoryChart } from "./history-chart";
import { HistoryCompareTable } from "./history-compare-table";
import { useCompareHistories } from "./use-compare-histories";

export type HistoryView = "table" | "chart";

/**
 * Lo que se ve debajo de los filtros: la tabla o el grafico, de un tag o de varios comparados.
 *
 * El grafico muestra exactamente los datos de la tabla -- mismo tag, rango, tags comparados y,
 * con un solo tag, el filtro "Valor >" --: cambiar de vista nunca cambia que datos se miran.
 */
export function HistoryViews({
  selectedTag,
  valueLabels,
  singleRows,
  singleLoading,
  singleError,
  singleTable,
  comparing,
  compareColumns,
  range,
  fetchLimit,
}: {
  selectedTag: string;
  valueLabels: ValueLabels | null;
  /** Filas del tag elegido ya filtradas por "Valor >", como las muestra la tabla. */
  singleRows: TagHistory[];
  singleLoading: boolean;
  singleError: boolean;
  /** La tabla de un solo tag, armada por la ruta (lleva la seleccion para imprimir). */
  singleTable: React.ReactNode;
  comparing: boolean;
  compareColumns: CompareColumn[];
  range: TagHistoryRange;
  fetchLimit: number;
}) {
  const { t } = useTranslation();
  const [view, setView] = useState<HistoryView>("table");
  const compare = useCompareHistories(compareColumns, range, fetchLimit);

  const singleColumns = useMemo(
    () => [{ tagCode: selectedTag, labels: valueLabels }],
    [selectedTag, valueLabels]
  );
  const singleSeries = useMemo(
    () => [{ tagCode: selectedTag, rows: singleRows }],
    [selectedTag, singleRows]
  );

  let body: React.ReactNode;
  if (view === "chart") {
    body = comparing ? (
      <HistoryChart columns={compareColumns} {...compare} />
    ) : (
      <HistoryChart
        columns={singleColumns}
        series={singleSeries}
        loading={singleLoading}
        error={singleError}
      />
    );
  } else {
    body = comparing ? <HistoryCompareTable columns={compareColumns} {...compare} /> : singleTable;
  }

  return (
    <div className="space-y-3">
      <div className="inline-flex rounded-md border border-input p-0.5" role="group">
        {(["table", "chart"] as const).map((v) => (
          <Button
            key={v}
            size="sm"
            variant={view === v ? "secondary" : "ghost"}
            aria-pressed={view === v}
            onClick={() => {
              setView(v);
            }}
          >
            {t(`history.view.${v}`)}
          </Button>
        ))}
      </div>
      {body}
    </div>
  );
}
