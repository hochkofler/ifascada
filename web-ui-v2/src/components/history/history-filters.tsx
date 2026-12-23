import { useTranslation } from "react-i18next";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import type { TagCurrent, TagHistoryRange } from "@/lib/api-client";
import type { ValueLabels } from "@/lib/value-labels";
import type { CompareColumn } from "./export-history";
import { CompareTagChips, CompareTagSelect, TagOptionGroups } from "./compare-tag-picker";
import { PrintSelectedButton } from "./print-selected-button";
import { ExportButton } from "./export-button";
import type { HistoryRow } from "./history-columns";
import { presetRange, RANGE_PRESETS, type HistoryTagGroup } from "./history-options";

/**
 * Barra de filtros y acciones del Historico: que tag se mira, sobre que rango, y que se hace con
 * lo que quedo tildado (imprimir o exportar). Vive fuera de la ruta para que `HistoryPage` se
 * quede solo con el estado y la tabla.
 */
export function HistoryFilters({
  tagGroups,
  selectedTag,
  onSelectTag,
  from,
  onFromChange,
  to,
  onToChange,
  minValue,
  onMinValueChange,
  range,
  selectedRows,
  selectedTagObj,
  site,
  compareTags,
  onAddCompareTag,
  onRemoveCompareTag,
  compareColumns,
  valueLabels,
}: {
  tagGroups: HistoryTagGroup[];
  selectedTag: string;
  onSelectTag: (value: string) => void;
  from: string;
  onFromChange: (value: string) => void;
  to: string;
  onToChange: (value: string) => void;
  /** Texto del input; vacio = sin filtro. */
  minValue: string;
  onMinValueChange: (value: string) => void;
  range: TagHistoryRange;
  selectedRows: HistoryRow[];
  selectedTagObj: TagCurrent | undefined;
  site: string;
  /** Tags agregados para comparar contra `selectedTag`; vacio = vista de un solo tag. */
  compareTags: string[];
  onAddCompareTag: (tag: string) => void;
  onRemoveCompareTag: (tag: string) => void;
  /** `selectedTag` + `compareTags`, con los significados de cada uno, para el export. */
  compareColumns: CompareColumn[];
  valueLabels: ValueLabels | null;
}) {
  const { t } = useTranslation();
  const comparing = compareTags.length > 0;
  const taken = new Set([selectedTag, ...compareTags]);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-4">
        <label className="flex min-w-0 flex-col gap-1 text-sm">
          <span>{t("history.tag")}</span>
          <select
            className="h-9 max-w-full rounded-md border border-input bg-transparent px-3 text-sm"
            value={selectedTag}
            onChange={(e) => {
              onSelectTag(e.target.value);
            }}
          >
            <TagOptionGroups tagGroups={tagGroups} />
          </select>
        </label>
        <CompareTagSelect
          tagGroups={tagGroups}
          taken={taken}
          disabled={!selectedTag}
          onAdd={onAddCompareTag}
        />
        <label className="flex flex-col gap-1 text-sm">
          <span>{t("history.from")}</span>
          <Input
            type="datetime-local"
            className="w-52"
            value={from}
            onChange={(e) => {
              onFromChange(e.target.value);
            }}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span>{t("history.to")}</span>
          <Input
            type="datetime-local"
            className="w-52"
            value={to}
            onChange={(e) => {
              onToChange(e.target.value);
            }}
          />
        </label>
        {!comparing && (
          <label className="flex flex-col gap-1 text-sm">
            <span>{t("history.valueFilter")}</span>
            <Input
              type="number"
              className="w-28"
              placeholder={t("history.valueFilterNone")}
              value={minValue}
              onChange={(e) => {
                onMinValueChange(e.target.value);
              }}
            />
          </label>
        )}
      </div>
      {comparing && (
        <CompareTagChips tags={[selectedTag, ...compareTags]} onRemove={onRemoveCompareTag} />
      )}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm text-muted-foreground">{t("history.presets.label")}</span>
        {RANGE_PRESETS.map((preset) => (
          <Button
            key={preset}
            variant="outline"
            size="sm"
            onClick={() => {
              const next = presetRange(preset);
              onFromChange(next.from);
              onToChange(next.to);
            }}
          >
            {t(`history.presets.${preset}`)}
          </Button>
        ))}
        {(from || to) && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              onFromChange("");
              onToChange("");
            }}
          >
            {t("history.presets.clear")}
          </Button>
        )}
      </div>
      <HistoryActions
        comparing={comparing}
        selectedTag={selectedTag}
        range={range}
        selectedRows={selectedRows}
        selectedTagObj={selectedTagObj}
        site={site}
        compareColumns={compareColumns}
        valueLabels={valueLabels}
      />
    </div>
  );
}

/**
 * Lo que se hace con lo que se esta mirando. Comparando tags no hay impresion: un ticket es de un
 * solo tag de bascula, y se explica en vez de dejar un boton que no puede hacer nada sensato.
 */
function HistoryActions({
  comparing,
  selectedTag,
  range,
  selectedRows,
  selectedTagObj,
  site,
  compareColumns,
  valueLabels,
}: {
  comparing: boolean;
  selectedTag: string;
  range: TagHistoryRange;
  selectedRows: HistoryRow[];
  selectedTagObj: TagCurrent | undefined;
  site: string;
  compareColumns: CompareColumn[];
  valueLabels: ValueLabels | null;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap items-center gap-4">
      {comparing ? (
        <span className="text-sm text-muted-foreground">{t("history.compareNoPrint")}</span>
      ) : (
        <>
          <span className="text-sm text-muted-foreground">
            {t("history.selectedCount")}: {selectedRows.length}
          </span>
          <PrintSelectedButton selectedRows={selectedRows} tag={selectedTagObj} fallbackSite={site} />
        </>
      )}
      <ExportButton
        tagCode={selectedTag}
        range={range}
        selectedRows={comparing ? [] : selectedRows}
        valueLabels={valueLabels}
        compareColumns={compareColumns}
      />
    </div>
  );
}
