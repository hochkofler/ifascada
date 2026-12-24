import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { createId } from "@/lib/browser";
import { cn } from "@/lib/utils";
import type { DiagramDefinition, DiagramElement, TagRef } from "./diagram-model";
import type { EditorAction } from "./editor-state";
import { GRID } from "./editor-state";
import { kindOf } from "./element-registry";
import { formatReading, worstState, type TagReading } from "./tag-state";

export interface CanvasEditing {
  selectedId: string | null;
  dispatch: (action: EditorAction) => void;
}

interface Gesture {
  id: string;
  mode: "move" | "resize";
  key: string;
  /** Distancia del puntero al origen (mover) o al tamaño (redimensionar) del elemento. */
  dx: number;
  dy: number;
}

const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-GRID, 0],
  ArrowRight: [GRID, 0],
  ArrowUp: [0, -GRID],
  ArrowDown: [0, GRID],
};

/** De pixeles de pantalla a unidades del lienzo, con cualquier zoom o tamaño de ventana. */
function toCanvas(svg: SVGSVGElement, e: { clientX: number; clientY: number }) {
  const m = svg.getScreenCTM();
  if (!m) return { x: 0, y: 0 };
  const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
  return { x: p.x, y: p.y };
}

/** El lienzo. Con `editing` los elementos se arrastran; sin el, se abren. */
export function DiagramCanvas({
  definition,
  background,
  read,
  nowMs,
  onOpen,
  editing,
}: {
  definition: DiagramDefinition;
  background: string | null;
  read: (ref: TagRef) => TagReading;
  nowMs: number;
  onOpen?: (element: DiagramElement) => void;
  editing?: CanvasEditing;
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const { width, height } = definition;

  const begin = (e: React.PointerEvent, el: DiagramElement, mode: Gesture["mode"]) => {
    if (!editing || !svgRef.current || e.button !== 0) return;
    e.stopPropagation();
    editing.dispatch({ type: "select", id: el.id });
    const p = toCanvas(svgRef.current, e);
    const [ox, oy] = mode === "move" ? [el.x, el.y] : [el.w, el.h];
    gesture.current = { id: el.id, mode, key: createId(), dx: p.x - ox, dy: p.y - oy };
    svgRef.current.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const g = gesture.current;
    if (!g || !editing || !svgRef.current) return;
    const p = toCanvas(svgRef.current, e);
    const [a, b] = [p.x - g.dx, p.y - g.dy];
    editing.dispatch(
      g.mode === "move"
        ? { type: "move", id: g.id, x: a, y: b, key: g.key }
        : { type: "resize", id: g.id, w: a, h: b, key: g.key }
    );
  };
  const end = () => {
    gesture.current = null;
  };

  return (
    <svg
      ref={svgRef}
      viewBox={`0 0 ${String(width)} ${String(height)}`}
      className={cn("block h-full w-full select-none", background && "diagram-paper")}
      style={editing ? { touchAction: "none" } : undefined}
      onPointerDown={() => editing?.dispatch({ type: "select", id: null })}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
    >
      {/* Los planos exportados suelen tener lineas negras y fondo transparente: sin una hoja
          blanca detras no se verian en el tema oscuro. `diagram-paper` acompaña con colores claros. */}
      <rect width={width} height={height} fill={background ? "white" : "var(--card)"} />
      {background && (
        <image
          href={background}
          width={width}
          height={height}
          opacity={definition.backgroundOpacity}
        />
      )}
      {editing && <Grid width={width} height={height} />}
      {definition.elements.map((el) => (
        <CanvasElement
          key={el.id}
          element={el}
          readings={el.tags.map(read)}
          nowMs={nowMs}
          selected={editing?.selectedId === el.id}
          onOpen={onOpen}
          editing={editing}
          onBegin={begin}
        />
      ))}
    </svg>
  );
}

function Grid({ width, height }: { width: number; height: number }) {
  return (
    <>
      <defs>
        <pattern id="diagram-grid" width={50} height={50} patternUnits="userSpaceOnUse">
          <path d="M50 0H0V50" fill="none" stroke="var(--muted-foreground)" strokeOpacity={0.25} />
        </pattern>
      </defs>
      <rect width={width} height={height} fill="url(#diagram-grid)" pointerEvents="none" />
    </>
  );
}

function CanvasElement({
  element,
  readings,
  nowMs,
  selected,
  onOpen,
  editing,
  onBegin,
}: {
  element: DiagramElement;
  readings: TagReading[];
  nowMs: number;
  selected: boolean;
  onOpen?: (element: DiagramElement) => void;
  editing?: CanvasEditing;
  onBegin: (e: React.PointerEvent, el: DiagramElement, mode: "move" | "resize") => void;
}) {
  const { t } = useTranslation();
  const kind = kindOf(element.type);
  const state = worstState(readings);
  const { x, y, w, h } = element;
  const opens = !editing && onOpen !== undefined && readings.length > 0;
  const interactive = opens || editing !== undefined;

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (opens && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      onOpen(element);
    }
    if (!editing) return;
    const arrow = ARROWS[e.key];
    if (arrow) {
      e.preventDefault();
      const [dx, dy] = arrow;
      editing.dispatch({
        type: "move",
        id: element.id,
        x: x + dx,
        y: y + dy,
        key: `keys-${element.id}`,
      });
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      editing.dispatch({ type: "remove", id: element.id });
    } else if (e.key === "Enter") {
      editing.dispatch({ type: "select", id: element.id });
    }
  };

  const values = readings.map((r) => `${formatReading(r)} ${r.unit ?? ""}`.trim()).join(", ");
  return (
    <g
      transform={`translate(${String(x)} ${String(y)})`}
      role={interactive ? "button" : undefined}
      tabIndex={interactive ? 0 : undefined}
      aria-label={
        interactive
          ? [element.label || t(kind.labelKey), values, state && t(`diagrams.state.${state}`)]
              .filter(Boolean)
              .join(" · ")
          : undefined
      }
      data-state={state ?? undefined}
      className="diagram-element"
      style={{ cursor: editing ? "move" : opens ? "pointer" : undefined }}
      onClick={
        opens
          ? () => {
              onOpen(element);
            }
          : undefined
      }
      onKeyDown={interactive ? onKeyDown : undefined}
      onPointerDown={(e) => {
        onBegin(e, element, "move");
      }}
    >
      {state === "alarm" && (
        <rect
          className="diagram-alarm-ring"
          x={-7}
          y={-7}
          width={w + 14}
          height={h + 14}
          rx={13}
          fill="none"
          stroke="var(--destructive)"
          strokeWidth={5}
        />
      )}
      <kind.Render element={element} readings={readings} state={state} nowMs={nowMs} />
      <rect
        className="diagram-focus"
        x={-4}
        y={-4}
        width={w + 8}
        height={h + 8}
        rx={10}
        fill="none"
        stroke="var(--ring)"
        strokeWidth={3}
        data-selected={selected || undefined}
      />
      {selected && (
        <rect
          x={w - 9}
          y={h - 9}
          width={18}
          height={18}
          rx={3}
          fill="var(--ring)"
          stroke="var(--background)"
          strokeWidth={2}
          style={{ cursor: "nwse-resize" }}
          data-testid="resize-handle"
          onPointerDown={(e) => {
            onBegin(e, element, "resize");
          }}
        />
      )}
    </g>
  );
}
