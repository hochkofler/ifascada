import type { TagHistory } from "@/lib/api-client";

/**
 * Lecturas de dos tags "coinciden" si las separa menos que esto.
 *
 * Medido contra el PLC de termohigrometros (th-mp01) y el simulador: los tags de un mismo ciclo
 * de lectura llegan con menos de 1 ms entre si, y entre un ciclo y el siguiente pasan ~6 s. Un
 * segundo junta todo lo del mismo ciclo sin acercarse a mezclar dos ciclos.
 */
export const ALIGN_TOLERANCE_MS = 1000;

export interface AlignedRow {
  rowKey: string;
  /** El `ts` de la lectura mas reciente de la fila. */
  ts: string;
  /** `tag_code` -> valor crudo. Un tag sin lectura en ese instante no tiene clave. */
  values: Record<string, unknown>;
}

/**
 * Junta el historico de varios tags en filas por instante de recoleccion.
 *
 * Recorre todas las lecturas de la mas reciente a la mas antigua; una lectura entra en la fila
 * abierta si cae dentro de la tolerancia y ese tag todavia no tiene valor en ella, si no abre una
 * nueva. Lo que no coincide con nada queda en su propia fila con huecos en los otros tags: se ve
 * que no coincidio, en vez de desaparecer.
 */
export function alignHistories(
  series: readonly { tagCode: string; rows: readonly TagHistory[] }[],
  toleranceMs: number = ALIGN_TOLERANCE_MS
): AlignedRow[] {
  const samples = series
    .flatMap(({ tagCode, rows }) =>
      rows.map((row) => ({ tagCode, ts: row.ts, ms: Date.parse(row.ts), value: row.value }))
    )
    .filter((s) => !Number.isNaN(s.ms))
    .sort((a, b) => b.ms - a.ms);

  const out: AlignedRow[] = [];
  let anchorMs = Number.NaN;
  for (const s of samples) {
    const open = out.at(-1);
    if (open && anchorMs - s.ms <= toleranceMs && !(s.tagCode in open.values)) {
      open.values[s.tagCode] = s.value;
    } else {
      anchorMs = s.ms;
      out.push({ rowKey: `${s.ts}#${String(out.length)}`, ts: s.ts, values: { [s.tagCode]: s.value } });
    }
  }
  return out;
}
