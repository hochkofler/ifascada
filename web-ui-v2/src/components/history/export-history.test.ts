import { describe, it, expect } from "vitest";
import {
  fetchHistoryRange,
  HISTORY_PAGE_SIZE,
  HISTORY_EXPORT_MAX_ROWS,
  excelDateFormat,
  buildHistorySheet,
  buildCompareSheet,
  exportHistory,
  exportHistoryCompare,
  exportOutcomeMessage,
} from "./export-history";
import { alignHistories } from "./align-history";
import { readValueLabels } from "@/lib/value-labels";
import type { TagHistory } from "@/lib/api-client";
import type { SheetData } from "write-excel-file/browser";

function page(count: number, startIndex = 0): TagHistory[] {
  return Array.from({ length: count }, (_, i) => ({
    ts: new Date(Date.UTC(2026, 8, 1, 0, 0, startIndex + i)).toISOString(),
    site_code: "plant-a",
    edge_code: "prd01",
    tag_code: "tag_peso",
    value: `${String(startIndex + i)}.0000 g`,
    quality_status: "Good",
  }));
}

describe("fetchHistoryRange", () => {
  it("encadena paginas por offset hasta que una vuelve incompleta", async () => {
    const calls: number[] = [];
    const fetchPage = async (_tag: string, limit: number, offset: number) => {
      calls.push(offset);
      return offset === 0 ? page(limit, 0) : page(3, limit);
    };

    const result = await fetchHistoryRange("tag_peso", {}, fetchPage);

    expect(calls).toEqual([0, HISTORY_PAGE_SIZE]);
    expect(result.rows).toHaveLength(HISTORY_PAGE_SIZE + 3);
    expect(result.truncated).toBe(false);
  });

  it("para en el tope y avisa que quedo truncado", async () => {
    const fetchPage = async (_tag: string, limit: number) => page(limit, 0);

    const result = await fetchHistoryRange("tag_peso", {}, fetchPage);

    expect(result.rows).toHaveLength(HISTORY_EXPORT_MAX_ROWS);
    expect(result.truncated).toBe(true);
  });

  it("propaga el rango de fechas a cada pagina", async () => {
    const seen: (string | undefined)[] = [];
    const fetchPage = async (
      _tag: string,
      _limit: number,
      _offset: number,
      range?: { from?: string; to?: string }
    ) => {
      seen.push(range?.from);
      return page(1, 0);
    };

    await fetchHistoryRange("tag_peso", { from: "2026-09-01T00:00:00.000Z" }, fetchPage);

    expect(seen).toEqual(["2026-09-01T00:00:00.000Z"]);
  });
});

describe("excelDateFormat", () => {
  it("usa dia/mes/anio para un locale que escribe la fecha asi", () => {
    expect(excelDateFormat("es-BO")).toBe("dd/mm/yyyy hh:mm:ss");
  });

  it("usa mes/dia/anio para un locale que escribe la fecha asi", () => {
    expect(excelDateFormat("en-US")).toBe("mm/dd/yyyy hh:mm:ss");
  });
});

const LABELS = {
  tag: "Tag",
  ts: "Fecha y hora",
  value: "Peso",
  unit: "Unidad",
  quality: "Calidad",
  meaning: "Significado",
};

const headerOf = (sheet: SheetData) => sheet[0].map((c: unknown) => (c as { value: string }).value);

