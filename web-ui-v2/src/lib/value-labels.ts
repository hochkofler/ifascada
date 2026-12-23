import { formatValueWithUnit, numericValue } from "@/lib/value-formatting";

/**
 * Significados de los valores de un tag, leidos de su `metadata_json` en el catalogo.
 *
 * Hay tags cuyo numero es un codigo, no una magnitud: un estado 0-5, un "comunica" 1/2, una
 * palabra de alarmas. Mostrar el numero solo obliga al operador a saber de memoria que significa.
 * Dos formas, porque son dos clases de codigo distintas:
 *
 *   "value_labels": { "1": "Comunica", "2": "Falla" }
 *       cada valor exacto tiene un nombre (enumeracion);
 *   "bit_labels":   { "8": "Sin comunicacion" }
 *       cada bit es una senal independiente (mascara: 257 = bit 0 + bit 8).
 *
 * Se definen en el catalogo (`tags.metadata_json`) y no en el frontend: el significado es del
 * equipo, no de la pantalla, y asi lo leen igual la grilla en vivo, el historico y el export.
 */
export interface ValueLabels {
  values: Map<string, string>;
  bits: Map<number, string>;
}

/** Un registro de 16 bits es lo que usan los PLC de planta; 31 deja margen sin pasar a BigInt. */
const MAX_BIT = 31;

export function readValueLabels(metadata: Record<string, unknown> | undefined): ValueLabels | null {
  const values = new Map<string, string>();
  const bits = new Map<number, string>();

  const rawValues = metadata?.value_labels;
  if (rawValues && typeof rawValues === "object" && !Array.isArray(rawValues)) {
    for (const [key, label] of Object.entries(rawValues)) {
      if (typeof label === "string" && label.trim() && Number.isFinite(Number(key))) {
        values.set(String(Number(key)), label.trim());
      }
    }
  }

  const rawBits = metadata?.bit_labels;
  if (rawBits && typeof rawBits === "object" && !Array.isArray(rawBits)) {
    for (const [key, label] of Object.entries(rawBits)) {
      const bit = Number(key);
      if (typeof label === "string" && label.trim() && Number.isInteger(bit) && bit >= 0 && bit <= MAX_BIT) {
        bits.set(bit, label.trim());
      }
    }
  }

  return values.size > 0 || bits.size > 0 ? { values, bits } : null;
}

/** Significado del valor, o `null` si no tiene uno definido (se muestra el numero solo). */
export function describeValue(raw: unknown, labels: ValueLabels | null): string | null {
  if (!labels) return null;
  const n = numericValue(raw);
  if (n === null) return null;

  const exact = labels.values.get(String(n));
  if (exact) return exact;

  if (labels.bits.size === 0 || !Number.isInteger(n) || n <= 0) return null;
  const active: string[] = [];
  for (let bit = 0; bit <= MAX_BIT; bit++) {
    if (Math.floor(n / 2 ** bit) % 2 === 1) {
      // Un bit encendido sin nombre se muestra igual: esconderlo seria esconder una alarma.
      active.push(labels.bits.get(bit) ?? `Bit ${String(bit)}`);
    }
  }
  return active.length > 0 ? active.join(", ") : null;
}

/** `"1 · Normal"`, o el valor con unidad de siempre si no hay significado definido. */
export function formatValueWithLabel(raw: unknown, labels: ValueLabels | null): string {
  const base = formatValueWithUnit(raw);
  const meaning = describeValue(raw, labels);
  return meaning ? `${base} · ${meaning}` : base;
}
