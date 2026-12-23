import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { fetchTagHistory, fetchTagsCurrent } from "@/lib/api-client";
import { useOperationalContextStore } from "@/store/context-store";
import { useAutoSelectFirst } from "@/lib/use-auto-select-first";
import { numericValue } from "@/lib/value-formatting";
import {
  getHistoryColumns,
  toHistoryRows,
  type HistoryRow,
} from "@/components/history/history-columns";
import { useHistorySelection } from "@/components/history/use-history-selection";
import { DataTable } from "@/components/data-table/DataTable";
import {
  ColumnDisplayType,
  type ColumnDefinition,
  type ServerState,
  type ServerHandlers,
} from "@/components/data-table/types";
import { ContextBar } from "@/components/context-bar";
import { HistoryFilters } from "@/components/history/history-filters";
import { groupHistoryTags } from "@/components/history/history-options";
import { HistoryViews } from "@/components/history/history-views";
import { useCompareTags } from "@/components/history/use-compare-tags";

// Upper bound on how much history is pulled per tag selection -- matches web-ui's History page
// (see web-ui/app/history/page.tsx). Acota lo que la tabla trae para mirar en pantalla; la
// exportacion no pasa por aca, recorre el rango completo por su cuenta (ver export-history.ts).
const HISTORY_FETCH_LIMIT = 2000;

/** `datetime-local` entrega hora local sin zona (`2026-09-01T08:30`); central espera ISO con
 *  zona, asi que la conversion la hace el navegador con la zona de la maquina del operador. */
function toIso(localValue: string): string | undefined {
  return localValue ? new Date(localValue).toISOString() : undefined;
}

const noop = () => {
  /* ver serverHandlers */
};

export const Route = createFileRoute("/history")({
  component: HistoryPage,
  staticData: { breadcrumb: "Histórico" },
});

