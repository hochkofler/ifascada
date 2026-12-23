import { useTranslation } from "react-i18next";
import type { EdgeSummary, EdgeTree } from "@/lib/config-schemas";
import { AddEquipment, AddTags } from "./add-equipment";
import { ConnectionForm } from "./connection-form";
import { toDriverType } from "./connection-patch";
import { DeviceForm } from "./device-form";
import { EdgeForm } from "./edge-form";
import { ConfigSheet } from "./panel-layout";
import { TagForm } from "./tag-form";
import { findNode, type NodeRef } from "./tree-lookup";

/**
 * Qué panel está abierto, con una copia de los datos al abrirlo: ni el refresco ni un cambio de
 * edge en la página modifican lo que se está escribiendo.
 */
export type PanelRequest =
  | { kind: "edge"; edge?: EdgeSummary; sites: string[] }
  | { kind: "equipment"; tree: EdgeTree }
  | { kind: "edit"; tree: EdgeTree; node: NodeRef }
  /** `node` es el equipo al que se agregan. */
  | { kind: "tags"; tree: EdgeTree; node: NodeRef };

type Callbacks = { onLocked: () => void; onClose: () => void };

function NodePanel({
  request: { kind, tree, node },
  ...callbacks
}: Callbacks & { request: Extract<PanelRequest, { kind: "edit" | "tags" }> }) {
  const { t } = useTranslation();
  const found = findNode(tree, node);
  const driver = found && toDriverType(found.connection.driver_type);
  if (!found || !driver) return null;

  const { connection, device, tag } = found;
  const common = { ...callbacks, edge: tree.edge.edge_code };
  const parent = { code: connection.code, driver, metadata: connection.metadata_json };
  const texts = {
    title: t("config.actions.editNamed", { name: (tag ?? device ?? connection).name }),
  };
  if (!device) return <ConnectionForm {...common} texts={texts} node={connection} />;

  const inDevice = { ...common, connection: parent, site: tree.edge.site_code };
  if (kind === "tags") return <AddTags {...inDevice} deviceCode={device.code} />;
  if (tag) return <TagForm {...inDevice} texts={texts} node={tag} deviceCode={device.code} />;
  return <DeviceForm {...common} texts={texts} node={device} connection={parent} />;
}

export function ConfigPanel({
  request,
  onEdgeCreated,
  ...callbacks
}: Callbacks & { request: PanelRequest; onEdgeCreated: (edge: string) => void }) {
  return (
    <ConfigSheet onClose={callbacks.onClose}>
      {request.kind === "edge" ? (
        <EdgeForm
          {...callbacks}
          edge={request.edge}
          sites={request.sites}
          onCreated={onEdgeCreated}
        />
      ) : request.kind === "equipment" ? (
        <AddEquipment {...callbacks} tree={request.tree} />
      ) : (
        <NodePanel {...callbacks} request={request} />
      )}
    </ConfigSheet>
  );
}
