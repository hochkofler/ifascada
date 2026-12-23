/** Valores de un formulario: texto plano, tal como se escribe. */
export type FormValues = Record<string, string>;

export type FieldError = { key: string; min?: number; max?: number };
export type FieldErrors = Record<string, FieldError | null>;

export function required(value: string): FieldError | null {
  return value.trim() === "" ? { key: "config.form.errors.required" } : null;
}

/** Entero sin signo dentro de un rango; sin `max`, solo tiene mínimo. */
export function integer(value: string, min: number, max?: number): FieldError | null {
  const text = value.trim();
  if (/^\d+$/.test(text) && Number(text) >= min && (max === undefined || Number(text) <= max)) {
    return null;
  }
  return max === undefined
    ? { key: "config.form.errors.integerMin", min }
    : { key: "config.form.errors.integerRange", min, max };
}

/** Formato de los códigos nuevos en el central. */
export function code(value: string): FieldError | null {
  return /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/.test(value.trim())
    ? null
    : { key: "config.form.errors.code" };
}
