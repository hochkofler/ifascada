import { useMemo, useState } from "react";
import type { TagCurrent } from "@/lib/api-client";
import { readValueLabels } from "@/lib/value-labels";
import type { CompareColumn } from "./export-history";

/**
 * Estado de la comparacion de tags del Historico, y los significados de valor de cada tag.
 *
 * La lista visible excluye el tag elegido (no puede compararse consigo mismo) y los que no estan
 * en el contexto actual (no se pueden consultar).
 */
export function useCompareTags(
  selectedTag: string,
  tagCodes: readonly string[],
  tags: readonly TagCurrent[] | undefined
) {
  const [picked, setCompareTags] = useState<string[]>([]);
  // Derivado al renderizar, no corregido en un efecto: lo elegido se conserva tal cual, y lo que
  // no aplica en este momento simplemente no se muestra.
  const compareTags = useMemo(
    () => picked.filter((code) => code !== selectedTag && tagCodes.includes(code)),
    [picked, selectedTag, tagCodes]
  );

  const labelsByTag = useMemo(
    () => new Map((tags ?? []).map((tg) => [tg.tag_code, readValueLabels(tg.metadata_json)])),
    [tags]
  );

  const comparing = compareTags.length > 0;
  const compareColumns: CompareColumn[] = useMemo(
    () =>
      comparing
        ? [selectedTag, ...compareTags].map((tagCode) => ({
            tagCode,
            labels: labelsByTag.get(tagCode) ?? null,
          }))
        : [],
    [comparing, selectedTag, compareTags, labelsByTag]
  );

  return {
    compareTags,
    comparing,
    compareColumns,
    valueLabels: labelsByTag.get(selectedTag) ?? null,
    addCompareTag: (code: string) => {
      setCompareTags((prev) => (prev.includes(code) ? prev : [...prev, code]));
    },
    removeCompareTag: (code: string) => {
      setCompareTags((prev) => prev.filter((c) => c !== code));
    },
  };
}
