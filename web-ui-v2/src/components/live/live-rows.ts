import type { ColumnFiltersState, SortingState } from "@tanstack/react-table";
import type { DeviceCurrent, EdgeCurrent, TagCurrent } from "@/lib/api-client";
import { edgeConnected, lampFromDeviceState } from "@/lib/connectivity";
import { isRetired } from "@/lib/activity";
import { formatValueWithLabel, readValueLabels } from "@/lib/value-labels";

export type Lamp = "good" | "warn" | "bad";

/**
 * Si el valor de la fila se puede creer:
 *   - `live`: vigente (edge vivo, calidad buena);
 *   - `stale`: es el ULTIMO valor conocido de algo que ya no reporta -- se atenua y se muestra
 *     con su edad, porque con la misma tipografia que uno vivo el operador lo toma por vigente;
 *   - `bad`: la calidad dice que el valor no sirve -- se muestra "—" con el motivo, no el numero.
 */
export type ValueState = "live" | "stale" | "bad";

export interface TagCounts {
  ok: number;
  stale: number;
  down: number;
}

/**
 * Una fila de la grilla en vivo: un device, o uno de sus tags.
 *
 * Los campos de display van PLANOS y precalculados, no como una union discriminada con los DTO
 * anidados. La razon es el contrato del DataTable: `ColumnDefinition` pide `accessorKey: keyof T`,
 * y sobre una union `keyof` solo devuelve las claves comunes -- no habria forma de declarar una
 * columna "code" o "detail". Aplanar tambien elimina la necesidad de una funcion aparte que
 * derive el texto de cada celda: los campos SON el texto, asi que lo que se filtra y lo que se
 * ve no pueden desincronizarse.
 *
 * `kind` se conserva para que los renderers puedan diferenciar visualmente device de tag, y
 * `site`/`edgeCode` para poder abrir el panel de diagnostico desde cualquiera de las dos.
 */
export interface LiveRow {
  /**
   * `edge` es un edge SIN devices reportando. Se muestra como fila propia a proposito: un edge
   * que dejo de reportar del todo es justo el modo de falla que el operador necesita ver, y si
   * no apareciera, el Reset quedaria inalcanzable para los edges que mas lo necesitan.
   */
  kind: "device" | "edge" | "tag";
  id: string;
  lamp: Lamp;
  /** `device_code` o `tag_code`. */
  code: string;
  /** Edge al que pertenece; vacio en las filas de tag, que lo heredan del padre. */
  edge: string;
  /** Resumen de tags en un device; valor con unidad en un tag. */
  detail: string;
  /** Estado del device, o calidad del tag. Crudo del backend: lo traduce el renderer. */
  quality: string;
  /** Motivo de la calidad (`CommunicationFailure`...). Solo en tags; vacio si no hay. */
  qualityReason: string;
  valueState: ValueState;
  /** Contadores del DTO, solo en devices SIN tags (es lo unico que queda para resumir). */
  counts?: TagCounts;
  /** ISO. Se formatea al renderizar, no aca, para que el filtro opere sobre el texto crudo. */
  lastSeen: string;
  site: string;
  edgeCode: string;
  /** Tags del device. Vacio en las filas de tag. */
  tags: LiveRow[];
}

/**
 * Identidad estable de fila.
 *
 * NO es un detalle: la pagina refresca cada 2500 ms (mas los nudges de SSE), y el id por defecto
 * de TanStack es el indice del array. Con el indice, cada refetch reasigna las filas y lo que el
 * operador tenia expandido se cierra -- o peor, queda abierto sobre OTRO device. El `device_code`
 * solo tampoco alcanza: se repite entre edges (en los datos reales hay dos `dev_scale_manual_1`,
 * uno en `edge-01` y otro en `edge-com-01`), asi que la clave incluye el edge.
 */
export function liveRowId(row: LiveRow): string {
  return row.id;
}

/** `getSubRows` del DataTable: solo los devices con tags tienen hijos. */
export function liveSubRows(row: LiveRow): LiveRow[] | undefined {
  return row.tags.length > 0 ? row.tags : undefined;
}

/** Semaforo de un tag segun su `quality.status`, con el edge como condicion previa. */
export function lampFromTag(tag: TagCurrent, edgeConn: boolean): Lamp {
  if (!edgeConn) return "bad";
  const status = String(tag.quality.status ?? "").toLowerCase();
  if (status === "good") return "good";
  if (status === "bad" || status === "error") return "bad";
  return "warn";
}

/**
 * Tags que acompanan a una medicion pero no lo son: alarma, estado, comunicacion, contador de
 * vida. Se reconocen por el sufijo del codigo porque el catalogo todavia no dice que es cada tag
 * (falta el modelo de metadatos: nombre, unidad, rango). Cuando exista, esto se reemplaza.
 */
const AUXILIARY_TAG_RE = /_(alm|alarm|alarma|estado|status|state|vis|vida|life|heartbeat)$/i;

export function isAuxiliaryTag(tagCode: string): boolean {
  return AUXILIARY_TAG_RE.test(tagCode);
}

