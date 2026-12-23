import type { DiagramElement } from "../diagram-model";
import type { TagReading, TagState } from "../tag-state";

/** Lo que recibe el dibujo de un elemento. Dibuja en (0,0)-(w,h): la posicion la pone el lienzo. */
export interface ElementProps {
  element: DiagramElement;
  readings: TagReading[];
  state: TagState | null;
  nowMs: number;
}
