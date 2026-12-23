import { z } from "zod";
import type { TagCurrent } from "@/lib/api-client";

/**
 * Documento de un plano: un lienzo y una lista de elementos con posicion.
 *
 * Los esquemas son `looseObject` y `type` es un string libre a proposito: si una version mas
 * nueva guardo un tipo o un campo que esta no conoce, el plano igual abre, el elemento se ve como
 * "no compatible" y guardar NO pierde esos datos.
 */

/** `tag_code` solo es unico dentro de su device, asi que la referencia lleva la ruta completa. */
const tagRefSchema = z.looseObject({
  edge: z.string(),
  device: z.string(),
  tag: z.string(),
  label: z.string().optional(),
  decimals: z.number().int().min(0).max(6).optional(),
});

const elementSchema = z.looseObject({
  id: z.string(),
  type: z.string(),
  x: z.number().catch(0),
  y: z.number().catch(0),
  w: z.number().positive().catch(100),
  h: z.number().positive().catch(100),
  label: z.string().catch(""),
  tags: z.array(tagRefSchema).catch([]),
  /** Rango dibujado por los elementos con escala (nivel). No son limites de alarma. */
  scale: z.object({ min: z.number(), max: z.number() }).optional(),
});

export const definitionSchema = z.looseObject({
  schema: z.number().catch(1),
  width: z.number().positive(),
  height: z.number().positive(),
  backgroundOpacity: z.number().min(0).max(1).catch(1),
  elements: z.array(elementSchema),
});

export type TagRef = z.infer<typeof tagRefSchema>;
export type DiagramElement = z.infer<typeof elementSchema>;
export type DiagramDefinition = z.infer<typeof definitionSchema>;

/** Ancho fijo del lienzo: asi una tarjeta mide lo mismo en cualquier plano, sin importar los px
 *  de la imagen subida. El alto sale de la proporcion de la imagen. */
export const CANVAS_WIDTH = 1600;

export function emptyDefinition(): DiagramDefinition {
  return { schema: 1, width: CANVAS_WIDTH, height: 900, backgroundOpacity: 1, elements: [] };
}

export function canvasHeightFor(imageWidth: number, imageHeight: number): number {
  if (imageWidth <= 0 || imageHeight <= 0) return 900;
  return Math.round((CANVAS_WIDTH * imageHeight) / imageWidth);
}

export function refKey(ref: Pick<TagRef, "edge" | "device" | "tag">): string {
  return `${ref.edge}|${ref.device}|${ref.tag}`;
}

export function tagKey(tag: Pick<TagCurrent, "edge_code" | "device_code" | "tag_code">): string {
  return refKey({ edge: tag.edge_code, device: tag.device_code, tag: tag.tag_code });
}

export function toRef(tag: TagCurrent): TagRef {
  return { edge: tag.edge_code, device: tag.device_code, tag: tag.tag_code };
}
