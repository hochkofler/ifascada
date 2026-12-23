import { describe, it, expect } from "vitest";
import { activeSites, dedupeByCode } from "./context-options";

describe("dedupeByCode", () => {
  // Caso real: /api/context/cells?site=plant-a devuelve dos celdas `cell-main` con nombres
  // distintos, y React tiraba "Encountered two children with the same key".
  it("descarta la segunda opcion con el mismo codigo", () => {
    const out = dedupeByCode([
      { code: "cell-main", name: "Cell Main" },
      { code: "cell-main", name: "main" },
    ]);
    expect(out).toEqual([{ code: "cell-main", name: "Cell Main" }]);
  });

  it("conserva la primera, no la ultima", () => {
    const out = dedupeByCode([
      { code: "x", name: "primera" },
      { code: "x", name: "segunda" },
    ]);
    expect(out[0].name).toBe("primera");
  });

  it("deja intacta una lista sin duplicados", () => {
    const input = [
      { code: "a", name: "A" },
      { code: "b", name: "B" },
    ];
    expect(dedupeByCode(input)).toEqual(input);
  });

  it("tolera la lista vacia", () => {
    expect(dedupeByCode([])).toEqual([]);
  });
});

describe("activeSites", () => {
  const NOW = Date.parse("2026-10-30T15:00:00Z");
  const site = (site_code: string, ts: string) => ({ site_code, ts });

  it("ofrece solo los sitios con algun dato en la ultima semana", () => {
    const out = activeSites(
      [site("plant-a", "2026-10-30T14:00:00Z"), site("dt-site-1", "2026-09-01T00:00:00Z")],
      NOW
    );
    expect(out).toEqual(["plant-a"]);
  });

  it("basta un tag reciente para que el sitio cuente", () => {
    const out = activeSites(
      [site("plant-a", "2026-09-01T00:00:00Z"), site("plant-a", "2026-10-29T00:00:00Z")],
      NOW
    );
    expect(out).toEqual(["plant-a"]);
  });

  it("si ningun sitio tiene datos recientes, ofrece todos: mejor algo que una lista vacia", () => {
    const out = activeSites(
      [site("b", "2026-09-01T00:00:00Z"), site("a", "2026-09-02T00:00:00Z")],
      NOW
    );
    expect(out).toEqual(["a", "b"]);
  });
});