/** Mediciones primero; dentro de cada grupo, por codigo (estable entre refetches). */
function compareTags(a: TagCurrent, b: TagCurrent): number {
  const rank = Number(isAuxiliaryTag(a.tag_code)) - Number(isAuxiliaryTag(b.tag_code));
  return rank !== 0 ? rank : a.tag_code.localeCompare(b.tag_code);
}

/**
 * Que muestra la fila del device en la columna de detalle.
 *
 * Los valores directamente, para no obligar a expandir. Si el device tiene mediciones, el
 * resumen muestra SOLO esas y cuenta el resto en el "+N": antes un termohigrometro se leia
 * "0 · 1 · 51.7 +2" (alarma, estado, humedad) y la temperatura quedaba escondida. Sin
 * mediciones, se muestran los primeros tags tal cual. A partir del cuarto corta con "+N".
 *
 * Sin tags devuelve vacio: los contadores van en `counts` y el texto lo arma el renderer.
 */
export function deviceDetail(tags: readonly LiveRow[]): string {
  if (tags.length === 0) return "";
  const measurements = tags.filter((t) => !isAuxiliaryTag(t.code));
  const pool = measurements.length > 0 ? measurements : tags;
  const shown = pool.slice(0, 3).map((t) => t.detail);
  const rest = tags.length - shown.length;
  return rest > 0 ? `${shown.join(" · ")} +${String(rest)}` : shown.join(" · ");
}

function tagValueState(tag: TagCurrent, lamp: Lamp): ValueState {
  const status = String(tag.quality.status ?? "").toLowerCase();
  if (status === "bad" || status === "error") return "bad";
  return lamp === "good" ? "live" : "stale";
}

/**
 * Arma el arbol device -> tags. Los tags se agrupan por `edge_code|device_code` en el cliente:
 * `TagCurrent` ya trae ambos, asi que no hace falta un endpoint nuevo.
 */
export function buildLiveRows(
  devices: readonly DeviceCurrent[],
  edges: readonly EdgeCurrent[],
  tags: readonly TagCurrent[],
  nowMs: number = Date.now()
): LiveRow[] {
  const edgeByCode = new Map(edges.map((e) => [e.edge_code, e]));

  const tagsByDevice = new Map<string, TagCurrent[]>();
  for (const tag of tags) {
    const key = `${tag.edge_code}|${tag.device_code}`;
    const bucket = tagsByDevice.get(key);
    if (bucket) bucket.push(tag);
    else tagsByDevice.set(key, [tag]);
  }

  const deviceRows = devices
    .map((device): LiveRow => {
      const conn = edgeConnected(edgeByCode.get(device.edge_code), nowMs);
      const key = `${device.edge_code}|${device.device_code}`;
      const deviceTags = (tagsByDevice.get(key) ?? [])
        .slice()
        .sort(compareTags)
        .map((tag): LiveRow => {
          const lamp = lampFromTag(tag, conn);
          return {
            kind: "tag",
            id: `tag:${tag.edge_code}|${tag.device_code}|${tag.tag_code}`,
            lamp,
            code: tag.tag_code,
            edge: "",
            detail: formatValueWithLabel(tag.value, readValueLabels(tag.metadata_json)),
            quality: tag.quality.status ?? "",
            qualityReason: tag.quality.reason ?? "",
            valueState: tagValueState(tag, lamp),
            // Siempre la fecha propia del tag. Se probo omitirla cuando era igual a la del
            // dispositivo, pero esa es el MAX(ts) de sus tags y llegan con microsegundos de
            // diferencia: la igualdad solo se daba en el ultimo en reportar, que quedaba en
            // blanco -- un tag distinto cada vez, sin razon visible para el operador.
            lastSeen: tag.ts,
            site: tag.site_code,
            edgeCode: tag.edge_code,
            tags: [],
          };
        });
      const lamp = lampFromDeviceState(device, conn);
      return {
        kind: "device",
        id: `dev:${device.edge_code}|${device.device_code}`,
        lamp,
        code: device.device_code,
        edge: device.edge_code,
        detail: deviceDetail(deviceTags),
        counts:
          deviceTags.length === 0
            ? {
                ok: device.tags_connected,
                stale: device.tags_stale,
                down: device.tags_disconnected,
              }
            : undefined,
        quality: device.state,
        qualityReason: "",
        valueState: lamp === "good" ? "live" : "stale",
        // El backend ya lo deriva del MAX(ts) de los tags del dispositivo; null si no tiene.
        lastSeen: device.last_seen_at ?? "",
        site: device.site_code,
        edgeCode: device.edge_code,
        tags: deviceTags,
      };
    })
    .sort((a, b) => a.id.localeCompare(b.id));

  // Edges sin ninguna fila de device quedarian invisibles, y con ellos su Reset. Se agregan al
  // final como filas propias.
  const edgeCodesWithDevices = new Set(devices.map((d) => d.edge_code));
  const orphanEdges = edges
    .filter((e) => !edgeCodesWithDevices.has(e.edge_code))
    .map((e): LiveRow => ({
      kind: "edge",
      id: `edge:${e.edge_code}`,
      lamp: edgeConnected(e, nowMs) ? "good" : "bad",
      qualityReason: "",
      valueState: "live",
      code: e.edge_code,
      // Vacio a proposito: en esta fila el codigo YA es el del edge, repetirlo en la columna
      // Edge seria ruido.
      edge: "",
      // El texto lo pone el renderer: este modulo es puro y no conoce i18n.
      detail: "",
      quality: e.status,
      lastSeen: e.last_seen_at,
      site: e.site_code,
      edgeCode: e.edge_code,
      tags: [],
    }))
    .sort((a, b) => a.id.localeCompare(b.id));

  return [...deviceRows, ...orphanEdges];
}

