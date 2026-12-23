import type { ConnectionNode, DeviceNode, EdgeTree, TagNode } from "@/lib/config-schemas";

export type NodeRef = { edge: string; entity: "connection" | "device" | "tag"; code: string };

export const treeKey = (edge: string | undefined) => ["config", "tree", edge] as const;

type Found = { connection: ConnectionNode; device?: DeviceNode; tag?: TagNode };

/** El nodo con sus padres. Los equipos sin conexión no se editan, así que no se buscan. */
export function findNode(tree: EdgeTree, { entity, code }: Omit<NodeRef, "edge">): Found | null {
  for (const connection of tree.connections) {
    if (entity === "connection") {
      if (connection.code === code) return { connection };
      continue;
    }
    for (const device of connection.devices) {
      if (entity === "device") {
        if (device.code === code) return { connection, device };
        continue;
      }
      const tag = device.tags.find((candidate) => candidate.code === code);
      if (tag) return { connection, device, tag };
    }
  }
  return null;
}
