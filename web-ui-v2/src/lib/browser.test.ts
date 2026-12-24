import { afterEach, describe, expect, it, vi } from "vitest";
import { copyText, createId } from "./browser";

afterEach(() => vi.unstubAllGlobals());

describe("sin https", () => {
  it("genera identificadores distintos", () => {
    expect(crypto.randomUUID).toBeUndefined();
    expect(createId()).toMatch(/^[0-9a-f]{32}$/);
    expect(createId()).not.toBe(createId());
  });

  it("copia el texto y limpia lo que agrego a la pagina", async () => {
    vi.stubGlobal("navigator", { clipboard: undefined });
    let copied = "";
    document.execCommand = vi.fn(() => {
      copied = (document.activeElement as HTMLTextAreaElement).value;
      return true;
    });
    await copyText("hola");
    expect(copied).toBe("hola");
    expect(document.querySelector("textarea")).toBeNull();
  });
});
