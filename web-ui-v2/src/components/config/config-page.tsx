import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { configApi } from "@/lib/config-client";
import { ApplyStateBadge } from "./apply-state-badge";
import { EdgeList, EdgeStatus } from "./edge-list";
import { ActionButton, EdgeTreeView, type NodeRef } from "./edge-tree";
import { UnlockDialog } from "./unlock-dialog";

const CONFIG_POLL_MS = 5000;

/** Destinos de los botones de edición. El que falte deja su botón deshabilitado con sesión. */
export type ConfigActions = {
  addEquipment?: (edge: string) => void;
  review?: (edge: string) => void;
  edit?: (node: NodeRef) => void;
};

export type ConfigPageProps = {
  selectedEdge: string | undefined;
  onSelectEdge: (edge: string) => void;
  actions?: ConfigActions;
};

export function ConfigPage({ selectedEdge, onSelectEdge, actions = {} }: ConfigPageProps) {
  const { t } = useTranslation();
  const [unlocking, setUnlocking] = useState(false);
  const onLocked = () => setUnlocking(true);

  const edgesQuery = useQuery({
    queryKey: ["config", "edges"],
    queryFn: configApi.listEdges,
    refetchInterval: CONFIG_POLL_MS,
  });
  const edges = edgesQuery.data ?? [];
  const selected = selectedEdge ?? edges[0]?.edge_code;
  const treeQuery = useQuery({
    queryKey: ["config", "tree", selected],
    queryFn: () => configApi.getTree(selected!),
    enabled: selected !== undefined,
    refetchInterval: CONFIG_POLL_MS,
  });
  const tree = treeQuery.data;
  const nowMs = useMemo(
    () => Date.now(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [treeQuery.dataUpdatedAt]
  );
  const { addEquipment, review, edit } = actions;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-lg font-semibold">{t("config.page.title")}</h1>
        {tree && (
          <ActionButton
            variant="default"
            onLocked={onLocked}
            run={addEquipment && (() => addEquipment(tree.edge.edge_code))}
          >
            {t("config.actions.addEquipment")}
          </ActionButton>
        )}
      </div>

      {(edgesQuery.isError || treeQuery.isError) && (
        <p role="alert" className="text-sm text-destructive">
          {t("config.page.loadError")}
        </p>
      )}
      {edgesQuery.isPending && (
        <p className="text-sm text-muted-foreground">{t("config.page.loading")}</p>
      )}
      {edgesQuery.isSuccess && edges.length === 0 && (
        <p className="text-sm text-muted-foreground">{t("config.page.noEdges")}</p>
      )}

      {/* En pantallas angostas la lista de edges queda arriba del árbol. */}
      <div className="grid gap-4 md:grid-cols-[14rem_minmax(0,1fr)]">
        <EdgeList edges={edges} selected={selected} onSelect={onSelectEdge} />
        {tree && (
          <section className="flex min-w-0 flex-col gap-3">
            <header className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <h2 className="text-base font-semibold break-all">{tree.edge.name}</h2>
              <EdgeStatus edge={tree.edge} />
              <ApplyStateBadge edge={tree.edge} />
              {/* Mientras se aplica, el distintivo no dice cuántos cambios quedan en borrador. */}
              {tree.edge.pending_changes > 0 &&
                !["applied", "unmanaged"].includes(tree.edge.apply_state) && (
                  <span className="text-sm text-warning">
                    {t("config.apply.pending", { count: tree.edge.pending_changes })}
                  </span>
                )}
              {tree.edge.pending_changes > 0 && (
                <ActionButton
                  onLocked={onLocked}
                  run={review && (() => review(tree.edge.edge_code))}
                >
                  {t("config.actions.review")}
                </ActionButton>
              )}
              {tree.edge.apply_state === "not_applied" && (
                <p className="w-full text-sm text-muted-foreground">
                  {tree.edge.reported_hash
                    ? t("config.apply.lastHash", { hash: tree.edge.reported_hash })
                    : t("config.apply.noHash")}
                </p>
              )}
            </header>
            {/* La clave reinicia lo plegado al cambiar de edge. */}
            <EdgeTreeView
              key={tree.edge.edge_code}
              tree={tree}
              nowMs={nowMs}
              writes={{ edit, onLocked }}
            />
          </section>
        )}
      </div>

      <UnlockDialog open={unlocking} onOpenChange={setUnlocking} />
    </div>
  );
}

/**
 * El edge elegido viaja en la URL (`?edge=`) para poder compartir la vista. Se lee sin
 * `validateSearch`: declararlo estrecharía el tipo de los search params de toda la app.
 */
export function ConfigRoutePage() {
  const navigate = useNavigate();
  const edge = useRouterState({
    select: (s) => (s.location.search as Record<string, unknown>).edge,
  });

  return (
    <ConfigPage
      // El router interpreta `?edge=123` como número.
      selectedEdge={edge ? String(edge) : undefined}
      onSelectEdge={(next) =>
        void navigate({
          to: ".",
          search: (prev: Record<string, unknown>) => ({ ...prev, edge: next }),
        })
      }
    />
  );
}
