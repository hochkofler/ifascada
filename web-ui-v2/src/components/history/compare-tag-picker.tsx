import { useTranslation } from "react-i18next";
import type { HistoryTagGroup } from "./history-options";

/** Opciones de tag agrupadas por dispositivo; `exclude` saca las que ya estan en uso. */
export function TagOptionGroups({
  tagGroups,
  exclude,
}: {
  tagGroups: HistoryTagGroup[];
  exclude?: ReadonlySet<string>;
}) {
  const { t } = useTranslation();
  return tagGroups.map((group) => {
    const codes = exclude ? group.codes.filter((code) => !exclude.has(code)) : group.codes;
    return codes.length === 0 ? null : (
      <optgroup
        key={group.label}
        label={group.retired ? t("history.retiredGroup", { device: group.label }) : group.label}
      >
        {codes.map((code) => (
          <option key={code} value={code}>
            {code}
          </option>
        ))}
      </optgroup>
    );
  });
}

/**
 * "Comparar con": agrega otro tag a la vista. Siempre vuelve a "Agregar tag…" despues de elegir,
 * porque es una accion (agregar), no un valor que quede seleccionado.
 */
export function CompareTagSelect({
  tagGroups,
  taken,
  disabled,
  onAdd,
}: {
  tagGroups: HistoryTagGroup[];
  taken: ReadonlySet<string>;
  disabled: boolean;
  onAdd: (tag: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <label className="flex min-w-0 flex-col gap-1 text-sm">
      <span>{t("history.compareWith")}</span>
      <select
        className="h-9 max-w-full rounded-md border border-input bg-transparent px-3 text-sm"
        value=""
        disabled={disabled}
        onChange={(e) => {
          if (e.target.value) onAdd(e.target.value);
        }}
      >
        <option value="">{t("history.compareAdd")}</option>
        <TagOptionGroups tagGroups={tagGroups} exclude={taken} />
      </select>
    </label>
  );
}

/** Los tags en comparacion. El primero es el elegido arriba y no se quita desde aca. */
export function CompareTagChips({
  tags,
  onRemove,
}: {
  tags: readonly string[];
  onRemove: (tag: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap items-center gap-2">
      {tags.map((code, i) => (
        <span
          key={code}
          className="inline-flex items-center gap-1 rounded-md border border-input px-2 py-0.5 font-mono text-xs"
        >
          {code}
          {i > 0 && (
            <button
              type="button"
              className="text-muted-foreground hover:text-foreground"
              aria-label={t("history.compareRemove", { tag: code })}
              onClick={() => {
                onRemove(code);
              }}
            >
              ×
            </button>
          )}
        </span>
      ))}
    </div>
  );
}
