import { z } from "zod";
import { getParsed, request } from "@/lib/api-client";
import { definitionSchema, type DiagramDefinition } from "@/components/diagrams/diagram-model";

/** Contrato de crates/central-server/src/diagrams.rs. */
const summarySchema = z.object({
  id: z.number(),
  site_code: z.string(),
  name: z.string(),
  version: z.number(),
  has_background: z.boolean(),
  updated_at: z.string(),
});
const diagramSchema = summarySchema.extend({ definition: definitionSchema });

const limit = z.number().nullable();
const limitsSchema = z.object({
  site_code: z.string(),
  edge_code: z.string(),
  device_code: z.string(),
  tag_code: z.string(),
  alarm_low: limit,
  warn_low: limit,
  warn_high: limit,
  alarm_high: limit,
});

export type DiagramSummaryRow = z.infer<typeof summarySchema>;
export type Diagram = z.infer<typeof diagramSchema>;
export type TagLimits = z.infer<typeof limitsSchema>;

export const LIMIT_FIELDS = ["alarm_low", "warn_low", "warn_high", "alarm_high"] as const;
export type LimitField = (typeof LIMIT_FIELDS)[number];

/** Mismos topes que el central (MAX_BACKGROUND_BYTES y BACKGROUND_TYPES). */
export const MAX_BACKGROUND_BYTES = 15 * 1024 * 1024;
export const BACKGROUND_TYPES = ["image/png", "image/jpeg", "image/webp", "image/svg+xml"];

async function send<T>(method: string, path: string, body: unknown, schema: z.ZodType<T>) {
  return schema.parse(
    await request<unknown>(path, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
  );
}

export const fetchDiagrams = () => getParsed("/api/diagrams", z.array(summarySchema));

export const fetchDiagram = (id: number) => getParsed(`/api/diagrams/${String(id)}`, diagramSchema);

export const createDiagram = (site: string, name: string, definition: DiagramDefinition) =>
  send("POST", "/api/diagrams", { site_code: site, name, definition }, diagramSchema);

export const updateDiagram = (
  id: number,
  body: { name: string; definition: DiagramDefinition; version: number }
) => send("PUT", `/api/diagrams/${String(id)}`, body, diagramSchema);

export const deleteDiagram = (id: number) =>
  request<undefined>(`/api/diagrams/${String(id)}`, { method: "DELETE" });

/** `file: null` quita la imagen. */
export async function setBackground(id: number, version: number, file: File | null) {
  const path = `/api/diagrams/${String(id)}/background?version=${String(version)}`;
  const init: RequestInit = file
    ? { method: "PUT", headers: { "Content-Type": file.type }, body: file }
    : { method: "DELETE" };
  return diagramSchema.parse(await request<unknown>(path, init));
}

/** La version en la URL hace que el navegador cachee la imagen y la vuelva a pedir si cambia. */
export const backgroundUrl = (d: Pick<Diagram, "id" | "version">) =>
  `/api/diagrams/${String(d.id)}/background?v=${String(d.version)}`;

export const fetchTagLimits = (site: string) =>
  getParsed(`/api/tag-limits?site=${encodeURIComponent(site)}`, z.array(limitsSchema));

export const saveTagLimits = (limits: TagLimits) =>
  send("PUT", "/api/tag-limits", limits, limitsSchema);
