import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { notify } from "@/components/notifications";
import type { TagHistoryRange } from "@/lib/api-client";
import type { ValueLabels } from "@/lib/value-labels";
import type { HistoryRow } from "./history-columns";
import {
  exportHistory,
  exportHistoryCompare,
  exportOutcomeMessage,
  type CompareColumn,
} from "./export-history";

/**
 * Descarga el historico del tag elegido como `.xlsx`.
 *
 * Mismo gesto que "Imprimir seleccionados" -- un comando que el operador dispara desde la web
 * sobre lo que tiene tildado -- pero el resultado es un archivo en su maquina en vez de un
 * ticket en la impresora de planta. Sin filas tildadas exporta todo el rango.
 *
 * Con mas de un tag en `compareColumns` exporta la comparacion: los tags lado a lado, alineados
 * por instante de recoleccion (ver align-history.ts).
 */
export function ExportButton({
  tagCode,
  range,
  selectedRows,
  valueLabels = null,
  compareColumns = [],
  exportFn = exportHistory,
  compareFn = exportHistoryCompare,
}: {
  tagCode: string;
  range: TagHistoryRange;
  selectedRows: HistoryRow[];
  valueLabels?: ValueLabels | null;
  compareColumns?: CompareColumn[];
  exportFn?: typeof exportHistory;
  compareFn?: typeof exportHistoryCompare;
}) {
  const { t } = useTranslation();
  const [exporting, setExporting] = useState(false);

  async function handleExport() {
    setExporting(true);
    const labels = {
      tag: t("history.tag"),
      ts: t("history.timestamp"),
      value: t("history.value"),
      unit: t("history.unit"),
      quality: t("history.quality"),
      meaning: t("history.meaning"),
    };
    try {
      const outcome =
        compareColumns.length > 1
          ? await compareFn({ columns: compareColumns, range, labels })
          : await exportFn({ tagCode, range, selectedRows, labels, valueLabels });
      const { level, key } = exportOutcomeMessage(outcome);
      notify[level](key, { params: { count: outcome.rowCount } });
    } catch (error) {
      notify.apiError(error, "history.exportFailed", { source: `history.export.${tagCode}` });
    } finally {
      setExporting(false);
    }
  }

  return (
    <Button
      variant="outline"
      disabled={exporting || !tagCode}
      onClick={() => {
        void handleExport();
      }}
    >
      {exporting ? "…" : t("history.export")}
    </Button>
  );
}