function matches(row: LiveRow, filters: ColumnFiltersState): boolean {
  return filters.every((f) => {
    const needle = String(f.value ?? "")
      .trim()
      .toLowerCase();
    if (!needle) return true;
    const field = (row as unknown as Record<string, unknown>)[f.id];
    return String(field ?? "")
      .toLowerCase()
      .includes(needle);
  });
}

/**
 * Aplica los filtros por columna sobre el arbol.
 *
 * El DataTable corre con `manualFiltering: true`: la fila de filtros reporta la intencion y la
 * pagina la aplica. Aca eso es una ventaja, porque la regla correcta para una jerarquia no es la
 * que aplicaria un filtro generico:
 *
 *   - si el DEVICE coincide, se muestra con TODOS sus tags (ya lo encontraste, queres ver todo);
 *   - si el device no coincide pero SI alguno de sus tags, se muestra el device con solo esos
 *     tags -- sin esto, filtrar por un tag esconderia la fila que lo contiene y no verias nada.
 */
export function filterLiveRows(rows: readonly LiveRow[], filters: ColumnFiltersState): LiveRow[] {
  const active = filters.filter((f) => String(f.value ?? "").trim() !== "");
  if (active.length === 0) return [...rows];

  return rows.flatMap((row): LiveRow[] => {
    if (row.kind !== "device") return matches(row, active) ? [row] : [];
    if (matches(row, active)) return [row];
    const hits = row.tags.filter((tag) => matches(tag, active));
    return hits.length > 0 ? [{ ...row, tags: hits }] : [];
  });
}

/**
 * Separa las filas de edges retirados (sin reportar hace mas de una semana) de las de la planta.
 *
 * Se decide por EDGE y no por device: un sensor recien dado de alta que todavia no reporto
 * (`last_seen_at` null) tiene que verse, porque es justo el que alguien esta esperando ver
 * aparecer. Si el edge no esta en la lista, decide la fecha de la propia fila.
 */
export function splitRetired(
  rows: readonly LiveRow[],
  edges: readonly EdgeCurrent[],
  nowMs: number = Date.now()
): { active: LiveRow[]; retired: LiveRow[] } {
  const lastSeenByEdge = new Map(edges.map((e) => [e.edge_code, e.last_seen_at]));
  const active: LiveRow[] = [];
  const retired: LiveRow[] = [];
  for (const row of rows) {
    const lastSeen = lastSeenByEdge.has(row.edgeCode)
      ? lastSeenByEdge.get(row.edgeCode)
      : row.lastSeen;
    (isRetired(lastSeen, nowMs) ? retired : active).push(row);
  }
  return { active, retired };
}

const SORTABLE_FIELDS = new Set<keyof LiveRow>(["code", "edge", "quality", "lastSeen"]);

/**
 * Ordena las filas de primer nivel (devices y edges sin devices) por la primera columna pedida.
 * Los tags no se reordenan: siguen colgados de su device en su orden (mediciones primero), que
 * es lo que se espera al expandir. Una columna desconocida deja el orden de armado.
 */
export function sortLiveRows(rows: readonly LiveRow[], sorting: SortingState): LiveRow[] {
  const first = sorting.at(0);
  if (!first || !SORTABLE_FIELDS.has(first.id as keyof LiveRow)) return [...rows];
  const field = first.id as keyof LiveRow;
  const dir = first.desc ? -1 : 1;
  return [...rows].sort((a, b) => {
    const byField = String(a[field] ?? "").localeCompare(String(b[field] ?? ""));
    // Desempate por id para que el orden sea estable entre polls.
    return byField !== 0 ? byField * dir : a.id.localeCompare(b.id);
  });
}

/**
 * Busqueda global: codigo, edge o valor, en el device o en cualquiera de sus tags. Misma regla
 * de jerarquia que los filtros por columna (ver filterLiveRows): si coincide un tag, se muestra
 * su device con solo los tags que coinciden.
 */
export function searchLiveRows(rows: readonly LiveRow[], query: string): LiveRow[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...rows];
  const hit = (row: LiveRow) =>
    [row.code, row.edge, row.edgeCode, row.detail].some((v) => v.toLowerCase().includes(needle));
  return rows.flatMap((row): LiveRow[] => {
    if (hit(row)) return [row];
    const tags = row.tags.filter(hit);
    return tags.length > 0 ? [{ ...row, tags }] : [];
  });
}
