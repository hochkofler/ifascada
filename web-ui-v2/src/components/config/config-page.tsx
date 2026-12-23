import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { configApi } from "@/lib/config-client";
import type { EdgeSummary, EdgeTree } from "@/lib/config-schemas";
import { ApplyStateBadge } from "./apply-state-badge";
import { ConfigPanel, type PanelRequest } from "./config-panels";
import { EdgeList, EdgeStatus } from "./edge-list";
import { ActionButton, EdgeTreeView } from "./edge-tree";
import { ReviewDialog } from "./review-dialog";
import { treeKey, type NodeRef } from "./tree-lookup";
import { UnlockDialog } from "./unlock-dialog";
import { VersionsSheet } from "./versions-sheet";

const CONFIG_POLL_MS = 5000;
/** Más seguido mientras un edge aplica una versión. */
const APPLYING_POLL_MS = 2000;

const pollMs = (edges: (EdgeSummary | undefined)[]) =>
  edges.some((edge) => edge?.apply_state === "applying") ? APPLYING_POLL_MS : CONFIG_POLL_MS;

/** Destinos de los botones de edición. El que falte deja su botón deshabilitado con sesión. */
export type ConfigActions = {
  addEdge?: () => void;
  editEdge?: (edge: EdgeSummary) => void;
  addEquipment?: (edge: string) => void;
  review?: (edge: string) => void;
  /** Con `offerPrevious`, propone de entrada volver a la versión anterior. */
  versions?: (edge: string, offerPrevious: boolean) => void;
  edit?: (node: NodeRef) => void;
  /** Recibe el equipo al que se agrega. */
  addTag?: (device: NodeRef) => void;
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
    refetchInterval: (query) => pollMs(query.state.data ?? []),
  });
  const edges = edgesQuery.data ?? [];
  // Sin edge en la URL se queda en el último que se mostró: si siguiera al primero de la lista,
  // un refresco podría pasar a otro edge.
  const [shown, setShown] = useState<string>();
  const selected = selectedEdge ?? shown ?? edges[0]?.edge_code;
  if (selected !== shown) setShown(selected);
  const treeQuery = useQuery({
    queryKey: treeKey(selected),
    queryFn: () => configApi.getTree(selected!),
    enabled: selected !== undefined,
    refetchInterval: (query) => pollMs([query.state.data?.edge]),
  });
  const tree = treeQuery.data;
  const nowMs = useMemo(
    () => Date.now(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [treeQuery.dataUpdatedAt]
  );
  const { addEdge, editEdge, addEquipment, review, versions, edit, addTag } = actions;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-lg font-semibold">{t("config.page.title")}</h1>
        <div className="flex flex-wrap gap-2">
          <ActionButton onLocked={onLocked} run={addEdge}>
            {t("config.actions.addEdge")}
          </ActionButton>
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
              <ActionButton
                variant="ghost"
                label={t("config.actions.editNamed", { name: tree.edge.name })}
                onLocked={onLocked}
                run={editEdge && (() => editEdge(tree.edge))}
              >
                {t("config.actions.edit")}
              </ActionButton>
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
              {tree.edge.published_version !== null && (
                // Ver el historial es libre: la clave se pide recién al volver atrás.
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={!versions}
                  onClick={() => versions?.(tree.edge.edge_code, false)}
                >
                  {t("config.actions.versions")}
                </Button>
              )}
              {tree.edge.apply_state === "not_applied" && (
                <ActionButton
                  onLocked={onLocked}
                  run={versions && (() => versions(tree.edge.edge_code, true))}
                >
                  {t("config.actions.rollbackPrevious")}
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
              writes={{ edit, addTag, onLocked }}
            />
          </section>
        )}
      </div>

      <UnlockDialog open={unlocking} onOpenChange={setUnlocking} />
    </div>
  );
}

/** La página con sus paneles de alta y edición. */
export function ConfigWorkspace({ selectedEdge, onSelectEdge }: Omit<ConfigPageProps, "actions">) {
  const queryClient = useQueryClient();
  const [panel, setPanel] = useState<PanelRequest | null>(null);
  const [unlocking, setUnlocking] = useState(false);
  const [reviewing, setReviewing] = useState<string | null>(null);
  const [history, setHistory] = useState<{ edge: string; offerPrevious: boolean } | null>(null);
  const onLocked = () => setUnlocking(true);

  /** Los botones salen del árbol en pantalla, así que siempre está en la caché. */
  function openWith(edge: string, request: (tree: EdgeTree) => PanelRequest) {
    const tree = queryClient.getQueryData<EdgeTree>(treeKey(edge));
    if (tree) setPanel(request(tree));
  }

  function knownSites(): string[] {
    const edges = queryClient.getQueryData<EdgeSummary[]>(["config", "edges"]) ?? [];
    return [...new Set(edges.map((edge) => edge.site_code))];
  }

  const editNode = (node: NodeRef) => openWith(node.edge, (tree) => ({ kind: "edit", tree, node }));

  const actions: ConfigActions = {
    addEdge: () => setPanel({ kind: "edge", sites: knownSites() }),
    editEdge: (edge) => setPanel({ kind: "edge", edge, sites: [] }),
    addEquipment: (edge) => openWith(edge, (tree) => ({ kind: "equipment", tree })),
    edit: editNode,
    review: setReviewing,
    versions: (edge, offerPrevious) => setHistory({ edge, offerPrevious }),
    addTag: (node) => openWith(node.edge, (tree) => ({ kind: "tags", tree, node })),
  };

  return (
    <>
      <ConfigPage selectedEdge={selectedEdge} onSelectEdge={onSelectEdge} actions={actions} />
      {panel && (
        <ConfigPanel
          request={panel}
          onLocked={onLocked}
          onEdgeCreated={(edge) => {
            setPanel(null);
            onSelectEdge(edge);
          }}
          onClose={() => setPanel(null)}
        />
      )}
      {reviewing && (
        <ReviewDialog
          edge={reviewing}
          onOpenIssue={(node) => {
            setReviewing(null);
            editNode(node);
          }}
          onLocked={onLocked}
          onClose={() => setReviewing(null)}
        />
      )}
      {history && (
        <VersionsSheet {...history} onLocked={onLocked} onClose={() => setHistory(null)} />
      )}
      {/* Fuera del panel: se abre encima sin desmontar lo que se estaba escribiendo. */}
      <UnlockDialog open={unlocking} onOpenChange={setUnlocking} />
    </>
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
    <ConfigWorkspace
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
