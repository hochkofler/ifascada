import { useTranslation } from "react-i18next";
import type { DiagramDefinition, TagRef } from "./diagram-model";
import { STATE_STYLE } from "./state-style";
import { summarize, type TagReading } from "./tag-state";

/** Cuantas variables piden atencion, para no tener que recorrer el plano con la vista. */
export function DiagramSummaryBar({
  definition,
  read,
}: {
  definition: DiagramDefinition;
  read: (ref: TagRef) => TagReading;
}) {
  const { t } = useTranslation();
  const s = summarize(definition.elements, read);
  if (s.total === 0) return null;
  const quiet = s.nodata + s.nolimits;
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm" role="status">
      {s.alarm > 0 && <Loud state="alarm" text={t("diagrams.summary.alarm", { count: s.alarm })} />}
      {s.warn > 0 && <Loud state="warn" text={t("diagrams.summary.warn", { count: s.warn })} />}
      {s.alarm + s.warn + quiet === 0 && <span>{t("diagrams.summary.ok")}</span>}
      {s.nodata > 0 && (
        <span className="text-muted-foreground">
          {t("diagrams.summary.nodata", { count: s.nodata })}
        </span>
      )}
      {s.nolimits > 0 && (
        <span className="text-muted-foreground">
          {t("diagrams.summary.noLimits", { count: s.nolimits })}
        </span>
      )}
    </div>
  );
}

function Loud({ state, text }: { state: "alarm" | "warn"; text: string }) {
  const { color, on } = STATE_STYLE[state];
  return (
    <span className="rounded-md px-2 py-0.5 font-semibold" style={{ background: color, color: on }}>
      {text}
    </span>
  );
}
