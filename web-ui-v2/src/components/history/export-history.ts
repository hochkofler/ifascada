import type { Row, SheetData } from "write-excel-file/browser";
import { fetchTagHistory, type TagHistory, type TagHistoryRange } from "@/lib/api-client";
import { parseValueWithUnit } from "@/lib/value-formatting";
import { describeValue, type ValueLabels } from "@/lib/value-labels";
import { alignHistories, type AlignedRow } from "./align-history";

/** `get_tag_history` clampa `limit` a 5000 (crates/central-server/src/api.rs), asi que una
 *  exportacion de un rango largo necesita varias vueltas por `offset`. */
export const HISTORY_PAGE_SIZE = 5000;

/** Tope duro de la exportacion. Sin esto, un rango mal elegido sobre un tag de bascula que
 *  emite `on_message` puede pedirle a central decenas de paginas seguidas. */
export const HISTORY_EXPORT_MAX_ROWS = 50000;

type FetchPage = (
  tagCode: string,
  limit: number,
  offset: number,
  range?: TagHistoryRange
) => Promise<TagHistory[]>;

/**
 * Trae todo el historico de un tag dentro de un rango, encadenando paginas por `offset`.
 *
 * Corta cuando una pagina vuelve incompleta (no hay mas datos) o cuando se alcanza
 * `HISTORY_EXPORT_MAX_ROWS`, y en ese segundo caso devuelve `truncated: true` para que la UI
 * pueda avisarle al operador que el archivo no cubre todo lo que pidio.
 */
export async function fetchHistoryRange(
  tagCode: string,
  range: TagHistoryRange,
  fetchPage: FetchPage = fetchTagHistory
): Promise<{ rows: TagHistory[]; truncated: boolean }> {
  const rows: TagHistory[] = [];

  while (rows.length < HISTORY_EXPORT_MAX_ROWS) {
    const limit = Math.min(HISTORY_PAGE_SIZE, HISTORY_EXPORT_MAX_ROWS - rows.length);
    const pageRows = await fetchPage(tagCode, limit, rows.length, range);
    rows.push(...pageRows);
    if (pageRows.length < limit) {
      return { rows, truncated: false };
    }
  }

  return { rows, truncated: true };
}

/**
 * Formato de fecha para las celdas del `.xlsx`, derivado del locale de la maquina.
 *
 * write-excel-file exige un `format` explicito en toda celda `Date` y solo acepta la cadena de
 * formato -- el `formatId` de los formatos nativos de Excel, que serian los que siguen la
 * configuracion regional por si solos, esta comentado en su README y no existe en el codigo.
 * Asi que el orden dia/mes lo resolvemos aca, preguntandole a `Intl` como escribe la fecha el
 * locale del navegador. El resultado es el mismo que buscaba el pedido: el operador ve la fecha
 * como la escribe su maquina, no como la escribiria un servidor en otro pais.
 */
export function excelDateFormat(locale: string = navigator.language): string {
  const parts = new Intl.DateTimeFormat(locale).formatToParts(new Date(Date.UTC(2026, 0, 2)));
  const monthFirst = parts.find((p) => p.type === "day" || p.type === "month")?.type === "month";
  return monthFirst ? "mm/dd/yyyy hh:mm:ss" : "dd/mm/yyyy hh:mm:ss";
}

export type HistorySheetLabels = {
  tag: string;
  ts: string;
  value: string;
  unit: string;
  quality: string;
  meaning: string;
};

const headerRow = (titles: string[]): Row =>
  titles.map((value) => ({ value, type: String, fontWeight: "bold" as const }));

/**
 * Arma la planilla con celdas tipadas: la marca de tiempo como `Date` y el peso como `Number`,
 * no como texto. Eso es lo que hace que Excel los muestre segun la configuracion regional de la
 * maquina y que se puedan ordenar y promediar sin convertir nada a mano.
 *
 * El peso llega del central como valor compuesto (`"0.8136 g"` o `{"value":...,"unit":"g"}`), asi
 * que se parte en numero y unidad; si no se puede parsear, la celda queda vacia en vez de
 * ensuciar una columna numerica con texto.
 *
 * La primera columna es el codigo del tag, repetido en cada fila: el archivo tiene que decir de
 * que equipo son los datos aunque se lo ordene, se lo filtre o se lo pegue junto a otro. Si el
 * tag tiene valores con nombre (ver lib/value-labels.ts), se agrega su significado al final.
 */
export function buildHistorySheet(
  rows: TagHistory[],
  labels: HistorySheetLabels,
  locale?: string,
  valueLabels: ValueLabels | null = null
): SheetData {
  const dateFormat = excelDateFormat(locale);
  const titles = [labels.tag, labels.ts, labels.value, labels.unit, labels.quality];
  if (valueLabels) titles.push(labels.meaning);

  const body: Row[] = rows.map((row) => {
    const parsed = parseValueWithUnit(row.value);
    const cells: Row = [
      { value: row.tag_code, type: String },
      { value: new Date(row.ts), type: Date, format: dateFormat },
      { value: parsed?.number, type: Number },
      { value: parsed?.unit ?? undefined, type: String },
      { value: row.quality_status, type: String },
    ];
    if (valueLabels) {
      cells.push({ value: describeValue(row.value, valueLabels) ?? undefined, type: String });
    }
    return cells;
  });

  return [headerRow(titles), ...body];
}

/** Un tag dentro de una comparacion: su codigo y, si los tiene, los nombres de sus valores. */
export type CompareColumn = { tagCode: string; labels: ValueLabels | null };

/**
 * Planilla de varios tags lado a lado: una fila por instante de recoleccion (ver
 * align-history.ts), una columna numerica por tag titulada con su codigo y su unidad, y una
 * columna de significado aparte para los tags que lo tengan -- separada para que la numerica
 * se pueda seguir graficando y promediando.
 */
