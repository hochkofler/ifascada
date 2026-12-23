import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { notify } from "@/components/notifications";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LIMIT_FIELDS, saveTagLimits, type LimitField, type TagLimits } from "@/lib/diagrams-api";
import type { TagRef } from "./diagram-model";

type Draft = Record<LimitField, string>;

/** Vacio es "sin limite", que no es lo mismo que cero. Acepta coma decimal. */
export function parseLimits(
  draft: Draft
): { values: Record<LimitField, number | null> } | { error: "number" | "order" } {
  const values = {} as Record<LimitField, number | null>;
  for (const field of LIMIT_FIELDS) {
    const raw = draft[field].trim().replace(",", ".");
    const n = raw === "" ? null : Number(raw);
    if (n !== null && !Number.isFinite(n)) return { error: "number" };
    values[field] = n;
  }
  const set = LIMIT_FIELDS.map((f) => values[f]).filter((v) => v !== null);
  if (set.some((v, i) => i > 0 && v <= set[i - 1])) return { error: "order" };
  return { values };
}

/** Limites de un sensor. Montar con `key` por sensor: el borrador nace de `limits`. */
export function LimitsForm({
  site,
  tagRef,
  limits,
  unit,
}: {
  site: string;
  tagRef: TagRef;
  limits: TagLimits | undefined;
  unit: string | null;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<Draft>(
    () =>
      Object.fromEntries(
        LIMIT_FIELDS.map((f) => [f, limits?.[f] == null ? "" : String(limits[f])])
      ) as Draft
  );
  const [error, setError] = useState<"number" | "order" | null>(null);

  const save = useMutation({
    mutationKey: ["save-tag-limits"],
    mutationFn: saveTagLimits,
    onSuccess: () => {
      notify.success("diagrams.detail.limitsSaved");
      return queryClient.invalidateQueries({ queryKey: ["tag-limits", site] });
    },
    onError: (e) => {
      notify.apiError(e, "diagrams.detail.limitsFailed");
    },
  });

  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        const parsed = parseLimits(draft);
        if ("error" in parsed) {
          setError(parsed.error);
          return;
        }
        setError(null);
        save.mutate({
          site_code: site,
          edge_code: tagRef.edge,
          device_code: tagRef.device,
          tag_code: tagRef.tag,
          ...parsed.values,
        });
      }}
    >
      <div>
        <h3 className="text-sm font-semibold">
          {t("diagrams.detail.limits")} {unit && `(${unit})`}
        </h3>
        <p className="text-xs text-muted-foreground">{t("diagrams.detail.limitsHint")}</p>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {LIMIT_FIELDS.map((field) => (
          <label key={field} className="space-y-1 text-xs">
            <span>{t(`diagrams.detail.${field}`)}</span>
            <Input
              inputMode="decimal"
              value={draft[field]}
              onChange={(e) => {
                setDraft({ ...draft, [field]: e.target.value });
              }}
            />
          </label>
        ))}
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {t(error === "order" ? "diagrams.detail.limitsOrder" : "diagrams.detail.limitsNumber")}
        </p>
      )}
      <Button type="submit" size="sm" disabled={save.isPending}>
        {t("diagrams.detail.saveLimits")}
      </Button>
    </form>
  );
}