function HistoryPage() {
  const { t } = useTranslation();
  const { site, line, area, cell, edge } = useOperationalContextStore();
  const [selectedTag, setSelectedTag] = useState("");
  // Vacio = sin filtro. Antes arrancaba en 0 con un ">" estricto: escondia todos los ceros
  // (alarmas apagadas, una balanza vacia) y hubiera escondido una temperatura bajo cero.
  const [minValue, setMinValue] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(25);

  const filter = {
    site,
    line: line || undefined,
    area: area || undefined,
    cell: cell || undefined,
    edge: edge || undefined,
  };
  const tags = useQuery({
    queryKey: ["history-tags", filter],
    queryFn: () => fetchTagsCurrent(500, filter),
  });
  const tagGroups = useMemo(() => groupHistoryTags(tags.data ?? []), [tags.data]);
  // Mismo orden que el selector: lo que se autoselecciona es una medicion con datos recientes.
  const tagCodes = useMemo(() => tagGroups.flatMap((g) => g.codes), [tagGroups]);
  useAutoSelectFirst(tagCodes, selectedTag, setSelectedTag);
  const compare = useCompareTags(selectedTag, tagCodes, tags.data);
  const { valueLabels } = compare;

  const range = useMemo(() => ({ from: toIso(from), to: toIso(to) }), [from, to]);

  const history = useQuery({
    queryKey: ["history-events", selectedTag, HISTORY_FETCH_LIMIT, range.from, range.to],
    queryFn: () => fetchTagHistory(selectedTag, HISTORY_FETCH_LIMIT, 0, range),
    enabled: Boolean(selectedTag),
  });

  // rowKey is derived per-row from an ordinal among rows sharing the same `ts` (see
  // toHistoryRows's doc comment) -- stable as `minValue` changes (the Value>x filter only slices
  // this already-built array) AND stable across a background refetch that returns new samples
  // (react-query's default staleTime: 0 / refetchOnWindowFocus: true, set in main.tsx, means
  // this can happen at any time). Only a different tag selection (a different underlying fetch)
  // meaningfully changes existing rowKeys, since it's for wholly different rows.
  const allRows = useMemo(() => toHistoryRows(history.data ?? []), [history.data]);
  const filteredRows = useMemo(() => {
    const threshold = Number.parseFloat(minValue);
    if (Number.isNaN(threshold)) return allRows;
    return allRows.filter((r) => {
      const n = numericValue(r.value);
      return n !== null && n > threshold;
    });
  }, [allRows, minValue]);

  const pageCount = Math.max(1, Math.ceil(filteredRows.length / pageSize));
  const clampedPage = Math.min(page, pageCount - 1);
  const currentPageRows = useMemo(
    () => filteredRows.slice(clampedPage * pageSize, (clampedPage + 1) * pageSize),
    [filteredRows, clampedPage, pageSize]
  );

  const { selected, lastClickedKey, handleSelectClick } = useHistorySelection(
    selectedTag,
    filteredRows
  );
  useEffect(() => {
    setPage(0);
  }, [selectedTag, minValue, pageSize, range.from, range.to]);

  // Prepended to historyColumns. Deliberately NOT the vendored DataTable's native
  // `selectable`/`onSelectionChange` checkbox column -- see selection.ts for why (its
  // TanStack-default row id is only unique within one page, and its Radix Checkbox swallows
  // `shiftKey`). This is a plain column with a native <input type="checkbox">, giving direct
  // access to the click event and full control over the stable-keyed selection state.
  const columns: ColumnDefinition<HistoryRow>[] = useMemo(
    () => [
      {
        accessorKey: "rowKey",
        header: "",
        type: ColumnDisplayType.String,
        width: 32,
        cell: (_value, row) => (
          <input
            type="checkbox"
            checked={selected.has(row.rowKey)}
            onChange={() => {
              /* selection logic runs in onClick, which fires first and carries shiftKey */
            }}
            onClick={(e) => {
              e.stopPropagation();
              handleSelectClick(row, e.shiftKey);
            }}
            aria-label={t("history.selectedCount")}
          />
        ),
      },
      ...getHistoryColumns(t, valueLabels),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selected, lastClickedKey, filteredRows, t, valueLabels]
  );

  const serverState: ServerState = {
    page: clampedPage,
    pageSize,
    sorting: [],
    filters: [],
    globalFilter: "",
  };
  const serverHandlers: ServerHandlers = {
    onPageChange: setPage,
    onPageSizeChange: (size) => {
      setPageSize(size);
    },
    // Sin columnas ordenables, sin filtro por columna (defaultFilterable=false; solo aplica
    // "Valor >") y sin busqueda global (showSearch=false): nada que cablear.
    onSortingChange: noop,
    onFiltersChange: noop,
    onGlobalFilterChange: noop,
  };

  const selectedRows = useMemo(() => Array.from(selected.values()), [selected]);
  const selectedTagObj = useMemo(
    () => (tags.data ?? []).find((tg) => tg.tag_code === selectedTag),
    [tags.data, selectedTag]
  );

  return (
    <div className="p-4 space-y-4">
      <ContextBar />
      <h1 className="text-lg font-semibold">{t("history.title")}</h1>
      <HistoryFilters
        tagGroups={tagGroups}
        selectedTag={selectedTag}
        onSelectTag={setSelectedTag}
        from={from}
        onFromChange={setFrom}
        to={to}
        onToChange={setTo}
        minValue={minValue}
        onMinValueChange={setMinValue}
        range={range}
        selectedRows={selectedRows}
        selectedTagObj={selectedTagObj}
        site={site}
        compareTags={compare.compareTags}
        onAddCompareTag={compare.addCompareTag}
        onRemoveCompareTag={compare.removeCompareTag}
        compareColumns={compare.compareColumns}
        valueLabels={valueLabels}
      />
      <HistoryViews
        selectedTag={selectedTag}
        valueLabels={valueLabels}
        singleRows={filteredRows}
        singleLoading={history.isLoading && Boolean(selectedTag)}
        singleError={history.isError}
        comparing={compare.comparing}
        compareColumns={compare.compareColumns}
        range={range}
        fetchLimit={HISTORY_FETCH_LIMIT}
        singleTable={
          <DataTable
            data={currentPageRows}
            columns={columns}
            totalRows={filteredRows.length}
            loading={history.isLoading && Boolean(selectedTag)}
            error={history.isError}
            serverState={serverState}
            serverHandlers={serverHandlers}
            showSearch={false}
            defaultFilterable={false}
          />
        }
      />
    </div>
  );
}
