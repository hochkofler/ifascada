import { useTranslation } from "react-i18next";
import { StatusBadge, type StatusTone } from "@/components/status-badge";
import type { EdgeSummary } from "@/lib/config-schemas";
import { applyStateText } from "./config-status";

const TONE: Record<ReturnType<typeof applyStateText>["tone"], StatusTone> = {
  ok: "ok",
  info: "neutral",
  warn: "warn",
  error: "bad",
};

/** Estado de la configuración del edge: al día, pendiente, aplicando, esperando o no aplicada. */
export function ApplyStateBadge({ edge }: { edge: EdgeSummary }) {
  const { t } = useTranslation();
  const { labelKey, tone } = applyStateText(edge);

  return (
    <span data-testid="apply-state">
      {/* Los textos de espera son largos: se parten en vez de desbordar. */}
      <StatusBadge tone={TONE[tone]} className="shrink text-left whitespace-normal">
        {t(labelKey, { count: edge.pending_changes })}
      </StatusBadge>
    </span>
  );
}
