import { describe, expect, it } from "vitest";
import { applyMergePatch, mergeThreeWay, parseJsonObject, setAtPath } from "./json-object";

describe("applyMergePatch", () => {
  it("cambia lo indicado, borra con null y conserva el resto sin tocar el original", () => {
    const target = { a: { x: 1, y: 2 }, b: [1, 2], c: null };
    expect(applyMergePatch(target, { a: { x: null, z: 3 }, b: [9] })).toEqual({
      a: { y: 2, z: 3 },
      b: [9],
      c: null,
    });
    expect(target).toEqual({ a: { x: 1, y: 2 }, b: [1, 2], c: null });
  });

  it("reemplaza lo que no era un objeto", () => {
    expect(applyMergePatch({ a: null }, { a: { x: 1 } })).toEqual({ a: { x: 1 } });
  });
});

describe("mergeThreeWay", () => {
  it("junta los cambios que no se pisan, incluidas altas, bajas y null", () => {
    const base = { t: { host: "a", port: 1 }, gone: 1, dropped: 2, same: [1] };
    const central = { t: { host: "a", port: 2 }, dropped: 2, same: [1], added: { x: 1 } };
    const mine = { t: { host: "b", port: 1 }, gone: 1, same: [1], explicit: null };
    expect(mergeThreeWay(base, central, mine)).toEqual({
      merged: { t: { host: "b", port: 2 }, same: [1], added: { x: 1 }, explicit: null },
      conflicts: [],
    });
  });

  it("nombra cada ruta que ambos cambiaron distinto, y las listas cuentan enteras", () => {
    const base = { t: { host: "a" }, automations: [{ id: 1 }], z: 1 };
    const central = { t: { host: "b" }, automations: [{ id: 1 }, { id: 2 }] };
    const mine = { t: { host: "c" }, automations: [{ id: 9 }], z: 3 };
    expect(mergeThreeWay(base, central, mine).conflicts).toEqual([
      { path: ["t", "host"], central: "b", mine: "c" },
      { path: ["automations"], central: [{ id: 1 }, { id: 2 }], mine: [{ id: 9 }] },
      { path: ["z"], central: undefined, mine: 3 },
    ]);
  });

  it("el mismo cambio de los dos no es un conflicto", () => {
    expect(mergeThreeWay({ a: [1], b: 1 }, { a: [2] }, { a: [2] })).toEqual({
      merged: { a: [2] },
      conflicts: [],
    });
  });

  it("si ambos agregan el mismo objeto, compara por dentro", () => {
    expect(mergeThreeWay({}, { t: { a: 1, k: 1 } }, { t: { b: 2, k: 2 } })).toEqual({
      merged: { t: { a: 1, b: 2, k: 2 } },
      conflicts: [{ path: ["t", "k"], central: 1, mine: 2 }],
    });
  });
});

describe("setAtPath", () => {
  it("cambia una sola ruta; undefined la quita", () => {
    const root = { t: { a: 1, b: 2 }, c: 3 };
    expect(setAtPath(root, ["t", "a"], null)).toEqual({ t: { a: null, b: 2 }, c: 3 });
    expect(setAtPath(root, ["t", "a"], undefined)).toEqual({ t: { b: 2 }, c: 3 });
    expect(root).toEqual({ t: { a: 1, b: 2 }, c: 3 });
  });
});

describe("parseJsonObject", () => {
  it("solo acepta un objeto", () => {
    expect(parseJsonObject('{"a":1}')).toEqual({ a: 1 });
    for (const text of ["{a:1}", "[1]", "null", "3", ""]) expect(parseJsonObject(text)).toBeNull();
  });
});