export function buildCompareSheet(
  rows: AlignedRow[],
  columns: readonly CompareColumn[],
  labels: HistorySheetLabels,
  locale?: string
): SheetData {
  const dateFormat = excelDateFormat(locale);
  const titles = [labels.ts];
  for (const col of columns) {
    const unit = rows
      .map((r) => parseValueWithUnit(r.values[col.tagCode])?.unit)
      .find((u) => u != null);
    titles.push(unit ? `${col.tagCode} (${unit})` : col.tagCode);
    if (col.labels) titles.push(`${col.tagCode} · ${labels.meaning}`);
  }

  const body: Row[] = rows.map((row) => {
    const cells: Row = [{ value: new Date(row.ts), type: Date, format: dateFormat }];
    for (const col of columns) {
      const raw = row.values[col.tagCode];
      cells.push({ value: parseValueWithUnit(raw)?.number, type: Number });
      if (col.labels) {
        cells.push({ value: describeValue(raw, col.labels) ?? undefined, type: String });
      }
    }
    return cells;
  });

  return [headerRow(titles), ...body];
}

type WriteFile = (sheet: SheetData, options: { fileName: string }) => Promise<void>;

type ExportHistoryArgs = {
  tagCode: string;
  range: TagHistoryRange;
  selectedRows: TagHistory[];
  labels: HistorySheetLabels;
  /** Nombres de los valores del tag, si los tiene: agregan la columna de significado. */
  valueLabels?: ValueLabels | null;
  locale?: string;
  fetchRange?: typeof fetchHistoryRange;
  writeFile?: WriteFile;
};

/** `2026-09-01T00:00:00.000Z` -> `2026-09-01`, para el nombre del archivo. */
function dayPart(iso: string | undefined, fallback: string): string {
  return iso ? iso.slice(0, 10) : fallback;
}

/** Carga diferida: el build de navegador de write-excel-file arrastra un Web Worker, y no tiene
 *  sentido pagarlo en el bundle inicial de una pantalla que casi siempre solo se mira. */
async function downloadXlsx(sheet: SheetData, { fileName }: { fileName: string }): Promise<void> {
  const writeXlsxFile = (await import("write-excel-file/browser")).default;
  await writeXlsxFile(sheet).toFile(fileName);
}

/**
 * Genera y descarga el `.xlsx` del historico de un tag.
 *
 * Si el operador tildo filas, exporta exactamente esas: ya las tiene en pantalla y volver a
 * pedirselas a central seria tanto mas lento como potencialmente distinto (el historico de una
 * bascula sigue creciendo mientras se lo mira). Sin seleccion, recorre todo el rango.
 */
export async function exportHistory({
  tagCode,
  range,
  selectedRows,
  labels,
  valueLabels = null,
  locale,
  fetchRange = fetchHistoryRange,
  writeFile = downloadXlsx,
}: ExportHistoryArgs): Promise<{ rowCount: number; truncated: boolean }> {
  const { rows, truncated } =
    selectedRows.length > 0
      ? { rows: selectedRows, truncated: false }
      : await fetchRange(tagCode, range);

  // Sin filas no se escribe nada: un .xlsx con solo el encabezado parece un export exitoso y
  // manda al operador a buscar el problema en Excel en vez de en el rango que eligio.
  if (rows.length === 0) {
    return { rowCount: 0, truncated: false };
  }

  const today = new Date().toISOString().slice(0, 10);
  const fileName = `historico_${tagCode}_${dayPart(range.from, "inicio")}_${dayPart(range.to, today)}.xlsx`;

  await writeFile(buildHistorySheet(rows, labels, locale, valueLabels), { fileName });

  return { rowCount: rows.length, truncated };
}

/**
 * Exporta varios tags comparados: trae el rango completo de cada uno, los alinea por instante de
 * recoleccion y escribe una sola planilla. Queda `truncated` si alguno de los tags toco el tope.
 */
export async function exportHistoryCompare({
  columns,
  range,
  labels,
  locale,
  fetchRange = fetchHistoryRange,
  writeFile = downloadXlsx,
}: {
  columns: readonly CompareColumn[];
  range: TagHistoryRange;
  labels: HistorySheetLabels;
  locale?: string;
  fetchRange?: (tagCode: string, range: TagHistoryRange) => ReturnType<typeof fetchHistoryRange>;
  writeFile?: WriteFile;
}): Promise<ExportOutcome> {
  const fetched = await Promise.all(columns.map((c) => fetchRange(c.tagCode, range)));
  const rows = alignHistories(
    columns.map((c, i) => ({ tagCode: c.tagCode, rows: fetched[i].rows }))
  );
  const truncated = fetched.some((f) => f.truncated);
  if (rows.length === 0) return { rowCount: 0, truncated: false };

  const today = new Date().toISOString().slice(0, 10);
  const codes = columns.map((c) => c.tagCode).join("+");
  const fileName = `historico_${codes}_${dayPart(range.from, "inicio")}_${dayPart(range.to, today)}.xlsx`;

  await writeFile(buildCompareSheet(rows, columns, labels, locale), { fileName });
  return { rowCount: rows.length, truncated };
}

export type ExportOutcome = { rowCount: number; truncated: boolean };

/** Traduce el resultado de `exportHistory` al aviso que corresponde mostrarle al operador. */
export function exportOutcomeMessage({ rowCount, truncated }: ExportOutcome): {
  level: "success" | "warning";
  key: string;
} {
  if (rowCount === 0) return { level: "warning", key: "history.exportEmpty" };
  if (truncated) return { level: "warning", key: "history.exportTruncated" };
  return { level: "success", key: "history.exportDone" };
}
