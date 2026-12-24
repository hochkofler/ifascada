import type { ComponentType } from "react";
import { createId } from "@/lib/browser";
import type { DiagramElement } from "./diagram-model";
import { LevelElement } from "./elements/level-element";
import { SensorElement } from "./elements/sensor-element";
import { TextElement, UnknownElement } from "./elements/text-element";
import type { ElementProps } from "./elements/types";
import { ZoneElement } from "./elements/zone-element";

/**
 * Los tipos de elemento del motor. Este es el punto de extension: un tipo nuevo (un ventilador,
 * un ducto con flujo) es un componente mas una entrada aca, y su nombre en `diagrams.kinds`. Ni
 * el lienzo, ni el editor, ni el central, ni la base cambian.
 */
export interface ElementKind {
  labelKey: string;
  size: { w: number; h: number };
  maxTags: number;
  hasScale?: boolean;
  /** Al agregarlo va detras de los demas. */
  toBack?: boolean;
  Render: ComponentType<ElementProps>;
}

export const ELEMENT_KINDS: Readonly<Record<string, ElementKind>> = {
  sensor: {
    labelKey: "diagrams.kinds.sensor",
    size: { w: 190, h: 110 },
    maxTags: 6,
    Render: SensorElement,
  },
  level: {
    labelKey: "diagrams.kinds.level",
    size: { w: 90, h: 220 },
    maxTags: 1,
    hasScale: true,
    Render: LevelElement,
  },
  zone: {
    labelKey: "diagrams.kinds.zone",
    size: { w: 400, h: 260 },
    maxTags: 12,
    toBack: true,
    Render: ZoneElement,
  },
  text: {
    labelKey: "diagrams.kinds.text",
    size: { w: 240, h: 40 },
    maxTags: 0,
    Render: TextElement,
  },
};

const UNKNOWN: ElementKind = {
  labelKey: "diagrams.kinds.unknown",
  size: { w: 100, h: 100 },
  maxTags: 0,
  Render: UnknownElement,
};

export const kindOf = (type: string): ElementKind =>
  Object.hasOwn(ELEMENT_KINDS, type) ? ELEMENT_KINDS[type] : UNKNOWN;

/** Elemento nuevo en el centro del lienzo. */
export function newElement(
  type: string,
  canvas: { width: number; height: number },
  patch: Partial<DiagramElement>
): DiagramElement {
  const kind = kindOf(type);
  return {
    id: createId(),
    type,
    x: Math.round((canvas.width - kind.size.w) / 20) * 10,
    y: Math.round((canvas.height - kind.size.h) / 20) * 10,
    ...kind.size,
    label: "",
    tags: [],
    ...(kind.hasScale ? { scale: { min: 0, max: 100 } } : {}),
    ...patch,
  };
}
