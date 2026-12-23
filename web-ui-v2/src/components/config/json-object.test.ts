import { describe, expect, it } from "vitest";
import { applyMergePatch, mergePatchBetween, parseJsonObject } from "./json-object";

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

describe("mergePatchBetween", () => {
  it("devuelve solo las diferencias, y aplicarlas reproduce el destino", () => {
    const before = { keep: { n: null }, t: { a: 1, b: 2 }, list: [{ a: 1 }], gone: true };
    const after = { keep: { n: null }, t: { a: 1, b: 3 }, list: [{ a: 2 }], extra: { k: 1 } };
    const patch = mergePatchBetween(before, after);
    expect(patch).toEqual({ t: { b: 3 }, list: [{ a: 2 }], gone: null, extra: { k: 1 } });
    expect(applyMergePatch(before, patch)).toEqual(after);
  });

  it("no hay diferencia por el orden de las claves", () => {
    expect(mergePatchBetween({ a: [{ x: 1, y: 2 }] }, { a: [{ y: 2, x: 1 }] })).toEqual({});
  });
});

describe("parseJsonObject", () => {
  it("solo acepta un objeto", () => {
    expect(parseJsonObject('{"a":1}')).toEqual({ a: 1 });
    for (const text of ["{a:1}", "[1]", "null", "3", ""]) expect(parseJsonObject(text)).toBeNull();
  });
});
