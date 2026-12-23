import type { FormValues } from "./form-rules";
import type { JsonConflict } from "./json-object";

/** Un campo del formulario que la persona y otra cambiaron distinto. */
export type FieldConflict = { field: string; central: string; mine: string };
export type Conflict = FieldConflict | JsonConflict;

export const conflictId = (conflict: Conflict) =>
  "field" in conflict ? conflict.field : JSON.stringify(conflict.path);

/**
 * Pone lo escrito sobre los valores actuales del central. En los conflictos queda lo escrito, y
 * es quien llama el que debe impedir guardar hasta que se elija.
 */
export function rebaseValues(
  before: FormValues,
  central: FormValues,
  written: FormValues
): { values: FormValues; conflicts: FieldConflict[] } {
  const values = { ...central };
  const conflicts: FieldConflict[] = [];
  for (const [field, mine] of Object.entries(written)) {
    const theirs = central[field]!;
    if (mine === before[field] || mine === theirs) continue;
    values[field] = mine;
    if (theirs !== before[field]) conflicts.push({ field, central: theirs, mine });
  }
  return { values, conflicts };
}
