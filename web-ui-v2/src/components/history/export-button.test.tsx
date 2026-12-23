import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@/lib/i18n";
import { ExportButton } from "./export-button";
import type { HistoryRow } from "./history-columns";

const ROW: HistoryRow = {
  ts: "2026-09-01T00:00:00.000Z",
  site_code: "plant-a",
  edge_code: "prd01",
  tag_code: "tag_peso",
  value: "0.8136 g",
  quality_status: "Good",
  unit: "g",
  rowKey: "tag_peso-2026-09-01T00:00:00.000Z-0",
};

describe("ExportButton", () => {
  it("queda deshabilitado mientras no haya un tag elegido", () => {
    render(<ExportButton tagCode="" range={{}} selectedRows={[]} />);

    expect(screen.getByRole("button", { name: "Exportar" })).toBeDisabled();
  });

  it("le pasa al exportador el tag, el rango y las filas tildadas", async () => {
    const seen: unknown[] = [];
    render(
      <ExportButton
        tagCode="tag_peso"
        range={{ from: "2026-09-01T00:00:00.000Z" }}
        selectedRows={[ROW]}
        exportFn={async (args) => {
          seen.push(args);
          return { rowCount: 1, truncated: false };
        }}
      />
    );

    await userEvent.click(screen.getByRole("button", { name: "Exportar" }));

    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      tagCode: "tag_peso",
      range: { from: "2026-09-01T00:00:00.000Z" },
      selectedRows: [ROW],
      labels: { tag: "Tag" },
    });
  });

  it("con tags comparados exporta la comparacion, no el tag solo", async () => {
    const single: unknown[] = [];
    const compared: unknown[] = [];
    const columns = [
      { tagCode: "a", labels: null },
      { tagCode: "b", labels: null },
    ];
    render(
      <ExportButton
        tagCode="a"
        range={{}}
        selectedRows={[]}
        compareColumns={columns}
        exportFn={async (args) => {
          single.push(args);
          return { rowCount: 1, truncated: false };
        }}
        compareFn={async (args) => {
          compared.push(args);
          return { rowCount: 1, truncated: false };
        }}
      />
    );

    await userEvent.click(screen.getByRole("button", { name: "Exportar" }));

    expect(single).toHaveLength(0);
    expect(compared[0]).toMatchObject({ columns });
  });
});
