import { describe, expect, it } from "vitest";
import { definitionSchema, emptyDefinition, type DiagramElement } from "./diagram-model";
import { editorReducer, initEditor, type EditorAction, type EditorState } from "./editor-state";

const el = (id: string, patch: Partial<DiagramElement> = {}): DiagramElement => ({
  id,
  type: "sensor",
  x: 100,
  y: 100,
  w: 200,
  h: 100,
  label: "",
  tags: [],
  ...patch,
});
const run = (s: EditorState, ...actions: EditorAction[]) => actions.reduce(editorReducer, s);
const start = () => initEditor({ ...emptyDefinition(), elements: [el("a")] });

describe("editorReducer", () => {
  it("un arrastre entero se deshace de una vez y vuelve a la definicion original", () => {
    const s0 = start();
    const s = run(
      s0,
      { type: "move", id: "a", x: 123, y: 100, key: "drag-1" },
      { type: "move", id: "a", x: 188, y: 142, key: "drag-1" }
    );
    expect(s.definition.elements[0]).toMatchObject({ x: 190, y: 140 });
    expect(run(s, { type: "undo" }).definition).toBe(s0.definition);
  });
  it("un clic sin mover no cuenta como cambio", () => {
    const s0 = start();
    expect(run(s0, { type: "move", id: "a", x: 101, y: 99, key: "k" }).definition).toBe(
      s0.definition
    );
  });
  it("no deja sacar ni agrandar un elemento fuera del lienzo", () => {
    const s = run(start(), { type: "move", id: "a", x: 9999, y: -50, key: "k" });
    expect(s.definition.elements[0]).toMatchObject({ x: 1400, y: 0 });
    const r = run(start(), { type: "resize", id: "a", w: 9999, h: 1, key: "k" });
    expect(r.definition.elements[0]).toMatchObject({ w: 1500, h: 30 });
  });
  it("achicar el lienzo por una imagen nueva recoloca los elementos", () => {
    const s = run(initEditor({ ...emptyDefinition(), elements: [el("a", { y: 800 })] }), {
      type: "canvas",
      patch: { height: 400 },
      key: "bg",
    });
    expect(s.definition.elements[0].y).toBe(300);
  });
  it("una zona nueva va al fondo, y deshacer un alta limpia la seleccion", () => {
    const s = run(start(), { type: "add", element: el("z"), toBack: true });
    expect(s.definition.elements.map((e) => e.id)).toEqual(["z", "a"]);
    expect(s.selectedId).toBe("z");
    expect(run(s, { type: "undo" }).selectedId).toBeNull();
  });
});

describe("definitionSchema", () => {
  it("conserva tipos y campos que esta version no conoce", () => {
    const raw = {
      schema: 9,
      width: 10,
      height: 10,
      backgroundOpacity: 1,
      nuevo: true,
      elements: [{ ...el("f"), type: "flow", path: [[0, 0]] }],
    };
    expect(definitionSchema.parse(raw)).toEqual(raw);
  });
});
