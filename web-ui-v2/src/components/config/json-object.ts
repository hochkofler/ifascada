export type JsonObject = Record<string, unknown>;

export function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** RFC 7396, igual que el central: `null` borra la clave y lo no mencionado queda intacto. */
export function applyMergePatch(target: JsonObject, patch: JsonObject): JsonObject {
  const out = { ...target };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) {
      delete out[key];
    } else if (isJsonObject(value)) {
      const current = out[key];
      out[key] = applyMergePatch(isJsonObject(current) ? current : {}, value);
    } else {
      out[key] = value;
    }
  }
  return out;
}

export function sameJson(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, i) => sameJson(item, b[i]));
  }
  if (isJsonObject(a) && isJsonObject(b)) {
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length && keys.every((k) => k in b && sameJson(a[k], b[k]))
    );
  }
  return a === b;
}

/** Una ruta que dos personas cambiaron distinto. `undefined`: ahí la clave no está. */
export type JsonConflict = { path: string[]; central: unknown; mine: unknown };

/**
 * Junta dos ediciones de `base`. Una lista cuenta como un solo valor. En los conflictos `merged`
 * lleva lo propio, y es quien llama el que debe impedir guardar hasta que se elija.
 */
export function mergeThreeWay(
  base: JsonObject,
  central: JsonObject,
  mine: JsonObject,
  path: string[] = []
): { merged: JsonObject; conflicts: JsonConflict[] } {
  const merged: JsonObject = {};
  const conflicts: JsonConflict[] = [];
  for (const key of new Set([...Object.keys(central), ...Object.keys(mine)])) {
    const [before, theirs, own] = [base[key], central[key], mine[key]];
    let value = own;
    if (sameJson(own, before)) {
      value = theirs;
    } else if (!sameJson(theirs, before) && !sameJson(theirs, own)) {
      if (isJsonObject(theirs) && isJsonObject(own)) {
        const inner = mergeThreeWay(isJsonObject(before) ? before : {}, theirs, own, [
          ...path,
          key,
        ]);
        value = inner.merged;
        conflicts.push(...inner.conflicts);
      } else {
        conflicts.push({ path: [...path, key], central: theirs, mine: own });
      }
    }
    if (value !== undefined) merged[key] = value;
  }
  return { merged, conflicts };
}

/** Cambia una sola ruta; con `undefined` la quita. */
export function setAtPath(root: JsonObject, path: string[], value: unknown): JsonObject {
  const [key, ...rest] = path;
  const out = { ...root };
  if (rest.length > 0) {
    const child = out[key!];
    out[key!] = setAtPath(isJsonObject(child) ? child : {}, rest, value);
  } else if (value === undefined) {
    delete out[key!];
  } else {
    out[key!] = value;
  }
  return out;
}

/** `null` si el texto no es JSON o no es un objeto. */
export function parseJsonObject(text: string): JsonObject | null {
  try {
    const value: unknown = JSON.parse(text);
    return isJsonObject(value) ? value : null;
  } catch {
    return null;
  }
}

export function formatJson(value: JsonObject): string {
  return JSON.stringify(value, null, 2);
}
