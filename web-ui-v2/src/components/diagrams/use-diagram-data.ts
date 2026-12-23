import { useCallback, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { fetchTagsCurrent } from "@/lib/api-client";
import { fetchTagLimits } from "@/lib/diagrams-api";
import { refKey, tagKey, type TagRef } from "./diagram-model";
import { readTag } from "./tag-state";

/** Mismo ritmo que En vivo. El sondeo es la fuente de verdad: un edge caido no emite eventos. */
const POLL_MS = 2500;
const LIMITS_POLL_MS = 30_000;

/** Valores actuales y limites de un sitio, y como leer una variable del plano con ellos. */
export function useDiagramData(site: string) {
  const tagsQuery = useQuery({
    queryKey: ["diagram-tags", site],
    queryFn: () => fetchTagsCurrent(5000, { site }),
    refetchInterval: POLL_MS,
  });
  const limitsQuery = useQuery({
    queryKey: ["tag-limits", site],
    queryFn: () => fetchTagLimits(site),
    refetchInterval: LIMITS_POLL_MS,
  });

  const tags = useMemo(() => tagsQuery.data ?? [], [tagsQuery.data]);
  const tagMap = useMemo(() => new Map(tags.map((tg) => [tagKey(tg), tg])), [tags]);
  const limitMap = useMemo(
    () =>
      new Map(
        (limitsQuery.data ?? []).map((l) => [
          refKey({ edge: l.edge_code, device: l.device_code, tag: l.tag_code }),
          l,
        ])
      ),
    [limitsQuery.data]
  );
  const read = useCallback((ref: TagRef) => readTag(ref, tagMap, limitMap), [tagMap, limitMap]);
  // "Ahora" cambia una vez por sondeo, para que todas las edades salgan del mismo instante.
  const nowMs = useMemo(
    () => Date.now(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tagsQuery.dataUpdatedAt, tagsQuery.errorUpdatedAt]
  );

  return {
    tags,
    read,
    nowMs,
    ready: !tagsQuery.isPending && !limitsQuery.isPending,
    failing: tagsQuery.isError || limitsQuery.isError,
  };
}
