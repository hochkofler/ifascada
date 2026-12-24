import { useTranslation } from "react-i18next";
import { Copy, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { createId } from "@/lib/browser";
import type { DeviceOption } from "./catalog-options";
import { refKey, tagKey, toRef, type DiagramElement, type TagRef } from "./diagram-model";
import type { EditorAction } from "./editor-state";
import { kindOf } from "./element-registry";

/** Propiedades del elemento seleccionado. */
export function ElementInspector({
  element,
  devices,
  dispatch,
}: {
  element: DiagramElement;
  devices: DeviceOption[];
  dispatch: (action: EditorAction) => void;
}) {
  const { t } = useTranslation();
  const kind = kindOf(element.type);
  const { id, tags, scale } = element;
  const patch = (field: string, value: Partial<DiagramElement>) => {
    dispatch({ type: "patch", id, patch: value, key: `${id}-${field}` });
  };
  const patchTag = (i: number, field: string, value: Partial<TagRef>) => {
    patch(`${field}-${String(i)}`, {
      tags: tags.map((r, j) => (i === j ? { ...r, ...value } : r)),
    });
  };

  return (
    <div className="space-y-4">
      <h2 className="text-sm font-semibold">{t(kind.labelKey)}</h2>
      <label className="block space-y-1 text-xs">
        <span>{t("diagrams.editor.label")}</span>
        <Input
          value={element.label}
          onChange={(e) => {
            patch("label", { label: e.target.value });
          }}
        />
      </label>
      {kind.maxTags > 0 && (
        <div className="space-y-2">
          <span className="text-xs">{t("diagrams.editor.tags")}</span>
          {tags.map((ref, i) => (
            <TagRow
              key={refKey(ref)}
              tagRef={ref}
              onPatch={(field, value) => {
                patchTag(i, field, value);
              }}
              onRemove={() => {
                patch(`tags-${createId()}`, { tags: tags.filter((_, j) => j !== i) });
              }}
            />
          ))}
          {tags.length < kind.maxTags && (
            <AddTagSelect
              devices={devices}
              taken={new Set(tags.map(refKey))}
              onAdd={(ref) => {
                patch(`tags-${createId()}`, { tags: [...tags, ref] });
              }}
            />
          )}
        </div>
      )}
      {kind.hasScale && (
        <div className="grid grid-cols-2 gap-2">
          {(["min", "max"] as const).map((side) => (
            <label key={side} className="space-y-1 text-xs">
              <span>
                {t(side === "min" ? "diagrams.editor.scaleMin" : "diagrams.editor.scaleMax")}
              </span>
              <Input
                type="number"
                step="any"
                // No controlado: asi se puede borrar o escribir "-" sin que el valor se pise.
                key={`${id}-${side}`}
                defaultValue={scale?.[side] ?? (side === "min" ? 0 : 100)}
                onChange={(e) => {
                  const n = e.target.valueAsNumber;
                  if (Number.isFinite(n))
                    patch(side, { scale: { min: 0, max: 100, ...scale, [side]: n } });
                }}
              />
            </label>
          ))}
        </div>
      )}
      <div className="flex gap-2">
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            dispatch({ type: "duplicate", id, newId: createId() });
          }}
        >
          <Copy /> {t("diagrams.editor.duplicate")}
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            dispatch({ type: "remove", id });
          }}
        >
          <Trash2 /> {t("diagrams.editor.remove")}
        </Button>
      </div>
    </div>
  );
}

function TagRow({
  tagRef,
  onPatch,
  onRemove,
}: {
  tagRef: TagRef;
  onPatch: (field: string, value: Partial<TagRef>) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="space-y-2 rounded-md border p-2">
      <div className="flex items-start gap-1">
        <span className="min-w-0 flex-1 font-mono text-xs break-all">
          <span className="text-muted-foreground">{tagRef.device}</span> {tagRef.tag}
        </span>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={t("diagrams.editor.removeTag", { tag: tagRef.tag })}
          onClick={onRemove}
        >
          <X />
        </Button>
      </div>
      <div className="grid grid-cols-[1fr_5rem] gap-2">
        <Input
          aria-label={t("diagrams.editor.tagLabel")}
          placeholder={t("diagrams.editor.tagLabel")}
          value={tagRef.label ?? ""}
          onChange={(e) => {
            onPatch("tagLabel", { label: e.target.value || undefined });
          }}
        />
        <select
          aria-label={t("diagrams.editor.decimals")}
          title={t("diagrams.editor.decimals")}
          className="h-9 rounded-md border border-input bg-background px-2 text-sm"
          value={tagRef.decimals ?? ""}
          onChange={(e) => {
            onPatch("decimals", {
              decimals: e.target.value === "" ? undefined : Number(e.target.value),
            });
          }}
        >
          <option value="">auto</option>
          {[0, 1, 2, 3].map((n) => (
            <option key={n} value={n}>
              {n === 0 ? "0" : `0.${"0".repeat(n)}`}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}

function AddTagSelect({
  devices,
  taken,
  onAdd,
}: {
  devices: DeviceOption[];
  taken: ReadonlySet<string>;
  onAdd: (ref: TagRef) => void;
}) {
  const { t } = useTranslation();
  return (
    <select
      aria-label={t("diagrams.editor.addTag")}
      className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
      value=""
      onChange={(e) => {
        const tag = devices.flatMap((d) => d.tags).find((tg) => tagKey(tg) === e.target.value);
        if (tag) onAdd(toRef(tag));
      }}
    >
      <option value="">{t("diagrams.editor.addTag")}</option>
      {devices.map((d) => (
        <optgroup key={d.key} label={`${d.device} (${d.edge})`}>
          {d.tags
            .filter((tg) => !taken.has(tagKey(tg)))
            .map((tg) => (
              <option key={tagKey(tg)} value={tagKey(tg)}>
                {tg.tag_code}
              </option>
            ))}
        </optgroup>
      ))}
    </select>
  );
}