describe("buildHistorySheet", () => {
  it("encabeza la planilla con los titulos recibidos, empezando por el tag", () => {
    const sheet = buildHistorySheet([], LABELS, "es-BO");

    expect(headerOf(sheet)).toEqual(["Tag", "Fecha y hora", "Peso", "Unidad", "Calidad"]);
  });

  // El codigo va en cada fila y no solo en un titulo: sigue ahi si en Excel se ordena, se filtra
  // o se pegan dos exportaciones una debajo de la otra.
  it("cada fila lleva el codigo del tag exportado", () => {
    const sheet = buildHistorySheet(page(2, 0), LABELS, "es-BO");

    expect(sheet.slice(1).map((r) => (r[0] as { value: string }).value)).toEqual([
      "tag_peso",
      "tag_peso",
    ]);
  });

  it("agrega el significado cuando el tag tiene valores con nombre", () => {
    const rows = page(2, 0).map((r, i) => ({ ...r, value: i + 1 }));
    const labels = readValueLabels({ value_labels: { "1": "Comunica", "2": "Falla" } });

    const sheet = buildHistorySheet(rows, LABELS, "es-BO", labels);

    expect(headerOf(sheet)).toEqual([
      "Tag",
      "Fecha y hora",
      "Peso",
      "Unidad",
      "Calidad",
      "Significado",
    ]);
    expect(sheet.slice(1).map((r) => (r[5] as { value: string }).value)).toEqual([
      "Comunica",
      "Falla",
    ]);
  });

  it("escribe la marca de tiempo como celda Date tipada, no como texto", () => {
    const sheet = buildHistorySheet(page(1, 0), LABELS, "es-BO");

    const cell = sheet[1][1] as { value: Date; type: unknown; format: string };
    expect(cell.type).toBe(Date);
    expect(cell.value).toBeInstanceOf(Date);
    expect(cell.value.toISOString()).toBe("2026-09-01T00:00:00.000Z");
    expect(cell.format).toBe("dd/mm/yyyy hh:mm:ss");
  });

  it("separa el peso numerico de su unidad", () => {
    const sheet = buildHistorySheet(page(1, 7), LABELS, "es-BO");

    const peso = sheet[1][2] as { value: number; type: unknown };
    const unidad = sheet[1][3] as { value: string };
    expect(peso.type).toBe(Number);
    expect(peso.value).toBe(7);
    expect(unidad.value).toBe("g");
  });

  it("deja el peso vacio cuando el valor crudo no se puede parsear", () => {
    const rows = page(1, 0).map((r) => ({ ...r, value: "ERROR" }));

    const sheet = buildHistorySheet(rows, LABELS, "es-BO");

    expect((sheet[1][2] as { value: number | undefined }).value).toBeUndefined();
    expect((sheet[1][4] as { value: string }).value).toBe("Good");
  });
});

describe("buildCompareSheet", () => {
  const aligned = alignHistories([
    {
      tagCode: "tag_th_b01_temp",
      rows: [{ ...page(1, 0)[0], tag_code: "tag_th_b01_temp", value: "17.9 degC" }],
    },
    {
      tagCode: "tag_th_b01_vis",
      rows: [{ ...page(1, 0)[0], tag_code: "tag_th_b01_vis", value: 2 }],
    },
  ]);
  const columns = [
    { tagCode: "tag_th_b01_temp", labels: null },
    { tagCode: "tag_th_b01_vis", labels: readValueLabels({ value_labels: { "2": "Falla" } }) },
  ];

  it("una columna por tag, titulada con su codigo; el significado en una columna aparte", () => {
    const sheet = buildCompareSheet(aligned, columns, LABELS, "es-BO");

    expect(headerOf(sheet)).toEqual([
      "Fecha y hora",
      "tag_th_b01_temp (degC)",
      "tag_th_b01_vis",
      "tag_th_b01_vis · Significado",
    ]);
  });

  it("los valores de una misma fila son las lecturas que coincidieron en el tiempo", () => {
    const sheet = buildCompareSheet(aligned, columns, LABELS, "es-BO");

    expect(sheet).toHaveLength(2);
    expect(sheet[1].slice(1).map((c) => (c as { value: unknown }).value)).toEqual([
      17.9,
      2,
      "Falla",
    ]);
  });
});

