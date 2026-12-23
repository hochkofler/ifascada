import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ColumnFiltersState, SortingState } from "@tanstack/react-table";
import { useTranslation } from "react-i18next";
import { fetchConnectionsCurrent, fetchEdgesCurrent } from "@/lib/api-client";
import { isRetired } from "@/lib/activity";
import { useOperationalContextStore } from "@/store/context-store";
import { ContextBar } from "@/components/context-bar";
import { ShowRetiredToggle } from "@/components/show-retired-toggle";
import { DataTable } from "@/components/data-table/DataTable";
import type { ServerState, ServerHandlers } from "@/components/data-table/types";
import { buildConnectionRows, connectionRowId, type ConnectionRow } from "./connection-rows";
import { getConnectionColumns } from "./connections-columns";

/**
 * Conexiones: la capa de transporte entre el edge y sus dispositivos.
 *
 * El endpoint `/api/connections/current` existia en el backend desde siempre y el frontend nunca
 * lo llamaba, asi que las conexiones en `failed` no se veian en ninguna parte de la app. Un
 * operador veia dispositivos en `stale` sin manera de enterarse de que lo que se cayo era el
 * puerto que los transporta.
 *
 * Es una vista propia y no una columna de la grilla en vivo a proposito: en los datos reales el
 * enlace device -> conexion esta incompleto (de 40 dispositivos, 14 traen `connection_id` y solo
 * 5 apuntan a una conexion que existe), asi que colgarla de ahi mostraria vacio o, peor, algo
 * enganoso. Aca no depende de ese enlace.
 */
const CONNECTIONS_POLL_MS = 5000;

const SORTABLE = new Set<keyof ConnectionRow>([
  "connectionId",
  "edge",
  "state",
  "severity",
  "lastChange",
]);

function sortRows(rows: ConnectionRow[], sorting: SortingState): ConnectionRow[] {
  const first = sorting.at(0);
  if (!first || !SORTABLE.has(first.id as keyof ConnectionRow)) return rows;
  const field = first.id as keyof ConnectionRow;
  const dir = first.desc ? -1 : 1;
  return [...rows].sort((a, b) => {
    const byField = String(a[field]).localeCompare(String(b[field]));
    // Desempate por id para que el orden sea estable entre polls.
    return byField !== 0 ? byField * dir : a.id.localeCompare(b.id);
  });
}

function matchesColumnFilters(row: ConnectionRow, filters: ColumnFiltersState): boolean {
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

function matchesSearch(row: ConnectionRow, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return [row.connectionId, row.edge, row.state, row.message].some((v) =>
    v.toLowerCase().includes(needle)
  );
}

export function ConnectionsPage() {
  const { t } = useTranslation();
  const { site, line, area, cell, edge } = useOperationalContextStore();
  const filter = {
    site,
    line: line || undefined,
    area: area || undefined,
    cell: cell || undefined,
    edge: edge || undefined,
  };

  // Mas lento que la grilla en vivo (2500 ms): el estado de una conexion cambia con transiciones
  // reales del enlace, no con cada muestra de telemetria.
  const connectionsQuery = useQuery({
    queryKey: ["connections", filter],
    queryFn: () => fetchConnectionsCurrent(200, filter),
    refetchInterval: CONNECTIONS_POLL_MS,
  });
  // Los edges se piden para saber si el dueno de cada conexion sigue vivo: el estado de una
  // conexion es el ultimo que mando su edge, y un edge callado no avisa que se callo.
  const edgesQuery = useQuery({
    queryKey: ["connections-edges", filter],
    queryFn: () => fetchEdgesCurrent(200, filter),
    refetchInterval: CONNECTIONS_POLL_MS,
  });

  const [filters, setFilters] = useState<ColumnFiltersState>([]);
  const [sorting, setSorting] = useState<SortingState>([]);
  const [search, setSearch] = useState("");
  const [showRetired, setShowRetired] = useState(false);
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(25);

  // "Ahora" se fija una vez por poll: semaforos, retiradas y edad se calculan contra el mismo
  // instante.
  const nowMs = useMemo(
    () => Date.now(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [connectionsQuery.dataUpdatedAt, edgesQuery.dataUpdatedAt]
  );
  const allRows = useMemo(
    () => buildConnectionRows(connectionsQuery.data ?? [], edgesQuery.data ?? [], nowMs),
    [connectionsQuery.data, edgesQuery.data, nowMs]
  );

  // Retirada = su edge no reporta hace mas de una semana. Si el edge no se conoce, decide el
  // ultimo cambio de la conexion. Misma regla que la grilla en vivo (ver lib/activity.ts).
  const { activeRows, retiredCount } = useMemo(() => {
    const lastSeenByEdge = new Map(
      (edgesQuery.data ?? []).map((e) => [e.edge_code, e.last_seen_at])
    );
    const active = allRows.filter(
      (row) => !isRetired(lastSeenByEdge.get(row.edge) ?? row.lastChange, nowMs)
    );
    return { activeRows: active, retiredCount: allRows.length - active.length };
  }, [allRows, edgesQuery.data, nowMs]);

  const rows = useMemo(
    () =>
      sortRows(
        (showRetired ? allRows : activeRows).filter(
          (row) => matchesColumnFilters(row, filters) && matchesSearch(row, search)
        ),
        sorting
      ),
    [allRows, activeRows, showRetired, filters, search, sorting]
  );

  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize));
  const clampedPage = Math.min(page, pageCount - 1);
  const pageRows = useMemo(
    () => rows.slice(clampedPage * pageSize, (clampedPage + 1) * pageSize),
    [rows, clampedPage, pageSize]
  );

  const columns = useMemo(() => getConnectionColumns(t, nowMs), [t, nowMs]);

  const serverState: ServerState = {
    page: clampedPage,
    pageSize,
    sorting,
    filters,
    globalFilter: search,
  };
  const serverHandlers: ServerHandlers = {
    onPageChange: setPage,
    onPageSizeChange: (size) => {
      setPageSize(size);
      setPage(0);
    },
    onSortingChange: setSorting,
    onFiltersChange: (next) => {
      setFilters(next);
      setPage(0);
    },
    onGlobalFilterChange: (next) => {
      setSearch(next);
      setPage(0);
    },
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-4">
        <ContextBar />
        <ShowRetiredToggle
          hiddenCount={retiredCount}
          checked={showRetired}
          onCheckedChange={(next) => {
            setShowRetired(next);
            setPage(0);
          }}
        />
      </div>
      <h1 className="text-lg font-semibold">{t("connections.title")}</h1>
      <DataTable
        data={pageRows}
        columns={columns}
        totalRows={rows.length}
        loading={connectionsQuery.isPending}
        error={connectionsQuery.isError}
        serverState={serverState}
        serverHandlers={serverHandlers}
        getRowId={connectionRowId}
        emptyState={{ title: t("connections.empty") }}
      />
    </div>
  );
}
