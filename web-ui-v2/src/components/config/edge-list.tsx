import { useTranslation } from "react-i18next";
import type { EdgeSummary } from "@/lib/config-schemas";
import { cn } from "@/lib/utils";

/**
 * Reporta / apagado / nunca reportó. Los edges corren bajo solicitud: uno apagado es operación
 * normal y va en gris, con círculo hueco y texto.
 */
export function EdgeStatus({ edge }: { edge: EdgeSummary }) {
  const { t } = useTranslation();
  const key = edge.online
    ? "config.edge.online"
    : edge.last_seen_at === null
      ? "config.edge.never"
      : "config.edge.off";

  return (
    <span
      data-testid="edge-status"
      data-tone={edge.online ? "ok" : "neutral"}
      className={cn(
        "inline-flex items-center gap-1.5 text-xs",
        edge.online ? "text-success" : "text-muted-foreground"
      )}
    >
      <span aria-hidden="true">{edge.online ? "●" : "○"}</span>
      {t(key)}
    </span>
  );
}

export function EdgeList({
  edges,
  selected,
  onSelect,
}: {
  edges: readonly EdgeSummary[];
  selected: string | undefined;
  onSelect: (edge: string) => void;
}) {
  const { t } = useTranslation();

  return (
    <nav aria-label={t("config.edge.list")}>
      <ul className="flex flex-col gap-1">
        {edges.map((edge) => (
          <li key={edge.edge_code}>
            <button
              type="button"
              aria-current={edge.edge_code === selected ? "true" : undefined}
              onClick={() => onSelect(edge.edge_code)}
              className={cn(
                "flex w-full flex-col items-start gap-0.5 rounded-md border border-transparent px-3 py-2 text-left outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50",
                edge.edge_code === selected && "border-border bg-accent"
              )}
            >
              <span className="text-sm font-medium break-all">{edge.name}</span>
              <EdgeStatus edge={edge} />
              {edge.pending_changes > 0 && (
                <span className="text-xs text-warning">
                  {t("config.apply.pending", { count: edge.pending_changes })}
                </span>
              )}
            </button>
          </li>
        ))}
      </ul>
    </nav>
  );
}
