import { describe, it, expect } from "vitest";
import { contextFromSearch, mergeContextIntoSearch } from "./context-url";

describe("contextFromSearch", () => {
  it("lee el contexto de la query string", () => {
    expect(contextFromSearch("?site=plant-a&line=L1&edge=th-mp01")).toEqual({
      site: "plant-a",
      line: "L1",
      edge: "th-mp01",
    });
  });
  it("ignora parametros ajenos y vacios", () => {
    expect(contextFromSearch("?site=&tag=x&area=A")).toEqual({ area: "A" });
  });
  it("sin query string devuelve vacio", () => {
    expect(contextFromSearch("")).toEqual({});
  });
});

describe("mergeContextIntoSearch", () => {
  const ctx = { site: "plant-a", line: "", area: "", cell: "", edge: "th-mp01" };

  it("escribe los niveles con valor y quita los vacios", () => {
    expect(mergeContextIntoSearch({ line: "viejo" }, ctx)).toEqual({
      site: "plant-a",
      edge: "th-mp01",
    });
  });
  it("conserva los parametros propios de cada pagina", () => {
    expect(mergeContextIntoSearch({ tag: "tag_th_b01_temp" }, ctx)).toEqual({
      tag: "tag_th_b01_temp",
      site: "plant-a",
      edge: "th-mp01",
    });
  });
});

describe("la página de configuración usa ?edge= para sí misma", () => {
  const ctx = { site: "plant-a", line: "", area: "", cell: "", edge: "" };

  it("el contexto no borra ni pisa el edge elegido en /config", () => {
    expect(mergeContextIntoSearch({ edge: "th-mp01" }, ctx, "/config")).toEqual({
      edge: "th-mp01",
      site: "plant-a",
    });
  });
  it("ese edge no se toma como filtro de contexto al abrir el link", () => {
    expect(contextFromSearch("?edge=th-mp01&site=plant-a", "/config")).toEqual({
      site: "plant-a",
    });
  });
});
