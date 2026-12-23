import { z } from "zod";

/**
 * Contrato de `/api/config/*` (crates/central-server/src/config). Las fechas llegan en RFC 3339 y
 * los campos opcionales van siempre presentes, con `null` si faltan.
 */

/** `metadata_json` es libre en la base: si no es un objeto degrada a `{}`, como en api-schemas.ts. */
const looseRecord = z.record(z.string(), z.unknown()).catch({});

export const applyStateSchema = z.enum([
  "unmanaged",
  "applied",
  "applying",
  "waiting_restart",
  "waiting_edge",
  "not_applied",
]);

export const edgeSummarySchema = z.object({
  site_code: z.string(),
  edge_code: z.string(),
  name: z.string(),
  revision: z.string(),
  last_seen_at: z.string().nullable(),
  online: z.boolean(),
  published_version: z.number().nullable(),
  pending_changes: z.number(),
  apply_state: applyStateSchema,
  reported_hash: z.string().nullable(),
  agent_version: z.string().nullable(),
});

const catalogNode = {
  code: z.string(),
  name: z.string(),
  revision: z.string(),
  metadata_json: looseRecord,
  enabled: z.boolean(),
  in_published: z.boolean(),
  ever_published: z.boolean(),
};

export const tagNodeSchema = z.object({
  ...catalogNode,
  canonical: z.string().nullable(),
  value_type: z.string(),
  source: z.string(),
  unit: z.string().nullable(),
  value: z.unknown(),
  quality: z.string().nullable(),
  ts: z.string().nullable(),
});

export const deviceNodeSchema = z.object({
  ...catalogNode,
  tags: z.array(tagNodeSchema),
});

export const connectionNodeSchema = z.object({
  ...catalogNode,
  driver_type: z.string(),
  editable: z.boolean(),
  state: z.string().nullable(),
  severity: z.string().nullable(),
  reason: z.string().nullable(),
  last_change_at: z.string().nullable(),
  devices: z.array(deviceNodeSchema),
});

export const edgeTreeSchema = z.object({
  edge: edgeSummarySchema,
  connections: z.array(connectionNodeSchema),
  orphan_devices: z.array(deviceNodeSchema),
});

const entitySchema = z.enum(["edge", "connection", "device", "tag", "automation"]);

export const configChangeSchema = z.object({
  entity: entitySchema,
  code: z.string(),
  kind: z.enum(["added", "changed", "removed"]),
  fields: z.array(z.object({ path: z.string(), before: z.unknown(), after: z.unknown() })),
});

export const configIssueSchema = z.object({
  entity: z.string(),
  code: z.string(),
  field: z.string(),
  message: z.string(),
});

export const configReviewSchema = z.object({
  draft_hash: z.string(),
  base_version: z.number().nullable(),
  changes: z.array(configChangeSchema),
  issues: z.array(configIssueSchema),
  /** Códigos de las conexiones que informarían pesos simulados. */
  simulated: z.array(z.string()),
});

export const configVersionSchema = z.object({
  version: z.number(),
  kind: z.enum(["baseline", "publish", "rollback"]),
  source_version: z.number().nullable(),
  config_hash: z.string(),
  author: z.string(),
  comment: z.string().nullable(),
  created_at: z.string(),
});

export const versionChangesSchema = z.object({
  /** `null` en la primera: no hay con qué compararla. */
  previous_version: z.number().nullable(),
  changes: z.array(configChangeSchema),
  /** Los que el edge no recibe; `null` si alguna de las dos no los guardó. */
  catalog_changes: z.array(configChangeSchema).nullable(),
});

export const rollbackPreviewSchema = z.object({
  current_version: z.number(),
  changes: z.array(configChangeSchema),
  catalog_changes: z.array(configChangeSchema).nullable(),
  /** Lo editado y no aplicado, que se pierde al volver. */
  discarded: z.array(configChangeSchema),
  restores_draft: z.boolean(),
  draft_hash: z.string().nullable(),
});

export const writeResultSchema = z.object({ code: z.string(), revision: z.string() });
export const okResultSchema = z.object({ ok: z.boolean() });
export const publishResultSchema = z.object({ version: z.number(), config_hash: z.string() });

/** Cuerpo de error del módulo. `issues` y `drivers` solo vienen con algunos códigos. */
export const configErrorSchema = z.object({
  code: z.string(),
  message: z.string(),
  issues: z.array(configIssueSchema).optional(),
  drivers: z.array(z.string()).optional(),
});

export type ApplyState = z.infer<typeof applyStateSchema>;
export type EdgeSummary = z.infer<typeof edgeSummarySchema>;
export type TagNode = z.infer<typeof tagNodeSchema>;
export type DeviceNode = z.infer<typeof deviceNodeSchema>;
export type ConnectionNode = z.infer<typeof connectionNodeSchema>;
export type EdgeTree = z.infer<typeof edgeTreeSchema>;
export type ConfigChange = z.infer<typeof configChangeSchema>;
export type ConfigIssue = z.infer<typeof configIssueSchema>;
export type ConfigReview = z.infer<typeof configReviewSchema>;
export type ConfigVersion = z.infer<typeof configVersionSchema>;
export type ConfigErrorBody = z.infer<typeof configErrorSchema>;
