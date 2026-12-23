import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { HistoryChart } from "@/components/history/history-chart";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { fetchTagHistory } from "@/lib/api-client";
import { formatServerDateTime } from "@/lib/datetime";
import { readValueLabels } from "@/lib/value-labels";
import type { DiagramElement, TagRef } from "./diagram-model";
import { LimitsForm } from "./limits-form";
import { STATE_STYLE } from "./state-style";
import { formatReading, type TagReading } from "./tag-state";

const DAY_MS = 86_400_000;

/** Lo que se ve al tocar un elemento: cada variable con su estado, sus limites y su ultimo dia. */
export function ElementDetailSheet({
  site,
  element,
  read,
  onClose,
}: {
  site: string;
  element: DiagramElement;
  read: (ref: TagRef) => TagReading;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [index, setIndex] = useState(0);
  const readings = element.tags.map(read);
  const reading = readings[index] ?? readings[0];

  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent className="w-full overflow-y-auto p-6 sm:max-w-2xl">
        <SheetHeader className="p-0">
          <SheetTitle>{element.label || reading.ref.device}</SheetTitle>
          <SheetDescription>
            {reading.ref.edge} · {reading.ref.device}
          </SheetDescription>
        </SheetHeader>
        <div className="grid gap-2 sm:grid-cols-2" role="group">
          {readings.map((r, i) => (
            <button
              key={r.key}
              type="button"
              aria-pressed={r === reading}
              onClick={() => {
                setIndex(i);
              }}
              className="rounded-md border p-3 text-left hover:bg-accent aria-pressed:border-ring aria-pressed:bg-accent"
            >
              <span className="block truncate font-mono text-xs text-muted-foreground">
                {r.ref.label ?? r.ref.tag}
              </span>
              <span className="block text-xl font-semibold tabular-nums">
                {formatReading(r)} {r.text === null && r.number !== null && r.unit}
              </span>
              <span className="flex items-center gap-1.5 text-xs">
                <span
                  className="size-2 rounded-full"
                  style={{ background: STATE_STYLE[r.state].color }}
                />
                {t(`diagrams.state.${r.state}`)} {r.side && t(`diagrams.side.${r.side}`)}
              </span>
            </button>
          ))}
        </div>
        {reading.tag && (
          <p className="text-xs text-muted-foreground">
            {t("diagrams.detail.reading", { when: formatServerDateTime(reading.tag.ts) })}
          </p>
        )}
        <LastDay key={`chart-${reading.key}`} reading={reading} />
        <LimitsForm
          key={`limits-${reading.key}`}
          site={site}
          tagRef={reading.ref}
          limits={reading.limits}
          unit={reading.unit}
        />
      </SheetContent>
    </Sheet>
  );
}

function LastDay({ reading }: { reading: TagReading }) {
  const { t } = useTranslation();
  const { tag: tagCode, edge } = reading.ref;
  const history = useQuery({
    queryKey: ["diagram-history", edge, tagCode],
    queryFn: () =>
      fetchTagHistory(tagCode, 2000, 0, { from: new Date(Date.now() - DAY_MS).toISOString() }),
    refetchInterval: 60_000,
  });
  const labels = readValueLabels(reading.tag?.metadata_json);
  const columns = [{ tagCode, labels }];
  // El endpoint busca solo por codigo de tag, que puede repetirse en otro edge.
  const series = useMemo(
    () => [{ tagCode, rows: (history.data ?? []).filter((r) => r.edge_code === edge) }],
    [history.data, tagCode, edge]
  );
  return (
    <section className="space-y-2">
      <h3 className="text-sm font-semibold">{t("diagrams.detail.last24h")}</h3>
      <HistoryChart
        hint={t("diagrams.detail.chartHint")}
        columns={columns}
        series={series}
        loading={history.isPending}
        error={history.isError}
      />
    </section>
  );
}