describe("exportHistory", () => {
  function spyWriter() {
    const calls: { sheet: SheetData; fileName: string }[] = [];
    return {
      calls,
      write: async (sheet: SheetData, opts: { fileName: string }) => {
        calls.push({ sheet, fileName: opts.fileName });
      },
    };
  }

  const RANGE = { from: "2026-09-01T00:00:00.000Z", to: "2026-09-16T23:59:59.999Z" };

  it("exporta solo las filas seleccionadas sin volver a pedirle nada al central", async () => {
    const writer = spyWriter();
    let fetched = false;
    const fetchRange = async () => {
      fetched = true;
      return { rows: page(99, 0), truncated: false };
    };

    const result = await exportHistory({
      tagCode: "tag_peso",
      range: RANGE,
      selectedRows: page(2, 0),
      labels: LABELS,
      locale: "es-BO",
      fetchRange,
      writeFile: writer.write,
    });

    expect(fetched).toBe(false);
    expect(result.rowCount).toBe(2);
    expect(writer.calls[0].sheet).toHaveLength(3); // encabezado + 2 filas
  });

  it("trae todo el rango cuando no hay nada seleccionado", async () => {
    const writer = spyWriter();
    const fetchRange = async () => ({ rows: page(7, 0), truncated: true });

    const result = await exportHistory({
      tagCode: "tag_peso",
      range: RANGE,
      selectedRows: [],
      labels: LABELS,
      locale: "es-BO",
      fetchRange,
      writeFile: writer.write,
    });

    expect(result.rowCount).toBe(7);
    expect(result.truncated).toBe(true);
  });

  it("nombra el archivo con el tag y las fechas del rango", async () => {
    const writer = spyWriter();

    await exportHistory({
      tagCode: "tag_peso",
      range: RANGE,
      selectedRows: page(1, 0),
      labels: LABELS,
      locale: "es-BO",
      fetchRange: async () => ({ rows: [], truncated: false }),
      writeFile: writer.write,
    });

    expect(writer.calls[0].fileName).toBe("historico_tag_peso_2026-09-01_2026-09-16.xlsx");
  });
});

describe("exportHistoryCompare", () => {
  it("trae el rango de cada tag, los alinea y escribe una sola planilla", async () => {
    const calls: { sheet: SheetData; fileName: string }[] = [];
    const asked: string[] = [];
    const fetchRange = async (tagCode: string) => {
      asked.push(tagCode);
      return {
        rows: page(3, 0).map((r) => ({ ...r, tag_code: tagCode })),
        truncated: tagCode === "b",
      };
    };

    const result = await exportHistoryCompare({
      columns: [
        { tagCode: "a", labels: null },
        { tagCode: "b", labels: null },
      ],
      range: { from: "2026-09-01T00:00:00.000Z" },
      labels: LABELS,
      locale: "es-BO",
      fetchRange,
      writeFile: async (sheet, opts) => {
        calls.push({ sheet, fileName: opts.fileName });
      },
    });

    expect(asked).toEqual(["a", "b"]);
    expect(result).toEqual({ rowCount: 3, truncated: true });
    expect(calls[0].sheet).toHaveLength(4);
    expect(calls[0].fileName).toMatch(/^historico_a\+b_2026-09-01_\d{4}-\d{2}-\d{2}\.xlsx$/);
  });
});

describe("exportHistory sin datos", () => {
  it("no genera ningun archivo cuando el rango no trae filas", async () => {
    let wrote = false;
    const result = await exportHistory({
      tagCode: "tag_peso",
      range: {},
      selectedRows: [],
      labels: LABELS,
      locale: "es-BO",
      fetchRange: async () => ({ rows: [], truncated: false }),
      writeFile: async () => {
        wrote = true;
      },
    });

    expect(wrote).toBe(false);
    expect(result.rowCount).toBe(0);
  });
});

describe("exportOutcomeMessage", () => {
  it("avisa cuando no hubo nada que exportar", () => {
    expect(exportOutcomeMessage({ rowCount: 0, truncated: false })).toEqual({
      level: "warning",
      key: "history.exportEmpty",
    });
  });

  it("avisa cuando el rango excedio el tope y el archivo quedo incompleto", () => {
    expect(exportOutcomeMessage({ rowCount: 50000, truncated: true })).toEqual({
      level: "warning",
      key: "history.exportTruncated",
    });
  });

  it("confirma la exportacion normal", () => {
    expect(exportOutcomeMessage({ rowCount: 12, truncated: false })).toEqual({
      level: "success",
      key: "history.exportDone",
    });
  });
});
