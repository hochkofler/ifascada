import type { DiagramDefinition, DiagramElement } from "./diagram-model";

/** Estado del editor. Puro: la UI solo despacha, y deshacer es volver a una definicion previa. */
export interface EditorState {
  definition: DiagramDefinition;
  past: DiagramDefinition[];
  selectedId: string | null;
  /** Clave del ultimo cambio: los seguidos con la misma clave son UN paso de deshacer (un
   *  arrastre entero, o escribir una palabra). */
  lastKey: string | null;
}

export type EditorAction =
  | { type: "select"; id: string | null }
  | { type: "add"; element: DiagramElement; toBack?: boolean }
  | { type: "patch"; id: string; patch: Partial<DiagramElement>; key: string }
  | { type: "move"; id: string; x: number; y: number; key: string }
  | { type: "resize"; id: string; w: number; h: number; key: string }
  | { type: "remove"; id: string }
  | { type: "duplicate"; id: string; newId: string }
  | { type: "canvas"; patch: Partial<Omit<DiagramDefinition, "elements">>; key: string }
  | { type: "undo" };

const MAX_UNDO = 100;
export const GRID = 10;
export const MIN_SIZE = 30;

export const snap = (v: number) => Math.round(v / GRID) * GRID;
const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));

export function initEditor(definition: DiagramDefinition): EditorState {
  return { definition, past: [], selectedId: null, lastKey: null };
}

function commit(
  state: EditorState,
  definition: DiagramDefinition,
  key: string | null = null
): EditorState {
  const merge = key !== null && key === state.lastKey;
  return {
    ...state,
    definition,
    past: merge ? state.past : [...state.past, state.definition].slice(-MAX_UNDO),
    lastKey: key,
  };
}

function update(
  def: DiagramDefinition,
  id: string,
  fn: (e: DiagramElement) => DiagramElement
): DiagramDefinition {
  return { ...def, elements: def.elements.map((e) => (e.id === id ? fn(e) : e)) };
}

/** Deja el elemento adentro del lienzo: uno afuera no se puede volver a agarrar. */
function fit(e: DiagramElement, def: DiagramDefinition): DiagramElement {
  const w = clamp(e.w, MIN_SIZE, def.width);
  const h = clamp(e.h, MIN_SIZE, def.height);
  return { ...e, w, h, x: clamp(e.x, 0, def.width - w), y: clamp(e.y, 0, def.height - h) };
}

export function editorReducer(state: EditorState, action: EditorAction): EditorState {
  const def = state.definition;
  switch (action.type) {
    case "select":
      return { ...state, selectedId: action.id, lastKey: null };
    case "add": {
      const el = fit(action.element, def);
      const elements = action.toBack ? [el, ...def.elements] : [...def.elements, el];
      return { ...commit(state, { ...def, elements }), selectedId: el.id };
    }
    case "patch":
      return commit(
        state,
        update(def, action.id, (e) => ({ ...e, ...action.patch })),
        action.key
      );
    case "move": {
      const el = def.elements.find((e) => e.id === action.id);
      if (!el) return state;
      const next = fit({ ...el, x: snap(action.x), y: snap(action.y) }, def);
      // Un clic sin mover no ensucia el plano ni agrega un paso de deshacer.
      if (next.x === el.x && next.y === el.y) return state;
      return commit(
        state,
        update(def, el.id, () => next),
        action.key
      );
    }
    case "resize": {
      const el = def.elements.find((e) => e.id === action.id);
      if (!el) return state;
      const w = clamp(snap(action.w), MIN_SIZE, def.width - el.x);
      const h = clamp(snap(action.h), MIN_SIZE, def.height - el.y);
      if (w === el.w && h === el.h) return state;
      return commit(
        state,
        update(def, el.id, (e) => ({ ...e, w, h })),
        action.key
      );
    }
    case "remove":
      return {
        ...commit(state, { ...def, elements: def.elements.filter((e) => e.id !== action.id) }),
        selectedId: null,
      };
    case "duplicate": {
      const el = def.elements.find((e) => e.id === action.id);
      if (!el) return state;
      const copy = fit({ ...el, id: action.newId, x: el.x + 2 * GRID, y: el.y + 2 * GRID }, def);
      return {
        ...commit(state, { ...def, elements: [...def.elements, copy] }),
        selectedId: copy.id,
      };
    }
    case "canvas": {
      const next = { ...def, ...action.patch };
      return commit(
        state,
        { ...next, elements: next.elements.map((e) => fit(e, next)) },
        action.key
      );
    }
    case "undo": {
      const previous = state.past.at(-1);
      if (!previous) return state;
      const stillThere = previous.elements.some((e) => e.id === state.selectedId);
      return {
        definition: previous,
        past: state.past.slice(0, -1),
        selectedId: stillThere ? state.selectedId : null,
        lastKey: null,
      };
    }
  }
}
