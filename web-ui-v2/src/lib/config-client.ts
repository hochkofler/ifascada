import { z } from "zod";
import { getParsed, request } from "@/lib/api-client";
import { ApiError } from "@/lib/api-error";
import {
  configErrorSchema,
  configReviewSchema,
  configVersionSchema,
  rollbackPreviewSchema,
  versionChangesSchema,
  edgeSummarySchema,
  edgeTreeSchema,
  okResultSchema,
  publishResultSchema,
  writeResultSchema,
  type ConfigErrorBody,
} from "@/lib/config-schemas";
import { useConfigSession } from "@/store/config-session";

type JsonObject = Record<string, unknown>;

/** Un PATCH manda `metadata_patch` (formulario) o `metadata_json` (JSON completo), nunca ambos. */
type MetadataChange =
  | { metadata_patch?: JsonObject; metadata_json?: never }
  | { metadata_json?: JsonObject; metadata_patch?: never };

type NodePatch = { revision: string; name?: string; enabled?: boolean } & MetadataChange;

export type EdgeCreate = { site_code: string; edge_code: string; name: string };
export type EdgePatch = { name: string; revision: string };

export type ConnectionCreate = {
  code: string;
  name: string;
  driver_type: string;
  metadata_json: JsonObject;
};
export type ConnectionPatch = NodePatch;

export type DeviceCreate = {
  code: string;
  name: string;
  connection_code: string;
  metadata_json: JsonObject;
};
export type DevicePatch = NodePatch & { connection_code?: string };

export type TagCreate = {
  code: string;
  name: string;
  device_code: string;
  canonical: string | null;
  value_type: string;
  source: string;
  unit: string | null;
  metadata_json: JsonObject;
};
export type TagPatch = NodePatch & {
  device_code?: string;
  canonical?: string | null;
  value_type?: string;
  source?: string;
  unit?: string | null;
};

export type PublishRequest = {
  draft_hash: string;
  /** La versión con la que se comparó la revisión. */
  base_version: number | null;
  comment?: string;
  confirm_drivers: boolean;
};
export type RollbackRequest = {
  version: number;
  expected_version: number;
  /** El de la vista previa que vio la persona. */
  draft_hash: string | null;
  comment?: string;
};

type Collection = "connections" | "devices" | "tags";

const EDGES = "/api/config/edges";

function edgePath(edge: string): string {
  return `${EDGES}/${encodeURIComponent(edge)}`;
}

function nodePath(edge: string, collection: Collection, code: string): string {
  return `${edgePath(edge)}/${collection}/${encodeURIComponent(code)}`;
}

/** Los encabezados HTTP no admiten UTF-8: el nombre viaja codificado con porcentaje. */
function sessionHeaders(operator: string, key: string): Record<string, string> {
  return { "x-config-key": key, "x-config-operator": encodeURIComponent(operator) };
}

/** Toda escritura pasa por aca. Un 401 significa que la clave guardada ya no sirve. */
async function write<T>(
  method: "POST" | "PATCH" | "DELETE",
  path: string,
  schema: z.ZodType<T>,
  body?: unknown
): Promise<T> {
  const { operator, key, lock } = useConfigSession.getState();
  const headers = sessionHeaders(operator ?? "", key ?? "");
  if (body !== undefined) headers["Content-Type"] = "application/json";
  try {
    const result = await request<unknown>(path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return schema.parse(result);
  } catch (error) {
    if (error instanceof ApiError && error.isUnauthorized) lock();
    throw error;
  }
}

function create(edge: string, collection: Collection, body: unknown) {
  return write("POST", `${edgePath(edge)}/${collection}`, writeResultSchema, body);
}

function update(edge: string, collection: Collection, code: string, body: unknown) {
  return write("PATCH", nodePath(edge, collection, code), writeResultSchema, body);
}

function remove(edge: string, collection: Collection, code: string, revision: string) {
  const path = `${nodePath(edge, collection, code)}?revision=${encodeURIComponent(revision)}`;
  return write("DELETE", path, okResultSchema);
}

export const configApi = {
  listEdges: () => getParsed(EDGES, z.array(edgeSummarySchema)),
  getTree: (edge: string) => getParsed(edgePath(edge), edgeTreeSchema),
  review: (edge: string) => getParsed(`${edgePath(edge)}/review`, configReviewSchema),
  versions: (edge: string) => getParsed(`${edgePath(edge)}/versions`, z.array(configVersionSchema)),
  versionChanges: (edge: string, version: number) =>
    getParsed(`${edgePath(edge)}/versions/${version}/changes`, versionChangesSchema),
  rollbackPreview: (edge: string, version: number) =>
    getParsed(`${edgePath(edge)}/versions/${version}/rollback-preview`, rollbackPreviewSchema),

  /** Comprueba una clave que todavia no esta guardada, sin tocar la sesion. */
  async checkSession(operator: string, key: string): Promise<void> {
    await request("/api/config/session", {
      method: "POST",
      headers: sessionHeaders(operator, key),
    });
  },

  createEdge: (body: EdgeCreate) => write("POST", EDGES, writeResultSchema, body),
  updateEdge: (edge: string, body: EdgePatch) =>
    write("PATCH", edgePath(edge), writeResultSchema, body),

  createConnection: (edge: string, body: ConnectionCreate) => create(edge, "connections", body),
  updateConnection: (edge: string, code: string, body: ConnectionPatch) =>
    update(edge, "connections", code, body),
  deleteConnection: (edge: string, code: string, revision: string) =>
    remove(edge, "connections", code, revision),

  createDevice: (edge: string, body: DeviceCreate) => create(edge, "devices", body),
  updateDevice: (edge: string, code: string, body: DevicePatch) =>
    update(edge, "devices", code, body),
  deleteDevice: (edge: string, code: string, revision: string) =>
    remove(edge, "devices", code, revision),

  createTag: (edge: string, body: TagCreate) => create(edge, "tags", body),
  updateTag: (edge: string, code: string, body: TagPatch) => update(edge, "tags", code, body),
  deleteTag: (edge: string, code: string, revision: string) => remove(edge, "tags", code, revision),

  publish: (edge: string, body: PublishRequest) =>
    write("POST", `${edgePath(edge)}/publish`, publishResultSchema, body),
  rollback: (edge: string, body: RollbackRequest) =>
    write("POST", `${edgePath(edge)}/rollback`, publishResultSchema, body),
};

/** El `code` (y los detalles) de un error del modulo; `null` si la respuesta no vino de el. */
export function readConfigError(error: unknown): ConfigErrorBody | null {
  if (!(error instanceof ApiError)) return null;
  try {
    const parsed = configErrorSchema.safeParse(JSON.parse(error.body));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
